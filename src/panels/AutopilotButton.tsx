// "autopilot" in a console's header: the rail card's ⟳, beside the session itself.
// Shown on your own running local session while it has no autopilot (Duck's
// workers have their own task); once a run starts, "decisions" takes its place.
// A click asks Duck, in a new thread, to find the plan (a plan file, else the
// steps the session is on) and start (`askForAutopilot`).

import { useAutopilotBadge } from "../state/autopilotBadges";
import { useDuckTask } from "../state/duckOwned";
import { askForAutopilot } from "./Assistant/duckState";

function AutopilotButton({ instanceId, title, enabled }: { instanceId: string; title: string; enabled: boolean }) {
  const badge = useAutopilotBadge(instanceId);
  const task = useDuckTask(instanceId);
  if (!enabled || badge || task !== null) return null;
  return (
    <button
      type="button"
      onMouseDown={(e) => e.preventDefault()}
      onClick={() => askForAutopilot(instanceId, title)}
      title="run this session on autopilot (Duck finds the plan, or works it out from the session, and reviews each step)"
      style={{
        background: "transparent",
        border: "1px solid var(--wb-border)",
        color: "var(--wb-accent)",
        font: "10.5px var(--wb-mono)",
        cursor: "pointer",
        padding: "0 7px",
        lineHeight: 1.5,
      }}
    >
      ⟳ autopilot
    </button>
  );
}

export default AutopilotButton;
