// The control room (autonomous plan AM1.2): what a project in autonomous mode shows
// in place of the dock. Before a run, the start screen: one prompt box, the "turn
// off when done" checkbox, the settings line and the past runs. During a run, two
// panels under a header with Stop / Continue and Turn Off, and the now strip
// (`NowStrip.tsx`, AM4.3) of what it's on: Decide on the left, the Feed on the right. A past run opens read-only in the same panels.
//
// The decision panel (`DecisionPanel.tsx`, AM4.1) and the feed (`Feed.tsx`, AM4.2)
// are their own. A past run shows its history (`History.tsx`, AM6.1) in the
// decision panel's place: the board, every decision, the run's files and its
// workers' transcripts.

import { useEffect, useMemo, useRef, useState } from "react";

import "../../theme/autonomous.css";

import type { StoredFile } from "../../ipc/assistant";
import type { Run } from "../../ipc/autonomous";
import {
  actOnRun,
  beginPlan,
  liveRunOf,
  openRun,
  runsOf,
  setRunSettings,
  startPlannedRun,
  startRun,
  useAutoState,
  type RunSnapshot,
} from "../../autonomous/client";
import { DEFAULT_SETTINGS, runSettings, type RunSettings } from "../../autonomous/settings";
import { leaveAutoMode } from "../../state/autoMode";
import { setDraft, useDraft } from "../../state/composer";
import { flash } from "../../util/flash";
import BrainChip from "./BrainChip";
import DecisionPanel from "./DecisionPanel";
import Feed from "./Feed";
import History from "./History";
import NowStrip from "./NowStrip";
import PlanScreen from "./PlanScreen";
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
  // The start screen's choices, shared with the plan's (AM8.1).
  const [stopWhenDone, setStopWhenDone] = useState(true);
  const [settings, setSettings] = useState<RunSettings>(DEFAULT_SETTINGS);
  /** The plan put aside for the start screen. */
  const [planAside, setPlanAside] = useState(false);
  const plan = auto.plans[projectId];
  useEffect(() => {
    setViewing(null);
    setPlanAside(false);
  }, [projectId]);
  useEffect(() => {
    if (!plan) setPlanAside(false);
  }, [plan]);

  const run = live ?? past;
  if (run) {
    return <RunRoom run={run} snapshot={auto.snapshots[run.id]} onBack={past && !live ? () => setViewing(null) : undefined} />;
  }
  if (plan && !planAside) {
    return (
      <PlanScreen
        plan={plan}
        projectName={projectName}
        onBack={() => setPlanAside(true)}
        onStart={() => {
          if (!auto.ready) {
            flash("autonomous mode isn't connected to Duck yet");
            return;
          }
          startPlannedRun(projectId, stopWhenDone, settings);
        }}
        settings={
          <>
            <SettingsLine settings={settings} onChange={setSettings} compact />
            <StopBox checked={stopWhenDone} onChange={setStopWhenDone} />
          </>
        }
      />
    );
  }
  return (
    <StartScreen
      projectId={projectId}
      projectName={projectName}
      stopWhenDone={stopWhenDone}
      setStopWhenDone={setStopWhenDone}
      settings={settings}
      setSettings={setSettings}
      planOpen={Boolean(plan)}
      onPlan={() => setPlanAside(false)}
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

function StopBox({ checked, onChange }: { checked: boolean; onChange(v: boolean): void }) {
  return (
    <label style={{ display: "inline-flex", alignItems: "center", gap: 6, color: "var(--wb-textDim2)", cursor: "pointer", whiteSpace: "nowrap" }}>
      <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} />
      turn off when everything asked is done
    </label>
  );
}

function StartScreen({
  projectId,
  projectName,
  ready,
  past,
  onOpen,
  stopWhenDone,
  setStopWhenDone,
  settings,
  setSettings,
  planOpen,
  onPlan,
}: {
  projectId: string;
  projectName: string;
  ready: boolean;
  past: Run[];
  onOpen(id: string): void;
  stopWhenDone: boolean;
  setStopWhenDone(v: boolean): void;
  settings: RunSettings;
  setSettings(s: RunSettings): void;
  /** A plan is open, put aside. */
  planOpen: boolean;
  /** Back to the plan (open, or just begun). */
  onPlan(): void;
}) {
  const draftKey = `auto:${projectId}`;
  const goal = useDraft(draftKey);
  const plan = () => {
    if (!ready) {
      flash("autonomous mode isn't connected to Duck yet");
      return;
    }
    if (planOpen) {
      onPlan();
      return;
    }
    // What you typed is the planner's goal.
    beginPlan(projectId, goal.trim());
    setDraft(draftKey, "");
    onPlan();
  };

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
            draftKey={draftKey}
            placeholder="what should the run do?"
            sendLabel="start"
            onSend={start}
            autoFocus
            minRows={5}
            bar={<StopBox checked={stopWhenDone} onChange={setStopWhenDone} />}
          />
        </div>

        <div className="wb-plan-offer">
          <div style={{ flex: 1, display: "flex", flexDirection: "column", gap: 4 }}>
            <span style={{ color: "var(--wb-text)", fontSize: 13 }}>
              {planOpen ? "A plan for this project is open." : "Not sure what fits beside your open sessions?"}
            </span>
            <span style={{ color: "var(--wb-textDim2)", lineHeight: 1.5 }}>
              {planOpen
                ? "Its planner keeps your picks, notes and talk until you start the run or discard it."
                : "A planner reads the git log, your open sessions and the last run, then proposes tasks that won't collide with them. What you typed above goes to it as the goal."}
            </span>
          </div>
          <button type="button" className="wb-auto-btn" style={{ padding: "8px 16px", color: "var(--wb-text)", borderColor: "var(--wb-borderActive)" }} onClick={plan}>
            {planOpen ? "back to the plan ▸" : "plan the run ▸"}
          </button>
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

function SettingsLine({ settings, onChange, compact }: { settings: RunSettings; onChange(s: RunSettings): void; compact?: boolean }) {
  const patch = (p: Partial<RunSettings>) => onChange(runSettings({ ...settings, ...p }));
  if (compact)
    return (
      <span style={{ display: "inline-flex", alignItems: "center", gap: 12, color: "var(--wb-textDim2)" }}>
        <span>
          workers <Stepper value={settings.workers} onChange={(n) => patch({ workers: n })} title="workers for the work the run chooses" />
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
      </span>
    );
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
  // A past run's media that's gone from disk (its history says, AM6.1).
  const auto = useAutoState();
  const goneIds = auto.histories[run.id]?.gone;
  // The task whose posts alone the feed shows; the now strip and the feed's tags
  // both pick it.
  const [about, setAbout] = useState<string | null>(null);
  useEffect(() => setAbout(null), [run.id]);
  const gone = useMemo(() => new Set(goneIds ?? []), [goneIds]);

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
        </span>
        <button
          type="button"
          className="wb-auto-chip"
          disabled={readOnly}
          onClick={() => setRunSettings(run.id, { ignoreLimits: !settings.ignoreLimits })}
          title={
            settings.ignoreLimits
              ? "ignoring the usual limits: the run pauses at 95% of the 5-hour window or the week. Click to keep to the usual 90% / 85%."
              : "the run pauses at 90% of the 5-hour window or 85% of the week. Click to go on to 95% of both."
          }
        >
          {settings.ignoreLimits ? "limits: 95%" : "limits: usual"}
        </button>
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
      {!readOnly && <NowStrip run={run} snapshot={snapshot} names={auto.machines[run.id]?.names} about={about} onAbout={setAbout} />}
      <div style={{ flex: 1, minHeight: 0, display: "flex", gap: 14, padding: "12px 0 0" }}>
        {readOnly ? (
          <History run={run} tasks={snapshot?.tasks ?? []} gone={gone} />
        ) : (
          <DecisionPanel run={run} decisions={snapshot?.decisions ?? []} tasks={snapshot?.tasks ?? []} readOnly={readOnly} />
        )}
        <Feed run={run} snapshot={snapshot} readOnly={readOnly} gone={gone} about={about} onAbout={setAbout} />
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
