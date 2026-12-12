// A run's worker asks permission (autonomous plan AM2.1; settled decision 5).
// Workers run in Claude Code's auto permission mode, so almost nothing asks; the
// rare prompt that still comes up (a force-push, something potentially harmful) is
// never answered by Workbench. The trust watcher reads it and adds its assessment,
// then it goes to the run as a `permission` decision with no default, and the
// worker waits. Only your answer opens it: "allow once" presses the prompt's Yes;
// anything else refuses it.
//
// The task counts as blocked meanwhile (it holds its slot, not a place under the
// ceiling). A prompt that closes some other way (answered in the terminal, the
// session gone) withdraws its decision.
//
// Two kinds never reach you (AM7.4, from the first run, where a worker's check
// script asked at every edit):
// - one the trust watcher would allow, whose every path stays in the worker's own
//   folder or a scratch folder, and that pushes nothing: Workbench answers Yes and
//   posts it as decided;
// - one you allowed for the rest of its task ("allow for this task"): the same call
//   from that task's worker is answered Yes again.

import type { ChoiceRef, SessionRef, WorkbenchPort } from "../assistant/port";
import type { Decision as TrustDecision } from "../assistant/trust/decide";
import { callLine, pickYes } from "../assistant/trust/session";
import type { Decision } from "../ipc/autonomous";
import { goneAway } from "./offline";
import type { RunStore } from "./store";
import { failed, trace } from "./trace";
import { ACTIVE_STATES, taskPrompt } from "./workers";

/** A session that is one of a run's workers. */
export interface RunWorker {
  runId: string;
  taskId: string;
  /** Its task as written, for the watcher's judge when the session's own first
   *  prompt isn't known. */
  task: string;
}

export const ALLOW_ONCE = "allow once";
export const ALLOW_TASK = "allow for this task";
export const DENY = "deny";

/** Strings in a call's input, however deep. */
function strings(v: unknown, out: string[] = [], depth = 0): string[] {
  if (depth > 4 || out.length > 200) return out;
  if (typeof v === "string") out.push(v);
  else if (Array.isArray(v)) for (const x of v) strings(x, out, depth + 1);
  else if (v && typeof v === "object") for (const x of Object.values(v)) strings(x, out, depth + 1);
  return out;
}

/** A path, compared without case or slash style (`/c/x` is `c:/x`). */
const norm = (p: string) =>
  p
    .replace(/\\/g, "/")
    .replace(/^\/([a-z])\//i, "$1:/")
    .replace(/\/+$/, "")
    .toLowerCase();

/** Absolute paths in a call's text: drive paths, Unix roots, home. */
const ABSOLUTE = /(?:^|[\s"'=(:,])((?:[a-z]:[\\/]|~[\\/]|\/)[^\s"'`;|&<>()]*)/gi;
/** What a contained call may never do. */
const RISKY = /\bgit\s+push\b|--force\b|\bsudo\b|\brunas\b/i;

/** Whether every path a call names is inside one of `roots` (the worker's folder,
 *  the scratch folders), with no `..` to climb out and nothing it may never do. */
export function staysInside(input: Record<string, unknown>, roots: readonly string[]): boolean {
  const inside = roots.filter(Boolean).map(norm);
  if (!inside.length) return false;
  for (const text of strings(input)) {
    if (RISKY.test(text) || /(^|[\\/\s])\.\.([\\/]|$)/.test(text)) return false;
    for (const m of text.matchAll(ABSOLUTE)) {
      const p = norm(m[1]);
      // A lone "/" is an option or a regex, not a path.
      if (p === "" || p === "/") continue;
      if (!inside.some((r) => p === r || p.startsWith(`${r}/`))) return false;
    }
  }
  return true;
}

/** How a worker's prompt can be answered without you. */
export interface SettleOptions {
  /** Answers the prompt; the port's `answerChoice`. */
  answer(instanceId: string, choiceId: string, key: number): void;
  /** Scratch folders a contained call may also use (the system's temp folder). */
  scratch: readonly string[];
}

/** Where a permission decision's prompt is. */
interface Origin {
  instanceId: string;
  choiceId: string;
}

function originOf(d: Decision): Origin | null {
  const o = d.origin as Partial<Origin> | null;
  return o && typeof o.instanceId === "string" && typeof o.choiceId === "string"
    ? { instanceId: o.instanceId, choiceId: o.choiceId }
    : null;
}

/** The run and task `instanceId` works on, if it's an active worker of a run
 *  that isn't off. */
export async function workerOf(store: RunStore, instanceId: string): Promise<RunWorker | null> {
  for (const run of store.runs()) {
    if (run.state === "off") continue;
    const t = (await store.tasks(run.id)).find((x) => x.session === instanceId && ACTIVE_STATES.includes(x.state));
    if (t) return { runId: run.id, taskId: t.id, task: taskPrompt(t) };
  }
  return null;
}

/** Whether `instanceId` was ever one of this machine's runs' workers. */
export async function isOwnWorker(store: RunStore, instanceId: string): Promise<boolean> {
  for (const run of store.runs()) if ((await store.tasks(run.id)).some((t) => t.session === instanceId)) return true;
  return false;
}

/** Put a worker's permission prompt to the run: a decision with no default, the
 *  task blocked, and the orchestrator told. */
export async function routePermission(
  store: RunStore,
  worker: RunWorker,
  session: Pick<SessionRef, "id" | "title"> & Partial<Pick<SessionRef, "workingDir">>,
  choice: Pick<ChoiceRef, "id" | "toolName" | "input"> & Partial<ChoiceRef>,
  assessment: TrustDecision | null,
  settle?: SettleOptions,
): Promise<Decision | null> {
  const what = callLine(choice.toolName, choice.input);
  // Answered without you (AM7.4): allowed for this task, or contained and allowed.
  const why = !settle
    ? null
    : (store.settings(worker.runId).allowed[worker.taskId] ?? []).includes(what)
      ? "you allowed it for this task"
      : assessment?.outcome === "allow" && !assessment.shadow && session.workingDir && staysInside(choice.input, [session.workingDir, ...settle.scratch])
        ? `the trust watcher allows it (${assessment.reason}) and it stays in the worker's folder`
        : null;
  const yes = why && choice.kind ? pickYes(choice as ChoiceRef) : null;
  trace(worker.runId, "permission", {
    taskId: worker.taskId,
    session: session.id,
    tool: choice.toolName,
    call: what,
    assessment: assessment ? { outcome: assessment.outcome, reason: assessment.reason, shadow: assessment.shadow } : null,
    settled: why && yes !== null && settle ? why : null,
    // Why it went to you: nothing allowed it, or it allowed it but no Yes was found.
    ...(why && yes === null && { noYes: true }),
  });
  if (why && yes !== null && settle) {
    settle.answer(session.id, choice.id, yes);
    await store.post({ runId: worker.runId, taskId: worker.taskId, kind: "decided", author: "system", body: `Allowed ${session.title}'s ${what.slice(0, 300)}: ${why}.` });
    return null;
  }
  const d = await store.ask({
    runId: worker.runId,
    taskId: worker.taskId,
    kind: "permission",
    question: `${session.title} asks permission: ${what}`,
    context: assessment
      ? `The trust watcher would ${assessment.outcome} it: ${assessment.reason}. The worker waits for your answer.`
      : "The trust watcher has no rule or judgement for it. The worker waits for your answer.",
    options: [
      { label: ALLOW_ONCE, description: "answer Yes this once; nothing is remembered" },
      { label: ALLOW_TASK, description: "answer Yes, and to the same call from this task's worker until the task is over" },
      { label: DENY, description: "refuse it; the worker carries on without" },
    ],
    defaultOption: null,
    origin: { instanceId: session.id, choiceId: choice.id, tool: choice.toolName, call: what },
  });
  const task = (await store.tasks(worker.runId)).find((t) => t.id === worker.taskId);
  if (task?.state === "running") await store.putTask({ ...task, state: "blocked", why: `asks permission: ${what.slice(0, 200)}` });
  await store.tell(worker.runId, "permission", {
    decisionId: d.id,
    taskId: worker.taskId,
    session: session.id,
    tool: choice.toolName,
    call: what,
    assessment: assessment ? { outcome: assessment.outcome, reason: assessment.reason } : null,
  });
  return d;
}

export type AnswerPort = Pick<WorkbenchPort, "choiceOf" | "answerChoice" | "onChoices">;

/** Carry your answers to the workers' prompts, and withdraw a decision whose
 *  prompt closed some other way. Returns the stop. */
export function startPermissionAnswers(store: RunStore, port: AnswerPort): () => void {
  /** The open permission decisions, by id. */
  const open = new Map<string, { decision: Decision; origin: Origin }>();

  const unblock = async (d: Decision) => {
    if (!d.taskId || goneAway(store, d.runId, d.taskId)) return;
    const t = (await store.tasks(d.runId)).find((x) => x.id === d.taskId);
    if (t?.state === "blocked") await store.putTask({ ...t, state: "running", why: "its permission prompt closed" });
  };

  const apply = async (d: Decision, origin: Origin) => {
    const c = port.choiceOf(origin.instanceId);
    const note = (body: string) => store.post({ runId: d.runId, taskId: d.taskId, kind: "problem", author: "system", body });
    if (!c || c.id !== origin.choiceId || c.sent) {
      await note("The permission prompt had closed before your answer reached it.");
      return unblock(d);
    }
    const said = (d.answer ?? "").trim().toLowerCase();
    const allow = said === ALLOW_ONCE || said === ALLOW_TASK;
    // Remembered for the rest of the task: the same call isn't asked again.
    const call = typeof (d.origin as { call?: unknown } | null)?.call === "string" ? (d.origin as { call: string }).call : null;
    if (said === ALLOW_TASK && d.taskId && call) {
      const allowed = store.settings(d.runId).allowed;
      const mine = allowed[d.taskId] ?? [];
      const taskId = d.taskId;
      if (!mine.includes(call))
        await store.setSettings(d.runId, (now) => {
          const had = now.allowed[taskId] ?? [];
          return { allowed: { ...now.allowed, [taskId]: had.includes(call) ? had : [...had, call] } };
        });
    }
    try {
      if (allow) {
        const yes = pickYes(c);
        if (yes === null) {
          await note("The prompt's options weren't the known Yes / No: answer it in the worker's terminal.");
          return;
        }
        port.answerChoice(origin.instanceId, c.id, yes);
      } else port.answerChoice(origin.instanceId, c.id, "deny");
    } catch (e) {
      await note(`Your answer couldn't be given: ${e instanceof Error ? e.message : String(e)}`);
      return;
    }
    await unblock(d);
  };

  const track = (d: Decision) => {
    const origin = d.kind === "permission" ? originOf(d) : null;
    if (!origin) return;
    if (d.state === "open") {
      open.set(d.id, { decision: d, origin });
      return;
    }
    const was = open.delete(d.id);
    if (d.state === "answered" && was) void apply(d, origin).catch(failed(d.runId, "a permission answer wasn't carried", { decisionId: d.id }));
  };

  /** Withdraw the decisions whose prompt is gone. */
  const sweep = () => {
    for (const [id, { decision, origin }] of open) {
      // Its machine went away with the prompt: it's still open there (AM6.5).
      if (goneAway(store, decision.runId, decision.taskId)) continue;
      const c = port.choiceOf(origin.instanceId);
      if (c && c.id === origin.choiceId && !c.sent) continue;
      open.delete(id);
      void store
        .settle(id, "withdrawn")
        .then(() => store.post({ runId: decision.runId, taskId: decision.taskId, kind: "news", author: "system", body: "The permission prompt was answered elsewhere." }))
        .then(() => unblock(decision))
        .catch(() => {}); // answered meanwhile: `track` carries it
    }
  };

  const off = store.subscribe((c) => {
    if (c.kind === "decision") track(c.decision);
  });
  const offChoices = port.onChoices(sweep);
  // Those open from before (a restart): their prompts went with their sessions.
  void (async () => {
    for (const run of store.runs()) {
      if (run.state === "off") continue;
      for (const d of await store.decisions(run.id, true)) if (!open.has(d.id)) track(d);
    }
    sweep();
  })().catch(failed(null, "open permission decisions weren't read"));
  return () => {
    off();
    offChoices();
    open.clear();
  };
}

/** A worker on another machine (AM6.5): its permission prompts come over the
 *  fleet's link, and go to its run as at home, a decision with no default. That
 *  machine's trust watcher leaves them alone (it knows the session as a worker it
 *  started for a run elsewhere). Your answer goes back the same way
 *  (`startPermissionAnswers` on the fleet's port). Returns the stop.
 *
 *  `here`: whether a session is on this machine, where the trust watcher puts its
 *  prompts to the run. Every other worker's are this one's to put, a home
 *  worker's included when the run's home is another machine (AM6.7). Without it,
 *  a worker with a machine is taken to be elsewhere. */
export function startRemotePrompts(
  store: RunStore,
  port: Pick<WorkbenchPort, "choiceOf" | "onChoices" | "listSessions">,
  here?: (sessionId: string) => boolean,
): () => void {
  /** The prompts put to a run already, by prompt id. */
  const routed = new Set<string>();
  let stopped = false;
  let looking: Promise<void> = Promise.resolve();

  async function look() {
    for (const run of store.runs()) {
      if (stopped || run.state === "off") continue;
      for (const t of await store.tasks(run.id)) {
        if (!t.session || !ACTIVE_STATES.includes(t.state) || (here ? here(t.session) : !t.machine)) continue;
        const c = port.choiceOf(t.session);
        if (!c || c.kind !== "permission" || c.sent || routed.has(c.id)) continue;
        routed.add(c.id);
        const title = port.listSessions().find((s) => s.id === t.session)?.title ?? t.title;
        await routePermission(store, { runId: run.id, taskId: t.id, task: taskPrompt(t) }, { id: t.session, title }, c, null);
      }
    }
  }
  const again = () => {
    looking = looking.then(look).catch(failed(null, "a worker's prompt on another machine didn't reach its run"));
  };
  // Those put already (a restart): not again.
  void (async () => {
    for (const run of store.runs()) {
      if (run.state === "off") continue;
      for (const d of await store.decisions(run.id, true)) {
        const o = d.kind === "permission" ? originOf(d) : null;
        if (o) routed.add(o.choiceId);
      }
    }
  })()
    .catch(() => {})
    .then(again);
  const off = port.onChoices(again);
  return () => {
    stopped = true;
    off();
  };
}
