// Which brain answers a turn (step M3): the API (Sonnet, or Haiku past the soft
// limit, as M2 has it) or the subscription brain, a headless Claude Code on your
// subscription. Read per turn, so a new month's credits, or the subscription's
// windows filling up, move the next turn back without anyone deciding it.
// A thread whose mode thinks on the subscription (step D3) goes there whatever
// the API budget, while the subscription has room.

import type { RateLimits } from "../../ipc/usageLimits";

export type Backend = "api" | "subscription";

/** `auto` switches on the budget; the other two pin a brain (for testing, or a
 *  month you'd rather spare the credits). */
export const BRAIN_POLICIES = ["auto", "api", "subscription"] as const;
export type BrainPolicy = (typeof BRAIN_POLICIES)[number];

/** The subscription takes Duck's turns only while both windows are under these
 *  (the worker tasks' thresholds, step D2). */
export const SUBSCRIPTION_LIMITS = { fiveHour: 70, sevenDay: 80 };

export interface BackendChoice {
  backend: Backend;
  /** Why, for the card a switch posts. */
  why: string;
}

/** The subscription's windows over their thresholds, in words; null when under
 *  (or unknown: no reading yet counts as room). */
export function subscriptionOver(l: RateLimits | null): string | null {
  const over: string[] = [];
  if (l?.fiveHour && l.fiveHour.usedPercentage >= SUBSCRIPTION_LIMITS.fiveHour)
    over.push(`its 5-hour limit is at ${Math.round(l.fiveHour.usedPercentage)}%`);
  if (l?.sevenDay && l.sevenDay.usedPercentage >= SUBSCRIPTION_LIMITS.sevenDay)
    over.push(`its weekly limit is at ${Math.round(l.sevenDay.usedPercentage)}%`);
  return over.length ? over.join(" and ") : null;
}

export function pickBackend(i: {
  policy: BrainPolicy;
  /** The API spend is past its soft limit for the month. */
  softReached: boolean;
  /** The API said the credit balance is too low (this month). */
  creditsOut: boolean;
  limits: RateLimits | null;
  /** The thread's mode thinks on the subscription (step D3). */
  session?: boolean;
}): BackendChoice {
  if (i.policy === "api") return { backend: "api", why: "Duck's brain is set to the API" };
  if (i.policy === "subscription") return { backend: "subscription", why: "Duck's brain is set to your subscription" };
  if (i.session) {
    const over = subscriptionOver(i.limits);
    if (over) return { backend: "api", why: `this mode thinks on your subscription, but it's busy (${over})` };
    return { backend: "subscription", why: "this mode is set to think there" };
  }
  if (!i.softReached && !i.creditsOut) return { backend: "api", why: "the API budget has room again" };
  const short = i.creditsOut ? "the API credit balance is too low" : "Duck's API spend is past its soft limit";
  const over = subscriptionOver(i.limits);
  if (over) return { backend: "api", why: `${short}, but your subscription is busy (${over})` };
  return { backend: "subscription", why: short };
}

/** The card on a thread's first turn on the other brain. */
export function switchCard(c: BackendChoice): string {
  return c.backend === "subscription" ? `Now answering on your subscription: ${c.why}.` : `Back on the API: ${c.why}.`;
}

/** An API error that says the credits are gone (not the budget's own cap, which
 *  the proxy enforces with its own message). */
export function creditsGone(e: unknown): boolean {
  const msg = e instanceof Error ? e.message : String(e);
  return /credit balance is too low/i.test(msg);
}

// ── an autonomous run's orchestrator (AM3.2) ────────────────────────────────

/** An autonomous run's brain setting: the daily cap's rule, or held on one. */
export type RunBrainSetting = "auto" | "api" | "subscription";

export interface RunBrainChoice extends BackendChoice {
  /** The subscription is the brain but it's past the run's pause line: the
   *  orchestrator waits until `until` (ms), saying why. */
  wait?: { why: string; until: number };
}

const usd = (n: number) => `$${n.toFixed(2)}`;
const usd0 = (n: number) => (Number.isInteger(n) ? `$${n}` : usd(n));

/**
 * Where a run's orchestrator thinks its next turn (autonomous plan, "The daily
 * cap"). `auto`: the API until the day's autonomous spend reaches the cap, then
 * the subscription until local midnight (the ledger's day). `api` stays past the
 * cap and `subscription` goes now, until you change it or the run ends. Duck's
 * monthly cap is the hard stop for the API whatever the setting: the proxy
 * refuses, so the subscription takes it.
 */
export function pickRunBrain(i: {
  brain: RunBrainSetting;
  /** Today's autonomous spend, every run's. */
  spentUsd: number;
  capUsd: number;
  /** Duck's monthly budget is spent. */
  monthCapped: boolean;
  /** The subscription is past the run's pause line (null: it has room). */
  full: { why: string; until: number } | null;
}): RunBrainChoice {
  let c: BackendChoice;
  if (i.monthCapped && i.brain !== "subscription")
    c = { backend: "subscription", why: "Duck's monthly API budget is spent" };
  else if (i.brain === "api") c = { backend: "api", why: "you set it to stay on the API" };
  else if (i.brain === "subscription") c = { backend: "subscription", why: "you set it to think on your subscription" };
  else if (i.spentUsd >= i.capUsd)
    c = { backend: "subscription", why: `today's autonomous spend (${usd(i.spentUsd)}) reached the ${usd0(i.capUsd)} daily cap` };
  else c = { backend: "api", why: `today's autonomous spend (${usd(i.spentUsd)}) is under the ${usd0(i.capUsd)} daily cap` };
  if (c.backend === "subscription" && i.full) return { ...c, wait: i.full };
  return c;
}

/** The feed's post when the orchestrator moves between brains. */
export function runSwitchPost(c: BackendChoice, first: boolean): string {
  if (first) return c.backend === "subscription" ? `The orchestrator starts on your subscription: ${c.why}.` : `The orchestrator starts on the API: ${c.why}.`;
  return c.backend === "subscription"
    ? `The orchestrator moved to your subscription: ${c.why}. It picked up from the run's record.`
    : `The orchestrator is back on the API: ${c.why}. It picked up from the run's record.`;
}
