// The control room (autonomous plan AM1.2): what a project in autonomous mode shows
// in place of the dock. Before a run, the start screen: one prompt box, the "turn
// off when done" checkbox, the settings line and the past runs. During a run, two
// panels under a header with Stop / Continue and Turn Off: Decide on the left,
// the Feed on the right. A past run opens read-only in the same panels.
//
// The decision cards and the feed are basic here; AM4.1 and AM4.2 grow them (tabs
// per task, media, replies' context, unread marks).

import { useEffect, useMemo, useRef, useState } from "react";

import "../../theme/autonomous.css";

import type { StoredFile } from "../../ipc/assistant";
import type { Decision, Post, Run } from "../../ipc/autonomous";
import {
  actOnRun,
  answerDecision,
  liveRunOf,
  loadOlderPosts,
  openRun,
  runsOf,
  sayToRun,
  startRun,
  useAutoState,
  type RunSnapshot,
} from "../../autonomous/client";
import { DEFAULT_SETTINGS, runSettings, type RunSettings } from "../../autonomous/settings";
import { leaveAutoMode } from "../../state/autoMode";
import { flash } from "../../util/flash";
import BrainChip from "./BrainChip";
import RunComposer from "./RunComposer";

interface Props {
  projectId: string;
  projectName: string;
}

export default function AutonomousView({ projectId, projectName }: Props) {
  const auto = useAutoState();
  const live = liveRunOf(auto, projectId);
  /** A past run opened from the list (read-only). */
  const [viewing, setViewing] = useState<string | null>(null);
  const past = viewing ? auto.runs.find((r) => r.id === viewing) : undefined;
  useEffect(() => setViewing(null), [projectId]);

  const run = live ?? past;
  if (run) {
    return <RunRoom run={run} snapshot={auto.snapshots[run.id]} onBack={past && !live ? () => setViewing(null) : undefined} />;
  }
  return (
    <StartScreen
      projectId={projectId}
      projectName={projectName}
      ready={auto.ready}
      past={runsOf(auto, projectId)}
      onOpen={(id) => {
        openRun(id);
        setViewing(id);
      }}
    />
  );
}

// ── the start screen ──

function StartScreen({
  projectId,
  projectName,
  ready,
  past,
  onOpen,
}: {
  projectId: string;
  projectName: string;
  ready: boolean;
  past: Run[];
  onOpen(id: string): void;
}) {
  const [stopWhenDone, setStopWhenDone] = useState(true);
  const [settings, setSettings] = useState<RunSettings>(DEFAULT_SETTINGS);

  const start = (text: string, files: StoredFile[]) => {
    if (!ready) {
      flash("autonomous mode isn't connected to Duck yet");
      return false;
    }
    startRun(projectId, text, stopWhenDone, settings, files);
  };

  return (
    <div style={{ height: "100%", overflow: "auto", display: "flex", justifyContent: "center" }}>
      <div style={{ width: "min(820px, 100%)", padding: "40px 24px", display: "flex", flexDirection: "column", gap: 18 }}>
        <div>
          <div style={{ color: "var(--wb-text)", font: "15px var(--wb-mono)" }}>
            <span style={{ color: "var(--wb-accent)" }}>◆</span> autonomous mode · {projectName}
          </div>
          <div style={{ color: "var(--wb-textFaint)", marginTop: 6, lineHeight: 1.5 }}>
            Say what the run should do. It plans the work, keeps workers busy on it, puts the decisions that are yours to you on
            the left, and posts what you should know on the right. You can stop it, redirect it or add to it at any time.
          </div>
        </div>

        <div style={{ border: "1px solid var(--wb-border)" }}>
          <RunComposer
            draftKey={`auto:${projectId}`}
            placeholder="what should the run do?"
            sendLabel="start"
            onSend={start}
            autoFocus
            minRows={5}
            bar={
              <label style={{ display: "inline-flex", alignItems: "center", gap: 6, color: "var(--wb-textDim2)", cursor: "pointer", whiteSpace: "nowrap" }}>
                <input type="checkbox" checked={stopWhenDone} onChange={(e) => setStopWhenDone(e.target.checked)} />
                turn off when everything asked is done
              </label>
            }
          />
        </div>

        <SettingsLine settings={settings} onChange={setSettings} />

        <PastRuns runs={past} onOpen={onOpen} />

        <div>
          <button
            type="button"
            className="wb-auto-link"
            onClick={() => {
              if (!leaveAutoMode(projectId, false)) flash("turn the run off first");
            }}
          >
            leave autonomous mode
          </button>
        </div>
      </div>
    </div>
  );
}

function SettingsLine({ settings, onChange }: { settings: RunSettings; onChange(s: RunSettings): void }) {
  const patch = (p: Partial<RunSettings>) => onChange(runSettings({ ...settings, ...p }));
  return (
    <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 14, color: "var(--wb-textDim2)" }}>
      <span>
        workers{" "}
        <Stepper value={settings.workers} onChange={(n) => patch({ workers: n })} title="workers for the work the run chooses; your own tasks get as many as they need, up to the ceiling" />
      </span>
      <span>
        ceiling <Stepper value={settings.ceiling} onChange={(n) => patch({ ceiling: n })} title="the most workers at once" />
      </span>
      <span>
        {settings.model} ·{" "}
        <button type="button" className="wb-auto-chip" onClick={() => patch({ effort: settings.effort === "medium" ? "high" : "medium" })} title="the workers' effort">
          {settings.effort}
        </button>
      </span>
      <label style={{ display: "inline-flex", alignItems: "center", gap: 5, cursor: "pointer" }} title="pause at 95% of the 5-hour window and the week, instead of 90% / 85%">
        <input type="checkbox" checked={settings.ignoreLimits} onChange={(e) => patch({ ignoreLimits: e.target.checked })} />
        ignore the limits
      </label>
      <ResourcesField value={settings.resources} onChange={(resources) => patch({ resources })} />
    </div>
  );
}

/** The exclusive resources (AM2.1): names, comma-separated; the tasks that need one
 *  run one after another. Committed when the field is left or ↵ is pressed. */
function ResourcesField({ value, onChange }: { value: string[]; onChange(v: string[]): void }) {
  const [text, setText] = useState(value.join(", "));
  const [editing, setEditing] = useState(false);
  const shown = editing ? text : value.join(", ");
  const commit = () => {
    setEditing(false);
    onChange(text.split(",").map((s) => s.trim()).filter(Boolean));
  };
  return (
    <label
      style={{ display: "inline-flex", alignItems: "center", gap: 5, flex: "1 1 220px", minWidth: 180 }}
      title="things only one worker may use at a time (a dev server's port, a device), comma-separated; the tasks that need one run one after another"
    >
      one at a time
      <input
        className="wb-auto-input"
        value={shown}
        placeholder="e.g. dev server :1420, android device"
        spellCheck={false}
        onFocus={() => {
          setText(value.join(", "));
          setEditing(true);
        }}
        onChange={(e) => setText(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === "Enter") (e.target as HTMLInputElement).blur();
        }}
        style={{ flex: 1, minWidth: 0 }}
      />
    </label>
  );
}

function Stepper({ value, onChange, title }: { value: number; onChange(n: number): void; title: string }) {
  return (
    <span title={title} style={{ display: "inline-flex", alignItems: "center", gap: 2 }}>
      <button type="button" className="wb-auto-chip" onClick={() => onChange(value - 1)} aria-label="fewer">
        −
      </button>
      <span style={{ minWidth: 18, textAlign: "center", color: "var(--wb-text)" }}>{value}</span>
      <button type="button" className="wb-auto-chip" onClick={() => onChange(value + 1)} aria-label="more">
        +
      </button>
    </span>
  );
}

function PastRuns({ runs, onOpen }: { runs: Run[]; onOpen(id: string): void }) {
  if (!runs.length) return null;
  return (
    <div>
      <div className="wb-auto-heading">past runs</div>
      {runs.map((r) => (
        <button key={r.id} type="button" className="wb-auto-row" onClick={() => onOpen(r.id)} title={r.brief}>
          <span style={{ color: "var(--wb-textFaint)", flex: "0 0 auto" }}>{when(r.started)}</span>
          <span style={{ flex: 1, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", color: "var(--wb-text)" }}>
            {firstLine(r.brief)}
          </span>
          <span style={{ color: "var(--wb-textFaint)", flex: "0 0 auto" }}>
            {r.endReason === "done" ? "finished" : "turned off"} · ${r.spentUsd.toFixed(2)}
          </span>
        </button>
      ))}
    </div>
  );
}

// ── a run ──

const STATE_LOOK: Record<Run["state"], { glyph: string; color: string; label: string }> = {
  running: { glyph: "●", color: "var(--wb-working)", label: "running" },
  paused: { glyph: "‖", color: "var(--wb-needs)", label: "stopped" },
  finishing: { glyph: "◐", color: "var(--wb-working)", label: "finishing" },
  off: { glyph: "○", color: "var(--wb-textFaint)", label: "off" },
};

function RunRoom({ run, snapshot, onBack }: { run: Run; snapshot: RunSnapshot | undefined; onBack?: () => void }) {
  const readOnly = run.state === "off";
  const look = STATE_LOOK[run.state];
  const settings = runSettings(run.settings);
  const [offMenu, setOffMenu] = useState(false);

  return (
    <div style={{ height: "100%", display: "flex", flexDirection: "column", minHeight: 0 }}>
      <div className="wb-auto-header">
        {onBack && (
          <button type="button" className="wb-auto-chip" onClick={onBack} title="back to the start screen">
            ← back
          </button>
        )}
        <span style={{ color: look.color }} title={run.state}>
          {look.glyph} {look.label}
        </span>
        <span style={{ flex: 1, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", color: "var(--wb-textDim2)" }} title={run.brief}>
          {firstLine(run.brief)}
        </span>
        <span style={{ color: "var(--wb-textFaint)" }} title={`workers ${settings.workers}, ceiling ${settings.ceiling}, ${settings.model} · ${settings.effort}`}>
          {settings.model} · {settings.effort} · ${run.spentUsd.toFixed(2)}
          {settings.ignoreLimits ? " · ignoring limits" : ""}
        </span>
        <BrainChip run={run} settings={settings} readOnly={readOnly} />
        {!readOnly && (
          <>
            {run.state === "paused" ? (
              <button type="button" className="wb-auto-btn wb-auto-btn-go" onClick={() => actOnRun(run.id, "continue")} title="carry on: each worker gets its correction, or 'carry on'">
                ▶ continue
              </button>
            ) : (
              <button type="button" className="wb-auto-btn" onClick={() => actOnRun(run.id, "stop")} title="interrupt every worker and start nothing new; what you say meanwhile shapes what Continue sends">
                ■ stop
              </button>
            )}
            <span style={{ position: "relative" }}>
              <button type="button" className="wb-auto-btn wb-auto-btn-off" onClick={() => setOffMenu((v) => !v)}>
                turn off
              </button>
              {offMenu && (
                <TurnOffMenu
                  finishing={run.state === "finishing"}
                  onClose={() => setOffMenu(false)}
                  onPick={(how) => {
                    setOffMenu(false);
                    actOnRun(run.id, how);
                  }}
                />
              )}
            </span>
          </>
        )}
      </div>
      <div style={{ flex: 1, minHeight: 0, display: "flex", gap: 14, padding: "12px 0 0" }}>
        <DecidePanel decisions={snapshot?.decisions ?? []} readOnly={readOnly} />
        <FeedPanel run={run} snapshot={snapshot} readOnly={readOnly} />
      </div>
    </div>
  );
}

function TurnOffMenu({ finishing, onPick, onClose }: { finishing: boolean; onPick(how: "off" | "finish"): void; onClose(): void }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const down = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) onClose();
    };
    const key = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    document.addEventListener("mousedown", down);
    window.addEventListener("keydown", key);
    return () => {
      document.removeEventListener("mousedown", down);
      window.removeEventListener("keydown", key);
    };
  }, [onClose]);
  return (
    <div ref={ref} className="wb-auto-menu">
      {!finishing && (
        <button type="button" onClick={() => onPick("finish")}>
          let the running steps finish
          <span>no new work; the workers finish what they're on, then it turns off</span>
        </button>
      )}
      <button type="button" onClick={() => onPick("off")}>
        stop now
        <span>the run ends; worker sessions stay, unlanded work is listed, never deleted</span>
      </button>
    </div>
  );
}

function DecidePanel({ decisions, readOnly }: { decisions: Decision[]; readOnly: boolean }) {
  return (
    <section className="wb-auto-panel" style={{ flex: "1 1 0" }}>
      <div className="wb-auto-heading">
        decide{decisions.length > 0 && <span style={{ color: "var(--wb-needs)" }}> · {decisions.length}</span>}
      </div>
      <div style={{ flex: 1, minHeight: 0, overflow: "auto", display: "flex", flexDirection: "column", gap: 10, padding: "0 12px 12px" }}>
        {decisions.length === 0 ? (
          <div className="wb-auto-empty">{readOnly ? "nothing was left open" : "nothing to decide right now"}</div>
        ) : (
          decisions.map((d) => <DecisionCard key={d.id} d={d} readOnly={readOnly} />)
        )}
      </div>
    </section>
  );
}

function DecisionCard({ d, readOnly }: { d: Decision; readOnly: boolean }) {
  const [own, setOwn] = useState("");
  const answer = (text: string) => {
    if (!readOnly && text.trim()) answerDecision(d.id, text.trim());
  };
  return (
    <div className="wb-auto-card">
      <div style={{ color: "var(--wb-text)", whiteSpace: "pre-wrap", lineHeight: 1.45 }}>{d.question}</div>
      {d.context && <div style={{ color: "var(--wb-textDim2)", whiteSpace: "pre-wrap", marginTop: 4 }}>{d.context}</div>}
      <div style={{ display: "flex", flexWrap: "wrap", gap: 6, marginTop: 8 }}>
        {d.options.map((o) => (
          <button key={o.label} type="button" className="wb-auto-btn" disabled={readOnly} onClick={() => answer(o.label)} title={o.description}>
            {o.label}
            {d.defaultOption === o.label && <span style={{ color: "var(--wb-textFaint)" }}> (default)</span>}
          </button>
        ))}
      </div>
      {!readOnly && (
        <form
          style={{ display: "flex", gap: 6, marginTop: 8 }}
          onSubmit={(e) => {
            e.preventDefault();
            answer(own);
            setOwn("");
          }}
        >
          <input className="wb-auto-input" value={own} onChange={(e) => setOwn(e.target.value)} placeholder="type your own answer" />
        </form>
      )}
    </div>
  );
}

const AUTHOR_LOOK: Record<Post["author"], { label: string; color: string }> = {
  you: { label: "you", color: "var(--wb-accent)" },
  orchestrator: { label: "run", color: "var(--wb-text)" },
  system: { label: "·", color: "var(--wb-textFaint)" },
};

function FeedPanel({ run, snapshot, readOnly }: { run: Run; snapshot: RunSnapshot | undefined; readOnly: boolean }) {
  const posts = useMemo(() => snapshot?.posts ?? [], [snapshot]);
  const byId = useMemo(() => new Map(posts.map((p) => [p.id, p])), [posts]);
  const [replyTo, setReplyTo] = useState<Post | null>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const atEnd = useRef(true);

  // Follow the newest post while you're at the end of the list.
  useEffect(() => {
    const el = listRef.current;
    if (el && atEnd.current) el.scrollTop = el.scrollHeight;
  }, [posts.length]);

  return (
    <section className="wb-auto-panel" style={{ flex: "1.3 1 0" }}>
      <div className="wb-auto-heading">feed</div>
      <div
        ref={listRef}
        onScroll={(e) => {
          const el = e.currentTarget;
          atEnd.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
        }}
        style={{ flex: 1, minHeight: 0, overflow: "auto", padding: "0 12px 12px", display: "flex", flexDirection: "column", gap: 8 }}
      >
        {!snapshot ? (
          <div className="wb-auto-empty">loading…</div>
        ) : (
          <>
            {snapshot.older && (
              <button type="button" className="wb-auto-link" onClick={() => loadOlderPosts(run.id)}>
                older posts
              </button>
            )}
            {posts.map((p) => (
              <PostRow key={p.id} p={p} quoted={p.replyTo != null ? byId.get(p.replyTo) : undefined} onReply={readOnly ? undefined : () => setReplyTo(p)} />
            ))}
          </>
        )}
      </div>
      {!readOnly && (
        <RunComposer
          draftKey={`auto-run:${run.id}`}
          placeholder={run.state === "paused" ? "stopped — say what should change; Continue sends it" : "tell the run…"}
          sendLabel="send"
          filesAlone
          above={
            replyTo && (
              <div style={{ display: "flex", gap: 8, color: "var(--wb-textDim2)" }}>
                <span style={{ flex: 1, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                  replying to: {firstLine(replyTo.body)}
                </span>
                <button type="button" onClick={() => setReplyTo(null)} title="not a reply">
                  ✕
                </button>
              </div>
            )
          }
          onSend={(text, files) => {
            sayToRun(run.id, text, replyTo?.id ?? null, files);
            setReplyTo(null);
            atEnd.current = true;
          }}
        />
      )}
    </section>
  );
}

function PostRow({ p, quoted, onReply }: { p: Post; quoted?: Post; onReply?: () => void }) {
  const look = AUTHOR_LOOK[p.author];
  const media = p.media as Partial<StoredFile>[];
  return (
    <div className={`wb-auto-post wb-auto-post-${p.author}`}>
      <div style={{ display: "flex", gap: 8, alignItems: "baseline" }}>
        <span style={{ color: look.color }}>{look.label}</span>
        {p.kind === "decided" && <span className="wb-auto-tag">decided — reply to overrule</span>}
        {p.kind === "decision" && <span className="wb-auto-tag">your decision</span>}
        <span style={{ flex: 1 }} />
        <span style={{ color: "var(--wb-textFaint)" }}>{clock(p.at)}</span>
        {onReply && (
          <button type="button" className="wb-auto-link" onClick={onReply}>
            reply
          </button>
        )}
      </div>
      {quoted && <div style={{ color: "var(--wb-textFaint)", borderLeft: "2px solid var(--wb-border)", paddingLeft: 6, margin: "3px 0" }}>{firstLine(quoted.body)}</div>}
      {p.body && <div style={{ whiteSpace: "pre-wrap", lineHeight: 1.45, color: p.author === "system" ? "var(--wb-textDim2)" : "var(--wb-text)" }}>{p.body}</div>}
      {media.length > 0 && (
        <div style={{ display: "flex", flexWrap: "wrap", gap: 6, marginTop: 4 }}>
          {media.map((m, i) =>
            m.thumb ? (
              <img key={m.id ?? i} src={m.thumb} alt={m.name ?? ""} title={m.path} style={{ maxHeight: 120, border: "1px solid var(--wb-border)" }} />
            ) : (
              <span key={m.id ?? i} title={m.path} style={{ color: "var(--wb-textDim2)" }}>
                ▤ {m.name}
              </span>
            ),
          )}
        </div>
      )}
    </div>
  );
}

// ── formatting ──

function firstLine(text: string): string {
  return text.split("\n").find((l) => l.trim())?.trim() ?? "";
}

function when(ms: number): string {
  const d = new Date(ms);
  const today = new Date();
  return d.toDateString() === today.toDateString() ? clock(ms) : d.toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

function clock(ms: number): string {
  return new Date(ms).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });
}
