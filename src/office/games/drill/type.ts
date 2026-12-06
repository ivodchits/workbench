// Type (tutors plan T3.2), the shape of spanish-lessons' raid_orders.py, played from any
// type deck (deck.ts) on the office's game overlay (O5.1). A prompt shows with a clock
// draining under it; type the answer and press Enter before it runs out. Answers are
// compared leniently (`../../lenient.ts`, as T1.5's card review): case, accents,
// punctuation and a leading article don't matter, and an item's answer may be a list,
// or list alternatives itself (`hablo / yo hablo`). Exact scores 10, a trap 30, times the
// combo, which grows while you answer quickly; close (a slip or two) is shown as close
// with the right answer and scores half, the combo starting again. Wrong, or out of
// time, costs a life and stops the game on the right answer and the deck's `why` till
// you go on. Waves give less time each; clear them all, or lose every life, and the
// results show with the deck's best.

import { FONT_H, textBitmap, textWidth } from "../../art/font";
import { wrap } from "../../art/labels";
import { cached } from "../../canvas";
import { compare, type Match } from "../../lenient";
import type { Game, GameDef } from "../game";
import type { Pad } from "../pad";
import type { DrillBests } from "./best";
import { DEFAULT_LIVES, dealWaves, type Deck, type DeckItem } from "./deck";

export const TYPE_W = 192;
export const TYPE_H = 144;
/** Steps the clock gives an item in the first wave, less each wave after, never under
 *  the last. */
const CLOCK_FIRST = 720;
const CLOCK_LESS = 90;
const CLOCK_LEAST = 360;
/** Answered within this share of the clock keeps the combo growing. */
const QUICK = 0.5;
const COMBO_MAX = 8;
export const POINTS = 10;
export const TRAP_POINTS = 30;
/** The most typed. */
export const TYPED_MAX = 40;
const BANNER_STEPS = 75;
/** Steps the last answer's line stays under the box. */
const FLASH_STEPS = 150;
/** Steps a card stays before a press goes on, so a held key doesn't skip it. */
const SETTLE = 30;

export type TypePhase = "intro" | "wave" | "ask" | "miss" | "over";

export interface TypeState {
  deck: Deck;
  phase: TypePhase;
  /** Steps in this phase. */
  t: number;
  waves: DeckItem[][];
  wave: number;
  index: number;
  item: DeckItem | null;
  /** What's typed so far. */
  typed: string;
  /** Steps the item has been asked. */
  age: number;
  lives: number;
  score: number;
  combo: number;
  bestCombo: number;
  seen: number;
  right: number;
  close: number;
  trapsSeen: number;
  trapsRight: number;
  /** The last miss: what was typed (empty when time ran out). */
  missed: { item: DeckItem; typed: string } | null;
  /** The last answer's line under the box. */
  flash: { text: string; color: string; t: number } | null;
  best: number;
  newBest: boolean;
  cleared: boolean;
  held: { a: boolean; start: boolean };
}

export function typeState(deck: Deck, best = 0, random: () => number = Math.random): TypeState {
  return {
    deck,
    phase: "intro",
    t: 0,
    waves: dealWaves(deck, random),
    wave: 0,
    index: 0,
    item: null,
    typed: "",
    age: 0,
    lives: deck.lives ?? DEFAULT_LIVES,
    score: 0,
    combo: 1,
    bestCombo: 1,
    seen: 0,
    right: 0,
    close: 0,
    trapsSeen: 0,
    trapsRight: 0,
    missed: null,
    flash: null,
    best,
    newBest: false,
    cleared: false,
    held: { a: true, start: true },
  };
}

/** Steps the clock gives in wave `wave` (from 0). */
export const clockSteps = (wave: number): number => Math.max(CLOCK_LEAST, CLOCK_FIRST - CLOCK_LESS * wave);

/** The answers an item takes, as one line: its list's, each of which may list its own. */
export const answerText = (item: DeckItem): string => (typeof item.answer === "string" ? item.answer : item.answer.join(" / "));

/** How `typed` compares with the item's answers: the best match of any. */
export function judge(typed: string, item: DeckItem): Match {
  const answers = typeof item.answer === "string" ? [item.answer] : item.answer;
  let best: Match = "different";
  for (const a of answers) {
    const m = compare(typed, a);
    if (m === "exact") return m;
    if (m === "close") best = m;
  }
  return best;
}

/** The answer to show: the item's first (its own first alternative). */
const shownAnswer = (item: DeckItem) => (typeof item.answer === "string" ? item.answer : item.answer[0]).split(/[/;]/)[0].trim();

function enter(s: TypeState, phase: TypePhase): void {
  s.phase = phase;
  s.t = 0;
}

function ask(s: TypeState): void {
  s.item = s.waves[s.wave][s.index];
  s.typed = "";
  s.age = 0;
  enter(s, "ask");
}

function next(s: TypeState, done: (s: TypeState) => void): void {
  if (s.lives <= 0) return finish(s, false, done);
  s.index++;
  if (s.index < s.waves[s.wave].length) return ask(s);
  s.wave++;
  s.index = 0;
  s.item = null;
  if (s.wave >= s.waves.length) return finish(s, true, done);
  enter(s, "wave");
}

function finish(s: TypeState, cleared: boolean, done: (s: TypeState) => void): void {
  s.cleared = cleared;
  s.item = null;
  s.typed = "";
  s.newBest = s.score > s.best;
  enter(s, "over");
  done(s);
}

function again(s: TypeState, random: () => number): void {
  const best = Math.max(s.best, s.score);
  Object.assign(s, typeState(s.deck, best, random), { held: s.held });
  enter(s, "wave");
}

/** The answer typed is in (or the clock ran out, with whatever was typed). */
function answer(s: TypeState, timedOut: boolean, done: (s: TypeState) => void): void {
  const item = s.item!;
  const typed = s.typed.trim();
  const match: Match = timedOut ? "different" : judge(typed, item);
  s.seen++;
  if (item.trap) s.trapsSeen++;
  if (match === "exact") {
    s.right++;
    if (item.trap) s.trapsRight++;
    const quick = s.age < clockSteps(s.wave) * QUICK;
    s.combo = quick ? Math.min(COMBO_MAX, s.combo + 1) : 1;
    s.bestCombo = Math.max(s.bestCombo, s.combo);
    const gained = (item.trap ? TRAP_POINTS : POINTS) * s.combo;
    s.score += gained;
    s.flash = { text: `RIGHT! +${gained}${item.trap ? " TRAP!" : ""}`, color: item.trap ? TRAP : GOOD, t: 0 };
    return next(s, done);
  }
  if (match === "close") {
    s.close++;
    s.combo = 1;
    const gained = Math.floor((item.trap ? TRAP_POINTS : POINTS) / 2);
    s.score += gained;
    s.flash = { text: `CLOSE: ${shownAnswer(item).toUpperCase()} +${gained}`, color: TRAP, t: 0 };
    return next(s, done);
  }
  s.lives--;
  s.combo = 1;
  s.missed = { item, typed: timedOut ? "" : typed };
  s.flash = null;
  enter(s, "miss");
}

function onward(s: TypeState, done: (s: TypeState) => void, random: () => number): void {
  if (s.phase === "intro") enter(s, "wave");
  else if (s.phase === "miss" && s.t >= SETTLE) {
    s.missed = null;
    next(s, done);
  } else if (s.phase === "over" && s.t >= SETTLE) again(s, random);
}

/** A key typed (`KeyboardEvent.key`) while an item is asked: a letter goes in the box,
 *  Backspace takes one out, Enter answers. True when taken. */
export function keyType(s: TypeState, key: string, done: (s: TypeState) => void = () => {}): boolean {
  if (s.phase !== "ask") return false;
  if (key === "Enter") {
    if (s.typed.trim()) answer(s, false, done);
    return true;
  }
  if (key === "Backspace") {
    s.typed = [...s.typed].slice(0, -1).join("");
    return true;
  }
  // One character: a letter, a digit, a space, a mark; not a named key (Tab, Shift…).
  if ([...key].length !== 1 || /\p{C}/u.test(key)) return false;
  if ([...s.typed].length < TYPED_MAX && !(key === " " && !s.typed)) s.typed += key;
  return true;
}

/** The pointer pressed: on a card it goes on. */
export function pointerType(s: TypeState, done: (s: TypeState) => void = () => {}, random: () => number = Math.random): void {
  if (s.phase !== "ask") onward(s, done, random);
}

/** One step: `done` hears the game end (to keep its best). */
export function stepType(s: TypeState, pad: Pad, done: (s: TypeState) => void = () => {}, random: () => number = Math.random): void {
  const press = { a: pad.a && !s.held.a, start: pad.start && !s.held.start };
  s.held = { a: pad.a, start: pad.start };
  s.t++;
  if (s.flash && ++s.flash.t >= FLASH_STEPS) s.flash = null;
  switch (s.phase) {
    case "intro":
    case "miss":
    case "over":
      if (press.a || press.start) onward(s, done, random);
      return;
    case "wave":
      if (s.t >= BANNER_STEPS) ask(s);
      return;
    case "ask":
      if (++s.age >= clockSteps(s.wave)) answer(s, true, done);
      return;
  }
}

// Drawing.

const INK = "#ebe6f3";
const DIM = "#6b6380";
const BACKDROP = "#15131b";
const LINE = "#342e42";
const TRAP = "#ffcf3f";
const GOOD = "#7be08a";
const BAD = "#ff6b6b";
const FIELD = { x: 4, y: 20, w: TYPE_W - 8, h: TYPE_H - 24 };
const PROMPT_Y = 40;
const CLOCK_Y = 66;
const BOX_Y = 76;
const BOX_H = FONT_H + 8;
const text = (s: string, color: string) => cached(`drill-text/${color}/${s}`, () => textBitmap(s, color));

function centred(ctx: CanvasRenderingContext2D, s: string, cx: number, y: number, color: string, scale = 1): void {
  const b = text(s, color);
  // Doubled, the pixels stay sharp.
  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(b, Math.round(cx - (textWidth(s) * scale) / 2), y, b.width * scale, b.height * scale);
}

function drawHead(ctx: CanvasRenderingContext2D, s: TypeState): void {
  ctx.drawImage(text(s.deck.title.toUpperCase(), INK), 4, 3);
  if (s.waves.length) {
    const wave = `WAVE ${Math.min(s.wave + 1, s.waves.length)}/${s.waves.length}`;
    ctx.drawImage(text(wave, DIM), TYPE_W - 4 - textWidth(wave), 3);
  }
  ctx.drawImage(text(`SCORE ${s.score}`, INK), 4, 11);
  if (s.combo > 1) ctx.drawImage(text(`X${s.combo}`, TRAP), 6 + textWidth(`SCORE ${s.score}`) + 4, 11);
  const lives = s.deck.lives ?? DEFAULT_LIVES;
  for (let n = 0; n < lives; n++) {
    ctx.fillStyle = n < s.lives ? BAD : LINE;
    ctx.fillRect(TYPE_W - 4 - (lives - n) * 6 + 1, 11, 4, 4);
  }
}

/** The prompt, twice the size when it fits, else wrapped. */
function drawPrompt(ctx: CanvasRenderingContext2D, item: DeckItem): void {
  const p = item.prompt.toUpperCase();
  if (textWidth(p) * 2 <= FIELD.w - 8) return centred(ctx, p, TYPE_W / 2, PROMPT_Y, item.trap ? TRAP : INK, 2);
  const lines = wrap(p, FIELD.w - 8).slice(0, 3);
  lines.forEach((l, n) => centred(ctx, l, TYPE_W / 2, PROMPT_Y - 4 + n * (FONT_H + 3), item.trap ? TRAP : INK));
}

function drawAsk(ctx: CanvasRenderingContext2D, s: TypeState): void {
  const item = s.item;
  if (!item) return;
  drawPrompt(ctx, item);
  // The clock: a bar that drains, red near the end.
  const left = 1 - s.age / clockSteps(s.wave);
  const w = FIELD.w - 24;
  ctx.fillStyle = LINE;
  ctx.fillRect(16, CLOCK_Y, w, 3);
  ctx.fillStyle = left < 0.25 ? BAD : left < 0.5 ? TRAP : GOOD;
  ctx.fillRect(16, CLOCK_Y, Math.max(0, Math.round(w * left)), 3);
  // The box, what's typed, and a blinking caret.
  ctx.fillStyle = "#1f1c28";
  ctx.fillRect(12, BOX_Y, TYPE_W - 24, BOX_H);
  ctx.strokeStyle = INK;
  ctx.strokeRect(12.5, BOX_Y + 0.5, TYPE_W - 25, BOX_H - 1);
  let shown = s.typed.toUpperCase();
  while (shown && textWidth(shown) > TYPE_W - 36) shown = shown.slice(1);
  const tw = shown ? textWidth(shown) : 0;
  const x = Math.round(TYPE_W / 2 - tw / 2);
  if (shown) ctx.drawImage(text(shown, INK), x, BOX_Y + 4);
  if (Math.floor(s.t / 30) % 2 === 0) {
    ctx.fillStyle = INK;
    ctx.fillRect(x + tw + (shown ? 2 : 0), BOX_Y + 3, 1, FONT_H + 2);
  }
  if (!s.typed) centred(ctx, "TYPE THE ANSWER, THEN ENTER", TYPE_W / 2, BOX_Y + BOX_H + 6, DIM);
}

function card(ctx: CanvasRenderingContext2D, lines: readonly (readonly [string, string])[], y = 30): void {
  ctx.fillStyle = "rgba(16, 14, 24, 0.92)";
  ctx.fillRect(FIELD.x, FIELD.y, FIELD.w, FIELD.h);
  lines.forEach(([s, color], n) => s && centred(ctx, s, TYPE_W / 2, y + n * (FONT_H + 3), color));
}

const goOn = (s: TypeState, what: string): readonly [string, string] => [s.t >= SETTLE ? `ENTER OR CLICK: ${what}` : "", DIM];

export function drawType(ctx: CanvasRenderingContext2D, s: TypeState): void {
  ctx.fillStyle = BACKDROP;
  ctx.fillRect(0, 0, TYPE_W, TYPE_H);
  drawHead(ctx, s);
  ctx.strokeStyle = LINE;
  ctx.strokeRect(FIELD.x - 0.5, FIELD.y - 0.5, FIELD.w + 1, FIELD.h + 1);
  if (s.phase === "ask") drawAsk(ctx, s);
  if (s.flash) centred(ctx, s.flash.text, TYPE_W / 2, FIELD.y + FIELD.h - 12, s.flash.color);
  const width = FIELD.w - 12;
  switch (s.phase) {
    case "intro":
      card(ctx, [
        [s.deck.title.toUpperCase(), INK],
        ["", INK],
        ...wrap((s.deck.about ?? "Type each answer before the clock runs out.").toUpperCase(), width).map((l) => [l, INK] as const),
        ["", INK],
        ["ACCENTS AND CAPITALS DON'T COUNT.", DIM],
        ["TRAPS SCORE TRIPLE.", TRAP],
        [`${s.deck.lives ?? DEFAULT_LIVES} MISSES AND IT'S OVER.`, DIM],
        [s.best ? `BEST ${s.best}` : "", DIM],
        ["", INK],
        ["ENTER OR CLICK: START", INK],
      ]);
      return;
    case "wave":
      card(ctx, [[`WAVE ${s.wave + 1} OF ${s.waves.length}`, INK]], 62);
      return;
    case "miss": {
      const m = s.missed!;
      card(ctx, [
        [m.typed ? "WRONG!" : "TOO SLOW!", BAD],
        ["", INK],
        [m.item.prompt.toUpperCase(), m.item.trap ? TRAP : INK],
        ...wrap(answerText(m.item).toUpperCase(), width).map((l) => [l, GOOD] as const),
        [m.typed ? `NOT ${m.typed.toUpperCase()}` : "", DIM],
        ["", INK],
        ...wrap((m.item.why ?? "").toUpperCase(), width).map((l) => [l, INK] as const),
        ["", INK],
        goOn(s, s.lives > 0 ? "GO ON" : "RESULTS"),
      ]);
      return;
    }
    case "over":
      card(ctx, [
        [s.cleared ? "ALL WAVES CLEARED!" : "OUT OF LIVES", s.cleared ? GOOD : BAD],
        ["", INK],
        [`SCORE ${s.score}`, INK],
        [s.newBest ? "NEW BEST!" : `BEST ${s.best}`, s.newBest ? TRAP : DIM],
        ["", INK],
        [`RIGHT ${s.right}/${s.seen}`, INK],
        [s.close ? `CLOSE ${s.close}` : "", TRAP],
        [s.trapsSeen ? `TRAPS ${s.trapsRight}/${s.trapsSeen}` : "", TRAP],
        [`BEST COMBO X${s.bestCombo}`, INK],
        ["", INK],
        goOn(s, "AGAIN"),
      ]);
      return;
    case "ask":
      return;
  }
}

/** The Type game on deck `deck`, its best kept in `bests` under `id`. */
export function typeGame(id: string, deck: Deck, bests: DrillBests, random: () => number = Math.random): GameDef {
  return {
    title: deck.title,
    help: "type the answer · Enter: answer · Backspace: take back · Esc: close",
    make(): Game {
      const s = typeState(deck, bests.get(id), random);
      const done = (end: TypeState) => void bests.offer(id, end.score);
      return {
        w: TYPE_W,
        h: TYPE_H,
        get score() {
          return s.score;
        },
        step: (pad) => stepType(s, pad, done, random),
        draw: (ctx) => drawType(ctx, s),
        key: (key, ctrl) => !ctrl && keyType(s, key, done),
        pointer: (kind) => kind === "down" && pointerType(s, done, random),
        stop: () => void bests.offer(id, s.score),
      };
    },
  };
}
