// The inbox column's place in the window (efficiency plan I2): its width and fold,
// kept in prefs like Duck's drawer's, and the fold it takes by itself in a narrow
// window. The column sits right of the dock and the dock gets the rest of the width.
// Its summaries' setting (I3) is kept with them: off, Sonnet or Haiku, and the projects
// they're off for.

import { useSyncExternalStore } from "react";

import type { InboxSummaryModel } from "../assistant/port";
import { getPref, setPref, type Prefs } from "../ipc/prefs";

export const MIN_WIDTH = 280;
export const DEFAULT_WIDTH = 380;
/** Room the dock keeps, whatever the column's width. */
export const DOCK_KEEPS = 520;
/** Below this window width the column folds by itself (the key still opens it). */
export const NARROW_PX = 1100;

export type InboxSummaries = "off" | InboxSummaryModel;
export const SUMMARY_SETTINGS: readonly InboxSummaries[] = ["sonnet", "haiku", "off"];

export interface InboxPanelState {
  width: number;
  folded: boolean;
  summaries: InboxSummaries;
  /** Projects whose items aren't summarized. */
  summariesOff: readonly string[];
  /** Read from prefs: until then nothing is summarized. Not kept. */
  loaded: boolean;
  /** Opened by the key or the palette while the window is narrow; dropped when the
   *  window widens or the column is folded. Not kept. */
  forcedOpen: boolean;
}

let state: InboxPanelState = {
  width: DEFAULT_WIDTH,
  folded: false,
  summaries: "sonnet",
  summariesOff: [],
  loaded: false,
  forcedOpen: false,
};
const listeners = new Set<() => void>();

type Kept = Prefs["inboxPanel"];

function set(next: Partial<InboxPanelState>, save = true): void {
  state = { ...state, ...next };
  listeners.forEach((l) => l());
  if (save) {
    const kept: Kept = { width: state.width, folded: state.folded, summaries: state.summaries, summariesOff: state.summariesOff };
    void setPref("inboxPanel", kept).catch(() => {});
  }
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

let reading: Promise<void> | null = null;

/** Read the kept place and setting, once. */
export function initInboxPanel(): Promise<void> {
  reading ??= getPref("inboxPanel", { width: DEFAULT_WIDTH, folded: false })
    .then((p) =>
      set(
        {
          width: typeof p.width === "number" ? p.width : DEFAULT_WIDTH,
          folded: p.folded === true,
          summaries: SUMMARY_SETTINGS.find((x) => x === p.summaries) ?? "sonnet",
          summariesOff: Array.isArray(p.summariesOff) ? p.summariesOff.filter((x): x is string => typeof x === "string") : [],
          loaded: true,
        },
        false,
      ),
    )
    .catch(() => set({ loaded: true }, false));
  return reading;
}

export function setInboxSummaries(summaries: InboxSummaries): void {
  set({ summaries });
}

/** Summaries on or off for one project's items. */
export function setProjectSummaries(projectId: string, on: boolean): void {
  const off = state.summariesOff.filter((p) => p !== projectId);
  set({ summariesOff: on ? off : [...off, projectId] });
}

/** Whether a project's items get summaries, by this setting. */
export function summariesOn(s: Pick<InboxPanelState, "summaries" | "summariesOff">, projectId: string): boolean {
  return s.summaries !== "off" && !s.summariesOff.includes(projectId);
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
