// The inbox's words and order (efficiency plan I2–I4), with no framework and no
// Tauri: the desktop's panel and the phone's list (`pwa/inbox.ts`) both import them,
// so the two say and sort the same.

import { minutesWords } from "../autonomous/decisionWords";
import type { InboxRow } from "./inbox";

/** A reply or decision under this many characters is shown as it is, with no summary. */
export const SHORT_CHARS = 600;

/** The last paragraph cut to this, from its start. */
export const PARAGRAPH_CHARS = 500;

const needsYou = (r: Pick<InboxRow, "kind">) => r.kind === "needs_you" || r.kind === "run";

/** The order the list shows: needs you first, then done, longest wait first in
 *  each; items put off for later at the end, until their time is up. `key` breaks ties. */
export function orderRows<T extends Pick<InboxRow, "kind" | "since" | "laterUntil">>(rows: readonly T[], now: number, key: (r: T) => string): T[] {
  const group = (r: T) => (r.laterUntil !== null && r.laterUntil > now ? 2 : needsYou(r) ? 0 : 1);
  return [...rows].sort((a, b) => group(a) - group(b) || a.since - b.since || key(a).localeCompare(key(b)));
}

/** How many need you, and how many are done (or stopped). */
export function inboxCounts(rows: readonly Pick<InboxRow, "kind">[]): { needsYou: number; done: number } {
  const n = rows.filter(needsYou).length;
  return { needsYou: n, done: rows.length - n };
}

/** How long it has waited, as the card's corner says it. */
export function sinceWords(item: Pick<InboxRow, "kind" | "since">, nowS: number): string {
  const ms = Math.max(0, nowS - item.since) * 1000;
  const m = minutesWords(ms);
  switch (item.kind) {
    case "needs_you":
    case "run":
      return `waiting ${m}`;
    case "done":
      return m === "under a minute" ? "done just now" : `done ${m} ago`;
    case "error":
      return m === "under a minute" ? "stopped just now" : `stopped ${m} ago`;
  }
}

/** A reply's last paragraph: what a long reply shows with no summary. */
export function lastParagraph(reply: string): string {
  const parts = reply.trim().split(/\n\s*\n/).map((p) => p.trim()).filter(Boolean);
  const last = parts[parts.length - 1] ?? "";
  if (last.length <= PARAGRAPH_CHARS) return last;
  const cut = last.slice(0, PARAGRAPH_CHARS);
  const space = cut.lastIndexOf(" ");
  return `${(space > PARAGRAPH_CHARS * 0.6 ? cut.slice(0, space) : cut).trimEnd()}…`;
}
