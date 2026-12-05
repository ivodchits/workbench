// Moving an autonomous run's orchestrator to a new thread (autonomous plan AM3.2,
// AM5.1). The old thread's context isn't carried: what matters was written to the
// run's record when it happened, and the new thread starts from a briefing built
// from it (`briefing.ts`).
//
// Two things move it:
// - **A brain move** (AM3.2): the daily cap, or your override.
// - **Its size** (AM5.1): when a turn ends past the run's `refreshTokens` (350K
//   by default; the window is 1M), the old thread gets one more turn to write its
//   handoff into the notebook, and the run is marked to rotate. Its next turn
//   starts the new thread. The mark is on the run, so a restart in between still
//   rotates. Compaction stays as a backstop well past it (`orchestrator.ts`).
//
// Each move is recorded on the run: the old thread joins its past threads, the
// count goes up (AM7.1's metric) and the outbox logs why.

import type { Post } from "../ipc/autonomous";
import type { RunRecord } from "./briefing";
import type { RunSettings } from "./settings";
import type { RunStore } from "./store";

/** Posts read a page at a time when the whole record is wanted. */
const PAGE = 500;

/** Every post of the run, newest first (a run's feed is thousands at most). */
export async function allPosts(store: Pick<RunStore, "posts">, runId: string): Promise<Post[]> {
  const out: Post[] = [];
  let before: number | null = null;
  for (;;) {
    const page = await store.posts(runId, before, PAGE);
    out.push(...page);
    if (page.length < PAGE) return out;
    before = Math.min(...page.map((p) => p.id));
  }
}

/** The run's record, for a briefing. */
export async function runRecord(
  store: Pick<RunStore, "posts" | "tasks" | "decisions" | "settings">,
  runId: string,
  notebook: () => Promise<string | null>,
  machineName?: (id: string) => string | null,
): Promise<RunRecord> {
  const [tasks, decisions, posts, text] = await Promise.all([
    store.tasks(runId),
    store.decisions(runId, false),
    allPosts(store, runId),
    notebook().catch(() => null),
  ]);
  const machines: Record<string, string> = {};
  for (const t of tasks) if (t.machine) machines[t.machine] = machineName?.(t.machine) ?? `machine ${t.machine}`;
  return { tasks, decisions, posts, notebook: text, standing: store.settings(runId).standing, machines };
}

/** A turn that ended at `size` input tokens leaves its thread due for rotation. */
export const rotationDue = (size: number, settings: Pick<RunSettings, "refreshTokens">) => size > settings.refreshTokens;

/** The old thread's last turn: its handoff. */
export function handoffText(runId: string, size: number, limit: number): string {
  return `<run_events run="${runId}">\nYour thread has grown to ${Math.round(size / 1000)}K tokens, past the run's ${Math.round(limit / 1000)}K: this is its last turn. A new thread takes over at your next turn, briefed from the run's record (the user's words, standing instructions, overrules, the board, the decisions, the feed) and your notebook.\nWrite your handoff now with note, in one entry: what's in flight and why, what you meant to do next, what you're waiting on, and anything you know that isn't on the board, in the feed or in the notebook yet. If the user said something that holds for the whole run and you haven't kept it, keep_instruction it now. Then stop: act on nothing else in this turn.\n</run_events>`;
}

/** Why a new thread starts, as its briefing says it. */
export const SIZE_WHY = "your previous thread grew past the run's size limit, and you wrote your handoff in the notebook";
