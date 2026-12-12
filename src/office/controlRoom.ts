// The orchestrator's window (autonomous plan AM7.8): the control room, over the office.
//
// - **No run on:** a picker. This machine's projects (not a tutor's), what the run
//   should do (empty: the project's unfinished work), and "turn off when everything
//   asked is done". Start sends `auto.begin`; the window becomes the run's control
//   room once the snapshot has it.
// - **A run on:** its control room, no picker; a tab each when there are more. The
//   header (its state, the brief, model · effort · spent, Stop / Continue, Turn off,
//   "open on the desktop"), the now strip, Decide on the left and the Feed on the
//   right with the composer under it. Settings and past runs stay on the desktop, and
//   the office sends no files: a run's files are named, not opened.
// - It has its own Duck socket while it's open, as the phone's run screen does
//   (`auto.open`, `auto.posts`, `auto.say`, `auto.answer`, `auto.act`,
//   `auto.machines`); what comes back is the phone's `AutoView` (`pwa/autoStore.ts`).

import type { DuckEvent } from "../assistant/protocol";
import { clock, defaultMark, dueWords, KIND_WORD, minutesWords, ownHint, whoWaits } from "../autonomous/decisionWords";
import { nowView } from "../autonomous/nowView";
import { runSettings } from "../autonomous/settings";
import type { Decision, Post, Task } from "../ipc/autonomous";
import { markSeen, POST_TAG, replyWord, seenOf } from "../panels/Autonomous/feedView";
import { machineChip } from "../panels/Autonomous/machineView";
import { applyAuto, emptyAuto, firstLine, POSTS_PAGE, stateWords, type AutoView } from "../pwa/autoStore";
import { el } from "../pwa/dom";
import type { RemoteDuckFrame, RemoteDuckMessage, RemoteProject, RemoteRun, RemoteSnapshot } from "../remote/protocol";
import type { Link } from "./net";
import { runToShow, startable } from "./orchestrator";
import type { Plan } from "../autonomous/plan";
import { createPlanPane } from "./planPane";

/** Trying Duck's socket again after it closes. */
const RECONNECT_MS = 3000;
/** An `error` this soon after something sent is taken as its refusal. */
const ERROR_WINDOW_MS = 4000;
/** An answered card waits this long for the run to close it, then is live again. */
const SENT_MS = 5000;
/** A start not seen in the snapshot by then is said to have failed. */
const START_WAIT_MS = 20000;
/** The "for 5 min" words are redone this often. */
const TICK_MS = 15000;
/** Within this many pixels of the bottom counts as at the end of the feed. */
const END_PX = 40;

export interface ControlRoomHooks {
  /** His name, for the window's title. */
  name: string;
  /** Whether the project is a tutor's: not offered in the picker. */
  isTutor(projectId: string): boolean;
  /** The window closed (Esc, ✕, or a click on the office round it). */
  closed(): void;
}

export interface ControlRoom {
  readonly open: boolean;
  show(): void;
  close(): void;
  update(s: RemoteSnapshot): void;
}

const AUTHOR: Record<Post["author"], string> = { you: "you", orchestrator: "run", system: "·" };

const ago = (secs: number | null): string => {
  if (!secs) return "";
  const mins = Math.max(0, Math.round((Date.now() / 1000 - secs) / 60));
  if (mins < 60) return `committed ${mins} min ago`;
  const hours = Math.round(mins / 60);
  return hours < 48 ? `committed ${hours} h ago` : `committed ${Math.round(hours / 24)} days ago`;
};

export function createControlRoom(root: HTMLElement, link: Link, hooks: ControlRoomHooks): ControlRoom {
  let snap: RemoteSnapshot | null = null;
  let shown = false;
  let mode: "pick" | "room" | "plan" = "pick";
  /** The open plans (AM8.1), by project, and the one the plan pane shows. */
  const plans = new Map<string, Plan>();
  let planFor: string | null = null;
  /** Shown just now: an open plan opens once Duck has said which there are. */
  let planJump = false;
  let view: AutoView | null = null;
  let ws: WebSocket | null = null;
  let retry: ReturnType<typeof setTimeout> | undefined;
  let ticker: ReturnType<typeof setInterval> | undefined;
  let lastSent = 0;
  /** The project picked in the picker. */
  let picked: string | null = null;
  /** A start sent and not yet seen in the snapshot. */
  let starting: { projectId: string; at: number } | null = null;
  let replyTo: Post | null = null;
  const sent = new Map<string, number>();

  const runs = (): RemoteRun[] => snap?.runs ?? [];
  const projectName = (id: string) => snap?.projects.find((p) => p.id === id)?.name ?? "a project";

  // ── the frame ──
  const box = el("div", "window control");
  const title = el("h2", "", hooks.name);
  const sub = el("span", "sub", "the control room");
  const tabs = el("span", "tabs");
  const closeBtn = el("button", "close", "✕");
  closeBtn.type = "button";
  closeBtn.title = "close (Esc)";
  closeBtn.onclick = () => room.close();
  const head = el("header");
  head.append(title, sub, tabs, closeBtn);
  const conn = el("span", "conn");
  const statusLine = el("div", "status");
  const pickPane = el("div", "pick");
  const roomPane = el("div", "room");
  const foot = el("div", "foot");
  foot.append(statusLine, conn);
  const planPane = createPlanPane({
    post: (m) => post(m),
    back: () => {
      openPick();
      status("The plan stays open: Plan the run on its project goes back to it.");
    },
    start: (projectId, stopWhenDone) => {
      if (starting) return;
      if (!post({ type: "auto.plan.start", projectId, stopWhenDone })) {
        status("Duck can't be reached: nothing was started.", true);
        return;
      }
      starting = { projectId, at: Date.now() };
      planPane.setStarting(true);
      status(`Starting the planned run on ${projectName(projectId)}…`);
      const was = starting;
      setTimeout(() => {
        if (starting !== was) return;
        starting = null;
        planPane.setStarting(false);
        status("The run hasn't shown up. Look in the desktop's control room.", true);
      }, START_WAIT_MS);
    },
    status,
  });
  planPane.root.hidden = true;
  box.append(head, pickPane, planPane.root, roomPane, foot);

  function status(text: string, bad = false): void {
    statusLine.textContent = text;
    statusLine.classList.toggle("bad", bad);
  }

  // ── the socket ──
  const post = (m: RemoteDuckMessage): boolean => {
    if (ws?.readyState !== WebSocket.OPEN) return false;
    ws.send(JSON.stringify(m));
    lastSent = Date.now();
    return true;
  };

  function connect(): void {
    if (ws || !shown) return;
    const socket = link.socket("assistant", {});
    if (!socket) {
      conn.textContent = "○ not signed in";
      return;
    }
    ws = socket;
    conn.textContent = "connecting…";
    conn.className = "conn";
    socket.onopen = () => {
      conn.textContent = "● live";
      conn.className = "conn live";
      post({ type: "auto.plan.get" });
      if (view) {
        post({ type: "auto.open", runId: view.runId });
        post({ type: "auto.machines", runId: view.runId });
      }
    };
    socket.onclose = () => {
      if (ws !== socket) return;
      ws = null;
      conn.textContent = "○ Duck can't be reached; trying again…";
      conn.className = "conn off";
      if (shown) retry = setTimeout(connect, RECONNECT_MS);
    };
    socket.onerror = () => socket.close();
    socket.onmessage = (e) => {
      let f: RemoteDuckFrame;
      try {
        f = JSON.parse(String(e.data)) as RemoteDuckFrame;
      } catch {
        return;
      }
      onFrame(f);
    };
  }

  function disconnect(): void {
    clearTimeout(retry);
    const socket = ws;
    ws = null;
    socket?.close();
  }

  function onFrame(f: RemoteDuckFrame): void {
    if (f.type === "error") {
      if (Date.now() - lastSent < ERROR_WINDOW_MS) {
        status(f.message, true);
        if (starting) {
          starting = null;
          planPane.setStarting(false);
          drawPick();
        }
        // A plan that never began: back to the picker.
        if (mode === "plan" && planFor && !plans.has(planFor)) openPick();
      }
      return;
    }
    if (f.type === "auto.plans" || f.type === "auto.plan") {
      if (f.type === "auto.plans") {
        if (f.projectId === undefined) plans.clear();
        else plans.delete(f.projectId);
        for (const p of f.plans) plans.set(p.projectId, p);
      } else if (f.plan) plans.set(f.projectId, f.plan);
      else plans.delete(f.projectId);
      if (f.type === "auto.plans" && planJump) {
        planJump = false;
        const mine = mode === "pick" ? [...plans.keys()].find((id) => startable(snap?.projects ?? [], runs(), hooks.isTutor).some((p) => p.id === id)) : undefined;
        if (mine) openPlan(mine);
      }
      if (mode === "plan") choose();
      else if (mode === "pick") drawPick();
      return;
    }
    if (!view || !f.type.startsWith("auto.")) return;
    const next = applyAuto(view, f as DuckEvent);
    if (next === view) return;
    view = next;
    drawRoom(f.type === "auto.posts");
  }

  // ── the picker ──
  const lead = el("p", "lead");
  const list = el("div", "projects");
  const brief = el("textarea", "brief");
  brief.rows = 4;
  brief.placeholder =
    "What should the run do? Leave it empty and it carries on the project's unfinished work: the plans' open steps, then branches that never landed.";
  const stopBox = el("input");
  stopBox.type = "checkbox";
  const stopLabel = el("label", "check");
  stopLabel.append(stopBox, document.createTextNode(" turn off when everything asked is done"));
  const note = el("p", "note", "It runs on the project's last run's settings, or the defaults; change them in the desktop's control room.");
  const startBtn = el("button", "start", "Start the run");
  startBtn.type = "button";
  startBtn.onclick = start;
  const planBtn = el("button", "planit", "Plan it first ▸");
  planBtn.type = "button";
  planBtn.title = "a planner reads the git log, your open sessions and the last run, and proposes tasks that won't collide with them; what you wrote is its goal";
  planBtn.onclick = planIt;
  const startRow = el("div", "row");
  const startBtns = el("span", "btns");
  startBtns.append(planBtn, startBtn);
  startRow.append(stopLabel, startBtns);
  pickPane.append(lead, list, brief, startRow, note);

  function drawPick(): void {
    const offer = startable(snap?.projects ?? [], runs(), hooks.isTutor);
    if (picked && !offer.some((p) => p.id === picked)) picked = null;
    if (!picked && offer.length === 1) picked = offer[0].id;
    lead.textContent = offer.length ? "No run is on. Which project should I run?" : "No run is on, and there's no project of this machine's to run.";
    list.replaceChildren(...offer.map(projectButton));
    const busy = !!starting;
    startBtn.disabled = busy || !picked;
    startBtn.textContent = busy ? "starting…" : picked ? `Start the run on ${projectName(picked)}` : "Start the run";
    brief.disabled = busy;
    planBtn.disabled = busy || !picked;
    planBtn.textContent = picked && plans.has(picked) ? "Back to the plan ▸" : "Plan it first ▸";
    for (const b of list.querySelectorAll("button")) b.disabled = busy;
  }

  /** Plan the run (AM8.1) on the picked project: its open plan, or a new one. */
  function planIt(): void {
    if (!picked || starting) return;
    if (!plans.has(picked)) {
      if (!post({ type: "auto.plan.begin", projectId: picked, goal: brief.value.trim() })) {
        status("Duck can't be reached: the planner didn't start.", true);
        return;
      }
      brief.value = "";
      status("Starting the planner…");
    }
    openPlan(picked);
  }

  function projectButton(p: RemoteProject): HTMLElement {
    const b = el("button", `proj${p.id === picked ? " on" : ""}`);
    b.type = "button";
    b.append(el("span", "name", p.name));
    const what = [p.group ?? "", p.remote ? "over SSH" : "", ago(p.lastCommitAt)].filter(Boolean).join(" · ");
    if (what) b.append(el("span", "what", what));
    b.onclick = () => {
      picked = p.id;
      status("");
      drawPick();
    };
    b.ondblclick = start;
    return b;
  }

  function start(): void {
    if (!picked || starting) return;
    const m: RemoteDuckMessage = { type: "auto.begin", projectId: picked, brief: brief.value.trim(), stopWhenDone: stopBox.checked };
    if (!post(m)) {
      status("Duck can't be reached: nothing was started.", true);
      return;
    }
    starting = { projectId: picked, at: Date.now() };
    status(`Starting a run on ${projectName(picked)}…`);
    drawPick();
    const was = starting;
    setTimeout(() => {
      if (starting !== was) return;
      starting = null;
      status("The run hasn't shown up. Look in the desktop's control room.", true);
      drawPick();
    }, START_WAIT_MS);
  }

  // ── the room ──
  const stateEl = el("span", "state");
  const briefEl = el("span", "brief");
  const metaEl = el("span", "meta");
  const actBtn = el("button", "act");
  actBtn.type = "button";
  actBtn.onclick = () => {
    const r = view?.run;
    if (!r) return;
    act(r.state === "paused" ? "continue" : "stop");
  };
  const offBtn = el("button", "off", "turn off");
  offBtn.type = "button";
  const offMenu = el("div", "menu");
  offMenu.hidden = true;
  const finishBtn = el("button", "", "let the running steps finish");
  finishBtn.type = "button";
  finishBtn.append(el("span", "", "no new work; the workers finish what they're on, then it turns off"));
  finishBtn.onclick = () => act("finish");
  const nowOffBtn = el("button", "", "stop now");
  nowOffBtn.type = "button";
  nowOffBtn.append(el("span", "", "the run ends; worker sessions stay, unlanded work is listed, never deleted"));
  nowOffBtn.onclick = () => act("off");
  offMenu.append(finishBtn, nowOffBtn);
  offBtn.onclick = () => {
    offMenu.hidden = !offMenu.hidden;
    finishBtn.hidden = view?.run?.state === "finishing";
  };
  const offWrap = el("span", "offwrap");
  offWrap.append(offBtn, offMenu);
  const deskBtn = el("button", "desk", "open on the desktop");
  deskBtn.type = "button";
  deskBtn.title = "switch Workbench to this project's control room";
  deskBtn.onclick = () => {
    const r = view?.run;
    if (r && !link.send({ type: "openControlRoom", projectId: r.projectId })) status("Not connected to Workbench.", true);
  };
  const bar = el("div", "bar");
  bar.append(stateEl, briefEl, metaEl, actBtn, offWrap, deskBtn);

  const nowBox = el("div", "now");

  const decideList = el("div", "list");
  const decideEmpty = el("div", "empty", "nothing to decide right now");
  const decide = el("section", "decide");
  decide.append(el("h3", "", "Decide"), decideList, decideEmpty);

  const feedScroll = el("div", "scroll");
  const earlier = el("button", "earlier", "↑ earlier");
  earlier.type = "button";
  earlier.onclick = () => {
    if (!view || !view.posts.length || view.loadingOlder) return;
    if (post({ type: "auto.posts", runId: view.runId, before: view.posts[0].id, limit: POSTS_PAGE })) {
      view = { ...view, loadingOlder: true };
      drawRoom();
    }
  };
  const feedList = el("div", "list");
  const feedEmpty = el("div", "empty", "nothing posted yet");
  feedScroll.append(earlier, feedList, feedEmpty);
  feedScroll.addEventListener("scroll", noteRead);
  const replyBar = el("div", "replybar");
  const replyText = el("span");
  const replyX = el("button", "", "✕");
  replyX.type = "button";
  replyX.onclick = () => setReply(null);
  replyBar.append(replyText, replyX);
  replyBar.hidden = true;
  const composer = el("form", "composer");
  const say = el("textarea");
  say.rows = 2;
  say.placeholder = "message the run";
  const sayBtn = el("button", "", "send");
  sayBtn.type = "submit";
  composer.append(say, sayBtn);
  composer.onsubmit = (e) => {
    e.preventDefault();
    send();
  };
  say.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      send();
    }
  });
  const feed = el("section", "feed");
  feed.append(el("h3", "", "Feed"), feedScroll, replyBar, composer);

  const cols = el("div", "cols");
  cols.append(decide, feed);
  roomPane.append(bar, nowBox, cols);

  function act(action: "stop" | "continue" | "finish" | "off"): void {
    offMenu.hidden = true;
    const r = view?.run;
    if (!r) return;
    if (!post({ type: "auto.act", runId: r.id, action })) status("Duck can't be reached: nothing was changed.", true);
    else status("");
  }

  const taskOf = (id: string | null): Task | undefined => (id ? view?.tasks.find((t) => t.id === id) : undefined);

  /** A task's machine beside its title, once the run has more than one. */
  function chip(task: Task | undefined): HTMLElement[] {
    const v = task && view ? machineChip(task, view.machines ?? undefined, true) : null;
    return v ? [el("span", `machine${v.away ? " away" : ""}`, v.label)] : [];
  }

  /** A run's files: named, not opened (the office takes no files). */
  function files(media: readonly unknown[]): HTMLElement | null {
    const named = (media as { name?: unknown }[]).filter((m) => m && typeof m.name === "string");
    if (!named.length) return null;
    const row = el("div", "files");
    for (const m of named) row.append(el("span", "file", `📄 ${String(m.name)}`));
    row.title = "open it on the desktop";
    return row;
  }

  function drawRoom(prepended = false): void {
    if (!view) return;
    const r = view.run;
    const settings = runSettings(r?.settings);
    stateEl.textContent = r ? stateWords(r) : "loading…";
    stateEl.className = `state ${r?.state ?? ""}`;
    briefEl.textContent = r ? firstLine(r.brief) : "";
    briefEl.title = r?.brief ?? "";
    metaEl.textContent = r ? `${settings.model} · ${settings.effort} · $${r.spentUsd.toFixed(2)}` : "";
    const off = !r || r.state === "off";
    actBtn.hidden = off;
    offWrap.hidden = off;
    if (off) offMenu.hidden = true;
    actBtn.textContent = r?.state === "paused" ? "▶ continue" : "■ stop";
    actBtn.title =
      r?.state === "paused" ? "carry on: each worker gets its correction, or 'carry on'" : "interrupt every worker and start nothing new; what you say meanwhile shapes what Continue sends";
    composer.hidden = off;
    drawNow();
    drawDecisions();
    drawFeed(prepended);
  }

  function drawNow(): void {
    nowBox.replaceChildren();
    if (!view?.run || view.run.state === "off" || !view.ready) return;
    const now = Date.now();
    const names = view.machines?.names ?? {};
    const v = nowView(view.run, view.tasks, view.decisions, view.posts, (id) => names[id] ?? null);
    const glyph = { running: "●", landing: "⇣", blocked: "‖", waiting: "◌" } as const;
    for (const t of v.tasks) {
      const row = el("div", "row");
      row.append(el("span", `word ${t.state}`, `${glyph[t.state]} ${t.word}`), el("span", "name", t.title), ...chip(taskOf(t.id)));
      if (t.since != null) row.append(el("span", "for", minutesWords(now - t.since)));
      nowBox.append(row);
      if (t.last) nowBox.append(el("div", "last", t.last));
    }
    if (v.idle) nowBox.append(el("div", "rest", v.idle));
    if (v.rest) nowBox.append(el("div", "rest", v.rest));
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
      decideList.append(c.el);
    }
    decideEmpty.hidden = view.decisions.length > 0 || !view.ready;
    decideEmpty.textContent = view.run?.state === "off" ? "nothing was left open" : "nothing to decide right now";
    tick();
  }

  function buildCard(d: Decision): CardEl {
    const card = el("div", "card");
    const top = el("div", "card-head");
    top.append(el("span", "tag", KIND_WORD[d.kind]));
    const task = taskOf(d.taskId);
    if (task) top.append(el("span", "task", task.title), ...chip(task));
    const who = el("span", "when");
    top.append(who);
    card.append(top, el("div", "question", d.question));
    if (d.context) card.append(el("div", "context", d.context));
    const media = files(d.media);
    if (media) card.append(media);
    const opts = el("div", "options");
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
      const notes = el("div", "optnotes");
      for (const o of described) {
        const line = el("div");
        line.append(el("span", "label", o.label), document.createTextNode(` — ${o.description}`));
        notes.append(line);
      }
      card.append(notes);
    }
    const due = el("div", "due");
    card.append(due);
    const form = el("form", "own");
    const own = el("input");
    own.placeholder = ownHint(d);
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

  /** The live words on each card, and whether an answer from here is on its way. */
  function tick(): void {
    if (!view) return;
    const now = Date.now();
    for (const d of view.decisions) {
      const c = cards.get(d.id);
      if (!c) continue;
      c.who.textContent = `${whoWaits(d, taskOf(d.taskId)?.title)} ${minutesWords(now - d.created)}`;
      c.who.title = `since ${clock(d.created)}`;
      const due = view.run ? dueWords(d, view.run.state, now) : null;
      c.due.textContent = due ? `nobody answering: ${due}` : "";
      c.due.hidden = !due;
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
      status("Duck can't be reached: the answer wasn't sent.", true);
      return false;
    }
    sent.set(decisionId, Date.now());
    status("");
    tick();
    setTimeout(tick, SENT_MS + 50);
    return true;
  }

  const postEls = new Map<number, HTMLElement>();
  const atEnd = () => feedScroll.scrollHeight - feedScroll.scrollTop - feedScroll.clientHeight < END_PX;

  function drawFeed(prepended: boolean): void {
    if (!view) return;
    const wasEnd = atEnd();
    const fromBottom = feedScroll.scrollHeight - feedScroll.scrollTop;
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
      feedList.append(e);
    }
    earlier.hidden = !view.older;
    earlier.disabled = view.loadingOlder;
    earlier.textContent = view.loadingOlder ? "loading…" : "↑ earlier";
    feedEmpty.hidden = view.posts.length > 0 || !view.ready;
    if (prepended) feedScroll.scrollTop = feedScroll.scrollHeight - fromBottom;
    else if (wasEnd) feedScroll.scrollTop = feedScroll.scrollHeight;
    noteRead();
  }

  function buildPost(p: Post, quoted: Post | undefined): HTMLElement {
    const box = el("div", `post ${p.author}${p.kind === "decided" ? " decided" : p.kind === "overrule" ? " overrule" : ""}`);
    const top = el("div", "post-head");
    top.append(el("span", "author", AUTHOR[p.author]));
    const tag = POST_TAG[p.kind];
    if (tag) top.append(el("span", `tag${p.kind === "decided" ? " decided" : ""}`, tag));
    const task = taskOf(p.taskId);
    if (task) top.append(el("span", "task", task.title), ...chip(task));
    top.append(el("span", "when", clock(p.at)));
    if (view?.run?.state !== "off") {
      const word = replyWord(p);
      const r = el("button", `reply${word === "overrule" ? " overrule" : ""}`, word);
      r.type = "button";
      r.onclick = () => setReply(p);
      top.append(r);
    }
    box.append(top);
    if (quoted) box.append(el("div", "quote", firstLine(quoted.body)));
    if (p.body) box.append(el("div", "body", p.body));
    const media = files(p.media);
    if (media) box.append(media);
    return box;
  }

  /** The newest post is read once the feed's end is in sight. */
  function noteRead(): void {
    if (!view || !shown || mode !== "room" || !atEnd()) return;
    const last = view.posts[view.posts.length - 1];
    if (last && last.id > seenOf(view.runId)) markSeen(view.runId, last.id);
  }

  function setReply(p: Post | null): void {
    replyTo = p;
    replyBar.hidden = !p;
    if (p) {
      const word = replyWord(p);
      replyText.textContent = `${word === "overrule" ? "overruling" : "replying to"}: ${firstLine(p.body) || POST_TAG[p.kind] || "a post"}`;
      say.placeholder = word === "overrule" ? "say what it should be instead" : "your reply";
      say.focus();
    } else say.placeholder = "message the run";
    for (const [id, e] of postEls) e.classList.toggle("replying", p?.id === id);
  }

  function send(): void {
    if (!view) return;
    const text = say.value.trim();
    if (!text) return;
    if (!post({ type: "auto.say", runId: view.runId, text, replyTo: replyTo?.id ?? null })) {
      status("Duck can't be reached: kept here to send again.", true);
      return;
    }
    say.value = "";
    setReply(null);
    status("");
    feedScroll.scrollTop = feedScroll.scrollHeight;
  }

  // ── which pane ──

  function drawTabs(): void {
    const list = runs();
    tabs.replaceChildren();
    if (mode !== "room" || list.length < 2) return;
    for (const r of list) {
      const b = el("button", `tab${r.id === view?.runId ? " on" : ""}${r.decisions ? " attn" : ""}`, projectName(r.projectId));
      if (r.decisions) b.append(el("span", "count", ` · ${r.decisions}`));
      b.type = "button";
      b.title = r.title;
      b.onclick = () => openRoom(r.id);
      tabs.append(b);
    }
  }

  function reset(runId: string): void {
    view = emptyAuto(runId);
    for (const c of cards.values()) c.el.remove();
    cards.clear();
    for (const e of postEls.values()) e.remove();
    postEls.clear();
    sent.clear();
    setReply(null);
    status("");
  }

  function openPlan(projectId: string): void {
    mode = "plan";
    planFor = projectId;
    view = null;
    pickPane.hidden = true;
    roomPane.hidden = true;
    planPane.root.hidden = false;
    box.classList.add("in-room");
    sub.textContent = `plan the run · ${projectName(projectId)}`;
    tabs.replaceChildren();
    planPane.draw(plans.get(projectId) ?? null);
  }

  function openRoom(runId: string): void {
    mode = "room";
    planFor = null;
    planPane.root.hidden = true;
    planPane.setStarting(false);
    pickPane.hidden = true;
    roomPane.hidden = false;
    box.classList.add("in-room");
    if (view?.runId !== runId) {
      reset(runId);
      if (!post({ type: "auto.open", runId })) connect();
      else post({ type: "auto.machines", runId });
    }
    const r = runs().find((x) => x.id === runId);
    sub.textContent = r ? `the control room · ${projectName(r.projectId)}` : "the control room";
    drawTabs();
    drawRoom();
  }

  function openPick(): void {
    mode = "pick";
    view = null;
    planFor = null;
    planPane.root.hidden = true;
    pickPane.hidden = false;
    roomPane.hidden = true;
    box.classList.remove("in-room");
    sub.textContent = "the control room";
    drawTabs();
    drawPick();
  }

  /** The pane the runs call for: a run's room while one is on, else the picker. */
  function choose(): void {
    const list = runs();
    if (starting) {
      const begun = list.find((r) => r.projectId === starting!.projectId);
      if (begun) {
        starting = null;
        status("");
        openRoom(begun.id);
        return;
      }
    }
    if (mode === "plan" && planFor) {
      // Started (here or on the desktop): its run's room. Discarded: the picker.
      const begun = list.find((r) => r.projectId === planFor);
      if (begun) {
        openRoom(begun.id);
        return;
      }
      const plan = plans.get(planFor) ?? null;
      if (!plan && !starting && Date.now() - lastSent > ERROR_WINDOW_MS) {
        openPick();
        status("The plan was closed.");
        return;
      }
      planPane.draw(plan);
      return;
    }
    if (mode === "room" && view && !list.some((r) => r.id === view!.runId)) {
      // Its run went off: another that's on, else the picker.
      const name = view.run ? projectName(view.run.projectId) : "that project";
      const next = runToShow(list, null);
      if (next) openRoom(next.id);
      else openPick();
      status(`The run on ${name} is off. Its history is in the desktop's control room.`);
      return;
    }
    if (mode === "pick" && list.length && !starting) {
      openRoom(runToShow(list, null)!.id);
      return;
    }
    if (mode === "room") drawTabs();
    else drawPick();
  }

  const room: ControlRoom = {
    get open() {
      return shown;
    },
    show() {
      shown = true;
      root.replaceChildren(box);
      root.hidden = false;
      connect();
      planJump = true;
      const next = runToShow(runs(), view?.runId ?? null);
      if (next) openRoom(next.id);
      else openPick();
      clearInterval(ticker);
      ticker = setInterval(() => {
        tick();
        drawNow();
      }, TICK_MS);
    },
    close() {
      if (!shown) return;
      shown = false;
      offMenu.hidden = true;
      clearInterval(ticker);
      disconnect();
      view = null;
      root.hidden = true;
      hooks.closed();
    },
    update(s) {
      snap = s;
      if (shown) choose();
    },
  };

  root.addEventListener("click", (e) => {
    if (e.target === root) room.close();
  });
  root.hidden = true;
  return room;
}
