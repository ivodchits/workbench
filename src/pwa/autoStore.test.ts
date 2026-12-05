import { describe, expect, it } from "vitest";

import type { DuckEvent } from "../assistant/protocol";
import { applyAuto, emptyAuto, POSTS_PAGE, stateWords, switchWords } from "./autoStore";
import { decision, post, run, task } from "./autoFixtures.test-util";

const all = (v = emptyAuto("r1"), ...events: DuckEvent[]) => events.reduce(applyAuto, v);

describe("the phone's run screen state", () => {
  it("takes the snapshot, then keeps the open decisions and the feed as they change", () => {
    let v = all(undefined, {
      type: "auto.snapshot",
      run: run(),
      tasks: [task({ id: "t2", ord: 2 }), task()],
      decisions: [decision()],
      posts: [post({ id: 2 }), post({ id: 1 })],
    });
    expect(v.ready).toBe(true);
    expect(v.tasks.map((t) => t.id)).toEqual(["t1", "t2"]);
    expect(v.posts.map((p) => p.id)).toEqual([1, 2]);
    expect(v.older).toBe(false);

    // A new decision comes, the first is answered (anywhere): it leaves.
    v = all(v, { type: "auto.decision", decision: decision({ id: "d2", created: 2000 }) }, { type: "auto.decision", decision: decision({ state: "answered", answer: "no" }) });
    expect(v.decisions.map((d) => d.id)).toEqual(["d2"]);

    // A post once, however often it's told; the run's state.
    v = all(v, { type: "auto.post", post: post({ id: 3, author: "you" }) }, { type: "auto.post", post: post({ id: 3, author: "you" }) }, { type: "auto.run", run: run({ state: "paused" }) });
    expect(v.posts.map((p) => p.id)).toEqual([1, 2, 3]);
    expect(v.run?.state).toBe("paused");
  });

  it("leaves another run's events alone", () => {
    const v = all(undefined, { type: "auto.snapshot", run: run(), tasks: [], decisions: [], posts: [] });
    for (const e of [
      { type: "auto.decision", decision: decision({ runId: "r2" }) },
      { type: "auto.post", post: post({ runId: "r2" }) },
      { type: "auto.task", task: task({ runId: "r2" }) },
      { type: "auto.run", run: run({ id: "r2" }) },
      { type: "auto.snapshot", run: run({ id: "r2" }), tasks: [], decisions: [], posts: [] },
      { type: "threads", threads: [] },
    ] as DuckEvent[])
      expect(applyAuto(v, e)).toBe(v);
  });

  it("pages older posts in before the first", () => {
    const page = (from: number, n: number) => Array.from({ length: n }, (_, i) => post({ id: from + i }));
    let v = all(undefined, { type: "auto.snapshot", run: run(), tasks: [], decisions: [], posts: page(201, POSTS_PAGE) });
    expect(v.older).toBe(true);
    v = all({ ...v, loadingOlder: true }, { type: "auto.posts", runId: "r1", posts: page(101, POSTS_PAGE) });
    expect(v.posts[0].id).toBe(101);
    expect(v.older).toBe(true);
    expect(v.loadingOlder).toBe(false);
    v = all(v, { type: "auto.posts", runId: "r1", posts: page(91, 10) });
    expect(v.posts.length).toBe(2 * POSTS_PAGE + 10);
    expect(v.older).toBe(false);
  });

  it("says each pane's count and the run's state", () => {
    const v = all(undefined, { type: "auto.snapshot", run: run(), tasks: [], decisions: [decision(), decision({ id: "d2" })], posts: [] });
    expect(switchWords(v, 3)).toEqual({ decide: "decide · 2", feed: "feed · 3 new" });
    expect(switchWords(emptyAuto("r1"), 0)).toEqual({ decide: "decide", feed: "feed" });
    expect([stateWords(run()), stateWords(run({ state: "paused" })), stateWords(run({ state: "finishing" })), stateWords(null)]).toEqual([
      "● running",
      "‖ stopped",
      "◐ finishing",
      "",
    ]);
  });
});
