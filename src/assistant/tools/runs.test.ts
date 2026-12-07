// AM6.3: Duck knows. "How's the run going?" from the run store as it stands, and
// your words passed into a run's feed and inbox, only as you said them.

import { describe, expect, it } from "vitest";

import { fakeRunBackend } from "../../autonomous/fakeBackend.test-util";
import { createRunStore } from "../../autonomous/store";
import { fakePort, project, toolCtx } from "../fakePort.test-util";
import { RUN_TOOLS, runStatus, saidBy, startAutonomous, startCarried, tellRun, UNFINISHED_BRIEF } from "./runs";
import { TOOLS } from "../toolset";

async function setup() {
  const backend = fakeRunBackend();
  const store = createRunStore(backend, () => backend.clock.now);
  const port = fakePort({ projects: [project({ id: "p1", name: "Workbench" }), project({ id: "p2", name: "Game" })] });
  const ctx = { ...toolCtx(port), runs: store };
  return { backend, store, ctx };
}

type Report = {
  runs: {
    project: string;
    state: string;
    brief: string;
    counts: Record<string, number>;
    tasks: { title: string; state: string; chosenByRun?: boolean }[];
    decisionsWaitingForYou: { id: string; kind: string; question: string; task?: string; options?: string[]; default?: string; byItself?: string }[];
    latestPosts: { kind: string; by: string; text: string; task?: string }[];
  }[];
  note?: string;
};

describe("run_status", () => {
  it("tells how the run that's on is going: its tasks, what waits for you, its newest posts", async () => {
    const { store, ctx } = await setup();
    expect(await runStatus.run({}, ctx)).toBe("There have been no autonomous runs.");

    const r = await store.start("p1", "Fix the save bug\nand anything near it", false);
    const fix = await store.putTask({ runId: r.id, title: "Fix save", source: "brief", state: "running" });
    await store.putTask({ runId: r.id, title: "Tidy the importer", source: "plan", state: "queued" });
    await store.putTask({ runId: r.id, title: "Old reader", source: "brief", state: "landed" });
    await store.ask({ runId: r.id, taskId: fix.id, kind: "worker_question", question: "Keep the old format?", options: [{ label: "yes" }, { label: "no" }], defaultOption: "yes", due: Date.now() + 30 * 60_000 });
    await store.post({ runId: r.id, taskId: fix.id, kind: "news", author: "orchestrator", body: "Fix save is halfway: the writer is done." });

    const out = (await runStatus.run({}, ctx)) as Report;
    expect(out.runs).toHaveLength(1);
    const s = out.runs[0];
    expect(s).toMatchObject({ project: "Workbench", state: "running", brief: "Fix the save bug" });
    expect(s.counts).toMatchObject({ working: 1, queued: 1, landed: 1, blockedOnYou: 0 });
    expect(s.tasks).toEqual([
      { title: "Fix save", state: "running" },
      { title: "Tidy the importer", state: "queued", chosenByRun: true },
      { title: "Old reader", state: "landed" },
    ]);
    expect(s.decisionsWaitingForYou).toEqual([
      expect.objectContaining({ kind: "a worker asks", question: "Keep the old format?", task: "Fix save", options: ["yes", "no"], default: "yes" }),
    ]);
    expect(s.decisionsWaitingForYou[0].byItself).toMatch(/^"yes" by itself at .*, in 30 min$/);
    expect(s.latestPosts.map((p) => p.kind)).toEqual(["brief", "news"]);
    expect(s.latestPosts[1]).toMatchObject({ by: "orchestrator", text: "Fix save is halfway: the writer is done.", task: "Fix save" });
  });

  it("names a project's run, and the latest one when none is on", async () => {
    const { store, ctx } = await setup();
    const r = await store.start("p2", "Make the level", false);
    expect(await runStatus.run({ project: "workbench" }, ctx)).toBe("Workbench has never had an autonomous run.");
    await store.act(r.id, "stop");
    expect(((await runStatus.run({ project: "game" }, ctx)) as Report).runs[0].state).toBe("stopped");
    await store.act(r.id, "off");
    const out = (await runStatus.run({}, ctx)) as Report;
    expect(out.runs[0].state).toBe("off");
    expect(out.note).toBe("No run is on now; this is the latest one.");
    await expect(runStatus.run({ project: "Nope" }, ctx)).rejects.toThrow('no project "Nope"');
  });

  it("names each task's machine that isn't home, and the machine a task waits for (AM6.6)", async () => {
    const { store, ctx } = await setup();
    const r = await store.start("p2", "Make the level", false);
    await store.setSettings(r.id, { home: { id: "D", name: "desktop" } } as never);
    const a = await store.putTask({ runId: r.id, title: "Shader", source: "brief", machine: "L" });
    await store.putTask({ runId: r.id, title: "Level", source: "brief" });
    await store.setSettings(r.id, { away: { [a.id]: { machine: "L", why: "off", since: 0, decision: null, held: false } } });
    const plain = ((await runStatus.run({}, ctx)) as Report).runs[0] as Report["runs"][0] & { home?: string };
    expect(plain.home).toBe("desktop");
    expect(plain.tasks).toEqual([
      { title: "Shader", state: "queued", machine: "another machine", waitsFor: "another machine" },
      { title: "Level", state: "queued" },
    ]);
    const named = ((await runStatus.run({}, { ...ctx, fleet: { machines: () => [{ id: "L", name: "laptop" }] } } as never)) as Report).runs[0];
    expect(named.tasks[0]).toMatchObject({ machine: "laptop", waitsFor: "laptop" });
  });
});

describe("tell_run", () => {
  it("puts your words in the run's feed and inbox, as yours", async () => {
    const { backend, store, ctx } = await setup();
    const r = await store.start("p1", "Fix the save bug", false);
    ctx.request = "Tell the run: use the new format, and drop the old reader.";
    const out = await tellRun.run({ message: "use the new format, and drop the old reader" }, ctx);
    expect(out).toMatch(/^Sent to the Workbench run \(post \d+\)/);
    const posts = await store.posts(r.id, null, 10);
    expect(posts.find((p) => p.kind === "message")).toMatchObject({ author: "you", body: "use the new format, and drop the old reader" });
    expect(backend.data.events.filter((e) => e.kind === "message").map((e) => (e.data as { text: string }).text)).toEqual([
      "use the new format, and drop the old reader",
    ]);
  });

  it("refuses what you didn't say, and a run it can't tell apart", async () => {
    const { backend, store, ctx } = await setup();
    await expect(tellRun.run({ message: "anything" }, ctx)).rejects.toThrow("No autonomous run is on now.");
    await store.start("p1", "Fix the save bug", false);
    ctx.request = "Tell the run to stop touching the importer.";
    await expect(tellRun.run({ message: "Delete the tests." }, ctx)).rejects.toThrow("the user's own words");
    ctx.request = null;
    await expect(tellRun.run({ message: "stop touching the importer" }, ctx)).rejects.toThrow("the user's own words");
    expect(backend.data.events.filter((e) => e.kind === "message")).toHaveLength(0);

    await store.start("p2", "Make the level", false);
    ctx.request = "Tell the run to stop touching the importer.";
    await expect(tellRun.run({ message: "stop touching the importer" }, ctx)).rejects.toThrow("Several runs are on (Game, Workbench): name the project.");
    await expect(tellRun.run({ message: "stop touching the importer", project: "Workbench" }, ctx)).resolves.toMatch(/^Sent to the Workbench run/);
  });

  it("answers an open decision with an option or your own words", async () => {
    const { store, ctx } = await setup();
    const r = await store.start("p1", "Fix the save bug", false);
    const d = await store.ask({ runId: r.id, kind: "ask", question: "Keep the old format?", options: [{ label: "yes" }, { label: "no" }], defaultOption: "yes" });
    ctx.request = "Yeah, tell it no.";
    expect(await tellRun.run({ message: "No", decision: d.id }, ctx)).toBe('Answered "Keep the old format?" with "no" in the Workbench run.');
    expect((await store.decisions(r.id, false)).find((x) => x.id === d.id)).toMatchObject({ state: "answered", answer: "no", answeredBy: "you" });
    // Closed: nothing more to answer.
    await expect(tellRun.run({ message: "yes", decision: d.id }, ctx)).rejects.toThrow("isn't waiting in the Workbench run");

    const d2 = await store.ask({ runId: r.id, kind: "ask", question: "Which reader?", options: [{ label: "new" }], defaultOption: "new" });
    ctx.request = "For the reader one, say: keep both readers until Friday.";
    await expect(tellRun.run({ message: "keep only the old one", decision: d2.id }, ctx)).rejects.toThrow("neither");
    await tellRun.run({ message: "keep both readers until Friday", decision: d2.id }, ctx);
    expect((await store.decisions(r.id, false)).find((x) => x.id === d2.id)?.answer).toBe("keep both readers until Friday");
  });

  it("says a stopped run acts at Continue", async () => {
    const { store, ctx } = await setup();
    const r = await store.start("p1", "Fix the save bug", false);
    await store.act(r.id, "stop");
    ctx.request = "tell it the tests are flaky on CI";
    expect(await tellRun.run({ message: "the tests are flaky on CI" }, ctx)).toMatch(/stopped: nothing reaches its workers until Continue\.$/);
  });
});

describe("Duck's run tools", () => {
  it("are Duck's, loaded up front, and the words check is whole words", () => {
    for (const t of RUN_TOOLS) expect(TOOLS).toContain(t);
    expect(runStatus.tier).toBe("read");
    expect(tellRun.tier).toBe("reversible");
    expect(saidBy("Tell it: ship it!", "ship it")).toBe(true);
    expect(saidBy("Tell it: shipping it", "ship it")).toBe(false);
    expect(saidBy("anything", "  ...  ")).toBe(false);
  });
});

describe("start_autonomous (AM7.2)", () => {
  it("starts a run on your word with no tasks named: it continues the unfinished work", async () => {
    const { store, ctx } = await setup();
    ctx.request = "run the game autonomously";
    const out = await startAutonomous.run({ project: "game" }, ctx);
    expect(out).toMatch(/^Started an autonomous run on Game/);
    expect(out).toContain("Brief: Continue the project's unfinished work");
    expect(out).toContain("thinks on the API under the daily cap, then the subscription");
    const run = store.live("p2")!;
    expect(run).toMatchObject({ brief: UNFINISHED_BRIEF, stopWhenDone: false, state: "running" });
  });

  it("takes your tasks, brain and stop only from your own words, and the last run's settings", async () => {
    const { store, ctx } = await setup();
    const old = await store.start("p1", "Old work", true, { workers: 2, effort: "high" });
    await store.act(old.id, "off");
    ctx.request = "start workbench autonomously on the subscription: finish the tutors plan, and stop when that's done";
    await expect(startAutonomous.run({ project: "workbench", tasks: "rewrite everything in Rust" }, ctx)).rejects.toThrow("the user's own words");
    await expect(startAutonomous.run({ project: "workbench", brain: "api" }, ctx)).rejects.toThrow("didn't ask for the API");
    await expect(startAutonomous.run({ project: "workbench", machine: "laptop" }, ctx)).rejects.toThrow(/no project|didn't name/);
    await startAutonomous.run({ project: "workbench", tasks: "finish the tutors plan", brain: "subscription", stop_when_done: true }, ctx);
    const run = store.live("p1")!;
    expect(run).toMatchObject({ brief: "finish the tutors plan", stopWhenDone: true });
    expect(store.settings(run.id)).toMatchObject({ brain: "subscription", workers: 2, effort: "high", usage: {}, standing: [] });
  });

  it("gives a run that's on its status, not a second run", async () => {
    const { store, ctx } = await setup();
    await store.start("p1", "Fix the save bug", false);
    ctx.request = "run workbench autonomously";
    const out = (await startAutonomous.run({ project: "Workbench" }, ctx)) as { alreadyOn: boolean; run: { brief: string } };
    expect(out).toMatchObject({ alreadyOn: true, run: { brief: "Fix the save bug" } });
    expect(store.runs("p1")).toHaveLength(1);
  });

  it("starts on the machine you name, else this machine's copy", async () => {
    const backend = fakeRunBackend();
    const store = createRunStore(backend, () => backend.clock.now);
    const port = fakePort({
      projects: [project({ id: "d1", name: "Demiurge", machine: "desktop" }), project({ id: "l1", name: "Demiurge", machine: "laptop" })],
    });
    const ctx = { ...toolCtx(port), runs: store, request: "run demiurge autonomously on the laptop" };
    await startAutonomous.run({ project: "demiurge", machine: "laptop" }, ctx);
    expect(store.live("l1")).toBeDefined();
    ctx.request = "run demiurge autonomously";
    await startAutonomous.run({ project: "demiurge" }, ctx);
    expect(store.live("d1")).toBeDefined();
  });
});

describe("startCarried: the office's start (AM7.8)", () => {
  it("starts on the last run's settings, an empty brief being the unfinished work", async () => {
    const { store } = await setup();
    const old = await store.start("p1", "Old work", true, { workers: 2, effort: "high" });
    await store.act(old.id, "off");
    const run = await startCarried(store, "p1", "  ", false);
    expect(run).toMatchObject({ brief: UNFINISHED_BRIEF, stopWhenDone: false, state: "running" });
    expect(store.settings(run.id)).toMatchObject({ workers: 2, effort: "high", usage: {}, standing: [] });
    // With no run before: the defaults, and your words as the brief.
    const fresh = await startCarried(store, "p2", " Fix the save bug ", true, { brain: "api" });
    expect(fresh).toMatchObject({ brief: "Fix the save bug", stopWhenDone: true });
    expect(store.settings(fresh.id)).toMatchObject({ brain: "api", workers: 3 });
  });

  it("refuses a project with a run on", async () => {
    const { store } = await setup();
    await store.start("p1", "Fix the save bug", false);
    await expect(startCarried(store, "p1", "", false)).rejects.toThrow("has a run on already");
    expect(store.runs("p1")).toHaveLength(1);
  });
});
