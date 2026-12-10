import { describe, expect, it } from "vitest";
import { z } from "zod";
import { noThinking, outputSchema } from "./client";

describe("turning thinking off", () => {
  it("uses between_tools on Sonnet 5.5, which refuses disabled", () => {
    expect(noThinking("claude-sonnet-5-5")).toBe("between_tools");
    expect(noThinking("claude-haiku-5-5")).toBe("disabled");
  });
});

describe("outputSchema", () => {
  it("drops the bounds structured outputs refuse, and keeps the fields named like them", () => {
    const s = outputSchema(
      z.object({ option: z.number().int().min(0).max(9).nullable(), why: z.string().max(80), picks: z.array(z.string()).min(2).max(4), minimum: z.string(), one: z.array(z.string()).min(1) }),
    );
    const text = JSON.stringify(s);
    expect(text).not.toMatch(/"(maximum|maxLength|maxItems)"/);
    expect(text).not.toContain('"minItems":2');
    expect(text).toContain('"minItems":1');
    expect((s.properties as Record<string, unknown>).minimum).toEqual({ type: "string" });
    expect(s.required).toEqual(["option", "why", "picks", "minimum", "one"]);
  });
});
