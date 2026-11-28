// ConsolePanel (step 1.6) — the dockview panel that hosts one instance's Claude
// console. dockview supplies the tab/group chrome; this renders the content:
// a header strip (project · branch · task note · short session id · tokens) above
// either the live `xterm` terminal, an error notice, or — for a panel restored
// from a saved layout — a dormant placeholder offering a relaunch. A running
// console can also show its transcript instead of the terminal (step T3).
//
// The panel is bound to an instance via `params.instanceId`. dockview's default
// `onlyWhenVisible` renderer unmounts the content when it's tabbed away or moved,
// but the PTY + xterm live in a detached pool (see `terminalPool`), so the `claude`
// session survives split/tab/float and re-attaches on remount; closing the panel is
// the only thing that stops the PTY (via the Workspace's remove handler).
//
// The transcript view relies on the same property: showing it unmounts `Console`,
// which only *detaches* the pooled terminal. The session runs on underneath and
// its scrollback is intact when you switch back.
//
// A headless worker's console (step D4) has no terminal at all: it is the
// transcript view, its composer sending over the protocol, with "take over" to
// continue the session in a terminal.

import { useCallback, useEffect } from "react";
import type { IDockviewPanelProps } from "dockview";

import { GLYPH, Spinner } from "../theme";
import { accentVars } from "./InstanceManager/accent";
import Console from "./Console";
import FileDropZone from "./FileDropZone";
import TranscriptView from "./TranscriptView";
import PlanButton from "./PlanButton";
import DecisionsButton from "./DecisionsButton";
import AutopilotButton from "./AutopilotButton";
import type { Instance, Project } from "../ipc/registry";
import type { SpawnResult } from "../ipc/pty";
import { contextWindowTokens, formatTokens, tokenBreakdown } from "../util/format";
import { useLiveStatuses, type LiveStatus } from "../state/status";
import { useRegistry } from "../state/registry";
import {
  canShowTranscript,
  markError,
  markSpawned,
  openConsole,
  useConsoles,
  type ConsoleSession,
} from "../state/consoles";
import { setViewMode, toggleViewMode, useViewMode, type ViewMode } from "../state/viewMode";
import { takeOverHeadless } from "../state/headless";
import { getBindings } from "../keyboard/keymap";
import { prettyChord } from "./keymapFormat";
import { MediaButton, MediaTray } from "./MediaTray";
import { useMediaTray } from "../state/media";

export interface ConsolePanelParams {
  instanceId: string;
}

function ConsolePanel(props: IDockviewPanelProps<ConsolePanelParams>) {
  const { instanceId } = props.params;
  const { open } = useConsoles();
  const { instances, projects } = useRegistry();
  const live = useLiveStatuses().get(instanceId) ?? null;
  const tray = useMediaTray();
  const viewMode = useViewMode(instanceId);

  const session = open.find((c) => c.instanceId === instanceId) ?? null;
  const instance = instances.find((i) => i.id === instanceId) ?? null;
  const project = instance
    ? projects.find((p) => p.id === instance.projectId) ?? null
    : null;

  // Keep the tab label in sync with the (renameable) instance title.
  const title = instance ? `console · ${instance.title}` : "console";
  const setTitle = props.api.setTitle.bind(props.api);
  useEffect(() => setTitle(title), [setTitle, title]);

  if (!instance) return <MissingInstance />;

  const dormant = !session || session.status === "dormant";
  // Only a running local session has a transcript to show. A console that is
  // still spawning stays on its terminal — mounting that is what launches claude.
  const hasTranscript = canShowTranscript(session);
  const headless = !!session?.headless;
  const showTranscript = hasTranscript && (headless || viewMode === "transcript");
  const takeOver = () => void takeOverHeadless(instanceId);

  // No onMouseDown→setActive here: that stole DOM focus from xterm's input on
  // every click. dockview activates the group natively when its content gains
  // focus, and that syncs the store via onDidActivePanelChange — so the terminal
  // keeps focus and you can type.
  return (
    <div
      style={{
        height: "100%",
        display: "flex",
        flexDirection: "column",
        minHeight: 0,
        // Per-instance accent (step 3.9): tints this console's header chrome.
        ...accentVars(instance.accent),
      }}
    >
      <HeaderStrip
        project={project}
        instance={instance}
        sessionId={session?.sessionId ?? instance.lastSessionId ?? null}
        status={session?.status ?? "dormant"}
        live={live}
        viewMode={hasTranscript && !headless ? viewMode : null}
        onToggleView={() => toggleViewMode(instanceId)}
        plans={hasTranscript}
        autopilot={hasTranscript && !headless}
        media={!showTranscript}
        onTakeOver={headless && session.status !== "spawning" ? takeOver : undefined}
      />
      <div style={{ flex: "1 1 auto", minHeight: 0, position: "relative" }}>
        {tray === instanceId && !showTranscript && <MediaTray instanceId={instanceId} />}
        {dormant ? (
          <Dormant instance={instance} />
        ) : headless && session.status === "error" ? (
          <HeadlessEnded message={session.error} onTakeOver={takeOver} />
        ) : session.status === "error" ? (
          <ErrorBody message={session.error} />
        ) : headless && session.status === "spawning" ? (
          <div style={centeredBody}>
            <span style={{ color: "var(--wb-working)", font: "12px var(--wb-mono)" }}>
              <Spinner size={10} /> starting the worker
            </span>
          </div>
        ) : (
          // A file dragged from another panel lands here as an `@` reference (D1).
          // Not for a session on another host: these paths are this machine's.
          <FileDropZone
            instanceId={instanceId}
            cwd={session.cwd}
            target={showTranscript ? "composer" : "terminal"}
            enabled={session.status === "running" && !session.remote}
          >
            {showTranscript ? (
              <TranscriptView
                instanceId={instanceId}
                live={live}
                onShowTerminal={headless ? takeOver : () => setViewMode(instanceId, "terminal")}
              />
            ) : (
              // Keyed by launch: a resume into this panel remounts the terminal,
              // which is what spawns the new child (see `ConsoleSession.launch`).
              <LiveConsole key={session.launch ?? 0} instanceId={instanceId} session={session} />
            )}
          </FileDropZone>
        )}
      </div>
    </div>
  );
}

function LiveConsole({
  instanceId,
  session,
}: {
  instanceId: string;
  session: ConsoleSession;
}) {
  const onSpawned = useCallback(
    (result: SpawnResult) => markSpawned(instanceId, result),
    [instanceId],
  );
  const onError = useCallback(
    (message: string) => markError(instanceId, message),
    [instanceId],
  );
  // A console mounting while already `running` is a torn-off panel docking back
  // (step 4.2): its PTY is still live, so attach rather than spawn a second child.
  // A fresh/relaunched/resumed console mounts as `spawning`, so this is false then.
  return (
    <Console
      instanceId={instanceId}
      kind={session.kind}
      cwd={session.cwd}
      webgl={session.webgl}
      resumeSessionId={session.resumeSessionId}
      remote={session.remote}
      attach={session.status === "running"}
      onSpawned={onSpawned}
      onError={onError}
    />
  );
}

/** project · branch · task note · status · short session id · ctx — the context
 *  line (§5). `ctx` is the current context-window occupancy (matches /context,
 *  step 3.1). The live status glyph reflects the hook-fed state machine (2.2). */
function HeaderStrip({
  project,
  instance,
  sessionId,
  status,
  live,
  viewMode,
  onToggleView,
  plans,
  autopilot,
  onTakeOver,
  media,
}: {
  project: Project | null;
  instance: Instance;
  sessionId: string | null;
  status: ConsoleSession["status"];
  live: LiveStatus | null;
  /** The view on screen, or null when this console has no transcript to switch to. */
  viewMode: ViewMode | null;
  onToggleView: () => void;
  /** The session's transcript is readable here, so its plans can be offered (P1). */
  plans: boolean;
  /** Your own running local session: it can be put on autopilot (P1). */
  autopilot: boolean;
  /** A headless worker: continue it in a terminal. */
  onTakeOver?: () => void;
  /** The terminal is on screen: the files the session showed get a badge (S2). */
  media: boolean;
}) {
  const branch = instance.branch ?? project?.defaultBranch ?? null;
  return (
    <div
      style={{
        flex: "0 0 auto",
        display: "flex",
        alignItems: "center",
        padding: "7px 13px",
        borderBottom: "1px solid var(--wb-border)",
        background: "var(--wb-titlebar)",
        font: "11px var(--wb-mono)",
        color: "var(--wb-textDim2)",
        whiteSpace: "nowrap",
        overflow: "hidden",
      }}
    >
      <span style={{ color: "var(--wb-text)", fontWeight: 600 }} title={instance.workingDir}>
        {project?.name ?? "—"}
      </span>
      {branch && (
        <>
          <Sep />
          <span style={{ color: "var(--wb-accent)" }}>
            {instance.worktreeOn && `${GLYPH.worktree} `}
            {branch}
          </span>
        </>
      )}
      {instance.taskNote && (
        <>
          <Sep />
          <span
            style={{ fontStyle: "italic", overflow: "hidden", textOverflow: "ellipsis", minWidth: 0 }}
          >
            {instance.taskNote}
          </span>
        </>
      )}
      <span style={{ marginLeft: "auto", display: "flex", alignItems: "center", gap: 10, paddingLeft: 12 }}>
        <PlanButton instanceId={instance.id} enabled={plans} />
        <AutopilotButton instanceId={instance.id} title={instance.title} enabled={autopilot} />
        <DecisionsButton instanceId={instance.id} />
        {media && <MediaButton instanceId={instance.id} />}
        {viewMode && <ViewToggle mode={viewMode} onToggle={onToggleView} />}
        {onTakeOver && (
          <button
            type="button"
            onMouseDown={(e) => e.preventDefault()}
            onClick={onTakeOver}
            title="Duck's worker runs headless; continue its session in a terminal"
            style={headerButton}
          >
            take over
          </button>
        )}
        {status === "spawning" ? (
          <span style={{ color: "var(--wb-working)" }}>
            <Spinner size={10} /> spawning
          </span>
        ) : (
          <LiveBadge live={live} />
        )}
        {sessionId && (
          <span style={{ color: "var(--wb-textFaint)" }}>{sessionId.slice(0, 8)}</span>
        )}
        <span title={tokenBreakdown(instance)} style={{ color: "var(--wb-textDim2)" }}>
          ctx {formatTokens(contextWindowTokens(instance))}
        </span>
      </span>
    </div>
  );
}

/** Switches a console between its terminal and its transcript. Labelled with the
 *  view it switches *to*. Exported for the torn-off window's title bar. */
export function ViewToggle({ mode, onToggle }: { mode: ViewMode; onToggle: () => void }) {
  const chord = getBindings().find((b) => b.command === "toggleTranscriptView")?.chord;
  const target = mode === "transcript" ? "terminal" : "transcript";
  return (
    <button
      type="button"
      // Keep focus where it is; the view that mounts takes it.
      onMouseDown={(e) => e.preventDefault()}
      onClick={onToggle}
      title={`show the ${target}${chord ? ` (${prettyChord(chord).join("+")})` : ""}`}
      style={headerButton}
    >
      {target}
    </button>
  );
}

function Sep() {
  return <span style={{ color: "var(--wb-textFaint)", padding: "0 8px" }}>·</span>;
}

/** Compact live-status indicator in the console header (step 2.2). Mirrors the
 *  rail dot for the focused agent: working spinner, ● needs you, ○ done/idle, or
 *  a "compacting…" transient. Nothing while there's no live signal yet. */
function LiveBadge({ live }: { live: LiveStatus | null }) {
  if (!live || live.phase === "ended") return null;
  if (live.compacting) {
    return (
      <span style={{ color: "var(--wb-working)" }}>
        <Spinner size={10} /> compacting…
      </span>
    );
  }
  switch (live.phase) {
    case "working":
      return (
        <span style={{ color: "var(--wb-working)" }}>
          <Spinner size={10} /> working
        </span>
      );
    case "needs_you":
      return <span style={{ color: "var(--wb-needs)" }}>● needs you</span>;
    case "done":
      return <span style={{ color: "var(--wb-done)" }}>○ done</span>;
    case "idle":
      return <span style={{ color: "var(--wb-done)" }}>○ idle</span>;
    default:
      return null;
  }
}

/** A panel restored from a saved layout whose PTY isn't running. */
function Dormant({ instance }: { instance: Instance }) {
  return (
    <div style={centeredBody}>
      <div style={{ color: "var(--wb-textDim2)", font: "12.5px var(--wb-mono)" }}>
        <span style={{ color: "var(--wb-closed)" }}>○</span> {instance.title} — not running
      </div>
      <div style={{ color: "var(--wb-textFaint)", font: "11px var(--wb-mono)", maxWidth: 360, textAlign: "center" }}>
        this console was restored from your saved layout
      </div>
      <button onClick={() => openConsole(instance)} style={relaunchButton}>
        <span style={{ color: "var(--wb-accent)" }}>{GLYPH.run}</span> relaunch
      </button>
    </div>
  );
}

function ErrorBody({ message }: { message: string | null }) {
  return (
    <div style={centeredBody}>
      <div style={{ color: "var(--wb-needs)", font: "12px var(--wb-mono)" }}>
        {GLYPH.warn} could not launch claude
      </div>
      <div style={{ color: "var(--wb-textDim2)", font: "11px var(--wb-mono)", maxWidth: 460, textAlign: "center" }}>
        {message ?? "unknown error"}
      </div>
      <div style={{ color: "var(--wb-textFaint)", font: "10.5px var(--wb-mono)" }}>
        close this console and click the instance again to retry
      </div>
    </div>
  );
}

/** A headless worker whose process ended (or never started). */
function HeadlessEnded({ message, onTakeOver }: { message: string | null; onTakeOver: () => void }) {
  return (
    <div style={centeredBody}>
      <div style={{ color: "var(--wb-textDim2)", font: "12px var(--wb-mono)" }}>
        <span style={{ color: "var(--wb-closed)" }}>○</span> {message ?? "the worker isn't running"}
      </div>
      <div style={{ color: "var(--wb-textFaint)", font: "11px var(--wb-mono)", maxWidth: 420, textAlign: "center" }}>
        a follow-up from Duck starts it again; or continue its session yourself
      </div>
      <button onClick={onTakeOver} style={relaunchButton}>
        <span style={{ color: "var(--wb-accent)" }}>{GLYPH.run}</span> open in a terminal
      </button>
    </div>
  );
}

function MissingInstance() {
  return (
    <div style={centeredBody}>
      <div style={{ color: "var(--wb-textDim2)", font: "12px var(--wb-mono)" }}>
        {GLYPH.warn} this instance was removed
      </div>
      <div style={{ color: "var(--wb-textFaint)", font: "11px var(--wb-mono)" }}>
        close this panel
      </div>
    </div>
  );
}

const centeredBody: React.CSSProperties = {
  height: "100%",
  display: "flex",
  flexDirection: "column",
  alignItems: "center",
  justifyContent: "center",
  gap: 10,
  padding: 24,
  background: "var(--wb-bg)",
};

const headerButton: React.CSSProperties = {
  background: "transparent",
  border: "1px solid var(--wb-border)",
  color: "var(--wb-textDim2)",
  font: "10.5px var(--wb-mono)",
  cursor: "pointer",
  padding: "0 7px",
  lineHeight: 1.5,
};

const relaunchButton: React.CSSProperties = {
  marginTop: 4,
  background: "var(--wb-titlebar)",
  color: "var(--wb-text)",
  border: "1px solid var(--wb-border)",
  padding: "6px 14px",
  font: "11.5px var(--wb-mono)",
  cursor: "pointer",
};

export default ConsolePanel;
