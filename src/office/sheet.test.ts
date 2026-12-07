// T3.1: an answer sheet's file is checked, and handed in as one numbered prompt.

import { describe, expect, it } from "vitest";

import { answered, handInText, readSheet } from "./sheet";

const SHEET = {
  id: "0005-l1",
  title: "Practice: hay",
  tasks: [
    { id: "1", kind: "translate", prompt: "There are three cafés." },
    { id: "2", kind: "choose", prompt: "The book is on the table.", choices: ["Hay un libro.", "El libro está."] },
    { id: "3", kind: "fix", prompt: "int* p;\n*p = 3;" },
    { kind: "odd", prompt: "Anything" },
  ],
};

describe("answer sheets (T3.1)", () => {
  it("reads a sheet, an unknown kind as free and a missing id by its place", () => {
    const r = readSheet(JSON.stringify(SHEET));
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.sheet.tasks.map((t) => [t.id, t.kind])).toEqual([
      ["1", "translate"],
      ["2", "choose"],
      ["3", "fix"],
      ["4", "free"],
    ]);
  });

  it("says why a sheet can't be shown", () => {
    const why = (v: unknown) => {
      const r = readSheet(typeof v === "string" ? v : JSON.stringify(v));
      return r.ok ? null : r.error;
    };
    expect(why("{")).toBe("the sheet isn't JSON");
    expect(why({ title: "x", tasks: [] })).toBe("the sheet has no id");
    expect(why({ id: "s", tasks: [] })).toBe("the sheet has no tasks");
    expect(why({ id: "s", tasks: [{ kind: "free" }] })).toBe("task 1 has no prompt");
    expect(why({ id: "s", tasks: [{ kind: "choose", prompt: "p", choices: ["one"] }] })).toBe("task 1 is a choice with fewer than two choices");
    expect(why({ id: "s", tasks: Array.from({ length: 61 }, () => ({ prompt: "p" })) })).toBe("the sheet has over 60 tasks");
  });

  it("hands in every task, numbered, with its answer or none", () => {
    const r = readSheet(JSON.stringify(SHEET));
    if (!r.ok) throw new Error(r.error);
    const answers = { "1": "Hay tres cafés.", "2": "El libro está.", "3": "int x = 0;\nint* p = &x;\n*p = 3;" };
    expect(answered(r.sheet, answers)).toBe(3);
    expect(handInText(r.sheet, answers)).toBe(
      [
        `I've handed in the answer sheet "Practice: hay" (0005-l1). Mark the whole batch in one reply, then delete .workbench/sheet.json.`,
        "",
        "1. [translate] There are three cafés.",
        "   → Hay tres cafés.",
        "2. [choose] The book is on the table.",
        "   → El libro está.",
        "3. [fix] int* p;",
        "   *p = 3;",
        "   → int x = 0;",
        "     int* p = &x;",
        "     *p = 3;",
        "4. [free] Anything",
        "   → (no answer)",
      ].join("\n"),
    );
  });
});
