import { describe, expect, it } from "vitest";
import { autopilotAsk } from "./autopilotAsk";

describe("autopilotAsk", () => {
  it("names the session and gives Duck the go-ahead to work the plan out itself", () => {
    const text = autopilotAsk("i-7", "backend");
    expect(text).toContain('"backend" (id i-7)');
    expect(text).toContain("autopilot_sources");
    expect(text).toMatch(/if there's none, work the steps out yourself/);
    expect(text).toMatch(/go-ahead: start it without asking me to confirm/);
    expect(text).toMatch(/Ask me only if there's nothing at all/);
  });
});
