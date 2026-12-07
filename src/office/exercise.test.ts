// T2.1: the Exercise panel reads `test`'s result.

import { describe, expect, it } from "vitest";

import { exerciseOk, exerciseReadme, readTestResult, testSummary } from "./exercise";
import { openFilePathOk } from "../remote/protocol";

describe("the Exercise panel (T2.1)", () => {
  it("reads a test run, and says how it went", () => {
    const r = readTestResult({ exercise: "0000-sample", build: "ok", log: "", tests: [{ name: "a", ok: true, detail: "" }, { name: "b", ok: false, detail: "got 1, expected 0" }, { ok: true }, "x"] });
    expect(r?.tests).toEqual([
      { name: "a", ok: true, detail: "" },
      { name: "b", ok: false, detail: "got 1, expected 0" },
      { name: "a test", ok: true, detail: "" },
    ]);
    expect(testSummary(r!)).toBe("2 of 3 tests pass.");
    expect(testSummary({ ...r!, tests: r!.tests.filter((t) => t.ok) })).toBe("All 2 tests pass.");
    expect(testSummary({ exercise: null, build: "error", log: "x", tests: [] })).toBe("It didn't build.");
    expect(testSummary({ exercise: null, build: "ok", log: "", tests: [] })).toBe("It built, but no tests ran.");
    expect(readTestResult({ build: "maybe" })).toBeNull();
    expect(readTestResult("x")).toBeNull();
  });

  it("takes only an exercise name the core would, and opens its README inside the project", () => {
    expect(exerciseOk("0001-hello-by-hand")).toBe(true);
    expect(exerciseOk("a b")).toBe(false);
    expect(exerciseOk("x;rm")).toBe(false);
    expect(exerciseReadme("0001-x")).toBe("exercises/0001-x/README.md");
    expect(openFilePathOk("exercises/0001-x/README.md")).toBe(true);
    for (const bad of ["../x.md", "exercises/../../x", "/etc/x", "C:/x", "a\\b", "", "a//b", "./a"]) expect(openFilePathOk(bad)).toBe(false);
  });
});
