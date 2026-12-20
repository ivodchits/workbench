import { describe, expect, it } from "vitest";

import {
  AT_REST_REVIEW_MS,
  BACKGROUND_REVIEW_MS,
  createAutopilot,
  detectChecklist,
  inWindow,
  nextAt,
  overLimits,
  planContext,
  stallAfter,
  startComparison,
  statsText,
  trailingQuestion,
  type Autopilot,
  type AutopilotCall,
  type Escalation,
  type QuestionAnswer,
  type Review,
  type StallCheck,
} from "./autopilot";
import { fakePort, project, session, type FakePortData } from "./fakePort.test-util";
import type { ChoiceRef, SessionPhase } from "./port";
import type { LoggedDecision } from "./decisionsLog";
import { generatedPlanText } from "./generatedPlan";

let line = 0;
/** A transcript line: Claude's reply. */
function claudeSays(text: string): string {
  return JSON.stringify({
    type: "assistant",
    uuid: `a${++line}`,
    // After the test clock, so a turn read "since its prompt" takes it.
    timestamp: new Date(20_000_000_000).toISOString(),
    message: { id: `m${line}`, type: "message", role: "assistant", content: [{ type: "text", text }] },
  });
}

const PLAN = `# The plan

## Steps

### Step A1 — Core
Build the core.
**Done when:** it runs.

### Step A2 — Tools
Build the tools.

## Progress tracker

| A1 | Core | ☑ |
| A2 | Tools | ☐ |
`;

const last = <T,>(xs: T[]) => xs[xs.length - 1];
const settle = () => new Promise((r) => setTimeout(r, 0));
const flush = async () => {
  for (let i = 0; i < 6; i++) await settle();
};

function verdict(v: Partial<Review> = {}): Review {
  return {
    verdict: "continue",
    finished: true,
    stepId: "A1",
    nextStepId: "A2",
    summary: "Built the core; tests pass.",
    reason: "The step is done and recorded.",
    question: null,
    compact: true,
    compactReason: "a new step",
    compactFocus: "keep the plan path",
    nextPrompt: null,
    decisions: [],
    failed: false,
    missed: [],
    news: null,
    stepDone: null,
    ...v,
  };
}

const QUESTION = {
  id: "c1",
  kind: "question",
  toolName: "AskUserQuestion",
  input: {},
  at: 1,
  questions: [{ header: "DB", question: "Which database?", multiSelect: false, options: [] }],
  options: [
    { key: 1, label: "SQLite", detail: "", typed: false },
    { key: 2, label: "Postgres", detail: "", typed: false },
  ],
  terminalOnly: null,
  sent: null,
  optionsFrom: "hook",
  held: false,
} satisfies ChoiceRef;

function setup(
  opts: {
    reviews?: (Review | Error)[];
    answers?: QuestionAnswer[];
    stalls?: StallCheck[];
    data?: FakePortData;
    phase?: SessionPhase;
    stored?: Autopilot[];
    /** The clock's start (epoch ms). */
    at?: number;
    /** A shepherd's sink (AM2.2). */
    runs?: boolean;
  } = {},
) {
  const s = session({ id: "w", projectId: "p", title: "workbench", phase: opts.phase ?? "done" });
  const s2 = session({ id: "v", projectId: "p", title: "voice", phase: "working" });
  const port = fakePort({
    projects: [project({ id: "p", name: "Workbench" })],
    sessions: [s, s2],
    transcripts: { w: [], v: [] },
    files: { "C:/src/p/plan.md": PLAN },
    ...opts.data,
  });
  const reviews = [...(opts.reviews ?? [])];
  const answers = [...(opts.answers ?? [])];
  const stalls = [...(opts.stalls ?? [])];
  const asked: AutopilotCall<never>[] = [];
  const told: string[] = [];
  const levels: (string | undefined)[] = [];
  let ticker: (() => void) | null = null;
  const notices: string[] = [];
  const stored = new Map<string, Autopilot>();
  for (const a of opts.stored ?? []) stored.set(a.instanceId, a);
  const removed: string[] = [];
  const journal: LoggedDecision[] = [];
  const headings: string[] = [];
  /** Duck's generated plans, by path. */
  const plans = new Map<string, string>();
  /** A shepherd's escalations, its plans in the run folder and its log there. */
  const escalated: Escalation[] = [];
  const runPlans = new Map<string, string>();
  const runLog: string[] = [];
  let clock = 10_000_000_000;
  const ap = createAutopilot({
    port,
    plans: {
      write: async (id, text) => {
        const path = `C:/data/duck-plans/${id}.md`;
        plans.set(path, text);
        return path;
      },
    },
    journal: {
      record: async (e) => void journal.push(e),
      heading: async (_id, _session, text) => void headings.push(text),
    },
    backend: {
      put: async (a) => void stored.set(a.instanceId, a),
      list: async () => [...stored.values()],
      remove: async (id) => void removed.push(id),
    },
    call: async (r) => {
      asked.push(r as AutopilotCall<never>);
      if (r.purpose === "autopilot-question") return answers.shift() as never;
      if (r.purpose === "autopilot-stall") return stalls.shift() as never;
      const next = reviews.shift() ?? verdict();
      if (next instanceof Error) throw next;
      return next as never;
    },
    readFile: async (path) => {
      // Only Duck's own plans are read here; the user's go through the port.
      const generated = plans.get(path);
      if (generated === undefined) throw new Error(`no file ${path} here`);
      return generated;
    },
    tell: (_t, text, level) => {
      told.push(text);
      levels.push(level);
    },
    runs: opts.runs
      ? {
          escalate: (_run, _id, e) => void escalated.push(e),
          writePlan: async (run, text) => {
            const path = `C:/data/autonomous/${run.runId}/plans/${run.taskId}.md`;
            runPlans.set(path, text);
            return path;
          },
          readPlan: async (run) => runPlans.get(`C:/data/autonomous/${run.runId}/plans/${run.taskId}.md`) ?? "",
          journal: (_run, line) => void runLog.push("entry" in line ? `${line.entry.kind}: ${line.entry.asked}` : `## ${line.heading}`),
        }
      : undefined,
    notice: (_t, text) => notices.push(text),
    now: () => (clock += 1000),
    settleMs: 0,
    compactRetryMs: [0, 0, 0],
    compactLookMs: 0,
    every: (_ms, cb) => {
      ticker = cb;
      return () => {
        ticker = null;
      };
    },
  });
  if (opts.at !== undefined) clock = opts.at;
  /** Set the clock, and run the timer's check. */
  const tick = async (at?: number) => {
    if (at !== undefined) clock = at;
    ticker?.();
    await flush();
  };
  const setClock = (at: number) => {
    clock = at;
  };
  /** The session finishes a turn. */
  const turnEnds = () => {
    s.phase = "done";
    port.phase("w", "done", "working");
  };
  const calls = (name: string) => port.calls.filter((c) => c.name === name).map((c) => c.args);
  return { port, ap, s, s2, asked, told, levels, notices, stored, removed, turnEnds, calls, tick, setClock, journal, headings, plans, escalated, runPlans, runLog };
}

const start = (t: ReturnType<typeof setup>, extra: Partial<Parameters<ReturnType<typeof setup>["ap"]["start"]>[0]> = {}) =>
  t.ap.start({ instanceId: "w", threadId: "t1", planPath: "C:/src/p/plan.md", ...extra });

describe("planContext", () => {
  it("keeps the outline, the progress records and the steps asked for", () => {
    const c = planContext(PLAN, ["A2", null]);
    expect(c).toContain("Outline:\n# The plan\n## Steps\n### Step A1 — Core");
    expect(c).toContain("Progress records:\n## Progress tracker\n\n| A1 | Core | ☑ |");
    expect(c).toContain("Step A2:\n### Step A2 — Tools\nBuild the tools.");
    expect(c).not.toContain("Build the core.");
  });

  it("falls back to the checkbox lines when there's no progress section", () => {
    const c = planContext("# Plan\n- [x] one\n- [ ] two\nprose", []);
    expect(c).toContain("Progress records:\n- [x] one\n- [ ] two");
    expect(c).not.toContain("prose");
  });
});

describe("autopilot", () => {
  it("reviews the last turn, compacts, and sends the user's phrasing", async () => {
    const t = setup();
    await start(t);
    await flush();
    expect(t.asked).toHaveLength(1);
    expect(t.asked[0]).toMatchObject({ purpose: "autopilot-review", model: "claude-sonnet-5-5" });
    expect(t.asked[0].input).toContain("Plan file: C:/src/p/plan.md");
    expect(t.asked[0].input).toContain("<plan>");
    expect(t.calls("compactSession")).toEqual([["w", "keep the plan path"]]);
    expect(t.calls("sendPrompt")).toEqual([["w", "continue the implementation"]]);
    const a = t.ap.get("w")!;
    expect(a).toMatchObject({ state: "running", doing: "working", stepsDone: 1, step: "A2", lastStep: "A1" });
    expect(t.port.badges.get("w")).toMatchObject({ state: "running", text: "step 2 of 5 (A2) · working", threadId: "t1" });
    expect(last(t.notices)).toBe(
      'Autopilot A1: continue · Built the core; tests pass. · compacted, then sent "continue the implementation"',
    );

    // The next step's review reads that step's text.
    t.turnEnds();
    await flush();
    expect(t.asked[1].input).toContain("Step A2:\n### Step A2 — Tools");
    expect(t.calls("sendPrompt")[1]).toEqual(["w", "proceed to the next step"]);
  });

  it("takes the review's own prompt when allowed, and skips a compaction it says isn't due", async () => {
    const t = setup({ reviews: [verdict({ compact: false, nextPrompt: "finish the As built note for A1, then proceed" })] });
    await start(t);
    await flush();
    expect(t.calls("compactSession")).toEqual([]);
    expect(t.calls("sendPrompt")).toEqual([["w", "finish the As built note for A1, then proceed"]]);

    const u = setup({ reviews: [verdict({ nextPrompt: "something else" })] });
    await start(u, { situational: false, compactPolicy: "never" });
    await flush();
    expect(u.calls("compactSession")).toEqual([]);
    expect(u.calls("sendPrompt")).toEqual([["w", "continue the implementation"]]);
  });

  it("under the fresh policy clears after a finished step, never a fix-up, and logs each step's numbers", async () => {
    const usage = (id: string, u: Record<string, number>) =>
      JSON.stringify({ type: "assistant", timestamp: new Date(20_000_000_000).toISOString(), message: { id, usage: u } });
    const t = setup({
      reviews: [
        verdict(),
        verdict({ stepId: "A2", nextStepId: "A2", missed: ["an As built note"] }),
        verdict({ stepId: "A2", nextStepId: "A3" }),
      ],
      data: {
        transcripts: {
          w: [usage("m1", { input_tokens: 5, output_tokens: 400, cache_creation_input_tokens: 2_000, cache_read_input_tokens: 30_000 })],
          v: [],
        },
      },
    });
    await start(t, { compactPolicy: "fresh" });
    await flush();
    expect(t.calls("clearSession")).toEqual([["w"]]);
    expect(t.calls("compactSession")).toEqual([]);
    expect(t.calls("sendPrompt")[0]).toEqual([
      "w",
      "continue the implementation\n\nThe plan is C:/src/p/plan.md. Step A1 is finished. The step to work on now is A2.\n\nThis is a fresh context: check git status first, then read the plan.",
    ]);
    let a = t.ap.get("w")!;
    expect(last(a.log)).toMatchObject({ fresh: true, compacted: false, stats: { start: null, turns: 1 } });
    expect(last(a.log).stats?.tokens).toEqual({ input: 5, output: 400, cacheCreation: 2_000, cacheRead: 30_000, calls: 1 });
    expect(a.stepStart?.start).toBe("fresh");

    // A fix-up of A2: neither cleared nor compacted, and no numbers yet.
    t.turnEnds();
    await flush();
    expect(t.calls("clearSession")).toHaveLength(1);
    expect(last(t.ap.get("w")!.log)).toMatchObject({ fresh: null, stats: null });

    // A2 done: cleared again, its numbers counted as a fresh start over two turns.
    t.turnEnds();
    await flush();
    expect(t.calls("clearSession")).toHaveLength(2);
    a = t.ap.get("w")!;
    expect(last(a.log).stats).toMatchObject({ start: "fresh", turns: 2 });
    expect(startComparison(a.log)).toEqual([expect.stringMatching(/^fresh: 1 step\(s\), on average 2\.0 turn\(s\)/)]);
  });

  it("pauses when the /clear fails", async () => {
    const t = setup({ data: { clearError: "Claude Code didn't clear the session" } });
    await start(t, { compactPolicy: "fresh" });
    await flush();
    expect(t.ap.get("w")).toMatchObject({ state: "paused", why: "the /clear failed 4 times (Claude Code didn't clear the session)" });
    expect(t.calls("clearSession")).toHaveLength(4);
    expect(t.calls("sendPrompt")).toEqual([]);
  });

  it("words a step's numbers", () => {
    expect(statsText({ start: "compacted", turns: 3, minutes: 12.5, tokens: { input: 12, output: 1_500, cacheCreation: 25_000, cacheRead: 480_000, calls: 9 } })).toBe(
      "compacted: 3 turn(s), 12.5 min, 12 in, 1.5k out, 25k cache write, 480k cache read",
    );
    expect(statsText({ start: null, turns: 1, minutes: 2, tokens: null })).toBe("first step: 1 turn(s), 2 min, tokens unknown");
  });

  it("compacts past half the context whatever the review said, unless the policy is never", async () => {
    const t = setup({ reviews: [verdict({ compact: false, compactFocus: "keep the plan path" })], data: { contextUsed: { w: 62 } } });
    await start(t);
    await flush();
    expect(t.calls("compactSession")).toEqual([["w", "keep the plan path"]]);

    const u = setup({ reviews: [verdict({ compact: false })], data: { contextUsed: { w: 62 } } });
    await start(u, { compactPolicy: "never" });
    await flush();
    expect(u.calls("compactSession")).toEqual([]);
  });

  it("pauses with the question, and resumes with the user's answer as the next prompt", async () => {
    const t = setup({
      reviews: [verdict({ verdict: "needs_you", reason: "The agent asks which store to use.", question: "SQLite or Postgres for the cache?" })],
    });
    await start(t);
    await flush();
    expect(t.ap.get("w")).toMatchObject({ state: "paused", question: "SQLite or Postgres for the cache?", stepsDone: 0 });
    expect(last(t.told)).toContain("paused after 0 step(s): The agent asks which store to use. Its question: SQLite or Postgres");
    expect(t.calls("alertUser")).toEqual([["w", "Autopilot paused", "SQLite or Postgres for the cache?"]]);
    expect(t.port.badges.get("w")).toMatchObject({ state: "paused" });
    expect(t.calls("sendPrompt")).toEqual([]);

    await t.ap.resume("w", { prompt: "SQLite" });
    expect(t.calls("sendPrompt")).toEqual([["w", "SQLite"]]);
    expect(t.ap.get("w")).toMatchObject({ state: "running", question: null, why: null });
    t.turnEnds();
    await flush();
    expect(t.calls("sendPrompt")[1]).toEqual(["w", "continue the implementation"]);
  });

  it("stops when the plan is done, and after its last allowed step", async () => {
    const t = setup({ reviews: [verdict({ verdict: "plan_done", summary: "Landed A2, the last step." })] });
    await start(t);
    await flush();
    expect(t.ap.get("w")).toMatchObject({ state: "stopped", why: "the plan is done", stepsDone: 1 });
    expect(t.port.badges.get("w")).toBeNull();
    expect(t.calls("alertUser")[0]).toEqual(["w", "Autopilot stopped", "the plan is done"]);

    const u = setup();
    await start(u, { maxSteps: 2 });
    await flush();
    u.turnEnds();
    await flush();
    expect(u.ap.get("w")).toMatchObject({ state: "stopped", stepsDone: 2 });
    expect(u.calls("sendPrompt")).toHaveLength(1);
    expect(last(u.told)).toContain("it ran the 2 step(s) it was given");
  });

  it("pauses when the review or the compaction fails", async () => {
    const t = setup({ reviews: [new Error("overloaded")] });
    await start(t);
    await flush();
    expect(t.ap.get("w")).toMatchObject({ state: "paused", why: "its review failed (overloaded)" });

    const u = setup({ data: { compactError: "Claude Code didn't start compacting" } });
    await start(u);
    await flush();
    expect(u.ap.get("w")).toMatchObject({ state: "paused", why: "the compaction failed 4 times (Claude Code didn't start compacting)" });
    expect(u.calls("compactSession")).toHaveLength(4);
    expect(u.calls("sendPrompt")).toEqual([]);
  });

  it("tries a failed compaction again before pausing, and carries on when a retry goes through", async () => {
    const t = setup({ data: { compactErrors: ["igor_proart didn't answer in time", "igor_proart didn't answer in time"] } });
    await start(t);
    await flush();
    await flush();
    expect(t.calls("compactSession")).toHaveLength(3);
    expect(t.ap.get("w")).toMatchObject({ state: "running" });
    expect(t.calls("sendPrompt")).toHaveLength(1);
    const notes = t.ap.get("w")!.log.filter((e) => e.kind === "note").map((e) => e.summary);
    expect(notes).toContainEqual(expect.stringMatching(/^The compaction failed \(igor_proart didn't answer in time\); trying again in 0 s \(try 2 of 4\)\.$/));
    expect(notes).toContainEqual(expect.stringContaining("(try 3 of 4)"));
    expect(last(t.ap.get("w")!.log)).toMatchObject({ kind: "continue", compacted: true });
  });

  it("doesn't retry a compaction that can't be followed, or one whose session ended", async () => {
    const t = setup({ data: { compactError: '"workbench" is remote: its compaction can\'t be followed (no hooks).' } });
    await start(t);
    await flush();
    expect(t.calls("compactSession")).toHaveLength(1);
    expect(t.ap.get("w")).toMatchObject({ state: "paused", why: expect.stringMatching(/^the compaction failed \("workbench" is remote/) });
  });

  it("waits out a compaction still going after a failure, and counts its end as done", async () => {
    const t = setup({ data: { compactErrors: ["igor_proart didn't answer in time"] } });
    const s = t.port.listSessions().find((x) => x.id === "w")!;
    // The timed-out compaction goes on there after the call failed.
    const compact = t.port.compactSession.bind(t.port);
    t.port.compactSession = (id, focus) => {
      s.compacting = true;
      return compact(id, focus);
    };
    await start(t);
    await flush();
    expect(t.calls("compactSession")).toHaveLength(1);
    expect(t.calls("sendPrompt")).toHaveLength(0);
    expect(t.ap.get("w")?.doing).toBe("compacting");
    s.compacting = false;
    await flush();
    await flush();
    expect(t.calls("compactSession")).toHaveLength(1);
    expect(t.calls("sendPrompt")).toHaveLength(1);
    expect(t.ap.get("w")!.log.map((e) => e.summary)).toContain("The compaction that timed out finished after all.");
  });

  it("waits on a permission prompt without failing", async () => {
    const t = setup({ phase: "working" });
    await start(t);
    await flush();
    expect(t.asked).toHaveLength(0);
    t.port.phase("w", "needs_you", "working");
    expect(t.ap.get("w")?.doing).toBe("waiting");
    expect(t.port.badges.get("w")?.text).toContain("waiting on you");
    t.port.phase("w", "working", "needs_you");
    expect(t.ap.get("w")?.doing).toBe("working");
  });

  it("answers a small question itself, records it and alerts; a serious one pauses", async () => {
    const t = setup({
      phase: "working",
      answers: [
        { serious: false, option: 1, text: null, why: "The plan keeps everything local." },
        { serious: true, option: null, text: null, why: "It changes the data model." },
      ],
    });
    await start(t);
    t.s.choice = QUESTION;
    t.port.phase("w", "needs_you", "working");
    await flush();
    expect(t.asked[0]).toMatchObject({ purpose: "autopilot-question" });
    expect(t.asked[0].input).toContain("Which database?\nOptions:\n1. SQLite\n2. Postgres");
    expect(t.calls("answerChoice")).toEqual([["w", "c1", 1]]);
    expect(t.ap.get("w")?.decisions).toMatchObject([
      { question: "Which database?", decision: "SQLite", by: "question", reported: false },
    ]);
    expect(t.calls("alertUser")).toEqual([["w", "Autopilot decided", "Which database? → SQLite"]]);
    expect(last(t.notices)).toBe("Autopilot decided: Which database? → SQLite · The plan keeps everything local.");
    expect(t.ap.get("w")?.state).toBe("running");

    t.s.choice = { ...QUESTION, id: "c2" };
    t.port.phase("w", "working", "needs_you");
    t.port.phase("w", "needs_you", "working");
    await flush();
    expect(t.calls("answerChoice")).toHaveLength(1);
    expect(t.ap.get("w")).toMatchObject({ state: "paused", why: "the session asks a question that's yours to decide" });
    // The pause reports what was settled so far, once.
    expect(last(t.told)).toContain("settled 1 small question(s) on its own");
    expect(last(t.told)).toContain("1. Which database? → SQLite (The plan keeps everything local)");
    expect(t.ap.get("w")?.decisions[0].reported).toBe(true);
  });

  it("settles a turn's small questions, tells the agent, and doesn't count a fix-up as a step", async () => {
    const t = setup({
      reviews: [
        verdict({
          finished: false,
          compact: false,
          nextStepId: "A1",
          decisions: [{ question: "Name the table?", decision: "cache_entries", why: "Matches the other tables." }],
        }),
        verdict({ finished: false, compact: false, nextPrompt: "the tracker isn't ticked: tick it, then proceed" }),
        ...Array.from({ length: 10 }, () => verdict({ finished: false, compact: false })),
      ],
      data: { contextUsed: { w: 30 } },
    });
    await start(t);
    await flush();
    expect(t.calls("sendPrompt")).toEqual([["w", "continue the implementation\n\nOn the open questions: Name the table: cache_entries."]]);
    expect(t.ap.get("w")).toMatchObject({ stepsDone: 0, turnsOnStep: 1, step: "A1" });
    expect(t.port.badges.get("w")?.text).toBe("step 1 of 5 (A1) · working · 1 decided");
    expect(t.asked[0].input).toContain("Context used: 30%");
    t.turnEnds();
    await flush();
    expect(t.calls("sendPrompt")[1]).toEqual(["w", "the tracker isn't ticked: tick it, then proceed"]);
    for (let i = 0; i < 10; i++) {
      t.turnEnds();
      await flush();
    }
    // Many turns without a finished step don't pause it: long steps (background test
    // runs) take many turns.
    expect(t.ap.get("w")).toMatchObject({ state: "running", turnsOnStep: 12 });
    expect(t.calls("sendPrompt")).toHaveLength(12);
  });

  it("gives one summary of every run when the user comes back, what needs them first", async () => {
    const t = setup({
      phase: "working",
      reviews: [verdict({ decisions: [{ question: "Retry count?", decision: "3", why: "The plan's default." }] })],
    });
    const left = 10_000_100_000;
    t.setClock(left);
    await start(t, { notifyDecisions: false });
    await t.ap.start({ instanceId: "v", threadId: "t2", planPath: "C:/src/p/plan.md" });
    t.turnEnds();
    await flush();
    expect(t.calls("alertUser")).toEqual([]);
    t.s2.phase = "done";
    t.port.phase("v", "done", "working");
    await flush();
    t.setClock(left + 8 * 3600_000);
    for (const cb of t.port.back) cb(left);
    const summary = last(t.told);
    expect(summary).toContain("The user is back after 8 hour(s) away.");
    // Both ran; neither needs the user, so it's a report.
    expect(summary).toContain('"workbench" (session w): 1 step(s) done while away (A1); still running, on A2.');
    expect(summary).toContain("1. [A1] Retry count? → 3 (The plan's default)");
    expect(summary).toContain('"voice" (session v)');
    expect(last(t.levels)).toBe("report");
    // Told once.
    const n = t.told.length;
    for (const cb of t.port.back) cb(left + 8 * 3600_000);
    expect(t.told).toHaveLength(n);

    // A run paused on a question leads, and makes it needs_you.
    const u = setup({ reviews: [verdict({ verdict: "needs_you", question: "SQLite or Postgres?" })] });
    const since = 10_000_100_000;
    u.setClock(since);
    await start(u);
    await flush();
    await u.ap.start({ instanceId: "v", threadId: "t2", planPath: "C:/src/p/plan.md" });
    // A run with a turn reviewed meanwhile (only being started is no news).
    u.s2.phase = "done";
    u.port.phase("v", "done", "working");
    await flush();
    for (const cb of u.port.back) cb(since);
    const lines = last(u.told).split("\n");
    expect(lines[1]).toContain('"workbench" (session w): no step finished while away; paused');
    expect(lines[1]).toContain("Its question: SQLite or Postgres?");
    expect(lines[2]).toContain('"voice" (session v)');
    expect(last(u.levels)).toBe("needs_you");
  });

  it("doesn't bring up on the user's return a run they stopped or paused themselves", async () => {
    const t = setup({
      phase: "working",
      reviews: [verdict({ decisions: [{ question: "Retry count?", decision: "3", why: "The plan's default." }] })],
    });
    const left = 10_000_100_000;
    t.setClock(left);
    await start(t, { notifyDecisions: false });
    await t.ap.start({ instanceId: "v", threadId: "t2", planPath: "C:/src/p/plan.md" });
    t.turnEnds();
    await flush();
    // Stopped from a phone or by voice while the window was away: what it settled is
    // in the stop's own result, not saved for the return.
    t.ap.stop("w");
    t.ap.pause("v");
    expect(t.ap.get("w")!.decisions.every((d) => d.reported)).toBe(true);
    const n = t.told.length;
    t.setClock(left + 3600_000);
    for (const cb of t.port.back) cb(left);
    expect(t.told).toHaveLength(n);
  });

  it("stops when the session ends, and pauses a run the app quit during", async () => {
    const t = setup({ phase: "working" });
    await start(t);
    t.port.phase("w", "ended", "working");
    expect(t.ap.get("w")).toMatchObject({ state: "stopped", why: "the session ended" });

    const running = { ...t.stored.get("w")!, state: "running" as const };
    const old = { ...running, instanceId: "gone", state: "stopped" as const, created: 0, log: [] };
    const waiting = { ...running, instanceId: "v", state: "paused" as const, resumeAt: 1, why: "the 5-hour limit…" };
    const u = setup({ stored: [running, old, waiting] });
    await u.ap.load();
    expect(u.ap.get("w")).toMatchObject({ state: "paused", why: "Workbench restarted" });
    expect(u.ap.get("v")).toMatchObject({ state: "paused", why: "Workbench restarted", resumeAt: null });
    expect(u.removed).toEqual(["gone"]);
  });

  it("refuses a worker, a session that isn't running, a second run, and a plan it can't read", async () => {
    const t = setup({ phase: "working" });
    await expect(start(t, { planPath: "C:/nope.md" })).rejects.toThrow("The plan can't be read: no file C:/nope.md");
    await start(t);
    await expect(start(t)).rejects.toThrow("already on autopilot");
    t.s.phase = "offline";
    t.ap.stop("w");
    await expect(start(t)).rejects.toThrow("isn't running");
    t.s.phase = "idle";
    t.s.duckTask = "research";
    await expect(start(t)).rejects.toThrow("Duck's worker");
  });
});

/** Local time on 2026-10-21. */
const at = (h: number, m = 0, day = 21) => new Date(2026, 9, day, h, m).getTime();

describe("turn ends that never come", () => {
  it("started while a /compact runs, reviews once the compaction ends (no Stop follows one)", async () => {
    const t = setup();
    t.s.compacting = true; // a finished turn, compacting: the phase still reads done
    await start(t);
    await flush();
    expect(t.asked).toHaveLength(0);
    expect(t.ap.get("w")).toMatchObject({ state: "running", doing: "working" });

    t.s.compacting = false;
    t.port.compactionEnds("w", "done");
    await flush();
    expect(t.asked).toHaveLength(1);
    expect(t.calls("sendPrompt")).toEqual([["w", "continue the implementation"]]);
  });

  it("leaves a compaction it runs itself to its own wait, and a mid-turn one to the turn's end", async () => {
    const t = setup({ phase: "working" });
    await start(t);
    t.port.compactionEnds("w", "working");
    await flush();
    expect(t.asked).toHaveLength(0);
  });

  it("reviews a session that sits at rest with no turn end heard (the watchdog)", async () => {
    const t = setup({ at: at(9) });
    await start(t);
    await flush();
    expect(t.calls("sendPrompt")).toHaveLength(1);
    // The prompt was taken and its turn ran, but its Stop never arrived: the
    // session reads done with nothing telling the autopilot.
    await t.tick(at(9, 10));
    expect(t.asked).toHaveLength(1);
    await t.tick(at(9, 10) + AT_REST_REVIEW_MS);
    expect(t.asked).toHaveLength(2);
    expect(t.notices.some((n) => n.includes("no turn end was heard"))).toBe(true);
    expect(t.calls("sendPrompt")).toHaveLength(2);
  });

  it("leaves a session waiting on its background work alone until the work wakes it", async () => {
    const waiting = verdict({ verdict: "waiting", summary: "Started the test suite in the background." });
    const t = setup({ reviews: [waiting, verdict(), waiting, verdict({ stepId: "A2", nextStepId: null })] });
    await start(t);
    await flush();
    expect(t.calls("compactSession")).toEqual([]);
    expect(t.calls("sendPrompt")).toEqual([]);
    expect(t.ap.get("w")).toMatchObject({ state: "running", doing: "working", stepsDone: 0 });
    expect(t.ap.get("w")!.background).not.toBeNull();
    expect(t.port.badges.get("w")).toMatchObject({ text: expect.stringContaining("waiting on its background work") });
    expect(last(t.notices)).toContain("Waiting on the session's background work: Started the test suite");

    // The tests end, Claude Code wakes the session, and that turn's end is reviewed.
    t.s.phase = "working";
    t.port.phase("w", "working", "done");
    t.turnEnds();
    await flush();
    expect(t.asked).toHaveLength(2);
    expect(t.asked[1].input).toContain("waiting on work it ran in the background");
    expect(t.calls("compactSession")).toEqual([["w", "keep the plan path"]]);
    expect(t.calls("sendPrompt")).toEqual([["w", "continue the implementation"]]);
    expect(t.ap.get("w")).toMatchObject({ stepsDone: 1, background: null });

    // A turn it sent that waits on the way is timed once, at its real end.
    t.s.phase = "working";
    t.port.phase("w", "working", "done");
    t.turnEnds();
    await flush();
    expect(t.calls("sendPrompt")).toHaveLength(1);
    expect(t.ap.get("w")!.turnTimes).toEqual([]);
    t.s.phase = "working";
    t.port.phase("w", "working", "done");
    t.turnEnds();
    await flush();
    expect(t.calls("sendPrompt")).toHaveLength(2);
    expect(t.ap.get("w")!.turnTimes).toHaveLength(1);
  });

  it("gives a session waiting on background work longer before the watchdog reviews it", async () => {
    const t = setup({ at: at(9), reviews: [verdict({ verdict: "waiting" })] });
    await start(t);
    await flush();
    expect(t.asked).toHaveLength(1);
    await t.tick(at(9, 1));
    await t.tick(at(9, 1) + AT_REST_REVIEW_MS);
    await t.tick(at(9, 1) + 5 * AT_REST_REVIEW_MS);
    expect(t.asked).toHaveLength(1);
    await t.tick(at(9, 1) + BACKGROUND_REVIEW_MS);
    expect(t.asked).toHaveLength(2);
    expect(t.calls("sendPrompt")).toHaveLength(1);
  });

  it("doesn't review while a prompt of its own, or Duck's, is still going in", async () => {
    const t = setup({ at: at(9) });
    await start(t);
    await flush();
    t.port.pending.add("w");
    await t.tick(at(9, 10));
    await t.tick(at(9, 20));
    expect(t.asked).toHaveLength(1);
    t.port.pending.delete("w");
    await t.tick(at(9, 21));
    await t.tick(at(9, 23));
    expect(t.asked).toHaveLength(2);
  });
});

describe("unattended runs (P2)", () => {
  it("detects the checklist from the plan's format", () => {
    expect(detectChecklist(PLAN)).toEqual([
      'the step\'s work is done as the plan describes it, and its "Done when" is met where it can be checked from here',
      "the tests were run and reported passing (or the step has nothing to test)",
      "the step is ticked in the plan's progress tracker",
    ]);
    expect(detectChecklist("# Plan\n- [ ] one\n\nAppend an As built note and commit each step.")).toEqual([
      "the step's work is done as the plan describes it",
      "the tests were run and reported passing (or the step has nothing to test)",
      "the step's checkbox in the plan is ticked",
      "an As built note is appended to the step in the plan",
      "the work is committed",
    ]);
  });

  it("reads windows, times, stalls and limits", () => {
    const night = { from: 22 * 60, to: 7 * 60 };
    expect(inWindow(night, at(23))).toBe(true);
    expect(inWindow(night, at(6, 59))).toBe(true);
    expect(inWindow(night, at(7))).toBe(false);
    expect(inWindow({ from: 9 * 60, to: 18 * 60 }, at(12))).toBe(true);
    expect(nextAt(22 * 60, at(20))).toBe(at(22));
    expect(nextAt(7 * 60, at(20))).toBe(at(7, 0, 22));
    expect(stallAfter([])).toBe(45 * 60_000);
    expect(stallAfter([10 * 60_000, 20 * 60_000, 30 * 60_000])).toBe(60 * 60_000);
    expect(stallAfter([60_000, 60_000])).toBe(10 * 60_000);
    const resets = at(14, 20) / 1000;
    expect(overLimits({ fiveHour: { usedPercentage: 93, resetsAt: resets }, sevenDay: null, receivedAt: 0 }, at(12))).toEqual({
      why: "the 5-hour limit is at 93%",
      until: at(14, 21),
    });
    // Under the line, or past its reset (the snapshot is old), it doesn't stop a run.
    expect(overLimits({ fiveHour: { usedPercentage: 80, resetsAt: resets }, sevenDay: null, receivedAt: 0 }, at(12))).toBeNull();
    expect(overLimits({ fiveHour: { usedPercentage: 99, resetsAt: resets }, sevenDay: null, receivedAt: 0 }, at(15))).toBeNull();
    // Past the lines the user said to go past.
    const both = { fiveHour: { usedPercentage: 93, resetsAt: resets }, sevenDay: { usedPercentage: 90, resetsAt: at(20) / 1000 }, receivedAt: 0 };
    expect(overLimits(both, at(12))?.why).toBe("the 5-hour limit is at 93% and the weekly limit is at 90%");
    expect(overLimits(both, at(12), "weekly")).toEqual({ why: "the 5-hour limit is at 93%", until: at(14, 21) });
    expect(overLimits({ ...both, fiveHour: null }, at(12), "weekly")).toBeNull();
    expect(overLimits(both, at(12), "all")).toBeNull();
  });

  it("goes past the weekly limit when told to", async () => {
    const t = setup({
      at: at(12),
      data: { limits: { fiveHour: null, sevenDay: { usedPercentage: 95, resetsAt: at(20) / 1000 }, receivedAt: 0 } },
    });
    await start(t, { ignoreLimits: "weekly" });
    await flush();
    expect(t.ap.get("w")).toMatchObject({ state: "running", ignoreLimits: "weekly", stepsDone: 1 });
    expect(t.calls("sendPrompt")).toEqual([["w", "continue the implementation"]]);
  });

  it("a run paused for the limits goes on now when resumed past them", async () => {
    const t = setup({
      at: at(12),
      data: { limits: { fiveHour: null, sevenDay: { usedPercentage: 95, resetsAt: at(20) / 1000 }, receivedAt: 0 } },
    });
    await start(t);
    await flush();
    expect(t.ap.get("w")).toMatchObject({ state: "paused", resumeAt: at(20, 1) });
    // Resumed plainly, it's still over: it pauses again.
    await t.ap.resume("w");
    await flush();
    expect(t.ap.get("w")?.state).toBe("paused");
    expect(t.calls("sendPrompt")).toEqual([]);
    await t.ap.resume("w", { ignoreLimits: "weekly" });
    await flush();
    expect(t.ap.get("w")).toMatchObject({ state: "running", held: null, ignoreLimits: "weekly", stepsDone: 1 });
    expect(t.calls("sendPrompt")).toEqual([["w", "continue the implementation"]]);
    expect(t.ap.get("w")?.log.some((e) => e.summary.includes("goes past the weekly limit"))).toBe(true);
  });

  it("runs until the plan is done, past its step limit", async () => {
    const t = setup();
    await start(t, { maxSteps: 1, untilDone: true });
    await flush();
    t.turnEnds();
    await flush();
    expect(t.ap.get("w")).toMatchObject({ state: "running", stepsDone: 2 });
    expect(t.calls("sendPrompt")).toHaveLength(2);
    expect(t.port.badges.get("w")?.text).toBe("step 3 (A2) · working");
  });

  it("waits for its window, runs in it, and stops at its end", async () => {
    const t = setup({ at: at(20) });
    await start(t, { window: { from: 22 * 60, to: 7 * 60 } });
    await flush();
    expect(t.ap.get("w")).toMatchObject({ state: "paused", why: "waiting for its window, from 22:00", resumeAt: at(22) });
    expect(t.asked).toHaveLength(0);
    await t.tick(at(21, 59));
    expect(t.ap.get("w")?.state).toBe("paused");
    await t.tick(at(22, 1));
    expect(t.ap.get("w")?.state).toBe("running");
    expect(t.calls("sendPrompt")).toEqual([["w", "continue the implementation"]]);
    expect(t.port.badges.get("w")?.text).toContain("· until Thu 07:00");

    t.setClock(at(7, 5, 22));
    t.turnEnds();
    await flush();
    expect(t.ap.get("w")).toMatchObject({ state: "stopped", why: "its window ended at 07:00", stepsDone: 2 });
    expect(t.calls("sendPrompt")).toHaveLength(1);
    expect(last(t.told)).toContain("stopped after 2 step(s): its window ended at 07:00");
  });

  it("stops at its end time", async () => {
    const t = setup({ at: at(12) });
    await expect(start(t, { endsAt: at(11) })).rejects.toThrow("has passed");
    await start(t, { endsAt: at(18) });
    await flush();
    t.setClock(at(18, 30));
    t.turnEnds();
    await flush();
    expect(t.ap.get("w")).toMatchObject({ state: "stopped", why: "it ran until 18:00" });
  });

  it("pauses near a limit and carries on by itself after the reset", async () => {
    const t = setup({
      at: at(12),
      data: { limits: { fiveHour: { usedPercentage: 95, resetsAt: at(14, 20) / 1000 }, sevenDay: null, receivedAt: 0 } },
    });
    await start(t);
    await flush();
    expect(t.ap.get("w")).toMatchObject({ state: "paused", why: "the 5-hour limit is at 95%; resuming at 14:21", resumeAt: at(14, 21) });
    expect(t.calls("compactSession")).toEqual([]);
    expect(t.calls("sendPrompt")).toEqual([]);
    expect(last(t.levels)).toBe("info");
    expect(t.calls("alertUser")).toEqual([]);
    await t.tick(at(14));
    expect(t.calls("sendPrompt")).toEqual([]);
    // The snapshot still says 95%, but its reset has passed.
    await t.tick(at(14, 22));
    expect(t.asked).toHaveLength(1);
    expect(t.calls("compactSession")).toEqual([["w", "keep the plan path"]]);
    expect(t.calls("sendPrompt")).toEqual([["w", "continue the implementation"]]);
    expect(t.ap.get("w")).toMatchObject({ state: "running", held: null, stepsDone: 1 });
    // The step is in the log once.
    expect(t.ap.get("w")?.log.filter((e) => e.finished)).toHaveLength(1);
  });

  it("pauses when the same step fails twice", async () => {
    const t = setup({
      reviews: [
        verdict({ finished: false, failed: true, stepId: "A2", nextStepId: "A2", compact: false, nextPrompt: "fix the two failing tests" }),
        verdict({ finished: false, failed: true, stepId: "A2", nextStepId: "A2", compact: false }),
      ],
    });
    await start(t);
    await flush();
    expect(t.calls("sendPrompt")).toEqual([["w", "fix the two failing tests"]]);
    t.turnEnds();
    await flush();
    expect(t.ap.get("w")).toMatchObject({ state: "paused", why: "A2 failed twice in a row" });
    expect(t.calls("sendPrompt")).toHaveLength(1);
  });

  it("sends a missed checklist item back once, then lets the step through", async () => {
    const t = setup({
      reviews: [
        verdict({ missed: ["tick A1 in the progress tracker"], nextPrompt: null }),
        verdict({ missed: ["tick A1 in the progress tracker"] }),
      ],
    });
    await start(t, { situational: false });
    await flush();
    expect(t.calls("compactSession")).toEqual([]);
    expect(t.calls("sendPrompt")).toEqual([["w", "Before going on from A1: tick A1 in the progress tracker. Then proceed to the next step."]]);
    expect(t.ap.get("w")).toMatchObject({ stepsDone: 0, step: "A1", fixedUp: "A1" });
    expect(t.asked[0].input).toContain("- the step is ticked in the plan's progress tracker");
    t.turnEnds();
    await flush();
    expect(t.ap.get("w")).toMatchObject({ stepsDone: 1, state: "running" });
    expect(last(t.notices)).toContain("Still missing: tick A1 in the progress tracker.");
  });

  it("checks on a turn far past the usual, and pauses when it's stuck", async () => {
    const t = setup({
      at: at(9),
      stalls: [
        { stuck: false, summary: "Running the full test suite.", why: "Steady progress." },
        { stuck: true, summary: "Retrying the same failing build.", why: "The same error four times." },
      ],
    });
    await start(t);
    await flush();
    // Two turns of 10 minutes each.
    for (const end of [at(9, 10), at(9, 20)]) {
      t.setClock(end);
      t.turnEnds();
      await flush();
    }
    expect(t.ap.get("w")?.turnTimes).toHaveLength(2);
    // The third turn is under way (at rest, the watchdog would review it instead).
    t.s.phase = "working";
    // The third has run 25 minutes: under 3× the median (30).
    await t.tick(at(9, 45));
    expect(t.asked.filter((a) => a.purpose === "autopilot-stall")).toHaveLength(0);
    await t.tick(at(9, 51));
    expect(t.asked.filter((a) => a.purpose === "autopilot-stall")).toHaveLength(1);
    expect(t.ap.get("w")?.state).toBe("running");
    expect(last(t.notices)).toContain("Still going after 31 min: Running the full test suite.");
    // Looked at again when it has run twice as long.
    await t.tick(at(10, 20));
    expect(t.asked.filter((a) => a.purpose === "autopilot-stall")).toHaveLength(1);
    await t.tick(at(10, 23));
    expect(t.ap.get("w")).toMatchObject({ state: "paused" });
    expect(t.ap.get("w")?.why).toContain("the turn has run 63 minutes, far longer than usual, and looks stuck (The same error four times)");
    expect(last(t.calls("alertUser"))[1]).toBe("Autopilot paused");
    expect(t.calls("sendPrompt")).toHaveLength(3);
  });

  it("runs several sessions at once, each on its own", async () => {
    const t = setup({ reviews: [verdict(), verdict({ verdict: "needs_you", question: "Which voice?" })] });
    await start(t);
    await t.ap.start({ instanceId: "v", threadId: "t2", planPath: "C:/src/p/plan.md" });
    await flush();
    t.s2.phase = "done";
    t.port.phase("v", "done", "working");
    await flush();
    expect(t.ap.get("w")).toMatchObject({ state: "running", stepsDone: 1 });
    expect(t.ap.get("v")).toMatchObject({ state: "paused", question: "Which voice?" });
    expect(t.ap.list()).toHaveLength(2);
  });
});

describe("trailingQuestion", () => {
  it("finds the question a turn's last message ends on", () => {
    expect(trailingQuestion("user: go\nclaude: Done with A1.\n\nShall I go on to A2?")).toBe("Shall I go on to A2?");
    expect(trailingQuestion("[10:02] claude: Built it. Which name do you prefer, cache or store?")).toBe("Which name do you prefer, cache or store?");
    expect(trailingQuestion("claude: Two ways:\n\n- keep the old table?\n- or drop it?")).toBe("keep the old table? or drop it?");
  });

  it("ignores a question something came after, one in code, and a turn without one", () => {
    expect(trailingQuestion("claude: Which one?\ntool Bash: ls")).toBeNull();
    expect(trailingQuestion("claude: Which one?\nuser: the first")).toBeNull();
    expect(trailingQuestion("claude: Ran it:\n\n```\nok?\n```")).toBeNull();
    expect(trailingQuestion("claude: All done. Tests pass.")).toBeNull();
    expect(trailingQuestion("")).toBeNull();
  });
});

describe("the decisions log", () => {
  const PLAN_CHOICE = {
    ...QUESTION,
    id: "p1",
    kind: "plan",
    toolName: "ExitPlanMode",
    questions: [],
    options: [{ key: 1, label: "Yes, manually approve edits", detail: "", typed: false }],
    optionsFrom: "terminal",
  } satisfies ChoiceRef;

  it("logs the run's start, what it settles, and what it leaves to you", async () => {
    const t = setup({
      phase: "working",
      answers: [
        { serious: false, option: 1, text: null, why: "The plan keeps everything local." },
        { serious: true, option: null, text: null, why: "It changes the data model." },
      ],
    });
    await start(t);
    expect(t.headings).toEqual(["Autopilot started on C:/src/p/plan.md, for up to 5 step(s)"]);
    t.s.choice = QUESTION;
    t.port.phase("w", "needs_you", "working");
    await flush();
    expect(t.journal).toEqual([
      { instanceId: "w", session: "workbench", kind: "question", step: null, asked: "Which database?", decided: "SQLite", why: "The plan keeps everything local." },
    ]);
    t.s.choice = { ...QUESTION, id: "c2" };
    t.port.phase("w", "working", "needs_you");
    t.port.phase("w", "needs_you", "working");
    await flush();
    expect(last(t.journal)).toMatchObject({
      kind: "left to you",
      asked: "Which database? (1. SQLite; 2. Postgres)",
      decided: "the run paused for you",
      why: "the session asks a question that's yours to decide",
    });
    expect(last(t.told)).toContain("show_autopilot_decisions");
  });

  it("logs a turn's open questions, and a question at a turn's end it went on past", async () => {
    const t = setup({
      reviews: [
        verdict({ finished: false, decisions: [{ question: "Name the table?", decision: "cache_entries", why: "Matches the others." }] }),
        verdict(),
      ],
      data: { transcripts: { w: [claudeSays("Built the core.\n\nShould I also migrate the old rows?")], v: [] } },
    });
    await start(t);
    await flush();
    // The review settled the turn's question: that's its entry, and no other.
    expect(t.journal).toEqual([
      { instanceId: "w", session: "workbench", kind: "open question", step: "A1", asked: "Name the table?", decided: "cache_entries", why: "Matches the others." },
    ]);
    t.turnEnds();
    await flush();
    expect(t.journal).toHaveLength(2);
    expect(last(t.journal)).toMatchObject({
      kind: "turn-end question",
      asked: "Should I also migrate the old rows?",
      decided: "went on without asking you",
      why: "The step is done and recorded.",
    });
    expect(t.notices).toContain("Autopilot went on past the session's question: Should I also migrate the old rows?");
  });

  it("puts a plan approval and a question only the terminal can answer to the thread", async () => {
    const t = setup({ phase: "working" });
    await start(t);
    t.s.choice = PLAN_CHOICE;
    t.port.phase("w", "needs_you", "working");
    await flush();
    expect(t.asked).toHaveLength(0);
    expect(t.calls("answerChoice")).toHaveLength(0);
    expect(last(t.told)).toContain("asks to approve its plan. That's the user's");
    expect(last(t.levels)).toBe("needs_you");
    expect(last(t.journal)).toMatchObject({ kind: "left to you", asked: "the session asks to approve its plan", decided: "left in the session for you" });
    expect(t.ap.get("w")).toMatchObject({ state: "running", doing: "waiting" });

    t.s.choice = { ...QUESTION, id: "c9", terminalOnly: "multi-select" };
    t.port.phase("w", "working", "needs_you");
    t.port.phase("w", "needs_you", "working");
    await flush();
    expect(t.asked).toHaveLength(0);
    expect(last(t.told)).toContain("asks: Which database?");
    expect(last(t.journal)).toMatchObject({ kind: "left to you", asked: "the session asks: Which database?" });
    // Each is told once.
    t.port.phase("w", "working", "needs_you");
    t.port.phase("w", "needs_you", "working");
    await flush();
    expect(t.journal).toHaveLength(2);
  });

  it("takes on a question already open when it starts", async () => {
    const t = setup({ phase: "needs_you", answers: [{ serious: false, option: 2, text: null, why: "The plan names Postgres." }] });
    t.s.choice = QUESTION;
    await start(t);
    await flush();
    expect(t.calls("answerChoice")).toEqual([["w", "c1", 2]]);
    expect(last(t.journal)).toMatchObject({ kind: "question", decided: "Postgres" });
  });

  it("logs where the run stopped", async () => {
    const t = setup({ reviews: [verdict({ verdict: "plan_done" })] });
    await start(t);
    await flush();
    expect(last(t.journal)).toMatchObject({ kind: "run", decided: "stopped after 1 step(s)", why: "the plan is done" });
    expect(last(t.told)).toContain("show_autopilot_decisions opens it");
  });
});

describe("autopilot on a plan Duck wrote", () => {
  const text = generatedPlanText({
    title: "Dark mode",
    session: "workbench",
    source: "user",
    at: new Date(2026, 10, 8).getTime(),
    steps: [
      { title: "Add the theme tokens", doneWhen: "both themes build" },
      { title: "Wire the toggle", details: "In the settings panel." },
    ],
  });
  const generated = { text, source: "user" as const };

  it("writes the plan out of the project, sends each step's text, and ticks it done", async () => {
    const t = setup({ reviews: [verdict({ stepId: "Step 1", nextStepId: "Step 2" })] });
    const a = await start(t, { planPath: undefined, generated });
    expect(a).toMatchObject({ planPath: "C:/data/duck-plans/w.md", planSource: "user" });
    // Duck ticks the plan itself: that's not on the session's checklist.
    expect(a.checklist.some((c) => /ticked/.test(c))).toBe(false);
    expect(a.checklist.some((c) => /Done when/.test(c))).toBe(true);
    expect(t.headings[0]).toContain("Duck's plan C:/data/duck-plans/w.md (from the user's description)");
    await flush();
    expect(t.asked[0].input).toContain("Duck wrote this plan when the run started, from the steps the user described");
    expect(t.asked[0].input).toContain("Progress records:\n## Progress");
    const sent = t.calls("sendPrompt")[0][1] as string;
    expect(sent).toMatch(/^continue the implementation\n\nThis run's plan \(written by Duck for it; not in the project\) is C:\/data\/duck-plans\/w\.md\./);
    expect(sent).toContain("The step to work on now:\n\n## Step 2: Wire the toggle\n\nIn the settings panel.");
    expect(t.plans.get("C:/data/duck-plans/w.md")).toContain("- [x] Step 1: Add the theme tokens\n- [ ] Step 2: Wire the toggle");
  });

  it("sends a fix-up without the step, and says where the plan stays when it ends", async () => {
    const t = setup({
      reviews: [
        verdict({ stepId: "Step 1", nextStepId: "Step 2", missed: ["run the tests"] }),
        verdict({ verdict: "plan_done", stepId: "Step 2", nextStepId: null }),
      ],
    });
    await start(t, { planPath: undefined, generated });
    await flush();
    expect(t.calls("sendPrompt")[0][1]).not.toContain("This run's plan");
    t.turnEnds();
    await flush();
    expect(t.ap.get("w")).toMatchObject({ state: "stopped", why: "the plan is done" });
    expect(t.plans.get("C:/data/duck-plans/w.md")).toContain("- [ ] Step 1: Add the theme tokens\n- [x] Step 2: Wire the toggle");
    expect(last(t.told)).toContain("The plan you wrote for it stays at C:/data/duck-plans/w.md");
  });

  it("takes a plan file or steps, not both or neither, and never overwrites a live run's plan", async () => {
    const t = setup();
    await expect(start(t, { generated })).rejects.toThrow("one of the two");
    await expect(start(t, { planPath: undefined })).rejects.toThrow("one of the two");
    await start(t);
    await expect(start(t, { planPath: undefined, generated })).rejects.toThrow("already on autopilot");
    expect(t.plans.size).toBe(0);
  });
});

describe("a shepherd: an autopilot reporting to a run (AM2.2)", () => {
  const RUN = { runId: "r1", taskId: "t1" };
  const PLAN_CHOICE = {
    ...QUESTION,
    id: "p1",
    kind: "plan",
    toolName: "ExitPlanMode",
    questions: [],
    options: [{ key: 1, label: "Yes, manually approve edits", detail: "", typed: false }],
    optionsFrom: "terminal",
  } satisfies ChoiceRef;
  const shepherd = (t: ReturnType<typeof setup>, extra: Partial<Parameters<ReturnType<typeof setup>["ap"]["start"]>[0]> = {}) =>
    t.ap.start({ instanceId: "w", threadId: "t1", run: RUN, planPath: "C:/src/p/plan.md", untilDone: true, ...extra });
  const kinds = (t: ReturnType<typeof setup>) => t.escalated.map((e) => e.kind);
  /** Nothing went to a thread or to you. */
  const quiet = (t: ReturnType<typeof setup>) => {
    expect(t.told).toEqual([]);
    expect(t.notices).toEqual([]);
    expect(t.calls("alertUser")).toEqual([]);
    expect(t.journal).toEqual([]);
    expect(t.headings).toEqual([]);
  };

  it("posts a finished step's line and its news to the run, and no thread hears of it", async () => {
    const t = setup({
      runs: true,
      reviews: [verdict({ stepDone: "The core runs; 12 tests pass.", news: "Chose SQLite for the cache: the plan says local only." })],
    });
    const a = await shepherd(t);
    expect(a).toMatchObject({ run: RUN, threadId: "" });
    await flush();
    expect(t.escalated).toEqual([
      { kind: "step_done", stepId: "A1", summary: "The core runs; 12 tests pass." },
      { kind: "news", stepId: "A1", text: "Chose SQLite for the cache: the plan says local only." },
    ]);
    expect(t.calls("sendPrompt")).toEqual([["w", "continue the implementation"]]);
    quiet(t);
    expect(t.runLog[0]).toMatch(/^## Shepherd started on C:\/src\/p\/plan.md, until the plan is done/);
    // Its calls name the run, so their cost is counted on it (AM7.1).
    expect(t.asked[0]).toMatchObject({ purpose: "autopilot-review", run: RUN });
  });

  it("sends a pause and its question to the run", async () => {
    const t = setup({ runs: true, reviews: [verdict({ verdict: "needs_you", reason: "Which store?", question: "SQLite or Postgres?" })] });
    await shepherd(t);
    await flush();
    expect(t.escalated).toEqual([{ kind: "paused", why: "Which store?", question: "SQLite or Postgres?", summary: expect.stringContaining("The turn:") }]);
    expect(t.runLog).toContain("left to you: SQLite or Postgres?");
    quiet(t);
  });

  it("sends its end to the run, done when the plan is", async () => {
    const t = setup({ runs: true, reviews: [verdict({ verdict: "plan_done", summary: "Landed A2." })] });
    await shepherd(t);
    await flush();
    expect(t.escalated.slice(-1)[0]).toMatchObject({ kind: "stopped", why: "the plan is done", done: true });
    const u = setup({ runs: true, phase: "working" });
    await shepherd(u);
    u.s.phase = "ended";
    u.port.phase("w", "ended", "working");
    await flush();
    expect(u.escalated.slice(-1)[0]).toMatchObject({ kind: "stopped", why: "the session ended", done: false });
    quiet(t);
    quiet(u);
  });

  it("sends a plan approval, a terminal-only question and several questions to the run", async () => {
    const t = setup({ runs: true, phase: "working" });
    await shepherd(t);
    t.s.choice = PLAN_CHOICE;
    t.port.phase("w", "needs_you", "working");
    await flush();
    t.s.choice = { ...QUESTION, id: "c9", terminalOnly: "multi-select" };
    t.port.phase("w", "working", "needs_you");
    t.port.phase("w", "needs_you", "working");
    await flush();
    t.s.choice = { ...QUESTION, id: "c10", questions: [...QUESTION.questions, ...QUESTION.questions] };
    t.port.phase("w", "working", "needs_you");
    t.port.phase("w", "needs_you", "working");
    await flush();
    expect(t.escalated.map((e) => (e.kind === "prompt" ? e.what : e.kind))).toEqual(["plan", "terminal", "questions"]);
    expect(t.calls("answerChoice")).toEqual([]);
    quiet(t);
  });

  it("settles a small question itself and tells the run", async () => {
    const t = setup({ runs: true, phase: "working", answers: [{ serious: false, option: 1, text: null, why: "The plan keeps it local." }] });
    await shepherd(t);
    t.s.choice = QUESTION;
    t.port.phase("w", "needs_you", "working");
    await flush();
    expect(t.calls("answerChoice")).toEqual([["w", "c1", 1]]);
    expect(t.escalated).toEqual([{ kind: "decided", stepId: null, question: "Which database?", decision: "SQLite", why: "The plan keeps it local." }]);
    quiet(t);
  });

  it("tells the run it waits for the limits", async () => {
    const t = setup({
      runs: true,
      at: at(12),
      data: { limits: { fiveHour: { usedPercentage: 95, resetsAt: at(14, 20) / 1000 }, sevenDay: null, receivedAt: 0 } },
    });
    await shepherd(t);
    await flush();
    expect(kinds(t)).toEqual(["waiting"]);
    quiet(t);
  });

  it("writes and ticks a plan of its own in the run's folder", async () => {
    const t = setup({ runs: true, reviews: [verdict({ stepId: "Step 1", nextStepId: "Step 2" })] });
    const text = generatedPlanText({ title: "Lobby", steps: [{ title: "Fix the tests" }, { title: "Tidy" }], source: "user", session: "w", at: 0 });
    const a = await shepherd(t, { planPath: undefined, generated: { text, source: "user" } });
    expect(a.planPath).toBe("C:/data/autonomous/r1/plans/t1.md");
    expect(t.plans.size).toBe(0);
    await flush();
    expect(t.runPlans.get(a.planPath)).toContain("- [x] Step 1: Fix the tests");
  });

  it("isn't part of the summary on your return", async () => {
    const t = setup({ runs: true });
    await shepherd(t);
    await flush();
    for (const cb of t.port.back) cb(0);
    await flush();
    expect(t.told).toEqual([]);
  });

  it("can't start where there's no run to report to", async () => {
    const t = setup();
    await expect(shepherd(t)).rejects.toThrow(/shepherd can't start here/);
  });
});
