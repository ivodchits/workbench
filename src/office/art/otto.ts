// Otto, the C++ teacher (tutors plan T2.1): an older systems engineer, grey hair and a
// short grey beard, round wire glasses, a moss-green cardigan with the sleeves pushed up
// over a dark T-shirt, brown trousers, and a mug of tea. A worker's height, so he reads as
// staff; wider than one for the mug and the small board he draws on. He stands by the
// meeting room's whiteboard.
//
// One template, facing you, and poses stamped over it: a breath, a blink, a sip of tea,
// a glint off his glasses as he pushes them up, his head tilted at the whiteboard, and a
// handheld board: a memory diagram drawn on it while he teaches, a `?` held up when he
// needs you. Keys as the workers' (`o` outline, `e` eye, `m` mouth, `s`/`S` skin, `h`/`H`
// hair, `p`/`P` trousers, `k`/`K` shoes) plus `l` the glasses' wire, `g` their glint, `b`
// beard, `v`/`V` cardigan, `t` T-shirt, `w`/`W` mug, `x` tea, `n` board, `d` marker.

import { bitmap, draw, type Bitmap, type ColorMap } from "./pixels";
import { HAIR, INK, PANTS, SHOES, SKIN } from "./palette";

export const OTTO_W = 24;
export const OTTO_H = 27;
/** A row over his head, for the board held up. */
const HEADROOM = 1;

const COLORS: ColorMap = {
  o: INK.o,
  e: INK.e,
  m: INK.m,
  g: INK.g,
  s: SKIN.light.base,
  S: SKIN.light.shade,
  h: HAIR.gray.base,
  H: HAIR.gray.shade,
  b: "#d8d8e0",
  l: "#c9b37a",
  v: "#6b7d3a",
  V: "#55652c",
  t: "#2e2a33",
  p: PANTS.brown.base,
  P: PANTS.brown.shade,
  k: SHOES.dark,
  K: "#2a1f1b",
  w: "#e9e7e2",
  W: "#bdbab3",
  x: "#8a5a32",
  n: "#eef0e8",
  d: "#3456a8",
};

/** The moss green, his name tag's and his window's colour. */
export const OTTO_COLOR = "#7d9142";

/** `s` (an even width) centred in the frame. */
const mid = (s: string): string => {
  const pad = ".".repeat((OTTO_W - s.length) / 2);
  return pad + s + pad;
};

/** Him, facing you, in body rows (the top of his hair is row 0). */
const BODY = [
  mid("oooooo"), //  0
  mid("ohhhhhho"),
  mid("ohHhhhhHho"),
  mid("ohhsssssshho"),
  mid("oslelsslelso"), //  4 round glasses round the eyes
  mid("ossssSSsssso"),
  mid("osbbbbbbbbso"), //  6 the beard
  mid("obbbsmmsbbbo"),
  mid("obbbbbbbbo"),
  mid("oobbbboo"),
  mid("ovvvvvttvvvvvo"), // 10 the cardigan open over the T-shirt
  mid("ovovvvvttvvvvovo"),
  mid("ovovVvvttvvVvovo"),
  mid("osovvvvttvvvvoso"), // 13 sleeves pushed up
  mid("osoVvvvttvvvVoso"),
  mid("oSoVVVVVVVVVVoSo"), // 15 hands, the hem
  mid(".o.oppppppppo.o."),
  mid("opppPPpppo"),
  mid("oppPooPppo"),
  mid("oppPooPppo"),
  mid("oppPooPppo"),
  mid("opPo..oPpo"),
  mid("opPo..oPpo"),
  mid("okkko..okkko"), // 23 shoes
  mid("okkkko..okkkko"),
  mid("oooooo..oooooo"),
];

const HEAD_TO = 9;
const LEGS_FROM = 16;

const BLINK: Record<number, string> = { 4: mid("oslllsslllso") };
const GLINT: Record<number, string> = { 4: mid("oglelsslelgo") };
const TALK: Record<number, string> = { 7: mid("obbsmmmmsbbo") };
/** The right arm raised to drink: the forearm up from the elbow, no hand at the side. */
const SIP: Record<number, string> = {
  11: mid("ovovvvvttvvvvoso"),
  12: mid("ovovVvvttvvVvoso"),
  13: mid("osovvvvttvvvvo.."),
  14: mid("osoVvvvttvvvVo.."),
  15: mid("oSoVVVVVVVVVVo.."),
};

/** The mug: in his hand at his side, or at his mouth. */
const MUG = ["oooo.", "owxoo", "owWo.o", "owWoo", "oooo."];
const MUG_HELD = { x: 17, y: 13 };
const MUG_SIP = { x: 13, y: 5 };

/** The handheld board, in his other hand: drawn on as he teaches, a `?` when he asks. */
const BOARDS = {
  blank: ["ooooooo", "onnnnno", "onnnnno", "onnnnno", "onnnnno", "ooooooo"],
  box: ["ooooooo", "onddnno", "onddnno", "onnnnno", "onnnnno", "ooooooo"],
  diagram: ["ooooooo", "onddnno", "onddddo", "onnnndo", "onnnddo", "ooooooo"],
  ask: ["ooooooo", "onnddno", "onnnndo", "onnndno", "onnnnno", "onnndno", "ooooooo"],
} as const;
const BOARD_AT = { x: 0, y: 10 };
const BOARD_UP = { x: 0, y: 0 };

export interface OttoPose {
  blink?: boolean;
  talk?: boolean;
  /** The body settles a pixel, as on a breath. */
  breath?: boolean;
  /** A glint off his glasses as he pushes them up. */
  glint?: boolean;
  /** His head tilted, studying the whiteboard. */
  tilt?: boolean;
  /** The mug at his mouth. */
  sip?: boolean;
  /** The board in his hand, and what's on it; `ask` holds it up by his head. */
  board?: keyof typeof BOARDS;
  /** The `?` board a pixel higher, a shake to catch your eye. */
  lift?: boolean;
}

function stamp(cells: string[][], x: number, y: number, rows: readonly string[]): void {
  rows.forEach((line, r) => {
    [...line].forEach((k, c) => {
      if (k !== "." && cells[y + r]?.[x + c] !== undefined) cells[y + r][x + c] = k;
    });
  });
}

/** Otto's frame in `pose`, as rows of keys. */
export function ottoRows(pose: OttoPose = {}): string[] {
  const body = BODY.map((line, n) => (pose.blink && BLINK[n]) || (pose.glint && GLINT[n]) || (pose.talk && TALK[n]) || (pose.sip && SIP[n]) || line);
  const cells = Array.from({ length: OTTO_H }, () => Array.from({ length: OTTO_W }, () => "."));
  const drop = pose.breath ? 1 : 0;
  // Legs, then the body over them (a pixel lower on a breath), then the head.
  stamp(cells, 0, HEADROOM + LEGS_FROM, body.slice(LEGS_FROM));
  stamp(cells, 0, HEADROOM + HEAD_TO + 1 + drop, body.slice(HEAD_TO + 1, LEGS_FROM));
  stamp(cells, pose.tilt ? 1 : 0, HEADROOM + drop + (pose.tilt ? 1 : 0), body.slice(0, HEAD_TO + 1));
  const mug = pose.sip ? MUG_SIP : MUG_HELD;
  stamp(cells, mug.x, HEADROOM + mug.y + drop, MUG);
  if (pose.board) {
    const at = pose.board === "ask" ? BOARD_UP : BOARD_AT;
    stamp(cells, at.x, HEADROOM + at.y + drop - (pose.lift ? 1 : 0), BOARDS[pose.board]);
  }
  return cells.map((line) => line.join(""));
}

export function ottoFrame(pose: OttoPose = {}): Bitmap {
  const out = bitmap(OTTO_W, OTTO_H);
  draw(out, { rows: ottoRows(pose) }, COLORS);
  return out;
}

export type OttoAnim = "idle" | "teach" | "ask";

export const OTTO_ANIMS: Record<OttoAnim, { pose: OttoPose; ms: number }[]> = {
  idle: [
    { pose: {}, ms: 1500 },
    { pose: { breath: true }, ms: 1300 },
    { pose: { blink: true }, ms: 120 },
    { pose: {}, ms: 1100 },
    { pose: { sip: true }, ms: 1400 },
    { pose: {}, ms: 1200 },
    { pose: { breath: true }, ms: 1300 },
    { pose: { glint: true }, ms: 220 },
    { pose: {}, ms: 1400 },
    { pose: { tilt: true }, ms: 2200 },
    { pose: { tilt: true, blink: true }, ms: 120 },
    { pose: { tilt: true }, ms: 900 },
    { pose: {}, ms: 1300 },
    { pose: { breath: true }, ms: 1300 },
  ],
  // Drawing a memory diagram on the board, talking it through.
  teach: [
    { pose: { board: "blank", talk: true }, ms: 260 },
    { pose: { board: "blank" }, ms: 300 },
    { pose: { board: "box", talk: true }, ms: 260 },
    { pose: { board: "box" }, ms: 360 },
    { pose: { board: "diagram", talk: true }, ms: 260 },
    { pose: { board: "diagram" }, ms: 700 },
    { pose: { board: "diagram", talk: true, breath: true }, ms: 260 },
    { pose: { board: "diagram", breath: true }, ms: 600 },
    { pose: { board: "diagram", blink: true }, ms: 120 },
  ],
  ask: [
    { pose: { board: "ask" }, ms: 320 },
    { pose: { board: "ask", lift: true }, ms: 320 },
    { pose: { board: "ask" }, ms: 320 },
    { pose: { board: "ask", lift: true }, ms: 320 },
    { pose: { board: "ask", breath: true }, ms: 1200 },
    { pose: { board: "ask", blink: true }, ms: 120 },
    { pose: { board: "ask" }, ms: 900 },
  ],
};

/** For tests: every pose of every animation. */
export function allOttoPoses(): OttoPose[] {
  return Object.values(OTTO_ANIMS).flatMap((frames) => frames.map((f) => f.pose));
}
