// A run's numbers (autonomous plan AM7.1): what to measure before trusting it,
// read from what the run already records.
//
// - **Escalations versus self-decisions:** the decisions put to you (answered,
//   defaulted, withdrawn or still open) against the ones the orchestrator settled
//   itself (its `decided` posts, and a permission Workbench answered without you,
//   AM7.4). Defaults nobody answered are counted apart.
// - **Overrules:** your replies that overruled a decision (`overrule` posts).
// - **Landed tasks an hour:** over the hours the run was on (running or
//   finishing), its stops left out.
// - **Tokens and $ by layer:** the run's usage tally (`usage.ts`).
// - **Rotations:** how many times its thread was replaced.
// - **Idle worker-minutes:** while the run was on, the minutes its chosen workers
//   weren't all busy, a task's worker counted busy from its start to its end.
//   Apart from them, **waiting worker-minutes**: the minutes workers sat on a
//   decision of theirs.

import type { Decision, Post, Run, Task } from "../ipc/autonomous";
import { allPosts } from "./rotation";
import type { RunSettings } from "./settings";
import { CLOSED_LINE, NOBODY_ANSWERED, STATE_LINES, type RunStore } from "./store";
import { LAYERS, type Layer, type LayerUsage, type RunUsage } from "./usage";

export interface RunMetrics {
  /** Hours the run was on, its stops left out. */
  hours: number;
  /** Decisions put to you, and how they ended. */
  escalations: { total: number; answered: number; defaulted: number; withdrawn: number; open: number };
  /** Decisions the orchestrator settled itself. */
  selfDecisions: number;
  overrules: number;
  tasks: { total: number; landed: number; dropped: number; failed: number; elsewhere: number; landedElsewhere: number };
  landedPerHour: number | null;
  rotations: number;
  idleWorkerMinutes: number;
  waitingWorkerMinutes: number;
  usage: RunUsage;
  /** The run's API spend on the ledger (the orchestrator's, as the daily cap counts it). */
  spentUsd: number;
}

/** Decision kinds a worker waits on. */
const WORKER_WAITS = new Set<Decision["kind"]>(["worker_question", "permission", "landing", "machine"]);

// The app closing pauses a run too, with its own line.
const STATE_OF = new Map<string, Run["state"]>([...Object.entries(STATE_LINES).map(([state, line]) => [line, state as Run["state"]] as const), [CLOSED_LINE, "paused"]]);

/** The spans the run was on (running or finishing), from its state posts. */
export function onSpans(run: Pick<Run, "started" | "ended">, posts: readonly Pick<Post, "kind" | "body" | "at">[], now: number): [number, number][] {
  const end = run.ended ?? now;
  const changes = posts
    .filter((p) => p.kind === "state" && STATE_OF.has(p.body))
    .map((p) => [p.at, STATE_OF.get(p.body)!] as const)
    .sort((a, b) => a[0] - b[0]);
  const spans: [number, number][] = [];
  let from: number | null = run.started;
  for (const [at, state] of changes) {
    const on = state === "running" || state === "finishing";
    if (on && from === null) from = at;
    else if (!on && from !== null) {
      if (at > from) spans.push([from, Math.min(at, end)]);
      from = null;
    }
  }
  if (from !== null && end > from) spans.push([from, end]);
  return spans;
}

/** Minutes, over `spans`, that fewer than `workers` of the intervals were open. */
function idleMinutes(spans: readonly [number, number][], busy: readonly [number, number][], workers: number): number {
  let idle = 0;
  for (const [a, b] of spans) {
    const points = new Set<number>([a, b]);
    for (const [s, e] of busy) {
      if (s > a && s < b) points.add(s);
      if (e > a && e < b) points.add(e);
    }
    const xs = [...points].sort((x, y) => x - y);
    for (let i = 0; i + 1 < xs.length; i++) {
      const mid = (xs[i] + xs[i + 1]) / 2;
      const n = busy.filter(([s, e]) => s <= mid && mid < e).length;
      idle += Math.max(0, workers - n) * (xs[i + 1] - xs[i]);
    }
  }
  return idle / 60_000;
}

export function runMetrics(
  run: Pick<Run, "started" | "ended" | "spentUsd">,
  settings: Pick<RunSettings, "workers" | "rotations" | "usage">,
  tasks: readonly Pick<Task, "state" | "started" | "ended" | "machine">[],
  decisions: readonly Pick<Decision, "kind" | "state" | "answeredBy" | "taskId" | "created" | "answered" | "updated">[],
  posts: readonly Pick<Post, "kind" | "author" | "body" | "at">[],
  now: number,
): RunMetrics {
  const end = run.ended ?? now;
  const spans = onSpans(run, posts, now);
  const hours = spans.reduce((n, [a, b]) => n + (b - a), 0) / 3_600_000;

  const escalated = decisions.filter((d) => !(d.state === "answered" && d.answeredBy === "orchestrator"));
  const escalations = {
    total: escalated.length,
    answered: escalated.filter((d) => d.state === "answered").length,
    defaulted: escalated.filter((d) => d.state === "defaulted").length,
    withdrawn: escalated.filter((d) => d.state === "withdrawn").length,
    open: escalated.filter((d) => d.state === "open").length,
  };
  // The orchestrator's, and Workbench's own (a permission it answered: AM7.4), but
  // not the defaults nobody answered.
  const selfDecisions = posts.filter((p) => p.kind === "decided" && (p.author === "orchestrator" || !p.body.endsWith(NOBODY_ANSWERED))).length;
  const overrules = posts.filter((p) => p.kind === "overrule").length;

  const landed = tasks.filter((t) => t.state === "landed");
  const elsewhere = tasks.filter((t) => t.machine);
  const busy = tasks.filter((t) => t.started !== null).map((t) => [t.started!, Math.min(t.ended ?? end, end)] as [number, number]);

  const waiting = decisions
    .filter((d) => d.taskId && WORKER_WAITS.has(d.kind))
    .reduce((n, d) => n + Math.max(0, (d.answered ?? (d.state === "open" ? end : d.updated)) - d.created), 0);

  return {
    hours,
    escalations,
    selfDecisions,
    overrules,
    tasks: {
      total: tasks.length,
      landed: landed.length,
      dropped: tasks.filter((t) => t.state === "dropped").length,
      failed: tasks.filter((t) => t.state === "failed").length,
      elsewhere: elsewhere.length,
      landedElsewhere: elsewhere.filter((t) => t.state === "landed").length,
    },
    landedPerHour: hours > 0 ? landed.length / hours : null,
    rotations: settings.rotations,
    idleWorkerMinutes: idleMinutes(spans, busy, settings.workers),
    waitingWorkerMinutes: waiting / 60_000,
    usage: settings.usage,
    spentUsd: run.spentUsd,
  };
}

const LAYER_WORDS: Record<Layer, string> = {
  orchestrator: "orchestrator (API)",
  subscription: "orchestrator (subscription)",
  shepherd: "shepherds",
};

const k = (n: number) => (n >= 1_000_000 ? `${(n / 1_000_000).toFixed(2)}M` : n >= 1000 ? `${Math.round(n / 1000)}K` : `${Math.round(n)}`);
const usd = (n: number) => `$${n.toFixed(2)}`;
const pct = (a: number, b: number) => (b ? `${Math.round((a / b) * 100)}%` : "–");

/** One layer's line, or null when it did nothing. */
function layerLine(layer: Layer, u: LayerUsage | undefined): string | null {
  if (!u || !u.calls) return null;
  if (layer === "subscription") return `- ${LAYER_WORDS[layer]}: ${u.calls} turn${u.calls === 1 ? "" : "s"} (not metered)`;
  return `- ${LAYER_WORDS[layer]}: ${u.calls} call${u.calls === 1 ? "" : "s"}, ${k(u.input)} in, ${k(u.cacheRead)} cache read, ${k(u.cacheWrite)} cache write, ${k(u.output)} out: ${usd(u.usd)}`;
}

/** The numbers as markdown, for the report and the history. */
export function metricsText(m: RunMetrics): string {
  const decided = m.escalations.total + m.selfDecisions;
  const e = m.escalations;
  const ended = [e.answered && `${e.answered} answered`, e.defaulted && `${e.defaulted} defaulted`, e.withdrawn && `${e.withdrawn} withdrawn`, e.open && `${e.open} open`].filter(Boolean);
  const layers = LAYERS.map((l) => layerLine(l, m.usage[l])).filter((x): x is string => !!x);
  const apiUsd = LAYERS.reduce((n, l) => n + (m.usage[l]?.usd ?? 0), 0);
  const t = m.tasks;
  return [
    `- On for ${m.hours.toFixed(1)} h`,
    `- Tasks: ${t.landed} landed of ${t.total}${t.dropped ? `, ${t.dropped} dropped` : ""}${t.failed ? `, ${t.failed} failed` : ""}${m.landedPerHour !== null ? `; ${m.landedPerHour.toFixed(2)} landed an hour` : ""}`,
    ...(t.elsewhere ? [`- On other machines: ${t.elsewhere} task${t.elsewhere === 1 ? "" : "s"}, ${t.landedElsewhere} landed home`] : []),
    `- Decisions: ${e.total} put to you${ended.length ? ` (${ended.join(", ")})` : ""}, ${m.selfDecisions} settled by the orchestrator: ${pct(e.total, decided)} escalated`,
    `- Overrules: ${m.overrules}${m.selfDecisions ? ` (${pct(m.overrules, m.selfDecisions)} of its own decisions)` : ""}`,
    `- Rotations: ${m.rotations}`,
    `- Worker-minutes idle: ${Math.round(m.idleWorkerMinutes)}; waiting on a decision: ${Math.round(m.waitingWorkerMinutes)}`,
    `- Thinking: ${usd(apiUsd)} on the API${layers.length ? "" : " (nothing metered)"}`,
    ...layers.map((l) => `  ${l}`),
    "- Workers: on the subscription, not metered",
  ].join("\n");
}

/** The run's numbers now, read from its record. */
export async function runNumbers(
  store: Pick<RunStore, "run" | "settings" | "tasks" | "decisions" | "posts">,
  runId: string,
  now: number,
): Promise<RunMetrics | null> {
  const run = store.run(runId);
  if (!run) return null;
  const [tasks, decisions, posts] = await Promise.all([store.tasks(runId), store.decisions(runId, false), allPosts(store, runId)]);
  return runMetrics(run, store.settings(runId), tasks, decisions, posts, now);
}

/** At the run's end: its numbers in the feed and under the report's `## Numbers`. */
export async function recordNumbers(
  store: Pick<RunStore, "run" | "settings" | "tasks" | "decisions" | "posts" | "post">,
  files: { read(runId: string, name: string): Promise<string | null>; write(runId: string, name: string, text: string): Promise<string> },
  report: string,
  runId: string,
  now: number,
): Promise<void> {
  const m = await runNumbers(store, runId, now);
  if (!m) return;
  const text = metricsText(m);
  await store.post({ runId, kind: "numbers", author: "system", body: text });
  const was = await files.read(runId, report).catch(() => null);
  if (was !== null && !/^## Numbers$/m.test(was)) await files.write(runId, report, `${was.trimEnd()}\n\n## Numbers\n\n${text}\n`);
}
