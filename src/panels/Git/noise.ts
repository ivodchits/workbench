// The churn guard's plain half (efficiency plan G1): what git's refusal names, and
// how a noise file's change is said. The panel and the turn-end offer use it.

import type { NoiseFile, NoiseScan } from "../../ipc/git";
import { sizeWords } from "../../transcript/media";

/** The files a checkout, merge or pull refused over ("would be overwritten"), in
 *  the order git listed them; null when the refusal is about something else. */
export function blockedPaths(error: string): string[] | null {
  const lines = error.split(/\r?\n/);
  const out: string[] = [];
  let listing = false;
  for (const line of lines) {
    if (/would be (overwritten|removed) by/.test(line)) {
      listing = true;
      continue;
    }
    if (listing && /^\s+\S/.test(line) && !/^\s*(Please|Aborting)/.test(line)) out.push(line.trim());
    else listing = false;
  }
  return out.length ? out : null;
}

/** Every blocking file is noise a restore would take care of. */
export function onlyNoise(blocked: readonly string[], scan: NoiseScan | null): boolean {
  if (!scan || !blocked.length) return false;
  const noise = new Set(scan.noise.map((f) => f.path));
  return blocked.every((p) => noise.has(p));
}

/** Only noise is left in the working tree: what the end of a turn offers to restore. */
export function onlyNoiseLeft(scan: NoiseScan | null): boolean {
  return !!scan && scan.noise.length > 0 && scan.held.length === 0 && scan.others === 0;
}

/** "+3 −1", "binary · 1.2 KB → 1.3 KB", "new · 2.0 KB", "deleted". */
export function changeWords(f: NoiseFile): string {
  if (f.after === null) return "deleted";
  if (f.untracked) return `new · ${sizeWords(f.after)}`;
  const size = f.before !== null ? `${sizeWords(f.before)} → ${sizeWords(f.after)}` : sizeWords(f.after);
  if (f.added === null || f.removed === null) return `${f.lfs ? "LFS" : "binary"} · ${size}`;
  return `+${f.added} −${f.removed} · ${size}`;
}
