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
// Started from the composer, the palette, a key, or another machine (`next` remote
// action). Panel layer: it types into terminals.

import { useSyncExternalStore } from "react";

import { compactAndWait, type Compaction } from "./compaction";
import { sendOrQueue, starting } from "./promptDelivery";
import { getPref, setPref } from "../ipc/prefs";
import { readTranscriptBack } from "../ipc/transcript";
import { readAutopilotSources } from "../assistant/autopilotSources";
import { readLastResponse } from "../transcript/feed";
import { autopilotRunning } from "../state/autopilotBadges";
import { getDraft, setDraft } from "../state/composer";
import { isHeadless } from "../state/headless";
import { isRunWorker } from "../state/notifications";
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

/** A next ▸ in flight: the prompt it will send once the compaction is over. */
export interface NextRun {
  mode: NextMode;
  prompt: string;
}

let runs: ReadonlyMap<string, NextRun> = new Map();
const compactions = new Map<string, Compaction>();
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

/** At most this long is spent finding the focus; past it, a plain `/compact`. */
const FOCUS_MS = 3_000;

async function readFocus(id: string): Promise<string | null> {
  const readBack = (before?: number) => readTranscriptBack(id, before);
  const found = Promise.all([readAutopilotSources(readBack), readLastResponse(readBack)]).then(([sources, reply]) =>
    compactFocus(sources.planFiles[0] ?? null, (reply && stepNamed(reply)) ?? sources.userAsks.map(stepNamed).find(Boolean) ?? null),
  );
  const late = new Promise<null>((resolve) => setTimeout(() => resolve(null), FOCUS_MS));
  return Promise.race([found.catch(() => null), late]);
}

// --- offering and running it ---------------------------------------------------

/** Why next ▸ can't run on this session now, or null when it can. */
export function nextBlocked(id: string, mode: NextMode = "compact"): string | null {
  if (mode === "fresh") return "fresh context comes with step N2";
  if (runs.has(id)) return "already compacting for the next step";
  if (autopilotRunning(id)) return "autopilot is driving this session";
  if (isRunWorker(id)) return "an autonomous run is driving this session";
  if (isHeadless(id)) return "a headless worker has no terminal to compact in — take it over first";
  if (starting(id)) return "claude hasn't started — answer its dialog in the terminal first";
  const live = getLiveStatuses().get(id);
  if (!live) return "the session isn't running";
  if (!atRest(live)) return live.phase === "needs_you" ? "answer what claude is waiting on first" : "wait for the turn to finish";
  if (mode === "compact") {
    const { instances, projects } = getRegistry();
    const inst = instances.find((i) => i.id === id);
    if (inst && projects.find((p) => p.id === inst.projectId)?.remoteSshDest)
      return "an SSH session's compaction can't be followed (no hooks) — use next, keep the context";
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
 * until the compaction is over. A failed or interrupted compaction puts the prompt
 * in the field and reports it through `onFail`.
 */
export function startNext(id: string, mode: NextMode, note: string, onFail: (why: string) => void = () => {}): NextOutcome {
  const blocked = nextBlocked(id, mode);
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
    compactions.delete(id);
    setRun(id, null);
    putBack(id, prompt);
    onFail(why);
  };
  void readFocus(id).then((focus) => {
    if (runs.get(id)?.prompt !== prompt) return; // cancelled meanwhile
    // The focus took a moment: the session may have moved on.
    if (!atRest(getLiveStatuses().get(id))) {
      fail("the session started a turn before the compaction — the prompt is back in the field");
      return;
    }
    const c = compactAndWait(id, focus, title);
    compactions.set(id, c);
    c.done.then(
      () => {
        if (runs.get(id)?.prompt !== prompt) return;
        compactions.delete(id);
        setRun(id, null);
        sendOrQueue(id, prompt);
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
 *  compaction itself carries on (Esc in the terminal stops it). */
export function cancelNext(id: string): void {
  const run = runs.get(id);
  if (!run) return;
  compactions.get(id)?.abandon();
  compactions.delete(id);
  setRun(id, null);
  putBack(id, run.prompt);
}
