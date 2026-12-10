// Workspace (step 1.6, project-scoped in 1.6b) — the dockview panel surface where
// consoles / shells / editors live as panels you can split, tab, float in-window,
// and resize (design §5, decision 13 — OS-window tear-off stays Phase 4).
//
// The dock is **per project** (design §3): one serialized tree per project id,
// saved to SQLite and restored on launch. Selecting a project (the `activeProject`
// store) swaps the dock to that project's saved arrangement — the previous tree is
// flushed first, the dock is cleared, and the target tree is loaded. Crucially the
// swap is *view-only*: the other projects' consoles/shells keep running, because
// their PTYs + terminals live in a detached pool (see `terminalPool`) and clearing
// their panels merely detaches them. They re-attach when you switch back.
//
// Membership for the *active* project is reconciled from the `consoles`/`shells`
// stores (which are global, tagged by project): a reconciler adds a panel when a
// console/shell opens in the active project and removes it when one closes.
// Restored panels come back as dormant placeholders rather than auto-launching.

import { useCallback, useEffect, useRef, useState } from "react";
import {
  DockviewReact,
  themeAbyss,
  type DockviewApi,
  type DockviewReadyEvent,
  type IDockviewPanelProps,
  type IDockviewHeaderActionsProps,
  type SerializedDockview,
} from "dockview";
import "dockview/dist/styles/dockview.css";
import "../theme/dockview.css";

import ConsolePanel, { type ConsolePanelParams } from "./ConsolePanel";
import ShellPanel, { type ShellPanelParams } from "./Shell";
import EditorPanel, { type EditorPanelParams } from "./Editor";
import DiffPanel, { type DiffPanelParams } from "./Diff";
import McpManagerPanel, { type McpPanelParams } from "./MCPManager";
import SkillManagerPanel, { type SkillPanelParams } from "./SkillManager";
import GitPanel, { type GitPanelParams } from "./Git";
import NotesPanel, { type NotesPanelParams } from "./Notes";
import TaskPanel, { type TaskPanelParams } from "./TaskPanel";
import PreviewPanel from "./PreviewPanel";
import MediaPanel from "./MediaPanel";
import RemoteConsole from "./RemoteConsole";
import PlanPanel from "./PlanPanel";
import DecisionsPanel from "./DecisionsPanel";
import DrawingPanel from "./Assistant/Canvas";
import SketchPanel from "./Assistant/SketchView";
import { GLYPH } from "../theme";
import { useRegistry } from "../state/registry";
import {
  closeConsole,
  focusConsole,
  getActiveConsoleId,
  getOpenConsoles,
  hydrateDormant,
  minimizeConsole,
  useConsoles,
  type ConsoleSession,
} from "../state/consoles";
import {
  closeShell,
  getActiveShellId,
  getOpenShells,
  hydrateShells,
  useShells,
  type ShellSession,
} from "../state/shells";
import {
  closeEditor,
  getActiveEditorId,
  getOpenEditors,
  hydrateEditors,
  useEditors,
  type EditorDescriptor,
  type EditorSession,
} from "../state/editors";
import {
  closeDiff,
  getActiveDiffId,
  getOpenDiffs,
  hydrateDiffs,
  useDiffs,
  type DiffDescriptor,
  type DiffSession,
} from "../state/diffs";
import {
  closeMcp,
  getActiveMcpId,
  getOpenMcps,
  hydrateMcps,
  useMcps,
  type McpDescriptor,
  type McpSession,
} from "../state/mcp";
import {
  closeSkills,
  getActiveSkillId,
  getOpenSkills,
  hydrateSkills,
  useSkills,
  type SkillDescriptor,
  type SkillSession,
} from "../state/skills";
import {
  closeGit,
  getActiveGitId,
  getOpenGits,
  hydrateGits,
  useGits,
  type GitDescriptor,
  type GitSession,
} from "../state/git";
import {
  closeNotes,
  getActiveNotesId,
  getOpenNotes,
  hydrateNotes,
  useNotes,
  type NotesDescriptor,
  type NotesSession,
} from "../state/notes";
import {
  closeTask,
  getActiveTaskId,
  getTaskFocusSeq,
  getOpenTasks,
  hydrateTasks,
  useTasks,
  type TaskDescriptor,
} from "../state/tasks";
import { useActiveProject } from "../state/activeProject";
import {
  loadLayout,
  saveLayoutDebounced,
  saveLayoutNow,
  SCHEMA_VERSION,
  type SavedLayout,
} from "../state/layout";
import { activateQuietly, routePanelFocus, setDisplayedProject, setDockApi } from "../state/dock";
import { registerLayoutController } from "../state/presets";
import { tearOff } from "../state/tearoff";
import { release } from "./terminalPool";
import { positionForNewPanel } from "./dockPlacement";

interface LayoutSnapshot {
  tree: SerializedDockview;
  consoleIds: string[];
  shells: { shellId: string; projectId: string; cwd: string; label: string }[];
  editors: EditorDescriptor[];
  diffs: DiffDescriptor[];
  mcps: McpDescriptor[];
  skills: SkillDescriptor[];
  gits: GitDescriptor[];
  notes: NotesDescriptor[];
  tasks: TaskDescriptor[];
}

const COMPONENTS = {
  console: ConsolePanel as React.FunctionComponent<IDockviewPanelProps>,
  shell: ShellPanel as React.FunctionComponent<IDockviewPanelProps>,
  editor: EditorPanel as React.FunctionComponent<IDockviewPanelProps>,
  // Diff/Review panels carry only an instance binding (no PTY/buffer) and re-fetch
  // from git on mount, so the reconciler treats them like editors.
  diff: DiffPanel as React.FunctionComponent<IDockviewPanelProps>,
  // MCP Server Manager panels carry only a project binding and re-fetch on mount,
  // same as diffs — reconciled by project like the editor/diff panels.
  mcpManager: McpManagerPanel as React.FunctionComponent<IDockviewPanelProps>,
  // Skill Manager panels — same project-binding/re-fetch shape as MCP/diff panels.
  skillManager: SkillManagerPanel as React.FunctionComponent<IDockviewPanelProps>,
  // Git panels — project-bound repo lens; re-fetches log/branches/status on mount,
  // reconciled by project like the diff/mcp/skill panels.
  git: GitPanel as React.FunctionComponent<IDockviewPanelProps>,
  // Notes panels (step N1) — project-bound; the note text is re-read from disk.
  notes: NotesPanel as React.FunctionComponent<IDockviewPanelProps>,
  // Task panels (step K1) — a plugin action's PTY, pooled like a shell's; restored
  // dormant from a saved layout.
  task: TaskPanel as React.FunctionComponent<IDockviewPanelProps>,
  // Markdown Preview panels carry no backing store/PTY and use `ownerEditorId` (not
  // `editorId`) in params, so the reconcilers above ignore them — they persist and
  // restore purely as part of the dockview tree.
  preview: PreviewPanel as React.FunctionComponent<IDockviewPanelProps>,
  media: MediaPanel as React.FunctionComponent<IDockviewPanelProps>,
  // Plan tabs (step P1) carry their text in params and no store id, so like the
  // preview they persist purely as part of the tree.
  plan: PlanPanel as React.FunctionComponent<IDockviewPanelProps>,
  // A session's autopilot decisions log: its session in params, the file read
  // when shown, so it persists as part of the tree too.
  decisions: DecisionsPanel as React.FunctionComponent<IDockviewPanelProps>,
  // A Duck drawing popped out of the drawer's canvas (step G3): its id in params,
  // the drawing from Duck, so like the plan it persists as part of the tree.
  drawing: DrawingPanel as React.FunctionComponent<IDockviewPanelProps>,
  // Duck's sketch pad popped out (step G5): one shared sketch, no params.
  sketch: SketchPanel as React.FunctionComponent<IDockviewPanelProps>,
  // Another machine's session (fleet plan F9.2): its machine and instance in params,
  // everything else from the fleet view, so it persists as part of the tree too.
  remoteConsole: RemoteConsole as React.FunctionComponent<IDockviewPanelProps>,
};

/** A console panel carries its instance id in params; other panels don't. */
function consoleInstanceId(panel: { params?: Record<string, unknown> }): string | null {
  const id = panel.params?.instanceId;
  return typeof id === "string" ? id : null;
}

/** A shell panel carries its minted shell id in params; other panels don't. */
function shellPanelId(panel: { params?: Record<string, unknown> }): string | null {
  const id = panel.params?.shellId;
  return typeof id === "string" ? id : null;
}

/** An editor panel carries its minted editor id in params; other panels don't. */
function editorPanelId(panel: { params?: Record<string, unknown> }): string | null {
  const id = panel.params?.editorId;
  return typeof id === "string" ? id : null;
}

/** A diff panel carries its `diff:<instanceId>` id in params; other panels don't. */
function diffPanelId(panel: { params?: Record<string, unknown> }): string | null {
  const id = panel.params?.diffId;
  return typeof id === "string" ? id : null;
}

/** An MCP panel carries its `mcp:<projectId>` id in params; other panels don't. */
function mcpPanelId(panel: { params?: Record<string, unknown> }): string | null {
  const id = panel.params?.mcpId;
  return typeof id === "string" ? id : null;
}

/** A skill panel carries its `skills:<projectId>` id in params; others don't. */
function skillPanelId(panel: { params?: Record<string, unknown> }): string | null {
  const id = panel.params?.skillId;
  return typeof id === "string" ? id : null;
}

/** A git panel carries its `git:<projectId>` id in params; others don't. */
function gitPanelId(panel: { params?: Record<string, unknown> }): string | null {
  const id = panel.params?.gitId;
  return typeof id === "string" ? id : null;
}

/** A notes panel carries its `notes:<projectId>` id in params; others don't. */
function notesPanelId(panel: { params?: Record<string, unknown> }): string | null {
  const id = panel.params?.notesId;
  return typeof id === "string" ? id : null;
}

/** A task panel carries its `task:<project>:<plugin>:<action>` id in params. */
function taskPanelId(panel: { params?: Record<string, unknown> }): string | null {
  const id = panel.params?.taskId;
  return typeof id === "string" ? id : null;
}

/**
 * Restore a saved dock tree, resiliently. `dockview.fromJSON` restores the docked
 * grid *and* floating groups in one transaction and reverts the whole layout if
 * any part throws — and floating-group restore is the fragile bit. So if the full
 * restore fails, retry with floating/popout groups dropped: that keeps the docked
 * grid intact (e.g. tabbed consoles), and the dropped panels get re-added as
 * columns by the reconcile pass. Only a total failure falls back to an empty dock.
 */
function restoreTree(a: DockviewApi, tree: SerializedDockview): void {
  try {
    a.fromJSON(tree);
    return;
  } catch (err) {
    console.warn("workbench: layout restore failed; retrying without floating panels", err);
  }
  try {
    const gridOnly: SerializedDockview = { ...tree, floatingGroups: [], popoutGroups: [] };
    a.fromJSON(gridOnly);
  } catch (err) {
    console.warn("workbench: layout restore failed entirely; starting from empty", err);
    a.clear();
  }
}

function Workspace() {
  const [api, setApi] = useState<DockviewApi | null>(null);
  const { open, activeId } = useConsoles();
  const { open: shellsOpen, activeId: activeShellId } = useShells();
  const { open: editorsOpen, activeId: activeEditorId } = useEditors();
  const { open: diffsOpen, activeId: activeDiffId } = useDiffs();
  const { open: mcpsOpen, activeId: activeMcpId } = useMcps();
  const { open: skillsOpen, activeId: activeSkillId } = useSkills();
  const { open: gitsOpen, activeId: activeGitId } = useGits();
  const { open: notesOpen, activeId: activeNotesId } = useNotes();
  const { open: tasksOpen, activeId: activeTaskId } = useTasks();
  const { instances } = useRegistry();
  const activeProjectId = useActiveProject();

  const restoredRef = useRef(false);
  const disposablesRef = useRef<Array<{ dispose: () => void }>>([]);
  // The last console id we brought to front. Asserting focus only on a *new* value
  // (not on every repaint) is what lets keyboard focus rest on a non-console panel:
  // editor keystrokes re-render the Workspace, and without this guard the reconcile
  // would keep yanking dockview's active panel back to the last console — desyncing
  // the active panel from where the keyboard actually is (step 1.10 focus bug).
  const consoleFocusRef = useRef<string | null>(null);
  // The last shell id we brought to front. Asserting focus only on a *new* value
  // (not on every shell-store repaint) keeps a shell's spawn→running transition
  // from yanking focus back off a console you clicked while it was starting.
  const shellFocusRef = useRef<string | null>(null);
  // The project whose tree is currently in the dock (`undefined` = none loaded
  // yet). When this diverges from `activeProjectId`, the effect swaps the dock.
  const displayedProjectRef = useRef<string | null | undefined>(undefined);
  // Monotonic token so a fast double-switch lets the latest swap win.
  const swapTokenRef = useRef(0);
  // True only while we're programmatically clearing the dock for a swap, so the
  // panel-removed handler keeps those PTYs alive instead of tearing them down.
  const switchingRef = useRef(false);

  // The reconcile helpers read store state through the module getters (which
  // `hydrate*` updates synchronously) rather than the hook values — the swap
  // calls them right after `hydrateDormant`, before React commits a render, so
  // the hook values would still be stale (and the remove loop would wipe the
  // freshly-restored panels). `instances` is the exception: it only gates which
  // consoles to *add*, never removal, so a stale-empty value is harmless (the
  // next render's reconcile settles it).
  const instancesRef = useRef(instances);
  instancesRef.current = instances;

  // Snapshot the dock for persistence. Shell cwd/label live in the store (not in
  // panel params), so they're read from there, scoped to shells still docked.
  const collect = useCallback((a: DockviewApi): LayoutSnapshot => {
    const consoleIds = a.panels.map(consoleInstanceId).filter((id): id is string => id !== null);
    const present = new Set(a.panels.map((p) => p.id));
    const shells = getOpenShells()
      .filter((s) => present.has(s.shellId))
      .map((s) => ({ shellId: s.shellId, projectId: s.projectId, cwd: s.cwd, label: s.label }));
    // Editors persist their open tabs so a restore re-reads them from disk; only
    // editors still docked are captured (others belong to another project).
    const editors: EditorDescriptor[] = getOpenEditors()
      .filter((e) => present.has(e.editorId))
      .map((e) => ({
        editorId: e.editorId,
        projectId: e.projectId,
        rootPath: e.rootPath,
        label: e.label,
        openPaths: e.files.map((f) => f.path),
        activePath: e.activePath,
      }));
    // Diffs persist only their binding — the panel re-fetches from git on restore.
    const diffs: DiffDescriptor[] = getOpenDiffs().filter((d) => present.has(d.diffId));
    // MCP panels persist only their binding — re-fetched from the backend on restore.
    const mcps: McpDescriptor[] = getOpenMcps().filter((m) => present.has(m.mcpId));
    // Skill panels likewise persist only their binding — re-fetched on restore.
    const skills: SkillDescriptor[] = getOpenSkills().filter((s) => present.has(s.skillId));
    // Git panels persist only their binding — re-fetched from git on restore.
    const gits: GitDescriptor[] = getOpenGits().filter((g) => present.has(g.gitId));
    // Notes panels persist their binding and the note they showed.
    const notes: NotesDescriptor[] = getOpenNotes().filter((n) => present.has(n.notesId));
    // Task panels persist their action binding; a restore brings them back dormant.
    const tasks: TaskDescriptor[] = getOpenTasks()
      .filter((t) => present.has(t.taskId))
      .map(({ taskId, projectId, pluginId, actionId, label, long }) => ({
        taskId,
        projectId,
        pluginId,
        actionId,
        label,
        long,
      }));
    // Torn-off console/shell panels (step 4.2) have no panel in this dock, but they
    // belong to the displayed project and must survive a restart — persist their ids
    // so they return as ordinary dormant placeholders in the main dock on relaunch
    // (tear-off itself is runtime-only and not restored). Scope to this project.
    const projId = displayedProjectRef.current;
    const inst = instancesRef.current;
    const tornConsoleIds = getOpenConsoles()
      .filter((c) => c.tornOff && inst.find((i) => i.id === c.instanceId)?.projectId === projId)
      .map((c) => c.instanceId);
    const tornShells = getOpenShells()
      .filter((s) => s.tornOff && s.projectId === projId)
      .map((s) => ({ shellId: s.shellId, projectId: s.projectId, cwd: s.cwd, label: s.label }));
    return {
      tree: a.toJSON(),
      consoleIds: [...consoleIds, ...tornConsoleIds],
      shells: [...shells, ...tornShells],
      editors,
      diffs,
      mcps,
      skills,
      gits,
      notes,
      tasks,
    };
  }, []);

  // Persist the active project's arrangement (debounced).
  const persist = useCallback(
    (a: DockviewApi) => {
      const key = displayedProjectRef.current;
      if (!key) return; // no project on screen → nothing to persist
      const { tree, consoleIds, shells, editors, diffs, mcps, skills, gits, notes, tasks } = collect(a);
      saveLayoutDebounced(tree, consoleIds, shells, editors, diffs, mcps, skills, gits, notes, tasks, key);
    },
    [collect],
  );

  // Add a panel for every active-project console without one (first fills the
  // area, the rest open as columns — the §5 side-by-side default), drop panels
  // whose console was closed, and mirror the active tab.
  const reconcileConsoles = useCallback((a: DockviewApi) => {
    const projId = displayedProjectRef.current;
    const inst = instancesRef.current;
    const openConsoles = getOpenConsoles();
    const projectOf = (instanceId: string) =>
      inst.find((i) => i.id === instanceId)?.projectId ?? null;
    // A torn-off console (step 4.2) lives in its own OS window, not the main dock —
    // exclude it here so no main-dock panel is added/kept for it (it docks back when
    // `tornOff` clears). A minimized one likewise has no panel until it's shown.
    const projConsoles: ConsoleSession[] = openConsoles.filter(
      (c) => projectOf(c.instanceId) === projId && !c.tornOff && !c.minimized,
    );
    for (const session of projConsoles) {
      if (a.getPanel(session.instanceId)) continue;
      const title = inst.find((i) => i.id === session.instanceId)?.title ?? "console";
      const params: ConsolePanelParams = { instanceId: session.instanceId };
      const position = positionForNewPanel(a);
      a.addPanel({
        id: session.instanceId,
        component: "console",
        title: `console · ${title}`,
        params,
        ...(position ? { position } : {}),
      });
    }
    // Remove a console panel only when its console is genuinely gone from the
    // store (closed / killed). We deliberately do NOT remove on "belongs to
    // another project" or "instance not loaded yet": a correct swap never leaves
    // a foreign panel docked, and removing one here would tear down a background
    // agent's PTY or wipe a restored panel before the registry finishes loading.
    // Drop panels for closed consoles *and* for ones just torn off (excluded from
    // `openIds`) — the removal is harmless for a torn-off one because the
    // onDidRemovePanel handler skips teardown while `tornOff` is set.
    const openIds = new Set(openConsoles.filter((c) => !c.tornOff && !c.minimized).map((c) => c.instanceId));
    for (const panel of [...a.panels]) {
      const id = consoleInstanceId(panel);
      if (id && !openIds.has(id)) {
        a.removePanel(panel);
        // Forget it as the focused one, so it's activated again when it comes back
        // (a minimized console shown again).
        if (consoleFocusRef.current === id) consoleFocusRef.current = null;
      }
    }
    const aId = getActiveConsoleId();
    if (aId && a.getPanel(aId) && aId !== consoleFocusRef.current) {
      activateQuietly(a, aId);
      consoleFocusRef.current = aId;
    }
  }, []);

  // Same reconcile for shells (keyed by their project id directly — no registry
  // lookup needed, so no instance-load race).
  const reconcileShells = useCallback((a: DockviewApi) => {
    const projId = displayedProjectRef.current;
    const openShells = getOpenShells();
    // Exclude torn-off shells (step 4.2) — they live in their own OS window.
    const projShells: ShellSession[] = openShells.filter(
      (s) => s.projectId === projId && !s.tornOff,
    );

    for (const shell of projShells) {
      if (a.getPanel(shell.shellId)) continue;
      const params: ShellPanelParams = { shellId: shell.shellId };
      const position = positionForNewPanel(a);
      a.addPanel({
        id: shell.shellId,
        component: "shell",
        title: `shell · ${shell.label}`,
        params,
        ...(position ? { position } : {}),
      });
    }
    // Remove only shells gone from the store entirely (closed) — never another
    // project's shell, which would kill its PTY (same rule as consoles above).
    const allShellIds = new Set(openShells.filter((s) => !s.tornOff).map((s) => s.shellId));
    for (const panel of [...a.panels]) {
      const id = shellPanelId(panel);
      if (id && !allShellIds.has(id)) a.removePanel(panel);
    }
    const aShell = getActiveShellId();
    if (aShell && a.getPanel(aShell) && aShell !== shellFocusRef.current) {
      activateQuietly(a, aShell);
      shellFocusRef.current = aShell;
    }
  }, []);

  // Same reconcile for editors (keyed by project id directly, like shells). An
  // editor holds no PTY, so removal just drops the panel — the buffers stay in
  // the store until the editor is genuinely closed.
  const editorFocusRef = useRef<string | null>(null);
  const reconcileEditors = useCallback((a: DockviewApi) => {
    const projId = displayedProjectRef.current;
    const openEditors = getOpenEditors();
    const projEditors: EditorSession[] = openEditors.filter((e) => e.projectId === projId);

    for (const editor of projEditors) {
      if (a.getPanel(editor.editorId)) continue;
      const params: EditorPanelParams = { editorId: editor.editorId };
      const position = positionForNewPanel(a);
      a.addPanel({
        id: editor.editorId,
        component: "editor",
        title: `editor · ${editor.label}`,
        params,
        ...(position ? { position } : {}),
      });
    }
    // Remove only editors gone from the store entirely (closed) — never another
    // project's editor (same rule as consoles/shells above).
    const allEditorIds = new Set(openEditors.map((e) => e.editorId));
    for (const panel of [...a.panels]) {
      const id = editorPanelId(panel);
      if (id && !allEditorIds.has(id)) a.removePanel(panel);
    }
    const aEditor = getActiveEditorId();
    if (aEditor && a.getPanel(aEditor) && aEditor !== editorFocusRef.current) {
      activateQuietly(a, aEditor);
      editorFocusRef.current = aEditor;
    }
  }, []);

  // Same reconcile for Diff/Review panels (keyed by project id directly, like
  // editors). A diff panel holds no PTY/buffer — removal just drops the panel.
  const diffFocusRef = useRef<string | null>(null);
  const reconcileDiffs = useCallback((a: DockviewApi) => {
    const projId = displayedProjectRef.current;
    const openDiffs = getOpenDiffs();
    const projDiffs: DiffSession[] = openDiffs.filter((d) => d.projectId === projId);

    for (const diff of projDiffs) {
      if (a.getPanel(diff.diffId)) continue;
      const params: DiffPanelParams = { diffId: diff.diffId };
      const position = positionForNewPanel(a);
      a.addPanel({
        id: diff.diffId,
        component: "diff",
        title: `diff · ${diff.title}`,
        params,
        ...(position ? { position } : {}),
      });
    }
    // Remove only diffs gone from the store entirely (closed) — never another
    // project's diff (same rule as consoles/shells/editors above).
    const allDiffIds = new Set(openDiffs.map((d) => d.diffId));
    for (const panel of [...a.panels]) {
      const id = diffPanelId(panel);
      if (id && !allDiffIds.has(id)) a.removePanel(panel);
    }
    const aDiff = getActiveDiffId();
    if (aDiff && a.getPanel(aDiff) && aDiff !== diffFocusRef.current) {
      activateQuietly(a, aDiff);
      diffFocusRef.current = aDiff;
    }
  }, []);

  // Same reconcile for MCP Server Manager panels (keyed by project id directly,
  // like editors/diffs). An MCP panel holds no PTY/buffer — removal just drops it.
  const mcpFocusRef = useRef<string | null>(null);
  const reconcileMcps = useCallback((a: DockviewApi) => {
    const projId = displayedProjectRef.current;
    const openMcps = getOpenMcps();
    const projMcps: McpSession[] = openMcps.filter((m) => m.projectId === projId);

    for (const mcp of projMcps) {
      if (a.getPanel(mcp.mcpId)) continue;
      const params: McpPanelParams = { mcpId: mcp.mcpId };
      const position = positionForNewPanel(a);
      a.addPanel({
        id: mcp.mcpId,
        component: "mcpManager",
        title: `mcp · ${mcp.title}`,
        params,
        ...(position ? { position } : {}),
      });
    }
    // Remove only MCP panels gone from the store entirely (closed) — never another
    // project's (same rule as consoles/shells/editors/diffs above).
    const allMcpIds = new Set(openMcps.map((m) => m.mcpId));
    for (const panel of [...a.panels]) {
      const id = mcpPanelId(panel);
      if (id && !allMcpIds.has(id)) a.removePanel(panel);
    }
    const aMcp = getActiveMcpId();
    if (aMcp && a.getPanel(aMcp) && aMcp !== mcpFocusRef.current) {
      activateQuietly(a, aMcp);
      mcpFocusRef.current = aMcp;
    }
  }, []);

  // Same reconcile for Skill Manager panels (keyed by project id directly, like
  // editors/diffs/mcps). A skill panel holds no PTY/buffer — removal just drops it.
  const skillFocusRef = useRef<string | null>(null);
  const reconcileSkills = useCallback((a: DockviewApi) => {
    const projId = displayedProjectRef.current;
    const openSkills = getOpenSkills();
    const projSkills: SkillSession[] = openSkills.filter((s) => s.projectId === projId);

    for (const skill of projSkills) {
      if (a.getPanel(skill.skillId)) continue;
      const params: SkillPanelParams = { skillId: skill.skillId };
      const position = positionForNewPanel(a);
      a.addPanel({
        id: skill.skillId,
        component: "skillManager",
        title: `skills · ${skill.title}`,
        params,
        ...(position ? { position } : {}),
      });
    }
    // Remove only skill panels gone from the store entirely (closed) — never another
    // project's (same rule as consoles/shells/editors/diffs/mcps above).
    const allSkillIds = new Set(openSkills.map((s) => s.skillId));
    for (const panel of [...a.panels]) {
      const id = skillPanelId(panel);
      if (id && !allSkillIds.has(id)) a.removePanel(panel);
    }
    const aSkill = getActiveSkillId();
    if (aSkill && a.getPanel(aSkill) && aSkill !== skillFocusRef.current) {
      activateQuietly(a, aSkill);
      skillFocusRef.current = aSkill;
    }
  }, []);

  // Same reconcile for Git panels (keyed by project id directly, like the editor/
  // diff/mcp/skill panels). A git panel holds no PTY/buffer — removal just drops it.
  const gitFocusRef = useRef<string | null>(null);
  const reconcileGits = useCallback((a: DockviewApi) => {
    const projId = displayedProjectRef.current;
    const openGits = getOpenGits();
    const projGits: GitSession[] = openGits.filter((g) => g.projectId === projId);

    for (const git of projGits) {
      if (a.getPanel(git.gitId)) continue;
      const params: GitPanelParams = { gitId: git.gitId };
      const position = positionForNewPanel(a);
      a.addPanel({
        id: git.gitId,
        component: "git",
        title: `git · ${git.title}`,
        params,
        ...(position ? { position } : {}),
      });
    }
    // Remove only git panels gone from the store entirely (closed) — never another
    // project's (same rule as consoles/shells/editors/diffs/mcps/skills above).
    const allGitIds = new Set(openGits.map((g) => g.gitId));
    for (const panel of [...a.panels]) {
      const id = gitPanelId(panel);
      if (id && !allGitIds.has(id)) a.removePanel(panel);
    }
    const aGit = getActiveGitId();
    if (aGit && a.getPanel(aGit) && aGit !== gitFocusRef.current) {
      activateQuietly(a, aGit);
      gitFocusRef.current = aGit;
    }
  }, []);

  // Same reconcile for Notes panels (step N1), keyed by project like the git panel.
  const notesFocusRef = useRef<string | null>(null);
  const reconcileNotes = useCallback((a: DockviewApi) => {
    const projId = displayedProjectRef.current;
    const openNotes = getOpenNotes();
    const projNotes: NotesSession[] = openNotes.filter((n) => n.projectId === projId);
    for (const n of projNotes) {
      if (a.getPanel(n.notesId)) continue;
      const params: NotesPanelParams = { notesId: n.notesId };
      const position = positionForNewPanel(a);
      a.addPanel({
        id: n.notesId,
        component: "notes",
        title: `notes · ${n.title}`,
        params,
        ...(position ? { position } : {}),
      });
    }
    const allNotesIds = new Set(openNotes.map((n) => n.notesId));
    for (const panel of [...a.panels]) {
      const id = notesPanelId(panel);
      if (id && !allNotesIds.has(id)) a.removePanel(panel);
    }
    const aNotes = getActiveNotesId();
    if (aNotes && a.getPanel(aNotes) && aNotes !== notesFocusRef.current) {
      activateQuietly(a, aNotes);
      notesFocusRef.current = aNotes;
    }
  }, []);

  // Same reconcile for task panels (step K1), keyed by project like the notes panel.
  // Removing one releases its pooled terminal (the remove handler below), which
  // stops a run that is still going.
  const taskFocusRef = useRef(0);
  const reconcileTasks = useCallback((a: DockviewApi) => {
    const projId = displayedProjectRef.current;
    const openTasks = getOpenTasks();
    for (const t of openTasks.filter((t) => t.projectId === projId)) {
      if (a.getPanel(t.taskId)) continue;
      const params: TaskPanelParams = { taskId: t.taskId };
      const position = positionForNewPanel(a);
      a.addPanel({
        id: t.taskId,
        component: "task",
        title: `task · ${t.label}`,
        params,
        ...(position ? { position } : {}),
      });
    }
    const allTaskIds = new Set(openTasks.map((t) => t.taskId));
    for (const panel of [...a.panels]) {
      const id = taskPanelId(panel);
      if (id && !allTaskIds.has(id)) a.removePanel(panel);
    }
    const aTask = getActiveTaskId();
    const seq = getTaskFocusSeq();
    if (aTask && a.getPanel(aTask) && seq !== taskFocusRef.current) {
      activateQuietly(a, aTask);
      taskFocusRef.current = seq;
    }
  }, []);

  // Layout presets (step 3.3) snapshot/restore the live dock. Capturing is just
  // `collect` stamped with the schema version; applying mirrors the project-swap's
  // restore sequence but *stays on the same project* — so it hydrates the preset's
  // dormant panels, swaps the tree (with `switchingRef` set so `fromJSON`'s panel
  // churn doesn't tear down live PTYs), then reconciles in any live session the
  // preset's tree didn't include and persists the result as the project's layout.
  const snapshotLayout = useCallback((): SavedLayout | null => {
    if (!api) return null;
    const { tree, consoleIds, shells, editors, diffs, mcps, skills, gits, notes, tasks } = collect(api);
    return { version: SCHEMA_VERSION, tree, consoleInstanceIds: consoleIds, shells, editors, diffs, mcps, skills, gits, notes, tasks };
  }, [api, collect]);

  const applyLayout = useCallback(
    (saved: SavedLayout) => {
      if (!api) return;
      restoredRef.current = false; // suspend persist during the restore
      switchingRef.current = true; // keep live PTYs alive through `fromJSON`'s churn
      hydrateDormant(saved.consoleInstanceIds);
      hydrateShells(saved.shells);
      hydrateEditors(saved.editors);
      hydrateDiffs(saved.diffs);
      hydrateMcps(saved.mcps ?? []); // presets predate `mcps` — default for old snapshots
      hydrateSkills(saved.skills ?? []); // presets predate `skills` — default for old snapshots
      hydrateGits(saved.gits ?? []); // presets predate `gits` — default for old snapshots
      hydrateNotes(saved.notes ?? []); // and `notes`
      hydrateTasks(saved.tasks ?? []); // and `tasks`
      restoreTree(api, saved.tree);
      switchingRef.current = false;
      restoredRef.current = true;
      reconcileConsoles(api);
      reconcileShells(api);
      reconcileEditors(api);
      reconcileDiffs(api);
      reconcileMcps(api);
      reconcileSkills(api);
      reconcileGits(api);
      reconcileNotes(api);
      reconcileTasks(api);
      persist(api); // the applied arrangement becomes the project's current layout
    },
    [api, persist, reconcileConsoles, reconcileShells, reconcileEditors, reconcileDiffs, reconcileMcps, reconcileSkills, reconcileGits, reconcileNotes, reconcileTasks],
  );

  // A notes panel's open note is part of its saved binding, and picking another
  // note changes no dock geometry — so save on that too (step N1).
  useEffect(() => {
    if (api && restoredRef.current) persist(api);
  }, [api, notesOpen, persist]);

  // Expose snapshot/apply to the presets store for the lifetime of the dock.
  useEffect(() => {
    registerLayoutController({ snapshot: snapshotLayout, apply: applyLayout });
    return () => registerLayoutController(null);
  }, [snapshotLayout, applyLayout]);

  const onReady = (event: DockviewReadyEvent) => {
    const a = event.api;
    setApi(a);
    setDockApi(a); // expose the single dock to the keyboard layer (state/dock)

    disposablesRef.current.push(
      // Save on any layout change — but not while restoring or mid-swap.
      a.onDidLayoutChange(() => {
        if (restoredRef.current) persist(a);
      }),
      // The single chokepoint for "the active panel changed" — fired by tab
      // clicks, Ctrl+Tab (`focusContent`), and the rail's store→reconcile→setActive
      // path alike. Reflect it into the consoles store, and route the keyboard into
      // the panel's content: dockview's programmatic activation doesn't move DOM
      // focus on its own, so without this, selecting an instance in the rail or
      // cycling panels leaves the keyboard nowhere (the reported focus bug). Skip
      // while a programmatic project swap is in flight (switchingRef) so the swap's
      // intermediate activations don't yank focus around.
      a.onDidActivePanelChange((panel) => {
        if (!panel) return;
        const id = consoleInstanceId(panel);
        if (id) focusConsole(id);
        if (!switchingRef.current) routePanelFocus(panel.id);
      }),
      // A panel removed from the dock closes its console/shell and stops its PTY
      // — but dockview also fires this (then re-adds) when a panel is *moved*
      // between groups, and we fire it en masse when clearing the dock for a
      // project swap. Skip teardown while switching (keep PTYs alive), and for a
      // normal removal defer a microtask to confirm it isn't a move.
      a.onDidRemovePanel((panel) => {
        if (switchingRef.current) return; // programmatic project swap — keep alive
        const consoleId = consoleInstanceId(panel);
        const shellId = shellPanelId(panel);
        const editorId = editorPanelId(panel);
        const diffId = diffPanelId(panel);
        const mcpId = mcpPanelId(panel);
        const skillId = skillPanelId(panel);
        const gitId = gitPanelId(panel);
        const notesId = notesPanelId(panel);
        const taskId = taskPanelId(panel);
        const id = consoleId ?? shellId ?? editorId ?? diffId ?? mcpId ?? skillId ?? gitId ?? notesId ?? taskId;
        if (!id) return;
        queueMicrotask(() => {
          if (switchingRef.current) return;
          if (a.getPanel(id)) return; // it was a move, not a close
          // A console/shell torn off into its own OS window (step 4.2) keeps its PTY
          // and store entry; its main-dock panel was removed by the reconciler, not
          // closed — so don't tear it down here.
          // A minimized console keeps running the same way, with no panel at all.
          const held = consoleId ? getOpenConsoles().find((c) => c.instanceId === consoleId) : undefined;
          if (held?.tornOff || held?.minimized) return;
          if (shellId && getOpenShells().find((s) => s.shellId === shellId)?.tornOff) return;
          if (consoleId) closeConsole(consoleId);
          else if (shellId) closeShell(shellId);
          else if (editorId) closeEditor(editorId);
          else if (diffId) closeDiff(diffId);
          else if (mcpId) closeMcp(mcpId);
          else if (skillId) closeSkills(skillId);
          else if (gitId) closeGit(gitId);
          else if (notesId) closeNotes(notesId);
          else if (taskId) closeTask(taskId);
          // Editors/diffs/mcps/skills own no pooled terminal, so only console/shell/task ids release one.
          if (consoleId || shellId || taskId) release(id);
        });
      }),
    );
  };

  useEffect(() => {
    return () => {
      for (const d of disposablesRef.current) d.dispose();
      disposablesRef.current = [];
      setDockApi(null);
    };
  }, []);

  // Swap the dock to the active project, then reconcile. When the project hasn't
  // changed (an open/close/focus within it) this is just the reconcile pass.
  useEffect(() => {
    if (!api) return;
    if (displayedProjectRef.current === activeProjectId) {
      reconcileConsoles(api);
      reconcileShells(api);
      reconcileEditors(api);
      reconcileDiffs(api);
      reconcileMcps(api);
      reconcileSkills(api);
      reconcileGits(api);
      reconcileNotes(api);
      reconcileTasks(api);
      return;
    }

    // Project changed → load the target tree first (async, dock untouched), then
    // commit the swap synchronously so persist/reconcile never see a half-built
    // dock. A newer switch (token) supersedes a slower in-flight load.
    const token = ++swapTokenRef.current;
    const prev = displayedProjectRef.current;
    void (async () => {
      const saved = activeProjectId ? await loadLayout(activeProjectId) : null;
      if (token !== swapTokenRef.current) return; // superseded by a later switch

      restoredRef.current = false; // suspend persist during the swap
      if (prev != null) {
        const { tree, consoleIds, shells, editors, diffs, mcps, skills, gits, notes, tasks } = collect(api);
        saveLayoutNow(tree, consoleIds, shells, editors, diffs, mcps, skills, gits, notes, tasks, prev);
      }
      switchingRef.current = true; // keep the outgoing project's PTYs alive
      if (saved) {
        hydrateDormant(saved.consoleInstanceIds);
        hydrateShells(saved.shells);
        hydrateEditors(saved.editors);
        hydrateDiffs(saved.diffs);
        hydrateMcps(saved.mcps);
        hydrateSkills(saved.skills);
        hydrateGits(saved.gits);
        hydrateNotes(saved.notes);
        hydrateTasks(saved.tasks);
        // `fromJSON` replaces the whole layout (removing the outgoing project's
        // panels itself) — don't `clear()` first, or it can fail and lose the
        // saved grouping (tabbed consoles would rebuild as separate columns).
        restoreTree(api, saved.tree);
      } else {
        api.clear(); // no saved layout for this project — empty dock
      }
      switchingRef.current = false;
      displayedProjectRef.current = activeProjectId;
      setDisplayedProject(activeProjectId);
      restoredRef.current = true;

      // Settle: add any live console/shell/editor/diff for this project the saved
      // tree didn't include (e.g. one you opened while switching) and drop stragglers.
      reconcileConsoles(api);
      reconcileShells(api);
      reconcileEditors(api);
      reconcileDiffs(api);
      reconcileMcps(api);
      reconcileSkills(api);
      reconcileGits(api);
      reconcileNotes(api);
      reconcileTasks(api);
    })();
  }, [
    api,
    activeProjectId,
    open,
    shellsOpen,
    editorsOpen,
    diffsOpen,
    mcpsOpen,
    skillsOpen,
    gitsOpen,
    notesOpen,
    tasksOpen,
    activeId,
    activeShellId,
    activeEditorId,
    activeDiffId,
    activeMcpId,
    activeSkillId,
    activeGitId,
    activeNotesId,
    activeTaskId,
    instances,
    collect,
    reconcileConsoles,
    reconcileShells,
    reconcileEditors,
    reconcileDiffs,
    reconcileMcps,
    reconcileSkills,
    reconcileGits,
    reconcileNotes,
    reconcileTasks,
  ]);

  return (
    // `isolation` keeps dockview's own layers (floating groups sit at z-index 999)
    // inside the dock, so Duck's drawer (step A3) covers every layout.
    <div style={{ flex: 1, minWidth: 0, minHeight: 0, isolation: "isolate" }}>
      <DockviewReact
        components={COMPONENTS}
        watermarkComponent={Watermark}
        rightHeaderActionsComponent={HeaderActions}
        theme={themeAbyss}
        className="wb-dock"
        onReady={onReady}
      />
    </div>
  );
}

/**
 * Per-group header buttons. A docked group can float (undock), split a tabbed
 * panel out into its own column, or maximize; a floating group can dock back
 * into the grid. Float/dock-back and split-out all resolve to one primitive —
 * move the active panel into a fresh grid column on the right — which avoids the
 * "docks as a hidden/empty panel" and "docks as a buried tab" failure modes.
 */
function HeaderActions({ containerApi, activePanel, panels }: IDockviewHeaderActionsProps) {
  if (!activePanel) return null;
  const floating = activePanel.api.location.type !== "grid";

  const moveToOwnColumn = () => {
    const group = containerApi.addGroup({ direction: "right" });
    activePanel.api.moveTo({ group, position: "center" });
  };

  // Only PTY-backed panels (Console / Project Shell) can tear off into their own OS
  // window (step 4.2) — they attach to the live PTY via the multiplexer. Other panel
  // types hold no shareable backing, so they get no tear-off button.
  const params = activePanel.params as Record<string, unknown> | undefined;
  const tearConsoleId = typeof params?.instanceId === "string" ? params.instanceId : null;
  const tearShellId = typeof params?.shellId === "string" ? params.shellId : null;
  const tearOffActive = () => {
    if (tearConsoleId) tearOff("console", tearConsoleId, activePanel.title ?? "console");
    else if (tearShellId) tearOff("shell", tearShellId, activePanel.title ?? "shell");
  };

  return (
    <div style={{ display: "flex", alignItems: "center", gap: 2, padding: "0 6px" }}>
      {floating ? (
        <HeaderButton label="dock panel back" onClick={moveToOwnColumn}>
          ⤓
        </HeaderButton>
      ) : (
        <>
          {panels.length > 1 && (
            <HeaderButton label="move panel to its own column" onClick={moveToOwnColumn}>
              ◨
            </HeaderButton>
          )}
          <HeaderButton
            label="float panel in-window"
            onClick={() => containerApi.addFloatingGroup(activePanel)}
          >
            ⧉
          </HeaderButton>
          {(tearConsoleId || tearShellId) && (
            <HeaderButton label="tear off into its own window" onClick={tearOffActive}>
              ⇱
            </HeaderButton>
          )}
          {tearConsoleId && (
            <HeaderButton
              label="minimize (keeps running; open it from the rail)"
              onClick={() => minimizeConsole(tearConsoleId)}
            >
              ▁
            </HeaderButton>
          )}
          <HeaderButton
            label="maximize panel"
            onClick={() =>
              containerApi.hasMaximizedGroup()
                ? containerApi.exitMaximizedGroup()
                : containerApi.maximizeGroup(activePanel)
            }
          >
            ⤢
          </HeaderButton>
        </>
      )}
    </div>
  );
}

function HeaderButton({
  children,
  onClick,
  label,
}: {
  children: React.ReactNode;
  onClick: () => void;
  label: string;
}) {
  return (
    <button
      onClick={onClick}
      aria-label={label}
      title={label}
      style={{
        background: "transparent",
        border: "none",
        cursor: "pointer",
        color: "var(--wb-textDim2)",
        font: "12px var(--wb-mono)",
        padding: "2px 5px",
        lineHeight: 1,
      }}
    >
      {children}
    </button>
  );
}

function Watermark() {
  return (
    <div
      style={{
        height: "100%",
        display: "flex",
        flexDirection: "column",
        alignItems: "center",
        justifyContent: "center",
        gap: 9,
        background: "var(--wb-bg)",
        padding: 24,
        textAlign: "center",
      }}
    >
      <div style={{ color: "var(--wb-textDim2)", font: "13px var(--wb-mono)" }}>
        {GLYPH.run} no console open
      </div>
      <div style={{ color: "var(--wb-textFaint)", font: "11.5px var(--wb-mono)", maxWidth: 420 }}>
        click an instance in the rail to launch its claude console — split, tab, or
        float panels to arrange your workspace; the layout is saved
      </div>
    </div>
  );
}

export default Workspace;
