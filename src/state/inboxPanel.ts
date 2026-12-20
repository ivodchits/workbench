// The inbox column's place in the window (efficiency plan I2): its width and fold,
// kept in prefs like Duck's drawer's, and the fold it takes by itself in a narrow
// window. The column sits right of the dock and the dock gets the rest of the width.

import { useSyncExternalStore } from "react";

import { getPref, setPref } from "../ipc/prefs";

export const MIN_WIDTH = 280;
export const DEFAULT_WIDTH = 380;
/** Room the dock keeps, whatever the column's width. */
export const DOCK_KEEPS = 520;
/** Below this window width the column folds by itself (the key still opens it). */
export const NARROW_PX = 1100;

export interface InboxPanelState {
  width: number;
  folded: boolean;
  /** Opened by the key or the palette while the window is narrow; dropped when the
   *  window widens or the column is folded. Not kept. */
  forcedOpen: boolean;
}

let state: InboxPanelState = { width: DEFAULT_WIDTH, folded: false, forcedOpen: false };
const listeners = new Set<() => void>();

function set(next: Partial<InboxPanelState>, save = true): void {
  state = { ...state, ...next };
  listeners.forEach((l) => l());
  if (save) void setPref("inboxPanel", { width: state.width, folded: state.folded }).catch(() => {});
}

/** The width the column can have in a window `windowW` wide. */
export function clampWidth(width: number, windowW: number): number {
  return Math.round(Math.min(Math.max(MIN_WIDTH, windowW - DOCK_KEEPS), Math.max(MIN_WIDTH, width)));
}

/** Whether the column shows as its strip. */
export function isFolded(s: InboxPanelState, windowW: number): boolean {
  if (s.folded) return true;
  return windowW < NARROW_PX && !s.forcedOpen;
}

export function initInboxPanel(): Promise<void> {
  return getPref("inboxPanel", { width: DEFAULT_WIDTH, folded: false })
    .then((p) => set({ width: typeof p.width === "number" ? p.width : DEFAULT_WIDTH, folded: p.folded === true }, false))
    .catch(() => {});
}

export function getInboxPanel(): InboxPanelState {
  return state;
}

export function setInboxWidth(width: number): void {
  set({ width: Math.max(MIN_WIDTH, Math.round(width)) });
}

/** Open the column (in a narrow window too) or fold it. */
export function setInboxFolded(folded: boolean, windowW: number): void {
  if (folded) set({ folded: true, forcedOpen: false });
  else set({ folded: false, forcedOpen: windowW < NARROW_PX });
}

/** The window grew past the narrow line: a forced open is no longer needed. */
export function windowResized(windowW: number): void {
  if (state.forcedOpen && windowW >= NARROW_PX) set({ forcedOpen: false }, false);
}

function subscribe(cb: () => void): () => void {
  listeners.add(cb);
  return () => listeners.delete(cb);
}

export function useInboxPanel(): InboxPanelState {
  return useSyncExternalStore(subscribe, getInboxPanel);
}
