// The title bar's Switch (autonomous plan AM1.2; AM7.5): right of Duck's cluster,
// for whichever project is active. It toggles the control room against the dock;
// for a project not in autonomous mode yet it enters the mode, which opens the
// control room's start screen. From the dock it carries the count of decisions
// waiting on you. Alt+Shift+A does the same (`toggleAutonomous`).

import "../../theme/autonomous.css";

import { useActiveProject } from "../../state/activeProject";
import { enterAutoMode, inAutoMode, showingControlRoom, switchAutoView, useAutoModes } from "../../state/autoMode";
import { liveRunOf, useAutoState } from "../../autonomous/client";
import { switchFor } from "./switchView";

export default function AutoSwitch() {
  const projectId = useActiveProject();
  useAutoModes();
  const auto = useAutoState();
  if (!projectId) return null;
  const live = liveRunOf(auto, projectId);
  const inMode = inAutoMode(projectId, Boolean(live));
  const room = inMode && showingControlRoom(projectId, Boolean(live));
  const waiting = live ? (auto.snapshots[live.id]?.decisions.length ?? 0) : 0;
  const s = switchFor(inMode, room);
  return (
    <button
      type="button"
      className={s.on ? "wb-auto-switch wb-auto-switch-on" : "wb-auto-switch"}
      onClick={() => (inMode ? switchAutoView(projectId, Boolean(live)) : enterAutoMode(projectId))}
      title={s.title}
      aria-label={s.title}
    >
      <span>⇄</span>
      {s.label}
      {!room && waiting > 0 && <span style={{ color: "var(--wb-needs)" }}>{waiting}</span>}
    </button>
  );
}
