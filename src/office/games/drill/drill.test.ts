import { describe, expect, it } from "vitest";

import { readPad, type Pad } from "../pad";
import { drillBests } from "./best";
import { dealWaves, parseDeck, type Deck } from "./deck";
import { TEST_DECKS, drillGame } from "./drill";
import { BIN_Y, POINTS, SORT_H, SORT_W, TRAP_POINTS, fallSteps, keySort, pointerSort, sendSort, sortGame, sortState, stepSort, type SortState } from "./sort";

const still: Pad = readPad(new Set());
const press = (p: Partial<Pad>): Pad => ({ ...still, ...p });
/** Always the last draw: the shuffle leaves the deck's order (juego, mapa, mano). */
const first = () => 0.999999;

const deck = (over: Partial<Deck> = {}): Deck => {
  const r = parseDeck({
    title: "El / la",
    type: "sort",
    bins: [
      { id: "el", label: "el", key: "E" },
      { id: "la", label: "la", key: "l" },
    ],
    items: [
      { prompt: "juego", answer: "el", why: "-o" },
      { prompt: "mapa", answer: "el", trap: true, why: "trap" },
      { prompt: "mano", answer: "la", trap: true, why: "trap" },
    ],
    ...over,
  });
  if (!r.ok) throw new Error(r.error);
  return r.deck;
};

describe("a deck", () => {
  it("is read, its keys lower-cased, unknown fields let through", () => {
    const r = parseDeck({ ...deck(), extra: 1 });
    expect(r.ok).toBe(true);
    expect(deck().bins![0].key).toBe("e");
  });

  it("may be a type deck, its answers one or a list", () => {
    const r = parseDeck({ title: "Raid", type: "type", items: [{ prompt: "nosotros · abrir", answer: ["abrimos", "nosotros abrimos"] }] });
    expect(r.ok).toBe(true);
  });

  it("says what's wrong with a bad one", () => {
    const bad = (json: unknown) => {
      const r = parseDeck(json);
      return r.ok ? "" : r.error;
    };
    expect(bad({ title: "x", type: "sort", items: [{ prompt: "a", answer: "el" }] })).toMatch(/bins/);
    expect(bad({ ...deck(), items: [{ prompt: "luz", answer: "lo" }] })).toMatch(/items\.0\.answer.*none of the bins/);
    expect(bad({ ...deck(), bins: [{ id: "el", label: "el" }, { id: "el", label: "la" }] })).toMatch(/twice/);
    expect(bad({ ...deck(), bins: [{ id: "el", label: "el", key: "ee" }, { id: "la", label: "la" }] })).toMatch(/one letter/);
    expect(bad({ ...deck(), items: [] })).toMatch(/items/);
    expect(bad({ title: "x", type: "quiz", items: [{ prompt: "a", answer: "b" }] })).toMatch(/type/);
    expect(bad(null)).not.toBe("");
  });

  it("is dealt shuffled into waves, no more than it asks for or holds", () => {
    const items = Array.from({ length: 30 }, (_, n) => ({ prompt: `w${n}`, answer: "el" }));
    const waves = dealWaves(deck({ items }));
    expect(waves.map((w) => w.length)).toEqual([6, 6, 6, 6]);
    expect(new Set(waves.flat().map((i) => i.prompt)).size).toBe(24);
    expect(dealWaves(deck({ items, wave: 10, waves: 9 })).map((w) => w.length)).toEqual([10, 10, 10]);
    expect(dealWaves(deck()).map((w) => w.length)).toEqual([3]);
  });

  it("in the repo, plays as Sort", () => {
    for (const [id, json] of Object.entries(TEST_DECKS)) {
      const r = drillGame(id, json, drillBests(() => ({}), () => {}));
      expect(r.ok, id).toBe(true);
      if (r.ok) expect(r.game.make()).toMatchObject({ w: SORT_W, h: SORT_H });
    }
  });

  it("of the type kind isn't played yet", () => {
    const r = drillGame("raid", { title: "Raid", type: "type", items: [{ prompt: "a", answer: "b" }] });
    expect(r).toMatchObject({ ok: false, error: expect.stringMatching(/type games/) });
  });
});

/** A game on the test deck, past its title and first wave banner. */
function playing(d = deck(), best = 0): SortState {
  const s = sortState(d, best, first);
  stepSort(s, still);
  stepSort(s, press({ a: true }));
  expect(s.phase).toBe("wave");
  while (s.phase === "wave") stepSort(s, still);
  return s;
}

/** Steps till the falling item lands, then expects the phase it leaves. */
const until = (s: SortState, phase: string, pad = still, done?: (s: SortState) => void) => {
  const seen = s.seen;
  for (let n = 0; n < 2000 && s.seen === seen; n++) stepSort(s, pad, done);
  expect(s.phase).toBe(phase);
};

describe("Sort", () => {
  it("doesn't start on a press held as it opens", () => {
    const s = sortState(deck(), 0, first);
    stepSort(s, press({ a: true }));
    expect(s.phase).toBe("intro");
  });

  it("drops an item into the bin it's sent to, scoring by its points and the combo", () => {
    const s = playing();
    const item = s.item!;
    const bin = s.bins.findIndex((b) => b.id === item.answer);
    expect(s.col).toBe(0.5);
    sendSort(s, bin);
    until(s, "fall");
    expect(s.item).not.toBe(item);
    expect(s.right).toBe(1);
    expect(s.combo).toBe(2);
    expect(s.score).toBe((item.trap ? TRAP_POINTS : POINTS) * 2);
    expect(s.flash?.text).toMatch(/^\+/);
  });

  it("moves a bin over with left and right, and drops with down", () => {
    const s = playing();
    stepSort(s, press({ x: 1 }));
    expect(s.col).toBe(1);
    stepSort(s, press({ x: 1 }));
    stepSort(s, still);
    stepSort(s, press({ x: -1 }));
    expect(s.col).toBe(0);
    stepSort(s, press({ x: -1 }));
    stepSort(s, still);
    stepSort(s, press({ x: -1 }));
    expect(s.col).toBe(0);
    stepSort(s, press({ y: 1 }));
    expect(s.dropping).toBe(true);
    // Juego, into el, well before it would have fallen there.
    for (let n = 0; n < fallSteps(0) / 4 && s.seen === 0; n++) stepSort(s, still);
    expect(s.right).toBe(1);
  });

  it("sends by a bin's key or its place, and by a click on its column", () => {
    const s = playing();
    expect(keySort(s, "L")).toBe(true);
    expect(s.col).toBe(1);
    expect(keySort(s, "1")).toBe(true);
    expect(s.col).toBe(0);
    expect(keySort(s, "3")).toBe(false);
    expect(keySort(s, "x")).toBe(false);
    pointerSort(s, SORT_W - 10);
    expect(s.col).toBe(1);
    pointerSort(s, 10);
    expect(s.col).toBe(0);
  });

  it("on a miss costs a life, ends the combo and shows why, till you go on", () => {
    const s = playing();
    const item = s.item!;
    sendSort(s, s.bins.findIndex((b) => b.id !== item.answer));
    until(s, "miss");
    expect(s.lives).toBe(2);
    expect(s.combo).toBe(1);
    expect(s.missed).toMatchObject({ item, bin: expect.any(Number) });
    // A press too soon is ignored, so a held key doesn't skip the why.
    stepSort(s, press({ a: true }));
    expect(s.phase).toBe("miss");
    for (let n = 0; n < 40; n++) stepSort(s, still);
    stepSort(s, press({ a: true }));
    expect(s.phase).toBe("fall");
    expect(s.missed).toBeNull();
  });

  it("counts one left between two bins as too slow", () => {
    const s = playing();
    until(s, "miss");
    expect(s.missed?.bin).toBeNull();
    expect(s.age).toBe(fallSteps(0));
  });

  it("keeps the combo only while you're quick", () => {
    const s = playing(deck({ items: Array.from({ length: 4 }, (_, n) => ({ prompt: `w${n}`, answer: "el" })) }));
    // Quick.
    sendSort(s, 0);
    until(s, "fall");
    expect(s.combo).toBe(2);
    // Slow: steered there, but left to fall.
    stepSort(s, press({ x: -1 }));
    until(s, "fall");
    expect(s.combo).toBe(1);
    expect(s.score).toBe(POINTS * 2 + POINTS);
  });

  it("falls faster each wave, to a floor", () => {
    expect(fallSteps(1)).toBeLessThan(fallSteps(0));
    expect(fallSteps(50)).toBe(fallSteps(51));
    expect(fallSteps(50)).toBeGreaterThan(0);
  });

  it("ends when the waves run out, keeping a new best, and plays again", () => {
    const ends: number[] = [];
    const s = playing(deck(), 5);
    while (s.phase !== "over") {
      if (s.phase === "fall") {
        sendSort(s, s.bins.findIndex((b) => b.id === s.item!.answer));
        until(s, s.index === s.waves[s.wave].length - 1 ? "over" : "fall", still, (end) => void ends.push(end.score));
      } else stepSort(s, still);
    }
    expect(s.cleared).toBe(true);
    expect(s.right).toBe(3);
    expect(s.trapsRight).toBe(2);
    expect(s.newBest).toBe(true);
    expect(ends).toEqual([s.score]);
    const score = s.score;
    for (let n = 0; n < 40; n++) stepSort(s, still);
    stepSort(s, press({ a: true }));
    expect(s.phase).toBe("wave");
    expect(s.score).toBe(0);
    expect(s.best).toBe(score);
  });

  it("ends when the lives run out", () => {
    const s = playing(deck({ lives: 1 }));
    until(s, "miss");
    for (let n = 0; n < 40; n++) stepSort(s, still);
    stepSort(s, press({ start: true }));
    expect(s.phase).toBe("over");
    expect(s.cleared).toBe(false);
  });

  it("draws its items above the bins", () => {
    expect(BIN_Y).toBeLessThan(SORT_H);
  });
});

describe("the bests", () => {
  it("are kept per deck, only when beaten", () => {
    const saved: Record<string, number>[] = [];
    const bests = drillBests(() => ({ gender: 40 }), (b) => saved.push(b));
    expect(bests.get("gender")).toBe(40);
    expect(bests.get("other")).toBe(0);
    expect(bests.offer("gender", 30)).toBe(false);
    expect(bests.offer("gender", 50)).toBe(true);
    expect(bests.offer("other", 10)).toBe(true);
    expect(saved[saved.length - 1]).toEqual({ gender: 50, other: 10 });
  });

  it("are offered the score when the game ends or is left", () => {
    const kept: Record<string, number> = {};
    const bests = drillBests(() => kept, () => {});
    const game = sortGame("gender", deck(), bests, first).make();
    game.stop?.();
    expect(bests.get("gender")).toBe(0);
    // Past the title, first item sent right.
    game.step(still);
    game.step(press({ a: true }));
    for (let n = 0; n < 80; n++) game.step(still);
    game.key?.("e", false);
    for (let n = 0; n < 60; n++) game.step(still);
    expect(game.score).toBeGreaterThan(0);
    game.stop?.();
    expect(bests.get("gender")).toBe(game.score);
  });
});
