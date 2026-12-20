import { describe, expect, it, vi } from "vitest";
import Anthropic from "@anthropic-ai/sdk";
import { z } from "zod";
import type { RateLimits } from "../ipc/usageLimits";
import type { StructuredRequest } from "./client";
import { createRouter, oneShotContent, replyJson, type OneShotContent, type RouterDeps } from "./router";
import type { RouteSetting } from "./routes";

const NOW = 1_800_000_000_000;
const HAIKU = "claude-haiku-5-5";
const SONNET = "claude-sonnet-5-5";
const usage = { input_tokens: 10, output_tokens: 5 } as Anthropic.Messages.Usage;

/** A fake ledger (the cap, the windows, the clock) and fake processes (the API's
 *  answers and the subscription's). */
function rig(
  o: { settings?: Record<string, RouteSetting>; capped?: boolean; limits?: RateLimits | null; replies?: string[]; onSleep?: (n: number) => void } = {},
) {
  let now = NOW;
  const state = { capped: o.capped ?? false, limits: o.limits ?? null };
  const replies = [...(o.replies ?? ['{"ok":true}'])];
  const sent: { model: string; content: OneShotContent; purpose: string }[] = [];
  const slept: number[] = [];
  const api = vi.fn(async (r: StructuredRequest<z.ZodType>) => `api:${r.purpose}`);
  const deps: RouterDeps = {
    setting: (id) => o.settings?.[id] ?? "auto",
    monthCapped: async () => state.capped,
    limits: async () => state.limits,
    now: () => now,
    sleep: async (ms, signal) => {
      slept.push(ms);
      now += ms;
      o.onSleep?.(slept.length);
      signal?.throwIfAborted();
    },
    api: api as RouterDeps["api"],
    subscription: async (model, content, purpose) => {
      sent.push({ model, content, purpose });
      return { text: replies.shift() ?? '{"ok":true}', model, usage };
    },
  };
  return { router: createRouter(deps), api, sent, slept, state, advance: (ms: number) => (now += ms), now: () => now };
}

const Ok = z.object({ ok: z.boolean() });
const req = (purpose: string, extra: Partial<StructuredRequest<typeof Ok>> = {}): StructuredRequest<typeof Ok> => ({
  model: HAIKU,
  system: "Say ok.",
  input: "anything",
  maxTokens: 100,
  think: false,
  purpose,
  schema: Ok,
  ...extra,
});

/** The 5-hour window at `pct`%, resetting an hour from now. */
const fiveHourAt = (pct: number): RateLimits => ({ fiveHour: { usedPercentage: pct, resetsAt: NOW / 1000 + 3600 }, sevenDay: null, receivedAt: NOW / 1000 });

describe("the router", () => {
  it("sends each purpose where its setting says", async () => {
    const r = rig({ settings: { summaries: "subscription", autopilot: "api" } });
    await expect(r.router.call(req("summary"))).resolves.toEqual({ ok: true });
    expect(r.sent.map((s) => s.purpose)).toEqual(["summary"]);
    await expect(r.router.call(req("autopilot-review"))).resolves.toBe("api:autopilot-review");
    // `auto` under the cap: the API.
    await expect(r.router.call(req("judge"))).resolves.toBe("api:judge");
    expect(r.sent).toHaveLength(1);
  });

  it("leaves what has its own switch, or stays on the API, on the API", async () => {
    const r = rig({ capped: true, settings: { thread: "subscription" } });
    for (const p of ["thread", "compact", "autonomous", "api-worker", "test", "something-new"])
      await expect(r.router.call(req(p))).resolves.toBe(`api:${p}`);
    expect(r.sent).toHaveLength(0);
  });

  it("moves `auto` to the subscription at the monthly cap", async () => {
    const r = rig();
    await r.router.call(req("summary"));
    expect(r.api).toHaveBeenCalledTimes(1);
    r.state.capped = true;
    await expect(r.router.call(req("summary"))).resolves.toEqual({ ok: true });
    expect(r.sent).toHaveLength(1);
    expect(r.api).toHaveBeenCalledTimes(1);
  });

  it("takes the proxy's refusal at the cap as the cap, for `auto` only", async () => {
    const refusal = new Anthropic.APIError(402, { error: { type: "budget_exceeded", message: "spent" } }, "spent", new Headers());
    const r = rig();
    r.api.mockRejectedValueOnce(refusal);
    await expect(r.router.call(req("summary", { model: SONNET }))).resolves.toEqual({ ok: true });
    expect(r.sent).toHaveLength(1);
    const pinned = rig({ settings: { summaries: "api" } });
    pinned.api.mockRejectedValueOnce(refusal);
    await expect(pinned.router.call(req("summary", { model: SONNET }))).rejects.toBe(refusal);
  });

  it("waits at the window's pause line, then runs on the subscription", async () => {
    const r = rig({ settings: { autopilot: "subscription" }, limits: fiveHourAt(92) });
    const call = r.router.call(req("autopilot-review", { model: SONNET }));
    await expect(call).resolves.toEqual({ ok: true });
    // A minute at a time until the window resets, an hour on.
    expect(r.slept.length).toBe(60);
    expect(r.slept.every((ms) => ms <= 60_000)).toBe(true);
    expect(r.now()).toBeGreaterThanOrEqual(NOW + 3600_000);
    expect(r.sent).toHaveLength(1);
  });

  it("under the line there is no wait", async () => {
    const r = rig({ settings: { autopilot: "subscription" }, limits: fiveHourAt(89) });
    await r.router.call(req("autopilot-review", { model: SONNET }));
    expect(r.slept).toEqual([]);
  });

  it("at the cap with the subscription busy: Haiku goes to the API, the rest waits", async () => {
    const haiku = rig({ capped: true, limits: fiveHourAt(95) });
    await expect(haiku.router.call(req("summary"))).resolves.toBe("api:summary");
    expect(haiku.slept).toEqual([]);
    const sonnet = rig({ capped: true, limits: fiveHourAt(95) });
    await sonnet.router.call(req("autopilot-review", { model: SONNET }));
    expect(sonnet.slept.length).toBeGreaterThan(0);
    expect(sonnet.sent).toHaveLength(1);
  });

  it("stops waiting when the call is aborted", async () => {
    const ac = new AbortController();
    const r = rig({ settings: { summaries: "subscription" }, limits: fiveHourAt(99), onSleep: (n) => n === 3 && ac.abort(new Error("stopped")) });
    await expect(r.router.call(req("summary", { signal: ac.signal }))).rejects.toThrow("stopped");
    expect(r.slept).toHaveLength(3);
    expect(r.sent).toHaveLength(0);
  });

  it("meets the schema on the subscription, retrying once on a reply that doesn't fit", async () => {
    const fenced = rig({ settings: { summaries: "subscription" }, replies: ['```json\n{"ok":false}\n```'] });
    await expect(fenced.router.call(req("summary"))).resolves.toEqual({ ok: false });

    const once = rig({ settings: { summaries: "subscription" }, replies: ["Sure! Here it is.", '{"ok":true}'] });
    await expect(once.router.call(req("summary"))).resolves.toEqual({ ok: true });
    expect(once.sent).toHaveLength(2);
    expect(String(once.sent[1].content)).toContain("Your last reply didn't fit the schema");

    const twice = rig({ settings: { summaries: "subscription" }, replies: ['{"ok":"yes"}', '{"nope":1}'] });
    await expect(twice.router.call(req("summary"))).rejects.toBeInstanceOf(z.ZodError);
    expect(twice.sent).toHaveLength(2);
  });

  it("gives plain text back trimmed, and says the usage came from the subscription", async () => {
    const r = rig({ settings: { primitives: "subscription" }, replies: ["  A title  \n"] });
    const onUsage = vi.fn();
    await expect(r.router.call({ ...req("title"), schema: undefined, onUsage })).resolves.toBe("A title");
    expect(onUsage).toHaveBeenCalledWith(HAIKU, usage, "subscription");
  });
});

describe("a call as one message", () => {
  it("holds the instructions, the input and the schema", () => {
    const c = oneShotContent({ system: "Do the thing.", input: "the input", schema: Ok });
    expect(typeof c).toBe("string");
    expect(c).toContain("<instructions>\nDo the thing.\n</instructions>");
    expect(c).toContain("<input>\nthe input\n</input>");
    expect(c).toContain('"ok"');
    expect(oneShotContent({ system: "s", input: "i" })).not.toContain("<schema>");
  });

  it("keeps an image among the blocks", () => {
    const image = { type: "image" as const, source: { type: "base64" as const, media_type: "image/png" as const, data: "AAAA" } };
    const c = oneShotContent({ system: "Guess.", input: [image, { type: "text", text: "first guess" }], schema: Ok });
    expect(Array.isArray(c)).toBe(true);
    const blocks = c as Anthropic.Messages.ContentBlockParam[];
    expect(blocks[1]).toBe(image);
    expect(blocks).toHaveLength(4);
  });

  it("finds the JSON in a reply", () => {
    expect(replyJson('{"a":1}')).toEqual({ a: 1 });
    expect(replyJson('```\n{"a":2}\n```')).toEqual({ a: 2 });
    expect(replyJson('Here you go: {"a":3} — done.')).toEqual({ a: 3 });
    expect(() => replyJson("no json at all")).toThrow(SyntaxError);
  });
});
