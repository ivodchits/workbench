// Cards store (step T2) — each card's last status, refreshed on the card's own
// interval while it's drawn, and the before/after previews waiting for an answer.
//
// The toolbar draws a card twice (once to measure it), so refreshes are shared:
// `watchCard` counts its watchers and keeps one timer per card. A refresh never
// overlaps the one still running.
//
// Previews queue: the first is shown, the rest wait. A session's ask (`card-ask`)
// joins the queue like the user's own; one withdrawn by the backend leaves it.

import { useSyncExternalStore } from "react";

import {
  cardAsked,
  cardStatus,
  onCardAsk,
  onCardAskEnded,
  type CardStatus,
  type Preview,
  type RowState,
} from "../ipc/cards";

export interface PreviewEntry {
  preview: Preview;
  /** Said above the list: why it's shown again. */
  notice: string | null;
  /** A confirm is being checked. */
  busy: boolean;
  error: string | null;
}

interface CardsState {
  /** `projectId:pluginId` → the last status. */
  statuses: Record<string, CardStatus>;
  /** `projectId:pluginId` → a refresh is running. */
  loading: Record<string, boolean>;
  previews: PreviewEntry[];
}

let state: CardsState = { statuses: {}, loading: {}, previews: [] };
const listeners = new Set<() => void>();

function emit(next: CardsState): void {
  state = next;
  for (const l of listeners) l();
}

export function cardKey(projectId: string, pluginId: string): string {
  return `${projectId}:${pluginId}`;
}

const RANK: RowState[] = ["info", "ok", "unknown", "warn", "bad"];

/** The state the card's dot shows: its worst row's, or bad when the status failed. */
export function cardState(status: CardStatus | undefined): RowState | null {
  if (!status) return null;
  if (status.error) return "bad";
  let worst: RowState = "info";
  for (const r of status.rows) if (RANK.indexOf(r.state) > RANK.indexOf(worst)) worst = r.state;
  return worst;
}

/** "12 s ago", "3 min ago". */
export function ago(ms: number, now: number): string {
  const s = Math.max(0, Math.round((now - ms) / 1000));
  if (s < 60) return `${s} s ago`;
  const m = Math.round(s / 60);
  return m < 60 ? `${m} min ago` : `${Math.round(m / 60)} h ago`;
}

/** Run a card's status now, unless a run is already going. */
export async function refreshCard(projectId: string, pluginId: string): Promise<void> {
  const key = cardKey(projectId, pluginId);
  if (state.loading[key]) return;
  emit({ ...state, loading: { ...state.loading, [key]: true } });
  let status: CardStatus;
  try {
    status = await cardStatus(projectId, pluginId);
  } catch (e) {
    // The command couldn't even be looked up (the file changed under it, say).
    status = { rows: [], offer: null, note: null, error: String(e), ranAt: Date.now(), ms: 0 };
  }
  emit({
    ...state,
    statuses: { ...state.statuses, [key]: status },
    loading: { ...state.loading, [key]: false },
  });
}

const watches = new Map<string, { count: number; timer: ReturnType<typeof setInterval> | null }>();

/** Keep a card fresh while it's drawn: now, then every `refresh` seconds (0 = only
 *  now). Returns the unwatch. */
export function watchCard(projectId: string, pluginId: string, refresh: number): () => void {
  const id = `${cardKey(projectId, pluginId)}@${refresh}`;
  const w = watches.get(id);
  if (w) {
    w.count++;
  } else {
    void refreshCard(projectId, pluginId);
    const timer = refresh > 0 ? setInterval(() => void refreshCard(projectId, pluginId), refresh * 1000) : null;
    watches.set(id, { count: 1, timer });
  }
  return () => {
    const cur = watches.get(id);
    if (!cur) return;
    if (--cur.count > 0) return;
    if (cur.timer) clearInterval(cur.timer);
    watches.delete(id);
  };
}

// --- previews ---------------------------------------------------------------------

export function getPreviewEntry(id: string): PreviewEntry | undefined {
  return state.previews.find((e) => e.preview.id === id);
}

export function queuePreview(preview: Preview, notice: string | null = null): void {
  if (state.previews.some((e) => e.preview.id === preview.id)) return;
  emit({ ...state, previews: [...state.previews, { preview, notice, busy: false, error: null }] });
}

/** Change the shown entry (or drop it with `null`). */
export function patchShown(id: string, next: Partial<PreviewEntry> | null): void {
  const previews = state.previews.flatMap((e) => (e.preview.id !== id ? [e] : next === null ? [] : [{ ...e, ...next }]));
  emit({ ...state, previews });
}

/** Swap a refused preview for the fresh one, in its place. */
export function replacePreview(id: string, fresh: Preview, notice: string): void {
  const previews = state.previews.map((e) =>
    e.preview.id === id ? { preview: fresh, notice, busy: false, error: null } : e,
  );
  emit({ ...state, previews });
}

let started = false;

/** Hear sessions' asks, and pick up the ones still waiting. App-lifetime, idempotent. */
export function initCards(): void {
  if (started) return;
  started = true;
  void onCardAsk((p) => queuePreview(p));
  void onCardAskEnded((id) => patchShown(id, null));
  void cardAsked()
    .then((list) => list.forEach((p) => queuePreview(p)))
    .catch(() => {});
}

// --- React binding ----------------------------------------------------------------

export function getCardsState(): CardsState {
  return state;
}

export function useCardsState(): CardsState {
  return useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    () => state,
  );
}
