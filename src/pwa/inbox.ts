// The phone's inbox (efficiency plan I4): what waits on you on the shown machine,
// first on the dashboard, in the desktop panel's order. The cards are
// `inboxCards.ts`; every action goes to the desktop, whose list this is, so an item
// handled here leaves the desktop's panel, and one handled there leaves here with the
// next snapshot. A tapped push opens its item (`focusItem`).

import type { RemoteSnapshot } from "../remote/protocol";
import { $ } from "./dom";
import { countsText, createInboxList, type InboxList, type InboxOpeners } from "./inboxCards";
import { action } from "./net";

/** How long a card a push opened stays marked. */
const FOCUS_MS = 2500;
/** How often the cards' "waiting 12 min" is repainted between snapshots. */
const TICK_MS = 15_000;

/** Show a session's item, as a tapped push asks: scrolled to and marked. False when
 *  it has none (the push is older than the item, or it was handled meanwhile). */
export function focusItem(instanceId: string): boolean {
  const c = phone?.card(instanceId);
  if (!c) return false;
  c.classList.add("focus");
  c.scrollIntoView({ block: "center", behavior: "smooth" });
  setTimeout(() => c.classList.remove("focus"), FOCUS_MS);
  return true;
}

let phone: InboxList | null = null;

/** Wire the phone's inbox; returns what to call with each snapshot. */
export function initInbox(openers: InboxOpeners): (s: RemoteSnapshot) => void {
  const shown = createInboxList($("inbox-list"), { ...openers, send: action });
  phone = shown;
  setInterval(() => shown.tick(), TICK_MS);
  return (s) => {
    const rows = shown.draw(s);
    $("inbox").classList.toggle("hidden", rows.length === 0);
    $("inbox-count").textContent = countsText(rows);
  };
}
