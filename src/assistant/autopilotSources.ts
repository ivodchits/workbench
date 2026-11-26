// Where an autopilot run's plan can come from, read from a session's transcript in
// one go (`autopilot_sources`), so Duck can start a run from what the session is
// already on without asking the user to explain it:
//
// - plan files: Markdown files the session read, wrote or edited, or the user
//   named, that look like plans (a plan/roadmap/steps/spec/todo name, or under
//   docs/ or documentation/), newest first;
// - the latest plan the session proposed in plan mode (`ExitPlanMode`);
// - its todo list: the latest `TodoWrite`, else the `TaskCreate` / `TaskUpdate`
//   tasks;
// - what the user asked it lately (their last prompts).
//
// Pure over the transcript's items; `readAutopilotSources` pages back through the
// session like `readPlans`.

import type { TranscriptPage } from "../ipc/transcript";
import { createTranscript, type Item } from "../transcript/model";

export interface AutopilotSources {
  planFiles: string[];
  proposedPlan: { title: string; text: string; at: string | null } | null;
  todos: { task: string; status: string }[];
  userAsks: string[];
}

/** At most this many of each. */
const MAX_FILES = 8;
const MAX_ASKS = 6;
const MAX_TODOS = 40;
const PLAN_CHARS = 8_000;
const ASK_CHARS = 600;
const MAX_PAGES = 24;

const PLANNY = /(plan|roadmap|steps|spec|todo|tasks|milestone|phase|backlog)[^\\/]*\.md$/i;
const DOCS = /(^|[\\/])(docs|documentation|plans?)[\\/][^\s]*\.md$/i;
/** A Markdown path in free text. */
const MD_PATH = /(?:[a-zA-Z]:)?[\w.~\\/-]*[\\/]?[\w.-]+\.md\b/g;

/** Whether a Markdown path looks like a plan. */
export function looksLikePlan(path: string): boolean {
  return PLANNY.test(path) || DOCS.test(path);
}

const str = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v : null);

export function autopilotSourcesIn(items: readonly Item[]): AutopilotSources {
  const files: string[] = [];
  const addFile = (p: string) => {
    const path = p.trim();
    if (!looksLikePlan(path)) return;
    // The same file named relatively and in full is one: the full path is kept.
    const key = (p: string) => p.replace(/\\/g, "/").replace(/^\.\//, "").toLowerCase();
    const k = key(path);
    const i = files.findIndex((f) => {
      const g = key(f);
      return g === k || g.endsWith(`/${k}`) || k.endsWith(`/${g}`);
    });
    const kept = i >= 0 && files[i].length > path.length ? files[i] : path;
    if (i >= 0) files.splice(i, 1);
    files.push(kept);
  };
  let proposed: AutopilotSources["proposedPlan"] = null;
  let todoList: AutopilotSources["todos"] | null = null;
  const tasks = new Map<string, { task: string; status: string }>();
  const asks: string[] = [];

  for (const item of items) {
    if (item.kind === "user") {
      if (item.text.trim()) asks.push(item.text.trim().slice(0, ASK_CHARS));
      for (const m of item.text.matchAll(MD_PATH)) addFile(m[0]);
    } else if (item.kind === "tool") {
      const input = item.input;
      const path = str(input.file_path) ?? str(input.path) ?? str(input.notebook_path);
      if (path && /\.md$/i.test(path)) addFile(path);
      if (item.name === "ExitPlanMode") {
        const file = str(input.planFilePath);
        if (file) addFile(file);
        const text = str(input.plan);
        if (text) {
          const first = text.split("\n").find((l) => l.trim()) ?? "";
          const title = first.replace(/^\s*#+\s*/, "").replace(/[`*_]/g, "").trim().slice(0, 80) || "plan";
          proposed = { title, text: text.slice(0, PLAN_CHARS), at: item.timestamp };
        }
      } else if (item.name === "TodoWrite" && Array.isArray(input.todos)) {
        todoList = input.todos
          .map((t: unknown) => {
            const o = (t ?? {}) as Record<string, unknown>;
            const task = str(o.content) ?? str(o.activeForm);
            return task ? { task, status: str(o.status) ?? "pending" } : null;
          })
          .filter((t): t is { task: string; status: string } => t !== null);
      } else if (item.name === "TaskCreate") {
        const task = str(input.subject) ?? str(input.title) ?? str(input.description);
        const id = /#?(\d+)/.exec(item.resultText ?? "")?.[1] ?? String(tasks.size + 1);
        if (task) tasks.set(id, { task, status: "pending" });
      } else if (item.name === "TaskUpdate") {
        const id = str(input.taskId) ?? (typeof input.taskId === "number" ? String(input.taskId) : null);
        const t = id ? tasks.get(id.replace(/^#/, "")) : undefined;
        const status = str(input.status);
        if (t && status) t.status = status;
        if (t && status === "deleted") tasks.delete(id!.replace(/^#/, ""));
      }
    } else if (item.kind === "assistant") {
      for (const m of item.text.matchAll(MD_PATH)) addFile(m[0]);
    }
  }

  const todos = (todoList ?? [...tasks.values()]).slice(0, MAX_TODOS);
  return {
    planFiles: files.reverse().slice(0, MAX_FILES),
    proposedPlan: proposed,
    todos,
    userAsks: asks.slice(-MAX_ASKS),
  };
}

/** The sources in a session's transcript, paging back through the session. */
export async function readAutopilotSources(readBack: (before?: number) => Promise<TranscriptPage>): Promise<AutopilotSources> {
  const transcript = createTranscript();
  let before: number | undefined;
  let session: string | null | undefined;
  for (let n = 0; n < MAX_PAGES; n++) {
    const page = await readBack(before);
    if (session !== undefined && page.sessionId !== session) break;
    session = page.sessionId;
    if (page.lines.length === 0) break;
    transcript.prepend(page.lines);
    if (page.offset <= 0) break;
    before = page.offset;
  }
  return autopilotSourcesIn(transcript.items);
}
