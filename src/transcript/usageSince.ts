// The tokens a session's main thread spent since a moment, by type, read back from
// its transcript: what the autopilot's step log records for each step, so a fresh
// start and a compacted one can be compared (efficiency plan N2).
//
// Each assistant line carries its API call's `usage`; one call can be written over
// several lines (one per content block) with the same message id, so the last one
// per id counts. Sidechain (subagent) lines are left out, as in the backend tailer.

import type { TranscriptPage } from "../ipc/transcript";

export interface TokenCounts {
  input: number;
  output: number;
  cacheCreation: number;
  cacheRead: number;
  /** API calls counted. */
  calls: number;
}

const MAX_PAGES = 40;

const num = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) ? v : 0);

/** The usage on `lines` dated at or after `since` (epoch ms). */
export function usageIn(lines: readonly string[], since: number): TokenCounts {
  const byId = new Map<string, Record<string, unknown>>();
  let anon = 0;
  for (const line of lines) {
    if (!line.includes('"usage"')) continue;
    let row: Record<string, unknown>;
    try {
      row = JSON.parse(line) as Record<string, unknown>;
    } catch {
      continue;
    }
    if (row.type !== "assistant" || row.isSidechain === true) continue;
    const at = typeof row.timestamp === "string" ? Date.parse(row.timestamp) : NaN;
    if (!(at >= since)) continue;
    const msg = row.message as Record<string, unknown> | undefined;
    const usage = msg?.usage as Record<string, unknown> | undefined;
    if (!usage) continue;
    byId.set(typeof msg?.id === "string" ? msg.id : `#${anon++}`, usage);
  }
  const out: TokenCounts = { input: 0, output: 0, cacheCreation: 0, cacheRead: 0, calls: byId.size };
  for (const u of byId.values()) {
    out.input += num(u.input_tokens);
    out.output += num(u.output_tokens);
    out.cacheCreation += num(u.cache_creation_input_tokens);
    out.cacheRead += num(u.cache_read_input_tokens);
  }
  return out;
}

/** The earliest timestamp on a page's lines, or null when none is dated. */
function firstDated(lines: readonly string[]): number | null {
  for (const line of lines) {
    const m = /"timestamp":"([^"]+)"/.exec(line);
    const at = m ? Date.parse(m[1]) : NaN;
    if (Number.isFinite(at)) return at;
  }
  return null;
}

/** Page back through the session's current transcript until `since`, and count. */
export async function readUsageSince(readBack: (before?: number) => Promise<TranscriptPage>, since: number): Promise<TokenCounts> {
  const lines: string[] = [];
  let before: number | undefined;
  let session: string | null | undefined;
  for (let n = 0; n < MAX_PAGES; n++) {
    const page = await readBack(before);
    if (session !== undefined && page.sessionId !== session) break;
    session = page.sessionId;
    if (page.lines.length === 0) break;
    lines.unshift(...page.lines);
    const first = firstDated(page.lines);
    if (page.offset <= 0 || (first !== null && first < since)) break;
    before = page.offset;
  }
  return usageIn(lines, since);
}
