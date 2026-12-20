// The inbox column (efficiency plan I2): everything waiting on you, here and on the
// fleet's other machines, on the right of the window whatever project is shown.
//
// - **The column** sits beside the dock, which gets the rest of the width. It folds
//   to a strip with the counts, by itself in a narrow window; its width and fold are
//   kept (`state/inboxPanel.ts`). Alt+Shift+I (and the palette) opens it and gives
//   it the keyboard, or folds it when it has the keyboard already.
// - **Cards:** a prompt is answered on its own card (`ChoiceCard`, or
//   `RemoteChoiceCard` for another machine's), which says when it can only be
//   answered in the terminal. A finished turn shows the start of its reply (the rest
//   folded), what it showed in the transcript's viewer, a way to its diff, a reply
//   field and next ▸. An autonomous run is one row that opens its control room.
// - **Keys** on the list: ↑/↓ move, Enter opens the session, R replies, N is next,
//   L is later, X dismisses, Esc goes back to the dock. A prompt's answer is its
//   digit or a click, never Enter. Answered or dismissed, an item leaves and the one
//   after it is selected.
//
// Everything a card sends goes where the session runs: this machine's through
// `remoteActions`, another's as the same action over the fleet.

import { useEffect, useMemo, useRef, useState } from "react";

import "../theme/inbox.css";
import "../theme/transcript.css";

import type { RemoteAction } from "../remote/protocol";
import { setActiveProject } from "../state/activeProject";
import { openConsole } from "../state/consoles";
import { openDiff } from "../state/diffs";
import { activatePanel, focusActivePanel } from "../state/dock";
import { fleetActions, fleetMedia } from "../state/fleetMedia";
import { inboxCounts, type InboxItem } from "../state/inbox";
import {
  clampWidth,
  getInboxPanel,
  initInboxPanel,
  isFolded,
  setInboxFolded,
  setInboxWidth,
  useInboxPanel,
  windowResized,
} from "../state/inboxPanel";
import { desktopActions, desktopMedia } from "../state/media";
import { usePendingChoice } from "../state/pendingChoice";
import { getRegistry } from "../state/registry";
import { handleRemoteAction, openControlRoom } from "../state/remoteActions";
import { dismissItem, laterItem, useInbox } from "../state/useInbox";
import { setViewMode } from "../state/viewMode";
import { registerCommand } from "../keyboard/bus";
import { attachMediaViewer, mediaStrip } from "../transcript/media";
import { flash } from "../util/flash";
import ChoiceCard from "./ChoiceCard";
import RemoteChoiceCard from "./RemoteChoiceCard";
import { keepSelection, inboxKey, moveSelection, replyExcerpt, sinceWords } from "./inboxView";
import { nextBlocked, startNext } from "./nextStep";
import { openRemoteConsole, remoteConsolePanelId, sendRemote, useRemoteInstance } from "./remoteSession";

const nowS = () => Math.floor(Date.now() / 1000);

/** An action for the item's session, on the machine it runs on. */
function act(item: InboxItem, action: RemoteAction): void {
  if (item.machine) sendRemote(item.machine, action);
  else handleRemoteAction(action);
}

/** Open the item: its session's console, or a run's control room. */
function openItem(item: InboxItem): void {
  if (item.kind === "run") {
    if (item.machine) flash(`that run's control room is on ${item.machineName}`);
    else if (item.projectId) openControlRoom(item.projectId);
    return;
  }
  if (!item.instanceId) return;
  if (item.machine) {
    openRemoteConsole(item.machine, { id: item.instanceId, title: item.title }, null);
    return;
  }
  const inst = getRegistry().instances.find((i) => i.id === item.instanceId);
  if (!inst) return;
  setActiveProject(inst.projectId);
  openConsole(inst);
  activatePanel(inst.id);
}

/** Open the session on its terminal, where a prompt the cards can't answer is. */
function showTerminal(item: InboxItem): void {
  if (!item.instanceId) return;
  openItem(item);
  setViewMode(item.machine ? remoteConsolePanelId(item.machine, item.instanceId) : item.instanceId, "terminal");
}

function openItemDiff(item: InboxItem): void {
  const { instances, projects } = getRegistry();
  const inst = instances.find((i) => i.id === item.instanceId);
  const project = inst && projects.find((p) => p.id === inst.projectId);
  if (!inst || !project) return;
  setActiveProject(inst.projectId);
  openDiff({ instanceId: inst.id, projectId: inst.projectId, repoRoot: project.rootPath, workingDir: inst.workingDir, title: inst.title });
}

/** Why next ▸ can't run on the item now; null when it can. Another machine checks
 *  for itself. */
function nextWhy(item: InboxItem): string | null {
  if (!item.instanceId || item.kind === "run" || item.kind === "needs_you") return "only for a finished turn";
  return item.machine ? null : nextBlocked(item.instanceId);
}

/** Next ▸ on the item's session, with `note`. True when it was sent. */
function runNext(item: InboxItem, note: string): boolean {
  if (!item.instanceId || nextWhy(item)) return false;
  if (item.machine) {
    sendRemote(item.machine, { type: "next", instanceId: item.instanceId, text: note });
    return true;
  }
  const out = startNext(item.instanceId, "compact", note, (why) => flash(`next ▸: ${why}`));
  if (!out.ok) flash(`next ▸: ${out.why}`);
  return out.ok;
}

export default function Inbox() {
  const items = useInbox();
  const panel = useInboxPanel();
  const [winW, setWinW] = useState(() => window.innerWidth);
  const [dragW, setDragW] = useState<number | null>(null);
  const [sel, setSel] = useState<string | null>(null);
  const [drafts, setDrafts] = useState<ReadonlyMap<string, string>>(new Map());
  const [now, setNow] = useState(nowS);
  const rootRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const lastIndex = useRef(0);
  /** The keyboard is in the column (kept through a focused card being removed). */
  const focusIn = useRef(false);

  useEffect(() => void initInboxPanel(), []);
  useEffect(() => {
    const onResize = () => {
      setWinW(window.innerWidth);
      windowResized(window.innerWidth);
    };
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);
  useEffect(() => {
    const t = setInterval(() => setNow(nowS()), 30_000);
    return () => clearInterval(t);
  }, []);

  const keys = useMemo(() => items.map((i) => i.key), [items]);
  const selected = keepSelection(keys, sel, lastIndex.current);
  const selectedItem = items.find((i) => i.key === selected) ?? null;
  const folded = isFolded(panel, winW);
  const width = clampWidth(dragW ?? panel.width, winW);
  const counts = inboxCounts(items);

  const cardOf = (key: string | null) =>
    key === null ? null : ([...(listRef.current?.querySelectorAll<HTMLElement>("[data-inbox-key]") ?? [])].find((c) => c.dataset.inboxKey === key) ?? null);

  /** Give the keyboard to the item: its prompt's card when it has one. */
  const focusItem = (key: string | null) => {
    const card = cardOf(key);
    if (!card) {
      listRef.current?.focus({ preventScroll: true });
      return;
    }
    (card.querySelector<HTMLElement>(".wb-chc") ?? card).focus({ preventScroll: true });
    card.scrollIntoView({ block: "nearest" });
  };

  // Where the selection is, so the one after it is chosen when it leaves; and when
  // it moved while the keyboard was here, the keyboard goes with it.
  const selectedRef = useRef(selected);
  selectedRef.current = selected;
  useEffect(() => {
    const at = selected === null ? -1 : keys.indexOf(selected);
    if (at >= 0) lastIndex.current = at;
    const active = document.activeElement;
    const root = rootRef.current;
    if (!focusIn.current || !root || (active !== document.body && !root.contains(active))) return;
    if (!cardOf(selected)?.contains(active)) focusItem(selected);
    // focusItem and cardOf read refs only.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selected, keys]);

  // The key and the palette: open and take the keyboard, or fold.
  useEffect(
    () =>
      registerCommand("toggleInbox", () => {
        const w = window.innerWidth;
        const root = rootRef.current;
        const focusSoon = () =>
          requestAnimationFrame(() =>
            requestAnimationFrame(() => {
              focusIn.current = true;
              focusItem(selectedRef.current);
            }),
          );
        if (isFolded(getInboxPanel(), w)) {
          setInboxFolded(false, w);
          focusSoon();
        } else if (root?.contains(document.activeElement)) {
          setInboxFolded(true, w);
          focusIn.current = false;
          focusActivePanel();
        } else focusSoon();
      }),
    // focusItem reads refs only.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );

  const setDraft = (key: string, text: string) =>
    setDrafts((m) => {
      const next = new Map(m);
      if (text) next.set(key, text);
      else next.delete(key);
      return next;
    });

  const sendReply = (item: InboxItem) => {
    const text = (drafts.get(item.key) ?? "").trim();
    if (!text || !item.instanceId) return;
    act(item, { type: "prompt", instanceId: item.instanceId, text });
    setDraft(item.key, "");
  };

  const next = (item: InboxItem) => {
    if (runNext(item, (drafts.get(item.key) ?? "").trim())) setDraft(item.key, "");
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    const k = inboxKey(e);
    if (!k || e.defaultPrevented) return;
    const t = e.target as HTMLElement;
    if (t.tagName === "TEXTAREA" || t.tagName === "INPUT") {
      if (k !== "leave") return;
      e.preventDefault();
      e.stopPropagation();
      focusItem(selected);
      return;
    }
    // A focused button's own Enter (and Space) stays its click.
    if (k === "open" && t.tagName === "BUTTON") return;
    e.preventDefault();
    e.stopPropagation();
    const item = selectedItem;
    switch (k) {
      case "up":
      case "down":
        setSel(moveSelection(keys, selected, k === "up" ? -1 : 1));
        return;
      case "leave":
        focusIn.current = false;
        focusActivePanel();
        return;
    }
    if (!item) return;
    switch (k) {
      case "open":
        openItem(item);
        return;
      case "reply":
        cardOf(item.key)?.querySelector<HTMLTextAreaElement>("[data-inbox-reply]")?.focus();
        return;
      case "next":
        next(item);
        return;
      case "later":
        laterItem(item);
        return;
      case "dismiss":
        dismissItem(item);
        return;
    }
  };

  const startResize = (e: React.PointerEvent) => {
    e.preventDefault();
    const startX = e.clientX;
    const startW = width;
    let last = startW;
    const move = (ev: PointerEvent) => {
      last = clampWidth(startW - (ev.clientX - startX), window.innerWidth);
      setDragW(last);
    };
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      setInboxWidth(last);
      setDragW(null);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  };

  if (folded) {
    return (
      <button
        type="button"
        className="wb-inbox-strip"
        onClick={() => setInboxFolded(false, window.innerWidth)}
        aria-label={`open the inbox: ${counts.needsYou} need you, ${counts.done} done`}
        title="open the inbox (Alt+Shift+I)"
      >
        <span style={{ color: "var(--wb-accent)" }}>◂</span>
        {counts.needsYou > 0 && <span style={{ color: "var(--wb-needs)" }}>● {counts.needsYou}</span>}
        {counts.done > 0 && <span style={{ color: "var(--wb-done)" }}>○ {counts.done}</span>}
        <span className="wb-inbox-strip-label">inbox</span>
      </button>
    );
  }

  return (
    <div
      ref={rootRef}
      className="wb-inbox"
      style={{ flex: `0 0 ${width}px`, width }}
      onFocus={() => (focusIn.current = true)}
      onBlur={(e) => {
        // Null: the focused card was removed, or the window lost focus. Either way
        // the keyboard is still ours to place.
        if (e.relatedTarget && !rootRef.current?.contains(e.relatedTarget)) focusIn.current = false;
      }}
    >
      <div className="wb-inbox-head">
        <span className="wb-inbox-title">inbox</span>
        <span className="wb-inbox-counts">
          <span style={{ color: counts.needsYou ? "var(--wb-needs)" : undefined }}>{counts.needsYou} need you</span>
          {" · "}
          {counts.done} done
        </span>
        <button type="button" className="wb-inbox-fold" onClick={() => setInboxFolded(true, window.innerWidth)} title="fold (Alt+Shift+I)" aria-label="fold the inbox">
          ▸
        </button>
      </div>
      <div ref={listRef} className="wb-inbox-list" tabIndex={0} onKeyDown={onKeyDown} role="list" aria-label="what's waiting on you">
        {items.length === 0 ? (
          <div className="wb-inbox-empty">nothing waiting</div>
        ) : (
          items.map((item) => (
            <InboxCard
              key={item.key}
              item={item}
              selected={item.key === selected}
              now={now}
              draft={drafts.get(item.key) ?? ""}
              onSelect={() => setSel(item.key)}
              onDraft={(text) => setDraft(item.key, text)}
              onReply={() => sendReply(item)}
              onNext={() => next(item)}
              viewerHost={rootRef}
            />
          ))
        )}
      </div>
      <div className="wb-inbox-keys">
        <b>↑↓</b> move · <b>↵</b> open · <b>R</b> reply · <b>N</b> next · <b>L</b> later · <b>X</b> dismiss
      </div>
      <div className="wb-inbox-resize" onPointerDown={startResize} title="drag to resize" />
    </div>
  );
}

interface CardProps {
  item: InboxItem;
  selected: boolean;
  now: number;
  draft: string;
  onSelect: () => void;
  onDraft: (text: string) => void;
  onReply: () => void;
  onNext: () => void;
  viewerHost: React.RefObject<HTMLDivElement | null>;
}

const GLYPH: Record<InboxItem["kind"], string> = { needs_you: "●", run: "●", done: "○", error: "✕" };

function InboxCard({ item, selected, now, draft, onSelect, onDraft, onReply, onNext, viewerHost }: CardProps) {
  const later = item.laterUntil !== null && item.laterUntil > now;
  return (
    <div
      className={`wb-inbox-card wb-inbox-${item.kind}${selected ? " wb-inbox-sel" : ""}${later ? " wb-inbox-later" : ""}`}
      data-inbox-key={item.key}
      tabIndex={-1}
      role="listitem"
      onFocusCapture={onSelect}
    >
      <div className="wb-inbox-card-head">
        <span className="wb-inbox-glyph">{GLYPH[item.kind]}</span>
        <span className="wb-inbox-card-title">{item.title || item.projectName}</span>
        <span className="wb-inbox-card-meta">
          {[item.projectName, item.machineName].filter(Boolean).join(" · ")}
          {" · "}
          {later ? "later" : sinceWords(item, now)}
        </span>
      </div>
      {item.kind === "needs_you" && <NeedsYou item={item} />}
      {item.kind === "run" && (
        <div className="wb-inbox-body">
          <div>
            {item.decisions} {item.decisions === 1 ? "decision" : "decisions"} waiting in its control room
          </div>
          <div className="wb-inbox-bar">
            <button type="button" onClick={() => openItem(item)}>
              open control room
            </button>
          </div>
        </div>
      )}
      {(item.kind === "done" || item.kind === "error") && (
        <Finished item={item} draft={draft} onDraft={onDraft} onReply={onReply} onNext={onNext} viewerHost={viewerHost} />
      )}
    </div>
  );
}

function NeedsYou({ item }: { item: InboxItem }) {
  const card = item.machine ? <RemoteChoice item={item} machine={item.machine} /> : <LocalChoice item={item} />;
  return (
    <div className="wb-inbox-body">
      {card}
      <ItemBar item={item} />
    </div>
  );
}

function AskLine({ item }: { item: InboxItem }) {
  return (
    <div className="wb-inbox-ask">
      {item.ask?.text ?? "waiting for you"}
      <button type="button" onClick={() => showTerminal(item)}>
        answer in terminal
      </button>
    </div>
  );
}

function LocalChoice({ item }: { item: InboxItem }) {
  const choice = usePendingChoice(item.instanceId ?? "");
  if (!choice || !item.instanceId) return <AskLine item={item} />;
  return <ChoiceCard instanceId={item.instanceId} choice={choice} onShowTerminal={() => showTerminal(item)} inList />;
}

function RemoteChoice({ item, machine }: { item: InboxItem; machine: string }) {
  const { inst } = useRemoteInstance(machine, item.instanceId ?? "");
  const choice = inst?.choice ?? null;
  if (!choice || !item.instanceId) return <AskLine item={item} />;
  return <RemoteChoiceCard machine={machine} instance={item.instanceId} choice={choice} onShowTerminal={() => showTerminal(item)} inList />;
}

function ItemBar({ item, onNext }: { item: InboxItem; onNext?: () => void }) {
  const why = onNext ? nextWhy(item) : null;
  return (
    <div className="wb-inbox-bar">
      <button type="button" onClick={() => openItem(item)} title="open the session (Enter)">
        open
      </button>
      <button type="button" onClick={() => laterItem(item)} title="to the end, for an hour or until its next turn (L)">
        later
      </button>
      <button type="button" onClick={() => dismissItem(item)} title="dismiss (X)">
        dismiss
      </button>
      {onNext && (
        <button type="button" className="wb-inbox-next" disabled={why !== null} onClick={onNext} title={why ?? "compact, then start the next step; the reply field is its note (N)"}>
          next ▸
        </button>
      )}
    </div>
  );
}

function Finished({
  item,
  draft,
  onDraft,
  onReply,
  onNext,
  viewerHost,
}: {
  item: InboxItem;
  draft: string;
  onDraft: (text: string) => void;
  onReply: () => void;
  onNext: () => void;
  viewerHost: React.RefObject<HTMLDivElement | null>;
}) {
  const [full, setFull] = useState(false);
  const reply = item.reply ?? "";
  const excerpt = replyExcerpt(reply);
  return (
    <div className="wb-inbox-body">
      {reply && <div className="wb-inbox-reply">{full ? reply : excerpt.text}</div>}
      {excerpt.more && (
        <button type="button" className="wb-inbox-link" onClick={() => setFull((f) => !f)}>
          {full ? "▾ less" : "▸ its full reply"}
        </button>
      )}
      {item.media.length > 0 && <InboxMedia item={item} viewerHost={viewerHost} />}
      {item.edited && (
        <div className="wb-inbox-edited">
          files changed
          {!item.machine && (
            <button type="button" className="wb-inbox-link" onClick={() => openItemDiff(item)}>
              ▸ diff
            </button>
          )}
        </div>
      )}
      <textarea
        data-inbox-reply
        className="wb-inbox-field"
        rows={1}
        value={draft}
        placeholder="reply… (↵ sends; the note for next ▸)"
        aria-label={`reply to ${item.title}`}
        onChange={(e) => onDraft(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && !e.shiftKey && !e.ctrlKey && !e.altKey) {
            e.preventDefault();
            e.stopPropagation();
            onReply();
          }
        }}
      />
      <ItemBar item={item} onNext={onNext} />
    </div>
  );
}

/** What the turn showed, as the transcript's strip, opening its viewer over the column. */
function InboxMedia({ item, viewerHost }: { item: InboxItem; viewerHost: React.RefObject<HTMLDivElement | null> }) {
  const stripRef = useRef<HTMLDivElement>(null);
  const { machine, machineName, instanceId } = item;
  const ids = item.media.join(",");
  useEffect(() => {
    const host = stripRef.current;
    if (!host || !ids || !instanceId) return;
    let live = true;
    const name = machineName ?? "the other machine";
    const source = machine ? fleetMedia(machine, name) : desktopMedia;
    const actions = machine ? fleetActions(machine, name) : desktopActions(instanceId);
    void source
      .resolve(ids.split(","))
      .then((refs) => live && host.replaceChildren(mediaStrip(refs)))
      .catch(() => {});
    const detach = attachMediaViewer(host, viewerHost.current ?? host, actions);
    return () => {
      live = false;
      detach();
      host.replaceChildren();
    };
  }, [ids, machine, machineName, instanceId, viewerHost]);
  return <div ref={stripRef} className="wb-inbox-media" />;
}
