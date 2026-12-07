import { describe, expect, it } from "vitest";

import type { RemoteProject, RemoteRun } from "../remote/protocol";
import { peerId } from "./fleet";
import { orchestratorMood, orchestratorTip, runToShow, startable } from "./orchestrator";

const run = (over: Partial<RemoteRun> = {}): RemoteRun => ({
  id: "r1",
  projectId: "p1",
  state: "running",
  title: "Fix the save bug",
  decisions: 0,
  working: 1,
  queued: 0,
  landed: 0,
  lastPost: 0,
  ...over,
});

const project = (id: string, name: string, lastCommitAt: number | null = null): RemoteProject => ({
  id,
  name,
  group: null,
  remote: false,
  lastCommitAt,
  commitsToday: null,
});

describe("the orchestrator in the office (AM7.8)", () => {
  it("stands about with no run, directs a run working, holds up a ? when one needs you", () => {
    expect(orchestratorMood([])).toEqual({ anim: "idle", bubble: null });
    expect(orchestratorMood([run({ state: "paused" })])).toEqual({ anim: "idle", bubble: null });
    expect(orchestratorMood([run()])).toEqual({ anim: "teach", bubble: null });
    expect(orchestratorMood([run({ state: "finishing" })])).toEqual({ anim: "teach", bubble: null });
    // A decision in any run, even a stopped one, comes first.
    expect(orchestratorMood([run(), run({ id: "r2", state: "paused", decisions: 2 })])).toEqual({ anim: "ask", bubble: "?" });
  });

  it("says in his tooltip what each run is doing and what waits for you", () => {
    const name = (id: string) => (id === "p1" ? "Workbench" : "Game");
    expect(orchestratorTip("Conrad", [], name)).toEqual(["Conrad, the orchestrator", "no run on · click to start one"]);
    expect(orchestratorTip("Conrad", [run({ queued: 3, decisions: 1 }), run({ id: "r2", projectId: "p2", state: "paused", working: 0 })], name)).toEqual([
      "Conrad, the orchestrator",
      "Workbench · running · 1 to decide",
      "Game · stopped",
      "click: the control rooms",
    ]);
  });

  it("offers this machine's projects with no run on, not a tutor's, the latest committed first", () => {
    const projects = [project("p1", "Workbench", 100), project("p2", "Game", 300), project("p3", "spanish-lessons", 500), project("p4", "Alpha"), project(peerId("laptop", "p9"), "Laptop's")];
    const offer = startable(projects, [run({ projectId: "p1" })], (id) => id === "p3");
    expect(offer.map((p) => p.name)).toEqual(["Game", "Alpha"]);
  });

  it("opens on the run you were looking at, else one that needs you, else the newest", () => {
    const a = run({ id: "a" });
    const b = run({ id: "b", decisions: 1 });
    expect(runToShow([], null)).toBeNull();
    expect(runToShow([a, b], null)?.id).toBe("b");
    expect(runToShow([a, b], "a")?.id).toBe("a");
    expect(runToShow([a], "gone")?.id).toBe("a");
  });
});
