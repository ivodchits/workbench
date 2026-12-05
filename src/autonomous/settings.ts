// A run's settings (autonomous plan, "Keeping the work going" and "The daily cap").
// Kept as JSON on the run; whatever is stored is read through `runSettings`, so a
// run started by an older build gets today's defaults for what it lacks.

export type Brain = "auto" | "api" | "subscription";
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
};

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
  };
}
