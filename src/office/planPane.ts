// Plan the Run in the office (autonomous plan AM8.1): the orchestrator's window
// shows the project's plan as the desktop's screen does (`PlanScreen.tsx`): the
// planner's tasks by lane, each opening for your note to its worker and a thread
// with the planner; the talk, what it read and the brief on the right; start at the
// bottom. The plan is Duck's, so what you do here shows on the desktop and back.
//
// Cards are kept by task id and only their text redrawn, so a note or a question
// being typed survives the plan's changes.

import { LANES, pickedWords, planBrief, type Plan, type PlanLane, type PlanTask } from "../autonomous/plan";
import { el } from "../pwa/dom";
import type { RemoteDuckMessage } from "../remote/protocol";

export interface PlanPane {
  readonly root: HTMLElement;
  /** Draw the plan (null: none open). */
  draw(plan: Plan | null): void;
  /** Start sent, waiting for the run: the controls stay off. */
  setStarting(on: boolean): void;
}

export interface PlanPaneHooks {
  /** Send to Duck; false when it can't be reached. */
  post(m: RemoteDuckMessage): boolean;
  /** Back to the picker, the plan kept. */
  back(): void;
  /** Start pressed: the run on the plan's project. */
  start(projectId: string, stopWhenDone: boolean): void;
  status(text: string, bad?: boolean): void;
}

const LANE_CLASS: Record<PlanLane, string> = { now: "now", after: "after", ask: "ask" };
const STATUS: Record<Plan["state"], string> = { starting: "◐ starting…", thinking: "◐ thinking…", ready: "○ ready", failed: "● stopped" };
const QUICK_TASK = ["split it", "make it smaller", "what could go wrong?"];
const QUICK_TALK = ["more like these", "only small tasks", "what did you leave out?"];

interface Card {
  root: HTMLElement;
  update(t: PlanTask, plan: Plan): void;
}

export function createPlanPane(hooks: PlanPaneHooks): PlanPane {
  let plan: Plan | null = null;
  let open: string | null = null;
  let tab: "talk" | "read" | "brief" = "talk";
  let starting = false;
  const cards = new Map<string, Card>();

  const root = el("div", "plan");
  // The top line.
  const backBtn = el("button", "back", "← projects");
  backBtn.type = "button";
  backBtn.title = "the picker; the plan stays open";
  backBtn.onclick = () => hooks.back();
  const titleEl = el("span", "ptitle");
  const stateEl = el("span", "pstate");
  const replanBtn = el("button", "", "re-plan");
  replanBtn.type = "button";
  replanBtn.title = "look at the open sessions again and redo the list";
  replanBtn.onclick = () => plan && send({ type: "auto.plan.replan", projectId: plan.projectId });
  const discardBtn = el("button", "", "discard");
  discardBtn.type = "button";
  discardBtn.title = "close the plan and its planner session";
  discardBtn.onclick = () => plan && send({ type: "auto.plan.discard", projectId: plan.projectId });
  const top = el("div", "ptop");
  top.append(backBtn, titleEl, stateEl, replanBtn, discardBtn);

  // The list.
  const errorEl = el("div", "perror");
  const leadEl = el("p", "plead");
  const lanesEl = el("div", "lanes");
  const listCol = el("div", "plist");
  listCol.append(errorEl, leadEl, lanesEl);

  // The side.
  const tabsEl = el("div", "ptabs");
  const tabBtns = (
    [
      ["talk", "talk"],
      ["read", "what it read"],
      ["brief", "brief"],
    ] as const
  ).map(([k, label]) => {
    const b = el("button", "", label);
    b.type = "button";
    b.onclick = () => {
      tab = k;
      drawSide();
    };
    tabsEl.append(b);
    return { k, b };
  });
  const talkLog = el("div", "talklog");
  const talkQuick = el("div", "quick");
  for (const q of QUICK_TALK) {
    const b = el("button", "chip", q);
    b.type = "button";
    b.onclick = () => plan && send({ type: "auto.plan.say", projectId: plan.projectId, text: q });
    talkQuick.append(b);
  }
  const talkField = el("textarea");
  talkField.rows = 3;
  talkField.placeholder = "tell the planner what you want, or add a task of your own (↵ sends)";
  talkField.onkeydown = (e) => {
    if (e.key !== "Enter" || e.shiftKey || e.isComposing) return;
    e.preventDefault();
    const text = talkField.value.trim();
    if (!text || !plan) return;
    if (send({ type: "auto.plan.say", projectId: plan.projectId, text })) talkField.value = "";
  };
  const talkPane = el("div", "talk");
  talkPane.append(talkLog, talkQuick, talkField);
  const readPane = el("div", "read");
  const briefPane = el("pre", "pbrief");
  const sideBody = el("div", "pside-body");
  sideBody.append(talkPane, readPane, briefPane);
  const side = el("div", "pside");
  side.append(tabsEl, sideBody);

  const cols = el("div", "pcols");
  cols.append(listCol, side);

  // The bar.
  const countEl = el("span", "pcount");
  const splitEl = el("span", "psplit");
  const stopBox = el("input");
  stopBox.type = "checkbox";
  stopBox.checked = true;
  const stopLabel = el("label", "check");
  stopLabel.append(stopBox, document.createTextNode(" turn off when everything asked is done"));
  const startBtn = el("button", "start", "Start the run ▸");
  startBtn.type = "button";
  startBtn.onclick = () => plan && hooks.start(plan.projectId, stopBox.checked);
  const bar = el("div", "pbar");
  bar.append(countEl, splitEl, el("span", "grow"), stopLabel, startBtn);

  root.append(top, cols, bar);

  function send(m: RemoteDuckMessage): boolean {
    if (hooks.post(m)) return true;
    hooks.status("Duck can't be reached: that wasn't sent.", true);
    return false;
  }

  function card(t: PlanTask): Card {
    const rootEl = el("div", "pcard");
    const check = el("input");
    check.type = "checkbox";
    check.onchange = () => plan && send({ type: "auto.plan.edit", projectId: plan.projectId, taskId: t.id, picked: check.checked });
    const head = el("button", "phead");
    head.type = "button";
    head.onclick = () => {
      open = open === t.id ? null : t.id;
      drawList();
    };
    const caret = el("span", "caret");
    const row = el("div", "prow");
    row.append(check, head, caret);

    const body = el("div", "pbody");
    const bodyText = el("div", "ptext");
    const noteLabel = el("label", "pnote", "note for the worker");
    const note = el("textarea");
    note.rows = 2;
    note.placeholder = "e.g. keep it to one component, no new dependencies";
    let noteWas = "";
    note.onblur = () => {
      if (plan && note.value !== noteWas) send({ type: "auto.plan.edit", projectId: plan.projectId, taskId: t.id, note: note.value });
    };
    noteLabel.append(note);
    const thread = el("div", "pthread");
    const ask = el("input");
    ask.placeholder = "ask the planner about this task, or tell it to change it (↵)";
    const askSend = (text: string) => {
      if (!text.trim() || !plan) return;
      if (send({ type: "auto.plan.ask", projectId: plan.projectId, taskId: t.id, text: text.trim() })) ask.value = "";
    };
    ask.onkeydown = (e) => {
      if (e.key === "Enter" && !e.isComposing) askSend(ask.value);
    };
    const quick = el("div", "quick");
    for (const q of QUICK_TASK) {
      const b = el("button", "chip", q);
      b.type = "button";
      b.onclick = () => askSend(q);
      quick.append(b);
    }
    body.append(bodyText, noteLabel, thread, ask, quick);
    rootEl.append(row, body);

    return {
      root: rootEl,
      update(task, p) {
        const isOpen = open === task.id;
        rootEl.className = `pcard ${LANE_CLASS[task.lane]}${task.picked ? " picked" : ""}${isOpen ? " open" : ""}`;
        check.checked = task.picked;
        check.disabled = starting;
        check.setAttribute("aria-label", `pick ${task.title}`);
        const titleLine = el("span", "ptl");
        titleLine.append(el("span", "pname", task.title), el("span", "tag", task.size));
        if (task.yours) titleLine.append(el("span", "tag yours", "yours"));
        if (task.note.trim()) titleLine.append(el("span", "mark", "✎ note"));
        if (task.thread.length) titleLine.append(el("span", "mark", `↳ ${task.thread.length}`));
        const fit = el("span", "pfit");
        fit.append(
          el("span", "lane", task.lane === "now" ? "clear of open sessions" : task.waitsFor || (task.lane === "after" ? "waits for an open session" : "needs your word")),
        );
        if (task.touches.length) fit.append(el("span", "touch", ` · ${task.touches.join(", ")}`));
        head.replaceChildren(titleLine, ...(task.why ? [el("span", "why", task.why)] : []), fit);
        caret.textContent = isOpen ? "▾" : "▸";
        body.hidden = !isOpen;
        bodyText.textContent = task.body;
        // Someone else's note shows, unless you're typing yours.
        if (document.activeElement !== note) note.value = task.note;
        noteWas = task.note;
        thread.replaceChildren(
          ...task.thread.map((m) => {
            const line = el("div", "msg");
            line.append(el("span", m.who === "you" ? "you" : "planner", m.who), el("span", "words", m.text));
            return line;
          }),
          ...(p.asking === task.id && p.state === "thinking" ? [el("div", "busy", "◐ the planner is answering…")] : []),
        );
      },
    };
  }

  function drawList(): void {
    if (!plan) return;
    const p = plan;
    const busy = p.state === "thinking" || p.state === "starting";
    errorEl.hidden = !p.error;
    errorEl.textContent = p.error ? `${p.error} Say something to the planner to try again, or re-plan.` : "";
    leadEl.textContent = p.tasks.length
      ? "Pick what goes in the run. Open a task to leave a note for its worker or ask the planner about it."
      : busy
        ? "The planner is reading the git log, your open sessions and the last run. Its proposals show here; it takes a few minutes."
        : "No tasks yet. Tell the planner what you want, on the right.";
    for (const id of [...cards.keys()]) if (!p.tasks.some((t) => t.id === id)) cards.delete(id);
    const lanes = LANES.flatMap((lane) => {
      const tasks = p.tasks.filter((t) => t.lane === lane.key);
      if (!tasks.length) return [];
      const all = tasks.every((t) => t.picked);
      const head = el("div", `plane ${LANE_CLASS[lane.key]}`);
      const pickAll = el("button", "link", all ? "pick none" : "pick all");
      pickAll.type = "button";
      pickAll.disabled = starting;
      pickAll.onclick = () => send({ type: "auto.plan.lane", projectId: p.projectId, lane: lane.key, picked: !all });
      head.append(el("span", "glyph", lane.glyph), el("span", "ltitle", lane.title), el("span", "lsub", lane.sub), el("span", "grow"), pickAll);
      const group = el("div", "pgroup");
      group.append(head);
      for (const t of tasks) {
        let c = cards.get(t.id);
        if (!c) {
          c = card(t);
          cards.set(t.id, c);
        }
        c.update(t, p);
        group.append(c.root);
      }
      return [group];
    });
    lanesEl.replaceChildren(...lanes);
  }

  function drawSide(): void {
    if (!plan) return;
    const p = plan;
    for (const { k, b } of tabBtns) b.classList.toggle("on", tab === k);
    talkPane.hidden = tab !== "talk";
    readPane.hidden = tab !== "read";
    briefPane.hidden = tab !== "brief";
    const busy = p.state === "thinking" || p.state === "starting";
    const atEnd = talkLog.scrollTop + talkLog.clientHeight >= talkLog.scrollHeight - 30;
    talkLog.replaceChildren(
      ...(p.talk.length ? [] : [el("p", "plead", "Tell the planner what you want from the run, or what to leave alone.")]),
      ...p.talk.map((m) => {
        const line = el("div", "msg");
        line.append(el("span", m.who === "you" ? "you" : "planner", m.who), el("span", "words", m.text));
        return line;
      }),
      ...(busy && p.asking === null ? [el("div", "busy", "◐ the planner is thinking…")] : []),
    );
    if (atEnd) talkLog.scrollTop = talkLog.scrollHeight;
    for (const b of talkQuick.querySelectorAll("button")) b.disabled = !p.session || starting;
    talkField.disabled = !p.session || starting;
    const c = p.context;
    const section = (title: string, rows: [string, string][]) => {
      const s = el("div", "rsec");
      s.append(el("div", "rtitle", title));
      for (const [main, sub] of rows) {
        const r = el("div", "rrow");
        r.append(el("span", "", main), el("span", "rsub", ` ${sub}`));
        s.append(r);
      }
      if (!rows.length) s.append(el("div", "rsub", "none"));
      return s;
    };
    readPane.replaceChildren(
      section("open sessions", c.sessions.map((s) => [s.title, `${s.phase} · ${s.where}`])),
      section("recent commits", [
        ...c.commits.slice(0, 8).map((x): [string, string] => [x.short, x.subject]),
        ...(c.commits.length > 8 ? [[`+ ${c.commits.length - 8} more`, ""] as [string, string]] : []),
      ]),
      section("also", [
        ["uncommitted in the root", c.dirty.length ? c.dirty.slice(0, 6).join(", ") + (c.dirty.length > 6 ? ` +${c.dirty.length - 6}` : "") : "nothing"],
        ["the last run", c.lastRun ?? "none"],
        ["the code, plans and TODOs", "as the planner chose to read them"],
      ]),
    );
    briefPane.textContent = planBrief(p);
  }

  function drawBar(): void {
    if (!plan) return;
    const picked = plan.tasks.filter((t) => t.picked).length;
    const busy = plan.state === "thinking" || plan.state === "starting";
    countEl.textContent = `${picked} picked`;
    splitEl.textContent = pickedWords(plan);
    startBtn.disabled = starting || busy || picked === 0;
    startBtn.textContent = starting ? "starting…" : "Start the run ▸";
    startBtn.title = busy ? "the planner is still thinking" : picked === 0 ? "pick at least one task" : "start the run with the picked tasks";
    stopBox.disabled = starting;
  }

  return {
    root,
    draw(next) {
      plan = next;
      if (!next) {
        cards.clear();
        open = null;
        return;
      }
      titleEl.textContent = "plan the run";
      stateEl.textContent = `planner · ${STATUS[next.state]}`;
      stateEl.className = `pstate ${next.state}`;
      replanBtn.disabled = starting || !next.session || next.state === "thinking" || next.state === "starting";
      discardBtn.disabled = starting;
      drawList();
      drawSide();
      drawBar();
    },
    setStarting(on) {
      starting = on;
      if (plan) this.draw(plan);
    },
  };
}
