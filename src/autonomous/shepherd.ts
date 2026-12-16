// Shepherds (autonomous plan AM2.2): each worker is driven by today's autopilot,
// reporting to its run instead of to Duck's thread. This is the run's side:
//
// - **The sink** (`createShepherdSink`): what a shepherd escalates becomes an event
//   in the run's inbox for the orchestrator, never a thread message or an alert. A
//   pause, a question, a plan approval or a terminal-only prompt blocks the task
//   (the worker waits on you, so it counts toward no worker limit). A finished
//   step is posted at once in a line, with no orchestrator turn; news waits for
//   the orchestrator to judge it.
// - **Plans and logs** live in the run's folder: `plans/<task>.md` (the generated
//   plan's format, or the project plan a task came from) and `decisions/<task>.md`.
// - **Media** a worker shows (`show_media`) is copied into Duck's attachments, so it
//   outlives the session's files, and attaches to the worker's open decision, else
//   it is posted on its own.

import type { Autopilot, AutopilotManager, Escalation, IgnoreLimits, RunRef, ShepherdSink } from "../assistant/autopilot";
import type { WorkbenchPort } from "../assistant/port";
import { entryLine, headerFor, stamp } from "../assistant/decisionsLog";
import { generatedPlanText, type PlanStep } from "../assistant/generatedPlan";
import type { StoredFile } from "../ipc/assistant";
import type { Task } from "../ipc/autonomous";
import { workerOf } from "./permissions";
import type { RunStore } from "./store";
import { traceError } from "./trace";

/** The run folder's files (`assistant_auto_file_*`). */
export interface RunFiles {
  /** Write a file; its absolute path. */
  write(runId: string, name: string, text: string): Promise<string>;
  append(runId: string, name: string, text: string): Promise<string>;
  read(runId: string, name: string): Promise<string | null>;
}

export const planName = (taskId: string) => `plans/${taskId}.md`;
export const logName = (taskId: string) => `decisions/${taskId}.md`;

/** The inbox's event kinds from shepherds. The first ones wake the orchestrator at
 *  once (AM3.1); the rest wait for its next batch. */
export const SHEPHERD_EVENTS = {
  paused: "worker_paused",
  stopped: "worker_stopped",
  done: "task_done",
  prompt: "worker_prompt",
  waiting: "worker_waiting",
  decided: "worker_decided",
  step_done: "step_done",
  news: "news",
} as const;

/** Escalations that leave the worker waiting on someone. */
const BLOCKING = new Set<Escalation["kind"]>(["paused", "prompt"]);

export function createShepherdSink(store: RunStore, files: RunFiles): ShepherdSink {
  /** Writes per log file, in order: the header goes first, once. */
  const queues = new Map<string, Promise<unknown>>();
  const inOrder = (key: string, work: () => Promise<unknown>) => {
    const next = (queues.get(key) ?? Promise.resolve()).then(work, work);
    queues.set(key, next);
    void next
      .catch((e: unknown) => traceError(key.split(":")[1], "a shepherd's log line wasn't written", e))
      .finally(() => {
        if (queues.get(key) === next) queues.delete(key);
      });
  };

  const block = async (run: RunRef, why: string) => {
    const t = (await store.tasks(run.runId)).find((x) => x.id === run.taskId);
    if (t?.state === "running") await store.putTask({ ...t, state: "blocked", why });
  };

  async function escalate(run: RunRef, instanceId: string, e: Escalation): Promise<void> {
    const { runId, taskId } = run;
    const base = { taskId, session: instanceId };
    switch (e.kind) {
      case "paused":
        await block(run, `its shepherd paused: ${e.why}`);
        await store.tell(runId, SHEPHERD_EVENTS.paused, { ...base, why: e.why, question: e.question, summary: e.summary });
        return;
      case "prompt":
        await block(run, `a ${e.what} prompt the shepherd left to the run: ${e.why}`);
        await store.tell(runId, SHEPHERD_EVENTS.prompt, { ...base, what: e.what, choiceId: e.choiceId, text: e.text, why: e.why });
        return;
      case "stopped":
        await store.tell(runId, e.done ? SHEPHERD_EVENTS.done : SHEPHERD_EVENTS.stopped, { ...base, why: e.why, summary: e.summary });
        return;
      case "waiting":
        await store.tell(runId, SHEPHERD_EVENTS.waiting, { ...base, why: e.why, until: e.until });
        return;
      case "decided":
        await store.tell(runId, SHEPHERD_EVENTS.decided, { ...base, stepId: e.stepId, question: e.question, decision: e.decision, why: e.why });
        return;
      case "step_done":
        await store.post({ runId, taskId, kind: "step", author: "system", body: e.stepId ? `${e.stepId}: ${e.summary}` : e.summary });
        await store.tell(runId, SHEPHERD_EVENTS.step_done, { ...base, stepId: e.stepId, summary: e.summary });
        return;
      case "news":
        await store.tell(runId, SHEPHERD_EVENTS.news, { ...base, stepId: e.stepId, text: e.text });
        return;
    }
  }

  return {
    escalate(run, instanceId, e) {
      // In order per task: a block lands before the event about it is read.
      inOrder(`e:${run.runId}:${run.taskId}`, () =>
        escalate(run, instanceId, e).catch((err: unknown) =>
          traceError(run.runId, `a shepherd's ${e.kind}${BLOCKING.has(e.kind) ? " (blocking)" : ""} didn't reach its run`, err, { taskId: run.taskId }),
        ),
      );
    },
    writePlan: (run, text) => files.write(run.runId, planName(run.taskId), text),
    async readPlan(run) {
      const text = await files.read(run.runId, planName(run.taskId));
      if (text === null) throw new Error(`the task's plan (${planName(run.taskId)}) isn't in the run's folder`);
      return text;
    },
    journal(run, line) {
      const name = logName(run.taskId);
      inOrder(`j:${run.runId}:${name}`, async () => {
        const session = "entry" in line ? line.entry.session : line.session;
        const text =
          "entry" in line ? entryLine(line.entry, Date.now()) : `\n## ${stamp(Date.now())} · ${line.heading.replace(/\s+/g, " ").trim()}\n`;
        const had = await files.read(run.runId, name);
        const head = had === null ? `${headerFor(session, "entry" in line ? line.entry.instanceId : "")}\n\n` : "";
        await files.append(run.runId, name, `${head}${text}\n`);
      });
    },
  };
}

/** A task's plan when it has no project plan: the generated plan's format, with
 *  the steps given, or the task as its one step. */
export function taskPlanText(task: Pick<Task, "title" | "body">, steps: PlanStep[] | null, session: string, at: number): string {
  const own: PlanStep[] = steps?.length ? steps : [{ title: task.title, details: task.body.trim() || undefined }];
  return generatedPlanText({ title: task.title, steps: own, source: "user", session, at });
}

/** What a shepherd starts on: the project plan a task came from (read in the
 *  worker's folder), or a plan written for it in the run's folder. */
export function shepherdPlan(
  task: Pick<Task, "title" | "body" | "planPath">,
  steps: PlanStep[] | null,
  session: string,
  at: number,
): { planPath: string } | { generated: { text: string; source: "user" } } {
  if (task.planPath) return { planPath: task.planPath };
  return { generated: { text: taskPlanText(task, steps, session, at), source: "user" } };
}

/** Media a run's worker showed (`show_media`): stored as Duck's attachments, then
 *  attached to the worker's open decision (its newest), else posted on its own.
 *  False when the session isn't a run's worker. */
export async function routeWorkerMedia(
  store: RunStore,
  instanceId: string,
  shown: { path: string; name: string; caption: string | null }[],
  store_: (paths: string[]) => Promise<{ stored: StoredFile[]; failed: string[] }>,
  title: string,
): Promise<boolean> {
  const worker = await workerOf(store, instanceId);
  if (!worker || shown.length === 0) return false;
  const { stored } = await store_(shown.map((m) => m.path));
  if (stored.length === 0) return true;
  const open = (await store.decisions(worker.runId, true)).filter((d) => d.taskId === worker.taskId);
  const target = open[open.length - 1];
  if (target) {
    await store.setDecisionMedia(target.id, [...target.media, ...stored]);
    return true;
  }
  const captions = shown.map((m) => m.caption?.trim()).filter(Boolean);
  await store.post({
    runId: worker.runId,
    taskId: worker.taskId,
    kind: "media",
    author: "system",
    body: captions.length ? `${title}: ${captions.join(" · ")}` : `${title} showed ${stored.map((f) => f.name).join(", ")}`,
    media: stored,
  });
  return true;
}

/** How far back in the feed a new decision looks for what its worker showed. */
const SHOWN_LOOKBACK = 200;

/** What a task's worker showed (`show_media`) since the task's last decision: the
 *  feed's media posts `routeWorkerMedia` made while nothing was open. A worker
 *  shows its options first and asks after, so a decision about the task carries
 *  them: the user compares them where they choose. Oldest first, at most `max`. */
export async function shownSinceLastDecision(
  store: Pick<RunStore, "posts" | "decisions">,
  runId: string,
  taskId: string,
  max = 20,
): Promise<StoredFile[]> {
  const before = (await store.decisions(runId, false)).filter((d) => d.taskId === taskId);
  const since = Math.max(0, ...before.map((d) => d.created));
  const seen = new Set<string>();
  const out: StoredFile[] = [];
  for (const p of await store.posts(runId, null, SHOWN_LOOKBACK)) {
    if (p.kind !== "media" || p.author !== "system" || p.taskId !== taskId || p.at <= since) continue;
    for (const m of p.media as Partial<StoredFile>[])
      if (m && typeof m.id === "string" && !seen.has(m.id)) {
        seen.add(m.id);
        out.push(m as StoredFile);
      }
  }
  return out.slice(-max);
}

/** How long a new worker's session gets to come up before its shepherd gives up. */
export const SESSION_UP_MS = 120_000;

type ShepherdPort = Pick<WorkbenchPort, "listSessions" | "onPhase"> & Partial<Pick<WorkbenchPort, "readSessionFile" | "readProjectFile" | "listProjects">>;

/** Resolves once the session is running (any phase but offline or ended); throws
 *  when it doesn't come up in `ms`. */
export function whenRunning(port: ShepherdPort, instanceId: string, ms = SESSION_UP_MS): Promise<void> {
  const up = () => {
    const p = port.listSessions().find((s) => s.id === instanceId)?.phase;
    return p !== undefined && p !== "offline" && p !== "ended";
  };
  if (up()) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const off = port.onPhase((id) => {
      if (id !== instanceId || !up()) return;
      clearTimeout(timer);
      off();
      resolve();
    });
    const timer = setTimeout(() => {
      off();
      reject(new Error("the worker's session didn't come up"));
    }, ms);
  });
}

/** The task as its shepherd takes it. A plan file that isn't in the worker's
 *  worktree (uncommitted, or on another branch than the worker's) can't be read
 *  there, which failed the shepherd outright (the 2026-12-09 run): the task then
 *  runs on a plan written for it, its body pointing at the plan where it is, in
 *  the project's main folder. Unchanged when the plan is there, or can't be found
 *  anywhere (the shepherd's own error says so). */
export async function planInReach(port: ShepherdPort, task: Task, projectId: string | null): Promise<Task> {
  if (!task.planPath || !task.session || !port.readSessionFile) return task;
  try {
    await port.readSessionFile(task.session, task.planPath);
    return task;
  } catch {
    // Not in the worktree: look in the project's own folder.
  }
  if (!projectId || !port.readProjectFile) return task;
  try {
    await port.readProjectFile(projectId, task.planPath);
  } catch {
    return task;
  }
  const root = port.listProjects?.().find((p) => p.id === projectId)?.rootPath;
  const where = root ? `${root.replace(/[\\/]+$/, "")}/${task.planPath}` : `${task.planPath} in the project's main folder`;
  const body = `${task.body.trim()}\n\nThis task follows the plan ${task.planPath}, which isn't in your worktree: read it at ${where} (read only; don't edit that copy).`.trim();
  return { ...task, planPath: null, body };
}

/** Put a shepherd on a running task's worker: an autopilot reporting to the run,
 *  until its plan is done, on the task's project plan or one written for it. */
export async function startShepherd(
  deps: { autopilot: Pick<AutopilotManager, "start">; port: ShepherdPort; now?: () => number },
  task: Task,
  opts: { steps?: PlanStep[] | null; waitMs?: number; ignoreLimits?: IgnoreLimits; note?: (text: string) => void } = {},
): Promise<Autopilot> {
  if (!task.session) throw new Error(`"${task.title}" has no worker`);
  await whenRunning(deps.port, task.session, opts.waitMs);
  const session = deps.port.listSessions().find((s) => s.id === task.session);
  const title = session?.title ?? task.title;
  const planned = await planInReach(deps.port, task, session?.projectId ?? null);
  if (planned !== task) opts.note?.(`"${task.title}"'s plan ${task.planPath} isn't in its worker's worktree (not committed on its branch): its shepherd runs on the task instead, and the worker reads the plan in the project's main folder.`);
  return deps.autopilot.start({
    instanceId: task.session,
    threadId: "",
    run: { runId: task.runId, taskId: task.id },
    ...shepherdPlan(planned, opts.steps ?? null, title, (deps.now ?? Date.now)()),
    untilDone: true,
    notifyDecisions: false,
    // The run's pause line (AM5.2): its shepherds wait there for the reset.
    ...(opts.ignoreLimits && { ignoreLimits: opts.ignoreLimits }),
  });
}
