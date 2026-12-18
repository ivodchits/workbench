import { beforeEach, describe, expect, it, vi } from "vitest";

const LEVELS = ["low", "medium", "high", "xhigh", "max"];
/** A fake Claude Code: the slider (null when closed) and what was done with it. */
const tui = { at: null as number | null, top: 4, applied: [] as string[], keys: [] as string[], phase: "done" };
const update = vi.fn<(...args: unknown[]) => Promise<void>>(() => Promise.resolve());

const WIDE = (at: number) => [
  "▔".repeat(50),
  "  Effort",
  "    Faster                             Smarter",
  `    ${"─".repeat([1, 10, 20, 30, 40][at])}▲${"─".repeat(5)}`,
  "    low     medium     high     xhigh      max",
  "                  Ultracode  off",
  "                  tab to toggle",
  "  ←/→ to adjust · s to use this session only ·",
  "  enter to save · esc to cancel",
];

vi.mock("../ipc/pty", () => ({
  ENTER_KEY: new Uint8Array([13]),
  INTERRUPT_KEY: new Uint8Array([27]),
  ptyWrite: (_: string, b: Uint8Array) => {
    const key = new TextDecoder().decode(b);
    tui.keys.push(key);
    if (tui.at !== null) {
      if (key === "\x1b[C") tui.at = Math.min(tui.top, tui.at + 1);
      else if (key === "\x1b[D") tui.at = Math.max(0, tui.at - 1);
      else {
        if (key === "s") tui.applied.push(LEVELS[tui.at]);
        tui.at = null;
      }
    }
    return Promise.resolve();
  },
}));
vi.mock("../ipc/hooks", () => ({ onHookEvent: () => Promise.resolve(() => {}) }));
vi.mock("../panels/terminalPool", () => ({
  readScreen: () => (tui.at === null ? ["─".repeat(40), "❯ ", "─".repeat(40)] : WIDE(tui.at)),
  submitPrompt: (_: string, text: string) => {
    tui.keys.push(text);
    if (text === "/effort") tui.at = 1;
  },
}));
vi.mock("./headless", () => ({ isHeadless: () => false, sendHeadless: vi.fn() }));
vi.mock("./registry", () => ({ updateInstance: (...a: unknown[]) => update(...a) }));
vi.mock("./status", () => ({
  getLiveStatuses: () => new Map([["i", { phase: tui.phase, compacting: false }]]),
  onStatusTransition: () => () => {},
  onCompactionEnd: () => () => {},
}));

const { readSlider, switchEffort } = await import("./effort");
const { typePrompt } = await import("./promptOutbox");

beforeEach(() => {
  Object.assign(tui, { at: null, top: 4, applied: [], keys: [], phase: "done" });
  update.mockClear();
});

describe("readSlider", () => {
  it("reads the level under the marker", () => {
    LEVELS.forEach((level, i) => expect(readSlider(WIDE(i))).toEqual({ level, sessionOnly: true }));
  });

  it("reads the narrow layout, its footer wrapped", () => {
    const narrow = ["  Effort", "            ‹ medium ›", "          Ultracode  off", "  ←/→ to adjust · s to use this", "  session only · enter to save ·"];
    expect(readSlider(narrow)).toEqual({ level: "medium", sessionOnly: true });
  });

  it("is null for anything else, the model picker included", () => {
    expect(readSlider(["❯ /effort"])).toBeNull();
    expect(readSlider(["  ◐ Medium effort (default) ←/→ to adjust", "  s to use this session only"])).toBeNull();
  });
});

describe("switchEffort", () => {
  it.each(["low", "medium", "max"] as const)("applies %s for the session only, and keeps it for a resume", async (level) => {
    expect(await switchEffort("i", level)).toEqual({ ok: true });
    expect(tui.applied).toEqual([level]);
    expect(tui.keys).not.toContain("\r"); // Enter would save it as the default
    expect(update).toHaveBeenCalledWith("i", { effort: level });
  });

  it("cancels when the model doesn't have the level", async () => {
    tui.top = 2;
    expect((await switchEffort("i", "max")).ok).toBe(false);
    expect(tui.applied).toEqual([]);
    expect(tui.at).toBeNull();
    expect(update).not.toHaveBeenCalled();
  });

  it("types nothing into a session waiting on you", async () => {
    tui.phase = "needs_you";
    expect((await switchEffort("i", "high")).ok).toBe(false);
    expect(tui.keys).toEqual([]);
  });

  it("holds a prompt back until the slider is closed", async () => {
    const done = switchEffort("i", "xhigh");
    void typePrompt("i", "hello", true);
    await done;
    await vi.waitFor(() => expect(tui.keys).toContain("hello"));
    expect(tui.keys.indexOf("hello")).toBeGreaterThan(tui.keys.indexOf("s"));
  });
});
