import { describe, expect, it } from "vitest";
import type { StoredMessage } from "../ipc/assistant";
import { anchoredTop, hasOlder, HISTORY_MAX, mergeHistory, pageOf, prependedCount, streamedPage } from "./historyPage";

const m = (seq: number, threadId = "t"): StoredMessage => ({
  threadId,
  seq,
  ts: 1000 + seq,
  role: seq % 2 ? "assistant" : "user",
  content: [{ type: "text", text: `#${seq}` }],
  source: "phone",
});
const run = (from: number, to: number, threadId = "t") => Array.from({ length: to - from + 1 }, (_, i) => m(from + i, threadId));
const seqs = (ms: readonly StoredMessage[]) => ms.map((x) => x.seq);

describe("pageOf", () => {
  const all = run(0, 99);

  it("gives everything without a limit, as before", () => {
    expect(pageOf(all, undefined, undefined)).toEqual({ messages: all, more: false });
  });

  it("pages newest first: the newest, then each page before the last one's oldest", () => {
    const newest = pageOf(all, undefined, 40);
    expect(seqs(newest.messages)).toEqual(seqs(run(60, 99)));
    expect(newest.more).toBe(true);
    const older = pageOf(all, newest.messages[0].seq, 40);
    expect(seqs(older.messages)).toEqual(seqs(run(20, 59)));
    expect(older.more).toBe(true);
    const oldest = pageOf(all, older.messages[0].seq, 40);
    expect(seqs(oldest.messages)).toEqual(seqs(run(0, 19)));
    expect(oldest.more).toBe(false);
  });

  it("keeps a limit sane", () => {
    expect(pageOf(all, undefined, 0).messages).toHaveLength(1);
    expect(pageOf(run(0, 999), undefined, 10_000).messages).toHaveLength(HISTORY_MAX);
    expect(pageOf([], undefined, 40)).toEqual({ messages: [], more: false });
  });
});

describe("streamedPage", () => {
  const all = run(0, 99);

  it("sends a page one message per frame, newest first, the last saying end", () => {
    const frames = streamedPage(all, undefined, 3);
    expect(frames.map((f) => seqs(f.messages))).toEqual([[99], [98], [97]]);
    expect(frames.map((f) => f.before)).toEqual([undefined, 99, 98]);
    expect(frames.map((f) => f.end)).toEqual([false, false, true]);
    expect(frames.every((f) => f.more)).toBe(true);
    // The oldest page: no more after its last frame.
    const oldest = streamedPage(all, 2, 20);
    expect(oldest.map((f) => seqs(f.messages))).toEqual([[1], [0]]);
    expect(oldest[oldest.length - 1]).toMatchObject({ before: 1, more: false, end: true });
  });

  it("an empty page is one empty frame that ends it", () => {
    expect(streamedPage([], undefined, 20)).toEqual([{ messages: [], more: false, end: true }]);
    expect(streamedPage(all, 0, 20)).toEqual([{ messages: [], before: 0, more: false, end: true }]);
  });

  it("folded in frame by frame, the newest shows first and the page ends whole", () => {
    let have: ReturnType<typeof mergeHistory> | undefined;
    const shown: number[][] = [];
    for (const f of [...streamedPage(all, undefined, 20), ...streamedPage(all, 80, 20)]) {
      have = mergeHistory(have, f.messages, f.before);
      shown.push(seqs(have));
    }
    expect(shown[0]).toEqual([99]);
    expect(shown[1]).toEqual([98, 99]);
    expect(shown[shown.length - 1]).toEqual(seqs(run(60, 99)));
  });

  it("a refetch keeps what was loaded, from its first frame on", () => {
    // 40–99 loaded; the thread got a message meanwhile and is refetched.
    const now = run(0, 100);
    const first = streamedPage(now, undefined, 20)[0];
    expect(seqs(mergeHistory(run(40, 99), first.messages, first.before))).toEqual(seqs(run(40, 100)));
  });
});

describe("mergeHistory", () => {
  it("puts an older page in front of what's shown", () => {
    expect(seqs(mergeHistory(run(60, 99), run(20, 59), 60))).toEqual(seqs(run(20, 99)));
  });

  it("drops an older page that doesn't join up (the thread was refetched meanwhile)", () => {
    const have = run(80, 120);
    expect(mergeHistory(have, run(20, 59), 60)).toEqual(have);
  });

  it("a refetched newest page keeps the older pages already loaded", () => {
    const have = run(20, 99);
    const page = [...run(70, 99), m(100)];
    expect(seqs(mergeHistory(have, page, undefined))).toEqual(seqs(run(20, 100)));
  });

  it("drops what was had when the new newest page leaves a gap", () => {
    // An offline cache of 0–30, and the thread has moved on to 100.
    expect(seqs(mergeHistory(run(0, 30), run(60, 99), undefined))).toEqual(seqs(run(60, 99)));
  });

  it("keeps a live message that overtook the page", () => {
    expect(seqs(mergeHistory([...run(60, 99), m(100)], run(60, 99), undefined))).toEqual(seqs(run(60, 100)));
  });

  it("the newest page replaces what was had in its range", () => {
    const stale = run(60, 99).map((x) => ({ ...x, content: "old" }));
    const page = run(60, 99);
    expect(mergeHistory(stale, page, undefined)).toEqual(page);
    expect(mergeHistory(stale, [], undefined)).toEqual([]);
  });
});

describe("the view over pages", () => {
  it("knows older messages exist from the oldest seq", () => {
    expect(hasOlder(run(0, 5))).toBe(false);
    expect(hasOlder(run(3, 5))).toBe(true);
    expect(hasOlder(undefined)).toBe(false);
    expect(hasOlder([])).toBe(false);
  });

  it("counts what went in front, for keeping the place", () => {
    expect(prependedCount(run(60, 99), run(20, 99))).toBe(40);
    expect(prependedCount(run(60, 99), run(60, 100))).toBe(0);
    expect(prependedCount(run(60, 99, "a"), run(20, 99, "b"))).toBe(0);
    expect(prependedCount(undefined, run(20, 99))).toBe(0);
  });

  it("moves the scroll by what grew above, so the content doesn't jump", () => {
    // Reading at 120px from the top; a page of 1500px goes in above.
    expect(anchoredTop(120, 2000, 3500)).toBe(1620);
    expect(anchoredTop(0, 2000, 2000)).toBe(0);
  });
});
