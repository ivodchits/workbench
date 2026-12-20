// AM6.2: the phone's half on the desktop: the run summary its snapshot carries, and
// a push for every new decision.

import { describe, expect, it } from "vitest";

import type { Decision, Post, Run, Task } from "../ipc/autonomous";
import { clock, defaultMark, dueWords, whoWaits } from "./decisionWords";
import { fakeRunBackend } from "./fakeBackend.test-util";
import { decisionPush, pushDecisions, runSummaries } from "./phone";
import { createRunStore } from "./store";

const run = (o: Partial<Run>): Run => ({ id: "r", projectId: "p", brief: "b", state: "running", started: 1, ...o }) as Run;
const task = (state: Task["state"]): Task => ({ id: state, state }) as Task;

describe("the phone's run summary", () => {
  it("lists the live runs, newest first, with their decisions and tasks in a line", () => {
    const runs = [
      run({ id: "old", projectId: "p1", started: 1, brief: "\n  Fix the save bug\nand the rest" }),
      run({ id: "new", projectId: "p2", started: 5, state: "paused", brief: "x".repeat(120) }),
      run({ id: "done", projectId: "p3", started: 9, state: "off" }),
    ];
    const snaps = {
      old: {
        tasks: [task("running"), task("blocked"), task("queued"), task("landed"), task("landed"), task("failed")],
        decisions: [{ state: "open", created: 7_000 }, { state: "open", created: 9_500 }, { state: "answered", created: 1_000 }] as Decision[],
        posts: [{ id: 4 }, { id: 9 }] as Post[],
      },
    };
    const s = runSummaries(runs, snaps);
    expect(s.map((r) => r.id)).toEqual(["new", "old"]);
    expect(s[1]).toEqual({ id: "old", projectId: "p1", state: "running", title: "Fix the save bug", decisions: 2, working: 2, queued: 1, landed: 2, lastPost: 9, waitingSince: 7 });
    // Not followed yet: nothing counted, the title cut short.
    expect(s[0]).toMatchObject({ state: "paused", decisions: 0, working: 0, lastPost: 0, waitingSince: null });
    expect(s[0].title).toHaveLength(80);
    expect(s[0].title.endsWith("…")).toBe(true);
  });
});

describe("a push for every new decision", () => {
  it("pushes each decision once, as it's put, and nothing a live run doesn't ask", async () => {
    const backend = fakeRunBackend();
    const store = createRunStore(backend, () => backend.clock.now);
    const pushed: string[] = [];
    const stop = pushDecisions(store, (d, r) => pushed.push(`${r.id}:${d.question}`));
    const r = await store.start("p1", "brief", false);
    const t = await store.putTask({ runId: r.id, title: "A", source: "brief", state: "running" });
    const d = await store.ask({ runId: r.id, taskId: t.id, kind: "worker_question", question: "Keep it?", options: [{ label: "yes" }], defaultOption: "yes" });
    // It changes after it's put (media, its due time), and is answered: no more.
    await store.answer(d.id, "yes");
    const timed = await store.ask({ runId: r.id, kind: "ask", question: "Which first?", options: [{ label: "a" }], defaultOption: "a" });
    await store.settle(timed.id, "defaulted", "a");
    expect(pushed).toEqual([`${r.id}:Keep it?`, `${r.id}:Which first?`]);
    stop();
    await store.ask({ runId: r.id, kind: "ask", question: "After stop", options: [{ label: "a" }], defaultOption: "a" });
    expect(pushed).toHaveLength(2);
  });

  it("names the project's run and cuts a long question", () => {
    expect(decisionPush({ question: "  Keep the old format?  " }, "Workbench")).toEqual({ title: "● needs you · Workbench run", body: "Keep the old format?" });
    const long = decisionPush({ question: "q".repeat(300) }, null);
    expect(long.title).toBe("● needs you · autonomous run");
    expect(long.body).toHaveLength(201);
  });
});

describe("a decision card's words, the desktop's and the phone's", () => {
  it("says who waits, when the default applies, and what the default is", () => {
    expect(whoWaits({ kind: "worker_question" }, "Fix save")).toBe("Fix save waits");
    expect(whoWaits({ kind: "permission" }, null)).toBe("the worker waits");
    expect(whoWaits({ kind: "ask" }, "Fix save")).toBe("waiting");
    const now = 1_000_000;
    expect(dueWords({ due: null, defaultOption: "yes" }, "running", now)).toBeNull();
    expect(dueWords({ due: now + 5 * 60_000, defaultOption: "yes" }, "running", now)).toBe(`"yes" by itself at ${clock(now + 5 * 60_000)}, in 5 min`);
    expect(dueWords({ due: now - 1, defaultOption: "yes" }, "running", now)).toBe('"yes" by itself now');
    expect(dueWords({ due: now + 1, defaultOption: "yes" }, "paused", now)).toBe('"yes" by itself once the run continues');
    expect([defaultMark({ kind: "next_task" }), defaultMark({ kind: "ask" })]).toEqual(["started", "default"]);
  });
});
