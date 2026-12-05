// The title bar's Switch (autonomous plan AM1.2): right of Duck's cluster, shown
// only for a project in autonomous mode. It toggles the control room against the
// dock for the active project; from the dock it carries the count of decisions
// waiting on you.

import "../../theme/autonomous.css";

import { useActiveProject } from "../../state/activeProject";
import { inAutoMode, showingControlRoom, switchAutoView, useAutoModes } from "../../state/autoMode";
import { liveRunOf, useAutoState } from "../../autonomous/client";

export default function AutoSwitch() {
  const projectId = useActiveProject();
  useAutoModes();
  const auto = useAutoState();
  if (!projectId) return null;
  const live = liveRunOf(auto, projectId);
  if (!inAutoMode(projectId, Boolean(live))) return null;
  const room = showingControlRoom(projectId, Boolean(live));
  const waiting = live ? (auto.snapshots[live.id]?.decisions.length ?? 0) : 0;
  return (
    <button
      type="button"
      className={room ? "wb-auto-switch wb-auto-switch-on" : "wb-auto-switch"}
      onClick={() => switchAutoView(projectId, Boolean(live))}
      title={room ? "switch to the project's sessions" : "switch to the autonomous control room"}
      aria-label={room ? "show sessions" : "show the autonomous control room"}
    >
      <span>⇄</span>
      {room ? "sessions" : "autonomous"}
      {!room && waiting > 0 && <span style={{ color: "var(--wb-needs)" }}>{waiting}</span>}
    </button>
  );
}
