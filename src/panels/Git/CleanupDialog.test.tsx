// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { CleanupScan } from "../../ipc/git";

const h = vi.hoisted(() => ({
  scans: {} as Record<string, CleanupScan>,
  apply: vi.fn(),
  restore: vi.fn(),
  scanned: [] as { root: string; inUse: string[] }[],
}));

vi.mock("../../ipc/git", () => ({
  gitCleanupScan: (root: string, inUse: string[]) => {
    h.scanned.push({ root, inUse });
    return Promise.resolve(h.scans[root]);
  },
  gitCleanupApply: h.apply,
  gitCleanupRestore: h.restore,
}));
vi.mock("../../state/registry", () => ({
  getRegistry: () => ({
    instances: [{ workingDir: "A:/neon-wt" }],
    projects: [
      { rootPath: "A:/neon", name: "Neon", remoteSshDest: null },
      { rootPath: "A:/twr", name: "TinyWizard", remoteSshDest: null },
      { rootPath: "A:/far", name: "Far", remoteSshDest: "box" },
    ],
  }),
}));
vi.mock("../InstanceManager/Modal", () => ({
  default: ({ title, children }: { title: string; children: React.ReactNode }) => (
    <div>
      <h1>{title}</h1>
      {children}
    </div>
  ),
}));

import CleanupDialog from "./CleanupDialog";

const neon = (): CleanupScan => ({
  base: "main",
  branches: [
    { name: "agent/1", reason: "merged", ticked: true, short: "a1", subject: "x", date: 0, lost: [], lostCount: 0 },
    { name: "fix", reason: "gone", ticked: false, short: "b2", subject: "y", date: 0, lost: ["b2 squashed"], lostCount: 1 },
  ],
  worktrees: [],
  unpushed: [{ branch: "topic", ahead: 2, upstream: null }],
  stashes: [],
  removed: [{ name: "agent/0", sha: "abcdef123", at: 0 }],
});

let root: Root;
let el: HTMLDivElement;
const flush = () => act(() => new Promise((r) => setTimeout(r, 0)));
const button = (text: string) => [...el.querySelectorAll("button")].find((b) => b.textContent?.includes(text))!;

beforeEach(() => {
  h.scans = { "A:/neon": neon(), "A:/twr": { ...neon(), branches: [], removed: [], unpushed: [] } };
  h.scanned = [];
  h.apply.mockReset().mockResolvedValue({ done: ["deleted branch agent/1"], failed: [] });
  h.restore.mockReset().mockResolvedValue("brought back agent/0 at abcdef1");
  el = document.createElement("div");
  document.body.appendChild(el);
  root = createRoot(el);
});
afterEach(() => {
  act(() => root.unmount());
  el.remove();
});

describe("CleanupDialog", () => {
  it("ticks merged, shows what a gone branch would lose, and removes the ticked", async () => {
    const changed = vi.fn();
    act(() => root.render(<CleanupDialog repoRoot="A:/neon" name="Neon" onClose={() => {}} onChanged={changed} />));
    await flush();
    const boxes = [...el.querySelectorAll<HTMLInputElement>("input[type=checkbox]")];
    expect(boxes.map((b) => b.checked)).toEqual([true, false]);
    expect(el.textContent).toContain("would lose 1 commit");
    expect(el.textContent).toContain("b2 squashed");
    expect(el.textContent).toContain("2 commits on no remote");
    expect(h.scanned[0].inUse).toEqual(["A:/neon-wt"]);
    // Other projects with nothing to clean or push get no line; remote ones aren't read.
    expect(el.textContent).not.toContain("TinyWizard");
    expect(h.scanned.some((s) => s.root === "A:/far")).toBe(false);

    await act(async () => button("remove 1").click());
    await flush();
    expect(h.apply).toHaveBeenCalledWith("A:/neon", ["A:/neon-wt"], ["agent/1"], []);
    expect(changed).toHaveBeenCalled();
    expect(el.textContent).toContain("deleted branch agent/1");
  });

  it("brings a removed branch back", async () => {
    act(() => root.render(<CleanupDialog repoRoot="A:/neon" name="Neon" onClose={() => {}} onChanged={() => {}} />));
    await flush();
    await act(async () => button("bring back").click());
    await flush();
    expect(h.restore).toHaveBeenCalledWith("A:/neon", "agent/0");
    expect(el.textContent).toContain("brought back agent/0");
  });

  it("lists another project with something to clean, and opens it", async () => {
    h.scans["A:/twr"] = neon();
    act(() => root.render(<CleanupDialog repoRoot="A:/neon" name="Neon" onClose={() => {}} onChanged={() => {}} />));
    await flush();
    expect(el.textContent).toContain("TinyWizard · 2 branches to clean · 1 branch unpushed");
    await act(async () => button("TinyWizard").click());
    await flush();
    expect(el.querySelector("h1")?.textContent).toBe("Clean up · TinyWizard");
    expect(el.textContent).toContain("back to Neon");
  });
});
