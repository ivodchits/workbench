// A run's settings (autonomous plan, "Keeping the work going" and "The daily cap").
// Kept as JSON on the run; whatever is stored is read through `runSettings`, so a
// run started by an older build gets today's defaults for what it lacks.

export type Brain = "auto" | "api" | "subscription";
/** Where the orchestrator's current thread thinks (AM3.2). */
export type BrainNow = "api" | "subscription";
export type WorkerEffort = "medium" | "high";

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
}

/** The settings the run keeps for itself, never set from outside. */
const OWN: readonly (keyof RunSettings)[] = ["slots", "target", "brainNow"];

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
};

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
    refreshTokens: Math.round(clamp(r.refreshTokens, 50_000, 900_000, base.refreshTokens)),
    resources: names(r.resources, base.resources),
    slots: names(r.slots, base.slots, 40),
    target: typeof r.target === "string" && r.target.trim() && r.target.length <= 200 ? r.target.trim() : base.target,
    brainNow: r.brainNow === "api" || r.brainNow === "subscription" ? r.brainNow : r.brainNow === null ? null : base.brainNow,
  };
}
