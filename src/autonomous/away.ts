// Tasks on your other machines (autonomous plan AM6.4, "Which machine does the
// work"). A run lives on its home machine: the one it was turned on at, which holds
// its store, its orchestrator and its target branch. A task runs at home unless you
// name another machine for it, in words (the orchestrator's `add_task` /
// `update_task`, which only follow the user's) or from its machine chip's menu.
//
// - **Where:** the run's project on that machine is the same repo by its git
//   remote, else the one project of the same name, looked up when the task starts.
// - **From what:** the home target goes there first, as a bundle of what that repo
//   lacks, into the branch `agent/<run>-home`: the worker's slot starts from it, and
//   its landing rebases onto it (sent again then). Nothing goes through origin.
// - **Landing:** the finished branch comes home the same way, into the task's own
//   branch name, and the home target is fast-forwarded to it under the land lock.
//
// The machines are the fleet's: the ones connected to this machine (Duck's main
// holds a link to each), with the projects each one shows. A machine that's off
// waits for AM6.5; here it's refused with the reason.

import type { ProjectRef, WorkbenchPort } from "../assistant/port";
import type { Task } from "../ipc/autonomous";
import type { RunStore } from "./store";

/** A machine of the fleet, by its fleet id and its name. */
export interface MachineRef {
  id: string;
  name: string;
}

/** A connected machine and the projects it shows. */
export interface ConnectedMachine extends MachineRef {
  projects: ProjectRef[];
}

/** The user's machines, as a run at home sees them. */
export interface RunMachines {
  /** This machine: every run's home here. Null when there's no fleet. */
  home(): MachineRef | null;
  /** The other machines connected to this one now, with their projects. */
  connected(): ConnectedMachine[];
  /** A machine's name by its id, connected or not (the fleet's members). */
  name(id: string): string | null;
}

export const NO_MACHINES: RunMachines = { home: () => null, connected: () => [], name: () => null };

/** The run's target as last sent to another machine: its tasks there start from it
 *  and rebase onto it. */
export const homeBranch = (runId: string) => `agent/${runId}-home`;

const lower = (s: string) => s.trim().toLowerCase();

/** The run's project on another machine: the same repo by its git remote, else the
 *  one project there with the same name. */
export function projectOn(home: Pick<ProjectRef, "name" | "gitRemote">, theirs: readonly ProjectRef[]): ProjectRef | null {
  const local = theirs.filter((p) => !p.remote);
  if (home.gitRemote) {
    const same = local.find((p) => p.gitRemote === home.gitRemote);
    if (same) return same;
  }
  const named = local.filter((p) => lower(p.name) === lower(home.name) && (!p.gitRemote || !home.gitRemote || p.gitRemote === home.gitRemote));
  return named.length === 1 ? named[0] : null;
}

/** What the user calls home: the home machine's name, or a word for it. */
const HOME_WORDS = new Set(["home", "here", "this machine", "this computer", "this pc"]);

/** A machine the user named, by its name (case aside) or id; null for home.
 *  Throws, listing the machines, for one it doesn't know. */
export function findMachine(machines: RunMachines, said: string): MachineRef | null {
  const want = lower(said).replace(/^@/, "");
  const home = machines.home();
  if (!want || HOME_WORDS.has(want) || (home && (lower(home.name) === want || home.id === said.trim()))) return null;
  const all = machines.connected();
  const hit = all.find((m) => m.id === said.trim()) ?? all.find((m) => lower(m.name) === want);
  if (hit) return { id: hit.id, name: hit.name };
  const names = all.map((m) => m.name);
  throw new Error(
    names.length
      ? `no machine "${said}" is connected; the user's other machines now: ${names.join(", ")}`
      : `no machine "${said}" is connected: none of the user's other machines is`,
  );
}

/** A task's machine for showing: its name, else "another machine". */
export function machineLabel(machines: Pick<RunMachines, "name">, id: string): string {
  return machines.name(id) ?? "another machine";
}

/** Where a task runs: the project's id and folder on its machine (null: home). */
export interface Place {
  machine: MachineRef | null;
  projectId: string;
  rootPath: string;
}

/** Where `task` runs now. Throws, saying why, when its machine isn't connected or
 *  hasn't the project. */
export function placeOf(machines: RunMachines, home: ProjectRef, task: Pick<Task, "machine" | "title">): Place {
  if (!task.machine) return { machine: null, projectId: home.id, rootPath: home.rootPath };
  const m = machines.connected().find((x) => x.id === task.machine);
  const name = machineLabel(machines, task.machine);
  if (!m) throw new Error(`${name} isn't connected, so "${task.title}" can't start there now`);
  const there = projectOn(home, m.projects);
  if (!there) throw new Error(`${m.name} doesn't have the project ${home.name}`);
  return { machine: { id: m.id, name: m.name }, projectId: there.id, rootPath: there.rootPath };
}

/** The machines that can take one of the run's tasks: home first, then each
 *  connected machine that has the project (the chip's menu, `run_state`). */
export function machinesFor(machines: RunMachines, home: Pick<ProjectRef, "name" | "gitRemote">): (MachineRef & { home: boolean })[] {
  const h = machines.home();
  return [
    { id: "", name: h?.name ?? "this machine", home: true },
    ...machines
      .connected()
      .filter((m) => projectOn(home, m.projects))
      .map((m) => ({ id: m.id, name: m.name, home: false })),
  ];
}

/** Why a task's machine can't be set to `machine` now, or null. Only a task that
 *  hasn't started moves (a started one is stopped and requeued first). */
export function cantMove(task: Pick<Task, "state" | "title" | "machine">, machine: MachineRef | null, machines: RunMachines, home: ProjectRef): string | null {
  if (task.state !== "queued") return `"${task.title}" is ${task.state}: only a task that hasn't started can move to another machine`;
  if (!machine) return null;
  const m = machines.connected().find((x) => x.id === machine.id);
  if (!m) return `${machine.name} isn't connected`;
  if (!projectOn(home, m.projects)) return `${m.name} doesn't have the project ${home.name}`;
  return null;
}

/** The port members that move a branch between machines. */
export type BranchPort = Pick<WorkbenchPort, "gitHeads" | "bundleBranch" | "fetchBundle">;

/** Send `branch` of the project `from` (its checkout's branch when null) to the
 *  project `to` as its branch `into`: a bundle of only what that repo lacks.
 *  Returns the branch sent and its commit. */
export async function sendBranch(port: BranchPort, from: string, to: string, branch: string | null, into: string): Promise<{ branch: string; sha: string }> {
  const have = await port.gitHeads(to);
  const b = await port.bundleBranch(from, branch, have);
  await port.fetchBundle(to, b, into);
  return { branch: b.branch, sha: b.sha };
}

/** The run's project when it's on another machine (a run's home is the machine
 *  its orchestrator runs on: Duck's main, where every surface's view is served). */
export function projectElsewhere(machines: RunMachines, projectId: string): MachineRef | null {
  const m = machines.connected().find((x) => x.projects.some((p) => p.id === projectId));
  return m ? { id: m.id, name: m.name } : null;
}

/** A run's machines as its view shows them (AM6.4): the menu's choices (home first,
 *  then each connected machine with the project) and the names of every machine a
 *  task is on. */
export interface MachinesView {
  choices: (MachineRef & { home: boolean })[];
  names: Record<string, string>;
}

export function machinesView(machines: RunMachines, home: Pick<ProjectRef, "name" | "gitRemote">, tasks: readonly Pick<Task, "machine">[]): MachinesView {
  const names: Record<string, string> = {};
  for (const t of tasks) if (t.machine) names[t.machine] = machineLabel(machines, t.machine);
  return { choices: machinesFor(machines, home), names };
}

/** What moving a task needs: the run's store and the user's machines. */
export interface MoveDeps {
  store: Pick<RunStore, "run" | "tasks" | "putTask" | "post" | "tell">;
  machines: RunMachines;
  /** The run's project, by id. */
  project(projectId: string): ProjectRef | null;
}

/** You moved a task from its machine chip's menu (null: home). Posted as yours,
 *  and the orchestrator told (`task_machine`). Refused, saying why, for a task
 *  that has started, or a machine that isn't connected or hasn't the project. */
export async function moveTask(deps: MoveDeps, runId: string, taskId: string, machineId: string | null): Promise<Task> {
  const run = deps.store.run(runId);
  if (!run) throw new Error(`There is no run ${runId}.`);
  if (run.state === "off") throw new Error("That run is off.");
  const home = deps.project(run.projectId);
  if (!home) throw new Error("The run's project isn't open in Workbench.");
  const t = (await deps.store.tasks(runId)).find((x) => x.id === taskId);
  if (!t) throw new Error("That task isn't on the run's board.");
  const want = machineId?.trim() || null;
  if (want === (t.machine ?? null)) return t;
  const m = want ? deps.machines.connected().find((x) => x.id === want) : null;
  const to: MachineRef | null = want ? { id: want, name: m?.name ?? machineLabel(deps.machines, want) } : null;
  const why = cantMove(t, to, deps.machines, home);
  if (why) throw new Error(why.charAt(0).toUpperCase() + why.slice(1) + ".");
  const saved = await deps.store.putTask({ id: t.id, runId, title: t.title, source: t.source, machine: to?.id ?? null });
  const where = to ? to.name : `${deps.machines.home()?.name ?? "this machine"} (home)`;
  await deps.store.post({ runId, taskId: t.id, kind: "moved", author: "you", body: `You moved "${t.title}" to ${where}.` });
  await deps.store.tell(runId, "task_machine", { taskId: t.id, machine: to?.name ?? null });
  return saved;
}
