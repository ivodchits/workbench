import { describe, expect, it } from "vitest";

import type { HookEvent } from "../ipc/hooks";
import { noteToolEdit, toolEditedPaths } from "./toolEdits";

const ev = (hook: string, tool: string | null, input?: Record<string, unknown>, cwd = "C:/repo"): HookEvent => ({
  session_id: "s",
  hook_event_name: hook,
  transcript_path: null,
  cwd,
  permission_mode: null,
  tool_name: tool,
  tool_input: input,
});

describe("files sessions edited", () => {
  it("keeps the files an open session's edits named, and forgets them when it ends", () => {
    noteToolEdit("a", ev("PreToolUse", "Edit", { file_path: "C:/repo/Assets/Fonts/Inter SDF.asset" }));
    noteToolEdit("a", ev("PreToolUse", "Write", { file_path: "notes/x.md" }));
    noteToolEdit("b", ev("PreToolUse", "NotebookEdit", { notebook_path: "/home/u/n.ipynb" }));
    noteToolEdit("b", ev("PreToolUse", "Read", { file_path: "C:/repo/read-only.txt" }));
    noteToolEdit("b", ev("PostToolUse", "Edit", { file_path: "C:/repo/after.txt" }));
    expect(toolEditedPaths().sort()).toEqual(["/home/u/n.ipynb", "C:/repo/Assets/Fonts/Inter SDF.asset", "C:/repo/notes/x.md"]);
    noteToolEdit("a", ev("SessionEnd", null));
    expect(toolEditedPaths()).toEqual(["/home/u/n.ipynb"]);
  });
});
