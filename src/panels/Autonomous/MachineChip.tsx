// A task's machine (autonomous plan AM6.4): `@laptop` beside its title in the feed
// and on its decision cards, and for a task that hasn't started, a menu of your
// machines that have the project, home first. Picking one moves it: posted as
// yours, and the orchestrator is told.

import { useEffect, useRef, useState } from "react";

import { askMachines, moveTaskTo, useAutoState } from "../../autonomous/client";
import type { Task } from "../../ipc/autonomous";
import { machineChip } from "./machineView";

export default function MachineChip({ runId, task, readOnly }: { runId: string; task: Task; readOnly: boolean }) {
  const auto = useAutoState();
  const view = machineChip(task, auto.machines[runId], readOnly);
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (!open) return;
    const down = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    const key = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    document.addEventListener("mousedown", down);
    window.addEventListener("keydown", key);
    return () => {
      document.removeEventListener("mousedown", down);
      window.removeEventListener("keydown", key);
    };
  }, [open]);
  if (!view) return null;
  const title = view.menu
    ? `Runs on ${view.label.slice(1)}${view.away ? "" : " (home)"}. Click to put it on another of your machines; only a task that hasn't started moves.`
    : `Runs on ${view.label.slice(1)}${view.away ? "" : " (home)"}.`;
  return (
    <span ref={ref} style={{ position: "relative", display: "inline-flex" }}>
      <button
        type="button"
        className={`wb-auto-tag wb-auto-tag-machine${view.away ? " wb-auto-tag-away" : ""}`}
        disabled={!view.menu}
        title={title}
        onClick={(e) => {
          e.stopPropagation();
          if (!view.menu) return;
          if (!open) askMachines(runId);
          setOpen((v) => !v);
        }}
      >
        {view.label}
      </button>
      {open && view.menu && (
        <div className="wb-auto-menu" style={{ width: 220, right: "auto", left: 0 }}>
          {view.menu.map((c) => (
            <button
              key={c.id || "home"}
              type="button"
              onClick={() => {
                setOpen(false);
                if (!c.current) moveTaskTo(runId, task.id, c.id || null);
              }}
            >
              {c.current ? `✓ ${c.name}` : c.name}
              {c.off && <span style={{ color: "var(--wb-needs)" }}> · off</span>}
              <span>{c.home ? "home: where the run lives" : c.off ? "off now: the task waits for it (woken when it can be)" : "has the project"}</span>
            </button>
          ))}
        </div>
      )}
    </span>
  );
}
