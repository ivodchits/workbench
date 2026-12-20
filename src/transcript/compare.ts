// Compare (efficiency plan M1): two to four pictures or clips side by side, over the
// panel the viewer opens over, so variants are judged without flipping back and
// forth.
//
// - Pictures share one zoom and pan: each fits its own pane, and a zoom or a drag in
//   any pane moves them all alike.
// - Clips share one clock: one play/pause, seek and speed. The longest clip sets the
//   length; a shorter one holds its last frame until the longest ends, and then all
//   start again together (loop is on by default).
// - With two, "A/B" shows one at a time: hold Space (or the hold button) to see B in
//   A's place.
// - "pick B" puts "I pick B (name)" in the session's composer, not sent.
//
// Framework-free like the viewer, so the desktop, the office and the phone share it.

import type { MediaRef, ViewerActions } from "./media";
import { button, el, hostViewers, type MediaViewer } from "./viewerKit";

export const COMPARE_MIN = 2;
export const COMPARE_MAX = 4;
const LETTERS = "ABCDEFGHIJKLMNOPQRSTUVWXYZ";

/** A set's letter by its place: A, B, C… */
export function letter(i: number): string {
  return LETTERS[i % LETTERS.length];
}

/** Whether it can take part: a picture, a clip or a sound that's here to show. */
export function comparable(ref: MediaRef): boolean {
  return !ref.gone && !ref.failed && !ref.held && (ref.kind === "image" || ref.kind === "video" || ref.kind === "audio");
}

/** What a pick puts in the composer: "I pick B (glow 1.5)". */
export function pickText(i: number, ref: MediaRef): string {
  return `I pick ${letter(i)} (${ref.variant ?? ref.label})`;
}

/** A draft with a pick added on its own line (the office's and the phone's composer;
 *  the desktop's has `insertIntoDraft`). */
export function withPick(draft: string, text: string): string {
  return draft && !draft.endsWith("\n") ? `${draft}\n${text}` : draft + text;
}

// ── one zoom and pan for every picture ──

/** The shared view: `z` is the zoom over each picture's own fit, (`px`, `py`) how far
 *  its centre is moved from the pane's, in screen pixels. */
export interface View {
  z: number;
  px: number;
  py: number;
}

/** A pane's size and its picture's. */
export interface PaneSize {
  w: number;
  h: number;
  nw: number;
  nh: number;
}

export const FITTED: View = { z: 1, px: 0, py: 0 };
const MIN_Z = 0.1;
const MAX_Z = 40;

/** Where a picture sits in its pane under `view`: its scale and top-left corner. */
export function placed(view: View, pane: PaneSize): { s: number; x: number; y: number } {
  const fit = Math.min(pane.w / pane.nw, pane.h / pane.nh, 1);
  const s = fit * view.z;
  return { s, x: (pane.w - pane.nw * s) / 2 + view.px, y: (pane.h - pane.nh * s) / 2 + view.py };
}

/** Zoom by `factor`, keeping still the point (`cx`, `cy`), measured from a pane's
 *  centre: the same point of every picture stays where it is. */
export function zoomedAt(view: View, factor: number, cx = 0, cy = 0): View {
  const z = Math.max(MIN_Z, Math.min(MAX_Z, view.z * factor));
  const k = z / view.z;
  return { z, px: cx - (cx - view.px) * k, py: cy - (cy - view.py) * k };
}

// ── one clock for every clip ──

/** How close to its end a finished clip is held, so its last frame shows. */
const END = 0.05;

/** The clock moved on by `dt` seconds of wall time: past the end of the longest clip
 *  (`total`) it wraps to the start when looping, else stops there. */
export function advance(t: number, dt: number, speed: number, total: number, loop: boolean): { t: number; wrapped: boolean; ended: boolean } {
  if (!(total > 0)) return { t: 0, wrapped: false, ended: false };
  const next = t + dt * speed;
  if (next < total) return { t: next, wrapped: false, ended: false };
  if (loop) return { t: next % total, wrapped: true, ended: false };
  return { t: total, wrapped: false, ended: true };
}

/** Where a clip of `duration` should be at clock time `t`: there and playing, or
 *  holding its last frame once it's over. */
export function clipAt(t: number, duration: number): { at: number; running: boolean } {
  if (!(duration > 0)) return { at: 0, running: false };
  if (t < duration - END) return { at: Math.max(0, t), running: true };
  return { at: Math.max(0, duration - END), running: false };
}

/** "1.2 / 3.0 s". */
export function clockWords(t: number, total: number): string {
  return `${t.toFixed(1)} / ${total.toFixed(1)} s`;
}

/** A playing clip further than this from the clock is put back on it. */
const DRIFT = 0.12;
export const SPEEDS = [0.25, 0.5, 1, 2] as const;

export interface CompareOptions {
  /** Said in the bar: the set's caption. */
  title?: string | null;
  /** Where "‹ back" goes (the picker or the viewer it came from). */
  back?: () => void;
}

/**
 * Open the compare view over `host` (positioned) with the first four comparable
 * `items`, as A, B, C, D. One overlay per host: it replaces the viewer.
 */
export function openCompare(host: HTMLElement, items: readonly MediaRef[], actions: ViewerActions = {}, opts: CompareOptions = {}): MediaViewer {
  const refs = items.filter(comparable).slice(0, COMPARE_MAX);
  hostViewers.get(host)?.close();
  const before = document.activeElement instanceof HTMLElement ? document.activeElement : null;

  const root = el("div", "wb-media-viewer wb-compare");
  root.tabIndex = -1;
  root.setAttribute("role", "dialog");
  root.setAttribute("aria-label", "compare");
  const grid = el("div", "wb-compare-grid");
  grid.style.setProperty("--wb-compare-cols", String(refs.length <= 3 ? refs.length : 2));

  // ── the panes ──
  interface Pic {
    stage: HTMLElement;
    img: HTMLImageElement;
  }
  const pics: Pic[] = [];
  const clips: { media: HTMLMediaElement; duration: number; failed: boolean }[] = [];
  const panes = refs.map((ref, i) => {
    const pane = el("div", "wb-compare-pane");
    const head = el("div", "wb-compare-head");
    head.append(el("span", "wb-compare-name", `${letter(i)} · ${ref.variant ?? ref.label}`));
    const pick = actions.pick;
    if (pick) {
      const text = pickText(i, ref);
      head.append(
        button(`pick ${letter(i)}`, `put "${text}" in the composer`, () => {
          pick(text);
          viewer.close();
        }),
      );
    }
    const stage = el("div", "wb-compare-stage");
    if (ref.kind === "image") {
      const img = el("img", "wb-media-img");
      img.draggable = false;
      img.alt = ref.label;
      img.onload = paintPics;
      img.src = ref.src;
      ref.full?.().then(
        (url) => void (img.src = url),
        () => {},
      );
      stage.classList.add("wb-media-stage-pan");
      stage.append(img);
      pics.push({ stage, img });
    } else {
      const media = ref.kind === "video" ? el("video", "wb-compare-video") : el("audio", "wb-compare-audio");
      // Pictures are what's judged here; a sound is the only one heard.
      media.muted = ref.kind === "video";
      media.preload = "auto";
      media.setAttribute("playsinline", "");
      const clip = { media, duration: NaN, failed: false };
      media.onloadedmetadata = () => {
        clip.duration = media.duration;
        lengthKnown();
      };
      media.onerror = () => {
        clip.failed = true;
        stage.replaceChildren(el("span", "wb-tx-file-facts", "can't play here"));
        lengthKnown();
      };
      media.src = ref.src;
      if (ref.kind === "audio") stage.append(el("span", "wb-tx-file-name", `♪ ${ref.label}`));
      stage.append(media);
      clips.push(clip);
    }
    pane.append(head, stage);
    return pane;
  });
  grid.append(...panes);

  // ── pictures: one zoom and pan ──
  let view: View = FITTED;
  function paintPics(): void {
    for (const { stage, img } of pics) {
      if (!img.naturalWidth) continue;
      const { s, x, y } = placed(view, { w: stage.clientWidth, h: stage.clientHeight, nw: img.naturalWidth, nh: img.naturalHeight });
      img.style.transform = `translate(${x}px, ${y}px) scale(${s})`;
    }
  }
  const setView = (next: View) => {
    view = next;
    paintPics();
  };
  for (const { stage } of pics) {
    stage.addEventListener(
      "wheel",
      (e) => {
        e.preventDefault();
        const r = stage.getBoundingClientRect();
        setView(zoomedAt(view, Math.exp(-e.deltaY * 0.0015), e.clientX - r.left - r.width / 2, e.clientY - r.top - r.height / 2));
      },
      { passive: false },
    );
    let last: { x: number; y: number } | null = null;
    stage.addEventListener("pointerdown", (e) => {
      stage.setPointerCapture(e.pointerId);
      last = { x: e.clientX, y: e.clientY };
    });
    stage.addEventListener("pointermove", (e) => {
      if (!last) return;
      setView({ ...view, px: view.px + e.clientX - last.x, py: view.py + e.clientY - last.y });
      last = { x: e.clientX, y: e.clientY };
    });
    const lift = () => void (last = null);
    stage.addEventListener("pointerup", lift);
    stage.addEventListener("pointercancel", lift);
    stage.addEventListener("dblclick", () => setView(FITTED));
  }

  // ── clips: one clock ──
  let t = 0;
  let playing = true;
  let speed = 1;
  let loop = true;
  let total = 0;
  let frame = 0;
  let lastTick = 0;
  const playButton = button("❚❚", "play or pause them all (Space)", () => setPlaying(!playing));
  const seek = el("input", "wb-compare-seek");
  seek.type = "range";
  seek.min = "0";
  seek.step = "0.01";
  seek.value = "0";
  seek.title = "seek them all";
  const clock = el("span", "wb-media-count");
  const speedPick = el("select", "wb-compare-speed");
  speedPick.title = "speed";
  for (const s of SPEEDS) {
    const o = el("option", "", `${s}×`);
    o.value = String(s);
    o.selected = s === speed;
    speedPick.append(o);
  }
  const loopButton = button("loop", "start again when the longest ends", () => {
    loop = !loop;
    loopButton.setAttribute("aria-pressed", String(loop));
  });
  loopButton.setAttribute("aria-pressed", "true");

  const showClock = () => {
    seek.value = String(t);
    clock.textContent = clockWords(t, total);
    playButton.textContent = playing ? "❚❚" : "▶";
  };
  /** Put every clip where the clock says; `jump` seeks even a small way. */
  const sync = (jump: boolean) => {
    for (const c of clips) {
      if (c.failed) continue;
      const { at, running } = clipAt(t, c.duration);
      c.media.playbackRate = speed;
      if (playing && running) {
        if (jump || Math.abs(c.media.currentTime - at) > DRIFT) c.media.currentTime = at;
        if (c.media.paused) void c.media.play().catch(() => {});
      } else {
        if (!c.media.paused) c.media.pause();
        if (jump || Math.abs(c.media.currentTime - at) > 0.02) c.media.currentTime = at;
      }
    }
  };
  function lengthKnown(): void {
    // Every clip's length known (or failed): the clock starts.
    if (!clips.every((c) => c.failed || c.duration > 0)) return;
    total = Math.max(0, ...clips.filter((c) => !c.failed).map((c) => c.duration));
    seek.max = String(total);
    t = 0;
    sync(true);
    showClock();
    if (!frame) {
      lastTick = performance.now();
      frame = requestAnimationFrame(tick);
    }
  }
  function tick(now: number): void {
    const dt = (now - lastTick) / 1000;
    lastTick = now;
    if (playing && total > 0) {
      const r = advance(t, dt, speed, total, loop);
      t = r.t;
      if (r.ended) playing = false;
      sync(r.wrapped || r.ended);
      showClock();
    }
    frame = requestAnimationFrame(tick);
  }
  function setPlaying(on: boolean): void {
    if (on && t >= total) t = 0;
    playing = on;
    sync(true);
    showClock();
  }
  seek.addEventListener("input", () => {
    t = Number(seek.value);
    sync(true);
    showClock();
  });
  speedPick.addEventListener("change", () => {
    speed = Number(speedPick.value) || 1;
    sync(false);
  });
  // The bar's own controls keep their keys (a select's arrows, a slider's).
  for (const c of [seek, speedPick]) c.addEventListener("click", (e) => e.stopPropagation());

  // ── A/B: one at a time, hold for B ──
  let ab = false;
  let holding = false;
  const showWhich = () => {
    root.classList.toggle("wb-compare-ab", ab);
    grid.style.setProperty("--wb-compare-cols", ab ? "1" : String(refs.length <= 3 ? refs.length : 2));
    panes.forEach((p, i) => (p.hidden = ab && i !== (holding ? 1 : 0)));
    abButton.textContent = ab ? "side by side" : "A/B";
    holdButton.hidden = !ab;
    paintPics();
  };
  const abButton = button("A/B", "one at a time, in the same place: hold Space to see B", () => {
    ab = !ab;
    holding = false;
    showWhich();
  });
  const holdButton = button("hold for B", "press and hold to see B in A's place", () => {});
  const hold = (on: boolean) => {
    if (!ab || holding === on) return;
    holding = on;
    showWhich();
  };
  holdButton.addEventListener("pointerdown", () => hold(true));
  for (const ev of ["pointerup", "pointerleave", "pointercancel"]) holdButton.addEventListener(ev, () => hold(false));

  // ── the bar ──
  const bar = el("div", "wb-media-bar");
  const label = el("span", "wb-media-label", opts.title ? `compare · ${opts.title}` : `compare · ${refs.length}`);
  const back = opts.back;
  bar.append(...(back ? [button("‹ back", "back to where it was opened from", () => back())] : []), label);
  if (refs.length === 2) bar.append(abButton, holdButton);
  if (pics.length) {
    const zoom = el("span", "wb-media-zoom");
    zoom.append(
      button("fit", "fit each to its pane (0)", () => setView(FITTED)),
      button("−", "zoom out (-)", () => setView(zoomedAt(view, 1 / 1.25))),
      button("+", "zoom in (+)", () => setView(zoomedAt(view, 1.25))),
    );
    bar.append(zoom);
  }
  if (clips.length) {
    const controls = el("span", "wb-compare-clock");
    controls.append(playButton, seek, clock, speedPick, loopButton);
    bar.append(controls);
  }
  bar.append(button("✕", "close (Esc)", () => viewer.close()));
  root.append(bar, grid);
  holdButton.hidden = true;

  root.addEventListener("keydown", (e) => {
    e.stopPropagation();
    if (e.target instanceof HTMLSelectElement || e.target instanceof HTMLInputElement) {
      if (e.key !== "Escape") return;
    }
    const k = e.key;
    if (k === "Escape") viewer.close();
    else if (k === " " && ab) {
      if (!e.repeat) hold(true);
    } else if (k === " " && clips.length) setPlaying(!playing);
    else if (pics.length && (k === "+" || k === "=")) setView(zoomedAt(view, 1.25));
    else if (pics.length && k === "-") setView(zoomedAt(view, 1 / 1.25));
    else if (pics.length && k === "0") setView(FITTED);
    else return;
    e.preventDefault();
  });
  root.addEventListener("keyup", (e) => {
    if (e.key === " ") hold(false);
  });
  root.addEventListener("click", (e) => e.stopPropagation());

  const resized = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(paintPics);
  resized?.observe(grid);

  const viewer: MediaViewer = {
    close() {
      if (hostViewers.get(host) !== viewer) return;
      hostViewers.delete(host);
      cancelAnimationFrame(frame);
      resized?.disconnect();
      for (const c of clips) c.media.pause();
      root.remove();
      if (before?.isConnected) before.focus({ preventScroll: true });
    },
    get index() {
      return 0;
    },
  };
  hostViewers.set(host, viewer);
  host.append(root);
  root.focus({ preventScroll: true });
  return viewer;
}

/**
 * Tick two to four of `list` to compare (the viewer's "compare"): `at`, the one it
 * showed, starts ticked. "‹ back" goes to `back`.
 */
export function openComparePicker(
  host: HTMLElement,
  list: readonly MediaRef[],
  at: number,
  actions: ViewerActions,
  back: () => void,
  ticked: readonly number[] = comparable(list[at]) ? [at] : [],
): MediaViewer {
  hostViewers.get(host)?.close();
  const before = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  const picked = new Set(ticked);

  const root = el("div", "wb-media-viewer wb-compare-picker");
  root.tabIndex = -1;
  root.setAttribute("role", "dialog");
  root.setAttribute("aria-label", "pick what to compare");
  const label = el("span", "wb-media-label");
  const go = button("compare", "compare the ticked ones side by side", () => {
    const chosen = [...picked].sort((a, b) => a - b);
    openCompare(host, chosen.map((i) => list[i]), actions, {
      back: () => openComparePicker(host, list, at, actions, back, chosen),
    });
  });
  const cards = el("div", "wb-compare-picks");
  const marks = new Map<number, HTMLElement>();
  list.forEach((ref, i) => {
    if (!comparable(ref)) return;
    const card = el("button", "wb-compare-pick");
    card.type = "button";
    card.title = ref.variant ? `${ref.variant} · ${ref.label}` : ref.label;
    if (ref.kind === "image") {
      const img = el("img", "wb-compare-pick-img");
      img.src = ref.src;
      img.alt = ref.label;
      img.draggable = false;
      card.append(img);
    } else if (ref.kind === "video") {
      const v = el("video", "wb-compare-pick-img");
      v.preload = "metadata";
      v.muted = true;
      v.src = `${ref.src}#t=0.1`;
      card.append(v);
    } else card.append(el("span", "wb-tx-file-name", `♪ ${ref.label}`));
    const mark = el("span", "wb-compare-mark");
    card.append(mark, el("span", "wb-compare-pick-name", ref.variant ?? ref.label));
    card.addEventListener("click", (e) => {
      e.stopPropagation();
      if (picked.has(i)) picked.delete(i);
      else if (picked.size < COMPARE_MAX) picked.add(i);
      paint();
    });
    marks.set(i, card);
    cards.append(card);
  });
  const paint = () => {
    const order = [...picked].sort((a, b) => a - b);
    for (const [i, card] of marks) {
      const n = order.indexOf(i);
      card.classList.toggle("wb-compare-picked", n >= 0);
      card.querySelector(".wb-compare-mark")!.textContent = n >= 0 ? letter(n) : "";
    }
    go.disabled = picked.size < COMPARE_MIN;
    go.textContent = picked.size >= COMPARE_MIN ? `compare ${picked.size}` : "compare";
    label.textContent =
      picked.size >= COMPARE_MAX ? `${COMPARE_MAX} ticked: the most at once` : `tick ${COMPARE_MIN} to ${COMPARE_MAX} to compare`;
  };

  const bar = el("div", "wb-media-bar");
  bar.append(button("‹ back", "back to the viewer", () => back()), label, go, button("✕", "close (Esc)", () => viewer.close()));
  root.append(bar, cards);
  root.addEventListener("keydown", (e) => {
    e.stopPropagation();
    if (e.key === "Escape") {
      e.preventDefault();
      viewer.close();
    }
  });
  root.addEventListener("click", (e) => e.stopPropagation());

  const viewer: MediaViewer = {
    close() {
      if (hostViewers.get(host) !== viewer) return;
      hostViewers.delete(host);
      root.remove();
      if (before?.isConnected) before.focus({ preventScroll: true });
    },
    get index() {
      return at;
    },
  };
  hostViewers.set(host, viewer);
  host.append(root);
  paint();
  root.focus({ preventScroll: true });
  return viewer;
}
