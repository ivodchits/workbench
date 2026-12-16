// Keeping an autonomous run busy, and within bounds (autonomous plan AM5.2,
// "Keeping the work going").
//
// The rules (`cantStart`, `nextTask`), checked before any worker starts:
// - **Your tasks** (the brief's, and those you add later) get as many workers as
//   are ready, up to the run's ceiling (10 by default).
// - **Work the run chose** (plans beyond the brief, proposals, improvement) gets
//   the run's target (3 by default), throttled first: past 70% of the 5-hour
//   window at most 2 such workers, past 80% at most 1. A run that stops when its
//   brief is done starts none.
// - **The pause line:** past 90% of the 5-hour window or 85% of the week (95% of
//   both when you said to ignore the limits), nothing new starts and the workers'
//   shepherds wait for the reset.
// - A worker blocked on your answer counts toward none of these.
// - **The next task:** the queue's first that can start, your tasks first, then
//   the plans', then proposals, each in the board's order.
//
// The watcher (`startScheduler`), per live run:
// - **The one-minute rule:** a worker waiting on you for a minute, or no worker
//   busy for a minute, starts the next task. When nothing is queued and the run
//   goes past its brief, the orchestrator is told to queue the next work.
// - **The checkbox:** a run that stops when its brief is done, with every task of
//   it over, asks the orchestrator for finish_run, and finishes by itself with
//   its own report 15 minutes later. Turn Off letting the steps finish ends each
//   shepherd after its step, and turns the run off once none is working.
// - **The limits:** read every few minutes; crossing the pause line is posted
//   with the reset time, and so is the run picking up again.
// - **Stop:** every worker's turn is interrupted (Esc; its conversation is kept)
//   and its shepherd held. **Continue:** each worker gets its own next message,
//   the correction the orchestrator drafted for it while stopped, or "carry on".
// - **Turn Off:** the shepherds stop, and the report lists where every unlanded
//   task's work is. Then the run's slots are cleaned up (AM6.5, `cleanup.ts`): a
//   slot whose work landed goes with its worker's session; one whose work didn't
//   stays, with its session.

import type { AutopilotManager } from "../assistant/autopilot";
import type { SessionPhase, WorkbenchPort } from "../assistant/port";
import type { Run, Task, TaskSource, TaskState } from "../ipc/autonomous";
import type { RateLimits } from "../ipc/usageLimits";
import { pastPauseLine, shepherdLimits } from "./limits";
import { recordNumbers } from "./metrics";
import { isWaits } from "./offline";
import type { RunSettings } from "./settings";
import type { RunStore } from "./store";
import { failed, trace } from "./trace";

/** The run folder's report. */
export const REPORT = "report.md";

/** A task in these states holds its slot and its resources. */
export const ACTIVE_STATES: readonly TaskState[] = ["running", "blocked", "landing"];
/** These count toward the numbers: a worker blocked on you counts toward none. */
/** A session at rest, or already closed: a finished task's may come off the rail. */
const RESTING: readonly SessionPhase[] = ["idle", "done", "offline", "ended"];
export const BUSY_STATES: readonly TaskState[] = ["running", "landing"];
/** Tasks you set: the brief's, and what you add later. */
export const YOURS: ReadonlySet<TaskSource> = new Set(["brief", "user"]);

/** How long a worker waits on you, or the run sits idle, before the next task starts. */
export const ONE_MINUTE = 60_000;
/** How often a live run's limits are read. */
export const LIMITS_POLL_MS = 4 * 60_000;
/** How long the orchestrator has for finish_run once the brief is done. */
export const FINISH_GRACE_MS = 15 * 60_000;
/** The chosen work's throttle: past this much of the 5-hour window, at most this many. */
export const THROTTLE: readonly { at: number; max: number }[] = [
  { at: 80, max: 1 },
  { at: 70, max: 2 },
];
/** What Continue sends a worker nobody corrected. */
export const CARRY_ON = "Carry on where you were stopped.";
/** What a worker whose session died (the app closed) is sent once resumed. */
export const RESUMED = "Workbench was restarted and your session was resumed. Carry on where you were.";
/** What a worker whose session was taken off the rail is sent, brought back. */
export const REVIVED = "Your session was closed and has been brought back in your slot. Carry on where you were: check git status first.";
/** A live task's session off the rail this long is taken as gone, not as the
 *  rail still loading. */
export const GONE_MS = 30_000;
/** A task that didn't start is tried again after this, doubling up to the most (AM7.4). */
export const START_RETRY_MS = 30_000;
export const START_RETRY_MAX_MS = 5 * 60_000;

/** What a start is checked against besides the board and the settings. */
export interface StartContext {
  limits?: RateLimits | null;
  at?: number;
  /** The run stops when its brief is done: no work beyond it starts. */
  stopWhenDone?: boolean;
  /** Tasks waiting to be tried again after a start that failed (AM7.4). */
  skip?: ReadonlySet<string>;
}

const hhmm = (ms: number) => {
  const d = new Date(ms);
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
};
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** How many workers the run's chosen work may have now, and why fewer than the target. */
export function chosenMax(settings: Pick<RunSettings, "workers">, limits: RateLimits | null, at: number): { max: number; why: string | null } {
  const w = limits?.fiveHour;
  const used = w && w.resetsAt * 1000 > at ? w.usedPercentage : 0;
  for (const t of THROTTLE)
    if (used >= t.at && t.max < settings.workers) return { max: t.max, why: `the 5-hour limit is at ${Math.round(used)}%` };
  return { max: settings.workers, why: null };
}

/** Whether two tasks run on the same machine (home is null): slots and exclusive
 *  resources are each machine's own (AM6.4). */
export const sameMachine = (a: Pick<Task, "machine">, b: Pick<Task, "machine">) => (a.machine ?? null) === (b.machine ?? null);

/** Why `task` can't start now beside the run's other `tasks`, or null. The
 *  ceiling counts every machine's workers. */

export function cantStart(task: Task, tasks: readonly Task[], settings: RunSettings, ctx: StartContext = {}): string | null {
  if (task.state !== "queued") return `it is ${task.state}, not queued`;
  // It waits for its machine, or for you to say where it runs (AM6.5).
  const away = settings.away[task.id];
  if (away)
    return away.why === "project"
      ? "its machine doesn't have the project: the user decides where it runs"
      : "it waits for its machine, which is off; it starts when that machine connects";
  const busy = tasks.filter((t) => t.id !== task.id && BUSY_STATES.includes(t.state));
  if (busy.length >= settings.ceiling) return `the run is at its ceiling of ${settings.ceiling} workers`;
  const at = ctx.at ?? Date.now();
  const line = pastPauseLine(ctx.limits ?? null, at, settings.ignoreLimits);
  if (line) return `the run pauses for the subscription (${line.why}) until ${hhmm(line.until)}`;
  if (!YOURS.has(task.source)) {
    if (ctx.stopWhenDone) return "the run stops when its brief is done: only the brief's and the user's tasks start";
    const { max, why } = chosenMax(settings, ctx.limits ?? null, at);
    const n = busy.filter((t) => !YOURS.has(t.source)).length;
    if (n >= max) return `work the run chose has at most ${plural(max, "worker")} at once${why ? ` (${why})` : ""}, and ${n} ${n === 1 ? "is" : "are"} busy`;
  }
  for (const need of task.needs) {
    const holder = tasks.find((t) => t.id !== task.id && ACTIVE_STATES.includes(t.state) && t.needs.includes(need) && sameMachine(t, task));
    if (holder) return `"${need}" is in use by "${holder.title}"`;
  }
  return null;
}

/** The queue's order: your tasks, then the plans', then proposals and improvement. */
const RANK: Record<TaskSource, number> = { brief: 0, user: 0, plan: 1, proposal: 2, improvement: 3 };

/** The next task to start: the first in the queue's order that can start now. */
export function nextTask(tasks: readonly Task[], settings: RunSettings, ctx: StartContext = {}): Task | null {
  const queued = tasks.filter((t) => t.state === "queued" && !ctx.skip?.has(t.id)).sort((a, b) => RANK[a.source] - RANK[b.source] || a.ord - b.ord);
  return queued.find((t) => cantStart(t, tasks, settings, ctx) === null) ?? null;
}

/** Where each task that didn't land stands, and where its work is: on which
 *  machine too, for a task that ran on another than the run's home (AM6.6).
 *  `machineName` names a machine by its fleet id. */
export function workLeft(tasks: readonly Task[], machineName: (id: string) => string | null = () => null): string[] {
  const on = (t: Task) => (t.machine ? ` on ${machineName(t.machine) ?? "another machine"}` : "");
  return tasks
    .filter((t) => t.state !== "landed" && t.state !== "dropped")
    .map((t) => `- "${t.title}" (${t.state}): ${t.branch && t.slot ? `its work is on ${t.branch} in slot ${t.slot}${on(t)}` : "never started"}.`);
}

/** The report Workbench writes when the orchestrator didn't. */
export function finalReport(tasks: readonly Task[], why: string, machineName?: (id: string) => string | null): string {
  const landed = tasks.filter((t) => t.state === "landed");
  const dropped = tasks.filter((t) => t.state === "dropped");
  const left = workLeft(tasks, machineName);
  return [
    `The run is over: ${why}. Workbench wrote this report.`,
    landed.length ? `Landed (${landed.length}):\n${landed.map((t) => `- "${t.title}"`).join("\n")}` : "Nothing landed.",
    ...(left.length ? [`Not landed (${left.length}); nothing was deleted:\n${left.join("\n")}`] : []),
    ...(dropped.length ? [`Dropped (${dropped.length}):\n${dropped.map((t) => `- "${t.title}"`).join("\n")}`] : []),
  ].join("\n\n");
}

export interface SchedulerDeps {
  store: RunStore;
  port: Pick<WorkbenchPort, "listSessions" | "interruptSession" | "sendPrompt"> & Partial<Pick<WorkbenchPort, "resumeWorker" | "stopSession" | "killSession">>;
  /** Land a task again whose landing was cut off (the app closed mid-landing), and
   *  whether a task's landing is in progress (AM7.4). */
  land?(runId: string, taskId: string): Promise<unknown>;
  landing?(taskId: string): boolean;
  autopilot: Pick<AutopilotManager, "get" | "pause" | "resume" | "stop" | "tune">;
  /** Start a queued task's worker and its shepherd. */
  startWorker(runId: string, taskId: string): Promise<unknown>;
  /** Bring back a live task whose session was taken off the rail: resumed from its
   *  conversation in its slot, else queued again (`orchestrator.ts`). */
  revive?(runId: string, taskId: string): Promise<{ task: unknown; how: string }>;
  /** Whether the run's orchestrator is in a turn: it may be starting work itself. */
  thinking(runId: string): boolean;
  limits(): Promise<RateLimits | null>;
  files: {
    read(runId: string, name: string): Promise<string | null>;
    write(runId: string, name: string, text: string): Promise<string>;
  };
  /** Clean up after a run that turned off (AM6.5, `cleanup.ts`): after its report. */
  cleanUp?(runId: string): Promise<unknown>;
  /** Write the run's diagnostics file (AM7.7, `diagnostics.ts`): last, at Turn Off. */
  diagnostics?(runId: string): Promise<unknown>;
  /** A machine's name by its fleet id, for the report (AM6.6). */
  machineName?(id: string): string | null;
  later(ms: number, fn: () => void): () => void;
  now(): number;
}

interface Watch {
  /** The run's state and limits setting as last seen. */
  state: Run["state"] | null;
  ignore: boolean | null;
  /** Blocked tasks, since when. */
  blocked: Map<string, number>;
  /** Blocked tasks another worker was started for already. */
  covered: Set<string>;
  /** Since when no worker is busy. */
  idleSince: number | null;
  /** The orchestrator was told the run is idle, in this idle spell. */
  idleTold: boolean;
  /** When the orchestrator was asked for finish_run. */
  doneTold: number | null;
  /** The brief is done but decisions are open: told so once, the run waits for them. */
  doneWaits: boolean;
  /** Past the pause line (posted). */
  paused: { why: string; until: number } | null;
  /** Live tasks whose session isn't on the rail, since when. */
  gone: Map<string, number>;
  /** Tasks whose start failed: when they're tried again, and the reason last posted. */
  retries: Map<string, { at: number; n: number; why: string }>;
  /** Finished tasks' sessions closed already. */
  closed: Set<string>;
  /** The last "nothing to start" traced (its skipped tasks), so it isn't traced each look. */
  nothingTraced: string | null;
  timer: (() => void) | null;
  checking: boolean;
  again: boolean;
}

/** Keep the runs busy; returns the stop. */
export function startScheduler(deps: SchedulerDeps): () => void {
  const { store, port, autopilot, now } = deps;
  const watches = new Map<string, Watch>();
  let disposed = false;
  const warn = (what: string, runId?: string | null) => failed(runId, what);
  const why = (e: unknown) => (e instanceof Error ? e.message : String(e));

  const watchOf = (runId: string): Watch => {
    let w = watches.get(runId);
    if (!w) {
      w = { state: null, ignore: null, blocked: new Map(), covered: new Set(), idleSince: null, idleTold: false, doneTold: null, doneWaits: false, paused: null, retries: new Map(), gone: new Map(), closed: new Set(), nothingTraced: null, timer: null, checking: false, again: false };
      watches.set(runId, w);
    }
    return w;
  };
  const forget = (runId: string) => {
    watches.get(runId)?.timer?.();
    watches.delete(runId);
  };

  const sessionPhase = (id: string) => port.listSessions().find((s) => s.id === id)?.phase;
  /** A session that isn't up: closed, gone, or never seen since a restart. */
  const dead = (id: string) => {
    const p = sessionPhase(id);
    return !p || p === "offline" || p === "ended";
  };

  // ── the run's state ──

  /** Stop: every worker's turn interrupted, its shepherd held. */
  async function stopWorkers(runId: string) {
    for (const t of await store.tasks(runId)) {
      if (t.state !== "running" || !t.session) continue;
      try {
        if (autopilot.get(t.session)?.state === "running") autopilot.pause(t.session, "the run was stopped");
        if (sessionPhase(t.session) === "working") port.interruptSession(t.session);
      } catch (e) {
        warn(`"${t.title}" wasn't stopped`, runId)(e);
      }
    }
  }

  /** Continue: each worker its correction, or "carry on". A worker waiting on you
   *  goes on only with a correction; a dropped task's isn't resumed. */
  async function continueWorkers(runId: string) {
    const corrections = store.settings(runId).corrections;
    // Only those read here: one drafted meanwhile waits for the next Continue.
    if (Object.keys(corrections).length)
      await store.setSettings(runId, (now) => ({ corrections: Object.fromEntries(Object.entries(now.corrections).filter(([k, v]) => corrections[k] !== v)) }));
    let carried = 0;
    const corrected: string[] = [];
    const resumed: string[] = [];
    for (const t of await store.tasks(runId)) {
      if (!t.session || !ACTIVE_STATES.includes(t.state)) continue;
      // Its session died with the app (or a reload): resumed in place first (AM7.4).
      let woke = false;
      // Taken off the rail meanwhile: brought back from its conversation instead.
      if ((t.state === "running" || t.state === "blocked") && !t.machine && deps.revive && !port.listSessions().some((x) => x.id === t.session)) {
        try {
          const { how } = await deps.revive(runId, t.id);
          trace(runId, "session", { action: "revive", why: "off the rail at Continue", taskId: t.id, session: t.session });
          await store.post({ runId, taskId: t.id, kind: "problem", author: "system", body: `"${t.title}"'s session had been closed from the rail: ${how}.` });
        } catch (e) {
          await store.post({ runId, taskId: t.id, kind: "problem", author: "system", body: `"${t.title}"'s session had been closed from the rail, and it couldn't be brought back: ${why(e)}.` }).catch(() => {});
        }
        continue;
      }
      if (dead(t.session)) {
        if (!port.resumeWorker) continue;
        try {
          await port.resumeWorker(t.session);
          woke = true;
          resumed.push(t.title);
          trace(runId, "session", { action: "resume", why: "dead at Continue", taskId: t.id, session: t.session, state: t.state });
        } catch (e) {
          trace(runId, "session", { action: "resume", why: "dead at Continue", taskId: t.id, session: t.session, error: why(e) });
          await store
            .post({
              runId,
              taskId: t.id,
              kind: "problem",
              author: "system",
              body: `"${t.title}"'s session couldn't be resumed: ${why(e)}. To get it going now: open it from the rail and resume it (Ctrl+Shift+R), then press Continue again; or tell the orchestrator to requeue it (its work stays on ${t.branch ?? "its branch"}).`,
            })
            .catch(() => {});
          continue;
        }
      }
      // A landing the app's closing cut off: landed again from the start.
      if (t.state === "landing") {
        if (deps.land && !deps.landing?.(t.id)) {
          trace(runId, "landing", { step: "again", why: "cut off (found at Continue)", taskId: t.id });
          void deps.land(runId, t.id).catch(async (e: unknown) => {
            trace(runId, "error", { what: "a cut-off landing didn't start again", taskId: t.id, error: why(e) });
            await store.post({ runId, taskId: t.id, kind: "problem", author: "system", body: `"${t.title}"'s landing didn't start again: ${why(e)}.` }).catch(() => {});
          });
        }
        continue;
      }
      const text = corrections[t.id]?.trim();
      if (t.state === "blocked" && !text) continue;
      const prompt = text || (woke ? RESUMED : CARRY_ON);
      try {
        if (autopilot.get(t.session)?.state === "paused") await autopilot.resume(t.session, { prompt });
        else await port.sendPrompt(t.session, prompt);
        if (t.state === "blocked") await store.putTask({ ...t, state: "running", why: "Continue sent your correction" });
        if (text) corrected.push(t.title);
        else carried += 1;
      } catch (e) {
        trace(runId, "error", { what: "a task didn't go on at Continue", taskId: t.id, session: t.session, error: why(e) });
        await store.post({ runId, taskId: t.id, kind: "problem", author: "system", body: `"${t.title}" didn't go on at Continue: ${why(e)}.` }).catch(() => {});
      }
    }
    if (resumed.length)
      await store.post({ runId, kind: "news", author: "system", body: `Resumed the sessions that had closed: ${resumed.map((t) => `"${t}"`).join(", ")}.` });
    if (corrected.length)
      await store.post({
        runId,
        kind: "news",
        author: "system",
        body: `Your corrections went to ${corrected.map((t) => `"${t}"`).join(", ")}${carried ? `; ${plural(carried, "other worker")} carried on` : ""}.`,
      });
  }

  /** Turn Off letting the steps finish: each shepherd ends after its step. */
  async function lastSteps(runId: string) {
    for (const t of await store.tasks(runId)) if (t.session && ACTIVE_STATES.includes(t.state)) autopilot.tune(t.session, { lastStep: true });
  }

  /** The run is off: its shepherds stop (the sessions stay), and its report is written. */
  async function turnedOff(runId: string) {
    const tasks = await store.tasks(runId);
    for (const t of tasks) {
      if (!t.session || !ACTIVE_STATES.includes(t.state)) continue;
      try {
        if ((autopilot.get(t.session)?.state ?? "stopped") !== "stopped") autopilot.stop(t.session, "the run was turned off");
        if (t.state === "running" && sessionPhase(t.session) === "working") port.interruptSession(t.session);
      } catch (e) {
        warn(`"${t.title}" wasn't stopped at Turn Off`, runId)(e);
      }
    }
    const reason = store.run(runId)?.endReason;
    await report(runId, tasks, !reason || reason === "you" ? "you turned it off" : reason);
    // Its numbers (AM7.1), before the cleanup's section.
    await recordNumbers(store, deps.files, REPORT, runId, now()).catch(warn("the run's numbers weren't recorded", runId));
    await deps.cleanUp?.(runId).catch(warn("the run's cleanup failed", runId));
    await deps.diagnostics?.(runId).catch(warn("the run's diagnostics file wasn't written", runId));
  }

  /** The report, unless the orchestrator wrote one. */
  async function report(runId: string, tasks: readonly Task[], reason: string) {
    if ((await deps.files.read(runId, REPORT).catch(() => null)) !== null) return;
    const text = finalReport(tasks, reason, deps.machineName);
    await deps.files.write(runId, REPORT, `${text}\n`);
    await store.post({ runId, kind: "report", author: "system", body: text });
  }

  async function finish(runId: string, reason: string) {
    await report(runId, await store.tasks(runId), reason);
    await store.act(runId, "off", reason);
  }

  async function runChanged(r: Run) {
    const w = watchOf(r.id);
    const was = w.state;
    w.state = r.state;
    const ignore = store.settings(r.id).ignoreLimits;
    const ignoreWas = w.ignore;
    w.ignore = ignore;
    // First seen (a restart, or a new run): nothing to carry out.
    if (was === null) return void check(r.id);
    if (r.state === "off") {
      forget(r.id);
      if (was !== "off") await turnedOff(r.id);
      return;
    }
    if (ignoreWas !== null && ignoreWas !== ignore)
      for (const t of await store.tasks(r.id)) if (t.session && ACTIVE_STATES.includes(t.state)) autopilot.tune(t.session, { ignoreLimits: shepherdLimits(ignore) });
    if (was !== r.state) {
      if (r.state === "paused") await stopWorkers(r.id);
      else if (was === "paused") await continueWorkers(r.id);
      if (r.state === "finishing") await lastSteps(r.id);
    }
    void check(r.id);
  }

  // ── keeping busy ──

  function arm(runId: string, ms: number) {
    const w = watchOf(runId);
    w.timer?.();
    w.timer = deps.later(Math.max(0, ms), () => {
      w.timer = null;
      void check(runId);
    });
  }

  /** Look at the run and do what's due; one look at a time per run. */
  async function check(runId: string): Promise<void> {
    if (disposed) return;
    const w = watchOf(runId);
    if (w.checking) {
      w.again = true;
      return;
    }
    w.checking = true;
    try {
      await look(runId, w);
    } catch (e) {
      warn("a run's scheduler check failed", runId)(e);
    } finally {
      w.checking = false;
    }
    if (w.again && !disposed && watches.has(runId)) {
      w.again = false;
      return check(runId);
    }
  }

  async function look(runId: string, w: Watch) {
    const run = store.run(runId);
    if (!run || run.state === "off") return forget(runId);
    const t = now();
    let tasks = await store.tasks(runId);
    for (const id of [...w.blocked.keys()])
      if (!tasks.some((x) => x.id === id && x.state === "blocked")) {
        w.blocked.delete(id);
        w.covered.delete(id);
      }
    for (const x of tasks) if (x.state === "blocked" && !w.blocked.has(x.id)) w.blocked.set(x.id, t);
    // A finished task's session only holds its slot and a place on the rail: once
    // it's at rest it's closed and taken off the rail (AM7.4). One closed already
    // (by an earlier app, or by hand) is taken off too. Its transcript stays on the
    // run for the history, and its branch and slot are left as they are.
    if (port.stopSession || port.killSession)
      for (const x of tasks)
        if ((x.state === "landed" || x.state === "dropped") && x.session && !w.closed.has(x.session) && !tasks.some((y) => y.session === x.session && ACTIVE_STATES.includes(y.state))) {
          const s = port.listSessions().find((y) => y.id === x.session);
          if (!s || !RESTING.includes(s.phase)) continue;
          w.closed.add(x.session);
          trace(runId, "session", { action: port.killSession ? "remove" : "close", why: `leftover of a ${x.state} task`, taskId: x.id, session: x.session, phase: s.phase });
          const kept = s.transcript;
          if (kept && !store.settings(runId).transcripts[x.id])
            await store.setSettings(runId, (now) => ({ transcripts: { ...now.transcripts, [x.id]: kept } })).catch(warn("a worker's transcript wasn't recorded", runId));
          try {
            if (port.killSession) await port.killSession(x.session);
            else if (s.phase === "idle" || s.phase === "done") port.stopSession!(x.session);
          } catch (e) {
            // Can't come off the rail (a remote tmux session): closed at least.
            if (s.phase === "idle" || s.phase === "done") port.stopSession?.(x.session);
            warn(`"${x.title}"'s session wasn't taken off the rail`, runId)(e);
          }
        }
    // A live task's session taken off the rail (closed from the rail by hand, so
    // resume has nothing to bring back): its worker comes back from its recorded
    // conversation in its slot, else it's queued again. Not while stopped
    // (Continue brings it), and only for this machine's workers.
    const listed = port.listSessions();
    for (const x of tasks) {
      if (x.state !== "running" && x.state !== "blocked") continue;
      const s = x.session ? listed.find((y) => y.id === x.session) : null;
      const kept = s?.transcript;
      if (kept && store.settings(runId).transcripts[x.id] !== kept)
        await store.setSettings(runId, (now) => ({ transcripts: { ...now.transcripts, [x.id]: kept } })).catch(warn("a worker's transcript wasn't recorded", runId));
    }
    for (const id of [...w.gone.keys()]) if (!tasks.some((x) => x.id === id && (x.state === "running" || x.state === "blocked"))) w.gone.delete(id);
    if (deps.revive && run.state !== "paused" && listed.length)
      for (const x of tasks) {
        if ((x.state !== "running" && x.state !== "blocked") || !x.session || x.machine || listed.some((y) => y.id === x.session)) {
          w.gone.delete(x.id);
          continue;
        }
        const since = w.gone.get(x.id);
        if (since === undefined) {
          w.gone.set(x.id, t);
          continue;
        }
        if (t - since < GONE_MS) continue;
        w.gone.delete(x.id);
        trace(runId, "session", { action: "revive", why: "a live task's session is off the rail", taskId: x.id, session: x.session });
        try {
          const { how } = await deps.revive(runId, x.id);
          await store.post({ runId, taskId: x.id, kind: "problem", author: "system", body: `"${x.title}"'s session was closed from the rail while it worked: ${how}.` });
          await store.tell(runId, "worker_revived", { taskId: x.id, how });
        } catch (e) {
          await store.post({ runId, taskId: x.id, kind: "problem", author: "system", body: `"${x.title}"'s session was closed from the rail while it worked, and it couldn't be brought back: ${why(e)}.` }).catch(() => {});
        }
        tasks = await store.tasks(runId);
      }
    // Stopped: nothing moves, the minute included.
    if (run.state === "paused") {
      w.timer?.();
      w.timer = null;
      for (const id of w.blocked.keys()) w.blocked.set(id, t);
      w.idleSince = null;
      return;
    }
    if (run.state === "finishing") {
      if (!tasks.some((x) => ACTIVE_STATES.includes(x.state))) await finish(runId, "it was turned off once the running steps finished");
      return;
    }
    let settings = store.settings(runId);
    const limits = await deps.limits().catch(() => null);
    const line = pastPauseLine(limits, t, settings.ignoreLimits);
    if (line && !w.paused)
      await store.post({ runId, kind: "limits", author: "system", body: `The run pauses for your subscription: ${line.why}. Nothing new starts and the workers wait; it picks up at ${hhmm(line.until)}.` });
    else if (!line && w.paused) await store.post({ runId, kind: "limits", author: "system", body: "Your subscription's limits are under the line again: the run picks up." });
    if (!!line !== !!w.paused) await store.tell(runId, "limits", line ? { paused: true, why: line.why, until: line.until } : { paused: false });
    w.paused = line;
    if (line) return arm(runId, Math.min(LIMITS_POLL_MS, line.until - t));

    // The checkbox: the brief is done once every task of it is over.
    const live = tasks.some((x) => ACTIVE_STATES.includes(x.state));
    if (run.stopWhenDone && tasks.length && !live && !tasks.some((x) => x.state === "queued" && YOURS.has(x.source))) {
      // Decisions still open: the run doesn't end on them. It waits for the
      // answers (a decision's change looks again), and the grace starts over once
      // the last is in, for what they ask for to be carried out first.
      const open = (await store.decisions(runId, true)).length;
      if (open) {
        w.doneTold = null;
        if (!w.doneWaits) {
          w.doneWaits = true;
          await store.tell(runId, "brief_done", { open });
        }
        return arm(runId, LIMITS_POLL_MS);
      }
      w.doneWaits = false;
      if (w.doneTold === null) {
        w.doneTold = t;
        await store.tell(runId, "brief_done", {});
      } else if (t - w.doneTold >= FINISH_GRACE_MS && !deps.thinking(runId)) return finish(runId, "its brief is done");
      return arm(runId, Math.min(LIMITS_POLL_MS, Math.max(0, w.doneTold + FINISH_GRACE_MS - t)));
    }
    w.doneTold = null;
    w.doneWaits = false;

    // Starts that failed are tried again after their wait (AM7.4).
    for (const id of [...w.retries.keys()]) if (!tasks.some((x) => x.id === id && x.state === "queued")) w.retries.delete(id);
    const skip = new Set([...w.retries].filter(([, r]) => r.at > t).map(([id]) => id));

    // The one-minute rule.
    const busy = tasks.filter((x) => BUSY_STATES.includes(x.state)).length;
    if (busy) {
      w.idleSince = null;
      w.idleTold = false;
    } else w.idleSince ??= t;
    const waited = [...w.blocked].filter(([id, since]) => !w.covered.has(id) && t - since >= ONE_MINUTE).map(([id]) => tasks.find((x) => x.id === id)!);
    const idle = busy === 0 && w.idleSince !== null && t - w.idleSince >= ONE_MINUTE;
    const wanted = waited.length || (idle ? 1 : 0);
    // The orchestrator may be starting work itself: it goes first.
    if (wanted && !deps.thinking(runId)) {
      const ctx = { limits, at: t, stopWhenDone: run.stopWhenDone, skip };
      let started = 0;
      let waits = 0;
      for (let i = 0; i < wanted; i++) {
        const next = nextTask(tasks, settings, ctx);
        if (!next) break;
        const blocked = waited[i];
        const because = blocked ? `"${blocked.title}" has waited on you for a minute` : "no worker was busy for a minute";
        try {
          await deps.startWorker(runId, next.id);
        } catch (e) {
          // It waits for its machine now (posted): the next in the queue instead.
          if (isWaits(e) && waits++ < 20) {
            trace(runId, "schedule", { action: "waits", taskId: next.id, why: why(e) });
            tasks = await store.tasks(runId);
            settings = store.settings(runId);
            i--;
            continue;
          }
          // Back in the queue, tried again later; posted once per reason, not per try.
          const was = w.retries.get(next.id);
          const n = (was?.n ?? 0) + 1;
          const wait = Math.min(START_RETRY_MAX_MS, START_RETRY_MS * 2 ** (n - 1));
          const reason = why(e);
          w.retries.set(next.id, { at: t + wait, n, why: reason });
          trace(runId, "schedule", { action: "start failed", taskId: next.id, tries: n, retryInMs: wait, why: reason });
          skip.add(next.id);
          if (was?.why !== reason)
            await store
              .post({ runId, taskId: next.id, kind: "problem", author: "system", body: `"${next.title}" didn't start: ${reason}. It stays queued and is tried again in ${Math.round(wait / 1000)} s, then less often.` })
              .catch(() => {});
          tasks = await store.tasks(runId);
          i--;
          if (waits++ >= 20) break;
          continue;
        }
        started += 1;
        trace(runId, "schedule", { action: "started", taskId: next.id, why: because });
        if (blocked) w.covered.add(blocked.id);
        await store.post({ runId, taskId: next.id, kind: "news", author: "system", body: `${because[0].toUpperCase()}${because.slice(1)}: started "${next.title}", next in the queue.` });
        await store.tell(runId, "worker_started", { taskId: next.id, why: because });
        tasks = await store.tasks(runId);
      }
      // Nothing to start: past its brief, the orchestrator queues the next work.
      // Traced once per stretch (the look repeats while nothing changes).
      const nothing = started ? null : [...skip].sort().join(",");
      if (nothing !== null && nothing !== w.nothingTraced) trace(runId, "schedule", { action: "nothing to start", wanted, skipped: [...skip] });
      w.nothingTraced = nothing;
      if (!started && !run.stopWhenDone && !w.idleTold) {
        w.idleTold = true;
        await store.tell(runId, "idle", { waiting: waited.map((x) => x.id) });
      }
    }
    // The next look: the next minute that comes due, else the limits' poll.
    const dues = [...w.blocked].filter(([id]) => !w.covered.has(id)).map(([, since]) => since + ONE_MINUTE);
    for (const r of w.retries.values()) dues.push(r.at);
    for (const since of w.gone.values()) dues.push(since + GONE_MS);
    if (busy === 0 && w.idleSince !== null) dues.push(w.idleSince + ONE_MINUTE);
    const soonest = Math.min(LIMITS_POLL_MS, ...dues.filter((d) => d > t).map((d) => d - t));
    // Due already but the orchestrator is thinking: look again shortly.
    arm(runId, wanted && deps.thinking(runId) ? Math.min(soonest, 15_000) : soonest);
  }

  const off = store.subscribe((c) => {
    if (disposed) return;
    if (c.kind === "run") return void runChanged(c.run).catch(warn("a run's change wasn't carried out", c.run.id));
    if (c.kind === "task" && watches.has(c.task.runId)) void check(c.task.runId);
    // An answered decision may be what a done brief waits for.
    if (c.kind === "decision" && watches.has(c.decision.runId)) void check(c.decision.runId);
  });

  // Runs going on from before (a restart): seen as they are, then watched.
  for (const r of store.runs()) if (r.state !== "off") void runChanged(r).catch(warn("a run wasn't watched", r.id));

  return () => {
    disposed = true;
    off();
    for (const id of [...watches.keys()]) forget(id);
  };
}
