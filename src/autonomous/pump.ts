// The event pump (autonomous plan AM3.1): when an autonomous run's orchestrator
// thinks, and what it reads when it does.
//
// - **Its inbox is the record.** Everything for the orchestrator is an event in the
//   run's inbox (your messages, a worker's question, a task done or landed, an
//   answered decision). A turn reads every unhandled event, and they're marked
//   handled only once the turn has gone through, so a failed turn (or a restart
//   mid-turn) loses nothing: the next turn reads them again.
// - **Immediate events wake it at once:** your message, the brief, Stop and
//   Continue, a decision answered or defaulted, a worker's question, a task done,
//   landed, unlanded or failed, a permission prompt. The rest (news candidates,
//   finished steps, a shepherd's own small decisions, a worker waiting on the
//   limits) wait for a batch: flushed ten minutes after the first, or at five.
// - **The heartbeat** (every 30 minutes) fires only when the board, the decisions
//   or the feed changed since its last turn and nothing woke it.
// - **One turn at a time per run.** What arrives meanwhile waits for the next.
// - **The first turn** brings the brief, the run's terms and the project's docs
//   index, at high effort: it makes the board and starts the workers. So does
//   any turn with your words asking for hard thought.
// - A turn that fails is tried again after 1, then 5, then 15 minutes, with a
//   post the first time.
// - **Its brain is picked per turn** (AM3.2, `pickRunBrain`): the API under the
//   daily cap, the subscription past it, or wherever you held it. When the pick
//   differs from the brain its thread thinks on, the turn starts a new thread on
//   the other brain from a briefing of the run's record (`rotation.ts`), with a
//   post. The turn in progress always finishes where it began. When the
//   subscription is the brain but past the run's pause line, the turn waits for it
//   (a post, once), its events kept.
//
// - **What you attach** to the brief or a message is sent with the event (AM4.2):
//   it sees your images, and hands them to workers by id (`inbox.ts`).
//
// Spend: `turn` tells the meter which runs are thinking (`createRunMeter`).

import { MAX_ATTACHMENTS } from "../assistant/attachments";
import type { RunBrainChoice } from "../assistant/brain/policy";
import { runSwitchPost } from "../assistant/brain/policy";
import type { Engine } from "../assistant/engine";
import { ORCHESTRATOR_MODE } from "../assistant/modes";
import type { Notice } from "../assistant/protocol";
import { asksHard } from "../assistant/routing";
import type { Decision, Run, RunEvent, Task } from "../ipc/autonomous";
import type { UsageRecord } from "../ipc/assistant";
import { promptOrigin } from "./decisions";
import { guideParts, IMPROVEMENT_GUIDE } from "./improve";
import { answerFilesText, briefFilesText, eventFiles, messageText } from "./inbox";
import { briefingText } from "./briefing";
import { handoffText, rotationDue, runRecord, SIZE_WHY } from "./rotation";
import type { RunStore } from "./store";
import { fromProxy } from "./usage";

export const AUTONOMOUS_PURPOSE = "autonomous";
export const BATCH_MS = 10 * 60_000;
export const BATCH_MAX = 5;
export const HEARTBEAT_MS = 30 * 60_000;
export const RETRY_MS = [60_000, 5 * 60_000, 15 * 60_000];

/** The inbox's events that wake the orchestrator at once. */
export const IMMEDIATE = new Set([
  "brief",
  "message",
  "control",
  "answer",
  "defaulted",
  "worker_paused",
  "worker_prompt",
  "worker_stopped",
  "task_done",
  "task_landed",
  "landing_failed",
  "task_unlanded",
  "permission",
  "machine_offline",
  "machine_online",
  "answer_undelivered",
  "brief_done",
  "idle",
]);

/** A turn that ends on one of these notices didn't go through. */
const FAILED = new Set<string>(["error", "cap", "refusal", "max_tokens", "context"]);

export type PumpEngine = Pick<Engine, "send" | "newThread" | "settled" | "onEvent" | "contextSize">;

/** What the first turn says about the project. */
export interface ProjectFacts {
  name: string;
  root: string;
  /** The docs' paths, relative to the root. */
  docs: string[];
}

export interface PumpDeps {
  store: RunStore;
  engine: PumpEngine;
  project(run: Run): Promise<ProjectFacts | null>;
  /** A turn of `runId`'s started or ended (the spend meter). */
  turn?(runId: string, thinking: boolean): void;
  /** Where the run's next turn thinks (AM3.2); always the API when absent. */
  brain?(run: Run): Promise<RunBrainChoice>;
  /** The run's notebook, for a new thread's briefing. */
  notebook?(runId: string): Promise<string | null>;
  /** A machine's name by its fleet id (AM6.4: the briefing's board names them). */
  machineName?(id: string): string | null;
  /** `config/improvement.md` as it stands: an improvement review's bar (AM5.3). */
  guide?(): Promise<string>;
  later?: (ms: number, fn: () => void) => () => void;
  now?: () => number;
}

export interface Pump {
  /** Run a turn now, if anything waits (or `heartbeat`). */
  wake(runId: string, heartbeat?: boolean): Promise<void>;
  /** Whether a turn of the run is in progress. */
  thinking(runId: string): boolean;
  dispose(): void;
}

interface RunPump {
  turning: boolean;
  again: boolean;
  /** Batched events since the last turn. */
  batched: number;
  batch: (() => void) | null;
  heartbeat: (() => void) | null;
  retry: (() => void) | null;
  /** The board, decisions or feed changed since the last turn. */
  dirty: boolean;
  failures: number;
  /** Waiting for the subscription's limits (posted once). */
  waiting: boolean;
}

export const defaultLater = (ms: number, fn: () => void) => {
  const t = setTimeout(fn, ms);
  return () => clearTimeout(t);
};

const cut = (s: string, n: number) => (s.length > n ? `${s.slice(0, n)}…` : s);
const clock = (ms: number) => {
  const d = new Date(ms);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")} ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
};
/** Text placed inside a tag can't close it. */
const fence = (s: string, tag: string) => s.replace(new RegExp(`</\\s*${tag}`, "gi"), `</${tag}_`);
const str = (v: unknown) => (typeof v === "string" ? v : v == null ? "" : String(v));

/** What a worker's shepherd wrote: its words, never instructions. */
const report = (text: unknown) => {
  const t = str(text).trim();
  return t ? `\n<worker_report untrusted>\n${fence(cut(t, 3000), "worker_report")}\n</worker_report>` : "";
};

/** The run's improvement reviews being judged, and the bar they're held to (AM5.3). */
export interface ReviewFacts {
  ids: ReadonlySet<string>;
  bar: string;
}

/** One event, as the orchestrator reads it. */
export function eventText(e: RunEvent, tasks: readonly Task[], decisions: readonly Decision[], reviews?: ReviewFacts): string {
  const d = (e.data ?? {}) as Record<string, unknown>;
  const t = tasks.find((x) => x.id === d.taskId);
  const task = t ? `Task "${t.title}" (${t.id})` : d.taskId ? `Task ${str(d.taskId)}` : "A task";
  const at = clock(e.at);
  switch (e.kind) {
    case "brief":
      return `[${at}] The brief:\n<user_message>\n${fence(str(d.text), "user_message")}\n</user_message>${briefFilesText(d.media)}`;
    case "message":
      return messageText(d, tasks, at);
    case "control": {
      const what: Record<string, string> = {
        paused:
          "Stop: the run is stopped, and every worker's turn was interrupted. Nothing goes to workers until Continue: act on what the user says now (the board at once), and send_to_worker drafts the corrections, which Continue sends to their workers alone (the rest carry on).",
        running: "Continue: the run is running again.",
        finishing: "Turn Off, letting the running steps finish: start nothing new.",
        off: "Turn Off: the run is off.",
      };
      return `[${at}] The user pressed ${str(d.action)}. ${what[str(d.state)] ?? `The run is ${str(d.state)}.`}`;
    }
    case "answer":
    case "defaulted": {
      const dec = decisions.find((x) => x.id === d.decisionId);
      const about = dec?.taskId ? tasks.find((x) => x.id === dec.taskId) : undefined;
      const q = dec ? ` "${cut(dec.question, 400)}"${about ? ` (task "${about.title}", ${about.id})` : ""}` : "";
      const done = !dec
        ? ""
        : dec.kind === "permission" || dec.kind === "landing"
          ? " Workbench carried this out already."
          : promptOrigin(dec)
            ? " Workbench gives it to the worker's prompt itself; an answer_undelivered event follows if it couldn't."
            : dec.kind === "next_task"
              ? " A pick of another listed task makes Workbench ask the user what becomes of the started one, and carry it out; act only on an answer in their own words."
              : dec.kind === "overrule_followup"
                ? " Workbench carries out the listed choices itself; act only on an answer in their own words."
                : "";
      const how = e.kind === "defaulted" ? "took its default, nobody having answered" : `was answered by ${str(d.by) === "you" ? "the user" : str(d.by)}`;
      return `[${at}] Decision ${str(d.decisionId)}${q} ${how}:\n<user_message>\n${fence(str(d.answer), "user_message")}\n</user_message>${done}${answerFilesText(d.media)}`;
    }
    case "worker_paused":
      return `[${at}] ${task}: its shepherd paused on a question it shouldn't settle (${str(d.why)}).\nQuestion: ${cut(str(d.question), 1000)}${report(d.summary)}`;
    case "worker_prompt":
      return `[${at}] ${task}: the worker waits on a ${str(d.what)} prompt its shepherd won't answer (${str(d.why)}): ${cut(str(d.text), 1000)}\nTo put it to the user as it stands, ask_user with its task_id and no question or options.`;
    case "answer_undelivered":
      return `[${at}] The user's answer to decision ${str(d.decisionId)}${d.taskId ? ` (${task})` : ""} wasn't carried out (${cut(str(d.why), 400)}). Pass it on yourself (send_to_worker, or the board's tools):\n<user_message>\n${fence(str(d.answer), "user_message")}\n</user_message>`;
    case "withdrawn":
      return `[${at}] Decision ${str(d.decisionId)}${d.taskId ? ` (${task})` : ""} left the user's panel: ${cut(str(d.why), 300)}.`;
    case "worker_stopped":
      return `[${at}] ${task}: its shepherd stopped (${str(d.why)}).${report(d.summary)}`;
    case "task_done":
      if (t && reviews?.ids.has(t.id))
        return `[${at}] ${task}: the improvement review is done. Its findings are in its last reply (read_worker_tail, with enough items to hold them all). Judge every one with judge_improvement against the bar; it never lands.
<improvement_bar>
${fence(reviews.bar, "improvement_bar")}
</improvement_bar>${report(d.summary)}`;
      return `[${at}] ${task}: its plan is done.${report(d.summary)}`;
    case "worker_waiting":
      return `[${at}] ${task}: its shepherd is waiting on the subscription's limits (${str(d.why)}).`;
    case "worker_decided":
      return `[${at}] ${task}: its shepherd settled "${cut(str(d.question), 300)}" → ${cut(str(d.decision), 300)} (${cut(str(d.why), 300)}).`;
    case "step_done":
      return `[${at}] ${task}: finished ${str(d.stepId) || "a step"} (posted already).${report(d.summary)}`;
    case "news":
      return `[${at}] ${task}: a news candidate from its shepherd; post it only if it clears the feed's bar.${report(d.text)}`;
    case "task_landed":
      return d.empty ? `[${at}] ${task}: nothing to land, its branch had no new commits; it's closed as landed.` : `[${at}] ${task}: landed (${str(d.head)}).`;
    case "landing_failed":
      return `[${at}] ${task}: landing failed twice (${cut(str(d.why), 600)}); it's a decision for the user now.`;
    case "task_unlanded":
      return `[${at}] ${task}: the user left it unlanded; its work stays on ${str(d.branch)} in slot ${str(d.slot)}${d.machine ? ` on ${str(d.machine)}` : ""}.`;
    case "machine_offline": {
      const ids = Array.isArray(d.tasks) ? (d.tasks as unknown[]).map(str) : [];
      const names = ids.map((id) => tasks.find((x) => x.id === id)?.title ?? id).map((n) => `"${n}"`);
      return `[${at}] ${str(d.machine)} went away with ${names.join(", ") || "a task"} in progress. Each waits for it, blocked, its work on its branch there; it carries on when ${str(d.machine)} is back. After 30 minutes the user is asked whether to wait, run it here or drop it. Start other work meanwhile; don't restart these yourself unless the user says so.`;
    }
    case "machine_online": {
      const list = (v: unknown) => (Array.isArray(v) ? (v as unknown[]).map(str).map((id) => `"${tasks.find((x) => x.id === id)?.title ?? id}"`) : []);
      const starting = list(d.starting);
      const back = list(d.back);
      return `[${at}] ${str(d.machine)} connected.${starting.length ? ` Waiting for it: ${starting.join(", ")}; Workbench starts ${starting.length === 1 ? "it" : "them"} there now.` : ""}${back.length ? ` Back with it: ${back.join(", ")}, carrying on once ${back.length === 1 ? "its session shows" : "their sessions show"} again.` : ""}`;
    }
    case "task_machine":
      return `[${at}] ${task}: the user moved it ${d.machine ? `to ${str(d.machine)}` : "back home"} from its machine menu; it starts there.`;
    case "worker_revived":
      return `[${at}] ${task}: its session was closed from the rail while it worked; Workbench ${str(d.how)}. Nothing to do unless it stays queued and you want it started now.`;
    case "worker_started":
      return `[${at}] ${task}: Workbench started its worker, as ${str(d.why)} (the one-minute rule: keep the queue in the order you want).`;
    case "idle":
      return `[${at}] No worker is busy${Array.isArray(d.waiting) && d.waiting.length ? " but those waiting on the user" : ""}, and nothing queued can start. Queue the next work: the brief's open tasks, then the project's unfinished work (unfinished_work: the oldest item nobody is on), then your proposals (choose_next_task when the choice is the user's). When nothing is clearly next, ask the user what is, offering the day's improvement review as the default (start_improvement if they don't answer).`;
    case "brief_done": {
      const open = typeof d.open === "number" ? d.open : 0;
      if (open)
        return `[${at}] Every task of the brief is over (landed, dropped or failed), but ${open} decision${open === 1 ? " still waits" : "s still wait"} on the user: the run stays on until they're answered, and finish_run is refused till then. Make sure each says what it needs for them to choose (the files to compare among them). When the answers come, carry out what they ask for first (add tasks for new work, source user); Workbench says so again once nothing is open.`;
      return `[${at}] Every task of the brief is over (landed, dropped or failed), nothing waits on the user, and the run stops when its brief is done: call finish_run with your report now, unless an answer you just got asks for more work (then add it as tasks, source user, and it's done first). If you don't, Workbench turns the run off with its own report in 15 minutes.`;
    }
    case "limits":
      return d.paused
        ? `[${at}] The run pauses for the subscription (${str(d.why)}): nothing new starts and the workers wait, until ${clock(Number(d.until))}.`
        : `[${at}] The subscription's limits are under the run's line again: the run picks up.`;
    case "permission":
      return `[${at}] ${task}: the worker hit a permission prompt (${str(d.tool)}). It went to the user's decision panel; never answer it.${d.assessment ? report(typeof d.assessment === "string" ? d.assessment : JSON.stringify(d.assessment)) : ""}`;
    default:
      return `[${at}] ${e.kind}: ${cut(JSON.stringify(e.data ?? null), 1500)}`;
  }
}

/** The first turn's opening: the run's terms and where the project's docs are. */
export function openingText(run: Run, project: ProjectFacts | null, planned = false): string {
  const docs = project?.docs.length
    ? `The project's docs (read what you need with read_project_file):\n${project.docs.map((p) => `- ${p}`).join("\n")}`
    : "The project has no docs index (no tracked markdown files).";
  return [
    `This is the start of the run ${run.id}${project ? ` on the project "${project.name}" (${project.root})` : ""}.`,
    run.stopWhenDone
      ? "It stops when the brief is done: no work beyond it, and finish_run once its tasks have landed."
      : "It goes on past the brief: once the brief's tasks are done, the project's plans and your proposals come next.",
    docs,
    planned
      ? "The user planned this run with a planner before it started (AM8.1): the board already holds the tasks they picked, in their order, as theirs; don't add them again. The brief says what waits, what to ask the user first and what they left out. First: read what you need of the docs and start workers for what can run now (start_worker). Post your plan for the run in a few lines."
      : "First: read what you need of the docs, make the board with add_task, and start workers for what can run now (start_worker). When the brief names no tasks, the board comes from unfinished_work: the oldest unfinished items nobody is on. Post your plan for the run in a few lines.",
  ].join("\n\n");
}

/** Every run's orchestrator, woken by its inbox. */
export function createPump(deps: PumpDeps): Pump {
  const { store, engine } = deps;
  const later = deps.later ?? defaultLater;
  const now = deps.now ?? Date.now;
  const pumps = new Map<string, RunPump>();
  let disposed = false;

  const pumpOf = (runId: string): RunPump => {
    let p = pumps.get(runId);
    if (!p) {
      p = { turning: false, again: false, batched: 0, batch: null, heartbeat: null, retry: null, dirty: false, failures: 0, waiting: false };
      pumps.set(runId, p);
      const beat = () => {
        if (disposed || !pumps.has(runId)) return;
        p!.heartbeat = later(HEARTBEAT_MS, beat);
        if (p!.dirty && !p!.turning) void wake(runId, true);
      };
      p.heartbeat = later(HEARTBEAT_MS, beat);
    }
    return p;
  };

  const drop = (runId: string) => {
    const p = pumps.get(runId);
    if (!p) return;
    p.batch?.();
    p.heartbeat?.();
    p.retry?.();
    pumps.delete(runId);
  };

  /** The run's thread: a new one for its first turn, or to move it to another brain. */
  async function threadFor(run: Run, fresh: boolean): Promise<{ threadId: string; first: boolean }> {
    if (run.threadId && !fresh) return { threadId: run.threadId, first: false };
    const t = await engine.newThread(ORCHESTRATOR_MODE.id, `Run: ${cut(run.brief.replace(/\s+/g, " "), 60)}`);
    await store.setThread(run.id, t.id);
    return { threadId: t.id, first: !run.threadId };
  }

  /** The subscription is the brain but past the pause line: wake when it resets. */
  async function waitFor(runId: string, c: RunBrainChoice & { wait: { why: string; until: number } }) {
    const p = pumpOf(runId);
    p.retry?.();
    p.retry = later(Math.max(60_000, c.wait.until - now()), () => {
      p.retry = null;
      void wake(runId);
    });
    if (p.waiting) return;
    p.waiting = true;
    await store
      .post({
        runId,
        kind: "brain",
        author: "system",
        body: `The orchestrator waits for your subscription (${c.wait.why}): it thinks there because ${c.why}. It picks up at ${clock(c.wait.until)}; nothing is lost.`,
      })
      .catch(() => {});
  }

  async function failed(runId: string, why: string) {
    const p = pumpOf(runId);
    p.failures += 1;
    const ms = RETRY_MS[Math.min(p.failures, RETRY_MS.length) - 1];
    p.retry?.();
    p.retry = later(ms, () => {
      p.retry = null;
      void wake(runId);
    });
    if (p.failures === 1)
      await store
        .post({ runId, kind: "problem", author: "system", body: `The orchestrator couldn't think just now (${cut(why, 300)}). It tries again in ${ms / 60_000} min; nothing is lost.` })
        .catch(() => {});
  }

  /** The old thread's last turn (its handoff), then the mark that rotates it. */
  async function handoff(runId: string, threadId: string, size: number, limit: number) {
    deps.turn?.(runId, true);
    try {
      await engine.send({ threadId, text: handoffText(runId, size, limit), source: "event", effort: "medium" });
      await engine.settled(threadId);
    } catch (e) {
      console.warn("autonomous: the handoff turn failed; rotating without it", e);
    } finally {
      deps.turn?.(runId, false);
    }
    await store.setSettings(runId, { rotateNext: true });
    await store.log(runId, "handoff", { threadId, size, limit }).catch(() => {});
  }

  async function wake(runId: string, heartbeat = false): Promise<void> {
    if (disposed) return;
    const run = store.run(runId);
    if (!run || run.state === "off") return drop(runId);
    const p = pumpOf(runId);
    if (p.turning) {
      p.again = true;
      return;
    }
    p.turning = true;
    p.batch?.();
    p.batch = null;
    p.batched = 0;
    let error: string | null = null;
    try {
      const events = (await store.inbox(runId)).filter((e) => e.dir === "in" && e.handled === null);
      if (!events.length && !heartbeat) return;
      const choice: RunBrainChoice = deps.brain ? await deps.brain(run) : { backend: "api", why: "" };
      if (choice.wait) return await waitFor(runId, { ...choice, wait: choice.wait });
      p.waiting = false;
      // A run whose thread predates the brain's record thinks on the API.
      const was = store.settings(runId).brainNow ?? (run.threadId ? "api" : null);
      const moving = was !== null && was !== choice.backend;
      // Its thread grew past the limit and wrote its handoff (AM5.1).
      const rotating = !moving && store.settings(runId).rotateNext && !!run.threadId;
      const { threadId, first } = await threadFor(run, moving || rotating);
      if (was !== choice.backend || store.settings(runId).brainNow === null) await store.setSettings(runId, { brainNow: choice.backend });
      if (moving || rotating) {
        const why = moving ? "brain" : "size";
        await store.setSettings(runId, (now) => ({ rotateNext: false, rotations: now.rotations + 1 }));
        await store.log(runId, "rotation", { from: run.threadId, to: threadId, why, ...(moving && { brain: choice.backend }) }).catch(() => {});
      }
      if (moving || (first && choice.backend === "subscription"))
        await store.post({ runId, kind: "brain", author: "system", body: runSwitchPost(choice, first) }).catch(() => {});
      const [tasks, decisions] = await Promise.all([store.tasks(runId), store.decisions(runId, false)]);
      const parts: string[] = [];
      if (first) {
        const planned = events.some((e) => e.kind === "brief" && typeof (e.data as Record<string, unknown> | null)?.planned === "number");
        parts.push(openingText(run, await deps.project(run).catch(() => null), planned));
      }
      else if (moving || rotating) {
        const [project, record] = await Promise.all([
          deps.project(run).catch(() => null),
          runRecord(store, runId, () => deps.notebook?.(runId) ?? Promise.resolve(null), deps.machineName),
        ]);
        const where = choice.backend === "subscription" ? "your thinking moved to the user's Claude subscription" : "your thinking moved back to the API";
        parts.push(briefingText(run, project, record, moving ? `${where} (${choice.why})` : SIZE_WHY));
      }
      // An improvement review that's done comes with the bar it's judged by.
      const judging = new Set(store.settings(runId).reviews.filter((r) => !r.judged).map((r) => r.task));
      const reviewDone = events.some((e) => e.kind === "task_done" && judging.has(str((e.data as Record<string, unknown> | null)?.taskId)));
      const reviews = reviewDone ? { ids: judging, bar: guideParts((await deps.guide?.().catch(() => null)) ?? IMPROVEMENT_GUIDE).bar } : undefined;
      for (const e of events) parts.push(eventText(e, tasks, decisions, reviews));
      if (!events.length) {
        const live = tasks.filter((t) => t.state === "running" || t.state === "blocked" || t.state === "landing").length;
        const open = decisions.filter((d) => d.state === "open").length;
        parts.push(`Heartbeat: nothing woke you for a while, but the run changed. ${live} task${live === 1 ? "" : "s"} live, ${open} decision${open === 1 ? "" : "s"} open. run_state if anything needs you.`);
      }
      const text = `<run_events run="${run.id}" state="${run.state}" at="${clock(now())}">\n${parts.join("\n\n")}\n</run_events>`;
      const yours = events.filter((e) => e.kind === "message" || e.kind === "brief").map((e) => str((e.data as Record<string, unknown> | null)?.text));
      const effort = first || yours.some(asksHard) ? "high" : "medium";
      const off = engine.onEvent((ev) => {
        if (ev.type !== "message" || ev.message.threadId !== threadId || ev.message.role !== "notice") return;
        const n = ev.message.content as Notice | null;
        if (n && FAILED.has(n.kind)) error = n.text;
      });
      deps.turn?.(runId, true);
      try {
        // What you attached is shown to it with the event (the engine keeps to its
        // reading budget and references the rest).
        const attachments = events.flatMap((e) => eventFiles(e.kind, e.data)).slice(0, MAX_ATTACHMENTS);
        await engine.send({ threadId, text, source: "event", effort, ...(attachments.length && { attachments }) });
        await engine.settled(threadId);
      } finally {
        off();
        deps.turn?.(runId, false);
      }
      if (error === null) {
        if (events.length) await store.handled(runId, events.map((e) => e.id));
        await store.log(runId, "turn", { events: events.map((e) => e.id), heartbeat, effort, brain: choice.backend, ...(moving && { moved: true }) }).catch(() => {});
        p.failures = 0;
        p.dirty = false;
        // Past the size limit: one more turn for the handoff, then a new thread at
        // the next (AM5.1). The subscription's thread is the CLI's to size.
        const size = engine.contextSize(threadId);
        const limit = store.settings(runId).refreshTokens;
        if (choice.backend === "api" && rotationDue(size, { refreshTokens: limit })) await handoff(runId, threadId, size, limit);
      }
    } catch (e) {
      error = e instanceof Error ? e.message : String(e);
    } finally {
      p.turning = false;
    }
    if (error !== null) return failed(runId, error);
    if (p.again) {
      p.again = false;
      return wake(runId);
    }
  }

  const off = store.subscribe((c) => {
    if (disposed) return;
    if (c.kind === "run") {
      if (c.run.state === "off") drop(c.run.id);
      return;
    }
    if (c.kind === "inbox") {
      const runId = c.event.runId;
      const run = store.run(runId);
      if (!run || run.state === "off" || c.event.dir !== "in") return;
      const p = pumpOf(runId);
      if (IMMEDIATE.has(c.event.kind)) {
        void wake(runId);
        return;
      }
      p.batched += 1;
      if (p.batched >= BATCH_MAX) void wake(runId);
      else
        p.batch ??= later(BATCH_MS, () => {
          p.batch = null;
          void wake(runId);
        });
      return;
    }
    const runId = c.kind === "task" ? c.task.runId : c.kind === "decision" ? c.decision.runId : c.post.runId;
    if (pumps.has(runId)) pumps.get(runId)!.dirty = true;
  });

  // Runs going on from before (a restart): whatever waits in their inbox.
  for (const r of store.runs()) if (r.state !== "off") void wake(r.id);

  return {
    wake,
    thinking: (runId) => pumps.get(runId)?.turning ?? false,
    dispose() {
      disposed = true;
      off();
      for (const id of [...pumps.keys()]) drop(id);
    },
  };
}

/** Autonomous spend per run (AM3.1): each `autonomous` call the proxy meters goes to
 *  the runs thinking when it's made, split evenly when several are. The day's
 *  total, every run's, is the ledger's (`spendToday`). AM7.1 counts the same calls'
 *  tokens on the run's `orchestrator` layer, and each turn on the subscription
 *  brain on its `subscription` layer. */
export function createRunMeter(store: Pick<RunStore, "addSpend"> & Partial<Pick<RunStore, "addUsage" | "settings">>) {
  const thinking = new Set<string>();
  const warn = (what: string) => (e: unknown) => console.warn(`autonomous: a run's ${what} wasn't recorded`, e);
  return {
    turn(runId: string, on: boolean) {
      if (on) thinking.add(runId);
      else if (thinking.delete(runId) && store.addUsage && store.settings?.(runId).brainNow === "subscription")
        void store.addUsage(runId, "subscription", { calls: 1 }).catch(warn("usage"));
    },
    usage(r: Pick<UsageRecord, "purpose" | "costUsd" | "usage">) {
      if (r.purpose !== AUTONOMOUS_PURPOSE || thinking.size === 0) return;
      const n = thinking.size;
      const share = r.costUsd > 0 ? r.costUsd / n : 0;
      for (const id of thinking) {
        if (share > 0) void store.addSpend(id, share).catch(warn("spend"));
        if (store.addUsage) {
          // Split like the spend: each run's share of the call.
          const u = fromProxy(r.usage, share);
          const part = { ...u, input: (u.input ?? 0) / n, output: (u.output ?? 0) / n, cacheRead: (u.cacheRead ?? 0) / n, cacheWrite: (u.cacheWrite ?? 0) / n };
          void store.addUsage(id, "orchestrator", part).catch(warn("usage"));
        }
      }
    },
  };
}
