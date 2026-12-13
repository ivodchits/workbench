import { describe, expect, it, vi } from "vitest";

import type { PhaseListener, SessionPhase } from "../assistant/port";
import { fakeRunBackend } from "./fakeBackend.test-util";
import type { Plan } from "./plan";
import { createPlanner, type PlannerPort } from "./planner";
import { createRunStore } from "./store";

const block = (o: unknown) => `Here.\n\n\`\`\`json\n${JSON.stringify(o)}\n\`\`\``;
const flush = () => new Promise((r) => setTimeout(r, 0));

/** A port whose planner session answers each turn with the next reply. With
 *  `lag`, the first read after each turn gives the turn before's answer, as the
 *  release app's transcript did (its last lines landing after the turn's end). */
function fakePort(replies: (string | null)[], lag = false) {
  const phases = new Set<PhaseListener>();
  const prompts: string[] = [];
  const killed: string[] = [];
  let reply: string | null = null;
  let before: string | null = null;
  let behind = false;
  const turn = (id: string) => {
    before = reply;
    reply = replies.shift() ?? null;
    behind = lag;
    setTimeout(() => {
      for (const l of phases) l(id, "working" as SessionPhase, "idle");
      for (const l of phases) l(id, "done" as SessionPhase, "working");
    }, 0);
  };
  const port: PlannerPort = {
    listProjects: () => [{ id: "p1", name: "workbench", rootPath: "A:/repo", group: null, remote: false }],
    listSessions: () => [
      { id: "you1", projectId: "p1", title: "minimize sessions", taskNote: "", phase: "working", worktreeBranch: null, duckTask: null } as never,
      { id: "old", projectId: "p1", title: "closed", taskNote: "", phase: "offline", worktreeBranch: null, duckTask: null } as never,
    ],
    git: async () => ({ root: "A:/repo", branches: {} as never, status: [{ path: "x.json" } as never], log: [{ short: "65cee2b", subject: "Minimize sessions" } as never], operation: null }),
    createSession: async (o) => {
      prompts.push(o.prompt ?? "");
      turn("plan1");
      return { id: "plan1", title: "planning", message: null };
    },
    sendPrompt: async (id, text) => {
      prompts.push(text);
      turn(id);
      return "sent";
    },
    lastResponse: async () => {
      if (!behind) return reply;
      behind = false;
      return before;
    },
    onPhase: (cb) => {
      phases.add(cb);
      return () => phases.delete(cb);
    },
    setDuckTask: () => {},
    killSession: async (id) => {
      killed.push(id);
    },
  };
  return { port, prompts, killed };
}

describe("the planner", () => {
  it("plans, takes your words and follow-ups, and starts the run with the picks on the board", async () => {
    const { port, prompts, killed } = fakePort([
      block({ reply: "Two things fit.", tasks: [{ id: "a", title: "History filter", lane: "now", body: "add filters" }, { id: "b", title: "Resume picker", lane: "after", waits_for: "minimize sessions" }] }),
      block({ reply: "Added yours.", tasks: [{ id: "a", title: "History filter", lane: "now" }, { id: "b", title: "Resume picker", lane: "after" }, { id: "c", title: "Copy images", lane: "now", yours: true }] }),
      block({ reply: "It stays in History.tsx.", tasks: null }),
    ]);
    const store = createRunStore(fakeRunBackend());
    const planner = createPlanner({ port, runs: store, replyReads: [0, 0, 0] });
    const seen: (Plan | null)[] = [];
    planner.subscribe((_, p) => seen.push(p));

    await planner.begin("p1", "polish autonomous mode");
    let p = planner.get("p1")!;
    expect(p.state).toBe("ready");
    expect(p.context.sessions.map((s) => s.title)).toEqual(["minimize sessions"]);
    expect(prompts[0]).toContain("minimize sessions");
    expect(prompts[0]).toContain("polish autonomous mode");
    expect(p.tasks.map((t) => [t.id, t.picked])).toEqual([
      ["a", true],
      ["b", false],
    ]);
    expect(p.talk.map((m) => m.who)).toEqual(["you", "planner"]);

    planner.edit("p1", "a", { note: "keep it small" });
    await planner.say("p1", "also: copy images in the feed");
    p = planner.get("p1")!;
    expect(p.tasks.find((t) => t.id === "c")).toMatchObject({ yours: true, picked: true });
    expect(p.tasks.find((t) => t.id === "a")!.note).toBe("keep it small");

    await planner.ask("p1", "a", "does it touch the rail?");
    p = planner.get("p1")!;
    expect(p.tasks.find((t) => t.id === "a")!.thread.map((m) => m.text)).toEqual(["does it touch the rail?", "It stays in History.tsx."]);
    expect(p.talk).toHaveLength(4);

    planner.edit("p1", "b", { picked: true });
    const run = await planner.start("p1", true);
    expect(planner.get("p1")).toBeNull();
    expect(seen[seen.length - 1]).toBeNull();
    expect(killed).toEqual(["plan1"]);
    const tasks = await store.tasks(run.id);
    expect(tasks.map((t) => [t.title, t.source])).toEqual([
      ["History filter", "user"],
      ["Copy images", "user"],
    ]);
    expect(tasks[0].body).toContain("Note from the user: keep it small");
    expect(run.brief).toMatch(/once what they wait for has landed[\s\S]*Resume picker/);
    const [brief] = (await store.inbox(run.id)).filter((e) => e.kind === "brief");
    expect(brief.data).toMatchObject({ planned: 2 });
  });

  it("asks once more for the list when an answer has none, then says it failed", async () => {
    const { port, prompts } = fakePort(["just words", "still words"]);
    const planner = createPlanner({ port, runs: createRunStore(fakeRunBackend()), replyReads: [0, 0, 0] });
    await planner.begin("p1", "");
    expect(prompts).toHaveLength(2);
    expect(planner.get("p1")).toMatchObject({ state: "failed", error: expect.stringContaining("without its task list") });
  });

  it("reads the reply again when the read gives the turn before's answer (asking for a task took two asks)", async () => {
    const first = block({ reply: "One fits.", tasks: [{ id: "a", title: "History filter", lane: "now" }] });
    const { port, prompts } = fakePort(
      [first, block({ reply: "Added yours.", wants: ["more boss mechanics"], tasks: [{ id: "a", title: "History filter", lane: "now" }, { id: "c", title: "Boss work", lane: "now", yours: true }] })],
      true,
    );
    const planner = createPlanner({ port, runs: createRunStore(fakeRunBackend()), replyReads: [0, 0, 0] });
    await planner.begin("p1", "x");
    expect(planner.get("p1")!.tasks.map((t) => t.id)).toEqual(["a"]);
    await planner.say("p1", "add some boss work");
    const p = planner.get("p1")!;
    expect(p.tasks.map((t) => t.id)).toEqual(["a", "c"]);
    expect(p.talk.map((m) => m.text)).toEqual(["x", "One fits.", "add some boss work", "Added yours."]);
    expect(p.wants).toEqual(["more boss mechanics"]);
    // No nudge was needed: the opening prompt and the one you said.
    expect(prompts).toHaveLength(2);
  });

  it("won't plan beside a run that's on, or start with nothing picked", async () => {
    const store = createRunStore(fakeRunBackend());
    const { port } = fakePort([block({ reply: "none fit", tasks: [{ id: "a", title: "A", lane: "after" }] })]);
    const planner = createPlanner({ port, runs: store, replyReads: [0, 0, 0] });
    await planner.begin("p1", "x");
    await expect(planner.start("p1", true)).rejects.toThrow(/Pick at least one/);
    await store.start("p1", "a run", true);
    await expect(planner.begin("p1", "x")).rejects.toThrow(/has a run on/);
  });

  it("drops a discarded plan's late answer", async () => {
    vi.useRealTimers();
    const { port, killed } = fakePort([block({ reply: "late", tasks: [{ id: "a", title: "A" }] })]);
    const planner = createPlanner({ port, runs: createRunStore(fakeRunBackend()), replyReads: [0, 0, 0] });
    const going = planner.begin("p1", "x");
    await flush();
    await planner.discard("p1");
    await going;
    expect(planner.get("p1")).toBeNull();
    expect(killed).toContain("plan1");
  });
});
