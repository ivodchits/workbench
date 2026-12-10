import { describe, expect, it } from "vitest";
import { fakePort, toolCtx } from "../fakePort.test-util";
import { showFiles } from "./showFiles";

describe("show_files", () => {
  it("shows the files it could store as chips in the thread, and names the rest", async () => {
    const asked: string[][] = [];
    const ctx = {
      ...toolCtx(fakePort({})),
      fromPaths: async (paths: readonly string[]) => {
        asked.push([...paths]);
        return { stored: [{ id: "a1", name: "render.png", mime: "image/png", size: 9, path: "C:/att/a1.png", thumb: "data:x" }], failed: ["C:/out/clip.mp4 is over 200 MB"] };
      },
    };
    const out = await showFiles.run(showFiles.schema.parse({ paths: ["C:/out/render.png", "C:/out/clip.mp4"], caption: "the boss renders" }), ctx);
    expect(asked).toEqual([["C:/out/render.png", "C:/out/clip.mp4"]]);
    expect(ctx.notices).toEqual([{ kind: "files", text: "the boss renders", files: [{ id: "a1", name: "render.png", mime: "image/png", size: 9, path: "C:/att/a1.png", thumb: "data:x" }] }]);
    expect(out).toEqual({ shown: ["render.png"], failed: ["C:/out/clip.mp4 is over 200 MB"] });
  });

  it("says when files can't be shown here", async () => {
    await expect(showFiles.run({ paths: ["C:/a.png"] }, toolCtx(fakePort({})))).rejects.toThrow(/can't be shown here/);
  });
});
