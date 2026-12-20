// The inbox (efficiency plan I1): everything waiting on you, across projects and
// machines. Each machine keeps the items for its own sessions; another machine's
// items come in its fleet snapshot (`inbox`), and dismissing one there is an action
// sent to it, so an item handled on the laptop is gone here too.
//
// An item per session, made when its turn comes to rest:
//   - **needs you** — it asks something: a question, a permission, a plan;
//   - **done** — its turn ended;
//   - **stopped on an error** — its turn ended on `StopFailure`.
// Each carries since when, the last reply, the media shown this turn and whether
// the turn edited files.
//
// An item leaves when the session starts a new turn (you answered or prompted it,
// from anywhere: the status goes back to working), when it is cleared or closed, or
// when you dismiss it. A new turn's rest replaces the item. "Later" puts it at the
// end until its next turn, or for an hour.
//
// Shells send no hooks, so they never get an item. Duck's workers, a run's workers
// and sessions on a running autopilot are left out of the list (but kept), so one
// shows up as soon as its autopilot pauses for you. An autonomous run with open
// decisions is one row that opens its control room; its decisions aren't copied.
//
// A long reply or decision gets a plain-language summary (I3, `inboxSummary.ts`),
// kept on the item so it rides the snapshot too.
//
// The core (`reduceInbox`, `localRows`, `orderInbox`) is pure. The store keeps the
// items in `localStorage`, so the list survives a restart; a session resumed after
// it keeps its item until its next turn.

import { useSyncExternalStore } from "react";

import { onHookEvent, type HookEvent } from "../ipc/hooks";
import { onMediaShown } from "../ipc/media";
import type { InboxSummary } from "../assistant/port";
import type { RemoteRun } from "../remote/protocol";
import { hookTool } from "./latestActivity";
import { getChoiceStates, onChoicesChanged, type ChoiceKind, type PendingChoice } from "./pendingChoice";
import { getLiveStatuses, onStatusTransition, type StatusPhase } from "./status";

/** "Later" holds an item at the end for this long, unless its next turn comes first. */
export const LATER_S = 3600;
/** The reply kept with an item: its start and its end, so a summary and the last
 *  paragraph have both. */
const REPLY_HEAD = 5000;
const REPLY_TAIL = 3000;
const ASK_CHARS = 300;
const KEY = "wb.inbox";
/** The tools whose use counts as the turn changing files. */
const EDIT_TOOLS = new Set(["Edit", "MultiEdit", "Write", "NotebookEdit"]);

export type InboxKind = "needs_you" | "done" | "error";

/** An item's summary: made, being made, not made (failed; the reply stands), or not
 *  asked for (null). */
export type InboxSummaryState = InboxSummary | "pending" | "none" | null;

/** What a needs-you session asks, in a line. */
export interface InboxAsk {
  kind: ChoiceKind;
  text: string;
}

/** One session's item on this machine. */
export interface InboxEntry {
  kind: InboxKind;
  /** When its turn came to rest (needs you: when it asked), epoch seconds. */
  since: number;
  ask: InboxAsk | null;
  reply: string | null;
  /** The ids of the media it showed this turn. */
  media: string[];
  /** The turn used a tool that changes files. */
  edited: boolean;
  /** Held at the end of the list until then (epoch seconds); null when not. */
  laterUntil: number | null;
  /** When its turn started (epoch seconds), where its summary reads from; null when
   *  not seen. */
  turnStart: number | null;
  summary: InboxSummaryState;
}

/** What the running turn has done so far. */
interface Turn {
  media: string[];
  edited: boolean;
  reply: string | null;
  startedAt: number | null;
}

export interface InboxState {
  entries: Readonly<Record<string, InboxEntry>>;
  turns: Readonly<Record<string, Turn>>;
}

export const EMPTY_INBOX: InboxState = { entries: {}, turns: {} };

export type InboxEvent =
  /** `at`: when it was heard, epoch seconds. */
  | { type: "hook"; id: string; event: HookEvent; at?: number }
  | { type: "phase"; id: string; phase: StatusPhase; reason: string | null; at: number }
  | { type: "media"; id: string; ids: string[] }
  | { type: "ask"; id: string; ask: InboxAsk | null }
  | { type: "dismiss"; id: string }
  | { type: "later"; id: string; at: number }
  /** A summary for the item that rested at `since`; dropped when the item has moved on. */
  | { type: "summary"; id: string; since: number; summary: InboxSummaryState }
  /** Forget every session not in `ids` (deleted from the registry). */
  | { type: "keep"; ids: ReadonlySet<string> };

function cut(text: string, max: number): string {
  const flat = text.trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}

/** A reply as kept: whole when it fits, else its start and its end. */
export function keptReply(text: string): string {
  const flat = text.trim();
  if (flat.length <= REPLY_HEAD + REPLY_TAIL) return flat;
  return `${flat.slice(0, REPLY_HEAD).trimEnd()}\n\n…\n\n${flat.slice(-REPLY_TAIL).trimStart()}`;
}

const NEW_TURN: Turn = { media: [], edited: false, reply: null, startedAt: null };

function withEntry(s: InboxState, id: string, entry: InboxEntry | null): InboxState {
  const entries = { ...s.entries };
  if (entry) entries[id] = entry;
  else if (id in entries) delete entries[id];
  else return s;
  return { ...s, entries };
}

function withTurn(s: InboxState, id: string, turn: Turn): InboxState {
  return { ...s, turns: { ...s.turns, [id]: turn } };
}

function reduceHook(s: InboxState, id: string, event: HookEvent, at: number | null): InboxState {
  const turn = s.turns[id] ?? NEW_TURN;
  switch (event.hook_event_name ?? "") {
    case "UserPromptSubmit":
      return withTurn(s, id, { ...NEW_TURN, startedAt: at });
    case "PreToolUse":
      return EDIT_TOOLS.has(event.tool_name ?? "") && !turn.edited ? withTurn(s, id, { ...turn, edited: true }) : s;
    case "Stop": {
      const msg = event.last_assistant_message;
      if (typeof msg !== "string" || !msg.trim()) return s;
      const reply = keptReply(msg);
      const next = withTurn(s, id, { ...turn, reply });
      // The status engine may have heard the `Stop` first and made the item already.
      const entry = next.entries[id];
      return entry?.kind === "done" ? withEntry(next, id, { ...entry, reply }) : next;
    }
    default:
      return s;
  }
}

function reducePhase(s: InboxState, id: string, phase: StatusPhase, reason: string | null, at: number): InboxState {
  const turn = s.turns[id] ?? NEW_TURN;
  const prev = s.entries[id];
  switch (phase) {
    case "needs_you": {
      const same = prev?.kind === "needs_you";
      return withEntry(s, id, {
        kind: "needs_you",
        since: at,
        ask: same ? prev.ask : null,
        reply: turn.reply,
        media: turn.media,
        edited: turn.edited,
        laterUntil: null,
        turnStart: turn.startedAt,
        summary: same && prev.since === at ? prev.summary : null,
      });
    }
    case "done": {
      const error = reason === "StopFailure";
      return withEntry(s, id, {
        kind: error ? "error" : "done",
        since: at,
        ask: null,
        reply: error ? "Stopped on an error." : turn.reply,
        media: turn.media,
        edited: turn.edited,
        laterUntil: null,
        turnStart: turn.startedAt,
        summary: null,
      });
    }
    case "idle":
      // A console adopted after a reload or resumed after a restart is seeded idle
      // ("seen"): its item stands until its next turn. Any other idle is a `/clear`
      // or an in-console `/resume`: you're at it.
      return reason === "seen" ? s : withEntry(s, id, null);
    case "working":
    case "ended":
      return withEntry(s, id, null);
  }
}

/** Pure transition: fold one event into the inbox. Returns `s` itself when nothing
 *  changed. */
export function reduceInbox(s: InboxState, e: InboxEvent): InboxState {
  switch (e.type) {
    case "hook":
      return reduceHook(s, e.id, e.event, e.at ?? null);
    case "phase":
      return reducePhase(s, e.id, e.phase, e.reason, e.at);
    case "media": {
      if (e.ids.length === 0) return s;
      const turn = s.turns[e.id] ?? NEW_TURN;
      const next = withTurn(s, e.id, { ...turn, media: [...turn.media, ...e.ids] });
      const entry = next.entries[e.id];
      return entry ? withEntry(next, e.id, { ...entry, media: [...entry.media, ...e.ids] }) : next;
    }
    case "ask": {
      const entry = s.entries[e.id];
      if (entry?.kind !== "needs_you") return s;
      if (entry.ask?.kind === e.ask?.kind && entry.ask?.text === e.ask?.text) return s;
      // Another question: the summary of the last one doesn't fit it.
      return withEntry(s, e.id, { ...entry, ask: e.ask, summary: entry.ask ? null : entry.summary });
    }
    case "summary": {
      const entry = s.entries[e.id];
      if (!entry || entry.since !== e.since || entry.summary === e.summary) return s;
      return withEntry(s, e.id, { ...entry, summary: e.summary });
    }
    case "dismiss":
      return withEntry(s, e.id, null);
    case "later": {
      const entry = s.entries[e.id];
      return entry ? withEntry(s, e.id, { ...entry, laterUntil: e.at + LATER_S }) : s;
    }
    case "keep": {
      const gone = (id: string) => !e.ids.has(id);
      const entryIds = Object.keys(s.entries).filter(gone);
      const turnIds = Object.keys(s.turns).filter(gone);
      if (entryIds.length === 0 && turnIds.length === 0) return s;
      const entries = { ...s.entries };
      const turns = { ...s.turns };
      for (const id of entryIds) delete entries[id];
      for (const id of turnIds) delete turns[id];
      return { entries, turns };
    }
  }
}

/** What a pending prompt asks, in a line. */
export function askOf(p: PendingChoice): InboxAsk {
  if (p.kind === "question") return { kind: p.kind, text: cut(p.questions[0]?.question || "a question", ASK_CHARS) };
  if (p.kind === "plan") return { kind: p.kind, text: "approve the plan" };
  const tool = hookTool(p.toolName, p.input);
  return { kind: p.kind, text: cut(tool.target ? `${tool.name} ${tool.target}` : tool.name, ASK_CHARS) };
}

// --- the list ----------------------------------------------------------------

/** One row as a machine publishes it: a session's item, or a run's decisions. */
export interface InboxRow {
  kind: InboxKind | "run";
  /** The session; null for a run. */
  instanceId: string | null;
  /** The run; null for a session. */
  runId: string | null;
  projectId: string;
  projectName: string;
  /** The session's title, or the run's brief's first line. */
  title: string;
  /** Epoch seconds: since the session rested, or the run's oldest open decision. */
  since: number;
  ask: InboxAsk | null;
  reply: string | null;
  media: string[];
  edited: boolean;
  /** A run's open decisions; 0 for a session. */
  decisions: number;
  laterUntil: number | null;
  /** Absent from a machine on a build before I3. */
  summary?: InboxSummaryState;
}

/** A row in the merged list. */
export interface InboxItem extends InboxRow {
  /** Unique across the fleet. */
  key: string;
  /** Another machine's id; null for this one. */
  machine: string | null;
  machineName: string | null;
}

export interface LocalContext {
  instances: readonly { id: string; projectId: string; title: string }[];
  projectName: (projectId: string) => string;
  /** Duck's or a run's worker, or on a running autopilot: not listed for now. */
  excluded: (instanceId: string) => boolean;
  runs: readonly RemoteRun[];
  /** Epoch seconds, for a run whose decisions' age isn't known. */
  now: number;
}

/** This machine's rows: its sessions' items, then its runs with open decisions. */
export function localRows(s: InboxState, ctx: LocalContext): InboxRow[] {
  const rows: InboxRow[] = [];
  for (const i of ctx.instances) {
    const e = s.entries[i.id];
    if (!e || ctx.excluded(i.id)) continue;
    rows.push({
      kind: e.kind,
      instanceId: i.id,
      runId: null,
      projectId: i.projectId,
      projectName: ctx.projectName(i.projectId),
      title: i.title,
      since: e.since,
      ask: e.ask,
      reply: e.reply,
      media: e.media,
      edited: e.edited,
      decisions: 0,
      laterUntil: e.laterUntil,
      summary: e.summary,
    });
  }
  for (const r of ctx.runs) {
    if (r.decisions === 0) continue;
    rows.push({
      kind: "run",
      instanceId: null,
      runId: r.id,
      projectId: r.projectId,
      projectName: ctx.projectName(r.projectId),
      title: r.title,
      since: r.waitingSince ?? ctx.now,
      ask: null,
      reply: null,
      media: [],
      edited: false,
      decisions: r.decisions,
      laterUntil: null,
    });
  }
  return rows;
}

const needsYou = (r: InboxRow) => r.kind === "needs_you" || r.kind === "run";

/** The order the list shows: needs you first, then done, longest wait first in
 *  each; items put off for later at the end, until their time is up. */
export function orderInbox(items: readonly InboxItem[], now: number): InboxItem[] {
  const group = (i: InboxItem) => (i.laterUntil !== null && i.laterUntil > now ? 2 : needsYou(i) ? 0 : 1);
  return [...items].sort((a, b) => group(a) - group(b) || a.since - b.since || a.key.localeCompare(b.key));
}

export interface MachineRows {
  machine: string;
  machineName: string;
  rows: readonly InboxRow[];
}

const keyOf = (machine: string | null, r: InboxRow) =>
  `${machine ?? "here"}/${r.runId ? `run:${r.runId}` : r.instanceId}`;

/** This machine's rows and the other machines', as one ordered list. */
export function mergeInbox(local: readonly InboxRow[], others: readonly MachineRows[], now: number): InboxItem[] {
  const items: InboxItem[] = local.map((r) => ({ ...r, key: keyOf(null, r), machine: null, machineName: null }));
  for (const m of others) {
    for (const r of m.rows) items.push({ ...r, key: keyOf(m.machine, r), machine: m.machine, machineName: m.machineName });
  }
  return orderInbox(items, now);
}

/** Counts for the column's header. */
export function inboxCounts(items: readonly InboxItem[]): { needsYou: number; done: number } {
  const n = items.filter(needsYou).length;
  return { needsYou: n, done: items.length - n };
}

// --- store -------------------------------------------------------------------

/** A kept entry as this build reads it: one saved before I3 has no summary, and a
 *  summary cut off by the restart is asked for again. */
function loaded(e: InboxEntry): InboxEntry {
  const summary = e.summary === undefined || e.summary === "pending" ? null : e.summary;
  return { ...e, turnStart: e.turnStart ?? null, summary };
}

function load(): InboxState {
  try {
    const raw = localStorage.getItem(KEY);
    const kept = raw ? (JSON.parse(raw) as Record<string, InboxEntry>) : {};
    if (!kept || typeof kept !== "object") return EMPTY_INBOX;
    const entries = Object.fromEntries(Object.entries(kept).map(([id, e]) => [id, loaded(e)]));
    return { entries, turns: {} };
  } catch {
    return EMPTY_INBOX;
  }
}

function save(entries: InboxState["entries"]): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(entries));
  } catch {
    // Storage unavailable: the list lives for this run only.
  }
}

let state: InboxState = load();
const listeners = new Set<() => void>();

export function dispatchInbox(e: InboxEvent): void {
  const next = reduceInbox(state, e);
  if (next === state) return;
  const persist = next.entries !== state.entries;
  state = next;
  if (persist) save(state.entries);
  for (const l of listeners) l();
}

const nowS = () => Math.floor(Date.now() / 1000);

/** Dismiss this machine's item for a session. */
export function dismissInbox(instanceId: string): void {
  dispatchInbox({ type: "dismiss", id: instanceId });
}

/** Put this machine's item for a session at the end, for an hour or until its next turn. */
export function laterInbox(instanceId: string): void {
  dispatchInbox({ type: "later", id: instanceId, at: nowS() });
}

/** Bring each needs-you item's question up to date with its pending prompt. A
 *  prompt declined in the terminal fires no hook and moves the status without a
 *  transition (`markInterrupted`): such an item is gone. */
function syncAsks(): void {
  const choices = getChoiceStates();
  const live = getLiveStatuses();
  for (const [id, entry] of Object.entries(state.entries)) {
    if (entry.kind !== "needs_you") continue;
    const phase = live.get(id)?.phase;
    if (phase && phase !== "needs_you") {
      dispatchInbox({ type: "dismiss", id });
      continue;
    }
    const pending = choices.get(id)?.pending;
    if (pending) dispatchInbox({ type: "ask", id, ask: askOf(pending) });
  }
}

let started = false;

/** Start following the hooks, the status engine, the media shown and the pending
 *  prompts. Idempotent and never torn down; main window only. */
export function initInbox(): void {
  if (started) return;
  started = true;
  onHookEvent((env) => dispatchInbox({ type: "hook", id: env.instanceId, event: env.event, at: env.receivedAt })).catch(() => {});
  onStatusTransition((id, phase) => {
    const live = getLiveStatuses().get(id);
    const at = (phase === "needs_you" ? live?.needsSince : null) ?? live?.updatedAt ?? nowS();
    dispatchInbox({ type: "phase", id, phase, reason: live?.reason ?? null, at });
    if (phase === "needs_you") syncAsks();
  });
  onMediaShown((id, ids) => dispatchInbox({ type: "media", id, ids })).catch(() => {});
  onChoicesChanged(syncAsks);
}

export function getInbox(): InboxState {
  return state;
}

function subscribe(cb: () => void): () => void {
  listeners.add(cb);
  return () => {
    listeners.delete(cb);
  };
}

export function useInboxState(): InboxState {
  return useSyncExternalStore(subscribe, getInbox);
}

/** Tests: start from `s`. */
export function setInboxForTest(s: InboxState): void {
  state = s;
  for (const l of listeners) l();
}
