// Cleaning up after a run (autonomous plan AM6.5). When a run turns off, the slots
// its workers used are removed, on every machine it used, as long as nothing would
// be lost: a slot is removed only when it's clean and everything it has out landed
// on the run's target (`clear_slot`; on another machine, the target is sent there
// first so it can tell). A slot with work that didn't land is kept, and the report
// says where. The project's own checkout is never a slot, and no branch is deleted.
//
// A machine that's off when the run ends is cleaned when it next connects (the run
// keeps what's owed in `settings.cleanup`).

import type { WorkbenchPort } from "../assistant/port";
import type { SlotClear } from "../ipc/git";
import type { Task } from "../ipc/autonomous";
import { homeAway, homeBranch, machineLabel, projectOn, runMachines, sendBranch, type BranchPort, type RunMachines } from "./away";
import { runTarget } from "./landing";
import { ACTIVE_STATES, REPORT } from "./scheduler";
import type { RunSettings } from "./settings";
import type { RunStore } from "./store";

export interface CleanupDeps {
  store: RunStore;
  machines: RunMachines;
  port: Pick<WorkbenchPort, "listProjects" | "clearSlot"> & BranchPort & Partial<Pick<WorkbenchPort, "git">>;
  files: {
    read(runId: string, name: string): Promise<string | null>;
    write(runId: string, name: string, text: string): Promise<string>;
  };
}

/** The slots the run's workers used, by machine ("" is home). */
export function runSlots(settings: Pick<RunSettings, "slots" | "slotsAway">, tasks: readonly Pick<Task, "machine" | "slot">[]): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  const add = (m: string, slot: string) => {
    const list = (out[m] ??= []);
    if (!list.includes(slot)) list.push(slot);
  };
  for (const s of settings.slots) add("", s);
  for (const [m, list] of Object.entries(settings.slotsAway)) for (const s of list) add(m, s);
  for (const t of tasks) if (t.slot) add(t.machine ?? "", t.slot);
  return out;
}

interface Kept {
  machine: string;
  slot: string;
  why: string;
}

const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;
const why = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** Clean up after the run `runId`, on every machine it used (or only `only`, a
 *  machine that just connected). Posts what it did and adds it to the report;
 *  returns that text, or null when there was nothing to do. */
export async function cleanUpRun(deps: CleanupDeps, runId: string, only?: string): Promise<string | null> {
  const { store, port } = deps;
  const run = store.run(runId);
  if (!run) return null;
  const settings = store.settings(runId);
  // As the run sees them: its home, maybe another machine than this one (AM6.7).
  const machines = runMachines(deps.machines, settings.home);
  const homeThere = homeAway(deps.machines, settings.home);
  const tasks = await store.tasks(runId);
  // What's owed from before, else everything the run used.
  const owed = only !== undefined ? { [only]: settings.cleanup[only] ?? [] } : runSlots(settings, tasks);
  if (!Object.values(owed).some((l) => l.length)) return null;
  const home = port.listProjects().find((p) => p.id === run.projectId);
  const target = home ? await runTarget(store, port, runId, home.rootPath) : settings.target;
  const workers = tasks.map((t) => t.session).filter((s): s is string => !!s);
  // A slot another run holds now on the same project (a later run, while this
  // one's cleanup waited for a machine) is its own.
  const others = new Set<string>();
  for (const r of store.runs()) {
    if (r.id === runId || r.state === "off" || r.projectId !== run.projectId) continue;
    for (const t of await store.tasks(r.id)) if (t.slot && ACTIVE_STATES.includes(t.state)) others.add(`${t.machine ?? ""}/${t.slot}`);
  }

  const removed: Record<string, string[]> = {};
  const kept: Kept[] = [];
  const later: Record<string, string[]> = { ...settings.cleanup };
  const name = (m: string) => (m ? machineLabel(machines, m) : (machines.home()?.name ?? "this machine"));

  for (const [m, slots] of Object.entries(owed)) {
    if (!slots.length) continue;
    delete later[m];
    const keep = (slot: string, w: string) => kept.push({ machine: m, slot, why: w });
    // The run's home on another machine that's off: owed until it connects.
    if (!m && homeThere && !deps.machines.connected().some((x) => x.id === homeThere.id)) {
      later[m] = slots;
      continue;
    }
    if (!home || !target) {
      for (const s of slots) keep(s, !home ? "the run's project isn't open here" : "the run never had a target branch");
      continue;
    }
    let projectId = home.id;
    let against = target;
    if (m) {
      const there = machines.connected().find((x) => x.id === m);
      if (!there) {
        later[m] = slots;
        continue;
      }
      const p = projectOn(home, there.projects);
      if (!p) {
        for (const s of slots) keep(s, `${there.name} doesn't show the project any more`);
        continue;
      }
      projectId = p.id;
      // So that machine can tell what landed: the target as it stands at home.
      try {
        await sendBranch(port, home.id, p.id, target, homeBranch(runId));
        against = homeBranch(runId);
      } catch (e) {
        for (const s of slots) keep(s, `the run's target couldn't be sent there to check it (${why(e)})`);
        continue;
      }
    }
    for (const slot of slots) {
      if (others.has(`${m}/${slot}`)) {
        keep(slot, "another run works in it now");
        continue;
      }
      let r: SlotClear;
      try {
        r = await port.clearSlot(projectId, slot, against, workers);
      } catch (e) {
        keep(slot, why(e));
        continue;
      }
      if (r.outcome === "removed") (removed[m] ??= []).push(slot);
      else if (r.outcome === "kept") keep(slot, r.why);
    }
  }
  await store.setSettings(runId, { cleanup: later });

  const lines: string[] = [];
  const gone = Object.entries(removed);
  const count = gone.reduce((n, [, l]) => n + l.length, 0);
  if (count) lines.push(`Removed ${plural(count, "slot")}: ${gone.map(([m, l]) => `${l.join(", ")} on ${name(m)}`).join("; ")}.`);
  if (kept.length) lines.push(`Kept, with work that didn't land or can't be checked:\n${kept.map((k) => `- ${k.slot} on ${name(k.machine)}: ${k.why}.`).join("\n")}`);
  const waiting = Object.entries(later).filter(([m]) => owed[m] !== undefined);
  for (const [m, l] of waiting) lines.push(`${name(m)} is off: ${l.length === 1 ? `its slot (${l[0]}) is` : `its ${l.length} slots (${l.join(", ")}) are`} cleaned when it connects.`);
  if (!lines.length) return null;
  const text = `${only !== undefined ? `${name(only)} connected; the run's cleanup there. ` : "Cleaning up: "}${lines.join("\n\n")}\nNo branch was deleted, and the project's own folder wasn't touched.`;
  await store.post({ runId, kind: "cleanup", author: "system", body: text });
  const report = await deps.files.read(runId, REPORT).catch(() => null);
  if (report !== null) await deps.files.write(runId, REPORT, `${report.trimEnd()}\n\n## Cleanup\n\n${text}\n`).catch(() => {});
  return text;
}
