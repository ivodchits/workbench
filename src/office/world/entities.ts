// The office's people (office plans O1.1, O1.2): a worker per roster entry and Duck,
// each with a position, a facing, the animation playing, what floats over them, and for
// workers the walk they're on. Plain data, no drawing: the sim (move.ts) changes it,
// render.ts draws it.

import type { KickerMatch } from "./groups";
import { ANIMS, FRAME_H, FRAME_W, LIE_H, LIE_W, type Anim, type Dir } from "../art/characters";
import { DUCK_ANIMS, DUCK_H, DUCK_W, type DuckAnim, type DuckView } from "../art/duck";
import type { BubbleTone, Overhead, TagGlyph } from "../art/labels";
import type { OfficeMap, Point, Seat } from "../map/build";
import type { TutorSpot } from "../map/office";
import { ORCHESTRATOR_NAME, ORCHESTRATOR_SPRITE, type TutorAnim, type TutorSprite } from "../art/tutors";
import { GUESTS, ROSTER, type Team, type Worker } from "../roster";
import { createBall, createLupa, type Ball, type LupaEntity } from "./lupa";
import { play, type Clip, type Playing } from "./anim";

export interface Bubble {
  text: string;
  tone: BubbleTone;
  /** Flashes between its tone and the plain "needs you" one (office plan O1.4). */
  pulse?: boolean;
}

/** What every entity has. `x`, `y` are the feet (the sprite's bottom centre), and
 *  depth sorts by `y`. */
interface Body {
  x: number;
  y: number;
  /** Where the feet were before the last step; drawing slides from here to `x`, `y`. */
  prev: Point;
  playing: Playing;
  bubble: Bubble | null;
}

export interface WorkerEntity extends Body {
  kind: "worker";
  worker: Worker;
  dir: Dir;
  anim: Anim;
  /** The desk whose chair they're on (no shadow, the chair hides the legs), if any. */
  seat: number | null;
  /** The desk they sit at when they have nowhere else to be. */
  home: number;
  walk: Walk | null;
  /** Out of the office: not drawn, not hit. */
  away: boolean;
  overhead: Overhead | null;
  /** The status glyph on the name tag; none when there's no session. */
  tag: TagGlyph | null;
  /** Their session is on another machine (fleet plan F9.3): its name, for the
   *  small mark over their head. */
  elsewhere?: string | null;
  /** Lying on a table: how far over the feet the sprite is drawn (the spot's `lift`). */
  lift?: number;
}

/** What happens at the end of a walk. */
export type Arrival = { kind: "stand"; face?: Dir } | { kind: "sit"; seat: number } | { kind: "leave" };

export interface Walk {
  /** Feet positions still to reach, in order; the last is the destination. */
  points: Point[];
  then: Arrival;
  /** Steps spent waiting for someone to get out of the way. */
  waited: number;
}

export interface DuckEntity extends Body {
  kind: "duck";
  view: DuckView;
  anim: DuckAnim;
  /** Feet positions still to reach while waddling somewhere (office plan O2.3). */
  walk: Point[] | null;
}

export type Entity = WorkerEntity | DuckEntity;

/** A tutor (tutors plan T1.2): they stand at their spot and act out their project's
 *  session (teaching while it works, waving while it needs you). */
export interface TutorEntity {
  /** Their manifest's id. */
  id: string;
  name: string;
  sprite: TutorSprite;
  /** The spot they stand at (`TUTOR_SPOTS`); `x`, `y` are its feet. */
  spot: string;
  x: number;
  y: number;
  anim: TutorAnim;
  playing: Playing;
  bubble: Bubble | null;
}

/** What a desk's monitor shows; a contractor's desk has a laptop instead. */
export type Screen = "off" | "code" | "alert" | "laptop";

/** A session with no worker free for it, at a desk of its own (office plan O1.3). */
export interface Contractor {
  desk: number;
  tag: TagGlyph | null;
  /** The `!`/`?` when the session needs you (office plan O1.4). */
  bubble: Bubble | null;
}

export interface World {
  workers: WorkerEntity[];
  duck: DuckEntity;
  /** The tutors found, each at their spot. */
  tutors: TutorEntity[];
  /** The orchestrator (autonomous plan AM7.8): drawn, hovered and animated as a tutor,
   *  but always there, at the office's `orchestrator` spot. */
  orchestrator: TutorEntity;
  /** By seat index. */
  screens: Screen[];
  contractors: Contractor[];
  /** When the sim last stepped, ms: drawing slides people between steps from here. */
  stepAt: number;
  /** The lounge TV is on: someone's playing on the console (office plan O2.2). */
  tv: boolean;
  /** The kicker match being played, if any. */
  kicker: KickerMatch | null;
  /** The usage limits, for the coffee-budget whiteboard (office plan O2.4). */
  budget: Budget;
  /** Lupa, the office dog, and her ball (`lupa.ts`). */
  lupa: LupaEntity;
  ball: Ball;
  /** Hearts floating up: from a click on Anya, a pet for Lupa. */
  hearts: Heart[];
}

/** A heart over someone (a worker's id, or `LUPA_ID`), from `at` (sim ms); `dx` its
 *  drift, so a few in a row don't stack. */
export interface Heart {
  over: string;
  at: number;
  dx: number;
}

/** How long a heart floats. */
export const HEART_MS = 1300;
/** Lupa's id for hover and hearts. */
export const LUPA_ID = "lupa";
/** The ball's, for hover. */
export const BALL_ID = "ball";

/** Where Lupa naps when the office opens, and where the ball lies: the lounge. */
const LUPA_START = { x: 472, y: 126 };
const BALL_START = { x: 452, y: 140 };
/** Where guests are when the office opens. */
const GUEST_START = { x: 420, y: 150 };

/** How much of each usage window is used, in percent; null when not known. */
export interface Budget {
  fiveHour: number | null;
  sevenDay: number | null;
}

const clips = new Map<string, Clip>();

export function workerClip(anim: Anim): Clip {
  let clip = clips.get(anim);
  if (!clip) clips.set(anim, (clip = { durations: ANIMS[anim].frames.map((f) => f.ms) }));
  return clip;
}

export function duckClip(anim: DuckAnim): Clip {
  const key = `duck/${anim}`;
  let clip = clips.get(key);
  if (!clip) clips.set(key, (clip = { durations: DUCK_ANIMS[anim].map((f) => f.ms) }));
  return clip;
}

export function tutorClip(sprite: TutorSprite, anim: TutorAnim): Clip {
  const key = `tutor/${sprite.key}/${anim}`;
  let clip = clips.get(key);
  if (!clip) clips.set(key, (clip = { durations: sprite.ms[anim] }));
  return clip;
}

/** Switch a tutor's animation at `ms`; the same one keeps playing undisturbed. */
export function setTutorAnim(t: TutorEntity, anim: TutorAnim, ms: number): void {
  if (t.anim === anim) return;
  t.anim = anim;
  t.playing = play(tutorClip(t.sprite, anim), ms);
}

/** A tutor wanting a spot: their manifest's id and `spot`. */
export interface TutorWanted {
  id: string;
  spot: string;
}

/** Each tutor's spot, by id: the one they name when it's there and not taken by a tutor
 *  before them, else the next free one in `spots`' order. Tutors past the last spot
 *  get none. */
export function assignSpots(spots: readonly TutorSpot[], tutors: readonly TutorWanted[]): Map<string, TutorSpot> {
  const out = new Map<string, TutorSpot>();
  const taken = new Set<string>();
  const take = (t: TutorWanted, s: TutorSpot) => {
    out.set(t.id, s);
    taken.add(s.id);
  };
  // Those whose spot is theirs first, in order; then the rest, each to the next free one.
  const rest: TutorWanted[] = [];
  for (const t of tutors) {
    const named = spots.find((s) => s.id === t.spot);
    if (named && !taken.has(named.id)) take(t, named);
    else rest.push(t);
  }
  for (const t of rest) {
    const free = spots.find((s) => !taken.has(s.id));
    if (free) take(t, free);
  }
  return out;
}

/** Puts `tutors` at their spots (`assignSpots`), keeping what one still there was doing;
 *  true when anyone came, went or moved. */
export function placeTutors(world: World, office: OfficeMap, tutors: readonly (TutorWanted & { name: string; sprite: TutorSprite })[], ms: number): boolean {
  const spots = assignSpots(office.tutorSpots, tutors);
  const before = new Map(world.tutors.map((t) => [t.id, t]));
  const next: TutorEntity[] = [];
  for (const t of tutors) {
    const spot = spots.get(t.id);
    if (!spot) continue;
    const was = before.get(t.id);
    if (was && was.sprite === t.sprite) next.push({ ...was, name: t.name, spot: spot.id, x: spot.x, y: spot.y });
    else next.push({ id: t.id, name: t.name, sprite: t.sprite, spot: spot.id, x: spot.x, y: spot.y, anim: "idle", playing: play(tutorClip(t.sprite, "idle"), ms), bubble: null });
  }
  const key = (ts: readonly TutorEntity[]) => ts.map((t) => `${t.id}@${t.spot}:${t.sprite.key}:${t.name}`).join(",");
  const changed = key(world.tutors) !== key(next);
  world.tutors = next;
  return changed;
}

/** Switch a worker's animation at `ms`; the same one keeps playing undisturbed. */
export function setAnim(w: WorkerEntity, anim: Anim, ms: number): void {
  if (w.anim === anim) return;
  w.anim = anim;
  w.playing = play(workerClip(anim), ms);
}

export function setDuckAnim(d: DuckEntity, anim: DuckAnim, ms: number): void {
  if (d.anim === anim) return;
  d.anim = anim;
  d.playing = play(duckClip(anim), ms);
}

/** Each team fills its own room's desks in roster order; by desk index. */
export function homeDesks(seats: readonly Seat[]): Map<number, Worker> {
  const room: Record<Team, Seat["room"]> = { demiurge: "demiurge", tinywizard: "tinywizard", open: "open" };
  const seated = new Map<number, Worker>();
  for (const team of Object.keys(room) as Team[]) {
    const mine = seats.filter((s) => s.room === room[team]);
    ROSTER.filter((w) => w.team === team).forEach((w, i) => seated.set(mine[i].index, w));
  }
  return seated;
}

/** Where a seated worker's feet are: their sprite's top-left is `seat.sit`. */
export function seatedAt(seat: Seat): { x: number; y: number } {
  return { x: seat.sit.x + FRAME_W / 2, y: seat.sit.y + FRAME_H };
}

/** Everyone at their home desk, typing, back to the camera; Duck behind the boss desk.
 *  Clips start offset by where people sit, so neighbours don't move in step. */
export function createWorld(office: OfficeMap, ms = 0): World {
  const seated = homeDesks(office.seats);
  const workers: WorkerEntity[] = [];
  for (const seat of office.seats) {
    const worker = seated.get(seat.index);
    if (!worker) continue;
    const at = seatedAt(seat);
    workers.push({
      kind: "worker",
      worker,
      ...at,
      prev: at,
      dir: "up",
      anim: "type",
      seat: seat.index,
      walk: null,
      away: false,
      playing: play(workerClip("type"), ms - seat.sit.x * 53),
      home: seat.index,
      overhead: null,
      tag: null,
      bubble: null,
    });
  }
  const duckAt = { x: office.duck.x + DUCK_W / 2, y: office.duck.y + DUCK_H };
  const duck: DuckEntity = {
    kind: "duck",
    ...duckAt,
    prev: duckAt,
    view: "down",
    anim: "idle",
    playing: play(duckClip("idle"), ms),
    bubble: null,
    walk: null,
  };
  // Guests: no desk (`home` is -1), standing about the lounge.
  GUESTS.forEach((worker, i) => {
    const at = { x: GUEST_START.x + i * 16, y: GUEST_START.y };
    workers.push({ kind: "worker", worker, ...at, prev: at, dir: "down", anim: "idle", seat: null, walk: null, away: false, playing: play(workerClip("idle"), ms), home: -1, overhead: null, tag: null, bubble: null });
  });
  const screens = office.seats.map((s): Screen => (seated.has(s.index) ? "code" : "off"));
  return {
    workers,
    duck,
    tutors: [],
    orchestrator: orchestratorEntity(office, ms),
    screens,
    contractors: [],
    stepAt: ms,
    tv: false,
    kicker: null,
    budget: { fiveHour: null, sevenDay: null },
    lupa: createLupa(LUPA_START, ms),
    ball: createBall(BALL_START),
    hearts: [],
  };
}

/** The orchestrator's id, as a tutor's: no manifest's (those are lowercase). */
export const ORCHESTRATOR_ID = "@orchestrator";

function orchestratorEntity(office: OfficeMap, ms: number): TutorEntity {
  const sprite = ORCHESTRATOR_SPRITE;
  const { x, y } = office.orchestrator;
  return { id: ORCHESTRATOR_ID, name: ORCHESTRATOR_NAME, sprite, spot: "orchestrator", x, y, anim: "idle", playing: play(tutorClip(sprite, "idle"), ms), bubble: null };
}

/** The tutors and the orchestrator: everyone standing at a spot. */
export const standing = (world: World): TutorEntity[] => [...world.tutors, world.orchestrator];

/** A tutor's id for hover and the view. */
export const tutorHoverId = (id: string): string => `tutor:${id}`;

/** The tutor's manifest id in a hover id from `tutorHoverId`, or null. */
export const tutorOfHover = (hover: string | null | undefined): string | null => (hover?.startsWith("tutor:") ? hover.slice("tutor:".length) : null);

/** The frontmost tutor whose sprite covers (x, y). */
export function tutorAt(world: World, x: number, y: number): TutorEntity | undefined {
  let hit: TutorEntity | undefined;
  for (const t of standing(world)) {
    const { w, h } = t.sprite;
    if (x >= t.x - w / 2 && x < t.x + w / 2 && y >= t.y - h && y < t.y && (!hit || t.y >= hit.y)) hit = t;
  }
  return hit;
}

/** Whether (x, y) is on Duck. */
export function onDuck(world: World, x: number, y: number): boolean {
  const d = world.duck;
  return x >= d.x - DUCK_W / 2 && x < d.x + DUCK_W / 2 && y >= d.y - DUCK_H && y < d.y;
}

/** The frontmost worker whose sprite covers (x, y). */
export function workerAt(world: World, x: number, y: number): WorkerEntity | undefined {
  let hit: WorkerEntity | undefined;
  for (const w of world.workers) {
    if (w.away) continue;
    const lying = w.anim === "lie";
    const [bw, bh, lift] = lying ? [LIE_W, LIE_H, w.lift ?? 0] : [FRAME_W, FRAME_H, 0];
    const inside = x >= w.x - bw / 2 && x < w.x + bw / 2 && y >= w.y - lift - bh && y < w.y - lift;
    if (inside && (!hit || w.y >= hit.y)) hit = w;
  }
  return hit;
}
