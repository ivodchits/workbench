// AM5.2's rules on their own: how many workers start, which task is next, and
// the report Workbench writes. The watcher's timers are tested with the whole
// orchestrator (`orchestrator.test.ts`, "keeping busy").

import { describe, expect, it } from "vitest";

import type { Task } from "../ipc/autonomous";
import type { RateLimits } from "../ipc/usageLimits";
import { cantStart, chosenMax, finalReport, nextTask, workLeft } from "./scheduler";
import { DEFAULT_SETTINGS, runSettings } from "./settings";

const at = 1_000_000;
let n = 0;
const task = (o: Partial<Task>): Task =>
  ({ id: `t${++n}`, runId: "r1", title: `Task ${n}`, body: "", source: "brief", state: "queued", ord: n, slot: null, session: null, branch: null, needs: [], ...o }) as Task;
const limits = (fiveHour: number, sevenDay = 10): RateLimits => ({
  fiveHour: { usedPercentage: fiveHour, resetsAt: at / 1000 + 600 },
  sevenDay: { usedPercentage: sevenDay, resetsAt: at / 1000 + 6000 },
  receivedAt: 0,
});
/** How many of `tasks` start, one after another, under these terms. */
function startAll(tasks: Task[], ctx: Parameters<typeof cantStart>[3], settings = DEFAULT_SETTINGS) {
  const board = tasks.map((t) => ({ ...t }));
  for (const t of board) if (cantStart(t, board, settings, ctx) === null) t.state = "running";
  return board.filter((t) => t.state === "running").length;
}

describe("how many workers start", () => {
  it("runs your tasks unthrottled up to the ceiling: five run five, twelve run ten", () => {
    expect(startAll(Array.from({ length: 5 }, () => task({})), { at })).toBe(5);
    const twelve = Array.from({ length: 12 }, () => task({}));
    expect(startAll(twelve, { at })).toBe(10);
    const board = twelve.map((t, i) => ({ ...t, state: i < 10 ? ("running" as const) : t.state }));
    expect(cantStart(board[10], board, DEFAULT_SETTINGS, { at })).toBe("the run is at its ceiling of 10 workers");
    // A worker blocked on you counts toward nothing.
    board[0].state = "blocked";
    expect(cantStart(board[10], board, DEFAULT_SETTINGS, { at })).toBeNull();
  });

  it("gives the run's chosen work its target, throttled at 70% and 80% of the 5-hour window", () => {
    const plans = () => Array.from({ length: 5 }, () => task({ source: "plan" }));
    expect(startAll(plans(), { at, limits: limits(50) })).toBe(3);
    expect(startAll(plans(), { at, limits: limits(70) })).toBe(2);
    expect(startAll(plans(), { at, limits: limits(80) })).toBe(1);
    expect(chosenMax(DEFAULT_SETTINGS, limits(85), at)).toEqual({ max: 1, why: "the 5-hour limit is at 85%" });
    // A window past its reset counts as reset.
    expect(chosenMax(DEFAULT_SETTINGS, limits(85), at + 700_000)).toEqual({ max: 3, why: null });
    // Your tasks aren't throttled, and don't count toward the chosen work's number.
    expect(startAll([...plans(), task({}), task({}), task({}), task({})], { at, limits: limits(80) })).toBe(5);
    const refusal = (() => {
      const b = [task({ source: "proposal", state: "running" }), task({ source: "proposal" })];
      return cantStart(b[1], b, DEFAULT_SETTINGS, { at, limits: limits(82) });
    })();
    expect(refusal).toBe("work the run chose has at most 1 worker at once (the 5-hour limit is at 82%), and 1 is busy");
  });

  it("starts nothing at the pause line: 90% of 5 hours or 85% of the week, 95% of both when the limits are ignored", () => {
    const yours = () => [task({}), task({})];
    expect(startAll(yours(), { at, limits: limits(89) })).toBe(2);
    expect(startAll(yours(), { at, limits: limits(90) })).toBe(0);
    expect(startAll(yours(), { at, limits: limits(10, 85) })).toBe(0);
    const ignoring = runSettings({ ignoreLimits: true });
    expect(startAll(yours(), { at, limits: limits(94, 94) }, ignoring)).toBe(2);
    expect(startAll(yours(), { at, limits: limits(95) }, ignoring)).toBe(0);
    expect(startAll(yours(), { at, limits: limits(10, 95) }, ignoring)).toBe(0);
    const b = yours();
    expect(cantStart(b[0], b, DEFAULT_SETTINGS, { at, limits: limits(91) })).toMatch(/^the run pauses for the subscription \(the 5-hour limit is at 91%\) until \d\d:\d\d$/);
  });

  it("starts no work beyond the brief in a run that stops when its brief is done", () => {
    const b = [task({ source: "plan" }), task({ source: "user" })];
    expect(cantStart(b[0], b, DEFAULT_SETTINGS, { at, stopWhenDone: true })).toBe("the run stops when its brief is done: only the brief's and the user's tasks start");
    expect(cantStart(b[1], b, DEFAULT_SETTINGS, { at, stopWhenDone: true })).toBeNull();
  });
});

describe("the next task", () => {
  it("is your tasks first, then the plans', then proposals, each in the board's order", () => {
    const proposal = task({ source: "proposal", ord: 1 });
    const plan = task({ source: "plan", ord: 2 });
    const later = task({ source: "user", ord: 4 });
    const brief = task({ source: "brief", ord: 3 });
    expect(nextTask([proposal, plan, later, brief], DEFAULT_SETTINGS, { at })?.id).toBe(brief.id);
    expect(nextTask([proposal, plan, later], DEFAULT_SETTINGS, { at })?.id).toBe(later.id);
    expect(nextTask([proposal, plan], DEFAULT_SETTINGS, { at })?.id).toBe(plan.id);
    expect(nextTask([proposal, plan], DEFAULT_SETTINGS, { at, stopWhenDone: true })).toBeNull();
  });

  it("skips one that can't start now (its resource is in use)", () => {
    const holder = task({ state: "blocked", needs: ["port:3000"] });
    const first = task({ needs: ["port:3000"] });
    const second = task({});
    expect(nextTask([holder, first, second], DEFAULT_SETTINGS, { at })?.id).toBe(second.id);
  });
});

describe("Workbench's report", () => {
  it("lists what landed, where the rest's work is, and what was dropped", () => {
    const text = finalReport(
      [
        task({ title: "Menu fade", state: "landed" }),
        task({ title: "Lobby timer", state: "failed", branch: "agent/r1-t", slot: "game-slot-2" }),
        task({ title: "Save format", state: "queued" }),
        task({ title: "Old idea", state: "dropped" }),
      ],
      "its brief is done",
    );
    expect(text).toBe(
      [
        "The run is over: its brief is done. Workbench wrote this report.",
        'Landed (1):\n- "Menu fade"',
        'Not landed (2); nothing was deleted:\n- "Lobby timer" (failed): its work is on agent/r1-t in slot game-slot-2.\n- "Save format" (queued): never started.',
        'Dropped (1):\n- "Old idea"',
      ].join("\n\n"),
    );
  });

  it("says which machine the unlanded work is on, when it isn't home (AM6.6)", () => {
    const tasks = [task({ title: "Shader", state: "failed", branch: "agent/r1-s", slot: "game-slot-1", machine: "L" })];
    expect(workLeft(tasks, (id) => (id === "L" ? "laptop" : null))).toEqual(['- "Shader" (failed): its work is on agent/r1-s in slot game-slot-1 on laptop.']);
    expect(workLeft(tasks)).toEqual(['- "Shader" (failed): its work is on agent/r1-s in slot game-slot-1 on another machine.']);
  });
});
