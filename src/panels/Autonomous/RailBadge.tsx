// The rail's badge for a project in autonomous mode (autonomous plan AM1.2): the
// run's state, and how many decisions wait on you.

import "../../theme/autonomous.css";

import { liveRunOf, useAutoState } from "../../autonomous/client";
import { inAutoMode, useAutoModes } from "../../state/autoMode";

export default function RailBadge({ projectId }: { projectId: string }) {
  useAutoModes();
  const auto = useAutoState();
  const live = liveRunOf(auto, projectId);
  if (!inAutoMode(projectId, Boolean(live))) return null;
  const waiting = live ? (auto.snapshots[live.id]?.decisions.length ?? 0) : 0;
  const [text, color, title] = !live
    ? ["auto", "var(--wb-textFaint)", "in autonomous mode, no run"]
    : waiting > 0
      ? [`auto · ${waiting}`, "var(--wb-needs)", `${waiting} decision${waiting === 1 ? "" : "s"} waiting on you`]
      : live.state === "paused"
        ? ["auto ‖", "var(--wb-needs)", "the run is stopped"]
        : ["auto ●", "var(--wb-working)", live.state === "finishing" ? "the run is finishing" : "the run is working"];
  return (
    <span className="wb-auto-badge" style={{ color }} title={title}>
      {text}
    </span>
  );
}

/** The rail's line over a project's run workers (AM2.1), which are grouped under
 *  the project's own sessions. */
export function RunWorkersDivider({ count, blocked, away = [] }: { count: number; blocked: number; away?: { name: string; count: number }[] }) {
  return (
    <div className="wb-auto-divider" title="sessions the project's autonomous run started (those on your other machines show under that machine)">
      <span className="wb-auto-divider-rule" />
      <span>
        ⇄ run workers{count > 0 && ` · ${count}`}
        {away.map((a) => (
          <span key={a.name}>
            {" "}
            · {a.count} @{a.name}
          </span>
        ))}
        {blocked > 0 && <span style={{ color: "var(--wb-needs)" }}> · {blocked} waiting on you</span>}
      </span>
      <span className="wb-auto-divider-rule" />
    </div>
  );
}
