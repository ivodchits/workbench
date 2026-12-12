// The desktop's view of autonomous runs (plan step AM1.2): one subscription to the
// Duck Protocol's `auto.*` events, shared by the control room, the Switch button
// and the rail's badge. An external store in the house pattern (snapshots
// replaced, never mutated).
//
// Like every surface it only speaks the protocol: `auto.runs` on connect, then
// `auto.open` for each live run (so the badge can count its open decisions) and for
// any past run you open, then live events. A refusal (the state machine said no)
// comes back as Duck's `error` event and is flashed when it follows one of ours.

import { useSyncExternalStore } from "react";

import { getDuck, initAssistant, onDuckSwitch } from "../assistant";
import type { ClientMessage, DuckEvent } from "../assistant/protocol";
import type { StoredFile } from "../ipc/assistant";
import type { Decision, Post, Run, RunAction, Task } from "../ipc/autonomous";
import { getActiveProject } from "../state/activeProject";
import { enterAutoMode, inAutoMode, showingControlRoom, switchAutoView } from "../state/autoMode";
import { getNotificationConfig } from "../state/notifications";
import { getRegistry } from "../state/registry";
import { notifyAlert } from "../ipc/attention";
import { flash } from "../util/flash";
import type { MachinesView } from "./away";
import type { RunHistory } from "./history";
import type { Plan, PlanLane } from "./plan";
import type { RunSettings } from "./settings";

export interface RunSnapshot {
  tasks: Task[];
  /** The open decisions, oldest first. */
  decisions: Decision[];
  /** The posts loaded so far, oldest first. */
  posts: Post[];
  /** There may be older posts than the first one loaded. */
  older: boolean;
}

export interface AutoState {
  ready: boolean;
  /** Every run known, newest first. */
  runs: Run[];
  snapshots: Readonly<Record<string, RunSnapshot>>;
  /** Past runs' histories, by run (AM6.1). */
  histories: Readonly<Record<string, RunHistory>>;
  /** Run folders' files read so far, by `<run>/<name>`; null: not there. */
  files: Readonly<Record<string, string | null>>;
  /** Each run's machines (AM6.4): its tasks' machine names and the chip menu's
   *  choices, asked for when a run is opened and when a menu opens. */
  machines: Readonly<Record<string, MachinesView>>;
  /** The open plans (Plan the Run, AM8.1), by project. */
  plans: Readonly<Record<string, Plan>>;
}

/** Posts a snapshot holds; older ones are paged in this many at a time. */
export const POSTS_PAGE = 100;

/** An `error` this soon after one of our messages is taken as its refusal. */
const ERROR_WINDOW_MS = 4000;

const EMPTY: AutoState = { ready: false, runs: [], snapshots: {}, histories: {}, files: {}, machines: {}, plans: {} };
let state: AutoState = EMPTY;
const listeners = new Set<() => void>();
let lastSent = 0;
/** Runs asked for with `auto.open` and not yet answered or still followed. */
const opened = new Set<string>();
/** Decisions seen open already: only a new one is told. */
const told = new Set<string>();

/** A new decision reaches you (settled decision 6): the OS notification, unless
 *  you're looking at its run's panel. The rail's badge and the tray count it too. */
function tellDecision(d: Decision): void {
  if (told.has(d.id)) return;
  told.add(d.id);
  if (!getNotificationConfig().desktop) return;
  const run = state.runs.find((r) => r.id === d.runId);
  if (!run) return;
  if (document.hasFocus() && getActiveProject() === run.projectId && showingControlRoom(run.projectId, run.state !== "off")) return;
  const project = getRegistry().projects.find((p) => p.id === run.projectId)?.name;
  const question = d.question.length > 200 ? `${d.question.slice(0, 200)}…` : d.question;
  void notifyAlert(`● needs you · ${project ? `${project} run` : "autonomous run"}`, question).catch(() => {});
}

/** Open decisions across the live runs (the tray's count). */
export function openDecisionCount(s: AutoState): number {
  let n = 0;
  for (const r of s.runs) if (r.state !== "off") n += s.snapshots[r.id]?.decisions.length ?? 0;
  return n;
}

function set(patch: Partial<AutoState>): void {
  state = { ...state, ...patch };
  for (const l of listeners) l();
}

const byNewest = (a: Run, b: Run) => b.started - a.started || a.id.localeCompare(b.id);

function upsertRuns(runs: Run[]): Run[] {
  const map = new Map(state.runs.map((r) => [r.id, r]));
  for (const r of runs) map.set(r.id, r);
  return [...map.values()].sort(byNewest);
}

function patchSnapshot(runId: string, f: (s: RunSnapshot) => RunSnapshot): void {
  const s = state.snapshots[runId];
  if (s) set({ snapshots: { ...state.snapshots, [runId]: f(s) } });
}

function send(msg: ClientMessage): void {
  const duck = getDuck();
  if (!duck) {
    flash("Duck isn't running, so autonomous mode can't be reached");
    return;
  }
  lastSent = Date.now();
  duck.send(msg);
}

/** Follow a run: its board, open decisions and newest posts, then its events. */
export function openRun(runId: string): void {
  if (opened.has(runId) && state.snapshots[runId]) return;
  opened.add(runId);
  send({ type: "auto.open", runId });
  askMachines(runId);
}

function followLive(): void {
  for (const r of state.runs) if (r.state !== "off") openRun(r.id);
}

function onEvent(e: DuckEvent): void {
  switch (e.type) {
    case "auto.runs":
      set({ ready: true, runs: upsertRuns(e.runs) });
      followLive();
      return;
    case "auto.run":
      set({ runs: upsertRuns([e.run]) });
      if (e.run.state !== "off") openRun(e.run.id);
      return;
    case "auto.snapshot":
      // What was open before you looked isn't news.
      for (const d of e.decisions) told.add(d.id);
      set({
        runs: upsertRuns([e.run]),
        snapshots: {
          ...state.snapshots,
          [e.run.id]: { tasks: e.tasks, decisions: e.decisions, posts: e.posts, older: e.posts.length >= POSTS_PAGE },
        },
      });
      return;
    case "auto.posts":
      patchSnapshot(e.runId, (s) => {
        const have = new Set(s.posts.map((p) => p.id));
        return { ...s, posts: [...e.posts.filter((p) => !have.has(p.id)), ...s.posts], older: e.posts.length >= POSTS_PAGE };
      });
      return;
    case "auto.task":
      patchSnapshot(e.task.runId, (s) => {
        const tasks = s.tasks.filter((t) => t.id !== e.task.id);
        tasks.push(e.task);
        tasks.sort((a, b) => a.ord - b.ord || a.created - b.created);
        return { ...s, tasks };
      });
      return;
    case "auto.decision":
      if (e.decision.state === "open" && state.snapshots[e.decision.runId]) tellDecision(e.decision);
      patchSnapshot(e.decision.runId, (s) => {
        const decisions = s.decisions.filter((d) => d.id !== e.decision.id);
        if (e.decision.state === "open") decisions.push(e.decision);
        decisions.sort((a, b) => a.created - b.created);
        return { ...s, decisions };
      });
      return;
    case "auto.post":
      patchSnapshot(e.post.runId, (s) => (s.posts.some((p) => p.id === e.post.id) ? s : { ...s, posts: [...s.posts, e.post] }));
      return;
    case "auto.history":
      set({ histories: { ...state.histories, [e.history.runId]: e.history } });
      return;
    case "auto.file":
      set({ files: { ...state.files, [fileKey(e.runId, e.name)]: e.text } });
      return;
    case "auto.machines":
      set({ machines: { ...state.machines, [e.runId]: e.machines } });
      return;
    case "auto.plans": {
      const plans = { ...state.plans };
      if (e.projectId !== undefined) delete plans[e.projectId];
      else for (const k of Object.keys(plans)) delete plans[k];
      for (const p of e.plans) plans[p.projectId] = p;
      set({ plans });
      return;
    }
    case "auto.plan": {
      const plans = { ...state.plans };
      if (e.plan) plans[e.projectId] = e.plan;
      else delete plans[e.projectId];
      set({ plans });
      return;
    }
    case "error":
      if (Date.now() - lastSent < ERROR_WINDOW_MS) {
        lastSent = 0;
        flash(e.message);
      }
      return;
  }
}

let connecting: Promise<void> | null = null;

/** Connect once (Duck starts with the app; this waits for it). */
export function connectAuto(): Promise<void> {
  connecting ??= (async () => {
    await initAssistant();
    const duck = getDuck();
    if (!duck) {
      connecting = null;
      return;
    }
    duck.subscribe(onEvent);
    // Duck moved to another machine, or back: what was shown was the other one's.
    onDuckSwitch(() => {
      opened.clear();
      told.clear();
      set(EMPTY);
      duck.send({ type: "auto.runs" });
      duck.send({ type: "auto.plan.get" });
    });
    duck.send({ type: "auto.runs" });
    duck.send({ type: "auto.plan.get" });
  })();
  return connecting;
}

function subscribe(cb: () => void): () => void {
  listeners.add(cb);
  void connectAuto();
  return () => {
    listeners.delete(cb);
  };
}

export const getAutoState = (): AutoState => state;

export function useAutoState(): AutoState {
  return useSyncExternalStore(subscribe, getAutoState);
}

/** The project's run that isn't off. */
export function liveRunOf(s: AutoState, projectId: string): Run | undefined {
  return s.runs.find((r) => r.projectId === projectId && r.state !== "off");
}

/** The live run's workers in `projectId`, by session id (AM2.1): the sessions of
 *  its tasks that are running, blocked on you or landing. */
export function runWorkersOf(s: AutoState, projectId: string): Map<string, Task> {
  const live = liveRunOf(s, projectId);
  const out = new Map<string, Task>();
  for (const t of (live && s.snapshots[live.id]?.tasks) || [])
    if (t.session && (t.state === "running" || t.state === "blocked" || t.state === "landing")) out.set(t.session, t);
  return out;
}

/** The live run's workers on your other machines (AM6.4), counted by machine name:
 *  their sessions show under that machine in the rail. */
export function awayWorkersOf(s: AutoState, projectId: string): { name: string; count: number }[] {
  const live = liveRunOf(s, projectId);
  const names = (live && s.machines[live.id]?.names) || {};
  const counts = new Map<string, number>();
  for (const t of (live && s.snapshots[live.id]?.tasks) || [])
    if (t.machine && t.session && (t.state === "running" || t.state === "blocked" || t.state === "landing")) {
      const name = names[t.machine] ?? "another machine";
      counts.set(name, (counts.get(name) ?? 0) + 1);
    }
  return [...counts].map(([name, count]) => ({ name, count }));
}

export function runsOf(s: AutoState, projectId: string): Run[] {
  return s.runs.filter((r) => r.projectId === projectId);
}

// ── actions ──

export function startRun(projectId: string, brief: string, stopWhenDone: boolean, settings?: Partial<RunSettings>, media: StoredFile[] = []): void {
  send({ type: "auto.start", projectId, brief, stopWhenDone, ...(settings && { settings }), ...(media.length && { media }) });
}

// ── Plan the Run (AM8.1) ──

export function beginPlan(projectId: string, goal: string): void {
  send({ type: "auto.plan.begin", projectId, goal });
}
export function sayToPlanner(projectId: string, text: string): void {
  send({ type: "auto.plan.say", projectId, text });
}
export function askAboutTask(projectId: string, taskId: string, text: string): void {
  send({ type: "auto.plan.ask", projectId, taskId, text });
}
export function replan(projectId: string): void {
  send({ type: "auto.plan.replan", projectId });
}
export function editPlanTask(projectId: string, taskId: string, patch: { picked?: boolean; note?: string }): void {
  send({ type: "auto.plan.edit", projectId, taskId, ...patch });
}
export function pickLane(projectId: string, lane: PlanLane, picked: boolean): void {
  send({ type: "auto.plan.lane", projectId, lane, picked });
}
export function startPlannedRun(projectId: string, stopWhenDone: boolean, settings?: Partial<RunSettings>): void {
  send({ type: "auto.plan.start", projectId, stopWhenDone, ...(settings && { settings }) });
}
export function discardPlan(projectId: string): void {
  send({ type: "auto.plan.discard", projectId });
}

export function actOnRun(runId: string, action: RunAction): void {
  send({ type: "auto.act", runId, action });
}

export function setRunSettings(runId: string, settings: Partial<RunSettings>): void {
  send({ type: "auto.settings", runId, settings });
}

export function sayToRun(runId: string, text: string, replyTo: number | null = null, media: StoredFile[] = []): void {
  send({ type: "auto.say", runId, text, replyTo, ...(media.length && { media }) });
}

export function answerDecision(decisionId: string, answer: string, media: StoredFile[] = []): void {
  send({ type: "auto.answer", decisionId, answer, ...(media.length && { media }) });
}

/** The palette's "Autonomous mode": enter it on the active project, or switch views
 *  when it's in the mode already. */
export function toggleAutonomous(): void {
  const projectId = getActiveProject();
  if (!projectId) return;
  const live = Boolean(liveRunOf(state, projectId));
  if (inAutoMode(projectId, live)) switchAutoView(projectId, live);
  else enterAutoMode(projectId);
}

export const fileKey = (runId: string, name: string) => `${runId}/${name}`;

/** A past run's history (AM6.1): asked for each time it's opened, since a worker's
 *  session may have closed since. */
export function openHistory(runId: string): void {
  send({ type: "auto.history", runId });
}

/** A file of a run's folder; it lands in `files`. Asked for again each time, since
 *  a live run's files grow. */
export function readRunFile(runId: string, name: string): void {
  send({ type: "auto.file", runId, name });
}

/** Write a run's diagnostics file now (AM7.7); it lands in `files` and the history. */
export function diagnoseRun(runId: string): void {
  send({ type: "auto.diagnose", runId });
}

/** A run's machines (AM6.4), again: a machine may have connected since. Quietly,
 *  so a Duck that doesn't know them yet flashes nothing. */
export function askMachines(runId: string): void {
  getDuck()?.send({ type: "auto.machines", runId });
}

/** Move a task that hasn't started to another of your machines (null: home). */
export function moveTaskTo(runId: string, taskId: string, machine: string | null): void {
  send({ type: "auto.move", runId, taskId, machine });
}

/** Page in the posts before the oldest loaded. */
export function loadOlderPosts(runId: string): void {
  const first = state.snapshots[runId]?.posts[0];
  if (first) send({ type: "auto.posts", runId, before: first.id, limit: POSTS_PAGE });
}
