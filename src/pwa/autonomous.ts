// An autonomous run on the phone (autonomous plan AM6.2): one pane at a time,
// Decide or Feed, with a switch between them.
//
// - Reached from the dashboard's runs bar (a project with a live run; the
//   snapshot's `runs`), or by tapping a decision's push (`#auto=<project>`, or the
//   service worker's `open-auto`).
// - It talks to Duck as the desktop's view does (`auto.open`, `auto.answer`,
//   `auto.say`, `auto.posts`, `auto.act`), over its own Duck socket, open only
//   while the screen is on and the page is in front; `remoteBridge.ts` says what a
//   phone may send.
// - **Decide:** the same cards as the desktop's panel: the question and its
//   context, what the worker showed, the options with the default marked, who
//   waits and for how long, when the default applies by itself, and your own
//   answer. An answered card leaves when the run closes it, here or anywhere.
// - **Feed:** the posts, each with its tag, its task and a reply (or overrule)
//   button, older ones a page at a time. The composer sends to the run's inbox,
//   with files (📎) uploaded first as Duck's are (`uploads.ts`).
// - Stop and Continue in the header; starting, settings and Turn Off stay on the
//   desktop.
// - **Now** (AM4.3): under the header, what the run is on right now: each task a
//   worker has in hand, what it's doing and for how long, and the last thing
//   posted about it; then the rest of the board counted (`nowView.ts`).
// - **Machines** (AM6.6): each task's machine beside its title (`@laptop`), once
//   the run has more than one, on the now strip, the cards and the posts. A task
//   that hasn't started opens a menu of your machines that have the project, home
//   first, off ones marked; picking one moves it (`auto.move`), as on the desktop.

import type { AttachmentRef } from "../assistant/attachments";
import { sizeText } from "../assistant/attachments";
import type { DuckEvent } from "../assistant/protocol";
import { nowView } from "../autonomous/nowView";
import { defaultMark, dueWords, clock, KIND_WORD, minutesWords, ownHint, whoWaits } from "../autonomous/decisionWords";
import type { Decision, Post, Task } from "../ipc/autonomous";
import { markSeen, POST_TAG, replyWord, seenOf, unread } from "../panels/Autonomous/feedView";
import { machineChip, type MachineChoice } from "../panels/Autonomous/machineView";
import type { RemoteDuckFrame, RemoteDuckMessage, RemoteRun, RemoteSnapshot } from "../remote/protocol";
import { applyAuto, emptyAuto, firstLine, POSTS_PAGE, stateWords, switchWords, type AutoView } from "./autoStore";
import { $, el } from "./dom";
import { openFile, opensAsPicture } from "./fileOpen";
import { readyImage } from "./images";
import { backoff, checkAccess, openSocket, ready } from "./net";
import { createUploader } from "./uploads";

/** An `error` this soon after something we sent is taken as its refusal. */
const ERROR_WINDOW_MS = 4000;
/** An answered card waits this long for the run to close it, then is live again
 *  (another surface answered first, or the answer was refused). */
const SENT_MS = 5000;
/** Within this many pixels of the bottom counts as at the end of the feed. */
const END_PX = 40;

let deps: { refused(): void } = { refused: () => {} };
let snap: RemoteSnapshot | null = null;
/** The project whose run is on screen; null: closed. */
let projectId: string | null = null;
let view: AutoView | null = null;
let pane: "decide" | "feed" = "decide";
let ws: WebSocket | null = null;
let retry: ReturnType<typeof setTimeout> | null = null;
let retries = 0;
let lastSent = 0;
let replyTo: Post | null = null;
/** Decisions answered from here, by when. */
const sent = new Map<string, number>();
let staged: AttachmentRef[] = [];
let uploading = 0;

const uploader = createUploader(post);

function post(m: RemoteDuckMessage): boolean {
  if (ws?.readyState !== WebSocket.OPEN) return false;
  lastSent = Date.now();
  ws.send(JSON.stringify(m));
  return true;
}

function status(text: string, error = false): void {
  const s = $("auto-status");
  s.textContent = text;
  s.classList.toggle("err", error);
}

// ── the dashboard's runs bar ─────────────────────────────────────────────────

const projectName = (id: string) => snap?.projects.find((p) => p.id === id)?.name ?? "a project";

function runLine(r: RemoteRun): string {
  const parts = [`${projectName(r.projectId)} run`, stateWords({ state: r.state })];
  if (r.decisions) parts.push(`${r.decisions} need${r.decisions === 1 ? "s" : ""} you`);
  if (r.working) parts.push(`${r.working} working`);
  if (r.queued) parts.push(`${r.queued} waiting`);
  if (r.landed) parts.push(`${r.landed} landed`);
  return parts.join(" · ");
}

function renderRuns(): void {
  const runs = snap?.runs ?? [];
  $("runs").classList.toggle("hidden", runs.length === 0);
  $("runs-list").replaceChildren(
    ...runs.map((r) => {
      const b = el("button", r.decisions ? "attn" : "", runLine(r));
      b.type = "button";
      if (r.lastPost > seenOf(r.id)) b.append(el("span", "new", " · new"));
      b.title = r.title;
      b.onclick = () => openRun(r.projectId);
      return b;
    }),
  );
}

// ── the socket ───────────────────────────────────────────────────────────────

function runOf(project: string | null): RemoteRun | undefined {
  return project ? snap?.runs?.find((r) => r.projectId === project) : undefined;
}

function wanted(): boolean {
  return projectId !== null && view !== null && !document.hidden;
}

function connect(): void {
  if (ws || !wanted()) return;
  paintConn("connecting…");
  void ready().then(connectNow, connectNow);
}

function connectNow(): void {
  if (ws || !wanted()) return;
  const socket = openSocket("/api/assistant");
  ws = socket;
  let opened = false;
  socket.onopen = () => {
    opened = true;
    retries = 0;
    paintConn("● live", "live");
    if (view) {
      post({ type: "auto.open", runId: view.runId });
      post({ type: "auto.machines", runId: view.runId });
    }
  };
  socket.onclose = () => {
    if (ws !== socket) return;
    ws = null;
    uploader.drop();
    paintConn("○ offline", "off");
    if (!wanted()) return;
    if (opened) {
      retry = setTimeout(connect, backoff(retries++));
      return;
    }
    void checkAccess().then((access) => {
      if (access === "refused" || access === "pending") deps.refused();
      else retry = setTimeout(connect, backoff(retries++));
    });
  };
  socket.onerror = () => socket.close();
  socket.onmessage = (ev) => {
    let f: RemoteDuckFrame;
    try {
      f = JSON.parse(ev.data as string) as RemoteDuckFrame;
    } catch {
      return;
    }
    onFrame(f);
  };
}

function disconnect(): void {
  if (retry) clearTimeout(retry);
  retry = null;
  const socket = ws;
  ws = null;
  socket?.close();
}

function paintConn(text: string, cls = ""): void {
  const c = $("auto-conn");
  c.textContent = text;
  c.className = cls;
}

function onFrame(f: RemoteDuckFrame): void {
  if (uploader.onFrame(f)) return;
  if (f.type === "error") {
    if (Date.now() - lastSent < ERROR_WINDOW_MS) status(f.message, true);
    return;
  }
  if (!view || !f.type.startsWith("auto.")) return;
  const next = applyAuto(view, f as DuckEvent);
  if (next === view) return;
  const prepended = f.type === "auto.posts";
  view = next;
  draw(prepended);
}

// ── drawing ──────────────────────────────────────────────────────────────────

function draw(prepended = false): void {
  if (!view) return;
  const name = projectId ? projectName(projectId) : "";
  $("auto-title").textContent = `${name} run`;
  $("auto-state").textContent = stateWords(view.run);
  $("auto-state").className = view.run?.state ?? "";
  const act = $<HTMLButtonElement>("auto-act");
  const state = view.run?.state;
  act.classList.toggle("hidden", !state || state === "off");
  act.textContent = state === "paused" ? "continue" : "stop";
  act.title = state === "paused" ? "the run carries on" : "the run stops starting work; what's running finishes its step";
  const words = switchWords(view, unread(view.posts, seenOf(view.runId)).length);
  const decide = $("auto-show-decide");
  const feed = $("auto-show-feed");
  decide.textContent = words.decide;
  feed.textContent = words.feed;
  decide.classList.toggle("on", pane === "decide");
  feed.classList.toggle("on", pane === "feed");
  decide.classList.toggle("attn", view.decisions.length > 0);
  $("auto-decide").classList.toggle("hidden", pane !== "decide");
  $("auto-feed").classList.toggle("hidden", pane !== "feed");
  $("auto-dock").classList.toggle("hidden", pane !== "feed" || view.run?.state === "off");
  if (view.run?.state === "off") status("This run is off. Its history is on the desktop.");
  drawNow();
  drawDecisions();
  drawFeed(prepended);
  paintChips();
}

// ── machines (AM6.6) ─────────────────────────────────────────────────────────

/** A place for a task's machine chip; `paintChips` fills it. */
function chipSlot(taskId: string): HTMLElement {
  const s = el("span", "auto-machine-slot");
  s.dataset.task = taskId;
  return s;
}

/** Every chip as the task and the run's machines are now: a task moves, and the
 *  machines' names come after the snapshot. */
function paintChips(): void {
  for (const slot of document.querySelectorAll<HTMLElement>("#auto-overlay .auto-machine-slot")) {
    const task = taskOf(slot.dataset.task ?? null);
    const v = task && view ? machineChip(task, view.machines ?? undefined, view.run?.state === "off") : null;
    if (!task || !v) {
      slot.replaceChildren();
      continue;
    }
    const b = el("button", `auto-machine${v.away ? " away" : ""}`, v.label);
    b.type = "button";
    b.disabled = !v.menu;
    b.title = v.menu ? `Runs on ${v.label.slice(1)}. Tap to put it on another of your machines.` : `Runs on ${v.label.slice(1)}.`;
    const menu = v.menu;
    if (menu)
      b.onclick = (e) => {
        e.stopPropagation();
        openMenu(task, menu, b);
      };
    slot.replaceChildren(b);
  }
}

function closeMenu(): void {
  $("auto-menu").classList.add("hidden");
}

/** The machine menu under `chip`: home first, off ones marked. */
function openMenu(task: Task, choices: readonly MachineChoice[], chip: HTMLElement): void {
  if (!view) return;
  post({ type: "auto.machines", runId: view.runId }); // a machine may have connected since
  const menu = $("auto-menu");
  menu.replaceChildren(
    el("div", "head", `Where "${task.title}" runs`),
    ...choices.map((c) => {
      const b = el("button", c.current ? "current" : "", c.current ? `✓ ${c.name}` : c.name);
      b.type = "button";
      b.append(el("span", "why", c.home ? "home: where the run lives" : c.off ? "off now: the task waits for it" : "has the project"));
      b.onclick = () => {
        closeMenu();
        if (c.current || !view) return;
        if (!post({ type: "auto.move", runId: view.runId, taskId: task.id, machine: c.id || null })) status("Not connected: it wasn't moved.", true);
        else post({ type: "auto.machines", runId: view.runId });
      };
      return b;
    }),
  );
  const r = chip.getBoundingClientRect();
  menu.style.top = `${Math.round(r.bottom + 4)}px`;
  menu.style.left = `${Math.round(Math.max(8, Math.min(r.left, window.innerWidth - 248)))}px`;
  menu.classList.remove("hidden");
}

/** The now strip: what the run is on right now (AM4.3). */
function drawNow(): void {
  const box = $("auto-now");
  box.replaceChildren();
  if (!view?.run || view.run.state === "off" || !view.ready) return;
  const now = Date.now();
  const names = view.machines?.names ?? {};
  const v = nowView(view.run, view.tasks, view.decisions, view.posts, (id) => names[id] ?? null);
  const glyph = { running: "●", landing: "⇣", blocked: "‖", waiting: "◌" } as const;
  for (const t of v.tasks) {
    const row = el("div", "row");
    row.append(el("span", `word ${t.state}`, `${glyph[t.state]} ${t.word}`), el("span", "name", t.title), chipSlot(t.id));
    if (t.since != null) row.append(el("span", "for", minutesWords(now - t.since)));
    box.append(row);
    if (t.last) box.append(el("div", "last", t.last));
  }
  if (v.idle) box.append(el("div", "rest", v.idle));
  if (v.rest) box.append(el("div", "rest", v.rest));
}

interface CardEl {
  el: HTMLElement;
  updated: number;
  who: HTMLElement;
  due: HTMLElement;
  own: HTMLInputElement;
  buttons: HTMLButtonElement[];
}
const cards = new Map<string, CardEl>();

function drawDecisions(): void {
  if (!view) return;
  const list = $("auto-decide-list");
  const ids = new Set(view.decisions.map((d) => d.id));
  for (const [id, c] of cards)
    if (!ids.has(id)) {
      c.el.remove();
      cards.delete(id);
      sent.delete(id);
    }
  for (const d of view.decisions) {
    let c = cards.get(d.id);
    if (!c || c.updated !== d.updated) {
      const fresh = buildCard(d);
      if (c) {
        fresh.own.value = c.own.value;
        c.el.replaceWith(fresh.el);
      }
      c = fresh;
      cards.set(d.id, c);
    }
    list.append(c.el);
  }
  $("auto-decide-empty").classList.toggle("hidden", view.decisions.length > 0 || !view.ready);
  $("auto-decide-empty").textContent = view.run?.state === "off" ? "nothing was left open" : "nothing to decide right now";
  tick();
}

const taskOf = (id: string | null): Task | undefined => (id ? view?.tasks.find((t) => t.id === id) : undefined);

function buildCard(d: Decision): CardEl {
  const card = el("div", "auto-card");
  const head = el("div", "auto-card-head");
  head.append(el("span", "auto-tag", KIND_WORD[d.kind]));
  const task = taskOf(d.taskId);
  if (task) head.append(el("span", "auto-task", task.title), chipSlot(task.id));
  const who = el("span", "auto-when");
  head.append(who);
  card.append(head, el("div", "auto-question", d.question));
  if (d.context) card.append(el("div", "auto-context", d.context));
  const media = mediaRow(d.media);
  if (media) card.append(media);
  const opts = el("div", "auto-options");
  const buttons: HTMLButtonElement[] = [];
  for (const o of d.options) {
    const b = el("button", d.defaultOption === o.label ? "default" : "", o.label);
    b.type = "button";
    if (d.defaultOption === o.label) b.append(el("span", "mark", ` · ${defaultMark(d)}`));
    if (o.description) b.title = o.description;
    b.onclick = () => answer(d.id, o.label);
    buttons.push(b);
    opts.append(b);
  }
  card.append(opts);
  const described = d.options.filter((o) => o.description);
  if (described.length) {
    const notes = el("div", "auto-optnotes");
    for (const o of described) {
      const line = el("div");
      line.append(el("span", "label", o.label), document.createTextNode(` — ${o.description}`));
      notes.append(line);
    }
    card.append(notes);
  }
  const due = el("div", "auto-due");
  card.append(due);
  const form = el("form", "auto-own");
  const own = el("input");
  own.placeholder = ownHint(d);
  own.enterKeyHint = "send";
  const go = el("button", "", "send");
  go.type = "submit";
  form.append(own, go);
  form.onsubmit = (e) => {
    e.preventDefault();
    if (answer(d.id, own.value)) own.value = "";
  };
  card.append(form);
  buttons.push(go);
  return { el: card, updated: d.updated, who, due, own, buttons };
}

/** The live words on each card: who waits and for how long, when the default
 *  applies, and whether an answer from here is on its way. */
function tick(): void {
  if (!view) return;
  drawNow();
  const now = Date.now();
  for (const d of view.decisions) {
    const c = cards.get(d.id);
    if (!c) continue;
    const worker = taskOf(d.taskId)?.title;
    c.who.textContent = `${whoWaits(d, worker)} ${minutesWords(now - d.created)}`;
    c.who.title = `since ${clock(d.created)}`;
    const due = view.run ? dueWords(d, view.run.state, now) : null;
    c.due.textContent = due ? `nobody answering: ${due}` : "";
    c.due.classList.toggle("hidden", !due);
    const s = sent.get(d.id);
    const waiting = s !== undefined && now - s < SENT_MS;
    if (s !== undefined && !waiting) sent.delete(d.id);
    for (const b of c.buttons) b.disabled = waiting;
    c.own.disabled = waiting;
    c.el.classList.toggle("sent", waiting);
  }
}

function answer(decisionId: string, text: string): boolean {
  const t = text.trim();
  if (!t || sent.has(decisionId)) return false;
  if (!post({ type: "auto.answer", decisionId, answer: t })) {
    status("Not connected: the answer wasn't sent.", true);
    return false;
  }
  sent.set(decisionId, Date.now());
  status("");
  tick();
  setTimeout(tick, SENT_MS + 50);
  return true;
}

// ── the feed ─────────────────────────────────────────────────────────────────

const postEls = new Map<number, HTMLElement>();

function atEnd(): boolean {
  const s = $("auto-feed-scroll");
  return s.scrollHeight - s.scrollTop - s.clientHeight < END_PX;
}

function drawFeed(prepended: boolean): void {
  if (!view) return;
  const scroll = $("auto-feed-scroll");
  const list = $("auto-feed-list");
  const wasEnd = atEnd();
  const fromBottom = scroll.scrollHeight - scroll.scrollTop;
  const ids = new Set(view.posts.map((p) => p.id));
  for (const [id, e] of postEls)
    if (!ids.has(id)) {
      e.remove();
      postEls.delete(id);
    }
  const byId = new Map(view.posts.map((p) => [p.id, p]));
  for (const p of view.posts) {
    let e = postEls.get(p.id);
    if (!e) {
      e = buildPost(p, p.replyTo != null ? byId.get(p.replyTo) : undefined);
      postEls.set(p.id, e);
    }
    e.classList.toggle("replying", replyTo?.id === p.id);
    list.append(e);
  }
  const earlier = $<HTMLButtonElement>("auto-earlier");
  earlier.classList.toggle("hidden", !view.older);
  earlier.disabled = view.loadingOlder;
  earlier.textContent = view.loadingOlder ? "loading…" : "↑ earlier";
  $("auto-feed-empty").classList.toggle("hidden", view.posts.length > 0 || !view.ready);
  if (pane !== "feed") return;
  if (prepended) scroll.scrollTop = scroll.scrollHeight - fromBottom;
  else if (wasEnd) scroll.scrollTop = scroll.scrollHeight;
  noteRead();
}

const AUTHOR: Record<Post["author"], string> = { you: "you", orchestrator: "run", system: "·" };

function buildPost(p: Post, quoted: Post | undefined): HTMLElement {
  const box = el("div", `auto-post ${p.author}${p.kind === "decided" ? " decided" : p.kind === "overrule" ? " overrule" : ""}`);
  const head = el("div", "auto-post-head");
  head.append(el("span", "author", AUTHOR[p.author]));
  const tag = POST_TAG[p.kind];
  if (tag) head.append(el("span", `auto-tag${p.kind === "decided" ? " decided" : ""}`, tag));
  const task = taskOf(p.taskId);
  if (task) head.append(el("span", "auto-task", task.title), chipSlot(task.id));
  head.append(el("span", "auto-when", clock(p.at)));
  if (view?.run?.state !== "off") {
    const word = replyWord(p);
    const r = el("button", `auto-reply${word === "overrule" ? " overrule" : ""}`, word);
    r.type = "button";
    r.onclick = () => setReply(p);
    head.append(r);
  }
  box.append(head);
  if (quoted) box.append(el("div", "auto-quote", firstLine(quoted.body)));
  if (p.body) box.append(el("div", "auto-body", p.body));
  const media = mediaRow(p.media);
  if (media) box.append(media);
  return box;
}

/** The newest post shown at the end of the feed is read. */
function noteRead(): void {
  if (!view || pane !== "feed" || document.hidden || !atEnd()) return;
  const last = view.posts[view.posts.length - 1];
  if (!last || last.id <= seenOf(view.runId)) return;
  markSeen(view.runId, last.id);
  const words = switchWords(view, 0);
  $("auto-show-feed").textContent = words.feed;
  renderRuns();
}

function setReply(p: Post | null): void {
  replyTo = p;
  const bar = $("auto-replybar");
  bar.classList.toggle("hidden", !p);
  if (p) {
    const word = replyWord(p);
    $("auto-replyto").textContent = `${word === "overrule" ? "overruling" : "replying to"}: ${firstLine(p.body) || POST_TAG[p.kind] || "a post"}`;
    $<HTMLTextAreaElement>("auto-text").placeholder = word === "overrule" ? "say what it should be instead" : "your reply";
    $<HTMLTextAreaElement>("auto-text").focus();
  } else $<HTMLTextAreaElement>("auto-text").placeholder = "message the run";
  for (const [id, e] of postEls) e.classList.toggle("replying", p?.id === id);
}

function say(): void {
  if (!view) return;
  const box = $<HTMLTextAreaElement>("auto-text");
  const text = box.value.trim();
  if (!text && !staged.length) return;
  if (uploading) {
    status("A file is still going up.");
    return;
  }
  const m: RemoteDuckMessage = {
    type: "auto.say",
    runId: view.runId,
    text,
    replyTo: replyTo?.id ?? null,
    ...(staged.length && { attachments: staged.map((f) => f.id) }),
  };
  if (!post(m)) {
    status("Not connected: kept here to send again.", true);
    return;
  }
  box.value = "";
  staged = [];
  paintStaged();
  setReply(null);
  status("");
  // Your post comes back as the run's, at the end.
  const s = $("auto-feed-scroll");
  s.scrollTop = s.scrollHeight;
}

// ── files ────────────────────────────────────────────────────────────────────

/** The run's media that the phone can show: Duck's stored files. */
function filesOf(media: readonly unknown[]): AttachmentRef[] {
  return (media as Partial<AttachmentRef>[]).filter(
    (m): m is AttachmentRef => !!m && typeof m.id === "string" && typeof m.name === "string" && typeof m.mime === "string",
  );
}

function mediaRow(media: readonly unknown[]): HTMLElement | null {
  const files = filesOf(media);
  if (!files.length) return null;
  const row = el("div", "duck-files");
  for (const f of files) row.append(fileChip(f));
  return row;
}

function fileChip(f: AttachmentRef, remove?: () => void): HTMLElement {
  const chip = el(remove ? "span" : "button", "duck-file");
  if (chip instanceof HTMLButtonElement) {
    chip.type = "button";
    chip.title = `${f.name} · ${opensAsPicture(f.mime) ? "tap to view" : "tap to save"}`;
    chip.onclick = () => {
      if (chip.classList.contains("busy")) return;
      chip.classList.add("busy");
      void openFile(f, (why) => status(why, true)).finally(() => chip.classList.remove("busy"));
    };
  }
  if (f.thumb?.startsWith("data:image/jpeg;base64,")) {
    const img = document.createElement("img");
    img.src = f.thumb;
    img.alt = "";
    chip.append(img);
  } else chip.append(el("span", "sign", f.mime.startsWith("image/") ? "🖼" : f.mime === "application/pdf" ? "📕" : "📄"));
  chip.append(el("span", "name", f.name), el("span", "size", sizeText(f.size)));
  if (remove) {
    const x = el("button", "", "✕");
    x.type = "button";
    x.setAttribute("aria-label", `remove ${f.name}`);
    x.onclick = remove;
    chip.append(x);
  }
  return chip;
}

function paintStaged(): void {
  const row = $("auto-staged");
  row.classList.toggle("hidden", !staged.length && !uploading);
  row.replaceChildren(
    ...staged.map((f) =>
      fileChip(f, () => {
        staged = staged.filter((s) => s !== f);
        paintStaged();
      }),
    ),
    ...(uploading ? [el("span", "muted", `uploading ${uploading}…`)] : []),
  );
}

async function attach(files: FileList | null): Promise<void> {
  for (const file of Array.from(files ?? [])) {
    uploading++;
    paintStaged();
    try {
      const ready = await readyImage(file, file.name);
      const ref = await uploader.upload(ready.blob, ready.name);
      staged = [...staged, ref];
    } catch (e) {
      status(e instanceof Error ? e.message : String(e), true);
    } finally {
      uploading--;
      paintStaged();
    }
  }
}

// ── opening and closing ──────────────────────────────────────────────────────

function reset(runId: string): void {
  view = emptyAuto(runId);
  for (const c of cards.values()) c.el.remove();
  cards.clear();
  for (const e of postEls.values()) e.remove();
  postEls.clear();
  sent.clear();
  staged = [];
  paintStaged();
  setReply(null);
  status("");
}

/** Show `project`'s run. Before the snapshot has come, it opens once it does. */
export function openRun(project: string): void {
  projectId = project;
  $("auto-overlay").classList.remove("hidden");
  const run = runOf(project);
  if (!run) {
    disconnect();
    view = null;
    for (const id of ["auto-decide", "auto-feed", "auto-dock", "auto-act"]) $(id).classList.add("hidden");
    $("auto-title").textContent = snap ? `${projectName(project)} run` : "run";
    $("auto-state").textContent = "";
    status(snap ? "No run is on in this project now." : "loading…");
    return;
  }
  if (view?.runId !== run.id) {
    disconnect();
    reset(run.id);
    pane = run.decisions ? "decide" : "feed";
  }
  draw();
  if (ws?.readyState === WebSocket.OPEN) {
    post({ type: "auto.open", runId: run.id });
    post({ type: "auto.machines", runId: run.id });
  } else connect();
}

function closeRun(): void {
  projectId = null;
  closeMenu();
  $("auto-overlay").classList.add("hidden");
  disconnect();
}

function showPane(p: "decide" | "feed"): void {
  pane = p;
  draw();
  if (p === "feed") {
    const s = $("auto-feed-scroll");
    s.scrollTop = s.scrollHeight;
    noteRead();
  }
}

/** The run screen's project a tapped push opened the page on (`#auto=…`), once. */
export function takeLaunchRun(): string | null {
  const m = /^#auto=(.+)$/.exec(location.hash);
  if (!m) return null;
  history.replaceState(null, "", location.pathname + location.search);
  return decodeURIComponent(m[1]);
}

/** Wire the screen; returns what to call with each snapshot. */
export function initAutonomous(d: typeof deps): (s: RemoteSnapshot) => void {
  deps = d;
  $("auto-close").onclick = closeRun;
  document.addEventListener("click", (e) => {
    if (!$("auto-menu").contains(e.target as Node)) closeMenu();
  });
  $("auto-feed-scroll").addEventListener("scroll", closeMenu, { passive: true });
  $("auto-show-decide").onclick = () => showPane("decide");
  $("auto-show-feed").onclick = () => showPane("feed");
  $("auto-act").onclick = () => {
    const state = view?.run?.state;
    if (!view || !state || state === "off") return;
    if (!post({ type: "auto.act", runId: view.runId, action: state === "paused" ? "continue" : "stop" })) status("Not connected.", true);
  };
  $("auto-earlier").onclick = () => {
    const first = view?.posts[0];
    if (!view || !first || view.loadingOlder) return;
    if (post({ type: "auto.posts", runId: view.runId, before: first.id, limit: POSTS_PAGE })) {
      view = { ...view, loadingOlder: true };
      drawFeed(false);
    }
  };
  $("auto-feed-scroll").addEventListener("scroll", () => noteRead(), { passive: true });
  $("auto-send").onclick = say;
  $("auto-reply-cancel").onclick = () => setReply(null);
  const picker = $<HTMLInputElement>("auto-file");
  $("auto-attach").onclick = () => picker.click();
  picker.onchange = () => {
    void attach(picker.files);
    picker.value = "";
  };
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) disconnect();
    else if (wanted()) connect();
  });
  setInterval(() => {
    if (projectId) tick();
  }, 30_000);
  if ("serviceWorker" in navigator)
    navigator.serviceWorker.addEventListener("message", (e: MessageEvent<{ type?: string; projectId?: string }>) => {
      if (e.data?.type === "open-auto" && e.data.projectId) openRun(e.data.projectId);
    });
  return (s) => {
    snap = s;
    renderRuns();
    if (!projectId) return;
    const run = runOf(projectId);
    // The snapshot a launch waited for, or another run started on the project.
    if (run && run.id !== view?.runId) openRun(projectId);
    else if (view) draw();
  };
}
