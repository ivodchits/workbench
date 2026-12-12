// Plan the Run (autonomous plan AM8.1): the desktop's screen of a project's plan.
// The planner's proposals by how they fit beside what's open (runs alongside you
// now / waits for an open session / needs your word); a task opens for your note
// to its worker and a thread with the planner about it. On the right: the talk,
// what the planner read, and the brief the run will start from. Start the run at
// the bottom. The plan is Duck's (`src/autonomous/planner.ts`): the office shows
// the same one.

import { useEffect, useState, type ReactNode } from "react";

import {
  askAboutTask,
  discardPlan,
  editPlanTask,
  pickLane,
  replan,
  sayToPlanner,
} from "../../autonomous/client";
import { LANES, pickedWords, planBrief, type Plan, type PlanLane, type PlanTask } from "../../autonomous/plan";
import { flash } from "../../util/flash";
import RunComposer from "./RunComposer";

const LANE_COLOR: Record<PlanLane, string> = { now: "var(--wb-done)", after: "var(--wb-working)", ask: "var(--wb-needs)" };

const STATUS: Record<Plan["state"], { glyph: string; color: string; words: string }> = {
  starting: { glyph: "◐", color: "var(--wb-working)", words: "starting…" },
  thinking: { glyph: "◐", color: "var(--wb-working)", words: "thinking…" },
  ready: { glyph: "○", color: "var(--wb-done)", words: "ready" },
  failed: { glyph: "●", color: "var(--wb-needs)", words: "stopped" },
};

type Tab = "talk" | "read" | "brief";

interface Props {
  plan: Plan;
  projectName: string;
  /** The start screen, the plan kept. */
  onBack(): void;
  /** Start the run from the plan. */
  onStart(): void;
  /** The run's settings line and "turn off when done", under the list. */
  settings: ReactNode;
}

export default function PlanScreen({ plan, projectName, onBack, onStart, settings }: Props) {
  const [open, setOpen] = useState<string | null>(null);
  const [tab, setTab] = useState<Tab>("talk");
  const status = STATUS[plan.state];
  const busy = plan.state === "thinking" || plan.state === "starting";
  const picked = plan.tasks.filter((t) => t.picked).length;

  return (
    <div style={{ height: "100%", display: "flex", flexDirection: "column", minHeight: 0 }}>
      <div className="wb-auto-header" style={{ flexWrap: "wrap" }}>
        <button type="button" className="wb-auto-chip" onClick={onBack} title="the start screen; the plan stays open">
          ← start screen
        </button>
        <span style={{ fontSize: 13 }}>
          <span style={{ color: "var(--wb-accent)" }}>◆</span> plan the run · {projectName}
        </span>
        <span style={{ flex: 1 }} />
        <span style={{ color: "var(--wb-textDim2)" }} title={plan.session ? "the planner's session is on the rail" : undefined}>
          <span style={{ color: status.color }}>{status.glyph}</span> planner · {status.words}
        </span>
        <button type="button" className="wb-auto-chip" disabled={busy || !plan.session} onClick={() => replan(plan.projectId)} title="look at the open sessions again and redo the list">
          re-plan
        </button>
        <button type="button" className="wb-auto-link" onClick={() => discardPlan(plan.projectId)} title="close the plan and its planner session">
          discard
        </button>
      </div>

      <div style={{ flex: 1, minHeight: 0, overflow: "auto" }}>
        <div className="wb-plan-cols">
          <div className="wb-plan-main">
            {plan.error && (
              <div className="wb-plan-error">
                {plan.error} Say something to the planner to try again, or re-plan.
              </div>
            )}
            {plan.tasks.length === 0 ? (
              <div className="wb-auto-empty" style={{ lineHeight: 1.6 }}>
                {busy
                  ? "The planner is reading the git log, your open sessions and the last run. Its proposals show here; it takes a few minutes."
                  : "No tasks yet. Tell the planner what you want on the right."}
              </div>
            ) : (
              <div style={{ color: "var(--wb-textDim2)", lineHeight: 1.55 }}>
                Pick what goes in the run. Open a task to leave a note for its worker or ask the planner about it.
              </div>
            )}
            {LANES.map((lane) => {
              const tasks = plan.tasks.filter((t) => t.lane === lane.key);
              if (!tasks.length) return null;
              const all = tasks.every((t) => t.picked);
              return (
                <div key={lane.key} style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                  <div className="wb-plan-lane">
                    <span style={{ color: LANE_COLOR[lane.key] }}>{lane.glyph}</span>
                    <span className="wb-auto-heading" style={{ padding: 0 }}>
                      {lane.title}
                    </span>
                    <span style={{ color: "var(--wb-textFaint)" }}>{lane.sub}</span>
                    <span style={{ flex: 1 }} />
                    <button type="button" className="wb-auto-link" onClick={() => pickLane(plan.projectId, lane.key, !all)}>
                      {all ? "pick none" : "pick all"}
                    </button>
                  </div>
                  {tasks.map((t) => (
                    <TaskCard
                      key={t.id}
                      plan={plan}
                      task={t}
                      open={open === t.id}
                      onOpen={() => setOpen(open === t.id ? null : t.id)}
                    />
                  ))}
                </div>
              );
            })}
          </div>

          <div className="wb-plan-side wb-auto-panel">
            <div style={{ display: "flex", borderBottom: "1px solid var(--wb-border)" }}>
              {(
                [
                  ["talk", "talk"],
                  ["read", "what it read"],
                  ["brief", "brief"],
                ] as const
              ).map(([k, label]) => (
                <button key={k} type="button" className={`wb-plan-tab${tab === k ? " on" : ""}`} onClick={() => setTab(k)}>
                  {label}
                </button>
              ))}
            </div>
            {tab === "talk" && <Talk plan={plan} busy={busy} />}
            {tab === "read" && <WhatItRead plan={plan} />}
            {tab === "brief" && (
              <div style={{ padding: 12, display: "flex", flexDirection: "column", gap: 8 }}>
                <div style={{ color: "var(--wb-textDim2)", lineHeight: 1.5 }}>
                  What the orchestrator starts from. The picked tasks that can run now are on its board from the start, as yours, in this order.
                </div>
                <pre className="wb-plan-brief">{planBrief(plan)}</pre>
              </div>
            )}
          </div>
        </div>
      </div>

      <div className="wb-plan-bar">
        <span style={{ fontSize: 13 }}>
          <span style={{ color: "var(--wb-accent)" }}>{picked}</span> picked
        </span>
        <span style={{ color: "var(--wb-textDim2)" }}>{pickedWords(plan)}</span>
        <span style={{ flex: 1 }} />
        {settings}
        <button
          type="button"
          className="wb-auto-btn wb-auto-btn-go"
          disabled={busy || picked === 0}
          onClick={onStart}
          title={busy ? "the planner is still thinking" : picked === 0 ? "pick at least one task" : "start the run with the picked tasks"}
        >
          start the run ▸
        </button>
      </div>
    </div>
  );
}

function TaskCard({ plan, task: t, open, onOpen }: { plan: Plan; task: PlanTask; open: boolean; onOpen(): void }) {
  const [note, setNote] = useState(t.note);
  const [ask, setAsk] = useState("");
  // Another surface (the office) changed the note: show it unless you're typing.
  const [typing, setTyping] = useState(false);
  useEffect(() => {
    if (!typing) setNote(t.note);
  }, [t.note, typing]);
  const thinkingHere = plan.asking === t.id && plan.state === "thinking";
  const send = (text: string) => {
    if (!text.trim()) return;
    askAboutTask(plan.projectId, t.id, text);
    setAsk("");
  };
  const commitNote = () => {
    setTyping(false);
    if (note !== t.note) editPlanTask(plan.projectId, t.id, { note });
  };
  const lane = LANE_COLOR[t.lane];

  return (
    <div className={`wb-plan-card${t.picked ? " picked" : ""}${open ? " open" : ""}`}>
      <div style={{ display: "flex", alignItems: "flex-start", gap: 12, padding: "10px 12px" }}>
        <input
          type="checkbox"
          checked={t.picked}
          onChange={(e) => editPlanTask(plan.projectId, t.id, { picked: e.target.checked })}
          aria-label={`pick ${t.title}`}
          style={{ marginTop: 3 }}
        />
        <button type="button" className="wb-plan-head" onClick={onOpen}>
          <span style={{ display: "flex", alignItems: "baseline", gap: 10, flexWrap: "wrap" }}>
            <span style={{ fontSize: 13, color: "var(--wb-text)" }}>{t.title}</span>
            <span className="wb-plan-tag">{t.size}</span>
            {t.yours && <span className="wb-plan-tag" style={{ color: "var(--wb-accent)" }}>yours</span>}
            {t.note.trim() && <span style={{ color: "var(--wb-accent)", fontSize: 10.5 }}>✎ note</span>}
            {t.thread.length > 0 && <span style={{ color: "var(--wb-accent)", fontSize: 10.5 }}>↳ {t.thread.length}</span>}
          </span>
          {t.why && <span style={{ color: "var(--wb-textDim2)", lineHeight: 1.5 }}>{t.why}</span>}
          <span style={{ fontSize: 11 }}>
            <span style={{ color: lane }}>{t.lane === "now" ? "clear of open sessions" : t.waitsFor || (t.lane === "after" ? "waits for an open session" : "needs your word")}</span>
            {t.touches.length > 0 && <span style={{ color: "var(--wb-textFaint)" }}> · {t.touches.join(", ")}</span>}
          </span>
        </button>
        <span style={{ color: "var(--wb-textFaint)" }}>{open ? "▾" : "▸"}</span>
      </div>
      {open && (
        <div className="wb-plan-body">
          {t.body && <div style={{ color: "var(--wb-textDim2)", lineHeight: 1.6, whiteSpace: "pre-wrap", userSelect: "text" }}>{t.body}</div>}
          <label style={{ display: "flex", flexDirection: "column", gap: 5, color: "var(--wb-textFaint)", fontSize: 11 }}>
            note for the worker
            <textarea
              className="wb-auto-input wb-plan-field"
              rows={2}
              value={note}
              placeholder="e.g. keep it to one component, no new dependencies"
              onFocus={() => setTyping(true)}
              onChange={(e) => setNote(e.target.value)}
              onBlur={commitNote}
            />
          </label>
          {t.thread.map((m, i) => (
            <div key={i} style={{ display: "flex", gap: 8, lineHeight: 1.5 }}>
              <span style={{ color: m.who === "you" ? "var(--wb-accent)" : "var(--wb-done)", flex: "0 0 auto" }}>{m.who}</span>
              <span style={{ whiteSpace: "pre-wrap", userSelect: "text" }}>{m.text}</span>
            </div>
          ))}
          {thinkingHere && <div style={{ color: "var(--wb-working)" }}>◐ the planner is answering…</div>}
          <div style={{ display: "flex", gap: 6 }}>
            <input
              className="wb-auto-input wb-plan-field"
              style={{ flex: 1, minWidth: 0 }}
              value={ask}
              placeholder="ask the planner about this task, or tell it to change it"
              onChange={(e) => setAsk(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.nativeEvent.isComposing) send(ask);
              }}
            />
            <button type="button" className="wb-auto-btn" disabled={!ask.trim()} onClick={() => send(ask)}>
              ask
            </button>
          </div>
          <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
            {["split it", "make it smaller", "what could go wrong?"].map((q) => (
              <button key={q} type="button" className="wb-auto-chip" onClick={() => send(q)}>
                {q}
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

const QUICK = ["more like these", "only small tasks", "what did you leave out?"];

function Talk({ plan, busy }: { plan: Plan; busy: boolean }) {
  return (
    <div style={{ display: "flex", flexDirection: "column", minHeight: 0 }}>
      <div style={{ padding: 12, display: "flex", flexDirection: "column", gap: 12 }}>
        {plan.talk.length === 0 && <div className="wb-auto-empty">Tell the planner what you want from the run, or what to leave alone.</div>}
        {plan.talk.map((m, i) => (
          <div key={i} style={{ display: "flex", flexDirection: "column", gap: 3, lineHeight: 1.55 }}>
            <span style={{ color: m.who === "you" ? "var(--wb-accent)" : "var(--wb-done)", fontSize: 11 }}>{m.who}</span>
            <span style={{ whiteSpace: "pre-wrap", userSelect: "text" }}>{m.text}</span>
          </div>
        ))}
        {busy && plan.asking === null && <div style={{ color: "var(--wb-working)" }}>◐ the planner is thinking…</div>}
        <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
          {QUICK.map((q) => (
            <button key={q} type="button" className="wb-auto-chip" disabled={!plan.session} onClick={() => sayToPlanner(plan.projectId, q)}>
              {q}
            </button>
          ))}
        </div>
      </div>
      <RunComposer
        draftKey={`plan:${plan.projectId}`}
        placeholder="tell the planner what you want, or add a task of your own"
        sendLabel="send"
        hint="words only"
        disabled={!plan.session}
        onSend={(text, files) => {
          if (files.length) {
            flash("the planner takes words only: describe the picture instead");
            return false;
          }
          sayToPlanner(plan.projectId, text);
        }}
      />
    </div>
  );
}

function WhatItRead({ plan }: { plan: Plan }) {
  const c = plan.context;
  const row = (key: string, glyph: string, color: string, main: string, sub: string) => (
    <div key={key} style={{ display: "flex", gap: 8, lineHeight: 1.5 }}>
      <span style={{ color, flex: "0 0 auto" }}>{glyph}</span>
      <span style={{ minWidth: 0 }}>
        {main} <span style={{ color: "var(--wb-textDim2)" }}>{sub}</span>
      </span>
    </div>
  );
  const PHASE: Record<string, string> = { working: "var(--wb-working)", needs_you: "var(--wb-needs)" };
  return (
    <div style={{ padding: 12, display: "flex", flexDirection: "column", gap: 16, userSelect: "text" }}>
      <div>
        <div className="wb-auto-heading" style={{ padding: "0 0 6px" }}>open sessions</div>
        {c.sessions.length ? c.sessions.map((s, i) => row(`s${i}`, s.phase === "working" ? "◐" : "○", PHASE[s.phase] ?? "var(--wb-done)", s.title, `${s.phase} · ${s.where}`)) : <div className="wb-auto-empty">none</div>}
      </div>
      <div>
        <div className="wb-auto-heading" style={{ padding: "0 0 6px" }}>recent commits</div>
        {c.commits.slice(0, 8).map((x) => row(x.short, "·", "var(--wb-textFaint)", x.short, x.subject))}
        {c.commits.length > 8 && <div style={{ color: "var(--wb-textFaint)" }}>+ {c.commits.length - 8} more</div>}
      </div>
      <div>
        <div className="wb-auto-heading" style={{ padding: "0 0 6px" }}>also</div>
        {row("dirty", "✓", "var(--wb-accent)", "uncommitted in the root", c.dirty.length ? c.dirty.slice(0, 6).join(", ") + (c.dirty.length > 6 ? ` +${c.dirty.length - 6}` : "") : "nothing")}
        {row("last", "✓", "var(--wb-accent)", "the last run", c.lastRun ?? "none")}
        {row("code", "✓", "var(--wb-accent)", "the code, plans and TODOs", "as the planner chose to read them")}
      </div>
    </div>
  );
}
