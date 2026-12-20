// The inbox in the office (efficiency plan I5): the desktop panel's list, every
// machine's, in a window of its own over the office, opened from the sidebar (or `I`).
// Its cards are the phone's (`pwa/inboxCards.ts`): a question or permission is answered on
// its own choice card, a finished turn shows its summary or last paragraph with a
// reply field, next ▸, later and dismiss, and a run opens the control room. All of it
// goes to the machine whose list it is, as the desktop's own actions, so an item dealt
// with here leaves the desktop's panel and the phone's.
//
// Picking an item picks its worker, so their session (the transcript, the composer)
// is in the sidebar beside the list. The keys are the desktop panel's
// (`state/inboxKeys.ts`): ↑/↓ move, Enter opens the session (the window closes, the
// worker stays picked), R replies (Enter in the field sends, Esc comes back), N is
// next, L later, X dismisses, Esc closes. A prompt's answer is its digit or a click,
// never Enter. Answered or dismissed, an item leaves and the one after it is picked.

import type { RemoteSnapshot } from "../remote/protocol";
import { countsText, createInboxList } from "../pwa/inboxCards";
import type { PhoneRow } from "../pwa/inboxList";
import { el } from "../pwa/dom";
import { inboxKey, keepSelection, moveSelection } from "../state/inboxKeys";
import type { Link } from "./net";

/** How often the cards' "waiting 12 min" is repainted while the window is open. */
const TICK_MS = 15_000;

export interface InboxWindowHooks {
  /** Pick the session's worker, so the sidebar shows it. */
  pick(instanceId: string): void;
  /** Open the session: the window has closed and its worker is to be picked. */
  open(instanceId: string): void;
  /** Open the control room (a run's decisions). */
  run(): void;
  closed(): void;
}

export interface InboxWindow {
  readonly open: boolean;
  show(): void;
  close(): void;
  update(s: RemoteSnapshot): void;
  /** A key pressed while it's open: the list's, or nothing (the sidebar's own). */
  key(e: KeyboardEvent): void;
}

export function createInboxWindow(root: HTMLElement, link: Link, hooks: InboxWindowHooks): InboxWindow {
  const title = el("h2", "", "Inbox");
  const sub = el("span", "sub");
  const close = el("button", "close", "✕");
  close.type = "button";
  close.title = "close (Esc)";
  const head = el("header");
  head.append(title, sub, close);
  const keys = el("p", "ikeys", "↑↓ pick · 1–9 answer · Enter open · R reply · N next ▸ · L later · X dismiss · Esc close");
  const empty = el("p", "muted empty", "Nothing is waiting on you.");
  const list = el("div", "list");
  const win = el("div", "window");
  win.tabIndex = -1;
  win.append(head, keys, empty, list);
  root.replaceChildren(win);

  let rows: PhoneRow[] = [];
  let selected: string | null = null;
  /** Where the selection was, so the one after it is picked when it leaves. */
  let lastIndex = 0;
  /** The session last picked, so a snapshot doesn't pick it again. */
  let picked: string | null = null;
  let timer: ReturnType<typeof setInterval> | null = null;

  const cards = createInboxList(list, {
    send: (action) => void link.send(action),
    console: (id) => openItem(id),
    run: () => {
      shut();
      hooks.run();
    },
  });

  const rowOf = (key: string | null) => rows.find((r) => r.key === key) ?? null;

  function shut(): void {
    if (root.hidden) return;
    root.hidden = true;
    if (timer) clearInterval(timer);
    timer = null;
    hooks.closed();
  }

  function openItem(instanceId: string): void {
    shut();
    picked = instanceId;
    hooks.open(instanceId);
  }

  /** Mark the selection, and pick its worker when it's a new one. */
  function mark(scroll: boolean): void {
    const at = selected === null ? -1 : rows.findIndex((r) => r.key === selected);
    if (at >= 0) lastIndex = at;
    for (const r of rows) cards.card(r.key)?.classList.toggle("picked", r.key === selected);
    const card = cards.card(selected ?? "");
    if (scroll) card?.scrollIntoView({ block: "nearest" });
    const id = rowOf(selected)?.instanceId ?? null;
    if (id && id !== picked && !root.hidden) {
      picked = id;
      hooks.pick(id);
    }
  }

  function select(key: string | null): void {
    selected = key;
    mark(true);
  }

  function draw(s: RemoteSnapshot): void {
    rows = cards.draw(s);
    sub.textContent = countsText(rows);
    empty.hidden = rows.length > 0;
    selected = keepSelection(
      rows.map((r) => r.key),
      selected,
      lastIndex,
    );
    mark(false);
  }

  // A click on a card, off its controls, picks it.
  list.addEventListener("click", (e) => {
    const t = e.target instanceof Element ? e.target : null;
    if (!t || t.closest("button, textarea, a")) return;
    const card = t.closest(".icard");
    const row = rows.find((r) => cards.card(r.key) === card);
    if (row) select(row.key);
  });
  close.onclick = shut;

  function answer(digit: string): void {
    const card = cards.card(selected ?? "");
    const option = [...(card?.querySelectorAll<HTMLButtonElement>(".wb-chc-option") ?? [])].find((b) => b.querySelector(".wb-chc-option-key")?.textContent === digit);
    option?.click();
  }

  return {
    get open() {
      return !root.hidden;
    },
    show() {
      if (!root.hidden) return;
      root.hidden = false;
      picked = null;
      timer = setInterval(() => cards.tick(), TICK_MS);
      mark(true);
      win.focus({ preventScroll: true });
    },
    close: shut,
    update: draw,
    key(e) {
      const t = e.target instanceof HTMLElement ? e.target : null;
      // The sidebar's composer, the session's own keys: not the list's.
      if (t && t !== document.body && !root.contains(t)) return;
      const typing = t?.tagName === "TEXTAREA" || t?.tagName === "INPUT";
      if (typing) {
        const card = t!.closest(".icard");
        const row = rows.find((r) => cards.card(r.key) === card);
        if (e.key === "Enter" && !e.shiftKey && !e.isComposing && row && t!.classList.contains("ifield")) {
          e.preventDefault();
          cards.sendFrom(row.key, "reply");
          win.focus({ preventScroll: true });
        } else if (e.key === "Escape") {
          e.preventDefault();
          win.focus({ preventScroll: true });
        }
        return;
      }
      if (/^[1-9]$/.test(e.key) && !e.ctrlKey && !e.altKey && !e.metaKey) {
        e.preventDefault();
        return answer(e.key);
      }
      const k = inboxKey(e);
      if (!k) return;
      // A focused button's own Enter (and Space) stays its click.
      if (k === "open" && t?.tagName === "BUTTON") return;
      e.preventDefault();
      if (k === "leave") return shut();
      if (k === "up" || k === "down") {
        return select(
          moveSelection(
            rows.map((r) => r.key),
            selected,
            k === "up" ? -1 : 1,
          ),
        );
      }
      const row = rowOf(selected);
      const id = row?.instanceId;
      if (!row) return;
      if (k === "open") {
        if (id) openItem(id);
        else {
          shut();
          hooks.run();
        }
      } else if (!id) return;
      else if (k === "reply") cards.card(row.key)?.querySelector<HTMLTextAreaElement>(".ifield")?.focus();
      else if (k === "next") {
        if (row.kind === "done" || row.kind === "error") cards.sendFrom(row.key, "next");
      } else link.send({ type: "inbox", op: k === "later" ? "later" : "dismiss", instanceId: id });
    },
  };
}
