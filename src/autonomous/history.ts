// A past run read back (autonomous plan AM6.1). The feed and the board come with
// the run's snapshot as they always did; the history adds what only a finished run
// needs, gathered here on Duck's side and sent as `auto.history`:
//
// - **Every decision**, closed ones too, with how it ended and who answered.
// - **The run folder's files:** the report, the notebook, each worker's decisions
//   log, the plans and the improvement reviews' findings, each read on request
//   (`auto.file`).
// - **Each worker's transcript:** its Claude Code session id. A worker's session
//   can be closed long after its run, so the id is recorded on the run
//   (`settings.transcripts`) whenever one of its tasks changes, and when the run
//   turns off (`recordTranscripts`).
// - **Which media are gone:** a post's or a decision's file that's no longer on
//   disk shows as gone rather than failing when opened.
// - **Each task's machine** (AM6.6), by name, for a task that ran on another
//   machine than the run's home; its worker's transcript is read there.
// - **Its numbers** (AM7.1, `metrics.ts`): escalations, overrules, landed tasks an
//   hour, what its thinking cost by layer, rotations, idle worker-minutes.

import type { StoredFile } from "../ipc/assistant";
import type { Decision, Post, Run, Task } from "../ipc/autonomous";
import { runMetrics, type RunMetrics } from "./metrics";
import type { RunStore } from "./store";
import { failed } from "./trace";

export interface WorkerRecord {
  taskId: string;
  /** The worker's session while it's still in the dock. */
  instance: string | null;
  /** Its transcript (the Claude Code session id), when known. */
  transcript: string | null;
  /** The machine it ran on (its fleet id), when not the run's home: its
   *  transcript is on that machine's disk. */
  machine: string | null;
}

export interface RunHistory {
  runId: string;
  /** Every decision of the run, oldest first. */
  decisions: Decision[];
  /** The run folder's files, by name (`report.md`, `decisions/<task>.md`, …). */
  files: string[];
  /** The tasks that had a worker. */
  workers: WorkerRecord[];
  /** The ids of the media of the run's posts and decisions that are no longer on disk. */
  gone: string[];
  /** The names of the machines its tasks ran on besides home, by fleet id, and
   *  home's under "". */
  machines: Record<string, string>;
  /** Its numbers (AM7.1); none from a Duck before it. */
  metrics?: RunMetrics;
}

export interface HistoryDeps {
  store: Pick<RunStore, "run" | "tasks" | "decisions" | "posts" | "settings">;
  files: { list(runId: string): Promise<string[]> };
  /** The session `instanceId` while it's in the dock: its current transcript. */
  session(instanceId: string): { transcript: string | null } | null;
  /** Of these stored files (id, name), the ids still on disk. */
  present(files: [string, string][]): Promise<string[]>;
  /** A machine's name by its fleet id, when it's one of the user's now. */
  machineName?(id: string): string | null;
  now?(): number;
}

/** Posts read per page while looking for media. */
const PAGE = 200;

/** The stored files among a post's or a decision's media. */
export function storedFiles(media: readonly unknown[]): StoredFile[] {
  return (media as Partial<StoredFile>[]).filter((m): m is StoredFile => !!m && typeof m.id === "string" && typeof m.name === "string");
}

async function allPosts(store: HistoryDeps["store"], runId: string): Promise<Post[]> {
  const out: Post[] = [];
  let before: number | null = null;
  for (;;) {
    const page = await store.posts(runId, before, PAGE);
    out.unshift(...page);
    if (page.length < PAGE) return out;
    before = page[0].id;
  }
}

/** Each task's worker: its session if it's still there, and its transcript. */
export function workersOf(tasks: readonly Task[], recorded: Readonly<Record<string, string>>, session: HistoryDeps["session"]): WorkerRecord[] {
  return tasks
    .filter((t) => t.session || recorded[t.id])
    .map((t) => {
      const live = t.session ? session(t.session) : null;
      return { taskId: t.id, instance: live ? t.session : null, transcript: live?.transcript ?? recorded[t.id] ?? null, machine: t.machine ?? null };
    });
}

export async function runHistory(deps: HistoryDeps, runId: string): Promise<RunHistory> {
  const { store } = deps;
  const run = store.run(runId);
  if (!run) throw new Error(`There is no run ${runId}.`);
  const [tasks, decisions, posts, files] = await Promise.all([
    store.tasks(runId),
    store.decisions(runId, false),
    allPosts(store, runId),
    deps.files.list(runId).catch(() => [] as string[]),
  ]);
  const media = new Map<string, string>();
  for (const m of [...posts, ...decisions].flatMap((x) => storedFiles(x.media))) media.set(m.id, m.name);
  const present = media.size ? new Set(await deps.present([...media]).catch(() => [...media.keys()])) : new Set<string>();
  const settings = store.settings(runId);
  const machines: Record<string, string> = {};
  if (settings.home) machines[""] = settings.home.name;
  for (const t of tasks) if (t.machine) machines[t.machine] = deps.machineName?.(t.machine) ?? "another machine";
  return {
    runId,
    machines,
    decisions: [...decisions].sort((a, b) => a.created - b.created),
    files,
    workers: workersOf(tasks, settings.transcripts, deps.session),
    gone: [...media.keys()].filter((id) => !present.has(id)),
    metrics: runMetrics(run, settings, tasks, decisions, posts, deps.now?.() ?? Date.now()),
  };
}

/** Keep each worker's transcript on its run: when one of its tasks changes, and
 *  for every task when the run turns off. Returns the stop. */
export function recordTranscripts(store: RunStore, transcriptOf: (instanceId: string) => string | null): () => void {
  const states = new Map<string, Run["state"]>();
  let chain = Promise.resolve();
  const record = (runId: string, tasks: readonly Task[]) => {
    chain = chain
      .then(async () => {
        if (!store.run(runId)) return;
        const have = store.settings(runId).transcripts;
        const add: Record<string, string> = {};
        for (const t of tasks) {
          const id = t.session ? transcriptOf(t.session) : null;
          if (id && have[t.id] !== id) add[t.id] = id;
        }
        if (Object.keys(add).length) await store.setSettings(runId, (now) => ({ transcripts: { ...now.transcripts, ...add } }));
      })
      .catch(failed(runId, "a worker's transcript wasn't recorded"));
  };
  return store.subscribe((c) => {
    if (c.kind === "task") record(c.task.runId, [c.task]);
    else if (c.kind === "run") {
      const was = states.get(c.run.id);
      states.set(c.run.id, c.run.state);
      if (c.run.state === "off" && was !== "off")
        void store.tasks(c.run.id).then((tasks) => record(c.run.id, tasks), () => {});
    }
  });
}
