// Plain-language summaries in the inbox (efficiency plan I3). A finished turn with a
// long reply gets what happened, what it wants from you and what failed or was
// skipped; a question or plan gets what is being decided and what each option means,
// shown under the original, never instead of it. Permissions aren't summarized: the
// card shows the exact command.
//
// Each machine summarizes its own sessions' items, as its list shows them (Duck's
// and a run's workers left out), and keeps the summary on the item, so it rides the
// snapshot to the fleet and the phone. One call per item, each standing alone: Duck
// makes it (`assistant/summarize.ts`) on its own route setting, with no daily cap.
// A reply under `SHORT_CHARS` is shown as it is, with no call.
//
// The column's setting picks the model (Sonnet by default, Haiku) or turns it off,
// and a project can be turned off by itself (`inboxPanel.ts`).

import type { InboxSummarizer, InboxSummaryModel, InboxSummaryRequest } from "../assistant/port";
import { getInbox, dispatchInbox, type InboxEntry, type InboxRow } from "./inbox";
import { getInboxPanel, summariesOn, type InboxPanelState } from "./inboxPanel";
import { getChoiceStates, type PendingChoice } from "./pendingChoice";

/** A reply or a decision shorter than this is shown as it is. */
export const SHORT_CHARS = 600;
/** Summaries made at once; the rest wait their turn. */
export const PARALLEL = 2;
/** The question or plan text sent, at most. */
const DECISION_CHARS = 12_000;

/** A question with its options, or a plan, as the summary reads it; null for a
 *  permission, which isn't summarized. */
export function decisionText(p: PendingChoice): string | null {
  if (p.kind === "question") {
    const qs = p.questions.map((q) => {
      const opts = q.options.map((o, i) => `  ${i + 1}. ${o.label}${o.description ? ` — ${o.description}` : ""}`);
      return [`${q.header ? `[${q.header}] ` : ""}${q.question}${q.multiSelect ? " (several can be picked)" : ""}`, ...opts].join("\n");
    });
    return qs.length ? qs.join("\n\n").slice(0, DECISION_CHARS) : null;
  }
  if (p.kind === "plan") {
    const plan = p.input.plan;
    return typeof plan === "string" && plan.trim() ? plan.trim().slice(0, DECISION_CHARS) : null;
  }
  return null;
}

/** The summary an item should get now; null when none (off, short, made already,
 *  a permission, an error). */
export function summaryJob(
  row: Pick<InboxRow, "kind" | "instanceId" | "projectId" | "summary">,
  entry: Pick<InboxEntry, "reply" | "turnStart">,
  panel: Pick<InboxPanelState, "summaries" | "summariesOff">,
  decision: string | null,
): InboxSummaryRequest | null {
  if (!row.instanceId || (row.summary ?? null) !== null || panel.summaries === "off") return null;
  if (!summariesOn(panel, row.projectId)) return null;
  const model: InboxSummaryModel = panel.summaries;
  const base = { instanceId: row.instanceId, since: entry.turnStart, reply: entry.reply, model };
  if (row.kind === "done") {
    return entry.reply && entry.reply.length >= SHORT_CHARS ? { ...base, kind: "turn", decision: null } : null;
  }
  if (row.kind === "needs_you") {
    return decision && decision.length >= SHORT_CHARS ? { ...base, kind: "decision", decision } : null;
  }
  return null;
}

let summarizer: InboxSummarizer | null = null;
let rows: readonly InboxRow[] = [];
/** instance id → the call making its summary. */
const running = new Map<string, { since: number; stop: AbortController }>();

/** Duck's summary maker, or null when Duck is off (calls in flight stop; their items
 *  are asked for again when it's back). */
export function setInboxSummarizer(fn: InboxSummarizer | null): void {
  summarizer = fn;
  if (!fn) {
    for (const [id, job] of running) {
      job.stop.abort();
      dispatchInbox({ type: "summary", id, since: job.since, summary: null });
    }
    running.clear();
  }
  pump();
}

/** This machine's rows as its list shows them: summaries start for those that want
 *  one. Called by the column whenever its rows change. */
export function summarizeRows(next: readonly InboxRow[]): void {
  rows = next;
  pump();
}

function pump(): void {
  const { entries } = getInbox();
  // An item that moved on (answered, a new turn) stops its call.
  for (const [id, job] of running) {
    const e = entries[id];
    if (e && e.since === job.since && e.summary === "pending") continue;
    job.stop.abort();
    running.delete(id);
  }
  const make = summarizer;
  const panel = getInboxPanel();
  if (!make || !panel.loaded) return;
  const choices = getChoiceStates();
  for (const row of rows) {
    if (running.size >= PARALLEL) return;
    const id = row.instanceId;
    const entry = id ? entries[id] : undefined;
    if (!id || !entry || running.has(id)) continue;
    // The rows can be older than the store: a summary that just landed is in the store.
    const now = { ...row, kind: entry.kind, summary: entry.summary };
    const pending = now.kind === "needs_you" ? choices.get(id)?.pending : null;
    const job = summaryJob(now, entry, panel, pending ? decisionText(pending) : null);
    if (job) start(make, job, entry.since);
  }
}

function start(make: InboxSummarizer, job: InboxSummaryRequest, since: number): void {
  const id = job.instanceId;
  const stop = new AbortController();
  running.set(id, { since, stop });
  dispatchInbox({ type: "summary", id, since, summary: "pending" });
  void make(job, stop.signal)
    .then(
      (summary) => summary ?? "none",
      (e: unknown) => {
        if (!stop.signal.aborted) console.warn("inbox: no summary", e);
        return "none" as const;
      },
    )
    .then((summary) => {
      if (running.get(id)?.stop !== stop) return;
      running.delete(id);
      dispatchInbox({ type: "summary", id, since, summary });
      pump();
    });
}

/** Tests: forget the calls in flight and the rows. */
export function resetInboxSummariesForTest(): void {
  for (const job of running.values()) job.stop.abort();
  running.clear();
  summarizer = null;
  rows = [];
}
