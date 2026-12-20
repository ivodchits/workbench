// Waking a machine from the phone (efficiency plan W1): the machine list under the
// header shows each machine that's off and may be woken, with wake. The machine the
// page is on sends the packet, or has one at home send it (`/api/fleet/wake`); then
// the page asks for the fleet's list every few seconds until the machine is on, or
// its wait is over. The desktop pushes when it's up, for a phone that went away.
//
// One tap from outside the page: the home-screen shortcut (`/?wake=1`) and the
// Android app's tile wake the one machine there is to wake, or show the list.

import { keepFleet, api } from "./net";
import { machines, onFleet } from "./machine";
import { drawWakeList } from "./wakeList";
import { advance, anyWaking, onlyWakeable, WAKE_POLL_MS, type WakeMachine, type WakeStep } from "./wakeState";

let steps = new Map<string, WakeStep>();
let poll: ReturnType<typeof setInterval> | null = null;
let list: HTMLElement | null = null;

function listed(): WakeMachine[] {
  return (machines()?.instances ?? []).map((i) => ({ id: i.id, name: i.name, online: i.online, wakeable: !!i.wakeable, here: i.here }));
}

function draw(): void {
  if (!list) return;
  steps = advance(steps, listed(), Date.now());
  drawWakeList(list, listed(), steps, (id) => void wake(id));
  if (!anyWaking(steps) && poll) {
    clearInterval(poll);
    poll = null;
  }
}

/** Wake machine `id`: say so at once, then follow it in the fleet's list. */
async function wake(id: string): Promise<void> {
  steps.set(id, { kind: "waking", since: Date.now() });
  draw();
  try {
    await api("/api/fleet/wake", { body: { id } });
  } catch (e) {
    steps.set(id, { kind: "failed", why: e instanceof Error ? e.message : "the desktop can't be reached" });
    draw();
    return;
  }
  poll ??= setInterval(() => void keepFleet().then(draw), WAKE_POLL_MS);
}

/** Draw the list under the header, and keep it with the fleet's. */
export function initWake(): void {
  list = document.getElementById("wake");
  draw();
  onFleet(draw);
}

/** Opened to wake (the shortcut, the tile): the one machine there is to wake, else
 *  the list, in view. Asked of a fresh list: the kept one may be from when it was on. */
export async function wakeLaunch(): Promise<void> {
  await keepFleet();
  const id = onlyWakeable(listed());
  if (id) await wake(id);
  else draw();
  list?.scrollIntoView({ block: "nearest" });
}

/** Whether the page was opened to wake (`/?wake=1`), once: taken off the address. */
export function takeWakeLaunch(): boolean {
  const params = new URLSearchParams(location.search);
  if (!params.has("wake")) return false;
  params.delete("wake");
  const rest = params.toString();
  history.replaceState(history.state, "", location.pathname + (rest ? "?" + rest : "") + location.hash);
  return true;
}
