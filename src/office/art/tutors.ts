// The tutors' sprites (tutors plan T1.2): a manifest names its tutor's look by key, and
// this is where the keys are. `fernando` is Fernando's own art (`fernando.ts`), `otto`
// Otto's (`otto.ts`, T2.1); a key
// not here is drawn as the generic tutor: a worker's body (`characters.ts`) in a
// teacher's clothes, a book in one hand and a pointer in the other.
//
// Every tutor stands still and acts out their project's session the same three ways:
// standing about (`idle`), teaching while it works (`teach`), and waving while it needs
// you (`ask`).

import { FERNANDO_ANIMS, FERNANDO_H, FERNANDO_W, fernandoFrame } from "./fernando";
import { OTTO_ANIMS, OTTO_COLOR, OTTO_H, OTTO_W, ottoFrame } from "./otto";
import { ORCHESTRATOR_ANIMS, ORCHESTRATOR_COLOR, ORCHESTRATOR_H, ORCHESTRATOR_W, orchestratorFrame } from "./orchestrator";
import { FRAME_H, FRAME_W, frame, type Anim, type Look } from "./characters";
import { CLOTH, HAIR, PANTS, SHOES, SKIN } from "./palette";
import { bitmap, draw, type Bitmap, type ColorMap, type Part } from "./pixels";

export type TutorAnim = "idle" | "teach" | "ask";

export interface TutorSprite {
  /** The registry's key (the generic tutor's is `GENERIC_TUTOR`). */
  key: string;
  w: number;
  h: number;
  /** Empty rows over the head, which what floats over them overlaps. */
  headroom: number;
  /** Their name tag's colour, and the window's accent. */
  color: string;
  /** Each animation's frame times, ms. */
  ms: Record<TutorAnim, readonly number[]>;
  frame(anim: TutorAnim, index: number): Bitmap;
}

const fernando: TutorSprite = {
  key: "fernando",
  w: FERNANDO_W,
  h: FERNANDO_H,
  headroom: 0,
  // The poncho's orange.
  color: "#d9623b",
  ms: {
    idle: FERNANDO_ANIMS.idle.map((f) => f.ms),
    teach: FERNANDO_ANIMS.teach.map((f) => f.ms),
    ask: FERNANDO_ANIMS.ask.map((f) => f.ms),
  },
  frame: (anim, index) => fernandoFrame(FERNANDO_ANIMS[anim][index % FERNANDO_ANIMS[anim].length].pose),
};

const otto: TutorSprite = {
  key: "otto",
  w: OTTO_W,
  h: OTTO_H,
  headroom: 1,
  color: OTTO_COLOR,
  ms: {
    idle: OTTO_ANIMS.idle.map((f) => f.ms),
    teach: OTTO_ANIMS.teach.map((f) => f.ms),
    ask: OTTO_ANIMS.ask.map((f) => f.ms),
  },
  frame: (anim, index) => ottoFrame(OTTO_ANIMS[anim][index % OTTO_ANIMS[anim].length].pose),
};

/** The orchestrator (autonomous plan AM7.8): drawn as a tutor is, but no manifest's
 *  key names him; he's the office's own. */
export const ORCHESTRATOR_SPRITE: TutorSprite = {
  key: "orchestrator",
  w: ORCHESTRATOR_W,
  h: ORCHESTRATOR_H,
  headroom: 1,
  color: ORCHESTRATOR_COLOR,
  ms: {
    idle: ORCHESTRATOR_ANIMS.idle.map((f) => f.ms),
    teach: ORCHESTRATOR_ANIMS.teach.map((f) => f.ms),
    ask: ORCHESTRATOR_ANIMS.ask.map((f) => f.ms),
  },
  frame: (anim, index) => orchestratorFrame(ORCHESTRATOR_ANIMS[anim][index % ORCHESTRATOR_ANIMS[anim].length].pose),
};

/** His name tag. */
export const ORCHESTRATOR_NAME = "Orchestrator";

// ── The generic tutor ────────────────────────────────────────────────────────

/** A worker's frame, with room round it for the book and the pointer. */
const PAD_X = 3;
const PAD_Y = 2;
export const GENERIC_W = FRAME_W + 2 * PAD_X;
export const GENERIC_H = FRAME_H + PAD_Y;

const LOOK: Look = {
  skin: SKIN.medium,
  hair: HAIR.gray,
  hairStyle: "short",
  top: CLOTH.mustard,
  topStyle: "collar",
  pants: PANTS.brown,
  shoes: SHOES.dark,
  glasses: true,
  beard: true,
};

/** The book's cover (`b`/`B`) and pages (`c`), the pointer's wood (`x`) and chalk tip (`X`). */
const PROPS: ColorMap = { o: "#2b1e2f", b: CLOTH.red.base, B: CLOTH.red.shade, c: "#f4f1ea", x: "#9a5a32", X: "#f4f1ea" };

/** Held against the body in the left hand (yours), the hand showing on its edge. */
const BOOK: Part = { rows: ["oooo", "obbo", "obco", "obco", "oBBo", "oooo"], x: PAD_X - 1, y: PAD_Y + 16 };

/** Pixels in a line, `key` at the last. */
const stick = (points: readonly [number, number][]): Part[] =>
  points.map(([x, y], n) => ({ rows: [n === points.length - 1 ? "X" : "x"], x: x + PAD_X, y: y + PAD_Y }));

/** The pointer hanging from the right hand to the floor; raised from the hand up (the
 *  arm up, `wave`'s first and second frames). */
const POINTER_DOWN = stick([[13, 20], [14, 21], [15, 22], [16, 23], [17, 24]]);
const POINTER_UP = [stick([[15, 4], [16, 3], [17, 2], [18, 1]]), stick([[15, 5], [16, 4], [17, 3], [18, 2]])];

/** A frame: the worker in `anim`'s `index`, and what they hold. */
interface GenericPose {
  anim: Anim;
  index: number;
  /** The pointer up (in `wave`'s frame `index`) or down. */
  up?: boolean;
}

const GENERIC_ANIMS: Record<TutorAnim, { pose: GenericPose; ms: number }[]> = {
  idle: [
    { pose: { anim: "idle", index: 0 }, ms: 2400 },
    { pose: { anim: "idle", index: 1 }, ms: 140 },
    { pose: { anim: "idle", index: 0 }, ms: 1600 },
    { pose: { anim: "idle", index: 1 }, ms: 140 },
  ],
  // Pointing at something, tapping it, then a look at the class.
  teach: [
    { pose: { anim: "wave", index: 0, up: true }, ms: 500 },
    { pose: { anim: "wave", index: 1, up: true }, ms: 180 },
    { pose: { anim: "wave", index: 0, up: true }, ms: 420 },
    { pose: { anim: "wave", index: 1, up: true }, ms: 180 },
    { pose: { anim: "idle", index: 0 }, ms: 900 },
    { pose: { anim: "idle", index: 1 }, ms: 140 },
  ],
  ask: [
    { pose: { anim: "wave", index: 0, up: true }, ms: 320 },
    { pose: { anim: "wave", index: 1, up: true }, ms: 320 },
    { pose: { anim: "wave", index: 0, up: true }, ms: 320 },
    { pose: { anim: "wave", index: 1, up: true }, ms: 320 },
    { pose: { anim: "idle", index: 0 }, ms: 1200 },
    { pose: { anim: "idle", index: 1 }, ms: 140 },
  ],
};

/** `src` onto `out` at (dx, dy), its transparent pixels left out. */
function blit(out: Bitmap, src: Bitmap, dx: number, dy: number): void {
  for (let y = 0; y < src.h; y++) {
    for (let x = 0; x < src.w; x++) {
      const i = (y * src.w + x) * 4;
      if (!src.data[i + 3]) continue;
      out.data.set(src.data.subarray(i, i + 4), ((y + dy) * out.w + x + dx) * 4);
    }
  }
}

export function genericFrame(pose: GenericPose): Bitmap {
  const out = bitmap(GENERIC_W, GENERIC_H);
  blit(out, frame(LOOK, pose.anim, "down", pose.index), PAD_X, PAD_Y);
  draw(out, BOOK, PROPS);
  for (const p of pose.up ? POINTER_UP[pose.index % 2] : POINTER_DOWN) draw(out, p, PROPS);
  return out;
}

/** The generic tutor's key. */
export const GENERIC_TUTOR = "tutor";

const generic: TutorSprite = {
  key: GENERIC_TUTOR,
  w: GENERIC_W,
  h: GENERIC_H,
  // Over a worker's head, as over theirs.
  headroom: PAD_Y - 1,
  color: LOOK.top.base,
  ms: {
    idle: GENERIC_ANIMS.idle.map((f) => f.ms),
    teach: GENERIC_ANIMS.teach.map((f) => f.ms),
    ask: GENERIC_ANIMS.ask.map((f) => f.ms),
  },
  frame: (anim, index) => genericFrame(GENERIC_ANIMS[anim][index % GENERIC_ANIMS[anim].length].pose),
};

const SPRITES: ReadonlyMap<string, TutorSprite> = new Map([fernando, otto, generic].map((s) => [s.key, s]));

/** The sprite a manifest's key names; an unknown key is the generic tutor. */
export const tutorSprite = (key: string): TutorSprite => SPRITES.get(key) ?? generic;

/** For tests: every sprite. */
export const allTutorSprites = (): TutorSprite[] => [...SPRITES.values()];
