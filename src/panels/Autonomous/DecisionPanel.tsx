// The decision panel (autonomous plan AM4.1): every decision waiting on you, in one
// place, answerable in one click or one line.
//
// - **Tabs:** all, then one per task (its worker's) or the run itself, each with
//   its count.
// - **Cards:** the question and its context, what the worker showed for it (the
//   transcript's media viewer), the options with the default marked ("started"
//   for a next-task decision, whose default runs already), "type your own", who is
//   waiting and for how long, and when the default applies by itself.
//
// An answer goes back to where the decision came from (`autonomous/decisions.ts`):
// a worker's own question to its prompt, the orchestrator's asks to it as events.
// Answered, a decision leaves the panel and is recorded in the feed.

import { useEffect, useMemo, useRef, useState } from "react";

import "../../theme/autonomous.css";
import "../../theme/transcript.css";

import { answerDecision } from "../../autonomous/client";
import type { StoredFile } from "../../ipc/assistant";
import type { Decision, Run, Task } from "../../ipc/autonomous";
import { openPath, revealPath } from "../../ipc/os";
import { useRegistry } from "../../state/registry";
import { attachMediaViewer, mediaStrip, type MediaRef } from "../../transcript/media";
import { ALL_TAB, decisionTabs, minutesWords, refOfFile, RUN_TAB } from "./decisionView";
import { flash } from "../../util/flash";


const KIND_WORD: Record<Decision["kind"], string> = {
  worker_question: "a worker asks",
  ask: "the orchestrator asks",
  next_task: "the next task",
  overrule_followup: "the started work",
  permission: "permission",
  landing: "landing",
};

/** Re-render every `ms` (the waiting times and countdowns). */
function useTick(ms: number): number {
  const [t, setT] = useState(() => Date.now());
  useEffect(() => {
    const i = setInterval(() => setT(Date.now()), ms);
    return () => clearInterval(i);
  }, [ms]);
  return t;
}

const clock = (ms: number) => new Date(ms).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });

export default function DecisionPanel({ run, decisions, tasks, readOnly }: { run: Run; decisions: Decision[]; tasks: Task[]; readOnly: boolean }) {
  const [tab, setTab] = useState(ALL_TAB);
  const tabs = useMemo(() => decisionTabs(decisions, tasks), [decisions, tasks]);
  // A tab whose last decision was answered goes; back to all.
  const current = tabs.some((t) => t.id === tab) ? tab : ALL_TAB;
  const shown = current === ALL_TAB ? decisions : decisions.filter((d) => (d.taskId ?? RUN_TAB) === current);
  const now = useTick(30_000);

  return (
    <section className="wb-auto-panel" style={{ flex: "1 1 0" }}>
      <div className="wb-auto-heading">
        decide{decisions.length > 0 && <span style={{ color: "var(--wb-needs)" }}> · {decisions.length}</span>}
      </div>
      {tabs.length > 2 && (
        <div className="wb-auto-tabs" role="tablist">
          {tabs.map((t) => (
            <button
              key={t.id}
              type="button"
              role="tab"
              aria-selected={t.id === current}
              className={`wb-auto-tab${t.id === current ? " wb-auto-tab-on" : ""}`}
              onClick={() => setTab(t.id)}
              title={t.id === ALL_TAB ? "every decision waiting on you" : t.id === RUN_TAB ? "decisions about the run, not one task" : `decisions for "${t.label}"`}
            >
              <span className="wb-auto-tab-label">{t.label}</span> <span style={{ color: "var(--wb-needs)" }}>{t.count}</span>
            </button>
          ))}
        </div>
      )}
      <div style={{ flex: 1, minHeight: 0, overflow: "auto", display: "flex", flexDirection: "column", gap: 10, padding: "0 12px 12px" }}>
        {shown.length === 0 ? (
          <div className="wb-auto-empty">{readOnly ? "nothing was left open" : "nothing to decide right now"}</div>
        ) : (
          shown.map((d) => <DecisionCard key={d.id} d={d} run={run} task={tasks.find((t) => t.id === d.taskId)} now={now} readOnly={readOnly} />)
        )}
      </div>
    </section>
  );
}

function DecisionCard({ d, run, task, now, readOnly }: { d: Decision; run: Run; task: Task | undefined; now: number; readOnly: boolean }) {
  const [own, setOwn] = useState("");
  const [sent, setSent] = useState(false);
  const registry = useRegistry();
  const worker = task?.session ? registry.instances.find((i) => i.id === task.session) : undefined;
  const answer = (text: string) => {
    const t = text.trim();
    if (readOnly || sent || !t) return;
    setSent(true);
    answerDecision(d.id, t);
  };
  // Not answered after all (refused: another surface was first): it's live again.
  useEffect(() => {
    if (!sent) return;
    const t = setTimeout(() => setSent(false), 5000);
    return () => clearTimeout(t);
  }, [sent]);

  const started = d.kind === "next_task";
  const waiting = now - d.created;
  const who = d.kind === "worker_question" || d.kind === "permission" ? (worker ? `${worker.title} waits` : "the worker waits") : "waiting";
  const due =
    d.due !== null && d.defaultOption
      ? run.state === "paused"
        ? `"${d.defaultOption}" by itself once the run continues`
        : d.due > now
          ? `"${d.defaultOption}" by itself at ${clock(d.due)}, in ${minutesWords(d.due - now)}`
          : `"${d.defaultOption}" by itself now`
      : null;

  return (
    <div className="wb-auto-card">
      <div style={{ display: "flex", gap: 8, alignItems: "baseline", marginBottom: 4, color: "var(--wb-textFaint)", fontSize: 10.5 }}>
        <span className="wb-auto-tag">{KIND_WORD[d.kind]}</span>
        {task && <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", minWidth: 0 }}>{task.title}</span>}
        <span style={{ flex: 1 }} />
        <span title={`since ${clock(d.created)}`} style={{ whiteSpace: "nowrap" }}>
          {who} {minutesWords(waiting)}
        </span>
      </div>
      <div style={{ color: "var(--wb-text)", whiteSpace: "pre-wrap", lineHeight: 1.45 }}>{d.question}</div>
      {d.context && <div style={{ color: "var(--wb-textDim2)", whiteSpace: "pre-wrap", marginTop: 4, lineHeight: 1.45, maxHeight: 220, overflow: "auto" }}>{d.context}</div>}
      <DecisionMedia media={d.media as Partial<StoredFile>[]} />
      <div style={{ display: "flex", flexWrap: "wrap", gap: 6, marginTop: 8 }}>
        {d.options.map((o) => (
          <button
            key={o.label}
            type="button"
            className={`wb-auto-btn${d.defaultOption === o.label ? " wb-auto-btn-default" : ""}`}
            disabled={readOnly || sent}
            onClick={() => answer(o.label)}
            title={o.description}
          >
            {o.label}
            {d.defaultOption === o.label && <span style={{ color: "var(--wb-textFaint)" }}>{started ? " · started" : " · default"}</span>}
          </button>
        ))}
      </div>
      {d.options.some((o) => o.description) && (
        <div style={{ marginTop: 6, display: "flex", flexDirection: "column", gap: 2, color: "var(--wb-textFaint)", fontSize: 11 }}>
          {d.options
            .filter((o) => o.description)
            .map((o) => (
              <div key={o.label}>
                <span style={{ color: "var(--wb-textDim2)" }}>{o.label}</span> — {o.description}
              </div>
            ))}
        </div>
      )}
      {due && <div style={{ marginTop: 6, color: "var(--wb-textFaint)", fontSize: 11 }}>nobody answering: {due}</div>}
      {!readOnly && (
        <form
          style={{ display: "flex", gap: 6, marginTop: 8 }}
          onSubmit={(e) => {
            e.preventDefault();
            answer(own);
            setOwn("");
          }}
        >
          <input
            className="wb-auto-input wb-auto-own"
            value={own}
            disabled={sent}
            onChange={(e) => setOwn(e.target.value)}
            placeholder={d.kind === "worker_question" ? "type your own answer; ↵ sends it to the worker" : "type your own answer; ↵ sends it"}
          />
        </form>
      )}
    </div>
  );
}

/** What a worker showed for the decision: thumbnails, and the viewer over the card. */
function DecisionMedia({ media }: { media: Partial<StoredFile>[] }) {
  const stripRef = useRef<HTMLDivElement>(null);
  const files = useMemo(() => media.filter((m): m is StoredFile => typeof m.id === "string" && typeof m.name === "string"), [media]);
  useEffect(() => {
    const host = stripRef.current;
    if (!host || !files.length) return;
    host.replaceChildren(mediaStrip(files.map(refOfFile)));
    const byLabel = (ref: MediaRef) => files.find((f) => f.id === ref.id);
    return attachMediaViewer(host, host.closest(".wb-auto-panel") ?? host, {
      open: (ref) => {
        const f = byLabel(ref);
        if (f) void openPath(f.path).catch(() => flash("couldn't open it"));
      },
      reveal: (ref) => {
        const f = byLabel(ref);
        if (f) void revealPath(f.path).catch(() => flash("couldn't show it"));
      },
    });
  }, [files]);
  if (!files.length) return null;
  return <div ref={stripRef} style={{ marginTop: 6 }} />;
}
