import { describe, expect, it } from "vitest";

import { branchTakenBy, stepId, stepTakenBy, trackerSteps, unfinishedItems, type TakenFacts } from "./unfinished";

const PLAN = `# Tutors plan

Some text with a [ ] box that isn't the tracker.

- [ ] not in the tracker either

## Progress

- [x] T1.1 The manifest
- [ ] T1.4 Tutor sessions (needs T1.3)
- [ ] T2.1 Lessons
  - [ ] a nested note
* [ ] Polish the copy

## Notes

- [ ] after the tracker
`;

const none: TakenFacts = { tasks: [], sessions: [] };

describe("the plan trackers (AM7.3)", () => {
  it("lists the Progress list's unticked steps in order, with their ids", () => {
    expect(trackerSteps(PLAN, "documentation/tutors-plan.md")).toEqual([
      { plan: "documentation/tutors-plan.md", id: "T1.4", title: "T1.4 Tutor sessions (needs T1.3)" },
      { plan: "documentation/tutors-plan.md", id: "T2.1", title: "T2.1 Lessons" },
      { plan: "documentation/tutors-plan.md", id: null, title: "a nested note" },
      { plan: "documentation/tutors-plan.md", id: null, title: "Polish the copy" },
    ]);
    expect(trackerSteps("# A plan\n\n- [ ] no tracker here\n", "a-plan.md")).toEqual([]);
  });

  it("knows a step's id", () => {
    expect(stepId("AM7.2 Duck starts a run")).toBe("AM7.2");
    expect(stepId("T3.2b Drill games")).toBe("T3.2b");
    expect(stepId("S1 Spanish")).toBe("S1");
    expect(stepId("Polish the copy")).toBeNull();
  });
});

describe("what's being worked on (AM7.3)", () => {
  const step = { plan: "p-plan.md", id: "T1.4", title: "T1.4 Tutor sessions" };

  it("takes a step that a live task or an open session names, and only by its whole id", () => {
    expect(stepTakenBy(step, { tasks: [{ title: "T1.4 Tutor sessions", body: "", branch: null, state: "running" }], sessions: [] })).toBe('the run\'s task "T1.4 Tutor sessions"');
    expect(stepTakenBy(step, { tasks: [], sessions: [{ title: "tutors T1.4", phase: "idle", worktreeBranch: null }] })).toBe('the session "tutors T1.4"');
    // Not by a closed session, a finished task, a longer id, or a sub-step.
    const closed: TakenFacts = {
      tasks: [
        { title: "T1.4 done", body: "", branch: null, state: "landed" },
        { title: "T1.45 other", body: "", branch: null, state: "running" },
        { title: "T1.4.1 a part", body: "", branch: null, state: "running" },
      ],
      sessions: [{ title: "T1.4", phase: "offline", worktreeBranch: null }],
    };
    expect(stepTakenBy(step, closed)).toBeUndefined();
    expect(stepTakenBy({ ...step, id: null }, { tasks: [], sessions: [{ title: "anything", phase: "idle", worktreeBranch: null }] })).toBeUndefined();
  });

  it("takes a branch a live session or a started task works on", () => {
    expect(branchTakenBy("agent/x", { tasks: [], sessions: [{ title: "fix", phase: "working", worktreeBranch: "agent/x" }] })).toBe('the session "fix"');
    expect(branchTakenBy("agent/x", { tasks: [{ title: "Carry on x", body: "", branch: "agent/x", state: "running" }], sessions: [] })).toBe('the run\'s task "Carry on x"');
    expect(branchTakenBy("agent/x", { tasks: [], sessions: [{ title: "fix", phase: "ended", worktreeBranch: "agent/x" }] })).toBeUndefined();
  });
});

describe("the order (AM7.3)", () => {
  it("puts the free items oldest first, a plan's steps in their order, and the taken ones last", () => {
    const steps = trackerSteps(PLAN, "tutors-plan.md").slice(0, 2);
    const items = unfinishedItems(
      [...steps, { plan: "old-plan.md", id: "O9", title: "O9 Old step" }],
      {
        branches: [
          { name: "agent/abandoned", ahead: 2, last: "abc half done", date: 1_500 },
          { name: "agent/in-use", ahead: 1, last: "def busy", date: 1_000 },
        ],
        plansAdded: { "tutors-plan.md": 2_000, "old-plan.md": 1_200 },
      },
      { tasks: [], sessions: [{ title: "T2.1 lessons", phase: "working", worktreeBranch: "agent/in-use" }] },
    );
    expect(items.map((x) => [x.what, x.takenBy ?? null])).toEqual([
      ["O9 Old step", null],
      ["agent/abandoned", null],
      ["T1.4 Tutor sessions (needs T1.3)", null],
      // Taken ones last, by age too.
      ["agent/in-use", 'the session "T2.1 lessons"'],
      ["T2.1 Lessons", 'the session "T2.1 lessons"'],
    ]);
    expect(items[1]).toMatchObject({ kind: "branch", ahead: 2, last: "abc half done", since: 1_500 });
    expect(unfinishedItems([], { branches: [], plansAdded: {} }, none)).toEqual([]);
  });
});
