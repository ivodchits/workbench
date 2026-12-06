import { describe, expect, it } from "vitest";

import type { Decision, Task } from "../../ipc/autonomous";
import { boardRows, decisionOutcome, fileEntries } from "./historyView";

const task = (o: Partial<Task>): Task =>
  ({ id: "t", runId: "r", title: "T", body: "", source: "brief", planPath: null, state: "queued", ord: 0, slot: null, session: null, model: null, effort: null, branch: null, needs: [], created: 0, started: null, ended: null, updated: 0, ...o }) as Task;

describe("the history's board", () => {
  it("puts what's left first, says where unlanded work is, and links each worker's log and transcript", () => {
    const tasks = [
      task({ id: "a", title: "Landed", state: "landed", ord: 1, slot: "app-slot-1", branch: "agent/r-a", session: "i1" }),
      task({ id: "b", title: "Failed", state: "failed", ord: 2, slot: "app-slot-2", branch: "agent/r-b", session: "i2" }),
      task({ id: "c", title: "Dropped", state: "dropped", ord: 0 }),
      task({ id: "d", title: "Never ran", state: "queued", ord: 3 }),
    ];
    const rows = boardRows(tasks, {
      runId: "r",
      decisions: [],
      files: ["decisions/b.md", "report.md"],
      workers: [
        { taskId: "a", instance: "i1", transcript: "sess-a", machine: null },
        { taskId: "b", instance: null, transcript: "sess-b", machine: null },
      ],
      gone: [],
      machines: { "": "desktop" },
    });
    expect(rows.map((r) => [r.task.title, r.where, r.log, r.transcript, r.open])).toEqual([
      ["Never ran", null, null, null, false],
      ["Failed", "agent/r-b in app-slot-2", "decisions/b.md", "sess-b", false],
      ["Landed", null, null, "sess-a", true],
      ["Dropped", null, null, null, false],
    ]);
    // Before the history comes: the board alone.
    expect(boardRows(tasks, undefined).map((r) => r.transcript)).toEqual([null, null, null, null]);
    // One machine: no machine shown.
    expect(rows.map((r) => r.machine)).toEqual([null, null, null, null]);
  });

  it("names each task's machine once the run used another, and where its work is there (AM6.6)", () => {
    const tasks = [
      task({ id: "a", title: "Shader", state: "failed", ord: 1, branch: "agent/r-a", slot: "app-slot-1", machine: "L" }),
      task({ id: "b", title: "Level", state: "landed", ord: 2 }),
    ];
    const history = { runId: "r", decisions: [], files: [], workers: [], gone: [], machines: { "": "desktop", L: "laptop" } };
    expect(boardRows(tasks, history).map((r) => [r.task.title, r.machine, r.machineId, r.where])).toEqual([
      ["Shader", "laptop", "L", "agent/r-a in app-slot-1 on laptop"],
      ["Level", "desktop", null, null],
    ]);
  });

  it("says how each decision ended", () => {
    const d = (o: Partial<Decision>) => ({ state: "answered", answer: null, answeredBy: null, ...o }) as Decision;
    expect(decisionOutcome(d({ answer: "no", answeredBy: "you" }))).toBe("you answered: no");
    expect(decisionOutcome(d({ answer: "retry", answeredBy: "orchestrator" }))).toBe("the run decided: retry");
    expect(decisionOutcome(d({ state: "defaulted", answer: "unit" }))).toBe('nobody answered; "unit" applied');
    expect(decisionOutcome(d({ state: "withdrawn" }))).toBe("withdrawn: it no longer mattered");
    expect(decisionOutcome(d({ state: "open" }))).toBe("still open when the run ended");
  });

  it("names the run's files for people, the report first", () => {
    const tasks = [task({ id: "t1", title: "Fix save" })];
    expect(fileEntries(["plans/t1.md", "decisions/t1.md", "notebook.md", "improvement-2026-12-05.md", "report.md", "decisions/gone.md"], tasks)).toEqual([
      { name: "report.md", label: "the final report" },
      { name: "notebook.md", label: "the orchestrator's notebook" },
      { name: "improvement-2026-12-05.md", label: "improvement review · 2026-12-05" },
      { name: "decisions/gone.md", label: "decisions log · gone" },
      { name: "decisions/t1.md", label: "decisions log · Fix save" },
      { name: "plans/t1.md", label: "plan · Fix save" },
    ]);
  });
});
