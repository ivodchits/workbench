import { describe, expect, it } from "vitest";

import type { Task } from "../ipc/autonomous";
import { nowView } from "./nowView";

let n = 0;
const task = (p: Partial<Task>): Task => ({
  id: `t${++n}`,
  runId: "r",
  title: `task ${n}`,
  body: "",
  source: "brief",
  planPath: null,
  state: "queued",
  ord: n,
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
  ...p,
});

describe("nowView", () => {
  it("lists the tasks in hand by the board's order, with what each is doing", () => {
    const a = task({ id: "a", title: "fix login", state: "running", ord: 2, started: 1000 });
    const b = task({ id: "b", title: "docs", state: "landing", ord: 1 });
    const c = task({ id: "c", title: "flaky test", state: "blocked", ord: 3 });
    const d = task({ id: "d", title: "held", state: "blocked", ord: 4 });
    const v = nowView({ state: "running" }, [a, b, c, d, task({ state: "queued" }), task({ state: "landed" }), task({ state: "landed" })], [{ taskId: "c" }], []);
    expect(v.tasks.map((t) => [t.id, t.word])).toEqual([
      ["b", "landing"],
      ["a", "working"],
      ["c", "waits on you"],
      ["d", "held"],
    ]);
    expect(v.tasks[1].since).toBe(1000);
    expect(v.rest).toBe("1 queued · 2 landed");
    expect(v.idle).toBeNull();
  });

  it("carries the newest post about each task by the run, not yours", () => {
    const a = task({ id: "a", state: "running" });
    const v = nowView(
      { state: "running" },
      [a],
      [],
      [
        { taskId: "a", author: "orchestrator", body: "started on the parser" },
        { taskId: "a", author: "system", body: "\n tests pass, landing next\nmore" },
        { taskId: "a", author: "you", body: "also do the docs" },
        { taskId: null, author: "orchestrator", body: "about the run" },
      ],
    );
    expect(v.tasks[0].last).toBe("tests pass, landing next");
  });

  it("names a task's machine", () => {
    const v = nowView({ state: "running" }, [task({ state: "running", machine: "m1" }), task({ state: "running", machine: "m2" })], [], [], (id) => (id === "m1" ? "laptop" : null));
    expect(v.tasks.map((t) => t.machine)).toEqual(["laptop", "another machine"]);
  });

  it("says why no worker has a task", () => {
    expect(nowView({ state: "running" }, [], [], []).idle).toBe("planning: the board is still empty");
    expect(nowView({ state: "running" }, [task({ state: "queued" })], [], []).idle).toBe("no worker is on a task yet: 1 queued");
    expect(nowView({ state: "running" }, [task({ state: "queued" })], [{ taskId: null }, { taskId: null }], []).idle).toBe(
      "no worker is on a task: 2 decisions wait for you",
    );
    expect(nowView({ state: "paused" }, [task({ state: "queued" })], [], []).idle).toBe("stopped: no worker is on a task");
    expect(nowView({ state: "finishing" }, [task({ state: "landed" })], [], []).idle).toBe("finishing: nothing is left running");
    expect(nowView({ state: "running" }, [task({ state: "landed" })], [], []).idle).toBe("no worker is on a task: nothing is queued");
  });
});
