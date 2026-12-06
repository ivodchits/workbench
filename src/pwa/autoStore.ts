// What the phone's run screen knows (autonomous plan AM6.2): one run's board, its
// open decisions and its feed, from Duck's `auto.*` frames on the phone's Duck
// socket. Pure: `autonomous.ts` draws it.

import type { DuckEvent } from "../assistant/protocol";
import type { MachinesView } from "../autonomous/away";
import type { Decision, Post, Run, Task } from "../ipc/autonomous";

/** Posts a snapshot carries (the desktop's `SNAPSHOT_POSTS`), and a page of older
 *  ones asked for at a time. */
export const POSTS_PAGE = 100;

export interface AutoView {
  runId: string;
  run: Run | null;
  tasks: Task[];
  /** Open decisions, oldest first. */
  decisions: Decision[];
  /** Oldest first. */
  posts: Post[];
  /** There are posts before the first. */
  older: boolean;
  /** Older posts were asked for and haven't come. */
  loadingOlder: boolean;
  /** The snapshot came. */
  ready: boolean;
  /** The run's machines (AM6.6): its tasks' machine names and the chip menu's
   *  choices; null until asked for and come. */
  machines: MachinesView | null;
}

export const emptyAuto = (runId: string): AutoView => ({
  runId,
  run: null,
  tasks: [],
  decisions: [],
  posts: [],
  older: false,
  loadingOlder: false,
  ready: false,
  machines: null,
});

const byOrd = (a: Task, b: Task) => a.ord - b.ord || a.created - b.created;
const byCreated = (a: Decision, b: Decision) => a.created - b.created || a.id.localeCompare(b.id);

/** `v` with Duck's event `e` taken in; `v` itself when it isn't about this run. */
export function applyAuto(v: AutoView, e: DuckEvent): AutoView {
  switch (e.type) {
    case "auto.snapshot":
      if (e.run.id !== v.runId) return v;
      return {
        ...v,
        run: e.run,
        tasks: [...e.tasks].sort(byOrd),
        decisions: e.decisions.filter((d) => d.state === "open").sort(byCreated),
        posts: [...e.posts].sort((a, b) => a.id - b.id),
        older: e.posts.length >= POSTS_PAGE,
        loadingOlder: false,
        ready: true,
      };
    case "auto.run":
      return e.run.id === v.runId ? { ...v, run: e.run } : v;
    case "auto.machines":
      return e.runId === v.runId ? { ...v, machines: e.machines } : v;
    case "auto.task":
      if (e.task.runId !== v.runId) return v;
      return { ...v, tasks: [...v.tasks.filter((t) => t.id !== e.task.id), e.task].sort(byOrd) };
    case "auto.decision": {
      const d = e.decision;
      if (d.runId !== v.runId) return v;
      const rest = v.decisions.filter((x) => x.id !== d.id);
      // Answered (here or anywhere), defaulted or withdrawn: it leaves.
      return { ...v, decisions: d.state === "open" ? [...rest, d].sort(byCreated) : rest };
    }
    case "auto.post":
      if (e.post.runId !== v.runId || v.posts.some((p) => p.id === e.post.id)) return v;
      return { ...v, posts: [...v.posts, e.post].sort((a, b) => a.id - b.id) };
    case "auto.posts": {
      if (e.runId !== v.runId) return v;
      const have = new Set(v.posts.map((p) => p.id));
      return {
        ...v,
        posts: [...e.posts.filter((p) => !have.has(p.id)), ...v.posts].sort((a, b) => a.id - b.id),
        older: e.posts.length >= POSTS_PAGE,
        loadingOlder: false,
      };
    }
    default:
      return v;
  }
}

/** The post a reply quotes: its first line. */
export const firstLine = (text: string) => text.split("\n").find((l) => l.trim())?.trim() ?? "";

/** What the screen's switch says of each pane: the open decisions, and the posts
 *  you haven't read. */
export function switchWords(v: AutoView, unread: number): { decide: string; feed: string } {
  return {
    decide: v.decisions.length ? `decide · ${v.decisions.length}` : "decide",
    feed: unread ? `feed · ${unread} new` : "feed",
  };
}

/** The run's state as the screen's header says it. */
export function stateWords(run: Pick<Run, "state"> | null): string {
  if (!run) return "";
  switch (run.state) {
    case "running":
      return "● running";
    case "paused":
      return "‖ stopped";
    case "finishing":
      return "◐ finishing";
    case "off":
      return "off";
  }
}
