// Putting a run's task into a worker (autonomous plan AM2.1). A worker is an
// ordinary Claude Code session, started in the background in one of the project's
// slots: long-lived worktrees named `<project>-slot-<n>`, reused task after task so
// their builds stay warm (`port.startWorker` resets one to the target branch).
//
// The rules here are the run's, checked before anything starts:
// - only a running run starts work (not a stopped one, and not one finishing);
// - at most `ceiling` workers at once; a worker blocked on your answer counts
//   toward none;
// - a slot is never held by two of the run's active tasks;
// - two active tasks never share an exclusive resource (a dev server port, a
//   device), so the tasks that need one run one after another.
//
// Starts are serialised per run, so two at once can't pick the same slot. The task
// is marked running (with its slot) before the session starts and put back if the
// start fails.

import type { WorkbenchPort } from "../assistant/port";
import type { Task, TaskState } from "../ipc/autonomous";
import { runSettings, type RunSettings } from "./settings";
import type { RunStore } from "./store";

export type WorkerPort = Pick<WorkbenchPort, "startWorker" | "listProjects">;

/** A task in these states holds its slot and its resources. */
export const ACTIVE_STATES: readonly TaskState[] = ["running", "blocked", "landing"];
/** These count toward the ceiling: a worker blocked on you counts toward none. */
const BUSY_STATES: readonly TaskState[] = ["running", "landing"];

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

/** Why `task` can't start now beside the run's other `tasks`, or null. */
export function cantStart(task: Task, tasks: Task[], settings: RunSettings): string | null {
  if (task.state !== "queued") return `it is ${task.state}, not queued`;
  const busy = tasks.filter((t) => t.id !== task.id && BUSY_STATES.includes(t.state)).length;
  if (busy >= settings.ceiling) return `the run is at its ceiling of ${settings.ceiling} workers`;
  for (const need of task.needs) {
    const holder = tasks.find((t) => t.id !== task.id && ACTIVE_STATES.includes(t.state) && t.needs.includes(need));
    if (holder) return `"${need}" is in use by "${holder.title}"`;
  }
  return null;
}

/** The lowest-numbered slot none of the run's active tasks holds: the lowest are
 *  the ones made before, so the warmest. (Workers blocked on you keep theirs, so
 *  a run can hold more slots than its ceiling.) */
export function freeSlot(rootPath: string, tasks: Task[]): string {
  const held = new Set(tasks.filter((t) => ACTIVE_STATES.includes(t.state)).map((t) => t.slot));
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
}

export interface WorkerDeps {
  store: RunStore;
  port: WorkerPort;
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
  const why = cantStart(task, tasks, settings);
  if (why) throw new Error(`"${task.title}" can't start: ${why}`);
  let slot = opts.slot;
  if (slot) {
    const holder = tasks.find((t) => t.slot === slot && ACTIVE_STATES.includes(t.state));
    if (holder) throw new Error(`slot ${slot} is in use by "${holder.title}"`);
  } else slot = freeSlot(project.rootPath, tasks);
  const model = opts.model ?? task.model ?? settings.model;
  const effort = opts.effort ?? task.effort ?? settings.effort;
  const branch = taskBranch(runId, taskId);

  // Held before the session starts, so the next start sees the slot taken.
  const held = await store.putTask({ ...task, state: "running", slot, branch, model, effort, started: now(), session: null });
  let made: Awaited<ReturnType<WorkerPort["startWorker"]>>;
  try {
    made = await port.startWorker({
      projectId: run.projectId,
      runId,
      taskId,
      title: task.title.slice(0, 80),
      slot,
      branch,
      base: settings.target,
      model,
      effort,
      prompt: opts.prompt?.trim() || taskPrompt(task),
    });
  } catch (e) {
    await store.putTask(task).catch(() => {});
    throw e;
  }
  const saved = await store.putTask({ ...held, session: made.id });
  // The run's slots, and the branch its tasks land on (where the first started).
  const patch: Partial<RunSettings> = {};
  if (!settings.slots.includes(slot)) patch.slots = [...settings.slots, slot];
  if (!settings.target) patch.target = made.slot.base;
  if (Object.keys(patch).length) await store.setSettings(runId, patch);
  await store.post({ runId, taskId, kind: "started", author: "system", body: `Started "${task.title}" in ${slot} (${model} · ${effort}).` });
  if (made.message) await store.post({ runId, taskId, kind: "problem", author: "system", body: made.message });
  await store.log(runId, "worker_started", { taskId, session: made.id, slot, branch, model, effort, created: made.slot.created });
  return saved;
}
