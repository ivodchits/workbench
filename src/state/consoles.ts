// Consoles store (step 1.5, extended in 1.6) — the runtime registry of console
// *panels*. Distinct from the SQLite-backed `registry` store: an instance row is
// a saved config that always exists; a console is the panel you launch for it.
//
// Membership here is the source of truth that the dockview `Workspace` (1.6)
// reconciles its panels against: each entry maps 1:1 to a Console panel in the
// dock. A console can be:
//   • spawning/running/error — a live PTY+terminal,
//   • dormant — a placeholder restored from a saved layout, awaiting a relaunch.
// Dormant entries are how "reopen → same layout" works without auto-launching
// `claude`: the box returns in place, the PTY does not. Clicking it relaunches a
// fresh session; `Ctrl+Shift+R` relaunches it *resumed* (`resumeConsole`, step 3.8).
// A placeholder whose PTY is still running (the page reloaded while the app kept
// going) attaches to it instead (`adoptLive`).
//
// A tiny external store exposed to React via `useSyncExternalStore`.

import { useSyncExternalStore } from "react";
import { ptyLiveList, type LivePty, type RemoteSpawn, type SpawnKind, type SpawnResult } from "../ipc/pty";
import type { Instance } from "../ipc/registry";
import { applyInstanceUsage, getRegistry, updateInstance } from "./registry";
import { clearLiveStatus } from "./status";
import { cancelQueued } from "./queue";
import { release } from "../panels/terminalPool";
import { isHeadless } from "./headlessFlag";

/** Browsers cap live WebGL contexts (~16); we reserve a margin (design §5 /
 *  decision 14). The first `WEBGL_CAP` *live* consoles render via WebGL; the rest
 *  fall back to xterm's DOM renderer. Invisible in practice at this scale. */
export const WEBGL_CAP = 10;

export type ConsoleStatus = "dormant" | "spawning" | "running" | "error";

export interface ConsoleSession {
  instanceId: string;
  /** Resolved working directory the PTY launched in (empty while dormant). */
  cwd: string;
  kind: SpawnKind;
  /** Whether this console claimed a WebGL renderer slot (sticky for its life). */
  webgl: boolean;
  status: ConsoleStatus;
  /** Minted session UUID, known once the spawn resolves. */
  sessionId: string | null;
  /** When set, this console was launched to *resume* that claude session
   *  (`claude --resume <id>`, step 3.8) rather than start a fresh one — so its
   *  spawn keeps the existing context/tokens instead of zeroing them. Null for a
   *  normal fresh launch. */
  resumeSessionId: string | null;
  /** Spawn failure message, when `status === "error"`. */
  error: string | null;
  /** When set, this console drives a remote `claude` over SSH+tmux (step 3.12)
   *  rather than a local child. Null for a local instance. */
  remote: RemoteSpawn | null;
  /** When true, this console has been torn off into its own OS window (step 4.2):
   *  its PTY stays live but the panel is gone from the main dock and the dock's
   *  terminal was released without killing the child. The Workspace reconciler skips
   *  it (no main-dock panel) until it docks back. */
  tornOff?: boolean;
  /** Started for Duck without being shown (a worker, step D1): while its project
   *  isn't on screen, a hidden holder (`BackgroundConsoles`) mounts it so it
   *  spawns; it joins the dock like any console when you open its project. */
  background?: boolean;
  /** Minimized: it keeps running (its PTY and pooled terminal stay alive) but has
   *  no panel in the dock; the rail shows it as usual, and opening it there (any
   *  foreground open or focus) brings it back. A run's workers start this way. */
  minimized?: boolean;
  /** A headless worker (step D4): `claude -p` over stream-json, no PTY. It shows
   *  the transcript view; `state/headless` runs the process. */
  headless?: boolean;
  /** Monotonic focus stamp; the active console has the highest. */
  focusSeq: number;
  /** Which launch this is (`openConsole` / `resumeConsole` stamp a new one). The
   *  terminal that spawns it is keyed by it, so a relaunch always remounts and
   *  spawns: `resumeConsole` releases the old pooled terminal, and a terminal still
   *  mounted with the same props would never acquire a new one. */
  launch?: number;
}

/** Whether a console can show its transcript (step T3): it needs a running local
 *  session. A dormant or failed console has none, and a remote one keeps its
 *  transcript on the other machine. */
export function canShowTranscript(session: ConsoleSession | null | undefined): boolean {
  return session != null && session.status === "running" && session.kind === "claude" && !session.remote;
}

/** Build the remote launch descriptor for `instance`, or null when its project is
 *  local (step 3.12). Reads the project from the registry store for the SSH dest +
 *  remote dir; the instance carries its own tmux session name. */
function remoteSpawnFor(instance: Instance): RemoteSpawn | null {
  const project = getRegistry().projects.find((p) => p.id === instance.projectId);
  if (!project?.remoteSshDest || !instance.remoteTmuxSession) return null;
  return {
    dest: project.remoteSshDest,
    session: instance.remoteTmuxSession,
    dir: project.remoteDir ?? instance.workingDir,
  };
}

interface ConsolesState {
  /** Console panels in creation order (stable render order). */
  open: ConsoleSession[];
  /** The focused console, or null when none are open. */
  activeId: string | null;
}

let state: ConsolesState = { open: [], activeId: null };
let focusSeq = 0;
let launchSeq = 0;
const listeners = new Set<() => void>();

function emit(next: ConsolesState): void {
  state = next;
  rememberMinimized();
  for (const l of listeners) l();
}

// Which consoles are minimized, kept for the page's lifetime in the session store:
// after a reload their PTYs still run, and `adoptLive`/`adoptStrays` bring them
// back minimized rather than into the dock. A restart ends the PTYs, so it's moot.
const MINIMIZED_KEY = "wb.minimizedConsoles";
const wasMinimized: Set<string> = (() => {
  try {
    const raw = globalThis.sessionStorage?.getItem(MINIMIZED_KEY);
    return new Set<string>(raw ? (JSON.parse(raw) as string[]) : []);
  } catch {
    return new Set<string>();
  }
})();
let minimizedSaved = "";

function rememberMinimized(): void {
  const ids = state.open.filter((c) => c.minimized).map((c) => c.instanceId);
  const json = JSON.stringify(ids);
  if (json === minimizedSaved) return;
  minimizedSaved = json;
  try {
    globalThis.sessionStorage?.setItem(MINIMIZED_KEY, json);
  } catch {
    /* no session storage (tests): nothing to keep */
  }
}

function subscribe(cb: () => void): () => void {
  listeners.add(cb);
  return () => {
    listeners.delete(cb);
  };
}

function getSnapshot(): ConsolesState {
  return state;
}

/** Hear every change to the open consoles (the headless workers follow them). */
export function onConsolesChanged(cb: () => void): () => void {
  return subscribe(cb);
}

/** Read the open consoles outside React (used by the Workspace's swap reconcile,
 *  which runs synchronously right after `hydrateDormant` — before React commits a
 *  render, so the hook-backed refs would still be stale). */
export function getOpenConsoles(): ConsoleSession[] {
  return state.open;
}

/** The active console id, read outside React (see `getOpenConsoles`). */
export function getActiveConsoleId(): string | null {
  return state.activeId;
}

function patchSession(instanceId: string, patch: Partial<ConsoleSession>): void {
  const open = state.open.map((c) =>
    c.instanceId === instanceId ? { ...c, ...patch } : c,
  );
  emit({ ...state, open });
}

/** Count live consoles (dormant ones hold no PTY and no renderer slot). */
function liveWebglCount(): number {
  return state.open.filter((c) => c.webgl && c.status !== "dormant").length;
}

/** How a console is launched. `background` starts it without focusing it;
 *  `minimized` starts it out of the dock (see `ConsoleSession.minimized`). */
export interface LaunchOpts {
  background?: boolean;
  minimized?: boolean;
}

/** Whether a (re)launch comes up minimized: a foreground launch is shown; one in
 *  the background is minimized when asked, or when the console it replaces was. */
function launchMinimized(opts: LaunchOpts, existing: ConsoleSession | undefined): boolean {
  if (!opts.background) return false;
  return opts.minimized ?? existing?.minimized ?? false;
}

/**
 * Open the console for `instance`, focusing it if already live, or relaunching
 * it if it was a dormant placeholder. A fresh/relaunched console starts in
 * `spawning`; the hosting panel drives the PTY and reports back via
 * `markSpawned` / `markError`.
 *
 * `background` starts it without focusing it (see `ConsoleSession.background`);
 * one already live is left as it is.
 */
export function openConsole(instance: Instance, opts: LaunchOpts = {}): void {
  const existing = state.open.find((c) => c.instanceId === instance.id);
  if (existing && existing.status !== "dormant") {
    if (!opts.background) focusConsole(instance.id);
    return;
  }

  const live: Omit<ConsoleSession, "instanceId"> = {
    cwd: instance.workingDir,
    kind: "claude",
    webgl: liveWebglCount() < WEBGL_CAP,
    status: "spawning",
    sessionId: null,
    resumeSessionId: null,
    remote: remoteSpawnFor(instance),
    error: null,
    focusSeq: opts.background ? 0 : ++focusSeq,
    background: opts.background || undefined,
    minimized: launchMinimized(opts, existing) || undefined,
    headless: isHeadless(instance.id) || undefined,
    launch: ++launchSeq,
  };
  const activeId = opts.background ? state.activeId : instance.id;

  if (existing) {
    // Relaunch a dormant placeholder in place — the panel already exists.
    patchSession(instance.id, live);
    emit({ ...state, activeId });
    return;
  }

  const session: ConsoleSession = { instanceId: instance.id, ...live };
  emit({ open: [...state.open, session], activeId });
}

/**
 * Relaunch `instance`'s console to **resume** a claude session (`claude --resume
 * <id>`, step 3.8). `sessionId` selects which session to continue (the resume picker
 * passes a chosen one); omit it to resume the instance's `lastSessionId` (the legacy
 * `Ctrl+Shift+R` behavior).
 *
 * Always tears down any existing console+PTY for the instance first, then opens a
 * fresh one carrying `resumeSessionId`. The full close→release→re-add (rather than
 * an in-place status flip) is deliberate: it's the proven relaunch path (see
 * worktree `relaunchLiveConsole`) — it disposes the old pooled terminal so the
 * remounted panel re-`acquire`s and actually respawns, including for a console
 * still reading "running" after its claude self-exited (no live terminal would
 * respawn from a mere status change). `release` no-ops when there's no pooled
 * terminal (a dormant placeholder), so the restored-layout case is covered too.
 *
 * Unconditionally relaunches — the resume picker handles the "instance is busy"
 * warning, and tearing down a live PTY to resume into it is the intended behavior.
 * An instance with no past session starts a fresh one. `background` starts it
 * without focusing it, as `openConsole` does.
 */
export function resumeConsole(
  instance: Instance,
  sessionId?: string,
  opts: LaunchOpts = {},
): void {
  const existing = state.open.find((c) => c.instanceId === instance.id);
  if (existing) {
    closeConsole(instance.id);
    release(instance.id); // the only path that kills the PTY (see terminalPool)
  }
  const session: ConsoleSession = {
    instanceId: instance.id,
    cwd: instance.workingDir,
    kind: "claude",
    webgl: liveWebglCount() < WEBGL_CAP,
    status: "spawning",
    sessionId: null,
    resumeSessionId: sessionId ?? instance.lastSessionId,
    remote: remoteSpawnFor(instance),
    error: null,
    focusSeq: opts.background ? 0 : ++focusSeq,
    background: opts.background || undefined,
    minimized: launchMinimized(opts, existing) || undefined,
    headless: isHeadless(instance.id) || undefined,
    launch: ++launchSeq,
  };
  emit({ open: [...state.open, session], activeId: opts.background ? state.activeId : instance.id });
}

/**
 * Seed dormant placeholders for `instanceIds` not already open — used by the
 * Workspace to back the console panels a saved layout restores. Idempotent.
 */
export function hydrateDormant(instanceIds: string[]): void {
  const present = new Set(state.open.map((c) => c.instanceId));
  const additions = instanceIds
    .filter((id) => !present.has(id))
    .map<ConsoleSession>((instanceId) => ({
      instanceId,
      cwd: "",
      kind: "claude",
      webgl: false,
      status: "dormant",
      sessionId: null,
      resumeSessionId: null,
      remote: null,
      error: null,
      focusSeq: 0,
    }));
  if (additions.length === 0) return;
  emit({ ...state, open: [...state.open, ...additions] });
  void ptyLiveList()
    .then((live) => adoptLive(live, additions.map((a) => a.instanceId)))
    .catch(() => {});
}

/**
 * Bring placeholders whose PTY is still running back to life: they mount as
 * `running`, which attaches to the live PTY and replays its scrollback (the
 * dock-back path) instead of spawning. The PTYs live in the backend, so after a
 * page reload (a renderer crash, Duck moving to this machine) the sessions are
 * still there; on a cold start there are none and the placeholders stay dormant.
 * Only entries still dormant are touched: one relaunched meanwhile is left alone.
 */
export function adoptLive(live: LivePty[], instanceIds: string[]): void {
  const byId = new Map(live.map((l) => [l.instanceId, l]));
  const wanted = new Set(instanceIds);
  let slots = WEBGL_CAP - liveWebglCount();
  let changed = false;
  const open = state.open.map((c) => {
    const l = byId.get(c.instanceId);
    if (!l || !wanted.has(c.instanceId) || c.status !== "dormant") return c;
    changed = true;
    const instance = getRegistry().instances.find((i) => i.id === c.instanceId);
    return {
      ...c,
      cwd: l.cwd,
      kind: "claude" as const,
      webgl: slots-- > 0,
      status: "running" as const,
      sessionId: l.sessionId,
      remote: instance ? remoteSpawnFor(instance) : null,
      minimized: wasMinimized.has(c.instanceId) || undefined,
    };
  });
  if (changed) emit({ ...state, open });
}

/**
 * After a page reload, take back every session whose PTY still runs but that no
 * restored layout brought back: a run's workers and Duck's (started in the
 * background), and sessions of projects not on screen. Each comes back as a
 * background console attached to its PTY, so its hooks, its screen and Duck's
 * port see it live again (AM7.4) instead of offline until someone opens it. PTYs
 * that aren't a session's (shells, plugin tasks) are left to their own stores.
 */
export function adoptStrays(live: LivePty[]): string[] {
  const present = new Set(state.open.map((c) => c.instanceId));
  const instances = new Map(getRegistry().instances.map((i) => [i.id, i]));
  const strays = live.filter((l) => !present.has(l.instanceId) && instances.has(l.instanceId));
  if (!strays.length) return [];
  let slots = WEBGL_CAP - liveWebglCount();
  const added = strays.map<ConsoleSession>((l) => ({
    instanceId: l.instanceId,
    cwd: l.cwd,
    kind: "claude",
    webgl: slots-- > 0,
    status: "running",
    sessionId: l.sessionId,
    resumeSessionId: null,
    remote: remoteSpawnFor(instances.get(l.instanceId)!),
    error: null,
    focusSeq: 0,
    background: true,
    minimized: wasMinimized.has(l.instanceId) || undefined,
  }));
  emit({ ...state, open: [...state.open, ...added] });
  return added.map((c) => c.instanceId);
}

/**
 * Flag/unflag a console as torn off into its own OS window (step 4.2). Setting it
 * true makes the Workspace reconciler drop its main-dock panel without killing the
 * PTY; setting it false (dock-back) lets the reconciler re-add the panel, which
 * re-attaches to the still-live PTY. No-op if the console isn't open.
 */
export function setConsoleTornOff(instanceId: string, tornOff: boolean): void {
  if (!state.open.some((c) => c.instanceId === instanceId)) return;
  patchSession(instanceId, { tornOff });
}

/** Invoked when a *torn-off* console is closed from the rail, so the orchestrator
 *  (state/tearoff) can close its OS window. Registered by `registerConsoleTornCloser`
 *  to avoid an import cycle (tearoff imports this store). */
let tornCloser: ((instanceId: string) => void) | null = null;

/** Wire the torn-off-window closer (called once from the main window's init). */
export function registerConsoleTornCloser(fn: ((instanceId: string) => void) | null): void {
  tornCloser = fn;
}

/** Make `instanceId` the focused console, bringing it back into the dock when it
 *  was minimized (no-op if not open, or already active and shown). */
export function focusConsole(instanceId: string): void {
  const session = state.open.find((c) => c.instanceId === instanceId);
  if (!session) return;
  if (state.activeId === instanceId && !session.minimized) return;
  const open = state.open.map((c) =>
    c.instanceId === instanceId ? { ...c, focusSeq: ++focusSeq, minimized: undefined } : c,
  );
  emit({ open, activeId: instanceId });
}

/**
 * Minimize a console: its panel leaves the dock (the Workspace reconciler drops
 * it without tearing it down) while its session keeps running, and the rail shows
 * it as usual; `focusConsole` (a click on its rail row) brings it back. Focus
 * falls to the most recently focused console still shown. No-op for a console
 * that isn't open or is torn off.
 */
export function minimizeConsole(instanceId: string): void {
  const session = state.open.find((c) => c.instanceId === instanceId);
  if (!session || session.minimized || session.tornOff) return;
  const open = state.open.map((c) => (c.instanceId === instanceId ? { ...c, minimized: true } : c));
  let activeId = state.activeId;
  if (activeId === instanceId) activeId = lastFocusedShown(open);
  emit({ open, activeId });
}

/** The most recently focused of `open` that isn't minimized, or null. */
function lastFocusedShown(open: ConsoleSession[]): string | null {
  const shown = open.filter((c) => !c.minimized);
  return shown.length ? shown.reduce((a, b) => (b.focusSeq > a.focusSeq ? b : a)).instanceId : null;
}

/** How to launch `instanceId` again after a teardown (a worktree move) so it
 *  comes back as it was: a minimized console stays out of the dock. */
export function relaunchOpts(instanceId: string): LaunchOpts {
  const minimized = state.open.find((c) => c.instanceId === instanceId)?.minimized;
  return minimized ? { background: true, minimized: true } : {};
}

/**
 * Record a successful spawn: flip the console to `running` and persist the minted
 * session id onto the instance row (so a later resume can continue it).
 *
 * A fresh (re)launch mints a brand-new, empty session, so its context window starts
 * at 0. We clear the previous session's token figures — both immediately in the
 * store and durably in the DB — so a re-launched console (after closing the panel or
 * restarting the app) never inherits last session's count; the tailer then refills
 * the window from the new session's first turn.
 *
 * A **resume** (`claude --resume`, step 3.8) is the opposite: it continues the same
 * session and transcript, so we keep the existing tokens (the `lastSessionId` is
 * unchanged) and skip the zeroing — the tailer keeps the window where the session
 * left off.
 *
 * Note we deliberately do *not* update `session.cwd` here: it's a dependency of
 * the hosting terminal's effect, so mutating it would tear the PTY down and
 * respawn. The working dir is fixed for a console's lifetime.
 */
export function markSpawned(instanceId: string, result: SpawnResult): void {
  const resumed = state.open.find((c) => c.instanceId === instanceId)?.resumeSessionId != null;
  patchSession(instanceId, { status: "running", sessionId: result.sessionId });
  if (resumed) return;
  const zero = {
    inputTokens: 0,
    outputTokens: 0,
    cacheCreationTokens: 0,
    cacheReadTokens: 0,
  };
  applyInstanceUsage({ instanceId, ...zero });
  void updateInstance(instanceId, { lastSessionId: result.sessionId, ...zero });
}

/** Record a spawn failure so the console can surface it in place. */
export function markError(instanceId: string, message: string): void {
  patchSession(instanceId, { status: "error", error: message });
}

/**
 * Close a console: drop it from the open set entirely (panel removed too, via
 * the Workspace reconciler). Unmounting its host terminates the PTY (the host's
 * cleanup calls `ptyKill`), so the instance row survives and can relaunch. Focus
 * falls back to the most-recently-focused remaining console.
 */
export function closeConsole(instanceId: string): void {
  const session = state.open.find((c) => c.instanceId === instanceId);
  if (!session) return;
  // If this console lives in a torn-off OS window (step 4.2), close that window —
  // its panel isn't in the main dock, so the dock's remove-handler won't fire. The
  // caller is responsible for killing the PTY (the rail's kill paths call `release`).
  if (session.tornOff) tornCloser?.(instanceId);
  // Drop any live hook-fed status so the row doesn't hold a stale "working"/"needs
  // you" after its PTY is gone (the backend also unmaps the session, so late events
  // are filtered out — this just clears the visual immediately). (step 2.2)
  clearLiveStatus(instanceId);
  // Drop any queued follow-up prompt (step 3.5): with the PTY gone there's nothing
  // to send it into, and the Stop that would fire it will never come.
  cancelQueued(instanceId);
  const open = state.open.filter((c) => c.instanceId !== instanceId);
  let activeId = state.activeId;
  // Focus falls to a console you can see: never to a minimized one.
  if (activeId === instanceId) activeId = lastFocusedShown(open);
  emit({ open, activeId });
}

// --- React binding ----------------------------------------------------------

/** Subscribe a component to the consoles store. */
export function useConsoles(): ConsolesState {
  return useSyncExternalStore(subscribe, getSnapshot);
}
