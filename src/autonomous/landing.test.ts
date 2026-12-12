import { describe, expect, it } from "vitest";

import type { ProjectRef, SessionPhase, SessionRef } from "../assistant/port";
import type { LandResult } from "../ipc/git";
import { fakeRunBackend } from "./fakeBackend.test-util";
import { createLander, landingPrompt, LEAVE_UNLANDED, readVerdict, TRY_AGAIN, VERDICT_PROMPT, VERDICT_READS, type LanderDeps } from "./landing";
import { createRunStore } from "./store";
import { setTraceSink } from "./trace";

const PROJECT: ProjectRef = { id: "p1", name: "Game", rootPath: "/r/game", group: null, remote: false };

const flush = async () => {
  for (let i = 0; i < 30; i++) await new Promise((r) => setTimeout(r, 0));
};

/** A worker answers each landing prompt with the next of `replies` (a reply, or a
 *  phase to end on); the git side answers with the next of `lands`. */
async function setup(opts: { replies?: Record<string, (string | SessionPhase)[]>; lands?: Record<string, LandResult["outcome"][]>; target?: string | null; checkedOut?: string | null } = {}) {
  const backend = fakeRunBackend();
  const store = createRunStore(backend, () => backend.clock.now);
  const listeners = new Set<(id: string, p: SessionPhase, prev: SessionPhase | null) => void>();
  const replies = new Map(Object.entries(opts.replies ?? {}).map(([k, v]) => [k, [...v]]));
  const lands = new Map(Object.entries(opts.lands ?? {}).map(([k, v]) => [k, [...v]]));
  const last = new Map<string, string>();
  const order: string[] = [];
  const prompts: [string, string][] = [];
  const stopped: string[] = [];
  const timers: { ms: number; fn: () => void; live: boolean }[] = [];
  const phase = (id: string, p: SessionPhase) => {
    for (const l of [...listeners]) l(id, p, null);
  };
  const port: LanderDeps["port"] = {
    listProjects: () => [PROJECT],
    listSessions: () => [...replies.keys()].map((id) => ({ id, phase: "done" }) as SessionRef),
    onPhase(cb) {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    async sendPrompt(id, text) {
      prompts.push([id, text]);
      order.push(`prompt ${id}`);
      const next = replies.get(id)?.shift() ?? "LANDING: READY";
      setTimeout(() => {
        phase(id, "working");
        if (next === "ended") return phase(id, "ended");
        last.set(id, next);
        phase(id, "done");
      }, 0);
      return "sent";
    },
    lastResponse: async (id) => last.get(id) ?? null,
    stopSession: (id) => void stopped.push(id),
    // Every task here is at home: no branch travels.
    gitHeads: async () => [],
    bundleBranch: () => Promise.reject(new Error("no branch travels at home")),
    fetchBundle: () => Promise.reject(new Error("no branch travels at home")),
    ...(opts.checkedOut !== undefined && {
      git: async () => ({ root: "", status: [], log: [], operation: null, branches: { current: opts.checkedOut ?? null, detached: opts.checkedOut === null, local: [], remote: [], remotes: [] } }),
    }),
  };
  const lander = createLander({
    store,
    port,
    land: async (_root, branch) => {
      order.push(`land ${branch}`);
      const outcome = lands.get(branch)?.shift() ?? "landed";
      return { outcome, head: outcome === "landed" ? "abc1234" : null, message: `${outcome} message` };
    },
    later: (ms, fn) => {
      const t = { ms, fn, live: true };
      timers.push(t);
      return () => void (t.live = false);
    },
  });
  const run = await store.start("p1", "ship it", true, { target: opts.target === undefined ? "main" : opts.target });
  const task = (n: number) =>
    store.putTask({ runId: run.id, title: `task ${n}`, source: "brief", state: "running", session: `w${n}`, slot: `game-slot-${n}`, branch: `agent/t${n}` });
  /** Fire the timers of `ms`. */
  const fire = async (ms: number) => {
    for (const t of timers.filter((x) => x.ms === ms && x.live)) {
      t.live = false;
      t.fn();
    }
    await flush();
  };
  return { store, lander, run, task, order, prompts, stopped, fire, timers, last };
}

describe("the landing prompt and its answer", () => {
  it("asks for a rebase, the docs' tests and a commit, and no push", () => {
    const p = landingPrompt("agent/r-t", "main", null);
    expect(p).toContain("git rebase main");
    expect(p).toContain("tests this project's docs require");
    expect(p).toContain("Don't push");
    expect(landingPrompt("agent/r-t", "main", "2 tests fail")).toMatch(/^The last landing attempt didn't work: 2 tests fail/);
  });

  it("reads the worker's last LANDING line", () => {
    expect(readVerdict("Rebased and tested.\n\n**LANDING: READY**")).toEqual({ ready: true });
    expect(readVerdict("LANDING: READY\nthen\nLANDING: FAILED — the lobby test fails")).toEqual({ ready: false, why: "the lobby test fails" });
    expect(readVerdict("All done!")).toMatchObject({ ready: false, why: expect.stringMatching(/no LANDING line/) });
  });
});

describe("landing", () => {
  it("lands two tasks finishing together one after the other", async () => {
    const { store, lander, run, task, order } = await setup();
    const [a, b] = [await task(1), await task(2)];
    const results = await Promise.all([lander.land(run.id, a.id), lander.land(run.id, b.id)]);
    expect(results).toEqual(["landed", "landed"]);
    // The second's landing prompt waits until the first has landed.
    expect(order).toEqual(["prompt w1", "land agent/t1", "prompt w2", "land agent/t2"]);
    const tasks = await store.tasks(run.id);
    expect(tasks.map((t) => t.state)).toEqual(["landed", "landed"]);
    const posts = await store.posts(run.id, null, 20);
    expect(posts.filter((p) => p.kind === "landed").map((p) => p.body)).toEqual([
      'Landed "task 1" on main (abc1234).',
      'Landed "task 2" on main (abc1234).',
    ]);
    expect((await store.inbox(run.id)).filter((e) => e.kind === "task_landed")).toHaveLength(2);
  });

  it("lands on the project's checked-out branch when the run never got a target (run 1adae8eee49b)", async () => {
    const { store, lander, run, task, order } = await setup({ target: null, checkedOut: "main" });
    const t = await task(1);
    expect(await lander.land(run.id, t.id)).toBe("landed");
    expect(order).toEqual(["prompt w1", "land agent/t1"]);
    expect(store.settings(run.id).target).toBe("main");
  });

  it("says why it can't land with no target and no branch checked out", async () => {
    const { lander, run, task } = await setup({ target: null, checkedOut: null });
    const t = await task(1);
    await expect(lander.land(run.id, t.id)).rejects.toThrow(/no target branch.*detached HEAD/);
  });

  it("sends a branch the target moved past back for another rebase", async () => {
    const { lander, run, task, prompts } = await setup({ lands: { "agent/t1": ["behind", "landed"] } });
    const t = await task(1);
    expect(await lander.land(run.id, t.id)).toBe("landed");
    expect(prompts).toHaveLength(2);
    expect(prompts[1][1]).toMatch(/^The last landing attempt didn't work: main moved on meanwhile/);
  });

  it("sends a conflict back to the same worker, which resolves it and lands", async () => {
    const { lander, run, task, prompts } = await setup({
      replies: { w1: ["The rebase conflicts in a.txt and I can't tell which side wins.\nLANDING: FAILED — conflict in a.txt", "LANDING: READY"] },
    });
    const t = await task(1);
    expect(await lander.land(run.id, t.id)).toBe("landed");
    expect(prompts.map((p) => p[0])).toEqual(["w1", "w1"]);
    expect(prompts[1][1]).toContain("conflict in a.txt");
  });

  it("blocks on a failing test, reports it, and after two failures puts it to you", async () => {
    const { store, lander, run, task } = await setup({
      replies: { w1: ["LANDING: FAILED — lobby.test.ts fails after the rebase", "LANDING: FAILED — lobby.test.ts still fails"] },
    });
    const t = await task(1);
    expect(await lander.land(run.id, t.id)).toBe("yours");
    const posts = await store.posts(run.id, null, 20);
    expect(posts.filter((p) => p.kind === "problem").map((p) => p.body)).toEqual([
      'Landing "task 1" failed (1 of 2): lobby.test.ts fails after the rebase',
      'Landing "task 1" failed (2 of 2): lobby.test.ts still fails',
    ]);
    const [d] = await store.decisions(run.id, true);
    expect(d).toMatchObject({ kind: "landing", taskId: t.id, defaultOption: null });
    expect(d.options.map((o) => o.label)).toEqual([TRY_AGAIN, LEAVE_UNLANDED]);
    expect((await store.tasks(run.id))[0].state).toBe("blocked");
  });

  it("tries again when you say so, and leaves the work on its branch when you don't", async () => {
    const { store, lander, run, task } = await setup({ replies: { w1: ["LANDING: FAILED — x", "LANDING: FAILED — y", "LANDING: READY"], w2: ["LANDING: FAILED — x", "LANDING: FAILED — y"] } });
    const [a, b] = [await task(1), await task(2)];
    await lander.land(run.id, a.id);
    await lander.land(run.id, b.id);
    const [da, db] = await store.decisions(run.id, true);
    await store.answer(da.id, TRY_AGAIN);
    await store.answer(db.id, LEAVE_UNLANDED);
    await flush();
    const tasks = await store.tasks(run.id);
    expect(tasks.map((t) => t.state)).toEqual(["landed", "failed"]);
    const posts = await store.posts(run.id, null, 30);
    expect(posts.map((p) => p.body)).toContain('Left "task 2" unlanded: its work stays on agent/t2 in slot game-slot-2.');
  });

  it("waits for your uncommitted changes, says so once, and lands when they're gone", async () => {
    const { store, lander, run, task, prompts, fire } = await setup({ lands: { "agent/t1": ["blocked", "blocked", "landed"] } });
    const t = await task(1);
    expect(await lander.land(run.id, t.id)).toBe("waiting");
    await fire(2 * 60_000);
    await fire(2 * 60_000);
    expect((await store.tasks(run.id))[0].state).toBe("landed");
    // The worker's branch was ready: no new prompt for a retry.
    expect(prompts).toHaveLength(1);
    const waits = (await store.posts(run.id, null, 20)).filter((p) => p.body.includes("uncommitted changes"));
    expect(waits).toHaveLength(1);
  });

  it("counts a session that ends mid-landing as a failure", async () => {
    const { store, lander, run, task } = await setup({ replies: { w1: ["ended", "LANDING: READY"] } });
    const t = await task(1);
    expect(await lander.land(run.id, t.id)).toBe("landed");
    const posts = await store.posts(run.id, null, 20);
    expect(posts.some((p) => p.body.includes("the worker's session ended"))).toBe(true);
  });

  it("closes a landed task's session once it has sat idle", async () => {
    const { lander, run, task, stopped, fire } = await setup({ replies: { w1: [] } });
    const t = await task(1);
    await lander.land(run.id, t.id);
    expect(stopped).toEqual([]);
    await fire(10 * 60_000);
    expect(stopped).toEqual(["w1"]);
  });

  it("lands nothing in a stopped run", async () => {
    const { store, lander, run, task } = await setup();
    const t = await task(1);
    await store.act(run.id, "stop");
    await expect(lander.land(run.id, t.id)).rejects.toThrow(/paused/);
  });
});

describe("the landing verdict (AM7.4)", () => {
  it("reads the reply again when its LANDING line comes a moment late", async () => {
    const { lander, run, task, prompts, fire, last } = await setup({ replies: { w1: ["Rebased, tested and committed."] } });
    const a = await task(1);
    const landing = lander.land(run.id, a.id);
    await flush();
    expect(lander.inFlight(a.id)).toBe(true);
    // The transcript catches up before the first re-read.
    last.set("w1", "Rebased, tested and committed.\n\nLANDING: READY");
    await fire(VERDICT_READS[0]);
    expect(await landing).toBe("landed");
    expect(prompts).toHaveLength(1);
    expect(lander.inFlight(a.id)).toBe(false);
  });

  it("keeps each read of the verdict in the run's trace, with the reply's end (AM7.7)", async () => {
    const { store, lander, run, task, fire } = await setup({ replies: { w1: ["Rebased and tested.", "nothing", "LANDING: READY"] } });
    const kept: { kind: string; data: Record<string, unknown> }[] = [];
    const off = setTraceSink(async (_r, kind, data) => void kept.push({ kind, data }));
    try {
      const a = await task(1);
      const landing = lander.land(run.id, a.id);
      await flush();
      for (const ms of VERDICT_READS) await fire(ms);
      // The follow-up got prose too: the attempt fails, and the worker is asked again.
      for (const ms of VERDICT_READS) await fire(ms);
      expect(await landing).toBe("landed");
      const steps = kept.filter((k) => k.kind === "landing").map((k) => [k.data.step, k.data.verdict ?? k.data.outcome ?? k.data.why ?? null]);
      expect(steps).toEqual([
        ["start", null],
        ["reply", "no line"],
        ["read again", "no line"],
        ["read again", "no line"],
        ["read again", "no line"],
        ["asked for the line", "no line"],
        ["failed", "the worker didn't say whether the branch is ready (no LANDING line)"],
        ["reply", "READY"],
        ["fast-forward", "landed"],
      ]);
      expect(kept.find((k) => k.data.step === "reply")!.data.reply).toBe("Rebased and tested.");
      // Its state changes are traced with why, by the store.
      expect(kept.filter((k) => k.kind === "task").map((k) => k.data.to)).toEqual(["running", "landing", "landed"]);
      const moves = kept.filter((k) => k.kind === "task");
      expect(moves[moves.length - 1].data.why).toBe("landed on main");
      expect((await store.posts(run.id, null, 20)).filter((p) => p.kind === "problem")).toHaveLength(1);
    } finally {
      off();
    }
  });

  it("asks once for the line when the reply has none, before the attempt counts as failed", async () => {
    const { store, lander, run, task, prompts, fire } = await setup({ replies: { w1: ["The branch is ready to land.", "LANDING: READY"] } });
    const a = await task(1);
    const landing = lander.land(run.id, a.id);
    await flush();
    for (const ms of VERDICT_READS) await fire(ms);
    expect(await landing).toBe("landed");
    expect(prompts.map(([, p]) => p)).toEqual([expect.stringContaining("Workbench reads only the last line of your reply"), VERDICT_PROMPT]);
    expect((await store.posts(run.id, null, 20)).some((p) => p.kind === "problem")).toBe(false);
  });
});
