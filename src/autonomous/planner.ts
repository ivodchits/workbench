// Plan the Run's planner (autonomous plan AM8.1): a session in the project that
// proposes the run's tasks with you, held by Duck so the desktop and the office
// show the same plan. One plan per project.
//
// - `begin` gathers what's open (your sessions, the git log, uncommitted files,
//   the last run) and starts the planner's session in the project's root with it
//   and your goal. It reads; it doesn't change anything.
// - Each thing you say (in the talk, or about one task) is a turn of that same
//   session, one at a time; its answer ends with a json block of the whole list,
//   read into the plan (`plan.ts`). Your picks and notes are kept by Duck alone.
// - `start` starts the run: the picked tasks that can run now on its board, the
//   rest in its brief. The planner's session closes, as it does on `discard`.
//
// Plans live in memory: a restart of Duck forgets them (the session stays on the rail).

import type { Run } from "../ipc/autonomous";
import type { WorkbenchPort } from "../assistant/port";
import {
  FORMAT_NUDGE,
  mergeTasks,
  openingPrompt,
  planBrief,
  readReply,
  seedTasks,
  talkPrompt,
  taskPrompt,
  type Plan,
  type PlanContext,
  type PlanLane,
  type PlannerReply,
} from "./plan";
import type { RunSettings } from "./settings";
import type { RunStore } from "./store";

/** A turn of the planner's that runs longer than this is given up on. */
export const PLAN_TURN_MS = 20 * 60_000;
/** When a turn's reply reads as stale (or has no list yet), it's read again after
 *  each of these: the transcript's last lines can land after the turn's end, and
 *  until they do the read gives the turn before's answer. */
export const REPLY_READS = [1000, 2000, 4000];
/** Commits shown to the planner (and in "what it read"). */
const COMMITS = 40;

export type PlannerPort = Pick<
  WorkbenchPort,
  "listProjects" | "listSessions" | "git" | "createSession" | "sendPrompt" | "lastResponse" | "onPhase" | "setDuckTask" | "killSession"
>;

export interface PlannerDeps {
  port: PlannerPort;
  runs: Pick<RunStore, "runs" | "live" | "start">;
  now?: () => number;
  turnMs?: number;
  /** For tests: the waits between reads of a stale reply. */
  replyReads?: number[];
}

export interface Planner {
  get(projectId: string): Plan | null;
  all(): Plan[];
  /** Start planning (again, when a plan is open: it's replaced). */
  begin(projectId: string, goal: string): Promise<void>;
  /** Your words in the talk. */
  say(projectId: string, text: string): Promise<void>;
  /** Your follow-up about one task. */
  ask(projectId: string, taskId: string, text: string): Promise<void>;
  /** Look at the open sessions again and redo the list. */
  replan(projectId: string): Promise<void>;
  /** Pick or unpick a task, or change its note. */
  edit(projectId: string, taskId: string, patch: { picked?: boolean; note?: string }): void;
  /** Pick or unpick a lane's tasks. */
  pickLane(projectId: string, lane: PlanLane, picked: boolean): void;
  /** Start the run from the plan; the plan closes. */
  start(projectId: string, stopWhenDone: boolean, settings?: Partial<RunSettings>): Promise<Run>;
  discard(projectId: string): Promise<void>;
  /** Every change of a plan (null: it closed). */
  subscribe(cb: (projectId: string, plan: Plan | null) => void): () => void;
  dispose(): void;
}

const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e));

export function createPlanner(deps: PlannerDeps): Planner {
  const { port, runs } = deps;
  const now = deps.now ?? Date.now;
  const turnMs = deps.turnMs ?? PLAN_TURN_MS;
  const replyReads = deps.replyReads ?? REPLY_READS;
  /** Each session's last answer taken into its plan: a read that gives it again
   *  is the turn before's, not this one's. */
  const taken = new Map<string, string>();
  const plans = new Map<string, Plan>();
  /** Each plan's turns, one after another. */
  const chains = new Map<string, Promise<void>>();
  /** Bumped when a plan is replaced or closed: its turns still going stop there. */
  const epochs = new Map<string, number>();
  const listeners = new Set<(projectId: string, plan: Plan | null) => void>();

  const emit = (projectId: string) => {
    const p = plans.get(projectId) ?? null;
    for (const l of listeners) {
      try {
        l(projectId, p);
      } catch (e) {
        console.warn("planner: a listener failed", e);
      }
    }
  };
  const change = (projectId: string, fn: (p: Plan) => Plan) => {
    const p = plans.get(projectId);
    if (!p) return;
    plans.set(projectId, { ...fn(p), updated: now() });
    emit(projectId);
  };
  const need = (projectId: string) => {
    const p = plans.get(projectId);
    if (!p) throw new Error("There's no plan open for this project.");
    return p;
  };

  async function context(projectId: string): Promise<PlanContext> {
    const project = port.listProjects().find((p) => p.id === projectId);
    const sessions = port
      .listSessions(projectId)
      .filter((s) => s.phase !== "offline" && s.phase !== "ended" && s.id !== plans.get(projectId)?.session)
      .map((s) => ({
        title: s.title || s.taskNote || "a session",
        phase: s.phase,
        where: [s.worktreeBranch ? `branch ${s.worktreeBranch}` : "the project root", s.duckTask ? `Duck's task: ${s.duckTask}` : "", s.taskNote && s.taskNote !== s.title ? s.taskNote : ""]
          .filter(Boolean)
          .join(" · "),
      }));
    const git = project ? await port.git(project.rootPath, { commits: COMMITS }).catch(() => null) : null;
    const last = runs.runs(projectId)[0];
    return {
      sessions,
      commits: (git?.log ?? []).map((c) => ({ short: c.short, subject: c.subject })),
      dirty: (git?.status ?? []).map((e) => e.path),
      lastRun: last ? `${last.state === "off" ? `ended (${last.endReason ?? "turned off"})` : last.state}: ${last.brief.split("\n")[0].slice(0, 200)}` : null,
    };
  }

  /** Send a prompt and wait for the turn it starts to end; the reply. */
  async function turn(session: string, prompt: string | null): Promise<string | null> {
    let off = () => {};
    let timer: ReturnType<typeof setTimeout> | undefined;
    const ended = new Promise<void>((resolve, reject) => {
      let working = false;
      off = port.onPhase((id, phase) => {
        if (id !== session) return;
        if (phase === "working") working = true;
        else if ((phase === "done" || phase === "idle") && working) resolve();
        else if (phase === "ended") reject(new Error("the planner's session ended"));
      });
      timer = setTimeout(() => reject(new Error(`the planner took longer than ${Math.round(turnMs / 60_000)} minutes`)), turnMs);
    });
    try {
      if (prompt !== null) {
        const sent = await port.sendPrompt(session, prompt);
        if (sent === "unsent") throw new Error("the prompt was typed but Claude Code didn't take it");
      }
      await ended;
    } finally {
      off();
      clearTimeout(timer);
    }
    return port.lastResponse(session);
  }

  /** This turn's answer, read: read again while it gives the answer taken last
   *  time, or one with no block (a progress line from before the turn's end). In
   *  the release app the read came a turn behind, so asking for a task once
   *  showed the list from before it; it took asking twice. Null when it never
   *  came. */
  async function settled(session: string, first: string | null): Promise<PlannerReply | null> {
    const fresh = (t: string | null) => (t !== null && t !== taken.get(session) ? readReply(t) : null);
    let text = first;
    let r = fresh(text);
    for (const ms of replyReads) {
      if (r) break;
      await new Promise((ok) => setTimeout(ok, ms));
      text = await port.lastResponse(session);
      r = fresh(text);
    }
    if (r && text !== null) taken.set(session, text);
    return r;
  }

  /** A turn's reply, read; asked once more for the block when it had none. */
  async function reply(session: string, first: string | null): Promise<PlannerReply> {
    const r = await settled(session, first);
    if (r) return r;
    const again = await settled(session, await turn(session, FORMAT_NUDGE));
    if (again) return again;
    throw new Error("the planner answered without its task list");
  }

  /** Queue a turn of the plan's; what it does with the reply. */
  function queue(projectId: string, work: (session: string, epoch: number) => Promise<void>): Promise<void> {
    const epoch = epochs.get(projectId) ?? 0;
    const next = (chains.get(projectId) ?? Promise.resolve()).then(async () => {
      const p = plans.get(projectId);
      if (!p?.session || epochs.get(projectId) !== epoch) return;
      change(projectId, (x) => ({ ...x, state: "thinking", error: null }));
      try {
        await work(p.session, epoch);
        if (epochs.get(projectId) === epoch) change(projectId, (x) => ({ ...x, state: "ready", asking: null }));
      } catch (e) {
        if (epochs.get(projectId) === epoch) change(projectId, (x) => ({ ...x, state: "failed", asking: null, error: errorText(e) }));
      }
    });
    chains.set(projectId, next);
    return next;
  }

  const live = (projectId: string, epoch: number) => epochs.get(projectId) === epoch;
  const closeSession = (session: string | null) => {
    if (session) void port.killSession(session).catch((e: unknown) => console.warn("planner: its session didn't close", e));
  };

  return {
    get: (projectId) => plans.get(projectId) ?? null,
    all: () => [...plans.values()],

    async begin(projectId, goal) {
      if (runs.live(projectId)) throw new Error("This project has a run on: plan the next one once it's off.");
      const project = port.listProjects().find((p) => p.id === projectId);
      if (!project) throw new Error("There's no such project.");
      const was = plans.get(projectId);
      const epoch = (epochs.get(projectId) ?? 0) + 1;
      epochs.set(projectId, epoch);
      closeSession(was?.session ?? null);
      const words = goal.trim();
      plans.set(projectId, {
        projectId,
        state: "starting",
        error: null,
        session: null,
        goal: words,
        talk: words ? [{ who: "you", text: words, at: now() }] : [],
        wants: [],
        tasks: [],
        context: { sessions: [], commits: [], dirty: [], lastRun: null },
        asking: null,
        updated: now(),
      });
      emit(projectId);
      try {
        const ctx = await context(projectId);
        if (!live(projectId, epoch)) return;
        change(projectId, (p) => ({ ...p, context: ctx }));
        const made = await port.createSession({ projectId, title: "planning the run", prompt: openingPrompt(words, ctx, project.name), permissionMode: "auto", background: true });
        if (!live(projectId, epoch)) {
          closeSession(made.id);
          return;
        }
        port.setDuckTask(made.id, "planning the run");
        change(projectId, (p) => ({ ...p, session: made.id }));
      } catch (e) {
        if (live(projectId, epoch)) change(projectId, (p) => ({ ...p, state: "failed", error: `The planner couldn't start: ${errorText(e)}` }));
        return;
      }
      // The first turn is the opening prompt the session started with.
      await queue(projectId, async (session, ep) => {
        const r = await reply(session, await turn(session, null));
        if (!live(projectId, ep)) return;
        change(projectId, (p) => ({
          ...p,
          tasks: r.tasks ? mergeTasks(p.tasks, r.tasks) : p.tasks,
          wants: r.wants ?? p.wants,
          talk: r.reply ? [...p.talk, { who: "planner", text: r.reply, at: now() }] : p.talk,
        }));
      });
    },

    async say(projectId, text) {
      const words = text.trim();
      if (!words) return;
      const p = need(projectId);
      if (!p.session) throw new Error("The planner hasn't started yet.");
      change(projectId, (x) => ({ ...x, talk: [...x.talk, { who: "you", text: words, at: now() }] }));
      await queue(projectId, async (session, ep) => {
        const r = await reply(session, await turn(session, talkPrompt(words)));
        if (!live(projectId, ep)) return;
        change(projectId, (x) => ({
          ...x,
          tasks: r.tasks ? mergeTasks(x.tasks, r.tasks) : x.tasks,
          wants: r.wants ?? x.wants,
          talk: r.reply ? [...x.talk, { who: "planner", text: r.reply, at: now() }] : x.talk,
        }));
      });
    },

    async ask(projectId, taskId, text) {
      const words = text.trim();
      if (!words) return;
      const p = need(projectId);
      const t = p.tasks.find((x) => x.id === taskId);
      if (!t) throw new Error("That task isn't in the plan any more.");
      if (!p.session) throw new Error("The planner hasn't started yet.");
      const said = { who: "you" as const, text: words, at: now() };
      change(projectId, (x) => ({ ...x, asking: taskId, tasks: x.tasks.map((y) => (y.id === taskId ? { ...y, thread: [...y.thread, said] } : y)) }));
      await queue(projectId, async (session, ep) => {
        change(projectId, (x) => ({ ...x, asking: taskId }));
        const r = await reply(session, await turn(session, taskPrompt(t, words)));
        if (!live(projectId, ep)) return;
        change(projectId, (x) => {
          const tasks = r.tasks ? mergeTasks(x.tasks, r.tasks) : x.tasks;
          // The answer goes under the task (or its first part, when it was split away).
          const at = tasks.find((y) => y.id === taskId) ? taskId : null;
          const answer = { who: "planner" as const, text: r.reply || "Done.", at: now() };
          return {
            ...x,
            wants: r.wants ?? x.wants,
            tasks: at ? tasks.map((y) => (y.id === at ? { ...y, thread: [...y.thread, answer] } : y)) : tasks,
            talk: at ? x.talk : [...x.talk, { ...answer, text: `About "${t.title}": ${answer.text}` }],
          };
        });
      });
    },

    async replan(projectId) {
      need(projectId);
      const ctx = await context(projectId);
      change(projectId, (x) => ({ ...x, context: ctx }));
      const sessions = ctx.sessions.map((s) => `- "${s.title}" — ${s.phase}${s.where ? `, ${s.where}` : ""}`).join("\n") || "- none";
      await this.say(projectId, `Look again at what's open now and redo the list where it changed. The open sessions now:\n${sessions}`);
    },

    edit(projectId, taskId, patch) {
      need(projectId);
      change(projectId, (x) => ({
        ...x,
        tasks: x.tasks.map((t) =>
          t.id === taskId ? { ...t, ...(patch.picked !== undefined && { picked: patch.picked }), ...(patch.note !== undefined && { note: patch.note.slice(0, 4000) }) } : t,
        ),
      }));
    },

    pickLane(projectId, lane, picked) {
      need(projectId);
      change(projectId, (x) => ({ ...x, tasks: x.tasks.map((t) => (t.lane === lane ? { ...t, picked } : t)) }));
    },

    async start(projectId, stopWhenDone, settings) {
      const p = need(projectId);
      if (p.state === "thinking" || p.state === "starting") throw new Error("The planner is still thinking: start once it has answered.");
      if (!p.tasks.some((t) => t.picked)) throw new Error("Pick at least one task.");
      const run = await runs.start(projectId, planBrief(p), stopWhenDone, settings, [], seedTasks(p));
      epochs.set(projectId, (epochs.get(projectId) ?? 0) + 1);
      plans.delete(projectId);
      chains.delete(projectId);
      emit(projectId);
      closeSession(p.session);
      return run;
    },

    async discard(projectId) {
      const p = plans.get(projectId);
      if (!p) return;
      epochs.set(projectId, (epochs.get(projectId) ?? 0) + 1);
      plans.delete(projectId);
      chains.delete(projectId);
      emit(projectId);
      closeSession(p.session);
    },

    subscribe(cb) {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },

    dispose() {
      listeners.clear();
    },
  };
}
