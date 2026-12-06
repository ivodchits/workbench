// What a decision card says around its question (autonomous plan AM4.1, AM6.2):
// what kind of decision it is, who waits and for how long, and when its default
// applies by itself. The desktop's panel and the phone's screen say the same, so
// the words live here, with no framework and no Tauri (the phone's bundle imports
// this).

import type { Decision, RunState } from "../ipc/autonomous";

export const KIND_WORD: Record<Decision["kind"], string> = {
  worker_question: "a worker asks",
  ask: "the orchestrator asks",
  next_task: "the next task",
  overrule_followup: "the started work",
  permission: "permission",
  landing: "landing",
  machine: "a machine",
};

export function minutesWords(ms: number): string {
  const m = Math.max(0, Math.round(ms / 60_000));
  if (m < 1) return "under a minute";
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60);
  return m % 60 ? `${h} h ${m % 60} min` : `${h} h`;
}

export const clock = (ms: number) => new Date(ms).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });

/** Who waits on it: the worker (by its session's title, when known) for its own
 *  question or prompt, else the run. */
export function whoWaits(d: Pick<Decision, "kind">, workerTitle: string | null | undefined): string {
  if (d.kind === "worker_question" || d.kind === "permission") return workerTitle ? `${workerTitle} waits` : "the worker waits";
  return "waiting";
}

/** When its default applies by itself, or null when it waits for you. */
export function dueWords(d: Pick<Decision, "due" | "defaultOption">, runState: RunState, now: number): string | null {
  if (d.due === null || !d.defaultOption) return null;
  if (runState === "paused") return `"${d.defaultOption}" by itself once the run continues`;
  if (d.due > now) return `"${d.defaultOption}" by itself at ${clock(d.due)}, in ${minutesWords(d.due - now)}`;
  return `"${d.defaultOption}" by itself now`;
}

/** The mark beside the default option: a next-task decision's default has already
 *  started. */
export const defaultMark = (d: Pick<Decision, "kind">) => (d.kind === "next_task" ? "started" : "default");

/** The own-answer box's hint. */
export const ownHint = (d: Pick<Decision, "kind">) =>
  d.kind === "worker_question" ? "your own answer to the worker" : "your own answer";
