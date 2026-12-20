// Waking a machine that's off (efficiency plan W1): what its row in the machine list
// says, for the phone's dashboard (`wake.ts`) and the office's sidebar. Pure: the
// tap posts `/api/fleet/wake`, and each fresh fleet list moves the steps on.
//
// off → wake → "waking…" → "on" once its link is up, or "didn't come up" after
// `WAKE_WAIT_MS`, with try again. A wake that couldn't be sent says why.

/** How long a woken machine has to come back (as the desktop's watch waits). */
export const WAKE_WAIT_MS = 90_000;
/** How long "on" stays in the list once it's up. */
export const UP_SHOW_MS = 15_000;
/** How often the fleet list is asked for while a machine wakes. */
export const WAKE_POLL_MS = 3_000;

/** A machine as the fleet lists it (`/api/fleet`, the office's `fleet.machines`). */
export interface WakeMachine {
  id: string;
  name: string;
  online: boolean;
  wakeable: boolean;
  here?: boolean;
}

export type WakeStep =
  | { kind: "waking"; since: number }
  | { kind: "up"; at: number }
  | { kind: "failed"; why: string }
  | { kind: "timedout" };

/** One row of the list. `button` is the tap's words; null while there's nothing to tap. */
export interface WakeRow {
  id: string;
  name: string;
  state: string;
  button: string | null;
  /** Says why: a failed wake. */
  note: string | null;
}

/** The steps after a fresh list at `now`: a waking machine that's on is up, one past
 *  its wait didn't come up, and "on" goes after a while. Steps of machines no longer
 *  listed are dropped. */
export function advance(steps: ReadonlyMap<string, WakeStep>, machines: readonly WakeMachine[], now: number): Map<string, WakeStep> {
  const out = new Map<string, WakeStep>();
  for (const [id, step] of steps) {
    const m = machines.find((x) => x.id === id);
    if (!m) continue;
    if (step.kind === "waking") {
      if (m.online) out.set(id, { kind: "up", at: now });
      else out.set(id, now - step.since >= WAKE_WAIT_MS ? { kind: "timedout" } : step);
    } else if (step.kind === "up") {
      if (now - step.at < UP_SHOW_MS) out.set(id, step);
    } else if (!m.online) {
      out.set(id, step);
    }
  }
  return out;
}

/** The rows to show: every machine that's off and may be woken, and any with a step
 *  under way. Not the machine answering. */
export function wakeRows(machines: readonly WakeMachine[], steps: ReadonlyMap<string, WakeStep>): WakeRow[] {
  const rows: WakeRow[] = [];
  for (const m of machines) {
    if (m.here) continue;
    const step = steps.get(m.id);
    const row = (state: string, button: string | null, note: string | null = null) => rows.push({ id: m.id, name: m.name, state, button, note });
    if (step?.kind === "waking") row("waking…", null);
    else if (step?.kind === "up") row("on", null);
    else if (step?.kind === "timedout") row("didn’t come up", "try again");
    else if (step?.kind === "failed") row("couldn’t wake", "try again", step.why);
    else if (!m.online && m.wakeable) row("off", "wake");
  }
  return rows;
}

/** Any machine waking, so the list should be asked for again. */
export function anyWaking(steps: ReadonlyMap<string, WakeStep>): boolean {
  return [...steps.values()].some((s) => s.kind === "waking");
}

/** What a one-tap wake (the home-screen shortcut, the Android tile) should wake: the
 *  one machine that's off and may be woken; null when there's none or several. */
export function onlyWakeable(machines: readonly WakeMachine[]): string | null {
  const off = machines.filter((m) => !m.here && !m.online && m.wakeable);
  return off.length === 1 ? off[0].id : null;
}
