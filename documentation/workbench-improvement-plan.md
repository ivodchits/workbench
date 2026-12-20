# Workbench — Improvement Plan (post-1.1)

A step-by-step plan for the next round of work: a **transcript view** for consoles (with
in-view answering of "needs you" prompts), **console fixes**, **drag-to-reference**, a
better **diff/review** loop, **project notes**, and a **remote** that is pleasant on a phone
and reachable without toggling Tailscale.

Companion to `claude-code-workbench-design.md` and
`claude-code-workbench-development-plan.md`. Same working rules as the Git panel plan:
**one step per session**, respect **Depends on**, honor the Definition of Done, and append
an **As built** note to a step when it lands.

Origin: a comparison against JetBrains Air (2026-10-12) plus four items from daily use.
Air's strengths were its review loop and context attachment; its structured chat depends on
ACP, which this plan deliberately does not adopt (see Guardrails).

---

## Scope statement

**In scope**

| Track | What |
|---|---|
| **C — Console** | Shift+Enter newline, scrollback limit, garbled/blank rendering with several consoles, overwritten output |
| **T — Transcript view** | A second rendering of a Claude console, built from the session transcript, toggled from the console tab at any moment; prompt composer; choice cards for "needs you" |
| **D — Drag to reference** | Drag a file onto a console to insert an `@path` reference |
| **V — Diff / review** | Better diff rendering, navigation, inline comments sent to the agent, "add to prompt" |
| **N — Notes** | A project notes panel, markdown, edited like any file; also readable and writable from the phone (R8) |
| **R — Remote** | Transcript view + choice cards + prompt-first input on the phone; creating a session from the phone; project notes on the phone; Tailscale Funnel so the remote is ready whenever the app runs; push notifications |
| **P — Plans** | An on-demand "open plan" button (never automatic) |
| **A — Agent review** | "Review with a fresh agent" |
| **M — Mods** | Run summary on done, as a Claude Code mod |
| **J — Daily log** | A window with what got done each day, per project and across all of them and every machine, in plain producer-facing words, built on the main from transcripts and git and synced in Duck's repo; the office standup reads it (added 2026-11-24) |
| **S — Showing media** | A `show_media` tool for sessions; pictures, video and sound shown in the transcript and a viewer instead of other apps; from other machines too (added 2026-11-24) |

**Out of scope (decided 2026-10-12):** before-request snapshots (git covers it),
a permission-mode switch, auto-opening plans, web preview device toolbar, editor blame,
Docker run environments, voice dictation, ACP / multi-vendor agents.

---

## Current state (audit, 2026-10-12)

**Console** — `src/panels/terminalPool.ts`, `src/panels/Console.tsx`,
`src/panels/ConsolePanel.tsx`, `src-tauri/src/pty/mod.rs`.

| Where | Finding |
|---|---|
| `terminalPool.ts:285-296` | `new Terminal({...})` sets no `scrollback`, so consoles keep xterm's default 1,000 lines. |
| `terminalPool.ts:301-308` | The custom key handler only handles Ctrl+Shift+C. Shift+Enter reaches the TUI as a plain Enter and submits. |
| `terminalPool.ts:302-305`, `:611` | Copy is `term.getSelection()`. Claude's TUI hard-wraps its own output, so copied text always carries those line breaks. Not fixable in the terminal; the transcript view is the fix. |
| `terminalPool.ts:74-85`, `:477-494` | `resyncViewport` rebuilds the WebGL glyph atlas and refreshes. It runs on focus, re-parent and tab-switch visibility — which matches the "garbled until I focus the panel" symptom. A console that is visible but never focused (side-by-side) gets no rebuild. **Hypothesis, not reproduced.** |
| `state/consoles.ts:27` | `WEBGL_CAP = 10`; shells use the DOM renderer. |
| `terminalPool.ts:314-322` | On WebGL context loss the addon is disposed; nothing re-renders or re-creates it. |
| `pty/mod.rs:34`, `:126-134` | 1 MiB raw-byte ring, replayed verbatim on attach. Eviction cuts at an arbitrary byte, so a replay can start mid-escape-sequence or mid-redraw. |
| `pty/mod.rs:142-149` | PTY is sized to the minimum across subscribers; every resize makes the TUI redraw in place. Suspected cause of "output rendered again on top of the previous output with an offset". **Hypothesis, not reproduced.** |
| `package-lock.json` | `@xterm/xterm` 5.5.0, `@xterm/addon-webgl` 0.18.0. |

**Transcript** — `src-tauri/src/transcript/mod.rs` already tails each live session's JSONL
incrementally (byte offset per session, 2 s poll) but extracts only `usage` and resume
summaries. `notify` is already a dependency (git watcher).

**Hooks** — `src-tauri/src/hooks/`. `PreToolUse`, `PostToolUse`, `PermissionRequest`,
`Notification`, `Stop` and friends are installed (`install.rs:39-56`). `HookEvent`
flattens every unknown field into `rest` (`events.rs:38-41`), so `tool_input` and
`transcript_path` **already reach the frontend** in the `hook-event` envelope; the status
engine just doesn't use them. The hook server answers immediately and never returns a
decision.

**Needs-you actions** — `src/state/remoteActions.ts`: approve = Enter, deny = Esc,
interrupt = Esc, written to the PTY. One place, by design (§11 caveat). No notion of
*which* options a prompt offers.

**Drag and drop** — `tauri.conf.json:21` has `dragDropEnabled: false`, so HTML5 drag and
drop works inside the webview (dockview depends on it) but an OS file drop carries no
filesystem path. There is no `draggable` / `dataTransfer` use anywhere in `src/`.

**Diff / review** — `src/panels/Diff/`.

| Where | Finding |
|---|---|
| `UnifiedDiff.tsx` | Flat list of coloured lines: no line numbers, no syntax highlighting, no intra-line changes, no side-by-side. Capped at 4,000 lines. |
| `Diff/index.tsx:39-56`, `:183-201` | "diff" and "edit" are separate modes; entering edit loses the diff. |
| `Diff/index.tsx:245-261` | Refresh is a manual button; `git/watch.rs` exists but the panel doesn't subscribe. |
| `Diff/index.tsx:281-339` | One file at a time, no next/previous-hunk keys, no "viewed" state. |
| `UnifiedDiff.tsx:82-93` | Hunk controls (stage / unstage / discard) exist but only the Git panel passes them. |

**Remote** — `src-tauri/src/remote/`, `src-tauri/src/remote/pwa/index.html`.

| Where | Finding |
|---|---|
| `remote/mod.rs:146-190` | Binds only to the Tailscale address (100.64.0.0/10). Both devices must have Tailscale up. |
| `pwa/index.html:551-565` | Mobile console renders at the desktop's cols and zooms down to fit — tiny text. |
| `pwa/index.html:484-488`, `:577-582` | Raw keyboard sends each keystroke over the socket, no local echo. |
| `pwa/index.html:303-314` | Approve / deny only. No option list, no question text. |
| `pwa/sw.js` | No push handling. Plain HTTP on a tailnet IP is not a secure context, so service worker registration and install likely don't work today. **Not verified.** |
| `remote/server.rs:238-249`, `:312-321` | Bearer token travels in the WebSocket URL query. `/pair` has no rate limit. Acceptable on a tailnet, not on the public internet. |
| `pwa/` | A single hand-written HTML file, `include_str!`'d. No build step, so nothing is shared with the React frontend. |

---

## Guardrails (settled — don't violate)

- **The PTY stays the only way Claude is driven.** No Agent SDK, no `claude -p`, no ACP
  (design §4.3: subscription-friendly, full fidelity). The transcript view is a second
  *rendering* of the same interactive session, never a second way to run it.
- **The terminal is the source of truth for interaction.** Every action taken from the
  transcript view or the phone is a keystroke or paste into the live TUI. If the transcript
  view cannot represent something, it says so and offers the terminal — it never guesses.
- **The toggle is always available** and never restarts, resizes or otherwise disturbs the
  session. The xterm instance keeps running in the pool while the transcript view is shown.
- **Status comes from hooks, content from the transcript.** Whether an instance is waiting
  on you is decided by the existing status engine (`state/status.ts`), not by the
  transcript view. One narrow, deliberate exception is proposed in T0 (reading option
  labels off the terminal buffer); it must be approved there, not assumed.
- **Keystroke mappings live in one module.** Extend `state/remoteActions.ts` (or a module
  it delegates to); desktop transcript view and phone both go through it.
- **Session ids rotate.** `/clear` mints a new session id and a new transcript file
  (`/compact` does not — it continues in the same file; verified in T0). Anything keyed by
  session must follow the instance, using the `transcript_path` that every hook event
  carries.
- **Transcript content is untrusted HTML input.** Render markdown through `marked` +
  `DOMPurify` (already used by the markdown preview); never `innerHTML` raw tool output.
- **Remote: nothing public without the hardening step.** R3 (Funnel) depends on R2
  (hardening). Funnel stays opt-in and off by default.
- **Windows first.** Paths with backslashes and spaces, `CREATE_NO_WINDOW` on any child
  process, no shell interpolation of user strings.

---

## Steps

### Track C — Console fixes

Done (C1, C2, C3). Its steps, with their As built notes, are in [archive/workbench-improvement-plan-done.md](archive/workbench-improvement-plan-done.md#track-c--console-fixes).

### Track T — Transcript view

Done (T0, T1, T2, T3, T4, T5). Its steps, with their As built notes, are in [archive/workbench-improvement-plan-done.md](archive/workbench-improvement-plan-done.md#track-t--transcript-view).

### Track D — Drag to reference

Done (D1, D2). Its steps, with their As built notes, are in [archive/workbench-improvement-plan-done.md](archive/workbench-improvement-plan-done.md#track-d--drag-to-reference).

### Track V — Diff / review

Done (V1, V2, V3). Its steps, with their As built notes, are in [archive/workbench-improvement-plan-done.md](archive/workbench-improvement-plan-done.md#track-v--diff--review).

### Track N — Notes

Done (N1, N2, N3). Its steps, with their As built notes, are in [archive/workbench-improvement-plan-done.md](archive/workbench-improvement-plan-done.md#track-n--notes).

### Track R — Remote

#### Step R1 — Give the PWA a build

- **Goal:** The phone client can share code with the desktop frontend.
- **Depends on:** T2.
- **Build:**
  - Move the PWA to a second Vite entry (plain TS, no React) that imports
    `src/transcript/` and the choice-card rendering; output a single self-contained bundle
    the Rust server embeds.
  - Decide how the bundle reaches `include_str!` on a fresh clone (committed artifact vs
    a `build.rs` check with a clear error). Record the decision.
  - Behaviour parity with today's `index.html`: pairing, dashboard, usage meter, mirror.
  - Bump the service worker cache version on every build.
- **Key files:** `src-tauri/src/remote/pwa/`, `vite.config.ts`, `package.json`,
  `src-tauri/src/remote/server.rs`, `src-tauri/build.rs`.
- **Done when:** the phone works exactly as before, from the built bundle.
- **As built (2026-10-13):**
  - **Source** is `src/pwa/` — plain TypeScript and DOM, no React: `index.html`,
    `style.css`, `main.ts` (pairing, wiring), `net.ts` (token, sockets, actions),
    `dashboard.ts` (banner, usage meter, cards), `mirror.ts` (console mirror),
    `format.ts` (wording and ordering, unit-tested), `sw.js` (worker template).
    xterm now comes from `node_modules` (the same 5.5.0 that was vendored); the
    vendored copy and its two routes are gone.
  - **Build:** `npm run build:pwa` (`vite.pwa.config.js`, a second Vite config with
    no React plugin) writes `src-tauri/src/remote/pwa/dist/index.html` — script,
    styles and xterm inlined, ~308 kB / 79 kB gzip — and `dist/sw.js`. The manifest
    and icons stay where they were and are embedded as before.
  - **Decision (open question 8): the bundle is not committed.** `npm run dev` and
    `npm run build` build it first, and Tauri waits for those before compiling, so
    `tauri dev` / `tauri build` need nothing extra (checked: `tauri:dev` on a tree
    with no `dist/` built it and compiled). A bare `cargo build` / `cargo test` on a
    fresh clone is stopped by `build.rs` with "run `npm run build:pwa`". Chosen over
    a committed artifact because that would go stale silently and add ~300 kB to
    history on every change to shared code. Cost: editing `src/pwa/` while
    `tauri dev` runs needs `npm run build:pwa` and an app restart (the output is
    git-ignored, so Tauri's watcher does not see it).
  - **Service worker cache** is named after a hash of the shell (the page, manifest
    and icons) rather than a counter, so it changes on every build that changes
    anything and on no other — a deviation from "bump on every build", which would
    make every phone re-download an identical shell.
  - **Shared code:** the wire shapes now live in `src/remote/protocol.ts`
    (`RemoteSnapshot`, `RemoteInstance`, `RemoteAction`, `TermControl`), used by
    `RemoteMirror` (which builds the snapshot) and by the PWA (which reads it).
    `src/transcript/` is **not** in the bundle yet — nothing uses it until R4 — but a
    trial build importing `render.ts` and `model.ts` worked (+96 kB, no React or
    Tauri code pulled in). The choice cards are a React component
    (`panels/ChoiceCard.tsx`); R5 will need a framework-free renderer for them.
  - **Parity:** the old page and the built one were driven through one scripted
    scenario in a headless browser at phone size with a stubbed server (pairing
    refused / unreachable / accepted, two snapshots with a draft kept across a
    reorder, every action, the filter, the mirror with resize, keyboard, reconnect
    and not-running, offline, HTTP fallback, unpair). Layout, colours, text and
    every message sent were identical; the only difference is the worker's cache
    name and its shell list (no xterm files).
  - **Against the real server** (dev app, bound to loopback for the test only, since
    this machine has no Tailscale): paired with a real code, dashboard and usage
    meter live, mirror showed a running session and took keystrokes, a prompt sent
    from a card ran (working → done), the worker cached the shell and the page
    reloaded offline. Not tried on an actual phone.
  - Typecheck, lint, 131 frontend tests and 116 Rust tests pass.

#### Step R2 — Harden pairing and auth

- **Goal:** Safe enough to expose beyond the tailnet. Prerequisite for R3.
- **Depends on:** nothing.
- **Build:**
  - `/pair`: global attempt rate limit with lockout; longer codes; a code exists only
    after the user asks for one in the desktop UI.
  - **Desktop approval:** a new device must be confirmed in a desktop dialog before its
    token becomes valid.
  - Move the token out of WebSocket URLs (subprotocol header or first-message auth).
    Constant-time comparison. Check `Origin` on WebSocket upgrades.
  - Device list shows last seen + address; revoke stays one click. Optional token expiry
    after N days unused.
  - Log auth failures where the Remote Access menu can show them.
- **Key files:** `src-tauri/src/remote/mod.rs`, `src-tauri/src/remote/server.rs`,
  `src/panels/RemoteAccessMenu.tsx`, PWA client.
- **Done when:** a brute-force loop against `/pair` is locked out, no token appears in a
  URL, and an unapproved device gets nothing.
- **As built (2026-10-14):**
  - **Pure rules** live in the new `src-tauri/src/remote/auth.rs` (unit-tested, `now`
    passed in): `PairGate`, `gen_pairing_code`, `ct_eq`, `device_expired`, `origin_ok`
    and `AuthLog`.
  - **Pairing code:** 10 symbols from a 30-symbol alphabet without look-alikes
    (`XXXXX-XXXXX`, ≈49 bits), drawn from the OS random source. Typed input ignores case,
    dashes and spaces. A code exists only after "generate code" in the menu, and that
    command is refused while the server is off. Stopping the server drops the code. It
    still lasts 10 minutes and works once.
  - **Lockout:** the 5th wrong code burns the code (`pairingLocked`) and even the right
    one is refused until a new code is generated. Separately, `/pair` takes at most 10
    attempts per 60 s from anyone; the rest get 429 without being checked. Each refusal
    returns its reason, and the phone shows it inline instead of in an `alert`.
  - **Desktop approval:** a successful pair creates a device with `approved = 0`. Its
    token gets 403 on HTTP and is refused on WebSockets. `RemoteApproval.tsx`, mounted in
    App, shows the oldest waiting device (name, address, when) with *allow*, *turn away*
    and *decide later*. Focus starts on *decide later*, so a stray Enter doesn't allow
    anything. A device not allowed within 10 minutes is dropped. The status bar shows
    "· N waiting". The phone has a waiting view that polls `/api/state` every 2 s and
    moves on by itself when the device is allowed or turned away.
  - **Token transport:** WebSockets carry the token as a `wb-token.<token>` subprotocol
    beside `wb` (the server answers `wb`). HTTP keeps `Authorization: Bearer`. Nothing
    puts the token in a query string any more. Every device's token is compared with
    `ct_eq`, with no early exit.
  - **Origin:** both WebSocket upgrades are refused with 403, and logged, when `Origin`
    isn't this server's own `Host`. No `Origin` (a non-browser client) is let through,
    since it still needs a token.
  - **Revoke cuts live sockets:** previously a revoked phone kept its open dashboard
    socket. Now a `watch` counter (`kick`) is bumped on revoke, turn-away, expiry and
    server stop, and both socket loops re-check their device and close. If the phone's
    socket never opens it asks `/api/state` why, and on 401 it drops the token and
    returns to pairing with a message.
  - **Devices:** migration v9 adds `id` (the UI names devices by id, so the token no
    longer reaches the webview), `last_addr` and `approved`. Devices paired before this
    stay approved. Load backfills a missing id, in case an older build sharing the
    database pairs a device. The menu row shows address and last seen, and revoke is
    still one click. **Expiry is fixed at 30 days unused** rather than a setting.
    Devices expired at startup are recorded in the failure log rather than dropped
    silently.
  - **Auth-failure log:** in memory only, last 30 entries. A repeat of the same failure
    from the same address adds to a count instead of a new row, so a revoked phone's
    reconnect loop takes one line. The menu shows 4 entries, then "show all", and has a
    *clear* button. Every change to devices, the code or the log emits `remote-changed`,
    and `state/remoteServer.ts` (which now holds status, devices and failures) reloads on
    it.
  - **Verified live:** the dev app ran with the server bound to loopback (a test-only
    patch, since reverted). The test drove the desktop webview and a headless Edge at
    phone size:
    - No code → 401 "No pairing code is live". 40 rapid wrong codes → 4 × "Wrong code —
      n more tries", 5 × locked, 31 × rate-limited; then the right code was refused and
      the menu showed the lockout.
    - After the window passed, the phone paired with a lower-case code and sat in the
      waiting view. Its token got 403 from `/api/state` and `/api/action`, and its
      WebSocket was refused with no data.
    - The desktop dialog appeared. *Allow* moved the phone to the live dashboard within
      2 s.
    - Upgrade with `Origin: https://evil.example` → 403; own origin and no origin → 101
      `wb`.
    - CDP's network log showed the token in no URL, only in the WebSocket handshake
      header.
    - Revoke closed the open socket, and the phone returned to pairing with "stopped
      taking this device" and its token gone. *Turn away* from the dialog sent the phone
      back with "didn't allow".
    - The failure log listed each kind with counts.
  - **Not tried:** a real phone, over Tailscale, and the 30-day expiry outside unit
    tests. Tokens are still stored in plain text in the database (hashing them was not
    asked for). If the phone cancels its wait, the desktop still lists the device as
    waiting until it is turned away or runs out.
  - 127 Rust tests (12 new) and 152 frontend tests pass; typecheck passes; lint shows
    only the existing `TornWindow.tsx` warning.

#### Step R3 — Tailscale Funnel: remote ready whenever the app runs

- **Goal:** Open a fixed HTTPS address on the phone, with no Tailscale on the phone.
- **Depends on:** R2.
- **Build:**
  - Listen on `127.0.0.1` as well as the tailnet address (Funnel proxies to localhost).
  - A **public access** switch in the Remote Access menu, off by default, with a plain
    statement of what it exposes. When on, Workbench runs `tailscale funnel` for the port
    on startup and reports the `https://<machine>.<tailnet>.ts.net` address (with a QR
    code); when off, it removes the funnel.
  - Detect and explain the one-time prerequisites instead of failing silently: Tailscale
    installed and logged in, HTTPS certificates and the Funnel attribute enabled for the
    tailnet. Funnel only serves a few public ports — pick one and say which.
  - Handle the tailscale CLI being absent, the funnel already existing, and a second
    Workbench build (dev vs release ports).
  - Tailnet-only mode keeps working unchanged.
- **Key files:** `src-tauri/src/remote/mod.rs`, `src/panels/RemoteAccessMenu.tsx`,
  `src/state/remoteServer.ts`.
- **Done when:** with the phone on mobile data and Tailscale off, the dashboard loads over
  HTTPS after a desktop restart with no manual step.
- **As built (2026-10-14):**
  - **Listeners:** the server always binds `127.0.0.1:<port>` (where Funnel delivers),
    plus the tailnet address when there is one. Turning remote access on no longer needs
    Tailscale up: a *keeper* thread (`remote/mod.rs`) binds the tailnet address once it
    appears, so a boot where Workbench starts before Tailscale still ends up reachable.
    One axum task per listener, same router. The LAN is still never bound.
  - **Funnel driver:** the new `src-tauri/src/remote/funnel.rs` runs the `tailscale` CLI
    (on `PATH`, or the installer's location; no console window, 20 s deadline per call).
    It reads `status --json` and `serve status --json`, and runs `funnel --bg --yes
    --https=<port> http://127.0.0.1:<port>` to add the funnel and `funnel --https=<port>
    off` to remove it. Parsing and the prerequisite rules are pure and unit-tested
    (6 tests, including the QR code).
  - **Ports:** a release uses public port **443** (an address with no port in it), a
    debug build uses **8443**, so both can be public at once. Funnel allows only 443, 8443
    and 10000; the tailnet's `funnel-ports` grant is checked.
  - **Switch:** *public access · funnel* in the Remote Access menu, off by default and
    persisted (`meta.remote_public`). While it is off, the menu says what it exposes:
    the page is public, but nothing works without a pairing code and the desktop's
    allow. When on, the menu shows the public URL with *copy* and a QR code. The QR code
    is rendered in Rust (`qrcode` crate, SVG, no `image` dependency) through
    `remote_qr_svg`. The status bar adds "· public", or "· public ✕" when there is a
    problem.
  - **Keeper:** whenever the switch and the server are both on, it makes sure the funnel
    is in place. It re-checks every 60 s once working, every 15 s while not, and is woken
    at once by any toggle. Turning the switch off, or disabling the server, removes the
    funnel; the switch keeps its state, so re-enabling the server restores it. A funnel
    left over from a run where the switch was later turned off is removed at startup,
    once Tailscale can be asked.
  - **Prerequisites explained, not failed silently:** the menu says what is missing:
    - the CLI is absent (with a download link);
    - Tailscale is disconnected or logged out;
    - there is no MagicDNS name;
    - HTTPS certificates are off (link to the DNS page);
    - the `funnel` node attribute is missing (link to the policy file);
    - the port isn't in the tailnet's funnel ports.

    A consent link printed by the CLI is passed through. "Workbench keeps trying"
    follows each message.
  - **Someone else's entry:** a port already serving anything but our loopback target is
    reported ("Port 8443 is already serving / → http://127.0.0.1:3999 … remove it with
    `tailscale serve --https=8443 off`") and never overwritten. Our own entry, or our
    proxy served only on the tailnet, is adopted.
  - **Behind the proxy:** for a loopback peer only, `X-Forwarded-For` names the client
    (in the device list and the failure log), and `X-Forwarded-Host` is accepted in the
    WebSocket `Origin` check. In practice Tailscale passes the public `Host` through
    unchanged.
  - **Verified live** against the real tailnet, with the phone simulated by headless
    Edge at phone size. It was pointed at the funnel's *public* relay address (looked up
    via 8.8.8.8, not MagicDNS), which is the path a phone on mobile data takes:
    - With the switches set in the dev database and the app started, the funnel appeared
      by itself.
    - Over the relay: the page loads; `/api/state` gives 401 without a token and 200 with
      an approved one; `/pair` explains that no code is live; a WebSocket from Origin
      `evil.example` gets 403, while the page's own Origin gets 101 `wb`.
    - The phone page is a secure context, goes live over `wss://`, and its service
      worker is **active**. On plain http it never had a secure context.
    - The device row and the failure log show the client's real public IP, not
      127.0.0.1.
    - Menu (driven by real mouse clicks): URL and QR code shown. *Turn off* removed the
      funnel and the address stopped answering. A foreign `tailscale serve` entry on
      8443 was reported and left alone; once it was removed, Workbench put its funnel up
      within 9 s on its own. *Disable* took the funnel down, and *enable* restored it
      within 1 s.
    - **Restart:** with the app stopped and the funnel removed by hand, launching the app
      brought the funnel back with no action taken. The phone then loaded the dashboard
      over public HTTPS and went live.
  - **Found along the way:**
    - A *newly added* funnel took about 2½ minutes before Tailscale's public relay
      completed TLS. The tailnet path answered at once. An ordinary restart doesn't hit
      this: the funnel lives in Tailscale's own config and survives app restarts and
      reboots.
    - WebView2 runtime 155 now drops `--remote-debugging-port` however it is passed, so
      the desktop was driven by window clicks rather than CDP.
  - **Not tried:** a real phone on mobile data, the release build on 443, and the
    "Tailscale disconnected / not installed / attribute missing" messages live (they are
    unit-tested). Loopback is reachable by anything on this machine, which still needs a
    token; DNS rebinding isn't specifically guarded against beyond that.
  - 133 Rust tests (6 new) and 152 frontend tests pass; typecheck and clippy are clean;
    lint shows only the existing `TornWindow.tsx` warning.

#### Step R4 — Phone: transcript view and prompt-first input

- **Goal:** Reading and writing on the phone feels like a chat, not a shrunken terminal.
- **Depends on:** R1, T1.
- **Build:**
  - Server: a transcript endpoint (WebSocket: history page on connect, then appended
    lines, plus rotation notices), fed by T1.
  - Phone console view defaults to **transcript**, with the same toggle to the mirrored
    terminal.
  - A sticky composer: multi-line, send button, dictation via the phone keyboard. Sends
    the existing `prompt` action.
  - In the mirror view, a quick-key row (Esc, ↑, ↓, Tab, Shift+Tab, Enter, 1–4) so raw
    keyboard mode is rarely needed.
  - Reconnect resumes from the last offset instead of reloading the history.
- **Key files:** `src-tauri/src/remote/server.rs`, PWA sources, `src/transcript/`.
- **Done when:** a full prompt → read answer → follow-up loop is comfortable one-handed.
- **As built (2026-10-14):**
  - **Socket:** `GET /api/transcript?instance=…` (new `src-tauri/src/remote/transcript.rs`),
    with the same auth and Origin check as `/api/ws`. It takes a reference on the T1 follow
    while it is open, but keeps a **cursor of its own**. The follow now also broadcasts
    small notes (`Note::Appended`, `Note::Rotated` with the new path) besides its webview
    events, and on each note the socket reads forward from where it is. So a slow or
    reconnecting phone never misses or repeats a line, and a lagged receiver re-checks
    the follow's position. `transcript_follow` / `transcript_unfollow` became thin
    wrappers over `stream::acquire` / `release`.
  - **Frames:** down `start` / `resume` / `lines` / `rotated` / `page`, up `back { id,
    before }`; typed in `src/remote/protocol.ts` (`TranscriptFrame`).
  - **Only the conversation travels**, as T1 asked: lines are cut to what the model
    keeps (main-thread `user` / `assistant` / `system`) and Edit results lose
    `originalFile`. History pages that hold nothing to show are skipped server-side, so an
    empty page still means "top of file". Measured: reopening a 432 KB transcript sent
    about 10 KB.
  - **Resume:** a reconnect names `session` and `offset`; if that is still the
    instance's transcript the server answers `resume` and carries on from that offset.
    Otherwise it answers `start`, which the phone turns into a rotation so the feed starts
    over.
  - **Phone:** the shared `transcript/feed` and `render` run in the PWA over a
    reconnecting transport (`src/pwa/transcriptSource.ts`, unit-tested with a fake
    socket). `instanceSource` moved to `transcript/desktopSource.ts`, so the phone bundle
    has no Tauri code (bundle 425 kB / 116 kB gzip). The transcript styles get the
    desktop's `--wb-*` names mapped onto the phone palette.
  - **Console overlay** (`src/pwa/console.ts`) opens on the **transcript**. A header
    button switches to the mirrored terminal and back. The choice is remembered per
    instance while the page is open, and SSH projects only get the terminal. The
    transcript keeps following while the terminal is shown. The view has sticky-to-end
    scrolling, "↓ latest", "load earlier", and a working / compacting status line.
  - **Composer:** a sticky multi-line box that grows to about a third of the screen.
    Enter is a new line (phone keyboards dictate into it as usual), the button sends,
    and Ctrl/⌘+Enter also sends. Tapping send keeps the keyboard open. It sends the
    existing `prompt` action. While working there is a *stop* (interrupt) button; while
    needs-you, a row with approve / deny / terminal. When the session isn't running the
    button reads *start* and keeps the text, since a prompt to a stopped console would be
    dropped. Drafts are kept per instance. The viewport meta gains
    `interactive-widget=resizes-content` so on Android the composer stays above the
    keyboard.
  - **Quick keys** in the terminal view: Esc, ↑, ↓, Tab, ⇧Tab, Enter, 1–4, sent as raw
    bytes on the mirror socket. The arrows follow xterm's application-cursor mode.
  - **Verified live** (dev app, headless Edge at phone size against the loopback
    listener):
    - The console opened on the transcript.
    - *start* launched the session; a prompt sent from the composer showed "working"
      and *stop*, then the answer appeared.
    - `/clear` emptied the view, and the next answer arrived on the same socket.
    - Closing the socket by force reconnected with `session` and `offset`. The server
      sent only `resume`, nothing was re-fetched, and a follow-up arrived.
    - Terminal toggle: the mirror went live, Esc sent `1b`, and switching back left the
      transcript intact with the mirror socket closed. Closing the overlay closed every
      socket. No JS errors.
  - **Found along the way:** a new session's file appears only with its first line,
    and the follow takes it up without a rotation, so the socket's cursor had no path
    and showed nothing until a reconnect. The socket now asks the follow for the path
    when it has a session but no file.
  - **Not tried:** a real phone (keyboard overlap, dictation, one-handed feel), and the
    needs-you row against a real permission prompt (it uses the existing approve / deny
    actions). The desktop transcript view was only covered by typecheck after
    `instanceSource` moved.
  - 136 Rust tests (2 new) and 156 frontend tests (3 new) pass; typecheck and clippy are
    clean; lint shows only the existing `TornWindow.tsx` warning.

#### Step R5 — Phone: choice cards

- **Goal:** Answer "needs you" prompts on the phone with the real options.
- **Depends on:** T5, R4.
- **Build:**
  - Include the pending choice (kind, content, options) in the snapshot the webview
    already pushes (`RemoteMirror.tsx`), so the phone needs no logic of its own.
  - A new remote action `choose { instanceId, option }`, handled in
    `state/remoteActions.ts` by the same mapping T5 uses. Approve / deny remain as the
    fallback.
  - Card on the dashboard (compact) and in the transcript view (full), same fallbacks as
    T5 ("answer in terminal" opens the mirror).
  - Guard against stale taps: the action carries the prompt's id and is ignored if that
    prompt is no longer pending.
- **Key files:** `src/panels/RemoteMirror.tsx`, `src/state/remoteActions.ts`,
  `src/ipc/remote.ts`, PWA sources.
- **Done when:** a multi-option question can be answered from the phone and a tap on an
  already-resolved prompt does nothing.
- **As built (2026-10-14):** new `src/state/choiceWatch.ts`, `src/pwa/choice.ts`;
  checked live in the dev app from headless Edge at phone size.
  - **Snapshot:** `RemoteInstance.choice` (`RemoteChoice` in `remote/protocol.ts`)
    carries the pending prompt's id, kind, tool, arguments, questions, the options the
    phone may send, `terminalOnly` and the label of an answer already sent. It is set
    only while the instance is in needs-you. Tool arguments longer than 6000
    characters are cut, because the snapshot is pushed on every change and a whole
    file being written would otherwise go with every push.
  - **Action:** `choose { instanceId, choiceId, option: digit | "deny" }`, handled by
    `chooseRemote` in `state/remoteActions.ts` through T5's `answerChoice`. It is
    ignored unless `choiceId` is still the open prompt, no answer has been sent yet,
    and the digit is one of its options. That covers a stale tap, a double tap and a
    second phone. Rust needed no change, since the server forwards any action
    verbatim. The phone's plain **approve** (Enter) now does nothing on a plan, which
    closes the gap T5 left. It remains the fallback for a needs-you the desktop can't
    describe.
  - **Choice watch (needed for the phone, also fixes a T5 gap):** T5 read
    permission and plan options off the screen, and caught "No" / Esc from the
    transcript, only while the desktop card was on screen. `state/choiceWatch.ts`
    (main window) now does both for every open prompt. It reads the screen on the
    card's schedule (`READ_AT_MS`, moved to `pendingChoice.ts`) and follows the
    transcript until the prompt closes. A desktop console left on its terminal no
    longer stays in "needs you" after "No".
  - **Phone card:** `src/pwa/choice.ts` is a framework-free version of
    `ChoiceCard`, reusing the `.wb-chc` styles at touch size.
    - Compact on a dashboard card, replacing approve / deny: one summary line, the
      options, *terminal* (opens the console on its terminal) and *deny* /
      *cancel*.
    - Full in the transcript view, above the composer and up to 55vh: the arguments
      are drawn by `renderPendingTool`.
    - Fallbacks match T5: a prompt that is `terminalOnly` shows why, plus the
      terminal button. An option typed in the terminal sends its digit, then
      switches to the terminal.
    - A tap shows "sent: …" at once, and the card offers *check the terminal* after
      4 s without the prompt closing. It never re-sends.
    - The card is redrawn only when the prompt or its state changes, so the
      snapshots don't reset a long plan's scroll.
  - **Wrapped option labels:** `parseOptionRows` joined a row that reached the
    screen's edge without a space, which gave "promptsfor you". It now joins without
    a space only when the cut word is path-like (contains `/` or `\`) or longer than
    24 characters, because the TUI wraps at spaces.
  - **Verified live:**
    - A session switched to manual mode with the phone's ⇧Tab key, and a Bash
      prompt showing all four real options, including "Yes, and switch to auto
      mode".
    - "No" tapped: the card closed and the status left needs-you. The desktop
      console was on its terminal, so the watch alone caught this.
    - "Yes" tapped: the command ran.
    - The same prompt's id sent again after it closed: nothing was typed into the
      prompt box.
    - A single-select question: *Green* tapped, and Claude answered "green".
    - A plan in plan mode, showing the plan and its three options read off the
      screen, then *cancel*.
    - The dashboard's compact card shown alongside the full one each time. No JS
      errors.
  - **Tests:** 10 more (`state/remoteActions.test.ts`, `pwa/choice.test.ts`,
    `state/pendingChoice.test.ts`), 166 in all.
  - **Known gaps:**
    - Not tried on a real phone.
    - No live test of a plan approved from the phone, or of an option typed in the
      terminal; both are covered by unit tests only.
    - The dashboard card learns of a tap made in the transcript view only from the
      next snapshot, a fraction of a second later.

#### Step R6 — Push notifications

- **Goal:** The phone is told when an agent needs you, with the page closed.
- **Depends on:** R3 (web push needs HTTPS).
- **Build:** VAPID keys generated and stored on the desktop; subscribe from the PWA after
  pairing; the desktop sends a push on the transitions that already raise an OS toast
  (needs-you, escalation); tapping opens that instance. Per-device mute. Note the platform
  limits found (e.g. install-to-home-screen requirements) in As built.
- **Key files:** `src-tauri/src/remote/`, `src-tauri/src/attention.rs`, PWA service worker.
- **Done when:** a needs-you transition reaches a locked phone.
- **As built (2026-10-14) — built and checked end to end, but not yet on a locked
  phone, so the tracker row stays open:**
  - **Backend** `remote/push.rs`:
    - The VAPID key pair (P-256) is made on first use and stored in `meta`
      (`push_vapid_private`).
    - Payload encryption is RFC 8291 `aes128gcm`; a unit test matches the RFC's
      worked example byte for byte. Each push is signed with an ES256 VAPID JWT
      (RFC 8292) whose audience is the push service's origin.
    - Sending is a blocking `ureq` POST (rustls) on a short-lived thread, with TTL
      1 h and `Urgency: high`. A 404 or 410 from the push service drops the
      subscription.
    - New crates: `ureq`, `p256`, `aes-gcm`, `hkdf`, `sha2`, `base64`, `rand_core`.
      There was no HTTP client with TLS before.
  - **Storage:** migration v10 adds `push_subscriptions`, one row per paired device
    with a `muted` flag. Unpairing a device deletes its row.
  - **Endpoints** (bearer, approved devices only): `GET /api/push` (key, subscribed,
    muted), `POST /api/push/subscribe` (https endpoints and well-formed keys only, so
    a client can't aim our requests at this machine), `POST /api/push/unsubscribe`,
    `POST /api/push/mute`.
  - **When:** `state/notifications.ts` sends `remote_push_send` beside the OS toast,
    on needs-you and on escalation, when the "phone" route is on. That is the same
    switch as before; it no longer depends on the desktop toast being on.
    - Payload: `{title, body, instanceId, tag}`. The tag is the instance, so a newer
      push about the same card replaces the older one.
  - **Phone:**
    - The service worker shows the push and, on a tap, focuses an open dashboard
      (which opens that instance's console) or opens `/#instance=<id>`.
    - `src/pwa/push.ts`: a footer button reads "turn on notifications",
      "notifications: on · mute" or "notifications: muted · unmute".
    - It quietly resubscribes when the desktop lost the subscription, and
      resubscribes when the desktop's key changed.
  - **Platform limits found:**
    - Push needs a secure page: the Funnel (R3) https address, or localhost. The
      plain tailnet `http://100.x` address can't subscribe; the button says so.
    - Permission can only be asked from a tap.
    - On iPhone (iOS 16.4+) only a web app added to the home screen can subscribe;
      in Safari itself `PushManager` is missing, and the button says to add it
      first.
    - Android Chrome subscribes in the browser.
  - **Checked live** (dev app plus headless Edge on the loopback origin, through
    Microsoft's real push service):
    - The button subscribed, and the desktop stored the `wns2…notify.windows.com`
      endpoint.
    - A real session's permission prompt (a Write in manual mode) made a push that
      the service worker showed as "● needs you · r6test.r6" with the instance as
      tag and data.
    - Mute and unmute changed the desktop's flag.
    - Not checked: a tap opening the instance (headless Edge can't tap a
      notification), and **a real locked phone**. To finish: on the phone, open the
      Funnel address, tap "turn on notifications", lock it, and make a session ask
      for permission.

#### Step R7 — Phone: create a session

- **Goal:** Start a new Claude session from the phone, in an existing project, optionally
  with its first prompt. Today the phone can only start, stop and prompt instances that
  already exist (`remoteActions.ts`: `start` resolves an instance from the registry).
- **Depends on:** R1 (so the form is written once, in the built PWA, not in the
  hand-written `index.html` that R1 replaces).
- **Build:**
  - **Snapshot:** add the project list (id, name, group, remote flag) to the snapshot
    `RemoteMirror.tsx` already pushes — it currently carries only each instance's
    `projectId` / `projectName`.
  - **Action:** a new remote action `create { requestId, projectId, title?, text? }`,
    handled in `state/remoteActions.ts`: `addInstance` (`state/registry.ts`) →
    `openConsole` → if `text` is present, submit it once the TUI is ready. "Ready" must
    be an explicit signal, not a timer; `submitToTerminal` returning `false` is not
    enough, since the terminal exists before the prompt box does. T0 found that the
    `SessionStart` hook never arrives, so the signal has to be something else — pick it
    when building this step (candidates: the transcript file appearing, or the prompt box
    showing in the terminal buffer). If the signal doesn't arrive, the prompt is kept as the
    instance's queued prompt rather than dropped.
  - **Idempotent:** the desktop remembers recent `requestId`s, so a retried tap or a
    reconnect replay never creates a second instance. The created instance's id is
    reported back against the `requestId` in the next snapshot, so the phone can open it.
  - **Phone UI:** a **new session** button on the dashboard and on each project group →
    project picker (skipped when started from a project) → optional title and first
    prompt → the phone opens the new instance as soon as it appears. The created console
    opens on the desktop exactly as a rail-launched one does.
  - **Title:** when omitted, use the same default the desktop launcher uses.
  - **Worktree (optional):** an "isolate in a worktree" switch reusing
    `provisionWorktree` (`state/worktree.ts`); report a provisioning failure on the phone
    instead of leaving a half-created instance.
  - Remote (SSH) projects go through the same path as on the desktop; if one needs an
    interactive password, say so on the phone and point at the mirror.
- **Key files:** `src/state/remoteActions.ts`, `src/ipc/remote.ts`,
  `src/panels/RemoteMirror.tsx`, `src/state/registry.ts`, PWA sources,
  `src-tauri/src/remote/server.rs` (only if the action allow-list lives there).
- **Done when:** from the phone, a new session in a chosen project starts, receives its
  first prompt, and shows up on both phone and desktop; a double tap creates one session.
- **Out of scope:** creating projects, or sessions at an arbitrary path — the phone only
  ever names an existing project id, never a filesystem path. Resuming a past session
  from the phone.
- **As built (2026-10-14):**
  - **Wire:** `src/remote/protocol.ts` — the snapshot gains `projects` (id, name, group
    name, remote flag) and `created` (one record per request: `requestId`, `instanceId`,
    `state`, `message`); `RemoteAction` is now a union with `RemoteCreateAction`
    (`requestId`, `projectId`, optional `title`, `text`, `worktree`). The Rust server
    has no action allow-list, so it only changed a doc comment.
  - **Desktop:** `createSession` in `state/remoteActions.ts`. It follows the rail's
    `spawnInstance`: `addInstance` → (worktree) `provisionWorktree` →
    `setActiveProject` → `openConsole` → `activatePanel`. So a phone-made console
    switches the desktop to its project, the same as clicking "new instance". The
    default title is the next free number. That rule is now `nextInstanceTitle`
    (`state/registry.ts`), and the rail uses it too. If the worktree can't be made, the
    instance is deleted again and the record reports `failed` with the error. A failed
    setup command doesn't stop the session; it comes back as the record's `message`.
  - **Idempotent:** `state/remoteCreate.ts` keeps the last 20 records in memory.
    `beginCreate` refuses an id it has already seen, so a double tap, a "send again"
    or a replay over HTTP is a no-op. The records go into the snapshot, and that is how
    the phone learns the new instance's id.
  - **Ready signal: the prompt box on the terminal screen.** `promptBoxReady` looks for
    a `❯` row with a `────` rule right above it and another within five rows below.
    That is the empty input box, captured from Claude Code 2.1.299 in a scratch PTY.
    The workspace trust dialog also has a rule and a `❯`, but its caret row is numbered
    (`❯ 1. Yes, I trust this folder`), so it never reads as ready. Permission prompts
    don't either. The screen is read with `readScreen`, the read T5 approved; this is
    its second user, and it still decides only *when to paste*, never the status. The
    screen is checked every 250 ms. If the box hasn't shown after 60 s (5 min once
    `asksForPassword` has seen an SSH password or passphrase prompt), the prompt
    becomes the instance's queued prompt (`state: "queued"`) and the phone is told
    to check the console. The other candidate, the transcript file appearing, was not
    tried: the screen shows the exact thing the paste needs.
  - **Phone:** `src/pwa/newSession.ts`. There is a **+ new session** button in the
    header (shown when there are projects) and a **+** on each card that opens the
    same sheet for that card's project, with no picker. The plan asked for a button on
    each project group, but the dashboard has no groups (cards are sorted by
    attention), so the card's **+** stands in for one. The sheet has project,
    optional title, optional first prompt and an "isolate in a worktree" box. Its
    status line follows the record. When the new instance shows up in the snapshot,
    the sheet closes and the mirror opens on it. If there is no reply within 6 s, the
    button becomes **send again** and resends the same request id. Request ids don't
    use `crypto.randomUUID`, because plain HTTP on a tailnet address isn't a secure
    context. Once the sheet is closed, a message about the request (queued prompt,
    password, failed setup) shows in a dismissable banner under the attention line.
    Wording helpers are in `format.ts`.
  - **Verified live:** in the dev app with the server temporarily bound to loopback
    (reverted), and the built PWA in headless Edge at 390×844. Steps: pair; open the
    sheet (every project listed, with its group and "(ssh)"); create with a title and
    first prompt using a double tap; then replay the same request over `/api/action`.
    Result: one instance, the sheet closed after 0.5–1 s, the mirror opened, the
    prompt went in once the box showed and "pong" came back, and the console opened on
    the desktop. The card **+** opened the sheet with the project fixed and gave title
    `1`. A worktree session got branch `agent/wt-probe`. An untrusted folder with a
    first prompt sat on the trust dialog and was `queued` after 60 s, with the prompt
    in the queue. An unknown project id was `failed` ("That project no longer
    exists."). No page errors. The probe projects, instances and test device were
    removed afterwards.
  - **Not tried:** an actual phone; a remote (SSH) project, where the password path
    is unit-tested only; a worktree provisioning failure in the app (the backend
    makes branch names unique, so a clash doesn't fail; covered by a mocked test).
  - **Known gaps:** a session queued because of the trust dialog still needs someone to
    answer the dialog in the console. The queued prompt is then sent only after a first
    turn ends, the same as any queued prompt, so it may be quicker to cancel it and
    resend. Records are forgotten on restart, so a request replayed after the desktop
    restarts would create a second session. The sheet's draft isn't kept if the page
    reloads.
  - **Tests:** 21 more (`state/remoteCreate.test.ts`, `state/remoteActions.test.ts`,
    `pwa/format.test.ts`), 152 in all. Typecheck and lint pass; the PWA builds
    (314 kB / 81 kB gzip).

#### Step R8 — Phone: project notes

- **Goal:** Read and write a project's notes from the phone, wherever you are, as long as
  the desktop app is running. A thought about a project can be written down without a
  session and without being at the desk.
- **Depends on:** N1 (the notes module and its revision rule), R1 (the built PWA). Uses
  the project list R7 adds to the snapshot; if R7 has not landed, add it here.
- **Build:**
  - **Server:** authenticated endpoints in `remote/server.rs` that call the N1 notes
    module directly in Rust — list a project's notes, read one, create, save, rename,
    delete. They do not round-trip through the desktop webview, so they work while the
    window is minimised or showing another project.
  - **Naming:** the phone sends a project id and a note id only. The server checks the
    project exists and that the note id is a plain file name (no separators, no `..`)
    before touching the disk. A size cap per note keeps a bad client from filling it.
  - **Conflicts:** saves carry the revision they were based on (N1). When the note
    changed in the meantime, the phone keeps the typed text, shows both versions, and
    offers "keep mine as a new note" — nothing is overwritten without being seen.
  - **Live updates:** note changes are pushed over the existing WebSocket, so a note
    edited on the desktop updates on the phone, and the desktop panel picks up phone
    edits through `notes-changed`.
  - **Phone UI:** a **notes** entry on each project in the dashboard (with a count) →
    the note list (newest first, filter, **new note**) → the note. A note opens rendered
    as markdown, through the shared sanitised renderer; **edit** switches to a plain
    multi-line field that suits the phone keyboard and dictation. Saves on an explicit
    button and when leaving the note; an unsent edit is kept on the device and offered
    again after a reconnect.
  - **Quick capture:** "new note" needs only text; the title defaults to the first line.
  - **Send to agent (optional):** from a note, "send to…" an instance of that project,
    using the existing `prompt` action.
- **Guardrail:** notes are private text. They are served only to a paired client, and
  over Funnel only once R2 has landed — the same rule as every other remote feature.
- **Key files:** `src-tauri/src/remote/server.rs`, `src-tauri/src/notes/`, PWA sources,
  `src/panels/RemoteMirror.tsx` (project list, note counts).
- **Done when:** a note written on the phone appears in the desktop panel without a
  restart and the other way round; editing the same note on both sides loses neither
  version; a request for a note outside the project's notes folder is refused.
- **Out of scope:** offline editing while the desktop app is not running; attachments
  and images; notes that are not tied to a project.
- **As built (2026-10-14):**
  - **Server** `remote/notes.rs`, all behind the bearer check:
    - `GET /api/notes` gives the counts per project; `GET …/list`, `GET …/read`, and
      `POST …/create`, `…/save`, `…/rename`, `…/delete` call the N1 module in Rust.
    - Each request checks the project is in the registry (404 otherwise); the N1
      name rules refuse anything path-like (400).
    - A stale save answers 409 with the note as it is now, or null when it was
      deleted.
    - Create takes a name and finds a free "name 2", "name 3" (`create_unique`, new
      in the N1 module). The phone gets no file paths.
    - Notes ride the same Funnel rule as every other endpoint, since they use the
      same auth.
  - **Live both ways:** `notes::notify` now also calls
    `remote::push_notes_changed`, which sends `{"type":"notes","projectId"}` on the
    dashboard socket beside the snapshots (not stored as the snapshot). So a change
    from either side reaches the desktop panel (`notes-changed`) and every phone.
    - The counts come from the server rather than the snapshot, so
      `RemoteMirror.tsx` didn't change.
  - **Phone** (`src/pwa/notes.ts`, `noteText.ts`; `net.ts` gained `api()` and the
    `notes` frame):
    - A **notes** row on the dashboard: each project with its count.
    - The list: newest first, a filter past four notes, and a quick-capture field
      (the first line names the note, without markdown marks or the characters a
      name can't hold).
    - A note opens rendered through the desktop's `renderMarkdown` (marked +
      DOMPurify); **edit** switches to a plain textarea. **Save** saves, and so does
      leaving the note (back or close); if the save can't go through you stay on
      the note.
    - Every keystroke is kept in `localStorage` until saved, and offered again
      (restore / discard) when the note is next opened.
    - **Conflict:** both versions are shown, with **keep mine as a new note**
      ("name (phone)"), **overwrite with mine**, or **drop mine**.
    - Rename and delete (behind a confirm), and **send to…** one of the project's
      sessions through the `prompt` action.
    - A change elsewhere refreshes the list, and the open note unless you're
      editing it; then it says that saving will show both versions.
  - **Checked live** (dev app plus the PWA in headless Edge, on the loopback
    listener with a test device):
    - Refused: no token (401), an unknown project (404), and ids with `/` or `\`,
      for read and create (400).
    - A quick note from the phone: the desktop panel listed it with no restart, and
      the dashboard count went up.
    - The phone was editing while another writer saved: the phone said so, the save
      showed both versions, and "keep mine" left both notes.
    - An edit and save on the desktop re-ordered the phone's list live.
    - A draft planted as if typed offline was offered, restored and saved, and the
      device copy was dropped.
    - A real phone over the tailnet wasn't used this time; the transport is the same
      one R4/R5 checked.

---

### Track P — Plans

Done (P1). Its steps, with their As built notes, are in [archive/workbench-improvement-plan-done.md](archive/workbench-improvement-plan-done.md#track-p--plans).

### Track A — Agent review

Done (A1). Its steps, with their As built notes, are in [archive/workbench-improvement-plan-done.md](archive/workbench-improvement-plan-done.md#track-a--agent-review).

### Track M — Mods

#### Step M1 — Run summary on done (exploratory)

- **Goal:** See what a turn changed (`+N −M`, files) the moment it finishes.
- **Depends on:** nothing.
- **Build:** try it as a Claude Code mod (a Stop hook or status-line segment). Workbench
  already installs a managed status line for the usage meter (`src-tauri/src/statusline/`),
  so the two must be chained, not replaced. Note which other items from this plan would
  fit the same route.
- **Done when:** the summary shows after a turn, and the usage meter still works.

### Track K — Project toolbar (plugins)

Done (K1). Its steps, with their As built notes, are in [archive/workbench-improvement-plan-done.md](archive/workbench-improvement-plan-done.md#track-k--project-toolbar-plugins).

### Track S — Showing media in sessions

Done (S1, S2, S3). Its steps, with their As built notes, are in [archive/workbench-improvement-plan-done.md](archive/workbench-improvement-plan-done.md#track-s--showing-media-in-sessions).

### Track J — The daily log

Done (J1, J2, J3, J4). Its steps, with their As built notes, are in [archive/workbench-improvement-plan-done.md](archive/workbench-improvement-plan-done.md#track-j--the-daily-log).

## Sequencing

```
C1 ─ C2 ─ C3
T0 ─ T1 ─ T2 ─ T3 ─ T4
               └─ T5 ──────────┐
D1 (─ D2)                      │
V1 ─ V2                        │
   └ V3 ─ A1                   │
N1 (─ N2) ─ N3                 │
N1 ─ R8 (also needs R1)        │
R2 ─ R3 ─ R6                   │
T2 ─ R1 ─ R4 ─────────────── R5
     └ R7
T2 ─ P1
M1
N1 ─ K1 (parallel with the assistant plan, in its own worktree)
S1 ─ S2 ─ S3 (S3 also needs the fleet plan's F9.2)
J1 ─ J2 ─ J3 (J1 needs the fleet plan's F9.1 and F5.2)
J1 ─ J4
```

**Track S** comes after the fleet plan's F9 (decided 2026-11-24): S1, S2, then S3.
**Track J** comes after Track S, last of all, one step at a time: J1, J2, J3, J4.

Suggested order: **C1 → T0 → T1 → T2 → T3 → T4 → T5 → C2 → C3 → D1 → R1 → R7 → R2 → R3 → R4 →
R5 → V1 → V2 → V3 → N1 → R8 → P1 → R6 → A1**, with M1, N2 and D2 whenever convenient. N3
is needed once there's a second machine. K1 runs in parallel with Duck's steps, in its own
worktree session. Whichever of N3 and the assistant plan's L1 comes
first builds the shared git queue.

C2/C3 sit after the transcript view on purpose: once T3 exists there is a clean way to read
any session, which lowers the urgency and makes the terminal bugs easier to compare against.

---

## Open questions

| # | Question | Resolved in |
|---|---|---|
| 1 | Option-label source for permission prompts — **recommended:** hook-only for questions, terminal buffer for permission and plan prompts; awaiting approval | T0 |
| 2 | Exact answer keys for each prompt kind — **digits select directly**; table in T0 As built | T0 |
| 3 | Where subagent messages live — **a separate file**, `<session-id>/subagents/agent-<id>.jsonl` | T0 |
| 4 | Shift+Enter byte sequence — **`\x1b\r`** (verified on 2.1.296) | C1 |
| 5 | Path-with-spaces syntax after `@` | D1 |
| 6 | `@codemirror/merge` vs extending `UnifiedDiff` — **`@codemirror/merge`**; the edit mode folds into the diff | V1 |
| 7 | Notes storage location (the phone, R8, reads the same store) | N1 |
| 8 | How the PWA bundle is embedded on a fresh clone — **built, not committed**; `build.rs` says what to run | R1 |
| 9 | Size limits for media from another machine — **built as proposed:** 20 MB pictures, 50 MB video and sound, a 500 MB cache | S3 |

---

## Progress tracker

| Step | Title | Status |
|---|---|---|
| C1 | Shift+Enter + scrollback | ☑ |
| C2 | Blank / garbled consoles | ☑ |
| C3 | Overwritten output | ☑ |
| T0 | Spike: transcript + hook payloads | ☑ (label-source decision awaiting approval) |
| T1 | Backend transcript stream | ☑ |
| T2 | Transcript model + renderer | ☑ |
| T3 | View + toggle | ☑ |
| T4 | Prompt composer | ☑ |
| T5 | Choice cards (desktop) | ☑ |
| D1 | Drag files from inside the app | ☑ |
| D2 | Drag files from the OS (spike) | ☑ |
| V1 | Diff rendering | ☑ |
| V2 | Diff navigation + freshness | ☑ |
| V3 | Inline comments to the agent | ☑ |
| N1 | Project notes panel | ☑ |
| N2 | Rendered-while-editing markdown | ☑ |
| N3 | Notes sync across machines | ☑ |
| R1 | PWA build | ☑ |
| R2 | Pairing / auth hardening | ☑ |
| R3 | Tailscale Funnel | ☑ |
| R4 | Phone transcript + composer | ☑ |
| R5 | Phone choice cards | ☑ |
| R6 | Push notifications | ☐ |
| R7 | Phone: create a session | ☑ |
| R8 | Phone: project notes | ☑ |
| P1 | Open plan on demand | ☑ |
| A1 | Review with a fresh agent | ☑ |
| M1 | Run summary on done (mod) | ☐ |
| K1 | Project toolbar: plugin file, toolbar, task runs | ☑ |
| S1 | Pictures that tools return, in the transcript | ☑ |
| S2 | `show_media` tool, strip and viewer | ☑ |
| S3 | Media from another machine | ☑ |
| J1 | Daily log: capture and tidy, on the main | ☑ |
| J2 | Daily log window | ☑ |
| J3 | Quitting waits for the log | ☑ |
| J4 | Standup reads the log | ☑ |
