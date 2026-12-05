// AM5.3's pieces on their own: the guide in `config/improvement.md`, the daily
// allowance, the bar's checks and what the feed says. The tools are tested with the
// whole orchestrator (`orchestrator.test.ts`, "improvement sessions").

import { describe, expect, it } from "vitest";

import type { Run } from "../ipc/autonomous";
import { problemsWith } from "../assistant/config";
import {
  barRefusal,
  buildBody,
  findingsText,
  guideParts,
  IMPROVEMENT_GUIDE,
  localDay,
  nothingPassedText,
  reviewOn,
  reviewPrompt,
  type Finding,
} from "./improve";
import { runSettings, settingsPatch } from "./settings";

const finding = (o: Partial<Finding>): Finding => ({
  title: "Save can lose data",
  kind: "bug",
  where: "src/save.ts:42",
  evidence: "writeFile isn't awaited before the rename, so a crash between them leaves an empty save.",
  impact: "A crash while saving empties the player's save.",
  fix: "Await the write before the rename.",
  build: true,
  why: "A real data-loss bug on an ordinary path.",
  ...o,
});

describe("the guide (config/improvement.md)", () => {
  it("has the review the worker is told and the bar the orchestrator judges by", () => {
    const { review, bar } = guideParts(IMPROVEMENT_GUIDE);
    expect(review).toContain("This is a read-only review: change nothing.");
    expect(review).not.toContain("A finding passes only when");
    expect(bar).toContain("A finding passes only when all of these hold");
    expect(bar).toContain("When in doubt, it doesn't pass.");
    expect(problemsWith("improvement.md", IMPROVEMENT_GUIDE)).toEqual([]);
  });

  it("is refused (and the default used) without either section", () => {
    const noBar = IMPROVEMENT_GUIDE.slice(0, IMPROVEMENT_GUIDE.indexOf("## The bar"));
    expect(problemsWith("improvement.md", noBar)).toEqual(['it needs a "## The bar" section: what a finding must meet to be built']);
  });

  it("gives the reviewer the review and its focus, and tells it to commit nothing", () => {
    const text = reviewPrompt({ title: "Improvement review", body: "Look first at: the save code" }, IMPROVEMENT_GUIDE);
    expect(text).toContain("Look first at: the save code");
    expect(text).toContain("Don't edit, create or delete files, don't commit");
    expect(text).toContain("commit nothing");
    expect(text).not.toContain("A finding passes only when");
  });
});

describe("the daily allowance", () => {
  const run = (id: string, projectId: string, reviews: unknown): Run => ({ id, projectId, settings: { reviews } }) as unknown as Run;
  const at = new Date(2026, 11, 5, 23, 30).getTime();

  it("counts every run of the project, by local day", () => {
    expect(localDay(at)).toBe("2026-12-05");
    expect(localDay(at + 60 * 60_000)).toBe("2026-12-06");
    const runs = [run("r2", "p1", []), run("r1", "p1", [{ task: "t9", day: "2026-12-05", judged: true }]), run("x", "p2", [{ task: "t1", day: "2026-12-06", judged: false }])];
    expect(reviewOn(runs, "p1", "2026-12-05")).toMatchObject({ run: { id: "r1" }, review: { task: "t9" } });
    expect(reviewOn(runs, "p1", "2026-12-06")).toBeNull();
    expect(reviewOn(runs, "p2", "2026-12-06")?.review.task).toBe("t1");
  });

  it("is the run's own record, never set from outside", () => {
    expect(runSettings({ reviews: [{ task: "t1", day: "2026-12-05" }, { task: "t2", day: "yesterday" }, "junk"] }).reviews).toEqual([{ task: "t1", day: "2026-12-05", judged: false }]);
    expect(settingsPatch({ reviews: [], workers: 2 })).toEqual({ workers: 2 });
  });
});

describe("the bar", () => {
  it("never builds taste or churn, nor a finding without evidence, a place or a fix", () => {
    expect(barRefusal(finding({}))).toBeNull();
    expect(barRefusal(finding({ kind: "taste" }))).toBe('"Save can lose data" is taste: taste and churn never pass the bar');
    expect(barRefusal(finding({ kind: "churn" }))).toBe('"Save can lose data" is churn: taste and churn never pass the bar');
    expect(barRefusal(finding({ evidence: "I think so" }))).toMatch(/no evidence to speak of/);
    expect(barRefusal(finding({ where: " " }))).toMatch(/doesn't say where/);
    expect(barRefusal(finding({ fix: undefined }))).toMatch(/has no fix/);
    // What isn't built needs nothing.
    expect(barRefusal(finding({ kind: "taste", evidence: "", fix: undefined, build: false }))).toBeNull();
  });

  it("turns a passing finding into a task that changes only what it must", () => {
    const body = buildBody(finding({}));
    expect(body).toContain("Where: src/save.ts:42");
    expect(body).toContain("Why it passed: A real data-loss bug on an ordinary path.");
    expect(body).toContain("Nothing else: no refactors, renames or style changes around it.");
  });

  it("says nothing changes when nothing passes, naming taste-only reviews", () => {
    expect(nothingPassedText([])).toBe("The improvement review found nothing worth fixing. Nothing changes.");
    expect(nothingPassedText([finding({ kind: "taste", build: false }), finding({ kind: "churn", build: false })])).toBe(
      "The improvement review found 2 things of taste and churn only, and none cleared the bar (a real bug, fragility or risk, with evidence). Nothing changes.",
    );
    expect(nothingPassedText([finding({ build: false })])).toBe("The improvement review found 1 thing, and none cleared the bar (a real bug, fragility or risk, with evidence). Nothing changes.");
  });

  it("keeps every finding with its verdict", () => {
    const text = findingsText("2026-12-05", { title: "Improvement review", id: "t1" }, [finding({}), finding({ title: "Rename helpers", kind: "taste", build: false, why: "Taste." })]);
    expect(text).toContain("# Improvement review (t1), 2026-12-05");
    expect(text).toContain("## 1. Save can lose data: passed, built");
    expect(text).toContain("## 2. Rename helpers: didn't pass\n- Kind: taste");
    expect(text).toContain("- Verdict: Taste.");
  });
});
