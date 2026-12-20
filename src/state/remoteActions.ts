// Remote action handler (step 4.3, design §11) — the **single place** that maps an
// action from a remote client onto a local effect. The remote server is pure
// transport: it forwards each action as a `remote-action` event and never touches a
// PTY itself, so the keystroke mapping (approve/deny/interrupt) and the lifecycle
// calls (start/stop/prompt/create) and the answer to a pending prompt (choose) all live here, one definition each. A TUI keystroke
// change is therefore a one-line fix here (the §11 caveat).
//
// Mirrors the other engines: a permanent, idempotent subscription (a stored promise,
// not a boolean, to survive StrictMode's double mount). Main window only — it's wired
// from `App.tsx`, not the torn-off window.

import { answerPermission } from "../ipc/hooks";
import { mediaInfo } from "../ipc/media";
import { openPath } from "../ipc/os";
import { ENTER_KEY, INTERRUPT_KEY, ptyWrite } from "../ipc/pty";
import { onRemoteAction, type RemoteAction } from "../ipc/remote";
import type { Instance, Project } from "../ipc/registry";
import { openFilePathOk, type RemoteChooseAction, type RemoteCreateAction } from "../remote/protocol";
import {
  addInstance,
  deleteInstance,
  getRegistry,
  nextInstanceTitle,
  renumberInstances,
  sessionYouStarted,
} from "./registry";
import { closeDiff, diffIdFor } from "./diffs";
import { markInterrupted } from "./status";
import { getPendingChoice, markChoiceSent, takeHold } from "./pendingChoice";
import { closeConsole, openConsole, resumeConsole, type LaunchOpts } from "./consoles";
import { answerHeadless, interruptHeadless, isHeadless } from "./headless";
import { setActiveProject } from "./activeProject";
import { openProjectFile } from "./editors";
import { showAutoView } from "./autoMode";
import { activatePanel } from "./dock";
import { encodePaste } from "./composer";
import { setQueued } from "./queue";
import { dismissInbox, laterInbox } from "./inbox";
import {
  asksForPassword,
  beginCreate,
  inputHolds,
  promptBoxReady,
  trustDialogOffset,
  updateCreate,
} from "./remoteCreate";
import { attachWorktree, provisionWorktree } from "./worktree";
import { readScreen, release, submitPrompt, submitToTerminal } from "../panels/terminalPool";
import { startNext } from "../panels/nextStep";
import { flash } from "../util/flash";

/** Execute one remote action against its target instance. Exported for direct testing
 *  / reuse; `initRemoteActions` wires it to the event stream. */
export function handleRemoteAction(action: RemoteAction): void {
  if (action.type === "create") {
    void createSession(action);
    return;
  }
  if (action.type === "choose") {
    chooseRemote(action);
    return;
  }
  if (action.type === "resume") {
    resumeRemote(action.instanceId, action.sessionId);
    return;
  }
  if (action.type === "next") {
    // A refusal or a failed compaction or clear shows here; the note, if any, is
    // left in this machine's field for the session.
    const mode = action.mode === "keep" || action.mode === "fresh" ? action.mode : "compact";
    const out = startNext(action.instanceId, mode, action.text ?? "", (why) =>
      flash(`next ▸ from another device: ${why}`),
    );
    if (!out.ok) flash(`next ▸ from another device: ${out.why}`);
    return;
  }
  if (action.type === "inbox") {
    if (action.op === "later") laterInbox(action.instanceId);
    else dismissInbox(action.instanceId);
    return;
  }
  if (action.type === "openFile") {
    openRemoteFile(action.projectId, action.path);
    return;
  }
  if (action.type === "openControlRoom") {
    openControlRoom(action.projectId);
    return;
  }
  if (action.type === "openMedia") {
    // A registered file only: its path is looked up here, never sent (S3).
    void mediaInfo([action.mediaId])
      .then(([info]) => (info && info.state !== "gone" ? openPath(info.path) : undefined))
      .catch(() => {});
    return;
  }
  const { type, instanceId, text } = action;
  switch (type) {
    case "prompt": {
      const body = (text ?? "").trim();
      if (!body) break;
      // Land the prompt in the live console and submit it. If the instance isn't
      // running, start its console so a follow-up prompt has somewhere to go (the
      // PWA, step 4.4, sequences start→prompt; here we don't silently swallow it).
      if (!submitToTerminal(instanceId, body)) startInstance(instanceId);
      break;
    }
    case "approve":
      // Submitting the highlighted choice approves the pending permission prompt.
      // Not a plan: its first option can be "yes, and use auto mode", so a plan is
      // only approved through one of its options read off the screen (`choose`).
      if (getPendingChoice(instanceId)?.kind === "plan") break;
      if (isHeadless(instanceId)) answerChoice(instanceId, { option: 1 });
      else void ptyWrite(instanceId, ENTER_KEY);
      break;
    case "deny":
      // ESC dismisses the permission prompt (the turn continues / is declined).
      if (isHeadless(instanceId)) answerChoice(instanceId, "deny");
      else void ptyWrite(instanceId, INTERRUPT_KEY);
      break;
    case "interrupt":
      interruptSession(instanceId);
      break;
    case "start":
      startInstance(instanceId);
      break;
    case "stop":
      // Close the console panel and kill its PTY (the established teardown — same as
      // the rail's kill path and `resumeConsole`).
      closeConsole(instanceId);
      release(instanceId);
      break;
    case "delete":
      void deleteRemote(instanceId);
      break;
  }
}

/** An instance another machine may resume or remove (fleet plan F9.4): not one of an
 *  SSH project, whose session is a tmux one on its host (killing that wants a
 *  password typed here). */
function fleetActionable(instanceId: string): Instance | null {
  const { instances, projects } = getRegistry();
  const instance = instances.find((i) => i.id === instanceId);
  if (!instance) return null;
  const project = projects.find((p) => p.id === instance.projectId);
  return project?.remoteSshDest ? null : instance;
}

/** Resume one of the instance's conversations, its last when `sessionId` is absent
 *  (a fresh one when it has none): the resume picker's `resumeConsole`, without
 *  bringing it forward here. */
function resumeRemote(instanceId: string, sessionId?: string): void {
  const instance = fleetActionable(instanceId);
  if (instance) resumeConsole(instance, sessionId, { background: true });
}

/** The rail's kill (`KillConfirm`), asked for from another machine (which confirmed
 *  it): stop its console, drop its review panel, delete the row, renumber. */
async function deleteRemote(instanceId: string): Promise<void> {
  const instance = fleetActionable(instanceId);
  if (!instance) return;
  closeConsole(instance.id);
  release(instance.id);
  closeDiff(diffIdFor(instance.id));
  await deleteInstance(instance.id).catch(() => {});
  await renumberInstances(instance.projectId).catch(() => {});
}

/** An answer to a pending prompt: one of its numbered options, or dismissing it. */
export type ChoiceAnswer = { option: number } | "deny";

/** After the digit of a typed option, how long the TUI takes to open its field. */
const TYPED_FIELD_MS = 500;
/** After the pasted text, before its Enter (a paste and its Enter in one chunk can
 *  lose the Enter). */
const TYPED_ENTER_MS = 300;

/**
 * Answer a question with free text: the digit of its "Type something" row opens a
 * text field, the text goes in as a paste, and Enter answers. Verified in a scratch
 * PTY against Claude Code 2.1.304 (single question: digit n+1, then the text).
 */
export function answerChoiceText(instanceId: string, key: number, text: string): void {
  if (isHeadless(instanceId)) {
    answerHeadless(instanceId, { text }, USER_DENIED);
    return;
  }
  if (!Number.isInteger(key) || key < 1 || key > 9) return;
  const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
  void ptyWrite(instanceId, new TextEncoder().encode(String(key)))
    .then(() => wait(TYPED_FIELD_MS))
    .then(() => ptyWrite(instanceId, encodePaste(text)))
    .then(() => wait(TYPED_ENTER_MS))
    .then(() => ptyWrite(instanceId, ENTER_KEY))
    .catch(() => {}); // the PTY is gone: nothing to answer
}

/** What a denial from the card or the phone tells the model; the turn stops too,
 *  as Esc in the menu does. */
const USER_DENIED = "The user denied this.";

/**
 * Answer the prompt an instance is waiting on (the desktop choice card, step T5;
 * the phone's, step R5). The keys, as verified against the TUI in T0: a digit
 * selects that option of a permission prompt, a single question or a plan
 * approval at once, with no Enter; Esc dismisses the prompt and ends the turn.
 *
 * A held permission prompt (T4) has no menu to press keys into while Duck decides:
 * its Allow or a denial goes back as the hook's decision. If the hold is gone by
 * then (it timed out, so the menu is being drawn), the keys go after all.
 */
export function answerChoice(instanceId: string, answer: ChoiceAnswer): void {
  const p = getPendingChoice(instanceId);
  const asData = answer === "deny" || (p?.source === "generic" && answer.option === 1);
  const hold = p && asData ? takeHold(instanceId, p.id) : null;
  if (hold !== null) {
    const decision =
      answer === "deny"
        ? ({ behavior: "deny", message: USER_DENIED, interrupt: true } as const)
        : ({ behavior: "allow" } as const);
    if (answer === "deny") markInterrupted(instanceId);
    void answerPermission(hold, decision)
      .catch(() => false)
      .then((ok) => {
        if (!ok) pressAnswer(instanceId, answer);
      });
    return;
  }
  pressAnswer(instanceId, answer);
}

/** `answerChoice`'s keys; a headless worker's answer goes over the protocol (D4). */
function pressAnswer(instanceId: string, answer: ChoiceAnswer): void {
  if (isHeadless(instanceId)) {
    answerHeadless(instanceId, answer, USER_DENIED);
    return;
  }
  if (answer === "deny") {
    void ptyWrite(instanceId, INTERRUPT_KEY);
    markInterrupted(instanceId); // dismissing fires no hook — update the dot ourselves
    return;
  }
  if (!Number.isInteger(answer.option) || answer.option < 1 || answer.option > 9) return;
  void ptyWrite(instanceId, new TextEncoder().encode(String(answer.option)));
}

/**
 * The phone answering a prompt (step R5). Only the prompt it was shown counts: a
 * tap that arrives after that prompt closed — answered in the terminal, replaced by
 * the next one — or after an answer was already sent, does nothing.
 */
function chooseRemote(action: RemoteChooseAction): void {
  const { instanceId, choiceId, option } = action;
  const pending = getPendingChoice(instanceId);
  if (!pending || pending.id !== choiceId || pending.sent) return;
  if (option === "deny") {
    answerChoice(instanceId, "deny");
    markChoiceSent(instanceId, choiceId, pending.kind === "permission" ? "deny" : "cancel");
    return;
  }
  const picked = pending.terminalOnly ? undefined : pending.options.find((o) => o.key === option);
  if (!picked) return;
  answerChoice(instanceId, { option: picked.key });
  markChoiceSent(instanceId, choiceId, picked.label);
}

/** Stop a session's turn: Esc in its terminal, or a headless worker's interrupt.
 *  Interrupting fires no hook, so the dot is updated here. */
export function interruptSession(instanceId: string): void {
  if (isHeadless(instanceId)) {
    interruptHeadless(instanceId);
    return;
  }
  void ptyWrite(instanceId, INTERRUPT_KEY);
  markInterrupted(instanceId);
}

/** Open the console for an instance resolved from the registry. No-op if the id isn't
 *  a known instance. In the background, as `resumeRemote` does: a console's PTY
 *  spawns when its terminal mounts and the dock mounts only the shown project's, so
 *  a foreground open of another project's session never started (`BackgroundConsoles`
 *  mounts it). It docks as usual when its project is the one shown. */
function startInstance(instanceId: string): void {
  const instance = getRegistry().instances.find((i) => i.id === instanceId);
  if (instance) openConsole(instance, { background: true });
}

/** How often a new console's screen is looked at for the prompt box. */
const READY_POLL_MS = 250;
/** How long to wait for the prompt box before keeping the first prompt queued. */
const READY_WAIT_MS = 60_000;
/** How long the prompt box has to have been on screen before the prompt goes in.
 *  Claude Code draws the box before it takes input: a prompt pasted at once lands in
 *  it but its Enter is dropped, and the prompt sits there unsent. In a scratch PTY
 *  (Claude Code 2.1.304) 250 ms after the box showed still lost the Enter; 500 ms
 *  and more never did. */
const READY_SETTLE_MS = 1000;
/** After the Enter, when to look whether the prompt is still sitting in the box. */
const ENTER_CHECK_MS = 1000;
/** How long, instead, once the screen has asked for an SSH password: typing it on
 *  the phone's mirror takes a while. */
const PASSWORD_WAIT_MS = 5 * 60_000;

/** A new session's first prompt: in, or parked on the card because the prompt box
 *  never showed. */
export type FirstPromptState = "sent" | "queued";

/**
 * Make a session the way the rail's "new instance" does — the instance, an optional
 * worktree, its project shown, its console open and focused — for the phone (R7)
 * and Duck (W2). `onCreated` hears the instance id as soon as it exists.
 *
 * A worktree that can't be provisioned removes the instance again, so no half-made
 * one is left behind. Throws an Error whose message says what failed; `message` on
 * success is something worth knowing (a setup command failed).
 */
export async function startNewSession(
  project: Project,
  opts: {
    title?: string;
    worktree?: boolean;
    /** Open it in this existing worktree of the project (its folder or branch)
     *  instead of the project root or a new worktree; see `attachWorktree`. */
    existingWorktree?: string;
    /** Let it into an existing worktree another running session works in. */
    shareWorktree?: boolean;
    /** With `existingWorktree`: continue the newest conversation Claude Code has
     *  there instead of starting a fresh one (a fresh one when there is none). */
    resume?: boolean;
    /** With `existingWorktree`: continue this conversation of Claude Code's there
     *  (a run's worker brought back after its session was taken off the rail). */
    resumeSession?: string;
    model?: string | null;
    permissionMode?: string | null;
    /** The effort it runs at (`claude --effort`, AM2.1); Claude Code's own when absent. */
    effort?: string | null;
    /** Awaited after the instance exists and before its console opens (so before
     *  its first launch): Duck's drafting session registers itself here (W5). A
     *  throw deletes the instance. */
    beforeLaunch?: (instance: Instance) => Promise<void>;
    /** Start it without showing it (Duck's workers, D1): no project switch, no
     *  focus; `BackgroundConsoles` launches it. */
    background?: boolean;
    /** With `background`: keep it out of the dock too, minimized (a run's workers). */
    minimized?: boolean;
  },
  onCreated?: (instanceId: string) => void,
): Promise<{ instance: Instance; message: string | null }> {
  if (opts.worktree && opts.existingWorktree)
    throw new Error("Choose a new worktree or an existing one, not both.");
  const title = opts.title?.trim() || nextInstanceTitle(getRegistry().instances, project.id);
  let instance: Instance;
  try {
    instance = await addInstance({
      projectId: project.id,
      title,
      model: opts.model ?? null,
      permissionMode: opts.permissionMode ?? null,
      effort: opts.effort ?? null,
    });
  } catch (e) {
    throw new Error(`Could not create the session: ${errorText(e)}`);
  }
  onCreated?.(instance.id);

  let message: string | null = null;
  if (opts.worktree) {
    try {
      const setup = await provisionWorktree(instance, project);
      if (setup.failed) {
        message = `The worktree's setup command failed${
          setup.exitCode !== null ? ` (exit ${setup.exitCode})` : ""
        }.`;
      }
    } catch (e) {
      await deleteInstance(instance.id).catch(() => {});
      throw new Error(`Could not make the worktree: ${errorText(e)}`);
    }
    const id = instance.id;
    instance = getRegistry().instances.find((i) => i.id === id) ?? instance;
  } else if (opts.existingWorktree) {
    try {
      await attachWorktree(instance, project, opts.existingWorktree, { share: opts.shareWorktree });
    } catch (e) {
      await deleteInstance(instance.id).catch(() => {});
      throw new Error(`Could not open the worktree: ${errorText(e)}`);
    }
    const id = instance.id;
    instance = getRegistry().instances.find((i) => i.id === id) ?? instance;
  }
  // Continue the worktree's newest conversation, when it has one.
  const launch = (i: Instance, o?: LaunchOpts) =>
    opts.resumeSession && opts.existingWorktree
      ? resumeConsole(i, opts.resumeSession, o)
      : opts.resume && opts.existingWorktree && i.lastSessionId
        ? resumeConsole(i, undefined, o)
        : openConsole(i, o);

  if (opts.beforeLaunch) {
    try {
      await opts.beforeLaunch(instance);
    } catch (e) {
      await deleteInstance(instance.id).catch(() => {});
      throw new Error(`Could not prepare the session: ${errorText(e)}`);
    }
  }

  if (opts.background) {
    launch(instance, { background: true, minimized: opts.minimized });
    return { instance, message };
  }
  // As the rail does it: show the project, open the console, focus its panel.
  setActiveProject(project.id);
  launch(instance);
  activatePanel(instance.id);
  return { instance, message };
}

/**
 * Start a new session from the phone (step R7): `startNewSession` plus an optional
 * first prompt. The request's record (`state/remoteCreate`) makes a replayed
 * request a no-op and tells the phone how it went.
 */
async function createSession(action: RemoteCreateAction): Promise<void> {
  const { requestId, projectId } = action;
  if (!beginCreate(requestId)) return; // a retry or a replay: already handled

  const project = getRegistry().projects.find((p) => p.id === projectId);
  if (!project) return updateCreate(requestId, { state: "failed", message: "That project no longer exists." });

  let made: { instance: Instance; message: string | null };
  try {
    made = await startNewSession(
      project,
      { title: action.title, worktree: action.worktree, model: action.model },
      (instanceId) => updateCreate(requestId, { instanceId }),
    );
  } catch (e) {
    return updateCreate(requestId, { instanceId: null, state: "failed", message: errorText(e) });
  }
  const { instance, message } = made;
  sessionYouStarted(instance);

  const text = action.text?.trim();
  if (!text) return updateCreate(requestId, { state: "started", message });
  updateCreate(requestId, { state: "starting", message });
  deliverWhenReady(instance.id, text, {
    password: () =>
      updateCreate(requestId, {
        message: "The SSH login is asking for a password — answer it in the console.",
      }),
    done: (state) =>
      updateCreate(
        requestId,
        state === "sent"
          ? { state: "sent", message }
          : {
              state: "queued",
              message: "Claude's prompt box never appeared, so the first prompt is queued — check the console.",
            },
      ),
  });
}

/**
 * Submit `text` once a just-opened console shows its prompt box, and has shown it
 * for `READY_SETTLE_MS`. If the prompt is still in the box a moment after its
 * Enter, the Enter was dropped and is sent once more. If the box never shows (an
 * untrusted folder's dialog, a login that wasn't answered…), the prompt becomes the
 * instance's queued prompt, editable and cancellable on its card, rather than being
 * dropped. `password` hears that the screen asked for an SSH password (the wait is
 * longer then).
 *
 * `trustFolder` answers Claude Code's folder-trust dialog with "Yes, I trust this
 * folder": only for a folder Workbench made itself (Duck's workspace, step D1).
 */
export function deliverWhenReady(
  instanceId: string,
  text: string,
  on: { password?: () => void; done?: (state: FirstPromptState) => void; trustFolder?: boolean } = {},
): void {
  const started = Date.now();
  let password = false;
  let readySince: number | null = null;
  let trustKeys = 0;
  let trustKeyAt = 0;
  const tick = () => {
    const screen = readScreen(instanceId);
    const offset = on.trustFolder && screen ? trustDialogOffset(screen) : null;
    // One key at a time, and a handful at most: the dialog redraws between them.
    if (offset !== null && trustKeys < TRUST_KEYS_MAX && Date.now() - trustKeyAt >= TRUST_KEY_GAP_MS) {
      trustKeys++;
      trustKeyAt = Date.now();
      void ptyWrite(instanceId, offset === 0 ? ENTER_KEY : offset > 0 ? DOWN_KEY : UP_KEY);
    }
    if (screen && promptBoxReady(screen)) {
      readySince ??= Date.now();
      if (Date.now() - readySince >= READY_SETTLE_MS) {
        submitPrompt(instanceId, text);
        setTimeout(() => {
          const now = readScreen(instanceId);
          if (now && inputHolds(now, text)) void ptyWrite(instanceId, ENTER_KEY);
        }, ENTER_CHECK_MS);
        on.done?.("sent");
        return;
      }
    } else {
      readySince = null;
    }
    if (!password && screen && asksForPassword(screen)) {
      password = true;
      on.password?.();
    }
    if (Date.now() - started < (password ? PASSWORD_WAIT_MS : READY_WAIT_MS)) {
      setTimeout(tick, READY_POLL_MS);
      return;
    }
    setQueued(instanceId, text);
    on.done?.("queued");
  };
  tick();
}

const DOWN_KEY = new Uint8Array([0x1b, 0x5b, 0x42]);
const UP_KEY = new Uint8Array([0x1b, 0x5b, 0x41]);
const TRUST_KEYS_MAX = 6;
const TRUST_KEY_GAP_MS = 400;

/** Opens a local project's file in the editor (T2.1), the project made the active one.
 *  The path is checked again here: relative, and never out of the project. */
export function openRemoteFile(projectId: string, path: string): boolean {
  const p = getRegistry().projects.find((x) => x.id === projectId);
  if (!p || p.remoteSshDest || !openFilePathOk(path)) return false;
  const sep = p.rootPath.includes("\\") ? "\\" : "/";
  const abs = `${p.rootPath.replace(/[\\/]+$/, "")}${sep}${path.split("/").join(sep)}`;
  setActiveProject(p.id);
  openProjectFile({ projectId: p.id, rootPath: p.rootPath, label: p.name }, { path: abs, preview: path.endsWith(".md") });
  return true;
}

/** Shows a project's control room (AM7.8), the project made the active one. */
export function openControlRoom(projectId: string): boolean {
  if (!getRegistry().projects.some((x) => x.id === projectId)) return false;
  setActiveProject(projectId);
  showAutoView(projectId, true);
  return true;
}

function errorText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

let subscription: Promise<unknown> | null = null;

/** Start consuming remote actions. Idempotent; never torn down. Swallows a non-Tauri
 *  host so the app still imports/runs without the backend. */
export function initRemoteActions(): void {
  if (subscription) return;
  subscription = onRemoteAction(handleRemoteAction).catch(() => {});
}
