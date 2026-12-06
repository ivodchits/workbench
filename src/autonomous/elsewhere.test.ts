// AM6.7: runs that live elsewhere. A run's home is its project's machine, which
// can be another one than Duck's: a task with no machine starts and lands there,
// through the port, and a task put on Duck's own machine is the one that travels.
// When Duck's lease moves, the runs it finds keep their home, so the same holds
// from the other side.

import { describe, expect, it } from "vitest";

import { fakePort, project, type FakePort } from "../assistant/fakePort.test-util";
import type { SessionPhase } from "../assistant/port";
import { homeBranch, machinesFor, projectElsewhere, runMachines, type RunMachines } from "./away";
import { fakeRunBackend } from "./fakeBackend.test-util";
import { createLander } from "./landing";
import { isWaits, startMachineWatch } from "./offline";
import { createRunStore } from "./store";
import { startTaskWorker } from "./workers";

const DESK_GAME = project({ id: "pd", name: "Game", rootPath: "C:/w/game", gitRemote: "github.com/me/game" });
const LAP_GAME = project({ id: "pl", name: "game", rootPath: "D:/code/game", gitRemote: "github.com/me/game" });
const NAMES: Record<string, string> = { D: "desktop", L: "laptop" };

const flush = async () => {
  for (let i = 0; i < 40; i++) await new Promise((r) => setTimeout(r, 0));
};

/** The desktop and the laptop, each with its Workbench; Duck runs on `duck`. The
 *  router sends a call to the machine whose project or session it names. */
function fleet(duck: "D" | "L", opts: { otherOn?: boolean } = {}) {
  const desk = fakePort({ projects: [DESK_GAME], branches: { pd: { main: "d1" } } });
  const lap = fakePort({ projects: [LAP_GAME], branches: { pl: { main: "l1" } } });
  // Worker ids don't clash between the two fakes: the desktop's start at 2.
  void desk.createSession({ projectId: "pd" });
  const byId: Record<string, FakePort> = { D: desk, L: lap };
  const other = duck === "D" ? "L" : "D";
  let on = opts.otherOn ?? true;
  const changes = new Set<(id: string, online: boolean) => void>();
  const machines: RunMachines = {
    home: () => ({ id: duck, name: NAMES[duck] }),
    here: () => ({ id: duck, name: NAMES[duck], projects: byId[duck].listProjects() }),
    connected: () => (on ? [{ id: other, name: NAMES[other], projects: byId[other].listProjects() }] : []),
    name: (id) => NAMES[id] ?? null,
    members: () => [{ id: other, name: NAMES[other], online: on, canWake: false, projects: byId[other].listProjects() }],
    wake: () => Promise.reject(new Error("no waking here")),
    onChange: (cb) => {
      changes.add(cb);
      return () => void changes.delete(cb);
    },
  };
  const of = (pid: string) => (lap.listProjects().some((p) => p.id === pid) ? lap : desk);
  const bySession = (id: string) => (lap.listSessions().some((s) => s.id === id) ? lap : desk);
  const phases = new Set<(id: string, p: SessionPhase, prev: SessionPhase | null) => void>();
  const order: string[] = [];
  const where = (f: FakePort) => (f === lap ? "laptop" : "desktop");
  const port = {
    listProjects: () => [...desk.listProjects(), ...lap.listProjects()],
    listSessions: () => [...desk.listSessions(), ...lap.listSessions()],
    startWorker: (o: Parameters<FakePort["startWorker"]>[0]) => {
      order.push(`start ${o.projectId} from ${o.base}`);
      return of(o.projectId).startWorker(o);
    },
    gitHeads: (pid: string) => of(pid).gitHeads(pid),
    bundleBranch: (pid: string, b: string | null, have: string[]) => of(pid).bundleBranch(pid, b, have),
    fetchBundle: (pid: string, b: Parameters<FakePort["fetchBundle"]>[1], into: string) => {
      order.push(`fetchBundle ${pid} into ${into}`);
      return of(pid).fetchBundle(pid, b, into);
    },
    landBranch: (pid: string, branch: string, target: string, fetched: boolean) => {
      order.push(`land on ${where(of(pid))}${fetched ? " (fetched)" : ""}`);
      return of(pid).landBranch(pid, branch, target, fetched);
    },
    onPhase(cb: (id: string, p: SessionPhase, prev: SessionPhase | null) => void) {
      phases.add(cb);
      return () => void phases.delete(cb);
    },
    async sendPrompt(id: string) {
      order.push(`prompt on ${where(bySession(id))}`);
      setTimeout(() => {
        for (const l of [...phases]) l(id, "working", null);
        for (const l of [...phases]) l(id, "done", null);
      }, 0);
      return "sent" as const;
    },
    lastResponse: async () => "LANDING: READY",
    stopSession: () => {},
  };
  const setOn = (v: boolean) => {
    on = v;
    for (const cb of [...changes]) cb(other, v);
  };
  return { desk, lap, machines, port, order, setOn };
}

/** Duck's runs: each one's home is its project's machine. */
function runs(machines: RunMachines, backend = fakeRunBackend()) {
  const store = createRunStore(backend, () => backend.clock.now, (pid) => projectElsewhere(machines, pid) ?? machines.home());
  return { store, backend };
}

describe("a run on another machine's project", () => {
  it("has that machine for its home, and this one among the others", async () => {
    const f = fleet("D");
    const { store } = runs(f.machines);
    const run = await store.start("pl", "Make the level", false, { target: "main" });
    expect(store.settings(run.id).home).toEqual({ id: "L", name: "laptop" });
    const view = runMachines(f.machines, store.settings(run.id).home);
    expect(view.home()).toEqual({ id: "L", name: "laptop" });
    expect(view.connected().map((m) => m.id)).toEqual(["D"]);
    expect(machinesFor(view, LAP_GAME)).toEqual([
      { id: "", name: "laptop", home: true },
      { id: "D", name: "desktop", home: false },
    ]);
    // A run on this machine's project sees the machines as before.
    const here = await store.start("pd", "Tidy up", false);
    expect(runMachines(f.machines, store.settings(here.id).home)).toBe(f.machines);
  });

  it("starts and lands its home tasks there, and a task put here travels (from the desktop)", async () => {
    const f = fleet("D");
    const { store } = runs(f.machines);
    const run = await store.start("pl", "Make the level", false, { target: "main" });
    const level = await store.putTask({ runId: run.id, title: "The level", source: "brief" });
    const shader = await store.putTask({ runId: run.id, title: "The shader", source: "brief", machine: "D" });
    const deps = { store, port: f.port, machines: f.machines };
    await startTaskWorker(deps, run.id, level.id);
    await startTaskWorker(deps, run.id, shader.id);
    expect(f.order).toEqual([
      // Home's: on the laptop, from its own target; nothing travels.
      "start pl from main",
      // Here's: the laptop's target comes here first.
      `fetchBundle pd into ${homeBranch(run.id)}`,
      `start pd from ${homeBranch(run.id)}`,
    ]);
    const posts = (await store.posts(run.id, null, 50)).filter((p) => p.kind === "started").map((p) => p.body);
    expect(posts[0]).toMatch(/^Started "The level" in game-slot-1/);
    expect(posts[1]).toMatch(/^Started "The shader" on desktop in game-slot-1/);
    expect(store.settings(run.id)).toMatchObject({ slots: ["game-slot-1"], slotsAway: { D: ["game-slot-1"] } });

    f.order.length = 0;
    const lander = createLander({ store, port: f.port, machines: f.machines });
    expect(await lander.land(run.id, level.id)).toBe("landed");
    expect(f.order).toEqual(["prompt on laptop", "land on laptop"]);
    f.order.length = 0;
    expect(await lander.land(run.id, shader.id)).toBe("landed");
    const branch = `agent/${run.id}-${shader.id}`;
    expect(f.order).toEqual([`fetchBundle pd into ${homeBranch(run.id)}`, "prompt on desktop", `fetchBundle pl into ${branch}`, "land on laptop (fetched)"]);
    // The laptop's target is where both landed.
    expect(f.lap.calls.filter((c) => c.name === "landBranch").map((c) => c.args)).toEqual([
      ["pl", `agent/${run.id}-${level.id}`, "main", false],
      ["pl", branch, "main", true],
    ]);
    expect(f.desk.calls.some((c) => c.name === "landBranch")).toBe(false);
    lander.dispose();
  });

  it("waits for its home when that's off, and starts there when it connects", async () => {
    const f = fleet("D", { otherOn: false });
    const { store } = runs(f.machines);
    // Started while the laptop was on; it went off since.
    const run = await store.start("pd", "x", false);
    await store.setSettings(run.id, { home: { id: "L", name: "laptop" }, target: "main" } as never);
    const t = await store.putTask({ runId: run.id, title: "The level", source: "brief" });
    const started: string[] = [];
    const timers: (() => void)[] = [];
    const watch = startMachineWatch({
      store,
      machines: f.machines,
      port: f.port,
      autopilot: { get: () => undefined, pause: () => {}, resume: async () => {}, stop: () => {} } as never,
      startWorker: async (_r, id) => void started.push(id),
      later: (_ms, fn) => (timers.push(fn), () => {}),
      now: () => 0,
    });
    const e = await watch.beforeStart(run.id, t.id).catch((x: unknown) => x);
    expect(isWaits(e)).toBe(true);
    expect(store.settings(run.id).away[t.id]).toMatchObject({ machine: "L", why: "off" });
    expect((await store.posts(run.id, null, 20)).find((p) => p.kind === "waiting")?.body).toMatch(/"The level" waits for laptop, which is off/);
    f.setOn(true);
    await watch.changed("L", true);
    await flush();
    expect(started).toEqual([t.id]);
    expect(store.settings(run.id).away[t.id]).toBeUndefined();
    await expect(watch.beforeStart(run.id, t.id)).resolves.toBeUndefined();
    watch.stop();
  });
});

describe("Duck's lease moving mid-run", () => {
  it("keeps the run going from the new main: its home stays where it was", async () => {
    // The desktop started a run on its project, with a task on the laptop.
    const before = fleet("D");
    const backend = fakeRunBackend();
    const { store: was } = runs(before.machines, backend);
    const run = await was.start("pd", "Make the level", false, { target: "main" });
    const level = await was.putTask({ runId: run.id, title: "The level", source: "brief" });
    const shader = await was.putTask({ runId: run.id, title: "The shader", source: "brief", machine: "L" });

    // The laptop is Duck's main now, and finds the run in Duck's database.
    const after = fleet("L");
    const { store } = runs(after.machines, backend);
    backend.leaseMoved = true;
    expect(await store.load()).toEqual([]);
    expect(store.run(run.id)?.state).toBe("running");
    expect(store.settings(run.id).home).toEqual({ id: "D", name: "desktop" });
    const deps = { store, port: after.port, machines: after.machines };
    await startTaskWorker(deps, run.id, level.id);
    await startTaskWorker(deps, run.id, shader.id);
    // Home's task on the desktop; the laptop's still gets home's target sent first.
    expect(after.order).toEqual(["start pd from main", `fetchBundle pl into ${homeBranch(run.id)}`, `start pl from ${homeBranch(run.id)}`]);

    after.order.length = 0;
    const lander = createLander({ store, port: after.port, machines: after.machines });
    expect(await lander.land(run.id, level.id)).toBe("landed");
    expect(await lander.land(run.id, shader.id)).toBe("landed");
    expect(after.order.filter((x) => x.startsWith("land"))).toEqual(["land on desktop", "land on desktop (fetched)"]);
    lander.dispose();
  });
});
