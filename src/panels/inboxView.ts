// The inbox panel's pure parts (efficiency plan I2): which item is selected as the
// list changes, what a key does, and the words on a card.

import type { InboxSummary } from "../assistant/port";
import type { InboxItem } from "../state/inbox";
import { summariesOn, type InboxPanelState } from "../state/inboxPanel";
import { SHORT_CHARS } from "../state/inboxWords";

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

/** What a card shows of its reply or decision, by the column's summary setting. */
export type ShownSummary =
  | { as: "summary"; summary: InboxSummary }
  | { as: "pending" }
  /** Too short to want one: shown as it is. */
  | { as: "short" }
  /** Off, failed or not made: the reply's last paragraph (a decision: the original only). */
  | { as: "none"; off: boolean };

export function shownSummary(
  item: Pick<InboxItem, "kind" | "projectId" | "reply" | "summary">,
  panel: Pick<InboxPanelState, "summaries" | "summariesOff">,
): ShownSummary {
  const on = summariesOn(panel, item.projectId);
  const s = item.summary ?? null;
  if (on && s && typeof s === "object" && s.kind === (item.kind === "needs_you" ? "decision" : "turn")) return { as: "summary", summary: s };
  if (on && s === "pending") return { as: "pending" };
  if (item.kind !== "needs_you" && (item.reply ?? "").trim().length < SHORT_CHARS) return { as: "short" };
  return { as: "none", off: !on };
}
