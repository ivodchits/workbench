// Notification routing & escalation (step 4.6, design §7).
//
// The one place that turns live card status into *outbound* alerts — both the
// routing (which destinations a "needs you" reaches) and the escalation (when a
// waiting/working card deserves a louder nudge).
//
// Routing (design §7 "notification routing"): a fresh ● needs-you is delivered to
// the enabled destinations — the **desktop** (an OS toast) and the **phone
// dashboard** (which already streams the live snapshot, step 4.4; we add the
// escalation emphasis to that snapshot via the alerts store below). A **webhook**
// route (Discord/Slack/ntfy) is a deliberate, isolated future seam: it would slot
// into `deliver*` and the prefs shape, nothing else. (Workbench can't call a Discord
// *MCP* server — those are the agent's tools, not an app API — so a webhook URL is
// the natively-feasible path when that route lands.)
//
// Escalation (design §7 "idle/stuck escalation"): a background tick watches every
// live card. A card held in ● needs-you past `escalateAfterMin` gets a louder
// desktop re-ping and is marked *escalated* for the phone; a card in ◐ working past
// `stuckAfterMin` is flagged *possibly stuck*. "Far longer than usual" is
// approximated by a fixed, user-configurable threshold — a learned per-instance
// baseline is a future refinement, not needed to make the feature useful.
//
// Layering: sole owner of the needs-you → notification path (the rail's old direct
// OS-toast call moved here). Reads live status from the 2.2 store, names from the
// registry, and writes a tiny external alerts store that the remote mirror (4.3) and
// any rail UI subscribe to. App-lifetime, like the status engine: started once, no
// teardown.

import { useSyncExternalStore } from "react";
import { getLiveStatuses, onStatusTransition, type StatusPhase } from "./status";
import { getRegistry } from "./registry";
import { notifyAlert, notifyNeedsYou } from "../ipc/attention";
import { onHookEvent, type HookEnvelope } from "../ipc/hooks";
import { remotePushSend } from "../ipc/remote";
import { getPref, setPref, type NotificationPrefs } from "../ipc/prefs";
import { onTurnEnded, type TurnEnded } from "../ipc/transcript";
import { getActivePanelId } from "./dock";
import { autopilotRunning } from "./autopilotBadges";
import { duckTask } from "./duckOwned";
import { getPendingChoice } from "./pendingChoice";
import { shouldTell } from "./promptHold";

export type { NotificationPrefs };

/** Sensible defaults: desktop + phone on; escalate a stuck-waiting prompt after 5
 *  min; flag a working agent as possibly stuck after 30; alert on every done. */
export const DEFAULT_NOTIFICATION_PREFS: NotificationPrefs = {
  desktop: true,
  phone: true,
  escalateAfterMin: 5,
  stuckAfterMin: 30,
  done: true,
  doneWaitForBackground: false,
};

/** How often the escalation watch re-evaluates every live card. Coarse on purpose —
 *  the thresholds are in minutes, so ±15 s granularity is invisible. */
const TICK_MS = 15_000;

/** How long a done alert waits on background work for the transcript's turn end
 *  (tailed every 2 s) before deciding on the last load it knew. */
const TURN_END_GRACE_MS = 8_000;

// --- config store -----------------------------------------------------------
// In-memory mirror of the persisted prefs, so the synchronous delivery path and the
// tick read it without an await. The settings UI writes through `setNotificationConfig`.

let config: NotificationPrefs = DEFAULT_NOTIFICATION_PREFS;
const configListeners = new Set<() => void>();
/** Set once the user (or a write) touches the config, so the initial async load
 *  doesn't clobber a change made in the brief window before it resolved. */
let configDirty = false;

export function getNotificationConfig(): NotificationPrefs {
  return config;
}

/** Patch the config: apply in memory (instant), persist, and re-evaluate now so a
 *  lowered threshold escalates immediately instead of waiting for the next tick. */
export async function setNotificationConfig(patch: Partial<NotificationPrefs>): Promise<void> {
  configDirty = true;
  config = { ...config, ...patch };
  for (const l of configListeners) l();
  await setPref("notifications", config);
  tick();
}

/** Subscribe a component (the settings menu) to config changes. */
export function useNotificationConfig(): NotificationPrefs {
  return useSyncExternalStore(
    (cb) => {
      configListeners.add(cb);
      return () => {
        configListeners.delete(cb);
      };
    },
    () => config,
  );
}

// --- alerts store -----------------------------------------------------------
// Which instances are currently escalated (needs-you too long) or stuck (working too
// long), plus when each needs-you began (for a live "waiting Nm" on the phone).
// Rebuilt each tick; only re-published on an actual change so the remote mirror
// doesn't re-push every 15 s for nothing.

export interface AlertState {
  escalated: ReadonlySet<string>;
  stuck: ReadonlySet<string>;
  /** instance id → epoch seconds the current needs-you began. */
  needsSince: ReadonlyMap<string, number>;
}

let alerts: AlertState = { escalated: new Set(), stuck: new Set(), needsSince: new Map() };
const alertListeners = new Set<() => void>();

export function getAlerts(): AlertState {
  return alerts;
}

export function useAlerts(): AlertState {
  return useSyncExternalStore(
    (cb) => {
      alertListeners.add(cb);
      return () => {
        alertListeners.delete(cb);
      };
    },
    () => alerts,
  );
}

// --- escalation watch -------------------------------------------------------

interface Track {
  phase: StatusPhase;
  /** Epoch s the current phase began — the clock for working-stuck timing. (Needs-you
   *  timing uses the status engine's own `needsSince`, which is the authoritative
   *  "when you were first asked".) */
  since: number;
  escalated: boolean;
  stuck: boolean;
}

const tracks = new Map<string, Track>();

function nowSecs(): number {
  return Math.floor(Date.now() / 1000);
}

/** Re-evaluate every live card: escalate held needs-you, flag stuck working, and
 *  reconcile tracks against the live set (so a closed/killed console drops cleanly).
 *  Idempotent — a card escalates/flags at most once per phase occupancy. */
function tick(): void {
  const live = getLiveStatuses();
  const now = nowSecs();
  const escalateAfter = Math.max(1, config.escalateAfterMin) * 60;
  const stuckAfter = Math.max(1, config.stuckAfterMin) * 60;

  const escalated = new Set<string>();
  const stuck = new Set<string>();
  const needsSince = new Map<string, number>();

  for (const [id, s] of live) {
    let t = tracks.get(id);
    if (!t || t.phase !== s.phase) {
      // First sight, or a phase change: reset the clock and the per-phase flags so a
      // resolved-then-recurring needs-you (or a new working stretch) can alert again.
      t = { phase: s.phase, since: now, escalated: false, stuck: false };
      tracks.set(id, t);
    }

    if (s.phase === "needs_you") {
      const since = s.needsSince ?? t.since;
      needsSince.set(id, since);
      if (!t.escalated && now - since >= escalateAfter) {
        t.escalated = true;
        escalateNeedsYou(id, Math.max(1, Math.round((now - since) / 60)));
      }
      if (t.escalated) escalated.add(id);
    } else if (s.phase === "working") {
      if (!t.stuck && now - t.since >= stuckAfter) {
        t.stuck = true;
        flagStuck(id, Math.max(1, Math.round((now - t.since) / 60)));
      }
      if (t.stuck) stuck.add(id);
    }
  }

  // Forget instances whose live status is gone (console closed / instance killed):
  // `clearLiveStatus` doesn't fire a transition, so the tick is where we reconcile.
  for (const id of tracks.keys()) {
    if (!live.has(id)) tracks.delete(id);
  }

  if (!sameAlerts(alerts, escalated, stuck, needsSince)) {
    alerts = { escalated, stuck, needsSince };
    for (const l of alertListeners) l();
  }
}

function setEq(a: ReadonlySet<string>, b: ReadonlySet<string>): boolean {
  if (a.size !== b.size) return false;
  for (const x of a) if (!b.has(x)) return false;
  return true;
}

function mapEq(a: ReadonlyMap<string, number>, b: ReadonlyMap<string, number>): boolean {
  if (a.size !== b.size) return false;
  for (const [k, v] of a) if (b.get(k) !== v) return false;
  return true;
}

function sameAlerts(
  prev: AlertState,
  esc: ReadonlySet<string>,
  stk: ReadonlySet<string>,
  ns: ReadonlyMap<string, number>,
): boolean {
  return setEq(prev.escalated, esc) && setEq(prev.stuck, stk) && mapEq(prev.needsSince, ns);
}

// --- delivery ---------------------------------------------------------------

interface Resolved {
  project: string;
  title: string;
  note?: string;
}

function resolve(id: string): Resolved | null {
  const reg = getRegistry();
  const inst = reg.instances.find((i) => i.id === id);
  if (!inst) return null;
  const project = reg.projects.find((p) => p.id === inst.projectId);
  return { project: project?.name ?? "", title: inst.title, note: inst.taskNote ?? undefined };
}

function label(r: Resolved): string {
  return r.project ? `${r.project}.${r.title}` : r.title;
}

/** You're looking at this session right now: its console is the active panel and
 *  the app window has focus. No alert for it — on any route — since you can see
 *  it already. With the window in the background it alerts as usual. */
function watching(id: string): boolean {
  return document.hasFocus() && getActivePanelId() === id;
}

/** Sessions that alert nobody themselves: an autonomous run's workers (AM7.5),
 *  whose orchestrator reports what matters. Set by Duck's main (`index.ts`). */
let runWorker: (id: string) => boolean = () => false;
export function setRunWorkerCheck(check: (id: string) => boolean): void {
  runWorker = check;
}
/** The session is an autonomous run's worker: the run drives it. */
export const isRunWorker = (id: string): boolean => runWorker(id);
/** The background work (agents, workflows, shells, monitors) the session's last
 *  turn left running; 0 when none was seen. */
export const backgroundPending = (id: string): number => lastBackground.get(id) ?? 0;

/** No alert of its own: you're looking at it, it's Duck's worker (step D1), whose
 *  news Duck hears and reports in its thread, or a run's worker (AM7.5), whose
 *  news its orchestrator posts. */
export function quiet(id: string): boolean {
  return watching(id) || duckTask(id) !== null || runWorker(id);
}

/** A fresh needs-you transition → route to the enabled destinations: the desktop
 *  toast, and a push to subscribed phones (step R6) — the dashboard shows it from
 *  the snapshot too, but only while it is open. */
function deliverNeedsYou(id: string): void {
  if (quiet(id)) return;
  // A question on autopilot (step P1) is Duck's to settle; a serious one reaches you
  // as the autopilot's own pause alert.
  if (autopilotRunning(id) && getPendingChoice(id)?.kind === "question") return;
  const r = resolve(id);
  if (!r) return;
  if (config.desktop) void notifyNeedsYou(r.project, r.title, r.note).catch(() => {});
  if (config.phone) void remotePushSend(id, `● needs you · ${label(r)}`, r.note || "waiting on your answer").catch(() => {});
}

/** Escalation: the card has sat in needs-you past the threshold. A louder desktop
 *  re-ping and a push; the open dashboard also shows it via the alerts store. */
function escalateNeedsYou(id: string, mins: number): void {
  if (quiet(id)) return;
  if (autopilotRunning(id) && getPendingChoice(id)?.kind === "question") return;
  const r = resolve(id);
  if (!r) return;
  const title = `⚠ Still waiting · ${label(r)}`;
  const body = `Has needed you for ${mins} min with no response.`;
  if (config.desktop) void notifyAlert(title, body).catch(() => {});
  if (config.phone) void remotePushSend(id, title, body).catch(() => {});
}

/** Stuck flag: the card has run in working past the threshold (possibly hung). */
function flagStuck(id: string, mins: number): void {
  if (!config.desktop || quiet(id)) return;
  const r = resolve(id);
  if (!r) return;
  void notifyAlert(
    `Possibly stuck · ${label(r)}`,
    `Working for ${mins} min — longer than usual.`,
  ).catch(() => {});
}

// --- done alerts ------------------------------------------------------------
// Keyed off the turn itself (the `Stop` hook), not the ○ done phase: a background
// job finishing wakes a done agent for a report-back turn without any phase change,
// and that turn's end is exactly the alert "wait for background jobs" wants. (An
// idle-prompt reminder or your own interrupt also lands in done — neither is the
// agent finishing, so neither alerts.)
//
// With the wait on, a Stop arms a pending alert that the transcript's turn end
// resolves: fire if no background work is left, drop it otherwise (the job's
// completion will wake a later turn that gets its own say). If the turn end never
// shows up, the grace timer decides on the last load the tailer reported.

interface PendingDone {
  timer: ReturnType<typeof setTimeout>;
  body: string;
  /** The turn's final reply, when it ended normally, for a summary to stand in for
   *  the body; null: no summary. */
  reply: string | null;
}

const pendingDone = new Map<string, PendingDone>();

/** Makes a done alert's body from the turn (Duck's summary headline, step W3), or
 *  null to keep the last line. Gets the turn's final reply, which the transcript
 *  may not have yet. Set by Duck at start; checks its own setting. */
export type DoneSummary = (instanceId: string, reply: string) => Promise<string | null>;
let doneSummary: DoneSummary | null = null;
/** How long a done alert waits for its summary before going out with the last line. */
const SUMMARY_WAIT_MS = 12_000;

export function setDoneSummary(fn: DoneSummary | null): void {
  doneSummary = fn;
}
/** instance id → background load at its last turn end. */
const lastBackground = new Map<string, number>();

function finalReply(env: HookEnvelope): string {
  const msg = env.event.last_assistant_message;
  return typeof msg === "string" ? msg : "";
}

function lastMessage(env: HookEnvelope): string {
  const line = finalReply(env).replace(/\s+/g, " ").trim();
  return line.length > 140 ? `${line.slice(0, 139)}…` : line;
}

function cancelDone(id: string): void {
  const p = pendingDone.get(id);
  if (!p) return;
  clearTimeout(p.timer);
  pendingDone.delete(id);
}

function onDoneHook(env: HookEnvelope): void {
  const id = env.instanceId;
  switch (env.event.hook_event_name) {
    case "Stop":
    case "StopFailure": {
      cancelDone(id);
      if (!config.done) return;
      const failed = env.event.hook_event_name === "StopFailure";
      const body = failed ? "Stopped on an error." : lastMessage(env) || "Finished its turn.";
      const reply = failed ? null : finalReply(env);
      if (!config.doneWaitForBackground) {
        deliverDone(id, body, reply);
        return;
      }
      const timer = setTimeout(() => {
        pendingDone.delete(id);
        if ((lastBackground.get(id) ?? 0) === 0) deliverDone(id, body, reply);
      }, TURN_END_GRACE_MS);
      pendingDone.set(id, { timer, body, reply });
      return;
    }
    // You moved on (a new prompt) or the session is gone — the turn's alert is moot.
    case "UserPromptSubmit":
    case "SessionEnd":
      cancelDone(id);
      return;
  }
}

function onDoneTurnEnded({ instanceId: id, pendingBackground }: TurnEnded): void {
  lastBackground.set(id, pendingBackground);
  const p = pendingDone.get(id);
  if (!p) return;
  cancelDone(id);
  if (config.done && pendingBackground === 0) deliverDone(id, p.body, p.reply);
}

/** The agent finished: a desktop toast and a phone push, on the enabled routes.
 *  With the turn's `reply`, the body is its summary headline when one comes in time. */
function deliverDone(id: string, body: string, reply: string | null): void {
  if (quiet(id)) return;
  if (!resolve(id)) return;
  const make = reply === null ? null : doneSummary;
  if (!make || reply === null) {
    sendDone(id, body);
    return;
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<null>((ok) => {
    timer = setTimeout(() => ok(null), SUMMARY_WAIT_MS);
  });
  void Promise.race([make(id, reply), late])
    .catch(() => null)
    .then((headline) => {
      clearTimeout(timer);
      sendDone(id, headline || body);
    });
}

function sendDone(id: string, body: string): void {
  // A step's end on autopilot (step P1) is Duck's to judge; it tells you when it stops.
  if (autopilotRunning(id)) return;
  const r = resolve(id);
  if (!r) return;
  const title = `○ done · ${label(r)}`;
  if (config.desktop) void notifyAlert(title, body).catch(() => {});
  if (config.phone) void remotePushSend(id, title, body).catch(() => {});
}

/** Duck's word about a session (its autopilot stopped, step P1): a desktop toast
 *  and a phone push, on the enabled routes, unless you're looking at it. */
export function alertAbout(id: string, title: string, body: string): void {
  if (watching(id)) return;
  const r = resolve(id);
  const head = r ? `${title} · ${label(r)}` : title;
  if (config.desktop) void notifyAlert(head, body).catch(() => {});
  if (config.phone) void remotePushSend(id, head, body).catch(() => {});
}

// --- lifecycle --------------------------------------------------------------

let started = false;

/** Start the routing + escalation engine. Idempotent and app-lifetime (mounted once
 *  from `App`). Loads persisted config, takes over needs-you delivery from the rail,
 *  and begins the escalation watch. */
export function initNotifications(): void {
  if (started) return;
  started = true;

  void getPref("notifications", DEFAULT_NOTIFICATION_PREFS)
    .then((c) => {
      // A toggle made before this resolved wins — don't overwrite it with the load.
      if (configDirty) return;
      config = { ...DEFAULT_NOTIFICATION_PREFS, ...c };
      for (const l of configListeners) l();
    })
    .catch(() => {});

  // Route fresh needs-you transitions (replaces the rail's old direct OS-toast call).
  // A prompt Duck's trust watcher answers on its own tells no one (`promptHold.ts`);
  // one it leaves to you is told once it has decided, if it's still waiting.
  onStatusTransition((id, phase, prev) => {
    if (phase !== "needs_you" || prev === "needs_you") return;
    void shouldTell(id).then((tell) => {
      if (tell && getLiveStatuses().get(id)?.phase === "needs_you") deliverNeedsYou(id);
    });
  });

  // Done alerts: turn ends from the hook stream, background load from the transcript.
  // A non-Tauri host has neither; the alerts just never fire.
  void onHookEvent(onDoneHook).catch(() => {});
  void onTurnEnded(onDoneTurnEnded).catch(() => {});

  tick();
  setInterval(tick, TICK_MS);
}
