// The history panel's pure parts (AM6.1): the board's rows, how each decision ended,
// and the run folder's files named for people.

import type { RunHistory } from "../../autonomous/history";
import type { Decision, Task } from "../../ipc/autonomous";

export interface BoardRow {
  task: Task;
  /** Where its work is, when it didn't land: its branch and slot, and its machine
   *  when that isn't home. */
  where: string | null;
  /** The machine it ran on, by name, when the run used more than one (AM6.6). */
  machine: string | null;
  /** That machine's fleet id (null: home): its transcript is read there. */
  machineId: string | null;
  /** Its worker's decisions log in the run folder, when there is one. */
  log: string | null;
  /** Its worker's transcript (a Claude Code session id). */
  transcript: string | null;
  /** Its worker's session is still in the dock. */
  open: boolean;
}

const STATE_ORDER: Record<Task["state"], number> = { running: 0, blocked: 0, landing: 0, queued: 1, failed: 2, landed: 3, dropped: 4 };

/** The board in its order (what's left first, then what landed, then what was
 *  dropped), each with its log, transcript and where its work is. */
export function boardRows(tasks: readonly Task[], history: RunHistory | undefined): BoardRow[] {
  const files = new Set(history?.files ?? []);
  const workers = new Map((history?.workers ?? []).map((w) => [w.taskId, w]));
  const names = history?.machines ?? {};
  const several = tasks.some((t) => t.machine);
  const nameOf = (t: Task) => (t.machine ? (names[t.machine] ?? "another machine") : several ? (names[""] ?? "home") : null);
  return [...tasks]
    .sort((a, b) => STATE_ORDER[a.state] - STATE_ORDER[b.state] || a.ord - b.ord || a.created - b.created)
    .map((task) => {
      const w = workers.get(task.id);
      const log = `decisions/${task.id}.md`;
      const machine = nameOf(task);
      return {
        task,
        where:
          task.state !== "landed" && task.state !== "dropped" && task.branch && task.slot
            ? `${task.branch} in ${task.slot}${task.machine ? ` on ${machine}` : ""}`
            : null,
        machine,
        machineId: task.machine ?? null,
        log: files.has(log) ? log : null,
        transcript: w?.transcript ?? null,
        open: Boolean(w?.instance),
      };
    });
}

/** How a decision ended, in a line. */
export function decisionOutcome(d: Decision): string {
  const answer = d.answer?.trim();
  switch (d.state) {
    case "answered":
      return `${d.answeredBy === "orchestrator" ? "the run decided" : "you answered"}${answer ? `: ${answer}` : ""}`;
    case "defaulted":
      return `nobody answered; ${answer ? `"${answer}"` : "its default"} applied`;
    case "withdrawn":
      return "withdrawn: it no longer mattered";
    case "open":
      return "still open when the run ended";
  }
}

export interface FileEntry {
  name: string;
  label: string;
}

/** The run folder's files, the report and the notebook first, each named for
 *  people: a task's log and plan by its title. */
export function fileEntries(files: readonly string[], tasks: readonly Task[]): FileEntry[] {
  const title = (id: string) => tasks.find((t) => t.id === id)?.title ?? id;
  const rank = (n: string) => (n === "report.md" ? 0 : n === "notebook.md" ? 1 : n.startsWith("improvement-") ? 2 : n.startsWith("decisions/") ? 3 : n.startsWith("plans/") ? 4 : 5);
  const label = (n: string): string => {
    if (n === "report.md") return "the final report";
    if (n === "notebook.md") return "the orchestrator's notebook";
    if (n === "diagnostics.md") return "diagnostics (for finding problems)";
    const m = /^(decisions|plans)\/(.+)\.md$/.exec(n);
    if (m) return `${m[1] === "decisions" ? "decisions log" : "plan"} · ${title(m[2])}`;
    const r = /^improvement-(\d{4}-\d{2}-\d{2})\.md$/.exec(n);
    if (r) return `improvement review · ${r[1]}`;
    return n;
  };
  return [...files].sort((a, b) => rank(a) - rank(b) || a.localeCompare(b)).map((name) => ({ name, label: label(name) }));
}
