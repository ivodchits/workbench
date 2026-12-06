import { describe, expect, it, vi } from "vitest";

import { createSitting, reviewClient, runOn, whenText, type Card, type Grade, type RunCommand, type Scheduled } from "./review";

const card = (id: string): Card => ({ id, front: `front ${id}`, back: `back ${id}`, tags: [] });
const cards = (n: number) => Array.from({ length: n }, (_, i) => card(String(i + 1)));

/** A `grade` that schedules each card `days` out from 2026-12-06 (again: today). */
function grader() {
  const calls: [string, Grade][] = [];
  const grade = vi.fn(async (id: string, g: Grade) => {
    calls.push([id, g]);
    const interval = g === "again" ? 0 : g === "good" ? 3 : 7;
    return { ok: true as const, value: { id, due: `2026-12-${String(6 + interval).padStart(2, "0")}`, interval } satisfies Scheduled };
  });
  return { grade, calls };
}

describe("a sitting", () => {
  it("takes the oldest cards up to its size, or all", () => {
    const { grade } = grader();
    expect(createSitting(cards(48), 10, grade).of).toBe(10);
    expect(createSitting(cards(48), 20, grade).turn?.card.id).toBe("1");
    expect(createSitting(cards(48), null, grade).of).toBe(48);
    expect(createSitting(cards(4), 10, grade).of).toBe(4);
  });

  it("grades each card and ends with how many and what's next due", async () => {
    const { grade, calls } = grader();
    const s = createSitting(cards(5), 3, grade);
    await s.grade("good");
    await s.grade("easy");
    expect(s.at).toBe(3);
    await s.grade("good");
    expect(s.turn).toBeNull();
    expect(calls).toEqual([["1", "good"], ["2", "easy"], ["3", "good"]]);
    expect(s.summary()).toEqual({ reviewed: 3, again: 0, nextDue: "2026-12-09", stillDue: 2 });
  });

  it("brings an Again card back once at the end, without grading it twice", async () => {
    const { grade, calls } = grader();
    const s = createSitting(cards(3), null, grade);
    await s.grade("again");
    expect(s.of).toBe(4);
    await s.grade("good");
    await s.grade("good");
    expect(s.turn).toEqual({ card: card("1"), repeat: true });
    // Whatever's pressed on the repeat, it isn't graded and it doesn't come back again.
    await s.grade("again");
    expect(s.turn).toBeNull();
    expect(s.of).toBe(4);
    expect(calls.map(([id]) => id)).toEqual(["1", "2", "3"]);
    expect(s.summary()).toEqual({ reviewed: 3, again: 1, nextDue: "2026-12-06", stillDue: 0 });
  });

  it("can stop at any card", async () => {
    const { grade } = grader();
    const s = createSitting(cards(20), 10, grade);
    await s.grade("good");
    expect(s.summary()).toEqual({ reviewed: 1, again: 0, nextDue: "2026-12-09", stillDue: 19 });
    expect(createSitting(cards(20), 10, grade).summary()).toEqual({ reviewed: 0, again: 0, nextDue: null, stillDue: 20 });
  });

  it("keeps the card up when grading fails, and grades one at a time", async () => {
    let fail = true;
    const grade = vi.fn(async (id: string) => (fail ? { ok: false as const, error: "srs.py failed" } : { ok: true as const, value: { id, due: "2026-12-07", interval: 1 } }));
    const s = createSitting(cards(2), null, grade);
    expect(await s.grade("good")).toEqual({ ok: false, error: "srs.py failed" });
    expect(s.turn?.card.id).toBe("1");
    fail = false;
    const [a, b] = await Promise.all([s.grade("good"), s.grade("good")]);
    expect(a.ok).toBe(true);
    expect(b.ok).toBe(false);
    expect(grade).toHaveBeenCalledTimes(2);
    expect(s.turn?.card.id).toBe("2");
  });
});

describe("the review client", () => {
  it("runs `due` and `grade` by name for its tutor and checks their shapes", async () => {
    const run = vi.fn<RunCommand>(async (_tutor, command) =>
      command === "due"
        ? { ok: true, value: { cards: [{ id: 7, front: "la mano", back: "hand", tags: ["body"] }, { id: "b", front: "f", back: "b" }] } }
        : { ok: true, value: { id: "7", due: "2026-12-09", interval: 3 } },
    );
    const client = reviewClient("fernando", run);
    expect(await client.due()).toEqual({
      ok: true,
      value: [
        { id: "7", front: "la mano", back: "hand", tags: ["body"] },
        { id: "b", front: "f", back: "b", tags: [] },
      ],
    });
    expect(await client.grade("7", "easy")).toEqual({ ok: true, value: { id: "7", due: "2026-12-09", interval: 3 } });
    expect(run.mock.calls).toEqual([
      ["fernando", "due", {}],
      ["fernando", "grade", { id: "7", grade: "easy" }],
    ]);
  });

  it("refuses output in the wrong shape, and passes errors on", async () => {
    const answer = (value: unknown): RunCommand => async () => ({ ok: true, value });
    expect((await reviewClient("t", answer({ cards: [{ id: 1 }] })).due()).ok).toBe(false);
    expect((await reviewClient("t", answer([])).due()).ok).toBe(false);
    expect((await reviewClient("t", answer({ id: "1" })).grade("1", "good")).ok).toBe(false);
    const down: RunCommand = async () => ({ ok: false, error: "no such tutor" });
    expect(await reviewClient("t", down).due()).toEqual({ ok: false, error: "no such tutor" });
  });

  it("posts to the tutor endpoint over the link, and reads its errors", async () => {
    const request = vi.fn<(path: string, init?: RequestInit) => Promise<Response | null>>(async () => Response.json({ cards: [] }));
    const run = runOn({ request });
    expect(await run("fernando", "due", {})).toEqual({ ok: true, value: { cards: [] } });
    const [path, init] = request.mock.calls[0];
    expect(path).toBe("tutor/run");
    expect(init?.method).toBe("POST");
    expect(JSON.parse(String(init?.body))).toEqual({ tutor: "fernando", command: "due", args: {} });

    request.mockResolvedValueOnce(Response.json({ error: "unknown command" }, { status: 400 }));
    expect(await run("fernando", "nope", {})).toEqual({ ok: false, error: "unknown command" });
    request.mockResolvedValueOnce(new Response("timed out", { status: 504 }));
    expect(await run("fernando", "due", {})).toEqual({ ok: false, error: "timed out" });
    request.mockResolvedValueOnce(new Response("not json"));
    expect((await run("fernando", "due", {})).ok).toBe(false);
    request.mockResolvedValueOnce(null);
    expect(await run("fernando", "due", {})).toEqual({ ok: false, error: "Workbench can't be reached" });
  });
});

describe("a due date for people", () => {
  const now = new Date(2026, 11, 6, 15, 0);
  it("says today, tomorrow or how many days", () => {
    expect(whenText("2026-12-06", now)).toBe("today");
    expect(whenText("2026-12-01", now)).toBe("today");
    expect(whenText("2026-12-07T09:00:00Z", now)).toBe("tomorrow");
    expect(whenText("2026-12-11", now)).toMatch(/^in 5 days \(Fri,? 11 Dec\)$/);
    expect(whenText("soon", now)).toBe("soon");
  });
});
