// Switching a running session's effort from the transcript view's composer.
//
// `/effort high` typed out also saves the level as the default for every new
// session, so it isn't used: `/effort` alone opens Claude Code's slider, where `s`
// applies the level to this session only. The slider is read off the terminal's
// screen, and no key goes in unless it is on screen: an arrow or an `s` anywhere
// else would do something else. (Checked against Claude Code 2.1.353, between turns
// and mid-turn.)
//
// A headless worker has no slider; there `/effort <level>` is session-only already.
//
// The level is also kept as the instance's own effort, which its next launch or
// resume passes to `claude --effort`.

import { useSyncExternalStore } from "react";

import { ENTER_KEY, INTERRUPT_KEY, ptyWrite } from "../ipc/pty";
import { readScreen, submitPrompt } from "../panels/terminalPool";
import { EFFORTS } from "../util/models";
import { isHeadless, sendHeadless } from "./headless";
import { holdTyping, type Outcome } from "./promptOutbox";
import { updateInstance } from "./registry";
import { inputHolds } from "./remoteCreate";
import { getLiveStatuses } from "./status";

export type EffortLevel = (typeof EFFORTS)[number];

const isLevel = (s: string): s is EffortLevel => (EFFORTS as readonly string[]).includes(s);

/** The slider's footer, and how far above it the levels can be. */
const ADJUST = /←\/→ to adjust/;
const SLIDER_ROWS = 12;

/**
 * The level the `/effort` slider on `screen` is at, or null when it isn't showing.
 * Wide, a `▲` points at a row of levels; in a narrow console it is `‹ medium ›`.
 */
export function readSlider(screen: readonly string[]): { level: EffortLevel; sessionOnly: boolean } | null {
  let foot = screen.length - 1;
  while (foot >= 0 && !ADJUST.test(screen[foot])) foot--;
  if (foot < 0) return null;
  // It wraps in a narrow console.
  const footer = screen.slice(foot).join(" ").replace(/\s+/g, " ");
  const sessionOnly = footer.includes("to use this session only");
  const top = Math.max(0, foot - SLIDER_ROWS);
  for (let y = foot - 1; y >= top; y--) {
    const narrow = /^\s*‹ (\w+) ›\s*$/.exec(screen[y]);
    if (narrow && isLevel(narrow[1])) return { level: narrow[1], sessionOnly };
    const at = screen[y].indexOf("▲");
    if (at < 0) continue;
    let best: { level: EffortLevel; off: number } | null = null;
    for (const m of (screen[y + 1] ?? "").matchAll(/[a-z]+/g)) {
      if (!isLevel(m[0])) continue;
      const off = Math.abs(m.index + (m[0].length - 1) / 2 - at);
      if (!best || off < best.off) best = { level: m[0], off };
    }
    return best && { level: best.level, sessionOnly };
  }
  return null;
}

// ── what was picked ─────────────────────────────────────────────────────────

/** Levels picked here that the transcript doesn't show yet: a turn already running
 *  goes on writing the old one. */
let picked: ReadonlyMap<string, EffortLevel> = new Map();
let switching: ReadonlySet<string> = new Set();
const listeners = new Set<() => void>();
const subscribe = (cb: () => void) => {
  listeners.add(cb);
  return () => void listeners.delete(cb);
};

function setPicked(id: string, level: EffortLevel | null): void {
  const next = new Map(picked);
  if (level) next.set(id, level);
  else next.delete(id);
  picked = next;
  for (const l of listeners) l();
}

function setSwitching(id: string, on: boolean): void {
  const next = new Set(switching);
  if (on) next.add(id);
  else next.delete(id);
  switching = next;
  for (const l of listeners) l();
}

export const usePickedEffort = (id: string): EffortLevel | null =>
  useSyncExternalStore(subscribe, () => picked.get(id) ?? null);
export const useSwitchingEffort = (id: string): boolean => useSyncExternalStore(subscribe, () => switching.has(id));
export const switchingEffort = (id: string): boolean => switching.has(id);

/** The transcript shows `level` now: from here on it says what the effort is. */
export function effortSeen(id: string, level: string | null): void {
  if (level !== null && picked.get(id) === level) setPicked(id, null);
}

// ── switching ───────────────────────────────────────────────────────────────

const POLL_MS = 50;
const OPEN_MS = 6_000;
/** When an Enter the TUI dropped is sent again. */
const ENTER_AGAIN_MS = 1_500;
const STEP_MS = 1_500;

const RIGHT = new TextEncoder().encode("\x1b[C");
const LEFT = new TextEncoder().encode("\x1b[D");
const SESSION_ONLY = new TextEncoder().encode("s");

const slider = (id: string) => readSlider(readScreen(id) ?? []);

async function until(ms: number, done: () => boolean): Promise<boolean> {
  for (const end = Date.now() + ms; Date.now() < end; ) {
    if (done()) return true;
    await new Promise((r) => setTimeout(r, POLL_MS));
  }
  return done();
}

async function drive(id: string, level: EffortLevel): Promise<Outcome> {
  const live = getLiveStatuses().get(id);
  if (live?.phase === "needs_you" || live?.compacting)
    return { ok: false, why: live.compacting ? "the session is compacting" : "the session is waiting on you" };
  if (isHeadless(id)) {
    await sendHeadless(id, `/effort ${level}`);
    return { ok: true };
  }
  if (!readScreen(id)) return { ok: false, why: "its terminal isn't loaded in this window — show the terminal once first" };

  submitPrompt(id, "/effort");
  if (!(await until(ENTER_AGAIN_MS, () => slider(id) !== null))) {
    if (inputHolds(readScreen(id) ?? [], "/effort")) await ptyWrite(id, ENTER_KEY);
    if (!(await until(OPEN_MS, () => slider(id) !== null))) return { ok: false, why: "Claude Code didn't open its effort slider" };
  }
  for (let step = 0; step <= EFFORTS.length; step++) {
    const now = slider(id);
    if (!now) return { ok: false, why: "the effort slider was closed" };
    if (!now.sessionOnly) {
      await ptyWrite(id, INTERRUPT_KEY);
      return { ok: false, why: "this Claude Code can't set it for one session only" };
    }
    if (now.level === level) {
      await ptyWrite(id, SESSION_ONLY);
      if (await until(STEP_MS, () => slider(id) === null)) return { ok: true };
      break;
    }
    await ptyWrite(id, EFFORTS.indexOf(level) > EFFORTS.indexOf(now.level) ? RIGHT : LEFT);
    // Stuck at an end: the model doesn't have the level.
    if (!(await until(STEP_MS, () => slider(id)?.level !== now.level))) break;
  }
  if (slider(id)) await ptyWrite(id, INTERRUPT_KEY);
  return { ok: false, why: `the model doesn't take ${level} effort` };
}

/** Run `id`'s session at `level` from its next message on, and whenever it is
 *  resumed. Other sessions, and the default for new ones, stay as they are. */
export async function switchEffort(id: string, level: EffortLevel): Promise<Outcome> {
  if (switching.has(id)) return { ok: false, why: "it is being switched already" };
  setSwitching(id, true);
  try {
    const out = await holdTyping(id, () => drive(id, level));
    if (out.ok) {
      setPicked(id, level);
      await updateInstance(id, { effort: level }).catch((e) => console.warn(`effort of ${id} not kept:`, e));
    }
    return out;
  } catch (e) {
    return { ok: false, why: e instanceof Error ? e.message : String(e) };
  } finally {
    setSwitching(id, false);
  }
}
