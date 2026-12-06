import { describe, expect, it } from "vitest";

import type { TutorManifest } from "../remote/tutor";
import { defaultSession, resumeOf, sessionHint } from "./tutor";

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
