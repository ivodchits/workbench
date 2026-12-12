// The run store (autonomous plan, step AM1.1): the webview's side of a run's ledger.
// Every change goes to `duck.db` first (the backend checks the state machine and
// the one-live-run rule) and is then told to the subscribers, which the Duck
// endpoint turns into protocol events for every surface.
//
// What you do to a run is written twice on purpose: as a post (the feed you read)
// and as an inbox event (what the orchestrator takes). The inbox is how nothing
// you say is lost: an event stays until the orchestrator marks it handled, across
// restarts and thread rotations.

import {
  autoBoot,
  autoDecisionAdd,
  autoDecisionClose,
  autoDecisionDue,
  autoDecisionMedia,
  autoDecisionList,
  autoEventAdd,
  autoEventHandled,
  autoEventInbox,
  autoPostAdd,
  autoPostList,
  autoRunAct,
  autoRunCreate,
  autoRunList,
  autoRunSettings,
  autoRunSpend,
  autoRunThread,
  autoTaskList,
  autoTaskPut,
  type Decision,
  type DecisionState,
  type Post,
  type Run,
  type RunAction,
  type RunEvent,
  type Task,
} from "../ipc/autonomous";
import { messageData, overrules } from "./inbox";
import { runSettings, type RunSettings } from "./settings";
import type { SeedTask } from "./plan";
import { traceError, trace } from "./trace";
import { addUsage, type Layer, type LayerUsage } from "./usage";

export interface RunBackend {
  create(projectId: string, brief: string, stopWhenDone: boolean, settings: RunSettings): Promise<Run>;
  list(projectId: string | null): Promise<Run[]>;
  act(runId: string, action: RunAction, reason: string | null): Promise<Run>;
  /** Pause the runs that were live when the app quit; returns them. */
  boot(): Promise<Run[]>;
  setSettings(runId: string, settings: RunSettings): Promise<Run>;
  setThread(runId: string, threadId: string): Promise<Run>;
  addSpend(runId: string, usd: number): Promise<Run>;
  putTask(task: Task): Promise<Task>;
  tasks(runId: string): Promise<Task[]>;
  addDecision(d: Decision): Promise<Decision>;
  closeDecision(id: string, state: Exclude<DecisionState, "open">, answer: string | null, by: string | null): Promise<Decision>;
  setDecisionMedia(id: string, media: unknown[]): Promise<Decision>;
  setDecisionDue(id: string, due: number | null): Promise<Decision>;
  decisions(runId: string, openOnly: boolean): Promise<Decision[]>;
  addPost(p: Post): Promise<Post>;
  posts(runId: string, before: number | null, limit: number): Promise<Post[]>;
  addEvent(runId: string, dir: "in" | "out", kind: string, data: unknown): Promise<RunEvent>;
  inbox(runId: string): Promise<RunEvent[]>;
  handled(runId: string, ids: number[]): Promise<number>;
}

export const ipcRunBackend: RunBackend = {
  create: autoRunCreate,
  list: autoRunList,
  act: autoRunAct,
  boot: autoBoot,
  setSettings: autoRunSettings,
  setThread: autoRunThread,
  addSpend: autoRunSpend,
  putTask: autoTaskPut,
  tasks: autoTaskList,
  addDecision: autoDecisionAdd,
  closeDecision: autoDecisionClose,
  setDecisionMedia: autoDecisionMedia,
  setDecisionDue: autoDecisionDue,
  decisions: autoDecisionList,
  addPost: autoPostAdd,
  posts: autoPostList,
  addEvent: autoEventAdd,
  inbox: autoEventInbox,
  handled: autoEventHandled,
};

/** A change to a run's settings, or one worked out from them as they stand
 *  when it's written. */
export type SettingsPatch = Partial<RunSettings> | ((now: RunSettings) => Partial<RunSettings>);

export type RunChange =
  | { kind: "run"; run: Run }
  | { kind: "task"; task: Task }
  | { kind: "decision"; decision: Decision }
  | { kind: "post"; post: Post }
  /** Something arrived in the orchestrator's inbox (the pump wakes on it). */
  | { kind: "inbox"; event: RunEvent };

/** The run a change is about. */
export function runIdOf(c: RunChange): string {
  switch (c.kind) {
    case "run":
      return c.run.id;
    case "task":
      return c.task.runId;
    case "decision":
      return c.decision.runId;
    case "post":
      return c.post.runId;
    case "inbox":
      return c.event.runId;
  }
}

/** A decision to put to you; the store fills in the rest. */
export type NewDecision = Pick<Decision, "runId" | "kind" | "question"> &
  Partial<Pick<Decision, "id" | "taskId" | "context" | "options" | "defaultOption" | "media" | "origin" | "due">>;

/** A post to add; the store fills in the rest. */
export type NewPost = Pick<Post, "runId" | "kind" | "body" | "author"> & Partial<Pick<Post, "taskId" | "media" | "replyTo">>;

/** A task to add or change. */
export type NewTask = Pick<Task, "runId" | "title" | "source"> &
  Partial<Omit<Task, "runId" | "title" | "source">> & {
    /** Why its state changes, for the run's trace (AM7.7); not stored on the task. */
    why?: string;
  };

export interface SayOptions {
  /** The post you reply to: its text travels with your words to the orchestrator. */
  replyTo?: number | null;
  media?: unknown[];
}

export interface RunStore {
  /** At start: pause the runs that were live at quit, and read every run. */
  load(): Promise<Run[]>;
  /** Runs newest first: a project's, or all. */
  runs(projectId?: string): Run[];
  run(runId: string): Run | undefined;
  /** The project's run that isn't off. */
  live(projectId: string): Run | undefined;
  /** The orchestrator threads of the runs that aren't off: Duck's clean-up of idle
   *  threads leaves them. */
  liveThreads(): Set<string>;
  settings(runId: string): RunSettings;
  /** Start a run with your brief (and what you attached to it). */
  start(projectId: string, brief: string, stopWhenDone: boolean, settings?: Partial<RunSettings>, media?: unknown[], seed?: readonly SeedTask[]): Promise<Run>;
  act(runId: string, action: RunAction, reason?: string): Promise<Run>;
  /** Change the run's settings. The writes go one after another, each merged
   *  into the settings as the last one left them, so none is lost to another;
   *  a function patch is given those settings (a list to add to, a count to raise). */
  setSettings(runId: string, patch: SettingsPatch): Promise<Run>;
  setThread(runId: string, threadId: string): Promise<Run>;
  addSpend(runId: string, usd: number): Promise<Run>;
  /** Count a call (or turn) of the run's thinking on `layer` (AM7.1). The adds
   *  are written one after another, so none is lost to another's. */
  addUsage(runId: string, layer: Layer, add: Partial<LayerUsage>): Promise<void>;
  /** Your message to the run: a post in the feed and an event in the inbox. */
  say(runId: string, text: string, opts?: SayOptions): Promise<Post>;
  /** Put a decision to you (or keep one the orchestrator will settle). */
  ask(d: NewDecision): Promise<Decision>;
  /** Answer an open decision: recorded in the feed and sent to the inbox. Refused
   *  when it was closed already (another surface answered first). */
  /** `media`: files you attached to your answer (AM7.5), shown to the orchestrator. */
  answer(decisionId: string, answer: string, by?: "you" | "orchestrator", media?: unknown[]): Promise<Decision>;
  /** Close a decision without an answer from anyone: its default applied, or it
   *  no longer matters. */
  settle(decisionId: string, how: "defaulted" | "withdrawn", answer?: string | null): Promise<Decision>;
  post(p: NewPost): Promise<Post>;
  /** Replace a decision's media (a worker showed something for it). */
  setDecisionMedia(decisionId: string, media: unknown[]): Promise<Decision>;
  /** Move an open decision's due time (its timer froze while the run was stopped). */
  setDecisionDue(decisionId: string, due: number | null): Promise<Decision>;
  putTask(t: NewTask): Promise<Task>;
  tasks(runId: string): Promise<Task[]>;
  decisions(runId: string, openOnly: boolean): Promise<Decision[]>;
  posts(runId: string, before: number | null, limit: number): Promise<Post[]>;
  /** An event for the orchestrator (a worker finished, a timer ran out). */
  tell(runId: string, kind: string, data: unknown): Promise<RunEvent>;
  /** A record of what the orchestrator did, for replay and debugging. */
  log(runId: string, kind: string, data: unknown): Promise<RunEvent>;
  inbox(runId: string): Promise<RunEvent[]>;
  handled(runId: string, ids: number[]): Promise<number>;
  subscribe(cb: (c: RunChange) => void): () => void;
}

/** The feed's line for a change of state, by the state it moved to. */
/** The feed's line for each state a run moves to (AM7.1 reads them back). */
export const STATE_LINES: Record<string, string> = {
  paused: "Stopped. Nothing new starts, and what you say now shapes what Continue sends.",
  running: "Continued.",
  finishing: "Turning off once the running steps finish.",
  off: "Turned off.",
};

/** How a decided post of a default nobody answered ends: counted apart from what
 *  the run settled itself (AM7.1's numbers). */
export const NOBODY_ANSWERED = "(nobody answered)";

/** The state post of a run found running when the app starts: it was paused by the app closing. */
export const CLOSED_LINE = "Paused: the app was closed while it ran. Continue when you're ready.";

/** `home`: the machine of a run's project (AM6.4; AM6.7: another machine's when
 *  the project is there), recorded on each run it starts. */
export function createRunStore(
  backend: RunBackend,
  now: () => number = Date.now,
  home?: (projectId: string) => { id: string; name: string } | null,
): RunStore {
  const runs = new Map<string, Run>();
  /** The usage adds, in order (AM7.1). */
  let usageChain: Promise<void> = Promise.resolve();
  // Settings are written whole: one write at a time, or two at once would each
  // start from the same settings and the later would undo the earlier (a run's
  // target and slots were lost so, to usage counted in the same seconds).
  let settingsChain: Promise<unknown> = Promise.resolve();
  const listeners = new Set<(c: RunChange) => void>();
  const emit = (c: RunChange) => {
    for (const l of listeners) {
      try {
        l(c);
      } catch (e) {
        traceError(runIdOf(c), "a listener failed", e, { change: c.kind });
      }
    }
  };
  const keep = (r: Run) => {
    runs.set(r.id, r);
    emit({ kind: "run", run: r });
    return r;
  };
  const sorted = () => [...runs.values()].sort((a, b) => b.started - a.started || a.id.localeCompare(b.id));

  const post = async (p: NewPost): Promise<Post> => {
    const saved = await backend.addPost({
      id: 0,
      runId: p.runId,
      taskId: p.taskId ?? null,
      kind: p.kind,
      body: p.body,
      media: p.media ?? [],
      replyTo: p.replyTo ?? null,
      author: p.author,
      at: 0,
    });
    emit({ kind: "post", post: saved });
    return saved;
  };
  const tell = async (runId: string, kind: string, data: unknown): Promise<RunEvent> => {
    const ev = await backend.addEvent(runId, "in", kind, data);
    emit({ kind: "inbox", event: ev });
    return ev;
  };

  const store: RunStore = {
    async load() {
      const paused = await backend.boot();
      runs.clear();
      for (const r of await backend.list(null)) runs.set(r.id, r);
      for (const r of paused) {
        emit({ kind: "run", run: r });
        await post({ runId: r.id, kind: "state", author: "system", body: CLOSED_LINE });
      }
      return paused;
    },
    runs: (projectId) => sorted().filter((r) => projectId === undefined || r.projectId === projectId),
    run: (id) => runs.get(id),
    live: (projectId) => sorted().find((r) => r.projectId === projectId && r.state !== "off"),
    liveThreads: () => new Set(sorted().flatMap((r) => (r.state !== "off" && r.threadId ? [r.threadId] : []))),
    settings: (id) => runSettings(runs.get(id)?.settings),

    async start(projectId, brief, stopWhenDone, settings, media = [], seed = []) {
      const text = brief.trim();
      if (!text) throw new Error("Say what the run should do.");
      const here = home?.(projectId) ?? null;
      const r = keep(await backend.create(projectId, text, stopWhenDone, runSettings({ ...(settings ?? {}), home: here })));
      // A planned run's picked tasks (AM8.1): on the board, in your order, before the
      // brief wakes the orchestrator, so its first turn finds them there.
      const base = now();
      for (const [i, t] of seed.entries()) await store.putTask({ runId: r.id, title: t.title, body: t.body, source: "user", ord: base + i, why: "picked in planning" });
      await post({ runId: r.id, kind: "brief", author: "you", body: text, media });
      await tell(r.id, "brief", { text, stopWhenDone, media, ...(seed.length && { planned: seed.length }) });
      return r;
    },

    async act(runId, action, reason) {
      const before = runs.get(runId);
      const r = keep(await backend.act(runId, action, reason ?? null));
      if (r.state !== before?.state) {
        await post({ runId, kind: "state", author: "system", body: STATE_LINES[r.state] ?? r.state });
        await tell(runId, "control", { action, state: r.state });
      }
      return r;
    },

    setSettings(runId, patch) {
      const next = settingsChain.then(async () => {
        const now = store.settings(runId);
        const merged = runSettings({ ...now, ...(typeof patch === "function" ? patch(now) : patch) });
        return keep(await backend.setSettings(runId, merged));
      });
      settingsChain = next.catch(() => {});
      return next;
    },
    setThread: async (runId, threadId) => keep(await backend.setThread(runId, threadId)),
    addSpend: async (runId, usd) => keep(await backend.addSpend(runId, usd)),

    addUsage(runId, layer, add) {
      const next = usageChain.then(async () => {
        if (!runs.has(runId)) return;
        await store.setSettings(runId, (now) => ({ usage: addUsage(now.usage, layer, add) }));
      });
      usageChain = next.catch(() => {});
      return next;
    },

    async say(runId, text, opts = {}) {
      const body = text.trim();
      const media = opts.media ?? [];
      if (!body && !media.length) throw new Error("There's nothing to send.");
      const r = runs.get(runId);
      if (!r) throw new Error(`There is no run ${runId}.`);
      if (r.state === "off") throw new Error("That run is off.");
      let target: Post | null = null;
      if (opts.replyTo != null) {
        target = (await backend.posts(runId, opts.replyTo + 1, 1))[0] ?? null;
        if (target?.id !== opts.replyTo) throw new Error("The post you replied to isn't in this run.");
      }
      // A reply to a decision the orchestrator made (or a default) overrules it.
      const kind = target && overrules(target) ? "overrule" : "message";
      const p = await post({ runId, taskId: target?.taskId ?? null, kind, author: "you", body, media, replyTo: opts.replyTo ?? null });
      await tell(runId, "message", messageData(p, target));
      return p;
    },

    async ask(d) {
      const saved = await backend.addDecision({
        id: d.id ?? "",
        runId: d.runId,
        taskId: d.taskId ?? null,
        kind: d.kind,
        question: d.question,
        context: d.context ?? "",
        options: d.options ?? [],
        defaultOption: d.defaultOption ?? null,
        media: d.media ?? [],
        origin: d.origin ?? null,
        state: "open",
        answer: null,
        answeredBy: null,
        created: 0,
        due: d.due ?? null,
        answered: null,
        updated: 0,
      });
      emit({ kind: "decision", decision: saved });
      return saved;
    },

    async answer(decisionId, answer, by = "you", media = []) {
      const text = answer.trim();
      if (!text) throw new Error("An answer can't be empty.");
      const d = await backend.closeDecision(decisionId, "answered", text, by);
      emit({ kind: "decision", decision: d });
      const p = await post({
        runId: d.runId,
        taskId: d.taskId,
        kind: by === "you" ? "decision" : "decided",
        author: by,
        body: `${d.question}\n→ ${text}`,
        ...(media.length && { media }),
      });
      await tell(d.runId, "answer", { decisionId, answer: text, by, postId: p.id, ...(media.length && { media }) });
      return d;
    },

    async settle(decisionId, how, answer = null) {
      const d = await backend.closeDecision(decisionId, how, answer, how === "defaulted" ? "timer" : null);
      emit({ kind: "decision", decision: d });
      if (how === "defaulted") {
        await post({ runId: d.runId, taskId: d.taskId, kind: "decided", author: "system", body: `${d.question}\n→ ${answer ?? d.defaultOption ?? "the default"} ${NOBODY_ANSWERED}` });
        await tell(d.runId, "defaulted", { decisionId, answer });
      }
      return d;
    },

    post,

    async putTask(t) {
      const prior = (t.id && (await backend.tasks(t.runId)).find((x) => x.id === t.id)) || null;
      // A field given (null included) replaces the stored one; one left out keeps it.
      const field = <K extends keyof Task>(k: K, fallback: Task[K]): Task[K] =>
        k in t ? (t as Partial<Task>)[k] as Task[K] : prior ? prior[k] : fallback;
      const saved = await backend.putTask({
        id: t.id ?? crypto.randomUUID().replace(/-/g, "").slice(0, 12),
        runId: t.runId,
        title: t.title,
        body: field("body", ""),
        source: t.source,
        planPath: field("planPath", null),
        state: field("state", "queued"),
        ord: field("ord", now()),
        slot: field("slot", null),
        session: field("session", null),
        model: field("model", null),
        effort: field("effort", null),
        branch: field("branch", null),
        needs: field("needs", []),
        machine: field("machine", null)?.trim() || null,
        created: prior?.created ?? 0,
        started: field("started", null),
        ended: field("ended", null),
        updated: 0,
      });
      emit({ kind: "task", task: saved });
      if (prior?.state !== saved.state)
        trace(saved.runId, "task", {
          id: saved.id,
          title: saved.title,
          from: prior?.state ?? null,
          to: saved.state,
          why: t.why,
          slot: saved.slot,
          session: saved.session,
          branch: saved.branch,
          machine: saved.machine,
        });
      return saved;
    },
    async setDecisionMedia(decisionId, media) {
      const d = await backend.setDecisionMedia(decisionId, media);
      emit({ kind: "decision", decision: d });
      return d;
    },
    async setDecisionDue(decisionId, due) {
      const d = await backend.setDecisionDue(decisionId, due);
      emit({ kind: "decision", decision: d });
      return d;
    },
    tasks: (runId) => backend.tasks(runId),
    decisions: (runId, openOnly) => backend.decisions(runId, openOnly),
    posts: (runId, before, limit) => backend.posts(runId, before, limit),
    tell,
    log: (runId, kind, data) => backend.addEvent(runId, "out", kind, data),
    inbox: (runId) => backend.inbox(runId),
    handled: (runId, ids) => backend.handled(runId, ids),
    subscribe(cb) {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
  };
  return store;
}
