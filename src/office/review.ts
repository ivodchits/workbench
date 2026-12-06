// Card review (tutors plan T1.5): a tutor's due cards, without a lesson, for any tutor whose
// manifest declares `due` and `grade`. A sitting takes the oldest due cards up to a chosen size
// (10 / 20 / all). Each card shows its front; you type an answer or just think it; Show puts
// the back beside what you typed, compared leniently (`lenient.ts`: a close one is marked, never
// graded for you); Again / Good / Easy (keys 1 / 2 / 3) runs `grade`. A card graded Again comes
// back once at the end of the sitting, to see again, not to grade again. Stop at any card; the
// end says how many were done and when the next is due.
//
// Both commands go through the office's tutor endpoint (T1.3), `POST tutor/run`
// `{ tutor, command, args }`, answered with the command's JSON. The sitting itself is kept
// apart from the page (`createSitting`), and the endpoint is injected (`RunCommand`), so both
// can be tested and faked.

import { el } from "../pwa/dom";
import { compare } from "./lenient";
import type { Link } from "./net";

export type Grade = "again" | "good" | "easy";

export interface Card {
  id: string;
  front: string;
  back: string;
  tags: string[];
}

/** A card's new schedule, from `grade`. */
export interface Scheduled {
  id: string;
  due: string;
  interval: number;
}

export type Answer<T> = { ok: true; value: T } | { ok: false; error: string };

/** Runs one of a tutor's declared commands: its JSON, or why not. */
export type RunCommand = (tutor: string, command: string, args: Record<string, string>) => Promise<Answer<unknown>>;

export interface ReviewClient {
  /** The cards due now, oldest first. */
  due(): Promise<Answer<Card[]>>;
  grade(id: string, grade: Grade): Promise<Answer<Scheduled>>;
}

/** Why a failed request failed, from its body (`{ error }`, `{ message }` or text). */
async function failure(res: Response): Promise<string> {
  const text = (await res.text().catch(() => "")).trim();
  try {
    const body = JSON.parse(text) as { error?: unknown; message?: unknown };
    const why = body.error ?? body.message;
    if (typeof why === "string" && why) return why;
  } catch {
    // Not JSON: the text says it.
  }
  return text.slice(0, 300) || `Workbench answered ${res.status}`;
}

/** The tutor endpoint over the office's link. */
export function runOn(link: Pick<Link, "request">): RunCommand {
  return async (tutor, command, args) => {
    const res = await link.request("tutor/run", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ tutor, command, args }),
    });
    if (!res) return { ok: false, error: "Workbench can't be reached" };
    if (!res.ok) return { ok: false, error: await failure(res) };
    try {
      return { ok: true, value: (await res.json()) as unknown };
    } catch {
      return { ok: false, error: "the answer wasn't JSON" };
    }
  };
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

function toCard(v: unknown): Card | null {
  if (!isRecord(v) || typeof v.front !== "string" || typeof v.back !== "string") return null;
  if (typeof v.id !== "string" && typeof v.id !== "number") return null;
  const tags = Array.isArray(v.tags) ? v.tags.filter((t): t is string => typeof t === "string") : [];
  return { id: String(v.id), front: v.front, back: v.back, tags };
}

/** A tutor's `due` and `grade`, their output checked against the plan's shapes. */
export function reviewClient(tutor: string, run: RunCommand): ReviewClient {
  return {
    async due() {
      const a = await run(tutor, "due", {});
      if (!a.ok) return a;
      const cards = isRecord(a.value) && Array.isArray(a.value.cards) ? a.value.cards.map(toCard) : null;
      if (!cards || cards.some((c) => !c)) return { ok: false, error: "`due` didn't list cards" };
      return { ok: true, value: cards as Card[] };
    },
    async grade(id, grade) {
      const a = await run(tutor, "grade", { id, grade });
      if (!a.ok) return a;
      const v = a.value;
      if (!isRecord(v) || typeof v.due !== "string") return { ok: false, error: "`grade` didn't give the card's next date" };
      return { ok: true, value: { id: String(v.id ?? id), due: v.due, interval: typeof v.interval === "number" ? v.interval : 0 } };
    },
  };
}

// ── The sitting ──────────────────────────────────────────────────────────────

/** Sitting sizes on offer; null is all of them. */
export const SIZES: readonly (number | null)[] = [10, 20, null];

export interface Turn {
  card: Card;
  /** An Again card back at the end: shown, not graded. */
  repeat: boolean;
}

export interface Summary {
  /** Cards graded. */
  reviewed: number;
  /** Of those, graded Again. */
  again: number;
  /** The soonest new due date among them. */
  nextDue: string | null;
  /** Due cards this sitting didn't grade. */
  stillDue: number;
}

export interface Sitting {
  /** The card up now, or null when the sitting is through. */
  readonly turn: Turn | null;
  /** The turn's place in the sitting, from 1, and the sitting's length so far. */
  readonly at: number;
  readonly of: number;
  /** Grade the card up (a repeat isn't graded: it just moves on). The card stays up on failure. */
  grade(grade: Grade): Promise<Answer<null>>;
  summary(): Summary;
}

/** A sitting over the oldest `size` of `due` (all with null). */
export function createSitting(due: Card[], size: number | null, grade: ReviewClient["grade"]): Sitting {
  const turns: Turn[] = due.slice(0, size ?? due.length).map((card) => ({ card, repeat: false }));
  const done: Scheduled[] = [];
  let pos = 0;
  let again = 0;
  let busy = false;
  return {
    get turn() {
      return turns[pos] ?? null;
    },
    get at() {
      return Math.min(pos + 1, turns.length);
    },
    get of() {
      return turns.length;
    },
    async grade(g) {
      const turn = turns[pos];
      if (!turn) return { ok: false, error: "the sitting is over" };
      if (busy) return { ok: false, error: "still grading the card" };
      if (turn.repeat) {
        pos++;
        return { ok: true, value: null };
      }
      busy = true;
      const a = await grade(turn.card.id, g).finally(() => (busy = false));
      if (!a.ok) return a;
      done.push(a.value);
      if (g === "again") {
        again++;
        turns.push({ card: turn.card, repeat: true });
      }
      pos++;
      return { ok: true, value: null };
    },
    summary() {
      const dates = done.map((s) => s.due).sort();
      return { reviewed: done.length, again, nextDue: dates[0] ?? null, stillDue: due.length - done.length };
    },
  };
}

/** A due date for people: today, tomorrow, in 5 days (Fri 11 Dec); anything else as given. */
export function whenText(due: string, now = new Date()): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(due);
  if (!m) return due;
  const day = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  const from = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const days = Math.round((day.getTime() - from.getTime()) / 86_400_000);
  if (days <= 0) return "today";
  if (days === 1) return "tomorrow";
  const date = day.toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short" });
  return `in ${days} days (${date})`;
}

const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;

// ── The page ─────────────────────────────────────────────────────────────────

export interface Review {
  /** Fetch the due cards and offer a sitting. */
  start(): void;
  /** Leave it (the window's ←); a grade on its way still lands. */
  stop(): void;
}

const GRADES: { grade: Grade; label: string; key: string }[] = [
  { grade: "again", label: "Again", key: "1" },
  { grade: "good", label: "Good", key: "2" },
  { grade: "easy", label: "Easy", key: "3" },
];

/** The review screen in `root`; `leave` goes back to where it was opened from. */
export function createReview(root: HTMLElement, client: ReviewClient, leave: () => void): Review {
  root.classList.add("review");
  let active = false;
  /** Bumped by each start and stop, so a late answer from before is dropped. */
  let run = 0;
  let sitting: Sitting | null = null;
  let revealed = false;
  let grading = false;
  let input: HTMLInputElement | null = null;
  let msg: HTMLElement | null = null;

  const button = (text: string, onclick: () => void, className = "") => {
    const b = el("button", className, text);
    b.type = "button";
    b.onclick = onclick;
    return b;
  };

  function note(text: string, className = "muted"): HTMLElement {
    return el("p", className, text);
  }

  async function load(): Promise<void> {
    const mine = ++run;
    sitting = null;
    root.replaceChildren(note("Fetching the cards due…"));
    const a = await client.due();
    if (mine !== run) return;
    if (!a.ok) return void root.replaceChildren(note(`Couldn't get the cards: ${a.error}.`, "error"), button("try again", () => void load()));
    if (!a.value.length) return void root.replaceChildren(note("No cards due. ¡Muy bien!"), button("← back", leave));
    pick(a.value);
  }

  function pick(due: Card[]): void {
    const sizes = SIZES.filter((s) => s === null || s < due.length);
    const row = el("div", "sizes");
    row.append(...sizes.map((s, i) => button(s === null ? `All ${due.length}` : String(s), () => begin(due, s), i === 0 ? "main" : "")));
    root.replaceChildren(el("h3", "", `${plural(due.length, "card")} due`), note("How many this sitting?"), row);
    row.querySelector("button")?.focus();
  }

  function begin(due: Card[], size: number | null): void {
    sitting = createSitting(due, size, client.grade);
    paintCard();
  }

  function paintCard(): void {
    const turn = sitting?.turn;
    if (!sitting || !turn) return paintEnd();
    revealed = false;
    const head = el("p", "progress");
    head.append(el("span", "", `${sitting.at} / ${sitting.of}`));
    if (turn.card.tags.length) head.append(el("span", "tags", turn.card.tags.join(" · ")));
    input = el("input", "answer");
    input.placeholder = "your answer, or just think it";
    input.autocomplete = "off";
    input.spellcheck = false;
    input.setAttribute("autocapitalize", "off");
    msg = el("p", "msg");
    const show = button("Show", reveal, "main");
    show.title = "Enter";
    const actions = el("div", "actions");
    actions.append(show);
    const card = el("div", "card");
    card.append(el("p", "front", turn.card.front));
    if (turn.repeat) card.append(el("p", "again-note", "once more: graded already"));
    root.replaceChildren(head, card, input, actions, msg, stopRow());
    input.focus();
  }

  function stopRow(): HTMLElement {
    const row = el("div", "stop");
    row.append(button("Stop here", paintEnd));
    return row;
  }

  function reveal(): void {
    const turn = sitting?.turn;
    if (!turn || revealed || !input) return;
    revealed = true;
    const typed = input.value.trim();
    input.readOnly = true;
    const back = el("div", "back");
    back.append(el("p", "expected", turn.card.back));
    if (typed) {
      const match = compare(typed, turn.card.back);
      const mark = match === "exact" ? "✓" : match === "close" ? "close: check it" : "";
      const yours = el("p", `typed is-${match}`);
      yours.append(el("span", "", typed));
      if (mark) yours.append(el("span", "mark", mark));
      back.append(yours);
    }
    const actions = el("div", "actions");
    if (turn.repeat) actions.append(button("Next", () => void grade("good"), "main"));
    else
      for (const g of GRADES) {
        const b = button(`${g.label} (${g.key})`, () => void grade(g.grade), g.grade === "good" ? "main" : g.grade);
        b.dataset.grade = g.grade;
        actions.append(b);
      }
    root.querySelector(".actions")?.replaceWith(actions);
    root.querySelector(".card")?.after(back);
    (actions.querySelector(".main") as HTMLButtonElement | null)?.focus();
  }

  async function grade(g: Grade): Promise<void> {
    if (!sitting || !revealed || grading) return;
    const mine = run;
    grading = true;
    for (const b of root.querySelectorAll<HTMLButtonElement>(".actions button")) b.disabled = true;
    const a = await sitting.grade(g);
    grading = false;
    if (mine !== run) return;
    if (!a.ok) {
      for (const b of root.querySelectorAll<HTMLButtonElement>(".actions button")) b.disabled = false;
      if (msg) {
        msg.textContent = `Not graded: ${a.error}.`;
        msg.classList.add("error");
      }
      return;
    }
    paintCard();
  }

  function paintEnd(): void {
    if (!sitting) return leave();
    const s = sitting.summary();
    const lines: HTMLElement[] = [el("h3", "", s.reviewed ? `${plural(s.reviewed, "card")} reviewed` : "No cards reviewed")];
    if (s.again) lines.push(note(`${s.again} to see again soon.`));
    if (s.nextDue) lines.push(note(`Next due: ${whenText(s.nextDue)}.`));
    if (s.stillDue) lines.push(note(`${plural(s.stillDue, "card")} still waiting.`));
    const actions = el("div", "actions");
    if (s.stillDue) actions.append(button("Review more", () => void load(), "main"));
    actions.append(button("← back", leave, s.stillDue ? "" : "main"));
    sitting = null;
    root.replaceChildren(...lines, actions);
    actions.querySelector("button")?.focus();
  }

  document.addEventListener("keydown", (e) => {
    if (!active || !sitting?.turn || e.ctrlKey || e.metaKey || e.altKey) return;
    if (!revealed) {
      if (e.key === "Enter" && e.target === input) {
        e.preventDefault();
        reveal();
      }
      return;
    }
    const g = sitting.turn.repeat ? (["1", "2", "3", "Enter", " "].includes(e.key) ? "good" : null) : (GRADES.find((x) => x.key === e.key)?.grade ?? null);
    if (!g) return;
    e.preventDefault();
    void grade(g);
  });

  return {
    start() {
      active = true;
      void load();
    },
    stop() {
      active = false;
      run++;
      sitting = null;
      root.replaceChildren();
    },
  };
}
