// The orchestrator in the office (autonomous plan AM7.8), as the snapshot has him:
// what he acts out, what his tooltip says, the projects his picker offers, and the
// run his window opens on. Pure: `liveOffice.ts` animates him, `controlRoom.ts` is his
// window.

import type { RemoteProject, RemoteRun } from "../remote/protocol";
import type { TutorAnim } from "./art/tutors";
import { parsePeerId } from "./fleet";

export interface OrchestratorMood {
  anim: TutorAnim;
  /** The `?` over him while a run waits on you. */
  bubble: "?" | null;
}

/** A decision open in any run: the clipboard held up with a `?`. A run working (or
 *  finishing): directing. Otherwise (no run, every run stopped): standing about. */
export function orchestratorMood(runs: readonly RemoteRun[]): OrchestratorMood {
  if (runs.some((r) => r.decisions > 0)) return { anim: "ask", bubble: "?" };
  if (runs.some((r) => r.state !== "paused")) return { anim: "teach", bubble: null };
  return { anim: "idle", bubble: null };
}

/** His tooltip: who he is, then each run on in a short line (the tooltip cuts long
 *  ones): the project, its state, and what waits for you, else how many work. */
export function orchestratorTip(name: string, runs: readonly RemoteRun[], projectName: (id: string) => string): string[] {
  const head = `${name}, the orchestrator`;
  if (!runs.length) return [head, "no run on · click to start one"];
  const lines = runs.map((r) => {
    const state = r.state === "paused" ? "stopped" : r.state;
    const what = r.decisions ? `${r.decisions} to decide` : r.working ? `${r.working} working` : "";
    return [projectName(r.projectId), state, what].filter(Boolean).join(" · ");
  });
  return [head, ...lines, runs.length === 1 ? "click: its control room" : "click: the control rooms"];
}

/** What the picker offers: this machine's projects (another machine's run there, not
 *  here), not a tutor's, none with a run on; those committed to most lately first. */
export function startable(projects: readonly RemoteProject[], runs: readonly RemoteRun[], isTutor: (projectId: string) => boolean): RemoteProject[] {
  const on = new Set(runs.map((r) => r.projectId));
  return projects
    .filter((p) => !parsePeerId(p.id) && !isTutor(p.id) && !on.has(p.id))
    .sort((a, b) => (b.lastCommitAt ?? 0) - (a.lastCommitAt ?? 0) || a.name.localeCompare(b.name));
}

/** The run his window opens on: the one you were looking at while it's still on,
 *  else one with decisions for you, else the first (the newest). */
export function runToShow(runs: readonly RemoteRun[], was: string | null): RemoteRun | null {
  return runs.find((r) => r.id === was) ?? runs.find((r) => r.decisions > 0) ?? runs[0] ?? null;
}
