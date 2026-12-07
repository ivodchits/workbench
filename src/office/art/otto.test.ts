import { describe, expect, it } from "vitest";

import { OTTO_H, OTTO_W, allOttoPoses, ottoFrame, ottoRows } from "./otto";

describe("otto", () => {
  it("draws every pose of every animation, in his frame and colours", () => {
    for (const pose of allOttoPoses()) {
      const rows = ottoRows(pose);
      expect(rows).toHaveLength(OTTO_H);
      for (const r of rows) expect(r).toHaveLength(OTTO_W);
      // Every key has a colour: drawing throws otherwise.
      const bmp = ottoFrame(pose);
      expect([bmp.w, bmp.h]).toEqual([OTTO_W, OTTO_H]);
    }
  });

  it("stands on the frame's bottom row in every pose, his head never cut off", () => {
    for (const pose of allOttoPoses()) {
      const rows = ottoRows(pose);
      expect(rows[OTTO_H - 1]).toMatch(/o/);
      expect(rows.some((r) => r.includes("h"))).toBe(true);
      // The mug is always somewhere.
      expect(rows.some((r) => r.includes("w"))).toBe(true);
    }
  });

  it("moves only for a pose: a breath drops the body, the legs stay", () => {
    const still = ottoRows();
    const breath = ottoRows({ breath: true });
    expect(breath).not.toEqual(still);
    expect(breath.slice(-4)).toEqual(still.slice(-4));
    // A sip lifts the mug from his side to his face.
    const mugRows = (rows: string[]) => rows.flatMap((r, y) => (r.includes("x") ? [y] : []));
    expect(mugRows(ottoRows({ sip: true }))[0]).toBeLessThan(mugRows(still)[0]);
  });

  it("draws on his board while teaching and holds up a ? when he needs you", () => {
    const marks = (rows: string[]) => rows.join("").split("d").length - 1;
    expect(marks(ottoRows({ board: "blank" }))).toBe(0);
    expect(marks(ottoRows({ board: "diagram" }))).toBeGreaterThan(marks(ottoRows({ board: "box" })));
    const boardTop = (rows: string[]) => rows.findIndex((r) => r.includes("n"));
    expect(boardTop(ottoRows({ board: "ask" }))).toBeLessThan(boardTop(ottoRows({ board: "diagram" })));
  });
});
