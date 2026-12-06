// AM6.5: machines that are off. A task on one waits for it, wakes it, or comes to
// you after 30 minutes; it never runs at home silently. A machine going away
// mid-task blocks its task until it's back. A machine without the project is a
// decision with no default.

import { describe, expect, it } from "vitest";

import { project } from "../assistant/fakePort.test-util";
import type { ProjectRef, SessionRef } from "../assistant/port";
import type { Task } from "../ipc/autonomous";
import type { FleetMachine, RunMachines } from "./away";
import { fakeRunBackend } from "./fakeBackend.test-util";
import { AWAY_ASK_MS, BACK_WAIT_MS, DROP, HERE, isWaits, onMachine, RUN_HERE, startMachineWatch, WAIT, type MachineWatch } from "./offline";
import { nextTask } from "./scheduler";
import { nowView } from "./nowView";
import { eventText } from "./pump";
import { createRunStore } from "./store";

const HOME = project({ id: "pd", name: "Game", rootPath: "C:/w/game", gitRemote: "github.com/me/game" });
const LAPTOP_GAME = project({ id: "pl", name: "game", rootPath: "D:/code/game", gitRemote: "github.com/me/game" });
const SERVER = { id: "S", name: "server" };

const flush = async () => {
  for (let i = 0; i < 40; i++) await new Promise((r) => setTimeout(r, 0));
};

/** The desktop (home), the laptop (off or on, woken or not) and a server. */
async function setup(opts: { canWake?: boolean; laptopProjects?: ProjectRef[]; laptopOn?: boolean; serverOn?: boolean } = {}) {
  const backend = fakeRunBackend();
  const clock = backend.clock;
  const store = createRunStore(backend, () => clock.now);
  const run = await store.start("pd", "Make the level, and do the shader task on the laptop", false);
  let laptopOn = opts.laptopOn ?? false;
  const subs = new Set<(id: string, online: boolean) => void>();
  const woken: string[] = [];
  const laptopProjects = opts.laptopProjects ?? [LAPTOP_GAME];
  const machines: RunMachines = {
    home: () => ({ id: "D", name: "desktop" }),
    connected: () => [
      ...(laptopOn ? [{ id: "L", name: "laptop", projects: laptopProjects }] : []),
      ...(opts.serverOn ? [{ ...SERVER, projects: [project({ id: "ps", name: "Game", gitRemote: "github.com/me/game" })] }] : []),
    ],
    name: (id) => ({ L: "laptop", D: "desktop", S: "server" })[id] ?? null,
    members: (): FleetMachine[] => [{ id: "L", name: "laptop", online: laptopOn, canWake: !!opts.canWake, projects: laptopOn ? laptopProjects : null }],
    wake: async (id) => {
      woken.push(id);
      return "sent";
    },
    onChange: (cb) => {
      subs.add(cb);
      return () => void subs.delete(cb);
    },
  };
  const sessions: SessionRef[] = [];
  const pilots = new Map<string, { state: "running" | "paused" | "stopped" }>();
  const autopilot = {
    get: (id: string) => (pilots.has(id) ? ({ state: pilots.get(id)!.state } as never) : null),
    pause: (id: string) => void (pilots.get(id)!.state = "paused"),
    resume: async (id: string) => {
      pilots.get(id)!.state = "running";
      return null as never;
    },
    stop: (id: string) => void (pilots.get(id)!.state = "stopped"),
  };
  const timers: { at: number; fn: () => void; off: boolean }[] = [];
  const later = (ms: number, fn: () => void) => {
    const t = { at: clock.now + ms, fn, off: false };
    timers.push(t);
    return () => void (t.off = true);
  };
  /** Move the clock on, running what comes due. */
  const pass = async (ms: number) => {
    clock.now += ms;
    for (const t of timers.filter((x) => !x.off && x.at <= clock.now)) {
      t.off = true;
      t.fn();
    }
    await flush();
  };
  const started: { taskId: string; machine: string | null }[] = [];
  let n = 0;
  /** The orchestrator's start: the watch first, then a worker (a fake one). */
  const startWorker = async (runId: string, taskId: string) => {
    await watch.beforeStart(runId, taskId);
    const t = (await store.tasks(runId)).find((x) => x.id === taskId)!;
    const session = `w${++n}`;
    sessions.push({ id: session, projectId: t.machine ? "pl" : "pd", title: t.title, phase: "working" } as SessionRef);
    pilots.set(session, { state: "running" });
    started.push({ taskId, machine: t.machine });
    return store.putTask({ ...t, state: "running", session, slot: "game-slot-1", branch: `agent/${runId}-${taskId}`, started: clock.now });
  };
  const watch: MachineWatch = startMachineWatch({
    store,
    machines,
    port: { listProjects: () => [HOME, ...(laptopOn ? [LAPTOP_GAME] : [])], listSessions: () => sessions },
    autopilot: autopilot as never,
    startWorker,
    later,
    now: () => clock.now,
  });
  const connect = async (on: boolean) => {
    laptopOn = on;
    if (!on) sessions.splice(0, sessions.length, ...sessions.filter((s) => s.projectId !== "pl"));
    for (const cb of subs) cb("L", on);
    await watch.changed("L", on);
    await flush();
  };
  const posts = async () => (await store.posts(run.id, null, 50)).map((p) => p.body);
  const task = async (id: string) => (await store.tasks(run.id)).find((t) => t.id === id)!;
  return { backend, store, run, machines, woken, sessions, pilots, startWorker, connect, pass, started, posts, task, watch };
}

/** Start it, expecting it to wait. */
async function startWaits(s: Awaited<ReturnType<typeof setup>>, t: Task) {
  const e = await s.startWorker(s.run.id, t.id).then(
    () => null,
    (x: unknown) => x,
  );
  expect(isWaits(e)).toBe(true);
  return e as Error;
}

describe("a machine that's off", () => {
  it("is woken when it can be, and the task starts there once it connects", async () => {
    const s = await setup({ canWake: true });
    const t = await s.store.putTask({ runId: s.run.id, title: "The shader task", source: "brief", machine: "L" });
    const e = await startWaits(s, t);
    expect(e.message).toBe('"The shader task" waits for laptop, which is off (being woken): it starts when laptop connects, and the next task goes meanwhile');
    expect(s.woken).toEqual(["L"]);
    expect((await s.posts()).slice(-1)[0]).toBe('"The shader task" waits for laptop, which is off: waking it. It starts once laptop connects.');
    expect((await s.task(t.id)).state).toBe("queued");
    await s.connect(true);
    expect(s.started).toEqual([{ taskId: t.id, machine: "L" }]);
    expect((await s.task(t.id)).state).toBe("running");
    expect(s.store.settings(s.run.id).away).toEqual({});
    expect(s.backend.data.events.filter((x) => x.kind === "machine_online").map((x) => x.data)).toEqual([{ machine: "laptop", starting: [t.id], back: [] }]);
  });

  it("makes the task wait, posted once, while the next task gets the slot; it starts when the laptop connects", async () => {
    const s = await setup();
    const t = await s.store.putTask({ runId: s.run.id, title: "The shader task", source: "brief", machine: "L" });
    const other = await s.store.putTask({ runId: s.run.id, title: "The level", source: "brief" });
    await startWaits(s, t);
    await startWaits(s, t);
    expect(s.woken).toEqual([]);
    expect((await s.posts()).filter((p) => p.includes("waits for laptop"))).toEqual([
      '"The shader task" waits for laptop, which is off. It starts when laptop connects; the next task goes meanwhile.',
    ]);
    // The scheduler skips it: the level is next.
    const settings = s.store.settings(s.run.id);
    expect(nextTask(await s.store.tasks(s.run.id), settings)?.id).toBe(other.id);
    // The now strip: it waits for the laptop.
    const v = nowView(s.store.run(s.run.id)!, await s.store.tasks(s.run.id), [], [], (id) => (id === "L" ? "laptop" : null));
    expect(v.tasks.map((x) => [x.title, x.state, x.word])).toEqual([["The shader task", "waiting", "waits for laptop"]]);
    expect(v.rest).toBe("1 queued");
    await s.connect(true);
    expect(s.started.map((x) => x.taskId)).toEqual([t.id]);
  });

  it("asks after 30 minutes; waiting keeps it waiting, and 'run it here' starts it at home", async () => {
    const s = await setup();
    const t = await s.store.putTask({ runId: s.run.id, title: "The shader task", source: "brief", machine: "L" });
    await startWaits(s, t);
    await s.pass(AWAY_ASK_MS - 1000);
    expect(await s.store.decisions(s.run.id, true)).toEqual([]);
    await s.pass(1000);
    const [d] = await s.store.decisions(s.run.id, true);
    expect(d.kind).toBe("machine");
    expect(d.question).toBe('"The shader task" has waited 30 minutes for laptop, which is off. Wait for it, run it here, or drop it?');
    expect(d.options.map((o) => o.label)).toEqual([WAIT, RUN_HERE, DROP]);
    expect(d.defaultOption).toBe(WAIT);
    // Asked once.
    await s.pass(AWAY_ASK_MS);
    expect(await s.store.decisions(s.run.id, false)).toHaveLength(1);
    await s.store.answer(d.id, RUN_HERE);
    await flush();
    expect(s.started).toEqual([{ taskId: t.id, machine: null }]);
    expect((await s.posts()).some((p) => p === '"The shader task" runs on desktop instead of laptop.')).toBe(true);
    expect(s.store.settings(s.run.id).away).toEqual({});
  });

  it("drops it when you say so, and its wait ends when it's moved some other way", async () => {
    const s = await setup();
    const a = await s.store.putTask({ runId: s.run.id, title: "A", source: "brief", machine: "L" });
    const b = await s.store.putTask({ runId: s.run.id, title: "B", source: "brief", machine: "L" });
    await startWaits(s, a);
    await startWaits(s, b);
    await s.pass(AWAY_ASK_MS);
    const ds = await s.store.decisions(s.run.id, true);
    await s.store.answer(ds.find((d) => d.taskId === a.id)!.id, DROP);
    await flush();
    expect((await s.task(a.id)).state).toBe("dropped");
    // B is moved home from its chip: the wait and its question go.
    await s.store.putTask({ ...(await s.task(b.id)), machine: null });
    await flush();
    expect(s.store.settings(s.run.id).away).toEqual({});
    expect((await s.store.decisions(s.run.id, false)).find((d) => d.taskId === b.id)?.state).toBe("withdrawn");
    expect(s.started).toEqual([]);
  });
});

describe("a machine that goes away mid-task", () => {
  it("blocks the task and holds its shepherd, and it carries on when the machine is back", async () => {
    const s = await setup({ laptopOn: true });
    const t = await s.store.putTask({ runId: s.run.id, title: "The shader task", source: "brief", machine: "L" });
    const running = await s.startWorker(s.run.id, t.id);
    await s.connect(false);
    expect((await s.task(t.id)).state).toBe("blocked");
    expect(s.pilots.get(running.session!)!.state).toBe("paused");
    expect(s.store.settings(s.run.id).away[t.id]).toMatchObject({ machine: "L", why: "gone", held: true });
    expect((await s.posts()).slice(-1)[0]).toBe(
      `laptop went away with "The shader task" in progress: it waits for laptop. Its work stays on agent/${s.run.id}-${t.id} in slot game-slot-1 on laptop, and it carries on when laptop is back.`,
    );
    expect(s.backend.data.events.filter((x) => x.kind === "machine_offline").map((x) => x.data)).toEqual([{ machine: "laptop", tasks: [t.id] }]);
    // Back, its session a moment later.
    await s.connect(true);
    expect((await s.task(t.id)).state).toBe("blocked");
    s.sessions.push({ id: running.session!, projectId: "pl", title: "The shader task", phase: "idle" } as SessionRef);
    await s.pass(BACK_WAIT_MS[0]);
    expect((await s.task(t.id)).state).toBe("running");
    expect(s.pilots.get(running.session!)!.state).toBe("running");
    expect((await s.posts()).slice(-1)[0]).toBe('laptop is back: "The shader task" carries on.');
    expect(s.store.settings(s.run.id).away).toEqual({});
  });

  it("asks after 30 minutes; 'run it here' starts it afresh at home and says where the partial work waits", async () => {
    const s = await setup({ laptopOn: true });
    const t = await s.store.putTask({ runId: s.run.id, title: "The shader task", source: "brief", machine: "L" });
    const running = await s.startWorker(s.run.id, t.id);
    await s.connect(false);
    await s.pass(AWAY_ASK_MS);
    const [d] = await s.store.decisions(s.run.id, true);
    expect(d.question).toBe('laptop went away 30 minutes ago with "The shader task" in progress. Wait for it, run it here, or drop it?');
    expect(d.context).toBe(`Its work so far is on agent/${s.run.id}-${t.id} in slot game-slot-1 on laptop.`);
    await s.store.answer(d.id, RUN_HERE);
    await flush();
    expect(s.pilots.get(running.session!)!.state).toBe("stopped");
    expect(s.started.slice(-1)[0]).toEqual({ taskId: t.id, machine: null });
    expect((await s.task(t.id)).machine).toBeNull();
    expect(await s.posts()).toContain(`"The shader task" starts again on desktop. Its partial work waits on agent/${s.run.id}-${t.id} in slot game-slot-1 on laptop.`);
  });

  it("tells the orchestrator when the session didn't come back with the machine", async () => {
    const s = await setup({ laptopOn: true });
    const t = await s.store.putTask({ runId: s.run.id, title: "The shader task", source: "brief", machine: "L" });
    await s.startWorker(s.run.id, t.id);
    await s.connect(false);
    await s.connect(true);
    for (const ms of BACK_WAIT_MS) await s.pass(ms);
    expect((await s.posts()).slice(-1)[0]).toMatch(/^laptop is back, but "The shader task"'s worker session isn't there/);
    expect(s.backend.data.events.some((x) => x.kind === "worker_stopped")).toBe(true);
    expect(s.store.settings(s.run.id).away).toEqual({});
  });
});

describe("a machine without the project", () => {
  it("starts nothing there: a decision with no default, here, another machine that has it, or drop", async () => {
    const s = await setup({ laptopOn: true, serverOn: true, laptopProjects: [project({ id: "x", name: "Notes" })] });
    const t = await s.store.putTask({ runId: s.run.id, title: "The shader task", source: "brief", machine: "L" });
    const e = await startWaits(s, t);
    expect(e.message).toBe('laptop doesn\'t have the project Game: the user decides where "The shader task" runs instead');
    expect(s.started).toEqual([]);
    const [d] = await s.store.decisions(s.run.id, true);
    expect(d.defaultOption).toBeNull();
    expect(d.options.map((o) => o.label)).toEqual([HERE, onMachine("server"), DROP]);
    // Asked once, and it's skipped meanwhile.
    await startWaits(s, t);
    expect(await s.store.decisions(s.run.id, false)).toHaveLength(1);
    expect(nextTask(await s.store.tasks(s.run.id), s.store.settings(s.run.id))).toBeNull();
    // No 30-minute question on top.
    await s.pass(AWAY_ASK_MS);
    expect(await s.store.decisions(s.run.id, false)).toHaveLength(1);
    await s.store.answer(d.id, "On server");
    await flush();
    expect((await s.task(t.id)).machine).toBe("S");
    expect(s.started).toEqual([{ taskId: t.id, machine: "S" }]);
  });
});

describe("what the orchestrator and the now strip say", () => {
  it("reads a machine going and coming in plain words", () => {
    const t = { id: "t1", title: "Shader" } as Task;
    const ev = (kind: string, data: unknown) => eventText({ id: 1, runId: "r", dir: "in", kind, data, at: 0, handled: null }, [t], []);
    expect(ev("machine_offline", { machine: "laptop", tasks: ["t1"] })).toContain('laptop went away with "Shader" in progress. Each waits for it');
    expect(ev("machine_online", { machine: "laptop", starting: ["t1"], back: [] })).toContain('laptop connected. Waiting for it: "Shader"; Workbench starts it there now.');
  });

  it("shows a task gone with its machine as waiting for it", () => {
    const tasks = [{ id: "g", title: "Shader", state: "blocked", ord: 1, started: 5, machine: "L" } as Task];
    const run = { state: "running" as const, settings: { away: { g: { machine: "L", why: "gone", since: 9, decision: null, held: true } } } };
    expect(nowView(run, tasks, [], [], () => "laptop").tasks.map((x) => [x.state, x.word, x.since])).toEqual([["waiting", "waits for laptop", 5]]);
  });
});
