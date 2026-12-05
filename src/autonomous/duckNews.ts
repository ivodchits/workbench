// A run's news through Duck (autonomous plan AM6.3): what a run has for you goes
// to Duck's announcer, which says it aloud by its usual rules (only when you'd
// want it aloud, never in quiet hours or Do Not Disturb, batched, and repeated once
// while it waits).
//
// - **A decision that needs you** is needs_you. It has its own push and its own
//   OS notification (AM4.1, AM6.2), so the announcer only ever says it aloud,
//   never pushes it again. Answered anywhere, it's taken back.
// - **The run's report** (the run is over) is report: said when you're around,
//   pushed when you're away.
//
// What Duck says is a headline. "How's it going?" and an answer by voice go
// through Duck's run tools (`run_status`, `tell_run`).

import type { Decision, Run } from "../ipc/autonomous";
import type { RunStore } from "./store";

export interface RunNews {
  level: "needs_you" | "report";
  text: string;
  key: string;
  pushed?: boolean;
}

export interface NewsSink {
  add(n: RunNews): void;
  /** It no longer needs saying (the decision was answered). */
  answered(key: string): void;
}

const QUESTION_MAX = 160;
/** Ids remembered as told. */
const KEPT = 500;

const cut = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s);
const runOf = (projectName: string | null) => (projectName ? `The ${projectName} run` : "The autonomous run");

export const decisionKey = (d: Pick<Decision, "id">) => `auto:${d.id}`;

/** A decision's headline: whose run, and the question. */
export function decisionNews(d: Pick<Decision, "question" | "kind">, projectName: string | null): string {
  const q = cut(d.question.trim().replace(/\s+/g, " "), QUESTION_MAX);
  const who = d.kind === "worker_question" || d.kind === "permission" ? "A worker asks" : "It asks";
  return `${runOf(projectName)} needs you. ${who}: ${q}`;
}

/** The run's end. */
export const reportNews = (projectName: string | null) => `${runOf(projectName)} is over; its report is in the run's feed.`;

/** Tell `sink` each run's news as it comes. */
export function runNews(store: Pick<RunStore, "subscribe" | "run">, sink: NewsSink, projectName: (run: Run) => string | null): () => void {
  const told = new Set<string>();
  const once = (key: string) => {
    if (told.has(key)) return false;
    told.add(key);
    while (told.size > KEPT) told.delete(told.values().next().value!);
    return true;
  };
  return store.subscribe((c) => {
    if (c.kind === "decision") {
      const d = c.decision;
      if (d.state !== "open") {
        sink.answered(decisionKey(d));
        return;
      }
      const run = store.run(d.runId);
      if (!run || run.state === "off" || !once(decisionKey(d))) return;
      sink.add({ level: "needs_you", text: decisionNews(d, projectName(run)), key: decisionKey(d), pushed: true });
    } else if (c.kind === "post" && c.post.kind === "report") {
      const run = store.run(c.post.runId);
      if (!run || !once(`report:${run.id}`)) return;
      sink.add({ level: "report", text: reportNews(projectName(run)), key: `auto-report:${run.id}` });
    }
  });
}
