import { beforeEach, describe, expect, it, vi } from "vitest";

import type { InboxSummary, InboxSummaryRequest } from "../assistant/port";

vi.mock("../ipc/prefs", () => ({ getPref: (_k: string, f: unknown) => Promise.resolve(f), setPref: () => Promise.resolve() }));
vi.mock("../ipc/hooks", () => ({ onHookEvent: () => Promise.resolve(() => {}) }));
vi.mock("../ipc/media", () => ({ onMediaShown: () => Promise.resolve(() => {}) }));

import { EMPTY_INBOX, getInbox, localRows, setInboxForTest, type InboxEntry, type InboxRow, type InboxState } from "./inbox";
import { initInboxPanel, setInboxSummaries, setProjectSummaries } from "./inboxPanel";
import { decisionText, PARALLEL, resetInboxSummariesForTest, setInboxSummarizer, summarizeRows, summaryJob } from "./inboxSummary";
import { SHORT_CHARS } from "./inboxWords";
import type { PendingChoice } from "./pendingChoice";

const LONG = "A long reply. ".repeat(60);
const on = { summaries: "sonnet" as const, summariesOff: [] as string[] };

function entry(over: Partial<InboxEntry> = {}): InboxEntry {
  return { kind: "done", since: 100, ask: null, reply: LONG, media: [], edited: false, laterUntil: null, turnStart: 90, summary: null, ...over };
}

function rowsOf(s: InboxState): InboxRow[] {
  return localRows(s, {
    instances: Object.keys(s.entries).map((id) => ({ id, projectId: "p1", title: id })),
    projectName: () => "demiurge",
    excluded: () => false,
    runs: [],
    now: 0,
  });
}

describe("what is summarized", () => {
  const row = (over: Partial<InboxRow> = {}) => ({ kind: "done" as const, instanceId: "a", projectId: "p1", summary: null, ...over });

  it("a long reply, on the column's model, from the turn's start", () => {
    expect(summaryJob(row(), entry(), on, null)).toEqual({ instanceId: "a", kind: "turn", since: 90, reply: LONG, decision: null, model: "sonnet" });
    expect(summaryJob(row(), entry(), { summaries: "haiku", summariesOff: [] }, null)?.model).toBe("haiku");
  });

  it("not a short reply, an error, one made or being made, or with summaries off", () => {
    expect(summaryJob(row(), entry({ reply: "x".repeat(SHORT_CHARS - 1) }), on, null)).toBeNull();
    expect(summaryJob(row({ kind: "error" }), entry(), on, null)).toBeNull();
    expect(summaryJob(row({ summary: "pending" }), entry(), on, null)).toBeNull();
    expect(summaryJob(row({ summary: "none" }), entry(), on, null)).toBeNull();
    expect(summaryJob(row(), entry(), { summaries: "off", summariesOff: [] }, null)).toBeNull();
    expect(summaryJob(row(), entry(), { summaries: "sonnet", summariesOff: ["p1"] }, null)).toBeNull();
  });

  it("a long question or plan; never a permission", () => {
    const asks = row({ kind: "needs_you" });
    expect(summaryJob(asks, entry({ reply: null }), on, "q".repeat(SHORT_CHARS))).toMatchObject({ kind: "decision", decision: "q".repeat(SHORT_CHARS) });
    expect(summaryJob(asks, entry(), on, "Which store?")).toBeNull();
    expect(summaryJob(asks, entry(), on, null)).toBeNull();
  });

  it("reads a question with its options, a plan, and no permission", () => {
    const base: Omit<PendingChoice, "kind" | "toolName" | "input" | "questions"> = { id: "c", toolUseId: null, at: 0, options: [], source: "hook", terminalOnly: null, sent: null, held: null };
    const q = {
      ...base,
      kind: "question",
      toolName: "AskUserQuestion",
      input: {},
      questions: [{ header: "Store", question: "Which store keeps the ratings?", multiSelect: false, options: [{ label: "per account", description: "one rating for all characters" }, { label: "per character", description: "" }] }],
    } as PendingChoice;
    expect(decisionText(q)).toBe("[Store] Which store keeps the ratings?\n  1. per account — one rating for all characters\n  2. per character");
    expect(decisionText({ ...base, kind: "plan", toolName: "ExitPlanMode", input: { plan: " # Plan\nDo it. " }, questions: [] } as PendingChoice)).toBe("# Plan\nDo it.");
    expect(decisionText({ ...base, kind: "permission", toolName: "Bash", input: { command: "ls" }, questions: [] } as PendingChoice)).toBeNull();
  });
});

describe("making them", () => {
  const turn = (happened: string): InboxSummary => ({ kind: "turn", happened, wants: null, problems: [], model: "sonnet" });
  let asked: { req: InboxSummaryRequest; signal: AbortSignal; done: (s: InboxSummary | null) => void; fail: (e: Error) => void }[];

  const fake = (req: InboxSummaryRequest, signal: AbortSignal) =>
    new Promise<InboxSummary | null>((done, fail) => asked.push({ req, signal, done, fail }));
  const flush = () => new Promise((r) => setTimeout(r, 0));
  const pump = () => summarizeRows(rowsOf(getInbox()));

  beforeEach(async () => {
    resetInboxSummariesForTest();
    asked = [];
    await initInboxPanel();
    setInboxSummaries("sonnet");
    setProjectSummaries("p1", true);
    setInboxForTest({ ...EMPTY_INBOX, entries: { a: entry(), b: entry({ since: 101 }), c: entry({ since: 102 }) } });
  });

  it(`makes ${PARALLEL} at a time, and each lands on its item`, async () => {
    setInboxSummarizer(fake);
    pump();
    expect(asked.map((x) => x.req.instanceId)).toEqual(["a", "b"]);
    expect(getInbox().entries.a.summary).toBe("pending");
    expect(getInbox().entries.c.summary).toBeNull();
    asked[0].done(turn("a's"));
    await flush();
    expect(getInbox().entries.a.summary).toEqual(turn("a's"));
    // The freed place goes to the next.
    expect(asked.map((x) => x.req.instanceId)).toEqual(["a", "b", "c"]);
  });

  it("waits for Duck, and a failure leaves the reply standing without asking again", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    pump();
    expect(getInbox().entries.a.summary).toBeNull();
    setInboxSummarizer(fake);
    expect(asked).toHaveLength(2);
    asked[0].fail(new Error("no key"));
    asked[1].done(null);
    await flush();
    expect(getInbox().entries.a.summary).toBe("none");
    expect(getInbox().entries.b.summary).toBe("none");
    pump();
    expect(asked.filter((x) => x.req.instanceId === "a")).toHaveLength(1);
  });

  it("stops the call of an item that moved on, and drops what it brings", async () => {
    setInboxSummarizer(fake);
    pump();
    const first = asked[0];
    setInboxForTest({ ...getInbox(), entries: { ...getInbox().entries, a: entry({ since: 200 }) } });
    pump();
    expect(first.signal.aborted).toBe(true);
    first.done(turn("stale"));
    await flush();
    expect(getInbox().entries.a.summary).not.toEqual(turn("stale"));
  });

  it("Duck going off stops the calls; their items are asked for when it's back", () => {
    setInboxSummarizer(fake);
    pump();
    setInboxSummarizer(null);
    expect(asked[0].signal.aborted).toBe(true);
    expect(getInbox().entries.a.summary).toBeNull();
    setInboxSummarizer(fake);
    expect(asked).toHaveLength(4);
  });

  it("nothing with summaries off", () => {
    setInboxSummaries("off");
    setInboxSummarizer(fake);
    pump();
    expect(asked).toHaveLength(0);
  });
});
