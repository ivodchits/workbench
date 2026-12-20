import { describe, expect, it } from "vitest";
import type { CleanupScan } from "../../ipc/git";
import { age, initialTicks, inUseDirs, picked, repoLine, worktreeKey } from "./cleanup";

const scan = (over: Partial<CleanupScan> = {}): CleanupScan => ({
  base: "main",
  branches: [
    { name: "agent/1", reason: "merged", ticked: true, short: "a1", subject: "x", date: 0, lost: [], lostCount: 0 },
    { name: "fix", reason: "gone", ticked: false, short: "b2", subject: "y", date: 0, lost: ["b2 y"], lostCount: 1 },
  ],
  worktrees: [
    { path: "C:/w/a", branch: "agent/2", reason: "landed", ticked: true, withBranch: true, lost: [], lostCount: 0, unlanded: 0 },
    { path: "C:/Temp/b", branch: null, reason: "temp", ticked: false, withBranch: false, lost: [], lostCount: 0, unlanded: 2 },
  ],
  unpushed: [],
  stashes: [],
  removed: [],
  ...over,
});

describe("cleanup", () => {
  it("ticks merged branches and landed worktrees only", () => {
    const t = initialTicks(scan());
    expect([...t].sort()).toEqual(["b:agent/1", "w:C:/w/a"]);
    expect(picked(scan(), t)).toEqual({ branches: ["agent/1"], worktrees: ["C:/w/a"] });
  });

  it("picks only rows the scan still has", () => {
    const t = new Set([worktreeKey("C:/gone"), "b:fix"]);
    expect(picked(scan(), t)).toEqual({ branches: ["fix"], worktrees: [] });
  });

  it("says a repo's line, or nothing", () => {
    expect(repoLine(scan())).toBe("2 branches, 2 worktrees to clean");
    expect(repoLine(scan({ branches: [], worktrees: [], unpushed: [{ branch: "x", ahead: 1, upstream: null }] }))).toBe("1 branch unpushed");
    expect(repoLine(scan({ branches: [], worktrees: [] }))).toBeNull();
  });

  it("lists each folder in use once", () => {
    expect(inUseDirs([{ workingDir: "A:/r" }, { workingDir: "A:/r" }, { workingDir: "" }])).toEqual(["A:/r"]);
  });

  it("says ages in a word or two", () => {
    const now = 100 * 86400 * 1000;
    expect(age(100 * 86400, now)).toBe("today");
    expect(age(97 * 86400, now)).toBe("3 days");
    expect(age(65 * 86400, now)).toBe("5 weeks");
    expect(age(0, now)).toBe("3 months");
  });
});
