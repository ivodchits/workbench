// What a run is on right now (the "now" strip, AM4.3): every task a worker has in
// hand, in the board's order, with what it's doing, for how long, where, and the
// last thing posted about it; then a count of the rest. When no worker has a task,
// a line says why (stopped, waiting on you, nothing queued). A task waiting for its
// machine (AM6.5) shows too: "waits for laptop". The desktop's run view shows it
// under its header and the phone's under its own; both draw from this.

import type { Decision, Post, Run, Task } from "../ipc/autonomous";
import { runSettings } from "./settings";

const firstLine = (text: string) => text.split("\n").find((l) => l.trim())?.trim() ?? "";

export interface NowTask {
  id: string;
  title: string;
  /** `waiting`: for its machine, which is off or went away (AM6.5). */
  state: "running" | "blocked" | "landing" | "waiting";
  /** What it's doing, in words: working, landing, waits on you, held, waits for laptop. */
  word: string;
  /** When its worker started on it. */
  since: number | null;
  /** Its machine's name; null at home. */
  machine: string | null;
  /** The first line of the newest post about it, by the run (not you). */
  last: string | null;
}

export interface NowView {
  tasks: NowTask[];
  /** The rest of the board: "3 queued · 4 landed"; "" for none. */
  rest: string;
  /** Why no worker has a task; null when one has. */
  idle: string | null;
}

const ACTIVE = new Set<Task["state"]>(["running", "blocked", "landing"]);
const REST: [Task["state"], string][] = [
  ["queued", "queued"],
  ["landed", "landed"],
  ["failed", "failed"],
  ["dropped", "dropped"],
];

const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;

export function nowView(
  run: Pick<Run, "state"> & Partial<Pick<Run, "settings">>,
  tasks: readonly Task[],
  decisions: readonly Pick<Decision, "taskId">[],
  posts: readonly Pick<Post, "taskId" | "author" | "body">[],
  machineName: (id: string) => string | null = () => null,
): NowView {
  const waiting = new Set(decisions.map((d) => d.taskId).filter(Boolean));
  const lastOf = new Map<string, string>();
  for (let i = posts.length - 1; i >= 0; i--) {
    const p = posts[i];
    if (!p.taskId || p.author === "you" || lastOf.has(p.taskId)) continue;
    const line = firstLine(p.body);
    if (line) lastOf.set(p.taskId, line);
  }
  const away = runSettings(run.settings).away;
  const where = (id: string) => machineName(id) ?? "another machine";
  const word = (t: Task) => {
    const a = away[t.id];
    if (a && a.why !== "project") return `waits for ${where(a.machine)}`;
    if (t.state === "landing") return "landing";
    if (t.state === "running") return "working";
    return waiting.has(t.id) ? "waits on you" : "held";
  };
  const shown = (t: Task) => ACTIVE.has(t.state) || (t.state === "queued" && !!away[t.id]);
  const live = tasks
    .filter(shown)
    .sort((a, b) => a.ord - b.ord)
    .map(
      (t): NowTask => ({
        id: t.id,
        title: t.title,
        state: away[t.id] && away[t.id].why !== "project" ? "waiting" : t.state === "queued" ? "blocked" : (t.state as NowTask["state"]),
        word: word(t),
        since: away[t.id]?.why === "off" ? away[t.id].since : t.started,
        machine: t.machine ? where(t.machine) : null,
        last: lastOf.get(t.id) ?? null,
      }),
    );
  const rest = REST.map(([s, word]) => [tasks.filter((t) => t.state === s && !shown(t)).length, word] as const)
    .filter(([n]) => n > 0)
    .map(([n, word]) => `${n} ${word}`)
    .join(" · ");
  return { tasks: live, rest, idle: live.length ? null : idleWords(run.state, tasks, decisions.length) };
}

function idleWords(state: Run["state"], tasks: readonly Task[], open: number): string {
  if (state === "off") return "the run is off";
  if (state === "paused") return "stopped: no worker is on a task";
  const queued = tasks.filter((t) => t.state === "queued").length;
  if (open) return `no worker is on a task: ${plural(open, "decision")} ${open === 1 ? "waits" : "wait"} for you`;
  if (state === "finishing") return "finishing: nothing is left running";
  if (queued) return `no worker is on a task yet: ${queued} queued`;
  if (!tasks.length) return "planning: the board is still empty";
  return "no worker is on a task: nothing is queued";
}
