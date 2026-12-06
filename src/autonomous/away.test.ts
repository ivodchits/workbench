// AM6.4: tasks on other machines. A task runs at home unless the user names another
// machine for it; there it starts from the home target sent as a bundle, and lands
// home the same way. Slots and resources are each machine's own.

import { describe, expect, it } from "vitest";

import { fakePort, project, toolCtx, type FakePort } from "../assistant/fakePort.test-util";
import { runStatus, tellRun } from "../assistant/tools/runs";
import type { ProjectRef, SessionPhase } from "../assistant/port";
import { orchestratorTools, type RunHost } from "../assistant/tools/autonomous";
import type { LandResult } from "../ipc/git";
import { briefingText } from "./briefing";
import { cantMove, findMachine, homeBranch, machinesView, moveTask, projectOn, type RunMachines } from "./away";
import { fakeRunBackend } from "./fakeBackend.test-util";
import { createLander } from "./landing";
import { runRecord } from "./rotation";
import { cantStart } from "./scheduler";
import { DEFAULT_SETTINGS, runSettings, settingsPatch } from "./settings";
import { createRunStore } from "./store";
import { startTaskWorker, type WorkerPort } from "./workers";

const HOME = project({ id: "pd", name: "Game", rootPath: "C:/w/game", gitRemote: "github.com/me/game" });
const LAPTOP_GAME = project({ id: "pl", name: "game", rootPath: "D:/code/game", gitRemote: "github.com/me/game" });

const flush = async () => {
  for (let i = 0; i < 40; i++) await new Promise((r) => setTimeout(r, 0));
};

/** The desktop (home) and the laptop, each with its own Workbench; the router sends
 *  a call to the machine whose project or session it names, as the fleet port does. */
function fleet(opts: { laptopProjects?: ProjectRef[]; laptopOn?: boolean } = {}) {
  const home = fakePort({ projects: [HOME], branches: { pd: { main: "h1" } } });
  const laptop = fakePort({ projects: opts.laptopProjects ?? [LAPTOP_GAME], branches: { pl: { main: "l0" } } });
  const on = opts.laptopOn ?? true;
  const machines: RunMachines = {
    home: () => ({ id: "D", name: "desktop" }),
    connected: () => (on ? [{ id: "L", name: "laptop", projects: laptop.listProjects() }] : []),
    name: (id) => (id === "L" ? "laptop" : id === "D" ? "desktop" : null),
    members: () => [{ id: "L", name: "laptop", online: on, canWake: false, projects: on ? laptop.listProjects() : null }],
    wake: () => Promise.reject(new Error("no waking here")),
    onChange: () => () => {},
  };
  const of = (pid: string): FakePort => (laptop.listProjects().some((p) => p.id === pid) ? laptop : home);
  const bySession = (id: string): FakePort => (laptop.listSessions().some((s) => s.id === id) ? laptop : home);
  const port: WorkerPort = {
    listProjects: () => [...home.listProjects(), ...(on ? laptop.listProjects() : [])],
    startWorker: (o) => of(o.projectId).startWorker(o),
    gitHeads: (pid) => of(pid).gitHeads(pid),
    bundleBranch: (pid, b, have) => of(pid).bundleBranch(pid, b, have),
    fetchBundle: (pid, b, into) => of(pid).fetchBundle(pid, b, into),
  };
  return { home, laptop, machines, port, of, bySession };
}

async function setupRun() {
  const backend = fakeRunBackend();
  const store = createRunStore(backend, () => backend.clock.now);
  const run = await store.start("pd", "Make the level, and do the shader task on the laptop", false);
  return { backend, store, run };
}

describe("a run's home", () => {
  it("is the machine it was started on, kept on the run and never set from outside", async () => {
    const backend = fakeRunBackend();
    const store = createRunStore(backend, () => backend.clock.now, () => ({ id: "D", name: "desktop" }));
    const run = await store.start("pd", "Make the level", false, settingsPatch({ home: { id: "L", name: "laptop" } } as never));
    expect(store.settings(run.id).home).toEqual({ id: "D", name: "desktop" });
    expect(runSettings({}).home).toBeNull();
    expect(runSettings({ home: { id: 3 } }).home).toBeNull();
  });
});

describe("the run's project on another machine", () => {
  it("is the same repo by its remote, else the one project of that name", () => {
    expect(projectOn(HOME, [project({ id: "x", name: "Other" }), LAPTOP_GAME])?.id).toBe("pl");
    // Renamed there, same repo: still found.
    expect(projectOn(HOME, [project({ id: "r", name: "game-fork-checkout", gitRemote: "github.com/me/game" })])?.id).toBe("r");
    // No remotes known: by name, once.
    expect(projectOn({ name: "Game" }, [project({ id: "n", name: "GAME" })])?.id).toBe("n");
    expect(projectOn({ name: "Game" }, [project({ id: "a", name: "game" }), project({ id: "b", name: "Game" })])).toBeNull();
    // Another repo with the same name isn't it, nor a project over SSH.
    expect(projectOn(HOME, [project({ id: "o", name: "Game", gitRemote: "github.com/else/game" })])).toBeNull();
    expect(projectOn({ name: "Game" }, [project({ id: "s", name: "Game", remote: true })])).toBeNull();
  });

  it("names machines by name or id, and home by its name or a word for it", () => {
    const { machines } = fleet();
    expect(findMachine(machines, "Laptop")).toEqual({ id: "L", name: "laptop" });
    expect(findMachine(machines, "@laptop")).toEqual({ id: "L", name: "laptop" });
    expect(findMachine(machines, "L")).toEqual({ id: "L", name: "laptop" });
    expect(findMachine(machines, "home")).toBeNull();
    expect(findMachine(machines, "desktop")).toBeNull();
    expect(() => findMachine(machines, "tablet")).toThrow('no machine "tablet" is one of the user\'s; their other machines: laptop');
    // One that's off counts (AM6.5): its task waits for it.
    expect(findMachine(fleet({ laptopOn: false }).machines, "laptop")).toEqual({ id: "L", name: "laptop" });
  });
});

describe("starting a task", () => {
  it("starts at home by default, with the home project and no bundle", async () => {
    const f = fleet();
    const { store, run } = await setupRun();
    const t = await store.putTask({ runId: run.id, title: "Make the level", source: "brief" });
    const started = await startTaskWorker({ store, port: f.port, machines: f.machines }, run.id, t.id);
    expect(f.home.calls.map((c) => c.name)).toEqual(["startWorker"]);
    expect(f.home.calls[0].args[0]).toMatchObject({ projectId: "pd", slot: "game-slot-1", base: null });
    expect(f.laptop.calls).toEqual([]);
    expect(started).toMatchObject({ state: "running", machine: null, session: "worker-1" });
    expect(store.settings(run.id)).toMatchObject({ slots: ["game-slot-1"], target: "main" });
  });

  it("starts on the laptop from home's target, sent there first as a bundle", async () => {
    const f = fleet();
    const { store, run } = await setupRun();
    // The desktop already runs a task in its first slot: the laptop's are its own.
    const busy = await store.putTask({ runId: run.id, title: "Make the level", source: "brief" });
    await startTaskWorker({ store, port: f.port, machines: f.machines }, run.id, busy.id);
    const t = await store.putTask({ runId: run.id, title: "The shader task", source: "brief", machine: "L" });
    const started = await startTaskWorker({ store, port: f.port, machines: f.machines }, run.id, t.id);

    // What the laptop lacks of home's main goes first; then the worker starts there.
    expect(f.home.calls.map((c) => c.name)).toEqual(["startWorker", "bundleBranch"]);
    const order = f.laptop.calls.map((c) => c.name);
    expect(order).toEqual(["gitHeads", "fetchBundle", "startWorker"]);
    // The bundle holds what the laptop lacks of home's main, into the run's home branch.
    expect(f.home.calls.find((c) => c.name === "bundleBranch")?.args).toEqual(["pd", "main", ["l0"]]);
    expect(f.laptop.calls[1].args).toEqual(["pl", { branch: "main", sha: "h1", data: "bundle of h1" }, homeBranch(run.id)]);
    expect(f.laptop.calls[2].args[0]).toMatchObject({ projectId: "pl", slot: "game-slot-1", base: homeBranch(run.id), branch: `agent/${run.id}-${t.id}` });
    expect(started).toMatchObject({ state: "running", machine: "L", slot: "game-slot-1" });
    // The run's own slots and target stay home's.
    expect(store.settings(run.id)).toMatchObject({ slots: ["game-slot-1"], target: "main" });
    const posts = await store.posts(run.id, null, 20);
    expect(posts.filter((p) => p.kind === "started").map((p) => p.body)).toEqual([
      'Started "Make the level" in game-slot-1 (opus · medium).',
      'Started "The shader task" on laptop in game-slot-1 (opus · medium).',
    ]);
  });

  it("the first worker on the laptop sets the run's target from home's checkout", async () => {
    const f = fleet();
    const { store, run } = await setupRun();
    const t = await store.putTask({ runId: run.id, title: "The shader task", source: "brief", machine: "L" });
    await startTaskWorker({ store, port: f.port, machines: f.machines }, run.id, t.id);
    expect(f.home.calls[0].args).toEqual(["pd", null, ["l0"]]);
    expect(store.settings(run.id).target).toBe("main");
  });

  it("refuses a machine that isn't connected, or hasn't the project, and the task stays queued", async () => {
    const off = fleet({ laptopOn: false });
    const { store, run } = await setupRun();
    const t = await store.putTask({ runId: run.id, title: "The shader task", source: "brief", machine: "L" });
    await expect(startTaskWorker({ store, port: off.port, machines: off.machines }, run.id, t.id)).rejects.toThrow(
      `laptop isn't connected, so "The shader task" can't start there now`,
    );
    const bare = fleet({ laptopProjects: [project({ id: "x", name: "Notes" })] });
    await expect(startTaskWorker({ store, port: bare.port, machines: bare.machines }, run.id, t.id)).rejects.toThrow("laptop doesn't have the project Game");
    expect(bare.laptop.calls).toEqual([]);
    expect((await store.tasks(run.id))[0]).toMatchObject({ state: "queued", session: null });
  });
});

describe("resources", () => {
  it("clash only on the same machine; the ceiling counts every machine", () => {
    const task = (id: string, machine: string | null, state: "queued" | "running" = "queued") =>
      ({ id, title: id, state, source: "brief", machine, needs: ["dev server"], ord: 0 }) as unknown as Parameters<typeof cantStart>[0];
    const s = { ...DEFAULT_SETTINGS, ceiling: 2 };
    expect(cantStart(task("b", "L"), [task("a", null, "running"), task("b", "L")], s)).toBeNull();
    expect(cantStart(task("b", null), [task("a", null, "running"), task("b", null)], s)).toBe('"dev server" is in use by "a"');
    expect(cantStart(task("c", "L"), [task("a", null, "running"), task("b", "L", "running"), task("c", "L")], s)).toMatch(/ceiling of 2/);
  });
});

/** A lander over the two machines: each landing prompt is answered READY (or with
 *  the next of `replies`), and the home side's git answers with `lands`. */
function landingSetup(lands: LandResult["outcome"][]) {
  const f = fleet();
  const listeners = new Set<(id: string, p: SessionPhase, prev: SessionPhase | null) => void>();
  const prompts: string[] = [];
  const landed: string[] = [];
  const order: string[] = [];
  const port = {
    ...f.port,
    listSessions: () => [...f.home.listSessions(), ...f.laptop.listSessions()],
    onPhase(cb: (id: string, p: SessionPhase, prev: SessionPhase | null) => void) {
      listeners.add(cb);
      return () => void listeners.delete(cb);
    },
    async sendPrompt(id: string, text: string) {
      prompts.push(text);
      order.push(`prompt on ${f.bySession(id) === f.laptop ? "laptop" : "desktop"}`);
      setTimeout(() => {
        for (const l of [...listeners]) l(id, "working", null);
        for (const l of [...listeners]) l(id, "done", null);
      }, 0);
      return "sent" as const;
    },
    lastResponse: async () => "LANDING: READY",
    stopSession: () => {},
  };
  const wrap = <A extends unknown[], R>(name: string, fn: (...a: A) => Promise<R>) =>
    async (...a: A) => {
      order.push(`${name} ${String(a[0])}${name === "fetchBundle" ? ` into ${String(a[2])}` : ""}`);
      return fn(...a);
    };
  port.fetchBundle = wrap("fetchBundle", port.fetchBundle);
  const outcome = (fn: string) => async (_root: string, branch: string): Promise<LandResult> => {
    landed.push(`${fn} ${branch}`);
    const o = lands.shift() ?? "landed";
    return { outcome: o, head: o === "landed" ? "abc1234" : null, message: o };
  };
  const lander = (store: ReturnType<typeof createRunStore>) =>
    createLander({ store, port, land: outcome("land"), landFetched: outcome("landFetched"), machines: f.machines });
  return { f, prompts, landed, order, lander };
}

describe("landing a task from the laptop", () => {
  it("sends home's target before the landing turn, brings the branch home and lands it there", async () => {
    const { f, prompts, landed, order, lander } = landingSetup(["behind", "landed"]);
    const { store, run } = await setupRun();
    const t = await store.putTask({ runId: run.id, title: "The shader task", source: "brief", machine: "L" });
    await startTaskWorker({ store, port: f.port, machines: f.machines }, run.id, t.id);
    order.length = 0;
    const l = lander(store);
    expect(await l.land(run.id, t.id)).toBe("landed");
    const branch = `agent/${run.id}-${t.id}`;
    expect(order).toEqual([
      `fetchBundle pl into ${homeBranch(run.id)}`,
      "prompt on laptop",
      `fetchBundle pd into ${branch}`,
      // Behind: home's target again, the rebase again, home again.
      `fetchBundle pl into ${homeBranch(run.id)}`,
      "prompt on laptop",
      `fetchBundle pd into ${branch}`,
    ]);
    expect(prompts[0]).toContain(`git rebase ${homeBranch(run.id)}`);
    expect(prompts[0]).toContain("(the run's `main` from its home machine, sent here just now)");
    expect(prompts[0]).toContain("Workbench fast-forwards `main` to your branch itself");
    expect(landed).toEqual([`landFetched ${branch}`, `landFetched ${branch}`]);
    expect((await store.tasks(run.id))[0]).toMatchObject({ state: "landed" });
    l.dispose();
  });

  it("names the laptop where an unlanded task's work stays", async () => {
    const { f, lander } = landingSetup(["failed", "failed"]);
    const { store, run } = await setupRun();
    const t = await store.putTask({ runId: run.id, title: "The shader task", source: "brief", machine: "L" });
    await startTaskWorker({ store, port: f.port, machines: f.machines }, run.id, t.id);
    const l = lander(store);
    expect(await l.land(run.id, t.id)).toBe("yours");
    const d = (await store.decisions(run.id, true)).find((x) => x.kind === "landing")!;
    expect(d.context).toMatch(/in slot game-slot-1 on laptop\.$/);
    await store.answer(d.id, "leave it unlanded");
    await flush();
    const posts = await store.posts(run.id, null, 50);
    expect(posts.find((p) => p.kind === "unlanded")?.body).toMatch(/in slot game-slot-1 on laptop\.$/);
    l.dispose();
  });
});

describe("moving a task", () => {
  it("from the menu: posted as yours, and the orchestrator told", async () => {
    const f = fleet();
    const { backend, store, run } = await setupRun();
    const t = await store.putTask({ runId: run.id, title: "The shader task", source: "brief" });
    const deps = { store, machines: f.machines, project: (id: string) => (id === "pd" ? HOME : null) };
    expect(machinesView(f.machines, HOME, [])).toEqual({ choices: [{ id: "", name: "desktop", home: true }, { id: "L", name: "laptop", home: false }], names: {} });
    expect((await moveTask(deps, run.id, t.id, "L")).machine).toBe("L");
    expect(machinesView(f.machines, HOME, await store.tasks(run.id)).names).toEqual({ L: "laptop" });
    await moveTask(deps, run.id, t.id, null);
    const posts = await store.posts(run.id, null, 20);
    expect(posts.filter((p) => p.kind === "moved").map((p) => [p.author, p.body])).toEqual([
      ["you", 'You moved "The shader task" to laptop.'],
      ["you", 'You moved "The shader task" to desktop (home).'],
    ]);
    expect(backend.data.events.filter((e) => e.kind === "task_machine").map((e) => e.data)).toEqual([
      { taskId: t.id, machine: "laptop" },
      { taskId: t.id, machine: null },
    ]);
  });

  it("never moves a started task, nor to a machine without the project; one that's off, the task waits for", async () => {
    const bare = fleet({ laptopProjects: [project({ id: "x", name: "Notes" })] });
    const { store, run } = await setupRun();
    const t = await store.putTask({ runId: run.id, title: "The shader task", source: "brief" });
    const deps = (m: RunMachines) => ({ store, machines: m, project: () => HOME });
    await expect(moveTask(deps(bare.machines), run.id, t.id, "L")).rejects.toThrow("Laptop doesn't have the project Game.");
    // The menu never offers it.
    expect(machinesView(bare.machines, HOME, []).choices.map((c) => c.name)).toEqual(["desktop"]);
    // Off (AM6.5): offered, marked off, and the move is posted as a wait.
    const off = fleet({ laptopOn: false });
    expect(machinesView(off.machines, HOME, []).choices).toEqual([
      { id: "", name: "desktop", home: true },
      { id: "L", name: "laptop", home: false, off: true },
    ]);
    expect((await moveTask(deps(off.machines), run.id, t.id, "L")).machine).toBe("L");
    expect((await store.posts(run.id, null, 10)).slice(-1)[0]?.body).toBe('You moved "The shader task" to laptop, which is off: it waits for it.');
    // Off, but it last showed no such project: never offered.
    const offBare: RunMachines = { ...off.machines, members: () => [{ id: "L", name: "laptop", online: false, canWake: true, projects: [project({ id: "x", name: "Notes" })] }] };
    expect(machinesView(offBare, HOME, []).choices.map((c) => c.name)).toEqual(["desktop"]);
    await store.putTask({ id: t.id, runId: run.id, title: t.title, source: t.source, state: "running", machine: null });
    expect(cantMove({ ...t, state: "running" }, null, fleet().machines, HOME)).toMatch(/only a task that hasn't started can move/);
    await expect(moveTask(deps(fleet().machines), run.id, t.id, "L")).rejects.toThrow(/is running: only a task that hasn't started/);
  });
});

describe("the orchestrator's board tools", () => {
  async function tools() {
    const f = fleet();
    const { store, run } = await setupRun();
    await store.setThread(run.id, "th1");
    const host = { store, port: { ...f.port, listSessions: () => [] }, machines: f.machines, autopilot: { get: () => undefined }, spentToday: async () => 0 } as unknown as RunHost;
    const all = orchestratorTools(host);
    const ctx = { threadId: "th1" } as never;
    const tool = (name: string) => (input: unknown) => all.find((t) => t.name === name)!.run(input as never, ctx);
    return { store, run, tool };
  }

  it("put a task on a machine only when the user named it", async () => {
    const { store, run, tool } = await tools();
    // The brief named the laptop.
    const added = (await tool("add_task")({ title: "The shader task", machine: "laptop" })) as { id: string; machine: string };
    expect(added.machine).toBe("laptop");
    expect((await store.tasks(run.id))[0].machine).toBe("L");
    const other = (await tool("add_task")({ title: "Make the level" })) as { id: string };
    await expect(tool("add_task")({ title: "Tests", machine: "tablet" })).rejects.toThrow('no machine "tablet"');
    // Back home needs no naming; another machine does.
    await tool("update_task")({ task_id: added.id, machine: "home" });
    expect((await store.tasks(run.id)).find((t) => t.id === added.id)?.machine).toBeNull();
    const posts = await store.posts(run.id, null, 20);
    expect(posts.find((p) => p.kind === "moved")).toMatchObject({ author: "orchestrator", body: 'Moved "The shader task" to desktop (home), as you asked.' });
    // A started task doesn't move.
    await store.putTask({ id: other.id, runId: run.id, title: "Make the level", source: "brief", state: "running" });
    await expect(tool("update_task")({ task_id: other.id, machine: "laptop" })).rejects.toThrow(/only a task that hasn't started/);
  });

  it("carry out a machine said to Duck (AM6.6): tell_run puts the words in the run, update_task moves the task", async () => {
    const f = fleet();
    const backend = fakeRunBackend();
    const store = createRunStore(backend, () => backend.clock.now);
    const run = await store.start("pd", "Make the level", false);
    await store.setThread(run.id, "th1");
    const t = await store.putTask({ runId: run.id, title: "The shader task", source: "brief" });
    const host = { store, port: f.port, machines: f.machines } as unknown as RunHost;
    const update = orchestratorTools(host).find((x) => x.name === "update_task")!;
    const move = () => update.run({ task_id: t.id, machine: "laptop" } as never, { threadId: "th1" } as never);
    await expect(move()).rejects.toThrow("a task's machine follows the user's own words only");
    const said = "Run the shader task on the laptop";
    const duck = { ...toolCtx(fakePort({ projects: [HOME] })), runs: store, request: said };
    expect(await tellRun.run({ message: said }, duck)).toMatch(/^Sent to the Game run/);
    await move();
    expect((await store.tasks(run.id))[0].machine).toBe("L");
    // run_status names it.
    const status = (await runStatus.run({}, { ...duck, fleet: { machines: () => [{ id: "L", name: "laptop" }] } } as never)) as { runs: { home?: string; tasks: { machine?: string }[] }[] };
    expect(status.runs[0].tasks[0].machine).toBe("laptop");
  });

  it("refuse a machine the user didn't name", async () => {
    const backend = fakeRunBackend();
    const store = createRunStore(backend, () => backend.clock.now);
    const run = await store.start("pd", "Make the level", false);
    await store.setThread(run.id, "th1");
    const f = fleet();
    const host = { store, port: f.port, machines: f.machines } as unknown as RunHost;
    const add = orchestratorTools(host).find((t) => t.name === "add_task")!;
    await expect(add.run({ title: "Spread the load", machine: "laptop" } as never, { threadId: "th1" } as never)).rejects.toThrow(
      "a task's machine follows the user's own words only",
    );
    // Their message this turn names it: then it's theirs.
    await store.say(run.id, "put the shader work on the laptop please");
    await expect(add.run({ title: "The shader task", machine: "laptop" } as never, { threadId: "th1" } as never)).resolves.toMatchObject({ machine: "laptop" });
  });

  it("show each task's machine, and which machines have the project", async () => {
    const { tool } = await tools();
    await tool("add_task")({ title: "The shader task", machine: "laptop" });
    const state = (await tool("run_state")({})) as { settings: { machines: string[] }; board: { machine?: string }[] };
    expect(state.settings.machines).toEqual(["desktop (home)", "laptop"]);
    expect(state.board[0].machine).toBe("laptop");
  });
});

describe("a new thread's briefing", () => {
  it("still names each task's machine", async () => {
    const { store, run } = await setupRun();
    await store.putTask({ runId: run.id, title: "The shader task", source: "brief", machine: "L" });
    await store.putTask({ runId: run.id, title: "Make the level", source: "brief" });
    const record = await runRecord(store, run.id, async () => null, (id) => (id === "L" ? "laptop" : null));
    const text = briefingText(run, null, record, "your previous thread grew too long");
    expect(text).toContain('"The shader task" (');
    expect(text).toMatch(/"The shader task" \([^)]*\) — on laptop \(the user's choice\)/);
    expect(text).not.toMatch(/"Make the level" \([^)]*\) — on/);
  });
});
