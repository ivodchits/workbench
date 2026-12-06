// Sort (tutors plan T3.2), the shape of spanish-lessons' gender_gauntlet.py, played from
// any sort deck (deck.ts) on the office's game overlay (O5.1). Items fall one at a time
// toward the deck's bins along the bottom; send each to the right one before it lands:
// left and right move it a bin over, down or A drops it, a bin's key (or its place, 1–4)
// or a click on the bin sends it straight there. Right scores 10, a trap 30, times the
// combo, which grows while you answer quickly and starts again at one when you're slow
// or wrong. A miss costs a life and stops the game on the deck's `why` till you go on.
// Waves fall faster each time; clear them all, or lose every life, and the results show
// with the deck's best.

import { FONT_H, textBitmap, textWidth } from "../../art/font";
import { wrap } from "../../art/labels";
import { cached } from "../../canvas";
import type { Game, GameDef } from "../game";
import type { Pad } from "../pad";
import type { DrillBests } from "./best";
import { DEFAULT_LIVES, dealWaves, type Deck, type DeckBin, type DeckItem } from "./deck";

export const SORT_W = 192;
export const SORT_H = 144;
const FIELD = { x: 4, y: 20, w: SORT_W - 8 };
export const BIN_Y = 118;
const BIN_H = 22;
const ITEM_H = FONT_H + 6;
/** Steps an item takes to fall in the first wave, less each wave after, never under the
 *  last. */
const FALL_FIRST = 300;
const FALL_LESS = 45;
const FALL_LEAST = 150;
/** A drop falls this many times faster. */
const DROP = 8;
/** Answered within this share of the fall keeps the combo growing. */
const QUICK = 0.6;
const COMBO_MAX = 8;
export const POINTS = 10;
export const TRAP_POINTS = 30;
const BANNER_STEPS = 75;
const FLASH_STEPS = 45;
/** Steps a card stays before a press goes on, so a held key doesn't skip it. */
const SETTLE = 30;

export type SortPhase = "intro" | "wave" | "fall" | "miss" | "over";

export interface SortState {
  deck: Deck;
  bins: readonly DeckBin[];
  phase: SortPhase;
  /** Steps in this phase. */
  t: number;
  waves: DeckItem[][];
  wave: number;
  /** The item falling (or just missed), by its place in the wave. */
  index: number;
  item: DeckItem | null;
  /** Its height above the bins' top, from the field's top (0) to landed (1). */
  fall: number;
  /** Steps it has been falling. */
  age: number;
  /** The bin it's over (a fraction when it's between two, as it starts with an even
   *  number of bins), and where it's drawn, catching up. */
  col: number;
  shownCol: number;
  dropping: boolean;
  lives: number;
  score: number;
  combo: number;
  bestCombo: number;
  seen: number;
  right: number;
  trapsSeen: number;
  trapsRight: number;
  /** The last miss: the bin it went to, null when it landed between bins. */
  missed: { item: DeckItem; bin: number | null } | null;
  flash: { text: string; color: string; bin: number; t: number } | null;
  /** The deck's best when the game began, and whether this one beat it. */
  best: number;
  newBest: boolean;
  cleared: boolean;
  /** What was held last step, so a press counts once. */
  held: { left: boolean; right: boolean; a: boolean; start: boolean };
}

export function sortState(deck: Deck, best = 0, random: () => number = Math.random): SortState {
  const bins = deck.bins ?? [];
  return {
    deck,
    bins,
    phase: "intro",
    t: 0,
    waves: dealWaves(deck, random),
    wave: 0,
    index: 0,
    item: null,
    fall: 0,
    age: 0,
    col: (bins.length - 1) / 2,
    shownCol: (bins.length - 1) / 2,
    dropping: false,
    lives: deck.lives ?? DEFAULT_LIVES,
    score: 0,
    combo: 1,
    bestCombo: 1,
    seen: 0,
    right: 0,
    trapsSeen: 0,
    trapsRight: 0,
    missed: null,
    flash: null,
    best,
    newBest: false,
    cleared: false,
    // As if all held, so one held as the game opens doesn't count.
    held: { left: true, right: true, a: true, start: true },
  };
}

/** Steps a fall takes in wave `wave` (from 0). */
export const fallSteps = (wave: number): number => Math.max(FALL_LEAST, FALL_FIRST - FALL_LESS * wave);

function enter(s: SortState, phase: SortPhase): void {
  s.phase = phase;
  s.t = 0;
}

function spawn(s: SortState): void {
  s.item = s.waves[s.wave][s.index];
  s.fall = 0;
  s.age = 0;
  s.col = s.shownCol = (s.bins.length - 1) / 2;
  s.dropping = false;
  enter(s, "fall");
}

/** On to the next item, the next wave, or the end. */
function next(s: SortState, done: (s: SortState) => void): void {
  if (s.lives <= 0) return finish(s, false, done);
  s.index++;
  if (s.index < s.waves[s.wave].length) return spawn(s);
  s.wave++;
  s.index = 0;
  s.item = null;
  if (s.wave >= s.waves.length) return finish(s, true, done);
  enter(s, "wave");
}

function finish(s: SortState, cleared: boolean, done: (s: SortState) => void): void {
  s.cleared = cleared;
  s.item = null;
  s.newBest = s.score > s.best;
  enter(s, "over");
  done(s);
}

/** A fresh game from the same deck, keeping the best. */
function again(s: SortState, random: () => number): void {
  const best = Math.max(s.best, s.score);
  Object.assign(s, sortState(s.deck, best, random), { held: s.held });
  enter(s, "wave");
}

/** The item lands in `bin` (null: between two). */
function land(s: SortState, bin: number | null, done: (s: SortState) => void): void {
  const item = s.item!;
  s.seen++;
  if (item.trap) s.trapsSeen++;
  if (bin !== null && s.bins[bin]?.id === item.answer) {
    s.right++;
    if (item.trap) s.trapsRight++;
    const quick = s.age < fallSteps(s.wave) * QUICK;
    s.combo = quick ? Math.min(COMBO_MAX, s.combo + 1) : 1;
    s.bestCombo = Math.max(s.bestCombo, s.combo);
    const gained = (item.trap ? TRAP_POINTS : POINTS) * s.combo;
    s.score += gained;
    s.flash = { text: `+${gained}${item.trap ? " TRAP!" : ""}`, color: item.trap ? "#ffcf3f" : "#7be08a", bin, t: 0 };
    return next(s, done);
  }
  s.lives--;
  s.combo = 1;
  s.missed = { item, bin };
  s.flash = null;
  enter(s, "miss");
}

/** Sends the falling item to `bin`: over it, and dropping. */
export function sendSort(s: SortState, bin: number): void {
  if (s.phase !== "fall" || bin < 0 || bin >= s.bins.length) return;
  s.col = bin;
  s.dropping = true;
}

/** A key typed: a bin's own key, or its place 1–4. True when it was one. */
export function keySort(s: SortState, key: string): boolean {
  const k = key.toLowerCase();
  let bin = s.bins.findIndex((b) => b.key === k);
  if (bin < 0 && /^[1-4]$/.test(k) && Number(k) <= s.bins.length) bin = Number(k) - 1;
  if (bin < 0) return false;
  sendSort(s, bin);
  return true;
}

/** Goes on from a card (the title, a miss, the results), as A does. */
function onward(s: SortState, done: (s: SortState) => void, random: () => number): void {
  if (s.phase === "intro") enter(s, "wave");
  else if (s.phase === "miss" && s.t >= SETTLE) {
    s.missed = null;
    next(s, done);
  } else if (s.phase === "over" && s.t >= SETTLE) again(s, random);
}

/** The pointer pressed at (x, y): a bin's column sends the item there; on a card it
 *  goes on. */
export function pointerSort(s: SortState, x: number, done: (s: SortState) => void = () => {}, random: () => number = Math.random): void {
  if (s.phase === "fall") sendSort(s, Math.floor(((x - FIELD.x) / FIELD.w) * s.bins.length));
  else onward(s, done, random);
}

/** One step: `done` hears the game end (to keep its best). */
export function stepSort(s: SortState, pad: Pad, done: (s: SortState) => void = () => {}, random: () => number = Math.random): void {
  const press = {
    left: pad.x < -0.5 && !s.held.left,
    right: pad.x > 0.5 && !s.held.right,
    a: pad.a && !s.held.a,
    start: pad.start && !s.held.start,
  };
  s.held = { left: pad.x < -0.5, right: pad.x > 0.5, a: pad.a, start: pad.start };
  s.t++;
  if (s.flash && ++s.flash.t >= FLASH_STEPS) s.flash = null;
  switch (s.phase) {
    case "intro":
    case "miss":
    case "over":
      if (press.a || press.start) onward(s, done, random);
      return;
    case "wave":
      if (s.t >= BANNER_STEPS) spawn(s);
      return;
    case "fall": {
      const last = s.bins.length - 1;
      if (press.left) s.col = Math.max(0, Math.ceil(s.col) - 1);
      if (press.right) s.col = Math.min(last, Math.floor(s.col) + 1);
      if (press.a || pad.y > 0.5) s.dropping = true;
      s.shownCol += (s.col - s.shownCol) * 0.35;
      if (Math.abs(s.col - s.shownCol) < 0.02) s.shownCol = s.col;
      s.age++;
      s.fall += (s.dropping ? DROP : 1) / fallSteps(s.wave);
      if (s.fall >= 1 - 1e-9) land(s, Number.isInteger(s.col) ? s.col : null, done);
      return;
    }
  }
}

// Drawing.

const INK = "#ebe6f3";
const DIM = "#6b6380";
const BACKDROP = "#15131b";
const LINE = "#342e42";
const TRAP = "#ffcf3f";
const BAD = "#ff6b6b";
const text = (s: string, color: string) => cached(`drill-text/${color}/${s}`, () => textBitmap(s, color));

function centred(ctx: CanvasRenderingContext2D, s: string, cx: number, y: number, color: string): void {
  ctx.drawImage(text(s, color), Math.round(cx - textWidth(s) / 2), y);
}

const colX = (s: SortState, col: number) => FIELD.x + ((col + 0.5) * FIELD.w) / s.bins.length;
const binLabel = (s: SortState, id: string) => s.bins.find((b) => b.id === id)?.label ?? id;

function drawBins(ctx: CanvasRenderingContext2D, s: SortState): void {
  const w = FIELD.w / s.bins.length;
  s.bins.forEach((b, n) => {
    const x = Math.round(FIELD.x + n * w);
    const lit = s.phase === "fall" && s.col === n;
    ctx.fillStyle = lit ? "#2a2538" : "#1f1c28";
    ctx.fillRect(x + 1, BIN_Y, Math.round(w) - 2, BIN_H);
    ctx.strokeStyle = lit ? INK : LINE;
    ctx.strokeRect(x + 1.5, BIN_Y + 0.5, Math.round(w) - 3, BIN_H - 1);
    centred(ctx, b.label.toUpperCase(), x + w / 2, BIN_Y + 5, INK);
    centred(ctx, `[${(b.key ?? String(n + 1)).toUpperCase()}]`, x + w / 2, BIN_Y + 13, DIM);
  });
}

function drawItem(ctx: CanvasRenderingContext2D, s: SortState): void {
  const item = s.item;
  if (!item) return;
  const label = item.prompt.toUpperCase();
  const w = Math.min(FIELD.w, textWidth(label) + 8);
  const cx = colX(s, s.shownCol);
  const x = Math.round(Math.max(FIELD.x, Math.min(FIELD.x + FIELD.w - w, cx - w / 2)));
  const y = Math.round(FIELD.y + Math.min(1, s.fall) * (BIN_Y - 2 - ITEM_H - FIELD.y));
  ctx.fillStyle = "#ebe6f3";
  ctx.fillRect(x, y, w, ITEM_H);
  ctx.strokeStyle = item.trap ? TRAP : "#a39bb4";
  ctx.strokeRect(x + 0.5, y + 0.5, w - 1, ITEM_H - 1);
  ctx.drawImage(text(label, BACKDROP), x + 4, y + 3);
}

function drawHead(ctx: CanvasRenderingContext2D, s: SortState): void {
  ctx.drawImage(text(s.deck.title.toUpperCase(), INK), 4, 3);
  if (s.waves.length) {
    const wave = `WAVE ${Math.min(s.wave + 1, s.waves.length)}/${s.waves.length}`;
    ctx.drawImage(text(wave, DIM), SORT_W - 4 - textWidth(wave), 3);
  }
  ctx.drawImage(text(`SCORE ${s.score}`, INK), 4, 11);
  if (s.combo > 1) ctx.drawImage(text(`X${s.combo}`, TRAP), 6 + textWidth(`SCORE ${s.score}`) + 4, 11);
  const lives = s.deck.lives ?? DEFAULT_LIVES;
  for (let n = 0; n < lives; n++) {
    ctx.fillStyle = n < s.lives ? BAD : LINE;
    ctx.fillRect(SORT_W - 4 - (lives - n) * 6 + 1, 11, 4, 4);
  }
}

/** A card over the field: lines of text, centred, from `y`. */
function card(ctx: CanvasRenderingContext2D, lines: readonly (readonly [string, string])[], y = 30): void {
  ctx.fillStyle = "rgba(16, 14, 24, 0.92)";
  ctx.fillRect(FIELD.x, FIELD.y, FIELD.w, BIN_Y - FIELD.y - 2);
  lines.forEach(([s, color], n) => s && centred(ctx, s, SORT_W / 2, y + n * (FONT_H + 3), color));
}

const goOn = (s: SortState, what: string): readonly [string, string] => [s.t >= SETTLE ? `A, ENTER OR CLICK: ${what}` : "", DIM];

export function drawSort(ctx: CanvasRenderingContext2D, s: SortState): void {
  ctx.fillStyle = BACKDROP;
  ctx.fillRect(0, 0, SORT_W, SORT_H);
  drawHead(ctx, s);
  ctx.strokeStyle = LINE;
  ctx.strokeRect(FIELD.x - 0.5, FIELD.y - 0.5, FIELD.w + 1, BIN_Y - FIELD.y);
  drawBins(ctx, s);
  drawItem(ctx, s);
  if (s.flash) centred(ctx, s.flash.text, colX(s, s.flash.bin), BIN_Y - 10 - Math.floor(s.flash.t / 6), s.flash.color);
  const width = FIELD.w - 12;
  switch (s.phase) {
    case "intro":
      card(ctx, [
        [s.deck.title.toUpperCase(), INK],
        ["", INK],
        ...wrap((s.deck.about ?? "Send each one to the right bin.").toUpperCase(), width).map((l) => [l, INK] as const),
        ["", INK],
        ["TRAPS SCORE TRIPLE.", TRAP],
        [`${s.deck.lives ?? DEFAULT_LIVES} MISSES AND IT'S OVER.`, DIM],
        [s.best ? `BEST ${s.best}` : "", DIM],
        ["", INK],
        ["A, ENTER OR CLICK: START", INK],
      ]);
      return;
    case "wave":
      card(ctx, [[`WAVE ${s.wave + 1} OF ${s.waves.length}`, INK]], 62);
      return;
    case "miss": {
      const m = s.missed!;
      const it = `${m.item.prompt.toUpperCase()}: ${binLabel(s, String(m.item.answer)).toUpperCase()}`;
      card(ctx, [
        [m.bin === null ? "TOO SLOW!" : "MISS!", BAD],
        ["", INK],
        [it, m.item.trap ? TRAP : INK],
        ["", INK],
        ...wrap((m.item.why ?? "").toUpperCase(), width).map((l) => [l, INK] as const),
        ["", INK],
        goOn(s, s.lives > 0 ? "GO ON" : "RESULTS"),
      ]);
      return;
    }
    case "over":
      card(ctx, [
        [s.cleared ? "ALL WAVES CLEARED!" : "OUT OF LIVES", s.cleared ? "#7be08a" : BAD],
        ["", INK],
        [`SCORE ${s.score}`, INK],
        [s.newBest ? "NEW BEST!" : `BEST ${s.best}`, s.newBest ? TRAP : DIM],
        ["", INK],
        [`SORTED ${s.right}/${s.seen}`, INK],
        [s.trapsSeen ? `TRAPS ${s.trapsRight}/${s.trapsSeen}` : "", TRAP],
        [`BEST COMBO X${s.bestCombo}`, INK],
        ["", INK],
        goOn(s, "AGAIN"),
      ]);
      return;
    case "fall":
      return;
  }
}

/** The Sort game on deck `deck`, its best kept in `bests` under `id`. */
export function sortGame(id: string, deck: Deck, bests: DrillBests, random: () => number = Math.random): GameDef {
  const keys = (deck.bins ?? []).map((b, n) => (b.key ?? String(n + 1)).toUpperCase()).join(" ");
  return {
    title: deck.title,
    help: `left/right or ${keys}: pick a bin · down or Z: drop · click a bin · Esc: close`,
    make(): Game {
      const s = sortState(deck, bests.get(id), random);
      const done = (end: SortState) => void bests.offer(id, end.score);
      return {
        w: SORT_W,
        h: SORT_H,
        get score() {
          return s.score;
        },
        step: (pad) => stepSort(s, pad, done, random),
        draw: (ctx) => drawSort(ctx, s),
        key: (key, ctrl) => !ctrl && s.phase === "fall" && keySort(s, key),
        pointer: (kind, x) => kind === "down" && pointerSort(s, x, done, random),
        // Left mid-game: the score so far still counts.
        stop: () => void bests.offer(id, s.score),
        cursor: "pointer",
      };
    },
  };
}
