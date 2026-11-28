import { describe, expect, it, vi } from "vitest";

vi.mock("../ipc/pty", () => ({ ptyLiveList: () => Promise.resolve([]) }));
vi.mock("./registry", () => ({
  applyInstanceUsage: () => {},
  getRegistry: () => ({ projects: [], instances: [] }),
  updateInstance: () => Promise.resolve(),
}));
vi.mock("./status", () => ({ clearLiveStatus: () => {} }));
vi.mock("./queue", () => ({ cancelQueued: () => {} }));
vi.mock("../panels/terminalPool", () => ({ release: () => {} }));
vi.mock("./headlessFlag", () => ({ isHeadless: () => false }));

import type { Instance } from "../ipc/registry";
import { getOpenConsoles, openConsole, resumeConsole } from "./consoles";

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
