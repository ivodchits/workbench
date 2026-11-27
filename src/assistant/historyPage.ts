// A thread's history in pages, newest first: `thread.open` with a `limit` answers
// with the newest `limit` messages (or the `limit` before `before`, a seq), and the
// surface asks for older ones as you scroll up. Without a `limit` the whole thread
// comes, as it always did, so an older surface still works.
//
// Pure: the engine slices with `pageOf`, the surfaces fold pages in with
// `mergeHistory` (`pwa/duckStore.ts`, the drawer's `duckState.ts`).

import type { StoredMessage } from "../ipc/assistant";

/** How many messages a surface asks for at a time. They come one per frame,
 *  newest first (`streamedPage`), so the first shows as soon as it's there. */
export const HISTORY_PAGE = 20;
/** The most a surface may ask for at once. */
export const HISTORY_MAX = 500;

/** The page of `all` (sorted by seq) ending before `before` (none: the newest),
 *  at most `limit` long; `more`: older messages exist. */
export function pageOf(
  all: readonly StoredMessage[],
  before: number | undefined,
  limit: number | undefined,
): { messages: StoredMessage[]; more: boolean } {
  const upTo = before === undefined ? all : all.filter((m) => m.seq < before);
  if (limit === undefined) return { messages: [...upTo], more: false };
  const n = Math.max(1, Math.min(HISTORY_MAX, Math.floor(limit)));
  const start = Math.max(0, upTo.length - n);
  return { messages: upTo.slice(start), more: start > 0 };
}

/** A page as the engine sends it: one message per `history` frame, newest
 *  first. The first frame is the newest page (`before` as asked: absent for the
 *  newest), each next one the message before the last; the last says `end`. An
 *  empty page is one empty frame. Each frame joins up with what came before it,
 *  so `mergeHistory` folds them in one by one. */
export function streamedPage(
  all: readonly StoredMessage[],
  before: number | undefined,
  limit: number,
): { messages: StoredMessage[]; before?: number; more: boolean; end: boolean }[] {
  const { messages, more } = pageOf(all, before, limit);
  if (!messages.length) return [{ messages: [], ...(before !== undefined && { before }), more, end: true }];
  const frames = [];
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    const at = i === messages.length - 1 ? before : messages[i + 1].seq;
    frames.push({ messages: [m], ...(at !== undefined && { before: at }), more: i > 0 || more, end: i === 0 });
  }
  return frames;
}

/** Is `ms` a run with no gaps? */
function contiguous(ms: readonly StoredMessage[]): boolean {
  for (let i = 1; i < ms.length; i++) if (ms[i].seq !== ms[i - 1].seq + 1) return false;
  return true;
}

/** What the surface has of a thread once a `history` page arrives. `before`
 *  undefined: the newest page, which wins over what was had in its range (a
 *  refetch); what was had just before it (older pages) and after it (a live
 *  message that overtook it) stays when it joins up without a gap. An older page
 *  goes in front, if it ends where the thread as had starts; one that doesn't join
 *  (stale: the thread was refetched meanwhile) is dropped. */
export function mergeHistory(
  have: readonly StoredMessage[] | undefined,
  page: readonly StoredMessage[],
  before: number | null | undefined,
): StoredMessage[] {
  const had = have && contiguous(have) ? have : [];
  if (before === undefined || before === null) {
    if (!page.length) return [];
    const from = page[0].seq;
    const last = page[page.length - 1].seq;
    const older = had.filter((m) => m.seq < from);
    const newer = had.filter((m) => m.seq > last);
    return [
      ...(older.length && older[older.length - 1].seq === from - 1 ? older : []),
      ...page,
      ...(newer.length && newer[0].seq === last + 1 ? newer : []),
    ];
  }
  if (!had.length) return [...page];
  const first = had[0].seq;
  const front = page.filter((m) => m.seq < first);
  if (!front.length || front[front.length - 1].seq !== first - 1) return [...had];
  return [...front, ...had];
}

/** Older messages than `ms` exist (seqs count from 0). */
export function hasOlder(ms: readonly StoredMessage[] | undefined): boolean {
  return !!ms?.length && ms[0].seq > 0;
}

/** How many messages went in front between `was` and `now` (0: none, or another
 *  thread): the view keeps its place over them. */
export function prependedCount(was: readonly StoredMessage[] | undefined, now: readonly StoredMessage[] | undefined): number {
  if (!was?.length || !now?.length || was === now) return 0;
  if (was[0].threadId !== now[0].threadId) return 0;
  const i = now.findIndex((m) => m.seq === was[0].seq);
  return i > 0 ? i : 0;
}

/** The scrollTop that keeps the same content under the eye after the list grew
 *  from `heightBefore` to `heightAfter` by what went in above it. */
export function anchoredTop(top: number, heightBefore: number, heightAfter: number): number {
  return Math.max(0, top + (heightAfter - heightBefore));
}
