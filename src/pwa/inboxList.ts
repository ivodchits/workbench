// The phone's inbox, its pure part (efficiency plan I4): the shown machine's rows
// in the desktop's order, and what each card shows of its reply or decision. The
// rows are the desktop's own (`RemoteSnapshot.inbox`), so handling one here clears
// it there, and the other way round.
//
// The desktop's summary setting decides whether a summary is made at all (a
// project turned off gets none), so the phone shows whatever the row carries.

import type { InboxSummary } from "../assistant/port";
import type { RemoteSnapshot } from "../remote/protocol";
import type { InboxRow } from "../state/inbox";
import { lastParagraph, orderRows, SHORT_CHARS } from "../state/inboxWords";

export interface PhoneRow extends InboxRow {
  /** Unique in the list: the session, or the run. */
  key: string;
}

export const rowKey = (r: Pick<InboxRow, "instanceId" | "runId">): string => (r.runId ? `run:${r.runId}` : (r.instanceId ?? ""));

/** The snapshot's rows, ordered; none from a desktop before I1. */
export function phoneRows(snap: Pick<RemoteSnapshot, "inbox">, now: number): PhoneRow[] {
  const rows = (snap.inbox ?? []).map((r) => ({ ...r, key: rowKey(r) }));
  return orderRows(rows, now, (r) => r.key);
}

/** What a card shows of its reply (done, stopped) or decision (needs you). */
export type PhoneShown =
  | { as: "turn"; summary: Extract<InboxSummary, { kind: "turn" }> }
  | { as: "decision"; summary: Extract<InboxSummary, { kind: "decision" }> }
  /** The reply as it is: short, or a stop on an error. */
  | { as: "whole"; text: string }
  /** A long reply with no summary yet (`pending`) or none at all. */
  | { as: "last"; text: string; pending: boolean }
  | { as: "nothing" };

export function phoneShown(row: Pick<InboxRow, "kind" | "reply" | "ask" | "summary">): PhoneShown {
  const s = row.summary ?? null;
  if (row.kind === "needs_you") {
    // Never a permission's: its exact command is the card.
    if (row.ask?.kind !== "permission" && s && typeof s === "object" && s.kind === "decision") return { as: "decision", summary: s };
    return { as: "nothing" };
  }
  if (row.kind === "run") return { as: "nothing" };
  const reply = (row.reply ?? "").trim();
  if (row.kind === "error" || reply.length < SHORT_CHARS) return reply ? { as: "whole", text: reply } : { as: "nothing" };
  if (s && typeof s === "object" && s.kind === "turn") return { as: "turn", summary: s };
  return { as: "last", text: lastParagraph(reply), pending: s === "pending" };
}

/** The mark under a summary or a last paragraph; null when the card shows the reply whole. */
export function shownMark(shown: PhoneShown): string | null {
  switch (shown.as) {
    case "turn":
    case "decision":
      return `summary · ${shown.summary.model === "haiku" ? "Haiku" : "Sonnet"}`;
    case "last":
      return shown.pending ? "its last paragraph · summarizing…" : "its last paragraph";
    default:
      return null;
  }
}
