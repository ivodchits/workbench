// The sidebar's machine list (efficiency plan W1): every other machine of the fleet
// that's off and may be woken, with wake, as the phone's dashboard has it
// (`pwa/wakeList.ts`). The office server lists the machines in its frame
// (`fleet.machines`); a machine that comes up sends its snapshot, which brings a new
// frame. A tick redraws while one wakes, so "didn't come up" shows after the wait.

import { drawWakeList } from "../pwa/wakeList";
import { advance, anyWaking, WAKE_POLL_MS, type WakeMachine, type WakeStep } from "../pwa/wakeState";
import type { Link } from "./net";

export interface MachineList {
  update(machines: readonly WakeMachine[]): void;
}

export function createMachineList(el: HTMLElement, link: Pick<Link, "request">): MachineList {
  const head = document.createElement("h2");
  head.textContent = "Machines";
  const list = document.createElement("ul");
  list.className = "wake-list";
  el.replaceChildren(head, list);
  let machines: readonly WakeMachine[] = [];
  let steps = new Map<string, WakeStep>();
  let tick: ReturnType<typeof setInterval> | null = null;

  const draw = () => {
    steps = advance(steps, machines, Date.now());
    drawWakeList(list, machines, steps, (id) => void wake(id));
    el.hidden = list.hidden;
    if (anyWaking(steps)) tick ??= setInterval(draw, WAKE_POLL_MS);
    else if (tick) {
      clearInterval(tick);
      tick = null;
    }
  };

  const wake = async (id: string) => {
    steps.set(id, { kind: "waking", since: Date.now() });
    draw();
    const res = await link.request("fleet/wake", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id }),
    });
    if (res?.ok) return;
    const said = res ? ((await res.json().catch(() => ({}))) as { error?: unknown }).error : null;
    steps.set(id, { kind: "failed", why: typeof said === "string" ? said : "Workbench can't be reached" });
    draw();
  };

  return {
    update(next) {
      machines = next;
      draw();
    },
  };
}
