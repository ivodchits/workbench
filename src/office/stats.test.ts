// @vitest-environment jsdom
import { describe, expect, it } from "vitest";

import type { RemoteSnapshot } from "../remote/protocol";
import { showStats } from "./stats";

const snapshot = (tutors?: RemoteSnapshot["tutors"]): RemoteSnapshot => ({
  updatedAt: 0,
  usageLimits: null,
  instances: [],
  projects: [],
  duck: { state: "idle", autopilots: [] },
  created: [],
  ...(tutors && { tutors }),
});

function shown(s: RemoteSnapshot): HTMLElement {
  const root = document.createElement("div");
  showStats(root, { snapshot: s, cost: null, log: [], workedToday: 0, nameOf: () => "" });
  return root;
}

const heads = (root: HTMLElement) => [...root.querySelectorAll("h2")].map((h) => h.textContent);

describe("showStats", () => {
  it("lists the tutors and the manifests turned away", () => {
    const root = shown(
      snapshot({
        found: [
          {
            projectId: "es",
            projectName: "spanish-test",
            manifest: { schema: 1, id: "fernando", name: "Fernando", role: "Spanish teacher", sprite: "fernando", spot: "lounge", sessions: [{ id: "open", label: "Open", prompt: null }], commands: {}, extras: ["word-of-day"], games: [] },
          },
        ],
        problems: [{ projectId: "x", projectName: "broken-test", reason: "sprite: Too small" }],
      }),
    );
    expect(heads(root)).toContain("Tutors");
    const rows = [...root.querySelectorAll(".row")].map((r) => r.textContent);
    expect(rows).toContain("FernandoSpanish teacherspanish-test");
    expect(rows).toContain("broken-testsprite: Too small");
    expect(root.querySelector(".problem")?.textContent).toBe("sprite: Too small");
  });

  it("leaves the section out with no tutors", () => {
    expect(heads(shown(snapshot()))).not.toContain("Tutors");
    expect(heads(shown(snapshot({ found: [], problems: [] })))).not.toContain("Tutors");
  });
});
