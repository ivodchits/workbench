// Compacting a resting session and waiting for it to finish: the one way it's done,
// for Duck's autopilot (`port.local.compactSession`) and for the composer's
// next ▸ (`nextStep.ts`, efficiency plan N1).
//
// `/compact` fires `PreCompact` and `PostCompact` only (`state/status`), and between
// typing it and `PreCompact` arriving the session still looks at rest. So anything
// that follows a compaction waits for it to start and then to end, never for "at
// rest" alone: that would send the next prompt before the compaction began.
//
// Panel layer: it types into a terminal.

import { submitPrompt } from "./terminalPool";
import { getLiveStatuses, onCompactionEnd, type LiveStatus } from "../state/status";

export const COMPACT_START_MS = 30_000;
export const COMPACT_MAX_MS = 15 * 60_000;
const COMPACT_POLL_MS = 250;

/** How the compaction ended: `PostCompact` came (`ended`), or the watchdog lifted a
 *  stuck overlay with no `PostCompact` seen (`reconciled`), which can also be a
 *  compaction stopped by Esc. */
export type CompactionEnd = "ended" | "reconciled";

export interface CompactDeps {
  live(id: string): LiveStatus | undefined;
  onEnd(cb: (id: string, live: LiveStatus) => void): () => void;
  type(id: string, text: string): void;
}

const appDeps: CompactDeps = {
  live: (id) => getLiveStatuses().get(id),
  onEnd: (cb) => onCompactionEnd(cb),
  type: (id, text) => submitPrompt(id, text),
};

/** The `/compact` line for `focus`: what the summary should keep, on one line. */
export function compactCommand(focus: string | null | undefined): string {
  const line = focus?.replace(/\s+/g, " ").trim();
  return line ? `/compact ${line}` : "/compact";
}

/** A handle on a compaction in flight: `done` settles when it ends or fails;
 *  `abandon` stops waiting (the compaction itself goes on). */
export interface Compaction {
  done: Promise<CompactionEnd>;
  abandon(): void;
}

/**
 * Type `/compact` into a resting session and follow it. Fails when it doesn't start
 * within 30 s, doesn't finish within 15 min, is interrupted (Esc marks the session
 * done with no `PostCompact`), or the session ends meanwhile. The caller checks the
 * session is at rest and local first.
 */
export function compactAndWait(id: string, focus: string | null | undefined, title: string, deps: CompactDeps = appDeps): Compaction {
  let started = false;
  let settled = false;
  let finish: (end: CompactionEnd | Error | null) => void = () => {};
  const done = new Promise<CompactionEnd>((resolve, reject) => {
    finish = (end) => {
      if (settled) return;
      settled = true;
      off();
      clearInterval(poll);
      clearTimeout(startBy);
      clearTimeout(endBy);
      if (end instanceof Error) reject(end);
      else if (end) resolve(end);
    };
    const off = deps.onEnd((x, live) => {
      if (x !== id) return;
      if (live.phase === "ended") finish(new Error(`"${title}" ended while it compacted.`));
      else finish(live.reason === "reconciled" ? "reconciled" : "ended");
    });
    // PreCompact and PostCompact paint at once; a poll is enough to see it began.
    // An interrupt lifts the overlay without a compaction end (`markInterrupted`).
    const poll = setInterval(() => {
      const live = deps.live(id);
      if (live?.compacting) started = true;
      else if (started && live?.reason === "interrupt") finish(new Error("the compaction was interrupted"));
    }, COMPACT_POLL_MS);
    const startBy = setTimeout(() => {
      if (!started) finish(new Error("Claude Code didn't start compacting"));
    }, COMPACT_START_MS);
    const endBy = setTimeout(() => finish(new Error("the compaction didn't finish in 15 minutes")), COMPACT_MAX_MS);
    deps.type(id, compactCommand(focus));
  });
  return { done, abandon: () => finish(null) };
}
