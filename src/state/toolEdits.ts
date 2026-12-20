// The files each open session's tool calls edited (efficiency plan G1): the churn
// guard never counts one as noise, since a session made the change on purpose. Heard
// from the hook events (`Edit`, `MultiEdit`, `Write`, `NotebookEdit`), and forgotten
// when the session ends.

import { onHookEvent, type HookEvent } from "../ipc/hooks";

const EDITS = new Set(["Edit", "MultiEdit", "Write", "NotebookEdit"]);

const byInstance = new Map<string, Set<string>>();

/** Take in one hook event of `instanceId`'s. */
export function noteToolEdit(instanceId: string, event: HookEvent): void {
  if (event.hook_event_name === "SessionEnd") {
    byInstance.delete(instanceId);
    return;
  }
  if (event.hook_event_name !== "PreToolUse" || !EDITS.has(event.tool_name ?? "")) return;
  const input = event.tool_input as Record<string, unknown> | undefined;
  const file = input?.file_path ?? input?.notebook_path;
  if (typeof file !== "string" || !file) return;
  // A relative path is the session's own folder's.
  const path = /^([a-z]:[\\/]|[\\/])/i.test(file) || !event.cwd ? file : `${event.cwd.replace(/[\\/]+$/, "")}/${file}`;
  let set = byInstance.get(instanceId);
  if (!set) byInstance.set(instanceId, (set = new Set()));
  set.add(path);
}

/** Every file an open session's tool calls edited. */
export function toolEditedPaths(): string[] {
  return [...new Set([...byInstance.values()].flatMap((s) => [...s]))];
}

let started = false;

/** Listen; once, at startup. */
export function initToolEdits(): void {
  if (started) return;
  started = true;
  void onHookEvent((env) => noteToolEdit(env.instanceId, env.event)).catch(() => {});
}
