import { describe, expect, it } from "vitest";

import type { InboxSummary } from "../assistant/port";
import type { InboxRow } from "../state/inbox";
import { SHORT_CHARS } from "../state/inboxWords";
import { phoneRows, phoneShown, shownMark } from "./inboxList";

const row = (over: Partial<InboxRow> = {}): InboxRow => ({
  kind: "done",
  instanceId: "i1",
  runId: null,
  projectId: "p1",
  projectName: "demiurge",
  title: "Mob visuals",
  since: 100,
  ask: null,
  reply: "Done.",
  media: [],
  edited: false,
  decisions: 0,
  laterUntil: null,
  ...over,
});

const turn: InboxSummary = { kind: "turn", happened: "Three head shapes now.", wants: "Pick one.", problems: ["one test fails"], model: "sonnet" };
const decision: InboxSummary = { kind: "decision", deciding: "Where ratings live.", options: [{ label: "per account", means: "shared" }], watch: [], model: "haiku" };
const long = "intro paragraph\n\n" + "x".repeat(SHORT_CHARS) + "\n\nThe last words.";

describe("the phone's inbox rows (I4)", () => {
  it("orders the snapshot's rows as the desktop does, keyed by session or run", () => {
    const rows = phoneRows(
      {
        inbox: [
          row({ instanceId: "a", since: 10 }),
          row({ instanceId: "b", kind: "needs_you", since: 50 }),
          row({ instanceId: null, runId: "r1", kind: "run", since: 70, decisions: 3 }),
          row({ instanceId: "c", kind: "needs_you", since: 5, laterUntil: 5000 }),
        ],
      },
      1000,
    );
    expect(rows.map((r) => r.key)).toEqual(["b", "run:r1", "a", "c"]);
  });

  it("has nothing from a desktop before the inbox", () => {
    expect(phoneRows({}, 0)).toEqual([]);
  });
});

describe("what a phone card shows", () => {
  it("shows a short reply and a stop on an error whole", () => {
    expect(phoneShown(row({ reply: "All good." }))).toEqual({ as: "whole", text: "All good." });
    expect(phoneShown(row({ kind: "error", reply: "Stopped on an error." }))).toEqual({ as: "whole", text: "Stopped on an error." });
    expect(phoneShown(row({ reply: null }))).toEqual({ as: "nothing" });
  });

  it("shows a long reply's summary, else its last paragraph", () => {
    expect(phoneShown(row({ reply: long, summary: turn }))).toEqual({ as: "turn", summary: turn });
    expect(phoneShown(row({ reply: long, summary: "pending" }))).toEqual({ as: "last", text: "The last words.", pending: true });
    expect(phoneShown(row({ reply: long, summary: "none" }))).toEqual({ as: "last", text: "The last words.", pending: false });
    // A desktop before I3 sends no summary at all.
    expect(phoneShown(row({ reply: long }))).toEqual({ as: "last", text: "The last words.", pending: false });
    // A decision's summary never stands for a turn's.
    expect(phoneShown(row({ reply: long, summary: decision })).as).toBe("last");
  });

  it("shows a question's or plan's summary under it, never a permission's", () => {
    expect(phoneShown(row({ kind: "needs_you", ask: { kind: "question", text: "Which store?" }, summary: decision }))).toEqual({ as: "decision", summary: decision });
    expect(phoneShown(row({ kind: "needs_you", ask: { kind: "permission", text: "Bash rm" }, summary: decision }))).toEqual({ as: "nothing" });
    expect(phoneShown(row({ kind: "needs_you", ask: { kind: "plan", text: "approve the plan" }, summary: "pending" }))).toEqual({ as: "nothing" });
  });

  it("marks a summary as one, with its model", () => {
    expect(shownMark({ as: "turn", summary: turn })).toBe("summary · Sonnet");
    expect(shownMark({ as: "decision", summary: decision })).toBe("summary · Haiku");
    expect(shownMark({ as: "last", text: "x", pending: true })).toBe("its last paragraph · summarizing…");
    expect(shownMark({ as: "whole", text: "x" })).toBeNull();
  });
});
