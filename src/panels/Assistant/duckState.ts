// The desktop's view of Duck (step A3): one subscription to the Duck Protocol,
// shared by the title-bar button and the drawer, so the button's status light and
// the drawer's thread agree and nothing is missed while the drawer is closed.
// An external store in the house pattern (snapshots replaced, never mutated).
//
// Unread (2026-10-20): a reply that lands in a thread you aren't looking at (the
// drawer closed, another thread open, the window hidden) counts as unread there,
// with its first line as the thread's news. Opening the thread clears it. When such
// a thread finishes its turn and you're not watching the drawer, a desktop toast
// names the thread. Both persist with the drawer's prefs.
//
// Read marks follow you between machines (2026-11-25): Duck keeps each thread's
// `seen` (read up to) next to its `news` (newest reply or notice) in duck.db. A
// thread on screen here is sent as `thread.seen`, so it's read on every desktop
// and phone; a thread whose news no surface has read is unread here too, even if
// it came in while this machine was off. The counts stay this desktop's own.
//
// Like every surface it only speaks the protocol: `sync` on connect, `thread.open`
// for a thread's history, then live events. The open thread, the drawer's width
// and the queue-or-interrupt choice persist in prefs.
//
// Moving the conversation (step A7): a `goThread` for the desktop opens that
// thread, so conversation mode's next turn goes there. The words Duck brings over
// come next, as your message there, and their reply is spoken as yours would be.

import { useSyncExternalStore } from "react";
import { duckWhere, getDuck, initAssistant, onDuckSwitch } from "../../assistant";
import type { AttachmentRef } from "../../assistant/attachments";
import { notifyAlert } from "../../ipc/attention";
import { getNotificationConfig } from "../../state/notifications";
import type {
  AutopilotView,
  BackupView,
  RoutineView,
  ClientMessage,
  ConfirmRequest,
  DrawingView,
  DuckEvent,
  Effort,
  HostedServerView,
  ModeView,
  ReaderAction,
  SkillView,
  Source,
  TaskView,
  TrustView,
  TurnState,
  WaitingView,
} from "../../assistant/protocol";
import type { ReaderView } from "../../assistant/reader";
import type { ReminderView } from "../../assistant/reminders";
import type { DuckSettings } from "../../assistant/settings";
import type { Mode } from "../../assistant/trust/decide";
import type { Promotion, PromotionPreview } from "../../assistant/trust/promote";
import type { ReplayReport } from "../../assistant/trust/replay";
import type { Effect } from "../../assistant/trust/rules";
import type { DecisionRow, Spend, StoredMessage, ThreadRow } from "../../ipc/assistant";
import type { Route } from "../../assistant/routing";
import { MODE_IDS, MODES } from "../../assistant/modes";
import { getPref, setPref, type AssistantDrawerPrefs } from "../../ipc/prefs";
import { getSpeechState, initSpeech, onReplyDelta, onToolStart, onTurnEnded, onUserMessage, stopSpeaking } from "./replySpeech";
import { listenAction, type ListenRequest } from "../../assistant/listen";
import { autopilotAsk } from "./autopilotAsk";
import { hasOlder, HISTORY_PAGE, mergeHistory } from "../../assistant/historyPage";

export interface DuckState {
  /** Connected to the engine. */
  ready: boolean;
  /** The machine Duck is on when it isn't this one (fleet plan F3.1b). */
  where: string | null;
  /** Work waiting for a machine that's off (fleet plan F3.2). */
  waiting: WaitingView[];
  open: boolean;
  threads: ThreadRow[];
  /** The thread on screen; `null` = a new thread, created by the first send. */
  current: string | null;
  /** The mode a new thread starts in (step S1), picked in the drawer. */
  newMode: string;
  /** The modes a new thread can start in: the built-in ones, then yours (S2). */
  modes: ModeView[];
  /** Duck's skills (step S2). */
  skills: SkillView[];
  /** Messages of the threads opened so far. */
  messages: Record<string, StoredMessage[]>;
  /** Reply text streaming in, per thread. */
  streaming: Record<string, string>;
  /** A provisional turn's words (step V4), not kept until it stands. */
  provisional: Record<string, string>;
  states: Record<string, TurnState>;
  /** Messages sent from here that wait behind a running turn, per thread. */
  queued: Record<string, string[]>;
  asks: ConfirmRequest[];
  spend: Spend | null;
  /** Each thread's latest turn cost, USD. */
  turns: Record<string, number>;
  /** The model and effort of each thread's latest turn (step M2). */
  routing: Record<string, Route>;
  error: string | null;
  prefs: AssistantDrawerPrefs;
  /** Duck's own settings (step W2), as the engine has them; null until synced. */
  settings: DuckSettings | null;
  /** The trust engine's state (step T1); null until synced, or if it didn't load. */
  trust: TrustView | null;
  /** The decision log pages loaded so far, newest first, and whether more exist. */
  decisions: DecisionRow[];
  decisionsMore: boolean;
  /** The trust replay (step T2): running (judged `done` of `of`), or its report. */
  replay: { running: boolean; done: number; of: number; report: ReplayReport | null } | null;
  /** Often-approved patterns to promote (step T3), the diff shown for one, and
   *  what the last promotion did. */
  promotions: Promotion[];
  promotionPreview: PromotionPreview | null;
  promoted: { key: string; text: string } | null;
  /** How long turns took per mode and brain (step D3), once asked for. */
  timings: string[] | null;
  /** The stdio MCP servers Duck could host (step B2), once asked for. */
  hosted: HostedServerView[] | null;
  /** Duck's worker tasks (step D1), newest first. */
  tasks: TaskView[];
  /** The autopilots not stopped (step P1). */
  autopilots: AutopilotView[];
  /** Duck's routines and its backup (step L4). */
  routines: RoutineView[];
  backup: BackupView | null;
  /** What's being read aloud (step V3), or null. */
  reader: ReaderView | null;
  /** The open reminders (step H8), what's wrong with their file, and a count that
   *  goes up each time one comes up (the widget pulses). */
  reminders: ReminderView[];
  remindersProblem: string | null;
  remindersPulse: number;
  /** Replies not seen yet, per thread. */
  unread: Record<string, number>;
  /** Each thread's latest reply, its first line. */
  news: Record<string, string>;
  /** Text a card put in the message box (L3's "ask for changes"), by a counter. */
  fill: { text: string; seq: number } | null;
  /** Drawings seen so far (step G3), by id. */
  drawings: Record<string, DrawingView>;
  /** The drawing the drawer's canvas shows, and which version; null: closed. */
  canvas: { id: string; n: number | null } | null;
  /** Versions' SVGs as the engine rendered them, by `id:n`; a string starting
   *  with "!" is why there's none. */
  svgs: Record<string, string>;
}

export const DEFAULT_DRAWER: AssistantDrawerPrefs = {
  width: 440,
  threadId: null,
  interrupt: false,
  avatar: { show: true, ink: "color", chars: "classic", cols: 72, fps: 20 },
};

let state: DuckState = {
  ready: false,
  where: null,
  waiting: [],
  open: false,
  threads: [],
  current: null,
  newMode: "assistant",
  // The built-in ones until the engine sends the list.
  modes: MODE_IDS.map((m) => ({ id: m, title: MODES[m].title, about: MODES[m].about, own: false })),
  skills: [],
  messages: {},
  streaming: {},
  provisional: {},
  states: {},
  queued: {},
  asks: [],
  spend: null,
  turns: {},
  routing: {},
  error: null,
  prefs: DEFAULT_DRAWER,
  settings: null,
  trust: null,
  decisions: [],
  decisionsMore: false,
  replay: null,
  promotions: [],
  promotionPreview: null,
  promoted: null,
  timings: null,
  hosted: null,
  tasks: [],
  autopilots: [],
  routines: [],
  backup: null,
  reader: null,
  reminders: [],
  remindersProblem: null,
  remindersPulse: 0,
  unread: {},
  news: {},
  fill: null,
  drawings: {},
  canvas: null,
  svgs: {},
};
const listeners = new Set<() => void>();
/** A send with no thread is waiting for the engine to name the new one. */
let adopting = false;
/** Threads whose provisional turn's reply is already being spoken. */
const spokenEarly = new Set<string>();
/** The thread Duck just moved the conversation into (A7). */
let movedInto: string | null = null;

function set(patch: Partial<DuckState>): void {
  state = { ...state, ...patch };
  for (const l of listeners) l();
}

function subscribe(cb: () => void): () => void {
  listeners.add(cb);
  return () => {
    listeners.delete(cb);
  };
}

export const subscribeDuck = subscribe;
export const getDuckState = (): DuckState => state;

export function useDuckState(): DuckState {
  return useSyncExternalStore(subscribe, getDuckState);
}

function post(msg: ClientMessage): void {
  getDuck()?.send(msg);
}

function savePrefs(patch: Partial<AssistantDrawerPrefs>): void {
  const prefs = { ...state.prefs, ...patch };
  set({ prefs });
  void setPref("assistantDrawer", prefs);
}

/** You can see this thread: the drawer is open on it, in a visible window. */
function onScreen(threadId: string): boolean {
  return state.open && state.current === threadId && document.visibilityState === "visible";
}

/** Every thread read: the unread counts (the overview's button, and the Duck
 *  button's dot) go. The news lines stay, no longer bold. */
/** Take a task off the waiting queue (fleet plan F3.2). */
export function dropWaiting(id: string): void {
  post({ type: "waiting.drop", id });
}

export function clearUnread(): void {
  for (const t of state.threads) markRead(t);
  set({ unread: {} });
  savePrefs({ unread: {} });
}

/** Tell Duck a thread is read up to its newest news, for every surface. */
function markRead(t: ThreadRow | undefined): void {
  if (t?.news && t.news > (t.seen ?? 0)) post({ type: "thread.seen", threadId: t.id, at: t.news });
}

/** The thread is on screen now: nothing in it is unread, here or anywhere. */
function seen(threadId: string | null): void {
  if (!threadId || !onScreen(threadId)) return;
  markRead(state.threads.find((t) => t.id === threadId));
  if (!state.unread[threadId]) return;
  const unread = { ...state.unread };
  delete unread[threadId];
  set({ unread });
  savePrefs({ unread });
}

/** Duck's read marks, as a thread list brings them: what was read on another
 *  surface is read here, and news no surface read is unread here. */
function reconcileRead(): void {
  let unread: Record<string, number> | null = null;
  for (const t of state.threads) {
    if (t.news === undefined) continue;
    const fresh = t.news > (t.seen ?? 0);
    if (!fresh && state.unread[t.id]) {
      unread ??= { ...state.unread };
      delete unread[t.id];
    } else if (fresh && !state.unread[t.id] && !onScreen(t.id)) {
      unread ??= { ...state.unread };
      unread[t.id] = 1;
    }
  }
  if (unread) {
    set({ unread });
    savePrefs({ unread });
  }
  seen(state.current);
}

/** A reply's first line with text, for the news. */
function firstLine(m: StoredMessage): string {
  const line = userText(m)
    .split("\n")
    .map((l) => l.replace(/^[#>*\s-]+/, "").trim())
    .find(Boolean);
  return line ? (line.length > 160 ? `${line.slice(0, 159)}…` : line) : "";
}

/** Threads whose turn put news there while you weren't looking: toast at its end. */
const toastAtEnd = new Set<string>();

function noteReply(m: StoredMessage): void {
  const line = firstLine(m);
  if (!line) return;
  const news = { ...state.news, [m.threadId]: line };
  if (onScreen(m.threadId)) {
    set({ news });
    savePrefs({ news });
    seen(m.threadId);
    return;
  }
  // One per turn: a turn's replies between tool calls are one piece of news.
  const first = !toastAtEnd.has(m.threadId);
  const unread = first ? { ...state.unread, [m.threadId]: (state.unread[m.threadId] ?? 0) + 1 } : state.unread;
  set({ news, unread });
  savePrefs({ news, unread });
  toastAtEnd.add(m.threadId);
}

function toastIfAway(threadId: string): void {
  if (!toastAtEnd.delete(threadId) || onScreen(threadId)) return;
  // Watching the drawer on another thread: its line under the header says it.
  if (state.open && document.hasFocus()) return;
  if (!getNotificationConfig().desktop) return;
  const title = state.threads.find((t) => t.id === threadId)?.title || "a thread";
  void notifyAlert(`Duck · ${title}`, state.news[threadId] ?? "news").catch(() => {});
}

function onEvent(e: DuckEvent): void {
  switch (e.type) {
    case "threads": {
      set({ threads: e.threads });
      // First connect: reopen the thread from last time, else the latest.
      if (!state.ready) {
        set({ ready: true });
        const saved = e.threads.find((t) => t.id === state.prefs.threadId);
        openThread((saved ?? e.threads[0])?.id ?? null);
      }
      reconcileRead();
      break;
    }
    case "thread": {
      const known = state.threads.some((t) => t.id === e.thread.id);
      const threads = [
        e.thread,
        ...state.threads.filter((t) => t.id !== e.thread.id),
      ];
      set({ threads: threads.sort((a, b) => b.updated - a.updated) });
      if (!known && adopting && state.current === null) {
        adopting = false;
        set({ messages: { ...state.messages, [e.thread.id]: [] } });
        openThread(e.thread.id);
      }
      reconcileRead();
      break;
    }
    case "threadDeleted": {
      const id = e.threadId;
      const drop = <T>(r: Record<string, T>) => {
        const rest = { ...r };
        delete rest[id];
        return rest;
      };
      const threads = state.threads.filter((t) => t.id !== id);
      set({
        threads,
        messages: drop(state.messages),
        unread: drop(state.unread),
        news: drop(state.news),
        streaming: drop(state.streaming),
        states: drop(state.states),
        queued: drop(state.queued),
        turns: drop(state.turns),
        asks: state.asks.filter((a) => a.threadId !== id),
      });
      savePrefs({ unread: state.unread, news: state.news });
      // The open thread went: show the next most recent, or a new one.
      if (state.current === id) openThread(threads[0]?.id ?? null);
      break;
    }
    case "history":
      // A page comes a message per frame; its last says `end`.
      if (e.threadId === asking && (e.end || e.more === undefined)) asking = null;
      set({
        // A page (newest first) folds into what's had; a whole history replaces it.
        messages: {
          ...state.messages,
          [e.threadId]: e.more === undefined ? e.messages : mergeHistory(state.messages[e.threadId], e.messages, e.before),
        },
        states: { ...state.states, [e.threadId]: e.state },
      });
      break;
    case "provisional":
      set({ provisional: { ...state.provisional, [e.threadId]: e.text } });
      // Its reply is spoken from the start, not from when the turn stands.
      if (e.threadId === state.current) {
        spokenEarly.add(e.threadId);
        onUserMessage(
          { threadId: e.threadId, seq: -1, ts: Date.now(), role: "user", content: [{ type: "text", text: e.text }], source: e.source },
          e.text,
        );
      }
      break;
    case "withdrawn":
      set({
        provisional: { ...state.provisional, [e.threadId]: "" },
        streaming: { ...state.streaming, [e.threadId]: "" },
      });
      if (spokenEarly.delete(e.threadId)) stopSpeaking();
      break;
    case "goThread":
      if (e.surface !== "desktop" || !state.threads.some((t) => t.id === e.threadId)) break;
      movedInto = e.threadId;
      if (document.visibilityState === "visible") set({ open: true });
      openThread(e.threadId);
      break;
    case "message": {
      const m = e.message;
      const have = state.messages[m.threadId];
      const patch: Partial<DuckState> = {};
      // A provisional turn stood: its message is the one kept now.
      const early = m.role === "user" && spokenEarly.delete(m.threadId);
      if (m.role === "user" && state.provisional[m.threadId])
        patch.provisional = { ...state.provisional, [m.threadId]: "" };
      if (have && !have.some((x) => x.seq === m.seq))
        patch.messages = { ...state.messages, [m.threadId]: [...have, m] };
      if (m.role === "assistant") patch.streaming = { ...state.streaming, [m.threadId]: "" };
      // Spoken replies (V2): a message of yours decides whether its reply is spoken.
      // Only the open thread: a thread Duck splits off carries your source too.
      if (m.role === "user" && m.threadId === state.current && !early) {
        onUserMessage(m, userText(m), movedInto === m.threadId);
        movedInto = null;
      }
      // A queued message of ours has started its turn.
      const waiting = state.queued[m.threadId];
      if (m.role === "user" && waiting?.length) {
        const text = userText(m);
        const i = waiting.indexOf(text);
        if (i >= 0)
          patch.queued = {
            ...state.queued,
            [m.threadId]: waiting.filter((_, j) => j !== i),
          };
      }
      // Bump the thread to the top of the list; a reply or notice is its news.
      const t = state.threads.find((x) => x.id === m.threadId);
      const isNews = m.role === "assistant" || m.role === "notice";
      if (t && (t.updated < m.ts || (isNews && (t.news ?? 0) < m.ts)))
        patch.threads = [
          { ...t, updated: Math.max(t.updated, m.ts), ...(isNews && { news: m.ts }) },
          ...state.threads.filter((x) => x.id !== m.threadId),
        ];
      set(patch);
      // After the bump: a reply landing on screen is read with its news.
      if (m.role === "assistant") noteReply(m);
      break;
    }
    case "delta":
      onReplyDelta(e.threadId, e.text);
      set({
        streaming: {
          ...state.streaming,
          [e.threadId]: (state.streaming[e.threadId] ?? "") + e.text,
        },
      });
      break;
    case "turnState": {
      const patch: Partial<DuckState> = {
        states: { ...state.states, [e.threadId]: e.state },
      };
      if (e.state === "idle") {
        patch.streaming = { ...state.streaming, [e.threadId]: "" };
        // Nothing waits behind an idle thread (a stop clears the queue).
        patch.queued = { ...state.queued, [e.threadId]: [] };
      }
      set(patch);
      if (e.state === "idle" || e.state === "waiting") onTurnEnded(e.threadId);
      if (e.state === "idle") toastIfAway(e.threadId);
      break;
    }
    case "tool":
      // What Duck wrote before the call ("Checking api.") is said now, not after it.
      if (e.phase === "start") onToolStart(e.threadId);
      break;
    case "confirm":
      set({
        asks: [
          ...state.asks.filter((a) => a.toolUseId !== e.request.toolUseId),
          e.request,
        ],
      });
      break;
    case "confirmed":
      set({ asks: state.asks.filter((a) => a.toolUseId !== e.toolUseId) });
      break;
    case "spend":
      set({ spend: e.spend, turns: e.turns });
      break;
    case "routing":
      set({ routing: { ...state.routing, [e.threadId]: { brain: e.brain, effort: e.effort, backend: e.backend } } });
      break;
    case "settings":
      set({ settings: e.settings });
      break;
    case "trust":
      set({ trust: e.trust });
      break;
    case "decisions": {
      // A first page replaces the list; an older page goes after it.
      const kept = e.before === null ? [] : state.decisions.filter((d) => d.id >= e.before!);
      set({ decisions: [...kept, ...e.rows], decisionsMore: e.more });
      break;
    }
    case "decision":
      set({ decisions: [e.row, ...state.decisions.filter((d) => d.id !== e.row.id)] });
      break;
    case "tasks":
      set({ tasks: e.tasks });
      break;
    case "drawing": {
      const prev = state.drawings[e.drawing.id];
      const patch: Partial<DuckState> = { drawings: { ...state.drawings, [e.drawing.id]: e.drawing } };
      // Asked for here: the canvas shows its newest version, and the drawer opens.
      if (e.open === "desktop" && e.drawing.versions.length > (prev?.versions.length ?? 0)) {
        patch.canvas = { id: e.drawing.id, n: null };
        if (document.visibilityState === "visible") patch.open = true;
        post({ type: "canvas", surface: "desktop", drawingId: e.drawing.id });
      } else if (state.canvas?.id === e.drawing.id && state.canvas.n !== null && !e.drawing.versions.some((v) => v.n === state.canvas?.n))
        patch.canvas = { id: e.drawing.id, n: null };
      set(patch);
      break;
    }
    case "drawingSvg":
      set({ svgs: { ...state.svgs, [`${e.drawingId}:${e.n}`]: e.svg ?? `!${e.error ?? "it didn't render"}` } });
      break;
    case "reader":
      set({ reader: e.reader });
      break;
    case "waiting":
      set({ waiting: e.items });
      break;
    case "reminders":
      set({
        reminders: e.reminders,
        remindersProblem: e.problem,
        ...(e.pulse && { remindersPulse: state.remindersPulse + 1 }),
      });
      break;
    case "autopilots":
      set({ autopilots: e.autopilots });
      break;
    case "routines":
      set({ routines: e.routines, backup: e.backup });
      break;
    case "skills":
      set({ skills: e.skills, modes: e.modes });
      break;
    case "replay":
      set({ replay: { running: !e.report, done: e.done, of: e.of, report: e.report } });
      break;
    case "promotions":
      set({ promotions: e.promotions });
      break;
    case "promotionPreview":
      set({ promotionPreview: e.preview });
      break;
    case "promoted":
      set({ promoted: { key: e.key, text: e.text }, promotionPreview: null });
      break;
    case "timings":
      set({ timings: e.lines });
      break;
    case "hosted":
      set({ hosted: e.servers });
      break;
    case "error":
      asking = null;
      // A failed replay is over; its error shows like any other.
      set({ error: e.message, replay: state.replay?.running ? { ...state.replay, running: false } : state.replay });
      break;
  }
}

function userText(m: StoredMessage): string {
  return Array.isArray(m.content)
    ? (m.content as { type: string; text?: string }[])
        .filter((b) => b.type === "text")
        .map((b) => b.text ?? "")
        .join("\n")
    : String(m.content);
}

let connecting: Promise<void> | null = null;

/** Connect to Duck once (the engine starts with the app; this waits for it). */
export function connectDuck(): Promise<void> {
  connecting ??= (async () => {
    const prefs = await getPref("assistantDrawer", DEFAULT_DRAWER).catch(
      () => DEFAULT_DRAWER,
    );
    set({ prefs: { ...DEFAULT_DRAWER, ...prefs }, unread: prefs.unread ?? {}, news: prefs.news ?? {} });
    // Back in view (the window shown again): the open thread is read.
    document.addEventListener("visibilitychange", () => seen(state.current));
    await initAssistant();
    const duck = getDuck();
    if (!duck) {
      connecting = null;
      return;
    }
    duck.subscribe(onEvent);
    set({ where: duckWhere() });
    // Duck moved to another machine, or back here: what was shown was the other
    // engine's, so start over from its sync.
    onDuckSwitch((where) => {
      set({
        where,
        ready: false,
        threads: [],
        current: null,
        messages: {},
        streaming: {},
        provisional: {},
        states: {},
        queued: {},
        asks: [],
        turns: {},
        routing: {},
        error: null,
        waiting: [],
      });
      duck.send({ type: "sync" });
    });
    duck.send({ type: "sync" });
  })();
  return connecting;
}

// ── actions ─────────────────────────────────────────────────────────────────

export function setDrawerOpen(open: boolean): void {
  set({ open });
  seen(state.current);
}

export function toggleDrawer(): void {
  setDrawerOpen(!state.open);
}

/** Show a thread (loading its history the first time), or `null` for a new one. */
export function openThread(threadId: string | null): void {
  adopting = false;
  set({ current: threadId, error: null, ...(threadId === null && { newMode: "assistant" as const }) });
  if (threadId) {
    // The newest page, a message at a time; older ones come as you scroll up (`loadOlder`).
    if (!state.messages[threadId]) {
      asking = threadId;
      post({ type: "thread.open", threadId, limit: HISTORY_PAGE });
    }
    post({ type: "thread.view", surface: "desktop", threadId });
    savePrefs({ threadId });
    seen(threadId);
  }
}

/** The thread whose page is still coming in, so the next one waits for it. */
let asking: string | null = null;

/** Ask for the page before the oldest message shown of `threadId`, once the one
 *  coming in has. */
export function loadOlder(threadId: string): void {
  const have = state.messages[threadId];
  if (!hasOlder(have) || asking === threadId) return;
  const before = have[0].seq;
  asking = threadId;
  post({ type: "thread.open", threadId, before, limit: HISTORY_PAGE });
}

/** True while a reply is being made (not parked on a confirmation). */
export const isRunning = (threadId: string): boolean => {
  const s = state.states[threadId] ?? "idle";
  return s !== "idle" && s !== "waiting";
};

/** True while the thread has a turn running or parked. */
export const isBusy = (threadId: string | null): boolean =>
  !!threadId && (state.states[threadId] ?? "idle") !== "idle";

export function sendMessage(text: string, effort?: Effort, source: Source = "desktop", attachments?: AttachmentRef[]): void {
  const threadId = state.current;
  set({ error: null });
  if (threadId && isBusy(threadId)) {
    // Interrupt: stop the running turn (which clears its queue), then this message
    // is the next turn. Queue: it waits its turn, shown as pending.
    if (state.prefs.interrupt) post({ type: "stop", threadId });
    set({
      queued: {
        ...state.queued,
        [threadId]: [
          ...(state.prefs.interrupt ? [] : (state.queued[threadId] ?? [])),
          text,
        ],
      },
    });
  }
  if (!threadId) adopting = true;
  post({
    type: "send",
    threadId,
    text,
    source,
    effort,
    ...(!threadId && { mode: state.newMode }),
    ...(attachments?.length && { attachments }),
  });
}

/** The mode the new thread on screen starts in (step S1). */
export function setNewMode(mode: string): void {
  set({ newMode: mode });
}

/** The mode of the thread on screen, or of the new one (step S1). */
export function currentMode(s: DuckState = state): string {
  return s.current ? (s.threads.find((t) => t.id === s.current)?.mode ?? "assistant") : s.newMode;
}

/** Conversation mode (step V4): a turn that starts now and may be withdrawn.
 *  False when it can't be (no thread yet, or one busy): then send it once it
 *  stands. */
export function sendProvisional(threadId: string | null, text: string, attachments?: AttachmentRef[]): boolean {
  if (!threadId || isBusy(threadId)) return false;
  set({ error: null });
  post({ type: "send", threadId, text, source: "voice", provisional: true, ...(attachments?.length && { attachments }) });
  return true;
}

export function commitTurn(threadId: string): void {
  post({ type: "turn.commit", threadId });
}

export function withdrawTurn(threadId: string): void {
  post({ type: "turn.withdraw", threadId });
}

/** Files dropped just after a spoken turn went (step G2). */
export function lateFiles(threadId: string, attachments: AttachmentRef[]): void {
  post({ type: "turn.files", threadId, attachments, source: "voice" });
}

/** Send to a thread other than the open one (a reply to an announcement). */
export function sendTo(threadId: string, text: string, source: Source): void {
  if (threadId === state.current) return sendMessage(text, undefined, source);
  post({ type: "send", threadId, text, source });
}

/** Compact a thread (step A6): now, or once the reply running there is over. */
export function compactThread(threadId: string): void {
  post({ type: "thread.compact", threadId });
}

/** Don't remember a thread (step L1), or do again. */
export function setThreadMemory(threadId: string, off: boolean): void {
  post({ type: "thread.memory", threadId, off });
}

/** Delete a thread (step A4); the engine refuses while a reply runs. */
export function deleteThread(threadId: string): void {
  post({ type: "thread.delete", threadId });
}

/** Keep a thread from housekeeping's clean-up of idle threads (L4), or stop. */
export function keepThread(threadId: string, keep: boolean): void {
  post({ type: "thread.keep", threadId, keep });
}

/** Pause, resume, delete or run now one of Duck's routines (L4). */
export function setRoutine(id: string, action: "pause" | "resume" | "delete" | "run"): void {
  post({ type: "routine.set", id, action });
}

/** Back Duck's data up to a new private GitHub repo (L4). */
export function createBackup(name: string): void {
  post({ type: "backup.create", name });
}

export function clearError(): void {
  set({ error: null });
}

export function stopTurn(): void {
  if (state.current) post({ type: "stop", threadId: state.current });
}

export function answer(a: ConfirmRequest, allow: boolean, choice?: string): void {
  post({
    type: "confirm",
    threadId: a.threadId,
    toolUseId: a.toolUseId,
    allow,
    ...(choice && { choice }),
  });
}

export function setDrawerWidth(width: number): void {
  savePrefs({ width });
}

export function setInterrupt(interrupt: boolean): void {
  savePrefs({ interrupt });
}

export function setAvatar(patch: Partial<AssistantDrawerPrefs["avatar"]>): void {
  savePrefs({ avatar: { ...state.prefs.avatar, ...patch } });
}

/** Change Duck's settings; the engine answers with the settings now in force. */
export function setDuckSettings(settings: Partial<DuckSettings>): void {
  post({ type: "settings.set", settings });
}

/** Duck's Do Not Disturb (V5): until a moment, or off. */
export function setDnd(until: number | null): void {
  post({ type: "dnd", until });
}

// ── trust (step T1) ─────────────────────────────────────────────────────────

/** The kill switch: pause trust (every consequential call asks), or resume it. */
export function setTrustPaused(paused: boolean): void {
  post({ type: "trust.pause", paused });
}

export function toggleTrust(): void {
  if (state.trust) setTrustPaused(!state.trust.paused);
}

export function addTrustRule(effect: Effect, pattern: string, projectId: string | null): void {
  set({ error: null });
  post({ type: "trust.rule.add", effect, pattern, projectId });
}

export function removeTrustRule(id: string): void {
  post({ type: "trust.rule.remove", id });
}

export function setTrustMode(projectId: string, mode: Mode): void {
  post({ type: "trust.mode", projectId, mode });
}

export function setFloorEntry(id: string, enabled: boolean): void {
  post({ type: "trust.floor", id, enabled });
}

/** Replay the past `days` of Claude Code tool calls through the prompt policy,
 *  the judge reading up to `judgeMax` of them. */
export function runReplay(days: number, judgeMax: number): void {
  set({ replay: { running: true, done: 0, of: 0, report: null } });
  post({ type: "trust.replay", days, judgeMax });
}

/** Show what promoting `key` to Claude Code's allow list would write (T3). */
export function previewPromotion(key: string): void {
  set({ error: null, promotionPreview: null });
  post({ type: "trust.promotion.preview", key });
}

export function closePromotionPreview(): void {
  set({ promotionPreview: null });
}

/** Promote `key`: to Claude Code's list over the previewed `before`, or as a rule. */
export function promote(key: string, to: "claude" | "rule", before: string | null = null): void {
  set({ error: null });
  post({ type: "trust.promote", key, to, before });
}

export function dismissPromotion(key: string): void {
  post({ type: "trust.promotion.dismiss", key });
}

/** Ask how long turns took per mode and brain (step D3). */
export function loadTimings(): void {
  post({ type: "timings.get" });
}

/** Ask for the stdio MCP servers Duck could host (step B2); `refresh` lists that
 *  server's tools again, starting it. */
export function loadHosted(refresh?: string): void {
  post({ type: "hosted.get", ...(refresh && { refresh }) });
}

/** The newest page of the decision log (`null`), or the page before an id. */
export function loadDecisions(before: number | null): void {
  post({ type: "trust.decisions", before });
}

/** Show a drawing on the drawer's canvas (G3): its newest version, or `n`. */
export function openCanvas(id: string, n: number | null = null): void {
  set({ canvas: { id, n } });
  post({ type: "drawing.get", drawingId: id });
  post({ type: "canvas", surface: "desktop", drawingId: id });
}

/** Ask for a drawing (a dock tab showing it), without opening the canvas. */
export function requestDrawing(id: string): void {
  post({ type: "drawing.get", drawingId: id });
}

export function closeCanvas(): void {
  set({ canvas: null });
  post({ type: "canvas", surface: "desktop", drawingId: null });
}

/** Ask for a version's SVG, once (the canvas shows it). */
export function loadSvg(id: string, n: number): void {
  const key = `${id}:${n}`;
  if (key in state.svgs) return;
  set({ svgs: { ...state.svgs, [key]: "" } });
  post({ type: "drawing.svg", drawingId: id, n });
}

/** Close a worker task (D1): its console closes, its files stay. */
export function closeTask(taskId: string): void {
  post({ type: "task.close", taskId });
}

/** Open a change to Duck's branch in the Diff/Review panel (L3). */
export function openTaskDiff(taskId: string): void {
  post({ type: "task.diff", taskId });
}

/** Start a message in the box with `text`, for the user to finish (L3). */
export function fillComposer(text: string): void {
  set({ fill: { text, seq: (state.fill?.seq ?? 0) + 1 } });
}

/** Run a worker task again one tier up, as a new task (D2). */
export function rerunTask(taskId: string): void {
  post({ type: "task.rerun", taskId });
}

/** The reader bar's buttons (V3). */
export function controlReader(action: ReaderAction): void {
  post({ type: "reader", action });
}

/** A session message's listen button: read it aloud on this PC with Duck's
 *  reader, stop it while it's reading, go on with it when it's paused. Resolves
 *  to why it can't, or null. */
export async function listenToMessage(req: ListenRequest): Promise<string | null> {
  await connectDuck();
  if (!getDuck()) return "Duck isn't running.";
  await initSpeech();
  const action = listenAction(state.reader, req.key);
  if (action !== "read") {
    controlReader(action);
    return null;
  }
  const speech = getSpeechState();
  if (!speech.prefs.on) return "Speak is off on this PC: turn it on with the speaker by Duck's button.";
  if (!speech.ready) return "Duck's voice isn't set up yet: see Duck's settings.";
  post({ type: "reader.read", ...req });
  return null;
}

/** A session autopilot's buttons on its card (P1). */
export function controlAutopilot(instanceId: string, action: "pause" | "resume" | "stop"): void {
  post({ type: "autopilot", instanceId, action });
}

/** Open the drawer on a thread: an autopilot's step log. */
export function showDuckThread(threadId: string): void {
  set({ open: true });
  openThread(threadId);
}

/** Ask Duck, in a new thread, to put a session on autopilot (the card's and the
 *  console header's button): it finds the plan (a plan file, else the steps the
 *  session is on) and starts, asking only when there's nothing to go on. */
export function askForAutopilot(instanceId: string, title: string): void {
  set({ open: true });
  openThread(null);
  sendMessage(autopilotAsk(instanceId, title));
}
