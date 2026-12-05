// Moving an autonomous run's orchestrator to a new thread (autonomous plan AM3.2,
// grown into AM5.1's rotation). The new thread's first message is a briefing built
// by code from the run's record (never a model's summary): the brief verbatim, the
// run's terms, the board, the open decisions, the feed's latest posts, the
// notebook and the docs index. The old thread's context isn't carried: what
// matters was written to the record when it happened.
//
// AM3.2 uses it to move between brains (the daily cap, your override); AM5.1 adds
// the refresh at the token threshold, the handoff note and `search_run`.

import type { Decision, Post, Run, Task } from "../ipc/autonomous";
import type { ProjectFacts } from "./pump";

/** The feed's latest posts the briefing carries. */
export const BRIEFING_POSTS = 30;
/** The notebook's tail the briefing carries, in characters. */
export const BRIEFING_NOTEBOOK = 12_000;

export interface RunRecord {
  tasks: readonly Task[];
  decisions: readonly Decision[];
  /** Newest first, as the store pages them. */
  posts: readonly Post[];
  notebook: string | null;
}

const cut = (s: string, n: number) => (s.length > n ? `${s.slice(0, n)}…` : s);
/** Text placed inside a tag can't close it. */
const fence = (s: string, tag: string) => s.replace(new RegExp(`</\\s*${tag}`, "gi"), `</${tag}_`);
const clock = (ms: number) => {
  const d = new Date(ms);
  return `${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")} ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
};

const BOARD_ORDER: Record<Task["state"], number> = { running: 0, blocked: 1, landing: 2, queued: 3, failed: 4, landed: 5, dropped: 6 };

function board(tasks: readonly Task[]): string {
  if (!tasks.length) return "The board is empty.";
  const rows = [...tasks]
    .sort((a, b) => BOARD_ORDER[a.state] - BOARD_ORDER[b.state] || a.ord - b.ord)
    .map((t) => {
      const where = [t.slot && `slot ${t.slot}`, t.branch && `branch ${t.branch}`, t.session && `session ${t.session}`].filter(Boolean).join(", ");
      const body = t.state === "landed" || t.state === "dropped" ? "" : t.body.trim() ? `\n  ${cut(t.body.trim().replace(/\s*\n\s*/g, " "), 500)}` : "";
      return `- [${t.state}] "${t.title}" (${t.id}, from the ${t.source})${where ? ` — ${where}` : ""}${body}`;
    });
  return `The board (${tasks.length} task${tasks.length === 1 ? "" : "s"}):\n${rows.join("\n")}`;
}

function openDecisions(decisions: readonly Decision[], tasks: readonly Task[]): string {
  const open = decisions.filter((d) => d.state === "open");
  if (!open.length) return "No decision is waiting on the user.";
  const rows = open.map((d) => {
    const t = d.taskId ? tasks.find((x) => x.id === d.taskId) : undefined;
    const opts = d.options.length ? ` Options: ${d.options.map((o) => o.label).join(" / ")}.` : "";
    const def = d.defaultOption ? ` Default: ${d.defaultOption}${d.due ? ` at ${clock(d.due)}` : ""}.` : "";
    return `- ${d.id} (${d.kind}${t ? `, task "${t.title}"` : ""}): ${cut(d.question, 400)}${opts}${def}`;
  });
  return `Decisions waiting on the user:\n${rows.join("\n")}`;
}

function feed(posts: readonly Post[]): string {
  if (!posts.length) return "The feed is empty.";
  const latest = [...posts].sort((a, b) => a.at - b.at || a.id - b.id).slice(-BRIEFING_POSTS);
  const rows = latest.map((p) => {
    const head = `[${clock(p.at)}] post ${p.id}${p.replyTo ? ` (reply to ${p.replyTo})` : ""}${p.taskId ? ` · task ${p.taskId}` : ""} · ${p.kind}`;
    return p.author === "you"
      ? `${head}, the user wrote:\n<user_message post="${p.id}">\n${fence(cut(p.body, 2000), "user_message")}\n</user_message>`
      : `${head}, by ${p.author === "orchestrator" ? "you" : "Workbench"}: ${cut(p.body, 600)}`;
  });
  return `The feed's latest ${latest.length} posts, oldest first (older ones are in the run's record):\n${rows.join("\n")}`;
}

/** The first message of a new thread for a run already under way. */
export function briefingText(run: Run, project: ProjectFacts | null, record: RunRecord, why: string): string {
  const notebook = record.notebook?.trim();
  const docs = project?.docs.length
    ? `The project's docs (read what you need with read_project_file):\n${project.docs.map((p) => `- ${p}`).join("\n")}`
    : "The project has no docs index (no tracked markdown files).";
  return [
    `This is the run ${run.id}${project ? ` on the project "${project.name}" (${project.root})` : ""}, already under way. You continue it in a new thread: ${why}. Nothing of the previous thread carries over but the run's record below, which is complete for what matters (the board, the decisions, the feed, your notebook). Don't redo work the record shows done.`,
    `The brief, as the user wrote it:\n<user_message>\n${fence(run.brief, "user_message")}\n</user_message>`,
    run.stopWhenDone
      ? "It stops when the brief is done: no work beyond it, and finish_run once its tasks have landed."
      : "It goes on past the brief: once the brief's tasks are done, the project's plans and your proposals come next.",
    board(record.tasks),
    openDecisions(record.decisions, record.tasks),
    feed(record.posts),
    notebook
      ? `Your notebook (notebook.md)${notebook.length > BRIEFING_NOTEBOOK ? ", its latest part" : ""}:\n${notebook.length > BRIEFING_NOTEBOOK ? `…${notebook.slice(-BRIEFING_NOTEBOOK)}` : notebook}`
      : "Your notebook is empty.",
    docs,
    "Carry on from here: act on the events below, if any; run_state has the numbers.",
  ].join("\n\n");
}
