// Status engine (step 2.2) — the heart of feature #1.
//
// Turns the hook stream (step 2.1's `hook-event`) into live per-instance card
// status. This is a frontend external store, ephemeral by design: live status
// reflects a *running* session, so it's derived fresh from hooks and never
// persisted (a stale "working" after a restart would lie — session restore is 3.8).
//
// Precedence — the two *resting* states (● needs-you, ○ done) are sticky against
// tool churn, because only **you** leave them, never a stray/late tool event:
//   • `permission_prompt` (`PermissionRequest` / `Notification`) → ● needs you.
//     While a tool waits on your approval, a *parallel batch* keeps emitting
//     `PreToolUse`/`PostToolUse` for its other tools, which must NOT stomp the
//     pending prompt — so no tool event ever downgrades a needs-you.
//   • Needs-you clears only on a definitive resume signal: `PostToolBatch` (the
//     batch you approved finished), `UserPromptSubmit`, `PermissionDenied`,
//     `Stop`/`StopFailure`, `SessionEnd`. There is **no timer** — a time-grace
//     fallback can't tell "you approved" from "an unrelated event arrived while the
//     prompt is still pending", which flickered needs-you → working spuriously. If
//     `PostToolBatch` doesn't fire, the needs-you simply holds until the turn's Stop.
//   • Done (`Stop`/`idle_prompt`) holds until you start a new turn: only
//     `UserPromptSubmit` (or a fresh `permission_prompt`) wakes it. A bare
//     `PreToolUse` does NOT — a finished agent only resumes when you act, so a
//     stray/late/duplicate PreToolUse must not flicker done → working.
//   • Everything else is "latest event wins": tool events → ◐ working,
//     `PreCompact`/`PostCompact` → a transient compacting overlay over the phase.
//
// (Note: this deliberately departs from the original §4.4 "everything sticky"
// sketch, which assumed `idle_prompt` = needs-you and had no resume signal —
// that produced a stuck needs-you after approving and a spurious needs-you when
// idle. The event model above matches what Claude Code actually emits.)
//
// Repaints are **debounced** (~150 ms): high-frequency tool events coalesce into
// one repaint, while attention/turn-boundary transitions bypass it (instant).
//
// What Claude Code actually sends (checked against 2.1.314 in a scratch PTY,
// 2026-10-30): a `/compact` fires `PreCompact` and `PostCompact` only, with no
// `UserPromptSubmit` before it and no `Stop` after it, so a compaction is not a
// turn and a session that compacts from rest is back at rest at `PostCompact`.
// `SessionStart` never arrives over an http hook (not at startup, not for a
// compaction), so nothing may wait on it. Hooks can still go missing (the app was
// restarted mid-turn, a POST failed), so `statusWatchdog.ts` settles a card whose
// screen has sat at an idle prompt box for a while (`reconcileStatus`).

import { useSyncExternalStore } from "react";
import { onHookEvent, type HookEnvelope, type HookEvent } from "../ipc/hooks";
import { toolActivity, type Activity } from "./activity";

/** One repaint per this window for debounced (tool-event) changes. Attention /
 *  turn-boundary transitions ignore it — they must be instant. */
const DEBOUNCE_MS = 150;

/** Live phase of a card, driven by the hook stream. Distinct from the persisted
 *  `InstanceStatus`: this only exists while a session is running. */
export type StatusPhase =
  | "idle" // session live, nothing happening yet (post-SessionStart / between turns)
  | "working" // ◐ actively doing work
  | "needs_you" // ● awaiting you (permission prompt)
  | "done" // ○ finished its turn, your move
  | "ended"; // session closed

export interface LiveStatus {
  phase: StatusPhase;
  /** Compaction overlay (PreCompact→PostCompact). Orthogonal to `phase` so a
   *  mid-work compaction returns cleanly to whatever the agent was doing; any
   *  later event clears it, so it can't get stuck. */
  compacting: boolean;
  /** Active subagents (SubagentStart − SubagentStop), for the nested spinner. */
  subagents: number;
  /** The kind of the latest tool this turn started (office plan O0.3); null before
   *  the turn's first tool. */
  activity: Activity | null;
  /** Epoch seconds of the last event that touched this card (live "ago"). */
  updatedAt: number;
  /** When the current needs-you began (epoch s); null whenever the phase isn't
   *  needs-you. Retained for display/debug ("waiting since …") — the phase logic no
   *  longer keys off it (a held needs-you clears on a resume signal, not a timer). */
  needsSince: number | null;
  /** The hook event that produced the current phase (tooltip/debug). */
  reason: string | null;
}

interface Reduction {
  entry: LiveStatus;
  /** True → bypass the debounce and repaint now (attention/turn-boundary). */
  instant: boolean;
}

/**
 * Classify a `Notification` event by its `notification_type` (design/docs): only a
 * permission prompt is the ● needs-you alarm; an idle prompt is just ○ your-move.
 * Falls back to sniffing `message` for clients that don't send the type.
 */
function notificationPhase(event: HookEvent): StatusPhase | null {
  const type = typeof event.notification_type === "string" ? event.notification_type : "";
  if (type === "permission_prompt") return "needs_you";
  if (type === "idle_prompt") return "done";
  if (type) return null; // auth_success / elicitation_* → not a status change
  const msg = typeof event.message === "string" ? event.message.toLowerCase() : "";
  if (msg.includes("permission")) return "needs_you";
  if (msg.includes("waiting for")) return "done";
  return null;
}

/**
 * Pure state transition: fold one hook event into the prior card status. Exported
 * so the precedence rules — the painful-to-retrofit part — are reasoned about (and
 * testable) in isolation from the store plumbing.
 */
export function reduceStatus(
  prev: LiveStatus | undefined,
  event: HookEvent,
  at: number,
): Reduction {
  const base: LiveStatus = prev ?? {
    phase: "idle",
    compacting: false,
    subagents: 0,
    activity: null,
    updatedAt: at,
    needsSince: null,
    reason: null,
  };
  const name = event.hook_event_name ?? "";
  const needsYou = base.phase === "needs_you";

  // Transition to `phase`, auto-managing `needsSince` (set on entry into needs-you,
  // preserved while it persists, else cleared) and clearing the compaction overlay
  // (any real event means compaction is over).
  const to = (phase: StatusPhase, instant: boolean, extra: Partial<LiveStatus> = {}): Reduction => ({
    entry: {
      ...base,
      ...extra,
      phase,
      compacting: false,
      updatedAt: at,
      reason: name || base.reason,
      needsSince: phase === "needs_you" ? (needsYou ? base.needsSince : at) : null,
    },
    instant,
  });
  // No observable change — return the prior entry so the store can skip a repaint.
  const keep = (): Reduction => ({ entry: base, instant: false });

  // A *new tool is starting* (PreToolUse): genuine new work — but it must never
  // reanimate a *resting* state on its own. `needs_you` holds until you act on the
  // prompt (cleared by PostToolBatch / UserPromptSubmit / Stop, below); `done` holds
  // until you start a new turn (UserPromptSubmit). A stray, duplicated, or late
  // PreToolUse that lands on a finished card is exactly the done→working flicker we
  // must not produce — only the user resumes a finished agent.
  const startWork = (): Reduction => {
    if (base.phase === "needs_you" || base.phase === "done") return keep();
    return to("working", false, { activity: toolActivity(event.tool_name ?? "", event.tool_input) });
  };
  // A tool/subagent *finished* (a completion): must never reanimate a resting state
  // (that's the done→working→done flicker) and never break a held needs-you. It only
  // advances active states and updates the subagent count under a held needs-you.
  const finishWork = (extra: Partial<LiveStatus> = {}): Reduction => {
    if (base.phase === "done") return keep();
    if (needsYou) {
      // Hold the needs-you; only repaint if the subagent count changed, so the
      // "ago" stays anchored to when you were first asked.
      return Object.keys(extra).length > 0 ? to("needs_you", false, extra) : keep();
    }
    return to("working", false, extra);
  };

  switch (name) {
    // --- turn boundaries (instant) ------------------------------------------
    case "SessionStart":
      // A compaction re-starts the session (same id) between PreCompact and
      // PostCompact. It isn't a new turn: a mid-turn auto-compaction must leave a
      // working card working, or a queued prompt would be delivered mid-turn. Nor
      // is compaction over yet: the TUI is still finishing it, and a prompt typed
      // now can sit in the box unsent. `PostCompact` lifts the overlay. (Over an
      // http hook no `SessionStart` arrives at all today; kept for one that does.)
      if (event.source === "compact") return keep();
      return to("idle", true, { subagents: 0, activity: null });
    case "SessionEnd": {
      // `/clear` fires `SessionEnd` with `reason: "clear"`, but it is a *rotation*,
      // not a death: the same `claude` process keeps running in the same cwd and
      // simply mints a fresh session id (verified empirically — no `SessionStart`
      // follows; the next `UserPromptSubmit` carries the new id and is re-correlated
      // by cwd in the backend `adopt` path). Marking the card "ended" here is the bug
      // that made `/clear` look like it killed the session — so treat a clear as a
      // fresh idle turn and let the next event light it back up. An in-console
      // `/resume` (`reason: "resume"`) swaps sessions the same way — the backend
      // adopts the resumed one by the console's instance id. Every other reason
      // (`prompt_input_exit`, `logout`, `other`) is a genuine end.
      const reason = typeof event.reason === "string" ? event.reason : "";
      const rotated = reason === "clear" || reason === "resume";
      return to(rotated ? "idle" : "ended", true, { subagents: 0, activity: null });
    }

    // --- you acted (instant): start a new turn, clearing any resting state ---
    case "UserPromptSubmit":
      return to("working", true, { activity: null });
    case "PermissionDenied": // auto-classifier denial; the turn continues
      return to("working", true);

    // --- attention / end-of-turn (instant) ----------------------------------
    case "PermissionRequest":
      return to("needs_you", true);
    case "Stop":
    case "StopFailure":
      return to("done", true, { subagents: 0 });
    case "Notification": {
      const phase = notificationPhase(event);
      if (!phase) return keep();
      // An idle notification must never downgrade a pending permission prompt.
      if (phase === "done" && needsYou) return keep();
      return to(phase, true);
    }

    // --- the gated batch resolved → the only signal that an *approval* let work
    // resume (no dedicated event fires on approve). Clears needs-you; never wakes
    // a resting "done".
    case "PostToolBatch":
      return needsYou ? to("working", true) : keep();

    // --- tool / subagent churn (debounced) ----------------------------------
    case "PreToolUse":
      return startWork(); // new tool advances active states; never wakes a resting one
    case "PostToolUse":
    case "PostToolUseFailure":
      return finishWork(); // completion → never wakes a resting state
    case "SubagentStart":
      return finishWork({ subagents: base.subagents + 1 });
    case "SubagentStop":
      return finishWork({ subagents: Math.max(0, base.subagents - 1) });

    // --- compaction overlay (instant so a quick compaction still paints) -----
    case "PreCompact":
      return base.compacting
        ? keep()
        : { entry: { ...base, compacting: true, updatedAt: at, reason: name }, instant: true };
    case "PostCompact":
      // Compaction finished → just lift the overlay and let the card return to
      // whatever it was doing. Both `/compact` and a mid-turn auto-compaction ride
      // on a working session, so the prior phase is "working"; the turn's own `Stop`
      // marks done. (Forcing done here would strand a still-working agent, since a
      // resting "done" is no longer woken by the resumed work's PreToolUse.) Only act
      // if we were actually compacting.
      return base.compacting
        ? { entry: { ...base, compacting: false, updatedAt: at, reason: name }, instant: true }
        : keep();

    default:
      // Unknown/other event: no status change.
      return keep();
  }
}

// --- transition listeners ---------------------------------------------------
// Called synchronously when a card's phase changes (before the React flush).
// Used to drive OS notifications without polling the store.

type TransitionListener = (
  instanceId: string,
  phase: StatusPhase,
  prevPhase: StatusPhase | null,
) => void;

const transitionListeners = new Set<TransitionListener>();

/** Subscribe to phase transitions (any direction). Returns an unsubscribe fn.
 *  Idempotent: calling subscribe twice with the same reference is a no-op. */
export function onStatusTransition(cb: TransitionListener): () => void {
  transitionListeners.add(cb);
  return () => {
    transitionListeners.delete(cb);
  };
}

/** Called synchronously when a card's compaction overlay lifts, with its new
 *  entry. A `/compact` run from an idle session ends with no phase change at all
 *  (just PreCompact→PostCompact), so a phase listener alone never sees it finish. */
type CompactionEndListener = (instanceId: string, live: LiveStatus) => void;

const compactionEndListeners = new Set<CompactionEndListener>();

/** Subscribe to compaction ending (the overlay lifting). Returns an unsubscribe fn. */
export function onCompactionEnd(cb: CompactionEndListener): () => void {
  compactionEndListeners.add(cb);
  return () => {
    compactionEndListeners.delete(cb);
  };
}

// --- store ------------------------------------------------------------------
// `latest` is the authoritative state, updated synchronously on every event.
// `committed` is what React sees via getSnapshot; it only advances on a flush
// (instant, or the debounce timer firing), which is how repaints coalesce.
// Code outside React reads `latest` (`getLiveStatuses`): the listeners run before
// the flush, and one reading `committed` there saw the card as it was *before*
// the event it was hearing about — the queue saw a just-finished turn as still
// working and kept its prompt, which then waited for a transition that never came.

let latest: ReadonlyMap<string, LiveStatus> = new Map();
let committed = latest;
let timer: ReturnType<typeof setTimeout> | null = null;
const listeners = new Set<() => void>();

function notify(): void {
  for (const l of listeners) l();
}

function flushNow(): void {
  if (timer !== null) {
    clearTimeout(timer);
    timer = null;
  }
  committed = latest;
  notify();
}

function scheduleFlush(): void {
  // A timer already pending will pick up whatever `latest` holds when it fires —
  // that's the coalescing. (No per-card timers: one batched repaint per window is
  // strictly cheaper than the §4.4 "per card" budget and visually identical.)
  if (timer !== null) return;
  timer = setTimeout(() => {
    timer = null;
    committed = latest;
    notify();
  }, DEBOUNCE_MS);
}

/** Store `entry` for `instanceId`, tell the listeners what changed, and repaint. */
function commit(instanceId: string, prev: LiveStatus | undefined, entry: LiveStatus, instant: boolean): void {
  const next = new Map(latest);
  next.set(instanceId, entry);
  latest = next;
  // Notify transition listeners synchronously on any phase change. `keep()`
  // returns the same object reference, so this only fires on real transitions.
  if (entry.phase !== prev?.phase) {
    for (const l of transitionListeners) l(instanceId, entry.phase, prev?.phase ?? null);
  }
  if (prev?.compacting && !entry.compacting) {
    for (const l of compactionEndListeners) l(instanceId, entry);
  }
  if (instant) flushNow();
  else scheduleFlush();
}

/** Fold one accepted hook event into the store. */
export function ingestHookEvent(envelope: HookEnvelope): void {
  const { instanceId, receivedAt, event } = envelope;
  const prev = latest.get(instanceId);
  const { entry, instant } = reduceStatus(prev, event, receivedAt);
  if (entry === prev) return; // no observable change (e.g. tool churn under needs-you)
  commit(instanceId, prev, entry, instant);
}

/**
 * Settle a card whose hooks went missing: the watchdog (`statusWatchdog.ts`) saw
 * its screen at an idle prompt box, with no spinner, for a while. A stuck
 * compaction overlay lifts (its `PostCompact` was lost); a stuck "working" turns
 * done (its `Stop` was lost). Listeners hear it as they would the hook, so a
 * queued prompt goes in and the autopilot reviews the turn. A resting or
 * needs-you card is left alone. Returns whether anything changed.
 */
export function reconcileStatus(instanceId: string, at: number = Math.floor(Date.now() / 1000)): boolean {
  const prev = latest.get(instanceId);
  if (!prev || (prev.phase !== "working" && !prev.compacting)) return false;
  const phase: StatusPhase = prev.phase === "working" ? "done" : prev.phase;
  const entry: LiveStatus = {
    ...prev,
    phase,
    compacting: false,
    subagents: phase === "done" ? 0 : prev.subagents,
    updatedAt: at,
    reason: "reconciled",
  };
  commit(instanceId, prev, entry, true);
  return true;
}

/**
 * Give a card the status its screen shows when no hook has said anything yet: a
 * console adopted after a page reload, or one just resumed (no `SessionStart`
 * arrives over http). Until then the session reads as offline, so nothing (a run's
 * Continue, a landing, `send_to_worker`) would reach it. Only a card with no status
 * is seeded; the next hook takes over as usual. Returns whether it was seeded.
 */
export function seedStatus(instanceId: string, phase: "idle" | "working", at: number = Math.floor(Date.now() / 1000)): boolean {
  if (latest.has(instanceId)) return false;
  const entry: LiveStatus = { phase, compacting: false, subagents: 0, activity: null, updatedAt: at, needsSince: null, reason: "seen" };
  commit(instanceId, undefined, entry, true);
  return true;
}

/**
 * Optimistically mark an instance "done" because *you* interrupted it (Esc /
 * Ctrl+C / the rail interrupt action). Interrupting fires no hook we can observe,
 * so without this the dot would sit on ◐ working forever. If the interrupt didn't
 * actually stop the turn, the agent's next `PreToolUse` legitimately wakes it back
 * to working (see the reducer), so this is safe to apply eagerly.
 */
export function markInterrupted(instanceId: string): void {
  const prev = latest.get(instanceId);
  if (prev && prev.phase === "ended") return; // session's gone; nothing to interrupt
  const entry: LiveStatus = {
    phase: "done",
    compacting: false,
    subagents: 0,
    activity: null,
    updatedAt: Math.floor(Date.now() / 1000),
    needsSince: null,
    reason: "interrupt",
  };
  const next = new Map(latest);
  next.set(instanceId, entry);
  latest = next;
  flushNow();
}

/** Drop a card's live status (on console close / instance kill), so the row falls
 *  back to its persisted placeholder immediately rather than holding stale state. */
export function clearLiveStatus(instanceId: string): void {
  if (!latest.has(instanceId)) return;
  const next = new Map(latest);
  next.delete(instanceId);
  latest = next;
  flushNow();
}

/**
 * Start consuming the hook stream. Idempotent and **never torn down**: the hook
 * stream lives for the whole app session, so a single permanent subscription is
 * correct — and tracking the subscription as a stored promise (rather than a
 * boolean we'd reset on cleanup) sidesteps React StrictMode's double mount, which
 * would otherwise double-process every event (e.g. double-counting subagents).
 */
let subscription: Promise<unknown> | null = null;
export function initStatusEngine(): void {
  if (subscription) return;
  // Swallow a non-Tauri host (e.g. `vite preview` in a plain browser) or a bridge
  // that failed to start: live status just won't update, app import still works.
  subscription = onHookEvent(ingestHookEvent).catch(() => {});
}

function subscribe(cb: () => void): () => void {
  listeners.add(cb);
  return () => {
    listeners.delete(cb);
  };
}

function getSnapshot(): ReadonlyMap<string, LiveStatus> {
  return committed;
}

/** Read live status outside React (e.g. keyboard-command handlers, the prompt
 *  queues): the latest state, including an event still waiting for its repaint. */
export function getLiveStatuses(): ReadonlyMap<string, LiveStatus> {
  return latest;
}

/** Subscribe a component to the live status map (keyed by instance id). */
export function useLiveStatuses(): ReadonlyMap<string, LiveStatus> {
  return useSyncExternalStore(subscribe, getSnapshot);
}
