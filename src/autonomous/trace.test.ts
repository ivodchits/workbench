// AM7.7: a run's trace keeps what Workbench did and what failed inside it, so a
// run can be looked into afterwards.

import { afterEach, describe, expect, it, vi } from "vitest";

import { fakeRunBackend } from "./fakeBackend.test-util";
import { createRunStore } from "./store";
import { failed, setTraceSink, trace, traceError } from "./trace";

const flush = async () => {
  for (let i = 0; i < 10; i++) await new Promise((r) => setTimeout(r, 0));
};

async function setup() {
  const backend = fakeRunBackend();
  const store = createRunStore(backend, () => backend.clock.now);
  const off = setTraceSink((runId, kind, data) => store.log(runId, kind, data));
  const run = await store.start("p1", "Build the menu", false);
  const out = () => backend.data.events.filter((e) => e.dir === "out");
  return { backend, store, run, out, off };
}

let undo: (() => void) | null = null;
afterEach(() => {
  undo?.();
  undo = null;
  vi.restoreAllMocks();
});

describe("a run's trace (AM7.7)", () => {
  it("keeps each change of a task's state, with why", async () => {
    const { store, run, out, off } = await setup();
    undo = off;
    const t = await store.putTask({ runId: run.id, title: "menu", source: "brief" });
    await store.putTask({ ...t, state: "running", slot: "s-1", session: "w1", why: "starting a worker" });
    // A change that leaves the state alone isn't traced.
    await store.putTask({ ...t, state: "running", ord: 5 });
    await store.putTask({ ...t, state: "blocked", why: "asks permission: Bash(rm)" });
    await flush();
    const lines = out().filter((e) => e.kind === "task").map((e) => e.data as Record<string, unknown>);
    expect(lines.map((d) => [d.from, d.to, d.why])).toEqual([
      [null, "queued", undefined],
      ["queued", "running", "starting a worker"],
      ["running", "blocked", "asks permission: Bash(rm)"],
    ]);
    expect(lines[1]).toMatchObject({ id: t.id, title: "menu", slot: "s-1", session: "w1" });
    // `why` isn't stored on the task.
    expect((await store.tasks(run.id))[0]).not.toHaveProperty("why");
  });

  it("keeps a failure with its run, and the console has it too", async () => {
    const { run, out, off } = await setup();
    undo = off;
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    traceError(run.id, "a run's cleanup failed", new Error("slot busy"), { machine: "m1" });
    failed(run.id, "a session wasn't closed")("gone");
    // Without a run, only the console.
    failed(null, "the open decisions weren't read")(new Error("db"));
    await flush();
    expect(out().filter((e) => e.kind === "error").map((e) => e.data)).toEqual([
      { what: "a run's cleanup failed", error: "slot busy", machine: "m1" },
      { what: "a session wasn't closed", error: "gone" },
    ]);
    expect(warn).toHaveBeenCalledTimes(3);
    expect(warn.mock.calls[2][0]).toBe("autonomous: the open decisions weren't read");
  });

  it("cuts a long field, and a line that can't be kept never fails what wrote it", async () => {
    const { run, out, off } = await setup();
    undo = off;
    trace(run.id, "landing", { step: "reply", reply: "x".repeat(5000) });
    await flush();
    const lines = out();
    expect(String((lines[lines.length - 1].data as { reply: string }).reply)).toMatch(/… \(5000 chars\)$/);
    off();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    undo = setTraceSink(() => Promise.reject(new Error("db closed")));
    expect(() => trace(run.id, "session", { action: "close" })).not.toThrow();
    await flush();
    expect(warn).toHaveBeenCalledWith("autonomous: a session trace line wasn't kept", expect.any(Error));
  });

  it("is quiet with no sink", () => {
    expect(() => trace("r1", "schedule", { action: "started" })).not.toThrow();
  });
});
