// Machines that are off (autonomous plan AM6.5). A task you put on another machine
// never runs at home silently: when its machine is off, or goes away while its
// worker is at it, the task waits for that machine, wakes it, or comes to you.
//
// - **Off when it's to start:** a machine that can be woken (F4.1) is woken; either
//   way the task waits (`settings.away`, "waits for the laptop" in the feed and the
//   now strip) and starts when that machine connects. Meanwhile it's skipped, so
//   the next task gets the slot.
// - **Gone mid-task:** its worker's task is blocked ("the laptop went away"), its
//   shepherd held, its work left on its branch there. When the machine is back and
//   the session with it, the shepherd goes on.
// - **After 30 minutes** of either, a decision: wait (the default), run it here, or
//   drop it. "Run it here" starts it afresh at home; for a task that had started,
//   the post says where its partial work waits.
// - **No project there:** a decision with no default: here, another machine that
//   has it, or drop it.
// - The orchestrator hears `machine_online` / `machine_offline` for the tasks they
//   touch; anything you answer in your own words is its to carry out.
// - **A run's home on another machine (AM6.7)** that's off: its home tasks wait
//   for it the same way (woken when it can be), and go with it mid-task. After 30
//   minutes you're asked to wait or drop it: nothing can land elsewhere anyway.

import type { AutopilotManager } from "../assistant/autopilot";
import type { WorkbenchPort } from "../assistant/port";
import type { Decision, Run, Task } from "../ipc/autonomous";
import { homeAway, machineLabel, projectOn, runMachines, type RunMachines } from "./away";
import type { Away } from "./settings";
import type { RunStore } from "./store";
import { failed } from "./trace";

/** How long a task waits for its machine before you're asked. */
export const AWAY_ASK_MS = 30 * 60_000;
/** When a machine is back, how long its worker's session gets to show up again. */
export const BACK_WAIT_MS = [3_000, 10_000, 30_000, 60_000];

export const WAIT = "wait";
export const RUN_HERE = "run it here";
export const DROP = "drop it";
/** The missing-project decision's answers: home, another machine, or drop it. */
export const HERE = "here";
export const onMachine = (name: string) => `on ${name}`;

/** The option an answer names (labels compared loosely), else null: your own words. */
const optionOf = (labels: readonly string[], answer: string | null) => {
  const want = (answer ?? "").trim().toLowerCase();
  return labels.find((l) => l.trim().toLowerCase() === want) ?? null;
};

/** A start that turned into a wait: the task waits for its machine, or for you. */
export class Waits extends Error {
  readonly waits = true;
}
export const isWaits = (e: unknown): e is Waits => !!e && typeof e === "object" && (e as { waits?: unknown }).waits === true;

/** Where a machine decision came from. */
interface Origin {
  away: string;
  machine: string;
  why: Away["why"];
  /** The missing-project decision's machines, by option label. */
  machines?: Record<string, string>;
}

function originOf(d: Pick<Decision, "kind" | "origin">): Origin | null {
  const o = d.origin as Partial<Origin> | null;
  return d.kind === "machine" && o && typeof o.away === "string" && typeof o.machine === "string" && typeof o.why === "string"
    ? { away: o.away, machine: o.machine, why: o.why, ...(o.machines && typeof o.machines === "object" && { machines: o.machines }) }
    : null;
}

/** The task is waiting because its machine went while it worked: the decisions and
 *  prompts about it stay as they are until the machine is back. */
export const goneAway = (store: Pick<RunStore, "settings">, runId: string, taskId: string | null) =>
  !!taskId && store.settings(runId).away[taskId]?.why === "gone";

/** What a task waits for, in words: "waits for laptop". */
export function awayWord(a: Pick<Away, "why">, machine: string): string {
  return a.why === "project" ? `${machine} lacks the project` : `waits for ${machine}`;
}

export interface OfflineDeps {
  store: RunStore;
  machines: RunMachines;
  port: Pick<WorkbenchPort, "listProjects" | "listSessions">;
  autopilot: Pick<AutopilotManager, "get" | "pause" | "resume" | "stop">;
  /** Start a queued task's worker and its shepherd (the orchestrator's). */
  startWorker(runId: string, taskId: string): Promise<unknown>;
  later(ms: number, fn: () => void): () => void;
  now(): number;
}

export interface MachineWatch {
  /** Before a task starts: throws `Waits`, having set it waiting, when its machine
   *  is off (woken when it can be) or hasn't the project (a decision for you). */
  beforeStart(runId: string, taskId: string): Promise<void>;
  /** Machine `id` connected (true) or went (false). */
  changed(id: string, online: boolean): Promise<void>;
  stop(): void;
}

const why = (e: unknown) => (e instanceof Error ? e.message : String(e));
const LIVE = new Set<Run["state"]>(["running", "paused", "finishing"]);

export function startMachineWatch(deps: OfflineDeps): MachineWatch {
  const { store, machines, now } = deps;
  const warn = (what: string, runId?: string | null) => failed(runId, what);
  let stopped = false;
  /** The settings' `away` is read and written in order, per run. */
  const queues = new Map<string, Promise<unknown>>();
  const timers = new Map<string, () => void>();
  /** Machines back just now: their gone tasks look for their sessions. */
  const looking = new Map<string, () => void>();

  const name = (id: string) => machineLabel(machines, id);
  /** The machines as a run sees them: its home, and the others (AM6.7). */
  const view = (runId: string) => runMachines(machines, store.settings(runId).home);
  const homeName = (runId: string) => view(runId).home()?.name ?? "this machine";
  /** The run's home when it's another machine than this one. */
  const homeThere = (runId: string) => homeAway(machines, store.settings(runId).home);
  /** The machine a task is at, by its fleet id: its own, else the run's home when
   *  that's another machine; null for this one. */
  const at = (t: Pick<Task, "runId" | "machine">) => t.machine ?? homeThere(t.runId)?.id ?? null;
  const post = (runId: string, taskId: string | null, kind: string, body: string) => store.post({ runId, taskId, kind, author: "system", body });
  const taskOf = async (runId: string, taskId: string) => (await store.tasks(runId)).find((t) => t.id === taskId);
  const where = (t: Task, machine: string) => (t.branch && t.slot ? `on ${t.branch} in slot ${t.slot} on ${name(machine)}` : `on ${name(machine)}`);

  function inOrder<T>(runId: string, work: () => Promise<T>): Promise<T> {
    const next = (queues.get(runId) ?? Promise.resolve()).then(work, work);
    queues.set(runId, next);
    void next
      .finally(() => {
        if (queues.get(runId) === next) queues.delete(runId);
      })
      .catch(() => {});
    return next;
  }

  /** Set (or clear, with null) a task's wait. */
  const setAway = (runId: string, taskId: string, a: Away | null | ((was: Away | undefined) => Away | null)) =>
    inOrder(runId, async () => {
      const all = { ...store.settings(runId).away };
      const was = all[taskId];
      const next = typeof a === "function" ? a(was) : a;
      if (next) all[taskId] = next;
      else if (was) delete all[taskId];
      else return;
      await store.setSettings(runId, { away: all });
      arm(runId);
    });

  const liveRuns = () => store.runs().filter((r) => LIVE.has(r.state));

  /** A decision about the wait that no longer matters leaves your panel. */
  async function withdraw(runId: string, decisionId: string | null, reason: string) {
    if (!decisionId) return;
    const open = (await store.decisions(runId, true)).find((d) => d.id === decisionId);
    if (!open) return;
    await store.settle(open.id, "withdrawn").catch(() => {});
    await store.tell(runId, "withdrawn", { decisionId: open.id, taskId: open.taskId, why: reason }).catch(() => {});
  }

  // ── before a start ──

  async function beforeStart(runId: string, taskId: string) {
    const run = store.run(runId);
    const t = await taskOf(runId, taskId);
    const machine = t && at(t);
    if (!run || !t || !machine) return;
    const home = deps.port.listProjects().find((p) => p.id === run.projectId);
    // A task at the run's home: that machine has the project.
    const m = (t.machine ? view(runId) : machines).connected().find((x) => x.id === machine);
    if (m) {
      if (!t.machine || !home || projectOn(home, m.projects)) return;
      await askProject(run, t, machine);
      throw new Waits(`${m.name} doesn't have the project ${home.name}: the user decides where "${t.title}" runs instead`);
    }
    const had = store.settings(runId).away[t.id];
    const member = machines.members().find((x) => x.id === machine);
    let woken = false;
    if (!had) {
      await setAway(runId, t.id, { machine, why: "off", since: now(), decision: null, held: false });
      if (member?.canWake) {
        woken = true;
        await post(runId, t.id, "waiting", `"${t.title}" waits for ${name(machine)}, which is off: waking it. It starts once ${name(machine)} connects.`);
        void machines.wake(machine).catch(async (e: unknown) => {
          await post(runId, t.id, "problem", `${name(machine)} couldn't be woken (${why(e)}): "${t.title}" waits for it to connect.`).catch(() => {});
        });
      } else
        await post(runId, t.id, "waiting", `"${t.title}" waits for ${name(machine)}, which is off. It starts when ${name(machine)} connects; the next task goes meanwhile.`);
    }
    throw new Waits(`"${t.title}" waits for ${name(machine)}, which is off${woken ? " (being woken)" : ""}: it starts when ${name(machine)} connects, and the next task goes meanwhile`);
  }

  /** The machine hasn't the project: you say where the task runs instead. */
  async function askProject(run: Run, t: Task, machine: string) {
    const had = store.settings(run.id).away[t.id];
    if (had?.why === "project" && had.machine === machine) return;
    const home = deps.port.listProjects().find((p) => p.id === run.projectId);
    const others = view(run.id)
      .connected()
      .filter((m) => m.id !== machine && home && projectOn(home, m.projects));
    const choices: Record<string, string> = {};
    for (const m of others) choices[onMachine(m.name)] = m.id;
    const d = await store.ask({
      runId: run.id,
      taskId: t.id,
      kind: "machine",
      question: `"${t.title}" was to run on ${name(machine)}, which doesn't have the project${home ? ` ${home.name}` : ""}. Where should it run?`,
      context: "Nothing starts there. Until you answer, the task waits and the next one goes.",
      options: [
        { label: HERE, description: `run it on ${homeName(run.id)}, the run's home` },
        ...others.map((m) => ({ label: onMachine(m.name), description: `run it on ${m.name}, which has the project` })),
        { label: DROP, description: "drop the task" },
      ],
      defaultOption: null,
      origin: { away: t.id, machine, why: "project", machines: choices } satisfies Origin,
    });
    await setAway(run.id, t.id, { machine, why: "project", since: now(), decision: d.id, held: false });
  }

  // ── a machine comes and goes ──

  async function went(id: string) {
    const affected: { runId: string; tasks: string[] }[] = [];
    for (const run of liveRuns()) {
      const gone: string[] = [];
      for (const t of await store.tasks(run.id)) {
        if (at(t) !== id || (t.state !== "running" && t.state !== "blocked")) continue;
        if (store.settings(run.id).away[t.id]?.why === "gone") continue;
        let held = false;
        if (t.session && deps.autopilot.get(t.session)?.state === "running") {
          try {
            deps.autopilot.pause(t.session, `${name(id)} went away`);
            held = true;
          } catch (e) {
            warn(`"${t.title}"'s shepherd wasn't held`, run.id)(e);
          }
        }
        if (t.state === "running") await store.putTask({ ...t, state: "blocked" });
        await setAway(run.id, t.id, { machine: id, why: "gone", since: now(), decision: null, held });
        await post(run.id, t.id, "waiting", `${name(id)} went away with "${t.title}" in progress: it waits for ${name(id)}. Its work stays ${where(t, id)}, and it carries on when ${name(id)} is back.`);
        gone.push(t.id);
      }
      if (gone.length) {
        affected.push({ runId: run.id, tasks: gone });
        await store.tell(run.id, "machine_offline", { machine: name(id), tasks: gone });
      }
    }
    return affected;
  }

  async function came(id: string) {
    looking.get(id)?.();
    looking.delete(id);
    for (const run of liveRuns()) {
      const away = Object.entries(store.settings(run.id).away).filter(([, a]) => a.machine === id);
      if (!away.length) continue;
      const tasks = await store.tasks(run.id);
      const starting: string[] = [];
      for (const [taskId, a] of away) {
        const t = tasks.find((x) => x.id === taskId);
        if (!t) {
          await setAway(run.id, taskId, null);
          continue;
        }
        if (a.why === "off") {
          await setAway(run.id, taskId, null);
          await withdraw(run.id, a.decision, `${name(id)} connected`);
          starting.push(taskId);
        }
      }
      const back = away.filter(([, a]) => a.why === "gone").map(([taskId]) => taskId);
      await store.tell(run.id, "machine_online", { machine: name(id), starting, back });
      for (const taskId of starting) {
        const t = tasks.find((x) => x.id === taskId)!;
        if (store.run(run.id)?.state !== "running") {
          await post(run.id, taskId, "news", `${name(id)} connected: "${t.title}" starts there when the run goes on.`);
          continue;
        }
        try {
          await deps.startWorker(run.id, taskId);
        } catch (e) {
          if (!isWaits(e)) await post(run.id, taskId, "problem", `${name(id)} connected, but "${t.title}" didn't start there: ${why(e)}.`).catch(() => {});
        }
      }
    }
    look(id, 0);
  }

  /** The machine is back: each task that was going there goes on once its
   *  session shows up again (its link brings the sessions a little after). */
  function look(id: string, attempt: number) {
    const stop = deps.later(BACK_WAIT_MS[attempt] ?? 0, () => {
      looking.delete(id);
      void resume(id, attempt).catch(warn("a task wasn't picked up again"));
    });
    looking.set(id, stop);
  }

  async function resume(id: string, attempt: number) {
    if (stopped || !machines.connected().some((m) => m.id === id)) return;
    let missing = false;
    for (const run of liveRuns()) {
      for (const [taskId, a] of Object.entries(store.settings(run.id).away)) {
        if (a.machine !== id || a.why !== "gone") continue;
        const t = await taskOf(run.id, taskId);
        if (!t || !t.session) {
          await setAway(run.id, taskId, null);
          continue;
        }
        if (!deps.port.listSessions().some((s) => s.id === t.session)) {
          if (attempt + 1 < BACK_WAIT_MS.length) {
            missing = true;
            continue;
          }
          // Its session didn't come back with it: the orchestrator takes it from here.
          await setAway(run.id, taskId, null);
          await withdraw(run.id, a.decision, `${name(id)} is back`);
          await post(run.id, taskId, "problem", `${name(id)} is back, but "${t.title}"'s worker session isn't there. Its work is ${where(t, id)}.`);
          await store.tell(run.id, "worker_stopped", { taskId, session: t.session, why: `${name(id)} came back without its session`, summary: "" });
          continue;
        }
        await setAway(run.id, taskId, null);
        await withdraw(run.id, a.decision, `${name(id)} is back`);
        const waitsOnYou = (await store.decisions(run.id, true)).some((d) => d.taskId === taskId);
        if (t.state === "blocked" && !waitsOnYou) await store.putTask({ ...t, state: "running" });
        const paused = deps.autopilot.get(t.session)?.state === "paused";
        // Held while the run is stopped: Continue sends it on.
        if (a.held && paused && store.run(run.id)?.state !== "paused") await deps.autopilot.resume(t.session).catch(warn(`"${t.title}"'s shepherd didn't go on`, run.id));
        await post(run.id, taskId, "news", `${name(id)} is back: "${t.title}" carries on.`);
      }
    }
    if (missing) look(id, attempt + 1);
  }

  async function changed(id: string, online: boolean) {
    if (stopped) return;
    if (online) await came(id);
    else {
      looking.get(id)?.();
      looking.delete(id);
      await went(id);
    }
  }

  // ── 30 minutes on ──

  function arm(runId: string) {
    timers.get(runId)?.();
    timers.delete(runId);
    if (stopped) return;
    const due = Object.values(store.settings(runId).away)
      .filter((a) => a.why !== "project" && !a.decision)
      .map((a) => a.since + AWAY_ASK_MS);
    if (!due.length) return;
    timers.set(
      runId,
      deps.later(Math.max(0, Math.min(...due) - now()), () => {
        timers.delete(runId);
        void ask(runId).catch(warn("a machine decision wasn't asked", runId));
      }),
    );
  }

  async function ask(runId: string) {
    const run = store.run(runId);
    if (!run || !LIVE.has(run.state)) return;
    for (const [taskId, a] of Object.entries(store.settings(runId).away)) {
      if (a.why === "project" || a.decision || now() - a.since < AWAY_ASK_MS) continue;
      const t = await taskOf(runId, taskId);
      if (!t) continue;
      const m = name(a.machine);
      const started = a.why === "gone";
      // A task at the run's home, which is off: nowhere else to land it.
      const atHome = !t.machine;
      const d = await store.ask({
        runId,
        taskId,
        kind: "machine",
        question: started
          ? `${m} went away 30 minutes ago with "${t.title}" in progress. Wait for it, run it here, or drop it?`
          : `"${t.title}" has waited 30 minutes for ${m}, which is off. Wait for it, run it here, or drop it?`,
        context: started ? `Its work so far is ${where(t, a.machine)}.` : "",
        options: [
          { label: WAIT, description: started ? `it carries on when ${m} is back` : `it starts when ${m} connects` },
          ...(atHome
            ? []
            : [{ label: RUN_HERE, description: started ? `start it afresh on ${homeName(runId)}; its work so far stays on ${m}` : `start it on ${homeName(runId)} now` }]),
          { label: DROP, description: "drop the task" },
        ],
        ...(atHome && { context: `${m} is the run's home: its tasks run and land there.${started ? ` Its work so far is ${where(t, a.machine)}.` : ""}` }),
        defaultOption: WAIT,
        origin: { away: taskId, machine: a.machine, why: a.why } satisfies Origin,
      });
      await setAway(runId, taskId, (was) => (was ? { ...was, decision: d.id } : null));
    }
  }

  // ── your answers ──

  async function answered(d: Decision, o: Origin) {
    const runId = d.runId;
    const t = await taskOf(runId, o.away);
    if (!t) return;
    const a = store.settings(runId).away[t.id];
    if (!a || a.decision !== d.id) return;
    const label = optionOf([WAIT, RUN_HERE, DROP, HERE, ...Object.keys(o.machines ?? {})], d.answer);
    // Your own words: the orchestrator's to carry out.
    if (!label || label === WAIT) return;
    const m = name(o.machine);
    if (label === DROP) {
      await letGo(t);
      await setAway(runId, t.id, null);
      await store.putTask({ ...t, state: "dropped", ended: now() });
      await post(runId, t.id, "news", `Dropped "${t.title}"${a.why === "gone" ? `; its work so far stays ${where(t, o.machine)}` : ""}.`);
      return;
    }
    // Here, or another machine that has the project.
    const to = label === HERE || label === RUN_HERE ? null : (o.machines?.[label] ?? null);
    if (label !== HERE && label !== RUN_HERE && !to) return;
    await letGo(t);
    await setAway(runId, t.id, null);
    const fresh = a.why === "gone";
    await store.putTask({
      ...t,
      machine: to,
      ...(fresh && { state: "queued" as const, session: null, slot: null, branch: null, started: null }),
    });
    const there = to ? name(to) : homeName(runId);
    await post(
      runId,
      t.id,
      "news",
      fresh ? `"${t.title}" starts again on ${there}. Its partial work waits ${where(t, o.machine)}.` : `"${t.title}" runs on ${there} instead of ${m}.`,
    );
    if (store.run(runId)?.state !== "running") return;
    try {
      await deps.startWorker(runId, t.id);
    } catch (e) {
      if (!isWaits(e)) await post(runId, t.id, "problem", `"${t.title}" didn't start on ${there}: ${why(e)}.`).catch(() => {});
    }
  }

  /** A task that went with its machine is let go: its shepherd stops. */
  async function letGo(t: Task) {
    if (!t.session || store.settings(t.runId).away[t.id]?.why !== "gone") return;
    try {
      if ((deps.autopilot.get(t.session)?.state ?? "stopped") !== "stopped") deps.autopilot.stop(t.session, "it runs elsewhere now");
    } catch (e) {
      warn(`"${t.title}"'s shepherd wasn't stopped`, t.runId)(e);
    }
  }

  /** A task moved, started, or ended some other way: its wait is over. */
  async function taskChanged(t: Task) {
    const a = store.settings(t.runId).away[t.id];
    if (!a) return;
    const over = a.why === "gone" ? at(t) !== a.machine || (t.state !== "blocked" && t.state !== "running") : at(t) !== a.machine || t.state !== "queued";
    if (!over) return;
    await setAway(t.runId, t.id, (was) => (was && was.since === a.since && was.machine === a.machine ? null : (was ?? null)));
    await withdraw(t.runId, a.decision, "the task's wait is over");
  }

  const off = store.subscribe((c) => {
    if (stopped) return;
    if (c.kind === "decision") {
      const o = originOf(c.decision);
      if (o && (c.decision.state === "answered" || c.decision.state === "defaulted"))
        void answered(c.decision, o).catch(warn("a machine decision wasn't carried out", c.decision.runId));
    } else if (c.kind === "task") void taskChanged(c.task).catch(warn("a task's wait wasn't updated", c.task.runId));
    else if (c.kind === "run" && !LIVE.has(c.run.state)) {
      timers.get(c.run.id)?.();
      timers.delete(c.run.id);
    } else if (c.kind === "run") arm(c.run.id);
  });

  // Runs going on from before (a restart): the timers, and the machines that came
  // back meanwhile.
  void (async () => {
    const back = new Set<string>();
    for (const run of liveRuns()) {
      arm(run.id);
      for (const a of Object.values(store.settings(run.id).away)) if (a.why !== "project" && machines.connected().some((m) => m.id === a.machine)) back.add(a.machine);
    }
    for (const id of back) await changed(id, true);
  })().catch(warn("the waiting tasks weren't read"));

  return {
    beforeStart,
    changed,
    stop() {
      stopped = true;
      off();
      for (const t of timers.values()) t();
      timers.clear();
      for (const l of looking.values()) l();
      looking.clear();
    },
  };
}
