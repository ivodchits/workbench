// A run's trace (AM7.7): what Workbench itself did and what went wrong inside it
// while a run ran, kept in the run's outbox (`auto_events`, dir "out") beside the
// orchestrator's own records (turn, worker_started, rotation, handoff). The feed
// shows what a run did; the trace is for finding out afterwards why, with the
// run's diagnostics file (`diagnostics.ts`) reading it back.
//
// The kinds:
// - `task`: a task's state changed (from, to, why), written by the store;
// - `landing`: a landing's steps (the verdict read, re-reads, the follow-up);
// - `session`: a session resumed, closed, taken back or its status seeded;
// - `schedule`: a start tried, skipped or put off;
// - `permission`: a worker's prompt settled without you, and by which rule;
// - `error`: a failure caught inside Workbench, with the run it hit.
//
// A trace line never fails what wrote it: a line that can't be kept goes to the
// app log (the console, which the app log file keeps) instead.

export type TraceKind = "task" | "landing" | "session" | "schedule" | "permission" | "error";

export type TraceSink = (runId: string, kind: TraceKind, data: Record<string, unknown>) => Promise<unknown>;

let sink: TraceSink | null = null;

/** Where trace lines go (the run store's outbox); returns the undo. */
export function setTraceSink(s: TraceSink): () => void {
  sink = s;
  return () => {
    if (sink === s) sink = null;
  };
}

export const errorText = (e: unknown): string => (e instanceof Error ? e.message : String(e));

/** Longest text a trace line keeps of any one field. */
const FIELD_MAX = 2000;

function clip(data: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(data)) {
    if (v === undefined) continue;
    out[k] = typeof v === "string" && v.length > FIELD_MAX ? `${v.slice(0, FIELD_MAX)}… (${v.length} chars)` : v;
  }
  return out;
}

/** Keep a line in `runId`'s trace. Never throws, never waits. */
export function trace(runId: string, kind: TraceKind, data: Record<string, unknown>): void {
  if (!sink) return;
  try {
    void sink(runId, kind, clip(data)).catch((e: unknown) => console.warn(`autonomous: a ${kind} trace line wasn't kept`, e));
  } catch (e) {
    console.warn(`autonomous: a ${kind} trace line wasn't kept`, e);
  }
}

/** A failure inside Workbench: the console (and so the app log) has it, and the
 *  run's trace too when it hit a run. */
export function traceError(runId: string | null | undefined, what: string, e: unknown, extra: Record<string, unknown> = {}): void {
  console.warn(`autonomous: ${what}`, e);
  if (runId) trace(runId, "error", { what, error: errorText(e), ...extra });
}

/** `.catch(failed(runId, what))`. */
export const failed =
  (runId: string | null | undefined, what: string, extra?: Record<string, unknown>) =>
  (e: unknown): void =>
    traceError(runId, what, e, extra);
