// The machine list's wake rows (efficiency plan W1), drawn the same on the phone's
// dashboard and in the office's sidebar. No link of its own: the caller says what a
// tap does (`wake.ts` on the phone, `office/main.ts` in the office).

import { wakeRows, type WakeMachine, type WakeStep } from "./wakeState";

/** Draw the rows into `list`; hidden when there's none. */
export function drawWakeList(
  list: HTMLElement,
  machines: readonly WakeMachine[],
  steps: ReadonlyMap<string, WakeStep>,
  tap: (id: string) => void,
): void {
  const rows = wakeRows(machines, steps);
  list.hidden = rows.length === 0;
  list.replaceChildren(
    ...rows.map((r) => {
      const li = document.createElement("li");
      li.className = "wake-row";
      li.dataset.state = r.button ? "idle" : r.state === "on" ? "on" : "busy";
      const name = document.createElement("span");
      name.className = "wake-name";
      name.textContent = r.name;
      const state = document.createElement("span");
      state.className = "wake-state";
      state.textContent = r.state;
      li.append(name, state);
      if (r.button) {
        const b = document.createElement("button");
        b.type = "button";
        b.className = "wake-btn";
        b.textContent = r.button;
        b.onclick = () => tap(r.id);
        li.append(b);
      }
      if (r.note) {
        const note = document.createElement("span");
        note.className = "wake-note";
        note.textContent = r.note;
        li.append(note);
      }
      return li;
    }),
  );
}
