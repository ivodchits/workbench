// The app's log file (autonomous plan AM7.7; `src-tauri/src/applog.rs`): the page's
// warnings and errors, uncaught ones included, kept in the app-data folder's
// `logs/workbench.log` so a problem can be looked into after it happened. Before,
// they went to a DevTools console nobody had open and were gone with the page.

import { invoke } from "@tauri-apps/api/core";

export type LogLevel = "info" | "warn" | "error";

/** Lines wait this long to go out together. */
const FLUSH_MS = 2000;
/** At most this many lines a minute; past it they're counted, not kept. */
const PER_MINUTE = 300;
/** The longest a value in a line is shown. */
const VALUE_MAX = 4000;

/** One value of a console call as text: an error with its stack's top. */
export function logValue(v: unknown): string {
  if (v instanceof Error) {
    const stack = (v.stack ?? "").split("\n").slice(1, 6).map((l) => l.trim()).join(" | ");
    return `${v.name}: ${v.message}${stack ? ` [${stack}]` : ""}`;
  }
  if (typeof v === "string") return v;
  if (v === undefined) return "undefined";
  try {
    const s = JSON.stringify(v);
    return s === undefined ? String(v) : s.length > VALUE_MAX ? `${s.slice(0, VALUE_MAX)}…` : s;
  } catch {
    return String(v);
  }
}

/** A line as the file keeps it: `<UTC time> <LEVEL> [<where>] <text>`. */
export function logLine(level: LogLevel, where: string, values: unknown[], at = Date.now()): string {
  return `${new Date(at).toISOString()} ${level.toUpperCase()} [${where}] ${values.map(logValue).join(" ")}`;
}

interface Sink {
  write(lines: string[]): Promise<unknown>;
  /** The console as it was, for the log's own troubles. */
  warn(...a: unknown[]): void;
  later(ms: number, fn: () => void): void;
  now(): number;
}

/** The writer: batched, and capped per minute. */
export function createAppLog(sink: Sink, where: string) {
  let pending: string[] = [];
  let armed = false;
  let minute = 0;
  let inMinute = 0;
  let dropped = 0;
  let broken = false;

  const flush = () => {
    armed = false;
    if (!pending.length) return;
    const lines = pending;
    pending = [];
    void sink.write(lines).catch((e: unknown) => {
      // Said once: a log that can't be written mustn't flood the console about it.
      if (!broken) sink.warn("app log: lines weren't written", e);
      broken = true;
    });
  };

  return {
    add(level: LogLevel, values: unknown[]) {
      const at = sink.now();
      const m = Math.floor(at / 60_000);
      if (m !== minute) {
        if (dropped) pending.push(logLine("warn", "log", [`${dropped} lines dropped in the minute before (over ${PER_MINUTE})`], at));
        minute = m;
        inMinute = 0;
        dropped = 0;
      }
      if (++inMinute > PER_MINUTE) {
        dropped += 1;
        return;
      }
      pending.push(logLine(level, where, values, at));
      if (!armed) {
        armed = true;
        sink.later(FLUSH_MS, flush);
      }
    },
    flush,
  };
}

let installed: ReturnType<typeof createAppLog> | null = null;

/** Tauri's IPC reading a file drop's message (`{"workbenchFileDrop": "<token>"}`,
 *  see `src-tauri/src/filedrop.rs`) as a command it isn't: it reports "JSON error:
 *  missing field `cmd`" on the console at every drop from Explorer. Expected, so
 *  not an error for the app log. */
export function fileDropEcho(values: readonly unknown[]): boolean {
  return values.length === 1 && /^JSON error: missing field `cmd` at line 1 column \d+$/.test(String(values[0]));
}

/** A line of the page's own (an event worth having, not a warning). */
export function appLog(level: LogLevel, ...values: unknown[]): void {
  installed?.add(level, values);
}

/** Keep the page's warnings, errors and uncaught failures in the app log. Once per
 *  page; `where` names it (main, torn, …). */
export function installAppLog(where: string): void {
  if (installed) return;
  const original = { warn: console.warn.bind(console), error: console.error.bind(console) };
  const log = createAppLog(
    {
      write: (lines) => invoke("app_log_write", { lines }),
      warn: original.warn,
      later: (ms, fn) => void window.setTimeout(fn, ms),
      now: Date.now,
    },
    where,
  );
  installed = log;
  console.warn = (...a: unknown[]) => {
    original.warn(...a);
    log.add("warn", a);
  };
  console.error = (...a: unknown[]) => {
    original.error(...a);
    if (!fileDropEcho(a)) log.add("error", a);
  };
  window.addEventListener("error", (e) => log.add("error", ["uncaught:", e.error ?? e.message, `(${e.filename}:${e.lineno})`]));
  window.addEventListener("unhandledrejection", (e) => log.add("error", ["unhandled rejection:", e.reason]));
  // What's waiting goes out before the page does (a reload, the app closing).
  window.addEventListener("pagehide", () => log.flush());
  log.add("info", [`page loaded (${where})`]);
}

/** Where the log is, and its last `lines` lines. */
export const appLogTail = (lines: number): Promise<[string, string]> => invoke("app_log_tail", { lines });
