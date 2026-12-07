import { describe, expect, it } from "vitest";

import type { Post, Task } from "../ipc/autonomous";
import { eventFiles, filesOf, findRunFiles, messageData, messageText, overrules } from "./inbox";

const post = (p: Partial<Post> & Pick<Post, "id">): Post => ({ runId: "r1", taskId: null, kind: "news", body: "", media: [], replyTo: null, author: "orchestrator", at: 1, ...p });
const task = (id: string, title: string, state: Task["state"] = "running"): Task => ({
  id,
  runId: "r1",
  title,
  body: "",
  source: "brief",
  planPath: null,
  state,
  ord: 0,
  slot: null,
  session: null,
  model: null,
  effort: null,
  branch: null,
  needs: [],
  machine: null,
  created: 0,
  started: null,
  ended: null,
  updated: 0,
});
const shot = { id: "f1", name: "shot.png", mime: "image/png", size: 10, path: "C:/att/f1.png", thumb: "data:," };

describe("the inbox (AM4.2)", () => {
  it("knows an overrule: a decision made without you, not your own answer", () => {
    expect(overrules({ kind: "decided", author: "orchestrator" })).toBe(true);
    expect(overrules({ kind: "decided", author: "system" })).toBe(true);
    expect(overrules({ kind: "decision", author: "you" })).toBe(false);
    expect(overrules({ kind: "news", author: "orchestrator" })).toBe(false);
  });

  it("tells the orchestrator a reply to its decision overrules it, on that decision's task", () => {
    const tasks = [task("t1", "Lobby timer"), task("t2", "Menu fade")];
    const decided = post({ id: 4, kind: "decided", taskId: "t1", body: "30 s or 60 s?\n→ 30 s (the docs' default)" });
    const mine = post({ id: 5, kind: "overrule", author: "you", body: "Make it 60 s.", replyTo: 4, taskId: "t1" });
    const data = messageData(mine, decided);
    expect(data).toMatchObject({ postId: 5, replyTo: 4, replyKind: "decided", replyAuthor: "orchestrator", replyTask: "t1", quote: decided.body });
    const text = messageText(data, tasks, "2026-12-05 10:00");
    expect(text).toContain('in reply to post 4 (your decision on task "Lobby timer" (t1)), which said: "30 s or 60 s?');
    expect(text).toContain('<user_message post="5">\nMake it 60 s.\n</user_message>');
    expect(text).toContain('This overrules that decision. Carry it out on task "Lobby timer" (t1): send_to_worker');
    // A reply names its task, so no routing list.
    expect(text).not.toContain("Live tasks");
  });

  it("gives a plain message the live tasks to route it by, and lists its files", () => {
    const tasks = [task("t1", "Lobby timer"), task("t2", "Menu fade", "blocked"), task("t3", "Old one", "landed")];
    const text = messageText(messageData(post({ id: 9, kind: "message", author: "you", body: "The fade is too slow.", media: [shot] }), null), tasks, "at");
    expect(text).toContain('Live tasks, to route it by (ask_user when it isn\'t clear which one it\'s about):\n- "Lobby timer" (t1) running\n- "Menu fade" (t2) blocked');
    expect(text).not.toContain("Old one");
    expect(text).toContain('send_to_worker\'s files; the images are shown to you with this message):\n- f1 "shot.png" (image/png)');
    expect(eventFiles("message", { media: [shot, { junk: true }] })).toEqual([shot]);
    // An answer to a decision carries its files too (AM7.5); news never does.
    expect(eventFiles("answer", { media: [shot] })).toEqual([shot]);
    expect(eventFiles("news", { media: [shot] })).toEqual([]);
  });

  it("keeps only stored files out of media", () => {
    expect(filesOf([shot, null, { id: "x" }, "y"])).toEqual([shot]);
    expect(filesOf(undefined)).toEqual([]);
  });

  it("finds your files by id among the run's posts, paging back, and refuses ones that aren't yours", async () => {
    const posts: Post[] = [
      post({ id: 1, author: "you", kind: "brief", media: [shot] }),
      ...Array.from({ length: 450 }, (_, i) => post({ id: i + 2 })),
      post({ id: 452, author: "orchestrator", media: [{ ...shot, id: "f9" }] }),
    ];
    const source = {
      posts: async (_r: string, before: number | null, limit: number) =>
        posts
          .filter((p) => before === null || p.id < before)
          .sort((a, b) => b.id - a.id)
          .slice(0, limit),
    };
    expect(await findRunFiles(source, "r1", ["f1", "f1"])).toEqual([shot]);
    await expect(findRunFiles(source, "r1", ["f1", "f9"])).rejects.toThrow("no file f9 among what the user attached");
  });
});
