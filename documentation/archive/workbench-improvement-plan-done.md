# workbench-improvement-plan: finished tracks

Moved from [`workbench-improvement-plan.md`](../workbench-improvement-plan.md) on 2026-12-20, unchanged, so the plan stays
cheap to read. Goals, settled decisions, open steps and the progress tracker are
still there.

### Track C — Console fixes

#### Step C1 — Shift+Enter newline + scrollback limit

- **Goal:** Shift+Enter inserts a line break in a Claude console; scrollback is long enough
  to read back a long turn.
- **Depends on:** nothing.
- **Build:**
  - In the existing `attachCustomKeyEventHandler` (`terminalPool.ts:301`), for `kind ===
    "claude"` only: on Shift+Enter keydown write the newline sequence to the PTY and return
    `false`; also swallow the matching `keypress` so xterm doesn't additionally send `\r`.
  - Sequence: start with `ESC` + `CR` (`\x1b\r`, what Alt+Enter sends). **Verify against
    the installed Claude Code**; if it doesn't insert a newline, fall back to backslash +
    Enter. Keep the bytes as a named constant next to `ENTER_KEY` in `src/ipc/pty.ts`.
  - Shells keep default behaviour.
  - Set `scrollback` on desktop terminals (start at 10,000; the mirror already uses 5,000).
    Put the number in one constant.
- **Key files:** `src/panels/terminalPool.ts`, `src/ipc/pty.ts`.
- **Done when:** Shift+Enter adds a line in the prompt without submitting, Enter still
  submits, shells are unaffected, and a turn longer than 1,000 lines can be scrolled back.
- **Out of scope:** making the key configurable in the keymap editor.
- **As built (2026-10-13):** `NEWLINE_KEY` (`\x1b\r`) in `src/ipc/pty.ts`; the key handler
  in `terminalPool.ts` writes it on unmodified Shift+Enter keydown for `kind === "claude"`
  and returns `false` for keydown, keypress and keyup so xterm sends no `\r`. The write
  goes straight to `ptyWrite`, not through `onData`, so the lone-Esc interrupt check does
  not see it. `SCROLLBACK_LINES = 10_000` in `terminalPool.ts`; the one-shot
  `RemoteCommandTerminal` keeps xterm's default. Typecheck and lint pass. Sequence
  verified against Claude Code 2.1.296 by driving the TUI in a scratch PTY: `AAA1`,
  `\x1b\r`, `BBB2` leaves two prompt lines and submits nothing, so the backslash + Enter
  fallback was not needed (open question 4). Checked in a debug build by sending key
  events over the WebView2 debugging port and reading each `pty_write`: in a Claude
  console Shift+Enter writes exactly `[27,13]` (no stray `\r`) and Enter writes `[13]`;
  in a shell Shift+Enter still writes `[13]`. A shell printing 3,000 lines kept ~3,016
  buffer rows. Not done by hand: scrolling a real long Claude turn with the mouse.

#### Step C2 — Blank / garbled consoles with several sessions open

- **Goal:** A visible console always shows correct text without needing focus.
- **Depends on:** nothing.
- **Build:**
  - **Reproduce first.** Open 3+ consoles side by side with agents working; note whether
    it happens under the WebGL cap, after a tear-off, after sleep/resume, after a theme or
    font-scale change. Record the repro in the As-built note.
  - Candidate fixes, in order of cost:
    1. On WebGL context loss, re-create the addon (or at least `refresh`) instead of only
       disposing it.
    2. Rebuild the atlas for **every** pooled terminal when any one of them rebuilds
       (suspected shared-atlas invalidation), and on `visibilitychange` / window focus.
    3. A per-app setting to force the DOM renderer for consoles.
    4. Upgrade `@xterm/xterm` + addons to the current major and re-test.
  - Keep whichever is the smallest change that survives the repro.
- **Key files:** `src/panels/terminalPool.ts`, `src/state/consoles.ts`,
  `src/panels/AppearanceMenu.tsx` (if a setting is added).
- **Done when:** the recorded repro no longer produces blank or garbled output over a
  30-minute multi-agent session.
- **As built (2026-10-13):** one change in `src/panels/terminalPool.ts` (candidate fix 2);
  no setting added, no upgrade.
  - **Cause:** xterm's WebGL renderer keeps one glyph atlas for all terminals with the
    same font and colours (confirmed: three consoles, one atlas object).
    `term.clearTextureAtlas()` wipes that shared atlas but only the terminal it is
    called on forgets where its glyphs were. The others keep their old positions, and
    the next time one of them repaints even a single row it draws from a texture that
    has been wiped and refilled in another order: wrong glyphs, or nothing where the
    old position is now empty. It stays that way until that terminal redraws in full —
    which focusing it does, hence "needs focus".
  - **What triggered it:** the pool cleared the atlas for one terminal on every panel
    focus change (`focusTerminal`), every tab switch and re-parent (`resyncViewport`),
    and when a new console's fonts finished loading. So with consoles side by side,
    clicking into one damaged the others as soon as their agents printed anything.
  - **Repro (debug app, WebView2 debugging port, xterm 5.5.0 / addon-webgl 0.18.0,
    three Claude consoles side by side, all on WebGL, well under the cap):**
    - *Blank:* opening the three at once left the first with its text in the buffer and
      nothing painted until it was focused (seen once, on a fresh launch).
    - *Garbled:* clear one terminal's atlas, then repaint one row in the others (what a
      spinner does). A neighbour's status lines came out garbled in 3–5 of 9 tries.
  - **Fix:** `rebuildAtlas()` calls `clearTextureAtlas()` on every pooled terminal, and
    every place that cleared one terminal's atlas now calls it (focus / tab switch /
    re-parent, font load, font scale, theme). The first call wipes the atlas, the rest
    find it empty and only drop their own stale positions.
  - **Verified:** the same test through the real focus path, rotating focus between the
    three consoles: 0 changes in 60 focus changes, and still 0 after cycling font scale
    and theme and back. Three consoles opened together twice more all painted.
    Typecheck, lint and the 112 unit tests pass.
  - **Not done:** the 30-minute session with agents really working — the check above is
    a few minutes on idle sessions with forced repaints, so it needs confirming in
    daily use. Not tried: more than 10 consoles (the WebGL cap), WebGL context loss
    (candidate 1; a lost context still falls back to the DOM renderer), sleep / resume,
    a torn-off window (its own webview, so its own atlas; same code).
  - **Seen on the way, not fixed:** one console showed a stray `^[[O` at the top left —
    a focus-out report sent before the TUI had started and echoed by the PTY.
  - **Possible follow-up:** the focus path may not need to clear the atlas at all, which
    would save re-drawing every glyph on each click; left as is to keep the change
    small.

#### Step C3 — Overwritten / doubled output

- **Goal:** A turn's output is never painted over an earlier copy of itself.
- **Depends on:** C2 (same file; avoid overlapping edits).
- **Build:**
  - **Reproduce first.** Suspects: (a) a resize arriving mid-turn — splitter drag, a second
    subscriber attaching (tear-off, phone mirror) changing the min-size arbitration;
    (b) ring replay starting mid-sequence on attach.
  - Candidate fixes:
    1. Debounce `fit()` → `ptyResize` so a splitter drag sends one resize, not dozens.
    2. After attach/replay, force one clean TUI redraw (resize nudge: cols−1 then back),
       so the screen ends on a known-good frame.
    3. Make the ring safe to replay: prefix the replay with a terminal reset, and trim the
       ring's start forward to a line boundary outside an escape sequence.
  - Note in As-built which suspect it actually was.
- **Key files:** `src/panels/terminalPool.ts`, `src-tauri/src/pty/mod.rs`,
  `src-tauri/src/remote/server.rs` (mirror attach).
- **Done when:** dragging a splitter during a long streamed answer, and attaching the phone
  mirror mid-turn, both leave a clean screen.
- **As built (2026-10-13):** it was suspect (a), the resize. Candidate 1 fixes it; a form
  of 2 and of 3 went in for the attach paths.
  - **Repro (debug app, two Claude consoles side by side, Claude Code 2.1.296):** one
    splitter drag sent about 50 `pty_resize` calls per console. The TUI redraws on each,
    and each redraw left a stale copy of the screen in the scrollback: an idle 10-line
    screen became 88 lines of repeated banners after one drag. Two drags during a
    streamed answer (184 resizes) left 32 extra banners and 5 extra prompt boxes.
  - **Fix 1 — one resize per drag:** the console's ResizeObserver calls `refitSoon`
    (`terminalPool.ts`), which fits 120 ms after the box stops changing. The terminal
    waits too, not just the PTY; until the drag pauses it keeps its old size. Same test
    after: three drags during a streamed answer, 2 resizes, 1 banner, no repeated items.
  - **Suspect (b), replay starting mid-sequence:** not seen — the ring (1 MiB) had not
    overflowed in any test, and a second subscriber attached mid-turn ended on the same
    screen as the live terminal. It can still happen in a long session, so a ring that
    has dropped bytes is now replayed from after its first line break
    (`OutputHub::replay`, unit-tested). The phone already resets its terminal before a
    replay and a desktop attach starts from a new one, so no reset prefix was added.
  - **Attach at the PTY's size:** `pty_subscribe` now returns
    `{ subId, cols, rows, replayLen }`. A terminal attaching to a live PTY (tear-off,
    dock back) takes the PTY's size, writes the replay, and only then fits to its panel.
    Before, the replay went into whatever size the panel measured; into a narrower one
    it wrapped and redraws landed on the wrong rows (the same ring replayed 13 columns
    narrower than the PTY gave two banners, against one this way). Tear-off and dock
    back both checked in the app.
  - **Phone mirror:** it was told the PTY's size once, on attach, so any later desktop
    resize left it painting new-width output at the old width. The hub now sends remote
    subscribers the size whenever it changes (`RemoteMsg::Size`, forwarded as the
    existing `size` frame, which the PWA already handles at any time). Unit-tested at
    the hub. **Not run against a phone or the PWA:** there is no Tailscale interface on
    the dev machine, so the remote server would not start.
  - **What is left, not fixed:**
    - A width change still repeats up to a screenful at the join: the TUI redraws its
      last screen at the new width under the old-width lines already in the scrollback.
      My reading is that this is Claude Code's own redraw and not ours; not compared
      against another terminal.
    - Overlapping and swallowed output also happens with no resize at all, and in a
      regular console outside Workbench (seen by the user, 2026-10-13). That is Claude
      Code's own rendering; nothing in this step touches it. The transcript view is the
      reliable way to read a turn when it happens.
  - **Follow-up, same day — resizes replayed in place:** a replay written at one size
    garbled the scrollback from before each earlier resize. After five resizes during
    two streamed answers, 812 of 1,166 lines differed from the live terminal's buffer.
    The hub now records where in the output each resize fell (`OutputHub::resizes`,
    trimmed with the ring). `pty_subscribe` returns them as
    `resizes: [{ at, cols, rows }]`, with `cols`/`rows` now the size the replay
    *starts* at, and the attaching terminal resizes at each byte offset (`writeOut` in
    `terminalPool.ts`). Same case after: 0 of 1,166 lines differ. Tear-off and dock
    back re-checked in the app. A remote subscriber gets the same thing as `size`
    frames between the replayed bytes, and the PWA now applies a `size` from xterm's
    write queue so it lands in order — like the rest of the phone path, unit-tested at
    the hub only, not run against a phone.
  - Typecheck, lint, 112 frontend tests and 116 Rust tests pass.

---

### Track T — Transcript view

#### Step T0 — Spike: what the transcript and hooks actually give us

- **Goal:** Replace assumptions with fixtures before building. No UI.
- **Depends on:** nothing.
- **Build:**
  - Capture real JSONL samples from the installed Claude Code into
    `src-tauri/src/transcript/fixtures/` covering: plain text turn, thinking, Bash, Edit,
    Write, Read, a failed tool, a subagent (where do sidechain messages live — same file or
    a separate one?), an image paste, `/compact`, `/clear`, an interrupted turn, a slash
    command, `AskUserQuestion`, `ExitPlanMode`.
  - Log raw hook payloads for the "needs you" cases and record, for each, **exactly** what
    is present: `PermissionRequest` (tool name, `tool_input`, any suggested rules),
    `PreToolUse` for `AskUserQuestion` (questions, options, `multiSelect`) and for
    `ExitPlanMode` (plan text), `Notification` types. Also: which event marks the prompt
    as *resolved* (`PostToolUse`, `PostToolUseFailure`, `UserPromptSubmit`, `Stop`).
  - Determine the answer keys by hand in the TUI: do number keys select an option
    directly? What do multi-question and multi-select prompts need? What does "Other /
    type something" need?
  - Measure transcript write latency: how long after text appears in the TUI does the line
    land in the file?
  - **Decide the option-label source** for permission prompts (the hook does not carry the
    literal option list). Options:
    1. *Hook-only:* show generic **Allow / Deny**, plus whatever the payload offers.
    2. *Read the terminal buffer:* parse the numbered option lines from the bottom of the
       live xterm buffer, so the buttons match the TUI exactly and the number-key mapping
       is correct by construction. Hooks still decide *whether* a prompt is pending. This
       is the narrow exception to "never parse terminal output"; it degrades to (1) when
       parsing fails.
    3. *Answer through the hook response* (hold the HTTP hook, return allow/deny).
       Structured, but the TUI never shows the prompt, which breaks the "terminal is the
       source of truth" guardrail. Evaluate only; default is to reject.
  - Write the findings into this document under T0 **As built**, including the decision.
- **Done when:** fixtures are committed, the payload table is filled in, and the
  option-label source is chosen.
- **As built (2026-10-13):** captured from Claude Code 2.1.296 (Sonnet 5.5) by driving one
  TUI session in a scratch PTY with `--permission-mode default` and an extra HTTP hook
  that logged every payload. Fixtures and their sanitizing rules:
  `src-tauri/src/transcript/fixtures/` (`README.md` there).

  **Transcript**

  | Topic | Finding |
  |---|---|
  | Line types | Conversation lines are `user`, `assistant`, `system`. Everything else is bookkeeping to skip: `attachment` (about half of all lines — one `hook_success` per hook per event), `mode`, `permission-mode`, `atis-latch`, `ai-title`, `agent-name`, `last-prompt`, `file-history-snapshot`, `file-history-delta`, `queue-operation`, `cost-state`. |
  | Assistant lines | One line per content block (`text`, `thinking`, `tool_use`); blocks of one API message share `message.id`. |
  | Thinking | The `thinking` block is present but its text is **empty** (signature only). There is nothing to show — render a "thought" marker at most. |
  | Tool results | A `user` line with a `tool_result` block, paired by `tool_use_id`. The line also carries a structured `toolUseResult` (Bash: `stdout` / `stderr` / `interrupted`; Edit: `structuredPatch`, `originalFile`; AskUserQuestion: `answers`) and, when a prompt was answered, `permissionDecision`. |
  | Failed tool | `is_error: true`; `toolUseResult` is a plain string `"Error: …"`. |
  | Denied tool | `is_error: true`, `toolUseResult: "User rejected tool use"`, `toolDenialKind: "user-rejected"`. |
  | Interrupted | The partial answer **is** saved as a normal `assistant` text line, followed by a `user` line whose text is `[Request interrupted by user]` (or `… for tool use]` when Esc cancelled a permission prompt). |
  | Subagent (question 3) | A **separate file**: `<session-id>/subagents/agent-<agentId>.jsonl` plus `.meta.json` (`agentType`, `description`, `toolUseId`), lines marked `isSidechain: true`. The main file only has the `Agent` tool call, its immediate "launched" result, and later a `user` line holding a `<task-notification>` with the result. `SubagentStop` gives the path as `agent_transcript_path`. |
  | Image paste | `user` content is `[text, image]` (base64 PNG inline), then an `isMeta` user line naming the cached image file. |
  | Slash command | `system` / `local_command` lines (`<command-name>`, `<local-command-stdout>`) plus `isMeta` user lines. A typed `/context` never reaches the model. |
  | `/compact` | **Same file, same session id.** Adds `system` / `compact_boundary` (with token counts) and a `user` line flagged `isCompactSummary`. The "session ids rotate" guardrail is corrected accordingly. |
  | `/clear` | New session id and a new file. `SessionEnd` (`reason: "clear"`) fires on the old id; the first event on the new id is the next `UserPromptSubmit`. |
  | Write latency | A line lands only when its **whole block** is finished. A 5-second answer was on screen from 0.9 s and in the file at 5.65 s — about 0.1 s after its last word, 4.7 s after its first. User prompt: 0.3 s after Enter. Tool call: about 0.15 s **after** `PreToolUse`. Tool result: about 0.15 s after `PostToolUse`. The final text line landed 0.1 s **after** `Stop`, so `Stop` does not mean the file is complete. |

  **Hook payloads** — every event has `session_id`, `transcript_path`, `cwd`,
  `hook_event_name`, `prompt_id`.

  | Event | What it carries |
  |---|---|
  | `PreToolUse` | `tool_name`, `tool_input`, `tool_use_id`. Bash: `command`, `description`. Edit: `file_path`, `old_string`, `new_string`, `replace_all`. |
  | `PermissionRequest` | `tool_name`, `tool_input`, `permission_suggestions` (rule or mode changes such as `addRules`, `addDirectories`, `setMode`). **No `tool_use_id`** — take it from the `PreToolUse` just before it. The suggestions are **not** the TUI's option list (see below). |
  | `PreToolUse` / `PermissionRequest` for `AskUserQuestion` | The full `questions` array: `question`, `header`, `options[{label, description}]`, `multiSelect`. |
  | `PreToolUse` / `PermissionRequest` for `ExitPlanMode` | `plan` (full markdown) and `planFilePath`. |
  | `Notification` | Only `permission_prompt` was seen, 6 s after each `PermissionRequest`; `message` is "Claude needs your permission" or "Claude Code needs your approval for the plan". |
  | `PostToolUse` | `tool_response` (structured), `duration_ms`. For `AskUserQuestion` it includes `answers`. |
  | `PostToolUseFailure` | `error`, `is_interrupt`. Fires for a tool that ran and failed, **not** for a denial. |
  | `Stop` | `last_assistant_message`, `background_tasks`. |
  | `SubagentStart` / `SubagentStop` | `agent_id`, `agent_type`; stop adds `agent_transcript_path`. Tool events from inside a subagent carry `agent_id`. |
  | `PreCompact` / `PostCompact` | `trigger`; post adds `compact_summary`. A `/compact` fires these two only: no `UserPromptSubmit` before it and no `Stop` after it (Claude Code 2.1.314, scratch PTY, 2026-10-30), so it is not a turn. |
  | `SessionStart` | **Never arrived** over the HTTP hook, at startup or after `/clear`. |
  | `PermissionDenied`, `StopFailure` | Not seen. |

  **What resolves a pending prompt**

  | You do | Hook | Transcript |
  |---|---|---|
  | Approve | `PostToolUse` (or `PostToolUseFailure`) then `PostToolBatch`, about 0.15 s later | `tool_result` line |
  | Choose "No" | **none** | `tool_result` with `toolDenialKind: "user-rejected"`, 0.16 s later |
  | Press Esc on the prompt | **none** | `user` text `[Request interrupted by user for tool use]` |
  | Interrupt a turn | **none** | `user` text `[Request interrupted by user]` |

  So T5 cannot clear a card from hooks alone: it must also watch the transcript for the
  matching `tool_use_id` result and the interruption line. Two tool calls issued in
  parallel still prompt one at a time (the second `PreToolUse` fires only after the first
  is answered), so one pending prompt per instance is the right model.

  **Answer keys (question 2)** — all verified by hand in the TUI:

  | Prompt | Keys |
  |---|---|
  | Permission | A digit selects that option **immediately**, no Enter. Enter takes the highlighted one (option 1). Esc cancels and ends the turn. |
  | Single question | Digit *n* answers immediately. |
  | Free text ("Type something") | Its digit (options + 1) moves the cursor there without submitting; then type, then Enter. |
  | Several questions | A digit answers the current question and advances to the next tab; the last tab is a review screen where `1` submits and `2` cancels. |
  | Multi-select | A digit toggles that option and stays; Tab moves on to the review screen. |
  | Plan approval | `1` "Yes, and use auto mode", `2` "Yes, manually approve edits", `3` "Tell Claude what to change" (free text). No "No" option; Esc cancels. |

  The TUI appends rows the hook does not list: "Type something" and "Chat about this" on
  questions. All of T5's "explicit fallbacks" therefore have a safe mapping.

  **Option-label source (question 1) — approved 2026-10-13, built in T5:**

  - **Questions:** hook-only. Labels come from the payload and the digit is the option's
    position, by construction.
  - **Permission and plan prompts:** read the terminal buffer (option 2), falling back to
    generic **Allow** = `1` / **Deny** = Esc (option 1) when parsing fails. Reason: the
    hook's `permission_suggestions` do not match what the TUI offers. A `mkdir` prompt
    showed four options (Yes / always allow this directory / switch to auto mode / No)
    while the hook listed two suggestions (`addDirectories`, `setMode: acceptEdits`); the
    option count, the wording and the position of "No" all vary (three options for edits,
    four for Bash), and the plan prompt's options depend on the user's default mode.
    The option rows are regular enough to parse: `❯ 1. Yes`, `  2. …` with indented
    continuation lines, at the bottom of the buffer.
  - **Answering through the hook response (option 3):** rejected, as planned.

  **Things found on the way** (not fixed here):

  - `approve` = Enter on a plan prompt selects "Yes, and **use auto mode**" on this
    machine (`defaultMode: auto`). The phone's Approve button does that today.
  - Choosing "No" on a permission prompt fires no hook, and the status reducer only
    leaves `needs_you` on `PostToolBatch` / `UserPromptSubmit` / `Stop`, so the card
    likely stays on "needs you" until the next prompt. Inferred from the reducer, not
    reproduced in the app.
  - After every `Stop`, a prompt-suggestion subagent runs: `SubagentStop` with
    `agent_type: ""` and sometimes a `PreToolUse` carrying `agent_id`, with **no**
    matching `SubagentStart`. The subagent counter is clamped at zero so it does not go
    negative, but it can undercount when a real subagent is running.
  - `~/.claude/settings.json` still has the debug build's hook entry (port 49010). With
    no debug build running, every Claude session prints "hook error … ECONNREFUSED
    127.0.0.1:49010" under each prompt and tool call.
  - R7 planned to wait for `SessionStart` before sending the first prompt; that event
    does not arrive, so R7 needs a different readiness signal.

#### Step T1 — Backend: transcript stream

- **Goal:** The frontend can read a session's transcript and follow it live.
- **Depends on:** T0.
- **Build:**
  - Extend `transcript/mod.rs` (reuse the `Tail` offset logic) with:
    - `transcript_read(instanceId, fromOffset, maxBytes)` → complete JSONL lines + the next
      offset. Paged, so a long session doesn't load in one call.
    - a per-instance follow: a `notify` watcher on the active transcript file (2 s poll as
      fallback) emitting `transcript-appended { instanceId, lines, offset }`.
  - Follow rotation: when a hook event reports a new `transcript_path` for an instance,
    switch the follow and emit `transcript-rotated { instanceId, reason }`.
  - Lines pass through as raw JSON; parsing into a view model happens once, in TS (T2), so
    desktop and phone share it.
  - Only follow transcripts that have a consumer (a transcript view open, or a remote
    client subscribed); the usage tailer is unchanged.
- **Key files:** `src-tauri/src/transcript/mod.rs`, `src-tauri/src/hooks/server.rs`
  (path hand-off), `src-tauri/src/lib.rs`, `src/ipc/transcript.ts`.
- **Done when:** a throwaway debug listener prints new lines within about a second of the
  file changing, across a `/clear`, with tests over the T0 fixtures.
- **As built (2026-10-13):** new module `src-tauri/src/transcript/stream.rs`; bindings in
  `src/ipc/transcript.ts`. The usage tailer is untouched.
  - **Commands:** `transcript_follow(instanceId)` → `{ sessionId, offset }` and
    `transcript_unfollow(instanceId)` (reference-counted, one thread per followed
    instance); `transcript_read(instanceId, fromOffset, maxBytes?)`; and, added to the
    plan, `transcript_read_back(instanceId, beforeOffset?, maxBytes?)` — T3's "render the
    last N turns, load earlier" needs to page from the end, which a forward-only read
    cannot do. Pages are `{ sessionId, lines, offset, nextOffset, end }`.
  - **Events:** `transcript-appended { instanceId, sessionId, lines, offset, nextOffset }`
    and `transcript-rotated { instanceId, sessionId, offset, reason }`, reason `clear` /
    `session` / `truncated`.
  - **Offsets** are byte offsets on line boundaries; nothing is read past the last
    newline, so a half-written line is never delivered. `transcript_follow` returns the
    offset the live stream continues from; everything before it is history for
    `transcript_read_back`. That is the whole contract for joining history to live lines.
  - **Which file:** the session id the PTY manager maps to the instance, plus the
    `transcript_path` its hook events report (hand-off in `hooks/server.rs`); with no hook
    yet (a resumed session) the file is found by session id. A hook-reported path is only
    accepted if it is a `.jsonl` under `~/.claude/projects` — the hook port is local HTTP,
    and without the check a forged event could aim the stream at any file.
  - **`/clear`, measured in the app:** `transcript-rotated` (`sessionId: null`) 0.1 s
    after the command, on `SessionEnd`; nothing more until the next prompt, because the
    new session reports no hook before then; then a second
    `transcript-rotated` with the new id and the new file streamed from its top, including
    the `/clear` lines. Consumers reset on each. A console respawned on another session
    rotates with reason `session`; onto a transcript larger than 256 KiB the stream starts
    at its end (`offset` > 0) and history is paged.
  - **Latency, measured in the app:** lines reached a webview listener 0.15–0.25 s after
    the timestamp inside them, using the `notify` watcher on the transcript's directory.
    The 2 s poll is the fallback and also what notices a session change no hook announced.
  - **Tests:** 8 in `stream.rs`, over the T0 fixtures — forward and backward paging
    reproduce the session line for line, appending it in arbitrary pieces delivers each
    line once, the `/clear` hand-over, truncation, and the path check.
  - **For T2 and R4:** a trivial one-word turn appends about 270 KB, almost all of it
    `attachment` lines (`prompt_snapshot` alone is 160 KB per prompt). They pass through
    raw as planned and T2 skips them, which is fine on the desktop. Before the phone
    follows a transcript (R4), drop `attachment` lines in the backend.
  - **Not covered:** a dormant console (no live PTY, no follow) has no transcript to
    read — reads resolve through the live session. T3 excludes dormant consoles anyway.

#### Step T2 — Transcript model + renderer (framework-free)

- **Goal:** One module turns JSONL lines into a conversation and renders it; usable from
  both the React app and the phone.
- **Depends on:** T1.
- **Build:**
  - `src/transcript/model.ts`: fold lines into ordered **items** — user prompt, assistant
    text, thinking, tool call (paired with its result by tool-use id), subagent group,
    compaction/clear divider, interruption marker. Idempotent on re-delivery; tolerant of
    unknown line types (render nothing, never throw).
  - `src/transcript/render.ts`: plain DOM rendering, no React, so the PWA can import the
    same code (R1). Markdown via `marked` + `DOMPurify`, styles from `theme/markdown.css`.
  - Tool cards, collapsed by default, one-line summary: `Bash` (command, exit state,
    output on expand), `Edit` / `Write` (path + a small diff on expand), `Read` / `Grep` /
    `Glob` (target only), subagent (description + final result), anything else (name +
    JSON on expand).
  - Thinking collapsed. Long outputs truncated with "show all".
  - Unit tests over the T0 fixtures.
- **Key files:** new `src/transcript/`.
- **Done when:** every T0 fixture renders without error and tool calls are paired with
  their results.
- **Out of scope:** the panel chrome, input, choice cards.
- **As built (2026-10-13):** `src/transcript/model.ts`, `src/transcript/render.ts`,
  `src/theme/transcript.css`. Checked by eye in the app webview against the fixtures.
  - **Model:** `createTranscript()` → `{ items, append(lines), prepend(lines), reset() }`.
    Items: `user`, `assistant`, `thinking`, `tool`, `command` (slash command with its
    output), `divider` (`compact` / `clear`), `interrupted`, `turn-end` (the turn's
    duration) and `notice`. Each has a stable `id` and a `rev` that goes up when it
    changes, which is what the renderer keys on.
  - **`prepend` was added to the plan's shape.** History is paged in from the end (T1's
    `transcript_read_back`), so an older page arrives after the lines that follow it — a
    tool result before its call. The model keeps the parsed conversation lines and
    re-folds them all on `prepend`; a result whose call is not loaded yet is held back
    rather than shown bare.
  - **Idempotent by `uuid`:** a line seen twice is ignored. Bookkeeping lines are dropped
    at parse, and `originalFile` is stripped from Edit results so a long session does not
    hold each edited file many times.
  - **Subagent group** is the `Agent` tool card: description, type, and the final report
    taken from the later `<task-notification>` line (matched by tool-use id), which is
    not shown as a user prompt. The subagent's own messages are in a separate file that
    T1 does not stream; `createTranscript({ sidechain: true })` folds such a file, for
    whoever adds that view.
  - **`/compact`** becomes one divider with the token counts and the carried summary
    (collapsed); the typed `/compact` prompt and the command's hook chatter are folded
    into it. **`/clear`** is a divider at the top of the new file.
  - **Renderer:** `renderItem(item)` and `createRenderer(container).update(items)`, plain
    DOM. `update` reuses every element whose item did not change and keeps a card open
    when its item updates (a running tool getting its result). Card bodies are built on
    first open. Output longer than 40 lines or 4000 characters is cut with "show all".
  - **Cards beyond the plan's list:** `AskUserQuestion` (options, the picked one marked)
    and `ExitPlanMode` (the plan as markdown). An `Edit` / `Write` still waiting for its
    result shows the change from its input, which T5 can use for the permission card.
  - **Untrusted content:** text goes in through `textContent`; markdown through `marked`
    + `DOMPurify` with `img`, `style` and `form` removed, so a rendered answer cannot
    fetch a remote image. Links get `target="_blank" rel="noopener noreferrer"`; **T3 must
    route link clicks to the OS opener**, the renderer does not handle clicks.
  - **Tests:** the frontend had no test runner. Added `vitest` + `jsdom` (dev
    dependencies) and `npm test`; 68 tests in `model.test.ts` and `render.test.ts` over
    the T0 fixtures, including page boundaries at arbitrary points and HTML injection.
  - **Not done:** syntax highlighting in code blocks; `!` shell lines are parsed from
    their documented tags but there is no fixture for them.

#### Step T3 — The view and the toggle

- **Goal:** Switch any Claude console between terminal and transcript at any moment.
- **Depends on:** T2.
- **Build:**
  - `TranscriptView.tsx` hosting the T2 renderer, mounted by `ConsolePanel` in place of
    `<Console>` when the instance's view mode is `"transcript"`. The pooled xterm is
    detached, not released (`detach`, never `release`), so the session and its scrollback
    are untouched.
  - Toggle: a button in the console `HeaderStrip` and a `toggleTranscriptView` command
    (keymap + command palette). Mode is per instance, persisted (prefs), and honoured in
    torn-off windows.
  - Shell consoles and dormant/error consoles have no toggle.
  - Behaviour: stick to bottom while at bottom; "jump to latest" when scrolled up; a
    working indicator driven by the live status; a divider on `/clear` / `/compact`.
  - Performance: render the last N turns, "load earlier" pages back through
    `transcript_read`. Do not render a 5 MB transcript in one pass.
  - Copy: a copy button per assistant message (raw markdown) and per code block; normal
    text selection copies clean, unwrapped text. Command: **copy last response**, which
    also works from the terminal view.
  - Find in view (Ctrl+F).
- **Key files:** `src/panels/ConsolePanel.tsx`, new `src/panels/TranscriptView.tsx`,
  `src/state/consoles.ts`, `src/keyboard/commands.ts`, `src/keyboard/keymap.ts`,
  `src/torn/TornWindow.tsx`.
- **Done when:** toggling mid-turn loses nothing in either direction; a copied multi-
  paragraph answer pastes without stray line breaks; a resumed session shows its history.
- **As built (2026-10-13):** `src/panels/TranscriptView.tsx`, `src/transcript/feed.ts`,
  `src/state/viewMode.ts`; checked in the debug app with a live session.
  - **Toggle:** a `transcript` / `terminal` button in the console header (labelled with
    the view it switches to) and the command `toggleTranscriptView`, **Ctrl+Shift+H**,
    remappable and in the palette. It acts on the console you last focused. Showing the
    transcript unmounts `<Console>`, which only detaches the pooled terminal.
  - **Mode** is per instance in `state/viewMode.ts` (not `consoles.ts`: torn-off windows
    have no consoles store), saved under the `transcriptView` pref, and broadcast as a
    `console-view-mode` event so the main window and a torn-off one stay in step.
  - **Who gets a toggle:** a running, local Claude console (`canShowTranscript`). Not
    dormant or failed consoles, not shells, and not remote (SSH) instances — their
    transcript is on the other machine. A console that is still spawning shows its
    terminal even in transcript mode, because mounting the terminal is what launches
    claude; it flips once the session is up.
  - **Feed** (`transcript/feed.ts`, framework-free, transport injected so R4 can reuse
    it): listens, takes the follow, then pages history backwards until about 60 items
    are loaded. "Load earlier" pages further (up to 24 pages a click, since one prompt
    writes a page of bookkeeping lines that show nothing). A rotation resets it; a page
    that arrives for the previous transcript is dropped.
  - **Scrolling:** follows the end only if you were at it when new lines arrived;
    otherwise "↓ latest" appears. Loading earlier keeps your place. The position is
    restored when a hidden dockview tab is shown again.
  - **Status line** under the last message: working (with the subagent count),
    compacting, or "needs you" with a button back to the terminal — answering there is
    still the only way until T5.
  - **`/clear`:** the view empties, then shows the "context cleared" divider and the new
    session from its first prompt. The old conversation is not kept on screen; it is a
    different file. `/compact` is a divider in place.
  - **Copy:** buttons live in the shared renderer (`render.ts`), so the phone gets them:
    one per assistant message (its markdown source) and one per code block. They carry
    no text of their own, so a selection never picks them up. **Copy last response** is
    `copyLastResponse`, **Ctrl+Shift+Y**; it reads the transcript directly, so it works
    from the terminal view, and confirms with a short notice (`util/flash.ts`).
  - **Find:** Ctrl+F while the view has focus. Matches are painted with the CSS Custom
    Highlight API, so the DOM is untouched. Limits: only text that is on screen (a
    collapsed card is not searched, and its body is not built until opened), only what
    is loaded, and no match across an inline-formatting boundary.
  - **Links** go through a new backend command `open_url`, which only accepts `http`,
    `https` and `mailto`. Anything else in rendered text does nothing.
  - **Torn-off windows** honour the mode and have the toggle and both chords. Their
    working indicator only reflects hook events that arrive after the window opened.
  - **Verified live:** toggled mid-turn both ways with the real chord (the answer
    arrived in the view; the terminal had the full turn on return); sent a prompt and
    `/clear` while the terminal was detached; a three-paragraph answer selected in the
    view copies as paragraphs with no line breaks inside them; resuming an 815 KB
    session showed its last 61 items with "load earlier" for the rest.
  - **Tests:** 12 more (`feed.test.ts`, copy buttons in `render.test.ts`), 80 in all;
    one Rust test for the link check.
  - **Known gaps:** a window closed or reloaded without unmounting leaves its follow
    reference behind (a thread polling every 2 s until the app exits). The saved mode of
    a deleted instance is never pruned from prefs. No right-click copy — the app blocks
    the context menu everywhere.

#### Step T4 — Prompt composer

- **Goal:** Send prompts from the transcript view without flipping to the terminal.
- **Depends on:** T3.
- **Build:**
  - A multi-line input docked at the bottom: Enter sends, Shift+Enter newline (the same
    behaviour C1 gives the terminal), draft kept per instance.
  - Send = `submitToTerminal` (bracketed paste + CR), the path the queue and templates
    already use. While the agent is working, sending goes to the existing prompt queue.
  - Interrupt button (existing `INTERRUPT_KEY` + `markInterrupted`).
  - Template insert from the existing library.
  - Slash commands: pass through as typed text. **Verify** that a pasted `/clear` or
    `/compact` behaves the same as a typed one; if a command needs the TUI's menu, show
    "open terminal" instead.
  - The composer is a drop target for D1.
- **Key files:** `src/panels/TranscriptView.tsx`, `src/state/queue.ts`,
  `src/panels/terminalPool.ts`.
- **Done when:** a full prompt → answer → follow-up loop works without leaving the view.
- **As built (2026-10-13):** `src/panels/PromptComposer.tsx`, `src/state/composer.ts`,
  `src/panels/promptDelivery.ts`; checked in the debug app with a live session.
  - **Composer:** a field under the transcript that grows with its text (to about nine
    lines, then scrolls). Enter sends, Shift+Enter is a line break. It has the keyboard
    whenever the view is shown or its panel is focused, and typing while the transcript
    text has focus (after selecting something) moves to it.
  - **Draft:** per instance in `state/composer.ts`, kept in `localStorage`, so it
    survives the toggle, a tab switch, tearing the console off, and a restart. Cleared
    on send.
  - **Sending** goes through one function, `sendOrQueue` (`promptDelivery.ts`), which
    the queue dialog now uses too: at rest it pastes and submits; while the agent is
    working, compacting or waiting on you it parks the prompt in the existing queue.
    The queued prompt shows above the field with **edit** (take it back) and
    **cancel**; the send button reads **queue**, or **replace queued** when one is
    already waiting (the queue still holds one prompt per instance).
  - **No terminal needed:** `submitPrompt` (`terminalPool.ts`) uses the pooled terminal
    when this window has one and otherwise writes the same bracketed-paste bytes to
    the PTY. Without this, a console docked back from its own window while showing the
    transcript, and a torn-off window opened straight into the transcript, had no
    terminal to paste into and the prompt was dropped. The queue's own delivery uses
    it as well. Escape characters are stripped from the text so it cannot end the
    paste early.
  - **Stop:** a button while the agent is working — `INTERRUPT_KEY` and
    `markInterrupted`, as on the rail card.
  - **Templates:** a **templates** button lists the library's templates (project
    first, then global); picking one inserts its body at the caret and selects the
    first `{0}` placeholder to type over. Creating and editing stay in the library.
    The library itself (Ctrl+Shift+P) now inserts into the composer, not the hidden
    terminal, when its target console is showing the transcript.
  - **Slash commands** pass through as typed. Verified: `/clear` and `/compact` sent
    from the composer behave as typed ones. Bare built-ins that answer inside the TUI
    (`/model`, `/resume`, `/config`, `/permissions`, `/mcp`, `/context`, … — the list
    is `TERMINAL_COMMANDS` in `state/composer.ts`) are sent and the console switches
    to the terminal with a short notice, instead of leaving a menu open where it
    can't be seen. With an argument (`/model opus`) they are sent as-is. The list is
    hand-kept: a new built-in with a menu has to be added to it.
  - **Drop target (D1):** the field carries `data-wb-composer="<instanceId>"`, and
    `insertIntoDraft(instanceId, text)` adds text from outside the component.
  - **Torn-off windows** have the composer. They run their own queue delivery and
    load the global templates (no active project there).
  - **Verified live:** prompt → answer → follow-up without leaving the view; a
    multi-line prompt; a follow-up queued mid-turn and sent when the turn ended; stop;
    `/compact`, `/clear` and a prompt after it; `/model` opening the terminal on its
    menu; a template inserted; a prompt sent from a torn-off window with no terminal,
    and again from the main window after docking back.
  - **Tests:** 15 more (`state/composer.test.ts`, `panels/promptDelivery.test.ts`), 95
    in all.
  - **Known gaps:** pressing stop does not send or drop a queued prompt — it stays
    until the next turn ends or you cancel it. A torn-off window only knows the agent
    is working from hook events that arrive after it opened, so a prompt sent there
    right after tearing off goes straight to Claude (which queues it itself). No
    recall of earlier prompts with the arrow keys. `!` shell mode and `#` memory
    prefixes were not tried from the composer. Drafts of deleted instances are never
    pruned from `localStorage`.

#### Step T5 — Choice cards for "needs you" (desktop)

- **Goal:** When the agent is waiting on you, the transcript view shows what it is asking
  and lets you pick an option there.
- **Depends on:** T0 (decision), T3.
- **Build:**
  - `src/state/pendingChoice.ts`: per instance, the current pending prompt, built from the
    hook stream — kind (`permission` / `question` / `plan`), tool name, `tool_input`,
    and the option list from the source chosen in T0. Cleared by the resolution events T0
    identified, and whenever the status engine leaves `needs_you`. Answering in the
    terminal must clear the card too.
  - Card content:
    - **Permission:** tool and a readable rendering of its input — the command for Bash,
      a diff for Edit/Write (reuse the T2 tool card), the URL for a fetch.
    - **Question (`AskUserQuestion`):** question text, each option's label and
      description.
    - **Plan (`ExitPlanMode`):** the plan rendered as markdown, plus the P1 "open plan"
      button.
  - Buttons: one per option, numbered. Choosing sends the mapped keystroke through the
    single mapping module. Number keys 1–9 work while the card has focus; Esc = deny.
  - **Fallbacks are explicit:** multi-question, multi-select, and free-text ("Other")
    prompts show the content plus an **Answer in terminal** button that flips the toggle,
    until T0's findings show a safe mapping. Unknown prompt kinds do the same.
  - After sending, the card shows "sent" and waits for the resolution event; if none
    arrives in a few seconds it offers the terminal instead of re-sending.
- **Key files:** new `src/state/pendingChoice.ts`, `src/state/remoteActions.ts` (mapping),
  `src/state/status.ts` (read only), `src/panels/TranscriptView.tsx`.
- **Done when:** a Bash permission, an edit permission, a single-select question and a
  plan approval can each be answered from the card, and answering any of them in the
  terminal clears the card.
- **Out of scope:** the phone (R5).
- **As built (2026-10-13):** `src/state/pendingChoice.ts`, `src/panels/ChoiceCard.tsx`;
  checked in the debug app against a live session in default permission mode.
  - **Store:** `state/pendingChoice.ts` follows the hook stream on its own
    subscription. `PermissionRequest` opens a prompt (it fires for tool permissions,
    `AskUserQuestion` and `ExitPlanMode` alike) with the kind, tool name, `tool_input`
    and the `tool_use_id` of the `PreToolUse` just before it. One prompt per instance.
  - **What closes it:** `PostToolUse` / `PostToolUseFailure` for that tool,
    `PostToolBatch`, `UserPromptSubmit`, `Stop`, `StopFailure`, `SessionEnd`,
    `PermissionDenied`; the status engine leaving needs-you for any reason; and the
    transcript — the view hands the store the conversation it shows, and a result for
    the tool, or an interruption line newer than the prompt, closes it. That last one
    is the only signal for "No" and Esc, which fire no hook.
  - **Stuck "needs you" after a refusal (found in T0):** when the transcript shows the
    prompt was refused or dismissed, the store also moves the status to done
    (`markInterrupted`). This runs while the transcript view is on screen, or the next
    time it is shown; a console that stays on the terminal still holds "needs you"
    after "No" until the next prompt, as before.
  - **Option labels, as decided in T0:**
    - *Question:* from the hook payload; the digit is the option's position.
    - *Permission and plan:* read from the terminal screen. `readScreen`
      (`terminalPool.ts`) returns the visible rows and `parseOptionRows` takes the
      numbered rows of the prompt at the bottom. It is strict because the digit is what
      gets sent: rows must count up from 1 with no gap, one must carry the `❯` marker,
      and only a few hint lines may follow. A label the TUI wrapped is joined back.
      The card reads the screen a few times over 3.5 s, since the hook fires before
      the prompt is drawn.
    - *When the screen can't be read* (no terminal in this window, or no match): a
      permission prompt offers **Allow** = `1`; a plan shows its text and sends you to
      the terminal, because option 1 can mean "yes, and use auto mode".
  - **Keys** go through `answerChoice` in `state/remoteActions.ts`: a digit for an
    option, Esc to dismiss (which also marks the turn interrupted). R5 can call the
    same function.
  - **Card:** sits between the transcript and the composer, up to 60% of the view; a
    long plan scrolls inside it. Content is drawn by the transcript renderer
    (`renderPendingTool` in `transcript/render.ts`): the command and its description
    for Bash, the change for Edit / Write, the plan as markdown, the arguments for
    anything else — so tool input goes through the same sanitizing path. One numbered
    button per option, plus **answer in terminal** and **deny** / **cancel** (Esc).
  - **Keyboard:** 1–9 and Esc work while the card has focus. It takes focus when a
    prompt arrives only if focus was already in that console's view and the composer
    is empty; a half-written prompt keeps the keyboard. Other typing on the card goes
    to the composer. When the card closes, focus returns to the composer.
  - **Explicit fallbacks:** several questions, multi-select, and a question with no
    options show the question text and options and an **answer in terminal** button.
    T0 found key sequences for these, but they need several keys kept in step with
    the TUI; not built. An option that opens a text field ("Tell Claude what to
    change") sends its digit and switches to the terminal to type. "Type something" /
    "Chat about this" on a question are reached through **answer in terminal**.
  - **After sending:** the card shows "sent: <label>" with the buttons gone, and after
    4 s without the prompt closing offers **check the terminal**. It never re-sends.
  - **Scrolling fix in `TranscriptView`:** the card taking space from the list could
    knock a reader off the end of the conversation (a scroll event measured between
    the resize and its handler). The view now trusts the last known position across
    a resize.
  - **Torn-off windows** start the store too, but only see prompts that open after
    the window did; before that the status line's "answer in the terminal" link is
    what shows.
  - **Verified live:** a Bash permission answered with the `1` key; an edit refused
    with the **No** button (card closed, status went to done); an edit approved by
    click; an edit refused in the terminal while the terminal was shown, then the
    transcript shown again (no card, status done); a single-select question answered
    with the `2` key; a plan approved with "Yes, manually approve edits"; the edit
    prompt after it dismissed with Esc; a two-question prompt shown as a fallback,
    opened in the terminal and dismissed there; a card arriving while a draft was
    being typed (focus stayed in the composer); the view staying at the end when a
    card appears.
  - **Tests:** 17 more (`state/pendingChoice.test.ts`), 112 in all.
  - **Known gaps:** no **open plan** button (P1 is not built). The card was not run
    in a torn-off window or in a window with no terminal (the Allow-only fallback is
    covered by unit tests only). A prompt for a tool inside a subagent was not tried.
    An option's hint line is joined onto its label ("Tell Claude what to change
    shift+tab to approve with this feedback"). The phone's Approve button still sends
    Enter, which on a plan picks option 1 — left for R5.

---

### Track D — Drag to reference

#### Step D1 — Drag files from inside the app onto a console

- **Goal:** Drag a file onto a console to reference it for Claude.
- **Depends on:** nothing (T4 adds a second drop target later).
- **Build:**
  - Make rows draggable in the editor file tree, editor tabs, the Diff file list and the
    Git status list, with a custom MIME type (e.g. `application/x-workbench-path`)
    carrying absolute paths; multi-select drags carry several.
  - Drop targets: the terminal host and the transcript composer. Insert `@<path> ` per
    file — relative to the instance's working dir when inside it, absolute otherwise — via
    `pasteIntoTerminal` (no submit) or at the composer's caret.
  - **Verify** how Claude Code wants a path with spaces after `@` and encode accordingly.
  - dockview uses HTML5 drag and drop for panels: make sure the custom type doesn't
    trigger its dock overlays, and that panel drags don't trigger the file drop.
  - A drop highlight on the console while a file drag is over it.
- **Key files:** `src/panels/Editor/FileTree.tsx`, `src/panels/Editor/index.tsx`,
  `src/panels/Diff/index.tsx`, `src/panels/Git/rows.tsx`, `src/panels/terminalPool.ts`,
  `src/panels/Workspace.tsx`.
- **Done when:** dragging a file from the tree onto a console inserts a working reference
  and panel drag-to-dock still works.
- **As built (2026-10-13):**
  - `src/state/fileDrag.ts` holds the drag type (`application/x-workbench-path`, a JSON
    array of absolute paths) and the path rules; `src/panels/FileDropZone.tsx` is the
    drop target, wrapped around the body of a running console in `ConsolePanel.tsx`.
    The whole body is the target, not only the terminal host or the composer field: in
    the terminal view a drop is pasted into the TUI (not submitted), in the transcript
    view it goes to the composer's caret wherever on the view it was dropped.
  - **Sources:** file and folder rows of the editor tree, editor tabs, the Diff file
    list, Git status rows. Only the Git status list has a multi-selection: dragging a
    selected row carries the whole selection, dragging an unselected one carries that
    row. A deleted file is not draggable (Diff list) or is left out of the drag (Git).
  - **Path form, verified against Claude Code 2.1.296:** a path with a space has to be
    written `@"my notes/a b.md"`; relative paths with forward slashes and absolute
    Windows paths with backslashes both attach, quoted or not. Checked by submitting
    prompts with each form and seeing Claude read the files without a tool call.
  - **dockview:** a file drag raises no dock overlay over any panel, and a panel tab
    dragged over a console shows dockview's overlay and not the file highlight;
    docking a panel into the console's group still works. Nothing had to be configured
    — dockview only answers its own drags.
  - **Not accepted:** a console that is not running, and a remote (SSH) console — the
    paths are this machine's.
  - **Torn-off window:** the console there is a drop target too, writing absolute
    paths (that window does not know the working dir). Its drop handling was exercised
    with a scripted drop; a real drag carried from the main window to the torn-off one
    was **not** tried, so whether the custom type survives between windows is unknown.
  - Run in the app with real drags driven through the debugger: tree file, tree
    folder, editor tab, Diff row, Git row and Git selection, onto the terminal and
    onto the transcript view. Typecheck, lint and 123 frontend tests pass.

#### Step D2 — Drag files from the OS (spike, may be dropped)

- **Goal:** Decide whether Explorer → console drops are worth their cost.
- **Depends on:** D1.
- **Build:** with `dragDropEnabled: false` the webview gets no file paths; turning it on
  gives paths through Tauri's drag-drop event but disables HTML5 drag and drop on Windows,
  which dockview needs. Spike whether a second mechanism can supply paths without flipping
  that flag. If not, close this step as "won't do" and record why.
- **Done when:** either OS drops work with panel docking intact, or the step is closed.
- **As built (2026-10-14):** OS drops work on Windows; `dragDropEnabled` stays off.
  - **Route:** WebView2's `chrome.webview.postMessageWithAdditionalObjects`.
    - The console's drop zone posts the dropped `File` objects with a token.
    - The host gets each as an `ICoreWebView2File` and reads its `Path`.
    - It emits `file-drop-paths` `{ token, paths }`, and the zone writes the usual
      references (`src-tauri/src/filedrop.rs`, `src/ipc/osDrop.ts`).
  - **The message must be a string.** wry's IPC handler is registered first and
    fails on any other message. A failing handler stops WebView2 from calling the
    handlers after it, so a message sent as an object never arrived (found live).
    Tauri's IPC also reads the string, finds no command and logs one console
    error per drop.
  - **Installed by a small plugin** (`on_webview_ready`), so torn-off console
    windows get it too. Those windows now also open with `dragDropEnabled: false`.
  - **Files outside the working directory** keep their full path, quoted when it
    has spaces, the same as D1. Folders come through too.
  - **A file dropped outside a console** is swallowed (`blockStrayDrops` in
    `main.tsx`), so the webview can't open it in place of the app.
  - **Linux / macOS:** no equivalent route, so an OS drop does nothing there.
  - **Checked live** (dev app, a scratch project):
    - One file, then two files and a folder at once (names with spaces, outside
      the session's directory), dragged from Explorer onto a running console.
    - Claude Code resolved all three references: it read both files and listed
      the folder.
    - A stray drop on the rail left the app as it was.
    - A torn-off window wasn't tried.

---

### Track V — Diff / review

#### Step V1 — Diff rendering

- **Goal:** A diff that is comfortable to read.
- **Depends on:** nothing.
- **Build:**
  - Evaluate `@codemirror/merge` for the review panel: syntax highlighting, intra-line
    changes, collapsed unchanged regions, unified and side-by-side from one component, and
    an editable "after" side — which would fold today's separate edit mode into the diff.
    Needs a backend read of the base version (`git show <base>:<path>`), batched per file.
  - If it fits: unified / side-by-side toggle (persisted), line numbers, edit-in-place
    with Ctrl+S, and the "edit" mode goes away. If it doesn't, extend `UnifiedDiff` with
    line numbers + intra-line highlighting and keep the modes.
  - `UnifiedDiff` stays as is for the Git panel's hunk staging.
  - Remove the 4,000-line cap where the new view makes it unnecessary; keep a guard for
    pathological files.
- **Key files:** `src/panels/Diff/`, `src-tauri/src/git/mod.rs`, `src/ipc/git.ts`,
  `src/theme/codemirror.ts`.
- **Done when:** a TypeScript and a Rust file both show highlighted, intra-line diffs in
  both layouts, and a small edit can be saved without leaving the diff.
- **As built (2026-10-14):** `@codemirror/merge` 6.12.2 fits, so the review panel uses
  it and the edit mode is gone (open question 6). New `src/panels/Diff/MergeDiff.tsx`
  and `src/state/diffLayout.ts`. Checked in headless Edge with real file versions, and
  in the dev app on this repo's own uncommitted changes.
  - **Backend:** `instance_file_versions(workingDir, base, path, untracked)` in
    `git/mod.rs` returns both sides of one file in one call: `original` from
    `git show <base>:<path>` (null when the file isn't in the base) and `current` from
    disk (null when deleted). It also reports `binary` (a NUL byte or non-UTF-8 on
    either side), `tooLarge` (either side over 2 MiB) and `crlf`. Binary detection
    needed git's raw bytes, so `run::Output` gained `raw`. Tested by extending the
    end-to-end diff test.
  - **View:** `MergeDiff` builds `unifiedMergeView` (unified) or `MergeView` (side by
    side, base read-only on the left). Both have line numbers, the file's syntax
    highlighting (including deleted lines), changed words marked inside changed lines,
    a change gutter, and unchanged runs collapsed to 3 lines of context (click to
    expand). Colours come from the theme tokens via a new `diffTheme()` in
    `theme/codemirror.ts`: removed in `needs`, added in `done`, as in the Git panel.
    Theme switches reconfigure the views in place.
  - **Layout toggle:** *unified* / *side by side* in the file bar, persisted as the
    `diffLayout` pref and shared by every review panel. Switching keeps unsaved edits
    (the view is rebuilt from the buffer) but not undo history.
  - **Edit in place:** the working-tree side is the editor. Ctrl+S or *save* writes
    the file, keeping CRLF line ends when the file had them (CodeMirror works in
    `\n`), then refreshes the file list's counts. The file isn't re-read after a save,
    so the cursor and scroll stay put. The bar shows "● unsaved" while dirty. A
    deleted file is read-only. *Refresh* re-reads the selected file only when it has
    no unsaved edits.
  - **Guards:** files over 2 MiB fall back to `UnifiedDiff` with git's diff, which
    keeps its 4,000-line cap. The merge view itself has no line cap: it renders only
    what is on screen, and its diff gives up refining after 1.5 s
    (`diffConfig.timeout`). A file whose versions differ only in line ends or mode
    says so instead of showing an empty diff.
  - `UnifiedDiff` is unchanged for the Git panel's hunk staging and history.
  - **Checked live:**
    - A TS file (`remoteActions.ts` between R4 and R5; this step's `Diff/index.tsx`)
      and a Rust file (`git/mod.rs`, 3,700 lines) in both layouts. Highlighting, word
      marks, collapsed runs and line numbers were all present; each rendered in under
      1 s, with no console errors.
    - An edit plus Ctrl+S on a CRLF file in the dev app: it saved with CRLF intact,
      showed "✓ saved", and the panel stayed on the diff.
  - **Not done:** switching files with unsaved edits still drops them without asking
    (as the old edit mode did). The pure-insertion chunks mark every word as changed,
    which reads heavier than a line tint alone.

#### Step V2 — Navigation and freshness

- **Goal:** Move through a change set quickly and trust that it is current.
- **Depends on:** V1.
- **Build:** next/previous hunk and next/previous file keys (keymap + palette); a "viewed"
  check per file, reset when that file changes; auto-refresh from the existing git watcher
  (`git/watch.rs`), keeping selection and scroll; a `+N −M` total that updates live.
- **Done when:** the panel updates as the agent edits, without the refresh button, and the
  whole change set can be walked from the keyboard.
- **As built (2026-10-14):** new `src/state/diffViewed.ts` and
  `src/panels/Diff/mergeNav.ts` (both unit-tested). Checked live in the dev app on this
  repo, with files written from outside the app as an agent would.
  - **Keys** (global, remappable, in the palette; they act on the last active review
    panel and bring it forward):
    - **Ctrl+Alt+↓ / ↑:** next / previous change. Past a file's last change it moves
      to the next file's first change, and back to the previous file's last change,
      so one key walks the whole change set.
    - **Ctrl+Alt+PgDn / PgUp:** next / previous file.
    - **Ctrl+Alt+Enter:** toggles "viewed".
    - Why Ctrl+Alt: CodeMirror owns Alt+arrows (move line) and Shift+Alt+arrows
      (copy line), and the terminal and the TUI use none of these.
    - CodeMirror's own chunk commands wrap around, so `stepChange` is its own. A key
      pressed while the next file is still loading waits instead of skipping that
      file (keys repeat faster than a file loads).
  - **Viewed:** a checkbox per file in the list, and "n/m viewed" in the header.
    `DiffFile` gained a `stamp`, set only by `instance_diff`: the file's size and
    modification time plus its counts. A mark remembers the stamp; once it moves, the
    file counts as not viewed again. Marks live in memory per review panel, so a
    restart forgets them.
  - **Auto-refresh:** the panel starts the G8 repo watcher on its working dir (shared
    and reference-counted with the Git panel). Any change re-reads the file list
    after 300 ms of quiet, one read at a time. The totals and per-file counts update
    live. A file the agent creates or deletes appears or goes away.
  - **The open file updates in place:** when its stamp moves, its two versions are
    re-read. The editor is patched with the single replacement that differs
    (`textPatch`), so the cursor and the visible lines stay put. The base side gets
    the same (`updateOriginalDoc` in unified). The patch is kept out of undo history.
  - **Unsaved edits are never overwritten:** if the file changes on disk while it
    has unsaved edits here, the edits stay, and the bar says "changed on disk —
    saving overwrites that".
  - **Small fixes:**
    - The header wraps in a narrow panel instead of overlapping the refresh button.
    - `forgetScroll` (in `scrollMemory.ts`) stops a remembered scroll offset from
      undoing a jump to a change.
  - **Checked live:**
    - Twelve presses of Ctrl+Alt+↓ walked through four files' changes into the
      fifth; Ctrl+Alt+PgUp went back. Both layouts.
    - A file created outside the app appeared in the list. Marking it viewed showed
      1/11. Editing it on disk cleared the mark and updated the open view.
    - A line added at the top of a 734-line file left the view on the same text.
    - With unsaved edits, an outside change kept them and showed the warning.
  - **Not done:** viewed marks aren't persisted across restarts. The watcher also
    fires for ignored folders (a build writing to `target/`), which costs a list
    re-read every 750 ms or so while that runs, and nothing else.

#### Step V3 — Inline comments sent to the agent

- **Goal:** Comment on lines in the diff and send the batch as the next prompt.
- **Depends on:** V1.
- **Build:**
  - Select a line or range → add comment. Pending comments are listed in the panel and
    marked in the gutter; editable and removable; kept per instance until sent.
  - **Send comments** builds one prompt — each comment as `path:line` (or range), a short
    quote of the code, and the note — and delivers it with `submitToTerminal` (queued if
    the agent is working).
  - **Add to prompt** from an editor or diff selection: inserts an `@path` reference with
    the line range into the console without sending.
  - Per-hunk **revert** in the review panel, reusing the Git panel's hunk patch machinery,
    behind the existing confirm.
- **Key files:** `src/panels/Diff/`, `src/panels/Editor/CodeMirrorView.tsx`,
  `src/panels/terminalPool.ts`, new `src/state/reviewComments.ts`.
- **Done when:** three comments across two files arrive as one readable prompt and the
  agent acts on the right lines.
- **As built (2026-10-14):**
  - **Comments:** a gutter on the working-tree side shows "+" on hover. A click
    comments that line, or the selection when the click is inside it. The
    "+ comment" button and **Ctrl+Shift+O** comment the selected lines. The draft
    opens under the diff with the quoted code; Ctrl+Enter adds it, Esc cancels.
  - **The list** sits under the diff for all files. Each entry shows `path:line` (a
    click goes there, opening the file if needed) and the note (click or "edit" to
    change it; emptying a note removes it; × removes it). Commented lines get a dot
    in the gutter and a tint, and the file list shows a count per file.
  - **Store:** `state/reviewComments.ts`, in memory, per instance. Comments survive
    closing the panel or relaunching the console, and are dropped once sent.
  - **Lines follow edits:** in the editor (`Diff/commentMarks.ts`) a comment is a
    document range. Typing, an agent's change arriving through the refresh, or a
    revert move it, and the new lines go back to the store. If a comment's lines are
    deleted whole, it stays on the line left where they were.
  - **Send** builds one prompt (`buildCommentsPrompt`): a header saying the line
    numbers are in the files as they are now, then per comment `path:line` or
    `path:a-b`, up to three quoted lines (shared indent removed, each cut at 120
    characters, then "… (n more)"), and the note. It goes through `sendOrQueue`: sent
    now if the agent is between turns, queued otherwise. The queue holds one prompt,
    so a prompt already waiting is kept ahead of the comments. Send is off while the
    session has no running console in this window. The palette has
    `diffSendComments`; it has no default key.
  - **Add to prompt** (`panels/consoleInput.ts`) puts `@path#L12` or `@path#L12-14`
    in the console unsent: pasted into the terminal, or into the composer when the
    console shows its transcript. The console is brought forward. In the diff it
    goes to the panel's own instance. In the editor (footer button) it goes to the
    project's last focused running Claude console. **Ctrl+Shift+B** does it for
    whichever of the two is the active panel.
  - **Keys:** Ctrl+Shift letters, because Ctrl+Alt+letter types a character on
    AltGr layouts and Alt+letter is the terminal's Meta. O and B aren't used by the
    terminal, the TUI or CodeMirror's default keys.
  - **Revert, not through git patches:** each change has a revert button: "↶ revert"
    at the change in unified view, "↶" in the gap between the sides. A confirm asks
    first. Then the base's lines go back into the buffer and the file is saved.
    - Why not the plan's hunk patches: git's hunks (three lines of context) don't
      line up with the merge view's changes, and the view already holds both texts.
    - This way it's an ordinary edit: Ctrl+Z undoes it while the file stays open.
    - If the file changed while the confirm was open, nothing is reverted, and the
      bar says so.
    - Side by side, the library reverts on its own mousedown; the panel takes that
      press first.
    - A deleted file has no revert, since there is nothing on disk to edit.
  - **Checked live** (a scratch git repo with two changed files, a real Claude
    session):
    - Three comments: one line and one range in `calc.py`, one line in `greet.py`.
    - They arrived as one prompt; the agent changed exactly those three places.
    - The panel's list and counts followed the agent's edits.
    - "@ to prompt" from the diff gave `@src/calc.py#L17-19`, and from the editor
      `@src/calc.py#L13-14`, both unsent.
    - Revert in unified and side by side: the confirm, then the file back at its base
      text, saved, with the counts updated.
    - The keys couldn't be pressed by the test driver (SendKeys doesn't reach the
      existing Ctrl+Shift+D either); the palette lists the commands with them.
  - **Not done:** a comment on a removed line (unified view) isn't possible; comments
    go on the working tree, the file the agent will open.

---

### Track N — Notes

#### Step N1 — Project notes panel

- **Goal:** A notes tab per project: a list of notes, each edited like a file, shown as
  markdown.
- **Depends on:** nothing.
- **Decision to confirm at the start of the step — where notes live:**
  - *Recommended:* plain `.md` files in the app data dir, `notes/<projectId>/`. Private,
    survive branch switches and worktrees, never show up in `git status`. It is also the
    simpler choice for the phone (R8): one folder per project on this machine, the same
    for local and remote (SSH) projects.
  - *Alternative:* `<repo>/.workbench/notes/`. Travels with the repo and is directly
    readable by agents, but appears in git unless ignored and differs per worktree.
- **Build:**
  - New dockview panel type `notes`, bound to a project: note list on the left (create,
    rename, delete with confirm, filter), editor on the right.
  - Editing reuses `CodeMirrorView` with the markdown language, Ctrl+S and the dirty
    indicator; view modes reuse the editor's existing preview pane (edit / preview / split).
  - Notes are files, but they go through a small **notes module** in the backend
    (list, read, write, create, rename, delete), not the generic `fs` commands. The phone
    (R8) uses the same module from the remote server, so both sides share one set of
    rules: a note is named by project id and note id, never by a path.
  - Every read returns the note's revision (modified time and size, or a content hash),
    and every write says which revision it was based on. A write based on a stale
    revision is refused, so the desktop and the phone cannot silently overwrite each
    other. The backend emits `notes-changed { projectId }` after any change; the panel
    refreshes its list and reloads an open note that has no unsaved edits.
  - Open from the rail's project row, the command palette, and a keybinding. Layout
    presets must round-trip the new panel type.
  - **Send to agent:** insert the note's text (or an `@path`) into a chosen console.
- **Key files:** new `src/panels/Notes/`, new `src-tauri/src/notes/`, new
  `src/ipc/notes.ts`, `src/panels/Workspace.tsx` (`COMPONENTS`), `src/state/layout.ts`,
  `src/keyboard/commands.ts`.
- **Done when:** notes persist across restarts, render as markdown, and survive a layout
  preset switch.
- **As built (2026-10-14):**
  - **Where:** the recommended option, confirmed: `<app data>/notes/<projectId>/<name>.md`
    (`notes.dev/` for a debug build, like the database). Removing a project closes
    its notes panel but leaves the files.
  - **Backend** `src-tauri/src/notes/`: `notes_list`, `notes_read`, `notes_write`,
    `notes_create`, `notes_rename`, `notes_delete`.
    - The note id is the file's stem, which is also its name in the list. Names are
      checked so they can never leave the folder: no separators or characters
      Windows forbids, no leading or trailing dot or space, no reserved device names,
      at most 120 characters. Project ids must be UUID-like.
    - The revision is an FNV-1a hash of the bytes: the same for the same text in any
      process, with no mtime granularity issues.
    - A write names its base revision. A changed or deleted note refuses it with an
      error starting `stale:`; a null base overwrites. One lock covers check and
      write, and the write goes through a temp file and a rename.
    - Every change emits `notes-changed { projectId }`. The file operations take the
      root as a parameter so R8's remote server can call the same rules.
  - **Frontend:** `ipc/notes.ts`; `state/notes.ts` holds the panels (one per project,
    `notes:<projectId>`, with the open note) and the open notes' buffers, so
    unsaved text survives a project swap. Panel `panels/Notes/`:
    - On the left: the list (newest first), "+ new" (asks for the name first,
      proposing "untitled", "untitled 2", …), ✎ or double-click to rename, × to
      delete behind a confirm, and a filter once there are more than four.
    - On the right: `CodeMirrorView` with markdown; edit, split or preview with the
      editor's `PreviewPane`; Ctrl+S and the unsaved mark.
    - A refused save shows "changed elsewhere" with **reload** (drops your edits) or
      **overwrite**. On `notes-changed` the list re-reads, and the open note
      reloads unless it has unsaved edits (then the same banner).
    - **To agent:** "⏎ text to agent" puts the note's text, and "@ to agent" an
      `@path` to its file, in the project's last focused Claude console, unsent
      (`consoleInput.ts` from V3).
  - **Opening:** the rail's project menu ("notes", for SSH projects too, since notes
    are local), the palette, and **Ctrl+Shift+J**.
  - **Layouts:** a `notes` component and `notes` descriptors in the saved layout and
    in presets, defaulting to `[]` for older ones (no schema bump, like `gits`).
    Picking another note changes no dock geometry, so the workspace also saves when
    the notes store changes; without that the open note was lost on restart.
  - **Name fields** commit on Enter or on a click elsewhere in the app, but not when
    the window loses focus (alt-tab). The field still has the keyboard when the
    window comes back.
  - **Checked live** (dev app, workbench project):
    - Created and renamed a note; wrote markdown, saved, and the split view rendered
      it.
    - Changed the file on disk behind the app, then saved: refused with the banner;
      reload brought the outside text in.
    - After a restart, the panel came back with the same note open.
    - Applied another preset and back; and with the notes panel closed, applying a
      preset that had it restored it with its note.
    - Send to agent wasn't run (no live session in that project); it uses V3's
      checked path.

#### Step N2 — Rendered-while-editing markdown (optional)

- **Goal:** Notes read as formatted text while you type, with markup shown only on the
  line being edited.
- **Depends on:** N1.
- **Build:** CodeMirror decorations for headings, emphasis, links, lists and code spans.
  Applies to notes first; offer it for `.md` files in the editor if it holds up.
- **Done when:** a note with headings, lists and code reads cleanly without a preview pane.
- **As built (2026-10-14):**
  - **`src/panels/Editor/livePreview.ts`:** a view plugin that decorates from the
    markdown syntax tree, over the visible ranges only.
    - Styled: headings (sized), bold, italic, strikethrough, inline code, links and
      autolinks, bullets, task boxes, quotes, fenced and indented code, rules.
    - Markup is hidden except on the lines a selection touches. With the editor
      unfocused, every line reads rendered.
    - A task box ticks on click. Ctrl/Cmd+click opens an http(s) link.
    - Tables and images stay as source.
  - **Markdown is GFM now** (`markdown({ base: markdownLanguage })` in `language.ts`),
    for strikethrough and task lists. This also applies to the source view.
  - **`CodeMirrorView` takes `live`.** It swaps the gutters (line numbers, folding)
    for the live view, in a compartment, so switching modes keeps the text, cursor
    and undo history.
  - **Notes:** the modes are live (the default), source, split (source beside the
    preview) and preview.
  - **Editor:** a "✎ live" toggle on markdown tabs, kept in prefs
    `editorLiveMarkdown` (off by default).
  - **Tests:** `livePreview.test.ts` checks what reads through with and without
    an active line, the line styles and the link lookup.
  - **Checked live** (dev app): a demo note with every construct read cleanly.
    Clicking a line showed its markup; ticking a box edited the text; switching
    modes kept the text. In the editor, README.md read cleanly with the toggle on.

#### Step N3 — Notes sync across machines

- **Goal:** The same project notes on every PC that runs Workbench, kept in a private git
  repo, with no lost text when two machines edit the same note.
- **Depends on:** N1.
- **Decided (2026-10-19):** notes stay Workbench's data and sync on their own. They don't
  move into Duck's data repo (`assistant-plan.md` §Two repos): Duck reorganizes its own
  repo automatically, while notes are yours, and notes sync must work with Duck off or not
  set up on a machine.
- **Build:**
  - **Project identity.** A project's id is random per machine, so notes are keyed by a
    **notes key** instead.
    - A new `projects.notes_key` column. On this machine the existing folders keep their
      names: each project's notes key is its current project id, so nothing is renamed.
    - Each notes folder gets `project.json`: `{name, origin}`, where `origin` is the
      project's normalized `origin` URL (read with the existing git commands, local or
      SSH; `https`/`ssh` forms and a trailing `.git` normalize to one string).
    - Opening notes for a project with no notes key: a folder whose `origin` matches is
      linked automatically ("linked to notes from <machine>"). With several matches, or a
      project without a remote, the panel offers **link to existing notes…** (a list of
      unlinked folders by name) or **start new notes**.
    - The notes module and its rules don't change. `note_path` resolves the folder
      through the notes key, so the phone (R8) is unaffected.
  - **The notes root is a git repo** (release build only; `notes.dev/` never syncs).
    - Setup, in Settings → Notes sync, off by default: **create** runs `git init` and
      `gh repo create <name> --private` (after you confirm), or **join** clones an
      existing remote. Joining a machine that already has notes merges them in.
    - Commits: 30 s after the last change to the folder, or when a note is closed, with
      messages like `notes: <project> / <note>`. Pushes follow each commit.
    - Pulls: on start, when the window gains focus after ≥5 min, and before a push. No
      polling while the app is idle.
    - A pulled change emits `notes-changed`, so open panels reload as they do today
      (the unsaved-edits banner covers a note you're editing).
    - The project's `plugins.json` and `scripts/` (Track K) live in the same folder and
      sync with the notes. A pulled change to them emits `plugins-changed`. A conflict
      keeps your version and saves the other as `plugins (from <machine>).json`, which
      the toolbar ignores.
  - **Conflicts never lose text.**
    - Merges are by file. A note changed on both machines keeps your version under its
      name, and the other one is saved as `<name> (from <machine>).md` and committed. An
      *info* item names both.
    - An edit beats a delete: a note deleted on one machine and edited on the other comes
      back.
    - A failed push or pull (offline, auth) retries with backoff and shows as *info*
      after an hour. It never blocks saving: notes always save locally first.
  - **A shared background git queue**, `src-tauri/src/gitqueue/`: per-repo jobs (commit,
    fetch, merge, push), one lock per repo, its own thread, results as events. Notes sync
    is its first user. Duck's data repo uses the same queue (assistant plan L1, L4); if L1
    lands first, it builds this module and N3 reuses it.
- **Key files:** `src-tauri/src/notes/` (notes key, `project.json`), new
  `src-tauri/src/notes/sync.rs`, new `src-tauri/src/gitqueue/`, a migration adding
  `projects.notes_key`, `src/panels/Notes/` (link UI), Settings.
- **Done when:**
  - Two machines (or two Windows users) share notes for the same repo, linked by its
    remote with no manual step.
  - Editing the same note on both while offline ends with both texts kept and one *info*
    item.
  - Saving a note with the network off works, and syncs once it's back.
  - The phone still reads and writes notes unchanged.
- **Out of scope:** real-time co-editing; merging inside a note (line-level merge of
  prose produces surprises; a conflict copy is clearer); syncing anything else.
- **As built (2026-10-19):**
  - **Notes key:**
    - Migration v12 adds `projects.notes_key`, empty. A project with no key uses its
      own id's folder, so no folder was renamed, and one that has such a folder is
      linked to it at start. A project with no folder stays unlinked, so another
      machine's notes for the same repo can still match it once a pull brings them.
      (Setting every key to the id would have linked each project to an empty folder
      on a second machine, and it would never match.)
    - The notes module keeps a project → key map, loaded at start and after every
      change. `folder_of(projectId)` gives the key, or the id while there is none.
      `note_path`, `list` and the plugin file (K1) resolve through it, so the phone
      (R8) calls the same functions unchanged. `projects_in(folder)` goes the other
      way, for events about a folder.
  - **Linking** (`src-tauri/src/notes/link.rs`):
    - `project.json` is `{name, origin}`. Origins normalize scheme, user, scp form,
      port, `.git`, a trailing slash and case to one string (e.g.
      `github.com/ivodchits/workbench`). The origin is read with git locally, and
      over `ssh -o BatchMode=yes` for an SSH project, so a host that needs a
      password just has no origin.
    - A project with no key takes:
      1. its own folder, if it already has one;
      2. else the one unlinked folder whose origin matches;
      3. with several matches, or no remote and folders to choose from, the panel
         asks;
      4. else it uses its own id's folder, but doesn't link until that folder
         exists (its first note), so a machine that is still joining doesn't fork
         its notes.
    - The notes panel runs this when it opens (`notes_link_status`, off the main
      thread, since the origin can take an SSH round trip). After the first sync
      that goes through, and after every pull that changes files, `link_obvious`
      links the clear cases (1 and 2). Without sync it runs at start.
    - An unlinked project's own id counts as taken, so its folder is never offered
      to another project.
    - The panel's ask screen lists the unlinked folders by name and note count, with
      **start new notes** below them.
    - `describe_folders` writes `project.json` into each linked folder that lacks one
      (or lacks its origin), so other machines can match it.
  - **Sync** (`src-tauri/src/notes/sync.rs`):
    - The remote is stored in the registry's `meta` (`notes_sync_remote`).
    - Only a release build syncs. `WORKBENCH_NOTES_DIR` moves the notes root, and a
      debug build syncs only a root moved that way (`notes.dev/` never syncs).
      `WORKBENCH_MACHINE_NAME` overrides the machine name. Both exist for trying it
      on one PC.
    - Commits come 30 s after the last change: the notes module's writes, plus a
      watcher on the root (shared with K1's), which ignores `.git`. A save in the
      panel syncs at once when you leave that note. A quiet-time sync that finds
      nothing to commit and nothing to push stops there, so the files a pull wrote
      don't cost another fetch.
    - Git runs with `commit.gpgsign=false` and `core.autocrlf=false` and commits with
      `--no-verify`, so the user's global signing, line-ending conversion and hooks
      don't reach the notes repo.
    - Messages read `notes: <project> / <note>` (`… and N more` for several files),
      authored as the machine name.
    - Pulls happen at start, on window focus after five minutes or more, and before
      each push. A rejected push fetches, merges and pushes once more.
    - **The merge is by file.**
      - Only their side changed a file: take theirs.
      - Both changed it: keep yours, and write theirs as `<name> (from <machine>).<ext>`.
        The machine is the author of their last commit to that file.
      - An edit beats a delete, in both directions.
      - `project.json` keeps yours, with no copy.
      - The result is committed with both parents (`commit-tree`), so git's line
        merge never runs.
    - Fetch and push run without the notes write lock. The merge takes the lock and
      commits anything saved during the fetch first, so a save never waits on the
      network and is never overwritten.
    - Failures retry after 30 s, 1, 2, 4 and 8 min, then every 15 min. One notice
      says so after an hour.
    - Setup: **create** runs `git init -b main`, commits, then
      `gh repo create <name> --private --source <root> --remote origin --push` behind
      a confirm. **Join** sets the remote, checks it with `ls-remote`, and lets the
      first sync merge both sides. **Stop** keeps the repo.
  - **The git queue** (`src-tauri/src/gitqueue/`): one worker thread per repo, jobs in
    order, a panicking job doesn't stop the queue. It runs git through the git
    panel's runner (no prompts, deadlines). Duck's L1 should reuse it.
  - ***Info* items:** Duck's attention levels don't exist yet (assistant plan V5). So
    the notices (conflict, restored, linked, failing) live in a **notes** status-bar
    menu, with an unseen count. Conflicts and failures also flash.
  - **UI:** `NotesSyncMenu` shows the state (off, synced N ago, syncing, failing), the
    remote, **sync now** and **stop**; **create repo…** (name, then a confirm that
    names the `gh` command) and **join existing…** (URL); then the notices.
  - **Tests:**
    - `notes::sync`: two machines in temp dirs with a bare remote:
      - a join merges both sides' notes;
      - the same note edited on both keeps both texts and gives one conflict notice;
      - an edit beats a delete, in both directions;
      - `plugins.json` conflicts into `plugins (from PC-A).json`;
      - a save with the remote gone stands, and syncs once it's back;
      - file-safe names.
    - `notes::link`: origin normalization, the linking decision, unlinked folders.
    - `gitqueue`: ordering, and a panicking job not stopping the queue.
  - **Checked live** (debug app as "PC-A", its notes root moved into a lab with a bare
    remote; a plain clone committing as "PC-B"):
    - **Join** pushed A's notes. `project.json` was written with the origin read from
      the repo, and the menu said "synced just now".
    - **Conflict:** with `plan.md` edited on both and B pushed first, **sync now**
      kept A's text and wrote `plan (from PC-B).md`. B's new note arrived, and the
      merge went back to the remote. The panel listed both, and the menu showed the
      conflict notice.
    - **Link by origin:** with `quest_log`'s key cleared and a folder from B carrying
      its origin, the next start pulled the folder and linked it. The panel showed
      B's note.
    - **Ask:** `wow_server` (SSH, no readable origin) with an unlinked folder got the
      ask screen. Picking the folder linked it.
    - Not run live: `gh repo create`, which would make a real GitHub repo; the
      30-second quiet commit; the phone. The phone's code path is unchanged; the
      same functions resolve the folder.

---

### Track P — Plans

#### Step P1 — Open plan on demand

- **Goal:** Read a plan as a proper document when you want to — never automatically.
- **Depends on:** T2 (plan detection in the transcript model).
- **Build:** when the session's transcript contains a plan (`ExitPlanMode` input, per the
  T0 fixtures), show an **open plan** button in the console header and on the plan's card
  in the transcript view and choice card. It opens the plan in a markdown preview tab
  (read-only; "save as note" once N1 exists). Latest plan by default, earlier ones from a
  small menu.
- **Done when:** a plan can be opened beside the console from either view, and nothing
  opens on its own.
- **As built (2026-10-14):**
  - **Finding plans:** `plansIn` / `readPlans` / `planRef` in `transcript/feed.ts`.
    - `readPlans` pages back through the session's file, with the bound
      `readLastResponse` uses (24 pages of 256 KB). So it works whichever view is
      showing.
    - A plan's id is its tool call's id; its title is the first heading or line,
      without `#`, backtick, `*` or `_` marks.
    - `state/plans.ts` caches the plans per instance. Since reading a whole session
      isn't free, it refreshes only when a console shows up and when a plan
      approval prompt appears, retried at 1 s, 3 s and 8 s: the prompt can arrive
      before the plan's line reaches the file. The transcript view also adds the
      plans it has already folded.
  - **Opening** (`openPlan.ts`, `state/dock.openPanelBeside`): a `plan` tab to the
    right of the console, one per plan (`plan:<instance>:<plan id>`). Opening it
    again brings the tab forward.
    - The plan's text is in the panel params, so the tab survives layout saves,
      reloads and presets with no store.
    - The session id param is `fromInstance`, not `instanceId`: the workspace
      treats any panel with `instanceId` as a console.
  - **Three ways in, all clicks:**
    - **Console header:** "open plan" (the latest), with ▾ listing the earlier ones
      when there are several. It shows once the session has a plan, in both views.
    - **The plan's card in the transcript:** an "open plan" button, rendered by the
      shared renderer and caught by the desktop view. The phone hides it, since it
      has no dock.
    - **The plan approval card:** the same button. It uses the tool-use id, so it
      opens the same tab.
  - **The tab** (`PlanPanel.tsx`): read-only markdown with **save as note**, which
    copies the plan into the project's notes. It uses a new `notes_create_with`
    command (free-name create), and the note name rule moved to
    `state/noteName.ts`, shared with the phone.
  - **Checked live** (a real session in plan mode, in a scratch repo):
    - The approval card's button opened the tab beside the console.
    - "save as note" made the note.
    - After a reload the tab was still there.
    - After resuming the session, the header button showed in both views, and the
      transcript card's button opened the tab.
    - Nothing opened by itself.
    - Found and fixed during the run: the header button missed a plan that arrived
      with its prompt (now the retries), and titles kept backticks.

---

### Track A — Agent review

#### Step A1 — Review with a fresh agent

- **Goal:** One action gets an independent review of an instance's changes.
- **Depends on:** V3.
- **Build:** from the Diff panel, start a second instance in the same working dir with an
  editable review prompt scoped to the diff vs base; its findings come back as a list you
  tick, and the ticked ones are sent to the implementing instance through the V3 comment
  path. The review prompt is stored per project.
- **Done when:** a review round trip works end to end without copy-paste.
- **As built (2026-10-14):**
  - **"⌕ review"** in the review panel's header (shown when there are changes)
    opens a dialog with the editable prompt.
    - The prompt is kept per project in prefs (`reviewPrompts`). The default isn't
      stored, so "reset to default" returns to it. `{base}` becomes the diff's base.
    - The default asks for a review only (no edits): bugs, unhandled cases,
      contradictions, no style nits. It ends with a fenced `findings` block,
      `path:line(-end) | high|medium|low | note`.
  - **The reviewer** (`Diff/reviewRun.ts`) is an ordinary new instance,
    "review · <title>", in the implementing instance's working dir (its worktree if
    it has one). Its console opens beside the diff, and the prompt is submitted
    once the prompt box shows (queued if it never does).
    - The rail flags both as "shared", which they are.
  - **Findings:** when the reviewer's turn ends, its last reply is read from the
    transcript and parsed (`state/reviewFindings.ts`: the last `findings` block;
    lines not in the form are skipped).
    - The reply is re-read for up to about 17 s while it has no block yet: the
      first live run heard the turn end before the reply reached the file, and
      showed "no findings block".
  - **The strip** (`Diff/Review.tsx`, state in `state/reviews.ts`): "is
    reviewing…", then the findings with severity and `path:line` (a click shows the
    lines), each ticked except the low ones.
    - "send N to <title>" adds the ticked findings as V3 comments, with the code
      read from the working tree and the note prefixed with `[severity]`. It sends
      them with any comments already pending (`sendPendingComments`, now shared
      with the panel's own send) and dismisses the review.
    - Send is off while the implementing session has no running console here.
  - **Checked live** (a scratch repo with two planted bugs, two real sessions):
    - The reviewer found the float index (high), the empty-list division (medium)
      and an even-length median quibble (low).
    - "send 2" put the two ticked findings, with the quoted code, into the
      implementing session as one prompt, and it fixed both (`// 2`, a
      `ValueError` on empty input).
    - Nothing was copied by hand.

---

### Track K — Project toolbar (plugins)

Per-project controls in the title bar that run project-specific logic: "build the
installer" and "run a dev instance" for Workbench, a dropdown plus a text field plus a
button for another project. Asked for on 2026-10-19.

**Decided (2026-10-19):**
- **Declarative, not code.** A plugin is a JSON description of controls and the actions
  they run. Workbench draws the controls itself. No plugin code ever runs in the webview,
  so a plugin can't reach the PTYs, git or Duck's proxy token. Real logic lives in
  scripts that the actions run as ordinary processes. No rebuild is needed: the file is
  read at runtime and reloaded when it changes. Code plugins (a sandboxed custom panel)
  can come later if a real need shows up.
- **Stored with the project's notes**, `<app data>/notes/<project folder>/plugins.json`,
  next to N3's `project.json`. It syncs across machines with the notes (N3), stays out of
  the repo, and doesn't appear in the notes list (the list shows `.md` files only).
  Scripts the plugins call can live in the same folder (`scripts/`), so they sync too.
- **Built in parallel with Duck**, in its own worktree session (`agent/plugins`), and
  merged into `main` when done. The overlap with Duck's steps is small: `App.tsx`'s title
  bar, the `lib.rs` command list and `Workspace.tsx`'s components. Duck's plugin tools
  (assistant plan W5) wait for the merge.

#### Step K1 — Plugin file, toolbar and task runs

- **Goal:** Buttons, dropdowns and text fields in the title bar that run a project's
  commands, defined in a file you (or Duck) can edit without rebuilding.
- **Depends on:** N1 (the notes folder). N3 isn't needed: until it lands, the folder is
  the project id's.
- **Format** (`version: 1`; unknown fields are refused, so a typo doesn't silently do
  nothing):

  ```json
  { "version": 1,
    "plugins": [
      { "id": "build", "label": "build",
        "actions": [
          { "id": "installer", "label": "installer", "run": ["npm", "run", "tauri:build"] },
          { "id": "dev", "label": "dev", "run": ["npm", "run", "tauri:dev"], "long": true } ] },
      { "id": "deploy",
        "controls": [
          { "id": "env", "type": "select", "options": ["staging", "prod"], "default": "staging" },
          { "id": "tag", "type": "text", "placeholder": "tag", "pattern": "^v\\d+\\.\\d+\\.\\d+$" } ],
        "actions": [
          { "id": "go", "label": "deploy",
            "run": ["pwsh", "-File", "{data}/scripts/deploy.ps1", "-Env", "{env}", "-Tag", "{tag}"],
            "confirm": "Deploy {tag} to {env}?" } ] } ] }
  ```

  - Controls: `button` (an action), `select`, `text`, `checkbox`. The values of `select`,
    `text` and `checkbox` are kept per project in prefs, so a field keeps its last value.
  - `run` is an **argv array, never a shell string**. `{control}` placeholders are
    substituted inside single arguments only, so a text field's value can't become a
    second command (guardrail: no shell interpolation of user strings). Whoever wants a
    shell writes `["pwsh", "-Command", "…"]` themselves, with no placeholders inside it.
  - Also substituted: `{root}` (the project root), `{data}` (the project's notes folder,
    for synced scripts) and `{branch}`. `cwd` defaults to `{root}`.
  - An action may set `confirm` (a question shown before it runs), `long` (it keeps
    running until stopped, like a dev server) and `env` (extra variables).
  - A `text` control may set `pattern`; the action stays disabled until the value
    matches.
- **Build:**
  - **Backend** `src-tauri/src/plugins/`:
    - `plugins_read(projectId)` → the parsed file, or the validation errors with their
      JSON paths.
    - `plugins_write(projectId, text, baseRevision)` uses the same revision rule as notes
      (a stale base is refused). Duck's writes and the editor go through it.
    - A `notify` watcher on the notes root emits `plugins-changed { projectId }`.
  - **Toolbar** (`src/panels/ProjectToolbar.tsx`): the active project's plugins, in the
    title bar left of palette / templates / layout, with a separator before them. Same
    mono style as `PaletteButton`.
    - Each plugin is a group of its controls.
    - When they don't fit, the last groups fold into a "▾ more" menu.
    - An invalid file shows a single "⚠ plugins" item that opens the file and lists the
      errors.
    - Every action is also a palette entry ("build: installer").
  - **Task runs:**
    - An action runs in a **task panel**, a terminal panel titled after the action. It
      spawns the argv directly: a new `SpawnKind::Task` with `argv`, `cwd` and `env`,
      using `CREATE_NO_WINDOW` like the other children.
    - Running it again reuses its panel. If the previous run is still going, it asks
      first.
    - The PTY gains a `pty-exited { id, code }` event (it has none today).
    - The button shows the run's state: running (spinner), then ✓ or ✗ with the exit
      code for a minute. A `long` action's button becomes ■ stop while it runs.
    - Task panels round-trip in layouts and presets like shells. A task that was
      running when the app closed comes back dormant (not restarted).
  - **Hot reload:** saving the file (from anywhere: the editor, Duck, a sync pull)
    redraws the toolbar within a second, with nothing compiled and no window reload.
    "Plugins: reload" in the palette re-reads the file for the rare missed event.
    "Plugins: edit" opens `plugins.json` in the editor panel.
  - **SSH projects:** v1 runs actions on this machine. Running them on the host through
    the remote shell path is a later option.
- **Key files:** new `src-tauri/src/plugins/`, `src-tauri/src/pty/mod.rs` (task kind,
  exit event), new `src/ipc/plugins.ts`, new `src/state/plugins.ts`, new
  `src/panels/ProjectToolbar.tsx` and the task panel, `src/App.tsx` (`TitleBar`),
  `src/panels/Workspace.tsx`, `src/state/layout.ts`, the palette.
- **Done when:**
  - Workbench's own `plugins.json` gives an "installer" button that runs a release build
    in a task panel and ends ✓, and a "dev" button that starts a dev instance and stops
    it.
  - A select + text + button plugin passes both values as single arguments: a test with
    `a & calc` in the text field prints that literal string.
  - Editing the file updates the toolbar without a restart, and a broken file shows the
    ⚠ item with the error's path.
  - Unit tests cover the parser (unknown fields, placeholders, patterns) and argv
    substitution.
- **Out of scope:** code plugins; actions on the SSH host; plugin output parsed into
  anything beyond the exit code.
- **As built (2026-10-19):**
  - **The file:** `<app data>/notes/<projectId>/plugins.json` (`notes.dev/` for a debug
    build), as decided. The format is the one above, with these additions:
    - A `button` control is `{ "type": "button", "action": "<action id>" }`. It places that
      action among the fields; actions no button places are drawn after the fields.
    - A `checkbox` fills `{id}` with its `on` / `off` text (default `"true"` /
      `"false"`). An argument that is exactly `{id}` and comes out empty is dropped, so
      `"on": "--release", "off": ""` adds a flag or nothing.
    - Only `{` + an id + `}` is a placeholder. Any other brace is text, so pwsh blocks
      and JSON pass through, and `{{` / `}}` are a literal brace.
    - Every problem is reported at its JSON path (`plugins[1].controls[0].pattern`):
      unknown fields, a missing or wrong `version`, bad ids, duplicates, a select
      default that isn't an option, a pattern that isn't a regex, unknown placeholders,
      a button naming no action.
  - **Rules that keep a value from becoming a command**, in
    `src-tauri/src/plugins/format.rs`:
    - The webview never sends an argv. A run names the plugin, the action and the field
      values. `pty_spawn` (kind `task`) re-reads the file, checks the values (the select
      option, the text pattern) and fills the placeholders itself.
    - The program (`run[0]`) can only use `{root}`, `{data}` and `{branch}`.
    - A control's placeholder is refused where an interpreter reads it as code: after
      `cmd /c`, after `pwsh -Command` (and abbreviations), in the script after
      `bash -c` (or `-lc`), `node -e`, `python -c`, `ruby`/`perl -e`.
    - A batch file (`npm` resolves to `npm.cmd`) runs as `cmd.exe /d /c call <path>
      …`, because `call` keeps cmd from stripping the quotes around a path with spaces.
      Batch files re-read their arguments as a command line, so a control value
      holding `& | < > ^ ( ) % ! "` or a control character is refused there. An `.exe`
      gets any value as one argument. A `.ps1` runs through `pwsh -File` (or
      `powershell.exe` when pwsh isn't installed).
  - **Backend** `src-tauri/src/plugins/`:
    - `plugins_read` returns `{ path, revision, file, problems }`.
    - `plugins_write(projectId, text, baseRevision)` follows the notes revision rule
      (a stale base gives `stale:`). It also refuses text that doesn't parse, and
      returns the problems, so Duck (W5) can't leave the toolbar broken.
    - `plugins_init` creates the file with a starter `git status` action when there
      is none.
    - A `notify` watcher on the notes root emits `plugins-changed { projectId }`,
      coalesced over 150 ms.
  - **PTY:**
    - `SpawnKind::Task`; the spawn result carries the filled argv for the panel.
    - `pty-exited { id, code }` comes from a per-spawn watcher that polls the child
      every 250 ms. It doesn't wait for the end of the output, because under ConPTY
      the pipe can stay open after the child is gone. Each spawn has a generation, so
      a killed or respawned child reports nothing.
    - Stopping a task kills its whole tree with `taskkill /T /F` (`kill -TERM -pgid`
      on Unix): `cmd → npm → node → vite` would otherwise outlive the stop.
    - `CREATE_NO_WINDOW` doesn't apply to ConPTY children, which have no console
      window; it is used for `taskkill`.
  - **Frontend:**
    - `state/plugins.ts` holds the last read per project and the field values
      (prefs `pluginValues`, keyed `pluginId.controlId`). `state/pluginModel.ts` has
      the pure helpers, tested in `pluginModel.test.ts`. `state/tasks.ts` holds the
      task panels. `panels/pluginRun.ts` has run, stop and edit, and the confirm
      questions.
    - `panels/ProjectToolbar.tsx`:
      - The groups are measured in an off-screen row, and the ones that don't fit
        fold into "▾ more". The project name gives up the room down to 120 px.
      - A broken file shows "⚠ plugins": it opens the file and lists the problems
        with their paths.
      - A button shows a spinner while its run goes, "■ stop …" for a `long`
        action, then ✓ or ✗ with the exit code for a minute.
      - Enter in a text field runs the plugin's first action.
    - `panels/TaskPanel.tsx`:
      - A header shows the label, the argv that ran and the working dir. A footer
        shows the state, with **stop** and **run again**.
      - The terminal is keyed on the run number, so a re-run starts on a clean screen
        in the same panel. A stopped run keeps its output.
      - Task panels round-trip in layouts and presets (`tasks`, defaulting to `[]`,
        no schema bump) and come back dormant.
    - The palette lists every action of the active project, plus **Plugins: reload**
      and **Plugins: edit** (unbound keymap commands).
  - **Not as planned:** the editor saves `plugins.json` through its usual
    `write_file`, like any other file, not through `plugins_write`. The editor has no
    revisions. The watcher redraws the toolbar either way.
  - **SSH projects:** actions run on this machine. A `cwd` that only exists on the host
    fails with a message saying so.
  - **Tests:**
    - `plugins::format`: the parser (unknown fields, problems at their paths, ids,
      placeholders, the program and shell-code rules, patterns) and substitution (single
      arguments, checkboxes, stale values, the batch-file wrapping and refusals).
    - `plugins`: read, write and init.
    - `pluginModel.test.ts`.
  - **Checked live** (debug app; a `plugins.json` for the workbench project, with
    `cwd` pointed at this worktree):
    - **echo** (a select, a text field, and
      `node -e "console.log(JSON.stringify(process.argv.slice(1)))" {mode} {text}`)
      with `a & calc` printed `["one","a & calc"]` and ended ✓. No calculator
      started.
    - The same value into a `.cmd` script was refused with the reason, and nothing ran.
    - Adding an unknown field to the file turned the toolbar into "⚠ plugins" within
      a second; its list showed `plugins[0].actions[1].lon`. Restoring the file brought
      the toolbar back.
    - A `long` action running `npx vite --port 1441` showed "■ stop dev". Stop freed
      the port and ended the vite process (a grandchild); the output stayed, marked
      "■ stopped".
    - After a restart, every task panel came back dormant, and the text field kept its
      value.
    - The real "dev" action (`npm run tauri:dev`) wasn't run from the debug app: it
      would fight that app's own dev server for port 1430. Vite stood in for it.
    - **installer** (`npm run tauri:build`) ran the release build in its task panel,
      wrote `Workbench_2.0.3_x64-setup.exe`, and ended ✓ with exit 0. The button showed
      the spinner, then ✓.
    - **Plugins: edit** from the palette opened `plugins.json` in the project's editor.

### Track S — Showing media in sessions

Agents often show their work as pictures, videos or sound. Today they save a file and
open it in another app (a media player, the photo viewer), so the windows pile up. This
track lets an agent show a file **in the session itself**: a short strip of thumbnails
in the transcript, opened in a viewer inside the console only when clicked. Asked for
on 2026-11-24, to be built **after the fleet plan's F9** (S3 needs F9.2).

**Decided (2026-11-24):**
- **An explicit tool, not guessing.** Workbench gives its sessions a `show_media` tool.
  Watching for written files would catch scratch files, miss the ones that matter, and
  can't know what the agent meant to show.
- **Only Workbench's sessions get it.** The tool is an HTTP MCP server on the hook
  server's port, passed to `claude` with `--mcp-config` when Workbench starts a console
  (`session_args`, next to `--session-id`). The URL names the instance, so a call knows
  its session without matching hook events. Nothing goes into `~/.claude.json`, and a
  `claude` started by hand doesn't see the tool. A project on an SSH host doesn't get it,
  since its files are on that host.
- **In Workbench, not a Claude Code plugin.** Workbench already installs its own hooks.
  A plugin would only help if the tool were wanted outside Workbench.
- **Only registered files are served.** A file is served only when an agent showed it,
  by its id. No route reads an arbitrary path.
- **Other machines (S3):** small files are fetched and shown, and big ones offer
  **Open on <machine>**, which opens them in the default app over there.

#### Step S1 — Pictures that tools return, in the transcript

- **Goal:** Screenshots and pictures returned by tools (a browser MCP's screenshot,
  `Read` on an image) show in the transcript. Today only pasted pictures do:
  `toolResult` (`transcript/model.ts`) keeps a result's text and drops its image blocks.
- **Depends on:** nothing.
- **Build:**
  - The model keeps a tool result's image blocks (type checked against the same list
    as pasted pictures).
  - The renderer draws them as the media strip described in S2 (thumbnails, a click
    opens the viewer), so S2 reuses both.
  - The phone's transcript (R4) shows them the same way.
- **Done when:** a session that takes a browser screenshot and one that `Read`s a PNG
  both show the picture under the tool call, and a click opens it full size inside the
  console panel. The fixture tests cover a result with text and two images.
- _(Built, 2026-11-24:
  - **The model:** `ToolItem.images` (`transcript/model.ts`), from the result's image
    blocks, checked against the same list as pasted pictures (`imageOf`, shared by
    both).
  - **The strip and the viewer:** `src/transcript/media.ts` (new), framework-free like
    the renderer:
    - `mediaStrip` draws the thumbnails, 120 px high and scrolling sideways. A tool's
      strip sits under its card, outside it, so it shows while the card is closed.
      Pasted pictures use the same strip.
    - `openMediaViewer` opens over the panel showing the transcript. A picture fits
      the panel (never enlarged), and there's 1:1, zoom (wheel, pinch, the buttons, `+`
      and `-`), pan (drag), double-click between fit and 1:1, the arrow keys through
      every thumbnail in the transcript, and Esc. Its keys and clicks don't reach the
      transcript under it.
    - `attachMediaViewer(scope, host)` is how a view gets the viewer.
  - **Where it shows:** the console's transcript (`TranscriptView.tsx`), the remote
    console tab (`RemoteConsole.tsx`, F9.2), the phone (`pwa/transcript.ts`, over
    `#tx-view`), and the office sidebar (`office/panel.ts`), which also uses the
    renderer.
  **Checked:**
  - `model.test.ts`: a result with text, two pictures and an SVG keeps the two.
  - `render.test.ts`: the thumbnails are outside the closed card, a tool with no
    pictures is the card alone, and a pasted picture is a thumbnail.
  - `media.test.ts`: the viewer opens at the clicked picture, the arrows go across
    strips and wrap, Esc closes it and its keys stay in, and there's one viewer per
    host.
  - Headless Edge, on a page built from the real renderer: the strip, the viewer
    fitting a tall picture, the arrows, 1:1 and Esc.
  Live test owed: the Done when, in the app, with a browser screenshot and a `Read` of
  a PNG.)_

#### Step S2 — The `show_media` tool, the strip and the viewer

- **Goal:** An agent shows a picture, video or sound file in its session instead of
  opening another app.
- **Depends on:** S1.
- **Build:**
  - **The tool.** `show_media({ paths: string[], caption?: string })` on
    `http://127.0.0.1:<hook port>/mcp/<instance>` (`src-tauri/src/media/`, new).
    - It checks each file and registers it in `workbench.db` (`session_media`: id,
      instance, path, size, type, modified time, when shown).
    - The result names what was shown and ends with a line the renderer reads,
      `media: <id> <id> …`, so the transcript (here and on other machines) knows
      which files the call showed.
    - A missing file is an error the agent sees. A type that can't be played here is
      registered anyway and shown as a file card.
    - The tool's description, and one line added through `--append-system-prompt`,
      tell the agent to use it instead of opening files in other apps.
  - **Serving.** A `wbmedia://<id>` URI scheme in the webview that serves registered
    files only, with `Range`, so a video plays without being read whole. A file that
    changed since it was shown is served as it is now. A deleted one shows "file gone".
  - **What plays here.** Pictures (png, jpg, gif, webp, avif, bmp, svg as an
    `<img>`), video (mp4, webm, and mov when it's H.264), and sound (mp3, wav, ogg,
    m4a, flac). Anything else gets a file card with **Open externally** and **Show in
    folder**.
  - **In the transcript.** The `show_media` call draws as a strip of thumbnails about
    120 px high, scrolling sideways, with the caption. A video shows its first frame
    and a play mark, and a sound file a small player.
  - **The viewer.** A click opens the viewer over the console panel only, not the
    whole window:
    - pictures fit to the panel, with 1:1, zoom and pan;
    - video and sound have their controls;
    - the arrow keys move through the session's media, and Esc closes it.
  - **Pop out** moves an item into a dockable media panel, like the preview panel
    (`PreviewPanel.tsx`), restored with the layout.
  - **In terminal view.** The console tab gets a media badge with how many files were
    shown since you last looked. A click opens the session's media tray (all of it,
    newest first) with the same viewer.
  - **Opening apps anyway** _(setting, on by default)_: a `PreToolUse` hook answer
    refuses a shell command that only opens a media file (`start`, `Invoke-Item`,
    `ii`, `explorer`, `open` with a media extension), with the reason "use
    show_media". If the hook server doesn't answer with decisions yet, this adds it.
- **Key files:** `src-tauri/src/media/` (new), `src-tauri/src/hooks/server.rs`,
  `src-tauri/src/pty/mod.rs` (`session_args`), `src-tauri/src/db/` (the table),
  `src/transcript/model.ts`, `src/transcript/render.ts`, a new
  `src/panels/MediaViewer.tsx` and `MediaPanel.tsx`, `src/panels/ConsolePanel.tsx`.
- **Done when:**
  - A session asked to render a chart calls `show_media`. The chart shows under the
    call and opens in the viewer, and no other app's window opens.
  - A 200 MB mp4 shown the same way plays and seeks at once.
  - An agent that tries `start out.png` is refused and uses the tool.
  - The badge counts in terminal view, and its tray opens the same files.
  - A request for an unregistered id or a path gets nothing.
  - A `claude` started by hand has no `show_media`.
- _(Built, 2026-11-24:
  - **The tool:** `src-tauri/src/media/mod.rs` (new), at `/mcp/<instance>` on the hook
    server's port (merged into its router in `hooks/server.rs`).
    - `launch_args`, called at the end of `pty::session_args`, writes the session's
      MCP config to `<app data>/media/<instance>.mcp.json` (a file, so no launcher
      quoting can break the JSON). It passes `--mcp-config <file> --allowedTools
      mcp__workbench__show_media --append-system-prompt <the line>`. Both list flags
      take several values, so each is followed by a flag.
    - **Changed from the plan:** the tool is allowed up front. Without that, every call
      would stop at a permission prompt in the default mode.
    - **Added:** a token. The URL names the instance, and the call must carry a token
      made from it and a secret drawn at startup (`MediaState::token`). Without it,
      anything on the machine could register any path for any session.
    - A missing file fails the whole call, and nothing is registered.
  - **The table:** `session_media` (migration v23). `media_info`, `media_list` and the
    refusal setting's get/set are commands.
  - **Serving:** `media/serve.rs`, the `wbmedia` scheme, registered asynchronously in
    `lib.rs`. It serves a registered id only. A `Range` is honoured, and an open-ended
    one gets at most 4 MB per answer. A gone file is `410`, and `no-store` means a
    changed file is served as it is now.
  - **Refusing opens:** `media/refuse.rs`. A `PreToolUse` for `Bash` or `PowerShell`
    whose command only opens media files (`start`, `cmd /c start`, `Invoke-Item`,
    `ii`, `explorer`, `open`, `xdg-open`) is answered with a `deny` and the reason.
    The hook server already answered with decisions (T4). A command that does
    anything else as well (`python plot.py && start out.png`) is left alone. The
    setting is `media_refuse_open` in `meta`, on unless set to `0`, and its checkbox
    is in the media tray.
  - **The transcript:**
    - `ToolItem.shown` (`model.ts`) is read from the `media:` line of an
      `mcp__*__show_media` result, together with its caption.
    - The renderer takes a `MediaSource` (`RenderOptions.media`) that turns ids into
      thumbnails. Until it answers, the strip shows grey boxes. With no source (the
      phone, the office, another machine's session until S3), it shows "not available
      here" cards.
    - The card reads "Show media" with the paths.
  - **The strip and viewer** (`transcript/media.ts`) now handle video (its first
    frame and a play mark), sound (a small player in the strip that plays in place)
    and file cards, plus "file gone" and "changed since it was shown".
    - The viewer shows a video or sound with its controls. A video that can't play
      here (a mov that isn't H.264) turns into the file card.
    - A file card offers the host's **open externally** and **show in folder**, and
      **pop out** moves an item into a panel.
  - **Desktop:** `src/state/media.ts` holds the source (an info cache over
    `media_info`), the actions, the unseen counts fed by the `media-shown` event, and
    the tray state.
    - `MediaPanel.tsx` is the dockable panel (`media` component), restored with the
      layout.
    - `MediaTray.tsx` holds the header's **media · N** button, shown in terminal view
      once the session has shown anything, and the tray over the console, newest
      first.
    - The transcript view on screen counts as having looked.
  **Checked:**
  - Rust (`media/tests.rs`): extensions; registering and the result's text with its
    `media:` line; changed and gone; a missing file registering nothing; unknown ids;
    per-session tokens; the config; the handshake and `tools/list`; which commands
    are refused; the `PreToolUse` denial; `Range` parsing; sizes.
  - Vitest: the `media:` line and caption (none for errors), the strip filled from a
    source and the cards without one, each kind's thumbnail, a sound's player not
    opening the viewer, the video's controls, the file card's actions, and pop out
    (none for a gone file).
  - The installed `claude` (2.1.332) takes `--mcp-config`, `--allowedTools` and
    `--append-system-prompt`.
  **Live test owed:** the whole Done when in the app: a session drawing a chart, the
  200 MB mp4 seeking, `start out.png` refused, the badge and tray, and an unknown id
  getting nothing.)_

#### Step S3 — Media from another machine

- **Goal:** A session on the other machine (fleet plan F9.2) shows its media here
  too. Small files are fetched, and big ones are opened over there.
- **Depends on:** S2, fleet plan F9.2.
- **Build:**
  - **The route.** `GET /api/media/<id>` on the remote server (bearer auth, `Range`),
    serving that machine's registered files only. It's added to the relay's
    `MACHINE_ROUTES` (`remote/relay.rs`) and to the phone's list (`pwa/machine.ts`).
  - **What's fetched.** Pictures up to 20 MB and video or sound up to 50 MB, streamed
    with `Range` and kept in a cache on this machine (500 MB, least recently used
    goes first). The relayed transcript already carries the `media:` line, and a
    metadata call (`/api/media/<id>/info`) gives the size and type before anything is
    fetched.
  - **Bigger than that:** a card that says "1.2 GB video on laptop", with **Open on
    laptop** (an `openMedia` remote action: that machine opens it in its default
    app) and **Fetch anyway**.
  - **The phone** gets the same strip and rules through the same route.
- **Key files:** `src-tauri/src/remote/server.rs`, `src-tauri/src/remote/relay.rs`,
  `src/remote/protocol.ts`, the relayed transcript source from F9.2, `src/pwa/`.
- **Done when:** from the desktop, a laptop session's screenshot shows in its strip
  and opens in the viewer. A 30 MB clip plays. A 1 GB render shows the card, and
  **Open on laptop** opens it in the laptop's player. The phone shows the same
  screenshot. Live test owed: on the two machines.
- _(Built, 2026-11-24:
  - **The route:** `remote/media.rs` (new), `GET /api/media/{id}` and
    `/api/media/{id}/info`. They have the same bearer check as the other routes and
    serve registered files only, through `media::serve::registered`, the same code as
    the `wbmedia` scheme. The info leaves the path out.
    - `api/media` is in the relay's `MACHINE_ROUTES` and in the phone's list.
    - **Added:** the relay now passes a request's `Range` through, and a response's
      `Content-Range` and `Accept-Ranges` back. Without that, a relayed video couldn't
      seek.
  - **This machine:** `media/fleet.rs` (new) serves `wbmedia://…/m/<machine>/<id>`.
    - It asks that machine for the info first, through `FleetView::get`, a signed GET
      over the peer link's session.
    - Within the limits it fetches the whole file once into
      `<app cache>/fleet-media`, then serves ranges from there. The least recently
      used file goes first above 500 MB, never the one just fetched.
    - A cached file whose size no longer matches is fetched again. One that's still
      cached shows while that machine is away.
    - **Fetch anyway** (`?big=1`) passes each range straight through and caches
      nothing.
    - `fleet_media_info` is the command for the strip.
  - **The strip:** `transcript/peerMedia.ts` (new) is shared by the desktop and the
    phone, so it has no Tauri in it.
    - `peerRef` applies the limits. A bigger file is a card ("video on laptop") that
      keeps what it would be (`MediaRef.held`).
    - `heldActions` gives **open on laptop** and **fetch anyway**. The viewer's
      extra actions (`ViewerActions.more`) can answer with the fetched item, even
      later, and the viewer then plays it in place.
    - `state/fleetMedia.ts` is the remote console's source and actions
      (`RemoteConsole.tsx`).
  - **Open on laptop** is a new `openMedia` remote action, with the id only. The
    machine that has the file looks up its path and opens it (`remoteActions.ts`).
  - **The phone:** `pwa/media.ts` (new). A media element can't send the device token,
    so files are fetched with it into blob URLs, under the same limits. **Fetch
    anyway** fetches the whole file. The machine named is the one the page shows.
  - **Not done:** the office sidebar still shows "not available here" cards for
    files shown with the tool. It's a browser page on the office server, which has
    neither the scheme nor the phone's token. (Tool-returned pictures, S1, show
    there.)
  **Checked:**
  - Rust: the limits, the cache's eviction order (never the new file), the page's
    `%XX` decoding, and the relay's route list taking `api/media`.
  - Vitest (`peerMedia.test.ts`): the limits, the card for a big file and for a gone
    or unknown one, and in the viewer **open on laptop**, then **fetch anyway**
    playing the video in place.
  - The phone's bundle builds (`build:pwa`).
  **Live test owed:** the Done when, on the two machines and the phone.)_

### Track J — The daily log

What got done each day, in plain words, in a window of its own: per project, and
across every project with entries that day, from **every machine in the fleet**. It's
written to be read out at a standup for producers: what was done, not how. No code,
files, branches or commit ids. Work that was undone later in the day is one entry
that says so ("Added X; reverted later that day"), not two. Asked for on 2026-11-24.

**Decided (2026-11-24):**
- **Built last:** after the fleet plan's F9 and Track S, one at a time, nothing in
  parallel. It covers every machine from the start, so it needs F9.1.
- **Two passes.** A short capture pass runs while you work and turns what's new into
  rough notes. A tidy pass rewrites the day as a whole, because only the whole day
  shows that something was later reverted or redone.
- **Only the main runs it**, for every machine. The main reads the other machines'
  new transcript text and commits over the fleet link, the way Duck already reaches
  their sessions and `git` (F3.1). It spends Duck's budget, which lives on the main.
  When the main moves (F6.1), the new main carries on from the same state.
- **Kept in Duck's repo, so it syncs.** `daylog/` in Duck's data repo: the main is
  the only one that commits, every machine gets it as bundles (F5.2), and it's
  backed up to its `origin` with the rest. Not the notes repo: any machine writes
  there, and the log would clutter the notes list.
- **Notes are a union; entries are made from them.** Capture notes are only ever
  added, each keyed by its machine, session and transcript offset (or commit), so
  the same work is never noted twice. Entries are rewritten from the notes by the
  tidy. So after a split (F6.2: two machines each ran as main for a while), merging
  is a union of both sides' notes, and the days they touched are tidied again.
- **Any work counts**: finished, reverted, or left mid-run when the day ended
  (`in progress`).
- **A day runs from 04:00 to 04:00**, so work past midnight counts for the day it
  belongs to.
- **The all-projects view is grouped by project**, the busiest first, each with its
  entries in time order.
- **Entries can be edited or hidden by hand**, from any machine. An edited entry is
  kept as written, and later tidies leave it alone.
- **Refresh** runs a capture and a tidy now.
- **Quitting waits for the log**: with work since the last run, quitting first runs
  one, with a window that shows its progress.

#### Step J1 — The log: capture and tidy, on the main, for every machine

- **Goal:** Each project gets an ordered list of plain entries for each day, from
  every machine, kept up to date while you work and synced to all of them.
- **Depends on:** fleet plan F9.1, F5.2.
- **Build:**
  - **Sources, per machine, per project, per day:**
    - its sessions' transcripts, only the part past the last capture's offset (as
      the standup reads them: `list_project_sessions`, `readSessionBack`), read over
      the fleet port for another machine;
    - its commits on any branch, with their messages, from that machine (unpushed
      work counts). `Revert "…"` commits and branch resets (from the reflog) are
      marked as undoing earlier work.

    A machine that's off is read when it's back. Its work lands on the day it was
    done, and that day is tidied again.
  - **Capture** (every 30 minutes while some machine has new activity, and when a
    session ends): Haiku turns what's new into rough notes `{time, text, kind:
    done | started | undone | fixed, machine, source}`. Nothing new, no call.
  - **Tidy** (after a capture that added notes, at most once an hour, and a final one
    once the day is over, at the first idle moment): a stronger model gets the day's
    notes and current entries and writes the day again:
    - one entry per piece of work, in time order;
    - repeats merged, across machines too;
    - work later undone folded into its entry, with its status `reverted`;
    - work started and not finished kept as `in progress`;
    - small talk and dead ends dropped.

    A past day stops changing after its final tidy. It changes again only when late
    notes arrive (a machine that was off) or it's refreshed by hand.
  - **The files**, in Duck's repo:
    - `daylog/notes/<day>.jsonl` (only ever added to);
    - `daylog/days/<day>.json` (the entries: `{id, project, title, detail?, status,
      from, to, machines, edited}`, projects named by F9.1's matching);
    - `daylog/state.json` (the offsets per machine and session, and when each day
      was last tidied).

    Each run is one commit on the git queue, like the memory commits.
  - **The words.** The tidy prompt asks for plain, short, producer-facing lines, and a
    check removes anything that looks like a path, a code name in backticks, or a
    commit id.
  - **Cost.** It runs on Duck's budget, under its own purpose (`daylog`), and stops
    when the cap is reached. A day with nothing new costs nothing.
  - **Backfill.** On first run it offers to build the past 30 days from the
    transcripts and git history still on every machine, oldest first, in the
    background.
- **Key files:** `src/assistant/daylog.ts` (new; the passes, on the main's core),
  `src/assistant/port.remote.ts` (reading another machine's transcript and git log
  from an offset), `src-tauri/src/daylog/` (new; the files, the git and reflog reads),
  `src/assistant/index.ts` (started with the core, so it moves with the main).
- **Done when:** fixture tests:
  - A day where a feature was added in the morning and reverted in the afternoon
    tidies to one `reverted` entry.
  - A fix done on the laptop and finished on the desktop becomes one entry, marked
    with both machines.
  - A session cut off mid-run is an `in progress` entry.
  - No entry contains a path, backticks or a hash.
  - A capture with nothing new makes no call, and a note is never taken twice from
    the same offset.
  - An edited entry survives a tidy.
  - Two sides' notes after a split merge to the same day a single main would have
    written.

  Live (owed until it's used for a day): a day of real work on both machines reads
  as one sensible list by evening, on both machines.
- _(Built, 2026-11-24:
  - **Reading each machine:** `assistant/daylogSource.ts` (new, no Tauri) runs on the
    machine it reads. It's a new port member, `daylogActivity`, which the main calls
    on itself and over the fleet link on the others (in `REMOTE_METHODS`, with a
    5-minute timeout).
    - For each of the machine's own projects, it lists the sessions written since the
      last read and reads each on from its offset. That uses
      `transcript_read_session`, a new forward read by session id.
    - A session it hasn't seen is read back from its end to the floor: today's 04:00,
      or 30 days back for the backfill.
    - The lines are the transcript model's, as `readPlainText` writes them, each with
      its time.
    - It also reads the git activity (`daylog_git`): commits on every branch with
      their messages, `Revert "…"` marked, and the resets in the reflog.
    - A project's key is its git remote, else its name: F9.1's rule.
    - One answer is capped at about 3 MB of text. Past that it says `more`, and the
      next capture asks again.
  - **The passes:** `assistant/daylog.ts` (new), started in the core
    (`assistant/index.ts`) and run only where `duckHere`.
    - **Capture:** every 30 minutes, and a minute after a session ends. It makes one
      Haiku call per machine, project and day, with at most 40k characters a call.
    - A note names the chunks it came from: `<machine>:<session>:<offset>`,
      `commit:<hash>`, or a reset. A chunk already noted that day isn't sent again,
      so a commit seen on both machines is noted once.
    - A chunk with nothing worth a note gets an empty marker note, so it isn't read
      again.
    - A machine's offsets move only past what was noted. A failed call, the budget's
      cap, or a machine that's away leaves them where they were.
    - **Tidy:** Sonnet (`MAIN_MODEL`), one call per project and day with new notes.
      It runs at most once an hour for today, and at the first 5 idle minutes for a
      past day.
    - Entries edited or hidden by hand are kept as they are, and are given to the
      model as work not to write again.
    - An entry's id is `e-` and its first note's id, so it stays the same across
      tidies.
    - `plainWords` takes code in backticks, paths, file names and hex commit ids out
      of every note and entry.
    - Both calls use the purpose `daylog`, through `structured`.
  - **The files:** `src-tauri/src/daylog/` (new).
    - `daylog_load` and `daylog_save` read and write the notes, days and state. Notes
      are saved as a union by id, so none is ever dropped.
    - Each save is one commit on the git queue (`memory::commit`).
    - `daylog_days` and `daylog_day` read the copy this machine has: its own
      workspace on the main, else the mirror of the main's (`Fleet::duck_mirror`).
      They're for J2.
  - **A split:** `daylog_own_notes` returns a machine's own workspace notes from
    the last 14 days, plus those on the `fleet/before-term-*` branches a promotion
    kept.
    - The main takes them in (`takeNotes`) 90 seconds after its core starts, and on
      `fleet-merged`.
    - Where two capture runs noted the same chunk, the tidy reads only the run whose
      least note id is smaller (`notesForTidy`). Either order gives the same day.
  - **Deviation:** the backfill (`DayLog.backfill`, 30 days, oldest first) is built,
    but it's offered in J2's window, which shows the state's `backfill`. J1 has no
    window to offer it in.
  **Checked:**
  - Vitest (`daylog.test.ts`), with fake machines read through the real
    `readActivity` and a fake model:
    - add then revert is one `reverted` entry;
    - laptop then desktop is one entry with both machines;
    - cut off is `in progress`;
    - no path, backtick or hash survives;
    - nothing new makes no call, and an offset is never noted twice;
    - a machine that was away lands later;
    - the cap stops the run and the rest is read next time;
    - an edited entry survives a tidy;
    - a split's two sides give the same day.
  - Rust: the log and reflog parsing, a real repo's commits and reset, the union and
    the save, and an old main's branch notes.
  - Whether the models' wording is good can only be judged on real work.
  **Live test owed:** the line above, on both machines.)_

#### Step J2 — The daily log window

- **Goal:** Read any day's log, per project or for all of them, on any machine.
- **Depends on:** J1.
- **Build:**
  - **A window of its own** (`index.html?window=daylog`, like the voice overlay's),
    opened from a title bar button, the command palette and a shortcut. One window:
    opening it again focuses it. It reads this machine's copy of Duck's repo, so it
    works with the main away (as of the last sync, which it says).
  - **The day bar:** `‹  Tuesday, 24 November  ›` and a calendar button. `›` is
    greyed on today. The calendar is a month grid: days with entries are marked,
    days in the future can't be picked, and **Today** jumps back.
  - **The list.**
    - **All projects** (the default): every project with entries that day, grouped,
      the busiest first.
    - **One project:** picked from a side list of the day's projects, each with its
      count.
    - Each entry is its title, a short detail line when there is one, the time, a
      small machine mark, and a `reverted` or `in progress` mark. Reverted entries
      are dimmed.
  - **Today is live:** it updates as each tidy reaches this machine, with
    "updated 14:20".
  - **Refresh** asks the main to run a capture and a tidy now, and shows its progress
    in the window. With the main unreachable, it's off and says why.
  - **Edit and hide** from an entry's menu. On a machine that isn't the main, the
    change goes to the main over the fleet link, and the main commits it.
  - **Copy** puts the day (or the project) on the clipboard as plain text, ready to
    paste into a chat.
- **Key files:** `src/daylog/` (new: the window's page, `DayBar`, `Calendar`, the
  list), `src-tauri/src/window.rs`, `src/keyboard/keymap.ts`, `src/App.tsx` (the
  button), `src/assistant/fleetHosts.ts` (refresh and edits to the main).
- **Done when:** the window opens on today with all projects, `‹` and `›` move by day
  (`›` greyed on today), the calendar jumps to a marked day, a project's view shows
  only its entries, Refresh from the laptop runs on the desktop (the main) and the
  laptop's window updates, an edit made on the laptop sticks after the next tidy, and
  Copy pastes clean text.
- _(Built, 2026-11-24:
  - **The window:** `window_open_daylog` (`window.rs`) opens
    `index.html?window=daylog` with the app's profile, or shows and focuses the one
    already open. It has its own capability, `capabilities/daylog.json`, and
    `main.tsx` renders `daylog/DayLogWindow.tsx` for it.
    - It opens from the title bar's **log** button, the palette's "Open the daily
      log", and **Ctrl+Shift+U** (`openDayLog`). Ctrl+Shift+J is the notes'.
  - **What it reads:** `daylog_days` and `daylog_day` read this machine's copy: Duck's
    own workspace where Duck's main is, else the mirror of the main's
    (`Fleet::duck_mirror`).
    - The status line says when the day was last tidied ("updated 17:20") and, on a
      mirror, when it last synced.
    - It looks again every 15 seconds, and at once on `daylog-changed`, which a save
      emits on the main.
  - **The day bar and calendar:** `daylog/model.ts` (new, pure) moves by day,
    titles it, and lays out the month Monday first.
    - Days with entries are marked, future days can't be picked, and **Today** jumps
      back.
    - `›` is greyed on today, and the arrow keys move by day.
  - **The list:** all projects by default, grouped with the busiest first. A side
    list picks one project and shows each with its count.
    - Each entry shows its time, title, detail line, machines, and a `reverted`,
      `in progress` or `edited` mark.
    - Reverted and hidden entries are dimmed. Hidden ones are left out until
      "N hidden: show".
  - **Refresh, edits and the backfill:** these go to Duck's main as new Duck
    protocol messages, `daylog.run` (`refresh`, `backfill`, `declineBackfill`) and
    `daylog.edit`, answered with `daylog.step` and `daylog.done`.
    - The window has no Duck of its own. It asks the main window over Tauri events
      (`assistant/daylogBridge.ts`, new), and the main window sends through its
      drawer's transport: to this machine's Duck, or over the fleet link to the
      main's.
    - **Deviation:** this goes through the drawer's link, not through
      `fleetHosts.ts` as the plan said. That link already carries the protocol both
      ways (F3.1b).
    - With the main unreachable, Refresh and the entry menu are off, and the status
      line says why.
    - The run's steps show as it goes: reading a machine's sessions, writing up,
      tidying, saving.
  - **The backfill offer** (J1's) is a banner here while the log's state says it
    hasn't been offered: **build** or **no thanks**.
  - **Copy** puts the day, or the one project shown, on the clipboard as plain text.
  **Checked:**
  - Vitest:
    - `daylog/model.test.ts`: moving across months, the calendar's weeks, marks and
      future days, the grouping and the copy text;
    - `daylogBridge.test.ts`: a run goes to the main and its steps come back; an
      unreachable main gets the reason and nothing is sent.
  - The window, rendered from the real bundle in headless Edge with a mocked Tauri
    backend: the day bar, the backfill banner, both machines' entries with their
    marks, the calendar with a marked day and greyed future days, and the entry
    menu.
  **Live test owed:** the Done when, on the two machines (Refresh from the laptop
  running on the desktop, an edit made on the laptop surviving a tidy).)_

#### Step J3 — Quitting waits for the log

- **Goal:** Closing Workbench never leaves the day's log behind.
- **Depends on:** J2.
- **Build:**
  - **When.** On quit (the tray's Exit, `shutdown.rs`, before anything is stopped),
    if this machine's sessions have work past the last capture's offsets, or this
    machine is the main and any machine has.
  - **The run.**
    - On the main: a capture and a tidy of today, and the commit.
    - On another machine: it asks the main to capture this machine's work and tidy,
      and waits for that commit to arrive (so its own copy is current too).
  - **The window**: "Updating the daily log", with the steps as they go (reading the
    laptop's sessions, writing up, tidying the day, saving) and **Quit anyway**.
    When it's done, the quit carries on by itself.
  - **The main unreachable** (a machine closing on its own): the window says so, and
    offers **Quit anyway**. Nothing is lost: the offsets are where they were, and the
    main reads the work the next time this machine is on.
  - **Limits.** It gives up after 3 minutes, says so, and quits. A Windows shutdown
    doesn't wait. Both are caught up on the next run, the same way.
- **Key files:** `src-tauri/src/shutdown.rs`, `src/daylog/` (the progress window),
  `src/assistant/daylog.ts`.
- **Done when:** quitting after work shows the window, runs, and quits by itself. It
  does this on the main and on the laptop (which waits for the main's commit).
  Quitting with nothing new quits at once. **Quit anyway** quits at once. With the
  main gone, the laptop's quit says so, and the work shows up in the log after the
  next run.
- _(Built, 2026-11-24:
  - **The gate:** `shutdown::request_exit` now asks the main window first, with the
    `daylog-quit` event, and the quit (and the handover after it) carries on at
    `daylog_quit_finished`.
    - The window must say it's on it within 8 seconds (`daylog_quit_ack`), or the
      quit goes on. Either way it goes on after 185 seconds.
    - "Keep Workbench open" (`daylog_quit_cancel`), or calling off a handover, makes
      the next quit ask again.
  - **The run:** `assistant/daylogQuit.ts` (new), started from the shell in
    `assistant/index.ts`.
    - **On the main:** `DayLog.quitRun` captures every machine and tidies today.
      Then `daylog_flush` waits for the commit on the git queue (new
      `gitqueue::flush`), so the quit can't cut it off.
    - **On another machine:** it works only when this machine's sessions were
      written to after the main last read it. That time comes from the copy's state
      (`daylog_read_at`).
    - It then sends `daylog.run` through the drawer (as J2), waits for
      `daylog.done`, and syncs the mirror (`daylog_sync_mirror`, new
      `Fleet::sync_repo_now`) until its head moves.
  - **The window:** `panels/DayLogQuitOverlay.tsx` (new), "updating the daily log",
    with the steps as they go, **quit anyway** and **keep Workbench open**.
    - It shows only once a run has taken 0.6 seconds, so a quit with nothing new just
      goes.
    - When it shows, the main window comes up (`daylog_quit_show`), for a quit from
      the tray.
    - With the main unreachable it says so and waits for **quit anyway**.
    - At 3 minutes it says it gave up, and quits.
  - A Windows shutdown doesn't come through `request_exit`, so it doesn't wait.
  **Checked:**
  - Vitest (`daylogQuit.test.ts`):
    - on the main, nothing new quits at once with no window, and work shows the run
      and quits after it;
    - on the laptop, nothing new doesn't ask the main;
    - with work, it waits for the mirror's head to move;
    - with the main unreachable it waits;
    - the limit gives up and quits;
    - keeping Workbench open stops a later quit.
  - Rust: a flush waits for the jobs queued before it.
  **Live test owed:** the Done when, on the main and on the laptop.)_

#### Step J4 — The office standup reads the log

- **Goal:** The standup reports what the log says, so the two always agree, the
  standup covers every machine, and it costs less.
- **Depends on:** J1.
- **Build:** `officeStandup.ts` takes the day's entries for each project from Duck's
  repo instead of reading transcripts. One short Haiku call turns them into the
  team's spoken lines (the format it has now, `done` and `next`). A day with no log
  (from before J1, not backfilled) falls back to the transcript reading.
- **Key files:** `src/state/officeStandup.ts`, `src/remote/standup.ts`.
- **Done when:** the standup's lines match the log's entries for the day, including
  the laptop's work, a reverted entry is said as reverted, and a day from before the
  log still gets a standup.
- _(Built, 2026-11-24:
  - **Which day:** `standup` in `state/officeStandup.ts` first asks the log
    (`StandupLog`).
    - The log covers the days from the day it began (`startedAt`, now returned by
      `daylog_days`), or 30 days before that once the backfill is done.
    - Going back from yesterday, the first covered day with entries that aren't
      hidden is the standup's day.
    - A week the log covers with nothing in it is a quiet week.
    - Reaching a day from before the log, it reads the transcripts as before.
  - **The lines:** one Haiku call (`LOG_SYSTEM`, the `office_standup` purpose) for the
    busiest projects at once.
    - Each project's entries go in with their status, and a reverted entry is said as
      reverted. In-progress work goes to `next`.
    - The lines go through the same `cleanReport` as before.
  - **Every machine:** the entries are read from this machine's copy (Duck's own, or
    the mirror of the main's), so the laptop's work is in them.
    - A project this machine has is named as here and keeps its id. The match is by
      the log's key: the git remote, else the name.
    - A project only another machine has goes under the log's key, and the office
      gives it to whoever's free.
  - `sessions` in a report from the log is its number of entries. The office doesn't
    show it.
  **Checked:**
  - Vitest (`officeStandup.test.ts`):
    - yesterday from the log in one call, with `[reverted]` and `[in progress]` in the
      input and hidden entries left out;
    - the laptop-only project reported under its key;
    - a day before the log read from the transcripts;
    - a covered, empty week is quiet.
  - The phone and office bundles build.
  **Live test owed:** the Done when, on a morning after a logged day with the
  laptop's work in it.)_

---
