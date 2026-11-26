import { describe, expect, it } from "vitest";
import { autopilotSources } from "./tools/autopilot";
import { looksLikePlan, readAutopilotSources } from "./autopilotSources";
import { fakePort, toolCtx } from "./fakePort.test-util";

let n = 0;
const at = () => `2026-11-26T10:${String(n).padStart(2, "0")}:00.000Z`;
const user = (text: string) =>
  JSON.stringify({ type: "user", uuid: `u${++n}`, timestamp: at(), message: { role: "user", content: text } });
const call = (name: string, input: Record<string, unknown>, result = "ok") => {
  const id = `toolu_${++n}`;
  return [
    JSON.stringify({
      type: "assistant",
      uuid: `a${n}`,
      timestamp: at(),
      message: { role: "assistant", content: [{ type: "tool_use", id, name, input }] },
    }),
    JSON.stringify({
      type: "user",
      uuid: `r${n}`,
      timestamp: at(),
      message: { role: "user", content: [{ type: "tool_result", tool_use_id: id, content: result }] },
    }),
  ];
};

const lines = [
  user("Let's do the theme work from documentation/theme-plan.md"),
  ...call("Read", { file_path: "A:\\repo\\documentation\\theme-plan.md" }),
  ...call("Read", { file_path: "A:\\repo\\README.md" }),
  ...call("Edit", { file_path: "A:\\repo\\docs\\roadmap.md", old_string: "a", new_string: "b" }),
  ...call("ExitPlanMode", { plan: "# Theme tokens\n\n1. Add tokens\n2. Wire the toggle" }),
  ...call("TodoWrite", {
    todos: [
      { content: "Add tokens", status: "completed", activeForm: "Adding tokens" },
      { content: "Wire the toggle", status: "in_progress", activeForm: "Wiring" },
    ],
  }),
  user("Now wire the toggle"),
];

const pages = (all: string[], size = 1000) => (before?: number) => {
  const end = before ?? all.length;
  const start = Math.max(0, end - size);
  return Promise.resolve({ sessionId: "s1", lines: all.slice(start, end), offset: start, nextOffset: end, end: all.length });
};

describe("autopilot sources", () => {
  it("tells plan-like Markdown from the rest", () => {
    expect(looksLikePlan("documentation/assistant-plan.md")).toBe(true);
    expect(looksLikePlan("A:\\r\\docs\\notes.md")).toBe(true);
    expect(looksLikePlan("C:\\Users\\me\\.claude\\plans\\happy-otter.md")).toBe(true);
    expect(looksLikePlan("A:\\r\\ROADMAP.md")).toBe(true);
    expect(looksLikePlan("README.md")).toBe(false);
    expect(looksLikePlan("src/CHANGELOG.md")).toBe(false);
  });

  it("finds the plan files, the proposed plan, the todos and the user's asks, across pages", async () => {
    const s = await readAutopilotSources(pages(lines, 3));
    expect(s.planFiles).toEqual(["A:\\repo\\docs\\roadmap.md", "A:\\repo\\documentation\\theme-plan.md"]);
    expect(s.proposedPlan).toMatchObject({ title: "Theme tokens", text: expect.stringContaining("Wire the toggle") });
    expect(s.todos).toEqual([
      { task: "Add tokens", status: "completed" },
      { task: "Wire the toggle", status: "in_progress" },
    ]);
    expect(s.userAsks).toEqual(["Let's do the theme work from documentation/theme-plan.md", "Now wire the toggle"]);
  });

  it("follows TaskCreate / TaskUpdate when there's no TodoWrite", async () => {
    const s = await readAutopilotSources(
      pages([
        ...call("TaskCreate", { subject: "Add tokens" }, "Task #1 created"),
        ...call("TaskCreate", { subject: "Wire the toggle" }, "Task #2 created"),
        ...call("TaskUpdate", { taskId: "1", status: "completed" }),
      ]),
    );
    expect(s.todos).toEqual([
      { task: "Add tokens", status: "completed" },
      { task: "Wire the toggle", status: "pending" },
    ]);
  });

  it("autopilot_sources gives them in one call, with the commits, marked untrusted", async () => {
    const port = fakePort({
      sessions: [{ id: "i1", projectId: "p1", title: "workbench", workingDir: "A:\\repo" }] as never,
      transcripts: { i1: lines },
      git: {
        "A:\\repo": {
          branches: { current: "main", detached: false, local: [] },
          status: [],
          log: [{ short: "abc1234", date: Date.parse("2026-11-26T09:00:00Z") / 1000, author: "me", subject: "Add theme tokens", parents: ["x"] }],
          operation: null,
        },
      } as never,
    });
    const out = (await autopilotSources.run({ session: "workbench" }, toolCtx(port))) as string;
    expect(out).toMatch(/^<autopilot_sources session="workbench" id="i1" untrusted>/);
    expect(out).toContain("theme-plan.md");
    expect(out).toContain("[in_progress] Wire the toggle");
    expect(out).toContain("abc1234");
    expect(out).not.toContain('"nothing"');
  });

  it("says when there's nothing to work from", async () => {
    const port = fakePort({ sessions: [{ id: "i2", projectId: "p1", title: "empty", workingDir: "A:\\none" }] as never });
    const out = (await autopilotSources.run({ session: "empty" }, toolCtx(port))) as string;
    expect(out).toContain("nothing to work a plan out from");
  });
});
