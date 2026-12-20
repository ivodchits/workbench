import { describe, expect, it } from "vitest";

import { inboxKey, keepSelection, moveSelection } from "./inboxKeys";

const key = (k: string, mods: Partial<{ ctrlKey: boolean; altKey: boolean; metaKey: boolean; shiftKey: boolean }> = {}) =>
  inboxKey({ key: k, ctrlKey: false, altKey: false, metaKey: false, shiftKey: false, ...mods });

describe("the selection (I2)", () => {
  it("stays on its item while the item is there, wherever it moved", () => {
    expect(keepSelection(["a", "b", "c"], "b", 1)).toBe("b");
    expect(keepSelection(["c", "a", "b"], "b", 1)).toBe("b");
  });

  it("goes to the one that took its place when it leaves: the next is ready", () => {
    expect(keepSelection(["a", "c"], "b", 1)).toBe("c");
    // The last one left: the one before it.
    expect(keepSelection(["a", "b"], "c", 2)).toBe("b");
    expect(keepSelection([], "a", 0)).toBeNull();
    expect(keepSelection(["a"], null, 0)).toBe("a");
  });

  it("moves a step at a time and stops at the ends", () => {
    const keys = ["a", "b", "c"];
    expect(moveSelection(keys, "a", 1)).toBe("b");
    expect(moveSelection(keys, "c", 1)).toBe("c");
    expect(moveSelection(keys, "a", -1)).toBe("a");
    expect(moveSelection(keys, null, 1)).toBe("a");
    expect(moveSelection(keys, null, -1)).toBe("c");
    expect(moveSelection([], "a", 1)).toBeNull();
  });
});

describe("the list's keys (I2)", () => {
  it("maps the panel's keys, in either case", () => {
    expect(key("ArrowUp")).toBe("up");
    expect(key("ArrowDown")).toBe("down");
    expect(key("Enter")).toBe("open");
    expect(key("r")).toBe("reply");
    expect(key("N")).toBe("next");
    expect(key("l")).toBe("later");
    expect(key("x")).toBe("dismiss");
    expect(key("Escape")).toBe("leave");
  });

  it("leaves digits to the prompt's card, and chords to the app", () => {
    expect(key("1")).toBeNull();
    expect(key("x", { ctrlKey: true })).toBeNull();
    expect(key("Enter", { altKey: true })).toBeNull();
    expect(key("Enter", { shiftKey: true })).toBeNull();
    expect(key("ArrowDown", { metaKey: true })).toBeNull();
  });
});
