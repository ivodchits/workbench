// A past run's history (autonomous plan AM6.1), in the decision panel's place once
// the run is off:
//
// - **Board:** every task, what's left first, with its state, its slot and branch
//   (where its work is, when it didn't land), its worker's decisions log, and its
//   transcript, read-only, whether or not the session is still in the dock.
// - **Decisions:** every decision the run put, and how each ended.
// - **Files:** the run folder's report, notebook, logs, plans and improvement
//   reviews.
//
// The feed beside it is the run's feed, with media that's gone from disk shown as
// gone. AM6.4 adds each task's machine; AM7.1 the run's numbers.

import { useEffect, useMemo, useState } from "react";

import "../../theme/autonomous.css";

import { diagnoseRun, fileKey, openHistory, readRunFile, useAutoState } from "../../autonomous/client";
import { DIAGNOSTICS } from "../../autonomous/diagnostics";
import type { RunHistory } from "../../autonomous/history";
import { metricsText } from "../../autonomous/metrics";
import type { Decision, Run, Task } from "../../ipc/autonomous";
import { boardRows, decisionOutcome, fileEntries, type BoardRow } from "./historyView";
import PastTranscript from "./PastTranscript";
import RunMedia from "./RunMedia";

type Tab = "board" | "decisions" | "files" | "numbers";

const TASK_LOOK: Record<Task["state"], { glyph: string; color: string }> = {
  queued: { glyph: "·", color: "var(--wb-textFaint)" },
  running: { glyph: "●", color: "var(--wb-working)" },
  blocked: { glyph: "‖", color: "var(--wb-needs)" },
  landing: { glyph: "◐", color: "var(--wb-working)" },
  landed: { glyph: "✓", color: "var(--wb-accent)" },
  dropped: { glyph: "–", color: "var(--wb-textFaint)" },
  failed: { glyph: "✕", color: "var(--wb-needs)" },
};

const KIND_WORD: Record<Decision["kind"], string> = {
  worker_question: "a worker asked",
  ask: "the run asked",
  next_task: "the next task",
  overrule_followup: "after an overrule",
  permission: "permission",
  landing: "landing",
  machine: "a machine",
};

const when = (ms: number) => new Date(ms).toLocaleString(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });

export default function History({ run, tasks, gone }: { run: Run; tasks: Task[]; gone: ReadonlySet<string> }) {
  const auto = useAutoState();
  const history = auto.histories[run.id];
  const [tab, setTab] = useState<Tab>("board");
  const [transcript, setTranscript] = useState<{ id: string; title: string; machine: { id: string; name: string } | null } | null>(null);
  useEffect(() => {
    openHistory(run.id);
    setTranscript(null);
  }, [run.id]);

  return (
    <section className="wb-auto-panel" style={{ flex: "1 1 0" }}>
      <div className="wb-auto-heading">history</div>
      <div className="wb-auto-tabs" role="tablist">
        {(["board", "decisions", "files", "numbers"] as const).map((t) => (
          <button
            key={t}
            type="button"
            role="tab"
            aria-selected={t === tab}
            className={`wb-auto-tab${t === tab ? " wb-auto-tab-on" : ""}`}
            onClick={() => {
              setTab(t);
              setTranscript(null);
            }}
          >
            <span className="wb-auto-tab-label">{t}</span>
            {t === "board" && <span style={{ color: "var(--wb-textFaint)" }}> {tasks.length}</span>}
            {t === "decisions" && history && <span style={{ color: "var(--wb-textFaint)" }}> {history.decisions.length}</span>}
          </button>
        ))}
      </div>
      {transcript ? (
        <PastTranscript sessionId={transcript.id} title={transcript.title} machine={transcript.machine} onClose={() => setTranscript(null)} />
      ) : (
        <div style={{ flex: 1, minHeight: 0, overflow: "auto", display: "flex", flexDirection: "column", gap: 8, padding: "0 12px 12px" }}>
          {tab === "board" && <Board run={run} tasks={tasks} history={history} onTranscript={(id, title, machine) => setTranscript({ id, title, machine })} />}
          {tab === "decisions" && <Decisions history={history} tasks={tasks} gone={gone} />}
          {tab === "files" && <Files run={run} tasks={tasks} history={history} />}
          {tab === "numbers" && <Numbers history={history} />}
        </div>
      )}
    </section>
  );
}

function Board({
  run,
  tasks,
  history,
  onTranscript,
}: {
  run: Run;
  tasks: Task[];
  history: RunHistory | undefined;
  onTranscript(id: string, title: string, machine: { id: string; name: string } | null): void;
}) {
  const rows = useMemo(() => boardRows(tasks, history), [tasks, history]);
  if (!rows.length) return <div className="wb-auto-empty">the run had no tasks</div>;
  return (
    <>
      {rows.map((r) => (
        <BoardCard
          key={r.task.id}
          run={run}
          row={r}
          onTranscript={() => r.transcript && onTranscript(r.transcript, r.task.title, r.machineId ? { id: r.machineId, name: r.machine ?? "another machine" } : null)}
        />
      ))}
    </>
  );
}

function BoardCard({ run, row, onTranscript }: { run: Run; row: BoardRow; onTranscript(): void }) {
  const { task } = row;
  const look = TASK_LOOK[task.state];
  const [log, setLog] = useState(false);
  return (
    <div className="wb-auto-card">
      <div style={{ display: "flex", gap: 8, alignItems: "baseline", minWidth: 0 }}>
        <span style={{ color: look.color, flex: "0 0 auto" }} title={task.state}>
          {look.glyph}
        </span>
        <span style={{ flex: 1, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", color: "var(--wb-text)" }} title={task.title}>
          {task.title}
        </span>
        {row.machine && (
          <span className={`wb-auto-tag wb-auto-tag-machine${row.machineId ? " wb-auto-tag-away" : ""}`} title={`ran on ${row.machine}${row.machineId ? "" : " (home)"}`}>
            @{row.machine}
          </span>
        )}
        <span className="wb-auto-tag" title="where the task came from">
          {task.source}
        </span>
        <span style={{ color: "var(--wb-textFaint)", flex: "0 0 auto" }}>{task.state}</span>
      </div>
      <div style={{ marginTop: 4, color: "var(--wb-textFaint)", fontSize: 11, lineHeight: 1.5 }}>
        {task.started ? `${when(task.started)}${task.ended ? ` → ${when(task.ended)}` : ""}` : "never started"}
        {task.model && ` · ${task.model}${task.effort ? ` · ${task.effort}` : ""}`}
        {task.slot && !row.where && ` · ${task.slot}`}
      </div>
      {row.where && (
        <div style={{ marginTop: 4, color: "var(--wb-textDim2)", fontSize: 11 }} title="nothing was deleted: the work is still there">
          its work is on {row.where}
        </div>
      )}
      {(row.transcript || row.log) && (
        <div style={{ display: "flex", gap: 12, marginTop: 6 }}>
          {row.transcript && (
            <button type="button" className="wb-auto-link" onClick={onTranscript} title={row.open ? "its session is still in the dock" : "its session was closed; the transcript is still on disk"}>
              transcript
            </button>
          )}
          {row.log && (
            <button type="button" className="wb-auto-link" onClick={() => setLog((v) => !v)} title="what its worker's shepherd settled on its own">
              {log ? "hide the decisions log" : "decisions log"}
            </button>
          )}
        </div>
      )}
      {log && row.log && <RunFile run={run} name={row.log} />}
    </div>
  );
}

function Decisions({ history, tasks, gone }: { history: RunHistory | undefined; tasks: Task[]; gone: ReadonlySet<string> }) {
  if (!history) return <div className="wb-auto-empty">loading…</div>;
  if (!history.decisions.length) return <div className="wb-auto-empty">the run put no decisions</div>;
  return (
    <>
      {history.decisions.map((d) => {
        const task = tasks.find((t) => t.id === d.taskId);
        return (
          <div key={d.id} className="wb-auto-card">
            <div style={{ display: "flex", gap: 8, alignItems: "baseline", marginBottom: 4, color: "var(--wb-textFaint)", fontSize: 10.5 }}>
              <span className="wb-auto-tag">{KIND_WORD[d.kind]}</span>
              {task && <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", minWidth: 0 }}>{task.title}</span>}
              <span style={{ flex: 1 }} />
              <span style={{ whiteSpace: "nowrap" }}>{when(d.created)}</span>
            </div>
            <div className="wb-auto-text" style={{ color: "var(--wb-text)", whiteSpace: "pre-wrap", lineHeight: 1.45 }}>{d.question}</div>
            {d.context && <div className="wb-auto-text" style={{ color: "var(--wb-textDim2)", whiteSpace: "pre-wrap", marginTop: 4, lineHeight: 1.45, maxHeight: 160, overflow: "auto" }}>{d.context}</div>}
            <RunMedia media={d.media} gone={gone} />
            <div style={{ marginTop: 6, color: d.state === "answered" ? "var(--wb-accent)" : "var(--wb-textDim2)", whiteSpace: "pre-wrap" }}>
              {decisionOutcome(d)}
              {d.answered && <span style={{ color: "var(--wb-textFaint)" }}> · {when(d.answered)}</span>}
            </div>
          </div>
        );
      })}
    </>
  );
}

function Files({ run, tasks, history }: { run: Run; tasks: Task[]; history: RunHistory | undefined }) {
  const entries = useMemo(() => fileEntries(history?.files ?? [], tasks), [history, tasks]);
  const [open, setOpen] = useState<string | null>(() => (history?.files.includes("report.md") ? "report.md" : null));
  if (!history) return <div className="wb-auto-empty">loading…</div>;
  // Everything about the run in one file, for finding out what went wrong (AM7.7).
  const diagnose = (
    <button
      type="button"
      className="wb-auto-link"
      style={{ marginBottom: 6 }}
      onClick={() => {
        diagnoseRun(run.id);
        setOpen(DIAGNOSTICS);
      }}
      title="write the run's tasks, decisions, feed, events, Workbench's own trace and the app log's lines from its time into diagnostics.md"
    >
      {history.files.includes(DIAGNOSTICS) ? "write the diagnostics again" : "write diagnostics"}
    </button>
  );
  if (!entries.length)
    return (
      <>
        {diagnose}
        <div className="wb-auto-empty">the run's folder is empty</div>
      </>
    );
  return (
    <>
      {diagnose}
      {entries.map((f) => (
        <div key={f.name}>
          <button type="button" className="wb-auto-row" onClick={() => setOpen((o) => (o === f.name ? null : f.name))} title={f.name}>
            <span style={{ color: "var(--wb-textFaint)", flex: "0 0 auto" }}>{open === f.name ? "▾" : "▸"}</span>
            <span style={{ flex: 1, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", color: "var(--wb-text)" }}>{f.label}</span>
          </button>
          {open === f.name && <RunFile run={run} name={f.name} />}
        </div>
      ))}
    </>
  );
}

/** The run's numbers (AM7.1): what to measure before trusting it. */
function Numbers({ history }: { history: RunHistory | undefined }) {
  if (!history) return <div className="wb-auto-empty">loading…</div>;
  // A Duck from before AM7.1 sends none.
  if (!history.metrics) return <div className="wb-auto-empty">no numbers for this run</div>;
  return <div style={{ whiteSpace: "pre-wrap", lineHeight: 1.55, color: "var(--wb-textDim2)", userSelect: "text" }}>{metricsText(history.metrics)}</div>;
}

/** A run file's text, read when shown. */
function RunFile({ run, name }: { run: Run; name: string }) {
  const text = useAutoState().files[fileKey(run.id, name)];
  useEffect(() => readRunFile(run.id, name), [run.id, name]);
  return (
    <div
      style={{
        marginTop: 6,
        padding: "8px 10px",
        border: "1px solid var(--wb-border)",
        whiteSpace: "pre-wrap",
        lineHeight: 1.45,
        color: text == null ? "var(--wb-textFaint)" : "var(--wb-textDim2)",
        maxHeight: 420,
        overflow: "auto",
        userSelect: "text",
      }}
    >
      {text === undefined ? "loading…" : text === null ? "the file isn't there any more" : text}
    </div>
  );
}
