// A task's machine chip (autonomous plan AM6.4), as data: what it says and what its
// menu offers. A user with one machine never sees it; a task elsewhere always
// shows where; only a task that hasn't started has the menu.

import type { MachineRef, MachinesView } from "../../autonomous/away";
import type { Task } from "../../ipc/autonomous";

export interface MachineChoice extends MachineRef {
  home: boolean;
  /** Not connected now: a task put there waits for it (AM6.5). */
  off: boolean;
  /** Where the task is now. */
  current: boolean;
}

export interface MachineChipView {
  /** "@laptop". */
  label: string;
  /** On a machine other than home. */
  away: boolean;
  /** The menu's choices, home first; null when it can't move (started, or a past run). */
  menu: MachineChoice[] | null;
}

/** The chip of `task`, or null when there's nothing to show. */
export function machineChip(task: Pick<Task, "machine" | "state">, view: MachinesView | undefined, readOnly: boolean): MachineChipView | null {
  const choices = view?.choices ?? [];
  const at = task.machine ?? "";
  if (!at && choices.length <= 1) return null;
  const name = at ? (view?.names[at] ?? choices.find((c) => c.id === at)?.name ?? "another machine") : (choices.find((c) => c.home)?.name ?? "home");
  const movable = !readOnly && task.state === "queued" && choices.length > 1;
  return {
    label: `@${name}`,
    away: !!at,
    menu: movable ? choices.map((c) => ({ ...c, off: !!c.off, current: c.id === at })) : null,
  };
}
