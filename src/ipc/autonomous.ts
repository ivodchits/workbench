// Typed access to autonomous mode's ledger in `duck.db` and its run folders
// (`src-tauri/src/assistant/autonomous/`, plan step AM1.1). The run's state machine
// is checked there: these calls fail with its reason when an action isn't allowed.

import { invoke } from "@tauri-apps/api/core";

export type RunState = "running" | "paused" | "finishing" | "off";
/** Stop; Continue; Finish = Turn Off letting the running steps finish; Off = now. */
export type RunAction = "stop" | "continue" | "finish" | "off";
export type TaskState = "queued" | "running" | "blocked" | "landing" | "landed" | "dropped" | "failed";
export type TaskSource = "brief" | "plan" | "user" | "proposal" | "improvement";
export type DecisionKind = "worker_question" | "ask" | "next_task" | "overrule_followup" | "permission" | "landing" | "machine";
export type DecisionState = "open" | "answered" | "defaulted" | "withdrawn";
export type Author = "you" | "orchestrator" | "system";

export interface Run {
  id: string;
  projectId: string;
  brief: string;
  stopWhenDone: boolean;
  /** The run's settings (`src/autonomous/settings.ts`). */
  settings: unknown;
  state: RunState;
  /** What a paused run continues as. */
  resumeTo: "running" | "finishing" | null;
  started: number;
  ended: number | null;
  endReason: string | null;
  spentUsd: number;
  threadId: string | null;
  pastThreads: string[];
  updated: number;
}

export interface Task {
  id: string;
  runId: string;
  title: string;
  body: string;
  source: TaskSource;
  planPath: string | null;
  state: TaskState;
  /** The board's order. */
  ord: number;
  slot: string | null;
  /** The worker session's instance id. */
  session: string | null;
  model: string | null;
  effort: string | null;
  /** The branch its worker works on in the slot (`agent/<run>-<task>`). */
  branch: string | null;
  /** The exclusive resources it needs (names from the run's settings). */
  needs: string[];
  /** The machine it runs on, by fleet id; null for the run's home (AM6.4). */
  machine: string | null;
  created: number;
  started: number | null;
  ended: number | null;
  updated: number;
}

export interface DecisionOption {
  label: string;
  description?: string;
}

export interface Decision {
  id: string;
  runId: string;
  taskId: string | null;
  kind: DecisionKind;
  question: string;
  context: string;
  options: DecisionOption[];
  /** The label of the option taken when nobody answers (or already started). */
  defaultOption: string | null;
  media: unknown[];
  /** Where the answer goes back to: the engine's own record. */
  origin: unknown;
  state: DecisionState;
  answer: string | null;
  answeredBy: string | null;
  created: number;
  /** When the default applies by itself (epoch ms); null: it waits for you. */
  due: number | null;
  answered: number | null;
  updated: number;
}

export interface Post {
  id: number;
  runId: string;
  taskId: string | null;
  /** `brief`, `message`, `news`, `decided`, `decision`, `state`, `step`, … */
  kind: string;
  body: string;
  media: unknown[];
  replyTo: number | null;
  author: Author;
  at: number;
}

export interface RunEvent {
  id: number;
  runId: string;
  /** `in`: the orchestrator's inbox; `out`: what it did. */
  dir: "in" | "out";
  kind: string;
  data: unknown;
  at: number;
  handled: number | null;
}

export const autoRunCreate = (projectId: string, brief: string, stopWhenDone: boolean, settings: unknown): Promise<Run> =>
  invoke("assistant_auto_run_create", { projectId, brief, stopWhenDone, settings });
export const autoRunGet = (runId: string): Promise<Run | null> => invoke("assistant_auto_run_get", { runId });
export const autoRunList = (projectId: string | null): Promise<Run[]> => invoke("assistant_auto_run_list", { projectId });
export const autoRunAct = (runId: string, action: RunAction, reason: string | null): Promise<Run> =>
  invoke("assistant_auto_run_act", { runId, action, reason });
export const autoBoot = (): Promise<Run[]> => invoke("assistant_auto_boot");
export const autoRunSettings = (runId: string, settings: unknown): Promise<Run> =>
  invoke("assistant_auto_run_settings", { runId, settings });
export const autoRunThread = (runId: string, threadId: string): Promise<Run> =>
  invoke("assistant_auto_run_thread", { runId, threadId });
export const autoRunSpend = (runId: string, usd: number): Promise<Run> => invoke("assistant_auto_run_spend", { runId, usd });
export const autoTaskPut = (task: Task): Promise<Task> => invoke("assistant_auto_task_put", { task });
export const autoTaskList = (runId: string): Promise<Task[]> => invoke("assistant_auto_task_list", { runId });
export const autoDecisionAdd = (decision: Decision): Promise<Decision> => invoke("assistant_auto_decision_add", { decision });
export const autoDecisionClose = (
  decisionId: string,
  state: Exclude<DecisionState, "open">,
  answer: string | null,
  by: string | null,
): Promise<Decision> => invoke("assistant_auto_decision_close", { decisionId, state, answer, by });
export const autoDecisionMedia = (decisionId: string, media: unknown[]): Promise<Decision> =>
  invoke("assistant_auto_decision_media", { decisionId, media });
/** Move an open decision's due time (epoch ms; null: it waits for you). */
export const autoDecisionDue = (decisionId: string, due: number | null): Promise<Decision> =>
  invoke("assistant_auto_decision_due", { decisionId, due });
export const autoDecisionList = (runId: string, openOnly: boolean): Promise<Decision[]> =>
  invoke("assistant_auto_decision_list", { runId, openOnly });
export const autoPostAdd = (post: Post): Promise<Post> => invoke("assistant_auto_post_add", { post });
export const autoPostList = (runId: string, before: number | null, limit: number): Promise<Post[]> =>
  invoke("assistant_auto_post_list", { runId, before, limit });
export const autoEventAdd = (runId: string, dir: "in" | "out", kind: string, data: unknown): Promise<RunEvent> =>
  invoke("assistant_auto_event_add", { runId, dir, kind, data });
export const autoEventInbox = (runId: string): Promise<RunEvent[]> => invoke("assistant_auto_event_inbox", { runId });
export const autoEventList = (runId: string, after: number, limit: number): Promise<RunEvent[]> =>
  invoke("assistant_auto_event_list", { runId, after, limit });
export const autoEventHandled = (runId: string, ids: number[]): Promise<number> =>
  invoke("assistant_auto_event_handled", { runId, ids });
export const autoFolder = (runId: string): Promise<string> => invoke("assistant_auto_folder", { runId });
export const autoFileWrite = (runId: string, name: string, text: string): Promise<string> =>
  invoke("assistant_auto_file_write", { runId, name, text });
export const autoFileAppend = (runId: string, name: string, text: string): Promise<string> =>
  invoke("assistant_auto_file_append", { runId, name, text });
/** The names of the run folder's files (AM6.1). */
export const autoFileList = (runId: string): Promise<string[]> => invoke("assistant_auto_file_list", { runId });
export const autoFileRead = (runId: string, name: string): Promise<string | null> =>
  invoke("assistant_auto_file_read", { runId, name });
