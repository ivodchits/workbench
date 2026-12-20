// Next ▸ (efficiency plan N1): "good, compact, carry on" in one action. The session
// gets your usual phrase ("proceed to the next step") plus an optional note, after
// a `/compact` that names the plan and the finished step when they're known.
//
// The prompt is held here, not in the prompt queue: the queue sends to a session
// that looks at rest, and a session looks at rest between `/compact` being typed and
// `PreCompact` arriving. It goes in only once the compaction has started and ended
// (`compaction.ts`, the same wait autopilot uses), through `sendOrQueue`, so a
// question that opened meanwhile holds it instead of being answered by it.
//
// "Fresh context, then next" (N2) sends `/clear` instead and waits for the session
// to rotate (`clearing.ts`); the prompt after it stands alone (`freshPrompt`): the
// plan the session read, the step to work on, the note, and git status first.
//
// Started from the composer, the palette, a key, or another machine (`next` remote
// action). Panel layer: it types into terminals.

import { useSyncExternalStore } from "react";

import { clearAndWait } from "./clearing";
import { compactAndWait } from "./compaction";
import { sendOrQueue, starting } from "./promptDelivery";
import { readFile } from "../ipc/fs";
import { getPref, setPref } from "../ipc/prefs";
import { readTranscriptBack } from "../ipc/transcript";
import { readAutopilotSources } from "../assistant/autopilotSources";
import { freshPrompt, nextOpenStep, planPathFor } from "../assistant/freshStart";
import { readLastResponse } from "../transcript/feed";
import { autopilotRunning } from "../state/autopilotBadges";
import { getDraft, setDraft } from "../state/composer";
import { isHeadless } from "../state/headless";
import { backgroundPending, isRunWorker } from "../state/notifications";
import { atRest } from "../state/queue";
import { getRegistry } from "../state/registry";
import { getLiveStatuses } from "../state/status";
import { flash } from "../util/flash";

/** compact, then next (the default); fresh context, then next (N2); next, keep the
 *  context. */
export type NextMode = "compact" | "fresh" | "keep";

export const NEXT_MODES: readonly { mode: NextMode; label: string }[] = [
  { mode: "compact", label: "compact, then next" },
  { mode: "fresh", label: "fresh context, then next" },
  { mode: "keep", label: "next, keep the context" },
];

export const DEFAULT_PHRASE = "proceed to the next step";

/** A next ▸ in flight: the prompt it will send once the compaction or clear is over. */
export interface NextRun {
  mode: NextMode;
  prompt: string;
}

let runs: ReadonlyMap<string, NextRun> = new Map();
/** The compaction or clear each run waits on. */
const waits = new Map<string, { abandon(): void }>();
const listeners = new Set<() => void>();

function setRun(id: string, run: NextRun | null): void {
  const next = new Map(runs);
  if (run) next.set(id, run);
  else if (!next.delete(id)) return;
  runs = next;
  for (const l of listeners) l();
}

function subscribe(cb: () => void): () => void {
  listeners.add(cb);
  return () => void listeners.delete(cb);
}

export function getNextRun(id: string): NextRun | null {
  return runs.get(id) ?? null;
}

export function useNextRun(id: string): NextRun | null {
  return useSyncExternalStore(subscribe, () => runs.get(id) ?? null);
}

// --- the phrase ----------------------------------------------------------------

let phrase = DEFAULT_PHRASE;
let hydrated: Promise<void> | null = null;

/** Read the saved phrase once; until then (and without the store) the default. */
export function loadPhrase(): Promise<void> {
  hydrated ??= getPref("nextPrompt", DEFAULT_PHRASE)
    .then((p) => void (phrase = p.trim() || DEFAULT_PHRASE))
    .catch(() => {});
  return hydrated;
}

export function nextPhrase(): string {
  return phrase;
}

export function setNextPhrase(text: string): void {
  phrase = text.replace(/\s+/g, " ").trim() || DEFAULT_PHRASE;
  void setPref("nextPrompt", phrase).catch(() => {});
}

/** The prompt next ▸ sends: the phrase, and the note under it. */
export function nextPromptText(note: string, said: string = phrase): string {
  const n = note.trim();
  return n ? `${said}\n\n${n}` : said;
}

// --- the compaction's focus ----------------------------------------------------

/** The last step id a text names ("step N1", "Step AM3.2"), or null. */
export function stepNamed(text: string): string | null {
  const all = [...text.matchAll(/\b[Ss]tep\s+([A-Z]{1,3}\d+(?:\.\d+)*[a-z]?)\b/g)];
  return all.length ? all[all.length - 1][1] : null;
}

/** The `/compact` focus: the plan the session works from and the step it just
 *  finished, when either is known; null with neither. */
export function compactFocus(plan: string | null, step: string | null): string | null {
  if (!plan && !step) return null;
  if (!plan) return `Step ${step} is finished; the next prompt starts the step after it.`;
  if (!step) return `Keep the plan's path (${plan}); the next prompt starts its next step.`;
  return `Keep the plan's path (${plan}) and that step ${step} is finished; the next prompt starts the step after it.`;
}

/** At most this long is spent finding the plan and step; past it, they're unknown. */
const FOCUS_MS = 3_000;

/** Where the session is: the plan it read last and the step it just finished. */
interface Where {
  plan: string | null;
  finished: string | null;
}

const NOWHERE: Where = { plan: null, finished: null };

function within<T>(work: Promise<T>, fallback: T): Promise<T> {
  const late = new Promise<T>((resolve) => setTimeout(() => resolve(fallback), FOCUS_MS));
  return Promise.race([work.catch(() => fallback), late]);
}

function readWhere(id: string): Promise<Where> {
  const readBack = (before?: number) => readTranscriptBack(id, before);
  return within(
    Promise.all([readAutopilotSources(readBack), readLastResponse(readBack)]).then(([sources, reply]) => ({
      plan: sources.planFiles[0] ?? null,
      finished: (reply && stepNamed(reply)) ?? sources.userAsks.map(stepNamed).find(Boolean) ?? null,
    })),
    NOWHERE,
  );
}

/** The plans found per session, for the menu to say what fresh context will name. */
const plansFound = new Map<string, string | null>();

/** The plan this session read, looked up for the ▾ menu (a fresh start needs a plan
 *  or a note); null when none. */
export async function findPlan(id: string): Promise<string | null> {
  const { plan } = await readWhere(id);
  plansFound.set(id, plan);
  return plan;
}

/** The prompt after `/clear`: the plan's path made absolute, the step after the
 *  finished one from the plan's progress list, and what to say. */
async function freshText(id: string, where: Where, said: string): Promise<string> {
  const dir = getRegistry().instances.find((i) => i.id === id)?.workingDir;
  const plan = where.plan && dir ? planPathFor(where.plan, dir) : where.plan;
  const text = plan ? await within(readFile(plan), "") : "";
  return freshPrompt({ plan, finished: where.finished, next: nextOpenStep(text, where.finished), said });
}

// --- offering and running it ---------------------------------------------------

/** Why fresh context needs a note: no plan was found in what the session read. */
export const NO_PLAN = "no plan found in what this session read — type what to do next in the field";

/** Why next ▸ can't run on this session now, or null when it can. With `note`
 *  (the field's text), a fresh start without a plan or a note is refused too. */
export function nextBlocked(id: string, mode: NextMode = "compact", note?: string): string | null {
  if (runs.has(id)) return runs.get(id)?.mode === "fresh" ? "already clearing for the next step" : "already compacting for the next step";
  if (autopilotRunning(id)) return "autopilot is driving this session";
  if (isRunWorker(id)) return "an autonomous run is driving this session";
  if (isHeadless(id)) return "a headless worker has no terminal to compact in — take it over first";
  if (starting(id)) return "claude hasn't started — answer its dialog in the terminal first";
  const live = getLiveStatuses().get(id);
  if (!live) return "the session isn't running";
  if (!atRest(live)) return live.phase === "needs_you" ? "answer what claude is waiting on first" : "wait for the turn to finish";
  if (mode !== "keep") {
    const { instances, projects } = getRegistry();
    const inst = instances.find((i) => i.id === id);
    if (inst && projects.find((p) => p.id === inst.projectId)?.remoteSshDest)
      return `an SSH session's ${mode === "fresh" ? "/clear" : "compaction"} can't be followed (no hooks) — use next, keep the context`;
  }
  if (mode === "fresh") {
    if (live.subagents > 0 || backgroundPending(id) > 0) return "background work is still running — a fresh context would lose track of it";
    if (note !== undefined && !note.trim() && plansFound.get(id) === null) return NO_PLAN;
  }
  return null;
}

/** The prompt goes back in the field, ahead of anything typed since. */
function putBack(id: string, prompt: string): void {
  const typed = getDraft(id);
  setDraft(id, typed.trim() ? `${prompt}\n${typed}` : prompt);
}

export type NextOutcome = { ok: true } | { ok: false; why: string };

/**
 * Start next ▸ on a resting session. `keep` sends the prompt now; `compact` holds it
 * until the compaction is over, `fresh` until the `/clear` is. A failure puts the
 * prompt in the field and reports it through `onFail`.
 */
export function startNext(id: string, mode: NextMode, note: string, onFail: (why: string) => void = () => {}): NextOutcome {
  const blocked = nextBlocked(id, mode, note);
  if (blocked) return { ok: false, why: blocked };
  const prompt = nextPromptText(note);
  if (mode === "keep") {
    sendOrQueue(id, prompt);
    return { ok: true };
  }
  setRun(id, { mode, prompt });
  const title = getRegistry().instances.find((i) => i.id === id)?.title ?? id;
  const fail = (why: string) => {
    if (runs.get(id)?.prompt !== prompt) return;
    waits.delete(id);
    setRun(id, null);
    putBack(id, prompt);
    onFail(why);
  };
  const what = mode === "fresh" ? "the /clear" : "the compaction";
  void readWhere(id).then(async (where) => {
    if (runs.get(id)?.prompt !== prompt) return; // cancelled meanwhile
    if (mode === "fresh" && !where.plan && !note.trim()) {
      plansFound.set(id, null);
      fail(`${NO_PLAN} — the prompt is back in the field`);
      return;
    }
    // A fresh prompt is written before the clear: the plan is read from the
    // transcript, which the clear leaves behind.
    const send = mode === "fresh" ? await freshText(id, where, prompt) : prompt;
    if (runs.get(id)?.prompt !== prompt) return;
    // Finding the plan took a moment: the session may have moved on.
    if (!atRest(getLiveStatuses().get(id))) {
      fail(`the session started a turn before ${what} — the prompt is back in the field`);
      return;
    }
    const w = mode === "fresh" ? clearAndWait(id, title) : compactAndWait(id, compactFocus(where.plan, where.finished), title);
    waits.set(id, w);
    w.done.then(
      () => {
        if (runs.get(id)?.prompt !== prompt) return;
        waits.delete(id);
        setRun(id, null);
        sendOrQueue(id, send);
      },
      (err: unknown) => fail(`${err instanceof Error ? err.message : String(err)} — the prompt is back in the field`),
    );
  });
  return { ok: true };
}

/** Next ▸ with the composer's field as the note: the field empties when it starts,
 *  and a refusal or failure is flashed. The button, the palette and the key. */
export function runNextFromField(id: string, mode: NextMode = "compact"): boolean {
  const out = startNext(id, mode, getDraft(id), (why) => flash(`next ▸: ${why}`));
  if (!out.ok) {
    flash(`next ▸: ${out.why}`);
    return false;
  }
  setDraft(id, "");
  return true;
}

/** Drop a next ▸ in flight: the prompt goes back in the field and isn't sent. The
 *  compaction or clear itself carries on (Esc in the terminal stops a compaction). */
export function cancelNext(id: string): void {
  const run = runs.get(id);
  if (!run) return;
  waits.get(id)?.abandon();
  waits.delete(id);
  setRun(id, null);
  putBack(id, run.prompt);
}
