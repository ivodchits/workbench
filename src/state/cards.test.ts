import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { CardStatus, Preview } from "../ipc/cards";

const calls: string[] = [];
let resolveStatus: ((s: CardStatus) => void) | null = null;

vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async () => () => {}) }));
vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn((cmd: string) => {
    calls.push(cmd);
    if (cmd === "card_status") return new Promise<CardStatus>((r) => (resolveStatus = r));
    return Promise.resolve([]);
  }),
}));

const { ago, cardKey, cardState, getCardsState, getPreviewEntry, patchShown, queuePreview, refreshCard, replacePreview, watchCard } =
  await import("./cards");

const status = (states: CardStatus["rows"][number]["state"][], error: string | null = null): CardStatus => ({
  rows: states.map((state, i) => ({ label: `r${i}`, value: "v", state, hint: null })),
  offer: null,
  note: null,
  error,
  ranAt: 0,
  ms: 1,
});

const preview = (id: string): Preview => ({
  id,
  projectId: "p",
  pluginId: "tw",
  actionId: "map",
  title: "tw: map",
  changes: [{ label: "12.2", before: "000886", after: "000887" }],
  note: null,
  refuse: null,
  state: null,
  askedBy: null,
});

describe("card helpers", () => {
  it("shows the worst row, and bad when the script failed", () => {
    expect(cardState(undefined)).toBeNull();
    expect(cardState(status(["ok", "info"]))).toBe("ok");
    expect(cardState(status(["ok", "unknown"]))).toBe("unknown");
    expect(cardState(status(["warn", "bad", "ok"]))).toBe("bad");
    expect(cardState(status([], "didn't answer in 30 s"))).toBe("bad");
  });

  it("says how long ago", () => {
    expect(ago(0, 12_000)).toBe("12 s ago");
    expect(ago(0, 180_000)).toBe("3 min ago");
    expect(ago(0, 7_200_000)).toBe("2 h ago");
  });
});

describe("card refreshes", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    calls.length = 0;
  });
  afterEach(() => vi.useRealTimers());

  it("share one timer between the drawn and the measured copy, and never overlap", async () => {
    const stopA = watchCard("p", "tw", 10);
    const stopB = watchCard("p", "tw", 10);
    expect(calls.filter((c) => c === "card_status")).toHaveLength(1);
    // Still running at the next tick: no second run on top of it.
    vi.advanceTimersByTime(10_000);
    expect(calls.filter((c) => c === "card_status")).toHaveLength(1);
    resolveStatus!(status(["ok"]));
    await vi.waitFor(() => expect(getCardsState().loading[cardKey("p", "tw")]).toBe(false));
    vi.advanceTimersByTime(10_000);
    expect(calls.filter((c) => c === "card_status")).toHaveLength(2);
    resolveStatus!(status(["ok"]));
    await vi.waitFor(() => expect(getCardsState().loading[cardKey("p", "tw")]).toBe(false));
    stopA();
    stopB();
    vi.advanceTimersByTime(30_000);
    expect(calls.filter((c) => c === "card_status")).toHaveLength(2);
  });

  it("refreshes by hand", async () => {
    const run = refreshCard("p", "other");
    resolveStatus!(status(["warn"]));
    await run;
    expect(getCardsState().statuses[cardKey("p", "other")].rows[0].state).toBe("warn");
  });
});

describe("the preview queue", () => {
  it("queues once, swaps a refused one in place, and drops on answer", () => {
    queuePreview(preview("a"));
    queuePreview(preview("a"));
    queuePreview(preview("b"));
    expect(getCardsState().previews.map((e) => e.preview.id)).toEqual(["a", "b"]);
    replacePreview("a", preview("a2"), "Not run: it changed.");
    expect(getCardsState().previews.map((e) => e.preview.id)).toEqual(["a2", "b"]);
    expect(getPreviewEntry("a2")?.notice).toBe("Not run: it changed.");
    patchShown("a2", { busy: true });
    expect(getPreviewEntry("a2")?.busy).toBe(true);
    patchShown("a2", null);
    expect(getCardsState().previews.map((e) => e.preview.id)).toEqual(["b"]);
  });
});
