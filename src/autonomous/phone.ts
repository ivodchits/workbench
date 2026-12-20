// Autonomous mode on the phone (plan AM6.2), the desktop's half:
//
// - **The run summary** in the phone's snapshot (`RemoteRun`): each live run's
//   state, its open decisions and its tasks in a line, so the dashboard can show
//   it and open its screen.
// - **A push for every new decision** (settled decision 6): a decision that reaches
//   the panel is pushed to the phones, tagged by decision, so tapping it opens that
//   run's screen. A decision the orchestrator settles itself is a post, never a
//   decision, so it isn't pushed.
//
// The screen itself talks to Duck over the phone's Duck socket (`auto.*`, through
// `remoteBridge.ts`), as the desktop's view does over its own.

import type { Decision, Post, Run, Task } from "../ipc/autonomous";
import type { RemoteRun } from "../remote/protocol";
import type { RunStore } from "./store";

const TITLE_MAX = 80;

function titleOf(brief: string): string {
  const line = brief.split("\n").find((l) => l.trim())?.trim() ?? "";
  return line.length > TITLE_MAX ? `${line.slice(0, TITLE_MAX - 1)}…` : line;
}

/** The live runs as the phone's snapshot carries them, newest first. `snapshots`
 *  are the runs the desktop follows (every live one). */
export function runSummaries(
  runs: readonly Run[],
  snapshots: Readonly<Record<string, { tasks: readonly Task[]; decisions: readonly Decision[]; posts: readonly Post[] } | undefined>>,
): RemoteRun[] {
  const out: RemoteRun[] = [];
  for (const r of runs) {
    if (r.state === "off") continue;
    const s = snapshots[r.id];
    const tasks = s?.tasks ?? [];
    const count = (...states: Task["state"][]) => tasks.filter((t) => states.includes(t.state)).length;
    const open = s?.decisions.filter((d) => d.state === "open") ?? [];
    out.push({
      id: r.id,
      projectId: r.projectId,
      state: r.state,
      title: titleOf(r.brief),
      decisions: open.length,
      working: count("running", "blocked", "landing"),
      queued: count("queued"),
      landed: count("landed"),
      lastPost: s?.posts.reduce((m, p) => Math.max(m, p.id), 0) ?? 0,
      waitingSince: open.length ? Math.floor(Math.min(...open.map((d) => d.created)) / 1000) : null,
    });
  }
  return out.sort((a, b) => (runs.find((r) => r.id === b.id)?.started ?? 0) - (runs.find((r) => r.id === a.id)?.started ?? 0));
}

const QUESTION_MAX = 200;
/** Decisions remembered as pushed (a decision changes after it's put: media, its
 *  due time). */
const PUSHED_KEPT = 500;

/** Push every new decision to the phones. `push` gets the decision and its run;
 *  each is pushed once. */
export function pushDecisions(store: Pick<RunStore, "subscribe" | "run">, push: (d: Decision, run: Run) => void): () => void {
  const pushed = new Set<string>();
  return store.subscribe((c) => {
    if (c.kind !== "decision" || c.decision.state !== "open" || pushed.has(c.decision.id)) return;
    const run = store.run(c.decision.runId);
    if (!run || run.state === "off") return;
    pushed.add(c.decision.id);
    while (pushed.size > PUSHED_KEPT) pushed.delete(pushed.values().next().value!);
    push(c.decision, run);
  });
}

/** A decision's push: its title names the project's run, its body is the
 *  question. */
export function decisionPush(d: Pick<Decision, "question">, projectName: string | null): { title: string; body: string } {
  const q = d.question.trim();
  return {
    title: `● needs you · ${projectName ? `${projectName} run` : "autonomous run"}`,
    body: q.length > QUESTION_MAX ? `${q.slice(0, QUESTION_MAX)}…` : q,
  };
}
