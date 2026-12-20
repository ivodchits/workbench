// The office page (office plans O0.1, O0.2, O1.1–O1.6): the office as large as fits
// beside the sidebar, on the loop in loop.ts, with the performance HUD, and the link to
// Workbench. Sessions drive the workers (liveOffice.ts). Hovering a worker shows who
// they are and what their session is doing; clicking one opens their session in the
// sidebar (panel.ts), clicking Duck opens a chat with Duck there (duckChat.ts, O3.1),
// dragging a free worker onto a free desk (or clicking a free desk) opens a form there
// to start a session at it (hireForm.ts, O3.2), and clicking the floor or Esc closes it.
// Clicking a `!` or `?` bubble opens its choice card right there instead (askCard.ts,
// O3.3), and leaves the sidebar alone. With the walk grid on
// (`G`) a click is the debug one instead: pick a worker, then send them walking. With
// nobody picked the sidebar shows the stats (stats.ts) and the room each project sits in.
// Clicking the TV or the kicker opens a game over the dimmed office (games/, O5.1), and
// `?drill=<deck>` opens a drill game from a test deck (games/drill/, T3.2); the
// office keeps stepping behind it but isn't drawn till it closes. The TV's is a games
// console (games/console/, O5.3a), and while you play on it idle workers come to watch.
// Clicking a tutor (Fernando, the Spanish teacher in the lounge, and whoever else a
// project's manifest brings, tutors plan T1.2) opens their classroom over the office
// (tutor.ts): the sessions their manifest declares, its extras (the word of the day) and
// its drill games, which open on the game overlay (games/drill/, T3.2).
// Clicking a bookshelf opens the project notes in the sidebar (notesPanel.ts).
// The sidebar's "Inbox" (or `I`) opens what waits on you, every machine's, in a window
// over the office (inboxWindow.ts, efficiency plan I5); picking an item there picks its
// worker, so their session is in the sidebar beside it.
// Clicking Anya, who's visiting, sends up a heart; clicking Lupa, the office dog, pets
// her. Her ball can be picked up, dragged and thrown: drag it onto her and she plays
// fetch, bringing it back to the pointer (world/lupa.ts).

import { fitSize, sideLayout } from "./canvas";
import { startHud } from "./hud";
import { startLoop } from "./loop";
import { connect } from "./net";
import { tooltipLines } from "./describe";
import {
  BALL_ID,
  DUCK_ID,
  LUPA_ID,
  cuddle,
  grabBallAt,
  lupaPlaying,
  lupaTip,
  moveBall,
  releaseBall,
  setPointer,
  OFFICE_H,
  OFFICE_W,
  askAt,
  askOf,
  bookshelfAt,
  clickOffice,
  drawOffice,
  deskOffer,
  duckChatTurn,
  duckDoing,
  freeDeskAt,
  gameAt,
  hire,
  hired,
  nameOf,
  officeLog,
  logTutorRun,
  officeSnapshot,
  roomOf,
  seatOf,
  setRoom,
  startOffice,
  stepOffice,
  whoAt,
  workedToday,
  chatterRequest,
  freeWorkers,
  setSceneWriter,
  setWatching,
  isTutorProject,
  liveRuns,
  ORCHESTRATOR_ID,
  tutorById,
  tutorOfHover,
  tutorSession,
  standup,
  standupNotes,
  standupTableAt,
  workerAt,
  workerFree,
} from "./liveOffice";
import { createAskCard } from "./askCard";
import { createInboxWindow } from "./inboxWindow";
import { countsText } from "../pwa/inboxCards";
import { phoneRows } from "../pwa/inboxList";
import { createDuckChat } from "./duckChat";
import { createNotesPanel } from "./notesPanel";
import { createHireForm, type HireTarget } from "./hireForm";
import { ROSTER } from "./roster";
import type { Cost } from "./net";
import { createPanel } from "./panel";
import { showInboxLink, showLink, showRooms } from "./sidebar";
import { showStats } from "./stats";
import { createChatter } from "./chatter";
import { createChatterPanel } from "./chatterPanel";
import { createStandupPanel } from "./standupPanel";
import { createTutorOverlay } from "./tutor";
import { createControlRoom } from "./controlRoom";
import { orchestratorTip } from "./orchestrator";
import { ORCHESTRATOR_NAME } from "./art/tutors";
import type { RemoteTutor } from "../remote/tutor";
import { phaseText } from "./describe";
import type { GameDef } from "./games/game";
import { consoleGame, pageStore } from "./games/console/console";
import { emulatorGame } from "./games/emulator/emulator";
import { launchRetroArch } from "./games/emulator/retroarch";
import { tvScreen } from "./games/emulator/screen";
import { TV_EVERY } from "./world/render";
import { linkShelf } from "./games/emulator/shelf";
import { CARTRIDGES } from "./games/console/cartridges";
import { kickerGame } from "./games/kicker";
import { createGameOverlay } from "./games/overlay";
import { pictionaryGame } from "./games/pictionary/whiteboard";
import { boardScreen } from "./games/screen";
import type { GameProp } from "./games/props";
import { TEST_DECKS, drillGame } from "./games/drill/drill";
import { createMachineList, type MachineList } from "./machines";

const canvas = document.querySelector<HTMLCanvasElement>("#office")!;
const stage = document.querySelector<HTMLElement>("#stage")!;
const hud = document.querySelector<HTMLElement>("#hud")!;
const tip = document.querySelector<HTMLElement>("#tip")!;
const side = document.querySelector<HTMLElement>("#side")!;
const shown = canvas.getContext("2d")!;

/** The office at 1:1; each frame is copied up onto the page's canvas. */
const scene = document.createElement("canvas");
scene.width = OFFICE_W;
scene.height = OFFICE_H;
const ctx = scene.getContext("2d")!;

/** Copies the scene up by whole pixels; the browser takes it the rest of the way. */
function present(): void {
  shown.imageSmoothingEnabled = false;
  shown.drawImage(scene, 0, 0, canvas.width, canvas.height);
}

const view = {
  overlay: false,
  tags: false,
  hover: null as string | null,
  selected: null as string | null,
  desk: null as number | null,
  asking: null as string | null,
  paused: false,
  pausedAt: 0,
};
/** `view.selected` while the new-session form is open; while the notes are. */
const HIRE_ID = "hire";
const NOTES_ID = "notes";
/** The desk the form is for, the free desk under the pointer, and the one a dragged
 *  worker is over. */
let hireTarget: HireTarget | null = null;
let hoverDesk: number | null = null;
let dropDesk: number | null = null;

/** The TV's Library (O5.3d): your games, through the office's listener. */
const shelf = linkShelf(
  (path, init) => link.request(path, init),
  (path) => link.signed(path),
);
/** What each game prop opens: the kicker its own (O5.2), the TV its console (O5.3a),
 *  the meeting room's whiteboard Pictionary with Duck (O5.4). */
const GAMES: Record<GameProp, GameDef> = {
  tv: consoleGame(CARTRIDGES, pageStore, { shelf, play: (entry, fresh) => emulatorGame(entry, shelf, launchRetroArch, fresh) }),
  kicker: kickerGame,
  whiteboard: pictionaryGame((req) => link.pictionary(req)),
};
const games = createGameOverlay(document.querySelector<HTMLElement>("#game")!, () => {
  setWatching(false);
  loop.invalidate();
});
const GAME_NAMES: Record<GameProp, string> = { tv: "The TV", kicker: "The kicker", whiteboard: "Pictionary with Duck" };
/** `?drill=<id>` opens a drill game from one of the office's own test decks (tutors plan
 *  T3.2), to try it without a tutor. */
const testDrill = new URLSearchParams(location.search).get("drill");
if (testDrill && testDrill in TEST_DECKS) {
  const drill = drillGame(testDrill, TEST_DECKS[testDrill]);
  if (drill.ok) games.show(drill.game);
  else console.warn(drill.error);
}

const loop = startLoop({
  step: () => {
    const changed = !view.paused && stepOffice(performance.now());
    return changed && !games.open;
  },
  draw: (ms) => {
    // Still behind a game: it has the frames. Only a Library game on the TV, or
    // Pictionary's board on the whiteboard, shows there too, now and then.
    if (games.open && !tvScreen.get() && !boardScreen.get()) return Infinity;
    const next = drawOffice(ctx, view.paused ? view.pausedAt : ms, view);
    present();
    placeAsk();
    if (games.open) return TV_EVERY;
    return view.paused ? Infinity : next;
  },
});
// The TV comes on with a Library game, and goes back when it ends.
tvScreen.listen(() => loop.invalidate());
boardScreen.listen(() => loop.invalidate());
const linkEl = document.querySelector<HTMLElement>("#link")!;
const statsEl = document.querySelector<HTMLElement>("#stats")!;
const roomsEl = document.querySelector<HTMLElement>("#rooms")!;
const inboxLinkEl = document.querySelector<HTMLElement>("#inbox-link")!;
const machinesEl = document.querySelector<HTMLElement>("#machines")!;
let machineList: MachineList | null = null;
let snapshot: Parameters<typeof officeSnapshot>[0] | null = null;
const pickRoom = (id: string, team: Parameters<typeof setRoom>[1]) => {
  setRoom(id, team);
  loop.invalidate();
};
const link = connect(
  (state) => {
    showLink(linkEl, state);
    if (state.kind !== "live") {
      snapshot = null;
      inboxLinkEl.replaceChildren();
      machinesEl.hidden = true;
      return statsEl.replaceChildren();
    }
    snapshot = state.snapshot;
    machineList?.update(state.machines);
    officeSnapshot(state.snapshot);
    tutors.update(state.snapshot);
    control.update(state.snapshot);
    inbox.update(state.snapshot);
    showInboxLink(inboxLinkEl, countsText(phoneRows(state.snapshot, Date.now() / 1000)), openInbox);
    showRooms(roomsEl, state.snapshot.projects, roomOf, pickRoom);
    hireForm.update(state.snapshot);
    if (ask.id) ask.update(whoAt(ask.id));
    notes.update(state.snapshot.projects);
    showSelected();
    showTip();
  },
  (projectId) => notes.changed(projectId),
  (line) => {
    logTutorRun(line);
    showStatsNow();
  },
);
machineList = createMachineList(machinesEl, link);
const panel = createPanel(document.querySelector<HTMLElement>("#session")!, link, () => select(null));
const hireForm = createHireForm(document.querySelector<HTMLElement>("#hire")!, link, {
  close: () => select(null),
  // Whoever was offered may have been given something else meanwhile.
  sent: (requestId, t) => hire(requestId, t.worker && workerFree(t.worker.id) ? t.worker.id : deskOffer(t.desk).worker, t.desk),
  seated: hired,
  started: (who) => select(who),
  roomOf,
  hidden: isTutorProject,
});
const ask = createAskCard(document.querySelector<HTMLElement>("#ask")!, link, {
  close: () => openAsk(null),
  open: (id) => {
    openAsk(null);
    select(id);
  },
});
const tutors = createTutorOverlay(document.querySelector<HTMLElement>("#tutor")!, link, {
  closed: () => loop.invalidate(),
  tutor: tutorById,
  current: tutorSession,
  play: (game) => {
    tutors.close();
    games.show(game);
  },
});
// The orchestrator's window (autonomous plan AM7.8): the control room over the office.
const control = createControlRoom(document.querySelector<HTMLElement>("#control")!, link, {
  name: ORCHESTRATOR_NAME,
  isTutor: isTutorProject,
  closed: () => loop.invalidate(),
});
// The inbox's window (efficiency plan I5). A session nobody sits at (a tutor's
// lesson) picks nobody; its card still answers.
const pickSession = (instanceId: string) => {
  const seat = seatOf(instanceId);
  if (seat) select(seat);
};
const inbox = createInboxWindow(document.querySelector<HTMLElement>("#inbox")!, link, {
  pick: pickSession,
  open: pickSession,
  run: () => control.show(),
  closed: () => loop.invalidate(),
});
function openInbox(): void {
  if (games.open || tutors.open || control.open) return;
  openAsk(null);
  inbox.show();
}
const notes = createNotesPanel(document.querySelector<HTMLElement>("#notes")!, link, () => select(null));
const duckChat = createDuckChat(document.querySelector<HTMLElement>("#duck")!, link, () => select(null), (turn) => {
  duckChatTurn(turn);
  loop.invalidate();
});

/** The session of whoever is picked, the chat with Duck, or the new-session form, in
 *  the sidebar. A pick made for the debug click (with the walk grid on) isn't one. */
function showSelected(): void {
  const duck = view.selected === DUCK_ID && !view.overlay;
  const hiring = view.selected === HIRE_ID && !view.overlay ? hireTarget : null;
  const reading = view.selected === NOTES_ID && !view.overlay;
  const who = view.selected && !view.overlay && !duck && !hiring && !reading ? whoAt(view.selected) : null;
  side.classList.toggle("open", !!who || duck || !!hiring || reading);
  panel.show(who);
  duckChat.show(duck);
  hireForm.show(hiring);
  notes.show(reading);
  outline();
  if (!who && !duck && !hiring && !reading) showStatsNow();
}

/** The desk outlined: the one a worker is dragged over, the form's, or the free one
 *  under the pointer. */
function outline(): void {
  view.desk = dropDesk ?? (view.selected === HIRE_ID && hireTarget ? hireTarget.desk : hoverDesk);
}

/** Opens the new-session form for `desk`, with `worker` or whoever the desk suggests. */
function openHire(desk: number, worker: string | null): void {
  const offer = deskOffer(desk);
  const id = worker ?? offer.worker;
  const w = ROSTER.find((r) => r.id === id);
  hireTarget = { desk, worker: w ? { id: w.id, name: w.name } : null, room: offer.room };
  select(HIRE_ID);
}

/** Opens the choice card by `id`'s bubble, or closes it for null. */
function openAsk(id: string | null): void {
  ask.show(id, id ? whoAt(id) : null);
  view.asking = ask.id;
  placeAsk();
  showTip();
  loop.invalidate();
}

/** Keeps the choice card by its bubble, which moves with whoever is asking. */
function placeAsk(): void {
  const a = ask.id ? askOf(ask.id) : null;
  if (!a) return;
  const rect = canvas.getBoundingClientRect();
  const box = stage.getBoundingClientRect();
  const sx = rect.width / OFFICE_W;
  const sy = rect.height / OFFICE_H;
  ask.place(rect.left - box.left + (a.x + a.w / 2) * sx, rect.top - box.top + a.y * sy, rect.top - box.top + (a.y + a.h) * sy, box.width, box.height);
}

function select(id: string | null): void {
  view.selected = id;
  showSelected();
  loop.invalidate();
}
startOffice(link, () => loop.invalidate());

const chatter = createChatter(link, () => chatterPanel.update());
const chatterPanel = createChatterPanel(
  document.querySelector<HTMLElement>("#chatter")!,
  chatter,
  () => {
    const free = freeWorkers();
    if (free.length < 2) return null;
    const ids = free.sort(() => Math.random() - 0.5).slice(0, 2 + Math.floor(Math.random() * 2));
    return { ids, spot: Math.random() < 0.5 ? "cooler" : "sofa" };
  },
  (ids, spot) => chatter.scene(chatterRequest(ids, spot), true),
);
chatterPanel.update();
void chatter.refresh();
// The chats at the cooler and on the sofa play scenes when chatter has one (O4.2).
setSceneWriter((ids, spot, said) => chatter.scene({ ...chatterRequest(ids, spot, 6), said }));

// The standup (O5.5): called from the sidebar or by clicking the table in Duck's office.
const standupPanel = createStandupPanel(document.querySelector<HTMLElement>("#standup")!, (fresh) => standup(fresh), standupNotes);
setInterval(() => standupPanel.update(), 1000);

/** How often Workbench's cost is asked, while the HUD or the stats show it; its CPU is
 *  the average since the last ask. */
const COST_EVERY_MS = 3000;
let cost: Cost | null = null;
startHud(hud, loop, () => cost);

/** The stats, while nobody is picked. */
function showStatsNow(): void {
  if (!snapshot || side.classList.contains("open")) return;
  showStats(statsEl, { snapshot, cost, log: officeLog(), workedToday: workedToday(), nameOf });
}
setInterval(() => {
  const statsShown = !!snapshot && !side.classList.contains("open");
  if (document.hidden || (hud.hidden && !statsShown)) return;
  void link.cost().then((c) => {
    cost = c;
    showStatsNow();
  });
}, COST_EVERY_MS);

/** Space round the office in the stage, each side. */
const PAD = 8;
/** The sidebar is never narrower (or, under the office, shorter) than this. */
const SIDE_MIN = 280;

/** Sizes the sidebar so the office, as large as the window allows, fills the rest:
 *  beside it on a landscape screen, under it on a portrait one. The same in every mode. */
function layOut(): void {
  const { below, size } = sideLayout(innerWidth, innerHeight, OFFICE_W, OFFICE_H, PAD, SIDE_MIN);
  document.body.classList.toggle("below", below);
  document.body.style.setProperty("--side", `${size}px`);
}
layOut();
addEventListener("resize", layOut);

/** Fills the stage. At a whole-number scale every office pixel is a block of device
 *  pixels; between those, the canvas holds the next whole scale up and the browser
 *  shrinks it smoothly, which stays sharp where nearest-neighbour would leave some
 *  pixels a device pixel wider than others. */
function fit(): void {
  const dpr = devicePixelRatio || 1;
  const { scale, backing } = fitSize(stage.clientWidth - 2 * PAD, stage.clientHeight - 2 * PAD, dpr, OFFICE_W, OFFICE_H);
  canvas.style.width = `${(OFFICE_W * scale) / dpr}px`;
  canvas.style.height = `${(OFFICE_H * scale) / dpr}px`;
  canvas.style.imageRendering = backing === scale ? "pixelated" : "auto";
  if (canvas.width !== OFFICE_W * backing) {
    canvas.width = OFFICE_W * backing;
    canvas.height = OFFICE_H * backing;
    present();
  }
}

new ResizeObserver(fit).observe(stage);
// A zoom changes the device pixel ratio without resizing the stage in device pixels.
const watchRatio = () => matchMedia(`(resolution: ${devicePixelRatio}dppx)`).addEventListener("change", () => (fit(), watchRatio()), { once: true });
watchRatio();

addEventListener("keydown", (e) => {
  // The game has the keys (and Esc).
  if (games.open) return;
  // So does a tutor's window, but Esc closes it.
  if (tutors.open) {
    if (e.key === "Escape") tutors.close();
    return;
  }
  if (control.open) {
    if (e.key === "Escape") control.close();
    return;
  }
  // The inbox has the keys, but for the sidebar's own (the session's composer).
  if (inbox.open) {
    inbox.key(e);
    if (e.defaultPrevented || !(e.target instanceof Node && side.contains(e.target))) return;
  }
  if (e.key === "Escape" && ask.id) {
    openAsk(null);
    return;
  }
  if (e.key === "Escape" && view.selected) {
    select(null);
    return;
  }
  const typing = e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement || e.target instanceof HTMLSelectElement;
  if (e.ctrlKey || e.metaKey || e.altKey || typing) return;
  const key = e.key.toLowerCase();
  if (key === "g") {
    view.overlay = !view.overlay;
    select(null);
  }
  else if (key === "n") view.tags = !view.tags;
  else if (key === "p") {
    view.paused = !view.paused;
    view.pausedAt = performance.now();
  } else if (key === "h") hud.hidden = !hud.hidden;
  else if (key === "i") return openInbox();
  else return;
  loop.invalidate();
});

/** Where a pointer is, in office pixels. */
function sceneAt(e: MouseEvent): [number, number] {
  const rect = canvas.getBoundingClientRect();
  return [((e.clientX - rect.left) * OFFICE_W) / rect.width, ((e.clientY - rect.top) * OFFICE_H) / rect.height];
}

/** Where the pointer last was over the office, in page pixels; null when it's off it. */
let pointer: { x: number; y: number } | null = null;

/** The tooltip for whoever is hovered, by the pointer. */
function showTip(): void {
  const duck = view.hover === DUCK_ID;
  const tutor = drag ? null : tutorById(tutorOfHover(view.hover) ?? "");
  const orchestrator = !drag && tutorOfHover(view.hover) === ORCHESTRATOR_ID;
  const dog = view.hover === LUPA_ID && !drag && !ballDrag;
  const ball = view.hover === BALL_ID && !drag && !ballDrag;
  const who = view.hover && pointer && !view.overlay && !duck && !tutor && !orchestrator && !drag?.moved && view.hover !== ask.id ? whoAt(view.hover) : null;
  const desk = !view.hover && !drag && hoverDesk !== null;
  const game = !view.hover && !drag ? hoverGame : null;
  const table = !view.hover && !drag && !game && hoverTable;
  const shelf = !view.hover && !drag && !game && !table && hoverShelf;
  tip.hidden = !((who || duck || tutor || orchestrator || dog || ball || desk || game || table || shelf) && pointer && !view.overlay);
  if (tip.hidden || !pointer) return;
  const free = who && !who.instance && who.worker && workerFree(who.worker.id);
  const hint = free ? "drag onto a free desk: a new session" : hoverAsk ? "click the bubble to answer here" : null;
  const lines = who
    ? [...tooltipLines(who, performance.now()), ...(hint ? [hint] : [])]
    : duck
      ? ["Duck", `${duckDoing()} · click to talk`]
      : tutor
        ? tutorTip(tutor)
      : orchestrator
        ? orchestratorTip(ORCHESTRATOR_NAME, liveRuns(), (id) => snapshot?.projects.find((p) => p.id === id)?.name ?? "a project")
      : dog
        ? lupaTip()
      : ball
        ? ["The ball", lupaPlaying() ? "throw it: drag and let go" : "drag it onto Lupa, then throw it"]
      : game
        ? [GAME_NAMES[game], "click to play"]
        : table
          ? ["The standup table", standupNotes()?.on ? "a standup is under way" : "click for a standup: what got done yesterday"]
          : shelf
            ? ["The bookshelf", "click for the project notes"]
            : ["A free desk", "click to start a session here"];
  tip.replaceChildren(
    ...lines.map((text, n) => {
      const line = document.createElement("div");
      if (n === 0) line.className = "who";
      line.textContent = text;
      return line;
    }),
  );
  const box = stage.getBoundingClientRect();
  const x = Math.min(pointer.x - box.left + 14, box.width - tip.offsetWidth - 8);
  const y = pointer.y - box.top + 18 + tip.offsetHeight > box.height - 8 ? pointer.y - box.top - tip.offsetHeight - 10 : pointer.y - box.top + 18;
  tip.style.left = `${Math.max(8, x)}px`;
  tip.style.top = `${Math.max(8, y)}px`;
}
/** A tutor's tooltip: who they are, and their session's state when one is going. */
function tutorTip(t: RemoteTutor): string[] {
  const going = tutorSession(t.manifest.id);
  return [`${t.manifest.name} · ${t.manifest.role}`, going ? `lesson: ${phaseText(going)} · click to open` : `click for ${t.manifest.name}'s lessons`];
}

// The "for how long" moves on.
setInterval(() => !tip.hidden && showTip(), 1000);

/** The pointer is on a bubble asking for you; on a prop that opens a game. */
let hoverAsk = false;
let hoverGame: GameProp | null = null;
let hoverTable = false;
let hoverShelf = false;

/** Hovering a worker (or their bubble) shows their name tag and the tooltip; a free
 *  desk is outlined. */
function hoverAt(e: PointerEvent | null): void {
  pointer = e && { x: e.clientX, y: e.clientY };
  const bubble = e && !view.overlay ? askAt(...sceneAt(e)) : null;
  hoverAsk = !!bubble;
  const id = bubble?.id ?? (e ? workerAt(...sceneAt(e)) : null);
  const desk = e && !id && !view.overlay ? freeDeskAt(...sceneAt(e)) : null;
  const game = e && !id && desk === null && !view.overlay ? gameAt(...sceneAt(e)) : null;
  hoverTable = !!e && !id && desk === null && !game && !view.overlay && standupTableAt(...sceneAt(e));
  hoverShelf = !!e && !id && desk === null && !game && !hoverTable && !view.overlay && bookshelfAt(...sceneAt(e));
  canvas.style.cursor = id === BALL_ID && !view.overlay ? "grab" : id || desk !== null || game || hoverTable || hoverShelf || (view.overlay && view.selected) ? "pointer" : "";
  const moved = id !== view.hover || desk !== hoverDesk;
  hoverGame = game;
  view.hover = id;
  hoverDesk = desk;
  outline();
  showTip();
  if (moved) loop.invalidate();
}

/** A free worker held down, and whether they've been dragged yet. */
let drag: { id: string; x: number; y: number; moved: boolean } | null = null;
/** A drag just ended: the click it makes isn't one. */
let dropped = false;
/** Further than this (page pixels) and a press is a drag. */
const DRAG_PX = 4;

/** The ball in hand: where the pointer has been lately, to throw it at that speed. */
let ballDrag: { trail: { t: number; x: number; y: number }[] } | null = null;
/** How far back the pointer's movement counts toward a throw. */
const THROW_WINDOW = 90;

canvas.addEventListener("pointerdown", (e) => {
  if (view.paused || view.overlay || e.button !== 0) return;
  const [sx, sy] = sceneAt(e);
  if (grabBallAt(sx, sy, performance.now())) {
    ballDrag = { trail: [{ t: performance.now(), x: sx, y: sy }] };
    canvas.setPointerCapture(e.pointerId);
    canvas.style.cursor = "grabbing";
    tip.hidden = true;
    loop.invalidate();
    return;
  }
  const id = workerAt(...sceneAt(e));
  if (!id || !workerFree(id)) return;
  drag = { id, x: e.clientX, y: e.clientY, moved: false };
  canvas.setPointerCapture(e.pointerId);
});
canvas.addEventListener("pointermove", (e) => {
  const [sx, sy] = sceneAt(e);
  setPointer({ x: Math.min(Math.max(sx, 0), OFFICE_W - 1), y: Math.min(Math.max(sy, 0), OFFICE_H - 1) });
  if (ballDrag) {
    const now = performance.now();
    moveBall(Math.min(Math.max(sx, 2), OFFICE_W - 2), Math.min(Math.max(sy, 8), OFFICE_H - 2));
    ballDrag.trail = [...ballDrag.trail.filter((p) => now - p.t <= THROW_WINDOW), { t: now, x: sx, y: sy }];
    loop.invalidate();
    return;
  }
  if (!drag) return hoverAt(e);
  if (!drag.moved && Math.hypot(e.clientX - drag.x, e.clientY - drag.y) < DRAG_PX) return;
  drag.moved = true;
  pointer = { x: e.clientX, y: e.clientY };
  dropDesk = freeDeskAt(...sceneAt(e));
  view.hover = drag.id;
  canvas.style.cursor = dropDesk !== null ? "copy" : "grabbing";
  outline();
  showTip();
  loop.invalidate();
});
/** Lets go of the ball: thrown at the speed the pointer was going. */
function endBallDrag(e: PointerEvent): void {
  const trail = ballDrag!.trail.filter((p) => performance.now() - p.t <= THROW_WINDOW);
  ballDrag = null;
  dropped = true;
  const first = trail[0];
  const last = trail[trail.length - 1];
  const dt = first && last ? last.t - first.t : 0;
  releaseBall(dt > 0 ? (last.x - first.x) / dt : 0, dt > 0 ? (last.y - first.y) / dt : 0, performance.now());
  hoverAt(e);
  loop.invalidate();
}

const endDrag = (e: PointerEvent, drop: boolean) => {
  if (ballDrag) return endBallDrag(e);
  const d = drag;
  drag = null;
  if (!d?.moved) return;
  dropped = true;
  const desk = drop ? freeDeskAt(...sceneAt(e)) : null;
  dropDesk = null;
  if (desk !== null) openHire(desk, d.id);
  hoverAt(e);
};
canvas.addEventListener("pointerup", (e) => endDrag(e, true));
canvas.addEventListener("pointercancel", (e) => endDrag(e, false));
canvas.addEventListener("pointerleave", () => {
  if (drag || ballDrag) return;
  setPointer(null);
  hoverAt(null);
});
canvas.addEventListener("click", (e) => {
  if (dropped) {
    dropped = false;
    return;
  }
  if (view.paused) return;
  // Any click closes the choice card; one on a bubble opens it there.
  const bubble = view.overlay ? null : askAt(...sceneAt(e));
  if (bubble || ask.id) openAsk(bubble?.id ?? null);
  if (bubble) return;
  if (view.overlay) {
    view.selected = clickOffice(view.selected, ...sceneAt(e), performance.now());
    loop.invalidate();
    return;
  }
  // A worker (or a contractor's desk) opens their session, Duck a chat, a free desk the
  // new-session form, the TV or the kicker a game; anywhere else closes it.
  const id = workerAt(...sceneAt(e));
  // Anya gets a heart, Lupa a pet; the ball is picked up, not clicked.
  if (id === BALL_ID) return;
  if (id && cuddle(id, performance.now())) {
    loop.invalidate();
    return;
  }
  const desk = id ? null : freeDeskAt(...sceneAt(e));
  const game = id || desk !== null ? null : gameAt(...sceneAt(e));
  const tutor = tutorOfHover(id);
  if (tutor === ORCHESTRATOR_ID) {
    hoverAt(null);
    select(null);
    control.show();
  } else if (tutor) {
    hoverAt(null);
    select(null);
    tutors.show(tutor);
  } else if (!id && desk === null && !game && standupTableAt(...sceneAt(e))) {
    standup();
    standupPanel.update();
    loop.invalidate();
  } else if (!id && desk === null && !game && bookshelfAt(...sceneAt(e))) {
    select(NOTES_ID);
  } else if (game) {
    hoverAt(null);
    games.show(GAMES[game]);
    setWatching(game === "tv");
  } else if (desk !== null) openHire(desk, null);
  else select(id);
});
