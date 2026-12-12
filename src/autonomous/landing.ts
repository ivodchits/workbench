// Landing a finished task (autonomous plan AM2.3): its work reaches the run's
// target branch one task at a time, rebased and tested, as a fast-forward.
//
// Per project, landings queue behind one lock, from the landing prompt to the
// fast-forward, so two tasks finishing together land one after the other and the
// second rebases onto the first:
// 1. The worker gets the landing prompt: commit, rebase onto the target (resolving
//    conflicts itself: it has the context), run the tests the project's docs
//    require, commit, and end its reply with `LANDING: READY` or
//    `LANDING: FAILED — why`.
// 2. Workbench fast-forwards the target to the branch (`git::land_branch`). Your
//    checkout follows when it has the target checked out.
// 3. The target moved meanwhile (your own commit): the worker rebases again. A
//    worktree left dirty or a failed attempt goes back to the worker; after two
//    failures it is a decision for you ("try again" or "leave it unlanded").
// 4. Your uncommitted changes in the way: git refuses, the landing waits (posted
//    once, the lock let go) and tries again every few minutes.
// Then the task is landed and posted, its slot is free for the next task, and its
// session is closed once it has sat idle a while. Nothing is pushed.
//
// A task on another machine (AM6.4, `away.ts`) lands the same way, with two
// bundles: the home target goes there before each landing turn (as
// `agent/<run>-home`, which the worker rebases onto), and the ready branch comes
// home under the task's branch name, where the target is fast-forwarded to it.
//
// A run's home can be another machine than the one Duck runs on (AM6.7): then the
// fast-forward is the port's `landBranch` there, and "another machine" is any but
// the run's home, this one included.

import type { SessionPhase, WorkbenchPort } from "../assistant/port";
import type { LandResult } from "../ipc/git";
import type { Decision, Task } from "../ipc/autonomous";
import { homeBranch, machineLabel, NO_MACHINES, placeOf, runMachines, sendBranch, type BranchPort, type Place, type RunMachines } from "./away";
import { ACTIVE_STATES } from "./workers";
import type { RunStore } from "./store";
import { failed, trace } from "./trace";

/** Failed attempts before it's yours. */
export const LANDING_TRIES = 2;
/** Rebases onto a target that keeps moving before that counts as a failure. */
export const BEHIND_MAX = 3;
/** How long a landing turn may take (tests included). */
export const TURN_LIMIT_MS = 90 * 60_000;
/** How often a landing held back by your uncommitted changes tries again. */
export const BLOCKED_RETRY_MS = 2 * 60_000;
/** A landed task's session is closed after sitting idle this long. */
export const IDLE_END_MS = 10 * 60_000;

export const TRY_AGAIN = "try again";
export const LEAVE_UNLANDED = "leave it unlanded";

/** The worker's instructions for landing its branch. `homeTarget`: the run's
 *  target on its home machine, when `target` is its copy sent here (AM6.4). */
export function landingPrompt(branch: string, target: string, lastFailure: string | null, homeTarget?: string): string {
  const onto = homeTarget ? `\`${target}\` (the run's \`${homeTarget}\` from its home machine, sent here just now)` : `\`${target}\``;
  return [
    ...(lastFailure ? [`The last landing attempt didn't work: ${lastFailure}`, ""] : []),
    `Your task is done: land it. In this worktree (branch \`${branch}\`):`,
    "1. Commit any work that isn't committed yet.",
    `2. Rebase onto ${onto}: \`git rebase ${target}\`. Resolve any conflicts yourself, keeping the intent of both sides, and continue the rebase until it's finished.`,
    "3. Run the tests this project's docs require before a commit (CLAUDE.md, documentation/), and fix what fails.",
    `4. Commit, so the worktree is clean. Don't push, don't merge and don't switch branches: Workbench fast-forwards \`${homeTarget ?? target}\` to your branch itself.`,
    "",
    "Workbench reads only the last line of your reply. End it with exactly one of these, alone on its line:",
    "LANDING: READY",
    "LANDING: FAILED — <why>",
    "READY once the branch is rebased, tested and committed; FAILED, with the reason, if it can't be.",
  ].join("\n");
}

/** One more word with a worker whose landing reply had no LANDING line. */
export const VERDICT_PROMPT =
  "Workbench couldn't find your landing verdict. Reply with just one line: `LANDING: READY` if the branch is rebased, tested and committed, or `LANDING: FAILED — <why>` if it isn't.";
/** The reply's last lines can reach the transcript a moment after the turn's end
 *  (AM7.1: the line was there, read 0.1 s too early): read again after these waits. */
export const VERDICT_READS = [1000, 2000, 4000];

const NO_LINE = "the worker didn't say whether the branch is ready (no LANDING line)";

/** How much of a reply's end the trace keeps. */
const REPLY_END = 600;
const replyEnd = (reply: string | null) => (reply === null ? null : reply.length > REPLY_END ? `…${reply.slice(-REPLY_END)}` : reply);
const verdictText = (v: { ready: true } | { ready: false; why: string }) => (v.ready ? "READY" : v.why === NO_LINE ? "no line" : `FAILED: ${v.why}`);

/** The worker's word on its landing turn, from its last reply. */
export function readVerdict(reply: string | null): { ready: true } | { ready: false; why: string } {
  const lines = (reply ?? "").split(/\r?\n/).map((l) => l.replace(/[`*_]/g, "").trim());
  for (let i = lines.length - 1; i >= 0; i--) {
    const m = /^LANDING:\s*(READY|FAILED)\b\s*[—–:-]*\s*(.*)$/i.exec(lines[i]);
    if (!m) continue;
    if (m[1].toUpperCase() === "READY") return { ready: true };
    return { ready: false, why: m[2].trim() || "the worker didn't say why" };
  }
  return { ready: false, why: NO_LINE };
}

/** The branch a run lands on: its own, else (never recorded, AM7 run 1adae8eee49b)
 *  the branch the project's folder has checked out, where its workers started
 *  from, recorded now. Null when there's neither. */
export async function runTarget(store: RunStore, port: Partial<Pick<WorkbenchPort, "git">>, runId: string, rootPath: string): Promise<string | null> {
  const own = store.settings(runId).target;
  if (own || !port.git) return own;
  const branches = await port.git(rootPath, { commits: 0 }).then((g) => g.branches, () => null);
  const current = branches && !branches.detached ? branches.current : null;
  if (!current) return null;
  trace(runId, "landing", { step: "target", why: "the run had none: the project's checked-out branch", target: current });
  await store.setSettings(runId, (now) => (now.target ? {} : { target: current }));
  return store.settings(runId).target;
}

export interface LanderDeps {
  store: RunStore;
  port: Pick<WorkbenchPort, "sendPrompt" | "onPhase" | "lastResponse" | "listProjects" | "listSessions" | "stopSession"> &
    BranchPort &
    Partial<Pick<WorkbenchPort, "landBranch" | "git">>;
  /** Fast-forward the run's project's target to a slot's branch; the port's
   *  `landBranch` on the machine that has the project when absent (AM6.7). */
  land?(projectId: string, branch: string, target: string): Promise<LandResult>;
  /** The same for a branch fetched from another machine (AM6.4). */
  landFetched?(projectId: string, branch: string, target: string): Promise<LandResult>;
  /** The user's other machines (AM6.4); none when absent. */
  machines?: RunMachines;
  /** Before the landing prompt goes in: its shepherd is stopped, so it doesn't
   *  review the landing turns. */
  beforeLanding?: (instanceId: string) => void;
  /** Waits between reads of a reply without a verdict; `VERDICT_READS` when absent. */
  verdictReads?: readonly number[];
  /** Run `fn` after `ms`; returns its cancel. */
  later?: (ms: number, fn: () => void) => () => void;
  turnLimitMs?: number;
}

export type LandingOutcome = "landed" | "empty" | "waiting" | "yours" | "failed";

export interface Lander {
  /** Land a finished task; resolves with how it went for now ("waiting": held back
   *  by your checkout and retrying; "yours": put to you after two failures). */
  land(runId: string, taskId: string): Promise<LandingOutcome>;
  /** Whether the task's landing is in progress here (queued, under way, or waiting
   *  on your checkout): one that isn't, yet "landing", was cut off (AM7.4). */
  inFlight(taskId: string): boolean;
  dispose(): void;
}

const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** What a landing knows between its tries. */
interface Attempt {
  failures: number;
  behind: number;
  why: string | null;
  /** The worker's branch is ready: only the fast-forward is left (a retry after
   *  your checkout held it back). */
  ready: boolean;
  /** Your checkout's hold-up was posted. */
  toldBlocked: boolean;
}

export function createLander(deps: LanderDeps): Lander {
  const { store, port } = deps;
  const later =
    deps.later ??
    ((ms: number, fn: () => void) => {
      const h = setTimeout(fn, ms);
      return () => clearTimeout(h);
    });
  const turnLimit = deps.turnLimitMs ?? TURN_LIMIT_MS;
  /** The machines as the task's run sees them: its home, and the others (AM6.7). */
  const machinesOf = (runId: string) => runMachines(deps.machines ?? NO_MACHINES, store.settings(runId).home);
  /** " on the laptop" for a task on another machine. */
  const onMachine = (t: Task) => (t.machine ? ` on ${machineLabel(machinesOf(t.runId), t.machine)}` : "");
  /** The fast-forward, at the run's home. */
  const fastForward = (projectId: string, branch: string, target: string, fetched: boolean): Promise<LandResult> => {
    const own = fetched ? (deps.landFetched ?? deps.land) : deps.land;
    if (own) return own(projectId, branch, target);
    if (!port.landBranch) return Promise.reject(new Error("nothing here can land a branch"));
    return port.landBranch(projectId, branch, target, fetched);
  };
  /** Landings in flight, per project: one at a time. */
  const locks = new Map<string, Promise<unknown>>();
  const attempts = new Map<string, Attempt>();
  const cancels = new Set<() => void>();
  let disposed = false;

  const schedule = (ms: number, fn: () => void) => {
    const cancel = later(ms, () => {
      cancels.delete(cancel);
      if (!disposed) fn();
    });
    cancels.add(cancel);
  };

  const locked = <T>(projectId: string, work: () => Promise<T>): Promise<T> => {
    const next = (locks.get(projectId) ?? Promise.resolve()).catch(() => {}).then(work);
    locks.set(projectId, next);
    void next
      .catch(() => {})
      .finally(() => {
        if (locks.get(projectId) === next) locks.delete(projectId);
      });
    return next;
  };

  const pause = (ms: number) => new Promise<void>((r) => void later(ms, r));
  const noLine = (v: ReturnType<typeof readVerdict>) => !v.ready && v.why === NO_LINE;

  /** The landing turn's verdict: the reply read again while its last lines may
   *  still be on their way, then one short follow-up asking for the line. Each
   *  read goes to the run's trace (AM7.7), with the reply's end. */
  async function verdict(session: string, reply: string | null, log: (d: Record<string, unknown>) => void): Promise<ReturnType<typeof readVerdict>> {
    let v = readVerdict(reply);
    log({ step: "reply", verdict: verdictText(v), reply: replyEnd(reply) });
    for (const ms of deps.verdictReads ?? VERDICT_READS) {
      if (!noLine(v)) return v;
      await pause(ms);
      const again = await port.lastResponse(session);
      v = readVerdict(again);
      log({ step: "read again", afterMs: ms, verdict: verdictText(v), reply: replyEnd(again) });
    }
    if (!noLine(v)) return v;
    const asked = await turn(session, VERDICT_PROMPT);
    v = readVerdict(asked);
    log({ step: "asked for the line", verdict: verdictText(v), reply: replyEnd(asked) });
    return v;
  }

  /** Send the prompt and wait for the turn it starts to end; the reply. */
  async function turn(session: string, prompt: string): Promise<string | null> {
    let off = () => {};
    let cancel = () => {};
    const ended = new Promise<void>((resolve, reject) => {
      let working = false;
      off = port.onPhase((id, phase: SessionPhase) => {
        if (id !== session) return;
        if (phase === "working") working = true;
        else if (phase === "done" && working) resolve();
        else if (phase === "ended" || phase === "offline") reject(new Error("the worker's session ended"));
      });
      cancel = later(turnLimit, () => reject(new Error(`the landing turn ran past ${Math.round(turnLimit / 60_000)} minutes`)));
    });
    try {
      const sent = await port.sendPrompt(session, prompt);
      if (sent === "unsent") throw new Error("the landing prompt was typed but Claude Code didn't take it");
      await ended;
    } finally {
      off();
      cancel();
    }
    return port.lastResponse(session);
  }

  const post = (t: Task, kind: string, body: string) => store.post({ runId: t.runId, taskId: t.id, kind, author: "system", body });

  async function finish(t: Task, r: LandResult, target: string): Promise<LandingOutcome> {
    attempts.delete(t.id);
    await store.putTask({ ...t, state: "landed", ended: Date.now(), why: r.outcome === "empty" ? "nothing to land" : `landed on ${target}` });
    await post(t, "landed", r.outcome === "empty" ? `"${t.title}" had nothing to land.` : `Landed "${t.title}" on ${target}${r.head ? ` (${r.head})` : ""}.`);
    await store.tell(t.runId, "task_landed", { taskId: t.id, head: r.head, empty: r.outcome === "empty" });
    // Its session goes once it has sat idle, unless another task took it on.
    const session = t.session;
    if (session)
      schedule(IDLE_END_MS, () => {
        void (async () => {
          const s = port.listSessions().find((x) => x.id === session);
          if (!s || (s.phase !== "done" && s.phase !== "idle")) return;
          const reused = (await store.tasks(t.runId)).some((x) => x.session === session && ACTIVE_STATES.includes(x.state));
          if (reused) return;
          trace(t.runId, "session", { action: "close", why: "idle after landing", taskId: t.id, session });
          port.stopSession(session);
        })().catch(failed(t.runId, "a landed task's session wasn't closed"));
      });
    return r.outcome === "empty" ? "empty" : "landed";
  }

  /** Two failures: a decision for you. */
  async function toYou(t: Task, a: Attempt): Promise<LandingOutcome> {
    attempts.delete(t.id);
    await store.putTask({ ...t, state: "blocked", why: `didn't land after ${a.failures} tries: ${a.why ?? "?"}` });
    await store.ask({
      runId: t.runId,
      taskId: t.id,
      kind: "landing",
      question: `"${t.title}" didn't land after ${a.failures} tries`,
      context: `${a.why ?? "It failed."} Its work is on ${t.branch} in slot ${t.slot}${onMachine(t)}.`,
      options: [
        { label: TRY_AGAIN, description: "the worker tries the landing again" },
        { label: LEAVE_UNLANDED, description: "the work stays on its branch, listed in the run's report" },
      ],
      defaultOption: null,
    });
    await store.tell(t.runId, "landing_failed", { taskId: t.id, why: a.why });
    return "yours";
  }

  async function attempt(runId: string, taskId: string): Promise<LandingOutcome> {
    const run = store.run(runId);
    if (!run) throw new Error(`there is no run ${runId}`);
    if (run.state !== "running" && run.state !== "finishing") throw new Error(`the run is ${run.state}: nothing lands now`);
    const project = port.listProjects().find((p) => p.id === run.projectId);
    if (!project) throw new Error("the run's project is gone");
    const target = await runTarget(store, port, runId, project.rootPath);
    if (!target) throw new Error("the run has no target branch, and the project's folder isn't on a branch to land on (a detached HEAD?)");
    let t = (await store.tasks(runId)).find((x) => x.id === taskId);
    if (!t) throw new Error(`there is no task ${taskId} in this run`);
    if (!t.session || !t.branch) throw new Error(`"${t.title}" has no worker to land it`);
    if (!["running", "blocked", "landing"].includes(t.state)) throw new Error(`"${t.title}" is ${t.state}: there's nothing to land`);
    // Its machine's copy of the project (AM6.4): refused when it isn't connected.
    const place: Place | null = t.machine ? placeOf(machinesOf(runId), project, t) : null;
    const away = place?.machine ?? null;
    const a = attempts.get(taskId) ?? { failures: 0, behind: 0, why: null, ready: false, toldBlocked: false };
    attempts.set(taskId, a);
    t = await store.putTask({ ...t, state: "landing", why: a.failures ? `landing again (${a.failures} failed)` : "landing" });
    const log = (d: Record<string, unknown>) => trace(runId, "landing", { taskId, ...d });
    log({ step: "start", target, branch: t.branch, session: t.session, failures: a.failures, ready: a.ready, ...(away && { machine: away.id }) });

    const fail = async (why: string): Promise<boolean> => {
      a.failures += 1;
      a.why = why;
      a.ready = false;
      log({ step: "failed", why, failures: a.failures });
      await post(t!, "problem", `Landing "${t!.title}" failed (${a.failures} of ${LANDING_TRIES}): ${why}`);
      return a.failures >= LANDING_TRIES;
    };

    for (;;) {
      if (!a.ready) {
        deps.beforeLanding?.(t.session!);
        let v: ReturnType<typeof readVerdict>;
        try {
          // There, it rebases onto the home target as sent just now.
          if (away) await sendBranch(port, run.projectId, place!.projectId, target, homeBranch(runId));
          const reply = await turn(t.session!, away ? landingPrompt(t.branch!, homeBranch(runId), a.why, target) : landingPrompt(t.branch!, target, a.why));
          v = await verdict(t.session!, reply, log);
        } catch (e) {
          if (await fail(errorText(e))) return toYou(t, a);
          continue;
        }
        if (!v.ready) {
          if (await fail(v.why)) return toYou(t, a);
          continue;
        }
        a.ready = true;
      }
      let r: LandResult;
      try {
        if (away) {
          // Its branch comes home, under its own name, and lands from there.
          await sendBranch(port, place!.projectId, run.projectId, t.branch!, t.branch!);
          r = await fastForward(project.id, t.branch!, target, true);
        } else r = await fastForward(project.id, t.branch!, target, false);
      } catch (e) {
        r = { outcome: "failed", head: null, message: errorText(e) };
      }
      log({ step: "fast-forward", outcome: r.outcome, head: r.head, message: r.message });
      switch (r.outcome) {
        case "landed":
        case "empty":
          return finish(t, r, target);
        case "behind":
          a.ready = false;
          a.behind += 1;
          a.why = `${target} moved on meanwhile: rebase onto it again`;
          if (a.behind > BEHIND_MAX && (await fail(`${target} kept moving (${a.behind} rebases)`))) return toYou(t, a);
          continue;
        case "blocked":
          if (!a.toldBlocked) {
            a.toldBlocked = true;
            await post(
              t,
              "problem",
              `Landing "${t.title}" waits: your uncommitted changes in the project's folder touch the files it changes (${r.message.split("\n")[0]}). It tries again when they're committed or gone.`,
            );
          }
          schedule(BLOCKED_RETRY_MS, () => void landing(runId, taskId).catch(() => {}));
          return "waiting";
        case "dirty":
        case "failed":
          if (await fail(r.message)) return toYou(t, a);
          continue;
      }
    }
  }

  function landing(runId: string, taskId: string): Promise<LandingOutcome> {
    const run = store.run(runId);
    if (!run) return Promise.reject(new Error(`there is no run ${runId}`));
    return locked(run.projectId, () => attempt(runId, taskId));
  }

  /** Your answer to a landing decision. */
  async function answered(d: Decision): Promise<void> {
    if (!d.taskId) return;
    const t = (await store.tasks(d.runId)).find((x) => x.id === d.taskId);
    if (!t) return;
    if ((d.answer ?? "").trim().toLowerCase() === TRY_AGAIN) {
      await landing(d.runId, d.taskId);
      return;
    }
    await store.putTask({ ...t, state: "failed", ended: Date.now(), why: "you left it unlanded" });
    await post(t, "unlanded", `Left "${t.title}" unlanded: its work stays on ${t.branch} in slot ${t.slot}${onMachine(t)}.`);
    await store.tell(d.runId, "task_unlanded", { taskId: t.id, branch: t.branch, slot: t.slot, ...(t.machine && { machine: machineLabel(machinesOf(t.runId), t.machine) }) });
  }

  const off = store.subscribe((c) => {
    if (c.kind === "decision" && c.decision.kind === "landing" && c.decision.state === "answered")
      void answered(c.decision).catch(failed(c.decision.runId, "a landing answer wasn't carried out", { taskId: c.decision.taskId }));
  });

  const queued = new Set<string>();
  return {
    land(runId, taskId) {
      queued.add(taskId);
      const p = landing(runId, taskId);
      void p.finally(() => queued.delete(taskId)).catch(() => {});
      return p;
    },
    inFlight: (taskId) => queued.has(taskId) || attempts.has(taskId),
    dispose() {
      disposed = true;
      off();
      for (const c of cancels) c();
      cancels.clear();
    },
  };
}
