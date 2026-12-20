// The office page's office (office plans O1.3, O1.4): workers driven by Workbench's
// sessions. Snapshots seat sessions (world/sessions.ts) and every sim step has people
// do what their session is doing (world/behave.ts); the settings that make seating
// sticky — the room each project sits in, the worker each instance had — load from
// Workbench before the first seating and are saved back when they change. The debug
// click from O1.2 still works: a moved worker goes back to work a moment after
// getting there. Each snapshot also adds to the activity log and to today's count of
// sessions that worked (O1.6), which is saved with the settings so a reload keeps it.
// Sessions started from the office (O3.2) are held at their desk with their worker
// (world/hire.ts) till they show up. The tutors (tutors plan T1.2) come with the
// snapshot: each stands at their spot, and their project's sessions sit with them, not
// at a desk.

import type { RemoteInstance, RemoteRun, RemoteSnapshot } from "../remote/protocol";
import { orchestratorMood } from "./orchestrator";
import type { RemoteTutor } from "../remote/tutor";
import { tutorSprite } from "./art/tutors";
import { buildOffice } from "./map/build";
import type { Link } from "./net";
import { addToLog, addTutorLine, logEvents, type LogEntry } from "./log";
import { ROSTER, TEAM_NAMES, type Team } from "./roster";
import { debugClick, deskAt } from "./world/debug";
import { BALL_ID, HEART_MS, LUPA_ID, ORCHESTRATOR_ID, createWorld, onDuck, placeTutors, setTutorAnim, tutorAt, tutorHoverId, tutorOfHover, workerAt as hit } from "./world/entities";
import { grabBall, holdBall, lupaDoing, onBall, onLupa, petLupa, stepBall, stepLupa, throwBall } from "./world/lupa";
import { SIM_STEP } from "./loop";
import { ANYA_ID, isGuest } from "./roster";
import type { TurnState } from "../assistant/protocol";
import { stepWalkers } from "./world/move";
import { OFFICE_H, OFFICE_W, createRenderer, type AskBubble, type View } from "./world/render";
import { budgetOf, officeTime } from "./world/ambience";
import { CHAT_PLACES, type ChatSpot, type ChatterRequest } from "../remote/chatter";
import { sceneRequest } from "./chatter";
import type { SceneWriter } from "./world/groups";
import { behave } from "./world/behave";
import { createStaff, seatSessions, whoIs, type Staff } from "./world/sessions";
import { deskFree, isFree, workerFor } from "./world/hire";
import { gamePropAt, type GameProp } from "./games/props";
import { callStandup, standupTable, type Reported } from "./world/standup";
import type { StandupResult } from "../remote/standup";
import type { Who } from "./describe";

export { BALL_ID, LUPA_ID, OFFICE_H, OFFICE_W, ORCHESTRATOR_ID, tutorOfHover };

/** How long to gather changes to the sticky map before saving it. */
const SAVE_AFTER = 1000;

const office = buildOffice();
const world = createWorld(office);
const renderer = createRenderer(office);
let staff: Staff = createStaff();
const EMPTY: RemoteSnapshot = { updatedAt: 0, usageLimits: null, instances: [], projects: [], duck: { state: "idle", autopilots: [] }, created: [] };

/** Nobody's sessions known yet: everyone stands about, and the first snapshot puts
 *  each worker straight at their desk. */
function standAbout(): void {
  seatSessions(office, world, staff, EMPTY, performance.now());
  staff.started = false;
}
standAbout();

let link: Link | null = null;
let latest: RemoteSnapshot | null = null;
let loaded = false;
let saveTimer: ReturnType<typeof setTimeout> | undefined;
let onChange = () => {};

/** The sessions that worked on `day` (local, `YYYY-MM-DD`), by instance id. */
let today = { day: "", ids: [] as string[] };
let log: LogEntry[] = [];
/** The snapshot the log last compared against. */
let logged: RemoteSnapshot | null = null;

function save(): void {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => void link?.savePrefs({ rooms: staff.rooms, sticky: staff.sticky, today }), SAVE_AFTER);
}

const dayOf = (ms: number) => {
  const d = new Date(ms);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};

/** Counts `snapshot`'s working sessions into today's; true when that changed. */
function countToday(snapshot: RemoteSnapshot): boolean {
  const day = dayOf(Date.now());
  if (today.day !== day) today = { day, ids: [] };
  const fresh = snapshot.instances.filter((i) => i.live && i.phase === "working" && !today.ids.includes(i.id));
  today.ids.push(...fresh.map((i) => i.id));
  return fresh.length > 0;
}

/** The tutors, by their project's id: its sessions are theirs, not a desk's. */
let tutorProjects = new Map<string, RemoteTutor>();
/** The tutors as last placed, to see when they change. */
let tutorsKey = "";

/** Who has `instanceId` as seated now: a worker's name, "A contractor", or "Someone";
 *  a tutor for their project's session. */
function nameIn(seating: Staff["seating"], instanceId: string): string | null {
  const projectId = latest?.instances.find((i) => i.id === instanceId)?.projectId;
  const tutor = projectId ? tutorProjects.get(projectId) : undefined;
  if (tutor) return tutor.manifest.name;
  const s = seating.get(instanceId);
  if (!s) return null;
  return s.worker ? (ROSTER.find((w) => w.id === s.worker)?.name ?? s.worker) : "A contractor";
}

/** Which phase of a tutor's session they show first: one that needs you, then one at
 *  work. */
const FIRST: Record<string, number> = { needs_you: 0, working: 1 };

/** The tutor `tutorId`, as the latest snapshot has them. */
export const tutorById = (tutorId: string): RemoteTutor | null => [...tutorProjects.values()].find((t) => t.manifest.id === tutorId) ?? null;

/** Whether `projectId` is a tutor's: its sessions start by the tutor, not at a desk. */
export const isTutorProject = (projectId: string): boolean => tutorProjects.has(projectId);

/** Tutor `tutorId`'s session going now, if any: the live one that most wants attention. */
export function tutorSession(tutorId: string): RemoteInstance | null {
  const projectId = tutorById(tutorId)?.projectId;
  const mine = (latest?.instances ?? []).filter((i) => i.projectId === projectId && i.live);
  return mine.sort((a, b) => (FIRST[a.phase ?? ""] ?? 2) - (FIRST[b.phase ?? ""] ?? 2))[0] ?? null;
}

/** Each tutor acts out their session: teaching while it works, waving with a `?` while
 *  it needs you, standing about otherwise. */
function actOut(ms: number): void {
  for (const t of world.tutors) {
    const phase = tutorSession(t.id)?.phase;
    const anim = phase === "needs_you" ? "ask" : phase === "working" ? "teach" : "idle";
    const bubble = phase === "needs_you" ? "?" : null;
    if (t.anim === anim && (t.bubble?.text ?? null) === bubble) continue;
    setTutorAnim(t, anim, ms);
    t.bubble = bubble ? { text: bubble, tone: "needs" } : null;
  }
  // The orchestrator (AM7.8) acts out the runs.
  const o = world.orchestrator;
  const mood = orchestratorMood(liveRuns());
  if (o.anim !== mood.anim || (o.bubble?.text ?? null) !== mood.bubble) {
    setTutorAnim(o, mood.anim, ms);
    o.bubble = mood.bubble ? { text: mood.bubble, tone: "needs" } : null;
  }
}

/** The desktop's live autonomous runs (AM7.8), newest first. */
export const liveRuns = (): RemoteRun[] => latest?.runs ?? [];

/** The snapshot as the desks see it: without the tutors' sessions. */
function forDesks(snapshot: RemoteSnapshot): RemoteSnapshot {
  return tutorProjects.size ? { ...snapshot, instances: snapshot.instances.filter((i) => !tutorProjects.has(i.projectId)) } : snapshot;
}

/** The snapshot's tutors to their spots; a project that just became a tutor's has its
 *  sessions leave the desks. */
function placeFrom(snapshot: RemoteSnapshot): void {
  const found = snapshot.tutors?.found ?? [];
  const key = JSON.stringify(found.map((t) => [t.projectId, t.manifest.id, t.manifest.name, t.manifest.sprite, t.manifest.spot]));
  tutorProjects = new Map(found.map((t) => [t.projectId, t]));
  if (key === tutorsKey) return;
  tutorsKey = key;
  for (const i of snapshot.instances) {
    if (!tutorProjects.has(i.projectId)) continue;
    staff.seating.delete(i.id);
    delete staff.sticky[i.id];
  }
  placeTutors(
    world,
    office,
    found.map((t) => ({ id: t.manifest.id, name: t.manifest.name, spot: t.manifest.spot, sprite: tutorSprite(t.manifest.sprite) })),
    performance.now(),
  );
}

function seat(): void {
  if (!loaded || !latest) return;
  const before = staff.seating;
  let changed = seatSessions(office, world, staff, forDesks(latest), performance.now());
  actOut(performance.now());
  // Someone who just left is named by where they sat before.
  const name = (id: string) => nameIn(staff.seating, id) ?? nameIn(before, id) ?? "Someone";
  if (latest !== logged) log = addToLog(log, logEvents(logged, latest, name, Date.now()));
  logged = latest;
  changed = countToday(latest) || changed;
  if (changed) save();
  onChange();
}

const isTeam = (t: unknown): t is Team => typeof t === "string" && t in TEAM_NAMES;

/** Loads the saved settings, then seats sessions as snapshots come. `changed` is called
 *  when the office changed by itself (a snapshot was seated). */
export function startOffice(l: Link, changed: () => void): void {
  link = l;
  onChange = changed;
  void l.prefs().then((saved) => {
    const rooms = Object.fromEntries(Object.entries((saved?.rooms ?? {}) as Record<string, unknown>).filter(([, t]) => isTeam(t))) as Record<string, Team>;
    const sticky = Object.fromEntries(Object.entries((saved?.sticky ?? {}) as Record<string, unknown>).filter(([, w]) => typeof w === "string")) as Record<string, string>;
    staff = { ...createStaff({ rooms, sticky }), duckDoing: staff.duckDoing, writer: staff.writer };
    // A bubble up now would never come down: the old staff kept its time.
    for (const w of world.workers) if (w.bubble?.tone === "say") w.bubble = null;
    const t = saved?.today as { day?: unknown; ids?: unknown } | undefined;
    if (typeof t?.day === "string" && Array.isArray(t.ids)) today = { day: t.day, ids: t.ids.filter((id): id is string => typeof id === "string") };
    standAbout();
    loaded = true;
    seat();
  });
}

export function officeSnapshot(snapshot: RemoteSnapshot): void {
  latest = snapshot;
  placeFrom(snapshot);
  world.budget = budgetOf(snapshot.usageLimits, Date.now() / 1000);
  seat();
}

/** The room each project sits in. */
export const roomOf = (projectId: string): Team => staff.rooms[projectId] ?? "open";

/** Moves `projectId` to `team`'s room: its live sessions get workers from there. */
export function setRoom(projectId: string, team: Team): void {
  if (roomOf(projectId) === team) return;
  if (team === "open") delete staff.rooms[projectId];
  else staff.rooms[projectId] = team;
  for (const i of latest?.instances ?? []) {
    if (i.projectId !== projectId) continue;
    staff.seating.delete(i.id);
    delete staff.sticky[i.id];
  }
  seat();
  save();
}

/** Where the pointer is over the office, in office pixels: Lupa brings the ball there. */
let pointerAt: { x: number; y: number } | null = null;

export function setPointer(p: { x: number; y: number } | null): void {
  pointerAt = p;
}

/** Lupa's sense of the office: the pointer, who's about to go and sit by, the hour. */
const sense = {
  get pointer() {
    return pointerAt;
  },
  people: () => [...world.workers.filter((w) => !w.away && w.seat === null && w.anim !== "lie"), world.duck].map((e) => ({ x: e.x, y: e.y })),
  get night() {
    const h = staff.hour();
    return h < 7 || h >= 22;
  },
  random: Math.random,
};

/** Lupa, the ball and the hearts, one step on; true when the picture changed. */
function stepPets(ms: number): boolean {
  const ball = stepBall(office, world.ball);
  const dog = stepLupa(office, world.lupa, world.ball, sense, ms);
  const hearts = world.hearts.length;
  world.hearts = world.hearts.filter((h) => ms - h.at < HEART_MS);
  return ball || dog || hearts !== world.hearts.length;
}

/** One sim step at `ms`; true when the picture changed. */
export function stepOffice(ms: number): boolean {
  const pets = stepPets(ms);
  const walked = stepWalkers(world, office, ms) || pets;
  const changed = (loaded && behave(office, world, staff, ms)) || walked;
  // What idle workers got up to together goes in the log.
  if (staff.events.length) {
    log = addToLog(
      log,
      staff.events.map((e) =>
        e.kind === "chat" ? { at: Date.now(), kind: e.kind, text: e.text, key: e.key, lines: e.line ? [e.line] : [] } : { at: Date.now(), ...e },
      ),
    );
    staff.events.length = 0;
  }
  return changed;
}

/** The activity log, newest first. */
export const officeLog = (): readonly LogEntry[] => log;

/** A tutor's run's line in the log ("Fernando: 23 cards reviewed"). */
export function logTutorRun(line: { text: string; key?: string }): void {
  log = addTutorLine(log, line, Date.now());
}

/** How many sessions worked today. */
export const workedToday = (): number => (today.day === dayOf(Date.now()) ? today.ids.length : 0);

/** Who has `instanceId`: a worker's name, "A contractor", or "Someone". */
export const nameOf = (instanceId: string): string => nameIn(staff.seating, instanceId) ?? "Someone";

/** Who `id` (from `workerAt`) is, and their session. */
export const whoAt = (id: string): Who | null => whoIs(staff, id);

/** Who works a session, as `whoAt` takes it: their id, or `desk:<n>` for a
 *  contractor; null when nobody sits at it (a tutor's lesson, say). */
export function seatOf(instanceId: string): string | null {
  const s = staff.seating.get(instanceId);
  return s ? (s.worker ?? `desk:${s.desk}`) : null;
}

export const clickOffice = (picked: string | null, x: number, y: number, ms: number): string | null =>
  debugClick(office, world, picked, x, y, ms, (w) => staff.loose.set(w.worker.id, ms));

/** The workers with no session now. */
export const freeWorkers = (): string[] => ROSTER.map((w) => w.id).filter(workerFree);

/** Who writes the chats' scenes (O4.2): chatter, by way of the page. */
/** You're playing on the TV (O5.3a), or have stopped: idle workers come to watch. */
export function setWatching(on: boolean): void {
  staff.watching = on ? (staff.watching ?? performance.now()) : null;
}

export function setSceneWriter(writer: SceneWriter | null): void {
  staff.writer = writer;
}

/** A chatter request (O4.1) for `ids` meeting at `spot`, now by the office's clock. */
export const chatterRequest = (ids: readonly string[], spot: ChatSpot, lines?: number): ChatterRequest => ({
  ...sceneRequest(ids, CHAT_PLACES[spot], whoAt, latest, roomOf, officeTime(), lines),
  spot,
});

/** A free desk at (x, y) in office pixels: nothing sits there, nor is on its way. */
export function freeDeskAt(x: number, y: number): number | null {
  const desk = deskAt(office, { x, y });
  return desk !== undefined && deskFree(staff, desk) ? desk : null;
}

/** The prop at (x, y) in office pixels that opens a game (O5.1): the TV or the kicker. */
export const gameAt = (x: number, y: number): GameProp | null => gamePropAt(office, x, y);

/** Whether (x, y) in office pixels is on a bookshelf, which opens the project notes. */
export const bookshelfAt = (x: number, y: number): boolean =>
  office.props.some((p) => p.id === "bookshelf" && x >= p.x && x < p.x + p.prop.w && y >= p.y && y < p.y + p.prop.h);

/** Whether worker `id` has nothing to do (so can be given a session). */
export const workerFree = (id: string): boolean => world.workers.some((w) => w.worker.id === id) && isFree(staff, id);

/** Who'd take a session at `desk` (null for a contractor), and the room it's in. */
export function deskOffer(desk: number): { worker: string | null; room: Team } {
  const room = office.seats[desk].room;
  return { worker: workerFor(office, world, staff, desk), room: isTeam(room) ? room : "open" };
}

/** Holds `desk` and `worker` for the session `requestId` will start: they walk over. */
export function hire(requestId: string, worker: string | null, desk: number): void {
  staff.hires = [...staff.hires.filter((h) => h.requestId !== requestId), { requestId, worker, desk, at: performance.now() }];
  onChange();
}

/** The instance `requestId` started, once it's seated: who's on it, as `workerAt`
 *  names them (a worker's id, or `desk:<index>` for a contractor). */
export function hired(requestId: string): string | null {
  const id = latest?.created.find((c) => c.requestId === requestId)?.instanceId;
  const s = id ? staff.seating.get(id) : undefined;
  if (!s) return null;
  return s.worker ?? (s.desk !== null ? `desk:${s.desk}` : null);
}

/** The latest standup's notes (O5.5): what was reported, by whom, and when it was. */
export interface StandupNotes {
  /** The day of the standup, `YYYY-MM-DD`. */
  today: string;
  result: StandupResult | null;
  error: string | null;
  reported: Reported[];
  /** It's still going. */
  on: boolean;
}
let notes: StandupNotes | null = null;

/** Calls a standup (O5.5): the free workers gather in Duck's office, and Workbench is
 *  asked what each project got done. "on": one is going already; "nobody": nobody's
 *  free. `fresh` reads the transcripts again rather than today's kept answer. */
export function standup(fresh = false): "started" | "on" | "nobody" {
  if (staff.standup) return "on";
  const s = callStandup(office, world, staff, performance.now(), latest?.instances);
  if (!s) return "nobody";
  staff.standup = s;
  const today = dayOf(officeTime().getTime());
  notes = { today, result: null, error: null, reported: [], on: true };
  const mine = notes;
  void (link?.standup({ today, fresh }) ?? Promise.resolve(null)).then((a) => {
    if (a?.status === "ok") s.result = a.result;
    else s.error = a?.status === "error" ? a.message : a ? "a standup is being put together already" : "Workbench can't be reached";
    mine.result = s.result;
    mine.error = s.error;
    onChange();
  });
  onChange();
  return "started";
}

/** The latest standup's notes, null before the first. */
export function standupNotes(): StandupNotes | null {
  if (notes) {
    const s = staff.standup;
    notes.on = !!s;
    if (s?.script) notes.reported = s.reported;
  }
  return notes;
}

const table = standupTable(office);

/** Whether (x, y) in office pixels is on the standup's table. */
export const standupTableAt = (x: number, y: number): boolean =>
  !!table && x >= table.x && x < table.x + table.prop.w && y >= table.y && y < table.y + table.prop.h;

/** Duck's id for `workerAt`. */
export const DUCK_ID = "duck";

/** The turn in the thread open in the office's Duck chat (O3.1): Duck shows it. */
export function duckChatTurn(state: TurnState): void {
  staff.duckDoing = { ...staff.duckDoing, chat: state };
}

/** What Duck is doing, in a word, for its tooltip. */
export const duckDoing = (): string => {
  const { state, chat } = staff.duckDoing;
  return chat === "waiting" ? "waiting for your answer" : chat !== "idle" ? "thinking" : state;
};

/** What's at (x, y) in office pixels, for hover: the ball (`BALL_ID`), a worker's id
 *  (or a guest's), a contractor's desk as `desk:<index>`, a tutor (`tutorHoverId`),
 *  Lupa (`LUPA_ID`) or Duck (`DUCK_ID`). */
export function workerAt(x: number, y: number): string | null {
  if (onBall(world.ball, x, y)) return BALL_ID;
  const w = hit(world, x, y);
  if (w) return w.worker.id;
  const tutor = tutorAt(world, x, y);
  if (tutor) return tutorHoverId(tutor.id);
  if (onLupa(world.lupa, x, y)) return LUPA_ID;
  if (onDuck(world, x, y)) return DUCK_ID;
  const desk = deskAt(office, { x, y });
  return desk !== undefined && world.contractors.some((c) => c.desk === desk) ? `desk:${desk}` : null;
}

/** Slack round a bubble for the pointer, in office pixels: they're small. */
const ASK_SLACK = 2;

/** The bubble asking for you (`!`, `?`) at (x, y) in office pixels, the front one, as
 *  last drawn. */
export function askAt(x: number, y: number): AskBubble | null {
  const asks = renderer.asks();
  for (let n = asks.length - 1; n >= 0; n--) {
    const a = asks[n];
    if (x >= a.x - ASK_SLACK && x < a.x + a.w + ASK_SLACK && y >= a.y - ASK_SLACK && y < a.y + a.h + ASK_SLACK) return a;
  }
  return null;
}

/** Where `id`'s bubble asking for you was last drawn, if it's up. */
export const askOf = (id: string): AskBubble | null => renderer.asks().find((a) => a.id === id) ?? null;

/** A heart over `id` now, drifting a little to one side. */
function heart(id: string, ms: number): void {
  world.hearts.push({ over: id, at: ms, dx: (Math.random() - 0.5) * 10 });
}

/** A click on a guest (Anya) or Lupa: a heart, and for Lupa a pet. False for anyone
 *  else (who opens their session, Duck a chat…). */
export function cuddle(id: string, ms: number): boolean {
  if (id === LUPA_ID) {
    petLupa(world.lupa, ms);
    heart(LUPA_ID, ms);
    return true;
  }
  if (!isGuest(id)) return false;
  heart(id, ms);
  return true;
}

/** Picks up the ball at (x, y) in office pixels, if it's there (out of Lupa's mouth too). */
export function grabBallAt(x: number, y: number, ms: number): boolean {
  if (!onBall(world.ball, x, y) && !(world.lupa.carrying && onLupa(world.lupa, x, y))) return false;
  grabBall(world.ball, world.lupa, x, y, ms);
  return true;
}

/** The held ball, at the pointer. */
export const moveBall = (x: number, y: number): void => holdBall(world.ball, x, y);

/** Lets go of the ball, thrown at (`vx`, `vy`) office pixels a millisecond. */
export function releaseBall(vx: number, vy: number, ms: number): void {
  if (world.ball.held) throwBall(office, world.ball, world.lupa, vx * SIM_STEP, vy * SIM_STEP, ms);
}

/** Lupa's tooltip. */
export function lupaTip(): string[] {
  const m = world.lupa.mood.kind;
  const hint = m === "chase" || m === "fetch" ? "throw it, she'll bring it back" : m === "wait" ? "pick up the ball and throw it" : "click to pet";
  return ["Lupa · the office dog", `${lupaDoing(world.lupa)} · ${hint}`];
}

/** Whether Lupa is playing (so the ball's tooltip can say what to do next). */
export const lupaPlaying = (): boolean => world.lupa.mood.kind !== "roam" && world.lupa.mood.kind !== "petted";

export { ANYA_ID };

export function drawOffice(ctx: CanvasRenderingContext2D, ms: number, view: View = {}): number {
  return renderer.draw(ctx, world, ms, view);
}
