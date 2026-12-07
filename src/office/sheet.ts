// Answer sheets (tutors plan T3.1): a lesson hands the learner a batch of tasks as a form
// instead of twenty chat turns. Claude writes `.workbench/sheet.json` in the tutor's repo:
//
//   { "id": "0005-l1-practice", "title": "Practice: hay",
//     "tasks": [ { "id": "1", "kind": "translate"|"fill"|"choose"|"fix"|"free",
//                  "prompt": "…", "choices": ["…"] } ] }
//
// with no answers in it, and says so. The tutor's window reads the file (`link.tutorFile`)
// when it opens and every few seconds while it's open, and offers the sheet; it shows as a
// form (`choose` as choices, `fix` with its text to edit, the others as a box), keeps what
// you've written as you go (`localStorage`, by tutor and sheet), and **Hand in** sends one
// prompt with every answer, numbered, to the tutor's session going (or a new one). Claude
// marks the whole batch in one reply and deletes the file. Workbench grades nothing.

import { el } from "../pwa/dom";

export const SHEET_PATH = ".workbench/sheet.json";

export type TaskKind = "translate" | "fill" | "choose" | "fix" | "free";

export interface SheetTask {
  id: string;
  kind: TaskKind;
  prompt: string;
  choices: string[];
}

export interface Sheet {
  id: string;
  title: string;
  tasks: SheetTask[];
}

const KINDS: readonly TaskKind[] = ["translate", "fill", "choose", "fix", "free"];
const MAX_TASKS = 60;
const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** The sheet's text checked: the sheet, or why it can't be shown. */
export function readSheet(text: string): { ok: true; sheet: Sheet } | { ok: false; error: string } {
  let v: unknown;
  try {
    v = JSON.parse(text);
  } catch {
    return { ok: false, error: "the sheet isn't JSON" };
  }
  if (!isRecord(v)) return { ok: false, error: "the sheet isn't an object" };
  const id = typeof v.id === "string" || typeof v.id === "number" ? String(v.id).trim() : "";
  if (!id) return { ok: false, error: "the sheet has no id" };
  if (!Array.isArray(v.tasks) || !v.tasks.length) return { ok: false, error: "the sheet has no tasks" };
  if (v.tasks.length > MAX_TASKS) return { ok: false, error: `the sheet has over ${MAX_TASKS} tasks` };
  const tasks: SheetTask[] = [];
  for (const [n, t] of v.tasks.entries()) {
    if (!isRecord(t) || typeof t.prompt !== "string" || !t.prompt.trim()) return { ok: false, error: `task ${n + 1} has no prompt` };
    const kind = KINDS.includes(t.kind as TaskKind) ? (t.kind as TaskKind) : "free";
    const choices = Array.isArray(t.choices) ? t.choices.filter((c): c is string => typeof c === "string" && !!c.trim()) : [];
    if (kind === "choose" && choices.length < 2) return { ok: false, error: `task ${n + 1} is a choice with fewer than two choices` };
    tasks.push({ id: typeof t.id === "string" || typeof t.id === "number" ? String(t.id) : String(n + 1), kind, prompt: t.prompt, choices });
  }
  return { ok: true, sheet: { id, title: typeof v.title === "string" && v.title.trim() ? v.title.trim() : "Answer sheet", tasks } };
}

/** The prompt Hand in sends: every task, numbered, with what was answered. */
export function handInText(sheet: Sheet, answers: Record<string, string>): string {
  const lines = [`I've handed in the answer sheet "${sheet.title}" (${sheet.id}). Mark the whole batch in one reply, then delete ${SHEET_PATH}.`, ""];
  sheet.tasks.forEach((t, n) => {
    const a = (answers[t.id] ?? "").trim();
    const indent = (text: string, pad: string) => text.split(/\r?\n/).join(`\n${pad}`);
    lines.push(`${n + 1}. [${t.kind}] ${indent(t.prompt.trim(), "   ")}`);
    lines.push(a ? `   → ${indent(a, "     ")}` : "   → (no answer)");
  });
  return lines.join("\n");
}

/** How many tasks have an answer. */
export const answered = (sheet: Sheet, answers: Record<string, string>): number => sheet.tasks.filter((t) => (answers[t.id] ?? "").trim()).length;

/** Where a sheet's answers are kept while you write them. */
export const draftKey = (tutor: string, sheet: string): string => `wb-office-sheet:${tutor}:${sheet}`;

function loadDraft(key: string): Record<string, string> {
  try {
    const v = JSON.parse(localStorage.getItem(key) ?? "{}") as unknown;
    return isRecord(v) ? Object.fromEntries(Object.entries(v).filter((e): e is [string, string] => typeof e[1] === "string")) : {};
  } catch {
    return {};
  }
}

function saveDraft(key: string, answers: Record<string, string>): void {
  try {
    localStorage.setItem(key, JSON.stringify(answers));
  } catch {
    // A full or blocked storage only loses the draft.
  }
}

export interface SheetView {
  root: HTMLElement;
  /** Shows `sheet`'s form, with what was written before. */
  show(sheet: Sheet): void;
}

export interface SheetDeps {
  tutor: string;
  /** Sends the hand-in prompt; false when it couldn't go. */
  handIn(sheet: Sheet, text: string): boolean;
}

export function createSheetView(deps: SheetDeps): SheetView {
  const title = el("h3");
  const form = el("form", "tasks");
  const count = el("span", "count");
  const hand = el("button", "hand", "Hand in");
  hand.type = "submit";
  const msg = el("p", "msg");
  const foot = el("div", "foot");
  foot.append(count, hand);
  const root = el("section", "sheet");
  root.append(title, form, msg);

  let sheet: Sheet | null = null;
  let answers: Record<string, string> = {};

  function paintCount(): void {
    if (!sheet) return;
    count.textContent = `${answered(sheet, answers)} of ${sheet.tasks.length} answered`;
  }

  function set(id: string, value: string): void {
    if (!sheet) return;
    answers[id] = value;
    saveDraft(draftKey(deps.tutor, sheet.id), answers);
    paintCount();
  }

  function task(t: SheetTask, n: number): HTMLElement {
    const box = el("fieldset", `task ${t.kind}`);
    const legend = el("legend");
    legend.append(el("b", "", `${n + 1}.`), el("span", "kind", t.kind));
    box.append(legend, el("p", "prompt", t.prompt));
    if (t.kind === "choose") {
      for (const [i, c] of t.choices.entries()) {
        const label = el("label", "choice");
        const radio = el("input");
        radio.type = "radio";
        radio.name = `task-${t.id}`;
        radio.value = c;
        radio.checked = answers[t.id] === c;
        radio.onchange = () => set(t.id, c);
        label.append(radio, el("span", "", `${String.fromCharCode(97 + i)}) ${c}`));
        box.append(label);
      }
      return box;
    }
    const area = el("textarea");
    area.rows = t.kind === "free" || t.kind === "fix" ? 3 : 1;
    area.spellcheck = false;
    // A fix starts from the text to fix.
    area.value = answers[t.id] ?? (t.kind === "fix" ? t.prompt : "");
    area.placeholder = t.kind === "translate" ? "your translation" : t.kind === "fill" ? "the missing part" : "";
    area.oninput = () => set(t.id, area.value);
    box.append(area);
    return box;
  }

  form.onsubmit = (e) => {
    e.preventDefault();
    if (!sheet) return;
    // A fix left as it was given counts as unanswered.
    const final = Object.fromEntries(sheet.tasks.map((t) => [t.id, t.kind === "fix" && (answers[t.id] ?? "").trim() === t.prompt.trim() ? "" : (answers[t.id] ?? "")]));
    const left = sheet.tasks.length - answered(sheet, final);
    if (left && !confirm(`${left} task${left === 1 ? " has" : "s have"} no answer. Hand in anyway?`)) return;
    msg.classList.remove("error");
    if (!deps.handIn(sheet, handInText(sheet, final))) {
      msg.textContent = "Not connected to Workbench; nothing was sent.";
      msg.classList.add("error");
    }
  };

  return {
    root,
    show(next) {
      const same = sheet?.id === next.id && JSON.stringify(sheet) === JSON.stringify(next);
      msg.textContent = "";
      if (same) return;
      sheet = next;
      answers = loadDraft(draftKey(deps.tutor, next.id));
      title.textContent = next.title;
      form.replaceChildren(...next.tasks.map(task), foot);
      paintCount();
    },
  };
}
