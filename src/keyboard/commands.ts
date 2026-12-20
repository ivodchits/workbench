// Command runner (step 1.10, extracted in 3.10) — the single place a resolved
// global command turns into an action, shared by the key-event path
// (`useGlobalKeys`) and the command palette. Pure-dock commands call `state/dock`
// (and `state/presets`) directly since no component owns them; everything else
// goes through the command bus to whichever component/host registered a handler.

import type { CommandId, Match } from "./keymap";
import { runCommand } from "./bus";
import {
  closeActivePanel,
  cyclePanel,
  focusPanelIndex,
  splitActivePanel,
} from "../state/dock";
import { applyPresetByIndex } from "../state/presets";
import { officeOpen } from "../ipc/office";
import { openDayLogWindow } from "../ipc/daylog";
import { toggleAutonomous } from "../autonomous/client";

/** Run a global command (with its optional `arg`). No-op for rail-scope commands,
 *  which are dispatched in the rail's own scope, and for any command whose owning
 *  host hasn't registered a bus handler (e.g. a stub). */
export function runAction(command: CommandId, arg?: number): void {
  switch (command) {
    case "cyclePanelNext":
      cyclePanel(1);
      break;
    case "cyclePanelPrev":
      cyclePanel(-1);
      break;
    case "focusPanel":
      if (arg) focusPanelIndex(arg);
      break;
    case "splitPanel":
      splitActivePanel();
      break;
    case "closePanel":
      closeActivePanel();
      break;
    // Recall a saved arrangement by number — pure store logic, no owning component.
    case "applyPreset":
      if (arg) applyPresetByIndex(arg);
      break;
    // The office opens in the browser; nothing in the window owns it.
    case "openOffice":
      officeOpen().catch((e) => console.error("[office]", e));
      break;
    // The daily log is a window of its own (J2).
    case "openDayLog":
      openDayLogWindow().catch((e) => console.error("[daylog]", e));
      break;
    // Autonomous mode (AM1.2): the active project's, no component owns it.
    case "toggleAutonomous":
      toggleAutonomous();
      break;
    // Component/host-owned — dispatched to the registered handler (no-op if absent,
    // which is how `jumpNeedsYou` stayed a registered stub until Phase 2). The
    // `git…` commands (G5) belong to the most recently activated Git panel, and
    // are the same no-op when none is open.
    case "focusRail":
    case "newInstance":
    case "newInstanceRemote":
    case "newEditor":
    case "newShell":
    case "resumeLastSession":
    case "killInstance":
    case "showDiff":
    case "openGit":
    case "openNotes":
    case "jumpNeedsYou":
    case "jumpPrevNeedsYou":
    case "savePreset":
    case "openTemplates":
    case "openQueue":
    case "openCommandPalette":
    case "openKeymapEditor":
    case "speakSelection":
    case "toggleTranscriptView":
    case "copyLastResponse":
    case "nextStep":
    case "toggleInbox":
    case "toggleAssistant":
    case "toggleTrust":
    case "toggleSpeak":
    case "toggleConversation":
    case "pluginsReload":
    case "pluginsEdit":
    case "gitRefresh":
    case "gitFetch":
    case "gitPull":
    case "gitPush":
    case "gitStageAll":
    case "gitUnstageAll":
    case "gitCommitFocus":
    case "gitFilterFiles":
    case "gitToggleTree":
    case "gitCleanup":
    case "diffNextChange":
    case "diffPrevChange":
    case "diffNextFile":
    case "diffPrevFile":
    case "diffToggleViewed":
    case "diffAddComment":
    case "diffSendComments":
    case "addToPrompt":
      runCommand(command, arg);
      break;
    // Rail-scope commands never reach here (matched in the rail's own scope).
    default:
      break;
  }
}

/** Convenience for the key-event path. */
export function dispatch(match: Match): void {
  runAction(match.command, match.arg);
}
