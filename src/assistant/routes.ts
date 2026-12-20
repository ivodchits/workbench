// Where each kind of API call runs (efficiency plan S1): the list of every purpose
// that reaches the API through Duck's proxy, what it needs, and its route to the
// subscription.
//
// Most have one setting: `api`, `subscription` or `auto`, which is the API until
// Duck's monthly cap and the subscription after it. On the subscription a call
// waits at the pause line of the 5-hour or weekly window (`limits.ts`), then goes
// to the API if its setting allows. Duck's threads and an autonomous run's
// orchestrator keep their own switches (M3's brain, AM3.2's daily cap); they're in
// the list so the usage view shows everything in one place. What stays on the API
// says why.

import type { Backend } from "./brain/policy";

export type RouteSetting = "auto" | "api" | "subscription";
export const ROUTE_SETTINGS: readonly RouteSetting[] = ["auto", "api", "subscription"];

export type Route =
  /** One setting of its own, this list's. */
  | { kind: "setting" }
  /** A switch of its own elsewhere, with its own rules. */
  | { kind: "own"; where: string }
  /** The API only, and why. */
  | { kind: "api"; why: string };

export interface PurposeEntry {
  id: string;
  /** Short, for the usage view's table. */
  label: string;
  /** What it is, in full. */
  about: string;
  /** The ledger's purposes (`x-wb-purpose`) it covers. */
  purposes: readonly string[];
  /** What its calls need: output, tools, speed. */
  needs: string;
  route: Route;
}

const SETTING: Route = { kind: "setting" };

export const PURPOSES: readonly PurposeEntry[] = [
  {
    id: "thread",
    label: "Duck's threads",
    about: "Duck's conversations",
    purposes: ["thread", "compact"],
    needs: "tools, streaming and the whole conversation; Sonnet, or Haiku past the soft limit",
    route: { kind: "own", where: "Duck's settings, “Duck answers on”: the subscription brain when credits run low" },
  },
  {
    id: "autonomous",
    label: "run orchestrators",
    about: "an autonomous run's orchestrator",
    purposes: ["autonomous"],
    needs: "tools and a long conversation; Opus",
    route: { kind: "own", where: "each run's brain chip: the API up to the daily cap, then the subscription" },
  },
  {
    id: "autopilot",
    label: "autopilot reviews",
    about: "autopilot's and a run's shepherds' turn reviews",
    purposes: ["autopilot-review", "autopilot-question", "autopilot-stall"],
    needs: "structured output; Sonnet; a few seconds don't matter",
    route: SETTING,
  },
  {
    id: "trust",
    label: "judge and delegate",
    about: "the permission judge, and questions and plans handed to Duck",
    purposes: ["judge", "judge2", "delegate-question", "plan-review"],
    needs: "structured output; quick, since a prompt waits on it",
    route: SETTING,
  },
  {
    id: "summaries",
    label: "session summaries",
    about: "a finished turn's summary",
    purposes: ["summary"],
    needs: "structured output; Haiku; no daily cap, only the total limits",
    route: SETTING,
  },
  {
    id: "inbox",
    label: "inbox summaries",
    about: "the inbox's plain-language summaries of finished turns, questions and plans",
    purposes: ["inbox_summary"],
    needs: "structured output; Sonnet, or Haiku as the column sets it; no daily cap, only the total limits",
    route: SETTING,
  },
  {
    id: "primitives",
    label: "titles and memory",
    about: "thread titles, memory consolidation and Duck's Haiku tasks",
    purposes: ["title", "consolidate", "haiku_task"],
    needs: "text or structured output; Haiku",
    route: SETTING,
  },
  {
    id: "voice",
    label: "speech",
    about: "narration, spoken summaries and read-aloud preparation",
    purposes: ["narrate", "speakable_ru", "spoken_summary"],
    needs: "text; Haiku; quick, since speech waits on it",
    route: SETTING,
  },
  {
    id: "daylog",
    label: "the day log",
    about: "the day log's capture and tidy",
    purposes: ["daylog"],
    needs: "structured output; Haiku to capture, Sonnet to tidy",
    route: SETTING,
  },
  {
    id: "office",
    label: "office games",
    about: "the office's chatter, Pictionary, Spanish word and stand-up",
    purposes: ["office_chatter", "office_pictionary", "office_spanish", "office_standup"],
    needs: "structured output, an image for a Pictionary guess; Haiku or Sonnet",
    route: SETTING,
  },
  {
    id: "api-worker",
    label: "API workers",
    about: "worker tasks run on the API",
    purposes: ["api-worker"],
    needs: "tools and the server's web search",
    route: {
      kind: "api",
      why: "they are the API's stand-in for a worker session when the subscription is near its limits; on the subscription, a task runs as a Claude Code worker",
    },
  },
  {
    id: "test",
    label: "key test",
    about: "the API key's test call",
    purposes: ["test"],
    needs: "one token",
    route: { kind: "api", why: "it checks the API key" },
  },
];

/** The entry a ledger purpose belongs to; null for one this list doesn't know. */
export function entryOf(purpose: string): PurposeEntry | null {
  return PURPOSES.find((e) => e.purposes.includes(purpose)) ?? null;
}

/** The settings as kept: an entry's id to its setting (`auto` when absent). */
export type RouteSettings = Partial<Record<string, RouteSetting>>;

/** Keep only known entries with a setting of their own and valid values. */
export function cleanRoutes(raw: unknown): RouteSettings {
  const out: RouteSettings = {};
  if (!raw || typeof raw !== "object") return out;
  for (const e of PURPOSES) {
    const v = (raw as Record<string, unknown>)[e.id];
    if (e.route.kind === "setting" && ROUTE_SETTINGS.includes(v as RouteSetting)) out[e.id] = v as RouteSetting;
  }
  return out;
}

export interface RouteChoice {
  backend: Backend;
  why: string;
  /** On the subscription, but past its pause line: wait until `until` (ms). */
  wait?: { why: string; until: number };
}

/**
 * Where one call runs. `monthCapped`: Duck's monthly API budget is spent. `full`:
 * the subscription is past its pause line (null: it has room). `haiku`: the call
 * is on Haiku, which the proxy still lets through at the cap.
 */
export function pickRoute(i: { setting: RouteSetting; monthCapped: boolean; full: { why: string; until: number } | null; haiku: boolean }): RouteChoice {
  if (i.setting === "api") return { backend: "api", why: "set to the API" };
  if (i.setting === "subscription")
    return i.full ? { backend: "subscription", why: "set to your subscription", wait: i.full } : { backend: "subscription", why: "set to your subscription" };
  if (!i.monthCapped) return { backend: "api", why: "Duck's monthly API budget has room" };
  if (!i.full) return { backend: "subscription", why: "Duck's monthly API budget is spent" };
  // Both are out: Haiku still has the API at the cap; anything else waits.
  if (i.haiku) return { backend: "api", why: `the budget is spent and your subscription is busy (${i.full.why}); Haiku still runs on the API` };
  return { backend: "subscription", why: "Duck's monthly API budget is spent", wait: i.full };
}
