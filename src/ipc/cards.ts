// Project cards (step T2) — typed wrappers over `src-tauri/src/plugins/card.rs`.
// A card's rows come from the project's own status script; an action with a
// preview shows its before/after here and runs only after the user's confirm.

import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";

export type RowState = "info" | "ok" | "unknown" | "warn" | "bad";

export interface CardRow {
  label: string;
  value: string;
  state: RowState;
  hint: string | null;
}

/** A card's last status: its rows, or (`error`) why there are none. */
export interface CardStatus {
  rows: CardRow[];
  /** The action ids offered now; null offers them all. */
  offer: string[] | null;
  note: string | null;
  error: string | null;
  /** When it ran, ms since the epoch, and how long it took. */
  ranAt: number;
  ms: number;
}

export interface Change {
  label: string;
  before: string;
  after: string;
}

/** A before/after waiting for the user's confirm. */
export interface Preview {
  id: string;
  projectId: string;
  pluginId: string;
  actionId: string;
  title: string;
  changes: Change[];
  note: string | null;
  /** Why it can't go ahead; confirm is off. */
  refuse: string | null;
  state: string | null;
  /** The session that asked for it, by title; null when the user did. */
  askedBy: string | null;
}

/** A confirm's outcome: ok, or refused with a fresh preview to show instead. */
export interface Confirmed {
  ok: boolean;
  reason: string | null;
  preview: Preview | null;
}

export function cardStatus(projectId: string, pluginId: string): Promise<CardStatus> {
  return invoke("card_status", { projectId, pluginId });
}

export function cardPreview(
  projectId: string,
  pluginId: string,
  actionId: string,
  values: Record<string, string>,
): Promise<Preview> {
  return invoke("card_preview", { projectId, pluginId, actionId, values });
}

export function cardConfirm(previewId: string): Promise<Confirmed> {
  return invoke("card_confirm", { previewId });
}

export function cardCancel(previewId: string): Promise<void> {
  return invoke("card_cancel", { previewId });
}

/** Previews sessions asked for that are still waiting for an answer. */
export function cardAsked(): Promise<Preview[]> {
  return invoke("card_asked");
}

/** A session asked for an action: its preview, to show. */
export function onCardAsk(cb: (p: Preview) => void): Promise<UnlistenFn> {
  return listen<Preview>("card-ask", (e) => cb(e.payload));
}

/** A session's ask was withdrawn (no answer in time). */
export function onCardAskEnded(cb: (id: string) => void): Promise<UnlistenFn> {
  return listen<{ id: string }>("card-ask-ended", (e) => cb(e.payload.id));
}
