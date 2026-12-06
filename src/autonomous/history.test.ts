// AM6.1: a past run read back. Its feed, decisions and media come back after a
// restart; each worker's transcript is kept on the run so it opens after the
// session is closed; media gone from disk is said to be.

import { describe, expect, it, vi } from "vitest";

import type { StoredFile } from "../ipc/assistant";
import { fakeRunBackend } from "./fakeBackend.test-util";
import { recordTranscripts, runHistory, storedFiles, workersOf, type HistoryDeps } from "./history";
import { runSettings, settingsPatch } from "./settings";
import { createRunStore } from "./store";

const file = (n: number, name: string): StoredFile => ({ id: String(n).repeat(32).slice(0, 32), name, mime: "image/png", size: 10, path: `/att/${name}` }) as StoredFile;

function setup() {
  const backend = fakeRunBackend();
  const store = createRunStore(backend, () => backend.clock.now);
  return { backend, store };
}

describe("a past run's history", () => {
  it("brings back a finished run's feed, every decision and its media after a restart", async () => {
    const { backend, store } = setup();
    const shot = file(1, "shot.png");
    const lost = file(2, "lost.png");
    const r = await store.start("p1", "Fix the save bug", true, {}, [shot]);
    const t = await store.putTask({ runId: r.id, title: "Fix save", source: "brief", state: "landed", session: "inst1", slot: "app-slot-1", branch: `agent/${r.id}-x` });
    const left = await store.putTask({ runId: r.id, title: "Tidy logs", source: "plan", state: "failed", session: "inst2", slot: "app-slot-2", branch: `agent/${r.id}-y` });
    // AM6.6: one that ran on the laptop.
    const away = await store.putTask({ runId: r.id, title: "Shader", source: "brief", state: "landed", session: "lap1", slot: "app-slot-1", branch: `agent/${r.id}-z`, machine: "L" });
    const asked = await store.ask({ runId: r.id, taskId: t.id, kind: "worker_question", question: "Keep the old format?", options: [{ label: "yes" }, { label: "no" }], defaultOption: "yes", media: [lost] });
    await store.answer(asked.id, "no");
    const timed = await store.ask({ runId: r.id, kind: "ask", question: "Which test first?", options: [{ label: "unit" }], defaultOption: "unit" });
    await store.settle(timed.id, "defaulted", "unit");
    await store.say(r.id, "here's the crash", { media: [lost] });
    await store.setSettings(r.id, { transcripts: { [left.id]: "sess-0002-recorded" } });
    await store.act(r.id, "off", "done");

    // The app quits and starts again.
    backend.restart();
    const after = createRunStore(backend, () => backend.clock.now);
    await after.load();
    expect(after.run(r.id)?.state).toBe("off");

    const deps: HistoryDeps = {
      store: after,
      files: { list: async () => ["decisions/" + t.id + ".md", "notebook.md", "report.md"] },
      // Only the first worker's session is still in the dock.
      session: (id) => (id === "inst1" ? { transcript: "sess-0001-live" } : id === "lap1" ? { transcript: "sess-0003-laptop" } : null),
      present: async (fs) => fs.filter(([, name]) => name !== "lost.png").map(([id]) => id),
      machineName: (id) => (id === "L" ? "laptop" : null),
    };
    const h = await runHistory(deps, r.id);
    // Every decision, closed ones too, with how each ended.
    expect(h.decisions.map((d) => [d.question, d.state, d.answer, d.answeredBy])).toEqual([
      ["Keep the old format?", "answered", "no", "you"],
      ["Which test first?", "defaulted", "unit", "timer"],
    ]);
    expect(h.files).toEqual([`decisions/${t.id}.md`, "notebook.md", "report.md"]);
    // A worker still in the dock, and one closed whose transcript was kept.
    expect(h.workers).toEqual([
      { taskId: t.id, instance: "inst1", transcript: "sess-0001-live", machine: null },
      { taskId: left.id, instance: null, transcript: "sess-0002-recorded", machine: null },
      // On the laptop: its transcript is read there.
      { taskId: away.id, instance: "lap1", transcript: "sess-0003-laptop", machine: "L" },
    ]);
    expect(h.machines).toEqual({ L: "laptop" });
    // The brief's picture is still there; the one shown twice is gone.
    expect(h.gone).toEqual([lost.id]);

    // The feed itself, media and all, as the snapshot pages it.
    const posts = await after.posts(r.id, null, 100);
    expect(posts.find((p) => p.kind === "brief")?.media).toEqual([shot]);
    expect(posts.find((p) => p.body === "here's the crash")?.media).toEqual([lost]);
  });

  it("refuses a run that isn't there", async () => {
    const { store } = setup();
    await expect(runHistory({ store, files: { list: async () => [] }, session: () => null, present: async () => [] }, "nope")).rejects.toThrow(/no run nope/);
  });

  it("reads the media of posts and decisions, and keeps workers without a session out", () => {
    expect(storedFiles([file(3, "a.png"), { id: 3 }, null, "x", { id: "b", name: "b.txt" }]).map((f) => f.name)).toEqual(["a.png", "b.txt"]);
    const task = (id: string, session: string | null) => ({ id, session }) as never;
    expect(workersOf([task("t1", null), task("t2", "i2"), task("t3", null)], { t3: "sess-0003-kept" }, () => null)).toEqual([
      { taskId: "t2", instance: null, transcript: null, machine: null },
      { taskId: "t3", instance: null, transcript: "sess-0003-kept", machine: null },
    ]);
  });
});

describe("keeping each worker's transcript", () => {
  it("records it as its task changes, and for every task when the run turns off", async () => {
    const { store } = setup();
    const ids: Record<string, string | null> = { inst1: "sess-aaaa-0001", inst2: null };
    const stop = recordTranscripts(store, (id) => ids[id] ?? null);
    const r = await store.start("p1", "brief", false);
    const a = await store.putTask({ runId: r.id, title: "A", source: "brief", state: "running", session: "inst1" });
    const b = await store.putTask({ runId: r.id, title: "B", source: "brief", state: "running", session: "inst2" });
    await vi.waitFor(() => expect(store.settings(r.id).transcripts).toEqual({ [a.id]: "sess-aaaa-0001" }));

    // B's session got its transcript later, and A's moved on (a /clear): both are
    // kept when the run turns off.
    ids.inst2 = "sess-bbbb-0002";
    ids.inst1 = "sess-aaaa-0003";
    await store.act(r.id, "off");
    await vi.waitFor(() => expect(store.settings(r.id).transcripts).toEqual({ [a.id]: "sess-aaaa-0003", [b.id]: "sess-bbbb-0002" }));
    stop();
  });

  it("is the run's own record: normalized, and never set from outside", () => {
    expect(runSettings({ transcripts: { t1: "sess-0001-ok", t2: "../../etc", t3: 7 } }).transcripts).toEqual({ t1: "sess-0001-ok" });
    expect(runSettings({}).transcripts).toEqual({});
    expect(settingsPatch({ transcripts: { t1: "sess-0001-ok" }, workers: 2 })).toEqual({ workers: 2 });
  });
});
