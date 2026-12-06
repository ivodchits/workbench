// The feed's pure parts (autonomous plan AM4.2): post tags, what a reply does, and
// what you haven't read. "Read" is per run and per computer: the newest post id you
// saw at the end of the feed, kept in localStorage.

import type { Post } from "../../ipc/autonomous";
import { overrules } from "../../autonomous/inbox";

/** The tag a post kind wears (kinds without one show none). */
export const POST_TAG: Record<string, string> = {
  brief: "the brief",
  decided: "decided — reply to overrule",
  decision: "your decision",
  overrule: "overrules",
  reply: "reply",
  problem: "problem",
  dropped: "dropped",
  report: "report",
  numbers: "numbers",
  brain: "brain",
  limits: "limits",
  improvement: "improvement",
};

/** What the reply button says: an overrule for a decision made without you. */
export const replyWord = (p: Pick<Post, "kind" | "author">) => (overrules(p) ? "overrule" : "reply");

/** Posts that count as unread past `seen`: everything but your own. */
export function unread(posts: readonly Post[], seen: number): Post[] {
  return posts.filter((p) => p.id > seen && p.author !== "you");
}

/** The first post that wasn't read when you came: where the "new" divider goes. */
export function firstUnread(posts: readonly Post[], seen: number): number | null {
  return unread(posts, seen)[0]?.id ?? null;
}

/** Posts about `taskId` (a reply follows its post's task), or all of them. */
export function postsAbout(posts: readonly Post[], taskId: string | null): readonly Post[] {
  return taskId === null ? posts : posts.filter((p) => p.taskId === taskId);
}

const KEY = (runId: string) => `wb.auto.seen.${runId}`;

/** The newest post id you've seen of a run (0: none). */
export function seenOf(runId: string): number {
  try {
    const n = Number(localStorage.getItem(KEY(runId)));
    return Number.isFinite(n) && n > 0 ? n : 0;
  } catch {
    return 0;
  }
}

/** Mark a run's posts read up to `id`; never backwards. */
export function markSeen(runId: string, id: number): number {
  const was = seenOf(runId);
  if (id <= was) return was;
  try {
    localStorage.setItem(KEY(runId), String(id));
  } catch {
    // Storage full or off: it's read for this view only.
  }
  return id;
}
