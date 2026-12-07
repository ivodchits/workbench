import { describe, expect, it } from "vitest";

import { switchFor } from "./switchView";

describe("the title bar's Switch (AM7.5)", () => {
  it("shows for a project not in autonomous mode, and opens its control room", () => {
    expect(switchFor(false, false)).toEqual({ label: "autonomous", title: "open the project's autonomous control room (Alt+Shift+A)", on: false });
  });

  it("flips between the sessions and the control room in the mode", () => {
    expect(switchFor(true, true)).toMatchObject({ label: "sessions", on: true });
    expect(switchFor(true, false)).toMatchObject({ label: "autonomous", on: false });
  });
});
