import { describe, expect, it } from "vitest";

import { mergeTasks, pickedWords, planBrief, readReply, seedTasks, taskBody, type Plan, type PlanTask } from "./plan";

const task = (over: Partial<PlanTask>): PlanTask => ({
  id: "t",
  title: "a task",
  body: "do it",
  why: "",
  size: "S",
  touches: [],
  lane: "now",
  waitsFor: "",
  yours: false,
  picked: true,
  note: "",
  thread: [],
  ...over,
});

const plan = (tasks: PlanTask[], over: Partial<Plan> = {}): Plan => ({
  projectId: "p1",
  state: "ready",
  error: null,
  session: "s1",
  goal: "",
  talk: [],
  wants: [],
  tasks,
  context: { sessions: [], commits: [], dirty: [], lastRun: null },
  asking: null,
  updated: 0,
  ...over,
});

describe("readReply", () => {
  it("reads the last json block, with the reply in it", () => {
    const text = 'Thinking.\n```json\n{"reply":"old","tasks":[]}\n```\nThen:\n```json\n{"reply":"Here they are.","wants":["push as you go"," ",3],"tasks":[{"id":"a","title":"A"}]}\n```';
    expect(readReply(text)).toEqual({ reply: "Here they are.", tasks: [{ id: "a", title: "A" }], wants: ["push as you go"] });
  });

  it("takes the words before the block when the reply is missing, and null tasks as unchanged", () => {
    expect(readReply('Sure, no change.\n\n```json\n{"tasks": null}\n```')).toEqual({ reply: "Sure, no change.", tasks: null, wants: null });
  });

  it("is null without a block that parses", () => {
    expect(readReply("no block here")).toBeNull();
    expect(readReply("```json\n{not json}\n```")).toBeNull();
    expect(readReply(null)).toBeNull();
  });
});

describe("mergeTasks", () => {
  it("keeps your picks, notes and threads by id, and drops what the planner left out", () => {
    const old = [
      task({ id: "a", picked: false, note: "careful", thread: [{ who: "you", text: "why?", at: 1 }] }),
      task({ id: "gone" }),
    ];
    const out = mergeTasks(old, [{ id: "a", title: "A again", lane: "now" }, { id: "b", title: "B", lane: "after", waits_for: "rail work", size: "l", touches: ["x.ts"] }]);
    expect(out.map((t) => t.id)).toEqual(["a", "b"]);
    expect(out[0]).toMatchObject({ title: "A again", picked: false, note: "careful" });
    expect(out[0].thread).toHaveLength(1);
    // New: picked when it can run now or you asked for it.
    expect(out[1]).toMatchObject({ lane: "after", waitsFor: "rail work", size: "L", touches: ["x.ts"], picked: false });
  });

  it("picks a new task of yours wherever it goes, and mends bad fields", () => {
    const out = mergeTasks([], [{ title: "mine", lane: "ask", yours: true }, { title: "" }, { title: "odd", lane: "later", size: "XL" }]);
    expect(out).toHaveLength(2);
    expect(out[0]).toMatchObject({ yours: true, picked: true, lane: "ask" });
    expect(out[1]).toMatchObject({ lane: "now", size: "M" });
    expect(new Set(out.map((t) => t.id)).size).toBe(2);
  });
});

describe("the run's start", () => {
  const p = plan(
    [
      task({ id: "a", title: "Now one", note: "keep it small", thread: [{ who: "you", text: "tests?", at: 1 }, { who: "planner", text: "yes, two", at: 2 }] }),
      task({ id: "b", title: "After one", lane: "after", waitsFor: "minimize sessions" }),
      task({ id: "c", title: "Ask one", lane: "ask", waitsFor: "are the schemas yours?" }),
      task({ id: "d", title: "Left out", picked: false }),
    ],
    {
      goal: "polish the rail's neighbours",
      talk: [
        { who: "you", text: "polish the rail's neighbours", at: 0 },
        { who: "planner", text: "ok", at: 1 },
        { who: "you", text: "what about my proposals from the previous message?", at: 2 },
      ],
      wants: ["stay out of the rail", "push branches as you go"],
    },
  );

  it("seeds only the picked tasks that can run now, with your note and the thread", () => {
    const seed = seedTasks(p);
    expect(seed.map((t) => t.title)).toEqual(["Now one"]);
    expect(seed[0].body).toContain("Note from the user: keep it small");
    expect(seed[0].body).toContain("Planner: yes, two");
  });

  it("puts the rest in the brief", () => {
    const b = planBrief(p);
    expect(b).toContain("What the user wants:\n- stay out of the rail\n- push branches as you go");
    // The planner's restatement, not the talk as typed: no questions.
    expect(b).not.toContain("proposals from the previous message");
    expect(b).toContain("1. Now one (note: keep it small)");
    expect(b).toMatch(/once what they wait for has landed[\s\S]*After one \(minimize sessions\)/);
    expect(b).toMatch(/Ask the user first[\s\S]*Ask one/);
    expect(b).toMatch(/didn't pick them[\s\S]*- Left out/);
    expect(b).not.toContain("ok");
  });

  it("falls back to the plan's first words before the planner has restated what you want", () => {
    expect(planBrief({ ...p, wants: [] })).toContain("What the user wants:\n- polish the rail's neighbours");
  });

  it("says what's picked", () => {
    expect(pickedWords(p)).toBe("1 start now · 1 waits · 1 asks you first");
  });

  it("leaves empty parts out of a task's body", () => {
    expect(taskBody(task({ body: "x" }))).toBe("x");
  });
});
