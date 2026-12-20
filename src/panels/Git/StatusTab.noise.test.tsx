// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { NoiseScan, Stash, StatusEntry } from "../../ipc/git";

vi.mock("../../ipc/git", () => ({ gitFileDiff: () => Promise.resolve("") }));

import StatusTab, { type NoiseState } from "./StatusTab";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
// jsdom has none; the list scrolls its lead row into view.
Element.prototype.scrollIntoView ??= () => {};

const entry = (path: string, untracked = false): StatusEntry => ({ path, index: untracked ? "?" : " ", worktree: untracked ? "?" : "M", untracked, conflicted: false });
const status = [entry("Assets/Fonts/Inter SDF.asset"), entry("Assets/UI/ui_atlas_3.asset", true), entry("Assets/Scripts/Game.cs")];
const stashes: Stash[] = [
  { reference: "stash@{0}", message: "On main: work" },
  { reference: "stash@{1}", message: "On main: fonts" },
];
const scan: NoiseScan = {
  patterns: ["*SDF*.asset", "*_atlas_*.asset"],
  hasNote: true,
  noise: [
    { path: "Assets/Fonts/Inter SDF.asset", untracked: false, added: 1, removed: 0, before: 10, after: 24, lfs: false },
    { path: "Assets/UI/ui_atlas_3.asset", untracked: true, added: null, removed: null, before: null, after: 2048, lfs: false },
  ],
  held: [],
  others: 1,
};

let host: HTMLDivElement;
let root: Root;
const noop = () => {};

function render(noise: NoiseState | null, on: { restore?: (p: string[]) => void; back?: () => void; setup?: () => void } = {}) {
  act(() =>
    root.render(
      <StatusTab
        repoRoot="A:/twr"
        orientation="wide"
        actions={{} as never}
        status={status}
        stashes={stashes}
        head={null}
        hasUpstream={false}
        committedAt={0}
        onCommit={noop}
        busy={false}
        onStage={noop}
        onUnstage={noop}
        onDiscard={noop}
        onStashPush={noop}
        onStashPop={noop}
        onStashDrop={noop}
        onStageHunks={noop}
        onUnstageHunks={noop}
        onDiscardHunks={noop}
        onResolve={noop}
        onMarkResolved={noop}
        command={null}
        onCommandDone={noop}
        noise={noise}
        onNoiseRestore={on.restore ?? noop}
        onNoiseBringBack={on.back ?? noop}
        onNoiseSetup={on.setup ?? noop}
      />,
    ),
  );
}

const buttonNamed = (text: string) => [...host.querySelectorAll("button")].find((b) => b.textContent?.trim() === text);

beforeEach(() => {
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

describe("the working tree's noise group", () => {
  it("takes the noise out of the other groups, folded, with restore all and the stash of only noise marked", () => {
    const restore = vi.fn();
    render({ scan, saved: [], stashes: new Set(["stash@{1}"]) }, { restore });
    const text = host.textContent ?? "";
    // The script stays where it was; the fonts and atlas aren't listed there.
    expect(text).toContain("Game.cs");
    expect(text).not.toContain("Inter SDF.asset");
    expect(text).toMatch(/noise\s*2/);
    expect(host.querySelectorAll('[title="only editor noise is in this stash: look (right-click, show), then drop it"]')).toHaveLength(1);
    act(() => buttonNamed("restore all")!.click());
    expect(restore).toHaveBeenCalledWith(["Assets/Fonts/Inter SDF.asset", "Assets/UI/ui_atlas_3.asset"]);
  });

  it("unfolded, says each file's change, what's held and what can come back", () => {
    const back = vi.fn();
    const held = { ...scan, held: [{ ...scan.noise[0], path: "Assets/Fonts/Bold SDF.asset", held: "staged" }] };
    const saved = [{ id: "1-a", repo: "A:/twr", at: 1_797_000_000, files: [scan.noise[0]] }];
    render({ scan: held, saved, stashes: new Set() }, { back });
    // Folded at first: the head (the restore button's row) unfolds it.
    expect(host.textContent).not.toContain("+1 −0");
    act(() => buttonNamed("restore all")!.parentElement!.click());
    const text = host.textContent ?? "";
    expect(text).toContain("+1 −0 · 10 B → 24 B");
    expect(text).toContain("new · 2.0 KB");
    expect(text).toContain("staged · +1 −0");
    act(() => buttonNamed("bring back")!.click());
    expect(back).toHaveBeenCalledWith(saved[0]);
  });

  it("offers to set the patterns up when the project has no noise note", () => {
    const setup = vi.fn();
    render({ scan: { ...scan, hasNote: false, noise: [] }, saved: [], stashes: new Set() }, { setup });
    expect(host.textContent).toContain("editor noise isn't set up for this project");
    act(() => buttonNamed("set up…")!.click());
    expect(setup).toHaveBeenCalled();
  });
});
