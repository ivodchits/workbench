// What you say to a run (autonomous plan AM4.2), made into what the orchestrator
// reads.
//
// - **A reply** carries what it answers: the post's text, what kind of post it was,
//   who wrote it and which task it's about. A reply to a decision the orchestrator
//   made ("decided — reply to overrule"), or to a default nobody answered, is an
//   overrule: its post is marked so (AM7.1 counts them), and the orchestrator is
//   told to carry it to that task's worker.
// - **A plain message** comes with the board's live tasks, so the orchestrator can
//   route it to the one it's about (or ask, when it can't tell) without a look
//   first.
// - **Files** you attach are listed by id, name and type. The orchestrator sees
//   them (`pump.ts` sends the images with the event) and hands them to a worker with
//   `send_to_worker`'s `files`, which copies them into its worktree
//   (`findRunFiles` finds them by id among the run's posts).

import type { StoredFile } from "../ipc/assistant";
import type { Post, Task } from "../ipc/autonomous";

/** A file you attached to the run (a pasted image, a dropped file). */
export type RunFile = Pick<StoredFile, "id" | "name" | "mime" | "size" | "path"> & { thumb?: string };

/** The stored files in a post's or event's media (anything else is skipped). */
export function filesOf(media: unknown): RunFile[] {
  if (!Array.isArray(media)) return [];
  return media.flatMap((m) => {
    const f = m as Partial<StoredFile> | null;
    return f && typeof f.id === "string" && typeof f.name === "string" && typeof f.path === "string"
      ? [{ id: f.id, name: f.name, mime: typeof f.mime === "string" ? f.mime : "", size: typeof f.size === "number" ? f.size : 0, path: f.path, ...(f.thumb && { thumb: f.thumb }) }]
      : [];
  });
}

/** Whether a reply to `target` overrules a decision: one the orchestrator made, or
 *  a default nobody answered. Your own answers aren't overruled, only changed. */
export function overrules(target: Pick<Post, "kind" | "author">): boolean {
  return target.kind === "decided" && target.author !== "you";
}

/** Text of a reply's target, cut to what the orchestrator needs to place it. */
export const QUOTE_MAX = 600;

/** The inbox event of your message: its words, its files and what it answers. */
export function messageData(p: Post, target: Post | null) {
  return {
    postId: p.id,
    text: p.body,
    media: p.media,
    replyTo: p.replyTo,
    quote: target ? (target.body.length > QUOTE_MAX ? `${target.body.slice(0, QUOTE_MAX)}…` : target.body) : null,
    ...(target && { replyKind: target.kind, replyAuthor: target.author, replyTask: target.taskId }),
  };
}

const LIVE: Task["state"][] = ["running", "blocked", "landing", "queued"];

const cut = (s: string, n: number) => (s.length > n ? `${s.slice(0, n)}…` : s);
const str = (v: unknown) => (typeof v === "string" ? v : v == null ? "" : String(v));
/** Text placed inside a tag can't close it. */
const fence = (s: string, tag: string) => s.replace(new RegExp(`</\\s*${tag}`, "gi"), `</${tag}_`);

/** A task as the orchestrator reads it in an event. */
const taskName = (t: Task | undefined, id: unknown) => (t ? `task "${t.title}" (${t.id})` : `task ${str(id)}`);

/** Your message, as the orchestrator reads it (the pump's "message" event). */
export function messageText(d: Record<string, unknown>, tasks: readonly Task[], at: string): string {
  const replyTask = d.replyTask ? tasks.find((t) => t.id === d.replyTask) : undefined;
  const files = filesOf(d.media);
  let about = "";
  if (d.replyTo != null) {
    const whose = d.replyAuthor === "you" ? "their own" : d.replyAuthor === "orchestrator" ? "your" : "Workbench's";
    const what = !d.replyKind
      ? null
      : d.replyKind === "decided"
        ? `${whose} decision`
        : d.replyKind === "decision"
          ? "their answered decision"
          : `${whose} ${str(d.replyKind)}`;
    const on = d.replyTask ? `${what ? " " : ""}on ${taskName(replyTask, d.replyTask)}` : "";
    about = ` in reply to post ${str(d.replyTo)}${what || on ? ` (${what ?? ""}${on})` : ""}, which said: "${cut(str(d.quote), QUOTE_MAX)}"`;
  }
  const lines = [`[${at}] The user wrote (post ${str(d.postId)})${about}:\n<user_message post="${str(d.postId)}">\n${fence(str(d.text), "user_message")}\n</user_message>`];

  const target = { kind: str(d.replyKind), author: str(d.replyAuthor) as Post["author"] };
  if (d.replyTo != null && overrules(target)) {
    lines.push(
      d.replyTask
        ? `This overrules that decision. Carry it out on ${taskName(replyTask, d.replyTask)}: send_to_worker its worker the correction (interrupt_worker first if what it's doing now goes against it), change the board if the task itself changes, and post what you changed as a reply to their message.`
        : "This overrules that decision. Carry it out with the tools it needs, and post what you changed as a reply to their message.",
    );
  } else if (d.replyTo != null && d.replyKind === "decision") {
    lines.push("They're changing their earlier answer: carry out the new one as you did the old.");
  } else if (d.replyTask) {
    lines.push(`It's about ${taskName(replyTask, d.replyTask)}.`);
  } else {
    // A plain message: the board's live tasks, to route it to the one it's about.
    const live = tasks.filter((t) => LIVE.includes(t.state));
    if (live.length)
      lines.push(
        `Live tasks, to route it by (ask_user when it isn't clear which one it's about):\n${live.map((t) => `- "${t.title}" (${t.id}) ${t.state}`).join("\n")}`,
      );
  }

  if (files.length)
    lines.push(
      `Attached (a worker gets them with send_to_worker's files; the images are shown to you with this message):\n${files.map((f) => `- ${f.id} "${f.name}"${f.mime ? ` (${f.mime})` : ""}`).join("\n")}`,
    );
  return lines.join("\n");
}

/** The brief's files, listed for the first turn. */
/** The files attached to your answer to a decision (AM7.5), for the orchestrator. */
export function answerFilesText(media: unknown): string {
  const files = filesOf(media);
  return files.length
    ? `\nAttached to the answer (the worker gets them only through send_to_worker's files; the images are shown to you):\n${files.map((f) => `- ${f.id} "${f.name}"${f.mime ? ` (${f.mime})` : ""}`).join("\n")}`
    : "";
}

export function briefFilesText(media: unknown): string {
  const files = filesOf(media);
  return files.length
    ? `\nAttached to the brief (a worker gets them with send_to_worker's files; the images are shown to you):\n${files.map((f) => `- ${f.id} "${f.name}"${f.mime ? ` (${f.mime})` : ""}`).join("\n")}`
    : "";
}

/** Files to show the orchestrator with an event: your brief's, messages' and
 *  answers' (AM7.5). */
export function eventFiles(kind: string, data: unknown): RunFile[] {
  if (kind !== "brief" && kind !== "message" && kind !== "answer") return [];
  return filesOf((data as Record<string, unknown> | null)?.media);
}

type PostSource = { posts(runId: string, before: number | null, limit: number): Promise<Post[]> };

/** How far back `findRunFiles` looks, in posts. */
const FIND_PAGES = 10;
const FIND_PAGE = 200;

/** The run's files with these ids, from what you attached to its posts; refused
 *  naming the ids it can't find. */
export async function findRunFiles(store: PostSource, runId: string, ids: readonly string[]): Promise<RunFile[]> {
  const want = [...new Set(ids)];
  const found = new Map<string, RunFile>();
  let before: number | null = null;
  for (let page = 0; page < FIND_PAGES && found.size < want.length; page++) {
    const posts = await store.posts(runId, before, FIND_PAGE);
    if (!posts.length) break;
    for (const p of posts) {
      if (p.author !== "you") continue;
      for (const f of filesOf(p.media)) if (want.includes(f.id) && !found.has(f.id)) found.set(f.id, f);
    }
    before = Math.min(...posts.map((p) => p.id));
  }
  const missing = want.filter((id) => !found.has(id));
  if (missing.length) throw new Error(`no file ${missing.join(", ")} among what the user attached to this run (use the ids an event listed)`);
  return want.map((id) => found.get(id)!);
}
