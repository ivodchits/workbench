// A run's diagnostics file (AM7.7): everything needed to find out afterwards what
// went wrong in a run, in one file of its folder (`diagnostics.md`), for you or
// for Claude to read. Written at Turn Off, and whenever you ask (the History's
// button, or Duck).
//
// - the run: its state, ending, settings, spend and usage;
// - its tasks: state, slot, branch, session, machine and transcript (the Claude
//   Code session id, to find the worker's own log);
// - every decision, with who settled it and when;
// - the timeline: the feed's posts and the orchestrator's inbox and outbox, the
//   run's trace included (`trace.ts`), merged by time;
// - the app log's lines from the run's time (`src/ipc/appLog.ts`): Workbench's
//   warnings and errors, reloads and renderer recoveries.
//
// Times are UTC, as in the app log, so the two line up.

import type { Decision, Post, Run, RunEvent, Task } from "../ipc/autonomous";
import { runSettings } from "./settings";
import type { RunStore } from "./store";

export const DIAGNOSTICS = "diagnostics.md";

/** The run folder refuses a file past 2 MB: the timeline is cut from its start to fit. */
const MAX_BYTES = 1_900_000;
/** Pages read from the ledger. */
const EVENTS_PAGE = 5000;
const POSTS_PAGE = 1000;
/** App log lines read back, and kept. */
const LOG_READ = 20_000;
const LOG_KEEP = 3000;
/** The longest a timeline entry's text is shown. */
const ENTRY_MAX = 1500;
/** App log lines from this long before the run started count too. */
const LOG_BEFORE_MS = 60_000;

export interface DiagnosticsDeps {
  store: Pick<RunStore, "run" | "tasks" | "decisions" | "posts" | "settings">;
  /** The run's events after `after`, both ways, oldest first (`autoEventList`). */
  events(runId: string, after: number, limit: number): Promise<RunEvent[]>;
  write(runId: string, name: string, text: string): Promise<string>;
  /** The app log: where it is, and its last lines. */
  appLog?(lines: number): Promise<[string, string]>;
  /** A session as the dock knows it now. */
  session?(instanceId: string): { phase: string } | null;
  now?: () => number;
}

export const utc = (ms: number | null | undefined) => (ms ? new Date(ms).toISOString() : "—");

const one = (s: string, max = ENTRY_MAX) => {
  const flat = s.replace(/\s*\n\s*/g, " ⏎ ");
  return flat.length > max ? `${flat.slice(0, max)}… (${flat.length} chars)` : flat;
};

const json = (v: unknown) => {
  try {
    return JSON.stringify(v) ?? String(v);
  } catch {
    return String(v);
  }
};

async function allEvents(deps: DiagnosticsDeps, runId: string): Promise<RunEvent[]> {
  const out: RunEvent[] = [];
  let after = 0;
  for (;;) {
    const page = await deps.events(runId, after, EVENTS_PAGE);
    out.push(...page);
    if (page.length < EVENTS_PAGE) return out;
    after = page[page.length - 1].id;
  }
}

async function allPosts(deps: DiagnosticsDeps, runId: string): Promise<Post[]> {
  const out: Post[] = [];
  let before: number | null = null;
  for (;;) {
    const page = await deps.store.posts(runId, before, POSTS_PAGE);
    out.unshift(...page);
    if (page.length < POSTS_PAGE) return out;
    before = page[0].id;
  }
}

/** A timeline line of an event: the trace's kinds read as what they are. */
export function eventLine(e: RunEvent): string {
  const dir = e.dir === "in" ? "inbox" : "outbox";
  const data = e.data && typeof e.data === "object" ? (e.data as Record<string, unknown>) : null;
  if (e.dir === "out" && data && e.kind === "task") return `task ${data.id} "${data.title}": ${data.from ?? "new"} → ${data.to}${data.why ? ` (${data.why})` : ""}`;
  if (e.dir === "out" && data && e.kind === "error") {
    const { what, error, ...rest } = data;
    return `ERROR ${what}: ${error}${Object.keys(rest).length ? ` ${json(rest)}` : ""}`;
  }
  return `${dir} ${e.kind} ${one(json(e.data))}`;
}

function taskTable(tasks: Task[], transcripts: Record<string, string>, session: DiagnosticsDeps["session"]): string[] {
  if (!tasks.length) return ["(none)"];
  const rows = ["| task | title | state | slot | branch | session (now) | machine | transcript | started | ended |", "|---|---|---|---|---|---|---|---|---|---|"];
  for (const t of tasks) {
    const phase = t.session ? (session?.(t.session)?.phase ?? "not in the dock") : null;
    const cells = [
      t.id,
      t.title.replace(/\|/g, "/"),
      t.state,
      t.slot ?? "",
      t.branch ?? "",
      t.session ? `${t.session} (${phase})` : "",
      t.machine ?? "",
      transcripts[t.id] ?? "",
      utc(t.started),
      utc(t.ended),
    ];
    rows.push(`| ${cells.join(" | ")} |`);
  }
  return rows;
}

function decisionLines(ds: Decision[]): string[] {
  if (!ds.length) return ["(none)"];
  return ds.map(
    (d) =>
      `- ${utc(d.created)} [${d.kind}] ${d.taskId ? `task ${d.taskId}: ` : ""}${one(d.question, 300)} → ${d.state}${d.answer ? `: ${one(d.answer, 300)}` : ""}${d.answeredBy ? ` (by ${d.answeredBy}, ${utc(d.answered)})` : ""}`,
  );
}

/** The app log's lines from `from` on (ISO times sort as text). */
export function logWindow(text: string, from: number, to: number | null): string[] {
  const a = new Date(from).toISOString();
  const b = to ? new Date(to).toISOString() : null;
  const lines = text.split("\n").filter((l) => {
    const at = l.slice(0, 24);
    if (!/^\d{4}-\d\d-\d\dT/.test(at)) return false;
    return at >= a && (!b || at <= b);
  });
  return lines.slice(-LOG_KEEP);
}

export async function diagnosticsText(deps: DiagnosticsDeps, runId: string): Promise<string> {
  const run: Run | undefined = deps.store.run(runId);
  if (!run) throw new Error(`There is no run ${runId}.`);
  const now = (deps.now ?? Date.now)();
  const [tasks, decisions, events, posts] = await Promise.all([
    deps.store.tasks(runId),
    deps.store.decisions(runId, false),
    allEvents(deps, runId),
    allPosts(deps, runId),
  ]);
  const settings = runSettings(run.settings);
  const { transcripts, usage, ...rest } = settings;

  const head = [
    `# Diagnostics: run ${run.id}`,
    "",
    `Written ${utc(now)}. Times are UTC, as in the app log.`,
    "",
    "## The run",
    "",
    `- project: ${run.projectId}`,
    `- state: ${run.state}${run.resumeTo ? ` (resumes to ${run.resumeTo})` : ""}`,
    `- started: ${utc(run.started)}; ended: ${utc(run.ended)}${run.endReason ? ` (${run.endReason})` : ""}`,
    `- stop when done: ${run.stopWhenDone}`,
    `- API spend: $${run.spentUsd.toFixed(2)}`,
    `- orchestrator thread: ${run.threadId ?? "—"}; before it: ${run.pastThreads.join(", ") || "—"}`,
    `- brief: ${one(run.brief, 2000)}`,
    `- usage: ${json(usage)}`,
    `- settings: ${json(rest)}`,
    "",
    "## Tasks",
    "",
    ...taskTable(tasks, transcripts, deps.session),
    "",
    "## Decisions",
    "",
    ...decisionLines(decisions),
    "",
  ];

  // The timeline: posts and events by time (posts first at the same ms: the feed
  // line usually comes before the event it causes).
  const entries: { at: number; order: number; text: string }[] = [
    ...posts.map((p) => ({ at: p.at, order: 0, text: `post ${p.kind} by ${p.author}${p.taskId ? ` (task ${p.taskId})` : ""}: ${one(p.body)}` })),
    ...events.map((e) => ({ at: e.at, order: 1, text: eventLine(e) })),
  ].sort((a, b) => a.at - b.at || a.order - b.order);
  let timeline = entries.map((e) => `- ${utc(e.at)} ${e.text}`);

  let log: string[] = [];
  let logWhere = "";
  if (deps.appLog) {
    try {
      const [where, text] = await deps.appLog(LOG_READ);
      logWhere = where;
      log = logWindow(text, run.started - LOG_BEFORE_MS, run.ended);
    } catch (e) {
      log = [`(the app log wasn't read: ${e instanceof Error ? e.message : String(e)})`];
    }
  }
  const tail = [
    "",
    "## The app log",
    "",
    ...(deps.appLog
      ? [`From ${logWhere || "the app's logs folder"}, the lines from the run's time${log.length >= LOG_KEEP ? ` (the last ${LOG_KEEP})` : ""}:`, "", "```", ...(log.length ? log : ["(none)"]), "```"]
      : ["(not available here)"]),
    "",
  ];

  // Fit the folder's limit: the timeline's oldest lines go first.
  const bytes = new TextEncoder();
  const size = (t: string[]) => bytes.encode([...head, "## Timeline", "", ...t, ...tail].join("\n")).length;
  let cut = 0;
  while (timeline.length && size(timeline) > MAX_BYTES) {
    const drop = Math.max(1, Math.ceil(timeline.length / 10));
    timeline = timeline.slice(drop);
    cut += drop;
  }
  const note = cut ? [`(the first ${cut} lines are cut, to fit the run folder's file limit)`, ""] : [];
  return [...head, `## Timeline (${entries.length} entries)`, "", ...note, ...timeline, ...tail].join("\n");
}

/** Write the run's diagnostics file; its path. */
export async function writeDiagnostics(deps: DiagnosticsDeps, runId: string): Promise<string> {
  return deps.write(runId, DIAGNOSTICS, await diagnosticsText(deps, runId));
}
