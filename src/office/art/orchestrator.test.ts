import { describe, expect, it } from "vitest";

import { ORCHESTRATOR_H, ORCHESTRATOR_W, allOrchestratorPoses, orchestratorFrame, orchestratorRows } from "./orchestrator";
import { ORCHESTRATOR_SPRITE, tutorSprite } from "./tutors";

describe("the orchestrator's sprite (AM7.8)", () => {
  it("draws every pose of every animation, in his frame and colours", () => {
    for (const pose of allOrchestratorPoses()) {
      const rows = orchestratorRows(pose);
      expect(rows).toHaveLength(ORCHESTRATOR_H);
      for (const r of rows) expect(r).toHaveLength(ORCHESTRATOR_W);
      // Every key has a colour: drawing throws otherwise.
      const bmp = orchestratorFrame(pose);
      expect([bmp.w, bmp.h]).toEqual([ORCHESTRATOR_W, ORCHESTRATOR_H]);
    }
  });

  it("stands on the frame's bottom row in every pose, headset on, clipboard in hand", () => {
    for (const pose of allOrchestratorPoses()) {
      const rows = orchestratorRows(pose);
      expect(rows[ORCHESTRATOR_H - 1]).toMatch(/o/);
      expect(rows.some((r) => r.includes("a"))).toBe(true);
      expect(rows.some((r) => r.includes("x"))).toBe(true);
    }
  });

  it("ticks his list off while directing and holds up a ? when a run needs you", () => {
    const ticks = (rows: string[]) => rows.join("").split("d").length - 1;
    expect(ticks(orchestratorRows({ board: "blank" }))).toBe(0);
    expect(ticks(orchestratorRows({ board: "more" }))).toBeGreaterThan(ticks(orchestratorRows({ board: "some" })));
    const clipTop = (rows: string[]) => rows.findIndex((r) => r.includes("x"));
    expect(clipTop(orchestratorRows({ board: "ask" }))).toBeLessThan(clipTop(orchestratorRows({ board: "some" })));
    expect(clipTop(orchestratorRows({ board: "some" }))).toBeLessThan(clipTop(orchestratorRows({})));
  });

  it("moves only for a pose: a breath drops the body, the legs stay", () => {
    const still = orchestratorRows();
    const breath = orchestratorRows({ breath: true });
    expect(breath).not.toEqual(still);
    expect(breath.slice(-4)).toEqual(still.slice(-4));
    expect(orchestratorRows({ look: "left" })).not.toEqual(orchestratorRows({ look: "right" }));
  });

  it("is the office's own: no manifest's key draws him", () => {
    expect(ORCHESTRATOR_SPRITE.key).toBe("orchestrator");
    expect(tutorSprite("orchestrator").key).not.toBe("orchestrator");
  });
});
