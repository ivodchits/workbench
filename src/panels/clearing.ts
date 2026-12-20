// Clearing a resting session's context and waiting until it can take the next
// prompt (efficiency plan N2): for the composer's "fresh context, then next" and
// the autopilot's "fresh" policy (`port.local.clearSession`).
//
// `/clear` rotates the session: the same `claude` keeps running, the old session id
// fires `SessionEnd` with reason `clear`, and no `SessionStart` follows (`state/status`
// turns it into an idle card). The TUI then redraws its prompt box; a prompt typed
// before that can be lost, so the wait goes on until the box has shown for a moment.
//
// Panel layer: it types into a terminal and reads its screen.

import { readScreen, submitPrompt } from "./terminalPool";
import { promptBoxReady } from "../state/remoteCreate";
import { getLiveStatuses, type LiveStatus } from "../state/status";

export const CLEAR_ROTATE_MS = 30_000;
export const CLEAR_BOX_MS = 15_000;
/** The box shows this long before a prompt goes in (as in `promptDelivery`). */
const BOX_SETTLE_MS = 1_000;
/** With no screen to watch (no pooled terminal), the rotation is given this long. */
const BLIND_SETTLE_MS = 1_500;
const CLEAR_POLL_MS = 250;

export interface ClearDeps {
  live(id: string): LiveStatus | undefined;
  /** The terminal's screen; null when this window holds none for the session. */
  screen(id: string): readonly string[] | null;
  type(id: string, text: string): void;
}

const appDeps: ClearDeps = {
  live: (id) => getLiveStatuses().get(id),
  screen: (id) => readScreen(id),
  type: (id, text) => submitPrompt(id, text),
};

/** A handle on a `/clear` in flight: `done` settles when the session can take a
 *  prompt, or fails; `abandon` stops waiting (the clear itself goes on). */
export interface Clearing {
  done: Promise<void>;
  abandon(): void;
}

/**
 * Type `/clear` into a resting session and wait for the rotation and the prompt
 * box. Fails when no rotation comes within 30 s, the box doesn't return within
 * 15 s after it, or the session ends. The caller checks the session is at rest,
 * local and followed by hooks first.
 */
export function clearAndWait(id: string, title: string, deps: ClearDeps = appDeps): Clearing {
  let settled = false;
  let finish: (end: Error | true | null) => void = () => {};
  const done = new Promise<void>((resolve, reject) => {
    const before = deps.live(id);
    let rotatedAt: number | null = null;
    let boxSince: number | null = null;
    const started = Date.now();
    finish = (end) => {
      if (settled) return;
      settled = true;
      clearInterval(poll);
      if (end instanceof Error) reject(end);
      else if (end) resolve();
    };
    const poll = setInterval(() => {
      const live = deps.live(id);
      const now = Date.now();
      if (live?.phase === "ended") return finish(new Error(`"${title}" ended while it cleared.`));
      if (rotatedAt === null) {
        // A new entry, from the clear's `SessionEnd`: the old one is the resting card.
        if (live && live !== before && live.reason === "SessionEnd" && live.phase === "idle") rotatedAt = now;
        else if (now - started >= CLEAR_ROTATE_MS) return finish(new Error("Claude Code didn't clear the session"));
        else return;
      }
      const screen = deps.screen(id);
      if (!screen) {
        if (now - rotatedAt >= BLIND_SETTLE_MS) finish(true);
        return;
      }
      if (promptBoxReady(screen)) {
        boxSince ??= now;
        if (now - boxSince >= BOX_SETTLE_MS) finish(true);
      } else boxSince = null;
      if (now - rotatedAt >= CLEAR_BOX_MS) finish(new Error("the prompt box didn't come back after /clear"));
    }, CLEAR_POLL_MS);
    deps.type(id, "/clear");
  });
  return { done, abandon: () => finish(null) };
}
