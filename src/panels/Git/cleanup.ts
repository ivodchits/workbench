// Repo cleanup (efficiency plan G2): the dialog's pure half — what starts ticked,
// what a repo's one line across projects says, and which folders are in use.

import type { CleanupScan } from "../../ipc/git";
import type { Instance } from "../../ipc/registry";

/** A row's key in the tick set: branches and worktrees can't collide. */
export const branchKey = (name: string) => `b:${name}`;
export const worktreeKey = (path: string) => `w:${path}`;

/** What starts ticked: merged branches and landed or missing worktrees. */
export function initialTicks(scan: CleanupScan): Set<string> {
  return new Set([
    ...scan.branches.filter((b) => b.ticked).map((b) => branchKey(b.name)),
    ...scan.worktrees.filter((w) => w.ticked).map((w) => worktreeKey(w.path)),
  ]);
}

/** The ticked rows, split for `gitCleanupApply`; only rows the scan has. */
export function picked(scan: CleanupScan, ticks: ReadonlySet<string>): { branches: string[]; worktrees: string[] } {
  return {
    branches: scan.branches.filter((b) => ticks.has(branchKey(b.name))).map((b) => b.name),
    worktrees: scan.worktrees.filter((w) => ticks.has(worktreeKey(w.path))).map((w) => w.path),
  };
}

/** The folders under `rootPath` that sessions on the rail work in: never offered. */
export function inUseDirs(instances: readonly Pick<Instance, "workingDir">[]): string[] {
  return [...new Set(instances.map((i) => i.workingDir).filter((d) => d))];
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** A repo's line across projects, or null when there's nothing to clean or push. */
export function repoLine(scan: CleanupScan): string | null {
  const parts: string[] = [];
  const clean = scan.branches.length + scan.worktrees.length;
  if (clean > 0) {
    const bits = [
      scan.branches.length > 0 && plural(scan.branches.length, "branch", "branches"),
      scan.worktrees.length > 0 && plural(scan.worktrees.length, "worktree"),
    ].filter(Boolean);
    parts.push(`${bits.join(", ")} to clean`);
  }
  if (scan.unpushed.length > 0) parts.push(`${plural(scan.unpushed.length, "branch", "branches")} unpushed`);
  return parts.length ? parts.join(" · ") : null;
}

/** Why a row is offered, in words. */
export function reasonText(reason: string, base: string): string {
  switch (reason) {
    case "merged":
      return `merged into ${base}`;
    case "gone":
      return "its upstream is gone";
    case "landed":
      return `nothing on it that ${base} hasn't`;
    case "missing":
      return "its folder is gone already";
    case "temp":
      return "in a temp folder";
    default:
      return reason;
  }
}

/** How old something is, in a word or two: "3 days", "5 weeks". */
export function age(epochSeconds: number, nowMs: number): string {
  const days = Math.max(0, Math.floor((nowMs / 1000 - epochSeconds) / 86400));
  if (days < 1) return "today";
  if (days < 14) return plural(days, "day");
  if (days < 60) return plural(Math.floor(days / 7), "week");
  return plural(Math.floor(days / 30), "month");
}
