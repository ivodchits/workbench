// A run's settings (autonomous plan, "Keeping the work going" and "The daily cap").
// Kept as JSON on the run; whatever is stored is read through `runSettings`, so a
// run started by an older build gets today's defaults for what it lacks.

import { runUsage, type RunUsage } from "./usage";

export type Brain = "auto" | "api" | "subscription";
/** Where the orchestrator's current thread thinks (AM3.2). */
export type BrainNow = "api" | "subscription";
export type WorkerEffort = "medium" | "high";

/** An improvement review on its run (AM5.3): its task, the local day it started
 *  (`YYYY-MM-DD`), and whether its findings were judged. */
export interface Review {
  task: string;
  day: string;
  judged: boolean;
}

/** A task waiting for its machine (AM6.5): off when it was to start (`off`), gone
 *  while its worker was at work (`gone`), or there without the project
 *  (`project`). `since` is when it began to wait; `decision` the one put to you
 *  about it, once asked. */
export interface Away {
  machine: string;
  why: "off" | "gone" | "project";
  since: number;
  decision: string | null;
  /** Its shepherd was held when the machine went (`gone`): it goes on when it's back. */
  held: boolean;
}

export interface RunSettings {
  /** Workers for the work the run chose (plans beyond the brief, proposals). */
  workers: number;
  /** At most this many workers at once, your own tasks included. */
  ceiling: number;
  /** The workers' model and effort. */
  model: string;
  effort: WorkerEffort;
  /** Pause at 95% of both subscription windows instead of 90% / 85%. */
  ignoreLimits: boolean;
  /** The orchestrator's brain: the daily-cap rule, or held on one. */
  brain: Brain;
  /** The orchestrator thinks on the API until this much autonomous spend a day. */
  dailyCapUsd: number;
  /** The orchestrator starts a fresh thread from the briefing past this many input tokens. */
  refreshTokens: number;
  /** Exclusive resources (one dev server port, one device): two running tasks
   *  never share one. The project's docs may name more. */
  resources: string[];
  /** The slots (worktree folders) the run's workers have used, for the report
   *  and for reclaiming the extra ones when it ends. */
  slots: string[];
  /** The branch tasks start from and land on: the project checkout's when the
   *  first worker started. */
  target: string | null;
  /** The brain the orchestrator's current thread thinks on; null before its first
   *  turn. A different pick for the next turn starts a new thread (AM3.2). */
  brainNow: BrainNow | null;
  /** Your posts the orchestrator keeps as standing instructions (AM5.1): every
   *  briefing carries them verbatim, however old. */
  standing: number[];
  /** The orchestrator's thread grew past `refreshTokens` and wrote its handoff:
   *  its next turn starts a new thread from the briefing (AM5.1). */
  rotateNext: boolean;
  /** How many times its thread was replaced (a size rotation or a brain move). */
  rotations: number;
  /** What Continue sends each worker, by task, drafted while the run is stopped
   *  (AM5.2); the rest get "carry on". */
  corrections: Record<string, string>;
  /** The run's improvement reviews (AM5.3): one a day per project, across runs. */
  reviews: Review[];
  /** Each worker's transcript (its Claude Code session id), by task, kept so a
   *  past run's history can open it after the worker's session is closed (AM6.1). */
  transcripts: Record<string, string>;
  /** The machine the run lives on (AM6.4): its fleet id and name, set at start.
   *  Its tasks run there unless you name another machine. Null without a fleet. */
  home: { id: string; name: string } | null;
  /** The tasks waiting for their machine, by task (AM6.5). */
  away: Record<string, Away>;
  /** The slots the run's workers used on other machines, by machine (AM6.5: what
   *  the run cleans up there when it ends). */
  slotsAway: Record<string, string[]>;
  /** What's left to clean up after the run ended, by machine ("" is home): the
   *  slots of a machine that was off, cleaned when it next connects (AM6.5). */
  cleanup: Record<string, string[]>;
  /** What its thinking cost so far, by layer (AM7.1). */
  usage: RunUsage;
  /** Calls you allowed for the rest of a task, by task (AM7.4): the same prompt
   *  from that task's worker is answered Yes without asking again. */
  allowed: Record<string, string[]>;
}

/** The settings the run keeps for itself, never set from outside. */
const OWN: readonly (keyof RunSettings)[] = ["slots", "target", "brainNow", "standing", "rotateNext", "rotations", "corrections", "reviews", "transcripts", "home", "away", "slotsAway", "cleanup", "usage", "allowed"];

/** A change asked for from the view, the phone or the feed: the run's own
 *  bookkeeping left out. */
export function settingsPatch(raw: Partial<RunSettings> | null | undefined): Partial<RunSettings> {
  const out: Partial<RunSettings> = { ...(raw ?? {}) };
  for (const k of OWN) delete out[k];
  return out;
}

export const DEFAULT_SETTINGS: RunSettings = {
  workers: 3,
  ceiling: 10,
  model: "opus",
  effort: "medium",
  ignoreLimits: false,
  brain: "auto",
  dailyCapUsd: 7,
  refreshTokens: 350_000,
  resources: [],
  slots: [],
  target: null,
  brainNow: null,
  standing: [],
  rotateNext: false,
  rotations: 0,
  corrections: {},
  reviews: [],
  transcripts: {},
  home: null,
  away: {},
  slotsAway: {},
  cleanup: {},
  usage: {},
  allowed: {},
};

/** A correction's most, and the most tasks with one. */
export const CORRECTION_MAX = 20_000;
const CORRECTIONS_MAX = 50;

function corrections(raw: unknown, fallback: Record<string, string>): Record<string, string> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return fallback;
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>).slice(0, CORRECTIONS_MAX))
    if (k.length <= 64 && typeof v === "string" && v.trim()) out[k] = v.slice(0, CORRECTION_MAX);
  return out;
}

/** At most this many reviews are kept on a run. */
const REVIEWS_MAX = 60;

function reviews(raw: unknown, fallback: Review[]): Review[] {
  if (!Array.isArray(raw)) return fallback;
  const out: Review[] = [];
  for (const v of raw) {
    const r = (v ?? {}) as Partial<Record<keyof Review, unknown>>;
    if (typeof r.task === "string" && r.task && r.task.length <= 64 && typeof r.day === "string" && /^\d{4}-\d{2}-\d{2}$/.test(r.day))
      out.push({ task: r.task, day: r.day, judged: r.judged === true });
  }
  return out.slice(-REVIEWS_MAX);
}

/** At most this many transcripts are kept on a run. */
const TRANSCRIPTS_MAX = 300;

function transcripts(raw: unknown, fallback: Record<string, string>): Record<string, string> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return fallback;
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>).slice(-TRANSCRIPTS_MAX))
    if (k.length <= 64 && typeof v === "string" && /^[A-Za-z0-9-]{8,64}$/.test(v)) out[k] = v;
  return out;
}

/** At most this many standing instructions. */
export const STANDING_MAX = 200;

/** A list of names: trimmed, non-empty, unique, each and all bounded. */
function names(raw: unknown, fallback: string[], max = 20): string[] {
  if (!Array.isArray(raw)) return fallback;
  const out: string[] = [];
  for (const v of raw) {
    if (typeof v !== "string") continue;
    const n = v.trim().slice(0, 100);
    if (n && !out.includes(n)) out.push(n);
  }
  return out.slice(0, max);
}

const clamp = (n: unknown, lo: number, hi: number, fallback: number): number =>
  typeof n === "number" && Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : fallback;

/** Settings from whatever was stored or asked for, each value in range. */
export function runSettings(raw: unknown, base: RunSettings = DEFAULT_SETTINGS): RunSettings {
  const r = (raw && typeof raw === "object" ? raw : {}) as Partial<Record<keyof RunSettings, unknown>>;
  const ceiling = Math.round(clamp(r.ceiling, 1, 20, base.ceiling));
  return {
    workers: Math.round(clamp(r.workers, 1, ceiling, Math.min(base.workers, ceiling))),
    ceiling,
    model: typeof r.model === "string" && /^[a-z0-9.\-[\]]{1,40}$/i.test(r.model) ? r.model : base.model,
    effort: r.effort === "medium" || r.effort === "high" ? r.effort : base.effort,
    ignoreLimits: typeof r.ignoreLimits === "boolean" ? r.ignoreLimits : base.ignoreLimits,
    brain: r.brain === "auto" || r.brain === "api" || r.brain === "subscription" ? r.brain : base.brain,
    dailyCapUsd: clamp(r.dailyCapUsd, 0, 1000, base.dailyCapUsd),
    refreshTokens: Math.round(clamp(r.refreshTokens, 50_000, 800_000, base.refreshTokens)),
    resources: names(r.resources, base.resources),
    slots: names(r.slots, base.slots, 40),
    target: typeof r.target === "string" && r.target.trim() && r.target.length <= 200 ? r.target.trim() : base.target,
    brainNow: r.brainNow === "api" || r.brainNow === "subscription" ? r.brainNow : r.brainNow === null ? null : base.brainNow,
    standing: Array.isArray(r.standing)
      ? [...new Set(r.standing.filter((n): n is number => Number.isInteger(n) && (n as number) > 0))].slice(0, STANDING_MAX)
      : base.standing,
    rotateNext: typeof r.rotateNext === "boolean" ? r.rotateNext : base.rotateNext,
    rotations: Math.round(clamp(r.rotations, 0, 1_000_000, base.rotations)),
    corrections: corrections(r.corrections, base.corrections),
    reviews: reviews(r.reviews, base.reviews),
    transcripts: transcripts(r.transcripts, base.transcripts),
    home: machineRef(r.home, base.home),
    away: away(r.away, base.away),
    slotsAway: slotLists(r.slotsAway, base.slotsAway),
    cleanup: slotLists(r.cleanup, base.cleanup),
    usage: runUsage(r.usage, base.usage),
    allowed: allowedCalls(r.allowed, base.allowed),
  };
}

/** Calls allowed per task: at most 50 tasks, 30 calls each, a call's line at most 500. */
function allowedCalls(raw: unknown, fallback: Record<string, string[]>): Record<string, string[]> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return fallback;
  const out: Record<string, string[]> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>).slice(-50)) {
    if (k.length > 64 || !Array.isArray(v)) continue;
    const calls = [...new Set(v.filter((c): c is string => typeof c === "string" && !!c.trim() && c.length <= 500))].slice(-30);
    if (calls.length) out[k] = calls;
  }
  return out;
}

const AWAY_WHY = new Set<Away["why"]>(["off", "gone", "project"]);

function away(raw: unknown, fallback: Record<string, Away>): Record<string, Away> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return fallback;
  const out: Record<string, Away> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>).slice(0, 200)) {
    const a = (v ?? {}) as Partial<Record<keyof Away, unknown>>;
    if (k.length > 64 || typeof a.machine !== "string" || !a.machine || a.machine.length > 100 || !AWAY_WHY.has(a.why as Away["why"])) continue;
    if (typeof a.since !== "number" || !Number.isFinite(a.since)) continue;
    out[k] = {
      machine: a.machine,
      why: a.why as Away["why"],
      since: a.since,
      decision: typeof a.decision === "string" && a.decision ? a.decision : null,
      held: a.held === true,
    };
  }
  return out;
}

/** Slot names by machine. */
function slotLists(raw: unknown, fallback: Record<string, string[]>): Record<string, string[]> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return fallback;
  const out: Record<string, string[]> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>).slice(0, 20)) {
    if (k.length > 100) continue;
    const list = names(v, [], 40);
    if (list.length) out[k] = list;
  }
  return out;
}

function machineRef(raw: unknown, fallback: RunSettings["home"]): RunSettings["home"] {
  if (raw === null) return null;
  const m = (raw ?? {}) as { id?: unknown; name?: unknown };
  return typeof m.id === "string" && m.id && m.id.length <= 100 && typeof m.name === "string" && m.name.length <= 100 ? { id: m.id, name: m.name } : fallback;
}
