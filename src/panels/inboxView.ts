// The inbox panel's pure parts (efficiency plan I2): which item is selected as the
// list changes, what a key does, and the words on a card.

import { minutesWords } from "../autonomous/decisionWords";
import type { InboxItem } from "../state/inbox";

/** The selection after the list changed: the same item while it's there; when it
 *  leaves (answered, dismissed), the one that took its place, so the next is ready. */
export function keepSelection(keys: readonly string[], selected: string | null, lastIndex: number): string | null {
  if (selected !== null && keys.includes(selected)) return selected;
  if (keys.length === 0) return null;
  return keys[Math.min(Math.max(0, lastIndex), keys.length - 1)];
}

/** One step up (-1) or down (+1), stopping at the ends. */
export function moveSelection(keys: readonly string[], selected: string | null, delta: number): string | null {
  if (keys.length === 0) return null;
  const at = selected === null ? -1 : keys.indexOf(selected);
  if (at < 0) return keys[delta > 0 ? 0 : keys.length - 1];
  return keys[Math.min(keys.length - 1, Math.max(0, at + delta))];
}

export type InboxKey = "up" | "down" | "open" | "reply" | "next" | "later" | "dismiss" | "leave";

/** What a key pressed on the list does. Never an answer: a prompt's options are its
 *  digits, on its own card, and a click. */
export function inboxKey(e: { key: string; ctrlKey: boolean; altKey: boolean; metaKey: boolean; shiftKey: boolean }): InboxKey | null {
  if (e.ctrlKey || e.altKey || e.metaKey) return null;
  switch (e.key) {
    case "ArrowUp":
      return "up";
    case "ArrowDown":
      return "down";
    case "Escape":
      return "leave";
    case "Enter":
      return e.shiftKey ? null : "open";
  }
  if (e.shiftKey) return null;
  switch (e.key.toLowerCase()) {
    case "r":
      return "reply";
    case "n":
      return "next";
    case "l":
      return "later";
    case "x":
      return "dismiss";
  }
  return null;
}

/** How long it has waited, as the card's corner says it. */
export function sinceWords(item: Pick<InboxItem, "kind" | "since">, nowS: number): string {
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

/** Shown before "its full reply" unfolds it. */
export const EXCERPT_CHARS = 280;

/** The start of a reply, cut at a word, and whether there is more of it. */
export function replyExcerpt(reply: string): { text: string; more: boolean } {
  const flat = reply.trim();
  if (flat.length <= EXCERPT_CHARS) return { text: flat, more: false };
  const cut = flat.slice(0, EXCERPT_CHARS);
  const space = cut.lastIndexOf(" ");
  return { text: `${(space > EXCERPT_CHARS * 0.6 ? cut.slice(0, space) : cut).trimEnd()}…`, more: true };
}
