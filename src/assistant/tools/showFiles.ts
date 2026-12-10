// Showing the user files from this machine (added 2026-12-09, from the demiurge
// run): what a session produced (renders, look-test sheets, a clip, a report) as
// chips in the thread, pictures with their thumbnail, each opening in its app or
// dragged out. A run's orchestrator does the same in its feed with `post`'s files.

import { z } from "zod";
import { MAX_ATTACHMENTS } from "../attachments";
import { defineTool } from "./registry";

export const showFiles = defineTool({
  name: "show_files",
  description:
    "Show the user files on this machine in the thread: pictures (shown with a thumbnail), videos, PDFs, any file, each a chip they open or drag out. Use it when they want to look at what was produced (renders, screenshots, look-test sheets, a clip, a report): find the paths first (from a session's transcript, its worktree, or the user). Absolute paths; at most 20, each up to 200 MB. It only shows them: you don't see their contents.",
  schema: z.object({
    paths: z.array(z.string().trim().min(1)).min(1).max(MAX_ATTACHMENTS).describe("Absolute paths of the files on this machine."),
    caption: z.string().trim().max(200).optional().describe("A few words above them, e.g. what they are."),
  }),
  tier: "reversible",
  async run({ paths, caption }, ctx) {
    if (!ctx.fromPaths) throw new Error("Files can't be shown here.");
    const { stored, failed } = await ctx.fromPaths(paths);
    if (stored.length)
      await ctx.notice({
        kind: "files",
        text: caption?.trim() || (stored.length === 1 ? stored[0].name : `${stored.length} files`),
        files: stored.map((f) => ({ id: f.id, name: f.name, mime: f.mime, size: f.size, path: f.path, ...(f.thumb && { thumb: f.thumb }) })),
      });
    return { shown: stored.map((f) => f.name), ...(failed.length && { failed }) };
  },
});

export const SHOW_FILES_TOOLS = [showFiles];
