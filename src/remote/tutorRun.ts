// A tutor's declared commands (tutors plan T1.3): what the office page asks of
// `/office/api/tutor/run` and what comes back. The page names a command of the tutor's
// manifest (`.workbench/tutor.json`) by id and never sends a command line; Workbench's
// Rust core (`remote/office/tutor.rs`) runs the manifest's argv with these arguments in
// its placeholders, and answers with what the command printed, as JSON.

/** The values a command's `{placeholders}` may take: each `^[A-Za-z0-9_.\-/]{1,64}$`. */
export interface TutorRunArgs {
  /** A card's id (`grade`). */
  id?: string;
  /** How a card went (`grade`). */
  grade?: string;
  /** Which exercise (`test`). */
  exercise?: string;
}

export interface TutorRunRequest {
  /** The tutor's manifest `id`. */
  tutor: string;
  /** A key of the manifest's `commands`: `dashboard`, `due`, `grade`, `test`… */
  command: string;
  args?: TutorRunArgs;
}

/** A line for the office's log: a `grade` or `test` run's. Lines with one `key`
 *  (a sitting of card reviews) are one line that counts up. */
export interface TutorRunLog {
  text: string;
  key?: string;
}

/** `result` is what the command printed: its shape is the caller's to check. */
export type TutorRunAnswer =
  | { status: "ok"; result: unknown; log?: TutorRunLog }
  | { status: "error"; message: string };
