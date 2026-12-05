// The decision panel's pure parts (AM4.1): the tabs, the time words, the media refs.

import { describe, expect, it } from "vitest";

import type { Decision, Task } from "../../ipc/autonomous";
import { ALL_TAB, decisionTabs, minutesWords, refOfFile, RUN_TAB } from "./decisionView";

const task = (id: string, title: string, ord: number) => ({ id, title, ord }) as Task;
const decision = (id: string, taskId: string | null) => ({ id, taskId }) as Decision;

describe("the decision panel", () => {
  it("has a tab for all, one per task in the board's order, and one for the run, with counts", () => {
    const tasks = [task("b", "Menu fade", 2), task("a", "Lobby timer", 1), task("c", "Idle", 3)];
    const tabs = decisionTabs([decision("1", "b"), decision("2", null), decision("3", "a"), decision("4", "b")], tasks);
    expect(tabs).toEqual([
      { id: ALL_TAB, label: "all", count: 4 },
      { id: "a", label: "Lobby timer", count: 1 },
      { id: "b", label: "Menu fade", count: 2 },
      { id: RUN_TAB, label: "the run", count: 1 },
    ]);
    expect(decisionTabs([], tasks)).toEqual([{ id: ALL_TAB, label: "all", count: 0 }]);
  });

  it("says how long in plain words", () => {
    expect(minutesWords(20_000)).toBe("under a minute");
    expect(minutesWords(4 * 60_000)).toBe("4 min");
    expect(minutesWords(120 * 60_000)).toBe("2 h");
    expect(minutesWords(135 * 60_000)).toBe("2 h 15 min");
  });

  it("draws a picture from its thumbnail, fetched whole when opened, and anything else as a card", () => {
    const pic = refOfFile({ id: "f1", name: "lobby.png", mime: "image/png", size: 10, path: "/a/lobby.png", thumb: "data:image/jpeg;base64,AA" });
    expect(pic).toMatchObject({ kind: "image", src: "data:image/jpeg;base64,AA", label: "lobby.png", id: "f1" });
    expect(typeof pic.full).toBe("function");
    expect(refOfFile({ id: "f2", name: "log.txt", mime: "text/plain", size: 5, path: "/a/log.txt" })).toEqual({ kind: "file", src: "", label: "log.txt", id: "f2", size: 5 });
  });
});
