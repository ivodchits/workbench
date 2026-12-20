# Workbench

A desktop cockpit (Windows first, Linux planned) for supervising many Claude Code agents
across many projects. It answers one question at a glance: **where is my attention
needed?** Light editing, git and shells are built in, so you rarely leave it.

## Status

**3.2.2.** In daily use. What's there:

- **Sessions:** Claude Code in real terminals, with a transcript view and composer, choice
  cards for questions and permissions, queued prompts, per-session effort, and resume.
- **Review:** diffs with inline comments to the agent, a full Git panel, project notes, and
  pictures and clips that agents show (`show_media`).
- **Project toolbar:** per-project buttons and fields that run your scripts, defined in a
  file.
- **Duck:** an assistant with voice, memory, plan autopilot, worker sessions and a trust
  policy for answering prompts.
- **The phone:** a web app and an Android app, with sessions, Duck, notifications and
  notes.
- **The fleet:** several machines as one. Sessions, media and notes cross between them,
  and an off machine can be woken.
- **Autonomous mode:** an orchestrator keeps worker sessions busy on a project and brings
  you only the decisions it shouldn't make alone.
- **The office:** the same sessions as a pixel-art office in the browser, with Duck, games
  and tutors.

Being built now: the [efficiency plan](documentation/efficiency-plan.md).

## Develop

```sh
npm install          # once
npm run tauri:dev    # run the app
npm run tauri:build  # build the installer
npm test             # the frontend tests (vitest)
```

Both Tauri commands build the phone's page (`src/pwa/`) and the office (`src/office/`)
first. To run `cargo` directly in `src-tauri/` on a fresh clone or worktree, run
`npm ci`, `npm run build:pwa` and `npm run build:office` once beforehand. The Android app
lives in `duck-android/`.

## Documentation

- [Design](documentation/claude-code-workbench-design.md) and the original
  [development plan](documentation/claude-code-workbench-development-plan.md): the
  architecture, the settled decisions and the Definition of Done every step follows.
- Plans, one per area: [improvements](documentation/workbench-improvement-plan.md),
  [Git panel](documentation/git-panel-improvement-plan.md),
  [Duck](documentation/assistant-plan.md), [office](documentation/office-plan.md),
  [fleet](documentation/fleet-plan.md), [autonomous mode](documentation/autonomous-plan.md),
  [tutors](documentation/tutors-plan.md), [profiles](documentation/profiles-plan.md),
  [efficiency](documentation/efficiency-plan.md). Finished tracks are moved to
  [`documentation/archive/`](documentation/archive/).
- [Duck's architecture](documentation/duck-architecture.md): how the assistant's code fits
  together.

## Stack

Tauri 2 (Rust core, system webview) · React and TypeScript · `dockview` panels ·
`portable-pty` with `xterm.js` · CodeMirror 6 · SQLite · an `axum` server for hooks and the
phone.
