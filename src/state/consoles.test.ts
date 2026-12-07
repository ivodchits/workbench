import { describe, expect, it, vi } from "vitest";

vi.mock("../ipc/pty", () => ({ ptyLiveList: () => Promise.resolve([]) }));
vi.mock("./registry", () => ({
  applyInstanceUsage: () => {},
  getRegistry: () => ({ projects: [], instances: [{ id: "i1" }, { id: "w9", projectId: "p", workingDir: "C:/slot" }] }),
  updateInstance: () => Promise.resolve(),
}));
vi.mock("./status", () => ({ clearLiveStatus: () => {} }));
vi.mock("./queue", () => ({ cancelQueued: () => {} }));
vi.mock("../panels/terminalPool", () => ({ release: () => {} }));
vi.mock("./headlessFlag", () => ({ isHeadless: () => false }));

import type { Instance } from "../ipc/registry";
import { adoptStrays, getOpenConsoles, openConsole, resumeConsole } from "./consoles";

const inst = { id: "i1", projectId: "p", workingDir: "C:/w", lastSessionId: "s1" } as Instance;
const launchOf = () => getOpenConsoles().find((c) => c.instanceId === "i1")?.launch;

describe("console launches", () => {
  // A resume of the same session again must remount the terminal that spawns it:
  // with the same props it would never acquire a new one (fleet F9.4).
  it("stamps every resume with a new launch, even of the same session", () => {
    resumeConsole(inst, "s1", { background: true });
    const first = launchOf();
    resumeConsole(inst, "s1", { background: true });
    const second = launchOf();
    expect(first).toBeDefined();
    expect(second).not.toBe(first);
    expect(getOpenConsoles().filter((c) => c.instanceId === "i1")).toHaveLength(1);
  });

  it("leaves a live console's launch alone when it is opened again", () => {
    const before = launchOf();
    openConsole(inst, { background: true });
    expect(launchOf()).toBe(before);
  });
});

describe("after a page reload (AM7.4)", () => {
  it("takes back, in the background, a session whose PTY still runs but no layout brought back", () => {
    const live = [
      { instanceId: "w9", cwd: "C:/slot", sessionId: "s9" },
      // Open already, and a PTY that isn't a session's (a shell): left alone.
      { instanceId: "i1", cwd: "C:/w", sessionId: "s1" },
      { instanceId: "shell-1", cwd: "C:/", sessionId: null },
    ];
    expect(adoptStrays(live)).toEqual(["w9"]);
    expect(getOpenConsoles().find((c) => c.instanceId === "w9")).toMatchObject({ status: "running", background: true, sessionId: "s9", focusSeq: 0 });
    expect(adoptStrays(live)).toEqual([]);
  });
});
