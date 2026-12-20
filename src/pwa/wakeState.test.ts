import { describe, expect, it } from "vitest";
import { advance, anyWaking, onlyWakeable, UP_SHOW_MS, WAKE_WAIT_MS, wakeRows, type WakeMachine, type WakeStep } from "./wakeState";

const m = (id: string, online: boolean, wakeable = true, here = false): WakeMachine => ({ id, name: id, online, wakeable, here });

describe("wake rows", () => {
  it("offers wake for a machine that's off and may be woken, and nothing else", () => {
    const rows = wakeRows([m("here", true, false, true), m("laptop", true), m("desk", false), m("nas", false, false)], new Map());
    expect(rows).toEqual([{ id: "desk", name: "desk", state: "off", button: "wake", note: null }]);
  });

  it("goes waking, then on when its link is up, then leaves the list", () => {
    let steps: Map<string, WakeStep> = new Map([["desk", { kind: "waking", since: 0 }]]);
    expect(wakeRows([m("desk", false)], steps)[0]).toMatchObject({ state: "waking…", button: null });
    expect(anyWaking(steps)).toBe(true);
    steps = advance(steps, [m("desk", false)], 30_000);
    expect(steps.get("desk")?.kind).toBe("waking");
    steps = advance(steps, [m("desk", true)], 40_000);
    expect(wakeRows([m("desk", true)], steps)[0]).toMatchObject({ state: "on", button: null });
    expect(anyWaking(steps)).toBe(false);
    steps = advance(steps, [m("desk", true)], 40_000 + UP_SHOW_MS);
    expect(wakeRows([m("desk", true)], steps)).toEqual([]);
  });

  it("times out after the wait, with try again", () => {
    let steps: Map<string, WakeStep> = new Map([["desk", { kind: "waking", since: 1000 }]]);
    steps = advance(steps, [m("desk", false)], 1000 + WAKE_WAIT_MS - 1);
    expect(steps.get("desk")?.kind).toBe("waking");
    steps = advance(steps, [m("desk", false)], 1000 + WAKE_WAIT_MS);
    expect(wakeRows([m("desk", false)], steps)[0]).toMatchObject({ state: "didn’t come up", button: "try again" });
    // It turns up on its own later: the row goes back to nothing to do.
    steps = advance(steps, [m("desk", true)], 200_000);
    expect(wakeRows([m("desk", true)], steps)).toEqual([]);
  });

  it("says why a wake couldn't be sent", () => {
    const steps = new Map<string, WakeStep>([["desk", { kind: "failed", why: "no machine on its network is on" }]]);
    expect(wakeRows([m("desk", false)], steps)[0]).toMatchObject({ state: "couldn’t wake", button: "try again", note: "no machine on its network is on" });
    expect(advance(steps, [], 0).size).toBe(0);
  });

  it("a one-tap wake picks the only machine there is to wake", () => {
    expect(onlyWakeable([m("here", false, true, true), m("desk", false), m("laptop", true)])).toBe("desk");
    expect(onlyWakeable([m("desk", false), m("nas", false)])).toBeNull();
    expect(onlyWakeable([m("desk", true)])).toBeNull();
  });
});
