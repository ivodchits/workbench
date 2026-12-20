// Keyboard layer (step 1.10, made remappable in 3.10) — the single binding
// registry for the whole app.
//
// Design constraint that shapes everything (design §5.y, §1 keyboard-first): the
// terminal owns the keyboard. Whenever a Console (xterm) or Editor (CodeMirror)
// is focused — most of the time — plain keys and most `Ctrl+key` combos are live
// editing keys that must reach the PTY/buffer (`Ctrl+W` = delete-word, `Ctrl+\` =
// SIGQUIT, `Ctrl+C` = interrupt, …). So the keymap is split into two scopes:
//
//   • global — modifier chords in the terminal-emulator command space (`Ctrl+Shift`,
//     plus `Ctrl+Tab` and `Alt+<digit>`), which shells and the `claude` TUI never
//     claim. Matched on a document **capture-phase** listener (`useGlobalKeys`) that
//     `preventDefault`s + `stopPropagation`s the bound combos so xterm never sees
//     them; unbound keys pass straight through.
//   • rail — single, unmodified keys (TUI-style: j/k, Enter, n, e, x, …) that act
//     **only** while focus is inside the Instance Manager rail, which is a list, not
//     a text field. Matched locally by the rail's own handlers, so a bare `x` can
//     never kill an instance while you're typing in a shell.
//
// **Remapping (3.10).** The defaults below are the source of truth for *which key
// does what*; the user can override any binding's chord via the keymap editor. An
// override map (binding id → chord) persists to prefs and is layered over the
// defaults to produce the **active** bindings, which everything reads through
// `getBindings()` / `matchCommand()`. A binding may be **unbound** (empty chord) —
// runnable from the command palette, awaiting a key the user assigns. Global-scope
// chords are constrained to the "command space" the terminal won't claim (see
// `isSafeGlobalChord`) so a remap can't swallow a control key mid-session.

import { useSyncExternalStore } from "react";
import { getPref, setPref } from "../ipc/prefs";

export type Scope = "global" | "rail";

export type CommandId =
  // global
  | "cyclePanelNext"
  | "cyclePanelPrev"
  | "focusPanel" // carries a 1-based panel number in `arg`
  | "focusRail"
  | "splitPanel"
  | "closePanel"
  | "newInstance"
  | "newInstanceRemote"
  | "newEditor"
  | "newShell"
  | "resumeLastSession"
  | "killInstance"
  | "showDiff"
  | "openGit"
  | "openNotes"
  | "jumpNeedsYou"
  | "jumpPrevNeedsYou"
  | "savePreset"
  | "applyPreset" // carries a 1-based preset number in `arg`
  | "openTemplates"
  | "openQueue"
  | "openCommandPalette"
  | "openKeymapEditor"
  | "speakSelection"
  | "toggleTranscriptView"
  | "copyLastResponse"
  | "nextStep"
  | "toggleAssistant"
  | "toggleTrust"
  | "toggleSpeak"
  | "toggleConversation"
  | "pluginsReload"
  | "pluginsEdit"
  | "openOffice"
  | "openDayLog"
  | "toggleAutonomous"
  | "toggleInbox"
  // git panel (G5) — handled by the most recently activated Git panel
  | "gitRefresh"
  | "gitFetch"
  | "gitPull"
  | "gitPush"
  | "gitStageAll"
  | "gitUnstageAll"
  | "gitCommitFocus"
  | "gitFilterFiles"
  | "gitToggleTree"
  | "gitCleanup"
  // review panel (V2) — handled by the most recently activated review panel
  | "diffNextChange"
  | "diffPrevChange"
  | "diffNextFile"
  | "diffPrevFile"
  | "diffToggleViewed"
  // review comments and references (V3)
  | "diffAddComment"
  | "diffSendComments"
  | "addToPrompt"
  // rail
  | "railPrev"
  | "railNext"
  | "railCollapse"
  | "railExpand"
  | "railOpen"
  | "railNew"
  | "railEditNote"
  | "railRename"
  | "railKill"
  | "railWorktree"
  | "railDiff"
  | "railOpenDir"
  | "railInterrupt"
  | "railQueue"
  | "railAddProject"
  | "railReturn";

export interface Binding {
  /** Stable identity for remap overrides (computed from command + arg + ordinal,
   *  so alternate chords for one command stay distinct). */
  id: string;
  /** Active chord (see `eventToChord`), e.g. `Ctrl+Shift+W`, `Alt+1`, `J`. Empty
   *  string = unbound (runnable from the palette, never matched by a key event). */
  chord: string;
  /** The shipped default chord, so the editor can offer "reset to default". */
  defaultChord: string;
  command: CommandId;
  /** Fixed argument for parameterized commands (only `focusPanel`/`applyPreset`). */
  arg?: number;
  scope: Scope;
  /** Human label for the command palette / remap UI. */
  title: string;
}

/** A resolved command for one key event. */
export interface Match {
  command: CommandId;
  arg?: number;
}

// On macOS the "Ctrl/Cmd" bindings ride Cmd (the platform's command modifier); on
// Windows/Linux they ride Ctrl. We normalize the primary modifier to the `Ctrl`
// token so the keymap below is written once. (Windows is the primary target.)
const isMac = typeof navigator !== "undefined" && /mac/i.test(navigator.platform);

type RawBinding = Omit<Binding, "id" | "defaultChord">;

/**
 * The shipped keymap. Two scopes share one table so the palette/remap UI can
 * render every binding from a single list. `focusPanel`/`applyPreset` expand to
 * the digit row. Commands with `chord: ""` are unbound by default — runnable from
 * the palette, and the obvious targets when assigning a custom key.
 */
const RAW_BINDINGS: RawBinding[] = [
  // --- global: panel navigation ---------------------------------------------
  { chord: "Ctrl+Tab", command: "cyclePanelNext", scope: "global", title: "Cycle to next panel" },
  { chord: "Ctrl+Shift+Tab", command: "cyclePanelPrev", scope: "global", title: "Cycle to previous panel" },
  ...Array.from({ length: 9 }, (_, i): RawBinding => ({
    chord: `Alt+${i + 1}`,
    command: "focusPanel",
    arg: i + 1,
    scope: "global",
    title: `Focus panel ${i + 1}`,
  })),
  { chord: "Alt+0", command: "focusRail", scope: "global", title: "Focus the instance rail" },
  // --- global: layout -------------------------------------------------------
  { chord: "Ctrl+Shift+\\", command: "splitPanel", scope: "global", title: "Split panel into its own column" },
  { chord: "Ctrl+Shift+W", command: "closePanel", scope: "global", title: "Close the focused panel" },
  // --- global: instance control --------------------------------------------
  { chord: "Ctrl+Shift+N", command: "newInstance", scope: "global", title: "New instance in the active project" },
  { chord: "Ctrl+Alt+Shift+N", command: "newInstanceRemote", scope: "global", title: "New instance of the active project on the other machine" },
  { chord: "Ctrl+Shift+E", command: "newEditor", scope: "global", title: "Open the editor for the active project" },
  { chord: "Ctrl+Shift+T", command: "newShell", scope: "global", title: "New shell in the active project" },
  // Open the resume-session picker for the active project (step 4.x): choose a
  // target instance and one of its Claude sessions to `claude --resume`. NOTE:
  // WebView2 consumes the Ctrl+Shift+R reload accelerator before DOM dispatch, so
  // this binding is *not* driven by a DOM keydown — `accel.rs` suppresses the reload
  // and emits a `resume-last-session` event that `useGlobalKeys` routes to this
  // command. The entry stays here as the source of truth for the palette / remap UI.
  { chord: "Ctrl+Shift+R", command: "resumeLastSession", scope: "global", title: "Resume a Claude session…" },
  { chord: "Ctrl+Shift+K", command: "killInstance", scope: "global", title: "Kill the focused instance (selected project only, or the focused fleet session)" },
  { chord: "Ctrl+Shift+D", command: "showDiff", scope: "global", title: "Review changes (diff) for the focused instance" },
  { chord: "Ctrl+Shift+G", command: "openGit", scope: "global", title: "Open the Git panel for the active project" },
  // J for "jot": no meaning to the terminal, the TUI or CodeMirror.
  { chord: "Ctrl+Shift+J", command: "openNotes", scope: "global", title: "Open the notes for the active project" },
  { chord: "Ctrl+Shift+P", command: "openTemplates", scope: "global", title: "Open the prompt template library" },
  { chord: "Ctrl+Shift+Q", command: "openQueue", scope: "global", title: "Queue a prompt for an instance" },
  // Command palette (3.10) — IntelliJ-style "find action". `Ctrl+Shift+A` because the
  // prime `Ctrl+Shift+P` slot is already the template library.
  { chord: "Ctrl+Shift+A", command: "openCommandPalette", scope: "global", title: "Open the command palette" },
  // The keymap editor ships unbound — reachable from the palette / appearance menu,
  // and a natural thing to put a custom key on.
  { chord: "", command: "openKeymapEditor", scope: "global", title: "Edit keyboard shortcuts" },
  // Read the focused terminal's selection aloud (or stop an in-progress read) via
  // the WebView2 speech synth. `L` = "read aLoud" — free (S/R are Save-All/resume)
  // and, as a Ctrl+Shift chord, a safe global binding that reaches past the terminal.
  { chord: "Ctrl+Shift+L", command: "speakSelection", scope: "global", title: "Speak: read the selection aloud (or stop)" },
  // Transcript view (T3): flip the focused console between its terminal and its
  // transcript, and copy Claude's last answer as markdown ("yank") — the latter
  // works in either view, since it reads the session's transcript.
  { chord: "Ctrl+Shift+H", command: "toggleTranscriptView", scope: "global", title: "Console: switch between terminal and transcript" },
  { chord: "Ctrl+Shift+Y", command: "copyLastResponse", scope: "global", title: "Console: copy the last response" },
  { chord: "Ctrl+Alt+N", command: "nextStep", scope: "global", title: "Console: compact, then start the next step (the field is its note)" },
  // Duck's drawer (step A3). Not the planned Ctrl+Space: that is a terminal control
  // code (NUL, readline's set-mark) and PowerShell's MenuComplete, so it fails the
  // global-safety rule below. Ctrl+Shift+Space is free in the shell, the TUI and
  // CodeMirror.
  { chord: "Ctrl+Shift+Space", command: "toggleAssistant", scope: "global", title: "Duck: open or close the drawer" },
  // Duck's kill switch (step T1): one more modifier on the drawer's chord, so it is
  // easy to find and hard to hit by accident.
  { chord: "Ctrl+Alt+Shift+Space", command: "toggleTrust", scope: "global", title: "Duck: pause or resume trust" },
  // Duck's Speak switch (step V5): unbound; the speaker by the Duck button does it.
  { chord: "", command: "toggleSpeak", scope: "global", title: "Duck: Speak on or off" },
  { chord: "", command: "toggleConversation", scope: "global", title: "Duck: conversation mode on or off" },
  // The project toolbar (step K1). Unbound: the file reloads itself when saved, so
  // these are for the rare missed change and for opening the file.
  { chord: "", command: "pluginsReload", scope: "global", title: "Plugins: reload" },
  { chord: "", command: "pluginsEdit", scope: "global", title: "Plugins: edit" },
  // The office (office plan O0.2): opens in the browser. Unbound, like the plugins'.
  { chord: "", command: "openOffice", scope: "global", title: "Open the office" },
  // The daily log's window (J2). `U` for "update": Ctrl+Shift+J is the notes'.
  { chord: "Ctrl+Shift+U", command: "openDayLog", scope: "global", title: "Open the daily log" },
  // The inbox column (efficiency plan I2): open it and take the keyboard, or fold it
  // when it has the keyboard already. Alt+Shift like autonomous mode's below:
  // Ctrl+Shift+I is DevTools', and the free Ctrl+Shift letters are spoken for.
  { chord: "Alt+Shift+I", command: "toggleInbox", scope: "global", title: "Inbox: open it, or fold it" },
  // Autonomous mode (AM1.2): enter it on the active project, or switch views. Unbound.
  { chord: "Alt+Shift+A", command: "toggleAutonomous", scope: "global", title: "Autonomous mode: switch between the sessions and the control room" },
  // Attention navigation (wired to the status engine in Phase 2). Modifiers must
  // be written in `eventToChord`'s canonical order (Ctrl → Alt → Shift) or the
  // string match in `matchCommand` never fires — hence `Alt+Shift`, not `Shift+Alt`.
  { chord: "Alt+Shift+PageDown", command: "jumpNeedsYou", scope: "global", title: "Jump to next agent that needs you" },
  { chord: "Alt+Shift+PageUp", command: "jumpPrevNeedsYou", scope: "global", title: "Jump to previous agent that needs you" },
  // --- global: layout presets (step 3.3) ------------------------------------
  // Recall the active project's saved arrangements by number. `Alt+<digit>` is
  // taken by focus-panel, so presets ride the `Ctrl+Shift+<digit>` command space.
  // Saving a preset has no chord — `Ctrl+Shift+S` collides with the editor's
  // Save-All, and saving is rare enough to leave to the PresetsBar button.
  { chord: "", command: "savePreset", scope: "global", title: "Save the current layout as a preset" },
  ...Array.from({ length: 9 }, (_, i): RawBinding => ({
    chord: `Ctrl+Shift+${i + 1}`,
    command: "applyPreset",
    arg: i + 1,
    scope: "global",
    title: `Recall layout preset ${i + 1}`,
  })),
  // --- global: git panel (G5) -----------------------------------------------
  // The Git panel's palette surface (design §5 Git → keyboard-first). Each runs
  // against the Git panel you last had focused, bringing it forward first.
  //
  // Two carry a chord; the rest ship unbound on purpose. Global chords are a
  // scarce shared resource here — the terminal owns everything that isn't
  // `Ctrl+Shift+…`, and half of that space is already spoken for (`Ctrl+Shift+C`
  // is the terminal's copy, `Ctrl+Shift+S` the editor's save-all) — so the panel
  // claims only the two gestures you repeat, and leaves the rest to the palette
  // and to whatever key you'd rather give them. Inside the panel, the keyboard
  // that matters is local: ↑/↓, Space, Enter, Ctrl+A on the file list.
  { chord: "Ctrl+Shift+M", command: "gitCommitFocus", scope: "global", title: "Git: write a commit message" },
  { chord: "Ctrl+Shift+F", command: "gitFilterFiles", scope: "global", title: "Git: filter the working-tree files" },
  { chord: "", command: "gitRefresh", scope: "global", title: "Git: re-read the repo" },
  { chord: "", command: "gitFetch", scope: "global", title: "Git: fetch" },
  { chord: "", command: "gitPull", scope: "global", title: "Git: pull" },
  { chord: "", command: "gitPush", scope: "global", title: "Git: push (or publish the branch)" },
  { chord: "", command: "gitStageAll", scope: "global", title: "Git: stage every change" },
  { chord: "", command: "gitUnstageAll", scope: "global", title: "Git: unstage everything" },
  { chord: "", command: "gitToggleTree", scope: "global", title: "Git: toggle the folder tree" },
  { chord: "", command: "gitCleanup", scope: "global", title: "Git: clean up old branches and worktrees" },
  // --- global: review panel (V2) --------------------------------------------
  // Walk a change set from the keyboard. Ctrl+Alt with arrows / PageUp / PageDown /
  // Enter: CodeMirror binds Alt+arrows (move line) and Shift+Alt+arrows (copy line),
  // the terminal and the TUI use none of these, and no AltGr layout types a
  // character on them. "Next change" past a file's last change moves on to the
  // next file, so the one key walks everything.
  { chord: "Ctrl+Alt+Down", command: "diffNextChange", scope: "global", title: "Review: next change" },
  { chord: "Ctrl+Alt+Up", command: "diffPrevChange", scope: "global", title: "Review: previous change" },
  { chord: "Ctrl+Alt+PageDown", command: "diffNextFile", scope: "global", title: "Review: next file" },
  { chord: "Ctrl+Alt+PageUp", command: "diffPrevFile", scope: "global", title: "Review: previous file" },
  { chord: "Ctrl+Alt+Enter", command: "diffToggleViewed", scope: "global", title: "Review: mark the file viewed (or not)" },
  // --- global: review comments (V3) -----------------------------------------
  // Letters, so Ctrl+Shift: Ctrl+Alt+letter is a character on AltGr layouts, and
  // Alt+letter is the terminal's Meta. Neither O nor B means anything to the
  // terminal, the TUI or CodeMirror's default keys.
  { chord: "Ctrl+Shift+O", command: "diffAddComment", scope: "global", title: "Review: comment on the selected lines" },
  { chord: "", command: "diffSendComments", scope: "global", title: "Review: send the comments to the agent" },
  { chord: "Ctrl+Shift+B", command: "addToPrompt", scope: "global", title: "Add the selected lines to the prompt (@path#L…)" },

  // --- rail: navigation (TUI single keys) -----------------------------------
  { chord: "Up", command: "railPrev", scope: "rail", title: "Rail: move up" },
  { chord: "K", command: "railPrev", scope: "rail", title: "Rail: move up" },
  { chord: "Down", command: "railNext", scope: "rail", title: "Rail: move down" },
  { chord: "J", command: "railNext", scope: "rail", title: "Rail: move down" },
  { chord: "Left", command: "railCollapse", scope: "rail", title: "Rail: collapse / go to parent" },
  { chord: "H", command: "railCollapse", scope: "rail", title: "Rail: collapse / go to parent" },
  { chord: "Right", command: "railExpand", scope: "rail", title: "Rail: expand project" },
  { chord: "L", command: "railExpand", scope: "rail", title: "Rail: expand project" },
  { chord: "Enter", command: "railOpen", scope: "rail", title: "Rail: open / focus console" },
  // --- rail: actions --------------------------------------------------------
  { chord: "N", command: "railNew", scope: "rail", title: "Rail: new instance" },
  { chord: "E", command: "railEditNote", scope: "rail", title: "Rail: edit task note" },
  { chord: "R", command: "railRename", scope: "rail", title: "Rail: rename instance" },
  { chord: "X", command: "railKill", scope: "rail", title: "Rail: kill instance" },
  { chord: "Delete", command: "railKill", scope: "rail", title: "Rail: kill instance" },
  { chord: "W", command: "railWorktree", scope: "rail", title: "Rail: toggle worktree" },
  { chord: "D", command: "railDiff", scope: "rail", title: "Rail: review changes (diff)" },
  { chord: "O", command: "railOpenDir", scope: "rail", title: "Rail: open working dir" },
  { chord: "I", command: "railInterrupt", scope: "rail", title: "Rail: interrupt agent" },
  { chord: "Q", command: "railQueue", scope: "rail", title: "Rail: queue a prompt" },
  { chord: "P", command: "railAddProject", scope: "rail", title: "Rail: add project" },
  { chord: "Esc", command: "railReturn", scope: "rail", title: "Rail: return focus to panel" },
];

/** Stable id for a binding: command, its arg, and an ordinal that disambiguates
 *  alternate chords for the same command (e.g. the two `railPrev` rows). */
function bindingId(command: CommandId, arg: number | undefined, ordinal: number): string {
  const base = arg != null ? `${command}:${arg}` : command;
  return ordinal === 0 ? base : `${base}#${ordinal}`;
}

/** The shipped defaults with computed ids — the baseline the overrides layer over. */
export const DEFAULT_BINDINGS: Binding[] = (() => {
  const seen = new Map<string, number>();
  return RAW_BINDINGS.map((b) => {
    const key = b.arg != null ? `${b.command}:${b.arg}` : b.command;
    const ordinal = seen.get(key) ?? 0;
    seen.set(key, ordinal + 1);
    return { ...b, id: bindingId(b.command, b.arg, ordinal), defaultChord: b.chord };
  });
})();

// --- active bindings (defaults + user overrides) ----------------------------

let overrides: Record<string, string> = {};
let activeBindings: Binding[] = DEFAULT_BINDINGS;
const listeners = new Set<() => void>();

function rebuild(): void {
  activeBindings = DEFAULT_BINDINGS.map((b) =>
    b.id in overrides ? { ...b, chord: overrides[b.id] } : b,
  );
  for (const l of listeners) l();
}

/** The active bindings (defaults with any user overrides applied). */
export function getBindings(): Binding[] {
  return activeBindings;
}

/** Subscribe to keymap changes (the palette + editor re-render on remap). */
export function subscribeBindings(cb: () => void): () => void {
  listeners.add(cb);
  return () => {
    listeners.delete(cb);
  };
}

/** React binding for the active keymap. */
export function useBindings(): Binding[] {
  return useSyncExternalStore(subscribeBindings, getBindings);
}

/**
 * Normalize a key event to a canonical chord string. Letters/digits come from
 * `event.code` (layout- and Shift-stable: Shift+`/` stays `/`, not `?`), and the
 * primary modifier is folded to `Ctrl` (= Cmd on mac). Pure modifier presses and
 * unmapped keys return `null`. Returns e.g. `Ctrl+Shift+W`, `Alt+1`, `J`, `Esc`.
 */
export function eventToChord(e: KeyboardEvent): string | null {
  const key = mainKey(e);
  if (key === null) return null;
  const parts: string[] = [];
  const primary = isMac ? e.metaKey : e.ctrlKey;
  const secondary = isMac ? e.ctrlKey : e.metaKey;
  if (primary) parts.push("Ctrl");
  if (e.altKey) parts.push("Alt");
  if (e.shiftKey) parts.push("Shift");
  if (secondary) parts.push("Meta");
  parts.push(key);
  return parts.join("+");
}

/** The non-modifier "main" token of a key event, or null if it's not one we map. */
function mainKey(e: KeyboardEvent): string | null {
  const code = e.code;
  if (code.startsWith("Key")) return code.slice(3); // KeyW → "W"
  if (code.startsWith("Digit")) return code.slice(5); // Digit1 → "1"
  if (code === "Backslash") return "\\";
  if (code === "Space") return "Space";
  switch (e.key) {
    case "Tab":
      return "Tab";
    case "Enter":
      return "Enter";
    case "Escape":
      return "Esc";
    case "ArrowUp":
      return "Up";
    case "ArrowDown":
      return "Down";
    case "ArrowLeft":
      return "Left";
    case "ArrowRight":
      return "Right";
    case "Delete":
      return "Delete";
    case "PageDown":
      return "PageDown";
    case "PageUp":
      return "PageUp";
    default:
      return null;
  }
}

/** Resolve a key event to its bound command within `scope`, or null if unbound. */
export function matchCommand(e: KeyboardEvent, scope: Scope): Match | null {
  const chord = eventToChord(e);
  if (chord === null) return null;
  const b = activeBindings.find((b) => b.scope === scope && b.chord !== "" && b.chord === chord);
  return b ? { command: b.command, arg: b.arg } : null;
}

/** True when `el` is a text-entry surface, so rail single-keys must defer to it. */
export function isTextInput(el: EventTarget | null): boolean {
  if (!(el instanceof HTMLElement)) return false;
  const tag = el.tagName;
  return tag === "INPUT" || tag === "TEXTAREA" || el.isContentEditable;
}

// --- capture mode -----------------------------------------------------------

// While the keymap editor is recording a new chord, the global key listener must
// stand down so pressing e.g. `Ctrl+Shift+K` records the chord instead of killing
// an instance. The editor sets this for the duration of its one-shot capture.
let capturing = false;

/** Suspend/resume global key dispatch while a chord is being recorded. */
export function setKeymapCapturing(on: boolean): void {
  capturing = on;
}

/** Whether a chord capture is in progress (the global listener checks this). */
export function isKeymapCapturing(): boolean {
  return capturing;
}

// --- remap surface ----------------------------------------------------------

const NON_PRINTING = new Set([
  "Tab", "Enter", "Esc", "Up", "Down", "Left", "Right", "Delete", "PageUp", "PageDown",
]);

/**
 * Whether `chord` is safe to bind in the **global** scope — i.e. a combo the shell
 * and `claude` TUI won't claim, so the capture-phase listener can swallow it without
 * stealing a real editing key. Allowed: anything with Alt; any `Ctrl+Shift+…`; and
 * `Ctrl+<non-printing>` (covers `Ctrl+Tab`). A bare key or a lone `Ctrl+<letter>`
 * (a terminal control code) is rejected. Rail chords have no such limit — they only
 * fire while the (non-text) rail is focused — so this gates global remaps only.
 */
export function isSafeGlobalChord(chord: string): boolean {
  if (chord === "") return true; // unbinding is always allowed
  const parts = chord.split("+");
  const key = parts[parts.length - 1];
  const mods = new Set(parts.slice(0, -1));
  if (mods.has("Alt")) return true;
  if (mods.has("Ctrl") && mods.has("Shift")) return true;
  if (mods.has("Ctrl") && NON_PRINTING.has(key)) return true;
  return false;
}

/** The binding (if any) that already uses `chord` in `scope`, excluding `exceptId`
 *  — so the editor can warn about a collision before committing it. */
export function chordConflict(chord: string, scope: Scope, exceptId: string): Binding | null {
  if (chord === "") return null;
  return (
    activeBindings.find(
      (b) => b.scope === scope && b.id !== exceptId && b.chord === chord,
    ) ?? null
  );
}

/** Override (or unbind, with `chord: ""`) a binding's chord and persist it. A chord
 *  equal to the default clears the override instead of storing a redundant entry. */
export function setBindingChord(id: string, chord: string): void {
  const def = DEFAULT_BINDINGS.find((b) => b.id === id);
  if (!def) return;
  if (chord === def.defaultChord) {
    if (!(id in overrides)) return;
    delete overrides[id];
  } else {
    if (overrides[id] === chord) return;
    overrides[id] = chord;
  }
  rebuild();
  void persist();
}

/** Restore one binding to its shipped chord. */
export function resetBinding(id: string): void {
  if (!(id in overrides)) return;
  delete overrides[id];
  rebuild();
  void persist();
}

/** Restore the entire keymap to the shipped defaults. */
export function resetAllBindings(): void {
  if (Object.keys(overrides).length === 0) return;
  overrides = {};
  rebuild();
  void persist();
}

/** Whether any binding currently differs from its default. */
export function hasOverrides(): boolean {
  return Object.keys(overrides).length > 0;
}

function persist(): Promise<void> {
  return setPref("keymapOverrides", { ...overrides });
}

let loaded = false;

/**
 * Load the persisted keymap overrides and apply them. Idempotent; called once from
 * App on launch. Stale entries (an override for a binding id that no longer exists,
 * or one that violates the global-safety rule) are dropped defensively.
 */
export async function loadKeymap(): Promise<void> {
  if (loaded) return;
  loaded = true;
  const stored = await getPref("keymapOverrides", {} as Record<string, string>);
  const valid: Record<string, string> = {};
  for (const b of DEFAULT_BINDINGS) {
    const chord = stored[b.id];
    if (chord === undefined || chord === b.defaultChord) continue;
    if (b.scope === "global" && !isSafeGlobalChord(chord)) continue;
    valid[b.id] = chord;
  }
  overrides = valid;
  rebuild();
}
