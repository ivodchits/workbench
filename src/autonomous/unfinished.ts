// Unfinished work first (autonomous plan AM7.3): before a run starts something new
// by itself, it continues what was left half done, oldest first, as long as nobody
// is on it already.
//
// What counts as unfinished in a project:
// - **Plan steps** not ticked in a plan's tracker: the `- [ ]` items of the
//   "Progress" list of each `*-plan.md`, in their order;
// - **Branches** with commits the run's target hasn't (`git_unfinished`): work
//   that never landed.
//
// Each is "taken" when something is on it now: a task of a live run (any run on
// this project) or an open session, anywhere Duck sees sessions. A plan step is
// taken when its id is in that task's or session's title (or a live task's body),
// a branch when a session works on it or a live task's branch is it. Taken items
// are listed, never picked.
//
// The order is by age: a plan's steps carry the date the plan was first committed,
// a branch its tip's date. The oldest free item comes first; within a plan, its
// steps go in the tracker's order.

import type { SessionRef } from "../assistant/port";
import type { Task } from "../ipc/autonomous";
import type { Unfinished } from "../ipc/git";

/** Where plans are looked for. */
export const PLAN_PATHS = ["*-plan.md", "documentation/*-plan.md", "docs/*-plan.md"];

/** An unticked step of a plan's tracker. */
export interface PlanStepItem {
  plan: string;
  /** The step's id ("T1.4", "AM7.2"), when its line starts with one. */
  id: string | null;
  /** Its tracker line, without the box. */
  title: string;
}

/** A plan step's id: the line's first word, when it looks like one. */
export function stepId(title: string): string | null {
  const first = title.trim().split(/\s+/)[0] ?? "";
  return /^[A-Z][A-Za-z]{0,5}\d+(?:\.\d+)*[a-z]?$/.test(first) ? first : null;
}

/** The unticked steps of a plan's "Progress" list, in its order. A plan without
 *  that heading has none: its other checkboxes are notes, not a tracker. */
export function trackerSteps(text: string, plan: string): PlanStepItem[] {
  const lines = text.split(/\r?\n/);
  const at = lines.findIndex((l) => /^#{1,4}\s+Progress\b/i.test(l.trim()));
  if (at < 0) return [];
  const out: PlanStepItem[] = [];
  for (const line of lines.slice(at + 1)) {
    if (/^#{1,4}\s/.test(line.trim())) break;
    const m = /^\s*[-*]\s+\[ \]\s+(.+)$/.exec(line);
    if (!m) continue;
    const title = m[1].replace(/\s+/g, " ").trim();
    out.push({ plan, id: stepId(title), title });
  }
  return out;
}

/** One unfinished item, as the orchestrator reads it. */
export interface UnfinishedItem {
  kind: "plan step" | "branch";
  /** The step's line, or the branch's name. */
  what: string;
  plan?: string;
  id?: string;
  /** For a branch: its commits not in the target, and its last one. */
  ahead?: number;
  last?: string;
  /** How old it is: the plan's first commit, or the branch's tip (epoch s). */
  since: number | null;
  /** Who's on it now, when someone is: it's never picked. */
  takenBy?: string;
}

/** What the "taken" check looks at. */
export interface TakenFacts {
  /** Tasks of the project's runs that aren't off: queued or live. */
  tasks: readonly Pick<Task, "title" | "body" | "branch" | "state">[];
  /** The sessions Duck sees, on every machine, of this project. */
  sessions: readonly Pick<SessionRef, "title" | "phase" | "worktreeBranch">[];
}

const OPEN_TASK = new Set<Task["state"]>(["queued", "running", "blocked", "landing"]);
const live = (s: Pick<SessionRef, "phase">) => s.phase !== "offline" && s.phase !== "ended";
/** `id` as a word of `text`: "T1.4" in "T1.4 Tutor sessions", not in "T1.45". */
const names = (text: string, id: string) => new RegExp(`(^|[^A-Za-z0-9.])${id.replace(/\./g, "\\.")}($|[^A-Za-z0-9.]|\\.(?!\\d))`).test(text);

/** Who's on a plan step now, if anyone. */
export function stepTakenBy(step: PlanStepItem, facts: TakenFacts): string | undefined {
  if (!step.id) return undefined;
  const id = step.id;
  const task = facts.tasks.find((t) => OPEN_TASK.has(t.state) && (names(t.title, id) || names(t.body, id)));
  if (task) return `the run's task "${task.title}"`;
  const s = facts.sessions.find((x) => live(x) && names(x.title, id));
  return s ? `the session "${s.title}"` : undefined;
}

/** Who's on a branch now, if anyone. */
export function branchTakenBy(branch: string, facts: TakenFacts): string | undefined {
  const task = facts.tasks.find((t) => OPEN_TASK.has(t.state) && t.state !== "queued" && t.branch === branch);
  if (task) return `the run's task "${task.title}"`;
  const s = facts.sessions.find((x) => live(x) && x.worktreeBranch === branch);
  return s ? `the session "${s.title}"` : undefined;
}

/** Everything unfinished, the free items oldest first (a plan's steps in their
 *  order), then the taken ones. */
export function unfinishedItems(steps: readonly PlanStepItem[], git: Unfinished, facts: TakenFacts): UnfinishedItem[] {
  const items: (UnfinishedItem & { order: number })[] = [];
  steps.forEach((s, i) =>
    items.push({
      kind: "plan step",
      what: s.title,
      plan: s.plan,
      ...(s.id && { id: s.id }),
      since: git.plansAdded[s.plan] ?? null,
      takenBy: stepTakenBy(s, facts),
      order: i,
    }),
  );
  git.branches.forEach((b, i) =>
    items.push({ kind: "branch", what: b.name, ahead: b.ahead, last: b.last, since: b.date || null, takenBy: branchTakenBy(b.name, facts), order: steps.length + i }),
  );
  // Unknown ages go last; ties keep the plan's order.
  const age = (x: UnfinishedItem) => x.since ?? Number.MAX_SAFE_INTEGER;
  items.sort((a, b) => Number(!!a.takenBy) - Number(!!b.takenBy) || age(a) - age(b) || a.order - b.order);
  return items.map((x) => {
    const { takenBy, ...rest } = x;
    delete (rest as Partial<typeof x>).order;
    return { ...rest, ...(takenBy && { takenBy }) };
  });
}
