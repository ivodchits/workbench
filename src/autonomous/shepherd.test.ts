import { describe, expect, it } from "vitest";

import type { Autopilot, StartRequest } from "../assistant/autopilot";
import type { SessionPhase, SessionRef } from "../assistant/port";
import type { StoredFile } from "../ipc/assistant";
import { fakeRunBackend } from "./fakeBackend.test-util";
import { createShepherdSink, logName, planName, routeWorkerMedia, shepherdPlan, shownSinceLastDecision, startShepherd, type RunFiles } from "./shepherd";
import { createRunStore } from "./store";

const flush = async () => {
  for (let i = 0; i < 20; i++) await new Promise((r) => setTimeout(r, 0));
};

function memFiles(): RunFiles & { files: Map<string, string> } {
  const files = new Map<string, string>();
  return {
    files,
    write: async (run, name, text) => {
      files.set(`${run}/${name}`, text);
      return `C:/data/autonomous/${run}/${name}`;
    },
    append: async (run, name, text) => {
      files.set(`${run}/${name}`, (files.get(`${run}/${name}`) ?? "") + text);
      return `C:/data/autonomous/${run}/${name}`;
    },
    read: async (run, name) => files.get(`${run}/${name}`) ?? null,
  };
}

async function setup() {
  const backend = fakeRunBackend();
  const store = createRunStore(backend, () => backend.clock.now);
  const files = memFiles();
  const sink = createShepherdSink(store, files);
  const run = await store.start("p1", "ship it", true);
  const task = await store.putTask({ runId: run.id, title: "Fix the lobby", source: "brief", state: "running", session: "w1", slot: "s-1" });
  const ref = { runId: run.id, taskId: task.id };
  const inbox = async () => (await store.inbox(run.id)).filter((e) => e.kind !== "brief");
  return { store, files, sink, run, task, ref, inbox };
}

describe("a shepherd's reports, at the run", () => {
  it("block the task on a pause, and tell the orchestrator", async () => {
    const { store, sink, run, ref, inbox } = await setup();
    sink.escalate(ref, "w1", { kind: "paused", why: "a serious question", question: "Keep the old API?", summary: "The turn: …" });
    await flush();
    expect((await store.tasks(run.id))[0].state).toBe("blocked");
    expect((await inbox()).map((e) => [e.kind, (e.data as { question: string }).question])).toEqual([["worker_paused", "Keep the old API?"]]);
  });

  it("block it on a prompt only you can answer", async () => {
    const { store, sink, run, ref, inbox } = await setup();
    sink.escalate(ref, "w1", { kind: "prompt", what: "plan", choiceId: "c1", text: "the session asks to approve its plan", why: "a plan approval is yours" });
    await flush();
    expect((await store.tasks(run.id))[0].state).toBe("blocked");
    expect((await inbox())[0]).toMatchObject({ kind: "worker_prompt", data: { what: "plan", choiceId: "c1", session: "w1" } });
  });

  it("post a finished step at once, and leave news to the orchestrator", async () => {
    const { store, sink, run, ref, task, inbox } = await setup();
    sink.escalate(ref, "w1", { kind: "step_done", stepId: "Step 1", summary: "The lobby tests use fake timers." });
    sink.escalate(ref, "w1", { kind: "news", stepId: "Step 1", text: "Dropped the flaky retry helper." });
    await flush();
    const posts = await store.posts(run.id, null, 10);
    expect(posts.slice(-1)[0]).toMatchObject({ kind: "step", taskId: task.id, author: "system", body: "Step 1: The lobby tests use fake timers." });
    expect(posts.some((p) => p.body.includes("retry helper"))).toBe(false);
    expect((await inbox()).map((e) => e.kind)).toEqual(["step_done", "news"]);
    expect((await store.tasks(run.id))[0].state).toBe("running");
  });

  it("say a task is done when its plan is, and stopped otherwise", async () => {
    const { sink, ref, inbox } = await setup();
    sink.escalate(ref, "w1", { kind: "stopped", why: "the plan is done", summary: "", done: true });
    sink.escalate(ref, "w1", { kind: "stopped", why: "the session ended", summary: "", done: false });
    sink.escalate(ref, "w1", { kind: "waiting", why: "the 5-hour limit is at 95%", until: 5 });
    sink.escalate(ref, "w1", { kind: "decided", stepId: null, question: "Which name?", decision: "lobbyClock", why: "the code's style" });
    await flush();
    expect((await inbox()).map((e) => e.kind)).toEqual(["task_done", "worker_stopped", "worker_waiting", "worker_decided"]);
  });

  it("keep the task's plan and decisions log in the run folder", async () => {
    const { sink, files, ref, run, task } = await setup();
    const path = await sink.writePlan(ref, "# Plan\n");
    expect(path).toBe(`C:/data/autonomous/${run.id}/${planName(task.id)}`);
    expect(await sink.readPlan(ref, path)).toBe("# Plan\n");
    sink.journal(ref, { heading: "Shepherd started", session: "Fix the lobby" });
    sink.journal(ref, { entry: { instanceId: "w1", session: "Fix the lobby", kind: "question", asked: "Which DB?", decided: "SQLite", why: "local" } });
    await flush();
    const log = files.files.get(`${run.id}/${logName(task.id)}`)!;
    expect(log.startsWith('# Decisions on "Fix the lobby"')).toBe(true);
    expect(log.match(/# Decisions on/g)).toHaveLength(1);
    expect(log).toMatch(/## .* · Shepherd started/);
    expect(log).toMatch(/question · Which DB\? → \*\*SQLite\*\* \(local\)/);
  });
});

describe("a worker's media", () => {
  const stored = (paths: string[]) =>
    Promise.resolve({
      stored: paths.map((p, i): StoredFile => ({ id: `f${i}`, name: p.split("/").pop()!, mime: "image/png", size: 1, path: `/att/${i}` })),
      failed: [],
    });

  it("attaches to the worker's open decision", async () => {
    const { store, run, task } = await setup();
    const d = await store.ask({ runId: run.id, taskId: task.id, kind: "worker_question", question: "Which layout?" });
    expect(await routeWorkerMedia(store, "w1", [{ path: "/s/menu.png", name: "menu.png", caption: null }], stored, "Fix the lobby")).toBe(true);
    const [open] = await store.decisions(run.id, true);
    expect(open.id).toBe(d.id);
    expect(open.media).toMatchObject([{ name: "menu.png" }]);
  });

  it("is posted on its own when nothing is open", async () => {
    const { store, run, task } = await setup();
    await routeWorkerMedia(store, "w1", [{ path: "/s/menu.png", name: "menu.png", caption: "the new menu" }], stored, "Fix the lobby");
    const posts = await store.posts(run.id, null, 10);
    expect(posts.slice(-1)[0]).toMatchObject({ kind: "media", taskId: task.id, body: "Fix the lobby: the new menu", media: [{ name: "menu.png" }] });
  });

  it("posted on its own goes on the task's next decision", async () => {
    const { store, run, task } = await setup();
    await routeWorkerMedia(store, "w1", [{ path: "/s/a.png", name: "a.png", caption: null }], stored, "Fix the lobby");
    expect((await shownSinceLastDecision(store, run.id, task.id)).map((f) => f.name)).toEqual(["a.png"]);
    await store.ask({ runId: run.id, taskId: task.id, kind: "worker_question", question: "Which?" });
    // Once a decision came after it, it was that one's.
    expect(await shownSinceLastDecision(store, run.id, task.id)).toEqual([]);
  });

  it("from a session that isn't a run's worker isn't the run's", async () => {
    const { store } = await setup();
    expect(await routeWorkerMedia(store, "someone", [{ path: "/x.png", name: "x.png", caption: null }], stored, "x")).toBe(false);
  });
});

describe("starting a shepherd", () => {
  it("runs on the task's project plan, or one written for it", () => {
    expect(shepherdPlan({ title: "t", body: "", planPath: "documentation/plan.md" }, null, "w", 0)).toEqual({ planPath: "documentation/plan.md" });
    const own = shepherdPlan({ title: "Fix the lobby", body: "Use fake timers.", planPath: null }, null, "w", 0);
    expect("generated" in own && own.generated.text).toMatch(/## Step 1: Fix the lobby\n\nUse fake timers\./);
  });

  it("waits for the worker's session to come up, then starts an autopilot reporting to the run", async () => {
    const { task } = await setup();
    let phase: SessionPhase = "offline";
    const listeners = new Set<(id: string, p: SessionPhase, prev: SessionPhase | null) => void>();
    const port = {
      listSessions: () => [{ id: "w1", title: "Fix the lobby", phase } as SessionRef],
      onPhase: (cb: (id: string, p: SessionPhase, prev: SessionPhase | null) => void) => {
        listeners.add(cb);
        return () => listeners.delete(cb);
      },
    };
    const started: StartRequest[] = [];
    const autopilot = { start: async (r: StartRequest) => (started.push(r), { instanceId: r.instanceId } as Autopilot) };
    const going = startShepherd({ autopilot, port, now: () => 0 }, task);
    await flush();
    expect(started).toEqual([]);
    phase = "working";
    for (const l of listeners) l("w1", "working", "offline");
    await going;
    expect(started[0]).toMatchObject({ instanceId: "w1", threadId: "", run: { runId: task.runId, taskId: task.id }, untilDone: true, notifyDecisions: false });
    expect(listeners.size).toBe(0);
  });

  it("runs on the task when its plan isn't in the worker's worktree, pointing the worker at the main folder's copy", async () => {
    const { store, task: t } = await setup();
    const task = await store.putTask({ ...t, planPath: "docs/plan.md", body: "Do 11.5c." });
    const inMain = new Set(["docs/plan.md"]);
    const inTree = new Set<string>();
    const port = {
      listSessions: () => [{ id: "w1", title: "Fix the lobby", phase: "working", projectId: "p1" } as SessionRef],
      onPhase: () => () => {},
      listProjects: () => [{ id: "p1", rootPath: "A:\\repos\\game\\" } as never],
      readSessionFile: async (_id: string, path: string) => (inTree.has(path) ? "plan" : Promise.reject(new Error("no such file"))),
      readProjectFile: async (_id: string, path: string) => (inMain.has(path) ? "plan" : Promise.reject(new Error("no such file"))),
    };
    const started: StartRequest[] = [];
    const notes: string[] = [];
    const autopilot = { start: async (r: StartRequest) => (started.push(r), {} as Autopilot) };
    await startShepherd({ autopilot, port, now: () => 0 }, task, { note: (n) => notes.push(n) });
    expect(started[0].planPath).toBeUndefined();
    expect(started[0].generated?.text).toContain("This task follows the plan docs/plan.md, which isn't in your worktree: read it at A:\\repos\\game/docs/plan.md");
    expect(notes[0]).toContain("isn't in its worker's worktree");
    // In the worktree: the plan itself, no note.
    inTree.add("docs/plan.md");
    await startShepherd({ autopilot, port, now: () => 0 }, task, { note: (n) => notes.push(n) });
    expect(started[1].planPath).toBe("docs/plan.md");
    expect(notes).toHaveLength(1);
  });

  it("gives up on a session that doesn't come up", async () => {
    const { task } = await setup();
    const port = { listSessions: () => [], onPhase: () => () => {} };
    await expect(startShepherd({ autopilot: { start: async () => ({}) as Autopilot }, port }, task, { waitMs: 5 })).rejects.toThrow(/didn't come up/);
  });
});
