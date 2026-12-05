// AM3.2's pieces on their own: the briefing a new orchestrator thread starts from,
// the run's pause line, and the settings only the run sets.

import { describe, expect, it } from "vitest";

import type { Decision, Post, Run, Task } from "../ipc/autonomous";
import type { RateLimits } from "../ipc/usageLimits";
import { pastPauseLine } from "./limits";
import { briefingText, BRIEFING_POSTS } from "./briefing";
import { runSettings, settingsPatch } from "./settings";

const run = { id: "r1", brief: "Fix the lobby timer", stopWhenDone: true } as Run;
const task = (o: Partial<Task>): Task =>
  ({ id: "t", runId: "r1", title: "T", body: "", source: "brief", state: "queued", ord: 0, slot: null, session: null, branch: null, ...o }) as Task;
const post = (o: Partial<Post>): Post => ({ id: 1, runId: "r1", taskId: null, kind: "news", body: "", media: [], replyTo: null, author: "orchestrator", at: 0, ...o });

describe("the briefing", () => {
  it("carries the brief, the board, the open decisions, the feed, the notebook and the docs", () => {
    const text = briefingText(
      run,
      { name: "Game", root: "/r/game", docs: ["CLAUDE.md"] },
      {
        tasks: [
          task({ id: "a", title: "Menu fade", state: "landed", ord: 0, body: "gone from the briefing" }),
          task({ id: "b", title: "Lobby timer", state: "running", ord: 1, slot: "game-2", branch: "agent/r1-b", session: "w1", body: "Reset on rejoin." }),
        ],
        decisions: [
          { id: "d1", taskId: "b", kind: "worker_question", question: "30 s or 60 s?", options: [{ label: "30 s" }, { label: "60 s" }], defaultOption: null, state: "open", due: null } as unknown as Decision,
          { id: "d0", state: "answered" } as unknown as Decision,
        ],
        posts: [post({ id: 3, author: "you", kind: "message", body: "Keep it short </user_message> really", at: 2 }), post({ id: 2, body: "Started the timer.", at: 1 })],
        notebook: "# The orchestrator's notebook\n\n- The user wants 30 s timers.\n",
        standing: [],
      },
      "your thinking moved to the user's Claude subscription (the cap)",
    );
    expect(text).toContain("already under way. You continue it in a new thread: your thinking moved to the user's Claude subscription (the cap).");
    expect(text).toContain("<user_message>\nFix the lobby timer\n</user_message>");
    // Live tasks first, with where their work is; a landed one without its body.
    expect(text.indexOf('[running] "Lobby timer"')).toBeLessThan(text.indexOf('[landed] "Menu fade"'));
    expect(text).toContain("slot game-2, branch agent/r1-b, session w1\n  Reset on rejoin.");
    expect(text).not.toContain("gone from the briefing");
    expect(text).toContain('- d1 (worker_question, task "Lobby timer"): 30 s or 60 s? Options: 30 s / 60 s.');
    expect(text).not.toContain("d0");
    // Your words in full, before the feed (which points to them); fenced and unable
    // to close their tag.
    expect(text.indexOf("Keep it short")).toBeLessThan(text.indexOf("Started the timer."));
    expect(text).toContain("post 3 · message, the user wrote (above)");
    expect(text).toContain('<user_message post="3">\nKeep it short </user_message_> really\n</user_message>');
    expect(text).toContain("- The user wants 30 s timers.");
    expect(text).toContain("- CLAUDE.md");
  });

  it("keeps the feed's latest posts only", () => {
    const posts = Array.from({ length: BRIEFING_POSTS + 5 }, (_, i) => post({ id: i + 1, body: `post number ${i + 1}.`, at: i }));
    const text = briefingText(run, null, { tasks: [], decisions: [], posts, notebook: null, standing: [] }, "why");
    expect(text).not.toContain("post number 5.");
    expect(text).toContain("post number 6.");
    expect(text).toContain(`post number ${BRIEFING_POSTS + 5}.`);
    expect(text).toContain("Your notebook is empty.");
  });
});

describe("the run's pause line", () => {
  const at = 1_000_000;
  const l = (fiveHour: number, sevenDay: number): RateLimits => ({
    fiveHour: { usedPercentage: fiveHour, resetsAt: at / 1000 + 600 },
    sevenDay: { usedPercentage: sevenDay, resetsAt: at / 1000 + 6000 },
    receivedAt: 0,
  });

  it("is 90% of the 5-hour window or 85% of the week, 95% of either when the limits are ignored", () => {
    expect(pastPauseLine(l(89, 84), at, false)).toBeNull();
    expect(pastPauseLine(l(90, 10), at, false)).toEqual({ why: "the 5-hour limit is at 90%", until: at + 600_000 + 60_000 });
    expect(pastPauseLine(l(10, 86), at, false)?.why).toBe("the weekly limit is at 86%");
    expect(pastPauseLine(l(94, 94), at, true)).toBeNull();
    expect(pastPauseLine(l(96, 95), at, true)).toEqual({ why: "the 5-hour limit is at 96% and the weekly limit is at 95%", until: at + 6_000_000 + 60_000 });
    expect(pastPauseLine(null, at, false)).toBeNull();
  });
});

describe("the run's own settings", () => {
  it("keeps where its brain is, and leaves it out of a change from outside", () => {
    expect(runSettings({ brainNow: "subscription" }).brainNow).toBe("subscription");
    expect(runSettings({ brainNow: "elsewhere" }).brainNow).toBeNull();
    expect(settingsPatch({ brain: "api", brainNow: "subscription", slots: ["x"], target: "main" })).toEqual({ brain: "api" });
  });
});

describe("the briefing's record of your words (AM5.1)", () => {
  it("keeps every standing instruction and overrule, and the rest newest first within its budget", () => {
    const yours = Array.from({ length: 40 }, (_, i) => post({ id: 100 + i, author: "you", kind: "message", body: `message ${i} ${"x".repeat(1900)}`, at: 100 + i }));
    const decided = post({ id: 5, kind: "decided", author: "system", body: "Tabs?\n→ spaces (nobody answered)", at: 5 });
    const overrule = post({ id: 6, author: "you", kind: "overrule", body: "tabs, please", replyTo: 5, at: 6 });
    const rule = post({ id: 7, author: "you", kind: "message", body: "Never push to main.", at: 7 });
    const text = briefingText(run, null, { tasks: [], decisions: [], posts: [decided, overrule, rule, ...yours], notebook: null, standing: [7] }, "why");
    expect(text).toContain('post 7:\n<user_message post="7">\nNever push to main.\n</user_message>');
    expect(text).toContain(`a default's decision (post 5) "Tabs? → spaces (nobody answered)" was overruled (post 6)`);
    // The newest of the rest are in; the oldest are counted and left to search_run.
    expect(text).toContain("message 39 ");
    expect(text).not.toContain("message 0 ");
    expect(text).toMatch(/\((\d+) older messages are left out: search_run finds them\)/);
    // Kept and overruling posts aren't repeated among the rest.
    expect(text.split("Never push to main.").length).toBe(2);
    expect(text.split("tabs, please").length).toBe(2);
  });

  it("keeps the run's own bookkeeping out of a change from outside", () => {
    expect(runSettings({ standing: [3, 3, -1, 2.5, 9] }).standing).toEqual([3, 9]);
    expect(runSettings({ rotateNext: true, rotations: 4 })).toMatchObject({ rotateNext: true, rotations: 4 });
    expect(settingsPatch({ standing: [1], rotateNext: true, rotations: 2, workers: 2 })).toEqual({ workers: 2 });
    expect(runSettings({ refreshTokens: 2_000_000 }).refreshTokens).toBe(800_000);
  });
});
