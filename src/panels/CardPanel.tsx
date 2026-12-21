// Project cards (step T2) — a plugin with a `card` is a toolbar item: its label and
// a dot for the worst row's state, opening a panel of the rows its status script
// prints, when they were checked, and the plugin's actions. The rows refresh on the
// card's own interval while it's drawn, and after one of its actions ends.
//
// `PreviewHost` shows the before/after of an action with a `preview`, the user's
// own or one a session asked for, with confirm and cancel. Only this click
// confirms; a preview the state moved on from comes back fresh to confirm again.
//
// Everything a script printed is drawn as text.

import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";

import type { CardRow, CardStatus, RowState } from "../ipc/cards";
import type { Plugin, PluginAction } from "../ipc/plugins";
import { GLYPH, Spinner } from "../theme";
import Modal from "./InstanceManager/Modal";
import { ago, cardKey, cardState, refreshCard, useCardsState, watchCard } from "../state/cards";
import { taskIdFor } from "../state/pluginModel";
import { isLive, useTasks } from "../state/tasks";
import { cancelPreview, confirmPreview, runPluginAction } from "./pluginRun";

const STATE_COLOR: Record<RowState, string> = {
  ok: "var(--wb-done)",
  warn: "var(--wb-working)",
  bad: "var(--wb-needs)",
  unknown: "var(--wb-textFaint)",
  info: "var(--wb-textDim2)",
};

const STATE_GLYPH: Record<RowState, string> = { ok: "●", warn: "●", bad: "●", unknown: "○", info: "·" };

export function CardButton({ projectId, plugin, measuring }: { projectId: string; plugin: Plugin; measuring?: boolean }) {
  const card = plugin.card!;
  const key = cardKey(projectId, plugin.id);
  const { statuses, loading } = useCardsState();
  const status = statuses[key];
  const [open, setOpen] = useState(false);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);

  useEffect(() => (measuring ? undefined : watchCard(projectId, plugin.id, card.refresh)), [measuring, projectId, plugin.id, card.refresh]);

  // Refresh when one of the card's actions ends.
  const { open: tasks } = useTasks();
  const ended = tasks
    .filter((t) => t.projectId === projectId && t.pluginId === plugin.id)
    .map((t) => t.endedAt ?? 0)
    .reduce((a, b) => Math.max(a, b), 0);
  useEffect(() => {
    if (ended > 0 && !measuring) void refreshCard(projectId, plugin.id);
  }, [ended, measuring, projectId, plugin.id]);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      const t = e.target as Node;
      if (!panelRef.current?.contains(t) && !buttonRef.current?.contains(t)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey, true);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey, true);
    };
  }, [open]);

  const state = cardState(status);
  const label = plugin.label ?? plugin.id;
  const r = buttonRef.current?.getBoundingClientRect();
  return (
    <>
      <button
        ref={buttonRef}
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        title={status?.error ? `${label}: ${status.error}` : label}
        style={{ ...toolbarButton, background: open ? "var(--wb-sel)" : "transparent" }}
      >
        {state === null ? (
          <Spinner size={10} />
        ) : (
          <span style={{ color: STATE_COLOR[state] }}>{status?.error ? GLYPH.warn : STATE_GLYPH[state === "info" ? "ok" : state]}</span>
        )}
        {label}
      </button>
      {open && r && (
        <div
          ref={panelRef}
          style={{ ...popover, top: r.bottom + 4, right: Math.max(8, window.innerWidth - r.right), width: 440 }}
        >
          <CardBody projectId={projectId} plugin={plugin} status={status} loading={!!loading[key]} />
        </div>
      )}
    </>
  );
}

function CardBody({
  projectId,
  plugin,
  status,
  loading,
}: {
  projectId: string;
  plugin: Plugin;
  status: CardStatus | undefined;
  loading: boolean;
}) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 5_000);
    return () => clearInterval(id);
  }, []);
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
      <div style={{ display: "flex", alignItems: "center", gap: 8, color: "var(--wb-textDim2)" }}>
        <span style={{ color: "var(--wb-text)", flex: 1 }}>{plugin.label ?? plugin.id}</span>
        {status && (
          <span title={`took ${(status.ms / 1000).toFixed(1)} s`}>checked {ago(status.ranAt, Math.max(now, status.ranAt))}</span>
        )}
        <button
          type="button"
          onClick={() => void refreshCard(projectId, plugin.id)}
          disabled={loading}
          title="check now"
          style={{ ...smallButton, cursor: loading ? "default" : "pointer" }}
        >
          {loading ? <Spinner size={10} /> : "↻"}
        </button>
      </div>
      {status?.error && (
        <div style={{ color: "var(--wb-needs)", whiteSpace: "pre-wrap", wordBreak: "break-word" }}>
          {GLYPH.warn} the status script {status.error}
        </div>
      )}
      {!status && <div style={{ color: "var(--wb-textFaint)" }}>checking…</div>}
      {status && status.rows.length > 0 && (
        <div style={{ display: "grid", gridTemplateColumns: "auto 1fr auto", columnGap: 10, rowGap: 3 }}>
          {status.rows.map((row, i) => (
            <RowView key={i} row={row} />
          ))}
        </div>
      )}
      {status?.note && <div style={{ color: "var(--wb-textDim2)", whiteSpace: "pre-wrap" }}>{status.note}</div>}
      {plugin.actions.length > 0 && (
        <div style={{ display: "flex", flexWrap: "wrap", gap: 6, borderTop: "1px solid var(--wb-border)", paddingTop: 8 }}>
          {plugin.actions.map((a) => (
            <CardAction key={a.id} projectId={projectId} plugin={plugin} action={a} offered={!status?.offer || status.offer.includes(a.id)} />
          ))}
        </div>
      )}
    </div>
  );
}

function RowView({ row }: { row: CardRow }) {
  return (
    <>
      <span style={{ color: "var(--wb-textDim2)" }}>{row.label}</span>
      <span style={{ color: "var(--wb-text)", wordBreak: "break-word" }} title={row.hint ?? undefined}>
        {row.value}
        {row.hint && <span style={{ color: "var(--wb-textFaint)" }}> — {row.hint}</span>}
      </span>
      <span style={{ color: STATE_COLOR[row.state] }} title={row.state}>
        {STATE_GLYPH[row.state]}
      </span>
    </>
  );
}

function CardAction({
  projectId,
  plugin,
  action,
  offered,
}: {
  projectId: string;
  plugin: Plugin;
  action: PluginAction;
  offered: boolean;
}) {
  const { open } = useTasks();
  const task = open.find((t) => t.taskId === taskIdFor(projectId, plugin.id, action.id));
  const live = isLive(task);
  const disabled = !offered || live;
  let glyph: ReactNode = <span style={{ color: disabled ? "inherit" : "var(--wb-accent)" }}>{GLYPH.run}</span>;
  if (live) glyph = <Spinner size={10} />;
  const title = live
    ? "running"
    : !offered
      ? "not offered right now"
      : action.preview
        ? "shows what would change first"
        : action.run.join(" ");
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={() => void runPluginAction(projectId, plugin.id, action.id)}
      title={title}
      style={{
        ...toolbarButton,
        color: disabled ? "var(--wb-textFaint)" : "var(--wb-textDim2)",
        cursor: disabled ? "default" : "pointer",
      }}
    >
      {glyph}
      {action.label}
      {action.preview && !disabled ? "…" : ""}
    </button>
  );
}

/** The first preview waiting for an answer: its before/after, confirm and cancel. */
export function PreviewHost() {
  const { previews } = useCardsState();
  const entry = previews[0];
  if (!entry) return null;
  const { preview: p, notice, busy, error } = entry;
  const blocked = !!p.refuse || p.changes.length === 0;
  return (
    <Modal title={p.title} onClose={() => cancelPreview(p.id)} width={620}>
      <div style={{ display: "flex", flexDirection: "column", gap: 12, font: "12px var(--wb-mono)" }}>
        {p.askedBy && (
          <div style={{ color: "var(--wb-accent)" }}>
            {GLYPH.agent} asked by the session “{p.askedBy}”: it waits for your answer
          </div>
        )}
        {previews.length > 1 && <div style={{ color: "var(--wb-textFaint)" }}>{previews.length - 1} more waiting after this</div>}
        {notice && <div style={{ color: "var(--wb-working)" }}>{notice}</div>}
        {p.changes.length > 0 ? (
          <div
            style={{
              display: "grid",
              gridTemplateColumns: "auto 1fr auto 1fr",
              columnGap: 10,
              rowGap: 4,
              maxHeight: 360,
              overflow: "auto",
            }}
          >
            <span style={head}>what</span>
            <span style={head}>before</span>
            <span />
            <span style={head}>after</span>
            {p.changes.map((c, i) => (
              <ChangeRow key={i} label={c.label} before={c.before} after={c.after} />
            ))}
          </div>
        ) : (
          !p.refuse && <div style={{ color: "var(--wb-textDim2)" }}>nothing to change</div>
        )}
        {p.note && <div style={{ color: "var(--wb-textDim2)", whiteSpace: "pre-wrap" }}>{p.note}</div>}
        {p.refuse && (
          <div style={{ color: "var(--wb-needs)", whiteSpace: "pre-wrap" }}>
            {GLYPH.fail} can't go ahead: {p.refuse}
          </div>
        )}
        {error && <div style={{ color: "var(--wb-needs)", whiteSpace: "pre-wrap" }}>{error}</div>}
        <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
          <button type="button" onClick={() => cancelPreview(p.id)} style={dialogButton}>
            cancel
          </button>
          <button
            type="button"
            disabled={blocked || busy}
            onClick={() => void confirmPreview(p.id)}
            style={{
              ...dialogButton,
              color: blocked ? "var(--wb-textFaint)" : "var(--wb-accent)",
              borderColor: blocked ? "var(--wb-border)" : "var(--wb-borderActive)",
              cursor: blocked || busy ? "default" : "pointer",
            }}
          >
            {busy ? <Spinner size={10} /> : GLYPH.run} confirm
          </button>
        </div>
      </div>
    </Modal>
  );
}

function ChangeRow({ label, before, after }: { label: string; before: string; after: string }) {
  return (
    <>
      <span style={{ color: "var(--wb-textDim2)" }}>{label}</span>
      <span style={{ color: before ? "var(--wb-text)" : "var(--wb-textFaint)", wordBreak: "break-word" }}>{before || "—"}</span>
      <span style={{ color: "var(--wb-textFaint)" }}>→</span>
      <span style={{ color: after ? "var(--wb-done)" : "var(--wb-textFaint)", wordBreak: "break-word" }}>{after || "—"}</span>
    </>
  );
}

const head: CSSProperties = { color: "var(--wb-textFaint)", fontSize: 10.5, letterSpacing: "0.12em", textTransform: "uppercase" };

const toolbarButton: CSSProperties = {
  display: "inline-flex",
  alignItems: "center",
  gap: 5,
  background: "transparent",
  border: "1px solid var(--wb-border)",
  color: "var(--wb-textDim2)",
  font: "11px var(--wb-mono)",
  cursor: "pointer",
  padding: "2px 8px",
  letterSpacing: "0.12em",
  textTransform: "uppercase",
  whiteSpace: "nowrap",
};

const smallButton: CSSProperties = {
  background: "transparent",
  border: "1px solid var(--wb-border)",
  color: "var(--wb-textDim2)",
  font: "11px var(--wb-mono)",
  padding: "0 6px",
  height: 20,
};

const popover: CSSProperties = {
  position: "fixed",
  zIndex: 1000,
  background: "var(--wb-panel)",
  border: "1px solid var(--wb-borderActive)",
  padding: "10px 12px",
  font: "11px var(--wb-mono)",
  boxShadow: "0 6px 24px rgba(0,0,0,0.45)",
};

const dialogButton: CSSProperties = {
  display: "inline-flex",
  alignItems: "center",
  gap: 6,
  background: "var(--wb-titlebar)",
  color: "var(--wb-text)",
  border: "1px solid var(--wb-border)",
  padding: "5px 12px",
  font: "11.5px var(--wb-mono)",
  cursor: "pointer",
};
