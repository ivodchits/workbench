// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import type { PeerMedia } from "../transcript/peerMedia";
import { peerRef } from "../transcript/peerMedia";
import { AV_PREVIEW_MAX, planOf } from "./media";

const info = (kind: PeerMedia["kind"], size: number, state: PeerMedia["state"] = "ok"): PeerMedia => ({
  id: "ab",
  kind,
  mime: "x/y",
  name: "f",
  size,
  caption: null,
  state,
});
const plan = (i: PeerMedia, before = false) => planOf(i, peerRef(i, i.id, "laptop", () => ""), before);

describe("what the phone's strip fetches", () => {
  it("shows a picture by its thumbnail, however big, never the whole file", () => {
    expect(plan(info("image", 300_000))).toBe("thumb");
    expect(plan(info("image", 200 * 1024 * 1024))).toBe("thumb");
  });

  it("fetches a small sound or video for the strip, and a big one only when asked", () => {
    expect(plan(info("video", AV_PREVIEW_MAX))).toBe("whole");
    expect(plan(info("video", AV_PREVIEW_MAX + 1))).toBe("card");
    expect(plan(info("audio", 40 * 1024 * 1024))).toBe("card");
    // Fetched anyway before: it's here already.
    expect(plan(info("video", 40 * 1024 * 1024), true)).toBe("whole");
  });

  it("a gone file or a plain one is a card", () => {
    expect(plan(info("image", 10, "gone"))).toBe("card");
    expect(plan(info("file", 10))).toBe("card");
  });
});
