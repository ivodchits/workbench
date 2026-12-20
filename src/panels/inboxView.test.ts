import { describe, expect, it } from "vitest";

import type { InboxSummary } from "../assistant/port";
import { inboxKey, keepSelection, lastParagraph, moveSelection, PARAGRAPH_CHARS, shownSummary, sinceWords } from "./inboxView";

const key = (k: string, mods: Partial<{ ctrlKey: boolean; altKey: boolean; metaKey: boolean; shiftKey: boolean }> = {}) =>
  inboxKey({ key: k, ctrlKey: false, altKey: false, metaKey: false, shiftKey: false, ...mods });

describe("the selection (I2)", () => {
  it("stays on its item while the item is there, wherever it moved", () => {
    expect(keepSelection(["a", "b", "c"], "b", 1)).toBe("b");
    expect(keepSelection(["c", "a", "b"], "b", 1)).toBe("b");
  });

  it("goes to the one that took its place when it leaves: the next is ready", () => {
    expect(keepSelection(["a", "c"], "b", 1)).toBe("c");
    // The last one left: the one before it.
    expect(keepSelection(["a", "b"], "c", 2)).toBe("b");
    expect(keepSelection([], "a", 0)).toBeNull();
    expect(keepSelection(["a"], null, 0)).toBe("a");
  });

  it("moves a step at a time and stops at the ends", () => {
    const keys = ["a", "b", "c"];
    expect(moveSelection(keys, "a", 1)).toBe("b");
    expect(moveSelection(keys, "c", 1)).toBe("c");
    expect(moveSelection(keys, "a", -1)).toBe("a");
    expect(moveSelection(keys, null, 1)).toBe("a");
    expect(moveSelection(keys, null, -1)).toBe("c");
    expect(moveSelection([], "a", 1)).toBeNull();
  });
});

describe("the list's keys (I2)", () => {
  it("maps the panel's keys, in either case", () => {
    expect(key("ArrowUp")).toBe("up");
    expect(key("ArrowDown")).toBe("down");
    expect(key("Enter")).toBe("open");
    expect(key("r")).toBe("reply");
    expect(key("N")).toBe("next");
    expect(key("l")).toBe("later");
    expect(key("x")).toBe("dismiss");
    expect(key("Escape")).toBe("leave");
  });

  it("leaves digits to the prompt's card, and chords to the app", () => {
    expect(key("1")).toBeNull();
    expect(key("x", { ctrlKey: true })).toBeNull();
    expect(key("Enter", { altKey: true })).toBeNull();
    expect(key("Enter", { shiftKey: true })).toBeNull();
    expect(key("ArrowDown", { metaKey: true })).toBeNull();
  });
});

describe("a card's words (I2)", () => {
  it("says how long it has waited, by kind", () => {
    expect(sinceWords({ kind: "needs_you", since: 1000 }, 1000 + 12 * 60)).toBe("waiting 12 min");
    expect(sinceWords({ kind: "run", since: 1000 }, 1000 + 90 * 60)).toBe("waiting 1 h 30 min");
    expect(sinceWords({ kind: "done", since: 1000 }, 1000 + 34 * 60)).toBe("done 34 min ago");
    expect(sinceWords({ kind: "done", since: 1000 }, 1010)).toBe("done just now");
    expect(sinceWords({ kind: "error", since: 1000 }, 1000 + 3 * 60)).toBe("stopped 3 min ago");
  });

  it("takes a reply's last paragraph, cut at a word when long", () => {
    expect(lastParagraph("First.\n\nSecond part.\n  \nNext step: I3.\n")).toBe("Next step: I3.");
    expect(lastParagraph("one paragraph only")).toBe("one paragraph only");
    const cut = lastParagraph(`intro\n\n${"word ".repeat(200)}`);
    expect(cut.endsWith("word…")).toBe(true);
    expect(cut.length).toBeLessThanOrEqual(PARAGRAPH_CHARS + 1);
  });
});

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
