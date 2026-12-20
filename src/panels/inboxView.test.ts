import { describe, expect, it } from "vitest";

import type { InboxSummary } from "../assistant/port";
import { shownSummary } from "./inboxView";

describe("what a card shows of its reply", () => {
  const on = { summaries: "sonnet" as const, summariesOff: [] };
  const turn: InboxSummary = { kind: "turn", happened: "Fixed it.", wants: null, problems: ["one test fails"], model: "sonnet" };
  const decision: InboxSummary = { kind: "decision", deciding: "Which store.", options: [], watch: [], model: "haiku" };
  const long = "x".repeat(700);

  it("shows a summary that fits the item, unless off for all or for its project", () => {
    const done = { kind: "done" as const, projectId: "p1", reply: long, summary: turn };
    expect(shownSummary(done, on)).toEqual({ as: "summary", summary: turn });
    expect(shownSummary(done, { summaries: "off", summariesOff: [] })).toEqual({ as: "none", off: true });
    expect(shownSummary(done, { summaries: "haiku", summariesOff: ["p1"] })).toEqual({ as: "none", off: true });
    expect(shownSummary({ kind: "needs_you", projectId: "p1", reply: null, summary: decision }, on)).toEqual({ as: "summary", summary: decision });
    // A turn's summary on a question (it moved on) isn't shown as the question's.
    expect(shownSummary({ kind: "needs_you", projectId: "p1", reply: null, summary: turn }, on).as).toBe("none");
  });

  it("a short reply as it is; a long one with no summary by its last paragraph", () => {
    expect(shownSummary({ kind: "done", projectId: "p1", reply: "Tests pass.", summary: null }, on)).toEqual({ as: "short" });
    expect(shownSummary({ kind: "done", projectId: "p1", reply: long, summary: "none" }, on)).toEqual({ as: "none", off: false });
    expect(shownSummary({ kind: "done", projectId: "p1", reply: long, summary: "pending" }, on)).toEqual({ as: "pending" });
    // From a machine on a build before I3: no summary field.
    expect(shownSummary({ kind: "done", projectId: "p1", reply: long }, on)).toEqual({ as: "none", off: false });
  });
});
