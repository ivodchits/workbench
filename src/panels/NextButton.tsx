// The composer's next ▸ split button (efficiency plan N1): the main half compacts
// and starts the next step; ▾ offers the other ways to start it and edits the phrase
// it says. The note is whatever is in the field. The work is `nextStep.ts`'s.

import { useEffect, useRef, useState } from "react";

import { NEXT_MODES, nextBlocked, nextPhrase, setNextPhrase, type NextMode } from "./nextStep";

interface NextButtonProps {
  instanceId: string;
  /** Another machine's session: its own checks run over there. */
  fleet: boolean;
  /** The session is at rest (a fleet session's only check here). */
  resting: boolean;
  onNext: (mode: NextMode) => void;
}

export function NextButton({ instanceId, fleet, resting, onNext }: NextButtonProps) {
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState(false);
  const [phrase, setPhrase] = useState(nextPhrase);
  const rootRef = useRef<HTMLSpanElement>(null);

  useEffect(() => {
    if (!open) return;
    const away = (e: PointerEvent) => {
      if (!rootRef.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", away);
    return () => document.removeEventListener("pointerdown", away);
  }, [open]);

  const why = (mode: NextMode): string | null =>
    fleet ? (mode === "fresh" ? "fresh context comes with step N2" : resting ? null : "wait for the turn to finish") : nextBlocked(instanceId, mode);
  const blocked = why("compact");

  const pick = (mode: NextMode) => {
    setOpen(false);
    onNext(mode);
  };

  const savePhrase = () => {
    setNextPhrase(phrase);
    setPhrase(nextPhrase());
    setEditing(false);
  };

  return (
    <span className="wb-cmp-next" ref={rootRef}>
      <button
        type="button"
        className="wb-cmp-next-go"
        disabled={blocked !== null}
        onClick={() => pick("compact")}
        title={blocked ?? `compact, then send "${nextPhrase()}" with the field’s text as a note (Ctrl+Alt+N)`}
      >
        next ▸
      </button>
      <button
        type="button"
        className="wb-cmp-next-more"
        aria-label="other ways to start the next step"
        aria-expanded={open}
        onClick={() => {
          setPhrase(nextPhrase());
          setOpen((o) => !o);
        }}
      >
        ▾
      </button>
      {open && (
        <div className="wb-cmp-next-menu" role="menu" onKeyDown={(e) => e.key === "Escape" && (e.stopPropagation(), setOpen(false))}>
          {NEXT_MODES.map(({ mode, label }) => {
            const no = why(mode);
            return (
              <button key={mode} type="button" role="menuitem" disabled={no !== null} title={no ?? undefined} onClick={() => pick(mode)}>
                {label}
                {mode === "compact" && <span className="wb-cmp-next-default"> (default)</span>}
              </button>
            );
          })}
          <div className="wb-cmp-next-phrase">
            {editing ? (
              <input
                autoFocus
                value={phrase}
                aria-label="what next ▸ says"
                onChange={(e) => setPhrase(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") savePhrase();
                  if (e.key === "Escape") {
                    e.stopPropagation();
                    setEditing(false);
                  }
                }}
                onBlur={savePhrase}
              />
            ) : (
              <button type="button" role="menuitem" title="change what next ▸ says" onClick={() => setEditing(true)}>
                says: “{nextPhrase()}” ✎
              </button>
            )}
          </div>
        </div>
      )}
    </span>
  );
}
