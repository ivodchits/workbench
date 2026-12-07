// A tutor's classroom (tutors plan T1.2): what opens over the dimmed office when you
// click a tutor. Its menu comes from the tutor's manifest (`remote/tutor.ts`): a line
// per declared session, in order, the default one first in your eye, each starting a
// session in the tutor's project with its prompt (none for a `prompt: null` one). While
// one of the tutor's sessions is going, "↩ Back to your lesson" goes back to it; when
// the tutor's `dashboard` says where you left off (`resume`), a line carries on with its
// `sessionHint` session. A tutor whose manifest declares `due` and `grade` has Review
// Cards (`review.ts`, T1.5). Under the menu, the sections the manifest's extras ask for:
// the word of the day (`word-of-day`, Fernando's) at the learner's level
// (`remote/spanish.ts`). Then the manifest's drill games (T3.2), each opening on the game
// overlay from its deck in the tutor's repo (`games/drill/`), its best by it.
//
// Beside the menu, the classroom dashboard (`tutorDashboard.ts`, T1.4) from the tutor's
// `dashboard`, asked each time the window opens and again when one of the tutor's sessions
// ends; a recent lesson opens in a reader in the window. A tutor with `test` has the
// Exercise panel over it (`exercise.ts`, T2.1). While the window is open it looks for an
// answer sheet the lesson wrote (`sheet.ts`, T3.1), offered in the menu and over the
// session; Hand in sends every answer to the tutor's session.
//
// A session started here opens right in the window, on the sidebar's session panel
// (`panel.ts`): its transcript, a prompt box, interrupt and stop; ← goes back to the menu,
// and the session goes on. Everything acts through the ordinary actions (`create`, then
// the panel's); a tutor's sessions sit with them, not at a desk (`liveOffice.ts`).
//
// Each tutor has a window of their own, made the first time they're clicked, so one
// tutor's session or sitting carries on while another's window is open.

import type { RemoteInstance, RemoteSnapshot } from "../remote/protocol";
import type { SpanishInfo, WordOfDay } from "../remote/spanish";
import { WORD_OF_DAY, type RemoteTutor, type TutorGame, type TutorManifest, type TutorSession } from "../remote/tutor";
import { el } from "../pwa/dom";
import { createStatus, newRequestId } from "../pwa/format";
import { tutorSprite } from "./art/tutors";
import { phaseText, titleOf } from "./describe";
import type { Link } from "./net";
import { createPanel } from "./panel";
import { createReview, reviewClient, runOn, type RunCommand } from "./review";
import type { GameDef } from "./games/game";
import { pageBests, type DrillBests } from "./games/drill/best";
import { drillGame } from "./games/drill/drill";
import { createDashboardView, createReader, readDashboard } from "./tutorDashboard";
import { createExercisePanel } from "./exercise";
import { createSheetView, draftKey, readSheet, SHEET_PATH, type Sheet } from "./sheet";

/** How often an open window looks for an answer sheet. */
const SHEET_POLL_MS = 5000;

/** With no word from Workbench this long after asking for a session, say so. */
const SLOW_MS = 8000;

export interface TutorOverlay {
  readonly open: boolean;
  /** Opens tutor `id`'s window. */
  show(id: string): void;
  close(): void;
  /** Each snapshot: the session being made, and the one open. */
  update(snapshot: RemoteSnapshot): void;
}

export interface TutorHooks {
  /** The window closed. */
  closed(): void;
  /** Tutor `id` as the latest snapshot has them; null once they're gone. */
  tutor(id: string): RemoteTutor | null;
  /** Tutor `id`'s session going now, if any. */
  current(id: string): RemoteInstance | null;
  /** Plays a drill game on the game overlay; the window has closed. */
  play(game: GameDef): void;
}

/** Today, local, `YYYY-MM-DD`. */
export function today(now = new Date()): string {
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
}

/** The session a menu shows first: the manifest's default, else its first. */
export const defaultSession = (m: TutorManifest): TutorSession => m.sessions.find((s) => s.default) ?? m.sessions[0];

/** What a session's line says under its label: its hint, or for one with no prompt and
 *  no hint, where it opens. */
export const sessionHint = (s: TutorSession, projectName: string): string => s.hint ?? (s.prompt === null ? `an empty session in ${projectName}` : "");

/** Where the tutor's `dashboard` says you left off (`resume`): its line, and the
 *  session that carries on. Null when it says nothing usable. */
export function resumeOf(dashboard: unknown, m: TutorManifest): { label: string; session: TutorSession } | null {
  const resume = dashboard && typeof dashboard === "object" ? (dashboard as { resume?: unknown }).resume : null;
  if (!resume || typeof resume !== "object") return null;
  const { label, sessionHint } = resume as { label?: unknown; sessionHint?: unknown };
  const session = m.sessions.find((s) => s.id === sessionHint);
  return typeof label === "string" && label && session ? { label, session } : null;
}

/** The key a tutor's game keeps its best under. */
export const drillKey = (tutor: string, game: string): string => `${tutor}/${game}`;

/** What a game's line says under its title. */
export function gameHint(g: TutorGame, best: number): string {
  const kind = g.type === "sort" ? "Sort: send each to its bin" : "Type: write the answer";
  return best ? `${kind} · best ${best}` : kind;
}

/** Tutor `tutor`'s game `g`, from its deck in their repo, or why it can't be played. */
export async function loadDrill(link: Pick<Link, "tutorDeck">, tutor: string, g: TutorGame, bests: DrillBests = pageBests): Promise<{ ok: true; game: GameDef } | { ok: false; error: string }> {
  const a = await link.tutorDeck({ tutor, game: g.id });
  if (!a) return { ok: false, error: "Workbench can't be reached" };
  if (a.status === "error") return { ok: false, error: a.message };
  const r = drillGame(drillKey(tutor, g.id), a.deck, bests);
  if (!r.ok) return { ok: false, error: `${g.deck}: ${r.error}` };
  // The manifest's title is the one the window showed.
  return { ok: true, game: { ...r.game, title: g.title } };
}

/** A part of the menu under the sessions, for an extra the manifest names. */
interface Section {
  root: HTMLElement;
  /** The window opened. */
  opened(): void;
}

/** The word of the day's card. */
function wordCard(w: WordOfDay): HTMLElement[] {
  const head = el("p", "word");
  head.append(el("b", "", w.word), el("span", "kind", w.kind));
  const parts = [head, el("p", "meaning", w.meaning)];
  if (w.example) {
    const ex = el("p", "example");
    ex.append(el("span", "es", w.example), el("span", "en", w.exampleEn));
    parts.push(ex);
  }
  if (w.note) parts.push(el("p", "note", w.note));
  return parts;
}

/** The word of the day (`word-of-day`): asked for when the window opens on a new day,
 *  or when there's none yet. `level` hears the learner's level, for the subtitle. */
function wordOfDay(link: Link, name: () => string, level: (text: string | null) => void): Section {
  const body = el("div", "body");
  const again = el("button", "again", "try again");
  again.type = "button";
  const root = el("section", "wotd");
  root.append(el("h3", "", "Palabra del día"), body);

  let info: SpanishInfo | null = null;
  let day = "";
  let asking = false;

  function paint(): void {
    if (asking && !info?.word) {
      body.replaceChildren(el("p", "muted", `${name()} is thinking of a word…`));
    } else if (info?.word) {
      body.replaceChildren(...wordCard(info.word));
    } else {
      const why = info?.wordError ?? "Workbench can't be reached";
      body.replaceChildren(el("p", "muted", `No word today: ${why}.`), again);
    }
  }

  async function ask(): Promise<void> {
    if (asking) return;
    asking = true;
    day = today();
    paint();
    const a = await link.spanish({ today: day, word: true });
    asking = false;
    if (a?.status === "ok") info = a.result;
    else info = { ...(info ?? { projectId: null, projectName: null, level: null }), word: null, wordError: a?.status === "error" ? a.message : null };
    level(info.level);
    paint();
  }

  again.onclick = () => void ask();
  return {
    root,
    opened() {
      if (day !== today() || (!info?.word && !asking)) void ask();
      else paint();
    },
  };
}

/** The sections each extra adds, by the extra's name. */
const EXTRAS: Record<string, (link: Link, name: () => string, level: (text: string | null) => void) => Section> = {
  [WORD_OF_DAY]: wordOfDay,
};

interface TutorWindow {
  box: HTMLElement;
  /** Opened: back to the session that was open while it goes on, else the menu. */
  show(): void;
  /** Closed: the session goes on, a sitting stops. */
  hide(): void;
  update(snapshot: RemoteSnapshot): void;
}

function createTutorWindow(root: HTMLElement, link: Link, run: RunCommand, id: string, hooks: TutorHooks, closeAll: () => void): TutorWindow {
  const tutor = () => hooks.tutor(id);
  const name = () => tutor()?.manifest.name ?? id;

  const close = el("button", "close", "✕");
  close.title = "close (Esc)";
  const back = el("button", "back", "← menu");
  back.title = "back to the menu; the session goes on";
  const title = el("h2");
  const sub = el("span", "sub");
  const head = el("header");
  head.append(back, title, sub, close);

  // The menu: the sessions, then the extras' sections.
  const resume = el("button", "option resume");
  const carryOn = el("button", "option resume");
  const cards = el("button", "option");
  cards.append(el("b", "", "Review Cards"), el("span", "", "the cards due, without a lesson"));
  const options = el("div", "options");
  const msg = el("p", "msg");
  const sections = el("div", "sections");
  const gameList = el("div", "games-list");
  const gamesRoot = el("section", "games");
  gamesRoot.append(el("h3", "", "Games"), gameList);
  const sheetOpt = el("button", "option sheet-opt");
  const side = el("div", "side");
  side.append(options, msg, sections, gamesRoot);
  const exercise = createExercisePanel({
    tutor: id,
    run,
    open: (path) => {
      const t = tutor();
      return !!t && link.send({ type: "openFile", projectId: t.projectId, path });
    },
  });
  const dash = createDashboardView({
    review: () => openReview(),
    read: (r) => {
      showView("reader");
      void reader.open(id, [r.date, r.title].filter(Boolean).join(" · "), r.path!);
    },
  });
  const board = el("div", "board-side");
  board.append(exercise.root, dash.root);
  const menu = el("div", "menu");
  menu.append(side, board);
  const reader = createReader(link);

  // A session.
  const status = el("p", "status");
  const lessonRoot = el("section");
  lessonRoot.id = "lesson";
  const sheetBar = el("button", "sheet-bar");
  const session = el("div", "session");
  session.append(status, sheetBar, lessonRoot);
  const panel = createPanel(lessonRoot, link, () => toMenu(), name);

  const reviewRoot = el("section");
  const review = createReview(reviewRoot, reviewClient(id, run), () => toMenu());

  const sheetView = createSheetView({ tutor: id, handIn });
  const box = el("div", "window");
  box.append(head, menu, session, reviewRoot, reader.root, sheetView.root);
  for (const b of [close, back, resume, carryOn, cards, sheetOpt, sheetBar]) b.type = "button";

  let isOpen = false;
  let snap: RemoteSnapshot | null = null;
  /** The manifest the menu was built from, as a key. */
  let built = "";
  let starts: { button: HTMLButtonElement; session: TutorSession }[] = [];
  let games: { button: HTMLButtonElement; game: TutorGame }[] = [];
  /** The game whose deck is on its way. */
  let loading: string | null = null;
  let extras: Section[] = [];
  /** The learner's level, from the word of the day. */
  let level: string | null = null;
  /** Where the dashboard says you left off. */
  let left: ReturnType<typeof resumeOf> = null;
  /** The session request on its way. */
  let pending: { requestId: string; at: number } | null = null;
  /** The session open in the window. */
  let openId: string | null = null;
  /** The tutor's session going at the last snapshot: when it ends, the dashboard is asked again. */
  let goingId: string | null = null;
  /** The answer sheet in the repo, once read; `sheetText` is its file as read. */
  let sheet: Sheet | null = null;
  let sheetText = "";
  let sheetError: string | null = null;
  let sheetTimer: ReturnType<typeof setInterval> | null = null;

  function say(text: string, error = false): void {
    msg.textContent = text;
    msg.classList.toggle("error", error);
  }

  /** The menu and the sections from the manifest, when it changed. */
  function build(t: RemoteTutor): void {
    const key = JSON.stringify([t.projectName, t.manifest]);
    if (key === built) return;
    built = key;
    const m = t.manifest;
    box.style.setProperty("--tutor", tutorSprite(m.sprite).color);
    const main = defaultSession(m);
    starts = m.sessions.map((s) => {
      const button = el("button", s === main ? "option main" : "option");
      button.type = "button";
      button.dataset.session = s.id;
      button.append(el("b", "", s.label));
      const hint = sessionHint(s, t.projectName);
      if (hint) button.append(el("span", "", hint));
      button.onclick = () => start(s);
      return { button, session: s };
    });
    cards.hidden = !(m.commands.due && m.commands.grade);
    options.replaceChildren(resume, carryOn, sheetOpt, ...starts.map((s) => s.button), cards);
    exercise.root.hidden = !m.commands.test;
    dash.root.hidden = !m.commands.dashboard;
    board.hidden = !m.commands.test && !m.commands.dashboard;
    box.classList.toggle("has-board", !board.hidden);
    dash.canReview(!!(m.commands.due && m.commands.grade));
    extras = m.extras.flatMap((x) => (EXTRAS[x] ? [EXTRAS[x](link, name, (l) => ((level = l), paintHead()))] : []));
    sections.replaceChildren(...extras.map((x) => x.root));
    if (isOpen) for (const x of extras) x.opened();
    games = m.games.map((g) => {
      const button = el("button", "option");
      button.type = "button";
      button.dataset.game = g.id;
      button.onclick = () => void play(g);
      return { button, game: g };
    });
    gameList.replaceChildren(...games.map((g) => g.button));
    gamesRoot.hidden = !games.length;
  }

  /** Each game's line, with its best as it is now. */
  function paintGames(): void {
    for (const { button, game } of games) {
      button.replaceChildren(el("b", "", game.title), el("span", "", loading === game.id ? "fetching the deck…" : gameHint(game, pageBests.get(drillKey(id, game.id)))));
      button.disabled = !tutor() || !!loading;
    }
  }

  /** Fetches a game's deck and plays it. */
  async function play(g: TutorGame): Promise<void> {
    if (loading) return;
    loading = g.id;
    say("");
    paintGames();
    const r = await loadDrill(link, id, g);
    loading = null;
    paintGames();
    if (!r.ok) return say(`Can't play ${g.title}: ${r.error}.`, true);
    if (!isOpen) return;
    hooks.play(r.game);
  }

  function paintHead(): void {
    const t = tutor();
    title.textContent = name();
    sub.textContent = [t?.manifest.role, level].filter(Boolean).join(" · ");
  }

  function paintMenu(): void {
    const t = tutor();
    if (t) build(t);
    paintHead();
    const going = hooks.current(id);
    resume.hidden = !going;
    if (going) resume.replaceChildren(el("b", "", "↩ Back to your lesson"), el("span", "", `${titleOf(going)} · ${phaseText(going)}`));
    carryOn.hidden = !left || !!going;
    if (left) carryOn.replaceChildren(el("b", "", `↪ Carry on: ${left.session.label}`), el("span", "", left.label));
    paintSheet();
    for (const s of starts) s.button.disabled = !t || !!pending;
    carryOn.disabled = !t || !!pending;
    cards.disabled = !t;
    paintGames();
    if (!t) say(`${name()} isn't in the office any more: their project's .workbench/tutor.json is gone or can't be used.`, true);
  }

  /** Asks the tutor's `dashboard`, if they have one: the classroom dashboard, where you
   *  left off and the exercise in hand. */
  async function askDashboard(): Promise<void> {
    const t = tutor();
    if (!t?.manifest.commands.dashboard) return;
    dash.loading();
    const a = await run(id, "dashboard", {});
    const now = tutor();
    left = a.ok && now ? resumeOf(a.value, now.manifest) : null;
    if (a.ok) {
      const d = readDashboard(a.value);
      dash.show(d);
      exercise.set(d.exercise);
    } else dash.failed(a.error);
    if (isOpen && !menu.hidden) paintMenu();
  }

  /** The sheet's line in the menu and its bar over the session. */
  function paintSheet(): void {
    sheetOpt.hidden = !sheet && !sheetError;
    sheetOpt.disabled = !sheet;
    if (sheet) sheetOpt.replaceChildren(el("b", "", `📝 Answer sheet: ${sheet.title}`), el("span", "", `${sheet.tasks.length} task${sheet.tasks.length === 1 ? "" : "s"} from ${name()}`));
    else if (sheetError) sheetOpt.replaceChildren(el("b", "", "📝 An answer sheet that can't be shown"), el("span", "", sheetError));
    sheetBar.hidden = !sheet;
    if (sheet) sheetBar.textContent = `📝 ${name()} handed you a sheet: ${sheet.title}. Open it`;
  }

  /** The sheet handed in last, as its file read: kept hidden until the file changes. */
  const handedKey = `wb-office-sheet-handed:${id}`;
  const handed = (): string => {
    try {
      return localStorage.getItem(handedKey) ?? "";
    } catch {
      return "";
    }
  };

  /** Reads the answer sheet, if the lesson wrote one. */
  async function askSheet(): Promise<void> {
    if (!tutor()) return;
    const a = await link.tutorFile({ tutor: id, path: SHEET_PATH });
    if (!a) return;
    const text = a.status === "ok" ? a.text : "";
    if (a.status === "ok" && text === sheetText && (sheet || sheetError)) return;
    sheetText = text;
    sheet = null;
    sheetError = null;
    if (a.status === "error") sheetError = a.message;
    else if (a.status === "ok" && text !== handed()) {
      const r = readSheet(text);
      if (r.ok) sheet = r.sheet;
      else sheetError = r.error;
    }
    if (sheet) sheetView.show(sheet);
    // Showing a sheet that's gone: back to the menu.
    if (!sheet && !sheetView.root.hidden) toMenu();
    paintSheet();
  }

  /** Hand in: every answer, as one prompt to the tutor's session going, or a new one. */
  function handIn(s: Sheet, text: string): boolean {
    const going = hooks.current(id);
    if (going) {
      if (!link.send({ type: "prompt", instanceId: going.id, text })) return false;
      openId = going.id;
      showView("session");
    } else if (!startWith(text)) return false;
    try {
      localStorage.setItem(handedKey, sheetText);
      localStorage.removeItem(draftKey(id, s.id));
    } catch {
      // Then the sheet shows again until the lesson deletes it.
    }
    sheet = null;
    paintSheet();
    return true;
  }

  function paintSession(): void {
    const it = openId ? (snap?.instances.find((i) => i.id === openId) ?? null) : null;
    panel.show(isOpen && it ? { worker: null, instance: it, since: null } : null);
    if (pending) {
      const rec = snap?.created.find((c) => c.requestId === pending!.requestId);
      status.textContent = rec ? createStatus(rec) : Date.now() - pending.at > SLOW_MS ? "No answer from Workbench yet…" : `${name()} is opening a session…`;
    } else status.textContent = it ? "" : openId ? "The session isn't here any more." : "";
    status.hidden = !status.textContent;
  }

  function showView(which: "menu" | "session" | "review" | "reader" | "sheet"): void {
    menu.hidden = which !== "menu";
    session.hidden = which !== "session";
    reviewRoot.hidden = which !== "review";
    reader.root.hidden = which !== "reader";
    sheetView.root.hidden = which !== "sheet";
    back.hidden = which === "menu";
    if (which !== "review") review.stop();
    root.classList.toggle("in-session", which === "session" || which === "reader" || which === "sheet");
    if (which === "menu") {
      panel.show(null);
      paintMenu();
      const main = starts.find((s) => s.button.classList.contains("main"))?.button;
      if (main && !main.disabled) main.focus();
    } else paintSession();
  }

  function toMenu(): void {
    openId = null;
    pending = null;
    showView("menu");
  }

  function start(s: TutorSession): void {
    startWith(s.prompt);
  }

  /** Starts a session in the tutor's project with `prompt` (none for null). */
  function startWith(prompt: string | null): boolean {
    const t = tutor();
    if (!t) return (paintMenu(), false);
    const requestId = newRequestId();
    if (!link.send({ type: "create", requestId, projectId: t.projectId, ...(prompt !== null && { text: prompt }) })) return (say("Not connected to Workbench.", true), false);
    say("");
    pending = { requestId, at: Date.now() };
    openId = null;
    left = null;
    showView("session");
    // Says so if Workbench is slow to answer.
    setTimeout(() => isOpen && pending?.requestId === requestId && paintSession(), SLOW_MS + 100);
    return true;
  }

  /** How the request is getting on: once it has its session, that opens. */
  function follow(): void {
    if (!pending || !snap) return;
    const rec = snap.created.find((c) => c.requestId === pending!.requestId);
    if (!rec) return;
    if (rec.state === "failed") {
      pending = null;
      showView("menu");
      return say(createStatus(rec), true);
    }
    if (rec.instanceId && snap.instances.some((i) => i.id === rec.instanceId)) {
      openId = rec.instanceId;
      pending = null;
    }
  }

  function openReview(): void {
    showView("review");
    review.start();
  }
  cards.onclick = openReview;
  resume.onclick = () => {
    const going = hooks.current(id);
    if (!going) return paintMenu();
    openId = going.id;
    showView("session");
  };
  carryOn.onclick = () => left && start(left.session);
  sheetOpt.onclick = sheetBar.onclick = () => sheet && showView("sheet");
  back.onclick = toMenu;
  close.onclick = closeAll;

  return {
    box,
    show() {
      isOpen = true;
      say("");
      const it = openId ? snap?.instances.find((i) => i.id === openId) : undefined;
      if (!pending && !it?.live) openId = null;
      showView(pending || openId ? "session" : "menu");
      for (const x of extras) x.opened();
      void askDashboard();
      void askSheet();
      if (sheetTimer === null) sheetTimer = setInterval(() => void askSheet(), SHEET_POLL_MS);
    },
    hide() {
      isOpen = false;
      panel.show(null);
      review.stop();
      if (sheetTimer !== null) clearInterval(sheetTimer);
      sheetTimer = null;
    },
    update(s) {
      snap = s;
      // One of the tutor's sessions ended: the dashboard has news.
      const going = hooks.current(id)?.id ?? null;
      const ended = goingId !== null && going === null;
      goingId = going;
      if (!isOpen) return;
      if (ended) void askDashboard();
      follow();
      if (!session.hidden) paintSession();
      else if (!menu.hidden) paintMenu();
    },
  };
}

export function createTutorOverlay(root: HTMLElement, link: Link, hooks: TutorHooks): TutorOverlay {
  const run = runOn(link);
  const windows = new Map<string, TutorWindow>();
  let shown: TutorWindow | null = null;
  let snap: RemoteSnapshot | null = null;

  const overlay: TutorOverlay = {
    get open() {
      return !!shown;
    },
    show(id) {
      if (shown) overlay.close();
      let w = windows.get(id);
      if (!w) {
        w = createTutorWindow(root, link, run, id, hooks, () => overlay.close());
        windows.set(id, w);
        if (snap) w.update(snap);
      }
      shown = w;
      root.replaceChildren(w.box);
      root.hidden = false;
      w.show();
    },
    close() {
      if (!shown) return;
      shown.hide();
      shown = null;
      root.hidden = true;
      hooks.closed();
    },
    update(s) {
      snap = s;
      for (const w of windows.values()) w.update(s);
    },
  };
  // A click on the dimmed office round the window closes it.
  root.addEventListener("click", (e) => {
    if (e.target === root) overlay.close();
  });
  root.hidden = true;
  return overlay;
}
