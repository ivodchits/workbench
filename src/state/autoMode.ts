// Autonomous mode, per project (autonomous plan AM1.2): whether a project is in the
// mode, and which view it shows, the control room or the dock. Shaped like
// `viewMode.ts`: persisted in prefs, shared between windows by a Tauri event.
//
// A project is in the mode once you enter it, and always while it has a live run
// (`inAutoMode` takes the run into account). Leaving is refused while a run is
// live: Turn Off first. Switching views only chooses what is on screen; the dock
// and its sessions keep running behind the control room.

import { useSyncExternalStore } from "react";
import { emit, listen } from "@tauri-apps/api/event";

import { getPref, setPref } from "../ipc/prefs";

const CHANGED_EVENT = "auto-mode";

/** project id → showing the control room. Absent: not in the mode. Replaced, never
 *  mutated. */
let modes: ReadonlyMap<string, boolean> = new Map();
const listeners = new Set<() => void>();

interface Changed {
  projectId: string;
  /** null: left the mode. */
  showing: boolean | null;
}

function apply(projectId: string, showing: boolean | null): boolean {
  if ((modes.get(projectId) ?? null) === showing) return false;
  const next = new Map(modes);
  if (showing === null) next.delete(projectId);
  else next.set(projectId, showing);
  modes = next;
  for (const l of listeners) l();
  return true;
}

let started: Promise<void> | null = null;

/** Load the saved modes and follow changes from other windows. Idempotent. */
export function initAutoMode(): Promise<void> {
  started ??= (async () => {
    try {
      await listen<Changed>(CHANGED_EVENT, (e) => void apply(e.payload.projectId, e.payload.showing));
      const saved = await getPref("autoMode", {});
      modes = new Map([...Object.entries(saved), ...modes]);
      for (const l of listeners) l();
    } catch {
      // Not under Tauri: nothing is in autonomous mode.
    }
  })();
  return started;
}

function change(projectId: string, showing: boolean | null): void {
  if (!apply(projectId, showing)) return;
  void initAutoMode().then(() => setPref("autoMode", Object.fromEntries(modes)));
  void emit(CHANGED_EVENT, { projectId, showing } satisfies Changed).catch(() => {});
}

/** Whether the project is in autonomous mode: entered, or it has a live run. */
export function inAutoMode(projectId: string, hasLiveRun: boolean): boolean {
  return hasLiveRun || modes.has(projectId);
}

/** Whether the control room is on screen for the project (when it's in the mode). */
export function showingControlRoom(projectId: string, hasLiveRun: boolean): boolean {
  return inAutoMode(projectId, hasLiveRun) && (modes.get(projectId) ?? true);
}

/** Enter autonomous mode on a project and show its control room. */
export function enterAutoMode(projectId: string): void {
  change(projectId, true);
}

/** Leave autonomous mode; refused (false) while the project has a live run. */
export function leaveAutoMode(projectId: string, hasLiveRun: boolean): boolean {
  if (hasLiveRun) return false;
  change(projectId, null);
  return true;
}

/** The Switch: the control room ↔ the dock. */
export function switchAutoView(projectId: string, hasLiveRun: boolean): void {
  change(projectId, !showingControlRoom(projectId, hasLiveRun));
}

/** Show one of the views. */
export function showAutoView(projectId: string, controlRoom: boolean): void {
  change(projectId, controlRoom);
}

function subscribe(cb: () => void): () => void {
  listeners.add(cb);
  return () => {
    listeners.delete(cb);
  };
}

const snapshot = () => modes;

/** Subscribe a component to every project's mode. */
export function useAutoModes(): ReadonlyMap<string, boolean> {
  return useSyncExternalStore(subscribe, snapshot);
}
