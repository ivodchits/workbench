// The briefing a new orchestrator thread starts from (autonomous plan AM3.2, AM5.1):
// built by code from the run's record, never by a model's summary, so a new
// thread loses nothing that was written down when it happened.
//
// What it carries:
// - the brief, verbatim;
// - **your standing instructions**, verbatim however old: the posts of yours the
//   orchestrator kept with `keep_instruction`;
// - **every overrule**: the decision and your words;
// - **your other words**, verbatim, newest first up to a budget (`search_run`
//   finds the rest);
// - the board (every task's state, and where its work is), the open decisions;
// - the feed's latest posts, the notebook's tail (the handoff is its newest
//   entry), and the docs index.

import type { Decision, Post, Run, Task } from "../ipc/autonomous";
import { overrules } from "./inbox";
import type { ProjectFacts } from "./pump";

/** The feed's latest posts the briefing carries. */
export const BRIEFING_POSTS = 30;
/** The notebook's tail the briefing carries, in characters. */
export const BRIEFING_NOTEBOOK = 12_000;
/** Your words beyond the standing ones and the overrules, in characters. */
export const BRIEFING_YOURS = 30_000;
/** One standing instruction, at most. */
const STANDING_TEXT = 4000;

export interface RunRecord {
  tasks: readonly Task[];
  decisions: readonly Decision[];
  /** Every post of the run, in any order. */
  posts: readonly Post[];
  notebook: string | null;
  /** Your posts kept as standing instructions. */
  standing: readonly number[];
  /** The names of the machines its tasks are on (AM6.4), by fleet id. */
  machines?: Readonly<Record<string, string>>;
}

const cut = (s: string, n: number) => (s.length > n ? `${s.slice(0, n)}…` : s);
/** Text placed inside a tag can't close it. */
const fence = (s: string, tag: string) => s.replace(new RegExp(`</\\s*${tag}`, "gi"), `</${tag}_`);
const clock = (ms: number) => {
  const d = new Date(ms);
  return `${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")} ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
};
const oldestFirst = (a: Post, b: Post) => a.at - b.at || a.id - b.id;
const words = (p: Post, max: number) => `<user_message post="${p.id}">\n${fence(cut(p.body, max), "user_message")}\n</user_message>`;
const taskOf = (tasks: readonly Task[], id: string | null) => (id ? tasks.find((t) => t.id === id) : undefined);
const taskWord = (tasks: readonly Task[], id: string | null) => {
  const t = taskOf(tasks, id);
  return t ? `task "${t.title}" (${t.id})` : id ? `task ${id}` : "";
};

const BOARD_ORDER: Record<Task["state"], number> = { running: 0, blocked: 1, landing: 2, queued: 3, failed: 4, landed: 5, dropped: 6 };

function board(tasks: readonly Task[], machines: Readonly<Record<string, string>> = {}): string {
  if (!tasks.length) return "The board is empty.";
  const rows = [...tasks]
    .sort((a, b) => BOARD_ORDER[a.state] - BOARD_ORDER[b.state] || a.ord - b.ord)
    .map((t) => {
      // A task the user put on another machine stays there (AM6.4).
      const on = t.machine && `on ${machines[t.machine] ?? `machine ${t.machine}`} (the user's choice)`;
      const where = [on, t.slot && `slot ${t.slot}`, t.branch && `branch ${t.branch}`, t.session && `session ${t.session}`].filter(Boolean).join(", ");
      const body = t.state === "landed" || t.state === "dropped" ? "" : t.body.trim() ? `\n  ${cut(t.body.trim().replace(/\s*\n\s*/g, " "), 500)}` : "";
      return `- [${t.state}] "${t.title}" (${t.id}, from the ${t.source})${where ? ` — ${where}` : ""}${body}`;
    });
  return `The board (${tasks.length} task${tasks.length === 1 ? "" : "s"}):\n${rows.join("\n")}`;
}

function openDecisions(decisions: readonly Decision[], tasks: readonly Task[]): string {
  const open = decisions.filter((d) => d.state === "open");
  if (!open.length) return "No decision is waiting on the user.";
  const rows = open.map((d) => {
    const t = taskOf(tasks, d.taskId);
    const opts = d.options.length ? ` Options: ${d.options.map((o) => o.label).join(" / ")}.` : "";
    const def = d.defaultOption ? ` Default: ${d.defaultOption}${d.due ? ` at ${clock(d.due)}` : ""}.` : "";
    return `- ${d.id} (${d.kind}${t ? `, task "${t.title}"` : ""}): ${cut(d.question, 400)}${opts}${def}`;
  });
  return `Decisions waiting on the user:\n${rows.join("\n")}`;
}

/** Your posts the orchestrator kept: verbatim, every one. */
function standing(record: RunRecord): string | null {
  const kept = record.posts.filter((p) => record.standing.includes(p.id) && p.author === "you").sort(oldestFirst);
  if (!kept.length) return null;
  return `The user's standing instructions (you kept them with keep_instruction; they hold until the user says otherwise, then drop_instruction):\n${kept
    .map((p) => `[${clock(p.at)}] post ${p.id}${p.taskId ? ` · ${taskWord(record.tasks, p.taskId)}` : ""}:\n${words(p, STANDING_TEXT)}`)
    .join("\n")}`;
}

/** Every overrule: the decision it overruled and the user's words. */
function overruled(record: RunRecord, byId: Map<number, Post>): string | null {
  const rows = record.posts
    .filter((p) => p.author === "you" && p.replyTo != null && byId.has(p.replyTo) && overrules(byId.get(p.replyTo)!))
    .sort(oldestFirst)
    .map((p) => {
      const d = byId.get(p.replyTo!)!;
      const t = taskWord(record.tasks, d.taskId ?? p.taskId);
      return `- [${clock(p.at)}]${t ? ` ${t}:` : ""} ${d.author === "orchestrator" ? "your" : "a default's"} decision (post ${d.id}) "${cut(d.body.replace(/\s*\n\s*/g, " "), 300)}" was overruled (post ${p.id}):\n${words(p, 2000)}`;
    });
  return rows.length ? `The user overruled these decisions; their word holds:\n${rows.join("\n")}` : null;
}

/** The rest of what the user wrote, newest first within the budget, shown oldest first. */
function yourWords(record: RunRecord, shown: Set<number>): string | null {
  const rest = record.posts.filter((p) => p.author === "you" && p.kind !== "brief" && !shown.has(p.id)).sort(oldestFirst);
  if (!rest.length) return null;
  const kept: Post[] = [];
  let used = 0;
  for (const p of [...rest].reverse()) {
    const n = Math.min(p.body.length, 2000) + 60;
    if (used + n > BRIEFING_YOURS && kept.length) break;
    kept.unshift(p);
    used += n;
  }
  const left = rest.length - kept.length;
  const rows = kept.map((p) => {
    const head = `[${clock(p.at)}] post ${p.id}${p.replyTo ? ` (reply to ${p.replyTo})` : ""}${p.taskId ? ` · ${taskWord(record.tasks, p.taskId)}` : ""} · ${p.kind}${p.media.length ? ` · ${p.media.length} file${p.media.length === 1 ? "" : "s"}` : ""}`;
    return `${head}:\n${words(p, 2000)}`;
  });
  return `Everything else the user wrote in this run, oldest first${left ? ` (${left} older message${left === 1 ? " is" : "s are"} left out: search_run finds them)` : ""}:\n${rows.join("\n")}`;
}

function feed(posts: readonly Post[]): string {
  if (!posts.length) return "The feed is empty.";
  const latest = [...posts].sort(oldestFirst).slice(-BRIEFING_POSTS);
  const rows = latest.map((p) => {
    const head = `[${clock(p.at)}] post ${p.id}${p.replyTo ? ` (reply to ${p.replyTo})` : ""}${p.taskId ? ` · task ${p.taskId}` : ""} · ${p.kind}`;
    return p.author === "you" ? `${head}, the user wrote (above)` : `${head}, by ${p.author === "orchestrator" ? "you" : "Workbench"}: ${cut(p.body, 600)}`;
  });
  return `The feed's latest ${latest.length} posts, oldest first (older ones: search_run):\n${rows.join("\n")}`;
}

/** The first message of a new thread for a run already under way. */
export function briefingText(run: Run, project: ProjectFacts | null, record: RunRecord, why: string): string {
  const notebook = record.notebook?.trim();
  const byId = new Map(record.posts.map((p) => [p.id, p]));
  const keptIds = new Set(record.standing);
  const overruleIds = new Set(record.posts.filter((p) => p.author === "you" && p.replyTo != null && byId.has(p.replyTo) && overrules(byId.get(p.replyTo)!)).map((p) => p.id));
  const docs = project?.docs.length
    ? `The project's docs (read what you need with read_project_file):\n${project.docs.map((p) => `- ${p}`).join("\n")}`
    : "The project has no docs index (no tracked markdown files).";
  return [
    `This is the run ${run.id}${project ? ` on the project "${project.name}" (${project.root})` : ""}, already under way. You continue it in a new thread: ${why}. Nothing of the previous thread carries over but the run's record below, which is complete for what matters (the user's words, the board, the decisions, the feed, your notebook). Don't redo work the record shows done.`,
    `The brief, as the user wrote it:\n<user_message>\n${fence(run.brief, "user_message")}\n</user_message>`,
    run.stopWhenDone
      ? "It stops when the brief is done: no work beyond it, and finish_run once its tasks have landed."
      : "It goes on past the brief: once the brief's tasks are done, the project's plans and your proposals come next.",
    standing(record),
    overruled(record, byId),
    yourWords(record, new Set([...keptIds, ...overruleIds])),
    board(record.tasks, record.machines),
    openDecisions(record.decisions, record.tasks),
    feed(record.posts),
    notebook
      ? `Your notebook (notebook.md)${notebook.length > BRIEFING_NOTEBOOK ? ", its latest part" : ""}; a handoff you wrote is its newest entry:\n${notebook.length > BRIEFING_NOTEBOOK ? `…${notebook.slice(-BRIEFING_NOTEBOOK)}` : notebook}`
      : "Your notebook is empty.",
    docs,
    "Carry on from here: act on the events below, if any; run_state has the numbers.",
  ]
    .filter((x): x is string => !!x)
    .join("\n\n");
}
