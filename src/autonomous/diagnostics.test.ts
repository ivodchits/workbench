// AM7.7: a run's diagnostics file puts what's needed to look into a run in one
// place: its tasks, decisions, timeline (the trace included) and the app log's
// lines from its time.

import { describe, expect, it } from "vitest";

import { diagnosticsText, eventLine, logWindow, utc, writeDiagnostics, DIAGNOSTICS } from "./diagnostics";
import { fakeRunBackend } from "./fakeBackend.test-util";
import { createRunStore } from "./store";

async function setup() {
  const backend = fakeRunBackend();
  backend.clock.now = Date.UTC(2026, 11, 6, 14, 0, 0);
  const store = createRunStore(backend, () => backend.clock.now);
  const run = await store.start("p1", "Build the menu", false, { target: "main", transcripts: {} });
  const events = async (runId: string, after: number, limit: number) =>
    backend.data.events.filter((e) => e.runId === runId && e.id > after).slice(0, limit);
  return { backend, store, run, events };
}

describe("a run's diagnostics (AM7.7)", () => {
  it("has the run, its tasks with their transcripts, its decisions, the timeline and the app log of its time", async () => {
    const { store, run, events, backend } = await setup();
    const t = await store.putTask({ runId: run.id, title: "menu | screen", source: "brief", state: "running", slot: "s-1", session: "w1", branch: "agent/x" });
    await store.setSettings(run.id, { transcripts: { [t.id]: "claude-session-1" } });
    await store.log(run.id, "error", { what: "a run's scheduler check failed", error: "boom", taskId: t.id });
    await store.log(run.id, "task", { id: t.id, title: "menu | screen", from: "running", to: "blocked", why: "asks permission" });
    const d = await store.ask({ runId: run.id, taskId: t.id, kind: "permission", question: "w1 asks permission: Bash(rm -rf build)", options: [], defaultOption: null });
    await store.answer(d.id, "allow once");
    await store.post({ runId: run.id, kind: "problem", author: "system", body: "Landing failed:\nno LANDING line" });
    const started = new Date(run.started).toISOString();
    const log = [
      "2026-12-06T12:00:00.000Z WARN [main] long before the run",
      `${started.slice(0, 19)}.500Z WARN [main] autonomous: a run's scheduler check failed Error: boom`,
      "2026-12-06T14:00:05.000Z INFO [app] [renderer] the page's process exited; reloading",
      "not a line of the log",
    ].join("\n");
    const text = await diagnosticsText(
      { store, events, write: async () => "", appLog: async () => ["C:/logs/workbench.dev.log", log], session: (id) => (id === "w1" ? { phase: "working" } : null), now: () => backend.clock.now },
      run.id,
    );
    expect(text).toContain(`# Diagnostics: run ${run.id}`);
    expect(text).toContain("- state: running");
    expect(text).toContain(`| ${t.id} | menu / screen | running | s-1 | agent/x | w1 (working) |  | claude-session-1 |`);
    expect(text).toContain("[permission] task");
    expect(text).toContain("→ answered: allow once (by you,");
    expect(text).toContain(`ERROR a run's scheduler check failed: boom {"taskId":"${t.id}"}`);
    expect(text).toContain(`task ${t.id} "menu | screen": running → blocked (asks permission)`);
    expect(text).toContain("post problem by system: Landing failed: ⏎ no LANDING line");
    expect(text).toContain("inbox brief");
    expect(text).toContain("From C:/logs/workbench.dev.log");
    expect(text).toContain("the page's process exited");
    expect(text).not.toContain("long before the run");
    expect(text).not.toContain("not a line of the log");
    // The timeline is in time order.
    const i = text.indexOf("inbox brief");
    const j = text.indexOf("ERROR a run's scheduler check failed");
    expect(i).toBeGreaterThan(0);
    expect(j).toBeGreaterThan(i);
  });

  it("is written to the run's folder, and without the app log says so", async () => {
    const { store, run, events } = await setup();
    const files: [string, string, string][] = [];
    await writeDiagnostics({ store, events, write: async (r, n, t) => (files.push([r, n, t]), `/runs/${r}/${n}`) }, run.id);
    expect(files[0][1]).toBe(DIAGNOSTICS);
    expect(files[0][2]).toContain("(not available here)");
    await expect(diagnosticsText({ store, events, write: async () => "" }, "nope")).rejects.toThrow("There is no run nope.");
  });

  it("cuts the timeline's start to fit the run folder's limit", async () => {
    const { store, run, events } = await setup();
    for (let i = 0; i < 1500; i++) await store.post({ runId: run.id, kind: "news", author: "system", body: `${i} ${"y".repeat(1400)}` });
    const text = await diagnosticsText({ store, events, write: async () => "" }, run.id);
    expect(new TextEncoder().encode(text).length).toBeLessThanOrEqual(1_900_000);
    expect(text).toMatch(/\(the first \d+ lines are cut, to fit the run folder's file limit\)/);
    expect(text).toContain(`1499 ${"y".repeat(10)}`);
  });

  it("reads trace lines as what they are, and other events as they were kept", () => {
    const base = { id: 1, runId: "r", at: 0, handled: null };
    expect(eventLine({ ...base, dir: "out", kind: "task", data: { id: "t1", title: "a", from: null, to: "queued" } })).toBe('task t1 "a": new → queued');
    expect(eventLine({ ...base, dir: "out", kind: "landing", data: { step: "reply", verdict: "no line" } })).toBe('outbox landing {"step":"reply","verdict":"no line"}');
    expect(eventLine({ ...base, dir: "in", kind: "idle", data: { waiting: [] } })).toBe('inbox idle {"waiting":[]}');
  });

  it("takes the app log's lines between the run's start and its end", () => {
    const at = (s: string) => Date.parse(s);
    const lines = ["2026-12-06T10:00:00.000Z a", "2026-12-06T11:00:00.000Z b", "2026-12-06T13:00:00.000Z c"].join("\n");
    expect(logWindow(lines, at("2026-12-06T10:30:00Z"), at("2026-12-06T12:00:00Z"))).toEqual(["2026-12-06T11:00:00.000Z b"]);
    expect(logWindow(lines, at("2026-12-06T10:30:00Z"), null)).toHaveLength(2);
    expect(utc(null)).toBe("—");
  });
});
