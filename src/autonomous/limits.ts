// The subscription's pause line for an autonomous run (autonomous plan, "Keeping
// the work going"): 90% of the 5-hour window or 85% of the week, autopilot's own
// lines; 95% of either when you said to ignore the limits (autopilot's `near`).
// The orchestrator's subscription brain waits at it (AM3.2); the run's workers
// pause at it, and nothing new starts past it (AM5.2, `scheduler.ts`).

import { NEAR_LINE, overLimits, type IgnoreLimits } from "../assistant/autopilot";
import type { RateLimits } from "../ipc/usageLimits";

/** Where both windows' lines move when the limits are ignored. */
export const IGNORED_LINE = NEAR_LINE;

/** The lines a run's shepherds keep to. */
export const shepherdLimits = (ignoreLimits: boolean): IgnoreLimits => (ignoreLimits ? "near" : "none");

/** Why the subscription is past the run's pause line, and when it's under again;
 *  null when it isn't (or nothing was read yet). */
export function pastPauseLine(l: RateLimits | null, at: number, ignoreLimits: boolean): { why: string; until: number } | null {
  return overLimits(l, at, shepherdLimits(ignoreLimits));
}
