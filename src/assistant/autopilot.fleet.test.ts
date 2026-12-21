// An autopilot on a session on another of the user's machines: Duck at the desktop
// (the main) runs a session on the laptop through the fleet's port, as one here.
// The two Workbenches are wired back to back over the remote port's messages.

import { afterEach, describe, expect, it } from "vitest";

import { createAutopilot, type AutopilotManager, type Review } from "./autopilot";
import { fakePort, project, session, toolCtx, type FakePort } from "./fakePort.test-util";
import type { SessionPhase, SessionRef } from "./port";
import { createFleetPort } from "./port.fleet";
import { createRemotePort, serveWorkbench, type RemotePort } from "./port.remote";
import { autopilotStatus, pauseAutopilot, resumeAutopilot, startAutopilot, stopAutopilot } from "./tools/autopilot";

const PLAN = `# The plan

## Steps

### Step A1 — Core
Build the core.

### Step A2 — Tools
Build the tools.
`;

const review = (v: Partial<Review> = {}): Review => ({
  verdict: "continue",
  finished: true,
  stepId: "A1",
  nextStepId: "A2",
  summary: "Built the core.",
  reason: "The step is done.",
  question: null,
  compact: false,
  compactReason: "",
  compactFocus: null,
  nextPrompt: null,
  decisions: [],
  failed: false,
  missed: [],
  news: null,
  stepDone: null,
  ...v,
});

const tick = () => new Promise((r) => setTimeout(r, 0));
const flush = async () => {
  for (let i = 0; i < 10; i++) await tick();
};

let stops: (() => void)[] = [];
afterEach(() => {
  stops.forEach((s) => s());
  stops = [];
});

function fleet(opts: { phase?: SessionPhase; files?: Record<string, string>; callMs?: number } = {}) {
  const here = session({ id: "d1", projectId: "pd", title: "1", workingDir: "C:/src/demiurge" });
  const there = session({ id: "776501c8", projectId: "pl", title: "1", phase: opts.phase ?? "working", workingDir: "D:/code/demiurge" });
  const desktop = fakePort({ projects: [project({ id: "pd", name: "demiurge", rootPath: "C:/src/demiurge" })], sessions: [here], transcripts: { d1: [] } });
  const laptop = fakePort({
    projects: [project({ id: "pl", name: "demiurge", rootPath: "D:/code/demiurge" })],
    sessions: [there],
    transcripts: { "776501c8": [] },
    files: opts.files ?? { "D:/code/demiurge/docs/plans/Phase_11.md": PLAN },
  });
  let remote: RemotePort | null = null;
  const port = createFleetPort(desktop, () => "igor-desktop", () => (remote ? [remote] : []));
  const served = serveWorkbench(laptop, "igor_proart", (msg) => queueMicrotask(() => remote?.receive(msg)), 60_000);
  stops.push(() => served.stop());
  remote = createRemotePort("L", "igor_proart", (msg) => queueMicrotask(() => served.receive(msg)), (n, a) => port.dispatch(n, a), opts.callMs);
  const reviews: Review[] = [];
  const told: string[] = [];
  const ap: AutopilotManager = createAutopilot({
    port,
    backend: { put: async () => {}, list: async () => [], remove: async () => {} },
    call: async () => (reviews.shift() ?? review()) as never,
    // Only Duck's own plans are read here: the user's is the laptop's.
    readFile: async (path) => {
      throw new Error(`no file ${path} on the desktop`);
    },
    tell: (_t, text) => void told.push(text),
    notice: () => {},
    settleMs: 0,
    every: () => () => {},
  });
  stops.push(() => ap.dispose());
  const ctx = toolCtx(port);
  ctx.autopilot = ap;
  /** The laptop's session changes phase (its state goes over first). */
  const setPhase = (p: SessionPhase) => {
    const s = laptop.listSessions().find((x) => x.id === "776501c8") as SessionRef;
    const prev = s.phase;
    s.phase = p;
    laptop.phase(s.id, p, prev);
  };
  return { port, desktop, laptop, ap, ctx, reviews, told, setPhase };
}

const callsOf = (p: FakePort, name: string) => p.calls.filter((c) => c.name === name).map((c) => c.args);

describe("autopilot on another machine's session", () => {
  it("starts on the laptop's session by name@machine, reading the plan there", async () => {
    const { ctx, laptop, desktop } = fleet();
    await flush();
    const input = startAutopilot.schema.parse({
      session: "1",
      project: "demiurge@igor_proart",
      plan: "docs/plans/Phase_11.md",
      until_done: true,
      compact: "always",
    });
    const out = (await startAutopilot.run(input, ctx)) as Record<string, unknown>;
    expect(out).toMatchObject({ id: "776501c8", state: "running", plan: "D:/code/demiurge/docs/plans/Phase_11.md" });
    expect(callsOf(laptop, "readSessionFile")).toEqual([["776501c8", "D:/code/demiurge/docs/plans/Phase_11.md"]]);
    expect(callsOf(desktop, "readSessionFile")).toEqual([]);
  });

  it("starts by the bare id, and is queried, paused, resumed and stopped there", async () => {
    const { ctx } = fleet();
    await flush();
    const ref = { session: "776501c8" };
    await startAutopilot.run(startAutopilot.schema.parse({ ...ref, plan: "D:/code/demiurge/docs/plans/Phase_11.md" }), ctx);
    expect(await autopilotStatus.run(autopilotStatus.schema.parse({ ...ref, project: "demiurge@igor_proart" }), ctx)).toMatchObject({ state: "running" });
    expect(await pauseAutopilot.run(pauseAutopilot.schema.parse(ref), ctx)).toMatchObject({ state: "paused" });
    expect(await resumeAutopilot.run(resumeAutopilot.schema.parse(ref), ctx)).toMatchObject({ state: "running" });
    expect(await stopAutopilot.run(stopAutopilot.schema.parse(ref), ctx)).toMatchObject({ state: "stopped" });
  });

  it("reviews the laptop's turn and sends the next prompt there", async () => {
    const { ctx, laptop, desktop, setPhase } = fleet();
    await flush();
    await startAutopilot.run(startAutopilot.schema.parse({ session: "776501c8", plan: "docs/plans/Phase_11.md", until_done: true }), ctx);
    setPhase("done");
    await flush();
    // The transcript and the plan were read on the laptop, and the prompt went there.
    expect(laptop.reads).toBeGreaterThan(0);
    expect(callsOf(laptop, "readSessionFile").length).toBeGreaterThanOrEqual(2);
    expect(callsOf(laptop, "sendPrompt")).toEqual([["776501c8", "continue the implementation"]]);
    expect(callsOf(desktop, "sendPrompt")).toEqual([]);
  });

  it("compacts the laptop's session there when the policy says so", async () => {
    const { ctx, laptop, setPhase } = fleet();
    await flush();
    await startAutopilot.run(startAutopilot.schema.parse({ session: "776501c8", plan: "docs/plans/Phase_11.md", compact: "always" }), ctx);
    setPhase("done");
    await flush();
    expect(callsOf(laptop, "compactSession").map((a) => a[0])).toEqual(["776501c8"]);
  });

  it("waits for the laptop's compaction longer than a call's usual time", async () => {
    // A call's usual wait is 20 ms here; the compaction takes 150. Timed out at 20,
    // it would wait 30 s to retry and send nothing meanwhile.
    const { ctx, laptop, ap, setPhase } = fleet({ callMs: 20 });
    const compact = laptop.compactSession.bind(laptop);
    laptop.compactSession = (id, focus) => compact(id, focus).then(() => new Promise((r) => setTimeout(r, 150)));
    await flush();
    await startAutopilot.run(startAutopilot.schema.parse({ session: "776501c8", plan: "docs/plans/Phase_11.md", compact: "always" }), ctx);
    setPhase("done");
    await flush();
    await new Promise((r) => setTimeout(r, 250));
    await flush();
    expect(ap.get("776501c8")).toMatchObject({ state: "running" });
    expect(callsOf(laptop, "compactSession")).toHaveLength(1);
    expect(callsOf(laptop, "sendPrompt")).toHaveLength(1);
  });

  it("says plainly when the plan isn't on the session's machine", async () => {
    const { ctx } = fleet({ files: {} });
    await flush();
    await expect(
      startAutopilot.run(startAutopilot.schema.parse({ session: "776501c8", plan: "docs/missing.md" }), ctx),
    ).rejects.toThrow(/The plan can't be read: no file D:\/code\/demiurge\/docs\/missing\.md \(on igor_proart\)/);
  });

  it("names the other machine's build when it can't send files", async () => {
    const local = fakePort({ projects: [], sessions: [] });
    const old: RemotePort = {
      id: "L",
      name: "igor_proart",
      closed: false,
      projects: () => [],
      sessions: () => [session({ id: "x", projectId: "pl" })],
      promptPending: () => false,
      call: async (method) => {
        throw new Error(`${method} only runs on its own machine`);
      },
      sendPrompt: async () => "sent",
      receive: () => {},
      close: () => {},
    };
    const port = createFleetPort(local, () => "igor-desktop", () => [old]);
    await expect(port.readSessionFile("x", "D:/plan.md")).rejects.toThrow(/igor_proart's Workbench can't send files yet/);
  });
});
