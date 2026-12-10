// The feed (autonomous plan AM4.2): the run's big picture, and where you say
// anything to it.
//
// - **Posts:** who wrote it, what kind it is, the task it's about (click the tag to
//   see only that task's posts), what it replies to, and its media (the
//   transcript's viewer).
// - **Replies:** a post's reply button puts "replying to …" over the composer; the
//   post's text travels with your words to the orchestrator (`autonomous/inbox.ts`).
//   On a decision made without you it reads "overrule", and your reply overrules it.
// - **The composer** sends to the run's inbox, with pasted images and dropped files.
// - **Unread:** what came since you last read the end of the feed is counted in the
//   heading and marked by a "new" divider; reaching the end (with the window in
//   front) reads it.

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";

import "../../theme/autonomous.css";

import { loadOlderPosts, sayToRun, type RunSnapshot } from "../../autonomous/client";
import type { Post, Run, Task } from "../../ipc/autonomous";
import { runSettings } from "../../autonomous/settings";
import { firstUnread, markSeen, POST_TAG, postsAbout, replyWord, seenOf, unread } from "./feedView";
import RunComposer from "./RunComposer";
import RunMedia from "./RunMedia";
import MachineChip from "./MachineChip";

const AUTHOR_LOOK: Record<Post["author"], { label: string; color: string }> = {
  you: { label: "you", color: "var(--wb-accent)" },
  orchestrator: { label: "run", color: "var(--wb-text)" },
  system: { label: "·", color: "var(--wb-textFaint)" },
};

/** Within this many pixels of the bottom counts as at the end. */
const END_PX = 40;

const firstLine = (text: string) => text.split("\n").find((l) => l.trim())?.trim() ?? "";
const clock = (ms: number) => new Date(ms).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });

export default function Feed({
  run,
  snapshot,
  readOnly,
  gone,
  about: aboutProp,
  onAbout,
}: {
  run: Run;
  snapshot: RunSnapshot | undefined;
  readOnly: boolean;
  /** A past run's media no longer on disk (AM6.1). */
  gone?: ReadonlySet<string>;
  /** The task whose posts alone show, when the view holds it (the now strip picks
   *  it too); else the feed keeps its own. */
  about?: string | null;
  onAbout?(taskId: string | null): void;
}) {
  const posts = useMemo(() => snapshot?.posts ?? [], [snapshot]);
  const tasks = useMemo(() => snapshot?.tasks ?? [], [snapshot]);
  const byId = useMemo(() => new Map(posts.map((p) => [p.id, p])), [posts]);
  const [replyTo, setReplyTo] = useState<Post | null>(null);
  const [ownAbout, setOwnAbout] = useState<string | null>(null);
  const about = aboutProp !== undefined ? aboutProp : ownAbout;
  const setAbout = onAbout ?? setOwnAbout;
  const shown = postsAbout(posts, about);
  const aboutTask = about ? tasks.find((t) => t.id === about) : undefined;
  const standing = useMemo(() => new Set(runSettings(run.settings).standing), [run.settings]);

  // What you've read: kept per run; the divider stays where it was when you came.
  const [seen, setSeen] = useState(() => seenOf(run.id));
  const [divider, setDivider] = useState<number | null>(null);
  const cameAt = useRef<number | null>(null);
  useEffect(() => {
    const s = seenOf(run.id);
    setSeen(s);
    cameAt.current = s;
    setDivider(null);
  }, [run.id]);
  useEffect(() => {
    // Once the posts are in, the divider goes before the first you hadn't read.
    if (cameAt.current === null || !posts.length) return;
    setDivider(firstUnread(posts, cameAt.current));
    cameAt.current = null;
  }, [posts]);
  const fresh = unread(posts, seen).length;

  const listRef = useRef<HTMLDivElement>(null);
  const atEnd = useRef(true);
  const [showJump, setShowJump] = useState(false);

  /** At the end, with the window in front: everything is read. */
  const read = useCallback(() => {
    if (readOnly || !atEnd.current || document.visibilityState !== "visible" || !document.hasFocus() || !posts.length) return;
    setSeen(markSeen(run.id, posts[posts.length - 1].id));
  }, [posts, readOnly, run.id]);

  // Follow the newest post while you're at the end of the list.
  useEffect(() => {
    const el = listRef.current;
    if (el && atEnd.current) el.scrollTop = el.scrollHeight;
    read();
  }, [posts.length, read]);
  useEffect(() => {
    const again = () => read();
    window.addEventListener("focus", again);
    document.addEventListener("visibilitychange", again);
    return () => {
      window.removeEventListener("focus", again);
      document.removeEventListener("visibilitychange", again);
    };
  }, [read]);
  useEffect(() => setShowJump(!atEnd.current && fresh > 0), [fresh]);

  const toEnd = () => {
    const el = listRef.current;
    if (!el) return;
    el.scrollTop = el.scrollHeight;
    atEnd.current = true;
    setShowJump(false);
    read();
  };

  const tagged = (t: Task | undefined, id: string | null) =>
    id && (
      <>
        <button
          type="button"
          className="wb-auto-tag wb-auto-tag-task"
          title={about === id ? "every post" : `only the posts about "${t?.title ?? id}"`}
          onClick={() => setAbout(about === id ? null : id)}
        >
          {t?.title ?? "a task"}
        </button>
        {t && <MachineChip runId={run.id} task={t} readOnly={readOnly} />}
      </>
    );

  return (
    <section className="wb-auto-panel" style={{ flex: "1.3 1 0", position: "relative" }}>
      <div className="wb-auto-heading" style={{ display: "flex", alignItems: "baseline", gap: 8 }}>
        <span>
          feed
          {!readOnly && fresh > 0 && <span style={{ color: "var(--wb-accent)" }}> · {fresh} new</span>}
        </span>
        {about && (
          <button type="button" className="wb-auto-chip" onClick={() => setAbout(null)} title="every post" style={{ textTransform: "none", letterSpacing: 0 }}>
            about {aboutTask?.title ?? "a task"} ✕
          </button>
        )}
      </div>
      <div
        ref={listRef}
        onScroll={(e) => {
          const el = e.currentTarget;
          atEnd.current = el.scrollHeight - el.scrollTop - el.clientHeight < END_PX;
          if (atEnd.current) {
            setShowJump(false);
            read();
          }
        }}
        style={{ flex: 1, minHeight: 0, overflow: "auto", padding: "0 12px 12px", display: "flex", flexDirection: "column", gap: 8 }}
      >
        {!snapshot ? (
          <div className="wb-auto-empty">loading…</div>
        ) : (
          <>
            {snapshot.older && (
              <button type="button" className="wb-auto-link" onClick={() => loadOlderPosts(run.id)}>
                older posts
              </button>
            )}
            {shown.length === 0 && <div className="wb-auto-empty">{about ? "nothing about this task yet" : "nothing posted yet"}</div>}
            {shown.map((p) => (
              <div key={p.id} style={{ display: "contents" }}>
                {p.id === divider && !readOnly && (
                  <div className="wb-auto-new">
                    <span>new</span>
                  </div>
                )}
                <PostRow
                  p={p}
                  quoted={p.replyTo != null ? byId.get(p.replyTo) : undefined}
                  task={tagged(
                    tasks.find((t) => t.id === p.taskId),
                    p.taskId,
                  )}
                  onReply={readOnly ? undefined : () => setReplyTo(p)}
                  replying={replyTo?.id === p.id}
                  standing={standing.has(p.id)}
                  gone={gone}
                />
              </div>
            ))}
          </>
        )}
      </div>
      {showJump && (
        <button type="button" className="wb-auto-btn wb-auto-jump" onClick={toEnd}>
          ↓ {fresh} new
        </button>
      )}
      {!readOnly && (
        <RunComposer
          draftKey={`auto-run:${run.id}`}
          placeholder={
            replyTo && replyWord(replyTo) === "overrule"
              ? "say what it should be instead; the run carries it to the worker"
              : run.state === "paused"
                ? "stopped — say what should change; Continue sends it"
                : "tell the run… (paste an image or drop a file to attach it)"
          }
          sendLabel="send"
          filesAlone
          above={replyTo && <ReplyBar p={replyTo} task={tasks.find((t) => t.id === replyTo.taskId)} onCancel={() => setReplyTo(null)} />}
          focusOn={replyTo?.id}
          onSend={(text, files) => {
            sayToRun(run.id, text, replyTo?.id ?? null, files);
            setReplyTo(null);
            setDivider(null);
            atEnd.current = true;
          }}
        />
      )}
    </section>
  );
}

function ReplyBar({ p, task, onCancel }: { p: Post; task: Task | undefined; onCancel(): void }) {
  const overrule = replyWord(p) === "overrule";
  return (
    <div style={{ display: "flex", gap: 8, color: "var(--wb-textDim2)", alignItems: "baseline" }}>
      <span style={{ color: overrule ? "var(--wb-needs)" : "var(--wb-textDim2)", flex: "0 0 auto" }}>{overrule ? "overruling" : "replying to"}</span>
      <span style={{ flex: 1, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }} title={p.body}>
        {task && <span style={{ color: "var(--wb-textFaint)" }}>{task.title} · </span>}
        {firstLine(p.body)}
      </span>
      <button type="button" onClick={onCancel} title="not a reply">
        ✕
      </button>
    </div>
  );
}

function PostRow({
  p,
  quoted,
  task,
  onReply,
  replying,
  standing,
  gone,
}: {
  p: Post;
  quoted?: Post;
  task: ReactNode;
  onReply?: () => void;
  replying: boolean;
  /** Kept by the run as a standing instruction (AM5.1). */
  standing: boolean;
  gone?: ReadonlySet<string>;
}) {
  const look = AUTHOR_LOOK[p.author];
  const tag = POST_TAG[p.kind];
  const word = replyWord(p);
  return (
    <div className={`wb-auto-post wb-auto-post-${p.author}${p.kind === "decided" ? " wb-auto-post-decided" : p.kind === "overrule" ? " wb-auto-post-overrule" : ""}${replying ? " wb-auto-post-replying" : ""}`}>
      <div style={{ display: "flex", gap: 8, alignItems: "baseline", minWidth: 0 }}>
        <span style={{ color: look.color, flex: "0 0 auto" }}>{look.label}</span>
        {tag && <span className={`wb-auto-tag${p.kind === "decided" ? " wb-auto-tag-decided" : ""}`}>{tag}</span>}
        {task}
        {standing && (
          <span className="wb-auto-tag wb-auto-tag-standing" title="the run keeps this for its whole length: every new thread of its orchestrator is briefed with it, word for word">
            kept for the run
          </span>
        )}
        <span style={{ flex: 1 }} />
        <span style={{ color: "var(--wb-textFaint)", flex: "0 0 auto" }}>{clock(p.at)}</span>
        {onReply && (
          <button type="button" className={`wb-auto-link${word === "overrule" ? " wb-auto-link-overrule" : ""}`} onClick={onReply} title={word === "overrule" ? "say what it should be instead" : "reply to this post"}>
            {word}
          </button>
        )}
      </div>
      {quoted && <div className="wb-auto-quote wb-auto-text">{firstLine(quoted.body)}</div>}
      {p.body && <div className="wb-auto-text" style={{ whiteSpace: "pre-wrap", lineHeight: 1.45, color: p.author === "system" ? "var(--wb-textDim2)" : "var(--wb-text)", marginTop: 2 }}>{p.body}</div>}
      <RunMedia media={p.media} gone={gone} />
    </div>
  );
}
