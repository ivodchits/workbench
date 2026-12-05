// The subscription brain (step M3): the policy, the handoff, and turns through a
// fake headless Claude Code, with tool calls coming back over "MCP" to the engine.

import Anthropic from "@anthropic-ai/sdk";
import { describe, expect, it } from "vitest";

import type { StoredMessage, ThreadRow } from "../../ipc/assistant";
import type { RateLimits } from "../../ipc/usageLimits";
import { addFact, coreText } from "../core";
import { createEngine, HAIKU_MEANWHILE, toApiMessages, type StreamFn, type StreamLike } from "../engine";
import { fakePort } from "../fakePort.test-util";
import type { DuckEvent, Notice } from "../protocol";
import { MODELS } from "../routing";
import { DEFAULT_SETTINGS, type DuckSettings } from "../settings";
import { createThreadStore, type ThreadBackend } from "../threads";
import { getTime } from "../tools/getTime";
import { createRegistry } from "../tools/registry";
import { testConfirm } from "../tools/testConfirm";
import { fakeBrain, type Script } from "./fakeBrain.test-util";
import { creditsGone, pickBackend, pickRunBrain, runSwitchPost, subscriptionOver } from "./policy";
import {
  ASKED,
  BRAIN_SOURCE,
  brainTurn,
  mcpTools,
  storedBlocks,
  toMcpResult,
  TOOL_PREFIX,
  brainPrompt,
} from "./subscription";

type Msg = Anthropic.Beta.BetaMessage;
type Params = Parameters<StreamFn>[0];

// ── the policy ──────────────────────────────────────────────────────────────

const limits = (fiveHour: number, sevenDay = 10): RateLimits => ({
  fiveHour: { usedPercentage: fiveHour, resetsAt: 0 },
  sevenDay: { usedPercentage: sevenDay, resetsAt: 0 },
  receivedAt: 0,
});

describe("which brain answers", () => {
  it("moves to the subscription past the soft limit or out of credits, while it has room", () => {
    const base = { policy: "auto" as const, softReached: false, creditsOut: false, limits: limits(20) };
    expect(pickBackend(base).backend).toBe("api");
    expect(pickBackend({ ...base, softReached: true })).toEqual({
      backend: "subscription",
      why: "Duck's API spend is past its soft limit",
    });
    expect(pickBackend({ ...base, creditsOut: true }).why).toBe("the API credit balance is too low");
    // No reading yet counts as room.
    expect(pickBackend({ ...base, softReached: true, limits: null }).backend).toBe("subscription");
    const busy = pickBackend({ ...base, softReached: true, limits: limits(75) });
    expect(busy.backend).toBe("api");
    expect(busy.why).toContain("its 5-hour limit is at 75%");
    expect(subscriptionOver(limits(10, 85))).toBe("its weekly limit is at 85%");
    // Pinned either way.
    expect(pickBackend({ ...base, policy: "subscription", limits: limits(99) }).backend).toBe("subscription");
    expect(pickBackend({ ...base, policy: "api", creditsOut: true }).backend).toBe("api");
    expect(creditsGone(new Error("400 Your credit balance is too low to access the Anthropic API."))).toBe(true);
    expect(creditsGone(new Error("Duck's monthly API budget is used up"))).toBe(false);
  });

  it("sends a mode set to think on the subscription there, unless pinned to the API or it's busy (D3)", () => {
    const base = { policy: "auto" as const, softReached: false, creditsOut: false, limits: limits(20), session: true };
    expect(pickBackend(base)).toEqual({ backend: "subscription", why: "this mode is set to think there" });
    expect(pickBackend({ ...base, limits: limits(10, 90) }).why).toBe(
      "this mode thinks on your subscription, but it's busy (its weekly limit is at 90%)",
    );
    expect(pickBackend({ ...base, policy: "api" }).backend).toBe("api");
  });
});

// ── what the brain is sent and what's kept ─────────────────────────────────

let seq = 0;
const row = (role: StoredMessage["role"], content: unknown, source = "desktop"): StoredMessage => ({
  threadId: "t",
  seq: seq++,
  ts: 0,
  role,
  content,
  source,
});
const say = (t: string) => [{ type: "text", text: t }];

describe("the handoff", () => {
  it("picks a run's orchestrator's brain by the day's cap, your hold and Duck's month (AM3.2)", () => {
    const pick = (o: Partial<Parameters<typeof pickRunBrain>[0]>) =>
      pickRunBrain({ brain: "auto", spentUsd: 2, capUsd: 7, monthCapped: false, full: null, ...o });
    expect(pick({})).toEqual({ backend: "api", why: "today's autonomous spend ($2.00) is under the $7 daily cap" });
    expect(pick({ spentUsd: 7 })).toEqual({ backend: "subscription", why: "today's autonomous spend ($7.00) reached the $7 daily cap" });
    expect(pick({ spentUsd: 30, brain: "api" }).backend).toBe("api");
    expect(pick({ spentUsd: 30, brain: "api", monthCapped: true })).toEqual({ backend: "subscription", why: "Duck's monthly API budget is spent" });
    expect(pick({ spentUsd: 0, brain: "subscription" })).toEqual({ backend: "subscription", why: "you set it to think on your subscription" });
    expect(pick({ monthCapped: true }).backend).toBe("subscription");
    // Past the pause line, the subscription waits; the API doesn't.
    const full = { why: "the 5-hour limit is at 93%", until: 5 };
    expect(pick({ spentUsd: 8, full })).toMatchObject({ backend: "subscription", wait: full });
    expect(pick({ full })).toEqual({ backend: "api", why: "today's autonomous spend ($2.00) is under the $7 daily cap" });
    expect(runSwitchPost({ backend: "api", why: "x" }, false)).toBe("The orchestrator is back on the API: x. It picked up from the run's record.");
  });

  it("tells a brain that isn't Duck who it is and why it's there (AM3.2)", () => {
    const p = brainPrompt("P", false, { who: "the orchestrator of this autonomous run", why: "past the cap." });
    expect(p).toContain("on the user's Claude subscription: past the cap. You are still the orchestrator of this autonomous run, with the same tools");
    expect(p).not.toContain("Duck's API credits");
  });

  it("tells a brain whose mode chose it that it's there by choice (D3)", () => {
    expect(brainPrompt("P", true)).toContain("this thread's mode is set to think here");
    expect(brainPrompt("P")).toContain("Duck's API credits are low or spent");
  });

  it("gives a new session the thread so far, its profile and the summary; a running one only what it missed", () => {
    seq = 0;
    const core = coreText(addFact(null, "Names & nicknames", '"the game" means project Hollow'))!;
    const history = [
      row("user", say("old question")),
      row("system", { content: [{ type: "text", text: core }] }, "duck"),
      row("assistant", say("old answer"), "duck"),
      row("notice", { kind: "compacted", text: "c", compaction: { summary: "They asked about Hollow.", through: 2 } }, "duck"),
      row("user", say("how's the game?")),
      row("assistant", [{ type: "text", text: "Checking." }, { type: "tool_use", id: "u1", name: "list_sessions", input: {} }], BRAIN_SOURCE),
      row("user", [{ type: "tool_result", tool_use_id: "u1", content: "2 sessions" }], BRAIN_SOURCE),
      row("assistant", say("Two sessions are running."), BRAIN_SOURCE),
      row("user", say("and now?")),
      row("assistant", say("API answer"), "duck"),
      row("user", say("what next?")),
    ];
    const fresh = brainTurn(history, 10, null);
    expect(fresh).toContain("<core_memory>");
    expect(fresh).toContain("<thread_summary>\nThey asked about Hollow.");
    expect(fresh).not.toContain("old question");
    expect(fresh).toContain("User: how's the game?");
    expect(fresh).toContain("[Duck called list_sessions {}]");
    expect(fresh).toContain("Duck: API answer");
    expect(fresh.endsWith("\n\nwhat next?")).toBe(true);
    // A session that wrote seq 7 has seen up to there.
    const caught = brainTurn(history, 10, 7);
    expect(caught).not.toContain("how's the game?");
    expect(caught).not.toContain("<core_memory>");
    expect(caught).toContain("User: and now?\nDuck: API answer");
    // Nothing missed: just the words.
    expect(brainTurn(history.slice(0, 9), 8, 7)).toBe("and now?");
  });

  it("keeps the brain's replies as API messages, and lists the registry's tools", () => {
    expect(
      storedBlocks([
        { type: "thinking", thinking: "…", signature: "s" },
        { type: "text", text: "Hi" },
        { type: "tool_use", id: "toolu_1", name: `${TOOL_PREFIX}get_time`, input: {}, caller: { type: "direct" } },
      ]),
    ).toEqual([
      { type: "text", text: "Hi" },
      { type: "tool_use", id: "toolu_1", name: "get_time", input: {} },
    ]);
    const tools = mcpTools(createRegistry([getTime, testConfirm], { deferred: new Set(["test_confirm"]) }).apiTools);
    expect(tools.map((t) => t.name)).toEqual(["get_time", "test_confirm"]);
    expect(tools[1].inputSchema).toMatchObject({ type: "object" });
    expect(
      toMcpResult({
        type: "tool_result",
        tool_use_id: "u",
        is_error: true,
        content: [
          { type: "text", text: "a" },
          { type: "image", source: { type: "base64", media_type: "image/png", data: "AAA" } },
        ],
      }),
    ).toEqual({
      content: [
        { type: "text", text: "a" },
        { type: "image", data: "AAA", mimeType: "image/png" },
      ],
      isError: true,
    });
  });
});

// ── turns through a fake Claude Code ───────────────────────────────────────

function memoryBackend(): ThreadBackend {
  const threads: ThreadRow[] = [];
  const rows: StoredMessage[] = [];
  const pending = new Map<string, { id: string; threadId: string; data: unknown }>();
  return {
    async threadCreate(id, mode) {
      const t = { id, title: "", mode, created: 1, updated: 1 };
      threads.push(t);
      return { ...t };
    },
    async threadList() {
      return threads.map((t) => ({ ...t }));
    },
    async threadMessages(id) {
      return rows.filter((m) => m.threadId === id);
    },
    async threadTitle() {},
    async messageAppend(m) {
      const next = rows.filter((r) => r.threadId === m.threadId).length;
      if (m.seq !== next) throw new Error(`out of order: ${m.seq} != ${next}`);
      rows.push(structuredClone(m));
    },
    async pendingPut(id, threadId, data) {
      pending.set(id, { id, threadId, data: structuredClone(data) });
    },
    async pendingList() {
      return [...pending.values()];
    },
    async pendingClear(id) {
      pending.delete(id);
    },
    async threadDelete() {},
  };
}

/** The API, scripted: each step a reply or an error. */
function api(steps: (Msg | Error)[]) {
  const calls: Params[] = [];
  const stream: StreamFn = (params) => {
    calls.push(structuredClone(params));
    const step = steps.shift();
    if (!step) throw new Error("no more scripted API replies");
    if (step instanceof Error) throw step;
    const s: StreamLike = {
      async *[Symbol.asyncIterator]() {
        yield* [];
      },
      finalMessage: async () => step,
    };
    return s;
  };
  return { stream, calls };
}

const reply = (t: string): Msg =>
  ({
    id: "msg",
    type: "message",
    role: "assistant",
    model: "m",
    content: [{ type: "text", text: t, citations: null }],
    stop_reason: "end_turn",
    stop_sequence: null,
    usage: { input_tokens: 1, output_tokens: 1 },
  }) as Msg;

async function setup(opts: {
  scripts: Script[];
  api?: (Msg | Error)[];
  policy?: DuckSettings["brainPolicy"];
  degraded?: () => boolean;
  limits?: () => RateLimits | null;
  settings?: Partial<DuckSettings>;
}) {
  const store = createThreadStore(memoryBackend());
  await store.load();
  const brain = fakeBrain(opts.scripts);
  const a = api(opts.api ?? []);
  const engine = createEngine({
    stream: a.stream,
    registry: createRegistry([getTime, testConfirm]),
    port: fakePort(),
    store,
    brain: brain.host,
    degraded: async () => opts.degraded?.() ?? false,
    limits: async () => opts.limits?.() ?? null,
    settings: () => ({ ...DEFAULT_SETTINGS, brainPolicy: opts.policy ?? "auto", ...opts.settings }),
  });
  const events: DuckEvent[] = [];
  engine.onEvent((e) => events.push(e));
  const turn = async (words: string, threadId: string | null = null, mode?: string) => {
    const id = await engine.send({ threadId, text: words, source: "desktop", ...(mode && { mode }) });
    await engine.settled(id);
    return id;
  };
  return { engine, store, brain, api: a, events, turn };
}

const notices = (ms: readonly StoredMessage[]) =>
  ms.filter((m) => m.role === "notice").map((m) => (m.content as Notice).text);
const last = <T>(xs: readonly T[], n = 1): T | undefined => xs[xs.length - n];
const until = async (cond: () => boolean) => {
  for (let i = 0; i < 100 && !cond(); i++) await new Promise((r) => setTimeout(r, 0));
  expect(cond()).toBe(true);
};

describe("turns on the subscription brain", () => {
  it("runs Duck's tools through the gate, parks a consequential one, and tells the brain the answer", async () => {
    const { engine, store, brain, api, events, turn } = await setup({
      policy: "subscription",
      scripts: [
        async (_t, io) => {
          const r = await io.tool("toolu_a", "get_time", {});
          expect(r.isError).toBeUndefined();
          io.text("It's noon.");
          io.done();
        },
        async (_t, io) => {
          const r = await io.tool("toolu_b", "test_confirm", { action: "ship it" });
          expect(r.content[0]).toEqual({ type: "text", text: ASKED });
          io.text("That needs your OK.");
          io.done();
        },
        async (t, io) => {
          expect(t).toContain("The user answered the card");
          expect(t).toContain("test_confirm ran");
          io.text("Shipped.");
          io.done();
        },
      ],
    });
    const id = await turn("what time is it?");
    expect(api.calls).toHaveLength(0);
    expect(brain.spawns).toEqual([{ resumed: false, tools: ["get_time", "test_confirm"] }]);
    expect(brain.sent[0]).toBe("what time is it?");
    const ms = store.loaded(id);
    expect(notices(ms)).toEqual(["Now answering on your subscription: Duck's brain is set to your subscription."]);
    // Kept as API messages under Duck's names, so the thread can go on on the API.
    const sent = toApiMessages(ms);
    expect(sent.map((m) => m.role)).toEqual(["user", "assistant", "user", "assistant"]);
    expect(sent[1].content).toEqual([{ type: "tool_use", id: "toolu_a", name: "get_time", input: {} }]);
    expect(ms.filter((m) => m.role === "assistant").every((m) => m.source === BRAIN_SOURCE)).toBe(true);
    expect(events).toContainEqual({ type: "routing", threadId: id, mode: "assistant", brain: "sonnet", effort: "medium", backend: "subscription" });

    await turn("ship it", id);
    expect(brain.spawns).toHaveLength(1); // still running
    expect(brain.sent[1]).toBe("ship it"); // it has seen the rest
    expect(engine.state(id)).toBe("waiting");
    const [ask] = engine.pendingRequests();
    expect(ask).toMatchObject({ name: "test_confirm", toolUseId: "toolu_b" });
    await engine.confirm(id, "toolu_b", true);
    await until(() => brain.sent.length === 3);
    await engine.settled(id);
    expect(engine.state(id)).toBe("idle");
    expect(last(store.loaded(id), 1)).toMatchObject({ role: "assistant", content: [{ type: "text", text: "Shipped." }] });
  });

  it("leaves another engine's brain calls to that engine (AM3.2)", async () => {
    const { brain } = await setup({ scripts: [] });
    brain.toolCall({ callId: "c1", threadId: "00000000-0000-4000-8000-000000000001", name: "get_time", input: {}, toolUseId: null });
    await new Promise((r) => setTimeout(r, 0));
    expect(brain.answered).toEqual([]);
  });

  it("follows the budget: the subscription past the soft limit with room, Haiku when it's busy, and back", async () => {
    let five = 20;
    const { store, brain, api, turn } = await setup({
      degraded: () => true,
      limits: () => limits(five),
      api: [reply("Haiku here.")],
      scripts: [
        async (_t, io) => {
          io.text("On the subscription.");
          io.done();
        },
        async (_t, io) => {
          io.text("Back again.");
          io.done();
        },
      ],
    });
    const id = await turn("hi");
    expect(notices(store.loaded(id))).toEqual([
      "Now answering on your subscription: Duck's API spend is past its soft limit.",
    ]);
    five = 75;
    await turn("and now?", id);
    expect(api.calls[0].model).toBe(MODELS.haiku);
    // The brain's turn went to the API as history.
    expect(JSON.stringify(api.calls[0].messages)).toContain("On the subscription.");
    expect(last(notices(store.loaded(id)), 1)).toBe(
      `Back on the API: Duck's API spend is past its soft limit, but your subscription is busy (its 5-hour limit is at 75%). ${HAIKU_MEANWHILE}`,
    );
    five = 20;
    await turn("one more", id);
    expect(api.calls).toHaveLength(1);
    // What the API answered meanwhile goes to the brain first.
    expect(brain.sent[1]).toContain("User: and now?\nDuck: Haiku here.");
    expect(brain.sent[1].endsWith("\n\none more")).toBe(true);
  });

  it("runs a mode set to think on the subscription there (D3), on its model and effort, whatever the budget", async () => {
    let five = 20;
    const { store, brain, api, turn } = await setup({
      settings: { sessionModes: ["duck"], sessionModel: "opus" },
      limits: () => limits(five),
      api: [reply("On the API."), reply("The API meanwhile.")],
      scripts: [
        async (_t, io) => {
          io.text("So what changed?");
          io.done();
        },
      ],
    });
    const id = await turn("let me think about the sync", null, "duck");
    expect(api.calls).toHaveLength(0);
    expect(brain.spawns[0].opts).toEqual({ model: "opus", effort: "high", chosen: true });
    expect(notices(store.loaded(id))).toEqual(["Now answering on your subscription: this mode is set to think there."]);
    // The assistant isn't moved by it.
    await turn("what time is it");
    expect(api.calls).toHaveLength(1);
    // A busy subscription sends the duck back to the API, saying why.
    five = 75;
    await turn("and the clocks?", id);
    expect(api.calls).toHaveLength(2);
    expect(last(notices(store.loaded(id)))).toBe(
      "Back on the API: this mode thinks on your subscription, but it's busy (its 5-hour limit is at 75%).",
    );
  });

  it("carries a turn the API refuses for want of credits over to the subscription, the message kept", async () => {
    const { store, brain, api, turn } = await setup({
      api: [new Error('400 {"type":"error","error":{"message":"Your credit balance is too low to access the Anthropic API."}}')],
      scripts: [
        async (t, io) => {
          expect(t).toBe("draft the email");
          io.text("Drafted.");
          io.done();
        },
        async (_t, io) => {
          io.text("Still here.");
          io.done();
        },
      ],
    });
    const id = await turn("draft the email");
    const ms = store.loaded(id);
    expect(ms.filter((m) => m.role === "user")).toHaveLength(1);
    expect(notices(ms)).toEqual(["Now answering on your subscription: the API credit balance is too low."]);
    expect(last(ms, 1)).toMatchObject({ role: "assistant", source: BRAIN_SOURCE });
    // The rest of the month stays there, without asking the API again.
    await turn("thanks", id);
    expect(api.calls).toHaveLength(1);
    expect(brain.sent).toHaveLength(2);
  });

  it("reports a brain that dies mid-turn, and starts it again for the next message", async () => {
    const { engine, store, brain, turn } = await setup({
      policy: "subscription",
      scripts: [
        async (_t, io) => {
          io.say({ type: "stream_event", event: { type: "content_block_delta", delta: { type: "text_delta", text: "Let me" } } });
          io.exit(1, "panic: something\nboom");
        },
        async (_t, io) => {
          io.text("Recovered.");
          io.done();
        },
        async (_t, io) => {
          io.say({ type: "stream_event", event: { type: "content_block_delta", delta: { type: "text_delta", text: "A long" } } });
          await until(() => brain.interrupts.length === 1);
          io.done("error_during_execution", { is_error: true });
        },
      ],
    });
    const id = await turn("check the build");
    let ms = store.loaded(id);
    expect(last(ms, 2)).toMatchObject({ role: "assistant", content: [{ type: "text", text: "Let me" }] });
    expect(last(notices(ms), 1)).toBe(
      "Duck's subscription brain stopped mid-turn (exit code 1): boom. Your next message starts it again.",
    );
    await turn("try again", id);
    expect(brain.spawns.map((s) => s.resumed)).toEqual([false, true]);
    expect(last(store.loaded(id), 1)).toMatchObject({ content: [{ type: "text", text: "Recovered." }] });
    // Stopping a brain's turn interrupts it, and keeps what was said.
    const sending = engine.send({ threadId: id, text: "write a long answer", source: "desktop" });
    await until(() => brain.sent.length === 3);
    await sending;
    await until(() => engine.state(id) === "streaming");
    engine.stop(id);
    await engine.settled(id);
    ms = store.loaded(id);
    expect(last(ms, 2)).toMatchObject({ role: "assistant", content: [{ type: "text", text: "A long" }] });
    expect(last(notices(ms), 1)).toBe("Stopped.");
  });

  it("stops for good when disposed: the turn stopped, the brain ended, its listeners dropped, sends refused (F6.3)", async () => {
    const { engine, store, brain } = await setup({
      policy: "subscription",
      scripts: [
        async (_t, io) => {
          io.say({ type: "stream_event", event: { type: "content_block_delta", delta: { type: "text_delta", text: "Half" } } });
          await until(() => brain.interrupts.length === 1);
          io.done("error_during_execution", { is_error: true });
        },
      ],
    });
    const id = await engine.send({ threadId: null, text: "a long one", source: "desktop" });
    await until(() => engine.state(id) === "streaming");
    engine.dispose();
    await engine.settled(id);
    expect(last(notices(store.loaded(id)), 1)).toBe("Stopped.");
    expect(brain.kills).toEqual([id]);
    expect([...brain.listening]).toEqual([]);
    await expect(engine.send({ threadId: id, text: "more", source: "desktop" })).rejects.toThrow(/restarting/);
  });
});
