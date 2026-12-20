import { describe, expect, it } from "vitest";

import { freshPrompt, nextOpenStep } from "./freshStart";

const PLAN = [
  "## Progress",
  "",
  "- [x] Design review: answered",
  "- [x] N1 Accept, compact, next",
  "- [ ] N2 Fresh context per step",
  "- [x] H2 Global rules",
  "- [ ] I1 What's waiting",
].join("\n");

describe("nextOpenStep", () => {
  it("takes the first open step after the finished one", () => {
    expect(nextOpenStep(PLAN, "N1")).toBe("N2");
    expect(nextOpenStep(PLAN, "N2")).toBe("I1");
  });
  it("falls back to the first open step, and to null with no list", () => {
    expect(nextOpenStep(PLAN, "Z9")).toBe("N2");
    expect(nextOpenStep(PLAN, null)).toBe("N2");
    expect(nextOpenStep("just prose", "N1")).toBeNull();
  });
  it("reads generated plans' numbered steps", () => {
    expect(nextOpenStep("- [x] Step 1: core\n- [ ] Step 2: tools", "1")).toBe("2");
  });
});

describe("freshPrompt", () => {
  it("stands alone with what's known", () => {
    expect(freshPrompt({ plan: "/wb/plan.md", finished: "N1", next: "N2", said: "go on" })).toBe(
      "go on\n\nThe plan is /wb/plan.md. Step N1 is finished. The step to work on now is N2.\n\nThis is a fresh context: check git status first, then read the plan.",
    );
    expect(freshPrompt({ plan: "/wb/plan.md", finished: null, next: null, said: "go on" })).toBe(
      "go on\n\nThe plan is /wb/plan.md. Work on its first open step.\n\nThis is a fresh context: check git status first, then read the plan.",
    );
    expect(freshPrompt({ plan: null, finished: null, next: null, said: "fix the form" })).toBe(
      "fix the form\n\nThis is a fresh context: check git status first.",
    );
  });
});
