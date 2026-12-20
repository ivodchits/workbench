import { describe, expect, it } from "vitest";

import type { TranscriptPage } from "../ipc/transcript";
import { readUsageSince, usageIn } from "./usageSince";

const at = (ms: number) => new Date(ms).toISOString();
function call(id: string, ms: number, u: Record<string, number>, extra: Record<string, unknown> = {}): string {
  return JSON.stringify({ type: "assistant", timestamp: at(ms), message: { id, usage: u }, ...extra });
}

describe("usageIn", () => {
  it("counts each call once, since the moment, main thread only", () => {
    const lines = [
      call("old", 1_000, { input_tokens: 99 }),
      call("a", 5_000, { input_tokens: 1, output_tokens: 10 }),
      // The same call, its next content block: the last line counts.
      call("a", 5_001, { input_tokens: 1, output_tokens: 30, cache_read_input_tokens: 7 }),
      call("b", 6_000, { input_tokens: 2, cache_creation_input_tokens: 100 }),
      call("sub", 6_500, { input_tokens: 50 }, { isSidechain: true }),
      JSON.stringify({ type: "user", timestamp: at(7_000), message: { content: "hi" } }),
      "not json",
    ];
    expect(usageIn(lines, 2_000)).toEqual({ input: 3, output: 30, cacheCreation: 100, cacheRead: 7, calls: 2 });
  });
});

describe("readUsageSince", () => {
  it("pages back until the moment, and stays in one transcript", async () => {
    const lines = Array.from({ length: 10 }, (_, i) => call(`m${i}`, i * 1_000, { output_tokens: 1 }));
    const reads: (number | undefined)[] = [];
    const readBack = (before?: number): Promise<TranscriptPage> => {
      reads.push(before);
      const end = before ?? lines.length;
      const start = Math.max(0, end - 3);
      return Promise.resolve({ sessionId: "s", lines: lines.slice(start, end), offset: start, nextOffset: end, end: lines.length });
    };
    expect((await readUsageSince(readBack, 4_000)).output).toBe(6);
    expect(reads).toEqual([undefined, 7, 4]);
  });
});
