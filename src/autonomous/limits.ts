// The subscription's pause line for an autonomous run (autonomous plan, "Keeping
// the work going"): 90% of the 5-hour window or 85% of the week, autopilot's own
// lines; 95% of either when you said to ignore the limits. The orchestrator's
// subscription brain waits at it (AM3.2); the workers' throttle and the run's
// pause come with AM5.2.

import { overLimits } from "../assistant/autopilot";
import type { RateLimits } from "../ipc/usageLimits";

/** Where both windows' lines move when the limits are ignored. */
export const IGNORED_LINE = 95;

/** Why the subscription is past the run's pause line, and when it's under again;
 *  null when it isn't (or nothing was read yet). */
export function pastPauseLine(l: RateLimits | null, at: number, ignoreLimits: boolean): { why: string; until: number } | null {
  if (!ignoreLimits) return overLimits(l, at, "none");
  const over: string[] = [];
  const resets: number[] = [];
  for (const [w, name] of [
    [l?.fiveHour ?? null, "5-hour"],
    [l?.sevenDay ?? null, "weekly"],
  ] as const) {
    if (!w || w.resetsAt * 1000 <= at || w.usedPercentage < IGNORED_LINE) continue;
    over.push(`the ${name} limit is at ${Math.round(w.usedPercentage)}%`);
    resets.push(w.resetsAt * 1000);
  }
  return over.length ? { why: over.join(" and "), until: Math.max(...resets) + 60_000 } : null;
}
