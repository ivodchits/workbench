import { describe, expect, it } from "vitest";

import { lastParagraph, orderRows, PARAGRAPH_CHARS, sinceWords } from "./inboxWords";

describe("a card's words (I2)", () => {
  it("says how long it has waited, by kind", () => {
    expect(sinceWords({ kind: "needs_you", since: 1000 }, 1000 + 12 * 60)).toBe("waiting 12 min");
    expect(sinceWords({ kind: "run", since: 1000 }, 1000 + 90 * 60)).toBe("waiting 1 h 30 min");
    expect(sinceWords({ kind: "done", since: 1000 }, 1000 + 34 * 60)).toBe("done 34 min ago");
    expect(sinceWords({ kind: "done", since: 1000 }, 1010)).toBe("done just now");
    expect(sinceWords({ kind: "error", since: 1000 }, 1000 + 3 * 60)).toBe("stopped 3 min ago");
  });

  it("takes a reply's last paragraph, cut at a word when long", () => {
    expect(lastParagraph("First.\n\nSecond part.\n  \nNext step: I3.\n")).toBe("Next step: I3.");
    expect(lastParagraph("one paragraph only")).toBe("one paragraph only");
    const cut = lastParagraph(`intro\n\n${"word ".repeat(200)}`);
    expect(cut.endsWith("word…")).toBe(true);
    expect(cut.length).toBeLessThanOrEqual(PARAGRAPH_CHARS + 1);
  });
});

describe("the order (I1)", () => {
  it("puts needs-you first, then done, longest wait first, later at the end", () => {
    const r = (key: string, kind: "needs_you" | "done" | "run" | "error", since: number, laterUntil: number | null = null) => ({ key, kind, since, laterUntil });
    const rows = [r("a", "done", 10), r("b", "needs_you", 30), r("c", "run", 20), r("d", "needs_you", 5, 2000), r("e", "error", 1)];
    expect(orderRows(rows, 1000, (x) => x.key).map((x) => x.key)).toEqual(["c", "b", "e", "a", "d"]);
    // Its hour up, a later item is back in its place.
    expect(orderRows(rows, 3000, (x) => x.key).map((x) => x.key)).toEqual(["d", "c", "b", "e", "a"]);
  });
});
