// Plan the Run (autonomous plan AM8.1): the plan's shape, the planner's replies
// read into it, and the brief a run starts from. Pure, so the desktop's screen,
// the office's window and Duck's planner all agree on what a plan says.
//
// A plan is one per project. Its planner is a session in the project (`planner.ts`)
// that proposes tasks; you pick them, leave a note for each one's worker and ask the
// planner about any of them. Start turns the picked tasks into the run's board and
// everything else into its brief.

/** How a task fits beside what's open now. */
export type PlanLane = "now" | "after" | "ask";
export type PlanSize = "S" | "M" | "L";
export type PlanState = "starting" | "thinking" | "ready" | "failed";

export interface PlanMessage {
  who: "you" | "planner";
  text: string;
  at: number;
}

export interface PlanTask {
  id: string;
  title: string;
  /** What the worker does: the task's body on the board. */
  body: string;
  /** Why the planner proposes it. */
  why: string;
  size: PlanSize;
  /** Files or areas it touches. */
  touches: string[];
  lane: PlanLane;
  /** For `after`: the open session it waits for. For `ask`: the question. */
  waitsFor: string;
  /** You asked for it (in the talk), rather than the planner finding it. */
  yours: boolean;
  picked: boolean;
  /** Your note for its worker. */
  note: string;
  /** You and the planner about this task. */
  thread: PlanMessage[];
}

/** What the planner was shown, for the "what it read" tab. */
export interface PlanContext {
  sessions: { title: string; phase: string; where: string }[];
  commits: { short: string; subject: string }[];
  /** Uncommitted paths in the project's root. */
  dirty: string[];
  /** The project's last run, in a line. */
  lastRun: string | null;
}

export interface Plan {
  projectId: string;
  state: PlanState;
  /** Why it failed, or what's going wrong. */
  error: string | null;
  /** The planner's session. */
  session: string | null;
  /** Your first words: the run's goal. */
  goal: string;
  talk: PlanMessage[];
  /** What the user wants from the run, as the planner restates it from the whole
   *  talk: goals, limits and preferences, not their questions. The brief's "what
   *  the user wants" (your words as typed went there, questions and all). */
  wants: string[];
  tasks: PlanTask[];
  context: PlanContext;
  /** The task a follow-up is being answered about, while the planner thinks. */
  asking: string | null;
  updated: number;
}

export const LANES: readonly { key: PlanLane; glyph: string; title: string; sub: string }[] = [
  { key: "now", glyph: "‖", title: "runs alongside you now", sub: "touches nothing an open session is in" },
  { key: "after", glyph: "◐", title: "waits for an open session", sub: "starts once its files are free" },
  { key: "ask", glyph: "●", title: "needs your word", sub: "the planner can't tell" },
];

// ── the planner's replies ──

/** One task as the planner writes it. */
interface RawTask {
  id?: unknown;
  title?: unknown;
  body?: unknown;
  why?: unknown;
  size?: unknown;
  touches?: unknown;
  lane?: unknown;
  waits_for?: unknown;
  yours?: unknown;
}

export interface PlannerReply {
  /** What it says to you (in the talk, or under the task asked about). */
  reply: string;
  /** The whole list as it stands now; null when it didn't change it. */
  tasks: RawTask[] | null;
  /** What the user wants, restated; null when it didn't change it. */
  wants: string[] | null;
}

const str = (v: unknown) => (typeof v === "string" ? v.trim() : "");

/** The last ```json block of a reply, read; null when there's none that parses. */
export function readReply(text: string | null): PlannerReply | null {
  if (!text) return null;
  const blocks = [...text.matchAll(/```(?:json)?\s*\n([\s\S]*?)\n\s*```/g)].map((m) => m[1]);
  for (const b of blocks.reverse()) {
    try {
      const v = JSON.parse(b) as Record<string, unknown>;
      if (!v || typeof v !== "object") continue;
      const tasks = Array.isArray(v.tasks) ? (v.tasks as RawTask[]).filter((t) => t && typeof t === "object") : null;
      const said = str(v.reply) || text.slice(0, text.indexOf("```")).trim();
      if (!tasks && !said) continue;
      const wants = Array.isArray(v.wants) ? v.wants.map(str).filter(Boolean).slice(0, 20) : null;
      return { reply: said, tasks, wants };
    } catch {
      // not this block
    }
  }
  return null;
}

const LANE_KEYS = new Set<PlanLane>(["now", "after", "ask"]);
const SIZES = new Set<PlanSize>(["S", "M", "L"]);

/** The planner's list over the one you've been picking from: your picks, notes and
 *  threads stay with their tasks; a new task is picked when it can run now or you
 *  asked for it; a task the planner left out is gone. */
export function mergeTasks(old: readonly PlanTask[], raw: readonly RawTask[]): PlanTask[] {
  const byId = new Map(old.map((t) => [t.id, t]));
  const seen = new Set<string>();
  const out: PlanTask[] = [];
  raw.forEach((r, i) => {
    const title = str(r.title);
    if (!title) return;
    let id = str(r.id) || `p${i + 1}`;
    while (seen.has(id)) id = `${id}'`;
    seen.add(id);
    const lane = LANE_KEYS.has(str(r.lane) as PlanLane) ? (str(r.lane) as PlanLane) : "now";
    const size = SIZES.has(str(r.size).toUpperCase() as PlanSize) ? (str(r.size).toUpperCase() as PlanSize) : "M";
    const touches = Array.isArray(r.touches) ? r.touches.map(str).filter(Boolean).slice(0, 8) : str(r.touches) ? [str(r.touches)] : [];
    const yours = r.yours === true;
    const was = byId.get(id);
    out.push({
      id,
      title,
      body: str(r.body),
      why: str(r.why),
      size,
      touches,
      lane,
      waitsFor: str(r.waits_for),
      yours: yours || (was?.yours ?? false),
      picked: was ? was.picked : lane === "now" || yours,
      note: was?.note ?? "",
      thread: was?.thread ?? [],
    });
  });
  return out;
}

// ── the run's start ──

/** A picked task as it goes on the board. */
export interface SeedTask {
  title: string;
  body: string;
}

/** The body a picked task carries onto the board: its work, your note and what you
 *  and the planner said about it. */
export function taskBody(t: PlanTask): string {
  const parts = [t.body];
  if (t.touches.length) parts.push(`Touches: ${t.touches.join(", ")}.`);
  if (t.note.trim()) parts.push(`Note from the user: ${t.note.trim()}`);
  if (t.thread.length) parts.push(t.thread.map((m) => `${m.who === "you" ? "User" : "Planner"}: ${m.text}`).join("\n"));
  return parts.filter((p) => p.trim()).join("\n\n");
}

/** The picked tasks that go on the board at once: those that can run now. The
 *  rest wait in the brief for the orchestrator to add when they can. */
export function seedTasks(plan: Plan): SeedTask[] {
  return plan.tasks.filter((t) => t.picked && t.lane === "now").map((t) => ({ title: t.title, body: taskBody(t) }));
}

/** What the user wants, as the planner last restated it; before it has, the
 *  words the plan began with. */
const wantsOf = (plan: Plan): string[] => (plan.wants?.length ? plan.wants : plan.goal.trim() ? [plan.goal.trim()] : []);

/** The brief the run starts from, word for word what the brief tab shows. */
export function planBrief(plan: Plan): string {
  const picked = plan.tasks.filter((t) => t.picked);
  const now = picked.filter((t) => t.lane === "now");
  const after = picked.filter((t) => t.lane === "after");
  const ask = picked.filter((t) => t.lane === "ask");
  const left = plan.tasks.filter((t) => !t.picked);
  const words = wantsOf(plan);
  const out: string[] = ["This run was planned with the user before it started."];
  if (words.length) out.push(`What the user wants:\n${words.map((w) => `- ${w.replace(/\s*\n\s*/g, " ")}`).join("\n")}`);
  const busy = plan.context.sessions.filter((s) => s.phase === "working" || s.phase === "needs_you" || s.phase === "idle");
  if (busy.length) out.push(`Open sessions to stay out of the way of:\n${busy.map((s) => `- "${s.title}"${s.where ? ` (${s.where})` : ""}`).join("\n")}`);
  if (now.length)
    out.push(
      `On the board already, in this order (the user picked them; don't add them again):\n${now.map((t, i) => `${i + 1}. ${t.title}${t.note.trim() ? ` (note: ${t.note.trim()})` : ""}`).join("\n")}`,
    );
  const block = (t: PlanTask) => `- ${t.title}${t.waitsFor ? ` (${t.waitsFor})` : ""}\n${taskBody(t).replace(/^/gm, "  ")}`;
  if (after.length) out.push(`Add these with add_task once what they wait for has landed, not before:\n${after.map(block).join("\n")}`);
  if (ask.length) out.push(`Ask the user first (ask_user), then add the ones they say yes to:\n${ask.map(block).join("\n")}`);
  if (left.length) out.push(`The planner also proposed these; the user didn't pick them, so don't start them unasked:\n${left.map((t) => `- ${t.title}`).join("\n")}`);
  if (!picked.length) out.push("Nothing was picked: ask the user what to do before starting anything.");
  return out.join("\n\n");
}

/** "3 start now · 1 waits · 1 asks you first". */
export function pickedWords(plan: Plan): string {
  const n = (l: PlanLane) => plan.tasks.filter((t) => t.picked && t.lane === l).length;
  return [n("now") && `${n("now")} start now`, n("after") && `${n("after")} wait${n("after") === 1 ? "s" : ""}`, n("ask") && `${n("ask")} ask${n("ask") === 1 ? "s" : ""} you first`]
    .filter(Boolean)
    .join(" · ");
}

// ── the planner's prompts ──

const FORMAT = `End every answer with one fenced \`\`\`json block, nothing after it:
{"reply": "what you say to the user, a few sentences", "wants": ["..."], "tasks": [ ...the whole list... ]}
"wants": what the user wants from this run, restated from everything they've said so far, a few short lines: goals, limits and preferences (e.g. "push branches as you go"). Not their questions or replies to you, and not a copy of the tasks. The whole list each time; null when it doesn't change.
Each task: {"id": "short-stable-id", "title": "...", "body": "what the worker does, concretely; how it's checked", "why": "one line: why now", "size": "S"|"M"|"L", "touches": ["files or areas"], "lane": "now"|"after"|"ask", "waits_for": "for after: the open session or branch it waits for; for ask: the question", "yours": true only for a task the user asked for}
Keep every id you used before for the same task. Send "tasks": null when the list doesn't change.`;

/** The planner's first prompt. */
export function openingPrompt(goal: string, ctx: PlanContext, projectName: string): string {
  const sessions = ctx.sessions.length
    ? ctx.sessions.map((s) => `- "${s.title}" — ${s.phase}${s.where ? `, ${s.where}` : ""}`).join("\n")
    : "- none";
  return [
    `You are planning an autonomous run on ${projectName} with the user. Workers will do the tasks in parallel, each in its own git worktree, while the user goes on working in their open sessions. Your job: find what can actually be done now without colliding with that work, and propose it as tasks.`,
    "Read, don't change: don't edit files, commit, or run anything that writes. Use git log / diff / status, the plan docs, TODOs and the code to judge.",
    `The user's open sessions (what they or others are working on now):\n${sessions}`,
    ctx.dirty.length ? `Uncommitted in the project root: ${ctx.dirty.slice(0, 30).join(", ")}` : "",
    ctx.lastRun ? `The project's last run: ${ctx.lastRun}` : "",
    goal.trim() ? `What the user wants from this run:\n${goal.trim()}` : "The user gave no goal: find the most useful unfinished work.",
    "Lanes: \"now\" touches nothing an open session is in; \"after\" needs files an open session is in (say which in waits_for); \"ask\" needs the user's word first (put the question in waits_for). Prefer tasks a worker can finish and test alone, a few hours at most; 4-8 of them. For each, check what the open sessions touch (their branches' diffs) before choosing the lane.",
    FORMAT,
  ]
    .filter(Boolean)
    .join("\n\n");
}

/** Your words in the talk, as the planner gets them. */
export function talkPrompt(text: string): string {
  return `The user says:\n${text}\n\nIf they ask for a task of their own, add it (yours: true) with the right lane. Then answer.\n\n${FORMAT}`;
}

/** Your follow-up about one task. */
export function taskPrompt(t: PlanTask, text: string): string {
  return `About the task "${t.title}" (id ${t.id}), the user says:\n${text}\n\nAnswer them about that task; change it (or split it, keeping its id for one part) if they ask. ${FORMAT}`;
}

/** Once, when an answer had no block. */
export const FORMAT_NUDGE = `Your answer had no json block. ${FORMAT}`;
