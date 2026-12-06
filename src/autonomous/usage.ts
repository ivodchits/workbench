// What a run's thinking cost, by layer (autonomous plan AM7.1), kept on the run's
// settings as it happens:
//
// - **orchestrator:** its turns on the API, each call the proxy meters while the
//   run is thinking (tokens and the ledger's $, split like the spend meter's).
// - **subscription:** its turns on the subscription brain: counted, with no tokens
//   or $ to read (headless `claude -p` is the subscription's, not the ledger's).
// - **shepherd:** its workers' shepherds' calls (Sonnet reviews, questions,
//   stalls), read off each call's own usage and priced like the API worker's card.
//
// The workers themselves are Claude Code sessions on the subscription: their tokens
// aren't the API's, so no layer counts them.

export const LAYERS = ["orchestrator", "subscription", "shepherd"] as const;
export type Layer = (typeof LAYERS)[number];

export interface LayerUsage {
  calls: number;
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  usd: number;
}

export type RunUsage = Partial<Record<Layer, LayerUsage>>;

const FIELDS = ["calls", "input", "output", "cacheRead", "cacheWrite", "usd"] as const;

const ZERO: LayerUsage = { calls: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, usd: 0 };

const count = (n: unknown): number => (typeof n === "number" && Number.isFinite(n) && n > 0 ? n : 0);

/** One more call (or turn) on `layer`. */
export function addUsage(u: RunUsage, layer: Layer, add: Partial<LayerUsage>): RunUsage {
  const was = u[layer] ?? ZERO;
  const next = { ...was };
  for (const k of FIELDS) next[k] = was[k] + count(add[k]);
  return { ...u, [layer]: next };
}

/** The stored tally, each number sane; unknown layers dropped. */
export function runUsage(raw: unknown, fallback: RunUsage = {}): RunUsage {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return fallback;
  const out: RunUsage = {};
  for (const layer of LAYERS) {
    const v = (raw as Record<string, unknown>)[layer];
    if (!v || typeof v !== "object") continue;
    const l = { ...ZERO };
    for (const k of FIELDS) l[k] = count((v as Record<string, unknown>)[k]);
    out[layer] = l;
  }
  return out;
}

/** A usage record's tokens as the proxy reports them (`usage.rs`'s `Usage`). */
export interface ProxyUsage {
  input?: number;
  output?: number;
  cache_write_5m?: number;
  cache_write_1h?: number;
  cache_read?: number;
}

export function fromProxy(u: ProxyUsage | undefined, usd: number): Partial<LayerUsage> {
  return {
    calls: 1,
    input: u?.input ?? 0,
    output: u?.output ?? 0,
    cacheRead: u?.cache_read ?? 0,
    cacheWrite: (u?.cache_write_5m ?? 0) + (u?.cache_write_1h ?? 0),
    usd,
  };
}

/** The API's own `usage` on a response. */
export interface ApiUsage {
  input_tokens?: number | null;
  output_tokens?: number | null;
  cache_read_input_tokens?: number | null;
  cache_creation_input_tokens?: number | null;
}

export function fromApi(u: ApiUsage, usd: number): Partial<LayerUsage> {
  return {
    calls: 1,
    input: u.input_tokens ?? 0,
    output: u.output_tokens ?? 0,
    cacheRead: u.cache_read_input_tokens ?? 0,
    cacheWrite: u.cache_creation_input_tokens ?? 0,
    usd,
  };
}
