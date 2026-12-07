// AM7.5: what you attach to a decision's answer (pasted, dropped or drawn) goes to
// the orchestrator with it, and a drawing becomes a file only when there's one.

import { describe, expect, it } from "vitest";

import { Sketch } from "../sketch/model";
import { sketchFile } from "../sketch/file";
import { fakeRunBackend } from "./fakeBackend.test-util";
import { eventFiles } from "./inbox";
import { eventText } from "./pump";
import { createRunStore } from "./store";

const shot = { id: "f1", name: "sketch-1.png", mime: "image/png", path: "/att/f1.png", size: 10, thumb: null };

describe("an answer with files (AM7.5)", () => {
  it("is posted with them, and its event shows them to the orchestrator", async () => {
    const backend = fakeRunBackend();
    const store = createRunStore(backend, () => backend.clock.now);
    const run = await store.start("p1", "Build the menu", false);
    const d = await store.ask({ runId: run.id, kind: "ask", question: "Which layout?", options: [{ label: "grid" }], defaultOption: null });
    await store.answer(d.id, "like this drawing", "you", [shot]);
    const posts = await store.posts(run.id, null, 10);
    expect(posts.find((p) => p.kind === "decision")).toMatchObject({ body: "Which layout?\n→ like this drawing", media: [shot] });
    const ev = (await store.inbox(run.id)).find((e) => e.kind === "answer")!;
    expect(eventFiles(ev.kind, ev.data).map((f) => f.id)).toEqual(["f1"]);
    const text = eventText(ev, [], [{ ...d, state: "answered" }]);
    expect(text).toContain('Attached to the answer (the worker gets them only through send_to_worker\'s files');
    expect(text).toContain('- f1 "sketch-1.png" (image/png)');
    // Without files, nothing is added.
    const d2 = await store.ask({ runId: run.id, kind: "ask", question: "Colour?", options: [], defaultOption: null });
    await store.answer(d2.id, "blue");
    const ev2 = (await store.inbox(run.id)).filter((e) => e.kind === "answer").pop()!;
    expect(eventFiles(ev2.kind, ev2.data)).toEqual([]);
    expect(eventText(ev2, [], [{ ...d2, state: "answered" }])).not.toContain("Attached");
  });

  it("gets no file from an empty drawing", async () => {
    expect(await sketchFile(new Sketch())).toBeNull();
  });
});
