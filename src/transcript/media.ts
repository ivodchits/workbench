// Media in the transcript (improvement plan Track S): a strip of thumbnails under the
// item that carried them, and a viewer that opens over the panel showing the
// transcript (not the whole window) when one is clicked.
//
// Framework-free, like the renderer, so the desktop console, the remote console and
// the phone all use the same one. Pictures come from the transcript itself (S1: a
// tool result's, a pasted one, as `data:` URLs); files a session showed with
// `show_media` (S2) are loaded by id from where the host serves them, so a thumbnail
// never names a path.

import { COMPARE_MIN, comparable, letter, openCompare, openComparePicker } from "./compare";
import {
  dropTrim,
  frameAt,
  grabFrame,
  newFrame,
  noteCount,
  noteOut,
  notesOf,
  openNoteEditor,
  setTrim,
  trimOf,
  trimWords,
  type NoteOut,
} from "./notes";
import { button, el, hostViewers, type MediaViewer } from "./viewerKit";

export type { MediaViewer } from "./viewerKit";

export type MediaKind = "image" | "video" | "audio" | "file";

export interface MediaRef {
  kind: MediaKind;
  /** What the element loads; empty for a file card. */
  src: string;
  /** Said under the item in the viewer, and as the thumbnail's tooltip. */
  label: string;
  /** A registered file's id (S2), for the host's actions. */
  id?: string;
  /** The file a picture in the transcript was read from (`Read`), when known. */
  path?: string;
  /** Its size in bytes, when known. */
  size?: number;
  /** Something to say about it: "file gone", "changed since it was shown". */
  note?: string;
  /** Gone since it was shown: a card with nothing to open. */
  gone?: boolean;
  /** Another machine's file too big to fetch without asking (S3): a card, and what
   *  it would be once fetched. */
  held?: MediaKind;
  /** A picture whose `src` is only its thumbnail: the whole file, fetched when the
   *  viewer shows it. */
  full?: () => Promise<string>;
  /** It didn't load (the link, the machine): the strip offers to try again. */
  failed?: boolean;
  /** Its short name in a set offered to compare (M1: `show_media`'s `variants`). */
  variant?: string;
}

/** Pictures up to 20 MB and video or sound up to 50 MB are fetched from another
 *  machine without asking (S3, `media/fleet.rs`); anything else is a card. */
export const IMAGE_MAX = 20 * 1024 * 1024;
export const AV_MAX = 50 * 1024 * 1024;

export function fetchable(kind: MediaKind, size: number): boolean {
  return kind === "image" ? size <= IMAGE_MAX : kind === "video" || kind === "audio" ? size <= AV_MAX : false;
}

/** "picture", "video", "sound", "file". */
export function kindWord(kind: MediaKind): string {
  return kind === "image" ? "picture" : kind === "audio" ? "sound" : kind;
}

/** Another thing a file card offers: "fetch anyway". Its `run` may give the item
 *  as it is now (fetched), which the viewer then shows. */
export interface ExtraAction {
  label: string;
  title?: string;
  run(): MediaRef | void | Promise<MediaRef | void>;
}

/** What the host can do with a registered file, offered in the viewer. */
export interface ViewerActions {
  /** Open it in its default app. */
  open?(ref: MediaRef): void;
  /** What `open` is called: "open on laptop" for another machine's. */
  openLabel?: string;
  /** More a file card offers. */
  more?(ref: MediaRef): ExtraAction[];
  /** Show it in its folder: a registered file, the file a picture was read from,
   *  or a picture that is only data, saved somewhere first. */
  reveal?(ref: MediaRef): void;
  /** Move it into a panel of its own. */
  popOut?(ref: MediaRef): void;
  /** Put a pick from the compare view ("I pick B (glow 1.5)") in the composer. */
  pick?(text: string): void;
  /** Put notes on frames (M2) in the composer, their pictures attached; not sent. */
  notes?(out: NoteOut): void;
}

const THUMB = "wb-tx-thumb";
const COMPARE = "wb-tx-compare";
const refOf = new WeakMap<Element, MediaRef>();

/** "12 KB", "1.2 GB". */
export function sizeWords(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let v = bytes / 1024;
  let u = 0;
  while (v >= 1024 && u < units.length - 1) {
    v /= 1024;
    u++;
  }
  return `${v < 10 ? v.toFixed(1) : Math.round(v)} ${units[u]}`;
}

const FILE_GLYPH: Record<MediaKind, string> = { image: "▣", video: "▶", audio: "♪", file: "▤" };

/** A file card's lines: its name, then its size and what's said about it. */
function cardLines(ref: MediaRef): HTMLElement[] {
  const facts = [ref.size !== undefined ? sizeWords(ref.size) : "", ref.note ?? ""].filter(Boolean).join(" · ");
  return [
    el("span", "wb-tx-file-name", `${FILE_GLYPH[ref.held ?? ref.kind]} ${ref.label}`),
    ...(facts ? [el("span", "wb-tx-file-facts", facts)] : []),
  ];
}

/** `at`: its place in a set of variants, for its letter. */
function thumb(ref: MediaRef, at = 0): HTMLElement {
  // A sound's thumbnail holds a player, which can't sit inside a button.
  const node = ref.kind === "audio" && !ref.gone ? el("div", THUMB) : el("button", THUMB);
  if (node instanceof HTMLButtonElement) node.type = "button";
  else {
    node.tabIndex = 0;
    node.setAttribute("role", "button");
  }
  const name = ref.variant ? `${letter(at)} · ${ref.variant}` : null;
  node.title = [name, ref.label, ref.note && `(${ref.note})`].filter(Boolean).join(" · ");
  refOf.set(node, ref);
  if (name) node.classList.add("wb-tx-thumb-variant");
  if (ref.gone || ref.kind === "file") {
    node.classList.add("wb-tx-thumb-file");
    if (ref.gone) node.classList.add("wb-tx-thumb-gone");
    node.append(...cardLines(ref));
  } else if (ref.kind === "image") {
    const img = el("img", "wb-tx-image");
    img.src = ref.src;
    img.alt = ref.label;
    img.loading = "lazy";
    img.draggable = false;
    node.append(img);
  } else if (ref.kind === "video") {
    node.classList.add("wb-tx-thumb-video");
    const video = el("video", "wb-tx-image");
    // Its first frame, without playing or loading the whole file.
    video.preload = "metadata";
    video.muted = true;
    video.src = `${ref.src}#t=0.1`;
    node.append(video, el("span", "wb-tx-play", "▶"));
  } else {
    node.classList.add("wb-tx-thumb-audio");
    const audio = el("audio", "wb-tx-audio");
    audio.controls = true;
    audio.preload = "none";
    audio.src = ref.src;
    node.append(el("span", "wb-tx-file-name", `♪ ${ref.label}`), audio);
  }
  if (name) node.append(el("span", "wb-tx-variant", name));
  return node;
}

/** Under a strip: "compare A–C" for a set of variants, and the caption. */
function stripFoot(strip: HTMLElement, caption: string | null | undefined, compare: number): void {
  if (compare < COMPARE_MIN && !caption) return;
  const foot = el("div", "wb-tx-media-caption");
  if (compare >= COMPARE_MIN) {
    const b = el("button", `wb-media-btn ${COMPARE}`, compare === 2 ? "compare A/B" : `compare A–${letter(Math.min(compare, 4) - 1)}`);
    b.type = "button";
    b.title = "side by side, in step";
    if (caption) b.dataset.title = caption;
    foot.append(b);
  }
  if (caption) foot.append(el("span", "", caption));
  strip.append(foot);
}

/** A row of thumbnails, scrolling sideways, with the caption; a click on one opens
 *  the viewer once the host has `attachMediaViewer`. `compare`: they're a set of
 *  variants, offered side by side. */
export function mediaStrip(refs: readonly MediaRef[], caption?: string | null, compare = false): HTMLElement {
  const strip = el("div", "wb-tx-media");
  const row = el("div", "wb-tx-media-row");
  row.append(...refs.map((ref, i) => thumb(ref, i)));
  keepFocus(row);
  strip.append(row);
  stripFoot(strip, caption, compare ? refs.filter(comparable).length : 0);
  return strip;
}

/** A press on the row (a thumbnail, its scrollbar) doesn't move the focus. In the
 *  desktop transcript a focus move snaps every scroller inside it back to 0, and
 *  the view only puts its own vertical place back: the row was thrown to its start
 *  under the pointer, so the scrollbar drag died and the click on a thumbnail landed
 *  on another one or none. The scrollbar still drags and the click still fires; Tab
 *  still reaches a thumbnail. A sound's own player keeps its press. */
function keepFocus(row: HTMLElement): void {
  row.addEventListener("mousedown", (e) => {
    if (e.button !== 0) return;
    if (e.target instanceof Element && e.target.closest("audio")) return;
    e.preventDefault();
  });
}

/** A thumbnail's place while what it is loads: the size of one, with a spinner. */
function pendingThumb(): HTMLElement {
  const node = el("span", "wb-tx-thumb wb-tx-thumb-pending");
  node.setAttribute("aria-label", "loading");
  node.append(el("span", "wb-tx-spinner"));
  return node;
}

/** A thumbnail that didn't load: what it is, and a press tries again. */
function failedThumb(ref: MediaRef, retry: () => void): HTMLElement {
  const node = el("button", "wb-tx-thumb wb-tx-thumb-file wb-tx-thumb-failed");
  node.type = "button";
  node.title = `${ref.label}: didn't load. Press to try again.`;
  node.append(...cardLines({ ...ref, note: ref.note ?? "didn't load" }), el("span", "wb-tx-retry", "⟳ try again"));
  node.addEventListener("click", (e) => {
    e.preventDefault();
    e.stopPropagation();
    retry();
  });
  return node;
}

/** A strip of `count` files, each loaded by `load(i)` on its own: a spinner in its
 *  place (sized like a thumbnail, so nothing moves) until it comes, then the
 *  thumbnail; one that fails offers to try again. The others don't wait for it. */
export function loadingStrip(count: number, load: (i: number) => Promise<MediaRef>, caption?: string | null, compare = false): HTMLElement {
  const node = el("div", "wb-tx-media");
  const row = el("div", "wb-tx-media-row");
  const start = (i: number, slot: HTMLElement) => {
    const settle = (ref: MediaRef) => {
      if (!row.contains(slot)) return;
      const next = ref.failed ? failedThumb(ref, () => retry(i, next)) : thumb(ref, i);
      slot.replaceWith(next);
    };
    load(i).then(settle, (e: unknown) =>
      settle({ kind: "file", src: "", label: "a shown file", note: e instanceof Error ? e.message : "didn't load", failed: true }),
    );
  };
  const retry = (i: number, failed: HTMLElement) => {
    const slot = pendingThumb();
    failed.replaceWith(slot);
    start(i, slot);
  };
  for (let i = 0; i < count; i++) {
    const slot = pendingThumb();
    row.append(slot);
    start(i, slot);
  }
  keepFocus(row);
  node.append(row);
  stripFoot(node, caption, compare ? count : 0);
  return node;
}

/** Every thumbnail in `scope`, in order, as the viewer's list. */
function refsIn(scope: HTMLElement): { refs: MediaRef[]; thumbs: Element[] } {
  const thumbs = [...scope.querySelectorAll(`.${THUMB}`)].filter((t) => refOf.has(t));
  return { refs: thumbs.map((t) => refOf.get(t)!), thumbs };
}

const MIN_SCALE = 0.05;
const MAX_SCALE = 20;

/** Whether "show in folder" has something to show: a registered file, the file a
 *  picture was read from, or a picture's own data. */
function revealable(ref: MediaRef): boolean {
  return !ref.gone && (!!ref.id || !!ref.path || ref.src.startsWith("data:"));
}

/**
 * Open the viewer over `host` (which must be positioned) at `list[index]`. A picture
 * fits the panel, with 1:1, zoom (wheel, pinch, the buttons) and pan (drag); a video
 * or sound has its controls; a file the host's actions. The arrow keys move through
 * the list, Esc closes. One viewer per host: opening another replaces it.
 */
export function openMediaViewer(
  host: HTMLElement,
  items: readonly MediaRef[],
  index: number,
  actions: ViewerActions = {},
): MediaViewer {
  // Its own copy: "fetch anyway" puts the fetched item in its place.
  const list = [...items];
  hostViewers.get(host)?.close();
  const back = document.activeElement instanceof HTMLElement ? document.activeElement : null;

  const root = el("div", "wb-media-viewer");
  root.tabIndex = -1;
  root.setAttribute("role", "dialog");
  root.setAttribute("aria-label", "media viewer");
  const stage = el("div", "wb-media-stage");
  const counter = el("span", "wb-media-count");
  const label = el("span", "wb-media-label");
  const zoomButtons = el("span", "wb-media-zoom");
  const popOut = actions.popOut;
  const popButton = popOut ? button("pop out", "open it in a panel of its own", () => {
    const ref = list[at];
    viewer.close();
    popOut(ref);
  }) : null;
  const reveal = actions.reveal;
  const revealButton = reveal ? button("show in folder", "show it in its folder", () => reveal(list[at])) : null;
  const compareButton =
    list.filter(comparable).length >= COMPARE_MIN
      ? button("compare", "pick two to four to see side by side", () => {
          const was = at;
          openComparePicker(host, list, was, actions, () => openMediaViewer(host, list, was, actions));
        })
      : null;

  // Notes on a frame (M2): "note" marks the frame on screen, "in" / "out" the part
  // of a clip that matters, and "to prompt" sends them all to the composer.
  const notes = actions.notes ? notesOf(host) : null;
  let editor: { close(): void } | null = null;
  const noteButton = notes ? button("note", "pause and mark this frame: pin notes, draw (N)", () => void markFrame()) : null;
  const inButton = notes ? button("in", "only from here on matters (I)", () => trimAt("from")) : null;
  const outButton = notes ? button("out", "only up to here matters (O)", () => trimAt("to")) : null;
  const trimChip = notes
    ? button("", "forget this clip's trim", () => {
        dropTrim(notes, list[at]);
        paintNotes();
      })
    : null;
  const sendNotes = actions.notes;
  const sendButton =
    notes && sendNotes
      ? button("", "put the notes in the composer, the marked frames attached; not sent", () => {
          const set = { frames: [...notes.frames], trims: [...notes.trims] };
          void noteOut(set).then((out) => {
            notes.frames = notes.frames.filter((f) => !set.frames.includes(f));
            notes.trims = notes.trims.filter((x) => !set.trims.includes(x));
            viewer.close();
            sendNotes(out);
          });
        })
      : null;
  const dropButton = notes
    ? button("drop notes", "forget every note not sent", () => {
        notes.frames = [];
        notes.trims = [];
        paintNotes();
      })
    : null;
  const paintNotes = () => {
    if (!notes) return;
    const ref = list[at];
    const markable = !ref.gone && (ref.kind === "image" || ref.kind === "video");
    noteButton!.hidden = !markable;
    inButton!.hidden = outButton!.hidden = !(markable && ref.kind === "video");
    const trim = trimOf(notes, ref);
    trimChip!.hidden = !trim;
    if (trim) trimChip!.textContent = `only ${trimWords(trim)} ✕`;
    const n = noteCount(notes);
    sendButton!.hidden = dropButton!.hidden = n === 0;
    sendButton!.textContent = `to prompt (${n})`;
  };
  const trimAt = (end: "from" | "to") => {
    if (!notes || !media || list[at].kind !== "video") return;
    setTrim(notes, list[at], end, media.currentTime);
    paintNotes();
  };
  const markFrame = async () => {
    if (!notes || editor) return;
    const ref = list[at];
    const shown = ref.kind === "video" ? media : img;
    if (!shown) return;
    if (shown instanceof HTMLVideoElement) shown.pause();
    const t = shown instanceof HTMLVideoElement ? shown.currentTime : null;
    const was = at;
    let frame = frameAt(notes, ref, t);
    if (!frame) {
      const grabbed = await grabFrame(shown, t);
      // Moved on, or closed, while the frame was copied.
      if (!grabbed || at !== was || hostViewers.get(host) !== viewer) return;
      frame = newFrame(ref, t, grabbed.image, grabbed.readable);
    }
    editor = openNoteEditor(root, notes, frame, () => {
      editor = null;
      paintNotes();
      root.focus({ preventScroll: true });
    });
  };

  let at = Math.max(0, Math.min(index, list.length - 1));
  let img: HTMLImageElement | null = null;
  /** The clip on screen, for a note's moment and the trim's ends. */
  let media: HTMLVideoElement | null = null;
  let scale = 1;
  let x = 0;
  let y = 0;
  let fitted = true;

  const paint = () => {
    if (img) img.style.transform = `translate(${x}px, ${y}px) scale(${scale})`;
  };
  const size = () => ({
    w: stage.clientWidth,
    h: stage.clientHeight,
    nw: img?.naturalWidth || 1,
    nh: img?.naturalHeight || 1,
  });
  const centre = (s: number) => {
    const { w, h, nw, nh } = size();
    scale = s;
    x = (w - nw * s) / 2;
    y = (h - nh * s) / 2;
    paint();
  };
  const fit = () => {
    if (!img) return;
    const { w, h, nw, nh } = size();
    fitted = true;
    centre(Math.min(w / nw, h / nh, 1));
  };
  const actual = () => {
    if (!img) return;
    fitted = false;
    centre(1);
  };
  /** Zoom by `factor`, keeping the point (`cx`, `cy`) of the stage still. */
  const zoom = (factor: number, cx?: number, cy?: number) => {
    if (!img) return;
    const { w, h } = size();
    const px = cx ?? w / 2;
    const py = cy ?? h / 2;
    const next = Math.max(MIN_SCALE, Math.min(MAX_SCALE, scale * factor));
    x = px - (px - x) * (next / scale);
    y = py - (py - y) * (next / scale);
    scale = next;
    fitted = false;
    paint();
  };

  /** A card for what can't be shown here, with what the host can do with it. */
  const fileCard = (ref: MediaRef, why?: string): HTMLElement => {
    const card = el("div", "wb-media-file");
    card.append(...cardLines(ref));
    if (why) card.append(el("span", "wb-tx-file-facts", why));
    if (!ref.gone) {
      const row = el("div", "wb-media-file-actions");
      if (actions.open)
        row.append(button(actions.openLabel ?? "open externally", "open it in its default app", () => actions.open!(ref)));
      if (actions.reveal) row.append(button("show in folder", "show it in its folder", () => actions.reveal!(ref)));
      for (const extra of actions.more?.(ref) ?? []) {
        row.append(
          button(extra.label, extra.title ?? extra.label, () => {
            const was = at;
            void Promise.resolve(extra.run()).then(
              (now) => {
                if (!now) return;
                list[was] = now;
                // Still on it, and still open: show it as it is now.
                if (at === was && hostViewers.get(host) === viewer) show(was);
              },
              () => {},
            );
          }),
        );
      }
      if (row.childElementCount) card.append(row);
    }
    return card;
  };

  const show = (i: number) => {
    for (const m of stage.querySelectorAll("video, audio")) (m as HTMLMediaElement).pause();
    at = (i + list.length) % list.length;
    const ref = list[at];
    counter.textContent = list.length > 1 ? `${at + 1} / ${list.length}` : "";
    label.textContent = ref.note ? `${ref.label} · ${ref.note}` : ref.label;
    img = null;
    media = null;
    fitted = true;
    stage.classList.remove("wb-media-stage-pan");
    zoomButtons.hidden = true;
    if (popButton) popButton.hidden = !ref.id || ref.gone === true;
    // A file's card has its own.
    if (revealButton) revealButton.hidden = !revealable(ref) || ref.kind === "file";
    if (ref.gone || ref.kind === "file") {
      stage.replaceChildren(fileCard(ref));
    } else if (ref.kind === "image") {
      const pic = el("img", "wb-media-img");
      pic.draggable = false;
      pic.alt = ref.label;
      img = pic;
      zoomButtons.hidden = false;
      stage.classList.add("wb-media-stage-pan");
      stage.replaceChildren(pic);
      // The thumbnail at once, then the whole picture once it's fetched; fitted
      // again only if you haven't zoomed meanwhile.
      pic.onload = () => {
        if (fitted) fit();
      };
      pic.src = ref.src;
      if (pic.complete && pic.naturalWidth) fit();
      if (ref.full) {
        const said = label.textContent;
        label.textContent = `${said} · loading full size…`;
        ref.full().then(
          (url) => {
            if (img !== pic) return;
            pic.src = url;
            label.textContent = said;
          },
          () => {
            if (img === pic) label.textContent = `${said} · full size didn't load (the thumbnail shows)`;
          },
        );
      }
    } else {
      const player = ref.kind === "video" ? el("video", "wb-media-video") : el("audio", "wb-media-audio");
      player.controls = true;
      player.autoplay = true;
      player.src = ref.src;
      // A video this webview can't play (a mov that isn't H.264, say): the card.
      player.onerror = () => stage.replaceChildren(fileCard(ref, "can't play here"));
      const box = el("div", ref.kind === "video" ? "wb-media-play" : "wb-media-play wb-media-play-audio");
      if (ref.kind === "audio") box.append(el("span", "wb-tx-file-name", `♪ ${ref.label}`));
      box.append(player);
      if (player instanceof HTMLVideoElement) media = player;
      stage.replaceChildren(box);
    }
    paintNotes();
  };

  const bar = el("div", "wb-media-bar");
  const many = list.length > 1;
  zoomButtons.append(
    button("fit", "fit to the panel (0)", fit),
    button("1:1", "actual size (1)", actual),
    button("−", "zoom out (-)", () => zoom(1 / 1.25)),
    button("+", "zoom in (+)", () => zoom(1.25)),
  );
  bar.append(
    ...(many ? [button("‹", "previous (←)", () => show(at - 1))] : []),
    counter,
    ...(many ? [button("›", "next (→)", () => show(at + 1))] : []),
    label,
    zoomButtons,
    ...[noteButton, inButton, outButton, trimChip, sendButton, dropButton].filter((b) => b !== null),
    ...(compareButton ? [compareButton] : []),
    ...(revealButton ? [revealButton] : []),
    ...(popButton ? [popButton] : []),
    button("✕", "close (Esc)", () => viewer.close()),
  );
  root.append(bar, stage);

  // Wheel zooms a picture where the pointer is.
  stage.addEventListener(
    "wheel",
    (e) => {
      if (!img) return;
      e.preventDefault();
      const r = stage.getBoundingClientRect();
      zoom(Math.exp(-e.deltaY * 0.0015), e.clientX - r.left, e.clientY - r.top);
    },
    { passive: false },
  );
  // One pointer pans a picture; two pinch.
  const pointers = new Map<number, { x: number; y: number }>();
  let pinch: number | null = null;
  stage.addEventListener("pointerdown", (e) => {
    if (!img) return;
    stage.setPointerCapture(e.pointerId);
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    pinch = null;
  });
  stage.addEventListener("pointermove", (e) => {
    const was = pointers.get(e.pointerId);
    if (!was) return;
    const now = { x: e.clientX, y: e.clientY };
    pointers.set(e.pointerId, now);
    if (pointers.size === 1) {
      x += now.x - was.x;
      y += now.y - was.y;
      fitted = false;
      paint();
    } else if (pointers.size === 2) {
      const [a, b] = [...pointers.values()];
      const d = Math.hypot(a.x - b.x, a.y - b.y);
      const r = stage.getBoundingClientRect();
      if (pinch) zoom(d / pinch, (a.x + b.x) / 2 - r.left, (a.y + b.y) / 2 - r.top);
      pinch = d;
    }
  });
  const lift = (e: PointerEvent) => {
    pointers.delete(e.pointerId);
    pinch = null;
  };
  stage.addEventListener("pointerup", lift);
  stage.addEventListener("pointercancel", lift);
  stage.addEventListener("dblclick", () => (fitted ? actual() : fit()));

  root.addEventListener("keydown", (e) => {
    // Nothing typed here reaches the transcript's own keys (or the composer).
    e.stopPropagation();
    const k = e.key;
    // The arrows seek a focused player rather than move on.
    const inPlayer = e.target instanceof HTMLMediaElement;
    if (k === "Escape") viewer.close();
    else if (k === "ArrowLeft" && many && !inPlayer) show(at - 1);
    else if (k === "ArrowRight" && many && !inPlayer) show(at + 1);
    else if (img && (k === "+" || k === "=")) zoom(1.25);
    else if (img && k === "-") zoom(1 / 1.25);
    else if (img && k === "0") fit();
    else if (img && k === "1") actual();
    else if (noteButton && !noteButton.hidden && k.toLowerCase() === "n") void markFrame();
    else if (inButton && !inButton.hidden && k.toLowerCase() === "i") trimAt("from");
    else if (outButton && !outButton.hidden && k.toLowerCase() === "o") trimAt("to");
    else return;
    e.preventDefault();
  });
  // Clicks stay in the viewer: the transcript under it doesn't see them.
  root.addEventListener("click", (e) => e.stopPropagation());

  const resized =
    typeof ResizeObserver === "undefined"
      ? null
      : new ResizeObserver(() => {
          if (fitted) fit();
        });
  resized?.observe(stage);

  const viewer: MediaViewer = {
    close() {
      if (hostViewers.get(host) !== viewer) return;
      hostViewers.delete(host);
      editor?.close();
      resized?.disconnect();
      for (const m of stage.querySelectorAll("video, audio")) (m as HTMLMediaElement).pause();
      root.remove();
      if (back?.isConnected) back.focus({ preventScroll: true });
    },
    get index() {
      return at;
    },
  };
  hostViewers.set(host, viewer);
  host.append(root);
  show(at);
  root.focus({ preventScroll: true });
  return viewer;
}

/** Open the viewer over `host` when a thumbnail inside `scope` is clicked (or
 *  Enter'd), on every thumbnail in `scope` (the session's media, in order). Returns
 *  the undo. */
export function attachMediaViewer(scope: HTMLElement, host: HTMLElement, actions: ViewerActions = {}): () => void {
  const openAt = (e: Event, target: EventTarget | null) => {
    const t = target instanceof Element ? target.closest(`.${THUMB}`) : null;
    if (!t || !scope.contains(t) || !refOf.has(t)) return;
    e.preventDefault();
    e.stopPropagation();
    const { refs, thumbs } = refsIn(scope);
    openMediaViewer(host, refs, thumbs.indexOf(t), actions);
  };
  const onClick = (e: MouseEvent) => {
    // A sound's own player plays it where it is.
    if (e.target instanceof Element && e.target.closest("audio")) return;
    // A set of variants' "compare": its strip's files, side by side.
    const compare = e.target instanceof Element ? e.target.closest<HTMLElement>(`.${COMPARE}`) : null;
    const strip = compare?.closest<HTMLElement>(".wb-tx-media");
    if (compare && strip && scope.contains(strip)) {
      e.preventDefault();
      e.stopPropagation();
      openCompare(host, refsIn(strip).refs, actions, { title: compare.dataset.title });
      return;
    }
    openAt(e, e.target);
  };
  const onKey = (e: KeyboardEvent) => {
    if ((e.key === "Enter" || e.key === " ") && e.target instanceof HTMLElement && e.target.classList.contains(THUMB))
      openAt(e, e.target);
  };
  scope.addEventListener("click", onClick);
  scope.addEventListener("keydown", onKey);
  return () => {
    scope.removeEventListener("click", onClick);
    scope.removeEventListener("keydown", onKey);
    hostViewers.get(host)?.close();
  };
}
