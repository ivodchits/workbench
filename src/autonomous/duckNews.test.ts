// AM6.3: a run's news is Duck's news: each decision once as it's put (with its own
// push already gone), taken back when it's answered, and the run's end.

import { describe, expect, it } from "vitest";

import { decisionNews, reportNews, runNews, type RunNews } from "./duckNews";
import { fakeRunBackend } from "./fakeBackend.test-util";
import { createRunStore } from "./store";

describe("a run's news through Duck", () => {
  it("tells each decision once, takes it back when answered, and tells the run's end", async () => {
    const backend = fakeRunBackend();
    const store = createRunStore(backend, () => backend.clock.now);
    const added: RunNews[] = [];
    const answered: string[] = [];
    const stop = runNews(store, { add: (n) => added.push(n), answered: (k) => answered.push(k) }, (r) => (r.projectId === "p1" ? "Workbench" : null));
    const r = await store.start("p1", "Fix the save bug", false);
    const d = await store.ask({ runId: r.id, kind: "worker_question", question: "Keep the old format?", options: [{ label: "yes" }], defaultOption: "yes" });
    // It changes after it's put (its media): told once.
    await store.setDecisionMedia(d.id, []);
    expect(added).toEqual([{ level: "needs_you", text: "The Workbench run needs you. A worker asks: Keep the old format?", key: `auto:${d.id}`, pushed: true }]);
    await store.answer(d.id, "yes");
    expect(answered).toEqual([`auto:${d.id}`]);

    await store.post({ runId: r.id, kind: "report", author: "orchestrator", body: "# Report\nAll landed." });
    await store.post({ runId: r.id, kind: "report", author: "system", body: "Again." });
    expect(added[1]).toEqual({ level: "report", text: "The Workbench run is over; its report is in the run's feed.", key: `auto-report:${r.id}` });
    expect(added).toHaveLength(2);

    // A run that's off asks nothing aloud; after stop, nothing at all.
    await store.act(r.id, "off");
    const other = await store.start("p2", "Make the level", false);
    stop();
    await store.ask({ runId: other.id, kind: "ask", question: "Which level?", options: [] });
    expect(added).toHaveLength(2);
  });

  it("words the headline by who asks, and cuts a long question", () => {
    expect(decisionNews({ kind: "next_task", question: "Which task next?" }, null)).toBe("The autonomous run needs you. It asks: Which task next?");
    const long = decisionNews({ kind: "ask", question: `${"word ".repeat(60)}\n\nend` }, "Game");
    expect(long.length).toBeLessThan(220);
    expect(long.endsWith("…")).toBe(true);
    expect(reportNews("Game")).toBe("The Game run is over; its report is in the run's feed.");
  });
});
