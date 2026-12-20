import { describe, expect, it } from "vitest";

import type { NoiseFile, NoiseScan } from "../../ipc/git";
import { blockedPaths, changeWords, onlyNoise, onlyNoiseLeft } from "./noise";

const file = (path: string, over: Partial<NoiseFile> = {}): NoiseFile => ({
  path,
  untracked: false,
  added: 1,
  removed: 0,
  before: 10,
  after: 24,
  lfs: false,
  ...over,
});
const scan = (noise: string[], over: Partial<NoiseScan> = {}): NoiseScan => ({
  patterns: ["*SDF*.asset"],
  hasNote: true,
  noise: noise.map((p) => file(p)),
  held: [],
  others: 0,
  ...over,
});

describe("the churn guard's words", () => {
  it("reads the files git refused over, tracked and untracked", () => {
    const checkout = [
      "error: Your local changes to the following files would be overwritten by checkout:",
      "\tAssets/Fonts/Inter SDF.asset",
      "\tAssets/Fonts/AvenirNext-Bold.asset",
      "Please commit your changes or stash them before you switch branches.",
      "error: The following untracked working tree files would be overwritten by checkout:",
      "\tAssets/UI/ui_atlas_3.asset",
      "Please move or remove them before you switch branches.",
      "Aborting",
    ].join("\n");
    expect(blockedPaths(checkout)).toEqual(["Assets/Fonts/Inter SDF.asset", "Assets/Fonts/AvenirNext-Bold.asset", "Assets/UI/ui_atlas_3.asset"]);
    expect(blockedPaths("error: Your local changes to the following files would be overwritten by merge:\r\n\ta.asset\r\nAborting")).toEqual([
      "a.asset",
    ]);
    expect(blockedPaths("fatal: couldn't find remote ref main")).toBeNull();
  });

  it("offers a restore only when every blocking file is noise", () => {
    const s = scan(["a SDF.asset", "b SDF.asset"]);
    expect(onlyNoise(["a SDF.asset"], s)).toBe(true);
    expect(onlyNoise(["a SDF.asset", "Game.cs"], s)).toBe(false);
    expect(onlyNoise([], s)).toBe(false);
    expect(onlyNoise(["a SDF.asset"], null)).toBe(false);
  });

  it("calls a turn's leftovers only noise when nothing else changed or is held", () => {
    expect(onlyNoiseLeft(scan(["a SDF.asset"]))).toBe(true);
    expect(onlyNoiseLeft(scan(["a SDF.asset"], { others: 1 }))).toBe(false);
    expect(onlyNoiseLeft(scan(["a SDF.asset"], { held: [file("b SDF.asset", { held: "staged" })] }))).toBe(false);
    expect(onlyNoiseLeft(scan([]))).toBe(false);
  });

  it("says each file's size of change", () => {
    expect(changeWords(file("a"))).toBe("+1 −0 · 10 B → 24 B");
    expect(changeWords(file("a", { added: null, removed: null, before: 2048, after: 3072 }))).toBe("binary · 2.0 KB → 3.0 KB");
    expect(changeWords(file("a", { added: null, removed: null, lfs: true }))).toBe("LFS · 10 B → 24 B");
    expect(changeWords(file("a", { untracked: true, before: null, after: 2048 }))).toBe("new · 2.0 KB");
    expect(changeWords(file("a", { after: null }))).toBe("deleted");
  });
});
