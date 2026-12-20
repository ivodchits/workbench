// Typed access to Duck's backend (step A1): the API key's presence in Windows
// Credential Manager, the loopback proxy the SDK talks to, and the usage ledger /
// monthly budget. The key itself never comes back to the webview: the proxy swaps it
// in for a per-launch token. Each metered call emits `assistant-usage`.

import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";

import type { ReplayCall } from "../assistant/trust/replay";
import type { OneShotContent, SubscriptionAnswer } from "../assistant/router";

export interface ProxyInfo {
  /** `http://127.0.0.1:<port>/anthropic`, the SDK's `baseURL`. */
  baseUrl: string;
  /** The per-launch token, the SDK's `apiKey`. */
  token: string;
}

export interface KeyStatus {
  present: boolean;
  /** The credential name (`duck/anthropic-api-key`, or `duck-dev/…` in a dev build). */
  target: string;
}

export interface Limits {
  hardCapUsd: number;
  /** The soft limit as a fraction of the cap. */
  softRatio: number;
}

export interface Bucket {
  key: string;
  calls: number;
  costUsd: number;
}

export interface Spend {
  todayUsd: number;
  monthUsd: number;
  byModel: Bucket[];
  byPurpose: Bucket[];
  limits: Limits;
  softReached: boolean;
  capReached: boolean;
  /** This month's subscription-brain turns at their API price (step M3): spared,
   *  not spent. */
  savedUsd: number;
  /** `savedUsd` by purpose (S1): what each kind of call ran on the subscription. */
  savedByPurpose: Bucket[];
  /** The YouTube Data API units today's searches used (step H3), of the 10,000
   *  free a day. */
  youtubeUnitsToday: number;
  /** This month's images from the image model (step G6) and their list price:
   *  billed by Google, not in `monthUsd`. */
  imagesMonth: number;
  imageMonthUsd: number;
}

export interface UsageRecord {
  ts: number;
  model: string;
  purpose: string;
  costUsd: number;
  /** Its tokens (`usage.rs`'s `Usage`). */
  usage?: { input?: number; output?: number; cache_write_5m?: number; cache_write_1h?: number; cache_read?: number };
}

export const getProxyInfo = (): Promise<ProxyInfo> =>
  invoke("assistant_proxy_info");
export const getKeyStatus = (): Promise<KeyStatus> =>
  invoke("assistant_key_status");
export const setKey = (key: string): Promise<KeyStatus> =>
  invoke("assistant_key_set", { key });
export const clearKey = (): Promise<KeyStatus> => invoke("assistant_key_clear");
export const getSpend = (): Promise<Spend> => invoke("assistant_spend");
/** One call on the subscription (S1, `oneshot.rs`): `content` to `model` (an API
 *  model id), kept in the subscription ledger under `purpose`. */
export const subscriptionOneShot = (model: string, content: OneShotContent, purpose: string): Promise<SubscriptionAnswer> =>
  invoke("subscription_oneshot", { model, content, purpose });
/** Today's spend (local day) on calls made for `purpose`. */
export const spendToday = (purpose: string): Promise<number> => invoke("assistant_spend_today", { purpose });
export const setBudget = (limits: Limits): Promise<Limits> =>
  invoke("assistant_budget_set", { limits });

// Threads (step A2), stored in duck.db. Messages are append-only: `seq` must be the
// thread's next, or the append is refused.

export interface ThreadRow {
  id: string;
  title: string;
  mode: string;
  created: number;
  updated: number;
  /** Kept from the clean-up of idle threads (step L4). */
  keep?: boolean;
  /** Read up to here (epoch ms), on every surface: replies and notices after it
   *  are unread. Absent from a phone's offline brain's threads. */
  seen?: number;
  /** The newest reply or notice in it (epoch ms; 0: none yet). */
  news?: number;
}

/** `notice` is shown in the thread but never sent to the API. */
export type StoredRole = "user" | "assistant" | "system" | "notice";

export interface StoredMessage {
  threadId: string;
  seq: number;
  ts: number;
  role: StoredRole;
  /** API content blocks (or a notice's payload), as JSON. */
  content: unknown;
  /** Where the message came from: `desktop`, `phone`, `voice`, `duck`, … */
  source: string;
}

export interface PendingRow {
  id: string;
  threadId: string;
  created: number;
  data: unknown;
}

export const threadCreate = (id: string, mode: string): Promise<ThreadRow> =>
  invoke("assistant_thread_create", { id, mode });
export const threadList = (): Promise<ThreadRow[]> =>
  invoke("assistant_thread_list");
export const threadMessages = (threadId: string): Promise<StoredMessage[]> =>
  invoke("assistant_thread_messages", { threadId });
export const threadTitle = (threadId: string, title: string): Promise<void> =>
  invoke("assistant_thread_title", { threadId, title });
/** Keep a thread from the clean-up of idle threads (step L4), or stop keeping it. */
export const threadKeep = (threadId: string, keep: boolean): Promise<void> =>
  invoke("assistant_thread_keep", { threadId, keep });
/** Read a thread up to `at` (epoch ms); true when that moved its mark. */
export const threadSeen = (threadId: string, at: number): Promise<boolean> =>
  invoke("assistant_thread_seen", { threadId, at });
/** Delete a thread with its messages and parked batches (step A4). */
export const threadDelete = (threadId: string): Promise<void> =>
  invoke("assistant_thread_delete", { threadId });
export const messageAppend = (message: StoredMessage): Promise<void> =>
  invoke("assistant_message_append", { message });
export const pendingPut = (
  id: string,
  threadId: string,
  data: unknown,
): Promise<void> => invoke("assistant_pending_put", { id, threadId, data });
export const pendingList = (): Promise<PendingRow[]> =>
  invoke("assistant_pending_list");
export const pendingClear = (id: string): Promise<void> =>
  invoke("assistant_pending_clear", { id });

// Trust (step T1), stored in duck.db: the rules, each project's mode when it isn't
// `live`, the floor entries turned off, the kill switch, and the decision log.

export interface RuleRow {
  id: string;
  effect: "allow" | "ask" | "deny";
  pattern: string;
  /** null: global. */
  projectId: string | null;
  created: number;
}

export interface TrustStateRow {
  paused: boolean;
  rules: RuleRow[];
  modes: { projectId: string; mode: "off" | "shadow" | "live" }[];
  floorOff: string[];
  seeded: boolean;
}

export interface DecisionRow {
  id: number;
  ts: number;
  threadId: string;
  toolUseId: string;
  projectId: string | null;
  /** `assistant:<tool>`. */
  tool: string;
  /** The card's sentence, or the tool name. */
  summary: string;
  input: unknown;
  decision: "allow" | "ask" | "deny";
  layer: string;
  reason: string;
  ruleId: string | null;
  /** Logged only: the card showed anyway. */
  shadow: boolean;
  /** How a Claude Code prompt was answered (T4): the hook's decision or keys into
   *  its menu; null (or absent) when it wasn't answered. */
  answeredBy?: "hook" | "keys" | null;
}

export const trustLoad = (): Promise<TrustStateRow> => invoke("assistant_trust_load");
export const trustSeed = (rules: RuleRow[]): Promise<TrustStateRow> =>
  invoke("assistant_trust_seed", { rules });
export const trustPause = (paused: boolean): Promise<boolean> =>
  invoke("assistant_trust_pause", { paused });
export const ruleAdd = (rule: RuleRow): Promise<void> => invoke("assistant_rule_add", { rule });
export const ruleRemove = (id: string): Promise<void> => invoke("assistant_rule_remove", { id });
export const trustModeSet = (
  projectId: string,
  mode: "off" | "shadow" | null,
): Promise<void> => invoke("assistant_trust_mode_set", { projectId, mode });
export const floorSet = (id: string, enabled: boolean): Promise<string[]> =>
  invoke("assistant_floor_set", { id, enabled });
export const decisionAdd = (decision: DecisionRow): Promise<number> =>
  invoke("assistant_decision_add", { decision });
export const decisions = (before: number | null, limit: number): Promise<DecisionRow[]> =>
  invoke("assistant_decisions", { before, limit });

/** A session's mandate (step T2), as stored JSON; null removes it. */
export const mandateSet = (instanceId: string, mandate: string | null): Promise<void> =>
  invoke("assistant_mandate_set", { instanceId, mandate });
export const mandateGet = (instanceId: string): Promise<string | null> =>
  invoke("assistant_mandate_get", { instanceId });

/** A session's last summary (step W3), as stored JSON; null removes it. */
export const summarySet = (instanceId: string, summary: string | null): Promise<void> =>
  invoke("assistant_summary_set", { instanceId, summary });
export const summaryGet = (instanceId: string): Promise<string | null> =>
  invoke("assistant_summary_get", { instanceId });

/** The past `days`' Claude Code tool calls, for the trust replay (step T2). */
export const replayCalls = (days: number, max: number): Promise<ReplayCall[]> =>
  invoke("assistant_replay_calls", { days, max });

// ── worker sessions (step D1) ──

/** Make Duck's workspace (`dir`, else the default) and return its path. */
export const workspacePrepare = (dir: string | null): Promise<string> =>
  invoke("assistant_workspace_prepare", { dir });
/** A new task folder (`tasks/<date>-<slug>`) with its brief; returns the folder. */
export const taskFolder = (workspace: string, date: string, title: string, brief: string): Promise<string> =>
  invoke("assistant_task_folder", { workspace, date, title, brief });

export interface TaskResultFiles {
  json: string | null;
  /** When `result.json` was last written, epoch ms. */
  jsonModified: number | null;
  md: string | null;
}
export const taskResult = (workspace: string, folder: string): Promise<TaskResultFiles> =>
  invoke("assistant_task_result", { workspace, folder });
/** Write a task's `result.md` and `result.json` (the API worker's, step D2). */
export const taskWriteResult = (workspace: string, folder: string, md: string, json: string): Promise<void> =>
  invoke("assistant_task_write_result", { workspace, folder, md, json });

// ── attachments (step G1) ──

/** A stored attachment (`attachments.rs`): content-addressed, kept under its name. */
export interface StoredFile {
  id: string;
  name: string;
  mime: string;
  size: number;
  /** Where it's kept, for a worker's brief and the drag out. */
  path: string;
  /** An image's thumbnail, a `data:image/jpeg` URL. */
  thumb?: string;
}

/** How the engine sends an attachment: an image block, a PDF `document`, its
 *  text, or only a reference (name, size, path). */
export interface PreparedFile {
  as: "image" | "document" | "text" | "ref";
  mediaType?: string;
  /** About how many input tokens reading it costs. */
  tokens: number;
  text?: string;
  /** Why a file of a kind Duck reads is only referenced (too big, not UTF-8). */
  why?: string;
}

/** Store files by path: a drop, the picker. */
export const attachPaths = (paths: string[]): Promise<{ stored: StoredFile[]; failed: string[] }> =>
  invoke("assistant_attach_paths", { paths });
/** Store bytes (base64): a paste, the phone. */
export const attachBytes = (name: string, data: string): Promise<StoredFile> =>
  invoke("assistant_attach_bytes", { name, data });
export const attachPrepare = (id: string, name: string): Promise<PreparedFile> =>
  invoke("assistant_attach_prepare", { id, name });
/** An image's (downscaled) or a PDF's bytes as sent, base64. */
export const attachData = (id: string, name: string, kind: "image" | "document"): Promise<string> =>
  invoke("assistant_attach_data", { id, name, kind });
/** Which of the stored files (id, name) are still on disk: the ids (AM6.1). */
export const attachPresent = (files: [string, string][]): Promise<string[]> => invoke("assistant_attach_present", { files });
/** Copy attachments into a task folder's `inputs/`; the names written. */
export const attachInputs = (workspace: string, folder: string, files: [string, string][]): Promise<string[]> =>
  invoke("assistant_attach_inputs", { workspace, folder, files });
/** Copy attachments into a session's working directory, in its git-ignored
 *  `.duck-attachments/`; the full paths written. */
export const attachToSession = (dir: string, files: [string, string][]): Promise<string[]> =>
  invoke("assistant_attach_to_session", { dir, files });
/** What removing a session's worktree would lose (`dispose_worktree`). */
export interface WorktreeCheck {
  branch: string;
  /** The project's main branch it's checked against. */
  base: string;
  /** Commits on the branch the main branch doesn't have. */
  unmerged: number;
  /** The newest of them (at most 10), `<short sha> <subject>`. */
  commits: string[];
  /** Uncommitted and untracked files in the worktree. */
  dirty: string[];
}
export const worktreeCheck = (repoRoot: string, worktreePath: string, branch: string): Promise<WorktreeCheck> =>
  invoke("assistant_worktree_check", { repoRoot, worktreePath, branch });
/** Remove the worktree and delete its branch; git checks again first, and refuses
 *  (naming what would be lost) unless nothing would be or `force`. */
export const worktreeDispose = (repoRoot: string, worktreePath: string, branch: string, force: boolean): Promise<WorktreeCheck> =>
  invoke("assistant_worktree_dispose", { repoRoot, worktreePath, branch, force });
/** A task's `outputs/`, stored as attachments. */
export const attachOutputs = (workspace: string, folder: string): Promise<StoredFile[]> =>
  invoke("assistant_attach_outputs", { workspace, folder });
/** Remove attachments nothing has referred to for a week; how many went. */
export const attachPrune = (): Promise<number> => invoke("assistant_attach_prune");

/** Add a line to a session's autopilot decisions log; a new file starts with
 *  `header`. */
export const decisionsLogAppend = (instanceId: string, header: string, text: string): Promise<void> =>
  invoke("assistant_decisions_log_append", { instanceId, header, text });
/** A session's decisions log as Markdown; null when nothing was logged for it. */
export const decisionsLogRead = (instanceId: string): Promise<string | null> =>
  invoke("assistant_decisions_log_read", { instanceId });
/** Remove the decisions logs unchanged for a week; how many went. */
export const decisionsLogPrune = (): Promise<number> => invoke("assistant_decisions_log_prune");
/** Drag a stored file out of the window. */
export const attachDrag = (id: string, name: string): Promise<void> => invoke("assistant_attach_drag", { id, name });
/** Save a copy of a stored file at `dest` (a full path from the save dialog). */
export const attachSave = (id: string, name: string, dest: string): Promise<void> => invoke("assistant_attach_save", { id, name, dest });

// ── core memory (step W4) ──

/** `memory/core.md` in the workspace (`dir`, else the default): its path, and its
 *  text (null: no file yet). */
export const coreRead = (dir: string | null): Promise<[string, string | null]> =>
  invoke("assistant_core_read", { workspace: dir });
/** Write the core memory, only over the text it was read as (`expected`); a write
 *  over a newer edit fails with "stale: …". The change is committed to the
 *  workspace's repo (step L1) with `message`. */
export const coreWrite = (dir: string | null, text: string, expected: string | null, message?: string): Promise<void> =>
  invoke("assistant_core_write", { workspace: dir, text, expected, message: message ?? null });

/** How a worker launches: its task folder, effort, and kind (`browser` keeps your
 *  MCP servers, `code` works in a project in its own mode). */
export interface WorkerSpec {
  workspace: string;
  folder: string;
  effort: string;
  kind: string;
}
export const workerRegister = (instanceId: string, spec: WorkerSpec): Promise<void> =>
  invoke("assistant_worker_register", { instanceId, spec });
export const taskPut = (id: string, data: string): Promise<void> => invoke("assistant_task_put", { id, data });
export const taskList = (limit: number): Promise<string[]> => invoke("assistant_task_list", { limit });

// Images (step G6): the Gemini API, its key in Credential Manager only.
/** What an image request made: the images, stored as attachments, and their price. */
export interface GeneratedImages {
  images: StoredFile[];
  model: string;
  usd: number;
  /** What the model said with them (a refusal, say). */
  text: string;
}
export const imageKey = (): Promise<boolean> => invoke("assistant_image_key");
export const imageGenerate = (r: {
  prompt: string;
  refs: [string, string][];
  aspect?: string;
  size?: string;
  model?: string;
  name: string;
}): Promise<GeneratedImages> =>
  invoke("assistant_image_generate", { prompt: r.prompt, refs: r.refs, aspect: r.aspect ?? null, size: r.size ?? null, model: r.model ?? null, name: r.name });

// Drawings (step G3).
/** Version `n` of a drawing as its worker wrote it (`drawings/<id>/v<n>.<ext>` in
 *  the task folder); null when it isn't there. */
export interface DrawingSource {
  ext: "mmd" | "svg" | "json";
  text: string;
  path: string;
}
export const drawingSource = (workspace: string, folder: string, id: string, n: number): Promise<DrawingSource | null> =>
  invoke("assistant_drawing_source", { workspace, folder, id, n });
/** Write a version for a worker that couldn't (the API worker); its path. */
export const drawingWrite = (workspace: string, folder: string, id: string, n: number, ext: string, text: string): Promise<string> =>
  invoke("assistant_drawing_write", { workspace, folder, id, n, ext, text });
export const drawingPut = (id: string, data: string): Promise<void> => invoke("assistant_drawing_put", { id, data });
export const drawingList = (limit: number): Promise<string[]> => invoke("assistant_drawing_list", { limit });
/** The waiting queue (fleet plan F3.2): work for a machine that's off, as JSON. */
export const waitingPut = (id: string, data: string): Promise<void> => invoke("assistant_waiting_put", { id, data });
export const waitingList = (): Promise<string[]> => invoke("assistant_waiting_list");
export const waitingDelete = (id: string): Promise<boolean> => invoke("assistant_waiting_delete", { id });

// Plan autopilot records (step P1), one per session.
/** A turn's timing (step D3): the engine's JSON, by when the turn started. */
export const timingAdd = (at: number, data: string): Promise<void> => invoke("assistant_timing_add", { at, data });
/** The turns' timings since `since` (epoch ms), oldest first. */
export const timingsSince = (since: number): Promise<string[]> => invoke("assistant_timings", { since });

export const autopilotPut = (instanceId: string, data: string): Promise<void> =>
  invoke("assistant_autopilot_put", { instanceId, data });
export const autopilotList = (): Promise<string[]> => invoke("assistant_autopilot_list");
export const autopilotDelete = (instanceId: string): Promise<void> =>
  invoke("assistant_autopilot_delete", { instanceId });

/** The kill switch flipped (from the tray, or any surface). */
export function onTrustPaused(cb: (paused: boolean) => void): Promise<UnlistenFn> {
  return listen<boolean>("assistant-trust-paused", (event) => cb(event.payload));
}

export function onUsage(cb: (r: UsageRecord) => void): Promise<UnlistenFn> {
  return listen<UsageRecord>("assistant-usage", (event) => cb(event.payload));
}

/** A one-token streamed Haiku call through the proxy: checks the key, the token,
 *  CORS and the ledger end to end. Resolves to the error message on failure. */
export async function testCall(): Promise<
  { ok: true } | { ok: false; error: string }
> {
  try {
    const { baseUrl, token } = await getProxyInfo();
    const res = await fetch(`${baseUrl}/v1/messages`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "anthropic-version": "2023-06-01",
        "x-api-key": token,
        "x-wb-purpose": "test",
      },
      body: JSON.stringify({
        model: "claude-haiku-5-5",
        max_tokens: 1,
        stream: true,
        thinking: { type: "disabled" },
        messages: [{ role: "user", content: "ping" }],
      }),
    });
    if (!res.ok) {
      const body = (await res.json().catch(() => null)) as {
        error?: { message?: string };
      } | null;
      return { ok: false, error: body?.error?.message ?? `HTTP ${res.status}` };
    }
    // Drain the stream: the ledger row is written when it ends.
    await res.text();
    return { ok: true };
  } catch (e) {
    return { ok: false, error: String(e) };
  }
}

/** One JSON-RPC request to an external MCP server (step X1), made by the backend:
 *  its `result`, or a rejection with the error's text. `tokenEnv` names the
 *  environment variable that holds the server's bearer token, if it needs one. */
export const mcpRequest = (
  url: string,
  tokenEnv: string | null,
  method: string,
  params: Record<string, unknown>,
  timeoutMs?: number,
): Promise<unknown> =>
  invoke("assistant_mcp_request", { url, tokenEnv, method, params, timeoutMs });

/** The morning routine's Google access: whether it's connected and whether the
 *  OAuth client's secret is stored (`secretTarget` names the credential for
 *  `cmdkey`). Tokens never come back to the webview. */
export interface GoogleStatus {
  connected: boolean;
  secretStored: boolean;
  secretTarget: string;
}

export interface SheetCell {
  address: string;
  /** As the sheet shows it. */
  value: string;
  /** The formula, when the cell holds one. */
  formula?: string;
}

export interface SheetCells {
  name: string;
  modified?: string;
  cells: SheetCell[];
}

/** The cells, and where the local copy of the sheet went. */
export interface SheetExport extends SheetCells {
  csv: string;
  xlsx: string;
  sidecar: string;
}

export const googleStatus = (): Promise<GoogleStatus> => invoke("assistant_google_status");

/** Sign in to Google in the browser; resolves once the consent comes back. */
export const googleConnect = (clientId: string): Promise<GoogleStatus> =>
  invoke("assistant_google_connect", { clientId });

export const googleDisconnect = (): Promise<GoogleStatus> => invoke("assistant_google_disconnect");

export const sheetCells = (clientId: string, sheetId: string, tab: string, addresses: string[]): Promise<SheetCells> =>
  invoke("assistant_sheet_cells", { clientId, sheetId, tab, addresses });

export const sheetExport = (
  clientId: string,
  workspace: string,
  date: string,
  sheetId: string,
  tab: string,
  addresses: string[],
): Promise<SheetExport> => invoke("assistant_sheet_export", { clientId, workspace, date, sheetId, tab, addresses });

/** A copy of the invoice sheet Duck made (phase 3), with its configured cells. */
export interface SheetDraft {
  id: string;
  name: string;
  url: string;
  month: string;
  /** `copy` (Drive's copy) or `upload` (the xlsx export, converted). */
  how: string;
  created: number;
  cells: SheetCell[];
}

export interface CellValue {
  address: string;
  value: string;
}

/** Copy the sheet into the drafts folder and set `updates` in the copy; `expect` is
 *  the original's cells as the card showed them. */
export const sheetDraft = (
  clientId: string,
  sheetId: string,
  tab: string,
  folder: string,
  title: string,
  month: string,
  expect: CellValue[],
  updates: CellValue[],
): Promise<SheetDraft> =>
  invoke("assistant_sheet_draft", { clientId, sheetId, tab, folder, title, month, expect, updates });

/** A draft Duck made, as recorded (phase 3). */
export interface DraftRef {
  id: string;
  name: string;
  url: string;
  /** The sheet it's a copy of. */
  source: string;
  month: string;
  how: string;
  created: number;
}

/** The drafts Duck made for `month` ("YYYY-MM") that are still in Drive. */
export const sheetDrafts = (clientId: string, month: string): Promise<DraftRef[]> =>
  invoke("assistant_sheet_drafts", { clientId, month });

export interface SheetFound {
  id: string;
  name: string;
  modified?: string;
}

/** Google Sheets whose name contains `query`, latest changed first (at most 10). */
export const sheetSearch = (clientId: string, query: string): Promise<SheetFound[]> =>
  invoke("assistant_sheet_search", { clientId, query });

/** One tab of a sheet: its non-empty cells with their formulas. */
export interface SheetRead {
  name: string;
  modified?: string;
  tabs: string[];
  tab: string;
  cells: SheetCell[];
  /** The tab goes on past what was read. */
  cut: boolean;
}

/** A tab of the sheet (the first one when `tab` is empty). */
export const sheetRead = (clientId: string, sheetId: string, tab: string): Promise<SheetRead> =>
  invoke("assistant_sheet_read", { clientId, sheetId, tab });

/** A Google Drive file of any kind (Duck's Drive tools). */
export interface DriveFile {
  id: string;
  name: string;
  mimeType: string;
  /** A short name for the kind (`xlsx`, `google_sheet`, `folder`, …), else the MIME type. */
  kind: string;
  size?: number;
  modified?: string;
  created?: string;
  /** The folders it's in, by id. */
  parents: string[];
  /** The folders' names (one file's metadata only). */
  folders?: string[];
  link: string;
  trashed: boolean;
  ownedByMe: boolean;
}

/** What a Drive search looks for; every part optional. */
export interface DriveQuery {
  name?: string;
  /** A folder's id, or `root` (My Drive). */
  folder?: string;
  kind?: string;
  /** `YYYY-MM-DD` or an RFC 3339 time. */
  modifiedAfter?: string;
  modifiedBefore?: string;
  limit?: number;
}

export interface DriveRenamed {
  file: DriveFile;
  was: string;
}

export interface DriveMoved {
  file: DriveFile;
  /** The folders it was in. */
  from: string[];
}

export interface DriveDownloaded {
  file: DriveFile;
  path: string;
  bytes: number;
  exportedAs?: string;
}

/** Files matching `query`, the latest changed first. */
export const driveSearch = (clientId: string, query: DriveQuery): Promise<DriveFile[]> =>
  invoke("assistant_drive_search", { clientId, query });

/** One file's metadata, with its folders' names. */
export const driveFile = (clientId: string, fileId: string): Promise<DriveFile> =>
  invoke("assistant_drive_file", { clientId, fileId });

/** Copy a file as `name` into `folder` (the original's folder when null); the original is only read. */
export const driveCopy = (clientId: string, fileId: string, name: string, folder: string | null): Promise<DriveFile> =>
  invoke("assistant_drive_copy", { clientId, fileId, name, folder });

export const driveRename = (clientId: string, fileId: string, name: string): Promise<DriveRenamed> =>
  invoke("assistant_drive_rename", { clientId, fileId, name });

export const driveMove = (clientId: string, fileId: string, folder: string): Promise<DriveMoved> =>
  invoke("assistant_drive_move", { clientId, fileId, folder });

export const driveCreateFolder = (clientId: string, name: string, parent: string | null): Promise<DriveFile> =>
  invoke("assistant_drive_create_folder", { clientId, name, parent });

/** Put a file in Drive's trash (restorable there for 30 days). */
export const driveTrash = (clientId: string, fileId: string): Promise<DriveFile> =>
  invoke("assistant_drive_trash", { clientId, fileId });

/** Save a file into `<workspace>/data/drive/` (a Google file exported as docx/xlsx/pptx). */
export const driveDownload = (clientId: string, workspace: string, fileId: string): Promise<DriveDownloaded> =>
  invoke("assistant_drive_download", { clientId, workspace, fileId });

/** Upload a local file (5 MB at most) into `folder` (My Drive when null). */
export const driveUpload = (
  clientId: string,
  path: string,
  name: string | null,
  folder: string | null,
): Promise<DriveFile> => invoke("assistant_drive_upload", { clientId, path, name, folder });

/** Write a session's generated autopilot plan (`<app data>/duck-plans/<id>.md`,
 *  replacing the last one); its absolute path. */
export const autopilotPlanWrite = (instanceId: string, text: string): Promise<string> =>
  invoke("assistant_autopilot_plan_write", { instanceId, text });
/** Remove the generated plans unchanged for a week, but those of `keep` (sessions
 *  whose run isn't stopped); how many went. */
export const autopilotPlanPrune = (keep: string[]): Promise<number> => invoke("assistant_autopilot_plan_prune", { keep });
