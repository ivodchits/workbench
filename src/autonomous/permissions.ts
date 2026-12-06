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

import type { ChoiceRef, SessionRef, WorkbenchPort } from "../assistant/port";
import type { Decision as TrustDecision } from "../assistant/trust/decide";
import { callLine, pickYes } from "../assistant/trust/session";
import type { Decision } from "../ipc/autonomous";
import { goneAway } from "./offline";
import type { RunStore } from "./store";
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
export const DENY = "deny";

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
  session: Pick<SessionRef, "id" | "title">,
  choice: Pick<ChoiceRef, "id" | "toolName" | "input">,
  assessment: TrustDecision | null,
): Promise<Decision> {
  const what = callLine(choice.toolName, choice.input);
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
      { label: DENY, description: "refuse it; the worker carries on without" },
    ],
    defaultOption: null,
    origin: { instanceId: session.id, choiceId: choice.id, tool: choice.toolName },
  });
  const task = (await store.tasks(worker.runId)).find((t) => t.id === worker.taskId);
  if (task?.state === "running") await store.putTask({ ...task, state: "blocked" });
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
    if (t?.state === "blocked") await store.putTask({ ...t, state: "running" });
  };

  const apply = async (d: Decision, origin: Origin) => {
    const c = port.choiceOf(origin.instanceId);
    const note = (body: string) => store.post({ runId: d.runId, taskId: d.taskId, kind: "problem", author: "system", body });
    if (!c || c.id !== origin.choiceId || c.sent) {
      await note("The permission prompt had closed before your answer reached it.");
      return unblock(d);
    }
    const allow = (d.answer ?? "").trim().toLowerCase() === ALLOW_ONCE;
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
    if (d.state === "answered" && was) void apply(d, origin).catch((e: unknown) => console.warn("autonomous: an answer wasn't carried", e));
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
  })().catch((e: unknown) => console.warn("autonomous: open permission decisions weren't read", e));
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
    looking = looking.then(look).catch((e: unknown) => console.warn("autonomous: a worker's prompt on another machine didn't reach its run", e));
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
