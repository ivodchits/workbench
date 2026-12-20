import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { LiveStatus, StatusPhase } from "../state/status";

/** What went into each terminal: `/compact …` lines and prompts alike. */
const typed: [string, string][] = [];
const live = new Map<string, LiveStatus>();
const compactionEnds = new Set<(id: string, live: LiveStatus) => void>();
const driven = { autopilot: false, run: false, background: 0 };
const found = { plans: ["documentation/efficiency-plan.md"] };
const PLAN_TEXT = "## Progress\n\n- [x] N1 Accept, compact, next\n- [ ] N2 Fresh context per step\n- [ ] I1 What's waiting\n";

vi.mock("./terminalPool", () => ({
  readScreen: () => null,
  submitPrompt: (id: string, text: string) => typed.push([id, text]),
}));
vi.mock("../state/promptOutbox", () => ({
  typePrompt: (id: string, text: string) => {
    typed.push([id, text]);
    return Promise.resolve({ ok: true });
  },
}));
vi.mock("../state/status", () => ({
  getLiveStatuses: () => live,
  onStatusTransition: () => () => {},
  onCompactionEnd: (cb: (id: string, live: LiveStatus) => void) => {
    compactionEnds.add(cb);
    return () => compactionEnds.delete(cb);
  },
}));
vi.mock("../state/remoteCreate", () => ({ promptBoxReady: () => true }));
vi.mock("../ipc/prefs", () => ({ getPref: () => Promise.reject(new Error("no store")), setPref: () => Promise.resolve() }));
vi.mock("../ipc/transcript", () => ({ readTranscriptBack: () => Promise.reject(new Error("unused")) }));
vi.mock("../assistant/autopilotSources", () => ({
  readAutopilotSources: () =>
    Promise.resolve({ planFiles: found.plans, proposedPlan: null, todos: [], userAsks: [] }),
}));
vi.mock("../transcript/feed", () => ({ readLastResponse: () => Promise.resolve("Step N1 is done; tests pass.") }));
vi.mock("../state/autopilotBadges", () => ({ autopilotRunning: () => driven.autopilot }));
vi.mock("../state/notifications", () => ({ isRunWorker: () => driven.run, backgroundPending: () => driven.background }));
vi.mock("../ipc/fs", () => ({ readFile: () => Promise.resolve(PLAN_TEXT) }));
vi.mock("../state/headless", () => ({ isHeadless: () => false }));
vi.mock("../state/registry", () => ({
  getRegistry: () => ({
    instances: [{ id: "a", projectId: "p", title: "1", workingDir: "/repos/wb" }],
    projects: [{ id: "p", remoteSshDest: null }],
  }),
}));

import { getDraft, setDraft } from "../state/composer";
import { cancelQueued, getQueued } from "../state/queue";
import { cancelNext, compactFocus, getNextRun, nextBlocked, nextPromptText, startNext, stepNamed } from "./nextStep";

const PROMPT = "proceed to the next step\n\ncheck the office too";

function set(id: string, phase: StatusPhase, extra: Partial<LiveStatus> = {}): void {
  live.set(id, { phase, compacting: false, subagents: 0, activity: null, updatedAt: 0, needsSince: null, reason: null, ...extra });
}
function preCompact(id: string): void {
  set(id, live.get(id)!.phase, { compacting: true, reason: "PreCompact" });
}
function postCompact(id: string, phase: StatusPhase = "done"): void {
  set(id, phase, { reason: "PostCompact" });
  for (const l of compactionEnds) l(id, live.get(id)!);
}
/** `/clear` rotates the session: its `SessionEnd` makes a new idle entry. */
function rotate(id: string): void {
  set(id, "idle", { reason: "SessionEnd" });
}
const prompts = () => typed.filter(([, t]) => !t.startsWith("/compact") && t !== "/clear").map(([, t]) => t);
const clears = () => typed.filter(([, t]) => t === "/clear");
const compacts = () => typed.filter(([, t]) => t.startsWith("/compact")).map(([, t]) => t);

describe("next ▸", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    typed.length = 0;
    live.clear();
    compactionEnds.clear();
    driven.autopilot = false;
    driven.run = false;
    driven.background = 0;
    found.plans = ["documentation/efficiency-plan.md"];
    set("a", "done");
    setDraft("a", "");
    cancelQueued("a");
  });
  afterEach(() => {
    cancelNext("a");
    vi.useRealTimers();
  });

  it("compacts with the plan and step as focus, then sends the prompt", async () => {
    expect(startNext("a", "compact", "check the office too")).toEqual({ ok: true });
    await vi.advanceTimersByTimeAsync(0);
    expect(compacts()).toEqual([
      "/compact Keep the plan's path (documentation/efficiency-plan.md) and that step N1 is finished; the next prompt starts the step after it.",
    ]);
    preCompact("a");
    await vi.advanceTimersByTimeAsync(300);
    postCompact("a");
    await vi.advanceTimersByTimeAsync(0);
    expect(prompts()).toEqual([PROMPT]);
    expect(getNextRun("a")).toBeNull();
  });

  it("doesn't send while the session only looks at rest before PreCompact (the early-send race)", async () => {
    startNext("a", "compact", "check the office too");
    await vi.advanceTimersByTimeAsync(10_000);
    // `/compact` typed, no PreCompact yet: at rest on paper, and still nothing sent.
    expect(compacts()).toHaveLength(1);
    expect(prompts()).toEqual([]);
    expect(getNextRun("a")?.prompt).toBe(PROMPT);
    preCompact("a");
    await vi.advanceTimersByTimeAsync(5_000);
    expect(prompts()).toEqual([]);
    postCompact("a");
    await vi.advanceTimersByTimeAsync(0);
    expect(prompts()).toEqual([PROMPT]);
  });

  it("cancel puts the prompt back in the field and sends nothing when the compaction ends", async () => {
    setDraft("a", "half a thought");
    startNext("a", "compact", "check the office too");
    await vi.advanceTimersByTimeAsync(0);
    preCompact("a");
    await vi.advanceTimersByTimeAsync(300);
    cancelNext("a");
    postCompact("a");
    await vi.advanceTimersByTimeAsync(0);
    expect(prompts()).toEqual([]);
    expect(getDraft("a")).toBe(`${PROMPT}\nhalf a thought`);
    expect(getNextRun("a")).toBeNull();
  });

  it("a compaction that never starts puts the prompt back and says why", async () => {
    const fails: string[] = [];
    startNext("a", "compact", "check the office too", (why) => fails.push(why));
    await vi.advanceTimersByTimeAsync(31_000);
    expect(prompts()).toEqual([]);
    expect(getDraft("a")).toBe(PROMPT);
    expect(fails).toEqual(["Claude Code didn't start compacting — the prompt is back in the field"]);
    expect(getNextRun("a")).toBeNull();
  });

  it("an interrupted compaction puts the prompt back", async () => {
    const fails: string[] = [];
    startNext("a", "compact", "check the office too", (why) => fails.push(why));
    await vi.advanceTimersByTimeAsync(0);
    preCompact("a");
    await vi.advanceTimersByTimeAsync(300);
    set("a", "done", { reason: "interrupt" }); // Esc: `markInterrupted`, no PostCompact
    await vi.advanceTimersByTimeAsync(300);
    expect(prompts()).toEqual([]);
    expect(getDraft("a")).toBe(PROMPT);
    expect(fails[0]).toMatch(/interrupted/);
  });

  it("a question that opened meanwhile holds the prompt: nothing is typed into it", async () => {
    startNext("a", "compact", "check the office too");
    await vi.advanceTimersByTimeAsync(0);
    preCompact("a");
    await vi.advanceTimersByTimeAsync(300);
    postCompact("a", "needs_you");
    await vi.advanceTimersByTimeAsync(0);
    expect(prompts()).toEqual([]);
    expect(getQueued("a")?.text).toBe(PROMPT);
  });

  it("a turn that starts before the compaction is typed gets the prompt back", async () => {
    const fails: string[] = [];
    startNext("a", "compact", "", (why) => fails.push(why));
    set("a", "working");
    await vi.advanceTimersByTimeAsync(0);
    expect(compacts()).toEqual([]);
    expect(getDraft("a")).toBe("proceed to the next step");
    expect(fails).toHaveLength(1);
  });

  it("keep the context sends at once", () => {
    expect(startNext("a", "keep", "")).toEqual({ ok: true });
    expect(compacts()).toEqual([]);
    expect(typed).toEqual([["a", "proceed to the next step"]]);
  });

  it("isn't offered mid-turn, on a question, twice, or on a driven session", async () => {
    set("a", "working");
    expect(nextBlocked("a")).toMatch(/turn/);
    set("a", "needs_you");
    expect(nextBlocked("a")).toMatch(/waiting/);
    set("a", "done", { compacting: true });
    expect(nextBlocked("a")).toMatch(/turn/);
    set("a", "done");
    driven.autopilot = true;
    expect(startNext("a", "compact", "")).toEqual({ ok: false, why: "autopilot is driving this session" });
    driven.autopilot = false;
    driven.run = true;
    expect(nextBlocked("a")).toMatch(/autonomous run/);
    driven.run = false;
    startNext("a", "compact", "");
    expect(nextBlocked("a")).toMatch(/already/);
    live.delete("a");
    expect(nextBlocked("b")).toMatch(/isn't running/);
  });
});

describe("next ▸ with a fresh context", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    typed.length = 0;
    live.clear();
    driven.background = 0;
    found.plans = ["documentation/efficiency-plan.md"];
    set("a", "done");
    setDraft("a", "");
    cancelQueued("a");
  });
  afterEach(() => {
    cancelNext("a");
    vi.useRealTimers();
  });

  it("clears, waits for the rotation, then sends a prompt that stands alone", async () => {
    expect(startNext("a", "fresh", "check the office too")).toEqual({ ok: true });
    await vi.advanceTimersByTimeAsync(0);
    expect(clears()).toHaveLength(1);
    // Typed, not rotated yet: the session still looks at rest, and nothing goes in.
    await vi.advanceTimersByTimeAsync(10_000);
    expect(prompts()).toEqual([]);
    expect(getNextRun("a")?.mode).toBe("fresh");
    rotate("a");
    await vi.advanceTimersByTimeAsync(2_000);
    expect(prompts()).toEqual([
      [
        PROMPT,
        "The plan is /repos/wb/documentation/efficiency-plan.md. Step N1 is finished. The step to work on now is N2.",
        "This is a fresh context: check git status first, then read the plan.",
      ].join("\n\n"),
    ]);
    expect(getNextRun("a")).toBeNull();
  });

  it("a clear that never rotates puts the prompt back and says why", async () => {
    const fails: string[] = [];
    startNext("a", "fresh", "check the office too", (why) => fails.push(why));
    await vi.advanceTimersByTimeAsync(31_000);
    expect(prompts()).toEqual([]);
    expect(getDraft("a")).toBe(PROMPT);
    expect(fails).toEqual(["Claude Code didn't clear the session — the prompt is back in the field"]);
  });

  it("is refused while background work runs", () => {
    driven.background = 1;
    expect(nextBlocked("a", "fresh")).toMatch(/background work/);
    driven.background = 0;
    set("a", "done", { subagents: 2 });
    expect(nextBlocked("a", "fresh")).toMatch(/background work/);
    expect(nextBlocked("a", "compact")).toBeNull();
  });

  it("needs a note when the session read no plan", async () => {
    found.plans = [];
    const fails: string[] = [];
    startNext("a", "fresh", "", (why) => fails.push(why));
    await vi.advanceTimersByTimeAsync(0);
    expect(clears()).toEqual([]);
    expect(fails[0]).toMatch(/no plan found/);
    expect(getDraft("a")).toBe("proceed to the next step");
    // Known now: the menu says why before anything is typed.
    expect(nextBlocked("a", "fresh", "")).toMatch(/no plan found/);
    expect(nextBlocked("a", "fresh", "fix the login form")).toBeNull();
    setDraft("a", "");
    startNext("a", "fresh", "fix the login form");
    await vi.advanceTimersByTimeAsync(0);
    expect(clears()).toHaveLength(1);
    rotate("a");
    await vi.advanceTimersByTimeAsync(2_000);
    expect(prompts()).toEqual([
      "proceed to the next step\n\nfix the login form\n\nStep N1 is finished.\n\nThis is a fresh context: check git status first.",
    ]);
  });
});

describe("next ▸ text", () => {
  it("puts the note under the phrase", () => {
    expect(nextPromptText("  ", "go on")).toBe("go on");
    expect(nextPromptText("mind the tests", "go on")).toBe("go on\n\nmind the tests");
  });
  it("finds the last step named", () => {
    expect(stepNamed("Step N1 done. Next: step I1.")).toBe("I1");
    expect(stepNamed("step AM3.2 is finished")).toBe("AM3.2");
    expect(stepNamed("nothing here")).toBeNull();
  });
  it("words the focus with what's known", () => {
    expect(compactFocus(null, null)).toBeNull();
    expect(compactFocus("plan.md", null)).toBe("Keep the plan's path (plan.md); the next prompt starts its next step.");
    expect(compactFocus(null, "N1")).toBe("Step N1 is finished; the next prompt starts the step after it.");
  });
});
