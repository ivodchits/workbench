import { describe, expect, it } from "vitest";

import { fakeRunBackend } from "./fakeBackend.test-util";
import { DEFAULT_SETTINGS, runSettings } from "./settings";
import { createRunStore, type RunChange } from "./store";

function setup() {
  const backend = fakeRunBackend();
  const store = createRunStore(backend, () => backend.clock.now);
  const changes: RunChange[] = [];
  store.subscribe((c) => changes.push(c));
  return { backend, store, changes };
}

describe("the run store", () => {
  it("starts a run with its brief in the feed and in the inbox", async () => {
    const { store, changes } = setup();
    const r = await store.start("p1", "  Fix the flaky tests  ", true, { workers: 2 });
    expect(r.state).toBe("running");
    expect(store.live("p1")?.id).toBe(r.id);
    expect(store.settings(r.id)).toEqual({ ...DEFAULT_SETTINGS, workers: 2 });
    const posts = await store.posts(r.id, null, 10);
    expect(posts.map((p) => [p.author, p.kind, p.body])).toEqual([["you", "brief", "Fix the flaky tests"]]);
    const inbox = await store.inbox(r.id);
    expect(inbox.map((e) => [e.kind, e.data])).toEqual([["brief", { text: "Fix the flaky tests", stopWhenDone: true, media: [] }]]);
    expect(changes.map((c) => c.kind)).toEqual(["run", "post", "inbox"]);
    await expect(store.start("p1", "another", false)).rejects.toThrow(/already has a run/);
    await expect(store.start("p2", "   ", false)).rejects.toThrow(/what the run should do/);
  });

  it("is stopped, continued and turned off, each change in the feed once", async () => {
    const { store } = setup();
    const r = await store.start("p1", "brief", false);
    await store.act(r.id, "stop");
    await store.act(r.id, "stop"); // a second surface pressed it too
    expect(store.run(r.id)?.state).toBe("paused");
    await store.act(r.id, "continue");
    await store.act(r.id, "finish");
    expect(store.run(r.id)?.state).toBe("finishing");
    await store.act(r.id, "off", "done");
    const off = store.run(r.id)!;
    expect([off.state, off.endReason]).toEqual(["off", "done"]);
    expect(store.live("p1")).toBeUndefined();
    const states = (await store.posts(r.id, null, 50)).filter((p) => p.kind === "state").map((p) => p.body);
    expect(states).toEqual([
      expect.stringMatching(/^Stopped/),
      "Continued.",
      expect.stringMatching(/^Turning off/),
      "Turned off.",
    ]);
    const controls = (await store.inbox(r.id)).filter((e) => e.kind === "control").map((e) => (e.data as { state: string }).state);
    expect(controls).toEqual(["paused", "running", "finishing", "off"]);
    await expect(store.act(r.id, "continue")).rejects.toThrow(/off/);
    await expect(store.say(r.id, "hello?")).rejects.toThrow(/off/);
    // A new run on the same project is allowed now.
    await store.start("p1", "next", false);
  });

  it("brings a run that was live at quit back paused, ledger and all", async () => {
    const { backend, store } = setup();
    const a = await store.start("p1", "keep going", false);
    const b = await store.start("p2", "wind down", false);
    await store.act(b.id, "finish");
    await store.putTask({ runId: a.id, title: "first", source: "brief", state: "running" });
    await store.say(a.id, "use the new API");

    // The app quits and starts: a fresh store over the same backend.
    backend.restart();
    const again = createRunStore(backend, () => backend.clock.now);
    const paused = await again.load();
    expect(paused.map((r) => r.id).sort()).toEqual([a.id, b.id].sort());
    expect(again.run(a.id)?.state).toBe("paused");
    expect((await again.act(b.id, "continue")).state).toBe("finishing");
    expect((await again.tasks(a.id))[0].title).toBe("first");
    // What you said is still waiting for the orchestrator.
    const said = (await again.inbox(a.id)).find((e) => e.kind === "message");
    expect((said?.data as { text: string }).text).toBe("use the new API");
    expect((await again.posts(a.id, null, 50)).slice(-1)[0]?.body).toMatch(/^Paused: the app was closed/);
  });

  it("carries the replied-to post's text with your reply", async () => {
    const { store } = setup();
    const r = await store.start("p1", "brief", false);
    const news = await store.post({ runId: r.id, kind: "decided", author: "orchestrator", body: "Using SQLite for the cache." });
    const reply = await store.say(r.id, "no, keep it in memory", { replyTo: news.id });
    expect(reply.replyTo).toBe(news.id);
    const ev = (await store.inbox(r.id)).find((e) => e.kind === "message")!;
    expect(ev.data).toMatchObject({ postId: reply.id, replyTo: news.id, quote: "Using SQLite for the cache.", replyKind: "decided", replyAuthor: "orchestrator" });
    // A reply to the orchestrator's decision is an overrule, tagged with its task.
    await store.putTask({ id: "t1", runId: r.id, title: "Cache", source: "brief" });
    const decided = await store.post({ runId: r.id, taskId: "t1", kind: "decided", author: "orchestrator", body: "Cache → SQLite" });
    expect(await store.say(r.id, "memory", { replyTo: decided.id })).toMatchObject({ kind: "overrule", taskId: "t1" });
    const plain = await store.post({ runId: r.id, taskId: "t1", kind: "news", author: "orchestrator", body: "Cache landed" });
    expect(await store.say(r.id, "nice", { replyTo: plain.id })).toMatchObject({ kind: "message", taskId: "t1" });
    await expect(store.say(r.id, "huh", { replyTo: 999 })).rejects.toThrow(/isn't in this run/);
    await expect(store.say(r.id, "   ")).rejects.toThrow(/nothing to send/);
  });

  it("records an answered decision once, in the feed and the inbox", async () => {
    const { store } = setup();
    const r = await store.start("p1", "brief", false);
    const d = await store.ask({ runId: r.id, kind: "ask", question: "Tabs or spaces?", options: [{ label: "tabs" }, { label: "spaces" }], defaultOption: "spaces" });
    expect((await store.decisions(r.id, true)).map((x) => x.id)).toEqual([d.id]);
    await store.answer(d.id, "tabs");
    await expect(store.answer(d.id, "spaces")).rejects.toThrow(/already answered/);
    expect(await store.decisions(r.id, true)).toEqual([]);
    const posts = await store.posts(r.id, null, 50);
    expect(posts[posts.length - 1]).toMatchObject({ author: "you", kind: "decision", body: "Tabs or spaces?\n→ tabs" });
    expect((await store.inbox(r.id)).find((e) => e.kind === "answer")?.data).toMatchObject({ decisionId: d.id, answer: "tabs", by: "you" });

    const next = await store.ask({ runId: r.id, kind: "next_task", question: "What next?", defaultOption: "step 4.2" });
    await store.settle(next.id, "defaulted", "step 4.2");
    expect((await store.posts(r.id, null, 50)).slice(-1)[0]?.body).toBe("What next?\n→ step 4.2 (nobody answered)");
  });

  it("changes a task's fields without losing the others", async () => {
    const { store } = setup();
    const r = await store.start("p1", "brief", false);
    const t = await store.putTask({ runId: r.id, title: "Wire the view", source: "brief", body: "AM1.2", slot: "s1" });
    expect(t.state).toBe("queued");
    const moved = await store.putTask({ id: t.id, runId: r.id, title: t.title, source: "brief", state: "running", session: "inst-1" });
    expect([moved.body, moved.slot, moved.session, moved.state]).toEqual(["AM1.2", "s1", "inst-1", "running"]);
    const freed = await store.putTask({ id: t.id, runId: r.id, title: t.title, source: "brief", slot: null });
    expect([freed.slot, freed.session]).toEqual([null, "inst-1"]);
  });

  it("knows the live runs' orchestrator threads", async () => {
    const { store } = setup();
    const a = await store.start("p1", "a", false);
    const b = await store.start("p2", "b", false);
    await store.setThread(a.id, "t-a");
    await store.setThread(b.id, "t-b");
    await store.setThread(a.id, "t-a2");
    expect(store.run(a.id)?.pastThreads).toEqual(["t-a"]);
    await store.act(b.id, "off");
    expect([...store.liveThreads()]).toEqual(["t-a2"]);
  });

  it("keeps settings in range and merges a change into them", async () => {
    expect(runSettings({ workers: 50, ceiling: 4, effort: "max", brain: "api", dailyCapUsd: -3 })).toEqual({
      ...DEFAULT_SETTINGS,
      workers: 4,
      ceiling: 4,
      brain: "api",
      dailyCapUsd: 0,
    });
    expect(runSettings("nonsense")).toEqual(DEFAULT_SETTINGS);
    const { store } = setup();
    const r = await store.start("p1", "brief", false);
    await store.setSettings(r.id, { ignoreLimits: true });
    await store.setSettings(r.id, { brain: "subscription" });
    expect(store.settings(r.id)).toMatchObject({ ignoreLimits: true, brain: "subscription", workers: 3 });
  });

  it("loses no settings to writes that overlap (run 1adae8eee49b lost its target so)", async () => {
    const backend = fakeRunBackend();
    // Each write takes a while, as the IPC does, so they overlap.
    const write = backend.setSettings;
    backend.setSettings = async (runId, settings) => {
      await new Promise((ok) => setTimeout(ok, 5));
      return write(runId, settings);
    };
    const store = createRunStore(backend, () => backend.clock.now);
    const r = await store.start("p1", "brief", false);
    // Four workers starting side by side, while usage is counted.
    await Promise.all([
      ...["slot-1", "slot-2", "slot-3", "slot-4"].map((slot) =>
        store.setSettings(r.id, (now) => ({ slots: [...now.slots, slot], ...(!now.target && { target: "main" }) })),
      ),
      store.addUsage(r.id, "orchestrator", { calls: 1 }),
      store.setSettings(r.id, { ignoreLimits: true }),
    ]);
    const s = store.settings(r.id);
    expect(s.target).toBe("main");
    expect(s.slots).toEqual(["slot-1", "slot-2", "slot-3", "slot-4"]);
    expect(s.ignoreLimits).toBe(true);
    expect(s.usage.orchestrator?.calls).toBe(1);
    expect(runSettings(backend.data.runs.get(r.id)!.settings)).toEqual(s);
  });
});
