// The now strip (autonomous plan AM4.3): under the run's header, always in view,
// what the run is on right now. One line per task a worker has in hand (what it's
// doing, its title, its machine, how long, and the last thing posted about it),
// then the rest of the board counted. Clicking a task shows only its posts in the
// feed; clicking it again shows every post.

import { useEffect, useMemo, useState } from "react";

import { minutesWords } from "../../autonomous/decisionWords";
import { nowView, type NowTask } from "../../autonomous/nowView";
import type { Run } from "../../ipc/autonomous";
import type { RunSnapshot } from "../../autonomous/client";

const LOOK: Record<NowTask["state"], { glyph: string; color: string }> = {
  running: { glyph: "●", color: "var(--wb-working)" },
  landing: { glyph: "⇣", color: "var(--wb-accent)" },
  blocked: { glyph: "‖", color: "var(--wb-needs)" },
  waiting: { glyph: "◌", color: "var(--wb-needs)" },
};

/** The elapsed times move on this often. */
const TICK_MS = 30_000;

export default function NowStrip({
  run,
  snapshot,
  names,
  about,
  onAbout,
}: {
  run: Run;
  snapshot: RunSnapshot | undefined;
  /** The machines' names by id (AM6.4). */
  names: Readonly<Record<string, string>> | undefined;
  about: string | null;
  onAbout(taskId: string | null): void;
}) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), TICK_MS);
    return () => clearInterval(t);
  }, []);
  const view = useMemo(
    () => (snapshot ? nowView(run, snapshot.tasks, snapshot.decisions, snapshot.posts, (id) => names?.[id] ?? null) : null),
    [run, snapshot, names],
  );
  if (!view) return null;

  return (
    <div className="wb-auto-now" aria-label="what the run is on now">
      <div className="wb-auto-now-head">
        <span>now</span>
        {view.rest && <span style={{ color: "var(--wb-textFaint)", textTransform: "none", letterSpacing: 0 }}>{view.rest}</span>}
      </div>
      {view.idle && <div className="wb-auto-now-idle">{view.idle}</div>}
      {view.tasks.map((t) => {
        const look = LOOK[t.state];
        const on = about === t.id;
        return (
          <button
            key={t.id}
            type="button"
            className={`wb-auto-now-row${on ? " on" : ""}`}
            onClick={() => onAbout(on ? null : t.id)}
            title={on ? "every post" : `only the posts about "${t.title}"${t.last ? `\n\nlast: ${t.last}` : ""}`}
          >
            <span style={{ color: look.color, flex: "0 0 auto" }}>
              {look.glyph} {t.word}
            </span>
            <span className="wb-auto-now-title">{t.title}</span>
            {t.machine && <span className="wb-auto-tag wb-auto-tag-machine">@{t.machine}</span>}
            {t.since != null && <span style={{ color: "var(--wb-textFaint)", flex: "0 0 auto" }}>{minutesWords(now - t.since)}</span>}
            <span className="wb-auto-now-last">{t.last ?? ""}</span>
          </button>
        );
      })}
    </div>
  );
}
