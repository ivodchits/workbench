import { describe, expect, it } from "vitest";

import type { TutorManifest } from "../remote/tutor";
import type { TutorDeckAnswer, TutorDeckRequest } from "../remote/tutorRun";
import { drillBests } from "./games/drill/best";
import { TEST_DECKS } from "./games/drill/drill";
import { defaultSession, drillKey, gameHint, loadDrill, resumeOf, sessionHint } from "./tutor";

const manifest = (sessions: TutorManifest["sessions"]): TutorManifest => ({
  schema: 1,
  id: "fernando",
  name: "Fernando",
  role: "Spanish teacher",
  sprite: "fernando",
  spot: "lounge",
  sessions,
  commands: {},
  extras: [],
  games: [],
});

const SHORT = { id: "short", label: "Short", hint: "~15 min", prompt: "Run `prompts/lesson.md` with length: short." };
const LESSON = { id: "standard", label: "Lesson", prompt: "Run `prompts/lesson.md`.", default: true };
const OPEN = { id: "open", label: "Open session", prompt: null };

describe("a tutor's menu", () => {
  it("shows the default session first in your eye, else the first", () => {
    expect(defaultSession(manifest([SHORT, LESSON, OPEN])).id).toBe("standard");
    expect(defaultSession(manifest([SHORT, OPEN])).id).toBe("short");
  });

  it("says a session's hint, or where one with no prompt opens", () => {
    expect(sessionHint(SHORT, "spanish-lessons")).toBe("~15 min");
    expect(sessionHint(OPEN, "spanish-lessons")).toBe("an empty session in spanish-lessons");
    expect(sessionHint(LESSON, "spanish-lessons")).toBe("");
  });

  it("carries on where the dashboard says, with a session the manifest has", () => {
    const m = manifest([SHORT, LESSON, OPEN]);
    expect(resumeOf({ resume: { label: "Segment 3 of 4 · output", sessionHint: "standard" } }, m)).toEqual({ label: "Segment 3 of 4 · output", session: LESSON });
    expect(resumeOf({ resume: { label: "Segment 3", sessionHint: "long" } }, m)).toBeNull();
    expect(resumeOf({ today: {} }, m)).toBeNull();
    expect(resumeOf(null, m)).toBeNull();
    expect(resumeOf({ resume: { sessionHint: "short" } }, m)).toBeNull();
  });
});

describe("a tutor's games", () => {
  const GENDER = { id: "gender", title: "Gender gauntlet", type: "sort" as const, deck: "games/decks/gender.json" };
  const PRESENT = { id: "present", title: "Presente", type: "type" as const, deck: "games/decks/present.json" };
  const linkWith = (answer: TutorDeckAnswer | null) => {
    const asked: TutorDeckRequest[] = [];
    return { asked, link: { tutorDeck: (req: TutorDeckRequest) => (asked.push(req), Promise.resolve(answer)) } };
  };
  const bests = drillBests(() => ({ "fernando/gender": 40 }), () => {});

  it("say their kind, and their best once there is one", () => {
    expect(gameHint(GENDER, 0)).toMatch(/^Sort/);
    expect(gameHint(PRESENT, 120)).toBe("Type: write the answer · best 120");
  });

  it("are fetched by id and played under the manifest's title, their best by tutor and game", async () => {
    const { asked, link } = linkWith({ status: "ok", deck: TEST_DECKS["spanish-gender"] });
    const r = await loadDrill(link, "fernando", GENDER, bests);
    expect(asked).toEqual([{ tutor: "fernando", game: "gender" }]);
    expect(r.ok && r.game.title).toBe("Gender gauntlet");
    expect(drillKey("fernando", "gender")).toBe("fernando/gender");
    const t = await loadDrill(linkWith({ status: "ok", deck: TEST_DECKS["spanish-present"] }).link, "fernando", PRESENT, bests);
    expect(t.ok && t.game.help).toMatch(/type the answer/);
  });

  it("say why one can't be played", async () => {
    expect(await loadDrill(linkWith(null).link, "fernando", GENDER, bests)).toEqual({ ok: false, error: "Workbench can't be reached" });
    expect(await loadDrill(linkWith({ status: "error", message: "there's no deck at games/decks/gender.json" }).link, "fernando", GENDER, bests)).toEqual({
      ok: false,
      error: "there's no deck at games/decks/gender.json",
    });
    const bad = await loadDrill(linkWith({ status: "ok", deck: { title: "x", type: "sort", items: [] } }).link, "fernando", GENDER, bests);
    expect(bad).toMatchObject({ ok: false, error: expect.stringMatching(/^games\/decks\/gender\.json: .*items/) });
  });
});
