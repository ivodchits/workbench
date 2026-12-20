// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { InboxSummary } from "../assistant/port";
import type { HookEnvelope, HookEvent } from "../ipc/hooks";
import type { RemoteRun } from "../remote/protocol";
import { inboxCounts } from "./inboxWords";

const bus = vi.hoisted(() => ({
  hooks: [] as ((e: HookEnvelope) => void)[],
  media: [] as ((id: string, ids: string[]) => void)[],
}));
vi.mock("../ipc/hooks", () => ({
  onHookEvent: async (cb: (e: HookEnvelope) => void) => {
    bus.hooks.push(cb);
    return () => {};
  },
}));
vi.mock("../ipc/media", () => ({
  onMediaShown: async (cb: (id: string, ids: string[]) => void) => {
    bus.media.push(cb);
    return () => {};
  },
}));

import {
  askOf,
  EMPTY_INBOX,
  getInbox,
  initInbox,
  keptReply,
  LATER_S,
  localRows,
  mergeInbox,
  reduceInbox,
  setInboxForTest,
  type InboxEvent,
  type InboxRow,
  type InboxState,
  type LocalContext,
} from "./inbox";
import { clearPendingChoice, initPendingChoices, type PendingChoice } from "./pendingChoice";
import { initStatusEngine, markInterrupted } from "./status";

function event(name: string, extra: Record<string, unknown> = {}): HookEvent {
  return {
    session_id: "s",
    hook_event_name: name,
    transcript_path: null,
    cwd: null,
    permission_mode: "default",
    tool_name: null,
    ...extra,
  };
}

const hook = (id: string, name: string, extra: Record<string, unknown> = {}): InboxEvent => ({
  type: "hook",
  id,
  event: event(name, extra),
});
const phase = (id: string, p: "idle" | "working" | "needs_you" | "done" | "ended", at: number, reason: string | null = null): InboxEvent => ({
  type: "phase",
  id,
  phase: p,
  reason,
  at,
});

const fold = (events: InboxEvent[], from: InboxState = EMPTY_INBOX) => events.reduce(reduceInbox, from);

describe("ways in", () => {
  it("a finished turn is a done item with its reply, the media it showed and whether it edited", () => {
    const s = fold([
      { type: "hook", id: "a", event: event("UserPromptSubmit"), at: 40 },
      hook("a", "PreToolUse", { tool_name: "Edit" }),
      { type: "media", id: "a", ids: ["m1", "m2"] },
      hook("a", "Stop", { last_assistant_message: "  Three head shapes now.  " }),
      phase("a", "done", 100, "Stop"),
    ]);
    expect(s.entries.a).toEqual({
      kind: "done",
      since: 100,
      ask: null,
      reply: "Three head shapes now.",
      media: ["m1", "m2"],
      edited: true,
      laterUntil: null,
      turnStart: 40,
      summary: null,
    });
  });

  it("keeps a long reply's start and end", () => {
    const long = `${"a".repeat(6000)}\n\nLast paragraph.`;
    const kept = keptReply(long);
    expect(kept.length).toBeLessThan(8100);
    expect(kept.startsWith("aaaa")).toBe(true);
    expect(kept.endsWith("Last paragraph.")).toBe(true);
    expect(keptReply("  short  ")).toBe("short");
  });

  it("gets the reply when the status engine hears the Stop first", () => {
    const s = fold([hook("a", "UserPromptSubmit"), phase("a", "done", 100, "Stop"), hook("a", "Stop", { last_assistant_message: "Done." })]);
    expect(s.entries.a.reply).toBe("Done.");
  });

  it("a turn that only read files hasn't edited, and a new turn forgets the last one's media", () => {
    const s = fold([
      { type: "media", id: "a", ids: ["old"] },
      hook("a", "UserPromptSubmit"),
      hook("a", "PreToolUse", { tool_name: "Read" }),
      phase("a", "done", 100, "Stop"),
    ]);
    expect(s.entries.a).toMatchObject({ media: [], edited: false });
  });

  it("a turn that failed is stopped on an error", () => {
    const s = fold([hook("a", "UserPromptSubmit"), phase("a", "done", 100, "StopFailure")]);
    expect(s.entries.a).toMatchObject({ kind: "error", reply: "Stopped on an error." });
  });

  it("a prompt is a needs-you item with what it asks, kept as the prompt updates", () => {
    let s = fold([hook("a", "UserPromptSubmit"), phase("a", "needs_you", 50)]);
    expect(s.entries.a).toMatchObject({ kind: "needs_you", since: 50, ask: null });
    s = reduceInbox(s, { type: "ask", id: "a", ask: { kind: "question", text: "Which store?" } });
    expect(s.entries.a.ask).toEqual({ kind: "question", text: "Which store?" });
    expect(reduceInbox(s, { type: "ask", id: "a", ask: { kind: "question", text: "Which store?" } })).toBe(s);
    // A done item takes no question.
    const done = fold([phase("b", "done", 1)]);
    expect(reduceInbox(done, { type: "ask", id: "b", ask: { kind: "plan", text: "x" } })).toBe(done);
  });
});

describe("ways out", () => {
  const resting = fold([hook("a", "UserPromptSubmit"), phase("a", "done", 100, "Stop")]);

  it("goes when the session starts a turn: prompted or answered from anywhere", () => {
    expect(reduceInbox(resting, phase("a", "working", 120)).entries.a).toBeUndefined();
    const asking = fold([phase("a", "needs_you", 50)]);
    expect(reduceInbox(asking, phase("a", "working", 60)).entries.a).toBeUndefined();
  });

  it("goes when it's dismissed, cleared or closed, but not when a reload sees it idle", () => {
    expect(reduceInbox(resting, { type: "dismiss", id: "a" }).entries.a).toBeUndefined();
    expect(reduceInbox(resting, phase("a", "idle", 130, "SessionEnd")).entries.a).toBeUndefined();
    expect(reduceInbox(resting, phase("a", "ended", 130, "SessionEnd")).entries.a).toBeUndefined();
    expect(reduceInbox(resting, phase("a", "idle", 130, "seen"))).toBe(resting);
  });

  it("is replaced by the next turn's", () => {
    const s = fold([phase("a", "working", 110), hook("a", "UserPromptSubmit"), phase("a", "needs_you", 140)], resting);
    expect(s.entries.a).toMatchObject({ kind: "needs_you", since: 140 });
  });

  it("goes with its session from the registry", () => {
    const s = fold([phase("b", "done", 1)], resting);
    const kept = reduceInbox(s, { type: "keep", ids: new Set(["b"]) });
    expect(Object.keys(kept.entries)).toEqual(["b"]);
    expect(reduceInbox(kept, { type: "keep", ids: new Set(["b"]) })).toBe(kept);
  });

  it("later holds it for an hour, until the next turn replaces it", () => {
    const later = reduceInbox(resting, { type: "later", id: "a", at: 200 });
    expect(later.entries.a.laterUntil).toBe(200 + LATER_S);
    const next = fold([phase("a", "working", 210), phase("a", "done", 300, "Stop")], later);
    expect(next.entries.a.laterUntil).toBeNull();
  });
});

describe("summaries (I3)", () => {
  const turn: InboxSummary = { kind: "turn", happened: "Added the heads.", wants: null, problems: ["a test fails"], model: "sonnet" };
  const resting = fold([hook("a", "UserPromptSubmit"), phase("a", "done", 100, "Stop")]);

  it("lands on the item that rested when it was asked for, and rides its row", () => {
    const pending = reduceInbox(resting, { type: "summary", id: "a", since: 100, summary: "pending" });
    expect(pending.entries.a.summary).toBe("pending");
    const made = reduceInbox(pending, { type: "summary", id: "a", since: 100, summary: turn });
    expect(made.entries.a.summary).toEqual(turn);
    const rows = localRows(made, { instances: [{ id: "a", projectId: "p", title: "a" }], projectName: () => "p", excluded: () => false, runs: [], now: 0 });
    expect(rows[0].summary).toEqual(turn);
  });

  it("is dropped when the item has moved on, and goes with the turn", () => {
    const next = fold([phase("a", "working", 110), phase("a", "done", 200, "Stop")], resting);
    expect(reduceInbox(next, { type: "summary", id: "a", since: 100, summary: turn })).toBe(next);
    const made = reduceInbox(resting, { type: "summary", id: "a", since: 100, summary: turn });
    expect(fold([phase("a", "working", 110), phase("a", "done", 200, "Stop")], made).entries.a.summary).toBeNull();
  });

  it("a question's stays while the same prompt is up, and goes for another question", () => {
    let s = fold([phase("q", "needs_you", 50), { type: "ask", id: "q", ask: { kind: "question", text: "Which store?" } }]);
    s = reduceInbox(s, { type: "summary", id: "q", since: 50, summary: "pending" });
    expect(reduceInbox(s, phase("q", "needs_you", 50)).entries.q.summary).toBe("pending");
    expect(reduceInbox(s, { type: "ask", id: "q", ask: { kind: "question", text: "Which colour?" } }).entries.q.summary).toBeNull();
  });
});

describe("what a prompt asks", () => {
  const base: Omit<PendingChoice, "kind" | "toolName" | "input"> = {
    id: "p",
    toolUseId: null,
    at: 0,
    questions: [],
    options: [],
    source: "generic",
    terminalOnly: null,
    sent: null,
    held: null,
  };
  it("is the question, the plan, or the tool and its target", () => {
    const q = { ...base, kind: "question", toolName: "AskUserQuestion", input: {}, questions: [{ header: "", question: "Which store keeps the ratings?", multiSelect: false, options: [] }] };
    expect(askOf(q as PendingChoice)).toEqual({ kind: "question", text: "Which store keeps the ratings?" });
    expect(askOf({ ...base, kind: "plan", toolName: "ExitPlanMode", input: {} } as PendingChoice).text).toBe("approve the plan");
    expect(askOf({ ...base, kind: "permission", toolName: "Bash", input: { command: "rm -rf build" } } as PendingChoice)).toEqual({
      kind: "permission",
      text: "Bash rm -rf build",
    });
  });
});

describe("the list", () => {
  const s = fold([
    phase("done-old", "done", 100, "Stop"),
    phase("done-new", "done", 300, "Stop"),
    phase("asks", "needs_you", 200),
    phase("worker", "done", 50, "Stop"),
  ]);
  const instances = ["done-old", "done-new", "asks", "worker", "quiet"].map((id) => ({ id, projectId: "p", title: id }));
  const run: RemoteRun = { id: "r1", projectId: "p", state: "running", title: "Arena modes", decisions: 3, working: 1, queued: 0, landed: 0, lastPost: 0, waitingSince: 150 };
  const ctx = (excluded: string[] = [], runs: RemoteRun[] = []): LocalContext => ({
    instances,
    projectName: () => "demiurge",
    excluded: (id) => excluded.includes(id),
    runs,
    now: 1000,
  });

  it("orders needs you first, then done, longest wait first in each", () => {
    const items = mergeInbox(localRows(s, ctx(["worker"], [run])), [], 1000);
    expect(items.map((i) => i.key)).toEqual(["here/run:r1", "here/asks", "here/done-old", "here/done-new"]);
    expect(items[0]).toMatchObject({ kind: "run", decisions: 3, title: "Arena modes", since: 150, instanceId: null });
    expect(inboxCounts(items)).toEqual({ needsYou: 2, done: 2 });
  });

  it("leaves out Duck's and a run's workers and autopilot's sessions until they're paused for you", () => {
    expect(localRows(s, ctx(["worker"])).map((r) => r.instanceId)).not.toContain("worker");
    expect(localRows(s, ctx()).map((r) => r.instanceId)).toContain("worker");
  });

  it("a run with no open decisions has no row", () => {
    expect(localRows(EMPTY_INBOX, ctx([], [{ ...run, decisions: 0 }]))).toEqual([]);
  });

  it("puts later items at the end until their hour is up", () => {
    const later = reduceInbox(s, { type: "later", id: "asks", at: 900 });
    const order = (now: number) => mergeInbox(localRows(later, ctx(["worker"])), [], now).map((i) => i.instanceId);
    expect(order(1000)).toEqual(["done-old", "done-new", "asks"]);
    expect(order(900 + LATER_S + 1)).toEqual(["asks", "done-old", "done-new"]);
  });

  it("merges another machine's rows by the same rules, each keyed by its machine", () => {
    const laptop: InboxRow = { ...localRows(s, ctx())[0], instanceId: "done-old", since: 120 };
    const items = mergeInbox(localRows(s, ctx(["worker"])), [{ machine: "L", machineName: "laptop", rows: [laptop] }], 1000);
    expect(items.map((i) => `${i.key} ${i.machineName ?? "-"}`)).toEqual([
      "here/asks -",
      "here/done-old -",
      "L/done-old laptop",
      "here/done-new -",
    ]);
  });
});

describe("the store", () => {
  initStatusEngine();
  initPendingChoices();
  initInbox();
  const send = (id: string, name: string, extra: Record<string, unknown> = {}, at = 100) => {
    for (const cb of bus.hooks) cb({ instanceId: id, receivedAt: at, event: event(name, extra) });
  };

  beforeEach(() => {
    localStorage.clear();
    setInboxForTest(EMPTY_INBOX);
  });

  it("follows a session through a question, its answer and the turn's end", () => {
    send("s1", "UserPromptSubmit", { prompt: "plan it" }, 10);
    send("s1", "PreToolUse", { tool_name: "AskUserQuestion", tool_use_id: "t1" }, 11);
    send("s1", "PermissionRequest", {
      tool_name: "AskUserQuestion",
      tool_input: { questions: [{ question: "Per account or per character?", options: [{ label: "account" }, { label: "character" }] }] },
    }, 12);
    expect(getInbox().entries.s1).toMatchObject({ kind: "needs_you", since: 12, ask: { kind: "question", text: "Per account or per character?" } });

    send("s1", "PostToolBatch", {}, 20);
    expect(getInbox().entries.s1).toBeUndefined();

    for (const cb of bus.media) cb("s1", ["m1"]);
    send("s1", "Stop", { last_assistant_message: "Ratings are per account." }, 30);
    expect(getInbox().entries.s1).toMatchObject({ kind: "done", since: 30, reply: "Ratings are per account.", media: ["m1"] });

    send("s1", "UserPromptSubmit", { prompt: "go on" }, 40);
    expect(getInbox().entries.s1).toBeUndefined();
  });

  it("drops a needs-you item whose prompt was declined in the terminal", () => {
    send("s2", "UserPromptSubmit", {}, 10);
    send("s2", "PermissionRequest", { tool_name: "Bash", tool_input: { command: "ls" } }, 11);
    expect(getInbox().entries.s2.ask).toEqual({ kind: "permission", text: "Bash ls" });
    // A refusal fires no hook: the transcript closes the prompt and settles the card.
    markInterrupted("s2");
    clearPendingChoice("s2");
    expect(getInbox().entries.s2).toBeUndefined();
  });

  it("keeps the list across a restart", async () => {
    send("s3", "UserPromptSubmit", {}, 10);
    send("s3", "Stop", { last_assistant_message: "Tests pass." }, 20);
    vi.resetModules();
    const fresh = await import("./inbox");
    expect(fresh.getInbox().entries.s3).toMatchObject({ kind: "done", since: 20, reply: "Tests pass.", turnStart: 10 });
  });

  it("asks again for a summary a restart cut off, and reads a list kept before summaries", async () => {
    const old = { kind: "done", since: 5, ask: null, reply: "x", media: [], edited: false, laterUntil: null };
    localStorage.setItem("wb.inbox", JSON.stringify({ old, cut: { ...old, turnStart: 1, summary: "pending" } }));
    vi.resetModules();
    const fresh = await import("./inbox");
    expect(fresh.getInbox().entries.old).toMatchObject({ turnStart: null, summary: null });
    expect(fresh.getInbox().entries.cut).toMatchObject({ turnStart: 1, summary: null });
  });
});
