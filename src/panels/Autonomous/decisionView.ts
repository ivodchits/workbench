// The decision panel's pure parts (AM4.1): its tabs, its time words, and how a file
// Duck keeps is drawn by the transcript's media viewer.

import { attachData, type StoredFile } from "../../ipc/assistant";
import type { Decision, Task } from "../../ipc/autonomous";
import type { MediaRef } from "../../transcript/media";

/** The tab of the decisions that belong to no task. */
export const RUN_TAB = "run";
export const ALL_TAB = "all";

export function minutesWords(ms: number): string {
  const m = Math.max(0, Math.round(ms / 60_000));
  if (m < 1) return "under a minute";
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60);
  return m % 60 ? `${h} h ${m % 60} min` : `${h} h`;
}

/** The tabs, in the board's order: all, the tasks with open decisions, the run. */
export function decisionTabs(decisions: readonly Decision[], tasks: readonly Task[]): { id: string; label: string; count: number }[] {
  const counts = new Map<string, number>();
  for (const d of decisions) counts.set(d.taskId ?? RUN_TAB, (counts.get(d.taskId ?? RUN_TAB) ?? 0) + 1);
  const ordered = [...tasks].sort((a, b) => a.ord - b.ord);
  const tabs = [...counts.keys()]
    .filter((k) => k !== RUN_TAB)
    .sort((a, b) => ordered.findIndex((t) => t.id === a) - ordered.findIndex((t) => t.id === b))
    .map((id) => ({ id, label: tasks.find((t) => t.id === id)?.title ?? id, count: counts.get(id)! }));
  if (counts.has(RUN_TAB)) tabs.push({ id: RUN_TAB, label: "the run", count: counts.get(RUN_TAB)! });
  return [{ id: ALL_TAB, label: "all", count: decisions.length }, ...tabs];
}

/** A file Duck keeps, as the viewer draws it: a picture from its thumbnail, the
 *  whole of it fetched when opened; anything else a card. */
export function refOfFile(f: StoredFile): MediaRef {
  const image = (f.mime ?? "").startsWith("image/") && Boolean(f.thumb);
  return image
    ? { kind: "image", src: f.thumb!, label: f.name, id: f.id, size: f.size, full: () => attachData(f.id, f.name, "image").then((b) => `data:${f.mime};base64,${b}`) }
    : { kind: "file", src: "", label: f.name, id: f.id, size: f.size };
}
