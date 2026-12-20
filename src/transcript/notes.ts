// Notes on a frame (efficiency plan M2): point at what's wrong instead of saying
// where it is. In the viewer, "note" takes the frame on screen (a clip pauses
// there) and opens it under the sketch pad's tools plus a pin: a click pins a
// numbered note, its words typed in. "in" and "out" mark the part of a clip that
// matters. The notes gather across pictures and moments until "to prompt" makes
// them one prompt: each marked frame as a picture with its pins numbered on it,
// and for each pin the file, the time in seconds, the place and your words.
//
// The host turns the pictures into what its composer attaches (`ViewerActions.
// notes`): the desktop's pasted-image tokens, the phone's and office's uploads.

import { COLORS, emptyDoc, Sketch, type Mark, type PadTool, type SketchDoc } from "../sketch/model";
import { Pad } from "../sketch/pad";
import { sketchPng } from "../sketch/render";
import type { MediaRef } from "./media";
import { button, el } from "./viewerKit";

/** A marked frame's longest side, in pixels: enough to see, small enough to send. */
export const NOTE_SIDE = 1600;
/** Within this many seconds of a frame already marked, "note" opens that one again. */
export const SAME_FRAME = 0.05;
/** How long a clip's frame may take to come before the one on screen is used. */
const GRAB_TIMEOUT_MS = 8000;

export interface NoteFrame {
  ref: MediaRef;
  /** Where a clip was paused, in seconds; null for a picture. */
  t: number | null;
  /** The marks, over the frame at `doc.width` × `doc.height`. */
  doc: SketchDoc;
  image: CanvasImageSource;
  /** It can become a picture: a file served without CORS leaves the canvas
   *  unreadable, and then only the words go. */
  readable: boolean;
}

/** The part of a clip that matters, in seconds; either end may be open. */
export interface Trim {
  ref: MediaRef;
  from: number | null;
  to: number | null;
}

export interface NoteSet {
  frames: NoteFrame[];
  trims: Trim[];
}

/** What the viewer hands the host for "to prompt". */
export interface NoteOut {
  /** Each marked frame as a PNG, in order; null where none could be made. */
  pictures: (Blob | null)[];
  /** The prompt, with `names[i]` (an image token, say) where frame `i`'s picture
   *  goes; null where it has none. */
  text(names: readonly (string | null)[]): string;
}

/** Each host's notes, kept while it lives: closing the viewer doesn't lose them. */
const hostNotes = new WeakMap<HTMLElement, NoteSet>();

export function notesOf(host: HTMLElement): NoteSet {
  let set = hostNotes.get(host);
  if (!set) hostNotes.set(host, (set = { frames: [], trims: [] }));
  return set;
}

export function sameRef(a: MediaRef, b: MediaRef): boolean {
  return a === b || (!!a.id && a.id === b.id) || (!a.id && !b.id && a.src !== "" && a.src === b.src);
}

const pins = (doc: SketchDoc) => doc.marks.filter((m): m is Extract<Mark, { kind: "pin" }> => m.kind === "pin");

/** How many pins come before `frame` (in the set's order, or after them all when
 *  it isn't in it yet): its first pin's number is one more. */
export function pinsBefore(set: NoteSet, frame: NoteFrame): number {
  const at = set.frames.indexOf(frame);
  return (at < 0 ? set.frames : set.frames.slice(0, at)).reduce((n, f) => n + pins(f.doc).length, 0);
}

/** Number every pin 1, 2, … across the frames, in order. */
export function renumber(set: NoteSet): void {
  let n = 0;
  for (const f of set.frames) f.doc = { ...f.doc, marks: f.doc.marks.map((m) => (m.kind === "pin" ? { ...m, n: ++n } : m)) };
}

/** What "to prompt" would send: pins, frames marked without one, and trims. */
export function noteCount(set: NoteSet): number {
  const framed = set.frames.reduce((n, f) => n + (pins(f.doc).length || (f.doc.marks.length ? 1 : 0)), 0);
  return framed + set.trims.length;
}

/** The frame of `ref` at `t` already marked, if one is. */
export function frameAt(set: NoteSet, ref: MediaRef, t: number | null): NoteFrame | undefined {
  return set.frames.find((f) => sameRef(f.ref, ref) && (t === null || f.t === null || Math.abs(f.t - t) < SAME_FRAME));
}

/** Set one end of `ref`'s trim; the ends are kept in order. */
export function setTrim(set: NoteSet, ref: MediaRef, end: "from" | "to", t: number): void {
  let trim = set.trims.find((x) => sameRef(x.ref, ref));
  if (!trim) set.trims.push((trim = { ref, from: null, to: null }));
  trim[end] = t;
  if (trim.from !== null && trim.to !== null && trim.from > trim.to) [trim.from, trim.to] = [trim.to, trim.from];
}

export function dropTrim(set: NoteSet, ref: MediaRef): void {
  set.trims = set.trims.filter((x) => !sameRef(x.ref, ref));
}

export function trimOf(set: NoteSet, ref: MediaRef): Trim | undefined {
  return set.trims.find((x) => sameRef(x.ref, ref));
}

// ── the words ──

/** "1.24 s". */
export function secs(t: number): string {
  return `${Math.round(t * 100) / 100} s`;
}

/** "0.8–2.4 s", "from 0.8 s", "up to 2.4 s". */
export function trimWords(trim: Trim): string {
  const { from, to } = trim;
  if (from !== null && to !== null) return `${Math.round(from * 100) / 100}–${secs(to)}`;
  return from !== null ? `from ${secs(from)}` : `up to ${secs(to ?? 0)}`;
}

/** The file as the agent knows it: its name, and its path when that says more. */
function fileWords(ref: MediaRef): string {
  return ref.path && ref.path !== ref.label ? `${ref.label} (${ref.path})` : ref.label;
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** The marks with no words of their own, said in a line: "2 strokes, 1 arrow". */
function otherMarks(doc: SketchDoc): string[] {
  const count = (kinds: Mark["kind"][]) => doc.marks.filter((m) => kinds.includes(m.kind)).length;
  const lines: string[] = [];
  const drawn = [
    [count(["pen"]), "stroke", "strokes"],
    [count(["highlighter"]), "highlight", "highlights"],
    [count(["arrow"]), "arrow", "arrows"],
  ] as const;
  const said = drawn.filter(([n]) => n > 0).map(([n, one, many]) => plural(n, one, many));
  if (said.length) lines.push(`Also drawn on it: ${said.join(", ")}.`);
  const words = doc.marks.filter((m): m is Extract<Mark, { kind: "text" }> => m.kind === "text").map((m) => `"${m.text}"`);
  if (words.length) lines.push(`Written on it: ${words.join(", ")}.`);
  return lines;
}

/** The prompt for `set`, with `names[i]` where frame `i`'s picture goes. */
export function notesText(set: NoteSet, names: readonly (string | null)[]): string {
  const blocks: string[] = [];
  set.frames.forEach((f, i) => {
    if (!f.doc.marks.length) return;
    const when = f.t === null ? "" : ` at ${secs(f.t)}`;
    const picture = names[i] ?? "(no picture: the frame couldn't be copied)";
    const lines = [`${fileWords(f.ref)}${when}: ${picture}`];
    for (const p of pins(f.doc)) {
      const across = Math.round((p.at[0] / f.doc.width) * 100);
      const down = Math.round((p.at[1] / f.doc.height) * 100);
      lines.push(`${p.n}. ${across}% across, ${down}% down: ${p.text}`);
    }
    lines.push(...otherMarks(f.doc));
    blocks.push(lines.join("\n"));
  });
  for (const t of set.trims) blocks.push(`Only ${trimWords(t)} of ${fileWords(t.ref)} matters.`);
  if (!blocks.length) return "";
  const clips = set.frames.some((f) => f.t !== null && f.doc.marks.length);
  const head = [
    "My notes on what you showed.",
    clips ? "A time is seconds into the clip." : "",
    "A place is how far across and down the frame.",
    names.some(Boolean) ? "Each marked frame is attached, its notes numbered on it." : "",
  ];
  return [head.filter(Boolean).join(" "), ...blocks].join("\n\n");
}

/** `set` made ready for the host: its pictures drawn, and its words. */
export async function noteOut(set: NoteSet): Promise<NoteOut> {
  const marked = set.frames.filter((f) => f.doc.marks.length);
  const kept: NoteSet = { frames: marked, trims: set.trims };
  const pictures = await Promise.all(marked.map((f) => (f.readable ? sketchPng(f.doc, f.image).catch(() => null) : null)));
  return { pictures, text: (names) => notesText(kept, names) };
}

/** Put `out` in a draft: each picture through `upload` (which gives what the
 *  composer attaches, an image token say), then the words through `put`. A picture
 *  that doesn't go up is said to be missing. */
export async function deliverNotes(
  out: NoteOut,
  upload: (png: Blob, name: string) => Promise<string | null>,
  put: (text: string) => void,
): Promise<void> {
  const names = await Promise.all(
    out.pictures.map((png, i) => (png ? upload(png, `note-${i + 1}.png`).catch(() => null) : Promise.resolve(null))),
  );
  put(out.text(names));
}

// ── the frame ──

/** The frame `source` shows, at most [`NOTE_SIDE`] on its longest side. */
function drawFrame(source: HTMLImageElement | HTMLVideoElement): { canvas: HTMLCanvasElement; readable: boolean } | null {
  const w = source instanceof HTMLVideoElement ? source.videoWidth : source.naturalWidth;
  const h = source instanceof HTMLVideoElement ? source.videoHeight : source.naturalHeight;
  if (!w || !h) return null;
  const k = Math.min(1, NOTE_SIDE / Math.max(w, h));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(w * k));
  canvas.height = Math.max(1, Math.round(h * k));
  const g = canvas.getContext("2d");
  if (!g) return null;
  g.drawImage(source, 0, 0, canvas.width, canvas.height);
  let readable = true;
  try {
    g.getImageData(0, 0, 1, 1);
  } catch {
    readable = false;
  }
  return { canvas, readable };
}

const settle = <T>(p: Promise<T>, ms: number): Promise<T | null> =>
  Promise.race([p, new Promise<null>((r) => setTimeout(() => r(null), ms))]);

/** The same file loaded again, asked for with CORS so the canvas stays readable;
 *  a clip seeked to `t`. Null when it won't load that way. */
function corsCopy(src: string, t: number | null): Promise<HTMLImageElement | HTMLVideoElement | null> {
  if (t === null) {
    const img = new Image();
    img.crossOrigin = "anonymous";
    return settle(
      new Promise<HTMLImageElement | null>((resolve) => {
        img.onload = () => resolve(img);
        img.onerror = () => resolve(null);
        img.src = src;
      }),
      GRAB_TIMEOUT_MS,
    );
  }
  const video = document.createElement("video");
  video.crossOrigin = "anonymous";
  video.muted = true;
  video.preload = "auto";
  const done = new Promise<HTMLVideoElement | null>((resolve) => {
    video.onerror = () => resolve(null);
    video.onloadeddata = () => {
      video.onseeked = () => resolve(video);
      video.currentTime = t;
    };
  });
  video.src = src;
  return settle(done, GRAB_TIMEOUT_MS).then((v) => {
    if (!v) video.removeAttribute("src");
    return v;
  });
}

/** The frame `shown` shows (a clip as it's paused at `t`): copied from it when
 *  that leaves the canvas readable, else from the file loaded again with CORS,
 *  else the unreadable copy, which can still be marked. */
export async function grabFrame(
  shown: HTMLImageElement | HTMLVideoElement,
  t: number | null,
): Promise<{ image: HTMLCanvasElement; readable: boolean } | null> {
  const first = drawFrame(shown);
  if (first?.readable) return { image: first.canvas, readable: true };
  const src = shown.currentSrc || shown.src;
  const copy = src ? await corsCopy(src, t) : null;
  const again = copy ? drawFrame(copy) : null;
  if (copy instanceof HTMLVideoElement) copy.removeAttribute("src");
  if (again?.readable) return { image: again.canvas, readable: true };
  return first ? { image: first.canvas, readable: false } : null;
}

/** A new frame of `ref` at `t`, unmarked. */
export function newFrame(ref: MediaRef, t: number | null, image: HTMLCanvasElement, readable: boolean): NoteFrame {
  return {
    ref,
    t,
    doc: emptyDoc({ kind: "image", name: ref.label }, { width: image.width, height: image.height }),
    image,
    readable,
  };
}

// ── marking it ──

const TOOL_WORDS: [PadTool, string, string][] = [
  ["pin", "● note", "click to pin a numbered note (N)"],
  ["pen", "pen", "draw (P)"],
  ["arrow", "arrow", "drag an arrow (A)"],
  ["text", "text", "write on it (T)"],
  ["eraser", "eraser", "erase a mark (E)"],
];

/** The pin and pen's colour on a frame: red reads on most pictures. */
const NOTE_COLOR = COLORS[1];

/** The pen and arrow's width on a frame, in its pixels: as thick to the eye on any size. */
const markSize = (doc: SketchDoc) => Math.max(3, Math.round(Math.max(doc.width, doc.height) / 200));

/**
 * Mark `frame` over `host` (the viewer): the pad's canvas over the frame, with the
 * tools, undo and done. Done keeps the marks in `set` (a frame left unmarked
 * leaves it); cancel or Esc leaves `set` as it was. `closed` runs either way.
 */
export function openNoteEditor(host: HTMLElement, set: NoteSet, frame: NoteFrame, closed: () => void): { close(): void } {
  const root = el("div", "wb-note-editor");
  root.tabIndex = -1;
  root.setAttribute("role", "dialog");
  root.setAttribute("aria-label", "notes on a frame");
  const canvas = el("canvas", "wb-note-canvas");
  const stage = el("div", "wb-note-stage");
  stage.append(canvas);
  const ask = el("form", "wb-note-ask");
  ask.hidden = true;
  const askLabel = el("label", "wb-note-ask-label");
  const askInput = el("input", "wb-note-ask-input");
  askInput.type = "text";
  askLabel.append(askInput);
  const askOk = el("button", "wb-media-btn", "add");
  askOk.type = "submit";
  ask.append(askLabel, askOk);

  const sketch = new Sketch(frame.doc);
  let answer: ((text: string | null) => void) | null = null;
  /** Ask for words in the row under the frame; Enter gives them, Esc none. */
  const askFor = (prompt: string): Promise<string | null> => {
    answer?.(null);
    ask.hidden = false;
    askInput.placeholder = prompt;
    askInput.value = "";
    askInput.setAttribute("aria-label", prompt);
    askInput.focus({ preventScroll: true });
    return new Promise((resolve) => {
      answer = (text) => {
        answer = null;
        ask.hidden = true;
        root.focus({ preventScroll: true });
        resolve(text);
      };
    });
  };
  ask.addEventListener("submit", (e) => {
    e.preventDefault();
    answer?.(askInput.value);
  });

  const pad = new Pad(canvas, sketch, {
    askText: () => askFor("words to write on the frame, then Enter"),
    pin: {
      next: () => pinsBefore(set, frame) + pins(sketch.doc).length + 1,
      ask: (n) => askFor(`note ${n}: what's wrong here? Enter adds it`),
    },
  });
  pad.color = NOTE_COLOR;
  pad.size = markSize(frame.doc);
  pad.tool = "pin";
  pad.setImage(frame.image);

  const toolButtons = TOOL_WORDS.map(([tool, label, title]) => {
    const b = button(label, title, () => choose(tool));
    b.dataset.tool = tool;
    return b;
  });
  const choose = (tool: PadTool) => {
    answer?.(null);
    pad.tool = tool;
    for (const b of toolButtons) b.setAttribute("aria-pressed", String(b.dataset.tool === tool));
  };
  choose("pin");
  const undo = button("undo", "undo (Ctrl+Z)", () => sketch.undo());
  const redo = button("redo", "redo (Ctrl+Y)", () => sketch.redo());
  const sync = () => {
    undo.disabled = !sketch.canUndo();
    redo.disabled = !sketch.canRedo();
  };
  const offChange = sketch.onChange(sync);
  sync();

  const when = frame.t === null ? "" : ` · ${secs(frame.t)}`;
  const bar = el("div", "wb-media-bar wb-note-bar");
  bar.append(
    el("span", "wb-media-label", `notes on ${frame.ref.label}${when}${frame.readable ? "" : " · words only: this file can't be copied into a picture"}`),
    ...toolButtons,
    undo,
    redo,
    button("cancel", "leave without these marks (Esc)", () => close(false)),
    button("done", "keep the marks (Enter)", () => close(true)),
  );
  root.append(bar, stage, ask);

  let open = true;
  const close = (keep: boolean) => {
    if (!open) return;
    open = false;
    answer?.(null);
    if (keep) {
      frame.doc = sketch.doc;
      const at = set.frames.indexOf(frame);
      if (frame.doc.marks.length && at < 0) set.frames.push(frame);
      if (!frame.doc.marks.length && at >= 0) set.frames.splice(at, 1);
      renumber(set);
    }
    offChange();
    pad.destroy();
    root.remove();
    closed();
  };

  root.addEventListener("keydown", (e) => {
    // Nothing here reaches the viewer's keys (Esc would close it, the arrows move on).
    e.stopPropagation();
    const k = e.key;
    const typing = e.target === askInput;
    if (k === "Escape") {
      if (answer) answer(null);
      else close(false);
    } else if (typing) return;
    else if ((e.ctrlKey || e.metaKey) && k.toLowerCase() === "z") sketch.undo();
    else if ((e.ctrlKey || e.metaKey) && k.toLowerCase() === "y") sketch.redo();
    else if (k === "Enter") close(true);
    else if (!e.ctrlKey && !e.metaKey && !e.altKey && TOOL_KEYS[k.toLowerCase()]) choose(TOOL_KEYS[k.toLowerCase()]);
    else return;
    e.preventDefault();
  });
  root.addEventListener("click", (e) => e.stopPropagation());

  host.append(root);
  root.focus({ preventScroll: true });
  return { close: () => close(false) };
}

const TOOL_KEYS: Record<string, PadTool> = { n: "pin", p: "pen", a: "arrow", t: "text", e: "eraser" };
