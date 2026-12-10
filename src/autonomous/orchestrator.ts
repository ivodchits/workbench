// An autonomous run's mind (autonomous plan AM3.1), put together: the
// orchestrators' engine (Duck's engine, its own thread store, Opus, the run's tools
// only, metered as `autonomous`), the event pump that wakes it, and the run's
// spend meter. `index.ts` gives it the app; tests give it a scripted stream.

import type { AttachmentHost } from "../assistant/attachments";
import { pickRunBrain, type RunBrainChoice } from "../assistant/brain/policy";
import type { BrainHost, BrainSpawnOptions } from "../assistant/brain/subscription";
import { createEngine, type Engine, type StreamFn } from "../assistant/engine";
import type { ConfigHost } from "../assistant/config";
import type { AutopilotManager } from "../assistant/autopilot";
import type { PlanStep } from "../assistant/generatedPlan";
import { ORCHESTRATOR_MODE } from "../assistant/modes";
import type { WorkbenchPort } from "../assistant/port";
import type { DuckSettings } from "../assistant/settings";
import type { ThreadStore } from "../assistant/threads";
import { NOTEBOOK, orchestratorTools, type RunHost } from "../assistant/tools/autonomous";
import { createRegistry } from "../assistant/tools/registry";
import type { Task } from "../ipc/autonomous";
import type { UsageRecord } from "../ipc/assistant";
import type { RateLimits } from "../ipc/usageLimits";
import { pastPauseLine, shepherdLimits } from "./limits";
import { REVIVED, startScheduler } from "./scheduler";
import { startDecisionKeeper } from "./decisions";
import { IMPROVEMENT_GUIDE, reviewOf, reviewPrompt } from "./improve";
import { AUTONOMOUS_PURPOSE, createPump, createRunMeter, defaultLater, type ProjectFacts, type Pump } from "./pump";
import { startShepherd } from "./shepherd";
import type { RunStore } from "./store";
import { startTaskWorker, taskBranch } from "./workers";
import { homeAway, homeBranch, NO_MACHINES, type RunMachines } from "./away";
import { cleanUpRun } from "./cleanup";
import { startMachineWatch } from "./offline";
import { failed, setTraceSink } from "./trace";

/** The docs the first turn lists: markdown the project tracks, at most this many. */
const DOCS_MAX = 150;
const DOC_PATHS = ["*.md", "documentation/", "docs/"];

/** A backstop only: the orchestrator's thread rotates (AM5.1) at the run's
 *  `refreshTokens` (at most 800K), so compaction past this should never happen. */
const COMPACT_AT = 900_000;

/** How the orchestrator's subscription brain is started: Opus, at the mode's
 *  effort, told who it is. */
export const ORCHESTRATOR_SPAWN: BrainSpawnOptions = {
  model: "opus",
  effort: ORCHESTRATOR_MODE.effort,
  role: {
    who: "the orchestrator of this autonomous run",
    why: "the run's orchestrator thinks here past its daily API cap, or when the user chose it, so its turns cost no API credits.",
  },
};

/** A worker's first prompt: its task, and how a run's worker works. */
export function workerPrompt(task: Pick<Task, "title" | "body">, branch: string, target: string | null, again = false): string {
  const body = task.body.trim();
  return [
    task.title,
    ...(body ? [body] : []),
    // Started again after a requeue (AM7.4): the branch keeps the earlier worker's commits.
    ...(again ? [`An earlier worker started this task on ${branch}: read its commits first (git log) and carry on from them rather than starting over.`] : []),
    `You're a worker in an autonomous run on this project. You work in a worktree of your own, on the branch ${branch}${target ? ` made from ${target}` : ""}. Commit your work there as you go, with clear messages; don't push, and don't switch branches. Follow the project's CLAUDE.md and docs. Do one step of your plan per turn: when a step is done and committed, end your turn saying what you did, and the next step comes as your next prompt (your context may be compacted in between, so keep what matters in commits and files). When the task is done, say so plainly: what you did, and how you checked it.`,
  ].join("\n\n");
}

export interface OrchestratorDeps {
  store: RunStore;
  /** The user's other machines (AM6.4): a task the user put on one starts there. */
  machines?: RunMachines;
  port: WorkbenchPort;
  autopilot: AutopilotManager;
  /** The lander (AM2.3). */
  land(runId: string, taskId: string): Promise<unknown>;
  /** Whether a task's landing is in progress (AM7.4: one cut off is landed again). */
  landing?(taskId: string): boolean;
  stream: StreamFn;
  /** The orchestrators' threads only (`onlyThreads`). */
  threads: ThreadStore;
  config?: ConfigHost;
  /** Duck's attachments: what you attach to a run is shown to the orchestrator,
   *  and `send_to_worker` copies it into a worker's folder (AM4.2). */
  attachments?: AttachmentHost;
  settings: () => DuckSettings;
  digest: RunHost["digest"];
  files: RunHost["files"];
  spentToday: RunHost["spentToday"];
  /** The proxy's metered calls. */
  onUsage(cb: (r: UsageRecord) => void): () => void;
  /** The subscription brain (AM3.2). Without it the orchestrator stays on the API. */
  brain?: BrainHost;
  /** Duck's monthly API budget is spent: the API refuses whatever the setting. */
  monthCapped?(): Promise<boolean>;
  /** The subscription's windows, for the run's pause line. */
  limits?(): Promise<RateLimits | null>;
  later?: (ms: number, fn: () => void) => () => void;
  now?: () => number;
  /** The folder this app's dev server serves from, when it runs as one (`tauri dev`):
   *  a run on that very project gets a warning (AM7.4). */
  devSource?: string | null;
  /** Write a run's diagnostics file (AM7.7): at Turn Off. */
  diagnostics?(runId: string): Promise<unknown>;
}

/** The warning for a run on the project this dev server serves (AM7.4). */
export const SELF_HOSTED =
  "Workbench is running from a dev server (tauri dev) over this very project: each landing reloads the app, which pauses the run and closes its workers' sessions. To fix it now: Turn Off, build the app (npx tauri build --debug --no-bundle), copy the exe out of the repo, and start the run from that copy.";

/** Whether a run on `root` would land into the folder the dev server serves. */
export function hostsItself(root: string, devSource: string | null | undefined): boolean {
  if (!devSource) return false;
  const norm = (p: string) => p.replace(/[\\/]+/g, "/").replace(/\/$/, "").toLowerCase();
  return norm(root) === norm(devSource);
}

export interface Orchestrator {
  engine: Engine;
  pump: Pump;
  dispose(): void;
}

export function createOrchestrator(deps: OrchestratorDeps): Orchestrator {
  const { store, port, autopilot } = deps;
  const now = deps.now ?? Date.now;
  // What Workbench does and what fails inside it, kept in each run's trace (AM7.7).
  const offTrace = setTraceSink((runId, kind, data) => store.log(runId, kind, data));

  /** `config/improvement.md` as it stands, else the built-in guide (AM5.3). */
  const guide = async () => (await deps.config?.current().catch(() => null))?.prompts.improvement ?? IMPROVEMENT_GUIDE;

  async function startWorker(runId: string, taskId: string, steps: PlanStep[] | null) {
    // A task on a machine that's off waits for it, or comes to you (AM6.5).
    await watch.beforeStart(runId, taskId);
    const before = (await store.tasks(runId)).find((t) => t.id === taskId);
    if (!before) throw new Error(`no task ${taskId}`);
    const settings = store.settings(runId);
    const { target } = settings;
    // An improvement review's worker only reads, and reports its findings.
    // On another machine it starts from the home target as sent there (AM6.4).
    const from = before.machine ? `${homeBranch(runId)} (the run's ${target ?? "target"} from its home machine)` : target;
    const prompt = reviewOf(settings, taskId) ? reviewPrompt(before, await guide()) : workerPrompt(before, before.branch ?? taskBranch(runId, taskId), from, !!before.branch);
    const task = await startTaskWorker(
      { store, port, now, ...(deps.limits && { limits: deps.limits }), ...(deps.machines && { machines: deps.machines }) },
      runId,
      taskId,
      { prompt },
    );
    shepherd(task, steps);
    return { task, message: null };
  }

  /** A live task whose session was taken off the rail (closed from the rail by
   *  hand): queued again in its slot and, when its conversation was recorded,
   *  started there resuming it, so it keeps its context. Without one, it waits in
   *  the queue for a fresh start on its branch. The task, when it started. */
  async function revive(runId: string, taskId: string, text?: string): Promise<{ task: Task | null; how: string }> {
    const t = (await store.tasks(runId)).find((x) => x.id === taskId);
    if (!t) throw new Error(`no task ${taskId}`);
    if (t.state !== "running" && t.state !== "blocked") throw new Error(`"${t.title}" is ${t.state}: only a live task's worker is brought back`);
    if (t.session && (autopilot.get(t.session)?.state ?? "stopped") !== "stopped") autopilot.stop(t.session, "its session was taken off the rail");
    const conversation = store.settings(runId).transcripts[taskId] ?? null;
    const queued = await store.putTask({ ...t, state: "queued", started: null, why: "its session was taken off the rail" });
    const fresh = `queued again: a fresh start carries on from ${t.branch ?? "its branch"}'s commits`;
    if (!conversation || !t.slot) return { task: null, how: `${fresh} (no conversation of it was recorded)` };
    const prompt = text?.trim() || REVIVED;
    let task: Task;
    try {
      task = await startTaskWorker(
        { store, port, now, ...(deps.limits && { limits: deps.limits }), ...(deps.machines && { machines: deps.machines }) },
        runId,
        taskId,
        { prompt, slot: t.slot, resume: conversation },
      );
    } catch (e) {
      const why = e instanceof Error ? e.message : String(e);
      await store.putTask({ ...queued, why: `its session was taken off the rail, and resuming it failed: ${why}` }).catch(() => {});
      return { task: null, how: `${fresh} (resuming its conversation failed: ${why})` };
    }
    shepherd(task, null);
    return { task, how: `resumed its conversation in ${t.slot}` };
  }

  /** The shepherd comes once the session is up; a failure is the run's to hear. */
  function shepherd(task: Task, steps: PlanStep[] | null) {
    const { runId, id: taskId } = task;
    const note = (body: string) => void store.post({ runId, taskId, kind: "news", author: "system", body }).catch(() => {});
    const ignoreLimits = store.settings(runId).ignoreLimits;
    void startShepherd({ autopilot, port, now }, task, { steps, ignoreLimits: shepherdLimits(ignoreLimits), note }).catch(async (e: unknown) => {
      const why = e instanceof Error ? e.message : String(e);
      await store.post({ runId, taskId, kind: "problem", author: "system", body: `"${task.title}" has no shepherd: ${why}.` }).catch(() => {});
      await store.tell(runId, "worker_stopped", { taskId, session: task.session, why: `its shepherd didn't start: ${why}`, summary: "" }).catch(() => {});
    });
  }

  const host: RunHost = {
    store,
    port,
    autopilot,
    startWorker,
    shepherd: (task) => shepherd(task, null),
    revive,
    land(runId, taskId) {
      void deps.land(runId, taskId).catch(async (e: unknown) => {
        const why = e instanceof Error ? e.message : String(e);
        await store.tell(runId, "landing_failed", { taskId, why }).catch(() => {});
      });
    },
    ...(deps.landing && { landing: deps.landing }),
    digest: deps.digest,
    files: deps.files,
    spentToday: deps.spentToday,
    ...(deps.limits && { limits: deps.limits }),
    ...(deps.machines && { machines: deps.machines }),
    now,
  };

  /** The run a thread is the current thread of. */
  const runOfThread = (threadId: string) => store.runs().find((r) => r.threadId === threadId);

  /** Where a run's next turn thinks (the pump asks before each turn). */
  async function brainOf(run: { id: string }): Promise<RunBrainChoice> {
    const s = store.settings(run.id);
    if (!deps.brain) return { backend: "api", why: "there's no subscription brain here" };
    const [spentUsd, monthCapped, limits] = await Promise.all([
      deps.spentToday().catch(() => 0),
      (deps.monthCapped?.() ?? Promise.resolve(false)).catch(() => false),
      (deps.limits?.() ?? Promise.resolve(null)).catch(() => null),
    ]);
    return pickRunBrain({ brain: s.brain, spentUsd, capUsd: s.dailyCapUsd, monthCapped, full: pastPauseLine(limits, now(), s.ignoreLimits) });
  }

  const engine = createEngine({
    stream: deps.stream,
    registry: createRegistry(orchestratorTools(host)),
    port,
    store: deps.threads,
    // The run is what you allowed when you started it; what needs you is a decision.
    gate: () => "run",
    settings: () => ({ ...deps.settings(), compactAt: COMPACT_AT }),
    config: deps.config,
    attachments: deps.attachments,
    purpose: AUTONOMOUS_PURPOSE,
    brain: deps.brain,
    // The pump picked the brain before the turn and recorded it on the run.
    backendFor: async (threadId) => {
      const run = runOfThread(threadId);
      return run && store.settings(run.id).brainNow === "subscription"
        ? { backend: "subscription", why: "the run's brain", spawn: ORCHESTRATOR_SPAWN }
        : { backend: "api", why: "" };
    },
  });

  const meter = createRunMeter(store);
  const offUsage = deps.onUsage((r) => meter.usage(r));

  async function project(run: { projectId: string }): Promise<ProjectFacts | null> {
    const p = port.listProjects().find((x) => x.id === run.projectId);
    if (!p) return null;
    // The docs at the run's home, wherever that is (AM6.7).
    const files = await port.projectFiles(p.id, DOC_PATHS, 2000).catch(() => [] as string[]);
    const docs = [...new Set(files.filter((f) => /\.md$/i.test(f)))]
      .filter((f) => !/(^|\/)(node_modules|vendor|third_party)\//.test(f))
      .sort((a, b) => a.split("/").length - b.split("/").length || a.localeCompare(b))
      .slice(0, DOCS_MAX);
    return { name: p.name, root: p.rootPath, docs };
  }

  const pump = createPump({
    store,
    engine,
    project,
    turn: meter.turn,
    brain: brainOf,
    notebook: (runId) => deps.files.read(runId, NOTEBOOK),
    ...(deps.machines && { machineName: (id: string) => deps.machines!.name(id) }),
    guide,
    later: deps.later,
    now,
  });

  // Machines that are off or go away (AM6.5), and the cleanup after a run on
  // each machine it used, owed to one that was off until it connects.
  const machines = deps.machines ?? NO_MACHINES;
  const cleanupDeps = { store, machines, port, files: deps.files };
  const cleanUp = (runId: string, only?: string) =>
    cleanUpRun(cleanupDeps, runId, only).catch(failed(runId, "a run's cleanup failed", { machine: only ?? null }));
  const watch = startMachineWatch({
    store,
    machines,
    port,
    autopilot,
    startWorker: (runId, taskId) => startWorker(runId, taskId, null),
    later: deps.later ?? defaultLater,
    now,
  });
  const offMachines = machines.onChange((id, online) => {
    void watch.changed(id, online).catch(failed(null, `machine ${id} ${online ? "coming" : "going"} wasn't handled`));
    if (!online) return;
    for (const r of store.runs()) {
      const s = store.settings(r.id);
      if (s.cleanup[id]?.length) void cleanUp(r.id, id);
      // The run's home, another machine than this one (AM6.7): its slots are "".
      if (homeAway(machines, s.home)?.id === id && s.cleanup[""]?.length) void cleanUp(r.id, "");
    }
  });

  // A run started on the project this dev server serves: warned once (AM7.4).
  const warned = new Set<string>();
  const warn = (r: { id: string; projectId: string; state: string }) => {
    if (r.state === "off" || warned.has(r.id)) return;
    warned.add(r.id);
    const root = port.listProjects().find((p) => p.id === r.projectId)?.rootPath;
    if (root && hostsItself(root, deps.devSource))
      void store.post({ runId: r.id, kind: "problem", author: "system", body: SELF_HOSTED }).catch(() => {});
  };
  for (const r of store.runs()) warned.add(r.id);
  const offWarn = store.subscribe((c) => {
    if (c.kind === "run") warn(c.run);
  });

  // What your answers and the decisions' timers set going (AM4.1).
  const offKeeper = startDecisionKeeper({
    store,
    port,
    autopilot,
    startWorker: (runId, taskId) => startWorker(runId, taskId, null),
    later: deps.later ?? defaultLater,
    now,
  });

  // Keeping the runs busy and within bounds, Stop and Continue on the workers (AM5.2).
  const offScheduler = startScheduler({
    store,
    port,
    autopilot,
    startWorker: (runId, taskId) => startWorker(runId, taskId, null),
    revive,
    land: deps.land,
    ...(deps.landing && { landing: deps.landing }),
    thinking: (runId) => pump.thinking(runId),
    limits: () => deps.limits?.() ?? Promise.resolve(null),
    files: deps.files,
    cleanUp: (runId) => cleanUp(runId),
    diagnostics: deps.diagnostics,
    machineName: (id) => machines.name(id),
    later: deps.later ?? defaultLater,
    now,
  });

  return {
    engine,
    pump,
    dispose() {
      offTrace();
      offWarn();
      offMachines();
      watch.stop();
      offScheduler();
      offKeeper();
      pump.dispose();
      offUsage();
      engine.dispose();
    },
  };
}
