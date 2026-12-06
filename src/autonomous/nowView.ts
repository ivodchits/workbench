// What a run is on right now (the "now" strip, AM4.3): every task a worker has in
// hand, in the board's order, with what it's doing, for how long, where, and the
// last thing posted about it; then a count of the rest. When no worker has a task,
// a line says why (stopped, waiting on you, nothing queued). The desktop's run view
// shows it under its header and the phone's under its own; both draw from this.

import type { Decision, Post, Run, Task } from "../ipc/autonomous";

const firstLine = (text: string) => text.split("\n").find((l) => l.trim())?.trim() ?? "";

export interface NowTask {
  id: string;
  title: string;
  state: "running" | "blocked" | "landing";
  /** What it's doing, in words: working, landing, waits on you, held. */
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
  run: Pick<Run, "state">,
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
  const live = tasks
    .filter((t) => ACTIVE.has(t.state))
    .sort((a, b) => a.ord - b.ord)
    .map(
      (t): NowTask => ({
        id: t.id,
        title: t.title,
        state: t.state as NowTask["state"],
        word: t.state === "landing" ? "landing" : t.state === "running" ? "working" : waiting.has(t.id) ? "waits on you" : "held",
        since: t.started,
        machine: t.machine ? (machineName(t.machine) ?? "another machine") : null,
        last: lastOf.get(t.id) ?? null,
      }),
    );
  const rest = REST.map(([s, word]) => [tasks.filter((t) => t.state === s).length, word] as const)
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
