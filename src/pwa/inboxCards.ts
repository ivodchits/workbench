// The inbox's cards (efficiency plan I4), drawn by the phone's dashboard
// (`inbox.ts`) and the office's inbox window (I5, `office/inboxWindow.ts`), each
// with its own way to send and to open. A question or permission is answered on its
// card (the compact choice card); a finished turn shows its summary or its last
// paragraph, and can be replied to, sent on with next ▸, put off for later or
// dismissed; a run opens its control room.
//
// Cards are reconciled in place by key, like the dashboard's, so a snapshot every
// couple of seconds never redraws a card being typed into. No socket of its own:
// nothing here reaches the phone's link, so the office can draw it too.

import type { RemoteAction, RemoteSnapshot } from "../remote/protocol";
import { inboxCounts, sinceWords } from "../state/inboxWords";
import { createChoiceCard, type ChoiceCardView } from "./choice";
import { el } from "./dom";
import { phoneRows, phoneShown, shownMark, type PhoneRow, type PhoneShown } from "./inboxList";

const GLYPH: Record<PhoneRow["kind"], string> = { needs_you: "●", run: "●", done: "○", error: "✕" };

export interface InboxOpeners {
  /** A session's console, on its terminal when asked. */
  console: (instanceId: string, terminal?: boolean) => void;
  /** A project's autonomous run screen. */
  run: (projectId: string) => void;
}

export interface InboxListHooks extends InboxOpeners {
  /** Where a card's actions go. */
  send: (action: RemoteAction) => void;
}

export interface InboxList {
  /** Reconcile the cards with the snapshot's list; returns its rows, in order. */
  draw(snapshot: RemoteSnapshot): PhoneRow[];
  /** A drawn item's card. */
  card(key: string): HTMLElement | null;
  /** Send what's in the item's field: as a reply, or as next ▸'s note. */
  sendFrom(key: string, how: "reply" | "next"): void;
  /** Repaint the "waiting 12 min" lines. */
  tick(): void;
}

interface Card {
  root: HTMLElement;
  /** The structure is per kind: another kind rebuilds the card. */
  kind: PhoneRow["kind"];
  meta: HTMLElement;
  body: HTMLElement;
  choice: ChoiceCardView | null;
  ask: HTMLElement | null;
  field: HTMLTextAreaElement | null;
  row: PhoneRow;
  /** The full reply is open instead of its summary. */
  full: boolean;
  /** What the body last drew. */
  drawn: string;
}

const nowS = () => Date.now() / 1000;

function button(label: string, run: () => void, cls = ""): HTMLButtonElement {
  const b = el("button", cls, label);
  b.type = "button";
  b.onclick = run;
  return b;
}

function metaText(r: PhoneRow, now: number): string {
  const later = r.laterUntil !== null && r.laterUntil > now;
  return [r.projectName, later ? "later" : sinceWords(r, now)].filter(Boolean).join(" · ");
}

/** The cards in `list`, reconciled by key on each `draw`. */
export function createInboxList(list: HTMLElement, hooks: InboxListHooks): InboxList {
  const cards = new Map<string, Card>();
  /** A reply sent from a card, by key and the item it answered, until the item leaves. */
  const sent = new Map<string, number>();
  let snap: RemoteSnapshot | null = null;
  const open: InboxOpeners = hooks;
  const action = hooks.send;

  function drawShown(shown: PhoneShown, row: PhoneRow, full: boolean): HTMLElement[] {
    const out: HTMLElement[] = [];
    if (full && row.reply) out.push(el("div", "ireply-text", row.reply.trim()));
    else if (shown.as === "turn") {
      const s = shown.summary;
      const box = el("div", "isummary");
      box.append(el("div", "", s.happened));
      if (s.wants) {
        const w = el("div", "iwants");
        w.append(el("b", "", "wants:"), ` ${s.wants}`);
        box.append(w);
      }
      for (const p of s.problems) box.append(el("div", "iproblem", `✕ ${p}`));
      out.push(box);
    } else if (shown.as === "decision") {
      const s = shown.summary;
      const box = el("div", "isummary");
      box.append(el("div", "", s.deciding));
      if (s.options.length) {
        const ul = el("ul", "ioptions");
        for (const o of s.options) {
          const li = el("li");
          li.append(el("b", "", o.label), ` — ${o.means}`);
          ul.append(li);
        }
        box.append(ul);
      }
      for (const w of s.watch) box.append(el("div", "iwatch", `! ${w}`));
      out.push(box);
    } else if (shown.as === "whole" || shown.as === "last") out.push(el("div", "ireply-text", shown.text));

    const mark = shownMark(shown);
    const canFull = (shown.as === "turn" || shown.as === "last") && !!row.reply;
    if (mark || canFull) {
      const line = el("div", "imark");
      if (mark && !full) line.append(el("span", "", mark));
      if (canFull) {
        line.append(
          button(full ? "▾ less" : "▸ its full reply", () => {
            const c = cards.get(row.key);
            if (!c) return;
            c.full = !c.full;
            c.drawn = "";
            updateCard(c, c.row);
          }, "ilink"),
        );
      }
      out.push(line);
    }

    const extra = [row.media.length ? `${row.media.length} shown` : "", row.edited ? "files changed" : ""].filter(Boolean);
    if (extra.length) out.push(el("div", "iextra", extra.join(" · ")));
    return out;
  }

  /** Send what's in the card's field: as a reply, or as next ▸'s note. */
  function sendFrom(c: Card, how: "reply" | "next"): void {
    const id = c.row.instanceId;
    if (!id || !c.field) return;
    const text = c.field.value.trim();
    if (how === "reply" && !text) return;
    action(how === "reply" ? { type: "prompt", instanceId: id, text } : { type: "next", instanceId: id, text });
    c.field.value = "";
    sent.set(c.row.key, c.row.since);
    c.drawn = "";
    updateCard(c, c.row);
  }

  function buildCard(row: PhoneRow): Card {
    const root = el("div", `icard ik-${row.kind}`);
    const head = el("div", "ihead");
    const meta = el("span", "imeta");
    head.append(el("span", "iglyph", GLYPH[row.kind]), el("span", "ititle", row.title || row.projectName), meta);
    root.append(head);
    const c: Card = { root, kind: row.kind, meta, body: el("div", "ibody"), choice: null, ask: null, field: null, row, full: false, drawn: "" };
    const id = row.instanceId;

    if (row.kind === "needs_you" && id) {
      c.choice = createChoiceCard(true, {
        choose: (choiceId, option) => action({ type: "choose", instanceId: id, choiceId, option }),
        terminal: () => open.console(id, true),
      });
      c.ask = el("div", "iask");
      root.append(c.choice.root, c.ask);
    }
    root.append(c.body);

    if ((row.kind === "done" || row.kind === "error") && id) {
      const field = el("textarea", "ifield");
      field.rows = 1;
      field.placeholder = "reply… (or the note for next ▸)";
      field.ariaLabel = `reply to ${row.title}`;
      c.field = field;
      const reply = el("div", "ireply");
      reply.append(field, button("send", () => sendFrom(c, "reply"), "isend"));
      root.append(reply);
    }

    const bar = el("div", "ibar");
    if (row.kind === "run") bar.append(button("open control room", () => open.run(row.projectId)));
    else if (id) {
      bar.append(
        button("open", () => open.console(id)),
        button("later", () => action({ type: "inbox", op: "later", instanceId: id })),
        button("dismiss", () => action({ type: "inbox", op: "dismiss", instanceId: id })),
      );
      if (row.kind === "done" || row.kind === "error") bar.append(button("next ▸", () => sendFrom(c, "next"), "inext"));
    }
    root.append(bar);
    return c;
  }

  function updateCard(c: Card, row: PhoneRow): void {
    c.row = row;
    const now = nowS();
    const later = row.laterUntil !== null && row.laterUntil > now;
    const wasSent = sent.get(row.key) === row.since;
    c.root.className = `icard ik-${row.kind}` + (later ? " later" : "") + (wasSent ? " sent" : "") + (c.root.classList.contains("focus") ? " focus" : "");
    (c.root.querySelector(".ititle") as HTMLElement).textContent = row.title || row.projectName;
    c.meta.textContent = metaText(row, now);

    if (c.choice && c.ask) {
      const choice = snap?.instances.find((i) => i.id === row.instanceId)?.choice ?? null;
      c.choice.update(choice);
      // The desktop doesn't know what it asks (a prompt only the terminal shows).
      c.ask.classList.toggle("hidden", choice !== null);
      if (!choice) c.ask.replaceChildren(el("span", "", row.ask?.text ?? "waiting for you"), button("terminal", () => open.console(row.instanceId ?? "", true)));
    }

    const shown = phoneShown(row);
    const key = JSON.stringify([row.kind, row.reply, row.summary, row.media.length, row.edited, row.decisions, c.full, wasSent]);
    if (key === c.drawn) return;
    c.drawn = key;
    const parts = row.kind === "run" ? [el("div", "", `${row.decisions} ${row.decisions === 1 ? "decision" : "decisions"} waiting in its control room`)] : drawShown(shown, row, c.full);
    if (wasSent) parts.push(el("div", "imark", "sent — it leaves the inbox when the session starts"));
    c.body.replaceChildren(...parts);
  }

  function draw(s: RemoteSnapshot): PhoneRow[] {
    snap = s;
    const rows = phoneRows(s, nowS());
    const seen = new Set<string>();
    for (const row of rows) {
      seen.add(row.key);
      let c = cards.get(row.key);
      if (c && c.kind !== row.kind) {
        c.root.remove();
        c = undefined;
      }
      if (!c) {
        c = buildCard(row);
        cards.set(row.key, c);
      }
      updateCard(c, row);
      list.appendChild(c.root); // into order; a live element keeps its focus and text
    }
    for (const [key, c] of cards) {
      if (seen.has(key)) continue;
      c.root.remove();
      cards.delete(key);
      sent.delete(key);
    }
    return rows;
  }

  return {
    draw,
    card: (key) => cards.get(key)?.root ?? null,
    sendFrom: (key, how) => {
      const c = cards.get(key);
      if (c) sendFrom(c, how);
    },
    tick: () => {
      const now = nowS();
      for (const c of cards.values()) c.meta.textContent = metaText(c.row, now);
    },
  };
}

/** What the counts line says: "1 needs you · 2 done". */
export function countsText(rows: readonly PhoneRow[]): string {
  const counts = inboxCounts(rows);
  return [counts.needsYou ? `${counts.needsYou} need${counts.needsYou === 1 ? "s" : ""} you` : "", counts.done ? `${counts.done} done` : ""].filter(Boolean).join(" · ");
}
