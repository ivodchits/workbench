// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { advance, clipAt, comparable, FITTED, letter, openCompare, openComparePicker, pickText, placed, withPick, zoomedAt } from "./compare";
import { attachMediaViewer, mediaStrip, openMediaViewer, type MediaRef } from "./media";

const pic = (label: string, variant?: string): MediaRef => ({ kind: "image", src: `data:image/png;base64,${label}`, label, variant });
const clip = (label: string): MediaRef => ({ kind: "video", src: `wbmedia://${label}`, label });

describe("the shared view and clock", () => {
  it("names picks by letter and the variant, else the file", () => {
    expect([letter(0), letter(3)]).toEqual(["A", "D"]);
    expect(pickText(1, pic("b.png", "glow 1.5"))).toBe("I pick B (glow 1.5)");
    expect(pickText(0, pic("a.png"))).toBe("I pick A (a.png)");
    expect(withPick("", "I pick A (x)")).toBe("I pick A (x)");
    expect(withPick("hm", "I pick A (x)")).toBe("hm\nI pick A (x)");
  });

  it("leaves out what can't be compared", () => {
    expect(comparable(pic("a"))).toBe(true);
    expect(comparable(clip("c"))).toBe(true);
    expect(comparable({ kind: "file", src: "", label: "f" })).toBe(false);
    expect(comparable({ ...pic("a"), gone: true })).toBe(false);
    expect(comparable({ kind: "file", src: "", label: "big", held: "video" })).toBe(false);
  });

  it("fits each picture to its pane, and a zoom keeps the same point of each still", () => {
    const small = { w: 400, h: 300, nw: 800, nh: 600 };
    const big = { w: 400, h: 300, nw: 1600, nh: 1200 };
    expect(placed(FITTED, small)).toEqual({ s: 0.5, x: 0, y: 0 });
    expect(placed(FITTED, big)).toEqual({ s: 0.25, x: 0, y: 0 });
    // Zoom 2× about a point 100 px right of the centre: that point stays put.
    const v = zoomedAt(FITTED, 2, 100, 0);
    for (const pane of [small, big]) {
      const before = placed(FITTED, pane);
      const after = placed(v, pane);
      const at = (p: { s: number; x: number }) => (300 - p.x) / p.s; // picture x under screen x 300
      expect(at(after)).toBeCloseTo(at(before));
    }
  });

  it("runs to the longest clip's end, then wraps when looping or stops", () => {
    expect(advance(1, 0.5, 2, 3, true)).toEqual({ t: 2, wrapped: false, ended: false });
    expect(advance(2.9, 0.2, 1, 3, true).wrapped).toBe(true);
    expect(advance(2.9, 0.2, 1, 3, true).t).toBeCloseTo(0.1);
    expect(advance(2.9, 0.2, 1, 3, false)).toEqual({ t: 3, wrapped: false, ended: true });
    expect(clipAt(1.5, 3)).toEqual({ at: 1.5, running: true });
    // A shorter clip holds its last frame.
    expect(clipAt(1.5, 1)).toEqual({ at: 0.95, running: false });
  });
});

// jsdom has no media playback: each element keeps its own time and paused state.
function fakeMedia(host: HTMLElement, durations: number[]) {
  const media = [...host.querySelectorAll<HTMLMediaElement>("video, audio")];
  media.forEach((m, i) => {
    let paused = true;
    Object.defineProperty(m, "paused", { get: () => paused });
    Object.defineProperty(m, "currentTime", { value: 0, writable: true });
    Object.defineProperty(m, "duration", { value: durations[i] });
    m.play = () => {
      paused = false;
      return Promise.resolve();
    };
    m.pause = () => void (paused = true);
  });
  for (const m of media) m.dispatchEvent(new Event("loadedmetadata"));
  return media;
}

let frames: FrameRequestCallback[] = [];
beforeEach(() => {
  frames = [];
  vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => frames.push(cb));
  vi.stubGlobal("cancelAnimationFrame", () => {});
  vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
  vi.spyOn(performance, "now").mockReturnValue(0);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  document.body.replaceChildren();
});

/** Run the next animation frame at `ms`. */
const frameAt = (ms: number) => {
  const next = frames;
  frames = [];
  for (const cb of next) cb(ms);
};

function host(): HTMLElement {
  const h = document.createElement("div");
  document.body.append(h);
  return h;
}

describe("the compare view", () => {
  it("plays three clips of different lengths in step, and loops them together", () => {
    const h = host();
    openCompare(h, [clip("one"), clip("two"), clip("three")]);
    const [a, b, c] = fakeMedia(h, [1, 2, 3]);
    expect(h.querySelector(".wb-media-count")?.textContent).toBe("0.0 / 3.0 s");
    expect([a.paused, b.paused, c.paused]).toEqual([false, false, false]);

    frameAt(1500);
    // The shortest holds its last frame; the others are where the clock is.
    expect(a.paused).toBe(true);
    expect(a.currentTime).toBeCloseTo(0.95);
    expect(b.paused).toBe(false);
    expect(c.paused).toBe(false);

    frameAt(3200);
    // Past the longest's end: all start again together.
    for (const m of [a, b, c]) {
      expect(m.paused).toBe(false);
      expect(m.currentTime).toBeCloseTo(0.2);
    }
  });

  it("one seek and one pause move them all", () => {
    const h = host();
    openCompare(h, [clip("one"), clip("two")]);
    const media = fakeMedia(h, [2, 4]);
    const seek = h.querySelector<HTMLInputElement>(".wb-compare-seek")!;
    seek.value = "1.5";
    seek.dispatchEvent(new Event("input"));
    expect(media.map((m) => m.currentTime)).toEqual([1.5, 1.5]);
    h.querySelector<HTMLElement>(".wb-compare")!.dispatchEvent(new KeyboardEvent("keydown", { key: " ", bubbles: true }));
    expect(media.every((m) => m.paused)).toBe(true);
  });

  it("puts a pick in the composer through the host and closes", () => {
    const h = host();
    const pick = vi.fn();
    openCompare(h, [pic("a.png", "soft"), pic("b.png", "hard")], { pick });
    const names = [...h.querySelectorAll(".wb-compare-name")].map((n) => n.textContent);
    expect(names).toEqual(["A · soft", "B · hard"]);
    [...h.querySelectorAll<HTMLElement>(".wb-media-btn")].find((b) => b.textContent === "pick B")!.click();
    expect(pick).toHaveBeenCalledWith("I pick B (hard)");
    expect(h.querySelector(".wb-compare")).toBeNull();
  });

  it("shows two one at a time in A/B, B while Space is held", () => {
    const h = host();
    openCompare(h, [pic("a.png"), pic("b.png")]);
    const root = h.querySelector<HTMLElement>(".wb-compare")!;
    [...root.querySelectorAll<HTMLElement>(".wb-media-btn")].find((b) => b.textContent === "A/B")!.click();
    const panes = [...root.querySelectorAll<HTMLElement>(".wb-compare-pane")];
    expect(panes.map((p) => p.hidden)).toEqual([false, true]);
    root.dispatchEvent(new KeyboardEvent("keydown", { key: " ", bubbles: true }));
    expect(panes.map((p) => p.hidden)).toEqual([true, false]);
    root.dispatchEvent(new KeyboardEvent("keyup", { key: " ", bubbles: true }));
    expect(panes.map((p) => p.hidden)).toEqual([false, true]);
  });

  it("takes four at most, and no files", () => {
    const h = host();
    openCompare(h, [pic("1"), { kind: "file", src: "", label: "doc.pdf" }, pic("2"), pic("3"), pic("4"), pic("5")]);
    expect(h.querySelectorAll(".wb-compare-pane")).toHaveLength(4);
  });
});

describe("getting to compare", () => {
  it("a set of variants' strip has its letters and opens compare in one click", () => {
    const h = host();
    const scope = document.createElement("div");
    scope.append(mediaStrip([pic("a.png", "soft"), pic("b.png", "hard"), pic("c.png", "none")], "glow", true));
    h.append(scope);
    attachMediaViewer(scope, h);
    expect([...scope.querySelectorAll(".wb-tx-variant")].map((v) => v.textContent)).toEqual(["A · soft", "B · hard", "C · none"]);
    scope.querySelector<HTMLElement>(".wb-tx-compare")!.click();
    expect(h.querySelector(".wb-compare .wb-media-label")?.textContent).toBe("compare · glow");
    expect(h.querySelectorAll(".wb-compare-pane")).toHaveLength(3);
  });

  it("a strip that isn't a set has no compare button", () => {
    expect(mediaStrip([pic("a"), pic("b")], "two").querySelector(".wb-tx-compare")).toBeNull();
  });

  it("the viewer's compare ticks the one it showed, then two to four of the rest", () => {
    const h = host();
    const list = [pic("a"), pic("b"), pic("c")];
    openMediaViewer(h, list, 1);
    [...h.querySelectorAll<HTMLElement>(".wb-media-btn")].find((b) => b.textContent === "compare")!.click();
    const go = [...h.querySelectorAll<HTMLButtonElement>(".wb-media-btn")].find((b) => b.textContent?.startsWith("compare"))!;
    expect(go.disabled).toBe(true);
    const cards = [...h.querySelectorAll<HTMLElement>(".wb-compare-pick")];
    expect(cards[1].classList.contains("wb-compare-picked")).toBe(true);
    cards[2].click();
    expect(go.disabled).toBe(false);
    expect(go.textContent).toBe("compare 2");
    go.click();
    expect([...h.querySelectorAll(".wb-compare-name")].map((n) => n.textContent)).toEqual(["A · b", "B · c"]);
    // Back goes to the picker with the same ticks.
    [...h.querySelectorAll<HTMLElement>(".wb-media-btn")].find((b) => b.textContent === "‹ back")!.click();
    expect(h.querySelectorAll(".wb-compare-picked")).toHaveLength(2);
  });

  it("the picker's back returns to the viewer", () => {
    const h = host();
    const back = vi.fn();
    openComparePicker(h, [pic("a"), pic("b")], 0, {}, back);
    [...h.querySelectorAll<HTMLElement>(".wb-media-btn")].find((b) => b.textContent === "‹ back")!.click();
    expect(back).toHaveBeenCalled();
  });
});
