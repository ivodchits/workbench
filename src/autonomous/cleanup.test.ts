// AM6.5: cleaning up after a run. Its slots go on every machine it used, unless
// their work didn't land (the real check is `clear_slot`, tested in Rust on
// scratch repos); a machine that was off is cleaned when it connects.

import { describe, expect, it } from "vitest";

import { fakePort, project } from "../assistant/fakePort.test-util";
import type { RunMachines } from "./away";
import { cleanUpRun, runSlots, type CleanupDeps } from "./cleanup";
import { fakeRunBackend } from "./fakeBackend.test-util";
import { REPORT } from "./scheduler";
import { createRunStore } from "./store";

const HOME = project({ id: "pd", name: "Game", rootPath: "C:/w/game", gitRemote: "github.com/me/game" });
const LAPTOP_GAME = project({ id: "pl", name: "game", rootPath: "D:/code/game", gitRemote: "github.com/me/game" });

async function setup() {
  const backend = fakeRunBackend();
  const store = createRunStore(backend, () => backend.clock.now);
  const home = fakePort({ projects: [HOME], branches: { pd: { main: "h2" } }, keptSlots: { "pd/game-slot-2": '1 commit on agent/r-b didn\'t land on main' } });
  const laptop = fakePort({ projects: [LAPTOP_GAME], branches: { pl: { main: "l0" } } });
  let on = false;
  const machines: RunMachines = {
    home: () => ({ id: "D", name: "desktop" }),
    connected: () => (on ? [{ id: "L", name: "laptop", projects: laptop.listProjects() }] : []),
    name: (id) => (id === "L" ? "laptop" : null),
    members: () => [{ id: "L", name: "laptop", online: on, canWake: false, projects: null }],
    wake: async () => "sent",
    onChange: () => () => {},
  };
  const of = (pid: string) => (pid === "pl" ? laptop : home);
  const files = new Map<string, string>();
  const deps: CleanupDeps = {
    store,
    machines,
    port: {
      listProjects: () => [HOME, ...(on ? [LAPTOP_GAME] : [])],
      clearSlot: (pid, slot, target, workers) => of(pid).clearSlot(pid, slot, target, workers),
      gitHeads: (pid) => of(pid).gitHeads(pid),
      bundleBranch: (pid, b, have) => of(pid).bundleBranch(pid, b, have),
      fetchBundle: (pid, b, into) => of(pid).fetchBundle(pid, b, into),
    },
    files: {
      read: async (runId, name) => files.get(`${runId}/${name}`) ?? null,
      write: async (runId, name, text) => {
        files.set(`${runId}/${name}`, text);
        return name;
      },
    },
  };
  const run = await store.start("pd", "Make the level", false);
  await store.setSettings(run.id, { target: "main", slots: ["game-slot-1", "game-slot-2"], slotsAway: { L: ["game-slot-1"] } });
  await store.putTask({ runId: run.id, title: "A", source: "brief", state: "landed", session: "w1", slot: "game-slot-1" });
  await store.putTask({ runId: run.id, title: "B", source: "brief", state: "failed", session: "w2", slot: "game-slot-2" });
  await store.putTask({ runId: run.id, title: "C", source: "brief", state: "landed", session: "lw1", slot: "game-slot-1", machine: "L" });
  files.set(`${run.id}/${REPORT}`, "The run is over.\n");
  return { store, run, home, laptop, deps, files, connect: () => (on = true) };
}

describe("cleaning up after a run", () => {
  it("knows every slot it used, by machine", () => {
    expect(runSlots({ slots: ["s1"], slotsAway: { L: ["s1"] } }, [{ machine: null, slot: "s2" }, { machine: "L", slot: "s1" }, { machine: "L", slot: null }])).toEqual({
      "": ["s1", "s2"],
      L: ["s1"],
    });
  });

  it("removes the clean slots at home, keeps the one with unlanded work and says so, and owes the laptop that's off", async () => {
    const s = await setup();
    const text = await cleanUpRun(s.deps, s.run.id);
    expect(text).toBe(
      "Cleaning up: Removed 1 slot: game-slot-1 on desktop.\n\nKept, with work that didn't land or can't be checked:\n- game-slot-2 on desktop: 1 commit on agent/r-b didn't land on main.\n\nlaptop is off: its slot (game-slot-1) is cleaned when it connects.\nNo branch was deleted, and the project's own folder wasn't touched.",
    );
    // The run's own workers' sessions may end with their slot; nobody else's.
    expect(s.home.calls.filter((c) => c.name === "clearSlot").map((c) => c.args)).toEqual([
      ["pd", "game-slot-1", "main", ["w1", "w2", "lw1"]],
      ["pd", "game-slot-2", "main", ["w1", "w2", "lw1"]],
    ]);
    expect(s.store.settings(s.run.id).cleanup).toEqual({ L: ["game-slot-1"] });
    expect(s.files.get(`${s.run.id}/${REPORT}`)).toBe(`The run is over.\n\n## Cleanup\n\n${text}\n`);
    expect((await s.store.posts(s.run.id, null, 10)).slice(-1)[0]).toMatchObject({ kind: "cleanup", body: text });
  });

  it("cleans the laptop when it connects, checking against home's target sent there first", async () => {
    const s = await setup();
    await cleanUpRun(s.deps, s.run.id);
    s.connect();
    const text = await cleanUpRun(s.deps, s.run.id, "L");
    expect(text).toBe("laptop connected; the run's cleanup there. Removed 1 slot: game-slot-1 on laptop.\nNo branch was deleted, and the project's own folder wasn't touched.");
    expect(s.laptop.calls.map((c) => c.name)).toEqual(["gitHeads", "fetchBundle", "clearSlot"]);
    expect(s.laptop.calls.slice(-1)[0]!.args.slice(0, 3)).toEqual(["pl", "game-slot-1", `agent/${s.run.id}-home`]);
    expect(s.store.settings(s.run.id).cleanup).toEqual({});
    // Nothing more is owed.
    expect(await cleanUpRun(s.deps, s.run.id, "L")).toBeNull();
  });

  it("leaves alone a slot a later run works in, when the laptop it waited for connects", async () => {
    const s = await setup();
    await cleanUpRun(s.deps, s.run.id);
    await s.store.act(s.run.id, "off", "you");
    const next = await s.store.start("pd", "Another", false);
    await s.store.putTask({ runId: next.id, title: "X", source: "brief", state: "running", session: "x1", slot: "game-slot-1", machine: "L" });
    s.connect();
    const text = await cleanUpRun(s.deps, s.run.id, "L");
    expect(text).toContain("- game-slot-1 on laptop: another run works in it now.");
    expect(s.laptop.calls.some((c) => c.name === "clearSlot")).toBe(false);
  });
});
