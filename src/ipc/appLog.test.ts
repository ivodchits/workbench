// AM7.7: the page's warnings and errors go to the app log file in batches, capped
// per minute.

import { describe, expect, it } from "vitest";

import { createAppLog, fileDropEcho, logLine, logValue } from "./appLog";

function harness() {
  const written: string[][] = [];
  const timers: (() => void)[] = [];
  const warned: unknown[][] = [];
  const clock = { now: Date.UTC(2026, 11, 6, 14, 3, 22, 123) };
  let fail = false;
  const log = createAppLog(
    {
      write: async (lines) => {
        if (fail) throw new Error("disk full");
        written.push(lines);
      },
      warn: (...a) => void warned.push(a),
      later: (_ms, fn) => void timers.push(fn),
      now: () => clock.now,
    },
    "main",
  );
  const fire = async () => {
    for (const t of timers.splice(0)) t();
    await new Promise((r) => setTimeout(r, 0));
  };
  return { log, written, warned, clock, fire, failNext: () => (fail = true) };
}

describe("the app log (AM7.7)", () => {
  it("stamps a line in UTC, and shows an error with its stack's top", () => {
    const e = new Error("boom");
    e.stack = "Error: boom\n    at a (x.ts:1)\n    at b (y.ts:2)";
    expect(logLine("warn", "main", ["autonomous: a check failed", e], Date.UTC(2026, 11, 6, 14, 3, 22, 123))).toBe(
      "2026-12-06T14:03:22.123Z WARN [main] autonomous: a check failed Error: boom [at a (x.ts:1) | at b (y.ts:2)]",
    );
    expect(logValue({ a: 1 })).toBe('{"a":1}');
    expect(logValue(undefined)).toBe("undefined");
    const loop: Record<string, unknown> = {};
    loop.self = loop;
    expect(logValue(loop)).toBe("[object Object]");
  });

  it("writes lines together, once a batch's wait is over", async () => {
    const { log, written, fire } = harness();
    log.add("warn", ["one"]);
    log.add("error", ["two"]);
    expect(written).toEqual([]);
    await fire();
    expect(written).toHaveLength(1);
    expect(written[0].map((l) => l.slice(25))).toEqual(["WARN [main] one", "ERROR [main] two"]);
  });

  it("keeps at most 300 lines a minute, and says how many it dropped", async () => {
    const { log, written, fire, clock } = harness();
    for (let i = 0; i < 305; i++) log.add("warn", [`w${i}`]);
    await fire();
    expect(written.flat()).toHaveLength(300);
    clock.now += 60_000;
    log.add("info", ["later"]);
    await fire();
    expect(written.flat().slice(-2).map((l) => l.slice(25))).toEqual(["WARN [log] 5 lines dropped in the minute before (over 300)", "INFO [main] later"]);
  });

  it("says once that it can't write, on the console as it was", async () => {
    const { log, warned, fire, failNext } = harness();
    failNext();
    log.add("warn", ["a"]);
    await fire();
    log.add("warn", ["b"]);
    await fire();
    expect(warned).toHaveLength(1);
    expect(warned[0][0]).toBe("app log: lines weren't written");
  });
});

describe("a file drop's echo", () => {
  it("is Tauri reading the drop's message as a command, not an error worth keeping", () => {
    expect(fileDropEcho(["JSON error: missing field `cmd` at line 1 column 60"])).toBe(true);
    expect(fileDropEcho(["JSON error: missing field `payload` at line 1 column 60"])).toBe(false);
    expect(fileDropEcho(["JSON error: missing field `cmd` at line 1 column 60", "more"])).toBe(false);
  });
});
