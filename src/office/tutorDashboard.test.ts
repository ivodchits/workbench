// T1.4: the classroom dashboard reads a tutor's `dashboard` leniently.

import { describe, expect, it } from "vitest";

import { currentLine, daysSince, readDashboard, todayLine, unitLabel } from "./tutorDashboard";

describe("the classroom dashboard (T1.4)", () => {
  it("reads every section of the plan's shape", () => {
    const d = readDashboard({
      today: { title: "Topic 0005 · L1 — hay", mode: "re-entry", summary: "the head", date: "2026-08-07" },
      resume: { label: "Segment 3 of 4", sessionHint: "standard" },
      counters: [{ label: "cards due", value: 48, action: "review" }, { label: "lessons", value: 17 }],
      units: [
        { id: "0004", title: "Pronouns", state: "done" },
        { id: "0005", title: "hay", state: "current", progress: [1, 4] },
        { id: "0006", title: "…", state: "todo" },
      ],
      lists: [{ title: "Write by hand", items: ["uno", "dos"] }],
      recent: [{ date: "2026-07-27", title: "Mastery test", path: "lessons/2026/07-27.md" }],
      forecast: [{ date: "2026-12-07", due: 51 }],
      exercise: "0001-hello",
    });
    expect(d.today).toEqual({ title: "Topic 0005 · L1 — hay", mode: "re-entry", summary: "the head", date: "2026-08-07" });
    expect(d.counters).toEqual([{ label: "cards due", value: "48", action: "review" }, { label: "lessons", value: "17", action: null }]);
    expect(d.units[1]).toEqual({ id: "0005", title: "hay", state: "current", progress: [1, 4] });
    expect(d.lists).toEqual([{ title: "Write by hand", items: ["uno", "dos"] }]);
    expect(d.recent[0].path).toBe("lessons/2026/07-27.md");
    expect(d.forecast).toEqual([{ date: "2026-12-07", due: 51 }]);
    expect(d.exercise).toBe("0001-hello");
  });

  it("leaves out what it can't read, and an empty dashboard is empty", () => {
    expect(readDashboard(null)).toEqual({ today: null, counters: [], units: [], lists: [], recent: [], forecast: [], exercise: null });
    const d = readDashboard({
      today: { mode: "x" },
      counters: [{ label: "no value" }, "x", { label: "ok", value: "3" }],
      units: [{ id: "1", title: "a", state: "weird", progress: [5, 0] }, { title: "no id" }],
      lists: [{ title: "empty", items: [] }, { title: "mixed", items: ["a", 3, " "] }],
      recent: [{ title: "not markdown", path: "state/srs.json" }, { date: "x" }],
      forecast: [{ date: "tomorrow", due: 3 }],
    });
    expect(d.today).toBeNull();
    expect(d.counters).toEqual([{ label: "ok", value: "3", action: null }]);
    expect(d.units).toEqual([{ id: "1", title: "a", state: "todo", progress: null }]);
    expect(d.lists).toEqual([{ title: "mixed", items: ["a"] }]);
    expect(d.recent).toEqual([{ date: null, title: "not markdown", path: null }]);
    expect(d.forecast).toEqual([]);
  });

  it("says how old today's directive is, and calls an old one stale", () => {
    const now = new Date(2026, 11, 6, 15);
    expect(daysSince("2026-12-06", now)).toBe(0);
    expect(daysSince("2026-08-07", now)).toBe(121);
    expect(todayLine({ title: "t", mode: "new", summary: null, date: "2026-12-05" }, now)).toEqual({ text: "new · written yesterday", stale: false });
    expect(todayLine({ title: "t", mode: "re-entry", summary: null, date: "2026-08-07" }, now)).toEqual({ text: "re-entry · written 2026-08-07, 121 days ago", stale: true });
    expect(todayLine({ title: "t", mode: null, summary: null, date: null }, now)).toEqual({ text: "", stale: false });
  });

  it("labels the unit tiles and says where you are", () => {
    expect(unitLabel("0005")).toBe("5");
    expect(unitLabel("0030+")).toBe("30+");
    expect(unitLabel("intro")).toBe("int");
    expect(currentLine([{ id: "0005", title: "hay", state: "current", progress: [0, 4] }])).toBe("0005 · hay — 0 of 4");
    expect(currentLine([{ id: "0005", title: "hay", state: "done", progress: null }])).toBeNull();
  });
});
