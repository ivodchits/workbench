// The orchestrator (autonomous plan AM7.8): the run's stage manager, standing in the
// meeting room at all times. Short black hair, a headset with its mic by his mouth, a
// navy waistcoat over a pale blue shirt with the sleeves rolled, charcoal trousers, and
// a clipboard. A worker's height, as Otto is; wider than one for the clipboard.
//
// One template, facing you, and poses stamped over it: a breath, a blink, a glance
// either way, a word into the headset, and the clipboard: down at his side while
// nothing runs, up and ticked off while a run works, held up by his head with a `?`
// when a run needs you. Keys as the workers' (`o` outline, `e` eye, `m` mouth, `s`/`S`
// skin, `h`/`H` hair, `p`/`P` trousers, `k` shoes) plus `a` the headset, `v`/`V` the
// waistcoat, `c`/`C` the shirt, `b` the clipboard's board, `n` its paper, `x` its clip,
// `d` the pen's marks.

import { bitmap, draw, type Bitmap, type ColorMap } from "./pixels";
import { CLOTH, HAIR, INK, PANTS, SHOES, SKIN } from "./palette";

export const ORCHESTRATOR_W = 24;
export const ORCHESTRATOR_H = 27;
/** A row over his head, for the clipboard held up. */
const HEADROOM = 1;

const COLORS: ColorMap = {
  o: INK.o,
  e: INK.e,
  m: INK.m,
  s: SKIN.tan.base,
  S: SKIN.tan.shade,
  h: HAIR.brown.shade,
  H: HAIR.brown.base,
  a: "#8a90a6",
  v: CLOTH.navy.base,
  V: CLOTH.navy.shade,
  c: "#b9d3ec",
  C: "#93b2d1",
  p: PANTS.charcoal.base,
  P: PANTS.charcoal.shade,
  k: SHOES.black,
  b: "#9a6a3e",
  n: "#f4f1ea",
  x: "#c9ccd6",
  d: "#2f8f86",
};

/** The teal of the pen, his name tag's and his window's colour. */
export const ORCHESTRATOR_COLOR = "#3aa597";

/** `s` (an even width) centred in the frame. */
const mid = (s: string): string => {
  const pad = ".".repeat((ORCHESTRATOR_W - s.length) / 2);
  return pad + s + pad;
};

/** Him, facing you, in body rows (the top of his hair is row 0). */
const BODY = [
  mid("oooooo"), //  0
  mid("oaaaaaao"), //  1 the headset's band over his hair
  mid("ohHhhhhHho"),
  mid("ohHsssssshho"),
  mid("aossessssessoa"), //  4 the ear cups
  mid("aossssssssssoa"),
  mid("oassssSsssso"), //  6 the mic's arm
  mid("osaasmmsssso"), //  7 the mic by his mouth
  mid("oossssssoo"),
  mid("ooSSoo"),
  mid("ovvvvvccvvvvvo"), // 10 the waistcoat over the shirt
  mid("ocovvvvccvvvvoco"),
  mid("ocovVvvccvvVvoco"),
  mid("osovvvvccvvvvoso"), // 13 sleeves rolled
  mid("osoVvvvccvvvVoso"),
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

const BLINK: Record<number, string> = { 4: mid("aossossssossoa") };
const LOOK_LEFT: Record<number, string> = { 4: mid("aosessssesssoa") };
const LOOK_RIGHT: Record<number, string> = { 4: mid("aosssessssesoa") };
const TALK: Record<number, string> = { 7: mid("osaasoosssso") };

/** The clipboard: blank, two lines ticked, four, and the `?` held up. */
const BOARDS = {
  blank: ["oooxxooo", "obnnnnbo", "obnnnnbo", "obnnnnbo", "obnnnnbo", "obbbbbbo", "oooooooo"],
  some: ["oooxxooo", "obdnnnbo", "obnnnnbo", "obdnnnbo", "obnnnnbo", "obbbbbbo", "oooooooo"],
  more: ["oooxxooo", "obdnnnbo", "obdnnnbo", "obdnnnbo", "obdnnnbo", "obbbbbbo", "oooooooo"],
  ask: ["oooxxooo", "obnddnbo", "obnnndbo", "obnndnbo", "obnnnnbo", "obnndnbo", "obbbbbbo", "oooooooo"],
} as const;
/** Down at his side; up in front of his chest; held up by his head. */
const BOARD_DOWN = { x: 0, y: 13 };
const BOARD_UP = { x: 1, y: 9 };
const BOARD_HIGH = { x: 0, y: 0 };

export interface OrchestratorPose {
  blink?: boolean;
  talk?: boolean;
  /** The body settles a pixel, as on a breath. */
  breath?: boolean;
  /** A glance to his left or right. */
  look?: "left" | "right";
  /** The clipboard: at his side, unless it's up with ticks on it, or held up. */
  board?: "blank" | "some" | "more" | "ask";
  /** The `?` a pixel higher, a shake to catch your eye. */
  lift?: boolean;
}

function stamp(cells: string[][], x: number, y: number, rows: readonly string[]): void {
  rows.forEach((line, r) => {
    [...line].forEach((k, c) => {
      if (k !== "." && cells[y + r]?.[x + c] !== undefined) cells[y + r][x + c] = k;
    });
  });
}

/** His frame in `pose`, as rows of keys. */
export function orchestratorRows(pose: OrchestratorPose = {}): string[] {
  const body = BODY.map(
    (line, n) =>
      (pose.blink && BLINK[n]) ||
      (pose.look === "left" && LOOK_LEFT[n]) ||
      (pose.look === "right" && LOOK_RIGHT[n]) ||
      (pose.talk && TALK[n]) ||
      line,
  );
  const cells = Array.from({ length: ORCHESTRATOR_H }, () => Array.from({ length: ORCHESTRATOR_W }, () => "."));
  const drop = pose.breath ? 1 : 0;
  // Legs, then the body over them (a pixel lower on a breath), then the head.
  stamp(cells, 0, HEADROOM + LEGS_FROM, body.slice(LEGS_FROM));
  stamp(cells, 0, HEADROOM + HEAD_TO + 1 + drop, body.slice(HEAD_TO + 1, LEGS_FROM));
  stamp(cells, 0, HEADROOM + drop, body.slice(0, HEAD_TO + 1));
  const board = pose.board ?? "blank";
  const at = board === "ask" ? BOARD_HIGH : pose.board ? BOARD_UP : BOARD_DOWN;
  stamp(cells, at.x, HEADROOM + at.y + drop - (pose.lift ? 1 : 0), BOARDS[board]);
  return cells.map((line) => line.join(""));
}

export function orchestratorFrame(pose: OrchestratorPose = {}): Bitmap {
  const out = bitmap(ORCHESTRATOR_W, ORCHESTRATOR_H);
  draw(out, { rows: orchestratorRows(pose) }, COLORS);
  return out;
}

export type OrchestratorAnim = "idle" | "teach" | "ask";

/** As a tutor's: `idle` standing about, `teach` directing a run, `ask` a run needs you. */
export const ORCHESTRATOR_ANIMS: Record<OrchestratorAnim, { pose: OrchestratorPose; ms: number }[]> = {
  idle: [
    { pose: {}, ms: 1600 },
    { pose: { breath: true }, ms: 1300 },
    { pose: { blink: true }, ms: 120 },
    { pose: {}, ms: 1200 },
    { pose: { look: "left" }, ms: 900 },
    { pose: {}, ms: 700 },
    { pose: { look: "right" }, ms: 900 },
    { pose: { breath: true }, ms: 1300 },
    { pose: {}, ms: 1400 },
    { pose: { blink: true }, ms: 120 },
  ],
  // The clipboard up, a word into the headset, a line ticked off, a look round.
  teach: [
    { pose: { board: "blank", talk: true }, ms: 260 },
    { pose: { board: "blank" }, ms: 320 },
    { pose: { board: "some", talk: true }, ms: 260 },
    { pose: { board: "some" }, ms: 500 },
    { pose: { board: "some", look: "left" }, ms: 700 },
    { pose: { board: "more", talk: true }, ms: 260 },
    { pose: { board: "more" }, ms: 500 },
    { pose: { board: "more", breath: true }, ms: 700 },
    { pose: { board: "more", look: "right" }, ms: 700 },
    { pose: { board: "more", blink: true }, ms: 120 },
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
export function allOrchestratorPoses(): OrchestratorPose[] {
  return Object.values(ORCHESTRATOR_ANIMS).flatMap((frames) => frames.map((f) => f.pose));
}
