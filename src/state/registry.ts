// Registry store (step 1.3) — the single source of truth for groups + projects
// in the frontend, backed by the SQLite registry commands (see `ipc/registry`).
//
// A tiny external store (no dependency) exposed to React via `useSyncExternal
// Store`. Mutations call the backend and then reload the whole registry: at the
// scale of a personal project list this is simpler and less bug-prone than
// surgically patching local arrays, and keeps the UI in lockstep with SQLite.
//
// Step 1.4 grows the store to the full Group → Project → Instance tree: the rail
// now loads instances alongside groups + projects and exposes instance CRUD with
// the same reload-on-mutation discipline.

import { useSyncExternalStore } from "react";
import {
  createGroup,
  createInstance,
  createProject,
  editInstance,
  editProject,
  getGroups,
  getInstances,
  getProjects,
  mirrorTaskNote,
  removeGroup,
  removeInstance,
  removeProject,
  type Group,
  type Instance,
  type InstancePatch,
  type NewInstance,
  type NewProject,
  type Project,
  type ProjectPatch,
} from "../ipc/registry";
import type { UsageUpdate } from "../ipc/transcript";

export interface RegistryState {
  groups: Group[];
  projects: Project[];
  instances: Instance[];
  /** False until the first load resolves, so the UI can show a loading state. */
  loaded: boolean;
  /** Last error from a load/mutation, surfaced near the rail. */
  error: string | null;
}

let state: RegistryState = {
  groups: [],
  projects: [],
  instances: [],
  loaded: false,
  error: null,
};
const listeners = new Set<() => void>();

function setState(patch: Partial<RegistryState>): void {
  // Replace the object (new reference) so `useSyncExternalStore` re-renders.
  state = { ...state, ...patch };
  for (const l of listeners) l();
}

function subscribe(cb: () => void): () => void {
  listeners.add(cb);
  return () => {
    listeners.delete(cb);
  };
}

function getSnapshot(): RegistryState {
  return state;
}

/** Read the registry outside React (used by keyboard-command handlers, which are
 *  registered once and must resolve the *current* projects/instances when fired). */
export function getRegistry(): RegistryState {
  return state;
}

/** Call `cb` on every registry change, outside React, until the returned function is called. */
export function onRegistry(cb: () => void): () => void {
  return subscribe(cb);
}

/** Reload the whole tree from the backend. Safe to call after any mutation. */
export async function loadRegistry(): Promise<void> {
  try {
    const [groups, projects, instances] = await Promise.all([
      getGroups(),
      getProjects(),
      getInstances(),
    ]);
    setState({ groups, projects, instances, loaded: true, error: null });
  } catch (e) {
    setState({ error: String(e), loaded: true });
  }
}

/** Run a mutation, reload on success, and surface any failure as `error`. */
async function mutate(fn: () => Promise<unknown>): Promise<void> {
  try {
    await fn();
    await loadRegistry();
  } catch (e) {
    setState({ error: String(e) });
    throw e;
  }
}

// --- project mutations ------------------------------------------------------

export function addProject(input: NewProject): Promise<void> {
  return mutate(() => createProject(input));
}

export function updateProject(id: string, patch: ProjectPatch): Promise<void> {
  return mutate(() => editProject(id, patch));
}

export function deleteProject(id: string): Promise<void> {
  return mutate(() => removeProject(id));
}

// --- group mutations --------------------------------------------------------

/** Create a group and return its row (callers often need the new id to assign). */
export async function addGroup(name: string): Promise<Group> {
  const group = await createGroup(name);
  await loadRegistry();
  return group;
}

export function deleteGroup(id: string): Promise<void> {
  return mutate(() => removeGroup(id));
}

// --- instance mutations -----------------------------------------------------

/** The title a new instance gets when none is given: the next free integer among
 *  the project's numbered instances (1, 2, 3, …). Instances renamed to something
 *  else don't count. */
export function nextInstanceTitle(instances: readonly Instance[], projectId: string): string {
  let max = 0;
  for (const i of instances) {
    if (i.projectId === projectId && /^\d+$/.test(i.title.trim())) {
      max = Math.max(max, Number(i.title.trim()));
    }
  }
  return String(max + 1);
}

/** Create an instance and return its row (callers need the new id to provision a
 *  worktree right after — step 2.4). Reloads the registry on success. */
export async function addInstance(input: NewInstance): Promise<Instance> {
  try {
    const instance = await createInstance(input);
    await loadRegistry();
    return instance;
  } catch (e) {
    setState({ error: String(e) });
    throw e;
  }
}

const startedByYou = new Set<(instance: Instance) => void>();

/** Hear each new session you start (the rail's "new instance", the phone's new
 *  session); Duck's own aren't told. Duck brings up the project's reminders (H8). */
export function onSessionYouStarted(cb: (instance: Instance) => void): () => void {
  startedByYou.add(cb);
  return () => {
    startedByYou.delete(cb);
  };
}

export function sessionYouStarted(instance: Instance): void {
  for (const cb of startedByYou) cb(instance);
}

export function updateInstance(id: string, patch: InstancePatch): Promise<void> {
  return mutate(() => editInstance(id, patch));
}

/** Mirror a terminal-title-derived note into an instance (live-mirror feature).
 *  Reloads only when the backend reports a real change; failures are swallowed so
 *  a transient title-mirror error never surfaces as a registry error to the user. */
export async function mirrorInstanceTaskNote(id: string, title: string): Promise<void> {
  try {
    const updated = await mirrorTaskNote(id, title);
    if (updated) await loadRegistry();
  } catch {
    // best-effort; ignore.
  }
}

export function deleteInstance(id: string): Promise<void> {
  return mutate(() => removeInstance(id));
}

// After an auto-numbered instance is removed, close the gap so the numeric titles
// stay contiguous (remove 2 from 1·2·3·4·5 → 1·2·3·4). Only purely-numeric titles
// reflow — instances you've renamed keep their names and are skipped over. The plan
// is built from one snapshot up front, then applied in ascending order so a rename
// never lands on a number that's still in use.
export async function renumberInstances(projectId: string): Promise<void> {
  const renames = state.instances
    .filter((i) => i.projectId === projectId && /^\d+$/.test(i.title.trim()))
    .map((inst, idx) => ({ id: inst.id, want: String(idx + 1), have: inst.title.trim() }))
    .filter((r) => r.want !== r.have);
  for (const r of renames) await updateInstance(r.id, { title: r.want });
}

/** Fold a live token update (transcript tailer, step 3.1) onto its instance row.
 *  These arrive every ~2s per active agent, so we patch the one row in place
 *  rather than reloading the whole tree; a no-op when nothing changed. The backend
 *  also persists the figures, so a later full reload stays consistent. */
export function applyInstanceUsage(u: UsageUpdate): void {
  const idx = state.instances.findIndex((i) => i.id === u.instanceId);
  if (idx === -1) return;
  const cur = state.instances[idx];
  if (
    cur.inputTokens === u.inputTokens &&
    cur.outputTokens === u.outputTokens &&
    cur.cacheCreationTokens === u.cacheCreationTokens &&
    cur.cacheReadTokens === u.cacheReadTokens
  ) {
    return;
  }
  const instances = state.instances.slice();
  instances[idx] = {
    ...cur,
    inputTokens: u.inputTokens,
    outputTokens: u.outputTokens,
    cacheCreationTokens: u.cacheCreationTokens,
    cacheReadTokens: u.cacheReadTokens,
  };
  setState({ instances });
}

// --- React binding ----------------------------------------------------------

/** Subscribe a component to the registry store. */
export function useRegistry(): RegistryState {
  return useSyncExternalStore(subscribe, getSnapshot);
}
