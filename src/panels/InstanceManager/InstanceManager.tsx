// Instance Manager rail (step 1.4 — the full Group → Project → Instance tree).
//
// Step 1.3 built the project registry; this step grows it into the left rail
// proper: each project is a collapsible subtree of instance cards with inline-
// editable task notes, a static status dot (the live hook-fed state machine is
// Phase 2), and row actions (new / rename / edit note / toggle worktree / open
// working dir / kill). A header summary counts agents that "need you".
//
// Step 1.5 wires the rail to consoles: clicking an instance launches (or focuses)
// its claude console, and each row shows a live marker while its console is open.
// Out of scope (later steps): live hook-fed status (2.2), real worktree
// provisioning (2.4), and the dockview arrangement of consoles (1.6).

import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
} from "react";
import Panel from "../../theme/Panel";
import { GLYPH } from "../../theme";
import type { Group, Instance, Project } from "../../ipc/registry";
import { useDuckTasks } from "../../state/duckOwned";
import type { ConsoleStatus } from "../../state/consoles";
import {
  closeConsole,
  getActiveConsoleId,
  getOpenConsoles,
  minimizeConsole,
  openConsole,
  useConsoles,
} from "../../state/consoles";
import { closeShell, getOpenShells, newShell, openShell } from "../../state/shells";
import { closeEditor, getOpenEditors, openEditor, openProjectFile } from "../../state/editors";
import { ensureClaudeMd } from "../../ipc/fs";
import { openScratchpad } from "../../ipc/os";
import { flash } from "../../util/flash";
import RailBadge, { RunWorkersDivider } from "../Autonomous/RailBadge";
import { awayWorkersOf, openDecisionCount, runWorkersOf, useAutoState } from "../../autonomous/client";
import { enterAutoMode } from "../../state/autoMode";
import { closeDiff, diffIdFor, getOpenDiffs, openDiff } from "../../state/diffs";
import { closeMcp, getOpenMcps, openMcp } from "../../state/mcp";
import { closeSkills, getOpenSkills, openSkills } from "../../state/skills";
import { closeGit, getOpenGits, openGit } from "../../state/git";
import { closeNotes, getOpenNotes, openNotes } from "../../state/notes";
import { getLiveStatuses, useLiveStatuses, type LiveStatus } from "../../state/status";
import { mergeStatus } from "./status";
import { getActiveProject, setActiveProject, useActiveProject } from "../../state/activeProject";
import { activatePanel, focusActivePanel, getActivePanelId } from "../../state/dock";
import { release } from "../terminalPool";
import RemoteCommandTerminal from "./RemoteCommandTerminal";
import {
  addInstance,
  sessionYouStarted,
  deleteInstance,
  deleteProject,
  getRegistry,
  loadRegistry,
  nextInstanceTitle,
  renumberInstances,
  useRegistry,
} from "../../state/registry";
import {
  attachWorktree,
  defaultWorktreeBranch,
  findWorktreeByName,
  projectWorktrees,
  provisionWorktree,
  revertToRoot,
  sharedWorkingDirInstances,
  teardownWorktree,
  type WorktreeUse,
} from "../../state/worktree";
import { worktreeTeardownInfo, type SetupResult, type TeardownInfo } from "../../ipc/git";
import { isTextInput, matchCommand } from "../../keyboard";
import { registerCommand } from "../../keyboard/bus";
import { updateTrayBadge } from "../../ipc/attention";
import { ProjectReminders } from "../Assistant/RemindersBadge";
import ProjectDialog from "./ProjectDialog";
import InstanceCard from "./InstanceCard";
import Modal from "./Modal";
import WorktreePicker from "./WorktreePicker";
import { pickKillTarget, pickRemoteKillTarget } from "./killTarget";
import RemoteInstanceCard from "./RemoteInstanceCard";
import { REMOTE_CONSOLE_PREFIX, remoteStatus } from "../remoteSession";
import { FleetSection, MachineDivider, RemotePicker } from "./FleetRail";
import RemoteSessionDialogs from "../RemoteSessionDialogs";
import { getFleetRail, offlineWhy, useFleetRail } from "../../state/useFleetRail";
import { newSessionElsewhere, targetsFor } from "../../state/fleetCreate";
import { getFleetStatus, useFleet } from "../../state/fleet";
import { getFleetViews, useFleetViews } from "../../state/fleetView";
import { askKillRemote } from "../../state/remoteSessionDialogs";
import type { MachineSessions } from "../../state/fleetRail";

// Create a new instance with no dialog: the title is the next free integer for the
// project (1, 2, 3, …), the task note is empty, and the worktree toggle is off —
// every field stays editable on the card afterward. Opens its console straight
// away so the fresh instance is immediately usable.
async function spawnInstance(project: Project): Promise<void> {
  const title = nextInstanceTitle(getRegistry().instances, project.id);
  const instance = await addInstance({ projectId: project.id, title });
  setActiveProject(instance.projectId);
  openConsole(instance);
  activatePanel(instance.id);
  sessionYouStarted(instance);
}

/** A group with its projects, plus a synthetic "ungrouped" bucket (id `null`). */
interface GroupSection {
  group: Group | null;
  projects: Project[];
}

interface InstanceManagerProps {
  /** Collapse the rail to a slim strip (rendered as a title-bar action). */
  onCollapse?: () => void;
}

function InstanceManager({ onCollapse }: InstanceManagerProps) {
  const { groups, projects, instances, loaded, error } = useRegistry();
  const { open: openConsoles } = useConsoles();
  const liveStatuses = useLiveStatuses();
  const activeProjectId = useActiveProject();
  const [addingProject, setAddingProject] = useState(false);
  const [editProjectTarget, setEditProjectTarget] = useState<Project | null>(null);
  const [removeProjectTarget, setRemoveProjectTarget] = useState<Project | null>(null);
  const [killTarget, setKillTarget] = useState<Instance | null>(null);
  const [worktreeTarget, setWorktreeTarget] = useState<Instance | null>(null);
  // "Open in an existing worktree": a new instance (instance null) or one moved there.
  const [worktreePick, setWorktreePick] = useState<{ project: Project; instance: Instance | null } | null>(null);
  const [remoteSyncTarget, setRemoteSyncTarget] = useState<Project | null>(null);
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const [needsYouOnly, setNeedsYouOnly] = useState(false);
  const railRef = useRef<HTMLDivElement>(null);
  // The other machines' sessions (fleet plan F9.2).
  const fleetRail = useFleetRail();
  const fleetStatus = useFleet();
  const fleetViews = useFleetViews();
  const whyOffline = (machine: string) => offlineWhy(fleetStatus, fleetViews.get(machine), machine);

  useEffect(() => {
    void loadRegistry();
  }, []);

  // Global chords the rail owns (the keyboard layer dispatches these via the bus).
  // Handlers read fresh state through module getters, so registering once is safe.
  useEffect(() => {
    // Jump to the next/previous agent that needs you, falling back to "done"
    // agents when none need you (lower priority). All data is read through
    // module-level getters so the registered-once closure is never stale.
    const doJump = (dir: 1 | -1) => {
      const { instances } = getRegistry();
      const live = getLiveStatuses();
      const consoleMap = new Map<string, ConsoleStatus>();
      for (const c of getOpenConsoles()) {
        if (c.status !== "dormant") consoleMap.set(c.instanceId, c.status);
      }
      const needsIds: string[] = [];
      const doneIds: string[] = [];
      for (const i of instances) {
        const view = mergeStatus(consoleMap.get(i.id) ?? null, live.get(i.id) ?? null, i.status);
        if (view.needsYou) needsIds.push(i.id);
        else if (view.done) doneIds.push(i.id);
      }
      // Needs-you takes priority; done agents only enter the rotation when no
      // agent needs you.
      const rotation = needsIds.length > 0 ? needsIds : doneIds;
      if (rotation.length === 0) return;

      const currentId = getActiveConsoleId();
      const currentIdx = rotation.indexOf(currentId ?? "");
      const nextIdx =
        currentIdx < 0
          ? dir > 0
            ? 0
            : rotation.length - 1
          : (currentIdx + dir + rotation.length) % rotation.length;

      const targetId = rotation[nextIdx];
      const target = instances.find((i) => i.id === targetId);
      if (!target) return;

      setActiveProject(target.projectId);
      openConsole(target);
      // Win the focus race against the target project's swap-in reconcile (which
      // would otherwise re-assert its last-active editor/diff) — see dock.ts.
      activatePanel(target.id);
      // Scroll the rail card into view after the next paint
      requestAnimationFrame(() => {
        railRef.current
          ?.querySelector<HTMLElement>(`[data-wb-instance-id="${targetId}"]`)
          ?.scrollIntoView({ block: "nearest" });
      });
    };

    const disposers = [
      registerCommand("newInstance", () => {
        const proj = getRegistry().projects.find((p) => p.id === getActiveProject());
        if (proj) void spawnInstance(proj);
      }),
      // A session of the active project on the other machine (fleet plan F9.2).
      registerCommand("newInstanceRemote", () => {
        const proj = getRegistry().projects.find((p) => p.id === getActiveProject());
        if (proj) newSessionElsewhere(getFleetRail(), proj.id, proj.name);
        else flash("Pick a project first.");
      }),
      registerCommand("newEditor", () => {
        const proj = getRegistry().projects.find((p) => p.id === getActiveProject());
        if (proj) openEditorForProject(proj);
      }),
      registerCommand("newShell", () => {
        const proj = getRegistry().projects.find((p) => p.id === getActiveProject());
        if (proj) newShellForProject(proj);
      }),
      registerCommand("killInstance", () => {
        // Another machine's session when that's what you're on: its rail card has
        // keyboard focus, or its remote console tab is the active panel.
        const focusedRemote = (document.activeElement as HTMLElement | null)?.dataset.wbRemoteInstance;
        const panelId = getActivePanelId();
        const remoteKey = focusedRemote ?? (panelId?.startsWith(REMOTE_CONSOLE_PREFIX) ? panelId.slice(REMOTE_CONSOLE_PREFIX.length) : undefined);
        if (remoteKey) {
          const members = getFleetStatus()?.members ?? [];
          const nameOf = (m: string) => members.find((x) => x.id === m)?.name ?? "the other machine";
          const pick = pickRemoteKillTarget(remoteKey, getFleetViews(), nameOf);
          if (pick.kind === "target") askKillRemote(pick.machine, nameOf(pick.machine), pick.inst);
          else flash(pick.reason);
          return;
        }
        // Otherwise only ever the selected project's focused session — see killTarget.ts.
        const { instances, projects } = getRegistry();
        const projectId = getActiveProject();
        const name = projects.find((p) => p.id === projectId)?.name;
        const pick = pickKillTarget(instances, projectId, getActiveConsoleId(), name);
        if (pick.kind === "target") setKillTarget(pick.instance);
        else flash(pick.reason);
      }),
      // `resumeLastSession` (Ctrl+Shift+R) is owned by `ResumePickerHost`, which
      // opens the session picker instead of blindly resuming the last session.
      registerCommand("showDiff", () => {
        // Review an instance vs its branch base (the rail `D` key's global
        // counterpart). Prefer the rail card with keyboard focus — you're looking at
        // it, and its console needn't be open — then fall back to the active
        // console's instance (when a console/editor/diff is what's focused). Read
        // fresh state so the once-registered closure never goes stale.
        const { instances, projects } = getRegistry();
        const focusedId = (document.activeElement as HTMLElement | null)?.dataset.wbInstanceId;
        const inst = instances.find((i) => i.id === (focusedId ?? getActiveConsoleId() ?? ""));
        if (!inst) return;
        const project = projects.find((p) => p.id === inst.projectId);
        if (!project) return;
        setActiveProject(inst.projectId);
        openDiff({
          instanceId: inst.id,
          projectId: inst.projectId,
          repoRoot: project.rootPath,
          workingDir: inst.workingDir,
          title: inst.title,
        });
      }),
      registerCommand("openGit", () => {
        // Open the Git panel for the active project (the repo-level lens). Resolve
        // the active project fresh so this once-registered closure never goes stale.
        const proj = getRegistry().projects.find((p) => p.id === getActiveProject());
        if (proj) openGitForProject(proj);
      }),
      registerCommand("openNotes", () => {
        const proj = getRegistry().projects.find((p) => p.id === getActiveProject());
        if (proj) openNotesForProject(proj);
      }),
      registerCommand("jumpNeedsYou", () => doJump(1)),
      registerCommand("jumpPrevNeedsYou", () => doJump(-1)),
    ];
    return () => {
      for (const d of disposers) d();
    };
  }, []);

  // (Needs-you OS notifications moved to the routing+escalation engine in step 4.6 —
  // `state/notifications.ts` — so desktop/phone routing and escalation live in one
  // place. The rail still owns the tray badge count below.)

  // Move roving focus between rail rows (project tiles + instance cards). `delta`
  // is +1 (down) / -1 (up); wraps from an unfocused state to the first/last row.
  const moveRailFocus = (delta: 1 | -1) => {
    const rows = Array.from(
      railRef.current?.querySelectorAll<HTMLElement>("[data-wb-rail-row]") ?? [],
    );
    if (rows.length === 0) return;
    const idx = rows.indexOf(document.activeElement as HTMLElement);
    const next =
      idx < 0 ? (delta > 0 ? rows[0] : rows[rows.length - 1]) : rows[idx + delta];
    if (next) {
      next.focus();
      next.scrollIntoView({ block: "nearest" });
    }
  };

  // Rail-scope single keys, handled on the bubble from the focused row. Per-row
  // actions (open / edit note / kill / …) are handled on the row itself and stop
  // propagation; only navigation + project-level actions reach here.
  const onRailKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (isTextInput(e.target)) return; // typing in an inline editor
    const m = matchCommand(e.nativeEvent, "rail");
    if (!m) return;
    switch (m.command) {
      case "railNext":
        moveRailFocus(1);
        break;
      case "railPrev":
        moveRailFocus(-1);
        break;
      case "railAddProject":
        setAddingProject(true);
        break;
      case "railReturn":
        focusActivePanel();
        break;
      case "railNew": {
        const el = document.activeElement as HTMLElement | null;
        const projectId =
          el?.dataset.wbProjectId ??
          instances.find((i) => i.id === el?.dataset.wbInstanceId)?.projectId;
        const proj = projects.find((p) => p.id === projectId);
        if (proj) void spawnInstance(proj);
        break;
      }
      case "railCollapse": {
        // Bubbled from an instance card (a project tile collapses itself): move
        // focus up to the card's parent project tile.
        const el = document.activeElement as HTMLElement | null;
        const parentId = instances.find((i) => i.id === el?.dataset.wbInstanceId)?.projectId;
        if (parentId) {
          railRef.current
            ?.querySelector<HTMLElement>(`[data-wb-project-id="${parentId}"]`)
            ?.focus();
        }
        break;
      }
      default:
        return; // handled on the row, or not a container concern
    }
    e.preventDefault();
  };

  // Live console state per instance, so each row can show a running/spawning
  // marker (null = no console open).
  // Dormant entries (placeholders restored from a saved layout, including other
  // projects' workspaces) hold no live PTY, so they don't override the row's
  // persisted status glyph — only an actually-live console shows a marker.
  const consoleStatusById = useMemo(() => {
    const m = new Map<string, ConsoleStatus>();
    for (const c of openConsoles) if (c.status !== "dormant") m.set(c.instanceId, c.status);
    return m;
  }, [openConsoles]);

  // Opening an instance's console makes its project the active workspace (so the
  // dock shows that project's panels), then launches/focuses the console.
  // `activatePanel` asserts focus on *this* console as the final word once the
  // dock settles — even across a project swap, whose reconcile would otherwise
  // re-assert the target project's last-active editor/diff and steal focus (see
  // dock.ts). It also covers re-selecting an already-active console (e.g. coming
  // back from the editor), where the panel is present on the first tick.
  const activate = (instance: Instance) => {
    setActiveProject(instance.projectId);
    openConsole(instance);
    activatePanel(instance.id);
  };

  // Open (or focus) this instance's Diff/Review panel (step 2.7) — what it changed
  // vs its branch base — switching the active workspace to its project so the panel
  // docks alongside the instance's console.
  const reviewInstance = (instance: Instance) => {
    const project = projects.find((p) => p.id === instance.projectId);
    if (!project) return;
    setActiveProject(instance.projectId);
    openDiff({
      instanceId: instance.id,
      projectId: instance.projectId,
      repoRoot: project.rootPath,
      workingDir: instance.workingDir,
      title: instance.title,
    });
  };

  // Open (or focus) the Project Shell in the project's root dir, labelled with
  // the project name; switches the active workspace to that project.
  const openShellForProject = (project: Project) => {
    setActiveProject(project.id);
    openShell({ projectId: project.id, cwd: project.rootPath, label: project.name });
  };

  // Spawn an *additional* shell for the project (Ctrl+Shift+T), even if one is
  // already open — handy when a long-running command ties one up. Later shells get
  // a numbered label so their tabs stay distinguishable from the first.
  const newShellForProject = (project: Project) => {
    setActiveProject(project.id);
    const n = getOpenShells().filter((s) => s.projectId === project.id).length;
    const label = n === 0 ? project.name : `${project.name} ${n + 1}`;
    newShell({ projectId: project.id, cwd: project.rootPath, label });
  };

  // Open (or focus) the Editor for the project, its file tree scoped to the
  // project root; switches the active workspace to that project.
  const openEditorForProject = (project: Project) => {
    setActiveProject(project.id);
    openEditor({ projectId: project.id, rootPath: project.rootPath, label: project.name });
  };

  // Open (or focus) the project's MCP Server Manager (step 3.7) — view/edit MCP
  // servers across user/project/local scopes; switches the active workspace to it.
  const openMcpForProject = (project: Project) => {
    setActiveProject(project.id);
    openMcp({ projectId: project.id, repoRoot: project.rootPath, title: project.name });
  };

  // Open (or focus) the project's Skill Manager (step 3.7b) — view/create/edit/
  // remove Agent Skills across user/project (and read-only plugin) scopes; switches
  // the active workspace to it.
  const openSkillsForProject = (project: Project) => {
    setActiveProject(project.id);
    openSkills({ projectId: project.id, repoRoot: project.rootPath, title: project.name });
  };

  // Open (or focus) the project's Git panel (step 3.11) — the repo-level lens:
  // history, branches, working tree, stash, remotes; switches the active workspace
  // to it so the panel docks alongside the project's consoles.
  const openGitForProject = (project: Project) => {
    setActiveProject(project.id);
    openGit({ projectId: project.id, repoRoot: project.rootPath, title: project.name });
  };

  // Open (or focus) the project's notes (step N1). Notes live on this machine, so
  // a remote project has them too.
  const openNotesForProject = (project: Project) => {
    setActiveProject(project.id);
    openNotes({ projectId: project.id, title: project.name });
  };

  // Open the project's CLAUDE.md in its editor (step 3.6) — creating an empty one
  // if the project has none yet — with markdown preview on. Reuses the editor +
  // preview (steps 1.8/1.9) via a one-shot pending-open; the editor docks into the
  // project's workspace like any other editor tab.
  const openClaudeMdForProject = async (project: Project) => {
    setActiveProject(project.id);
    try {
      const path = await ensureClaudeMd(project.rootPath);
      openProjectFile(
        { projectId: project.id, rootPath: project.rootPath, label: project.name },
        { path, preview: true },
      );
    } catch {
      // Couldn't create/resolve CLAUDE.md (e.g. permissions) — still open the
      // editor so the user lands somewhere useful rather than nothing happening.
      openEditor({ projectId: project.id, rootPath: project.rootPath, label: project.name });
    }
  };

  // Accordion: when the active project changes, expand it and collapse the rest,
  // so the rail focuses on the workspace you're in. Manual caret toggles still
  // work afterward (this only fires on an active-project *change*, not on every
  // registry reload — note edits etc. mustn't re-collapse what you opened).
  const prevActiveRef = useRef<string | null>(null);
  useEffect(() => {
    if (!activeProjectId || activeProjectId === prevActiveRef.current) return;
    prevActiveRef.current = activeProjectId;
    setCollapsed((prev) => {
      const next = new Set(prev);
      for (const p of projects) {
        const key = `proj:${p.id}`;
        if (p.id === activeProjectId) next.delete(key);
        else next.add(key);
      }
      return next;
    });
  }, [activeProjectId, projects]);

  // Bucket projects under their group; ungrouped projects sort last.
  const sections = useMemo<GroupSection[]>(() => {
    const byGroup = new Map<string, Project[]>();
    const ungrouped: Project[] = [];
    for (const p of projects) {
      if (p.groupId) {
        const arr = byGroup.get(p.groupId) ?? [];
        arr.push(p);
        byGroup.set(p.groupId, arr);
      } else {
        ungrouped.push(p);
      }
    }
    const out: GroupSection[] = groups.map((g) => ({
      group: g,
      projects: byGroup.get(g.id) ?? [],
    }));
    if (ungrouped.length > 0) out.push({ group: null, projects: ungrouped });
    return out;
  }, [groups, projects]);

  // Instances keyed by project, preserving the backend ordering.
  const instancesByProject = useMemo<Map<string, Instance[]>>(() => {
    const map = new Map<string, Instance[]>();
    for (const i of instances) {
      const arr = map.get(i.projectId) ?? [];
      arr.push(i);
      map.set(i.projectId, arr);
    }
    return map;
  }, [instances]);

  // Instances whose (toggle-off) working dir is shared with another — they get a
  // non-blocking "shared working dir" warning + one-click isolate (step 2.6).
  // Remote instances are excluded: they're isolated by their own tmux session, and
  // they all carry the same remote dir, which would otherwise flag them all (3.12).
  // So are Duck's workers (D1): they share its workspace by design, each writing
  // only in its own task folder.
  const duckTasks = useDuckTasks();
  const sharedInstanceIds = useMemo(() => {
    const remoteProjectIds = new Set(
      projects.filter((p) => p.remoteSshDest != null).map((p) => p.id),
    );
    return sharedWorkingDirInstances(
      instances.filter((i) => !remoteProjectIds.has(i.projectId) && !duckTasks.has(i.id)),
    );
  }, [instances, projects, duckTasks]);

  // When the filter is active, only show instances that currently need you.
  // Projects with no matching instances are hidden from the section list.
  const filteredInstancesByProject = useMemo(() => {
    if (!needsYouOnly) return instancesByProject;
    const result = new Map<string, Instance[]>();
    for (const [projId, insts] of instancesByProject) {
      const filtered = insts.filter(
        (i) =>
          mergeStatus(consoleStatusById.get(i.id) ?? null, liveStatuses.get(i.id) ?? null, i.status)
            .needsYou,
      );
      if (filtered.length > 0) result.set(projId, filtered);
    }
    return result;
  }, [needsYouOnly, instancesByProject, consoleStatusById, liveStatuses]);

  // "Needs you" now comes from the merged live status (hook-driven), not the
  // persisted placeholder — so the header count and badges track real sessions.
  const needsCount = useMemo(
    () =>
      instances.filter(
        (i) =>
          mergeStatus(consoleStatusById.get(i.id) ?? null, liveStatuses.get(i.id) ?? null, i.status)
            .needsYou,
      ).length,
    [instances, consoleStatusById, liveStatuses],
  );

  // Keep the tray badge tooltip in sync with the needs-you count, the runs' open
  // decisions included (AM4.1).
  const decisionsOpen = openDecisionCount(useAutoState());
  useEffect(() => {
    void updateTrayBadge(needsCount + decisionsOpen).catch(() => {});
  }, [needsCount, decisionsOpen]);

  // Auto-clear the filter when no agents need you anymore.
  useEffect(() => {
    if (needsCount === 0) setNeedsYouOnly(false);
  }, [needsCount]);

  const toggle = (key: string) =>
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });

  const isEmpty = loaded && projects.length === 0;

  return (
    <>
      <Panel
        title="instances"
        style={{ width: 322, flex: "0 0 322px" }}
        bodyStyle={{ padding: "14px 0 0" }}
        right={
          onCollapse && (
            <button
              onClick={onCollapse}
              aria-label="collapse instance rail"
              title="collapse instance rail"
              style={{
                background: "transparent",
                border: "none",
                cursor: "pointer",
                padding: 0,
                lineHeight: 1,
                font: "11px var(--wb-mono)",
                color: "var(--wb-textDim2)",
              }}
            >
              ◂
            </button>
          )
        }
      >
        {error && (
          <div
            style={{
              margin: "0 12px 8px",
              padding: "6px 10px",
              border: "1px solid var(--wb-needs)",
              color: "var(--wb-needs)",
              font: "11px var(--wb-mono)",
            }}
          >
            {GLYPH.warn} {error}
          </div>
        )}

        {needsCount > 0 && (
          <div
            style={{
              margin: "0 12px 10px",
              padding: "7px 11px",
              display: "flex",
              alignItems: "center",
              gap: 8,
              background: "var(--wb-accentSoft)",
              border: "1px solid var(--wb-needs)",
            }}
          >
            <span style={{ color: "var(--wb-needs)", fontSize: 12 }}>●</span>
            <span style={{ color: "var(--wb-text)", fontSize: 12, fontWeight: 600 }}>
              {needsCount} {needsCount === 1 ? "agent needs" : "agents need"} you
            </span>
            <button
              onClick={() => setNeedsYouOnly((v) => !v)}
              title={needsYouOnly ? "show all instances" : "show only agents that need you"}
              style={{
                marginLeft: "auto",
                background: "transparent",
                border: "none",
                cursor: "pointer",
                font: "10.5px var(--wb-mono)",
                color: needsYouOnly ? "var(--wb-needs)" : "var(--wb-textDim2)",
                padding: 0,
              }}
            >
              {needsYouOnly ? "all ◂" : "filter ▸"}
            </button>
          </div>
        )}

        <div
          ref={railRef}
          data-wb-rail
          onKeyDown={onRailKeyDown}
          style={{ overflow: "auto", flex: 1 }}
        >
          {!loaded && <Hint>loading…</Hint>}
          {isEmpty && (
            <div style={{ padding: "10px 16px", color: "var(--wb-textDim2)", fontSize: 12 }}>
              No projects yet. Add a folder to get started.
            </div>
          )}

          {sections.map((sec) => {
            const key = `group:${sec.group?.id ?? "__ungrouped__"}`;
            const label = sec.group?.name ?? "ungrouped";
            const isCollapsed = collapsed.has(key);
            return (
              <div key={key} style={{ marginBottom: 4 }}>
                <button onClick={() => toggle(key)} style={groupHeaderStyle}>
                  <span style={{ color: "var(--wb-textFaint)" }}>{isCollapsed ? "▸" : "▾"}</span>
                  <span style={{ color: sec.group ? "var(--wb-accent)" : "var(--wb-textDim2)" }}>
                    {label}
                  </span>
                  <span style={{ marginLeft: "auto", color: "var(--wb-textFaint)", letterSpacing: 0 }}>
                    {sec.projects.length}
                  </span>
                </button>
                {!isCollapsed &&
                  sec.projects
                    .filter(
                      (p) =>
                        !needsYouOnly ||
                        filteredInstancesByProject.has(p.id) ||
                        (fleetRail.merged.get(p.id) ?? []).some((m) => m.instances.some((i) => remoteStatus(i).needsYou)),
                    )
                    .map((p) => (
                    <ProjectNode
                      key={p.id}
                      project={p}
                      instances={filteredInstancesByProject.get(p.id) ?? []}
                      collapsed={collapsed.has(`proj:${p.id}`)}
                      onToggle={() => toggle(`proj:${p.id}`)}
                      active={activeProjectId === p.id}
                      onSelectProject={() => setActiveProject(p.id)}
                      consoleStatusById={consoleStatusById}
                      liveStatuses={liveStatuses}
                      sharedInstanceIds={sharedInstanceIds}
                      onActivate={activate}
                      onReview={reviewInstance}
                      onOpenShell={() => openShellForProject(p)}
                      onOpenEditor={() => openEditorForProject(p)}
                      onOpenClaudeMd={() => void openClaudeMdForProject(p)}
                      onOpenMcp={() => openMcpForProject(p)}
                      onOpenSkills={() => openSkillsForProject(p)}
                      onOpenScratchpad={() =>
                        void openScratchpad(p.rootPath).catch((err) => flash(String(err)))
                      }
                      onOpenGit={() => openGitForProject(p)}
                      onOpenNotes={() => openNotesForProject(p)}
                      onSyncRemote={() => setRemoteSyncTarget(p)}
                      onEdit={() => setEditProjectTarget(p)}
                      onRemove={() => setRemoveProjectTarget(p)}
                      onNewInstance={() => void spawnInstance(p)}
                      onNewInWorktree={() => setWorktreePick({ project: p, instance: null })}
                      onToggleWorktree={setWorktreeTarget}
                      onKill={setKillTarget}
                      others={fleetRail.merged.get(p.id) ?? []}
                      needsYouOnly={needsYouOnly}
                      whyOffline={whyOffline}
                      remoteTargets={targetsFor(fleetRail, p.id)}
                      onNewRemote={() => newSessionElsewhere(fleetRail, p.id, p.name)}
                    />
                  ))}
              </div>
            );
          })}

          {fleetRail.sections.length > 0 && (
            <FleetSection sections={fleetRail.sections} needsYouOnly={needsYouOnly} whyOffline={whyOffline} />
          )}
        </div>

        <button onClick={() => setAddingProject(true)} style={footerActionStyle}>
          <span style={{ color: "var(--wb-accent)" }}>+</span> add project
          <span style={{ marginLeft: "auto", color: "var(--wb-textFaint)" }}>p</span>
        </button>
      </Panel>

      {addingProject && <ProjectDialog groups={groups} onClose={() => setAddingProject(false)} />}
      {editProjectTarget && (
        <ProjectDialog
          project={editProjectTarget}
          groups={groups}
          onClose={() => setEditProjectTarget(null)}
        />
      )}
      {removeProjectTarget && (
        <RemoveProjectConfirm
          project={removeProjectTarget}
          instances={instancesByProject.get(removeProjectTarget.id) ?? []}
          onClose={() => setRemoveProjectTarget(null)}
        />
      )}
      {killTarget && (
        <KillConfirm
          instance={killTarget}
          project={projects.find((p) => p.id === killTarget.projectId) ?? null}
          onClose={() => setKillTarget(null)}
        />
      )}
      {remoteSyncTarget && (
        <RemoteSyncDialog
          project={remoteSyncTarget}
          instances={instancesByProject.get(remoteSyncTarget.id) ?? []}
          onClose={() => setRemoteSyncTarget(null)}
        />
      )}
      {worktreeTarget &&
        (worktreeTarget.worktreeOn ? (
          <WorktreeTeardown
            instance={worktreeTarget}
            project={projects.find((p) => p.id === worktreeTarget.projectId) ?? null}
            onClose={() => setWorktreeTarget(null)}
          />
        ) : (
          <WorktreeProvision
            instance={worktreeTarget}
            project={projects.find((p) => p.id === worktreeTarget.projectId) ?? null}
            onClose={() => setWorktreeTarget(null)}
            onPickExisting={(project) => {
              setWorktreeTarget(null);
              setWorktreePick({ project, instance: worktreeTarget });
            }}
          />
        ))}
      <RemotePicker />
      <RemoteSessionDialogs />
      {worktreePick && (
        <WorktreePicker
          project={worktreePick.project}
          instance={worktreePick.instance}
          onClose={() => setWorktreePick(null)}
        />
      )}
    </>
  );
}

// --- project subtree --------------------------------------------------------

interface ProjectNodeProps {
  project: Project;
  instances: Instance[];
  collapsed: boolean;
  onToggle: () => void;
  /** True when this is the active project (its workspace is on screen). */
  active: boolean;
  /** Make this the active project (swaps the dock to its workspace). */
  onSelectProject: () => void;
  consoleStatusById: Map<string, ConsoleStatus>;
  liveStatuses: ReadonlyMap<string, LiveStatus>;
  /** Instances flagged as sharing a working dir (step 2.6). */
  sharedInstanceIds: ReadonlySet<string>;
  onActivate: (instance: Instance) => void;
  /** Open (or focus) an instance's Diff/Review panel (step 2.7). */
  onReview: (instance: Instance) => void;
  /** Open (or focus) this project's shell. */
  onOpenShell: () => void;
  /** Open (or focus) this project's editor. */
  onOpenEditor: () => void;
  /** Open this project's CLAUDE.md in the editor (create if missing), step 3.6. */
  onOpenClaudeMd: () => void;
  /** Open this project's MCP Server Manager (step 3.7). */
  onOpenMcp: () => void;
  /** Open this project's Skill Manager (step 3.7b). */
  onOpenSkills: () => void;
  /** Open the project's Claude Code scratchpad folder in the file manager. */
  onOpenScratchpad: () => void;
  /** Open this project's Git panel (step 3.11). */
  onOpenGit: () => void;
  /** Open this project's notes (step N1). */
  onOpenNotes: () => void;
  /** Reconcile / adopt this remote project's tmux sessions (step 3.12). */
  onSyncRemote: () => void;
  onEdit: () => void;
  onRemove: () => void;
  onNewInstance: () => void;
  /** A new instance in a worktree the project already has. */
  onNewInWorktree: () => void;
  onToggleWorktree: (instance: Instance) => void;
  onKill: (instance: Instance) => void;
  /** The other machines with this project, and their sessions in it (F9.2). */
  others: MachineSessions[];
  needsYouOnly: boolean;
  /** Why a machine's view is down (`offline`, …). */
  whyOffline: (machine: string) => string;
  /** The machines a session of this project could start on. */
  remoteTargets: { machine: string; name: string; online: boolean }[];
  onNewRemote: () => void;
}

function ProjectNode({
  project,
  instances,
  collapsed,
  onToggle,
  active,
  onSelectProject,
  consoleStatusById,
  liveStatuses,
  sharedInstanceIds,
  onActivate,
  onReview,
  onOpenShell,
  onOpenEditor,
  onOpenClaudeMd,
  onOpenMcp,
  onOpenSkills,
  onOpenScratchpad,
  onOpenGit,
  onOpenNotes,
  onSyncRemote,
  onEdit,
  onRemove,
  onNewInstance,
  onNewInWorktree,
  onToggleWorktree,
  onKill,
  others,
  needsYouOnly,
  whyOffline,
  remoteTargets,
  onNewRemote,
}: ProjectNodeProps) {
  const [hover, setHover] = useState(false);
  // The "⋯" overflow menu (edit CLAUDE.md / MCP servers / edit project). Kept open
  // independent of hover so the action row doesn't vanish out from under the menu.
  const [menuOpen, setMenuOpen] = useState(false);

  // A remote project (step 3.12) hides its local-only affordances: shell, editor,
  // Git panel, CLAUDE.md/MCP/skills (no transcript/git/hooks cross the SSH boundary).
  const isRemote = project.remoteSshDest != null;
  // Consoles that could be minimized: live, in the dock (not torn off, not
  // minimized already). Their row offers the minimize action.
  const { open: openConsoles } = useConsoles();
  const minimizableIds = useMemo(
    () => new Set(openConsoles.filter((c) => c.status !== "dormant" && !c.minimized && !c.tornOff).map((c) => c.instanceId)),
    [openConsoles],
  );

  // Live tile summary: how many instances, how many have a running console, and
  // how many need you (the latter from the merged hook-fed status, step 2.2).
  const running = instances.filter((i) => {
    const s = consoleStatusById.get(i.id);
    return s === "running" || s === "spawning";
  }).length;
  const needsYou = instances.filter(
    (i) =>
      mergeStatus(consoleStatusById.get(i.id) ?? null, liveStatuses.get(i.id) ?? null, i.status)
        .needsYou,
  ).length;
  const done = instances.filter(
    (i) =>
      mergeStatus(consoleStatusById.get(i.id) ?? null, liveStatuses.get(i.id) ?? null, i.status)
        .done,
  ).length;
  // The other machines' sessions count too (F9.2): the tile covers the project.
  const remoteInstances = others.flatMap((m) => m.instances);
  const totalCount = instances.length + remoteInstances.length;
  const runningAll = running + remoteInstances.filter((i) => i.live).length;
  const needsAll = needsYou + remoteInstances.filter((i) => remoteStatus(i).needsYou).length;
  const doneAll = done + remoteInstances.filter((i) => remoteStatus(i).done).length;
  const onlineTargets = remoteTargets.filter((t) => t.online);

  // A live autonomous run's workers go under the project's own sessions (AM2.1).
  const auto = useAutoState();
  const runWorkers = useMemo(() => runWorkersOf(auto, project.id), [auto, project.id]);
  const awayWorkers = useMemo(() => awayWorkersOf(auto, project.id), [auto, project.id]);
  const ownInstances = instances.filter((i) => !runWorkers.has(i.id));
  const workerInstances = instances.filter((i) => runWorkers.has(i.id));
  const card = (i: Instance) => (
    <InstanceCard
      key={i.id}
      instance={i}
      consoleStatus={consoleStatusById.get(i.id) ?? null}
      live={liveStatuses.get(i.id) ?? null}
      shared={sharedInstanceIds.has(i.id)}
      isRemote={isRemote}
      remoteDest={project.remoteSshDest}
      projectModel={project.defaultModel}
      projectPermissionMode={project.defaultPermissionMode}
      onActivate={() => onActivate(i)}
      onToggleWorktree={() => onToggleWorktree(i)}
      onReview={() => onReview(i)}
      onKill={() => onKill(i)}
      onMinimize={minimizableIds.has(i.id) ? () => minimizeConsole(i.id) : null}
    />
  );

  // Rail single-keys for a focused project tile: Enter opens (selects + expands),
  // Left/Right collapse/expand. Everything else (j/k nav, n, p, Esc) bubbles to
  // the rail container.
  const onTileKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.target !== e.currentTarget) return;
    const m = matchCommand(e.nativeEvent, "rail");
    if (!m) return;
    switch (m.command) {
      case "railOpen":
        onSelectProject();
        if (collapsed) onToggle();
        break;
      case "railCollapse":
        if (collapsed) return; // nothing to collapse — let it bubble (no-op)
        onToggle();
        break;
      case "railExpand":
        if (!collapsed) return;
        onToggle();
        break;
      default:
        return; // not a tile concern
    }
    e.preventDefault();
    e.stopPropagation();
  };

  return (
    <div>
      {/* The project tile — clicking it makes this the active workspace. */}
      <div
        tabIndex={0}
        data-wb-rail-row
        data-wb-project-id={project.id}
        onKeyDown={onTileKeyDown}
        onClick={onSelectProject}
        onMouseEnter={() => setHover(true)}
        onMouseLeave={() => setHover(false)}
        style={{
          position: "relative",
          // ~15% taller than before (was 12/13 top/bottom) so the name + branch
          // each get their own full-width line, with the action row tucked into
          // the top-right corner instead of stealing space from the name.
          padding: "15px 15px 16px 15px",
          margin: "5px 8px",
          borderRadius: 4,
          border: `1px solid ${active ? "var(--wb-borderActive)" : "var(--wb-border)"}`,
          borderLeft: `3px solid ${active ? "var(--wb-selBar)" : "var(--wb-border)"}`,
          background: active ? "var(--wb-sel)" : hover ? "var(--wb-sel)" : "transparent",
          cursor: "pointer",
        }}
        title={`${project.rootPath}\n(click to open this project's workspace)`}
      >
        {/* Action row — pinned to the top-right corner so the name below can use the
            full tile width. Carries the tile's (hovered/active) background so it
            stays legible when it overlaps the tail of a long name. */}
        <span
          style={{
            position: "absolute",
            top: 7,
            right: 9,
            display: "flex",
            alignItems: "center",
            gap: 8,
            zIndex: 1,
            padding: "3px 3px 3px 10px",
            borderRadius: 4,
            background: "var(--wb-sel)",
            visibility: hover || menuOpen ? "visible" : "hidden",
          }}
        >
            <ProjectAction label="new instance" onClick={onNewInstance} fontSize={15.75}>
              +
            </ProjectAction>
            {onlineTargets.length > 0 && (
              <ProjectAction
                label={`new instance on ${onlineTargets.length === 1 ? onlineTargets[0].name : "another machine"} (Ctrl+Alt+Shift+N)`}
                onClick={onNewRemote}
                fontSize={13}
              >
                {GLYPH.remote}+
              </ProjectAction>
            )}
            {isRemote ? (
              // Remote: the host-aware actions. A Project Shell runs over SSH on the
              // host (step 3.12). "Sync" reconciles tmux sessions (and offers adopting
              // foreign ones). Editor/Git stay local-only. The rest is edit/remove.
              <>
                <ProjectAction label="open project shell (SSH)" onClick={onOpenShell} fontSize={15.75}>
                  {GLYPH.prompt}
                </ProjectAction>
                <ProjectAction label="sync remote sessions" onClick={onSyncRemote} fontSize={14}>
                  {GLYPH.remote}
                </ProjectAction>
                <ProjectMoreMenu
                  open={menuOpen}
                  setOpen={setMenuOpen}
                  items={[
                    { label: "notes", onClick: onOpenNotes },
                    { label: "edit project", onClick: onEdit },
                  ]}
                />
              </>
            ) : (
              <>
                <ProjectAction label="open project shell" onClick={onOpenShell} fontSize={15.75}>
                  {GLYPH.prompt}
                </ProjectAction>
                <ProjectAction label="open editor" onClick={onOpenEditor} fontSize={12.6}>
                  ✎
                </ProjectAction>
                <ProjectAction label="open Git panel" onClick={onOpenGit} fontSize={12.6}>
                  ⎇
                </ProjectAction>
                <ProjectMoreMenu
                  open={menuOpen}
                  setOpen={setMenuOpen}
                  items={[
                    { label: "new instance in a worktree…", onClick: onNewInWorktree },
                    {
                      label: "autonomous mode",
                      onClick: () => {
                        onSelectProject();
                        enterAutoMode(project.id);
                      },
                    },
                    { label: "notes", onClick: onOpenNotes },
                    { label: "edit CLAUDE.md", onClick: onOpenClaudeMd },
                    { label: "manage MCP servers", onClick: onOpenMcp },
                    { label: "manage skills", onClick: onOpenSkills },
                    { label: "open scratchpad folder", onClick: onOpenScratchpad },
                    { label: "edit project", onClick: onEdit },
                  ]}
                />
              </>
            )}
            <ProjectAction label="remove project" onClick={onRemove} danger>
              {GLYPH.fail}
            </ProjectAction>
          </span>

        {/* Row 1 — caret · name (full tile width; auto-shrinks to show as much of a
            long name as possible). */}
        <div style={{ display: "flex", alignItems: "center", gap: 7 }}>
          <button
            onClick={(e) => {
              e.stopPropagation();
              onToggle();
            }}
            aria-label={collapsed ? "expand project" : "collapse project"}
            style={caretButtonStyle}
          >
            <span style={{ color: "var(--wb-textFaint)", font: "15px var(--wb-mono)" }}>
              {collapsed ? "▸" : "▾"}
            </span>
          </button>
          <FitText
            title={project.name}
            style={{ color: active ? "var(--wb-accent)" : "var(--wb-text)", fontWeight: 600 }}
          >
            {project.name}
          </FitText>
          <RailBadge projectId={project.id} />
        </div>

        {/* Row 2 — branch / remote, on its own full-width line. */}
        {isRemote ? (
          <div
            style={{ marginLeft: 21, marginTop: 3, font: "10px var(--wb-mono)", color: "var(--wb-accent)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}
            title={`remote project — ssh:${project.remoteSshDest}`}
          >
            {GLYPH.remote} ssh:{project.remoteSshDest}
          </div>
        ) : (
          project.defaultBranch && (
            <div
              style={{ marginLeft: 21, marginTop: 3, font: "10px var(--wb-mono)", color: "var(--wb-textFaint)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}
            >
              ⌥ {project.defaultBranch}
            </div>
          )
        )}

        {/* Row 3 — instance summary */}
        <div
          style={{
            display: "flex",
            alignItems: "center",
            gap: 8,
            marginLeft: 21,
            marginTop: 3,
            font: "10.5px var(--wb-mono)",
            color: "var(--wb-textFaint)",
          }}
        >
          {totalCount === 0 ? (
            <span>no instances</span>
          ) : (
            <>
              <span>
                {totalCount} instance{totalCount === 1 ? "" : "s"}
              </span>
              {runningAll > 0 && <span style={{ color: "var(--wb-accent)" }}>{runningAll} running</span>}
              {doneAll > 0 && (
                <span style={{ color: "var(--wb-done)" }}>● {doneAll} done</span>
              )}
              {needsAll > 0 && (
                <span style={{ color: "var(--wb-needs)" }}>● {needsAll} need you</span>
              )}
            </>
          )}
          <ProjectReminders projectId={project.id} />
        </div>
      </div>

      {!collapsed && (
        <div style={{ paddingLeft: 8 }}>
          {ownInstances.map(card)}
          {(workerInstances.length > 0 || awayWorkers.length > 0) && (
            <>
              <RunWorkersDivider
                count={workerInstances.length}
                blocked={workerInstances.filter((i) => runWorkers.get(i.id)?.state === "blocked").length}
                away={awayWorkers}
              />
              {workerInstances.map(card)}
            </>
          )}
          {others.map((m) => {
            const why = whyOffline(m.machine);
            const online = remoteTargets.find((t) => t.machine === m.machine)?.online ?? false;
            const shown = needsYouOnly ? m.instances.filter((i) => remoteStatus(i).needsYou) : m.instances;
            if (online && shown.length === 0) return null;
            return (
              <div key={m.machine}>
                <MachineDivider name={m.machineName} offline={online ? null : why} />
                {shown.map((i) => (
                  <RemoteInstanceCard key={i.id} inst={i} machine={m.machine} machineName={m.machineName} localProject={project.id} />
                ))}
              </div>
            );
          })}
          <div style={{ display: "flex", alignItems: "center" }}>
            <button onClick={onNewInstance} style={{ ...newInstanceRowStyle, flex: 1 }}>
              <span style={{ color: "var(--wb-accent)" }}>+</span> new instance
            </button>
            {!isRemote && (
              <button
                onClick={onNewInWorktree}
                style={{
                  ...newInstanceRowStyle,
                  width: "auto",
                  flexShrink: 0,
                  whiteSpace: "nowrap",
                  padding: "4px 11px 8px 6px",
                  color: "var(--wb-textFaint)",
                }}
                title="new instance in a worktree the project already has"
              >
                {GLYPH.worktree} in worktree…
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

/** A single-line label that shrinks its font size to fit the available width.
 *  When even the smallest size overflows it clips (no ellipsis) — clipping shows
 *  a few more characters than an ellipsis would. Used for the project name so a
 *  long name reveals as much of itself as the tile allows. */
function FitText({
  children,
  max = 15,
  min = 10.5,
  style,
  title,
}: {
  children: string;
  max?: number;
  min?: number;
  style?: CSSProperties;
  title?: string;
}) {
  const ref = useRef<HTMLSpanElement>(null);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const fit = () => {
      let size = max;
      el.style.fontSize = `${size}px`;
      while (size > min && el.scrollWidth > el.clientWidth + 0.5) {
        size = Math.max(min, size - 0.5);
        el.style.fontSize = `${size}px`;
      }
    };
    fit();
    // Re-fit when the rail (and thus the available width) is resized. We observe
    // the parent because the element's own flex width tracks it.
    const parent = el.parentElement;
    if (!parent) return;
    const ro = new ResizeObserver(fit);
    ro.observe(parent);
    return () => ro.disconnect();
  }, [children, max, min]);

  return (
    <span
      ref={ref}
      title={title}
      style={{
        flex: 1,
        minWidth: 0,
        display: "block",
        whiteSpace: "nowrap",
        overflow: "hidden",
        fontFamily: "var(--wb-mono)",
        fontSize: max,
        ...style,
      }}
    >
      {children}
    </span>
  );
}

function ProjectAction({
  children,
  onClick,
  danger,
  label,
  fontSize = 10.5,
}: {
  children: React.ReactNode;
  onClick: () => void;
  danger?: boolean;
  label: string;
  fontSize?: number;
}) {
  return (
    <button
      onClick={(e) => {
        e.stopPropagation();
        onClick();
      }}
      aria-label={label}
      title={label}
      style={{
        background: "transparent",
        border: "none",
        cursor: "pointer",
        padding: 0,
        lineHeight: 1,
        font: `${fontSize}px var(--wb-mono)`,
        color: danger ? "var(--wb-needs)" : "var(--wb-accent)",
      }}
    >
      {children}
    </button>
  );
}

interface MenuItem {
  label: string;
  onClick: () => void;
  danger?: boolean;
}

/** The project pill's "⋯" overflow menu — the less-frequent project actions, with
 *  readable text labels rather than cramped glyphs. Closes on outside click, Escape,
 *  or after an item runs. */
function ProjectMoreMenu({
  open,
  setOpen,
  items,
}: {
  open: boolean;
  setOpen: (v: boolean) => void;
  items: MenuItem[];
}) {
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [open, setOpen]);

  return (
    <div ref={ref} style={{ position: "relative", display: "flex", alignItems: "center" }}>
      <ProjectAction label="more actions" onClick={() => setOpen(!open)} fontSize={15.75}>
        ⋯
      </ProjectAction>
      {open && (
        <div
          onClick={(e) => e.stopPropagation()}
          style={{
            position: "absolute",
            top: "100%",
            right: 0,
            marginTop: 5,
            minWidth: 172,
            background: "var(--wb-panel)",
            border: "1px solid var(--wb-border)",
            boxShadow: "0 5px 16px rgba(0,0,0,0.45)",
            zIndex: 50,
            padding: "3px 0",
            display: "flex",
            flexDirection: "column",
          }}
        >
          {items.map((it) => (
            <button
              key={it.label}
              onClick={(e) => {
                e.stopPropagation();
                setOpen(false);
                it.onClick();
              }}
              onMouseEnter={(e) => (e.currentTarget.style.background = "var(--wb-sel)")}
              onMouseLeave={(e) => (e.currentTarget.style.background = "transparent")}
              style={{
                textAlign: "left",
                background: "transparent",
                border: "none",
                cursor: "pointer",
                padding: "6px 13px",
                font: "11.5px var(--wb-mono)",
                color: it.danger ? "var(--wb-needs)" : "var(--wb-textDim2)",
                whiteSpace: "nowrap",
              }}
            >
              {it.label}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

// --- confirmations ----------------------------------------------------------

function RemoveProjectConfirm({
  project,
  instances,
  onClose,
}: {
  project: Project;
  instances: Instance[];
  onClose: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [killing, setKilling] = useState(false);
  const instanceIds = instances.map((i) => i.id);
  const instanceCount = instanceIds.length;
  const remoteDest = project.remoteSshDest ?? null;
  const remoteSessions = remoteDest
    ? instances.map((i) => i.remoteTmuxSession).filter((s): s is string => !!s)
    : [];

  // Tear down this project's live consoles + shells (kill their PTYs) and drop its
  // no-PTY panels, so removing a project never leaves orphaned background agents —
  // their panels may not even be on screen (another project's workspace is). For a
  // remote project this only *detaches* the tmux sessions; killing them is a
  // separate interactive ssh (below).
  const teardownPanels = () => {
    for (const id of instanceIds) {
      closeConsole(id);
      release(id);
    }
    for (const s of getOpenShells().filter((s) => s.projectId === project.id)) {
      closeShell(s.shellId);
      release(s.shellId);
    }
    for (const e of getOpenEditors().filter((e) => e.projectId === project.id)) {
      closeEditor(e.editorId);
    }
    for (const d of getOpenDiffs().filter((d) => d.projectId === project.id)) {
      closeDiff(d.diffId);
    }
    for (const m of getOpenMcps().filter((m) => m.projectId === project.id)) {
      closeMcp(m.mcpId);
    }
    for (const s of getOpenSkills().filter((s) => s.projectId === project.id)) {
      closeSkills(s.skillId);
    }
    for (const g of getOpenGits().filter((g) => g.projectId === project.id)) {
      closeGit(g.gitId);
    }
    // The notes panel closes; the note files stay in the app data dir.
    for (const n of getOpenNotes().filter((n) => n.projectId === project.id)) {
      closeNotes(n.notesId);
    }
  };

  const finalizedRef = useRef(false);
  const finalize = async () => {
    if (finalizedRef.current) return;
    finalizedRef.current = true;
    await deleteProject(project.id);
    onClose();
  };

  const confirm = async () => {
    setBusy(true);
    try {
      teardownPanels();
      // Kill all the project's remote tmux sessions in one interactive ssh (one
      // password prompt), then finalize on its completion.
      if (remoteDest && remoteSessions.length > 0) {
        setKilling(true);
        return;
      }
      await finalize();
    } catch {
      setBusy(false);
    }
  };

  // Terminal phase: kill every remote session, then delete the project on exit.
  if (killing && remoteDest && remoteSessions.length > 0) {
    return (
      <Modal title="remove project" onClose={onClose} width={480}>
        <div style={{ fontSize: 12, color: "var(--wb-textDim2)", lineHeight: 1.5, marginBottom: 8 }}>
          Killing {remoteSessions.length} remote tmux session
          {remoteSessions.length === 1 ? "" : "s"} on{" "}
          <span style={{ fontFamily: "var(--wb-mono)" }}>{remoteDest}</span> — enter your password if
          prompted.
        </div>
        <RemoteCommandTerminal
          dest={remoteDest}
          command={tmuxKillCommand(remoteSessions)}
          onDone={() => void finalize()}
        />
        <div style={{ marginTop: 8, font: "10.5px var(--wb-mono)", color: "var(--wb-textFaint)" }}>
          This closes automatically once the sessions are killed. If it can't reach the host, remove
          the project anyway (sessions may stay running on the host).
        </div>
        <div style={{ display: "flex", justifyContent: "flex-end", gap: 8, marginTop: 12 }}>
          <button onClick={onClose} style={confirmButtonStyle}>
            cancel
          </button>
          <button
            onClick={() => void finalize()}
            style={{ ...confirmButtonStyle, borderColor: "var(--wb-needs)", color: "var(--wb-needs)" }}
          >
            remove anyway
          </button>
        </div>
      </Modal>
    );
  }

  return (
    <Modal title="remove project" onClose={onClose} width={400}>
      <div style={{ fontSize: 12.5, color: "var(--wb-text)", lineHeight: 1.5 }}>
        Remove <strong style={{ color: "var(--wb-accent)" }}>{project.name}</strong> from
        Workbench? This unregisters it here — the folder on disk is untouched.
        {instanceCount > 0 && (
          <div style={{ marginTop: 8, color: "var(--wb-working)" }}>
            {GLYPH.warn} {instanceCount} instance{instanceCount === 1 ? "" : "s"} will be removed
            with it.
          </div>
        )}
        {remoteSessions.length > 0 && (
          <div style={{ marginTop: 6, color: "var(--wb-working)" }}>
            {GLYPH.remote} {remoteSessions.length} remote tmux session
            {remoteSessions.length === 1 ? "" : "s"} will be killed (you'll be asked for your SSH
            password).
          </div>
        )}
      </div>
      <ConfirmButtons busy={busy} onCancel={onClose} onConfirm={() => void confirm()} label="remove" />
    </Modal>
  );
}

function KillConfirm({
  instance,
  project,
  onClose,
}: {
  instance: Instance;
  project: Project | null;
  onClose: () => void;
}) {
  const [busy, setBusy] = useState(false);
  // Once confirmed for a remote instance, we drop into a terminal phase to kill the
  // tmux session interactively (password auth) before the row is deleted.
  const [killing, setKilling] = useState(false);
  // For a remote instance, closing the console only *detaches* tmux — the session
  // keeps running on the host. Removing the instance must explicitly end it (3.12).
  const remoteDest = project?.remoteSshDest ?? null;
  const remoteSession = remoteDest != null ? instance.remoteTmuxSession : null;

  // Drop the row + close (after any remote kill has run, or when the user removes
  // anyway). Guarded so the auto-finalize on the kill terminal's `onDone` and a
  // manual "remove anyway" click can't both delete.
  const finalizedRef = useRef(false);
  const finalize = async () => {
    if (finalizedRef.current) return;
    finalizedRef.current = true;
    await deleteInstance(instance.id);
    await renumberInstances(instance.projectId);
    onClose();
  };

  const confirm = async () => {
    setBusy(true);
    try {
      // Stop the PTY (if a console is open) before deleting the row. `release`
      // kills it directly in case the console's panel isn't currently docked
      // (another project's workspace is on screen), where panel-removal teardown
      // wouldn't fire. For a remote instance this only detaches tmux.
      closeConsole(instance.id);
      release(instance.id);
      closeDiff(diffIdFor(instance.id)); // drop its review panel, if open
      // Kill the remote tmux session interactively, then finalize on its completion.
      if (remoteDest && remoteSession) {
        setKilling(true);
        return;
      }
      await finalize();
    } catch {
      setBusy(false);
    }
  };

  // Terminal phase: run `tmux kill-session` over an interactive ssh (password auth),
  // then delete the row once it exits.
  if (killing && remoteDest && remoteSession) {
    return (
      <Modal title="kill instance" onClose={onClose} width={480}>
        <div style={{ fontSize: 12, color: "var(--wb-textDim2)", lineHeight: 1.5, marginBottom: 8 }}>
          Killing remote session{" "}
          <span style={{ color: "var(--wb-accent)", fontFamily: "var(--wb-mono)" }}>
            {remoteSession}
          </span>{" "}
          on <span style={{ fontFamily: "var(--wb-mono)" }}>{remoteDest}</span> — enter your password
          if prompted.
        </div>
        <RemoteCommandTerminal
          dest={remoteDest}
          command={tmuxKillCommand([remoteSession])}
          onDone={() => void finalize()}
        />
        <div style={{ marginTop: 8, font: "10.5px var(--wb-mono)", color: "var(--wb-textFaint)" }}>
          This closes automatically once the session is killed. If it can't reach the host, remove
          the instance from Workbench anyway (the session may stay running on the host).
        </div>
        <div style={{ display: "flex", justifyContent: "flex-end", gap: 8, marginTop: 12 }}>
          <button onClick={onClose} style={confirmButtonStyle}>
            cancel
          </button>
          <button
            onClick={() => void finalize()}
            style={{ ...confirmButtonStyle, borderColor: "var(--wb-needs)", color: "var(--wb-needs)" }}
          >
            remove anyway
          </button>
        </div>
      </Modal>
    );
  }

  return (
    <Modal title="kill instance" onClose={onClose} width={400}>
      <div style={{ fontSize: 12.5, color: "var(--wb-text)", lineHeight: 1.5 }}>
        Kill <strong style={{ color: "var(--wb-accent)" }}>{instance.title}</strong>
        {project && (
          <>
            {" "}in <strong>{project.name}</strong>
          </>
        )}
        ? This stops its console and removes the instance from the rail.
        {/* Titles are per-project numbers ("1", "2", …), so name enough to tell
            which session this is before anything is killed. */}
        <div style={{ marginTop: 8, font: "11px var(--wb-mono)", color: "var(--wb-textDim2)" }}>
          {instance.taskNote && <div>{instance.taskNote}</div>}
          <div>{instance.workingDir}</div>
        </div>
        {remoteSession && (
          <div style={{ marginTop: 8, color: "var(--wb-working)" }}>
            {GLYPH.warn} Its remote tmux session{" "}
            <span style={{ color: "var(--wb-accent)", fontFamily: "var(--wb-mono)" }}>
              {remoteSession}
            </span>{" "}
            on <span style={{ fontFamily: "var(--wb-mono)" }}>{remoteDest}</span> will be killed
            (you'll be asked for your SSH password).
          </div>
        )}
      </div>
      <ConfirmButtons busy={busy} onCancel={onClose} onConfirm={() => void confirm()} label="kill" />
    </Modal>
  );
}

/** Remote command string that lists tmux sessions, fenced by sentinels so the
 *  listing can be parsed out of the noisy interactive stream (banner, password
 *  prompt). `bash -lc` puts tmux on PATH; `2>/dev/null` turns "no server running"
 *  into an empty listing. */
function tmuxListCommand(): string {
  return "bash -lc 'echo __WB_BEGIN__; tmux ls 2>/dev/null; echo __WB_END__'";
}

/** Remote command string that kills one or more tmux sessions in a single ssh
 *  (so the user authenticates once). Names are our `wb-*` / adopted names. */
function tmuxKillCommand(names: string[]): string {
  const inner = names.map((n) => `tmux kill-session -t "${n}"`).join("; ");
  return `bash -lc '${inner}'`;
}

/** Parse session names out of a captured `tmux ls` interactive run: strip ANSI,
 *  take the lines between the sentinels, and read each name (before the first `:`).
 *  Filters anything that isn't a plausible session name (the prompt, banners). */
function parseTmuxList(output: string): string[] {
  const clean = output
    // eslint-disable-next-line no-control-regex -- stripping terminal escapes is the point
    .replace(/\[[0-9;?]*[A-Za-z]/g, "")
    // eslint-disable-next-line no-control-regex
    .replace(/\][^]*/g, "");
  const lines = clean.split(/\r?\n/);
  const begin = lines.findIndex((l) => l.includes("__WB_BEGIN__"));
  const end = lines.findIndex((l) => l.includes("__WB_END__"));
  if (begin === -1 || end === -1 || end < begin) return [];
  return lines
    .slice(begin + 1, end)
    .map((l) => l.split(":")[0].trim())
    .filter((n) => n.length > 0 && !n.includes(" "));
}

/** Reconcile a remote project's tmux sessions (step 3.12, "discover & adopt"). Runs
 *  `tmux ls` in an interactive terminal (so password auth works — see
 *  [`RemoteCommandTerminal`]), then shows which of our instances are live/detached on
 *  the host and offers to **import** any *other* live sessions as new instances
 *  (Model-A "recognise what's already running on the server"). An imported instance
 *  stores the adopted name; opening it runs `tmux new-session -A -s <name>`, which
 *  attaches to the existing session. */
function RemoteSyncDialog({
  project,
  instances,
  onClose,
}: {
  project: Project;
  instances: Instance[];
  onClose: () => void;
}) {
  const dest = project.remoteSshDest ?? "";
  const [sessions, setSessions] = useState<string[] | null>(null);
  const [busy, setBusy] = useState(false);
  // Bumped to remount the terminal for a re-list (re-authenticates).
  const [runKey, setRunKey] = useState(0);

  // Map host session name → the instance that owns it (if any). `instances` updates
  // as the registry reloads after an import, so the lists recompute automatically.
  const ownedByName = new Map<string, Instance>();
  for (const i of instances) {
    if (i.remoteTmuxSession) ownedByName.set(i.remoteTmuxSession, i);
  }
  const liveSet = new Set(sessions ?? []);
  const foreign = (sessions ?? []).filter((s) => !ownedByName.has(s));

  const importSession = async (name: string) => {
    setBusy(true);
    try {
      await addInstance({ projectId: project.id, title: name, remoteTmuxSession: name });
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal title="remote sessions" onClose={onClose} width={480}>
      <div style={{ fontSize: 12.5, color: "var(--wb-text)", lineHeight: 1.5 }}>
        <div style={{ color: "var(--wb-textDim2)" }}>
          {GLYPH.remote} <span style={{ fontFamily: "var(--wb-mono)" }}>ssh:{dest}</span>
        </div>

        {sessions === null ? (
          <>
            <div style={{ marginTop: 8, color: "var(--wb-textFaint)", fontSize: 11 }}>
              Listing tmux sessions over SSH — enter your password if prompted.
            </div>
            <div style={{ marginTop: 8 }}>
              <RemoteCommandTerminal
                key={runKey}
                dest={dest}
                command={tmuxListCommand()}
                onDone={(out) => setSessions(parseTmuxList(out))}
              />
            </div>
          </>
        ) : (
          <>
            {/* Our instances and whether their session is live on the host. */}
            <div style={{ marginTop: 12, font: "600 10px var(--wb-mono)", letterSpacing: "0.1em", textTransform: "uppercase", color: "var(--wb-textDim2)" }}>
              this project's instances
            </div>
            {instances.length === 0 ? (
              <div style={{ marginTop: 4, color: "var(--wb-textFaint)", fontSize: 11.5 }}>
                none yet
              </div>
            ) : (
              instances.map((i) => (
                <div
                  key={i.id}
                  style={{ marginTop: 5, display: "flex", alignItems: "center", gap: 8, font: "11.5px var(--wb-mono)" }}
                >
                  <span style={{ color: "var(--wb-text)" }}>{i.title}</span>
                  <span style={{ color: "var(--wb-textFaint)" }}>{i.remoteTmuxSession}</span>
                  <span style={{ marginLeft: "auto", color: i.remoteTmuxSession && liveSet.has(i.remoteTmuxSession) ? "var(--wb-done)" : "var(--wb-textFaint)" }}>
                    {i.remoteTmuxSession && liveSet.has(i.remoteTmuxSession) ? "● live on host" : "○ no session"}
                  </span>
                </div>
              ))
            )}

            {/* Foreign sessions on the host — offer to adopt. */}
            <div style={{ marginTop: 14, font: "600 10px var(--wb-mono)", letterSpacing: "0.1em", textTransform: "uppercase", color: "var(--wb-textDim2)" }}>
              other sessions on the host
            </div>
            {foreign.length === 0 ? (
              <div style={{ marginTop: 4, color: "var(--wb-textFaint)", fontSize: 11.5 }}>
                none
              </div>
            ) : (
              foreign.map((name) => (
                <div
                  key={name}
                  style={{ marginTop: 5, display: "flex", alignItems: "center", gap: 8, font: "11.5px var(--wb-mono)" }}
                >
                  <span style={{ color: "var(--wb-text)" }}>{name}</span>
                  <button
                    onClick={() => void importSession(name)}
                    disabled={busy}
                    style={{ marginLeft: "auto", ...confirmButtonStyle, padding: "3px 9px", fontSize: 10.5, borderColor: "var(--wb-borderActive)" }}
                  >
                    import
                  </button>
                </div>
              ))
            )}
          </>
        )}
      </div>
      <div style={{ display: "flex", justifyContent: "flex-end", gap: 8, marginTop: 16 }}>
        {sessions !== null && (
          <button
            onClick={() => {
              setSessions(null);
              setRunKey((k) => k + 1);
            }}
            style={confirmButtonStyle}
          >
            re-list
          </button>
        )}
        <button onClick={onClose} style={{ ...confirmButtonStyle, borderColor: "var(--wb-borderActive)" }}>
          {GLYPH.ok} done
        </button>
      </div>
    </Modal>
  );
}

/** Confirm provisioning a worktree (toggle ON). Provisioning restarts the claude
 *  session in the new dir, so this is a deliberate confirm rather than an instant
 *  flag-flip (step 2.4). After provisioning, any post-create setup (step 2.5 — copy
 *  `.env*`, run the project's setup command) reports its result here before closing. */
function WorktreeProvision({
  instance,
  project,
  onClose,
  onPickExisting,
}: {
  instance: Instance;
  project: Project | null;
  onClose: () => void;
  /** Switch to picking a worktree the project already has instead. */
  onPickExisting: (project: Project) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [setup, setSetup] = useState<SetupResult | null>(null);
  // The branch to make it on: `agent/<N>` by default, editable. Typing the name of
  // a worktree the project already has opens the session there instead.
  const [name, setName] = useState(() => defaultWorktreeBranch(instance.title));
  const [worktrees, setWorktrees] = useState<WorktreeUse[]>([]);
  useEffect(() => {
    if (!project || project.remoteSshDest) return;
    let alive = true;
    void projectWorktrees(project)
      .then((l) => alive && setWorktrees(l))
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [project]);
  const existing = findWorktreeByName(worktrees, name);
  const existingLive = existing ? existing.live.filter((i) => i.id !== instance.id) : [];
  // Whether a live console would be restarted by this change (we relaunch claude
  // in the new working dir).
  const consoleLive = getOpenConsoles().some(
    (c) => c.instanceId === instance.id && c.status !== "dormant",
  );
  const willRunSetup =
    !!project && (project.worktreeCopyEnv || (project.worktreeSetupCommand ?? "").trim().length > 0);

  const confirm = async () => {
    if (!project) {
      setError("project not found");
      return;
    }
    if (!name.trim()) {
      setError("name the worktree's branch");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      if (existing) {
        // The dialog shows who's running there; going ahead is the user's say-so.
        await attachWorktree(instance, project, existing.path, { share: true });
        onClose();
        return;
      }
      const result = await provisionWorktree(instance, project, name);
      // If there was meaningful setup to show (a command ran), keep the dialog open
      // on its result screen; otherwise we're done.
      if (result.skipped || (!result.command && result.copiedEnv.length === 0)) {
        onClose();
      } else {
        setSetup(result);
        setBusy(false);
      }
    } catch (e) {
      setError(String(e instanceof Error ? e.message : e));
      setBusy(false);
    }
  };

  // Result screen: the worktree exists; show what the setup step did.
  if (setup) {
    return (
      <Modal title="worktree setup" onClose={onClose} width={520}>
        <div style={{ fontSize: 12.5, color: "var(--wb-text)", lineHeight: 1.5 }}>
          Worktree provisioned on{" "}
          <span style={{ color: "var(--wb-accent)", fontFamily: "var(--wb-mono)" }}>
            {instance.branch}
          </span>
          .
          {setup.copiedEnv.length > 0 && (
            <div style={{ marginTop: 6, color: "var(--wb-done)" }}>
              {GLYPH.ok} copied {setup.copiedEnv.join(", ")}
            </div>
          )}
          {setup.command && (
            <div style={{ marginTop: 8 }}>
              <div
                style={{
                  color: setup.failed ? "var(--wb-needs)" : "var(--wb-done)",
                  fontFamily: "var(--wb-mono)",
                  fontSize: 11.5,
                }}
              >
                {setup.failed ? GLYPH.fail : GLYPH.ok} {setup.command}
                {setup.exitCode !== null && ` (exit ${setup.exitCode})`}
              </div>
              {setup.output.trim() && (
                <pre
                  style={{
                    marginTop: 6,
                    maxHeight: 220,
                    overflow: "auto",
                    padding: "8px 10px",
                    background: "var(--wb-bg)",
                    border: "1px solid var(--wb-border)",
                    font: "10.5px/1.45 var(--wb-mono)",
                    color: "var(--wb-textDim2)",
                    whiteSpace: "pre-wrap",
                    wordBreak: "break-word",
                  }}
                >
                  {setup.output}
                </pre>
              )}
            </div>
          )}
        </div>
        <div style={{ display: "flex", justifyContent: "flex-end", gap: 8, marginTop: 16 }}>
          <button
            onClick={onClose}
            style={{ ...confirmButtonStyle, borderColor: "var(--wb-borderActive)" }}
          >
            {GLYPH.ok} done
          </button>
        </div>
      </Modal>
    );
  }

  return (
    <Modal title="isolate in a worktree" onClose={onClose} width={420}>
      <div style={{ fontSize: 12.5, color: "var(--wb-text)", lineHeight: 1.5 }}>
        Provision an isolated worktree for{" "}
        <strong style={{ color: "var(--wb-accent)" }}>{instance.title}</strong> on branch:
        <input
          autoFocus
          value={name}
          onChange={(e) => setName(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !busy) void confirm();
          }}
          spellCheck={false}
          style={{
            display: "block",
            width: "100%",
            boxSizing: "border-box",
            marginTop: 6,
            background: "var(--wb-bg)",
            color: "var(--wb-text)",
            border: "1px solid var(--wb-border)",
            padding: "6px 8px",
            fontFamily: "var(--wb-mono)",
            fontSize: 12.5,
          }}
        />
        {existing && (
          <div style={{ marginTop: 6, color: "var(--wb-textDim2)" }}>
            {GLYPH.worktree} That worktree exists — the session moves into{" "}
            <span style={{ color: "var(--wb-accent)", fontFamily: "var(--wb-mono)" }}>{existing.path}</span>
            {existing.branch && <> on {existing.branch}</>} instead of making a new one; it stays when the
            instance goes.
            {existingLive.length > 0 && (
              <div style={{ marginTop: 4, color: "var(--wb-working)" }}>
                {GLYPH.warn} {existingLive.map((i) => `"${i.title}"`).join(", ")}{" "}
                {existingLive.length === 1 ? "is" : "are"} running there — two sessions in one worktree
                can overwrite each other's edits.
              </div>
            )}
          </div>
        )}
        {willRunSetup && !existing && (
          <div style={{ marginTop: 8, color: "var(--wb-textDim2)" }}>
            {project?.worktreeCopyEnv && <>Copies <code>.env*</code>. </>}
            {(project?.worktreeSetupCommand ?? "").trim() && (
              <>
                Runs{" "}
                <span style={{ color: "var(--wb-accent)", fontFamily: "var(--wb-mono)" }}>
                  {project?.worktreeSetupCommand}
                </span>
                .
              </>
            )}
          </div>
        )}
        {consoleLive && (
          <div style={{ marginTop: 8, color: "var(--wb-working)" }}>
            {GLYPH.warn} Its console is running — this restarts the claude session in the new
            directory.
          </div>
        )}
        {error && (
          <div style={{ marginTop: 8, color: "var(--wb-needs)", fontFamily: "var(--wb-mono)", fontSize: 11.5 }}>
            {GLYPH.fail} {error}
          </div>
        )}
      </div>
      <div style={{ display: "flex", justifyContent: "flex-end", gap: 8, marginTop: 16 }}>
        <button onClick={onClose} style={confirmButtonStyle}>
          cancel
        </button>
        <button
          onClick={() => void confirm()}
          disabled={busy}
          style={{ ...confirmButtonStyle, borderColor: "var(--wb-borderActive)" }}
        >
          {busy ? "working…" : `${GLYPH.worktree} ${existing ? "use existing" : "isolate"}`}
        </button>
      </div>
      {project && !project.remoteSshDest && (
        <div style={{ marginTop: 10, textAlign: "right" }}>
          <button
            onClick={() => onPickExisting(project)}
            style={{ ...confirmButtonStyle, border: "none", background: "transparent", color: "var(--wb-textDim2)" }}
          >
            or use an existing worktree…
          </button>
        </div>
      )}
    </Modal>
  );
}

type TeardownAction = "merge" | "rebase" | "discard" | "detach";

/** The worktree "done" flow (step 2.5, design §6/§7): show what the agent changed,
 *  then integrate (merge/rebase) the branch + remove the worktree, discard it, or
 *  just detach (leave it on disk). Integration conflicts surface git's message for
 *  the user to resolve in the Project Shell. */
function WorktreeTeardown({
  instance,
  project,
  onClose,
}: {
  instance: Instance;
  project: Project | null;
  onClose: () => void;
}) {
  const [info, setInfo] = useState<TeardownInfo | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  // A worktree Workbench didn't make (one this instance was opened in) is never
  // removed from here: detaching is the only way out of it.
  const own = instance.worktreeOwned;
  const [action, setAction] = useState<TeardownAction>(own ? "merge" : "detach");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const target = info?.targetBranch ?? null;
  const canIntegrate = !!target;

  // Load the diff summary + integration target on open.
  useEffect(() => {
    if (!project) {
      setLoadError("project not found");
      return;
    }
    let alive = true;
    void worktreeTeardownInfo(project.rootPath, instance.workingDir)
      .then((i) => {
        if (!alive) return;
        setInfo(i);
        // Fall back to a non-integrating default if HEAD is detached.
        if (!i.targetBranch) setAction("detach");
      })
      .catch((e) => alive && setLoadError(String(e instanceof Error ? e.message : e)));
    return () => {
      alive = false;
    };
  }, [project, instance.workingDir]);

  const confirm = async () => {
    if (!project) return;
    setBusy(true);
    setError(null);
    try {
      if (action === "detach") {
        await revertToRoot(instance, project);
      } else if (action === "discard") {
        await teardownWorktree(instance, project, { integrate: null, force: true });
      } else {
        await teardownWorktree(instance, project, {
          integrate: action, // "merge" | "rebase"
          targetBranch: target,
          force: false,
        });
      }
      onClose();
    } catch (e) {
      setError(String(e instanceof Error ? e.message : e));
      setBusy(false);
    }
  };

  const diff = info?.diff;
  return (
    <Modal title="worktree — done" onClose={onClose} width={480}>
      <div style={{ fontSize: 12.5, color: "var(--wb-text)", lineHeight: 1.5 }}>
        <div>
          <strong style={{ color: "var(--wb-accent)" }}>{instance.title}</strong> on{" "}
          <span style={{ color: "var(--wb-accent)", fontFamily: "var(--wb-mono)" }}>
            {instance.branch}
          </span>
        </div>

        {/* Diff summary — stands in for the Diff/Review panel (step 2.7). */}
        {loadError ? (
          <div style={{ marginTop: 8, color: "var(--wb-needs)", fontSize: 11.5 }}>
            {GLYPH.warn} {loadError}
          </div>
        ) : !info ? (
          <div style={{ marginTop: 8, color: "var(--wb-textDim2)", fontSize: 11.5 }}>
            reading changes…
          </div>
        ) : (
          <div style={{ marginTop: 8 }}>
            <div style={{ font: "11px var(--wb-mono)", color: "var(--wb-textDim2)" }}>
              {diff && (diff.filesChanged > 0 || diff.stat) ? (
                <>
                  {diff.filesChanged} file{diff.filesChanged === 1 ? "" : "s"} changed
                  {diff.insertions > 0 && (
                    <span style={{ color: "var(--wb-done)" }}> +{diff.insertions}</span>
                  )}
                  {diff.deletions > 0 && (
                    <span style={{ color: "var(--wb-needs)" }}> −{diff.deletions}</span>
                  )}
                  <span style={{ color: "var(--wb-textFaint)" }}> vs {diff.base}</span>
                </>
              ) : (
                <span>no changes vs {diff?.base ?? "base"}</span>
              )}
            </div>
            {diff?.stat.trim() && (
              <pre
                style={{
                  marginTop: 6,
                  maxHeight: 160,
                  overflow: "auto",
                  padding: "8px 10px",
                  background: "var(--wb-bg)",
                  border: "1px solid var(--wb-border)",
                  font: "10.5px/1.45 var(--wb-mono)",
                  color: "var(--wb-textDim2)",
                  whiteSpace: "pre",
                }}
              >
                {diff.stat}
              </pre>
            )}
          </div>
        )}

        {!own && (
          <div style={{ marginTop: 10, color: "var(--wb-textDim2)", fontSize: 11.5 }}>
            {GLYPH.warn} Workbench didn't make this worktree (the instance was opened in it), so it
            only detaches from it; merge or remove it yourself.
          </div>
        )}

        {/* Action picker. */}
        <div style={{ marginTop: 12, display: "flex", flexDirection: "column", gap: 6 }}>
          <TeardownChoice
            checked={action === "merge"}
            onSelect={() => setAction("merge")}
            disabled={!canIntegrate || !own}
            label={
              <>
                Merge into{" "}
                <span style={{ color: "var(--wb-accent)", fontFamily: "var(--wb-mono)" }}>
                  {target ?? "…"}
                </span>{" "}
                &amp; remove
              </>
            }
            hint="merge commit on the target, then delete the worktree + branch"
          />
          <TeardownChoice
            checked={action === "rebase"}
            onSelect={() => setAction("rebase")}
            disabled={!canIntegrate || !own}
            label={
              <>
                Rebase onto{" "}
                <span style={{ color: "var(--wb-accent)", fontFamily: "var(--wb-mono)" }}>
                  {target ?? "…"}
                </span>{" "}
                &amp; remove
              </>
            }
            hint="replay commits for a linear history (fast-forward), then remove"
          />
          <TeardownChoice
            checked={action === "discard"}
            onSelect={() => setAction("discard")}
            disabled={!own}
            label="Discard"
            hint="remove the worktree + branch without integrating — throws the work away"
            danger
          />
          <TeardownChoice
            checked={action === "detach"}
            onSelect={() => setAction("detach")}
            label="Detach, keep on disk"
            hint="point the instance back at the project root; leave the worktree untouched"
          />
        </div>

        {error && (
          <div
            style={{
              marginTop: 10,
              color: "var(--wb-needs)",
              fontFamily: "var(--wb-mono)",
              fontSize: 11,
              whiteSpace: "pre-wrap",
            }}
          >
            {GLYPH.fail} {error}
            {(action === "merge" || action === "rebase") && (
              <div style={{ marginTop: 4, color: "var(--wb-textDim2)" }}>
                Resolve in the Project Shell, or choose another action.
              </div>
            )}
          </div>
        )}
      </div>

      <div style={{ display: "flex", justifyContent: "flex-end", gap: 8, marginTop: 16 }}>
        <button onClick={onClose} style={confirmButtonStyle}>
          cancel
        </button>
        <button
          onClick={() => void confirm()}
          disabled={busy || (!info && !loadError)}
          style={{
            ...confirmButtonStyle,
            borderColor: action === "discard" ? "var(--wb-needs)" : "var(--wb-borderActive)",
            color: action === "discard" ? "var(--wb-needs)" : "var(--wb-text)",
          }}
        >
          {busy ? "working…" : "confirm"}
        </button>
      </div>
    </Modal>
  );
}

function TeardownChoice({
  checked,
  onSelect,
  label,
  hint,
  disabled,
  danger,
}: {
  checked: boolean;
  onSelect: () => void;
  label: React.ReactNode;
  hint: string;
  disabled?: boolean;
  danger?: boolean;
}) {
  return (
    <label
      style={{
        display: "flex",
        gap: 8,
        alignItems: "flex-start",
        padding: "6px 8px",
        border: `1px solid ${checked ? "var(--wb-borderActive)" : "var(--wb-border)"}`,
        background: checked ? "var(--wb-sel)" : "transparent",
        cursor: disabled ? "not-allowed" : "pointer",
        opacity: disabled ? 0.45 : 1,
      }}
    >
      <input
        type="radio"
        checked={checked}
        disabled={disabled}
        onChange={onSelect}
        style={{ marginTop: 2 }}
      />
      <span style={{ display: "flex", flexDirection: "column", gap: 2, minWidth: 0 }}>
        <span
          style={{
            fontSize: 12,
            fontWeight: 600,
            color: danger ? "var(--wb-needs)" : "var(--wb-text)",
          }}
        >
          {label}
        </span>
        <span style={{ font: "10px var(--wb-mono)", color: "var(--wb-textFaint)" }}>{hint}</span>
      </span>
    </label>
  );
}

function ConfirmButtons({
  busy,
  onCancel,
  onConfirm,
  label,
}: {
  busy: boolean;
  onCancel: () => void;
  onConfirm: () => void;
  label: string;
}) {
  return (
    <div style={{ display: "flex", justifyContent: "flex-end", gap: 8, marginTop: 16 }}>
      <button onClick={onCancel} style={confirmButtonStyle}>
        cancel
      </button>
      <button
        onClick={onConfirm}
        disabled={busy}
        style={{ ...confirmButtonStyle, borderColor: "var(--wb-needs)", color: "var(--wb-needs)" }}
      >
        {GLYPH.fail} {label}
      </button>
    </div>
  );
}

function Hint({ children }: { children: React.ReactNode }) {
  return (
    <div style={{ padding: "10px 16px", color: "var(--wb-textFaint)", fontSize: 12 }}>{children}</div>
  );
}

const groupHeaderStyle: CSSProperties = {
  width: "100%",
  display: "flex",
  alignItems: "center",
  gap: 7,
  padding: "4px 12px",
  font: "600 10.5px var(--wb-mono)",
  letterSpacing: "0.1em",
  textTransform: "uppercase",
  color: "var(--wb-textDim2)",
  background: "transparent",
  border: "none",
  cursor: "pointer",
  textAlign: "left",
};

const caretButtonStyle: CSSProperties = {
  background: "transparent",
  border: "none",
  padding: 0,
  cursor: "pointer",
  display: "flex",
  alignItems: "center",
};

const newInstanceRowStyle: CSSProperties = {
  display: "flex",
  alignItems: "center",
  gap: 6,
  width: "100%",
  background: "transparent",
  border: "none",
  cursor: "pointer",
  textAlign: "left",
  padding: "4px 11px 8px 33px",
  font: "10.5px var(--wb-mono)",
  color: "var(--wb-textDim2)",
};

const footerActionStyle: CSSProperties = {
  borderTop: "1px solid var(--wb-border)",
  borderLeft: "none",
  borderRight: "none",
  borderBottom: "none",
  width: "100%",
  background: "transparent",
  padding: "8px 13px",
  display: "flex",
  alignItems: "center",
  gap: 6,
  font: "10.5px var(--wb-mono)",
  color: "var(--wb-textDim2)",
  cursor: "pointer",
  textAlign: "left",
};

const confirmButtonStyle: CSSProperties = {
  background: "var(--wb-titlebar)",
  color: "var(--wb-text)",
  border: "1px solid var(--wb-border)",
  padding: "6px 12px",
  fontFamily: "var(--wb-mono)",
  fontSize: 11.5,
  cursor: "pointer",
};

export default InstanceManager;
