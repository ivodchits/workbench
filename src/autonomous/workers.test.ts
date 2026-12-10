import { describe, expect, it } from "vitest";

import type { ProjectRef, WorkerStart } from "../assistant/port";
import { fakeRunBackend } from "./fakeBackend.test-util";
import { createRunStore } from "./store";
import { cantStart, freeSlot, slotName, startTaskWorker, taskBranch, type WorkerPort } from "./workers";
import { DEFAULT_SETTINGS } from "./settings";

const PROJECT: ProjectRef = { id: "p1", name: "Game", rootPath: "A:\\repos\\Tiny Game\\", group: null, remote: false };

function setup(opts: { fail?: string; gate?: Promise<void>; dirty?: string[] } = {}) {
  const backend = fakeRunBackend();
  const store = createRunStore(backend, () => backend.clock.now);
  const started: WorkerStart[] = [];
  let n = 0;
  const port: WorkerPort = {
    listProjects: () => [PROJECT],
    async startWorker(o) {
      started.push(o);
      await opts.gate;
      if (opts.fail) throw new Error(opts.fail);
      if (opts.dirty?.includes(o.slot)) throw new Error(`slot ${o.slot} has uncommitted changes:  M a.fbx.import`);
      return { id: `w${++n}`, title: o.title, slot: { path: `/s/${o.slot}`, branch: o.branch, base: "main", created: n === 1 }, message: null };
    },
    // Every task here is at home: no branch travels.
    gitHeads: async () => [],
    bundleBranch: () => Promise.reject(new Error("no branch travels at home")),
    fetchBundle: () => Promise.reject(new Error("no branch travels at home")),
  };
  return { backend, store, port, started };
}

async function runWith(store: ReturnType<typeof setup>["store"], tasks: { title: string; needs?: string[] }[], settings = {}) {
  const run = await store.start("p1", "do the things", true, settings);
  const ids: string[] = [];
  for (const t of tasks) ids.push((await store.putTask({ runId: run.id, title: t.title, source: "brief", needs: t.needs ?? [] })).id);
  return { run, ids };
}

describe("slots", () => {
  it("are named after the project's folder", () => {
    expect(slotName("A:\\repos\\Tiny Game\\", 2)).toBe("tiny-game-slot-2");
    expect(slotName("/", 1)).toBe("project-slot-1");
  });

  it("are taken lowest first, never two to one active task", () => {
    const t = (slot: string | null, state: "running" | "landed" | "blocked") =>
      ({ slot, state, needs: [] }) as unknown as Parameters<typeof freeSlot>[1][number];
    const root = "/r/game";
    expect(freeSlot(root, [])).toBe("game-slot-1");
    expect(freeSlot(root, [t("game-slot-1", "running"), t("game-slot-2", "landed")])).toBe("game-slot-2");
    expect(freeSlot(root, [t("game-slot-1", "blocked"), t("game-slot-2", "running")])).toBe("game-slot-3");
  });
});

describe("starting a task's worker", () => {
  it("starts it in a slot on its own branch and records it all", async () => {
    const { store, port, started } = setup();
    const { run, ids } = await runWith(store, [{ title: "Fix the lobby tests" }]);
    const task = await startTaskWorker({ store, port }, run.id, ids[0]);
    expect(started).toEqual([
      {
        projectId: "p1",
        runId: run.id,
        taskId: ids[0],
        title: "Fix the lobby tests",
        slot: "tiny-game-slot-1",
        branch: taskBranch(run.id, ids[0]),
        base: null,
        model: "opus",
        effort: "medium",
        prompt: "Fix the lobby tests",
      },
    ]);
    expect(task).toMatchObject({ state: "running", slot: "tiny-game-slot-1", session: "w1", branch: `agent/${run.id}-${ids[0]}` });
    expect(store.settings(run.id)).toMatchObject({ slots: ["tiny-game-slot-1"], target: "main" });
    const posts = await store.posts(run.id, null, 10);
    expect(posts.slice(-1)[0]).toMatchObject({ kind: "started", taskId: ids[0], author: "system" });
  });

  it("runs three at once in three slots, and keeps to the ceiling", async () => {
    const { store, port, started } = setup();
    const { run, ids } = await runWith(store, [{ title: "a" }, { title: "b" }, { title: "c" }, { title: "d" }], { ceiling: 3, workers: 3 });
    // All four asked at once: the starts are serialised, so no slot is picked twice.
    const results = await Promise.allSettled(ids.map((id) => startTaskWorker({ store, port }, run.id, id)));
    expect(results.map((r) => r.status)).toEqual(["fulfilled", "fulfilled", "fulfilled", "rejected"]);
    expect(started.map((s) => s.slot)).toEqual(["tiny-game-slot-1", "tiny-game-slot-2", "tiny-game-slot-3"]);
    expect(String((results[3] as PromiseRejectedResult).reason)).toMatch(/ceiling of 3/);
  });

  it("doesn't count a worker blocked on you toward the ceiling", async () => {
    const { store, port } = setup();
    const { run, ids } = await runWith(store, [{ title: "a" }, { title: "b" }], { ceiling: 1, workers: 1 });
    const a = await startTaskWorker({ store, port }, run.id, ids[0]);
    await expect(startTaskWorker({ store, port }, run.id, ids[1])).rejects.toThrow(/ceiling/);
    await store.putTask({ ...a, state: "blocked" });
    // The blocked one keeps its slot; the next gets another.
    expect((await startTaskWorker({ store, port }, run.id, ids[1])).slot).toBe("tiny-game-slot-2");
  });

  it("runs the tasks that need one exclusive resource one after another", async () => {
    const { store, port } = setup();
    const { run, ids } = await runWith(store, [
      { title: "check the menu", needs: ["dev server"] },
      { title: "check the lobby", needs: ["dev server"] },
      { title: "tidy the docs" },
    ]);
    const first = await startTaskWorker({ store, port }, run.id, ids[0]);
    await expect(startTaskWorker({ store, port }, run.id, ids[1])).rejects.toThrow(/"dev server" is in use by "check the menu"/);
    await startTaskWorker({ store, port }, run.id, ids[2]);
    await store.putTask({ ...first, state: "landed" });
    expect((await startTaskWorker({ store, port }, run.id, ids[1])).state).toBe("running");
  });

  it("starts nothing in a stopped or finishing run", async () => {
    const { store, port, started } = setup();
    const { run, ids } = await runWith(store, [{ title: "a" }]);
    await store.act(run.id, "stop");
    await expect(startTaskWorker({ store, port }, run.id, ids[0])).rejects.toThrow(/paused/);
    await store.act(run.id, "continue");
    await store.act(run.id, "finish");
    await expect(startTaskWorker({ store, port }, run.id, ids[0])).rejects.toThrow(/finishing/);
    expect(started).toEqual([]);
  });

  it("puts the task back when the session can't start", async () => {
    const { store, port } = setup({ fail: "slot tiny-game-slot-1 has uncommitted changes: ?? x" });
    const { run, ids } = await runWith(store, [{ title: "a" }]);
    await expect(startTaskWorker({ store, port }, run.id, ids[0])).rejects.toThrow(/uncommitted/);
    const [t] = await store.tasks(run.id);
    expect(t).toMatchObject({ state: "queued", slot: null, session: null, started: null });
  });

  it("passes over a slot with someone's uncommitted changes for the next free one, posted once", async () => {
    const { store, port, started } = setup({ dirty: ["tiny-game-slot-1"] });
    const { run, ids } = await runWith(store, [{ title: "a" }, { title: "b" }]);
    const a = await startTaskWorker({ store, port }, run.id, ids[0]);
    const b = await startTaskWorker({ store, port }, run.id, ids[1]);
    expect(started.map((s) => s.slot)).toEqual(["tiny-game-slot-1", "tiny-game-slot-2", "tiny-game-slot-1", "tiny-game-slot-3"]);
    expect([a.slot, b.slot]).toEqual(["tiny-game-slot-2", "tiny-game-slot-3"]);
    const posts = (await store.posts(run.id, null, 20)).filter((p) => p.kind === "problem");
    expect(posts).toHaveLength(1);
    expect(posts[0].body).toMatch(/tiny-game-slot-1 has uncommitted changes that aren't a worker's.*a\.fbx\.import/);
  });

  it("doesn't pass over a slot it was asked for", async () => {
    const { store, port, started } = setup({ dirty: ["tiny-game-slot-1"] });
    const { run, ids } = await runWith(store, [{ title: "a" }]);
    await expect(startTaskWorker({ store, port }, run.id, ids[0], { slot: "tiny-game-slot-1", resume: "conv-1" })).rejects.toThrow(/uncommitted/);
    expect(started).toHaveLength(1);
    expect(started[0]).toMatchObject({ slot: "tiny-game-slot-1", resume: "conv-1" });
  });

  it("refuses a slot another active task holds", async () => {
    const { store, port } = setup();
    const { run, ids } = await runWith(store, [{ title: "a" }, { title: "b" }]);
    await startTaskWorker({ store, port }, run.id, ids[0]);
    await expect(startTaskWorker({ store, port }, run.id, ids[1], { slot: "tiny-game-slot-1" })).rejects.toThrow(/in use by "a"/);
  });
});

describe("cantStart", () => {
  it("only starts a queued task", () => {
    const t = { id: "t", title: "t", state: "landed", needs: [] } as unknown as Parameters<typeof cantStart>[0];
    expect(cantStart(t, [t], DEFAULT_SETTINGS)).toMatch(/landed, not queued/);
  });
});

describe("slots kept tidy (AM7.4)", () => {
  it("starts a requeued task again in its own slot, and closes a finished worker still in the slot it takes", async () => {
    const { store, port, started } = setup();
    const stopped: string[] = [];
    const phases: Record<string, "idle" | "offline"> = { old: "idle" };
    const tidy: WorkerPort = {
      ...port,
      listSessions: () => Object.entries(phases).map(([id, phase]) => ({ id, phase }) as never),
      stopSession: (id) => void stopped.push(id),
    };
    const { run, ids } = await runWith(store, [{ title: "Sort" }, { title: "Type" }]);
    // "Sort" ran in slot 2 and was requeued: it keeps its slot and branch.
    const sort = (await store.tasks(run.id)).find((t) => t.id === ids[0])!;
    await store.putTask({ ...sort, slot: "tiny-game-slot-2", branch: taskBranch(run.id, ids[0]) });
    // A landed task's session still sits in slot 1.
    await store.putTask({ runId: run.id, title: "Old", source: "brief", state: "landed", session: "old", slot: "tiny-game-slot-1" });
    await startTaskWorker({ store, port: tidy }, run.id, ids[0]);
    expect(started.map((s) => s.slot)).toEqual(["tiny-game-slot-2"]);
    expect(stopped).toEqual([]);
    await startTaskWorker({ store, port: tidy }, run.id, ids[1]);
    expect(started.map((s) => s.slot)).toEqual(["tiny-game-slot-2", "tiny-game-slot-1"]);
    expect(stopped).toEqual(["old"]);
  });

  it("takes a finished worker in the slot off the rail, and a task's own earlier closed session", async () => {
    const { store, port, started } = setup();
    const removed: string[] = [];
    const phases: Record<string, "idle" | "offline"> = { old: "idle", before: "offline" };
    const tidy: WorkerPort = {
      ...port,
      listSessions: () => Object.entries(phases).map(([id, phase]) => ({ id, phase }) as never),
      stopSession: () => {},
      killSession: async (id) => void removed.push(id),
    };
    const { run, ids } = await runWith(store, [{ title: "Type" }]);
    const type = (await store.tasks(run.id)).find((t) => t.id === ids[0])!;
    // Its first start made a session that closed; it was put back in the queue.
    await store.putTask({ ...type, session: "before" });
    await store.putTask({ runId: run.id, title: "Old", source: "brief", state: "landed", session: "old", slot: "tiny-game-slot-1" });
    await startTaskWorker({ store, port: tidy }, run.id, ids[0]);
    expect(started.map((s) => s.slot)).toEqual(["tiny-game-slot-1"]);
    expect(removed).toEqual(["old", "before"]);
  });

  it("leaves a failed task's open session its slot: its work is there to look at", async () => {
    const { store, port, started } = setup();
    const tidy: WorkerPort = { ...port, listSessions: () => [{ id: "f", phase: "done" } as never], stopSession: () => {} };
    const { run, ids } = await runWith(store, [{ title: "Type" }]);
    await store.putTask({ runId: run.id, title: "Unlanded", source: "brief", state: "failed", session: "f", slot: "tiny-game-slot-1" });
    await startTaskWorker({ store, port: tidy }, run.id, ids[0]);
    expect(started.map((s) => s.slot)).toEqual(["tiny-game-slot-2"]);
  });
});

describe("carrying on a branch (AM7.3)", () => {
  it("starts a task with an unfinished branch on that branch, not a new one", async () => {
    const { store, port, started } = setup();
    const { run, ids } = await runWith(store, [{ title: "Carry on the old branch" }]);
    const t = (await store.tasks(run.id))[0];
    await store.putTask({ ...t, branch: "agent/abandoned" });
    const task = await startTaskWorker({ store, port }, run.id, ids[0]);
    expect(started[0].branch).toBe("agent/abandoned");
    expect(task.branch).toBe("agent/abandoned");
  });
});
