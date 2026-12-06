import { describe, expect, it, vi } from "vitest";

vi.mock("../ipc/fs", () => ({ readFile: () => Promise.reject(new Error("not in tests")) }));
vi.mock("./registry", () => ({ getRegistry: () => ({ projects: [] }), onRegistry: () => () => {} }));

import { parseTutorManifest } from "../remote/tutor";
import { tutorsFrom, type ManifestRead } from "./tutors";

/** The plan's example manifest (`documentation/tutors-plan.md`, "The manifest"). */
const FERNANDO = {
  schema: 1,
  id: "fernando",
  name: "Fernando",
  role: "Spanish teacher",
  sprite: "fernando",
  spot: "lounge",
  sessions: [
    { id: "short", label: "Short", hint: "~15 min · one or two blocks", prompt: "Run `prompts/lesson.md` with length: short." },
    { id: "standard", label: "Lesson", hint: "~30–45 min", default: true, prompt: "Run `prompts/lesson.md` with length: standard." },
    { id: "long", label: "Long", hint: "keep going", prompt: "Run `prompts/lesson.md` with length: long." },
    { id: "open", label: "Open session", hint: "no prompt", prompt: null },
  ],
  commands: {
    dashboard: ["python", "tools/dashboard.py"],
    due: ["python", "tools/srs.py", "due", "--json"],
    grade: ["python", "tools/srs.py", "review", "--id", "{id}", "--grade", "{grade}"],
  },
  extras: ["word-of-day"],
};
const OTTO = { schema: 1, id: "otto", name: "Otto", role: "C++ teacher", sprite: "otto", spot: "meeting", sessions: [{ id: "open", label: "Open session", prompt: null }] };

const text = (m: unknown): ManifestRead => ({ text: JSON.stringify(m) });
const projects = (...ids: string[]) => ids.map((id) => ({ id, name: `${id}-name` }));

describe("tutor manifest", () => {
  it("takes the plan's example", () => {
    const r = parseTutorManifest(JSON.stringify(FERNANDO));
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.manifest.sessions.map((s) => s.id)).toEqual(["short", "standard", "long", "open"]);
      expect(r.manifest.commands.grade).toContain("{grade}");
      expect(r.manifest.extras).toEqual(["word-of-day"]);
    }
  });

  it("fills in no commands and no extras", () => {
    const r = parseTutorManifest(JSON.stringify(OTTO));
    expect(r.ok && r.manifest.commands).toEqual({});
    expect(r.ok && r.manifest.extras).toEqual([]);
  });

  it("says why a manifest is refused", () => {
    const why = (m: unknown) => {
      const r = parseTutorManifest(typeof m === "string" ? m : JSON.stringify(m));
      return r.ok ? null : r.reason;
    };
    expect(why("{ not json")).toMatch(/^not JSON/);
    expect(why({ ...FERNANDO, schema: 2 })).toMatch(/^schema: /);
    expect(why({ ...FERNANDO, name: undefined })).toMatch(/^name: /);
    expect(why({ ...FERNANDO, id: "Fer Nando" })).toMatch(/^id: .*lowercase/);
    expect(why({ ...FERNANDO, sessions: [] })).toMatch(/^sessions: /);
    expect(why({ ...FERNANDO, sessions: [FERNANDO.sessions[0], FERNANDO.sessions[0]] })).toMatch(/share an id/);
    expect(why({ ...FERNANDO, sessions: FERNANDO.sessions.map((s) => ({ ...s, default: true })) })).toMatch(/more than one/);
    expect(why({ ...FERNANDO, commands: { dashboard: [] } })).toMatch(/^commands\.dashboard: /);
    expect(why({ ...FERNANDO, commands: { dashboard: "python tools/dashboard.py" } })).toMatch(/^commands\.dashboard: /);
  });
});

describe("a manifest's games", () => {
  const GAMES = [
    { id: "gender", title: "El / la", type: "sort", deck: "games/decks/gender.json" },
    { id: "present", title: "Presente", type: "type", deck: "games/decks/present.json" },
  ];
  const why = (games: unknown) => {
    const r = parseTutorManifest(JSON.stringify({ ...OTTO, games }));
    return r.ok ? null : r.reason;
  };

  it("are none unless named", () => {
    const r = parseTutorManifest(JSON.stringify(OTTO));
    expect(r.ok && r.manifest.games).toEqual([]);
  });

  it("are read in order", () => {
    const r = parseTutorManifest(JSON.stringify({ ...FERNANDO, games: GAMES }));
    expect(r.ok && r.manifest.games.map((g) => [g.id, g.type, g.deck])).toEqual([
      ["gender", "sort", "games/decks/gender.json"],
      ["present", "type", "games/decks/present.json"],
    ]);
    expect(why([{ ...GAMES[0], deck: "gender.json" }])).toBeNull();
  });

  it("are refused with a reason when they're wrong", () => {
    expect(why([{ ...GAMES[0], type: "quiz" }])).toMatch(/^games\.0\.type: /);
    expect(why([{ ...GAMES[0], id: "El La" }])).toMatch(/^games\.0\.id: .*lowercase/);
    expect(why([{ ...GAMES[0], title: "" }])).toMatch(/^games\.0\.title: /);
    expect(why([{ ...GAMES[0], deck: undefined }])).toMatch(/^games\.0\.deck: /);
    expect(why([GAMES[0], GAMES[0]])).toMatch(/^games: two games share an id/);
    expect(why({ gender: GAMES[0] })).toMatch(/^games: /);
    for (const deck of ["../other/x.json", "games/../../x.json", "/etc/x.json", "C:/x.json", "games\\x.json", "games/x.txt", "games/./x.json", "games//x.json"])
      expect(why([{ ...GAMES[0], deck }]), deck).toMatch(/^games\.0\.deck: /);
  });
});

describe("tutorsFrom", () => {
  it("finds a tutor in each project with a valid manifest, in the registry's order", () => {
    const t = tutorsFrom(projects("es", "plain", "cpp"), new Map<string, ManifestRead>([
      ["cpp", text(OTTO)],
      ["plain", { missing: true }],
      ["es", text(FERNANDO)],
    ]));
    expect(t.found.map((x) => [x.projectId, x.projectName, x.manifest.id])).toEqual([
      ["es", "es-name", "fernando"],
      ["cpp", "cpp-name", "otto"],
    ]);
    expect(t.problems).toEqual([]);
  });

  it("keeps a reason for each invalid manifest, and a project with none has no tutor", () => {
    const t = tutorsFrom(projects("bad", "broken", "unread", "none"), new Map<string, ManifestRead>([
      ["bad", text({ ...OTTO, sprite: "" })],
      ["broken", { text: "{" }],
      ["unread", { error: "tutor.json is not a text file" }],
      ["none", { missing: true }],
    ]));
    expect(t.found).toEqual([]);
    expect(t.problems.map((p) => p.projectId)).toEqual(["bad", "broken", "unread"]);
    expect(t.problems[0].reason).toMatch(/^sprite: /);
    expect(t.problems[1].reason).toMatch(/^not JSON/);
    expect(t.problems[2]).toEqual({ projectId: "unread", projectName: "unread-name", reason: "tutor.json is not a text file" });
  });

  it("lets the first registered win a duplicate id", () => {
    const t = tutorsFrom(projects("anya", "es"), new Map<string, ManifestRead>([
      ["es", text(FERNANDO)],
      ["anya", text({ ...FERNANDO, name: "Fernando II" })],
    ]));
    expect(t.found.map((x) => [x.projectId, x.manifest.name])).toEqual([["anya", "Fernando II"]]);
    expect(t.problems).toEqual([{ projectId: "es", projectName: "es-name", reason: 'the tutor id "fernando" is anya-name\'s already' }]);
  });
});
