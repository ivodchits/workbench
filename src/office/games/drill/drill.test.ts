import { describe, expect, it } from "vitest";

import { readPad, type Pad } from "../pad";
import { drillBests } from "./best";
import { dealWaves, parseDeck, type Deck } from "./deck";
import { TEST_DECKS, drillGame } from "./drill";
import { TYPED_MAX, TYPE_H, TYPE_W, POINTS as TYPE_POINTS, TRAP_POINTS as TYPE_TRAP, answerText, clockSteps, judge, keyType, pointerType, stepType, typeGame, typeState, type TypeState } from "./type";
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

  it("in the repo, plays as its kind", () => {
    const kinds: Record<string, string> = {};
    for (const [id, json] of Object.entries(TEST_DECKS)) {
      const r = drillGame(id, json, drillBests(() => ({}), () => {}));
      expect(r.ok, id).toBe(true);
      kinds[id] = (json as { type: string }).type;
      if (r.ok) expect(r.game.make()).toMatchObject(kinds[id] === "sort" ? { w: SORT_W, h: SORT_H } : { w: TYPE_W, h: TYPE_H });
    }
    expect(kinds).toEqual({ "spanish-gender": "sort", "spanish-present": "type" });
  });

  it("that's wrong isn't played", () => {
    const r = drillGame("raid", { title: "Raid", type: "type", items: [] });
    expect(r).toMatchObject({ ok: false, error: expect.stringMatching(/items/) });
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

// Type.

const typeDeck = (over: Partial<Deck> = {}): Deck => {
  const r = parseDeck({
    title: "Presente",
    type: "type",
    items: [
      { prompt: "yo · hablar", answer: "hablo", why: "-ar: -o" },
      { prompt: "nosotros · abrir", answer: ["abrimos", "nosotros abrimos"] },
      { prompt: "yo · tener", answer: "tengo", trap: true, why: "a g" },
    ],
    ...over,
  });
  if (!r.ok) throw new Error(r.error);
  return r.deck;
};

/** A Type game past its title and first wave banner, on its first item. */
function asking(d = typeDeck(), best = 0): TypeState {
  const s = typeState(d, best, first);
  stepType(s, still);
  stepType(s, press({ start: true }));
  expect(s.phase).toBe("wave");
  while (s.phase === "wave") stepType(s, still);
  expect(s.phase).toBe("ask");
  return s;
}

const typeIn = (s: TypeState, text: string, done?: (s: TypeState) => void) => {
  for (const ch of text) expect(keyType(s, ch, done)).toBe(true);
  return keyType(s, "Enter", done);
};

describe("a type deck", () => {
  it("is read with one answer or a list, and needs no bins", () => {
    expect(typeDeck().items[1].answer).toEqual(["abrimos", "nosotros abrimos"]);
    expect(parseDeck({ title: "x", type: "type", items: [{ prompt: "a", answer: [] }] }).ok).toBe(false);
    expect(parseDeck({ title: "x", type: "type", items: [{ prompt: "a", answer: "" }] }).ok).toBe(false);
    expect(parseDeck({ title: "x", type: "type", items: [{ prompt: "a" }] }).ok).toBe(false);
  });

  it("judges leniently, against any of an item's answers", () => {
    const [hablar, abrir] = typeDeck().items;
    expect(judge("Hablo", hablar)).toBe("exact");
    expect(judge("hablo.", hablar)).toBe("exact");
    expect(judge("hablp", hablar)).toBe("close");
    expect(judge("hablas", hablar)).toBe("different");
    expect(judge("como", hablar)).toBe("different");
    expect(judge("Nosotros abrimos", abrir)).toBe("exact");
    expect(judge("abrimos", abrir)).toBe("exact");
    expect(judge("abrimso", abrir)).toBe("close");
    expect(judge("bebéis", { prompt: "x", answer: "bebeis / bebéis" })).toBe("exact");
    expect(answerText(abrir)).toBe("abrimos / nosotros abrimos");
  });
});

describe("Type", () => {
  it("asks the deck's items in turn, scoring right answers times the combo", () => {
    const s = asking();
    expect(s.item?.prompt).toBe("yo · hablar");
    expect(typeIn(s, "hablo")).toBe(true);
    expect(s.score).toBe(TYPE_POINTS * 2);
    expect(s.combo).toBe(2);
    expect(s.flash?.text).toMatch(/RIGHT/);
    expect(s.item?.prompt).toBe("nosotros · abrir");
    typeIn(s, "abrimos");
    expect(s.combo).toBe(3);
    expect(s.item?.trap).toBe(true);
    typeIn(s, "TENGO");
    expect(s.score).toBe(TYPE_POINTS * 2 + TYPE_POINTS * 3 + TYPE_TRAP * 4);
    expect([s.right, s.seen, s.trapsRight, s.trapsSeen]).toEqual([3, 3, 1, 1]);
    expect(s.phase).toBe("over");
    expect(s.cleared).toBe(true);
  });

  it("takes letters, accents and spaces while asking, not named keys or a leading space", () => {
    const s = asking();
    expect(keyType(s, " ")).toBe(true);
    expect(s.typed).toBe("");
    for (const k of ["a", "ñ", " ", "É", "1"]) keyType(s, k);
    expect(s.typed).toBe("añ É1");
    expect(keyType(s, "Backspace")).toBe(true);
    expect(s.typed).toBe("añ É");
    expect(keyType(s, "Shift")).toBe(false);
    expect(keyType(s, "ArrowLeft")).toBe(false);
    expect(keyType(s, "Dead")).toBe(false);
    for (let n = 0; n < TYPED_MAX + 5; n++) keyType(s, "x");
    expect([...s.typed].length).toBe(TYPED_MAX);
  });

  it("ignores Enter on nothing typed, and keys off the asking", () => {
    const s = asking();
    expect(keyType(s, "Enter")).toBe(true);
    expect([s.phase, s.seen]).toEqual(["ask", 0]);
    const t = typeState(typeDeck(), 0, first);
    expect(keyType(t, "a")).toBe(false);
    expect(keyType(t, "Enter")).toBe(false);
  });

  it("shows a close answer as close, with the answer, for half and no combo", () => {
    const s = asking();
    typeIn(s, "hablo");
    typeIn(s, "abrimso");
    expect(s.close).toBe(1);
    expect(s.combo).toBe(1);
    expect(s.score).toBe(TYPE_POINTS * 2 + TYPE_POINTS / 2);
    expect(s.flash?.text).toBe(`CLOSE: ABRIMOS +${TYPE_POINTS / 2}`);
    expect(s.lives).toBe(3);
    expect(s.phase).toBe("ask");
    typeIn(s, "tengp");
    expect(s.score).toBe(TYPE_POINTS * 2 + TYPE_POINTS / 2 + TYPE_TRAP / 2);
  });

  it("costs a life for a wrong answer and stops on the right one and the deck's why", () => {
    const s = asking();
    typeIn(s, "como");
    expect(s.phase).toBe("miss");
    expect(s.lives).toBe(2);
    expect(s.missed).toMatchObject({ typed: "como", item: { prompt: "yo · hablar", why: "-ar: -o" } });
    // Held keys and early presses don't skip the card.
    stepType(s, press({ start: true }));
    expect(s.phase).toBe("miss");
    for (let n = 0; n < 40; n++) stepType(s, still);
    stepType(s, press({ start: true }));
    expect(s.phase).toBe("ask");
    expect(s.item?.prompt).toBe("nosotros · abrir");
  });

  it("runs out of time on whatever was typed, quicker each wave", () => {
    expect(clockSteps(1)).toBeLessThan(clockSteps(0));
    expect(clockSteps(50)).toBe(clockSteps(49));
    const s = asking();
    keyType(s, "h");
    for (let n = 0; n < clockSteps(0); n++) stepType(s, still);
    expect(s.phase).toBe("miss");
    expect(s.missed?.typed).toBe("");
    expect(s.lives).toBe(2);
  });

  it("keeps the combo only for quick answers", () => {
    const s = asking();
    for (let n = 0; n < clockSteps(0) * 0.6; n++) stepType(s, still);
    typeIn(s, "hablo");
    expect(s.combo).toBe(1);
    expect(s.score).toBe(TYPE_POINTS);
  });

  it("is over when the lives run out, and goes again from the results with the best", () => {
    const s = asking(typeDeck({ lives: 1 }), 5);
    typeIn(s, "nope");
    for (let n = 0; n < 40; n++) stepType(s, still);
    let ended: TypeState | null = null;
    pointerType(s, (e) => (ended = e));
    expect(ended).toBe(s);
    expect(s.phase).toBe("over");
    expect(s.cleared).toBe(false);
    for (let n = 0; n < 40; n++) stepType(s, still);
    pointerType(s);
    expect(s.phase).toBe("wave");
    expect([s.score, s.lives, s.best]).toEqual([0, 1, 5]);
  });

  it("deals waves of the deck's size", () => {
    const items = Array.from({ length: 10 }, (_, n) => ({ prompt: `p${n}`, answer: `a${n}` }));
    const s = asking(typeDeck({ items, wave: 4, waves: 2 }));
    expect(s.waves.map((w) => w.length)).toEqual([4, 4]);
    for (let n = 0; n < 4; n++) typeIn(s, s.item!.answer as string);
    expect(s.phase).toBe("wave");
    expect(s.wave).toBe(1);
  });

  it("keeps its best per deck, a game left midway too", () => {
    const saved: Record<string, number>[] = [];
    const bests = drillBests(() => ({ "fernando/present": 10 }), (b) => saved.push(b));
    const game = typeGame("fernando/present", typeDeck(), bests, first).make();
    for (let n = 0; n < 2; n++) game.step(still);
    game.step(press({ start: true }));
    // Past the wave's banner.
    for (let n = 0; n < 100; n++) game.step(still);
    for (const ch of "hablo") game.key!(ch, false);
    expect(game.key!("Enter", false)).toBe(true);
    expect(game.key!("z", true)).toBe(false);
    expect(game.score).toBe(TYPE_POINTS * 2);
    game.stop!();
    expect(saved).toEqual([{ "fernando/present": 20 }]);
  });
});
