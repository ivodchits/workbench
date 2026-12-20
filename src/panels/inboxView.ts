// The inbox panel's pure parts (efficiency plan I2): the words on a card. Which item
// is selected and what a key does are `state/inboxKeys.ts`, shared with the office.

import type { InboxSummary } from "../assistant/port";
import type { InboxItem } from "../state/inbox";
import { summariesOn, type InboxPanelState } from "../state/inboxPanel";
import { SHORT_CHARS } from "../state/inboxWords";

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
