// @vitest-environment jsdom
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { openMediaViewer, type MediaRef } from "./media";
import {
  deliverNotes,
  frameAt,
  newFrame,
  noteCount,
  noteOut,
  notesOf,
  notesText,
  openNoteEditor,
  pinsBefore,
  renumber,
  secs,
  setTrim,
  trimWords,
  type NoteFrame,
  type NoteSet,
} from "./notes";
import type { Mark } from "../sketch/model";

const clip: MediaRef = { kind: "video", src: "wbmedia://glow", label: "glow.mp4", id: "a1", path: "out/glow.mp4" };
const pic: MediaRef = { kind: "image", src: "data:image/png;base64,AA", label: "hero.png" };

const image = (w = 1000, h = 500) => Object.assign(document.createElement("canvas"), { width: w, height: h });
const pin = (x: number, y: number, text: string, n = 0): Mark => ({ kind: "pin", color: "red", size: 14, at: [x, y], n, text });

function frame(ref: MediaRef, t: number | null, marks: Mark[] = []): NoteFrame {
  const f = newFrame(ref, t, image(), true);
  f.doc = { ...f.doc, marks };
  return f;
}

beforeAll(() => {
  // jsdom has neither; the pad only needs them to exist.
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
  HTMLCanvasElement.prototype.getContext = (() => null) as unknown as HTMLCanvasElement["getContext"];
});

afterEach(() => {
  document.body.replaceChildren();
});

describe("the notes", () => {
  it("numbers pins across frames and counts what would go", () => {
    const set: NoteSet = {
      frames: [frame(clip, 1.24, [pin(400, 310, "too bright"), pin(710, 100, "flickers")]), frame(pic, null, [pin(500, 250, "hard shadow")])],
      trims: [],
    };
    renumber(set);
    expect(set.frames.flatMap((f) => f.doc.marks.map((m) => (m.kind === "pin" ? m.n : 0)))).toEqual([1, 2, 3]);
    expect(pinsBefore(set, set.frames[1])).toBe(2);
    expect(pinsBefore(set, frame(pic, null))).toBe(3);
    // A frame drawn on without a pin counts once; a trim counts.
    set.frames.push(frame(pic, null, [{ kind: "arrow", color: "red", size: 4, from: [0, 0], to: [9, 9] }]));
    setTrim(set, clip, "from", 0.8);
    expect(noteCount(set)).toBe(5);
  });

  it("finds a frame already marked near the same moment", () => {
    const f = frame(clip, 1.24, [pin(1, 1, "x")]);
    const set: NoteSet = { frames: [f], trims: [] };
    expect(frameAt(set, { ...clip }, 1.27)).toBe(f);
    expect(frameAt(set, clip, 1.4)).toBeUndefined();
    expect(frameAt(set, pic, null)).toBeUndefined();
  });

  it("keeps a trim's ends in order", () => {
    const set: NoteSet = { frames: [], trims: [] };
    setTrim(set, clip, "to", 0.8);
    expect(trimWords(set.trims[0])).toBe("up to 0.8 s");
    setTrim(set, clip, "from", 2.4);
    expect(set.trims).toHaveLength(1);
    expect(trimWords(set.trims[0])).toBe("0.8–2.4 s");
    expect(secs(1.23456)).toBe("1.23 s");
  });

  it("says each pin's file, moment, place and words, with the frame where its picture goes", () => {
    const set: NoteSet = {
      frames: [
        frame(clip, 1.24, [pin(400, 310, "too bright"), pin(710, 100, "flickers"), { kind: "pen", color: "red", size: 4, points: [[1, 1, 0.5]] }]),
        frame(pic, null, [pin(500, 250, "hard shadow"), { kind: "text", color: "red", size: 4, at: [1, 1], text: "redo" }]),
      ],
      trims: [],
    };
    renumber(set);
    setTrim(set, clip, "from", 0.8);
    setTrim(set, clip, "to", 2.4);
    expect(notesText(set, ["[image aa.png]", null])).toBe(
      [
        "My notes on what you showed. A time is seconds into the clip. A place is how far across and down the frame. Each marked frame is attached, its notes numbered on it.",
        "glow.mp4 (out/glow.mp4) at 1.24 s: [image aa.png]\n1. 40% across, 62% down: too bright\n2. 71% across, 20% down: flickers\nAlso drawn on it: 1 stroke.",
        'hero.png: (no picture: the frame couldn\'t be copied)\n3. 50% across, 50% down: hard shadow\nWritten on it: "redo".',
        "Only 0.8–2.4 s of glow.mp4 (out/glow.mp4) matters.",
      ].join("\n\n"),
    );
    expect(notesText({ frames: [frame(pic, null)], trims: [] }, [])).toBe("");
  });

  it("sends each picture up and puts the words in, a failed one said missing", async () => {
    const set: NoteSet = { frames: [frame(clip, 1, [pin(1, 1, "a")]), frame(pic, null, [pin(1, 1, "b")])], trims: [] };
    renumber(set);
    const out = { pictures: [new Blob(["1"]), new Blob(["2"])], text: (names: readonly (string | null)[]) => notesText(set, names) };
    const put = vi.fn();
    let n = 0;
    await deliverNotes(out, async (_png, name) => (++n === 2 ? Promise.reject(new Error("down")) : `[image ${name}]`), put);
    expect(put).toHaveBeenCalledTimes(1);
    const text = put.mock.calls[0][0] as string;
    expect(text).toContain("at 1 s: [image note-1.png]");
    expect(text).toContain("hero.png: (no picture");
  });

  it("leaves unmarked frames out of what goes", async () => {
    const set: NoteSet = { frames: [frame(clip, 1), frame(pic, null, [pin(1, 1, "b")])], trims: [] };
    const out = await noteOut(set);
    // jsdom draws nothing, so the one marked frame has no picture.
    expect(out.pictures).toEqual([null]);
    expect(out.text([null])).toContain("hero.png");
    expect(out.text([null])).not.toContain("glow.mp4");
  });
});

describe("marking a frame", () => {
  const down = (target: Element) => target.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, button: 0, clientX: 40, clientY: 30 }));
  const key = (target: Element, k: string) => target.dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true }));

  it("pins a numbered note with its words, and done keeps it", async () => {
    const host = document.body.appendChild(document.createElement("div"));
    const set: NoteSet = { frames: [frame(pic, null, [pin(1, 1, "first")])], trims: [] };
    renumber(set);
    const f = frame(clip, 2);
    const closed = vi.fn();
    openNoteEditor(host, set, f, closed);
    const ask = host.querySelector<HTMLFormElement>(".wb-note-ask")!;
    expect(ask.hidden).toBe(true);
    down(host.querySelector("canvas")!);
    expect(ask.hidden).toBe(false);
    const input = host.querySelector<HTMLInputElement>(".wb-note-ask-input")!;
    // The second note in the set: it follows the other frame's.
    expect(input.placeholder).toMatch(/^note 2:/);
    input.value = "too bright";
    ask.requestSubmit();
    await Promise.resolve();
    await Promise.resolve();
    expect(ask.hidden).toBe(true);
    const done = [...host.querySelectorAll("button")].find((b) => b.textContent === "done")!;
    done.click();
    expect(closed).toHaveBeenCalled();
    expect(host.querySelector(".wb-note-editor")).toBeNull();
    expect(set.frames).toEqual([set.frames[0], f]);
    expect(f.doc.marks).toEqual([expect.objectContaining({ kind: "pin", n: 2, text: "too bright" })]);
  });

  it("leaves the set as it was on Esc, and a note without words isn't pinned", async () => {
    const host = document.body.appendChild(document.createElement("div"));
    const set: NoteSet = { frames: [], trims: [] };
    const f = frame(pic, null);
    openNoteEditor(host, set, f, () => {});
    down(host.querySelector("canvas")!);
    const input = host.querySelector<HTMLInputElement>(".wb-note-ask-input")!;
    key(input, "Escape");
    await Promise.resolve();
    expect(host.querySelector<HTMLFormElement>(".wb-note-ask")!.hidden).toBe(true);
    // The pen, then Esc on the editor: nothing kept.
    key(host.querySelector(".wb-note-editor")!, "p");
    expect(host.querySelector('[data-tool="pen"]')!.getAttribute("aria-pressed")).toBe("true");
    key(host.querySelector(".wb-note-editor")!, "Escape");
    expect(host.querySelector(".wb-note-editor")).toBeNull();
    expect(set.frames).toEqual([]);
  });
});

describe("the viewer's notes", () => {
  const buttons = (host: Element) => [...host.querySelectorAll<HTMLButtonElement>(".wb-media-bar .wb-media-btn")];
  const named = (host: Element, text: string | RegExp) =>
    buttons(host).find((b) => (typeof text === "string" ? b.textContent === text : text.test(b.textContent ?? "")));

  it("offers note for pictures and clips, in and out for clips, nothing without a host to take them", () => {
    const host = document.body.appendChild(document.createElement("div"));
    const sound: MediaRef = { kind: "audio", src: "wbmedia://s", label: "s.wav" };
    const v = openMediaViewer(host, [pic, clip, sound], 0, { notes: () => {} });
    expect(named(host, "note")!.hidden).toBe(false);
    expect(named(host, "in")!.hidden).toBe(true);
    v.close();
    openMediaViewer(host, [pic, clip, sound], 1, { notes: () => {} });
    expect(named(host, "in")!.hidden).toBe(false);
    expect(named(host, "out")!.hidden).toBe(false);
    openMediaViewer(host, [pic, clip, sound], 2, { notes: () => {} });
    expect(named(host, "note")!.hidden).toBe(true);
    openMediaViewer(host, [pic], 0, {});
    expect(named(host, "note")).toBeUndefined();
  });

  it("marks a clip's part with in and out, and to prompt hands every note over and closes", async () => {
    const host = document.body.appendChild(document.createElement("div"));
    const set = notesOf(host);
    set.frames.push(frame(pic, null, [pin(500, 250, "hard shadow", 1)]));
    const notes = vi.fn();
    openMediaViewer(host, [pic, clip], 1, { notes });
    expect(named(host, /^to prompt/)!.textContent).toBe("to prompt (1)");
    const video = host.querySelector("video")!;
    Object.defineProperty(video, "currentTime", { value: 0.8, writable: true });
    named(host, "in")!.click();
    video.currentTime = 2.4;
    named(host, "out")!.click();
    expect(named(host, /^only/)!.textContent).toBe("only 0.8–2.4 s ✕");
    expect(named(host, /^to prompt/)!.textContent).toBe("to prompt (2)");
    named(host, /^to prompt/)!.click();
    await vi.waitFor(() => expect(notes).toHaveBeenCalledTimes(1));
    expect(host.querySelector(".wb-media-viewer")).toBeNull();
    const text = notes.mock.calls[0][0].text([null]) as string;
    expect(text).toContain("1. 50% across, 50% down: hard shadow");
    expect(text).toContain("Only 0.8–2.4 s of glow.mp4 (out/glow.mp4) matters.");
    // Sent: the set is empty again.
    expect(noteCount(set)).toBe(0);
  });

  it("keeps notes not sent when the viewer closes, and drop forgets them", () => {
    const host = document.body.appendChild(document.createElement("div"));
    notesOf(host).frames.push(frame(pic, null, [pin(1, 1, "x", 1)]));
    openMediaViewer(host, [pic], 0, { notes: () => {} }).close();
    openMediaViewer(host, [pic], 0, { notes: () => {} });
    expect(named(host, /^to prompt/)!.hidden).toBe(false);
    named(host, "drop notes")!.click();
    expect(named(host, /^to prompt/)!.hidden).toBe(true);
    expect(noteCount(notesOf(host))).toBe(0);
  });
});
