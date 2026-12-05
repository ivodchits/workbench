// A run, its tasks, decisions and posts, for the phone's run screen tests (AM6.2).

import type { Decision, Post, Run, Task } from "../ipc/autonomous";

export const run = (o: Partial<Run> = {}): Run =>
  ({ id: "r1", projectId: "p1", brief: "Fix the save bug", stopWhenDone: true, settings: {}, state: "running", resumeTo: null, started: 1, ended: null, endReason: null, spentUsd: 0, threadId: null, pastThreads: [], updated: 1, ...o }) as Run;
export const task = (o: Partial<Task> = {}): Task =>
  ({ id: "t1", runId: "r1", title: "Fix save", body: "", source: "brief", planPath: null, state: "running", ord: 1, slot: null, session: null, model: null, effort: null, branch: null, needs: [], created: 1, started: 1, ended: null, updated: 1, ...o }) as Task;
export const decision = (o: Partial<Decision> = {}): Decision =>
  ({ id: "d1", runId: "r1", taskId: "t1", kind: "worker_question", question: "Keep the old format?", context: "", options: [{ label: "yes" }, { label: "no" }], defaultOption: "yes", media: [], origin: null, state: "open", answer: null, answeredBy: null, created: 1000, due: null, answered: null, updated: 1, ...o }) as Decision;
export const post = (o: Partial<Post> = {}): Post => ({ id: 1, runId: "r1", taskId: null, kind: "message", body: "hello", media: [], replyTo: null, author: "orchestrator", at: 1, ...o });
