import { beforeEach, describe, expect, it } from "vitest";

import type { Post } from "../../ipc/autonomous";
import { firstUnread, markSeen, postsAbout, replyWord, seenOf, unread } from "./feedView";

const post = (id: number, p: Partial<Post> = {}): Post => ({ id, runId: "r1", taskId: null, kind: "news", body: "", media: [], replyTo: null, author: "orchestrator", at: id, ...p });

describe("the feed's view (AM4.2)", () => {
  beforeEach(() => {
    const data = new Map<string, string>();
    (globalThis as { localStorage?: Pick<Storage, "getItem" | "setItem"> }).localStorage = {
      getItem: (k) => data.get(k) ?? null,
      setItem: (k, v) => void data.set(k, v),
    };
  });

  it("counts what came since you read, but never your own posts", () => {
    const posts = [post(1), post(2, { author: "you" }), post(3, { author: "system" }), post(4)];
    expect(unread(posts, 1).map((p) => p.id)).toEqual([3, 4]);
    expect(firstUnread(posts, 1)).toBe(3);
    expect(firstUnread(posts, 4)).toBeNull();
  });

  it("keeps what you read per run, and never goes back", () => {
    expect(seenOf("r1")).toBe(0);
    expect(markSeen("r1", 7)).toBe(7);
    expect(markSeen("r1", 5)).toBe(7);
    expect(seenOf("r1")).toBe(7);
    expect(seenOf("r2")).toBe(0);
  });

  it("offers an overrule on a decision made without you, a reply otherwise", () => {
    expect(replyWord({ kind: "decided", author: "orchestrator" })).toBe("overrule");
    expect(replyWord({ kind: "decided", author: "system" })).toBe("overrule");
    expect(replyWord({ kind: "decision", author: "you" })).toBe("reply");
    expect(replyWord({ kind: "news", author: "orchestrator" })).toBe("reply");
  });

  it("shows one task's posts, or all", () => {
    const posts = [post(1, { taskId: "t1" }), post(2), post(3, { taskId: "t2" })];
    expect(postsAbout(posts, "t1").map((p) => p.id)).toEqual([1]);
    expect(postsAbout(posts, null)).toBe(posts);
  });
});
