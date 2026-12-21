import { useEffect, useState } from "react";
import InstanceManager from "./panels/InstanceManager";
import AppearanceMenu from "./panels/AppearanceMenu";
import RemoteAccessMenu from "./panels/RemoteAccessMenu";
import OfficeButton from "./panels/OfficeButton";
import NotificationsMenu from "./panels/NotificationsMenu";
import NotesSyncMenu from "./panels/NotesSyncMenu";
import { initNotesSync } from "./state/notesSync";
import AssistantMenu from "./panels/AssistantMenu";
import AssistantDrawer from "./panels/Assistant/Drawer";
import DuckButton from "./panels/Assistant/DuckButton";
import { initAssistant } from "./assistant";
import RemoteMirror from "./panels/RemoteMirror";
import Inbox from "./panels/Inbox";
import Workspace from "./panels/Workspace";
import BackgroundConsoles from "./panels/BackgroundConsoles";
import AutonomousView from "./panels/Autonomous/AutonomousView";
import AutoSwitch from "./panels/Autonomous/AutoSwitch";
import { liveRunOf, useAutoState } from "./autonomous/client";
import { initAutoMode, showingControlRoom, useAutoModes } from "./state/autoMode";
import PresetsBar from "./panels/PresetsBar";
import ProjectToolbar from "./panels/ProjectToolbar";
import { initPlugins } from "./state/plugins";
import { initCards } from "./state/cards";
import { initTasks } from "./state/tasks";
import TemplateLibraryHost from "./panels/TemplateLibrary";
import QueuePromptHost from "./panels/QueuePromptDialog";
import CommandPaletteHost from "./panels/CommandPalette";
import { speakFocusedSelection } from "./panels/terminalPool";
import ResumePickerHost from "./panels/ResumePicker";
import KeymapEditorHost from "./panels/KeymapEditor";
import { adoptStrays, canShowTranscript, getActiveConsoleId, getOpenConsoles, useConsoles } from "./state/consoles";
import { ptyLiveList } from "./ipc/pty";
import { appLog } from "./ipc/appLog";
import { initViewModes, toggleViewMode } from "./state/viewMode";
import { getActivePanelId } from "./state/dock";
import { REMOTE_CONSOLE_PREFIX } from "./panels/remoteSession";
import { copyLastResponse } from "./panels/consoleCommands";
import { runNextFromField } from "./panels/nextStep";
import { useRegistry } from "./state/registry";
import {
  getActiveProject,
  initActiveProject,
  setActiveProject,
  useActiveProject,
} from "./state/activeProject";
import { useGlobalKeys } from "./keyboard";
import { loadKeymap } from "./keyboard/keymap";
import { registerCommand, runCommand } from "./keyboard/bus";
import { runAction } from "./keyboard/commands";
import { getHookServerStatus, onHookEvent } from "./ipc/hooks";
import { initStatusEngine } from "./state/status";
import { initStatusWatchdog } from "./state/statusWatchdog";
import { initPendingChoices } from "./state/pendingChoice";
import { initInbox } from "./state/inbox";
import { initChoiceWatch } from "./state/choiceWatch";
import { initHeadless } from "./state/headless";
import { initUsageEngine } from "./state/usage";
import { initUsageLimits, useUsageLimits } from "./state/usageLimits";
import { initAppearance, useFontZoomWheel } from "./state/appearance";
import { initTearOff } from "./state/tearoff";
import { initRemoteActions } from "./state/remoteActions";
import { initNotifications } from "./state/notifications";
import { startDuckBadge } from "./state/duckBadgeHost";
import { initRemoteServer } from "./state/remoteServer";
import { initFleet } from "./state/fleet";
import { initFleetView } from "./state/fleetView";
import { initMedia } from "./state/media";
import { initNoiseGuard } from "./state/noiseGuard";
import { initToolEdits } from "./state/toolEdits";
import { draftImageNames } from "./state/composer";
import { prunePastedImages } from "./ipc/os";
import RemoteApprovalHost from "./panels/RemoteApproval";
import HandoverOverlay from "./panels/HandoverOverlay";
import DayLogQuitOverlay from "./panels/DayLogQuitOverlay";
import { getProfileUsageLimits, type ProfileLimits, type RateWindow } from "./ipc/usageLimits";
import { formatCountdown, formatAgo } from "./util/format";
import { GLYPH } from "./theme";

// Step 1.5 turned the cockpit into its real shape: the Instance Manager rail on
// the left drives the panel surface, where clicking an instance launches (or
// focuses) its claude console. Step 1.6 replaces the interim console grid with a
// `dockview` Workspace — split / tab / float in-window, layout saved & restored —
// and makes the rail collapsible. Step 1.6b makes the workspace per-project: the
// rail's project selection drives which project's dock is on screen.

function App() {
  const { open, activeId } = useConsoles();
  const { projects, loaded } = useRegistry();
  const activeProjectId = useActiveProject();
  const [railCollapsed, setRailCollapsed] = useState(false);
  const [prefsReady, setPrefsReady] = useState(false);

  // Apply the persisted theme preset, CRT toggle, and font scale on launch (step
  // 3.9); a missing pref falls back to the default. Idempotent.
  useEffect(() => {
    void initAppearance();
  }, []);

  // Apply persisted keyboard remaps (step 3.10) before the first keypress.
  useEffect(() => {
    void loadKeymap();
  }, []);

  // Ctrl + mouse wheel anywhere adjusts the global font scale (step 3.9).
  useFontZoomWheel();

  // Start the status engine (hook stream → live card status, step 2.2) and the
  // usage engine (transcript stream → live token figures, step 3.1). Both are
  // idempotent + app-lifetime, so no cleanup — see their init functions.
  useEffect(() => {
    initStatusEngine();
    // Settles a card whose turn-end or post-compact hook never came.
    initStatusWatchdog();
    // After a page reload, sessions whose PTY still runs but no restored layout
    // brought back (a run's workers) come back in the background (AM7.4). After
    // the layout's own restore, which adopts its consoles in place.
    setTimeout(
      () =>
        void ptyLiveList()
          .then((live) => {
            const taken = adoptStrays(live);
            // A reload is told from a start by these (AM7.7).
            appLog("info", `consoles: ${live.length} terminals were still running; ${taken.length} taken back${taken.length ? `: ${taken.join(", ")}` : ""}`);
          })
          .catch((e: unknown) => console.warn("consoles: the running terminals weren't read", e)),
      4000,
    );
    initPendingChoices();
    // Keep each pending prompt's options and outcome current with no card on
    // screen, for the phone (step R5).
    initChoiceWatch();
    // What waits on you (efficiency plan I1), kept across restarts.
    initInbox();
    // Duck's headless workers (step D4): their processes follow their consoles.
    initHeadless();
    initUsageEngine();
    initUsageLimits();
    // Wire the tear-off store→window closers (step 4.2), so killing a torn-off
    // console/shell from the rail also closes its OS window.
    initTearOff();
    // Remote access (step 4.3): start consuming actions from paired clients and load
    // the server's current status (it auto-starts if it was enabled last run), then
    // follow its device and auth changes (step R2).
    initRemoteActions();
    initRemoteServer();
    initFleet();
    // Every other machine's sessions (fleet plan F9.1), for the rail and the office.
    initFleetView();
    initMedia();
    // The churn guard (G1): which files sessions edited, and the turn-end offer.
    initToolEdits();
    initNoiseGuard();
    // Notification routing + escalation (step 4.6): route needs-you to the configured
    // destinations and watch for held/stuck cards. App-lifetime, idempotent.
    initNotifications();
    // Duck (step A2): the assistant engine, its threads and open confirmations.
    // App-lifetime and idempotent; without the backend Duck simply stays off.
    void initAssistant();
    // Duck's unread count on the taskbar icon and a dot on the tray.
    startDuckBadge();
    // Per-console terminal/transcript choice (step T3), restored from prefs.
    void initViewModes();
    // The project toolbar (step K1): follow plugin files changing, and task runs
    // ending.
    initPlugins();
    initCards();
    initTasks();
    // Notes sync across machines (step N3): its status, notices, and pulling when
    // the window comes back.
    initNotesSync();
    // Images pasted into a composer are deleted once sent; this collects the ones
    // a draft let go of, or a send couldn't confirm.
    void prunePastedImages(draftImageNames()).catch(() => {});
  }, []);

  // The global keymap listener (Ctrl+Shift / Alt / Ctrl+Tab chords). Rail single
  // keys are handled inside the rail itself (see InstanceManager).
  useGlobalKeys();

  // App owns `focusRail` (Alt+0) because it owns the rail's collapsed state: expand
  // it if needed, then hand focus to the active project's tile (read live so we
  // don't capture a stale id), falling back to the first rail row.
  useEffect(
    () =>
      registerCommand("focusRail", () => {
        setRailCollapsed(false);
        requestAnimationFrame(() =>
          requestAnimationFrame(() => {
            const rail = document.querySelector("[data-wb-rail]");
            const activeId = getActiveProject();
            const target =
              (activeId &&
                rail?.querySelector<HTMLElement>(`[data-wb-project-id="${activeId}"]`)) ||
              rail?.querySelector<HTMLElement>("[data-wb-rail-row]");
            target?.focus();
          }),
        );
      }),
    [],
  );

  // Read the focused terminal's selection aloud (Ctrl+Shift+L / command palette).
  // Registered here so the command is live app-wide; the pool tracks which terminal
  // was last focused and toggles speech on/off.
  useEffect(() => registerCommand("speakSelection", speakFocusedSelection), []);

  // Transcript view (step T3). Both act on the console you last focused: switch it
  // between terminal and transcript (only a running local session has one), and
  // copy Claude's last answer — which works from either view.
  useEffect(
    () =>
      registerCommand("toggleTranscriptView", () => {
        // Another machine's session in the front tab: its tab has both views too.
        const panel = getActivePanelId();
        if (panel?.startsWith(REMOTE_CONSOLE_PREFIX)) return toggleViewMode(panel, "transcript");
        const id = getActiveConsoleId();
        const session = getOpenConsoles().find((c) => c.instanceId === id);
        if (id && canShowTranscript(session)) toggleViewMode(id);
      }),
    [],
  );
  useEffect(
    () =>
      registerCommand("copyLastResponse", () => {
        const id = getActiveConsoleId();
        if (id) void copyLastResponse(id);
      }),
    [],
  );
  // Next ▸ (efficiency plan N1) on the console you last focused, its field the note.
  useEffect(
    () =>
      registerCommand("nextStep", () => {
        const id = getActiveConsoleId();
        if (id) runNextFromField(id);
      }),
    [],
  );

  // Restore the last-selected project from prefs before we consider a default.
  useEffect(() => {
    let mounted = true;
    void initActiveProject().finally(() => {
      if (mounted) setPrefsReady(true);
    });
    return () => {
      mounted = false;
    };
  }, []);

  // Once projects load (and prefs have been read), make sure something is active:
  // keep the restored selection if it still exists, else fall back to the first
  // project (or null when there are none).
  useEffect(() => {
    if (!prefsReady || !loaded) return;
    const valid = activeProjectId !== null && projects.some((p) => p.id === activeProjectId);
    if (!valid) setActiveProject(projects[0]?.id ?? null);
  }, [prefsReady, loaded, projects, activeProjectId]);

  const activeProject = projects.find((p) => p.id === activeProjectId) ?? null;

  // Autonomous mode (AM1.2): the control room covers the dock for a project in the
  // mode. The dock stays mounted and keeps its size underneath, so its sessions run
  // on and its terminals aren't resized.
  useEffect(() => void initAutoMode(), []);
  useAutoModes();
  const auto = useAutoState();
  const controlRoom =
    activeProject !== null && showingControlRoom(activeProject.id, Boolean(liveRunOf(auto, activeProject.id)));

  // Suppress the webview's native context menu. Its "Reload" reloads the whole
  // page, which drops every live console (the frontend state resets and the
  // saved layout restores as dormant placeholders) — a surprising, destructive
  // action mid-session. Desktop apps don't expose a browser context menu anyway.
  useEffect(() => {
    const block = (e: MouseEvent) => e.preventDefault();
    document.addEventListener("contextmenu", block);
    return () => document.removeEventListener("contextmenu", block);
  }, []);

  // Dormant placeholders (restored from a saved layout) aren't running, so the
  // chrome counts only live consoles.
  const liveCount = open.filter((c) => c.status !== "dormant").length;
  const active = open.find((c) => c.instanceId === activeId) ?? null;

  return (
    <div
      style={{
        height: "100%",
        display: "flex",
        flexDirection: "column",
        background: "var(--wb-bg)",
        color: "var(--wb-text)",
        font: "12.5px var(--wb-mono)",
        overflow: "hidden",
        position: "relative",
      }}
    >
      <TitleBar context={activeProject ? activeProject.name : "no project"} />

      <div style={{ flex: 1, display: "flex", gap: 14, minHeight: 0, padding: "14px 14px 0" }}>
        {railCollapsed ? (
          <CollapsedRail onExpand={() => setRailCollapsed(false)} />
        ) : (
          <InstanceManager onCollapse={() => setRailCollapsed(true)} />
        )}
        <div style={{ flex: 1, minWidth: 0, minHeight: 0, display: "flex", position: "relative" }}>
          {/* Hidden, not unmounted, under the control room: its consoles keep their
              size. The class hides every part of it, dockview's own tab buttons
              (which set visibility themselves) included. */}
          <div className={controlRoom ? "wb-dock-under" : undefined} style={{ flex: 1, minWidth: 0, minHeight: 0, display: "flex" }}>
            <Workspace />
          </div>
          {controlRoom && activeProject && (
            <div style={{ position: "absolute", inset: 0, paddingBottom: 14 }}>
              <AutonomousView projectId={activeProject.id} projectName={activeProject.name} />
            </div>
          )}
        </div>
        {/* What waits on you (efficiency plan I2): beside the dock, whatever the
            project, and never over it. */}
        <Inbox />
      </div>
      {/* Duck's workers start here, off screen, while their project isn't shown. */}
      <BackgroundConsoles />

      <StatusBar openCount={liveCount} sessionId={active?.sessionId ?? null} />

      {/* Duck's drawer (step A3): over the rail and the dock, under the Duck
          button. Always mounted, so it keeps its thread and scroll while closed. */}
      <AssistantDrawer />

      {/* Prompt template library (step 3.4): always mounted so Ctrl+Shift+P can
          open it; renders the modal only while open. */}
      <TemplateLibraryHost />

      {/* Prompt queue (step 3.5): always mounted so Ctrl+Shift+Q (and card
          quick-queue) can open it, and so the Stop→fire wiring is always live. */}
      <QueuePromptHost />

      {/* Command palette + keymap editor (step 3.10): always mounted so their
          open-commands (Ctrl+Shift+A / the palette / the appearance menu) work. */}
      <CommandPaletteHost />
      <KeymapEditorHost />
      <ResumePickerHost />

      {/* Remote access (step 4.3): mirrors live state to the backend for paired
          tailnet clients. Renders nothing; pushes only while the server is running. */}
      <RemoteMirror />
      {/* A newly paired device waits here for the desktop's yes (step R2). */}
      <RemoteApprovalHost />
      {/* Closing while this machine holds Duck: the handover, and how it goes. */}
      <HandoverOverlay />
      <DayLogQuitOverlay />
    </div>
  );
}

/** Live hook-server readout for the status bar: the bound port and a running count
 *  of accepted events. Confirms at a glance that the Phase-2 bridge is up and that
 *  a focused agent's hooks are landing (the count ticks as it works). */
function HookIndicator() {
  const [status, setStatus] = useState<{
    port: number;
    received: number;
    accepted: number;
    dropped: number;
  } | null>(null);

  useEffect(() => {
    let mounted = true;
    const refresh = () =>
      void getHookServerStatus()
        .then((s) => {
          if (mounted)
            setStatus({
              port: s.port,
              received: s.received,
              accepted: s.accepted,
              dropped: s.dropped,
            });
        })
        .catch(() => {
          /* server failed to start; leave the indicator dim */
        });
    refresh();

    // `accepted` bumps reactively (only accepted events emit `hook-event`); poll for
    // `received`/`dropped` so a frozen-`accepted`-but-climbing-`received` shows up —
    // the signature of a resumed session whose events arrive but aren't ours. (Added
    // for the resume/status diagnostic; cheap, can be reverted later.)
    const unlisten = onHookEvent(() =>
      setStatus((prev) =>
        prev ? { ...prev, accepted: prev.accepted + 1, received: prev.received + 1 } : prev,
      ),
    );
    const poll = setInterval(refresh, 2000);
    return () => {
      mounted = false;
      clearInterval(poll);
      void unlisten.then((off) => off());
    };
  }, []);

  if (!status) {
    return <span style={{ color: "var(--wb-textFaint)" }}>hooks ○</span>;
  }
  // `acc/recv` makes a drop visible at a glance: if recv climbs while acc stays put,
  // events are arriving but being filtered out (not ours); if neither moves while an
  // agent works, they aren't firing/arriving at all.
  return (
    <span
      title={`local hook server · received ${status.received} / accepted ${status.accepted} / dropped ${status.dropped}`}
    >
      <span style={{ color: status.dropped > 0 ? "var(--wb-needs)" : "var(--wb-done)" }}>●</span>{" "}
      hooks :{status.port} · {status.accepted}/{status.received}
      {status.dropped > 0 ? ` ·${status.dropped}✕` : ""}
    </span>
  );
}

/** The rail's collapsed state: a slim strip with a vertical label + expand caret. */
function CollapsedRail({ onExpand }: { onExpand: () => void }) {
  return (
    <button
      onClick={onExpand}
      aria-label="expand instance rail"
      title="expand instance rail"
      style={{
        flex: "0 0 26px",
        width: 26,
        background: "var(--wb-panel)",
        border: "1px solid var(--wb-border)",
        color: "var(--wb-textDim2)",
        cursor: "pointer",
        display: "flex",
        flexDirection: "column",
        alignItems: "center",
        gap: 12,
        padding: "10px 0",
        font: "10.5px var(--wb-mono)",
      }}
    >
      <span style={{ color: "var(--wb-accent)" }}>▸</span>
      <span
        style={{
          writingMode: "vertical-rl",
          letterSpacing: "0.18em",
          textTransform: "uppercase",
        }}
      >
        instances
      </span>
    </button>
  );
}

function TitleBar({ context }: { context: string }) {
  return (
    <div
      style={{
        height: 36,
        flex: "0 0 36px",
        background: "var(--wb-titlebar)",
        borderBottom: "1px solid var(--wb-border)",
        display: "flex",
        alignItems: "center",
        font: "12px var(--wb-mono)",
        color: "var(--wb-text)",
      }}
    >
      <DuckButton />
      <AutoSwitch />
      {/* The one item that gives up room: the project toolbar measures the bar
          without it (`data-wb-titlebar-flex`) to know how many groups fit. */}
      <div
        data-wb-titlebar-flex
        style={{ flex: 1, minWidth: 0, display: "flex", alignItems: "center", justifyContent: "center", gap: 8 }}
      >
        <span style={{ color: "var(--wb-textFaint)", fontSize: 11 }}>╶</span>
        <span
          style={{ color: "var(--wb-textDim2)", fontSize: 11.5, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}
        >
          {context}
        </span>
      </div>
      <ProjectToolbar />
      <PaletteButton />
      <DayLogButton />
      <TemplatesButton />
      <PresetsBar />
    </div>
  );
}

/** Title-bar entry point to the command palette (step 3.10) — mouse parity for
 *  Ctrl+Shift+A. Fires the same `openCommandPalette` command, opening the always-
 *  mounted `CommandPaletteHost`. */
function PaletteButton() {
  const [hover, setHover] = useState(false);
  return (
    <button
      type="button"
      onClick={() => runCommand("openCommandPalette")}
      onMouseEnter={() => setHover(true)}
      onMouseLeave={() => setHover(false)}
      aria-label="command palette"
      title="command palette (Ctrl+Shift+A)"
      style={{
        display: "inline-flex",
        alignItems: "center",
        gap: 5,
        background: hover ? "var(--wb-sel)" : "transparent",
        border: "1px solid var(--wb-border)",
        color: hover ? "var(--wb-accent)" : "var(--wb-textDim2)",
        font: "11px var(--wb-mono)",
        cursor: "pointer",
        padding: "2px 8px",
        marginRight: 6,
        letterSpacing: "0.12em",
        textTransform: "uppercase",
      }}
    >
      <span style={{ color: "var(--wb-accent)" }}>{GLYPH.run}</span>
      palette
    </button>
  );
}

/** Title-bar entry point to the daily log's window (improvement plan J2), beside the
 *  palette's "Open the daily log" and Ctrl+Shift+U. */
function DayLogButton() {
  const [hover, setHover] = useState(false);
  return (
    <button
      type="button"
      onClick={() => runAction("openDayLog")}
      onMouseEnter={() => setHover(true)}
      onMouseLeave={() => setHover(false)}
      aria-label="daily log"
      title="the daily log (Ctrl+Shift+U)"
      style={{
        display: "inline-flex",
        alignItems: "center",
        gap: 5,
        background: hover ? "var(--wb-sel)" : "transparent",
        border: "1px solid var(--wb-border)",
        color: hover ? "var(--wb-accent)" : "var(--wb-textDim2)",
        font: "11px var(--wb-mono)",
        cursor: "pointer",
        padding: "2px 8px",
        marginRight: 6,
        letterSpacing: "0.12em",
        textTransform: "uppercase",
      }}
    >
      <span style={{ color: "var(--wb-accent)" }}>≡</span>
      log
    </button>
  );
}

/** Title-bar entry point to the prompt template library (step 3.4) — the mouse
 *  parity for Ctrl+Shift+P. Dispatches the same `openTemplates` command the chord
 *  fires, so the always-mounted `TemplateLibraryHost` opens the modal. */
function TemplatesButton() {
  const [hover, setHover] = useState(false);
  return (
    <button
      type="button"
      onClick={() => runCommand("openTemplates")}
      onMouseEnter={() => setHover(true)}
      onMouseLeave={() => setHover(false)}
      aria-label="prompt templates"
      title="prompt templates (Ctrl+Shift+P)"
      style={{
        display: "inline-flex",
        alignItems: "center",
        gap: 5,
        background: hover ? "var(--wb-sel)" : "transparent",
        border: "1px solid var(--wb-border)",
        color: hover ? "var(--wb-accent)" : "var(--wb-textDim2)",
        font: "11px var(--wb-mono)",
        cursor: "pointer",
        padding: "2px 8px",
        marginRight: 6,
        letterSpacing: "0.12em",
        textTransform: "uppercase",
      }}
    >
      <span style={{ color: "var(--wb-accent)" }}>★</span>
      templates
    </button>
  );
}

function StatusBar({ openCount, sessionId }: { openCount: number; sessionId: string | null }) {
  return (
    <div
      style={{
        height: 28,
        flex: "0 0 28px",
        background: "var(--wb-titlebar)",
        borderTop: "1px solid var(--wb-border)",
        display: "flex",
        alignItems: "center",
        gap: 16,
        padding: "0 14px",
        font: "10.5px var(--wb-mono)",
        color: "var(--wb-textDim2)",
      }}
    >
      <AppearanceMenu />
      <span>
        {openCount} {openCount === 1 ? "console" : "consoles"}
      </span>
      <HookIndicator />
      <RemoteAccessMenu />
      <OfficeButton />
      <NotificationsMenu />
      <NotesSyncMenu />
      <AssistantMenu />
      <div style={{ marginLeft: "auto", display: "flex", alignItems: "center", gap: 16 }}>
        <UsageMeters />
        {sessionId && (
          <span style={{ color: "var(--wb-textFaint)" }}>session {sessionId.slice(0, 8)}</span>
        )}
      </div>
    </div>
  );
}

/** Account-wide usage meter (step 3.2): the rolling 5-hour and weekly windows, each a
 *  6-cell bar + percent + reset countdown (design §4.5; the §5.x status-bar Meter).
 *  Account-global, so this is one readout for the whole app — fed by whichever
 *  session's statusline POSTed most recently. Shows a dim placeholder until the first
 *  snapshot arrives (it appears only after a session's first API response, Pro/Max
 *  only). Ticks every 30s so the countdowns stay fresh without per-second churn. */
function UsageMeters() {
  const limits = useUsageLimits();
  const [, tick] = useState(0);
  useEffect(() => {
    const t = setInterval(() => tick((n) => n + 1), 30_000);
    return () => clearInterval(t);
  }, []);
  // The meter is always Personal's account; other Claude profiles (profiles plan
  // P1.2) are read when the pointer arrives and listed in the tooltip.
  const [others, setOthers] = useState<ProfileLimits[]>([]);
  const loadOthers = () => {
    void getProfileUsageLimits()
      .then(setOthers)
      .catch(() => {});
  };
  const othersNote = profilesTooltip(others);

  if (!limits || (!limits.fiveHour && !limits.sevenDay)) {
    return (
      <span
        style={{ color: "var(--wb-textFaint)" }}
        onMouseEnter={loadOthers}
        title={
          "account usage limits — appear after the first API response in a Claude " +
          "session (Pro/Max only). Figures are machine-local and approximate." +
          othersNote
        }
      >
        ⏱ limits ○
      </span>
    );
  }
  return (
    <span
      style={{ display: "flex", alignItems: "center", gap: 16 }}
      onMouseEnter={loadOthers}
      title={
        "Personal account usage — machine-local and approximate; resets count down live. " +
        `Last reading ${formatAgo(limits.receivedAt)} (refreshes when a session's ` +
        "statusline renders)." +
        othersNote
      }
    >
      {limits.fiveHour && (
        <Meter label="5h" window={limits.fiveHour} color="working" note={othersNote} />
      )}
      {limits.sevenDay && (
        <Meter label="wk" window={limits.sevenDay} color="done" note={othersNote} />
      )}
    </span>
  );
}

/** The tooltip lines for the other Claude profiles' limits, or "" when there are
 *  none. A window whose reset has passed shows as "reset" rather than an old figure. */
function profilesTooltip(others: ProfileLimits[]): string {
  if (others.length === 0) return "";
  const now = Math.floor(Date.now() / 1000);
  const win = (label: string, w: RateWindow | null) => {
    if (!w) return null;
    if (w.resetsAt <= now) return `${label} reset`;
    return `${label} ${Math.round(w.usedPercentage)}% (resets in ${formatCountdown(w.resetsAt)})`;
  };
  const lines = others.map((p) => {
    const parts = [win("5h", p.limits?.fiveHour ?? null), win("wk", p.limits?.sevenDay ?? null)].filter(
      (x): x is string => x !== null,
    );
    const body = parts.length ? parts.join(" · ") : "no reading yet";
    const ago = p.limits ? ` — ${formatAgo(p.limits.receivedAt)}` : "";
    return `${p.name}: ${body}${ago}`;
  });
  return "\n\nOther profiles:\n" + lines.join("\n");
}

/** One usage window as a 6-cell box-drawing bar, matching the design mockup's Meter:
 *  filled cells in the window's accent, the rest faint, then `NN%` and the countdown.
 *  A window whose reset has already passed is **stale** — its old percentage no longer
 *  describes the now-rolled-over window, so we dim it and drop the number rather than
 *  show a figure that's silently wrong (until the next statusline POST refreshes it). */
function Meter({
  label,
  window,
  color,
  note = "",
}: {
  label: string;
  window: RateWindow;
  color: string;
  /** Appended to the tooltip (the other profiles' limits). */
  note?: string;
}) {
  const cells = 6;
  const stale = window.resetsAt <= Math.floor(Date.now() / 1000);
  const pct = Math.max(0, Math.min(100, window.usedPercentage));
  const filled = stale ? 0 : Math.round((pct / 100) * cells);
  const reset = formatCountdown(window.resetsAt);
  return (
    <span
      style={{ display: "flex", alignItems: "center", gap: 5, opacity: stale ? 0.55 : 1 }}
      title={
        (stale
          ? `${label} window has reset since the last reading — awaiting the next session for a fresh figure`
          : `Personal ${label} window · ${pct.toFixed(0)}% used · resets in ${reset}`) + note
      }
    >
      <span style={{ color: "var(--wb-textDim2)" }}>{label}</span>
      <span style={{ letterSpacing: "-1px" }}>
        {Array.from({ length: cells }).map((_, i) => (
          <span
            key={i}
            style={{ color: i < filled ? `var(--wb-${color})` : "var(--wb-textFaint)" }}
          >
            ▮
          </span>
        ))}
      </span>
      <span style={{ color: "var(--wb-textDim2)" }}>{stale ? "—" : `${pct.toFixed(0)}%`}</span>
      {!stale && <span style={{ color: "var(--wb-textFaint)" }}>{reset}</span>}
    </span>
  );
}

export default App;
