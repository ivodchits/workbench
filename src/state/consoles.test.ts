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
import { adoptStrays, closeConsole, focusConsole, getActiveConsoleId, getOpenConsoles, minimizeConsole, openConsole, resumeConsole } from "./consoles";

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

describe("minimized consoles", () => {
  const two = { id: "m2", projectId: "p", workingDir: "C:/m2", lastSessionId: "s2" } as Instance;
  const two$ = () => getOpenConsoles().find((c) => c.instanceId === "m2");

  it("starts a worker minimized, and a resume in the background keeps it so", () => {
    closeConsole("m2");
    openConsole(two, { background: true, minimized: true });
    expect(two$()?.minimized).toBe(true);
    resumeConsole(two, undefined, { background: true });
    expect(two$()?.minimized).toBe(true);
  });

  it("shows it again when it's opened in front (a rail click) or focused", () => {
    openConsole(two);
    expect(two$()?.minimized).toBeUndefined();
    expect(getActiveConsoleId()).toBe("m2");
    minimizeConsole("m2");
    expect(two$()?.minimized).toBe(true);
    expect(getActiveConsoleId()).not.toBe("m2");
    focusConsole("m2");
    expect(two$()?.minimized).toBeUndefined();
    expect(getActiveConsoleId()).toBe("m2");
  });

  it("drops minimized on a resume in front", () => {
    minimizeConsole("m2");
    resumeConsole(two, "s2");
    expect(two$()?.minimized).toBeUndefined();
  });
});

describe("focus around minimized consoles", () => {
  const a = { id: "fa", projectId: "p", workingDir: "C:/fa" } as Instance;
  const b = { id: "fb", projectId: "p", workingDir: "C:/fb" } as Instance;

  it("never falls to a minimized console when the focused one closes", () => {
    openConsole(a);
    openConsole(b);
    minimizeConsole("fa");
    focusConsole("fb");
    // fa was shown later than anything else but is minimized now.
    getOpenConsoles().forEach((c) => {
      if (c.instanceId !== "fa" && c.instanceId !== "fb") closeConsole(c.instanceId);
    });
    closeConsole("fb");
    expect(getActiveConsoleId()).toBeNull();
  });

  it("relaunches a minimized console minimized, and a shown one in front", async () => {
    const { relaunchOpts } = await import("./consoles");
    expect(relaunchOpts("fa")).toEqual({ background: true, minimized: true });
    focusConsole("fa");
    expect(relaunchOpts("fa")).toEqual({});
  });
});
