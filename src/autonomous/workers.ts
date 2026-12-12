// Putting a run's task into a worker (autonomous plan AM2.1). A worker is an
// ordinary Claude Code session, started in the background in one of the project's
// slots: long-lived worktrees named `<project>-slot-<n>`, reused task after task so
// their builds stay warm (`port.startWorker` resets one to the target branch).
//
// The rules here are the run's, checked before anything starts:
// - only a running run starts work (not a stopped one, and not one finishing);
// - the run's numbers, its throttle and its pause line (`scheduler.ts`); a worker
//   blocked on your answer counts toward none;
// - a slot is never held by two of the run's active tasks;
// - two active tasks never share an exclusive resource (a dev server port, a
//   device), so the tasks that need one run one after another.
//
// Starts are serialised per run, so two at once can't pick the same slot. The task
// is marked running (with its slot) before the session starts and put back if the
// start fails.
//
// A task with a machine (AM6.4, `away.ts`) starts there: in a slot of that
// machine's copy of the project, from the home target sent there first as
// `agent/<run>-home`. Slots and exclusive resources are each machine's own.
//
// A task with no machine starts at the run's home, which can be another machine
// than Duck's (AM6.7): the port takes the start there by the project's id.

import type { WorkbenchPort } from "../assistant/port";
import type { Task } from "../ipc/autonomous";
import type { RateLimits } from "../ipc/usageLimits";
import { homeBranch, NO_MACHINES, placeOf, runMachines, sendBranch, type BranchPort, type RunMachines } from "./away";
import { ACTIVE_STATES, cantStart, sameMachine } from "./scheduler";
import { runSettings, type RunSettings } from "./settings";
import type { RunStore } from "./store";
import { errorText, failed, trace } from "./trace";

export { ACTIVE_STATES, cantStart, sameMachine };

export type WorkerPort = Pick<WorkbenchPort, "startWorker" | "listProjects"> &
  BranchPort &
  Partial<Pick<WorkbenchPort, "listSessions" | "stopSession" | "killSession">>;

/** A task whose work is over: its session, if still up, only holds its slot. */
export const OVER_STATES: readonly Task["state"][] = ["landed", "dropped"];

/** Whether a session is up (not closed, not gone). */
const up = (port: WorkerPort, id: string | null) => {
  if (!id || !port.listSessions) return false;
  const phase = port.listSessions().find((s) => s.id === id)?.phase;
  return !!phase && phase !== "offline" && phase !== "ended";
};

/** Close a session and take it off the rail (its slot and branch stay); closed at
 *  least when it can't come off (a remote tmux session). */
async function offRail(port: WorkerPort, id: string): Promise<void> {
  try {
    if (port.killSession) return await port.killSession(id);
  } catch {
    // Closed below instead.
  }
  if (up(port, id)) port.stopSession?.(id);
}

/** The sessions of a machine's tasks that are over but still up, in their slots:
 *  closed before a slot is taken (AM7.4), so a finished worker never holds one. */
export function leftovers(port: WorkerPort, tasks: readonly Task[]): Task[] {
  const live = new Set(tasks.filter((t) => ACTIVE_STATES.includes(t.state)).map((t) => t.session));
  return tasks.filter((t) => OVER_STATES.includes(t.state) && t.session && t.slot && !live.has(t.session) && up(port, t.session));
}

/** The slot `n` of a project: a folder named after the project's own. */
export function slotName(rootPath: string, n: number): string {
  const folder = rootPath.replace(/[\\/]+$/, "").split(/[\\/]/).pop() ?? "";
  const slug =
    folder
      .toLowerCase()
      .replace(/[^a-z0-9_]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 40) || "project";
  return `${slug}-slot-${n}`;
}

/** The branch a task works on in its slot. */
export function taskBranch(runId: string, taskId: string): string {
  return `agent/${runId}-${taskId}`;
}

/** The lowest-numbered slot none of the run's active tasks holds: the lowest are
 *  the ones made before, so the warmest. (Workers blocked on you keep theirs, so
 *  a run can hold more slots than its ceiling.) `tasks` are one machine's. */
export function freeSlot(rootPath: string, tasks: Task[], alsoHeld: readonly string[] = []): string {
  const held = new Set([...tasks.filter((t) => ACTIVE_STATES.includes(t.state)).map((t) => t.slot), ...alsoHeld]);
  for (let n = 1; ; n++) {
    const name = slotName(rootPath, n);
    if (!held.has(name)) return name;
  }
}

/** The worker's first prompt when none is given: the task as written. */
export function taskPrompt(task: Task): string {
  return task.body.trim() ? `${task.title}\n\n${task.body.trim()}` : task.title;
}

export interface StartOptions {
  /** The worker's first prompt; the task's title and body when absent. */
  prompt?: string;
  model?: string;
  effort?: string;
  /** A slot by name; the lowest free one when absent. */
  slot?: string;
  /** A conversation of Claude Code's to resume in the slot instead of a fresh one
   *  (a worker whose session was taken off the rail): give its own `slot` too,
   *  where that conversation was had. */
  resume?: string;
}

/** Slots a start passed over (uncommitted changes there), posted once per run. */
const passedOver = new WeakMap<RunStore, Set<string>>();

/** The message of a slot that has uncommitted changes on another branch. */
const DIRTY = /^slot \S+ has uncommitted changes/;

export interface WorkerDeps {
  store: RunStore;
  port: WorkerPort;
  /** The subscription's windows: the chosen work's throttle and the pause line. */
  limits?: () => Promise<RateLimits | null>;
  /** The user's other machines (AM6.4); none when absent. */
  machines?: RunMachines;
  now?: () => number;
}

/** Starts in flight, per run. */
const starting = new Map<string, Promise<unknown>>();

/** Put the queued task `taskId` of run `runId` into a worker session in a slot.
 *  Resolves with the task as it now stands (running, with its slot, branch and
 *  session); throws, saying why, when it can't start. */
export function startTaskWorker(deps: WorkerDeps, runId: string, taskId: string, opts: StartOptions = {}): Promise<Task> {
  const prior = starting.get(runId) ?? Promise.resolve();
  const next = prior.catch(() => {}).then(() => start(deps, runId, taskId, opts));
  starting.set(runId, next);
  void next.finally(() => {
    if (starting.get(runId) === next) starting.delete(runId);
  }).catch(() => {});
  return next;
}

async function start(deps: WorkerDeps, runId: string, taskId: string, opts: StartOptions): Promise<Task> {
  const { store, port } = deps;
  const now = deps.now ?? Date.now;
  const run = store.run(runId);
  if (!run) throw new Error(`there is no run ${runId}`);
  if (run.state !== "running") throw new Error(`the run is ${run.state}: nothing new starts`);
  const project = port.listProjects().find((p) => p.id === run.projectId);
  if (!project) throw new Error("the run's project is gone");
  if (project.remote) throw new Error("a run's workers work on this machine's projects only");
  const settings = runSettings(run.settings);
  const tasks = await store.tasks(runId);
  const task = tasks.find((t) => t.id === taskId);
  if (!task) throw new Error(`there is no task ${taskId} in this run`);
  const limits = deps.limits ? await deps.limits().catch(() => null) : null;
  const why = cantStart(task, tasks, settings, { limits, at: now(), stopWhenDone: run.stopWhenDone });
  if (why) throw new Error(`"${task.title}" can't start: ${why}`);
  // Its machine's copy of the project: refused, saying why, when that machine
  // isn't connected or hasn't the project.
  const place = placeOf(runMachines(deps.machines ?? NO_MACHINES, settings.home), project, task);
  const there = tasks.filter((t) => sameMachine(t, task));
  // A failed task's session still up keeps its slot: its work is there to look at.
  const kept = there.filter((t) => t.state === "failed" && t.slot && up(port, t.session)).map((t) => t.slot!);
  const model = opts.model ?? task.model ?? settings.model;
  const effort = opts.effort ?? task.effort ?? settings.effort;
  // Its own branch, or the unfinished one it carries on (AM7.3).
  const branch = task.branch ?? taskBranch(runId, taskId);
  // Another machine starts from the home target, sent there first.
  let base = settings.target;
  let target = settings.target;
  if (place.machine) {
    const sent = await sendBranch(port, run.projectId, place.projectId, settings.target, homeBranch(runId));
    base = homeBranch(runId);
    target = sent.branch;
  }

  // A slot it chose (not one asked for) with uncommitted changes on another
  // branch, left by hand, is passed over for the next free one.
  const dirty: string[] = [];
  let slot: string;
  let held: Task;
  let made: Awaited<ReturnType<WorkerPort["startWorker"]>>;
  for (;;) {
    const chosen = !opts.slot;
    if (opts.slot) {
      slot = opts.slot;
      const holder = there.find((t) => t.slot === slot && ACTIVE_STATES.includes(t.state));
      if (holder) throw new Error(`slot ${slot} is in use by "${holder.title}"`);
    } else if (task.slot && !dirty.includes(task.slot) && !there.some((t) => t.id !== task.id && t.slot === task.slot && ACTIVE_STATES.includes(t.state)) && !kept.includes(task.slot)) {
      // Started before (a requeue): its own slot, where its branch is out (AM7.4).
      slot = task.slot;
    } else slot = freeSlot(place.rootPath, there, [...kept, ...dirty]);
    // A finished task's session still in the slot goes first (AM7.4).
    for (const old of leftovers(port, there).filter((t) => t.slot === slot)) {
      trace(runId, "session", { action: "close", why: `leftover in ${slot}, before "${task.title}" starts there`, taskId: old.id, session: old.session });
      await offRail(port, old.session!);
    }
    // Held before the session starts, so the next start sees the slot taken.
    held = await store.putTask({ ...task, state: "running", slot, branch, model, effort, started: now(), session: null, why: "starting a worker" });
    try {
      made = await port.startWorker({
        projectId: place.projectId,
        runId,
        taskId,
        title: task.title.slice(0, 80),
        slot,
        branch,
        base,
        model,
        effort,
        prompt: opts.prompt?.trim() || taskPrompt(task),
        ...(opts.resume && { resume: opts.resume }),
      });
      break;
    } catch (e) {
      await store.putTask({ ...task, why: `its start failed: ${errorText(e)}` }).catch(failed(runId, "a task whose start failed wasn't put back", { taskId }));
      if (chosen && DIRTY.test(errorText(e)) && dirty.length < 8) {
        dirty.push(slot);
        trace(runId, "schedule", { action: "slot passed over", slot, taskId, why: errorText(e) });
        const key = `${runId}:${place.machine?.id ?? ""}:${slot}`;
        const posted = passedOver.get(store) ?? new Set<string>();
        passedOver.set(store, posted);
        if (!posted.has(key)) {
          posted.add(key);
          await store
            .post({ runId, taskId, kind: "problem", author: "system", body: `${slot} has uncommitted changes that aren't a worker's, so new tasks start in other slots until it's clean: ${errorText(e).replace(/^slot \S+ has uncommitted changes:\s*/, "")}` })
            .catch(() => {});
        }
        continue;
      }
      throw e;
    }
  }
  const saved = await store.putTask({ ...held, session: made.id });
  // Its earlier session (a requeue, or a start that failed after its session was
  // made), closed and no other task's, comes off the rail: this one replaces it.
  const before = task.session;
  if (before && before !== made.id && !up(port, before) && !tasks.some((t) => t.id !== task.id && t.session === before) && port.listSessions?.().some((x) => x.id === before)) {
    trace(runId, "session", { action: "remove", why: `"${task.title}"'s earlier session, replaced`, taskId, session: before });
    await offRail(port, before);
  }
  // The run's slots (home's), and the branch its tasks land on (where the first
  // started). Worked out from the settings as they are when written: workers
  // start side by side, and each one's settings read above are from before the
  // others wrote theirs.
  const machine = place.machine;
  const landOn = machine ? target : made.slot.base;
  await store.setSettings(runId, (now) => {
    const patch: Partial<RunSettings> = {};
    if (!machine && !now.slots.includes(slot)) patch.slots = [...now.slots, slot];
    // Another machine's, for the cleanup there when the run ends (AM6.5).
    const awaySlots = machine ? (now.slotsAway[machine.id] ?? []) : [];
    if (machine && !awaySlots.includes(slot)) patch.slotsAway = { ...now.slotsAway, [machine.id]: [...awaySlots, slot] };
    if (!now.target && landOn) patch.target = landOn;
    return patch;
  });
  const on = place.machine ? ` on ${place.machine.name}` : "";
  await store.post({ runId, taskId, kind: "started", author: "system", body: `Started "${task.title}"${on} in ${slot} (${model} · ${effort}).` });
  if (made.message) await store.post({ runId, taskId, kind: "problem", author: "system", body: made.message });
  await store.log(runId, "worker_started", { taskId, session: made.id, slot, branch, model, effort, created: made.slot.created, ...(place.machine && { machine: place.machine.id }) });
  return saved;
}
