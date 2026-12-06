// AM6.4: a task's machine chip. Nothing for a user with one machine, where a task
// is otherwise, and a menu only while it hasn't started.

import { describe, expect, it } from "vitest";

import type { MachinesView } from "../../autonomous/away";
import { machineChip } from "./machineView";

const TWO: MachinesView = {
  choices: [
    { id: "", name: "desktop", home: true },
    { id: "L", name: "laptop", home: false },
  ],
  names: { L: "laptop" },
};

describe("a task's machine chip", () => {
  it("shows nothing to a user with one machine", () => {
    expect(machineChip({ machine: null, state: "queued" }, undefined, false)).toBeNull();
    expect(machineChip({ machine: null, state: "queued" }, { choices: [{ id: "", name: "desktop", home: true }], names: {} }, false)).toBeNull();
  });

  it("says where, with the menu home first while the task hasn't started", () => {
    expect(machineChip({ machine: null, state: "queued" }, TWO, false)).toEqual({
      label: "@desktop",
      away: false,
      menu: [
        { id: "", name: "desktop", home: true, off: false, current: true },
        { id: "L", name: "laptop", home: false, off: false, current: false },
      ],
    });
    expect(machineChip({ machine: "L", state: "running" }, TWO, false)).toEqual({ label: "@laptop", away: true, menu: null });
    expect(machineChip({ machine: "L", state: "queued" }, TWO, true)?.menu).toBeNull();
  });

  it("still shows a task's machine once that machine is gone", () => {
    expect(machineChip({ machine: "L", state: "running" }, { choices: [{ id: "", name: "desktop", home: true }], names: { L: "laptop" } }, false)).toEqual({
      label: "@laptop",
      away: true,
      menu: null,
    });
    expect(machineChip({ machine: "X", state: "landed" }, undefined, false)?.label).toBe("@another machine");
  });
});
