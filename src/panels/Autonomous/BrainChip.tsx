// The run header's brain chip (autonomous plan AM3.2): where the orchestrator
// thinks, "API · $3.20 of $7" or "subscription", and a menu to hold it on one or
// give it back to the daily cap's rule. The move happens from its next turn.

import { useEffect, useRef, useState } from "react";

import type { Run } from "../../ipc/autonomous";
import { spendToday } from "../../ipc/assistant";
import { setRunSettings } from "../../autonomous/client";
import { AUTONOMOUS_PURPOSE } from "../../autonomous/pump";
import type { Brain, RunSettings } from "../../autonomous/settings";

const REFRESH_MS = 60_000;

const CHOICES: { brain: Brain; label: string; about: string }[] = [
  { brain: "auto", label: "auto", about: "the API until the day's cap, then your subscription until midnight" },
  { brain: "api", label: "API", about: "stay on the API past the cap; Duck's monthly budget still ends it" },
  { brain: "subscription", label: "subscription", about: "think on your Claude subscription now, under the cap too" },
];

const money = (n: number) => `$${n.toFixed(2)}`;
const cap = (n: number) => (Number.isInteger(n) ? `$${n}` : money(n));

/** Today's autonomous spend, every run's: read now, each minute and when this run spends. */
function useSpentToday(spent: number): number | null {
  const [today, setToday] = useState<number | null>(null);
  useEffect(() => {
    let live = true;
    const read = () =>
      void spendToday(AUTONOMOUS_PURPOSE)
        .then((v) => live && setToday(v))
        .catch(() => {});
    read();
    const t = setInterval(read, REFRESH_MS);
    return () => {
      live = false;
      clearInterval(t);
    };
  }, [spent]);
  return today;
}

export default function BrainChip({ run, settings, readOnly }: { run: Run; settings: RunSettings; readOnly: boolean }) {
  const today = useSpentToday(run.spentUsd);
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

  const on = settings.brainNow ?? "api";
  const label = on === "subscription" ? "subscription" : `API · ${today === null ? "…" : money(today)} of ${cap(settings.dailyCapUsd)}`;
  const held = settings.brain !== "auto" ? ` · held on ${settings.brain === "api" ? "API" : "subscription"}` : "";
  const title = `The orchestrator thinks on ${on === "subscription" ? "your subscription" : "the API"}. Brain: ${settings.brain}${
    settings.brain === "auto" ? ` (the API until ${cap(settings.dailyCapUsd)} of autonomous spend a day, then your subscription until midnight)` : ", until you change it or the run ends"
  }.`;

  return (
    <span ref={ref} style={{ position: "relative" }}>
      <button type="button" className="wb-auto-chip" disabled={readOnly} onClick={() => setOpen((v) => !v)} title={title}>
        {label}
        {held}
      </button>
      {open && (
        <div className="wb-auto-menu">
          {CHOICES.map((c) => (
            <button
              key={c.brain}
              type="button"
              onClick={() => {
                setOpen(false);
                if (c.brain !== settings.brain) setRunSettings(run.id, { brain: c.brain });
              }}
            >
              {c.brain === settings.brain ? `✓ ${c.label}` : c.label}
              <span>{c.about}</span>
            </button>
          ))}
        </div>
      )}
    </span>
  );
}
