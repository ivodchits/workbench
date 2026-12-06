// A `RunBackend` in memory, for the store's and the engine's tests. It keeps the
// rules `src-tauri/src/assistant/autonomous/store.rs` enforces (the state machine,
// one live run per project, a decision closed once) so a test sees the same
// refusals the app would. `restart()` is the app quitting and starting again.

import type { Decision, Post, Run, RunAction, RunEvent, Task } from "../ipc/autonomous";
import type { RunBackend } from "./store";

function nextState(state: Run["state"], resumeTo: Run["resumeTo"], action: RunAction): [Run["state"], Run["resumeTo"]] {
  if (state === "off") throw new Error("the run is off");
  if (action === "off") return ["off", null];
  if (action === "stop") return ["paused", state === "paused" ? resumeTo : state];
  if (action === "continue") return state === "paused" ? [resumeTo ?? "running", null] : [state, null];
  return ["finishing", null];
}

export interface FakeRunBackend extends RunBackend {
  /** The app quits and starts: what was written stays. */
  restart(): void;
  /** Duck's lease moved here (AM6.7): the next boot leaves the live runs going,
   *  as the Rust side does after a promotion. */
  leaseMoved: boolean;
  clock: { now: number };
  data: { runs: Map<string, Run>; tasks: Map<string, Task>; decisions: Map<string, Decision>; posts: Post[]; events: RunEvent[] };
}

export function fakeRunBackend(): FakeRunBackend {
  const clock = { now: 1_000 };
  const tick = () => ++clock.now;
  const data = {
    runs: new Map<string, Run>(),
    tasks: new Map<string, Task>(),
    decisions: new Map<string, Decision>(),
    posts: [] as Post[],
    events: [] as RunEvent[],
  };
  let n = 0;
  const id = () => `id${++n}`;
  const must = (runId: string) => {
    const r = data.runs.get(runId);
    if (!r) throw new Error(`there is no run ${runId}`);
    return r;
  };
  const copy = <T>(x: T): T => structuredClone(x);
  const put = (r: Run) => {
    data.runs.set(r.id, r);
    return copy(r);
  };
  const act = (runId: string, action: RunAction, reason: string | null) => {
    const r = must(runId);
    const [state, resumeTo] = nextState(r.state, r.resumeTo, action);
    if (state === r.state && resumeTo === r.resumeTo) return copy(r);
    const t = tick();
    return put({ ...r, state, resumeTo, updated: t, ...(state === "off" && { ended: t, endReason: reason ?? "you" }) });
  };

  const b: FakeRunBackend = {
    clock,
    data,
    leaseMoved: false,
    restart() {},
    async create(projectId, brief, stopWhenDone, settings) {
      for (const r of data.runs.values())
        if (r.projectId === projectId && r.state !== "off") throw new Error(`this project already has a run (${r.id}, ${r.state})`);
      const t = tick();
      return put({
        id: id(), projectId, brief, stopWhenDone, settings: copy(settings), state: "running", resumeTo: null,
        started: t, ended: null, endReason: null, spentUsd: 0, threadId: null, pastThreads: [], updated: t,
      });
    },
    list: async (projectId) =>
      [...data.runs.values()].filter((r) => projectId === null || r.projectId === projectId).sort((a, b) => b.started - a.started).map(copy),
    act: async (runId, action, reason) => act(runId, action, reason),
    async boot() {
      if (b.leaseMoved) {
        b.leaseMoved = false;
        return [];
      }
      return [...data.runs.values()].filter((r) => r.state === "running" || r.state === "finishing").map((r) => act(r.id, "stop", null));
    },
    setSettings: async (runId, settings) => put({ ...must(runId), settings: copy(settings), updated: tick() }),
    async setThread(runId, threadId) {
      const r = must(runId);
      if (r.threadId === threadId) return copy(r);
      return put({ ...r, threadId, pastThreads: r.threadId ? [...r.pastThreads, r.threadId] : r.pastThreads, updated: tick() });
    },
    addSpend: async (runId, usd) => put({ ...must(runId), spentUsd: must(runId).spentUsd + usd, updated: tick() }),
    async putTask(task) {
      must(task.runId);
      const prior = data.tasks.get(task.id);
      if (prior && prior.runId !== task.runId) throw new Error(`task ${task.id} belongs to another run`);
      const t = tick();
      const saved = { ...task, created: prior?.created ?? (task.created || t), updated: t };
      data.tasks.set(task.id, saved);
      return copy(saved);
    },
    tasks: async (runId) => [...data.tasks.values()].filter((t) => t.runId === runId).sort((a, b) => a.ord - b.ord).map(copy),
    async addDecision(d) {
      must(d.runId);
      const t = tick();
      const saved = { ...d, id: d.id || id(), state: "open" as const, created: t, updated: t };
      data.decisions.set(saved.id, saved);
      return copy(saved);
    },
    async setDecisionMedia(decisionId, media) {
      const d = data.decisions.get(decisionId);
      if (!d) throw new Error(`there is no decision ${decisionId}`);
      const saved = { ...d, media, updated: tick() };
      data.decisions.set(decisionId, saved);
      return copy(saved);
    },
    async setDecisionDue(decisionId, due) {
      const d = data.decisions.get(decisionId);
      if (!d) throw new Error(`there is no decision ${decisionId}`);
      if (d.state !== "open") throw new Error(`that decision was already ${d.state}`);
      const saved = { ...d, due, updated: tick() };
      data.decisions.set(decisionId, saved);
      return copy(saved);
    },
    async closeDecision(decisionId, state, answer, by) {
      const d = data.decisions.get(decisionId);
      if (!d) throw new Error(`there is no decision ${decisionId}`);
      if (d.state !== "open") throw new Error(`that decision was already ${d.state}`);
      const t = tick();
      const saved = { ...d, state, answer, answeredBy: by, answered: t, updated: t };
      data.decisions.set(decisionId, saved);
      return copy(saved);
    },
    decisions: async (runId, openOnly) =>
      [...data.decisions.values()].filter((d) => d.runId === runId && (!openOnly || d.state === "open")).map(copy),
    async addPost(p) {
      must(p.runId);
      if (p.replyTo !== null && data.posts.find((x) => x.id === p.replyTo)?.runId !== p.runId)
        throw new Error(`there is no post ${p.replyTo} in this run to reply to`);
      const saved = { ...p, id: data.posts.length + 1, at: p.at || tick() };
      data.posts.push(saved);
      return copy(saved);
    },
    posts: async (runId, before, limit) =>
      data.posts.filter((p) => p.runId === runId && (before === null || p.id < before)).slice(-limit).map(copy),
    async addEvent(runId, dir, kind, d) {
      must(runId);
      const ev = { id: data.events.length + 1, runId, dir, kind, data: copy(d), at: tick(), handled: null };
      data.events.push(ev);
      return copy(ev);
    },
    inbox: async (runId) => data.events.filter((e) => e.runId === runId && e.dir === "in" && e.handled === null).map(copy),
    async handled(runId, ids) {
      let k = 0;
      for (const e of data.events)
        if (e.runId === runId && ids.includes(e.id) && e.handled === null) {
          e.handled = tick();
          k++;
        }
      return k;
    },
  };
  return b;
}
