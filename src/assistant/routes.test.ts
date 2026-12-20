import { describe, expect, it } from "vitest";
import { PURPOSE as DAYLOG } from "./daylog";
import { API_WORKER_PURPOSE } from "./apiWorker";
import { THREAD_PURPOSE } from "./client";
import { COMPACT_PURPOSE } from "./engine";
import { PRIMITIVES } from "./prompt";
import { INBOX_SUMMARY_PURPOSE } from "./summarize";
import { AUTONOMOUS_PURPOSE } from "../autonomous/pump";
import { PURPOSES, cleanRoutes, entryOf, pickRoute } from "./routes";

describe("the list of purposes", () => {
  // The office's are checked in `state/officePurposes.test.ts`.
  it("has every purpose that reaches the API, once", () => {
    const sent = [
      THREAD_PURPOSE,
      COMPACT_PURPOSE,
      AUTONOMOUS_PURPOSE,
      API_WORKER_PURPOSE,
      DAYLOG,
      INBOX_SUMMARY_PURPOSE,
      ...Object.keys(PRIMITIVES),
      "autopilot-review",
      "autopilot-question",
      "autopilot-stall",
      "judge",
      "judge2",
      "delegate-question",
      "plan-review",
      "test",
    ];
    for (const p of sent) expect(entryOf(p), p).not.toBeNull();
    const all = PURPOSES.flatMap((e) => e.purposes);
    expect(new Set(all).size).toBe(all.length);
  });

  it("names why what stays on the API stays there", () => {
    for (const e of PURPOSES) if (e.route.kind === "api") expect(e.route.why.length).toBeGreaterThan(10);
    expect(entryOf("api-worker")?.route.kind).toBe("api");
  });

  it("keeps only settings of entries that have one", () => {
    expect(cleanRoutes({ summaries: "subscription", autopilot: "api", thread: "subscription", office: "maybe", nope: "api" })).toEqual({
      summaries: "subscription",
      autopilot: "api",
    });
    expect(cleanRoutes(null)).toEqual({});
  });
});

describe("pickRoute", () => {
  const full = { why: "the 5-hour limit is at 92%", until: 1 };
  it("pins the API or the subscription", () => {
    expect(pickRoute({ setting: "api", monthCapped: true, full, haiku: false }).backend).toBe("api");
    expect(pickRoute({ setting: "subscription", monthCapped: false, full: null, haiku: false })).toMatchObject({ backend: "subscription" });
    expect(pickRoute({ setting: "subscription", monthCapped: false, full, haiku: true }).wait).toBe(full);
  });

  it("auto: the API until the cap, then the subscription", () => {
    expect(pickRoute({ setting: "auto", monthCapped: false, full, haiku: false }).backend).toBe("api");
    expect(pickRoute({ setting: "auto", monthCapped: true, full: null, haiku: false })).toEqual({ backend: "subscription", why: "Duck's monthly API budget is spent" });
    expect(pickRoute({ setting: "auto", monthCapped: true, full, haiku: false }).wait).toBe(full);
    expect(pickRoute({ setting: "auto", monthCapped: true, full, haiku: true }).backend).toBe("api");
  });
});
