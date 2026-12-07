// The far side of the decision panel (autonomous plan AM4.1): what happens once a
// decision is answered, or its time runs out.
//
// - **A worker's own question**, put to you as it stands (ask_user with no options
//   of its own), takes your answer straight to the worker's prompt: an option by
//   its label, else your words typed in. It leaves the panel when the prompt
//   closes some other way (answered in the terminal, interrupted).
// - **Timers:** a decision with a default and a due time takes its default when
//   nobody has answered by then. They're frozen while the run is stopped: on
//   Continue each moves on by the time it was stopped.
// - **The next task:** the orchestrator's pick started at once (choose_next_task).
//   Pick another task and you're asked what becomes of the started work: discard
//   it, keep both, or keep only the started work. Workbench carries that out.
//
// Nothing reaches a worker while the run is stopped: what you answered then is
// carried out at Continue. Answers in your own words go to the orchestrator, as
// every answer does (the store tells it).

import type { AutopilotManager } from "../assistant/autopilot";
import type { WorkbenchPort } from "../assistant/port";
import type { Decision, Run, Task } from "../ipc/autonomous";
import { goneAway, isWaits } from "./offline";
import type { RunStore } from "./store";
import { failed as traced } from "./trace";

/** The three answers to a next-task follow-up. */
export const DISCARD = "discard the started work";
export const KEEP_BOTH = "keep both";
export const KEEP_STARTED = "keep only the started work";

/** Where a worker question's answer goes: the worker's prompt. */
export interface PromptOrigin {
  instanceId: string;
  choiceId: string;
}

/** A next-task decision: the task started as its default, and each option's task. */
export interface NextTaskOrigin {
  started: string;
  tasks: Record<string, string>;
}

interface FollowupOrigin {
  next: string;
  started: string;
  picked: string;
}

const obj = (v: unknown): Record<string, unknown> | null => (v && typeof v === "object" ? (v as Record<string, unknown>) : null);
const str = (v: unknown) => (typeof v === "string" ? v : null);

export function promptOrigin(d: Pick<Decision, "kind" | "origin">): PromptOrigin | null {
  const o = obj(d.origin);
  const instanceId = str(o?.instanceId);
  const choiceId = str(o?.choiceId);
  return d.kind === "worker_question" && instanceId && choiceId ? { instanceId, choiceId } : null;
}

export function nextTaskOrigin(d: Pick<Decision, "kind" | "origin">): NextTaskOrigin | null {
  const o = obj(d.origin);
  const started = str(o?.started);
  const tasks = obj(o?.tasks);
  return d.kind === "next_task" && started && tasks ? { started, tasks: tasks as Record<string, string> } : null;
}

function followupOrigin(d: Pick<Decision, "kind" | "origin">): FollowupOrigin | null {
  const o = obj(d.origin);
  const next = str(o?.next);
  const started = str(o?.started);
  const picked = str(o?.picked);
  return d.kind === "overrule_followup" && next && started && picked ? { next, started, picked } : null;
}

/** The option an answer names (labels compared loosely), else null: your own words. */
export function optionOf<T extends { label: string }>(options: readonly T[], answer: string | null): T | null {
  const want = (answer ?? "").trim().toLowerCase();
  return options.find((o) => o.label.trim().toLowerCase() === want) ?? null;
}

const cut = (s: string, n: number) => (s.length > n ? `${s.slice(0, n)}…` : s);
const why = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** Tasks whose worker is at work, or waiting. */
const ACTIVE = new Set<Task["state"]>(["running", "blocked", "landing"]);

export interface KeeperDeps {
  store: RunStore;
  port: Pick<WorkbenchPort, "choiceOf" | "answerChoice" | "onChoices" | "stopSession">;
  autopilot: Pick<AutopilotManager, "get" | "resume" | "stop">;
  /** Start a queued task's worker and its shepherd. */
  startWorker(runId: string, taskId: string): Promise<unknown>;
  later(ms: number, fn: () => void): () => void;
  now(): number;
}

/** Carry the run's decisions out; returns the stop. */
export function startDecisionKeeper(deps: KeeperDeps): () => void {
  const { store, port, autopilot, now } = deps;
  /** Running timers, by decision. */
  const timers = new Map<string, () => void>();
  /** Open decisions that are a worker's own prompt. */
  const prompts = new Map<string, { decision: Decision; origin: PromptOrigin }>();
  /** What waits for Continue, by run. */
  const held = new Map<string, (() => Promise<void>)[]>();
  /** Each run's state as last seen, and since when it's been stopped. */
  const seen = new Map<string, Run["state"]>();
  const pausedAt = new Map<string, number>();
  let disposed = false;

  const note = (d: Pick<Decision, "runId" | "taskId">, kind: string, body: string) =>
    store.post({ runId: d.runId, taskId: d.taskId, kind, author: "system", body });
  const warn = (what: string, runId?: string | null) => traced(runId, what);

  /** Your answer couldn't be carried out: the feed says so, and the orchestrator
   *  is told, to pass it on itself. */
  async function failed(d: Decision, reason: string, what = "Your answer") {
    await note(d, "problem", `${what} to "${cut(d.question, 160)}" wasn't carried out: ${reason}. The orchestrator takes it from here.`);
    await store.tell(d.runId, "answer_undelivered", { decisionId: d.id, taskId: d.taskId, answer: d.answer, why: reason });
  }

  /** Run `work` now, or at Continue when the run is stopped. */
  async function whenLive(d: Decision, work: () => Promise<void>, wait: string) {
    if (store.run(d.runId)?.state !== "paused") return work();
    held.set(d.runId, [...(held.get(d.runId) ?? []), work]);
    await note(d, "news", wait);
  }

  async function unblock(d: Pick<Decision, "runId" | "taskId">) {
    // Its machine went away: it waits for that, whatever else (AM6.5).
    if (!d.taskId || goneAway(store, d.runId, d.taskId)) return;
    const t = (await store.tasks(d.runId)).find((x) => x.id === d.taskId);
    if (t?.state === "blocked") await store.putTask({ ...t, state: "running" });
  }

  // ── a worker's own question ──

  async function toPrompt(d: Decision, o: PromptOrigin) {
    const c = port.choiceOf(o.instanceId);
    if (!c || c.id !== o.choiceId || c.sent) return failed(d, "the worker's question had closed");
    const text = (d.answer ?? "").trim();
    const option = optionOf(
      c.options.filter((x) => !x.typed),
      text,
    );
    try {
      port.answerChoice(o.instanceId, c.id, option ? option.key : { text });
    } catch (e) {
      return failed(d, why(e));
    }
    // Its shepherd paused on the question: it goes on from here.
    if (autopilot.get(o.instanceId)?.state === "paused") await autopilot.resume(o.instanceId);
    await unblock(d);
  }

  /** Withdraw the worker questions whose prompt closed some other way. */
  const sweep = () => {
    for (const [id, { decision, origin }] of prompts) {
      // Its machine went away with the prompt: it's still open there (AM6.5).
      if (goneAway(store, decision.runId, decision.taskId)) continue;
      const c = port.choiceOf(origin.instanceId);
      if (c && c.id === origin.choiceId && !c.sent) continue;
      prompts.delete(id);
      void store
        .settle(id, "withdrawn")
        .then(async () => {
          await note(decision, "news", `The worker's question "${cut(decision.question, 160)}" was answered elsewhere, so it left your panel.`);
          await store.tell(decision.runId, "withdrawn", { decisionId: id, taskId: decision.taskId, why: "the worker's prompt closed some other way (answered in its terminal, or interrupted)" });
          await unblock(decision);
        })
        .catch(() => {}); // answered meanwhile: `track` carries it
    }
  };

  // ── the next task ──

  async function nextPicked(d: Decision, o: NextTaskOrigin) {
    const label = optionOf(Object.keys(o.tasks).map((label) => ({ label })), d.answer)?.label;
    const picked = label ? o.tasks[label] : undefined;
    // The default, or your own words (the orchestrator's to act on).
    if (!picked || picked === o.started) return;
    const tasks = await store.tasks(d.runId);
    const a = tasks.find((t) => t.id === o.started);
    const b = tasks.find((t) => t.id === picked);
    if (!b) return failed(d, "that task is no longer on the board");
    if (!a || !ACTIVE.has(a.state)) {
      // What started is over already: nothing to choose, yours starts.
      return whenLive(d, () => start(d, b), `"${b.title}" starts at Continue.`);
    }
    await store.ask({
      runId: d.runId,
      taskId: a.id,
      kind: "overrule_followup",
      question: `You picked "${b.title}", but "${a.title}" had started already as the default. What becomes of the started work?`,
      context: a.branch && a.slot ? `"${a.title}" works on ${a.branch} in slot ${a.slot}.` : "",
      options: [
        { label: DISCARD, description: `"${a.title}" stops and goes back to the queue, to start afresh; "${b.title}" starts` },
        { label: KEEP_BOTH, description: `"${a.title}" goes on, and "${b.title}" starts beside it` },
        { label: KEEP_STARTED, description: `"${a.title}" goes on; "${b.title}" stays in the queue` },
      ],
      defaultOption: null,
      origin: { next: d.id, started: a.id, picked: b.id },
    });
  }

  async function start(d: Decision, t: Task) {
    const run = store.run(d.runId);
    if (run?.state !== "running") return failed(d, `the run is ${run?.state ?? "gone"}, so nothing new starts`);
    try {
      await deps.startWorker(d.runId, t.id);
    } catch (e) {
      // It waits for its machine (posted already).
      if (!isWaits(e)) await failed(d, `"${t.title}" didn't start: ${why(e)}`);
    }
  }

  async function discard(d: Decision, t: Task) {
    if (t.session) {
      if ((autopilot.get(t.session)?.state ?? "stopped") !== "stopped") autopilot.stop(t.session, "you picked another task");
      try {
        port.stopSession(t.session);
      } catch {
        // Its session ended already.
      }
    }
    await store.putTask({ id: t.id, runId: t.runId, title: t.title, source: t.source, state: "queued", session: null, slot: null, branch: null, started: null });
    await note(d, "news", `Stopped "${t.title}" and put it back in the queue; it starts afresh when its turn comes.`);
  }

  async function followup(d: Decision, o: FollowupOrigin) {
    const how = optionOf([{ label: DISCARD }, { label: KEEP_BOTH }, { label: KEEP_STARTED }], d.answer)?.label;
    // Your own words: the orchestrator's to act on. Keeping only the started work
    // changes nothing.
    if (!how || how === KEEP_STARTED) return;
    const tasks = await store.tasks(d.runId);
    const a = tasks.find((t) => t.id === o.started);
    const b = tasks.find((t) => t.id === o.picked);
    if (!b || b.state !== "queued") return failed(d, `the task you picked is ${b ? b.state : "no longer on the board"}`);
    await whenLive(
      d,
      async () => {
        if (how === DISCARD && a && ACTIVE.has(a.state)) await discard(d, a);
        await start(d, b);
      },
      "It's carried out at Continue.",
    );
  }

  // ── timers ──

  function disarm(id: string) {
    timers.get(id)?.();
    timers.delete(id);
  }

  function arm(d: Decision) {
    disarm(d.id);
    if (disposed || d.state !== "open" || d.due === null || !d.defaultOption) return;
    const state = store.run(d.runId)?.state;
    // Frozen while the run is stopped.
    if (!state || state === "off" || state === "paused") return;
    timers.set(
      d.id,
      deps.later(Math.max(0, d.due - now()), () => {
        timers.delete(d.id);
        void fire(d).catch(warn("a decision's default wasn't applied", d.runId));
      }),
    );
  }

  async function fire(d: Decision) {
    const open = (await store.decisions(d.runId, true)).find((x) => x.id === d.id);
    if (!open || open.due === null || !open.defaultOption) return;
    const state = store.run(d.runId)?.state;
    if (state === "paused" || state === "off") return;
    if (open.due > now()) return arm(open);
    await store.settle(open.id, "defaulted", open.defaultOption);
  }

  // ── what changes ──

  function track(d: Decision) {
    arm(d);
    const o = promptOrigin(d);
    if (o) {
      if (d.state === "open") prompts.set(d.id, { decision: d, origin: o });
      else if (prompts.delete(d.id) && (d.state === "answered" || d.state === "defaulted"))
        void whenLive(d, () => toPrompt(d, o), "The worker gets your answer at Continue.").catch(warn("an answer wasn't carried to its worker", d.runId));
    }
    if (d.state !== "answered" || d.answeredBy !== "you") return;
    const next = nextTaskOrigin(d);
    if (next) void nextPicked(d, next).catch(warn("a next-task pick wasn't carried out", d.runId));
    const f = followupOrigin(d);
    if (f) void followup(d, f).catch(warn("a next-task follow-up wasn't carried out", d.runId));
  }

  async function runChanged(r: Run) {
    const was = seen.get(r.id);
    seen.set(r.id, r.state);
    if (was === r.state) return;
    if (r.state === "paused") {
      pausedAt.set(r.id, now());
      for (const d of await store.decisions(r.id, true)) disarm(d.id);
      return;
    }
    if (r.state === "off") {
      held.delete(r.id);
      pausedAt.delete(r.id);
      for (const d of await store.decisions(r.id, false)) disarm(d.id);
      return;
    }
    // Continue: each timer moves on by the time the run was stopped.
    const since = pausedAt.get(r.id);
    pausedAt.delete(r.id);
    for (const d of await store.decisions(r.id, true)) {
      if (since !== undefined && d.due !== null) await store.setDecisionDue(d.id, d.due + Math.max(0, now() - since));
      else arm(d);
    }
    const work = held.get(r.id) ?? [];
    held.delete(r.id);
    for (const w of work) await w().catch(warn("what waited for Continue wasn't carried out", r.id));
  }

  const off = store.subscribe((c) => {
    if (c.kind === "decision") track(c.decision);
    else if (c.kind === "run") void runChanged(c.run).catch(warn("a run's timers weren't updated", c.run.id));
  });
  const offChoices = port.onChoices(sweep);

  // What was open before a restart: the timers start again (a run loaded stopped
  // counts as stopped from now), and the workers' prompts went with their sessions.
  void (async () => {
    for (const r of store.runs()) {
      seen.set(r.id, r.state);
      if (r.state === "off") continue;
      if (r.state === "paused") pausedAt.set(r.id, r.updated || now());
      for (const d of await store.decisions(r.id, true)) if (!prompts.has(d.id) && !timers.has(d.id)) track(d);
    }
    sweep();
  })().catch(warn("the open decisions weren't read"));

  return () => {
    disposed = true;
    off();
    offChoices();
    for (const t of timers.values()) t();
    timers.clear();
    prompts.clear();
    held.clear();
  };
}
