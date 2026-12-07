import { describe, expect, it } from "vitest";

import type { Decision, Post, Task } from "../ipc/autonomous";
import { fakeRunBackend } from "./fakeBackend.test-util";
import { metricsText, onSpans, recordNumbers, runMetrics } from "./metrics";
import { createRunMeter } from "./pump";
import { DEFAULT_SETTINGS, runSettings, settingsPatch } from "./settings";
import { CLOSED_LINE, createRunStore, STATE_LINES } from "./store";
import { addUsage, runUsage } from "./usage";

const MIN = 60_000;
const HOUR = 60 * MIN;

const state = (s: string, at: number) => ({ kind: "state", author: "system" as const, body: STATE_LINES[s], at });
const post = (kind: string, author: Post["author"], at = 0) => ({ kind, author, body: "", at });
const task = (s: Task["state"], started: number | null, ended: number | null, machine: string | null = null) => ({ state: s, started, ended, machine });
const decision = (d: Partial<Decision>): Pick<Decision, "kind" | "state" | "answeredBy" | "taskId" | "created" | "answered" | "updated"> => ({
  kind: "ask",
  state: "answered",
  answeredBy: "you",
  taskId: null,
  created: 0,
  answered: null,
  updated: 0,
  ...d,
});

describe("a run's numbers (AM7.1)", () => {
  it("count the hours it was on, its stops left out", () => {
    const posts = [state("paused", 1 * HOUR), state("running", 2 * HOUR), state("finishing", 3 * HOUR), state("off", 4 * HOUR)];
    expect(onSpans({ started: 0, ended: 4 * HOUR }, posts, 10 * HOUR)).toEqual([
      [0, HOUR],
      [2 * HOUR, 4 * HOUR],
    ]);
    // Still on: up to now.
    expect(onSpans({ started: 0, ended: null }, [state("paused", HOUR)], 5 * HOUR)).toEqual([[0, HOUR]]);
    expect(onSpans({ started: 0, ended: null }, [], 2 * HOUR)).toEqual([[0, 2 * HOUR]]);
    // The app closing paused it as well (seen in the first run).
    const closed = { kind: "state", author: "system" as const, body: CLOSED_LINE, at: HOUR };
    expect(onSpans({ started: 0, ended: 3 * HOUR }, [closed, state("running", 2 * HOUR)], 9 * HOUR)).toEqual([
      [0, HOUR],
      [2 * HOUR, 3 * HOUR],
    ]);
  });

  it("weigh what reached you against what the orchestrator settled, and the overrules", () => {
    const m = runMetrics(
      { started: 0, ended: 2 * HOUR, spentUsd: 1.5 },
      { ...DEFAULT_SETTINGS, workers: 2 },
      [task("landed", 0, HOUR), task("landed", 0, 2 * HOUR, "L"), task("dropped", null, null), task("queued", null, null, "L")],
      [
        decision({ state: "answered", answeredBy: "you" }),
        decision({ state: "defaulted", answeredBy: "timer" }),
        decision({ state: "withdrawn", answeredBy: null }),
        decision({ state: "open", answeredBy: null }),
        // Settled by the orchestrator: not an escalation.
        decision({ state: "answered", answeredBy: "orchestrator" }),
      ],
      [post("decided", "orchestrator"), post("decided", "orchestrator"), post("decided", "orchestrator"), { ...post("decided", "system"), body: "Which port?\n→ 1430 (nobody answered)" }, post("decided", "system"), post("overrule", "you")],
      9 * HOUR,
    );
    expect(m.escalations).toEqual({ total: 4, answered: 1, defaulted: 1, withdrawn: 1, open: 1 });
    expect(m.selfDecisions).toBe(4);
    expect(m.overrules).toBe(1);
    expect(m.hours).toBe(2);
    expect(m.tasks).toEqual({ total: 4, landed: 2, dropped: 1, failed: 0, elsewhere: 2, landedElsewhere: 1 });
    expect(m.landedPerHour).toBe(1);
    expect(m.spentUsd).toBe(1.5);
  });

  it("count the worker-minutes idle while it was on, and those waiting on a decision", () => {
    const m = runMetrics(
      { started: 0, ended: 60 * MIN, spentUsd: 0 },
      { ...DEFAULT_SETTINGS, workers: 3 },
      // Two workers 0–30, one 10–60; the run was stopped 40–50.
      [task("landed", 0, 30 * MIN), task("landed", 0, 30 * MIN), task("landed", 10 * MIN, null)],
      [
        decision({ kind: "worker_question", taskId: "t1", created: 5 * MIN, answered: 15 * MIN }),
        decision({ kind: "permission", taskId: "t2", state: "withdrawn", created: 20 * MIN, updated: 22 * MIN }),
        // The run's own question: no worker waits on it.
        decision({ kind: "ask", taskId: null, created: 0, answered: 30 * MIN }),
      ],
      [state("paused", 40 * MIN), state("running", 50 * MIN)],
      0,
    );
    // 0–10: 1 idle; 10–30: 0; 30–40: 2; 50–60: 2 (one worker busy to the end).
    expect(m.idleWorkerMinutes).toBeCloseTo(10 + 20 + 20);
    expect(m.waitingWorkerMinutes).toBeCloseTo(12);
    expect(m.hours).toBeCloseTo(50 / 60);
  });

  it("read as lines for the report, each layer's tokens and $", () => {
    let usage = addUsage({}, "orchestrator", { calls: 1, input: 2000, cacheRead: 180_000, cacheWrite: 5000, output: 3000, usd: 0.14 });
    usage = addUsage(usage, "orchestrator", { calls: 1, input: 1000, cacheRead: 190_000, cacheWrite: 4000, output: 2000, usd: 0.12 });
    usage = addUsage(usage, "shepherd", { calls: 4, input: 40_000, output: 4000, usd: 0.2 });
    usage = addUsage(usage, "subscription", { calls: 2 });
    const m = runMetrics(
      { started: 0, ended: 2 * HOUR, spentUsd: 0.26 },
      { ...DEFAULT_SETTINGS, rotations: 1, usage },
      [task("landed", 0, HOUR)],
      [decision({})],
      [post("decided", "orchestrator"), post("decided", "orchestrator"), post("decided", "orchestrator")],
      0,
    );
    const text = metricsText(m);
    expect(text).toContain("- On for 2.0 h");
    expect(text).toContain("- Tasks: 1 landed of 1; 0.50 landed an hour");
    expect(text).toContain("- Decisions: 1 put to you (1 answered), 3 settled by the orchestrator: 25% escalated");
    expect(text).toContain("- Overrules: 0 (0% of its own decisions)");
    expect(text).toContain("- Rotations: 1");
    expect(text).toContain("- Thinking: $0.46 on the API");
    expect(text).toContain("  - orchestrator (API): 2 calls, 3K in, 370K cache read, 9K cache write, 5K out: $0.26");
    expect(text).toContain("  - shepherds: 4 calls, 40K in, 0 cache read, 0 cache write, 4K out: $0.20");
    expect(text).toContain("  - orchestrator (subscription): 2 turns (not metered)");
    expect(text).not.toContain("other machines");
  });
});

describe("a run's usage tally", () => {
  it("is kept whole across settings, junk dropped", () => {
    const u = addUsage({}, "shepherd", { calls: 1, input: 10, usd: 0.01 });
    expect(runSettings({ usage: u }).usage).toEqual(u);
    expect(runUsage({ shepherd: { calls: -3, input: "x", usd: 0.5 }, workers: { calls: 9 } })).toEqual({
      shepherd: { calls: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, usd: 0.5 },
    });
    expect(runSettings({}).usage).toEqual({});
  });

  it("counts each add, however close together", async () => {
    const backend = fakeRunBackend();
    const store = createRunStore(backend, () => backend.clock.now);
    const run = await store.start("p1", "x", false);
    await Promise.all([1, 2, 3, 4, 5].map((i) => store.addUsage(run.id, "shepherd", { calls: 1, input: i })));
    expect(store.settings(run.id).usage.shepherd).toMatchObject({ calls: 5, input: 15 });
    // The run's own: not settable from outside.
    expect(settingsPatch({ workers: 2, usage: {} })).toEqual({ workers: 2 });
  });

  it("gets the orchestrator's calls, split like the spend, and its subscription turns", async () => {
    const backend = fakeRunBackend();
    const store = createRunStore(backend, () => backend.clock.now);
    const a = await store.start("p1", "x", false);
    const b = await store.start("p2", "y", false);
    const meter = createRunMeter(store);
    meter.turn(a.id, true);
    meter.turn(b.id, true);
    meter.usage({ purpose: "autonomous", costUsd: 0.2, usage: { input: 1000, output: 400, cache_read: 8000, cache_write_1h: 2000 } });
    meter.usage({ purpose: "thread", costUsd: 3, usage: { input: 99 } });
    meter.turn(a.id, false);
    await store.setSettings(b.id, { brainNow: "subscription" });
    meter.turn(b.id, false);
    await new Promise((r) => setTimeout(r, 0));
    await store.addUsage(b.id, "shepherd", {});
    expect(store.settings(a.id).usage).toEqual({ orchestrator: { calls: 1, input: 500, output: 200, cacheRead: 4000, cacheWrite: 1000, usd: 0.1 } });
    expect(store.settings(b.id).usage.orchestrator).toMatchObject({ calls: 1, usd: 0.1 });
    expect(store.settings(b.id).usage.subscription).toMatchObject({ calls: 1, usd: 0 });
    expect(store.run(a.id)?.spentUsd).toBeCloseTo(0.1);
  });
});

describe("at a run's end", () => {
  it("its numbers go to the feed and under the report, once", async () => {
    const backend = fakeRunBackend();
    const store = createRunStore(backend, () => backend.clock.now);
    const run = await store.start("p1", "x", false);
    await store.putTask({ runId: run.id, title: "t", source: "brief", state: "landed", started: backend.clock.now, ended: backend.clock.now + 10 });
    const files = new Map<string, string>([[`${run.id}/report.md`, "# Report\n\nAll done.\n"]]);
    const io = {
      read: async (r: string, n: string) => files.get(`${r}/${n}`) ?? null,
      write: async (r: string, n: string, t: string) => (files.set(`${r}/${n}`, t), n),
    };
    await recordNumbers(store, io, "report.md", run.id, backend.clock.now + HOUR);
    await recordNumbers(store, io, "report.md", run.id, backend.clock.now + HOUR);
    const report = files.get(`${run.id}/report.md`)!;
    expect(report).toMatch(/^# Report\n\nAll done\.\n\n## Numbers\n\n- On for 1\.0 h\n- Tasks: 1 landed of 1/);
    expect(report.match(/## Numbers/g)).toHaveLength(1);
    const posts = await store.posts(run.id, null, 50);
    expect(posts.filter((p) => p.kind === "numbers")[0]?.body).toContain("- Rotations: 0");
  });
});
