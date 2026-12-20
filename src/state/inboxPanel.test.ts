import { beforeEach, describe, expect, it, vi } from "vitest";

const saved = vi.hoisted(() => ({ value: undefined as unknown, set: [] as unknown[] }));
vi.mock("../ipc/prefs", () => ({
  getPref: (_k: string, fallback: unknown) => Promise.resolve(saved.value ?? fallback),
  setPref: (_k: string, v: unknown) => {
    saved.set.push(v);
    return Promise.resolve();
  },
}));

import {
  clampWidth,
  DOCK_KEEPS,
  getInboxPanel,
  initInboxPanel,
  isFolded,
  MIN_WIDTH,
  NARROW_PX,
  setInboxFolded,
  setInboxSummaries,
  setInboxWidth,
  setProjectSummaries,
  summariesOn,
  windowResized,
} from "./inboxPanel";

beforeEach(() => {
  saved.value = undefined;
  saved.set = [];
  setInboxFolded(false, 2000);
  saved.set = [];
});

describe("the inbox column's place (I2)", () => {
  it("never takes the dock's room, and is never narrower than its minimum", () => {
    expect(clampWidth(400, 1600)).toBe(400);
    expect(clampWidth(1400, 1600)).toBe(1600 - DOCK_KEEPS);
    expect(clampWidth(100, 1600)).toBe(MIN_WIDTH);
    expect(clampWidth(400, 600)).toBe(MIN_WIDTH);
  });

  it("folds by itself in a narrow window; the key opens it there anyway, until it widens", () => {
    const s = getInboxPanel();
    expect(isFolded(s, NARROW_PX - 1)).toBe(true);
    expect(isFolded(s, NARROW_PX)).toBe(false);
    setInboxFolded(false, NARROW_PX - 1);
    expect(isFolded(getInboxPanel(), NARROW_PX - 1)).toBe(false);
    windowResized(NARROW_PX + 100);
    expect(getInboxPanel().forcedOpen).toBe(false);
    expect(isFolded(getInboxPanel(), NARROW_PX - 1)).toBe(true);
  });

  it("keeps its width, fold and summaries, and reads them back, checked", async () => {
    expect(getInboxPanel().loaded).toBe(false);
    setInboxWidth(455.4);
    setInboxFolded(true, 2000);
    expect(saved.set[saved.set.length - 1]).toEqual({ width: 455, folded: true, summaries: "sonnet", summariesOff: [] });
    expect(isFolded(getInboxPanel(), 2000)).toBe(true);
    saved.value = { width: 512, folded: false, summaries: "haiku", summariesOff: ["p1", 3] };
    await initInboxPanel();
    expect(getInboxPanel()).toMatchObject({ width: 512, folded: false, summaries: "haiku", summariesOff: ["p1"], loaded: true });
  });

  it("summaries: Sonnet by default, Haiku or off, and off per project (I3)", () => {
    setInboxSummaries("sonnet");
    setProjectSummaries("p2", false);
    expect(summariesOn(getInboxPanel(), "p2")).toBe(false);
    expect(summariesOn(getInboxPanel(), "p3")).toBe(true);
    setProjectSummaries("p2", true);
    expect(summariesOn(getInboxPanel(), "p2")).toBe(true);
    setInboxSummaries("off");
    expect(summariesOn(getInboxPanel(), "p3")).toBe(false);
    expect(saved.set[saved.set.length - 1]).toMatchObject({ summaries: "off" });
  });
});
