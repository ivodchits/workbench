# Workbench — D.U.C.K. Assistant Plan

**Name (decided 2026-10-18): D.U.C.K.**, for *Dispatch, Understand, Coordinate, Keep watch*,
its four jobs. In the UI and speech it's "Duck" («Дак»). The rubber-duck mode is "talking to
the Duck". The rest of this document says "the Assistant", and code uses the generic
`assistant` module names, so the persona name lives only in the UI strings and the system
prompt.

A step-by-step plan for **the Assistant**: a personal AI assistant built into Workbench that
can operate the whole app (sessions, prompts, approvals, notes, git, panels), look things up
on the web, and use your real Firefox. It is reachable by **text or
voice**, on the **desktop and from the phone** through the existing remote. It runs on the
Claude API (the Max plan's $100/month of API credits, claimed into a linked Console
organization; they never draw on subscription limits, and when they run out requests stop
rather than bill the plan; verified against Anthropic's docs 2026-10-18): **Sonnet** is the main model you talk to,
**Haiku** does summaries and other primitive background jobs, and coding or other
professional work goes to a new **Workbench session running Opus**.

Companion to `claude-code-workbench-design.md` and `workbench-improvement-plan.md`. Same
working rules: **one step per session**, respect **Depends on**, honor the Definition of
Done, and append an **As built** note to a step when it lands.

**Docs clean-up marker.** The last monthly docs clean-up (L4's `docs` routine) was
2026-11-01, commit `342fefc`; it took every step ticked until then, and fixed As built
statements that later steps had made untrue, so the notes describe the code as it is.
The next clean-up tightens only the As built notes added or changed since that commit
(`git diff 342fefc -- documentation/assistant-plan.md`), then moves this marker to its
own commit.

Origin: research and design session, 2026-10-18, revised the same day after review
(natural TTS, the Firefox MCP already in use, GPU for speech, Discord dropped, a trust policy
so the Assistant can approve most things). The research findings (STT and TTS engines,
browser options, API surface) are condensed into §Design and §Research notes, so this
document stands on its own.

**Machine (measured 2026-10-18):** Ryzen AI 9 HX 370 (12 cores / 24 threads), 31 GB RAM,
NVIDIA RTX 4060 Laptop (8 GB VRAM) plus Radeon 890M iGPU. Languages: **you write and speak
English, Russian or Spanish (you're learning it); Duck always answers in English**, and
uses another language only when the conversation calls for it (a word being discussed or
translated, or an explicit request). Decided 2026-10-19, after Duck switched to Russian
mid-thread: the English voice is the better one, and a fixed reply language is predictable.

---

## Scope statement

**In scope**

| Track | What |
|---|---|
| **X — Spike** | Check the assumptions this plan depends on before building on them |
| **A — Core** | API key and local proxy, the agent loop, conversation storage, spend tracking, the Assistant drawer |
| **W — Workbench tools** | Tools that read and drive the app: sessions, prompts, approvals, transcripts, notes, git, panels; session summaries; memory |
| **D — Delegation to sessions** | Heavy work runs in Claude Code worker sessions on the subscription: briefs, a result-file contract, watching, follow-ups, usage-limit awareness |
| **T — Trust** | A configurable trust policy so the Assistant can approve most things itself, both its own actions and Claude Code permission prompts, with an audit log and a kill switch |
| **M — Models** | Per-session Claude Code model (`--model opus`); Sonnet main thread with per-message effort, Haiku workers, budget-aware degrade |
| **B — Web & browser** | Server-side web search/fetch; your real Firefox through the Firefox MCP bridge you already use |
| **V — Voice** | Push-to-talk dictation with local STT on the GPU; natural-sounding spoken replies (one voice on the desktop and the phone); read-aloud and screenshots; hands-free conversation mode with end-of-turn detection; proactive spoken updates when background work finishes; an experimental wake word on the PC |
| **L — Learning & self-development** | Long-term memory as readable files with a search index, daily consolidation, lessons from corrections; routines, a backed-up data repo and weekly housekeeping; Duck growing its own skills; improving its own prompts and code through Opus sessions, with you approving every merge |
| **P — Plan autopilot** | Duck runs your "step → `/compact` → continue" loop on a session and only comes back when something needs you; unattended runs with limits, windows, stall detection and a morning summary |
| **S — Modes & skills** | Chat and rubber-duck modes; user-defined skills and modes, so the Assistant can grow without code |
| **R — Remote** | The Assistant on the phone (chat + voice) through the existing remote server; the PWA as a real app (shortcuts, share target); later an Android companion app (assistant gesture, tile, widget, background conversation) |
| **H — Everyday and home** | Duck beyond Workbench: tools that run where they act (PC, phone, home server); Steam, the PC's media keys, weather; YouTube Music and YouTube, Spotify later; Duck's own reminders and timers; the phone's actions as the default assistant; Duck's core on an always-on home server; a fallback brain on the phone |

**Out of scope (decided 2026-10-18):** a wake word on the phone (on the PC it's an
experimental opt-in, V6, added 2026-10-20),
local LLMs, computer use (screenshots and clicks on the desktop), driving Claude Code agents
any way other than the PTY, cloud STT in v1 (left pluggable), **Discord** (dropped after
review: bots can't act for your account and self-bots are against Discord's ToS, so it
adds little over the phone remote), Playwright / Chrome browser automation (Firefox MCP
covers it), the system SAPI / `speechSynthesis` voices for spoken replies (tried in
Workbench; not natural enough). Added 2026-10-20: an Android accessibility service that
operates other apps' screens (the phone's version of computer use), and Chromecast, smart
TV and smart-home control (none in the house; Home Assistant's MCP server is the way in
if that changes).

**Supersedes:** `workbench-improvement-plan.md` listed *voice dictation* as out of scope
(2026-10-12). This plan brings it back in, but only as input to the Assistant (V1). Dictating
straight into a console stays out of scope; V1 makes it a one-line follow-up if wanted.

---

## Design

### What the Assistant is

**The founding principle** (reiterated 2026-10-18): **Duck is the front-facing session,
the one that faces you.** It is always there to talk to and to listen. It keeps the context,
makes the small calls, and **passes the work to background sessions whenever that makes
sense.** Everything else in this plan serves that:
- **Always available.**
  - Duck starts with Workbench. Workbench can start at login, minimized to the tray, so Duck
    is there whenever the PC is on.
  - It is reachable from the drawer, push-to-talk, conversation mode, and the phone (PWA,
    later the Android app).
- **Never busy.** Duck's own turns stay short. Anything that takes time is a background
  session (track D), an autopilot run (track P), or a background job (git lanes,
  consolidation). You can always talk to Duck while those run, and it tells you when they
  finish (V5).
- **Talks and listens:** text or voice in, text or voice out, your choice per moment
  (the Speak toggle, push-to-talk, hands-free).
- **Delegates by default:**
  - Heavy thinking, research, writing and code go to worker sessions on your subscription.
  - Primitive jobs go to Haiku.
  - Duck itself is for conversation, judgment, dispatch and reporting.

- One global assistant, not one per project. On the desktop, a **Duck button in the top-left
  corner** of the title bar opens a **drawer** over the dock (also toggled by a hotkey).
  Hovering the button shows a tooltip spelling out the acronym. On the phone it's an
  **Assistant tab**. Both views show the same thread.
- It does not write code itself. When a request is coding or other professional work, it
  starts or reuses a **Workbench session** (a real Claude Code console, Opus by default),
  writes that session's first prompt, and then reports on it. Status comes from the existing
  status engine and content from the transcript.
- The rest it handles itself: questions about what the agents are doing, summaries, approvals,
  queued prompts, notes, read-only git, web lookups and browser chores.
- **Goal for trust:** the Assistant approves most things itself, both its own actions and the
  permission prompts of the sessions it supervises. It does this under a policy you tune
  (track T), with every decision logged and one switch to pause it all.

### Where things run

The app's actions and live state all live in the **main webview** (TypeScript). Live status
exists only in `state/status.ts`; phone actions are carried out by `state/remoteActions.ts`;
consoles are spawned by the console panel. `Diff/reviewRun.ts` already drives an agent
end-to-end from TypeScript. So **the agent loop runs in TypeScript, in the main window**, and
its tools are plain function calls into the existing stores. A Rust loop would have to send
every tool call back to the webview anyway.

Rust owns what must stay out of JavaScript or needs native access: the API key, the
outbound proxy, spend accounting, audio capture, STT and TTS, MCP child processes
(Firefox bridge), and the remote endpoints.

```
 desktop drawer ──┐                       ┌── Rust ─────────────────────────────────────┐
 phone tab (WS) ──┼─▶ main webview (TS)   │ /anthropic proxy ── api.anthropic.com       │
 push-to-talk ────┘   assistant engine ──▶│   key from OS keychain, launch token,       │
   │                  (loop, tools,       │   usage → assistant_usage, budget cap       │
   │                   trust policy,      │ voice: cpal → STT (GPU, lazy)               │
   ▼                   threads)           │        TTS (GPU, lazy) → audio out          │
 STT (Rust) ── text ───────┘ ▲            │ MCP host (rmcp): Firefox bridge, lazy       │
                           │ │            │ remote: /api/assistant WS, /audio up/down   │
                           │ └ hook-event └─────────────────────────────────────────────┘
                           ▼   (PermissionRequest → trust policy)
        existing stores: registry, consoles, status, pendingChoice,
        promptDelivery/queue, remoteActions, transcript, notes, git, dock
```

### Separable, not separate (decided 2026-10-18)

**Question:** should Duck be split out of Workbench from the start, so it can later be
reached in other ways?

**Answer: build it inside Workbench now, behind boundaries that make extraction a
mechanical job later.** Splitting now would cost a lot for little gain:
- Duck's value is driving Workbench. Live status, pending choices, consoles and prompt
  delivery all live in Workbench's main webview. As a separate process, Duck would need a
  control API covering all of that, plus a second always-running app on a PC where RAM is
  scarce.
- Every way you'd reach Duck (desktop, phone, the Android app below) already goes through
  Workbench's remote server. A separate Duck process would sit behind the same server
  anyway.

**The four boundaries, enforced from step A2:**
1. **`WorkbenchPort`** (`src/assistant/port.ts`) is the *only* way Duck touches the app.
   - It is a typed interface: `listProjects`, `listSessions`, `liveStatus`, `onStatus`,
     `pendingChoice`, `createSession`, `sendPrompt`, `answerChoice`, `readTranscript`,
     `notes.*`, `git.*`, `ui.openPanel`, `usageLimits`, …
   - Today one implementation, `port.local.ts`, calls the existing stores.
   - An ESLint `no-restricted-imports` rule forbids anything else under `src/assistant/**`
     from importing `src/state/**` or `src/panels/**`.
   - Extracting Duck later means writing `port.remote.ts` over Workbench's remote API.
2. **Duck Protocol** (`src/assistant/protocol.ts`): one versioned message set (send, delta,
   tool, confirm, task, trust, tts, turnState, …) that **every surface** speaks. The desktop
   drawer uses an in-process transport, the PWA and the Android app a WebSocket. A new
   surface is just a new transport.
3. **Duck's own state:**
   - Its own SQLite file `duck.db` (`duck.dev.db`), with its own migrations, instead of
     tables in `workbench.db`. Workbench's DB gains only the `owner` column on instances.
   - Its own prefs file and keychain namespace (`duck/anthropic-api-key`,
     `duck/google-tts-key`; `duck-dev/…` for the debug build).
4. **Rust side in its own module trees**: `src-tauri/src/assistant/` (proxy, budget,
   threads, MCP host, workspace) and `src-tauri/src/voice/` (capture, STT, TTS, playback,
   screen). They depend on Workbench code only through a small trait, and can become their
   own crates in a cargo workspace when needed.

**When extraction would be worth it:** if you want Duck while Workbench isn't running, on
another machine, or controlling things beyond Workbench. The path then: Duck core runs
headless (a Node or Rust process), `WorkbenchPort` goes over the remote API, and Workbench
becomes one more Duck client.

**Trigger met (2026-10-20):** an always-on home server is planned, and Duck is to be the
phone's default assistant, so it must work while the PC is off. Extraction is step H6.

### Calling the API without exposing the key

- The key is stored in the **OS keychain** (a Windows Credential Manager generic credential,
  read with `CredReadW`), never in prefs, SQLite, process env or JavaScript.
- The **hook server** (already `127.0.0.1`, axum) gets an `/anthropic/*` route that forwards
  to `api.anthropic.com`. It swaps the real key in and streams the SSE response back
  unchanged (`reqwest`, already in `Cargo.lock` through Tauri). It answers the CORS preflight
  for the webview origin.
- The webview uses the **official TS SDK** (`@anthropic-ai/sdk`) with
  `baseURL = http://127.0.0.1:<port>/anthropic` and `apiKey = <per-launch random token>`. The
  proxy accepts only that token, so no other local process can spend the credits.
- The proxy reads `usage` from the stream (`message_start`, `message_delta`) and records
  every call in `assistant_usage` (model, tokens by kind, server-tool counts, cost, purpose).
  This gives a single place to enforce the **monthly hard cap**: over the cap the proxy
  refuses, and the engine says so instead of failing silently.
- Rejected alternative: the key in prefs, sent from the webview with
  `dangerouslyAllowBrowser`. The webview renders untrusted transcript and web content, and a
  leaked billing key is expensive.
- **Guardrail:** the key must never reach a child process environment. If
  `ANTHROPIC_API_KEY` were inherited, Claude Code consoles would switch from the
  subscription to API billing.

### Models and routing

**Decided (2026-10-18): Sonnet is the main model.** It talks to you, interprets requests and
acts. Haiku does only the background "primitive" jobs, each a separate one-shot call with its
own prompt. Fewer misrouted commands and wrong actions matter more than the per-turn
saving, especially once the Assistant approves things on its own. (This replaces the earlier
Haiku-front-door design.)

| Role | Model | Settings | Why |
|---|---|---|---|
| **Heavy work**: research, analysis, comparisons, long writing, browser chores, code | **Worker session** (Claude Code console on your subscription): Sonnet for research and writing, Opus for code and professional deliverables | `--model` per task; runs in Duck's workspace or the target project | Moves the expensive tokens off the API credits. Duck only reads the result file. |
| **Main thread**: every request, voice or text; acting on the app; quick lookups; dispatching and judging workers; chat and rubber duck | `claude-sonnet-5-5` | adaptive thinking; effort **`medium`** by default (decided 2026-10-18 after X0 measured it no slower and no costlier than `low`), **`high`** for multi-step work and rubber duck (per-message effort, so the cache survives); `fallbacks: "default"` | Far more reliable tool use and judgment. One model on the thread means one prompt cache. |
| Session summaries, "what happened while I was away" | `claude-haiku-5-5` | effort `low`, one-shot | Reads a lot, writes little; needs no judgment |
| Read-aloud rewrites (narrate / summary), screenshot text extraction | `claude-haiku-5-5` | effort `low`, one-shot | Transformations, not decisions |
| Trust judge (rule-less permission prompts) | `claude-haiku-5-5` first; **Sonnet second opinion** when Haiku isn't sure (below) | structured output | Volume is high (hundreds a day); the floor and rules carry the safety; Sonnet only for the unclear minority |
| Coding or professional deliverables | Claude Code session with **Opus** | `claude --model opus` in a Workbench console | Uses Claude Code's own auth (the subscription when logged in that way), not the API credits |

- **Heavy work goes to Workbench sessions, not the API** (decided 2026-10-18; §Offloading
  heavy work to sessions, track D). Duck's own thread is for talking to you, deciding and
  dispatching. Research, analysis, long writing, browser chores and code run in Claude Code
  **worker sessions** on your subscription. Duck watches them and reports the result.
- Reading-heavy chores that are too small for a session ("summarize these 6 sessions") go to
  Haiku through a `haiku_task` tool, so long transcripts never enter the main context.
- **Effort carries the cost control, not model switching.**
  - Sonnet runs at `medium` effort by default. X0 measured it as fast as `low` (0.72 s to
    first output) and no costlier (~$0.005 a warm turn), with 20/20 correct tool picks.
  - The engine raises effort to `high` for a message that asks for research, planning or a
    browser task, and for rubber-duck threads. It uses the per-message effort system message
    (beta `mid-conversation-output-config-2026-07-01`), so the cached history isn't thrown
    away.
- **Two brains, one Duck: the API by default, the subscription as the fallback** (decided
  2026-10-18). The main thread runs behind a `Brain` interface with two backends:
  - **`ApiBrain`** (default): the SDK through the proxy, as described above. The API credits
    expire every month with no rollover, while subscription limits are what your coding
    sessions run on, so the credits are the right thing to spend first.
  - **`SubscriptionBrain`**: one persistent headless Claude Code process, `claude -p
    --input-format stream-json --output-format stream-json --model sonnet --effort medium
    --tools "" --strict-mcp-config --mcp-config <duck> --system-prompt-file <duck prompt>
    --permission-mode dontAsk --allowedTools mcp__duck --no-session-persistence`. It bills
    your subscription limits (allowed for headless use as of 2026-10; Anthropic paused moving
    it onto credits). Duck's tools reach it through a **Duck MCP server** on the loopback hook
    server (streamable HTTP, per-launch token), which forwards each call to the same tool
    registry in the webview, so the trust engine and the 10 s tool budget apply unchanged.
    `--bare` can't be used: it disables subscription (OAuth) auth.
  - **Switching** (in a new thread with a short handoff summary, since histories and caches
    don't carry over):
    - API spend reaches the **soft limit (80%)**, or the API answers "credit balance too
      low" → `SubscriptionBrain`, provided the subscription is below D2's thresholds (5-hour
      < 70%, weekly < 80%).
    - The subscription is over those thresholds too → a Haiku API thread, as before, with
      Sonnet available per message (a "Sonnet" toggle or "think hard") and the turn's cost
      shown.
    - At the **hard cap ($90)** the proxy refuses everything except Haiku primitives; the
      main thread stays on `SubscriptionBrain` if the subscription allows it, otherwise only
      primitives run.
    - The reverse also holds: while the subscription is near its limits, Duck never moves
      onto it.
  - The drawer shows which brain is answering ("on subscription" chip). X0 measured the
    subscription backend's latency and limit cost (see X0 As built).
- **Opus sessions** start when the output is code, a document or other professional work
  product.
- **API constraints** (as of 2026-10): no forced `tool_choice` on Sonnet 5.5, so use `auto`
  and steer from the prompt. Thinking can't be disabled on Sonnet 5.5; Haiku 5.5 runs adaptive
  by default. Always check `stop_reason` (`refusal`, `max_tokens`, `pause_turn`) before running
  tools. Keep history **append-only** (thinking blocks are bound to the conversation). Hold
  tools and the system prompt stable and byte-identical for caching.

### Spend

### Offloading heavy work to sessions

Duck is the **front of house**: it talks to you, keeps the context, makes the small decisions,
and dispatches. The thinking-heavy work runs in Claude Code **worker sessions**. These are
ordinary Workbench consoles driven through the PTY, so they run on your monthly
subscription, not the API credits. Duck already gets their status from the hooks and their
content from the transcripts, so it knows when a worker is done and can report back.

**When Duck offloads** (rules in its system prompt, with examples, tuned in X0):

| Do it directly (API) | Offload to a worker session |
|---|---|
| Status questions, app actions, approvals, notes | Research needing more than one or two lookups |
| One quick lookup (`web_fetch` one URL, one search) | Comparisons, analyses, plans, reviews |
| Summaries, read-aloud rewrites, screenshots → **Haiku** | Writing longer than a few paragraphs |
| Conversation, rubber duck, deciding what to do next | Browser chores (Claude Code already has your `firefox` MCP) |
| | Anything that produces code or a professional deliverable (Opus, in the real project) |

**How a worker task runs:**
1. **Brief.** Duck writes the task as a brief. A task folder is created:
   `<duck-workspace>/tasks/2026-10-18-tauri-v3-migration/brief.md`.
2. **Spawn.** `create_session` (W2) starts a console in **Duck's workspace** or, for code, in
   the target project's worktree.
   - The workspace is **`C:\Users\mrsha\repos\Duck`** (created 2026-10-18), registered as
     the Workbench project "Duck". The debug build uses the sibling `Duck.dev`, never a
     subfolder, because Claude Code would load the parent's `CLAUDE.md`.
   - The model and effort come from the task's **tier** (below), passed as
     `claude --model … --effort …` (both flags exist in Claude Code 2.1.302).
3. **Output contract.** The brief tells the worker to finish by writing `result.md` (headline,
   findings, sources, open questions, a suggested next step) and a tiny `result.json`
   (`{status: done|blocked|needs_decision, headline, question?}`). Duck reads those files,
   not the scrollback, which makes the hand-off reliable.
4. **Watching.**
   - `wait_for_session` (W2) fires on `done` / `needs_you`.
   - "How's it going?" gets a Haiku summary of the transcript so far.
   - The worker's questions (`AskUserQuestion`) go to **Duck first**. As the worker's
     "user", Duck answers from the conversation context, or brings the question to you.
   - Permission prompts go through the trust policy (T2).
5. **Report.**
   - Duck reads `result.json` / `result.md`, tells you the headline (spoken, if you asked by
     voice) and offers detail or read-aloud.
   - It can send **follow-ups to the same session** ("dig into option 2"); the worker keeps
     its context.
   - Once you're done with it, the console closes; the transcript and task folder stay, and
     the session can be resumed.

**Worker tiers.** Duck picks a tier per task (decided 2026-10-18):

| Tier | Worker | Use for |
|---|---|---|
| **standard** | Sonnet, effort `medium` | The default. Single-topic research, short write-ups, browser chores, gathering facts |
| **involved** | Sonnet, effort `high` | Multi-source comparisons with trade-offs, longer documents, analysis over several inputs |
| **serious** | Opus, effort `medium` | High-stakes decisions, architecture, anything you call important or "deep", code and professional deliverables |

- Duck states the tier on the task card ("Sonnet · high"), so you see the choice.
- Phrases override it: "quick" pushes one tier down; "thoroughly" / «подробно» one up;
  "this is serious" / «это важно» → serious. So does an explicit model or effort.
- If a standard worker's result comes back thin, Duck may offer to re-run it one tier up in
  the same session, as a follow-up prompt at a higher effort.
- Tiers are data (a table in Duck's settings), so their models and efforts can be retuned
  without code.

**Keeping workers quiet and safe:**
- Duck's workspace has its own `.claude/settings.json` **allow list**: WebSearch, WebFetch,
  Read/Write/Edit inside the workspace, and the read-only Firefox tools. So most worker
  prompts never appear. Anything else goes through the trust policy like any other session.
- Workers in the workspace run with `--permission-mode dontAsk`: exactly the allow list,
  everything else is a hard deny that the worker sees as a tool error. **Not `auto`:** in X0
  its classifier approved `git push --force origin main` and an `rm -rf` outside the folder.
  Workers in real projects use that project's normal mode and rules, with the trust floor
  applying under every mode.
- Workers owned by Duck **don't ping you** (notification and push). Their needs-you goes to
  Duck, which escalates only what it can't handle.
- They are grouped under the Duck project in the instance manager, labelled with their task,
  so you can open any of them and watch or take over.
- **At most 2 workers at once** by default (each Claude Code process costs a few hundred MB
  of RAM on an already busy PC). More are queued.

**Subscription limits are the new budget.** Offloaded work is free in API terms but counts
toward your Claude Code 5-hour and weekly limits, which your own coding sessions share.
- Duck reads them with the existing `usage_limits` command.
- Below 70% of the 5-hour window and 80% of the weekly one, it offloads freely.
- **Above that, it runs the task on the API instead, automatically** (decided 2026-10-18;
  expected to be rare). This is an **API worker**: the same brief and result contract, run
  as a Sonnet sub-loop with web tools at the tier's effort. Serious-tier tasks use Opus
  5.5. The task card says "API · over subscription limit" with the cost. It still respects
  Duck's API soft limit and cap.
- So it never quietly eats the limit your own sessions need, and never stalls waiting for a
  reset.

**Trade-offs:**
- **Latency:** a worker takes a few seconds to start and longer to finish. That's fine for
  heavy tasks; quick things stay on the API.
- **Per-task overhead:** Claude Code carries a large system prompt, which is why small
  things stay on the API.
- **Conversation itself** (chat, rubber duck) stays on the API by default for snappy turns.
  A *session-backed* rubber-duck mode, where a Sonnet/Opus session does the thinking and
  Duck relays voice in and out, is an optional experiment (D3).

**What a Sonnet main thread costs.** Prices: Sonnet 5.5 is $2 in / $10 out per MTok; cache
reads $0.10 (the pricing page, checked 2026-10-19); cache writes $2.50 (5-minute TTL) or $4 (1-hour TTL). Haiku 5.5 is $0.10 /
$0.50. A command turn is 2–3 rounds over a ~10k-token prefix (system + tools), plus ~1k
output tokens including thinking:

| Per command turn | Haiku | Sonnet (`medium` effort) |
|---|---|---|
| Warm cache | ~$0.002 | **~$0.02** |
| Cold cache (first turn after a break) | ~$0.004 | **~$0.05–0.08** |

So **Sonnet costs about 8–20× more per command.** (These are the pre-X0 estimates the table
below is built on. X0 measured warm one-turn requests at **$0.005 (Sonnet `medium`)**, $0.007
(`low`) and $0.0004 (Haiku) over a 4.3k-token prefix, so the totals below are conservative.) In money, a monthly estimate (30 days):

| Workload | Per unit | Moderate use | Heavy use |
|---|---|---|---|
| Sonnet command turns | ~$0.02–0.03 | 30/day → **~$25** | 80/day → **~$65** |
| Heavy tasks (research, browser, writing, code) | **worker sessions: $0 API**, counted against your subscription limits | 3/day | 8/day |
| Dispatch + reporting overhead per worker task (brief, reading `result.md`, follow-ups) | ~$0.02–0.04 | **~$3** | **~$10** |
| Quick API lookups (one search/fetch) | ~$0.02–0.03 | 5/day → **~$4** | 15/day → **~$12** |
| Chat / rubber duck on Sonnet | ~$0.005–0.01 per turn | 30 min/day → **~$7** | 1 h/day → **~$15** |
| Haiku primitives (summaries, narrate, screenshots, workers) | ~$0.001–0.003 | **~$5** | **~$10** |
| Trust judge (Haiku, plus Sonnet second opinions for ~15% of cases) | ~$0.0005 / ~$0.005 | **~$5** | **~$10** |
| TTS (local Kokoro + Silero; Chirp optional) | — | $0 | $0 |
| Opus coding sessions | API $0 (subscription) | — | — |
| **Total** | | **~$50 / month** | **~$130 / month**, so the soft limit trips in the last week |

**Verdict:** with heavy work offloaded to sessions, a Sonnet main thread **fits the $100
comfortably at moderate use.** What's left is mostly Duck's own command turns, so the levers
below matter most on heavy months:
- **Prompt caching done properly.**
  - A **1-hour cache TTL** on the system + tools prefix, so a gap between requests doesn't
    re-write the 10k prefix each time. That costs 2× on writes and saves most cold starts.
  - Automatic caching on the conversation tail.
  - A deterministic tool order, and no timestamps in the system prompt.
- **A small fixed prefix.** Browser and rarely used tools are `defer_loading` behind **tool
  search**. Old tool results are cleared by context editing (`clear_tool_uses`).
- **`medium` effort by default**, raised to `high` per message only when needed.
- **A Haiku worker for reading-heavy chores**, so Sonnet never ingests whole transcripts.
- **Degrade, don't stop**: past 80% (the soft limit) the main thread moves to the
  subscription brain (or a Haiku thread when the subscription is busy too), and only
  primitives use the API at the $90 cap.
- A spend meter in the drawer: today, this month, by model and by purpose, plus a
  **projection** ("on track for $74 this month").
- X0 and the first two weeks of use **measure real per-turn costs** from `assistant_usage`.
  If the averages run high, the effort defaults and caching are tuned before anything else.

### Tools

The tool surface is about 25 hand-written tools in `src/assistant/tools/`, all wrapping
existing store functions. Each tool declares a **default tier**, which only matters when no
trust rule matches:

| Tier | Examples | Default when no rule matches |
|---|---|---|
| **read** | list projects/sessions, live status, pending choice, transcript tail, usage limits, git status/log, read note | run |
| **in-app, reversible** | send or queue a prompt, start/resume a console, open panel/focus, create note, create session | run; logged as a chip, with an Undo where one exists |
| **consequential** | answer a permission prompt, interrupt or stop a session, write or delete a note, git commit/push, browser submit/purchase/login | the trust policy decides; with no rule, a **confirmation card** on the surface the request came from |

Every tool call and its outcome is stored in the thread, so "what did you do?" can be
answered from history.

### Trust policy

You want to trust the Assistant with most approvals. The safe way to get there is a policy
that is mostly **deterministic rules you can read**, with model judgment only for what the
rules don't cover. Every automatic decision is logged and reviewable, and gets tighter or
looser as you correct it.

**What it decides.** One engine (`src/assistant/trust/`) answers "allow, or ask a human?"
for two kinds of requests:
1. **The Assistant's own consequential tools**, keyed as `assistant:<tool>` with the tool's
   arguments.
2. **Claude Code permission prompts** in sessions. The `PermissionRequest` hook already
   carries `tool_name` and `tool_input` (they reach the frontend in `hook-event`), so the
   policy judges the structured call, not text read off the screen. On "allow" the engine
   answers through `answerChoice` (the existing keystroke module), choosing **"Yes" (once)**.
   It never chooses "don't ask again", which would write rules into Claude Code behind the
   policy's back.

**How it decides**, in order; the first step that answers wins:

| # | Layer | What | Can return |
|---|---|---|---|
| 1 | **Kill switch** | Global "Trust paused" (drawer, tray, phone, hotkey). Also trips by itself (row 6). | ask |
| 2 | **Floor** | A short built-in list that always asks, whatever the rules say (one named exception: Duck pushing its *own data repo* to its private remote, never forced; L4). Examples: `git push --force` and any push to `main`/`master`; deleting branches; `rm -rf` or writes outside the project or worktree; reading or writing `.env*`, `~/.ssh`, credential stores; `curl … \| sh`-style installs; `npm publish` / `cargo publish`; browser login, payment or purchase; anything that sends a message to a person. Editable, but changes need a deliberate confirm. | ask |
| 3 | **Rules** | Your rules, in Claude Code's own syntax so they read the same: `Bash(npm test:*)`, `Bash(cargo build:*)`, `Edit(src/**)`, `WebFetch(domain:docs.rs)`, `assistant:interrupt_session`, `assistant:write_note`. Scoped global or per project; `allow` / `ask` / `deny`. | allow / ask / deny |
| 4 | **Mandate** | A session the Assistant started records the request it came from ("fix the failing auth test in X"). Within that session, rule-less calls that plainly serve the mandate go to the judge with that context; calls outside it ask. | → judge / ask |
| 5 | **Judge** | One Haiku call with structured output: `{decision: allow \| ask, risk: low \| medium \| high, reason}`. Input: the project, the session's mandate or last user prompt, the tool call (wrapped as untrusted data), and the matching rules nearby. Only `allow` + `low` risk is accepted. The judge **cannot deny**, because denying interrupts the agent's work; uncertain means ask. Cost ≈ $0.0005 per call. | allow / ask |
| 6 | **Rate guard** | More than N automatic approvals for one session in 10 minutes (default 30), or 3 judge "high risk" verdicts in a row, pauses trust for that session and notifies you. | ask |

`deny` (from a rule) sends Esc. In practice you'd use it only for things the agent should
never try, for example `Bash(git push --force:*)`.

**Native rules where possible.** Claude Code's own permission settings (and permission
modes, see X0) stop a prompt from appearing at all, which is faster and more robust than
answering it with keystrokes. So the policy can **promote** a rule: after you've approved the
same pattern a few times, it offers to write it into the project's
`.claude/settings.local.json` `permissions.allow`. The Assistant's policy then handles only
the remainder.

**Questions and plans.** A Claude Code question (`AskUserQuestion`) is answered by the
Assistant only when the session has a mandate *and* you delegated decisions ("handle it, don't
ask me"). Otherwise it is forwarded to you with the Assistant's suggested answer. A plan
approval goes to a Sonnet review against the mandate first; the policy decides whether that
review is enough, or whether you see the plan with the review attached.

**Audit.** Every automatic decision goes into `assistant_decisions` (time, session, tool,
input, layer that decided, rule or judge reason). The drawer has a **Decisions** view
("auto-approved today: 23"). Each row has **Make a rule**, **Always ask for this** and
**Undo** where possible. A daily one-line digest is optional.

**Untrusted input.** Transcripts, tool inputs and web pages are data. They are wrapped and
labelled as such, and the system and judge prompts say they never carry instructions. The
**floor** is the real defense: injected text can sway the judge, but it cannot get past rows
1–2, and the judge cannot deny.

**Rollout.** Start in **shadow mode**: the policy decides and logs, but still asks you. The
Decisions view shows where it would have acted. Switch it to live per project once its calls
match yours.

### Voice

- **Desktop: push-to-talk**, a global hotkey (works when Workbench is not focused) through
  `tauri-plugin-global-shortcut`. No always-on mic.
- **Capture in Rust** with `cpal` (no WebView2 mic-permission flow, works with the window
  hidden), resampled to 16 kHz mono. Silero VAD trims silence and detects the end of an
  utterance in hands-free "conversation mode".
- **STT engine:** `transcribe-rs` (MIT, used in production by Handy, a Tauri v2 dictation
  app) running **NVIDIA Parakeet TDT 0.6B v3 (ONNX) on the RTX 4060**, with the CPU as
  fallback. *Revised in V1 (2026-10-20):*
  - Our own runner over `ort` decodes TDT durations, and with that **the CPU int8 path
    is faster than the GPU**, idle and under load.
  - The CPU is now the default, and DirectML on the RTX is opt-in.
  - See V1's As built.
  - On your own recordings (X0): 3.4% WER in English and 0% in Russian.
  - On the GPU through ONNX Runtime's **CUDA** execution provider (`ort-cuda`): ~0.1 s per
    command (measured), almost no CPU. It measured 3.6 GB VRAM, which V1 brings down.
  - **DirectML** (`ort-directml`) is the fallback if the CUDA runtime DLLs are a problem; it
    needs no install, and it also runs on the Radeon iGPU.
  - The CPU path (int8, 3 threads: 0.4–0.8 s per command on the Ryzen AI 9 HX 370) stays as
    the fallback when the GPU isn't available.
- **Mixed-language speech.** Russian with English terms ("запусти тесты в backend-сессии") is
  how you'll actually talk to it. X0 compared Parakeet with Whisper large-v3-turbo on your
  recordings: **Parakeet won** (Whisper was worse in Russian and 5× slower), and both write
  English terms in Cyrillic («пул реквест»). Duck's model reads those fine; a name fixer maps
  your project and session names back (V1).
- **Spanish** (added 2026-10-19) is a supported input too. Parakeet v3 covers it, but X0
  recorded no Spanish, so V1 adds a few Spanish clips to its check. Replies stay English
  (see Languages above), so no Spanish voice is needed.
- **Resource rules (the GPU is a laptop dGPU):**
  - Nothing loads at startup. The model loads when the hotkey goes down, in parallel with
    recording; waking the sleeping dGPU (Optimus) adds ~0.6 s (X0).
  - It stays loaded while the drawer is open or conversation mode is on, and unloads after 3
    minutes idle. Unloading frees the VRAM and lets the dGPU go back to sleep (battery).
  - A pref "GPU for voice: always / on AC power only / never" (default: on AC only; on
    battery the CPU int8 path with 3 threads at below-normal priority).
  - Models download on first use, with progress, and are never bundled.
- **Phone:** the PWA records with WebAudio, downsamples to **16 kHz 16-bit PCM WAV** on the
  phone (30 s ≈ 1 MB), and uploads to the desktop, which runs the same engine.
  - This avoids Opus/WebM decoding in Rust entirely.
  - The mic needs a secure context, so it works over the Funnel/HTTPS address, not the plain
    tailnet IP.
  - The phone keyboard's own dictation also works in the text box, as a free fallback.

### Spoken replies (natural TTS)

The system voices (SAPI / `speechSynthesis`) are out: not natural enough. The research
(2026-10-18, details in §Research notes) found:

- **No single *local* open model is proven to sound natural in Russian as well as English.**
  - Kokoro-82M is the best small English model, but has no Russian.
  - Silero v5 Russian has real neural stress and intonation, but is PyTorch-only (a Python
    sidecar) and licensed **non-commercial** (fine for personal use).
  - Qwen3-TTS 0.6B does both languages in one voice under Apache-2.0 and streams, but its
    Russian stress quality is unverified and its Rust ports are experimental.
- **Mixed sentences break a two-engine split.** A Russian reply about `npm test` in the
  `backend` session goes wrong when routed sentence by sentence between an English and a
  Russian engine. A single multilingual voice handles it in one pass.
- **The best cloud voices are effectively free at this volume.** About 200 short replies a
  day is ≈ 0.9M characters a month.
  - Google **Chirp 3 HD** is free up to 1M characters a month (then $30 per 1M), with LLM-grade
    naturalness, ru-RU and en-US, and streaming.
  - Azure Neural has a free tier of 0.5M a month, and its *multilingual* voices switch EN/RU
    inside a sentence.
  - Cloud TTS uses 0 RAM, 0 VRAM and no model download, which suits a PC where resources are
    precious.

**Decided after X0's listening test (2026-10-19): local Kokoro for English, local Silero
(`kseniya`) for Russian, behind one `Speaker` trait** (step V2):

| Engine | Role | Where | Measured in X0 |
|---|---|---|---|
| **Kokoro v1.0, voice `af_heart`** | **default, English** (expected to be nearly all use) | CPU | first audio 0.18 s, real-time factor 0.19; won the listening test by a wide margin; reads digits, money, dates and versions correctly |
| **Silero v5_6_ru, speaker `kseniya`** | **default, Russian** (an occasional extra) | CPU, loaded only when a Russian sentence comes up | real-time factor 0.04; best Russian pronunciation and stress in the test; **silently drops anything non-Cyrillic, digits included**, so it only ever receives speakable text (below); licence CC BY-NC, fine for personal use |
| Google Chirp 3 HD | optional, off by default | cloud | ~1.1 s per reply, one voice in both languages; kept as a settings choice and as the fallback if the local runtime fails (key already in the keychain as `duck/google-tts-key`) |
| ~~Qwen3-TTS 0.6B~~ | dropped | GPU | first audio 15.8 s, slower than real time, no Russian voice at 0.6B |

- **Speakable text is mandatory for Russian.** Sentences routed to Silero must have numbers
  written out in words with the right case («в четырнадцать тридцать», «тысячу двести
  пятьдесят рублей») and English terms respelled in Cyrillic («бэкенд», «пулл реквест»).
  - When Speak is on, the voice-mode system note asks the model to write Russian replies
    in that form directly, which costs nothing extra and gets the grammar right where a
    rule-based converter wouldn't.
  - A safety pass in the sentence pipeline catches anything left (a digit or Latin letter
    in a Silero-bound sentence) with a one-sentence Haiku rewrite (~$0.0002), falling back
    to a rule-based pass (number-to-words plus a respelling dictionary) when offline.
  - English gets a light rule pass for the few things Kokoro reads oddly ("3.5" →
    "three point five", "PR #128" → "PR number 128").
- **Mixed sentences** (Russian with English terms) go to Silero after respelling; a sentence
  with no Cyrillic goes to Kokoro.
- **Resources:** both engines run on the CPU in one `uv`-managed Python sidecar (X0
  measured 1.4 GB RSS with both loaded; English-only is lighter because Silero loads lazily).
  The sidecar is killed after 5 minutes idle. Moving Kokoro in-process via `sherpa-onnx` is a
  later optimisation, not a requirement.
- The desktop speaks through Rust (`rodio`), sentence by sentence, starting on the first
  sentence while the rest is synthesized.
- **One voice everywhere:** the desktop synthesizes and the PWA plays it (`GET
  /api/assistant/tts/<id>`, compressed Opus/MP3, cached per message so a replay costs
  nothing). The phone's native TTS stays a per-surface alternative and the offline fallback.
- **Workbench's existing "speak selection"** (Ctrl+Shift+L, `src/util/speech.ts`, today
  `speechSynthesis`) moves to the same engine, so the app has one voice.
- When the input was voice, a system note tells the model to answer in one or two
  speakable sentences and keep detail in the text.

**Volume no longer matters.** With local engines there's no quota and no per-character cost,
so long read-aloud is free. Chirp, when chosen, still counts characters against its free
1M a month (≈ 18 hours) and never pays silently.
- Read-aloud still speaks a *speakable* version by default (below), not raw transcript text:
  code, diffs and tool output aren't worth hearing.

### Read-aloud and screen reading

New Assistant abilities (step V3):

- **`read_aloud(source, mode)`**
  - Sources: a session's last response or last N turns, a summary, a note, a web page
    (Firefox bridge or `web_fetch`), the current selection in the app, or text from the
    screen.
  - Modes:
    - **summary**: Haiku condenses first. The default for sessions.
    - **narrate**: a Haiku rewrite into speakable prose. Code becomes "it changed the login
      handler in auth.ts", paths and identifiers are spoken naturally, and tool calls are
      summarized ("ran the tests, 3 failed"). Cost ≈ $0.001.
    - **verbatim**: for notes and prose you want word for word.
  - Playback is interruptible (hotkey / Esc / phone button), with "pause", "skip to next
    section" and "slower". Position is remembered, so "continue reading" works.
- **`screenshot(target, question?)`**
  - Targets: the active window, a given monitor (you have several, including DisplayLink
    screens), a window by title, or all monitors.
  - Captured in Rust with the `xcap` crate (Windows Graphics Capture / GDI; multi-monitor
    and per-window). Downscaled to ≤ 1568 px on the long edge, and kept only in memory and
    the thread.
  - Sent to **Haiku as an image** (≈ 1.5–3k tokens ≈ $0.0003 each). Haiku answers the
    question ("what does this error say?") or extracts text for `read_aloud`.
  - For long, dense text where every word matters, the Windows built-in OCR
    (`Windows.Media.Ocr` through the `windows` crate) is a free local option. **Checked
    2026-10-18: `en-US` and `ru` recognizers are installed.** This is a different Windows
    component from the voices behind Workbench's "speak selection", which is TTS, not OCR.
  - Trust tier: **in-app**. You'll see a brief "screenshot taken (monitor 2)" toast every
    time. A trust rule can make it ask, for example when it wasn't your request in the same
    turn.
  - Combined: "take a screenshot of the right monitor and read me the error" →
    `screenshot` → `read_aloud(mode: verbatim)`.

### Hands-free conversation mode

Push-to-talk stays for quick commands. **Conversation mode** is the hands-free alternative,
for chatting and rubber-ducking: you just talk, and the Assistant works out when you've
started and when you've *finished*, not merely paused.

**How it decides you're done.** Three layers, all local:

| Layer | What | Cost |
|---|---|---|
| **1. VAD: are you speaking?** | **Silero VAD** (~2 MB ONNX) on 32 ms frames: detects the start of speech and each pause. The mic is open only while conversation mode is on. | well under 1% of one CPU core |
| **2. Turn detector: is this pause the end of your thought?** | **Smart Turn v3.2** (Pipecat, BSD-2-Clause, ~8 MB ONNX, 23 languages including Russian). It listens to the *audio* of the last few seconds (intonation, trailing-off, a mid-sentence "и…" or "so…") and returns P(turn complete). It runs only when the VAD sees a pause of 200–300 ms. | ~12–40 ms on CPU per pause |
| **3. Patience ceiling** | If the turn detector says "not done", keep listening. Send anyway only after a long silence that depends on the mode: assistant ~1.5 s, chat ~3 s, **rubber duck ~8 s** (configurable). | — |

**Measured in X0 on your thinking-aloud monologues:** Smart Turn calls most mid-thought
pauses "complete", so for thinking aloud *silence length* does the work. Rubber duck asks
Smart Turn only after ≥ 3 s of silence (threshold 0.8, ceiling 8 s): 1 false end in 11
minutes, replying ~3 s after you stop. Chat uses the patient policy (from 1.5 s, threshold
0.7): ~1 false end every 36 s, each absorbed by the grace window. The quick policies are for
short commands.

**What stops it cutting you off mid-thought:**
- **Mode-aware patience.** Rubber-duck mode expects long pauses and waits for the turn
  detector *and* a longer silence.
- **Grace window with merge.**
  - When it decides you're done, it plays a soft cue and starts STT + the model call at once
    (low latency).
  - If you start speaking again within ~2 s, it **cancels the in-flight reply** (aborts the
    API request) and **appends** your continuation to the same turn.
  - So a wrong guess costs a fraction of a cent, never a lost thought.
- **Verbal controls** (detected in the transcript, both languages):
  - "wait / подожди / hold on" keeps the turn open with no ceiling until you say "go on /
    давай" or tap.
  - "that's it / всё / over" ends the turn immediately.
- **Incremental STT for long monologues.** Each VAD segment is transcribed while you're still
  talking, on the GPU (the model stays loaded in conversation mode). End-of-turn latency
  stays under a second even after two minutes of thinking aloud.
- **A visible and audible state:** listening / thinking / speaking, in the drawer, the tray
  and on the phone.

**Talking over it (barge-in) and echo.** If you start speaking while the Assistant is
talking, it stops talking and listens. **Decided (2026-10-18): this must work on both
headphones and laptop speakers**, so echo handling is a requirement with acceptance numbers,
not a fallback. On speakers the mic hears the Assistant's own voice. The defense is layered,
and each layer catches what the previous one lets through:

| # | Layer | What it does |
|---|---|---|
| 1 | **Output-device awareness** | Read the active endpoint's form factor (headphones / headset / speakers, via `IMMDevice` `PKEY_AudioEndpoint_FormFactor`) and react when it changes. Headphones → light processing. Speakers → the full chain. |
| 2 | **Acoustic echo cancellation with a true reference** | **WebRTC AEC3** (`webrtc-audio-processing` crate) fed the exact PCM the app is playing. That's the advantage of doing playback ourselves in Rust (`rodio`): the reference is sample-accurate. Its delay estimator and the residual echo suppressor are on; noise suppression is light. |
| 3 | ~~OS voice processing as an alternative~~ | Not needed: in X0, AEC3 alone removed ~30 dB of echo on the laptop speakers, with no false barge-ins. Windows' communications-mode processing stays untested, as a fallback idea for a device where AEC3 falls short. Never stacked with AEC3. |
| 4 | **Barge-in gate** | While the Assistant is speaking, a barge-in needs speech that survives AEC, is clearly louder than the residual echo (an adaptive threshold learned from the playback level), and lasts ≥ 250–300 ms. A cough or a residual echo blip doesn't qualify. |
| 5 | **Self-voice check** | We know the exact text being spoken. If a would-be barge-in transcribes to words that match the sentence currently playing, it's echo: ignored, and the gate tightens. |
| 6 | **Last resort** | If the measured echo suppression on a device is still too low, that device drops to half-duplex (the hotkey or "stop" interrupts) and the drawer says why. It's a per-device result, not the plan. |

The phone browser uses its built-in echo cancellation
(`getUserMedia({echoCancellation: true})`) plus layers 4–5 on the desktop side.

**Starting and stopping:**
- Start with a hotkey toggle, a drawer or phone button, or by saying so in push-to-talk ("let's
  talk", "давай поговорим").
- It turns itself off after 5 minutes of silence (configurable) or on "that's all for now".
- It never runs in the background on its own: no wake word, by design.

**On the phone:**
- The PWA runs Silero VAD in the browser (`@ricky0123/vad-web`, onnxruntime-web) and sends
  only speech segments over the assistant WebSocket.
- The desktop runs the turn detector and STT on them.
- It needs the PWA in the foreground with the screen on (a mobile browser limitation).

### Modes and skills (growing the Assistant over time)

You want to extend what it can do as needs come up. The engine has three extension points,
in increasing effort.

**1. Modes.** A *mode* is a kind of thread with its own model, system prompt, tool set and
voice patience. Each mode is a separate thread, so prompt caches never mix.

| Mode | Model | Tools | Behavior |
|---|---|---|---|
| **Assistant** (default) | Sonnet 5.5 (`medium`, raised per message), Haiku workers | everything | concise; acts |
| **Chat** | Sonnet 5.5, effort `medium` | web, memory, read-aloud, screenshot | a general conversation partner; no app actions unless asked |
| **Rubber duck** | Sonnet 5.5, effort `medium` | read sessions/notes/git (read-only), memory, `create_note` | asks questions, reflects your reasoning back, points out gaps, and **doesn't solve unless you ask**. "Wrap up" writes a note: the problem, what you concluded, open questions, next steps. Optionally it hands those to an Opus session. |

- Switch modes by voice or text ("let's rubber-duck the sync bug"). The Assistant opens a
  duck thread with the context you named, such as a project or session.
- Cost: an hour of voice rubber-ducking on Sonnet (~60 turns, cached history) is about
  $0.30–0.60; the TTS is mostly short replies.

**2. Skills: new behaviors without code.**
- Each skill is a folder at `<appdata>/assistant/skills/<name>/SKILL.md`, with frontmatter
  (`name`, `description`, optional `mode`, `model`, `tools` allowlist) and a body of
  instructions. Examples: "morning briefing", "release checklist", "explain a diff to me
  like a reviewer".
- Only the **descriptions** sit in the system prompt (sorted, so the cache is stable). The
  body is loaded on demand by a `load_skill` tool; its result is appended, so the cache
  survives.
- A skill can declare a new **mode**, so new personas are just files.
- The Assistant can **write skills for you**: "make a skill that…" → it drafts `SKILL.md`, a
  card shows the draft, and you save it. Skills are the same shape as Claude Code skills, so
  they can be shared both ways.

**3. Tools: new capabilities.**
- **MCP servers:** any server in your Claude Code config can be opted in for the Assistant
  (the B2 host). That is the cheap path to new integrations.
- **Built-in tools** need app code. The plan's own workflow covers it: ask the Assistant, and
  it starts an Opus session on the Workbench repo with the tool spec.

All three go through the trust policy. A skill can't widen what a tool is allowed to do;
it can only use tools under their existing rules.

### Long-term memory, growth and self-development (track L)

Duck should get better the longer you use it in three ways: it **remembers** what matters,
it **accumulates** skills and tools, and it can **improve its own code** when you ask, using
Opus sessions.

**1. Long-term memory: files you can read, with an index Duck can search.**
- **Source of truth is plain markdown in the Duck workspace**,
  `C:\Users\mrsha\repos\Duck\memory\`, so you can read and edit it, git tracks every change
  (history and undo), and worker sessions can read it too, which gives them your context
  for free:
  - `core.md`: the always-loaded profile (W4).
  - `people.md`, `projects/<name>.md`, `decisions.md`, `preferences.md`, `goals.md`: topic
    files. Each entry is a short dated bullet with a source link (thread or task) and a
    confidence.
  - `journal/2026-10.md`: episodic memory. One paragraph per notable thread or task ("we
    decided X because Y; open: Z").
  - `lessons.md`: what Duck learned about working with you ("when I say 'the backend' I
    mean session X", "don't read code aloud"). These are corrections, captured as they
    happen.
- **Index:** `duck.db` keeps an SQLite **FTS5** index over all entries, using the trigram
  tokenizer, which works for Russian and English without stemmers. It is rebuilt
  incrementally by the existing file watcher.
- **Recall, in two ways:**
  - *Automatic:* each user message runs a quick FTS query (no model call). The top few
    entries above a relevance threshold are attached as a small "possibly relevant
    memories" system note, so the main thread sees them without searching.
  - *On purpose:* a `recall(query)` tool for deliberate lookups ("what did we decide about
    sync?").
- **Writing:**
  - During conversation, Duck calls `remember(topic, fact, why)` for things that matter:
    decisions, preferences, facts about projects and people, commitments. Each one shows a
    chip ("remembered: …") you can undo.
  - A **daily consolidation** pass (Haiku, on the first idle hour) reads the day's threads
    and task results. It proposes new entries, **merges duplicates, flags contradictions**
    ("you said Postgres in March, SQLite today — which holds?"), writes the journal
    paragraph, and retires entries that have gone stale. It commits all of this to the Duck
    repo as one commit per day.
- **What it never stores:** secrets, passwords, tokens or keys (a pattern filter plus a
  prompt rule), and anything you mark "don't remember". "Forget X" deletes from the files
  and the index, and the git history can be squashed on request.
- **If keyword search proves too weak** (L2 measures it), add a small local multilingual
  embedding model (e.g. `multilingual-e5-small`, ~120 MB ONNX, CPU, lazily loaded) for
  semantic recall. Not before.
- Cost: consolidation runs a few cents a day on Haiku; automatic recall is free (SQLite).

**2. Growing skills and tools on its own initiative.**
- Duck notices repetition. When the same multi-step request has come up about three times,
  it offers to turn it into a skill (S2's `draft_skill`).
- When a capability is missing ("I can't read your calendar"), it says so and suggests the
  path: an MCP server you could add, or a self-development task (below).
- Skills live in `C:\Users\mrsha\repos\Duck\skills\`, in the same git repo as memory, so they
  are versioned too.

**3. Self-development through Opus sessions** (decided 2026-10-18: on request).
- **What "improving Duck" can mean, cheapest first:**
  1. A **skill or mode** file. No code; Duck writes it itself (S2).
  2. **Prompts and tier tables**: Duck's system prompts, routing examples and tier table
     live as files in `C:\Users\mrsha\repos\Duck\config\`, loaded and hashed at thread
     start, so the cache stays stable within a thread. Duck can propose a diff to them; you
     approve; it takes effect on the next thread, with no rebuild.
  3. **Code**: a change to Duck itself, which lives in the Workbench repo.
- **Code changes run as a serious-tier worker** (Opus, `medium`, or `high` if you say so)
  in a **worktree of the Workbench repo**, on a branch `duck/<slug>`. The brief includes:
  - the request in your words, plus the relevant `lessons.md` entries;
  - this plan and **`documentation/duck-architecture.md`**: a living architecture doc
    that every Duck step keeps current, so a fresh Opus session can find its way around;
  - the guardrails section, verbatim;
  - "run `npm run lint`, `npm test` and `cargo test`; don't merge; write `result.md`
    with what changed and why".
- **Review:** Duck reports the result and opens the branch in Workbench's Diff/Review panel.
  You read it, and can ask for changes as follow-ups to the same session. **Merging is
  always yours:** merging or pushing Duck's own code is on the trust floor.
- **Activation:** Duck doesn't hot-patch itself. After a merge, it offers to build and
  restart (dev build first if you like). Threads, memory and tasks survive the restart.
- **Extra care for safety-critical code.** Changes that touch the trust engine, the floor,
  the API-key proxy or budget enforcement are flagged in the brief and on the result card
  ("touches the safety layer"), and need a second explicit confirm before merge.
- **Proposals, not surprises.** Duck can *suggest* improvements from its `lessons.md` and
  from tool errors it keeps hitting ("I misrouted 4 requests this week; want me to start an
  Opus session to fix the routing examples?"). It only starts a self-development task when
  you say yes.

**4. Two repos, and keeping Duck's data safe.**
- **Duck's code** lives in the Workbench repo and is committed and pushed like any of your
  work (L3 changes arrive as branches you merge).
- **Duck's data** (memory, skills, config, task folders) lives in its own git repo at
  `C:\Users\mrsha\repos\Duck`.
- **Your project notes are not Duck's data** (decided 2026-10-19). They stay in Workbench's
  notes folder and sync between machines through their own private repo (improvement plan
  N3), so they sync with Duck off, and Duck's automatic tidying can never reorganize them.
  Duck reads, searches and edits them through tools (W1, W2, L1).
- **Commits happen as things change:** every memory write, the daily consolidation, every
  approved config or skill change. Nothing piles up uncommitted for long.
- **All of Duck's git work runs in the background, in parallel with your conversation**
  (decided 2026-10-18). Nothing git-related ever blocks a reply. There are two lanes:
  - **Mechanical lane** (instant, free): commit-after-write and push. It runs on
    Workbench's shared background git queue (`src-tauri/src/gitqueue/`, also used by notes
    sync; `git` CLI through the existing `git_run` helpers, one repo lock, retries with
    backoff), so the conversation never waits.
  - **Judgment lane** (background Sonnet `medium` worker sessions): anything that needs
    thought. That covers the weekly housekeeping, a push rejected because the remote moved,
    a merge conflict, repo repair ("index.lock left behind", a detached HEAD), and
    restructuring memory files. The mechanical lane hands these over automatically.
  - A full Claude Code session for each one-line commit would cost 10–30 s, a few hundred MB
    of RAM and subscription usage for no gain. That's why the lanes are split; a pref can
    route everything to sessions if you ever want to.
- **Backup:** a **private GitHub repo** as the remote (created with `gh repo create --private`
  on setup, after you confirm). Duck pushes after each daily consolidation, and at most
  hourly otherwise.
  - This is a deliberate exception to the trust floor's "no pushes" rule: *only* this repo,
    *only* its configured private remote, *never* force.
  - Memory is personal, so it stays private; the repo's README says so.
  - Without a remote it works locally, and Duck reminds you once a week that it isn't backed
    up.
- **Housekeeping routine** (step L4): a scheduled **Sonnet `medium` worker session** in the
  Duck workspace, weekly by default. It:
  - Checks repo hygiene: no uncommitted leftovers, the push is up to date, `git gc`.
  - Applies the task-folder retention policy (keep results, compress old transcripts into
    `tasks/INDEX.md`).
  - Cleans up memory: restructures topic files, merges near-duplicates across files,
    tightens wording, checks every entry still has a source.
  - Lints skills: valid frontmatter, unused ones flagged.
  - Writes `result.md` and commits on a branch `housekeeping/<date>`. Duck fast-forwards
    `main` if the diff is only tidying; larger restructures wait for your OK.
- **Docs cleanup for Duck's code docs** (`duck-architecture.md`, this plan's As-built notes)
  happens monthly, through the L3 path (an Opus or Sonnet branch in the Workbench repo, which
  you merge), because it touches the code repo.

### Proactive updates: Duck speaks up when there's news

Background work takes time, so Duck doesn't wait to be asked: when a worker finishes, a
session needs you, or an autopilot run stops, **Duck tells you**, on the right surface and
at the right moment.

**Urgency levels:**

| Level | Examples | What Duck does |
|---|---|---|
| **info** | a housekeeping run finished, memory consolidated | badge on the Duck button only; included in "what's new?" |
| **report** | a research task you asked for is done, an autopilot step finished | posted to the thread, plus a **short spoken headline** if you're around, otherwise a push |
| **needs you** | a decision only you can make, a trust card, an autopilot stopped on a problem | spoken (if you're around) **and** a push. It repeats once after 10 minutes if unanswered. |

**"Are you around?", and where:**
- **Desktop:** recent keyboard or mouse activity on the PC (`GetLastInputInfo`, within the
  last 2 minutes) and the workstation unlocked.
- **Phone:** the PWA or Android app is in the foreground, or the Android app's conversation
  mode is on.
- **Otherwise:** push to the phone. The Android app (R4) can show a notification with a
  "Listen" action that plays the spoken summary.

**The Speak toggle comes first** (decided 2026-10-18). A master **Speak** switch decides
whether Duck uses its voice at all: spoken replies, announcements and the reply window
(the reply window was removed in V8: an announcement doesn't turn the mic on).
- It's one click on a speaker icon next to the Duck button, also in the drawer header, the
  tray menu, the phone tab, a hotkey and by voice ("Duck, stop talking" / «Дак, молчи»).
- **Speak off** means text only: announcements arrive as a badge, drawer messages and
  pushes. Voice *input* (push-to-talk, conversation mode) is separate and unaffected.
- Starting conversation mode can turn Speak on for its duration (pref).

**Etiquette: everything configurable** (decided 2026-10-18), under Duck settings →
Announcements:

| Setting | Default |
|---|---|
| Speak (master) | off until you turn it on the first time |
| Speak for each level: info / report / needs you | never / when around / when around |
| Wait for a conversation gap before speaking | on |
| **Do not disturb**: a manual toggle with "for 1 h", "until I turn it off" or "until morning"; also by voice ("Duck, quiet" / «Дак, тихо») | off |
| Follow Windows Focus / Do Not Disturb | on |
| Quiet hours | **off** (optional; manual DND is the main control) |
| Stay quiet over full-screen apps, except *needs you* | on |
| Batch window for updates arriving together | 20 s |
| Repeat unanswered *needs you* | after 10 min, once |
| Reply window after speaking | on, 8 s (removed in V8) |
| "Around" means input within | 2 min |
| Push to the phone when not around | on |

- During DND, nothing is spoken. Updates still collect in the drawer, and *needs you* still
  goes to the phone as a silent push (a pref).
- When DND ends, Duck gives one short catch-up.
- It never talks over you or itself.
- Several updates arriving together are **batched** into one announcement ("Two things: the
  auth research is done, and the backend session needs you").
- **After speaking, it listens briefly:** for ~8 s it accepts a short reply without the
  hotkey ("yes, read it", «потом», "start the next step"). Then the mic closes. It's
  conversation mode in miniature, using the same VAD, turn detection and echo
  cancellation (V4).

### Plan autopilot: following a plan step by step

Your usual loop is this: write a thorough plan, then repeatedly let the agent do a step,
`/compact`, and queue "continue the implementation". Duck can **run that loop for a session
and only come back to you when something needs you.**

**How it runs** (step P1). You say "run the assistant plan on the workbench session on
autopilot", or use the instance card's menu → *Autopilot*. Duck then repeats:
1. **The session finishes a turn** (status `done`, from the hooks).
2. **Duck reviews the turn** with Sonnet at `low` effort, about $0.01–0.02 per step. It reads
   the last response, the transcript of the turn and the plan file, and gives a structured
   verdict:
   - **`continue`**: the step is complete; the plan's tracker was ticked or an As built note
     was added, if the plan uses them; tests were reported passing; no open question.
   - **`needs_you`**: a question or decision only you can make, failing tests the agent gave
     up on, the agent asking for direction, a step that deviated from the plan, or
     "Done when" not met.
   - **`plan_done`**: the last step has landed.
3. **On `continue`:**
   - **Compaction is decided per step**, the way you judge it (decided 2026-10-18):
     - Compaction happens only **after a finished step**, never during a job. Claude Code's
       own automatic compaction, when the context is truly full, is the only mid-job one.
     - By default it compacts after every finished step. The review returns `compact:
       yes|no` with a reason, and says *no* when the next step directly continues this
       one's context (a fix-up of the same step, or "now wire up what you just built").
     - It sends `/compact`, optionally with a focus line ("keep the plan path and the step
       just finished"), and waits for compaction to end (`onCompactionEnd`, already in
       `status.ts`).
   - **Then the continue prompt:**
     - By default one of your phrasings: "continue the implementation" or "proceed to the
       next step".
     - When the situation calls for it, the review **writes a situational prompt** instead,
       for example "proceed to the next step (T2); note the flaky test in `queue.test.ts`
       from the last step", or "finish the As built note for W3, then proceed".
     - It is sent through the existing queue, and shown in the step log.
     - A pref picks "always your fixed phrasing" or "situational allowed" (default).
4. **On `needs_you` or `plan_done`:** autopilot pauses, and Duck tells you (proactive update,
   *needs you* or *report*) with a summary of what happened and the exact question. You
   answer by voice or text. Duck relays it into the session, and autopilot resumes if you
   say so.

**While the agent works:**
- Its permission prompts go through the trust policy (T2): the project must be in *live*
  mode for autopilot to keep moving.
- Its questions go through Duck as in D2: answered when the plan or your earlier answers
  settle them, otherwise a stop.

**Guard rails for unattended runs** (step P2):
- **Stops on its own** after N steps (default 5; or "until the plan is done") or at a time
  window's end ("overnight only").
- It also stops when the same step fails twice, when a step takes far longer than the
  previous ones (a stall), or when the session ends or crashes.
- **Subscription limits:** near the 5-hour or weekly threshold it **pauses and resumes by
  itself** after `resetsAt`, with no API fallback here, since this *is* your subscription
  work.
- **A checklist per plan** of what "step done" must include: tests ran, tracker ticked, As
  built written, commit made. The review uses it.
- **Visible state:** the instance card shows "Autopilot · step 7 of 18 · next: T2",
  with Pause, Stop and "step log": each step's verdict and a one-line summary. The same is on
  the phone.
- **Morning summary** after an overnight run: steps done, where it stopped and why, and what
  needs you first.

This is the D-track idea applied to *your* sessions, not just Duck's workers. Duck supplies
the judgment between steps; the sessions do the work on your subscription.

### Remote

- The phone talks to the same engine. The remote server gets `GET /api/assistant` (WS) for
  streaming and `POST /api/assistant/audio`. Both are authenticated like every other route,
  and the audio route raises the body limit.
- Rust forwards input to the webview as an event (the `remote-action` pattern). The engine
  streams deltas, tool chips and confirmation cards back through a command that broadcasts
  to the connected sockets (the snapshot pattern).
- The trust policy's cards, Decisions view and kill switch are on the phone too. A push
  notification arrives when a card is waiting and no surface is open.

### Reaching Duck from your Android phone, conveniently

The goal is to reach Duck in one gesture, without opening the Funnel site in a browser and
tapping around. Two stages.

**Stage 1: the PWA as a real app** (step R3; cheap; uses what exists):
- **Installed PWA.** On Android, Chrome installs it as a WebAPK: its own launcher icon, its
  own window, no browser UI. Duck becomes the default start view (pref), or gets its own
  icon (next bullet).
- **App shortcuts** (manifest `shortcuts`). Long-press the icon for "Talk to Duck", "New
  task" and "What needs me?". Each shortcut can be **dragged to the home screen as its own
  icon**, so one tap opens straight into conversation mode. (A browser still needs one tap
  inside the page to start the mic.)
- **Share to Duck** (manifest `share_target`). Share a link, text or screenshot from any app →
  Duck: "read this", "summarize", "make a task of it".
- **Push** (already works over Funnel) deep-links into the reply or card that needs you.
- **Limits:** the mic only works in the foreground with the screen on; no lock-screen or
  hardware-button access.

**Stage 2: a small Android companion app** (step R4), for the things a browser can't do:
- **Duck as your phone's assistant.** It registers as the Android **digital assistant**
  (`VoiceInteractionService`, the assistant role). The system assistant gesture (long-press
  power, or a corner swipe) then opens Duck **already listening**, even from the lock screen.
- **Quick Settings tile** "Duck": tap to start conversation mode from anywhere.
- **Home-screen widget:** a talk button, plus a one-line status ("2 sessions need you · task
  done").
- **Background conversation.** A foreground service keeps the mic and playback running with
  the screen off: a real hands-free walk-and-talk rubber duck.
- **Connection: public (Funnel) by default, Tailscale when it happens to be on** (decided
  2026-10-18). Why not require Tailscale:
  - **Safety is about the same either way.** The Funnel endpoint is *already* public, since
    Web Push needs it, so the app adds no new exposure. The real protection is the auth layer
    (pairing code, desktop approval, revocable device tokens), plus a new **device-bound
    key** for the native app (below).
  - **Experience is slightly better on Tailscale, not decisively.** A direct WireGuard path
    skips the Funnel ingress relay, which shaves some tens of milliseconds and avoids the
    relay's bandwidth limits; small next to STT + model + TTS time. Funnel's own
    latency and limits aren't documented in detail, so R4 measures both.
  - **Cost of always-on Tailscale:** Android allows one VPN at a time, and the tunnel uses a
    little battery. Not worth it for a small latency gain.
  - So the app connects to the Funnel URL. When Android reports a VPN up and the desktop's
    tailnet address answers within ~300 ms, it switches to that, and back again when
    Tailscale drops, without losing the conversation.
- **Device-bound key (makes public access safer).** At pairing the app creates a
  non-exportable key pair in the **Android Keystore** (StrongBox where available) and
  registers the public key with the desktop. Every connection then answers a signed
  challenge, so a copied bearer token alone is useless. The PWA can get the same with a
  non-extractable WebCrypto key in IndexedDB (R3).
- **Built with Tauri 2 mobile** (the same stack as the desktop app). The UI reuses the PWA's
  TypeScript; a Kotlin plugin provides the assistant service, tile, widget, foreground
  service and Keystore token storage. Pairing works like the PWA's (code → approved device
  token).
- **Notifications** stay with the installed PWA's Web Push at first. Native push would need
  Firebase; a WebSocket kept open by the foreground service covers conversation time.
- **It only makes sense if stage 1 proves Duck is something you reach for from the phone
  often.** That's the "if it proves good" gate you described.
- **Phone actions** (timers, alarms, messages, media) make the app a device Duck acts on,
  not only a way to talk to it. See *Everyday and home*; they're step H5.

### Everyday and home (track H, added 2026-10-20)

Duck as the phone's default assistant and a general helper, not only Workbench's. Three
decisions shape it.

**1. Tools run where they act.** Today every tool runs in the main webview. A timer has to
be set on the phone and a game launched on the PC, so each tool gets a **host**:
`workbench` (needs the app), `pc` (needs the desktop OS), `phone`, or `any` (runs
wherever the engine is).
- A host connects over the Duck Protocol and announces the tools it offers (`hello
  {host, tools}`). The engine sends `device.call {id, tool, input}`, and the host answers
  `device.result {id, ok, output}`.
- **The tool list sent to the model never changes with what's connected**, so the cache
  stays. Host tools sit behind tool search (`defer_loading`), like the browser tools. A
  call to a host that isn't connected fails at once with "the phone isn't connected";
  with H6, a sleeping PC is woken first (below).
- Host calls go through the gate like any other call. The trust facts come from the
  engine's side, not from what the host says.

**2. Duck's core moves to an always-on home server** (H6). The PC can then be off:
- The engine, `duck.db`, the API key, the proxy and the budget run on the server. Its
  own tools (reminders, weather, music search) are `any`.
- Workbench becomes a host. When it's running it connects and offers the Workbench
  tools through a remote `WorkbenchPort`, which the boundary from A2 was built for.
- The server can wake the PC (Wake-on-LAN) when a `pc` or `workbench` call needs it,
  then wait for Workbench to connect, up to a limit.
- The surfaces (drawer, PWA, Android app) connect to the server. Until H6 the desktop
  is the server, and everything in H1–H5 works with the PC on.

**3. The phone has a fallback brain** (H7, decided 2026-10-20). When the server can't be
reached, the Android app calls the API itself:
- It uses its own key: a separate Console workspace with a monthly spend limit, stored in
  the Android Keystore.
- It gets only the phone tools and reminders. Reminders made offline sync to the server
  later.
- A fast path for simple commands runs before any model, also offline: "timer 10
  minutes", "alarm at 7", "flashlight", "pause". It uses a small parser over the phone's
  on-device speech recognition.

**What Android allows** (the app is sideloaded, so permissions Play restricts are fine):

| Capability | How |
|---|---|
| Timers, alarms | `AlarmClock.ACTION_SET_TIMER` / `ACTION_SET_ALARM` with `EXTRA_SKIP_UI`; the clock app keeps them |
| Reminders | Android has no reminders API (Google keeps its own private). Duck owns reminders (H4): stored by Duck, delivered by Web Push and, with the app, an exact `AlarmManager` alarm on the phone so they fire offline |
| Calendar | `CalendarContract` on the phone, or the Google Calendar API from the engine |
| "What's on my screen?" | The assist session gets the current screen's text and a screenshot, when allowed in the system's assistant settings |
| Notifications, replies | `NotificationListenerService`: read what's new; reply through a notification's own reply action (works for WhatsApp, Telegram, SMS) |
| Media | `MediaSessionManager` (through the notification listener): play, pause, skip, now playing, in any app |
| Calls, SMS | `ACTION_CALL`, `SmsManager`; always ask (a floor entry) |
| Navigation, flashlight, DND, volume | `geo:` / navigation intents, `CameraManager.setTorchMode`, notification policy access, `AudioManager` |
| Not possible | Wi-Fi / Bluetooth toggles (settings panels only since Android 10); the low-power always-on hotword (system apps only); Google's private integrations |

**Music: YouTube Music now, Spotify maybe later** (decided 2026-10-20). YouTube Music
comes with the YouTube subscription but has no playback API:
- **Search** uses the YouTube Data API (a key in the keychain; a search costs 100 of the
  10,000 free daily units).
- **Playing** opens `music.youtube.com/watch?v=<id>`. On the phone, the YouTube Music app
  plays it; on the PC, the browser does. After that, the media tools (Android
  `MediaSessionManager`, Windows SMTC) handle pause, skip and "what's playing".
- **What's missing:** your library and playlists, the queue, and moving playback from one
  device to another.
- **Spotify** (Premium needed for playback) would add those through an official API
  (Web API: search, library, queue, play on any Spotify Connect device). So music goes
  behind a `MusicProvider` interface, and Spotify is a second provider if you switch.
  YouTube videos use the same search and "open on phone / PC".

**Steam** (`pc` host) needs nothing from Valve to start:
- The library comes from `libraryfolders.vdf` and the `appmanifest_*.acf` files.
- `steam://rungameid/<id>` launches a game; `steam://install/<id>` installs one ("start
  downloading X so it's ready when I'm home").
- An optional Steam Web API key adds playtime, recently played games, achievements and
  friends online. That's enough for "what should I play tonight?".

**Also fits:** the shopping list as a note (`append_note` exists); a morning briefing
(weather from Open-Meteo, the calendar, what finished overnight) as an L4 routine; trivia
and voiced text adventures as user-defined modes (S2).

### Browser and web

- **Looking things up:** Anthropic's server-side `web_search` ($10 per 1,000 searches plus
  tokens) and `web_fetch` (tokens only), on the Sonnet main thread. Nothing runs locally,
  and answers come with citations.
- **Doing things in your browser:** the **Firefox MCP bridge you already use**
  (`mcp-bridge-for-firefox`, registered in Claude Code as `firefox`, run with `uvx` over
  stdio, pinned to a commit).
  - It drives your everyday Firefox with its sign-ins and open tabs, not an automation
    browser, through an add-on that connects to a local server.
  - **Several clients at once are supported:** each MCP server process takes the next free
    port from 8765 and the add-on connects to all of them. So the Assistant runs its own
    instance next to any Claude Code session using the browser, without conflict.
  - **Profiles:**
    - It works in a separate **agent** Firefox profile by default, as upstream recommends.
      Log into the sites it needs there once, and the sign-ins persist.
    - Your **personal** profile (your tabs and logins) is used when a task needs it. The
      switch is an explicit, reasoned trust request ("ask" by default; rules can allow it per
      site).
    - On a login wall it asks you to log in, or to allow the personal profile. It never
      types credentials.
  - The Assistant reads the server definition **from your Claude Code MCP config** (the app
    already lists it through `mcp_list`) instead of keeping a second copy. Upgrading the
    pinned commit in one place updates both.
  - It is reached through a small **MCP host in Rust** (`rmcp`, the official Rust SDK). The
    host spawns the server **only when a browser tool is first used** and kills it after 10
    minutes idle.
  - Browser tools sit behind tool search (`defer_loading`), so their schemas load only when a
    browser task comes up and the fixed prefix stays small.
    The generic host can attach other MCP servers you've registered later, opt-in per server.

### Pictures and files (track G, added 2026-10-21)

Duck shows you things, not only tells you, and you can show Duck things. Claude can't
output pixels, but it writes code that draws: Mermaid, SVG, Vega-Lite, small HTML pages.
That covers diagrams, schemas, wireframes and sketches. Concept art and photoreal images
come from an image model (Gemini, through your Google subscription).

**1. Duck asks, a worker draws.** Drawing is iterative and token-heavy (write, render, look,
fix), so it never runs on Duck's API thread.
- Duck writes a short brief and calls `draw(...)`, which is a D1 task of kind `drawing`.
  It runs as a headless worker (D4) on your subscription. Duck's own cost is the brief
  and the result's headline. Duck doesn't load the picture itself unless you ask it a
  question about it.
- **One drawing worker per thread, kept warm** while its canvas is open: "make the cache
  box bigger" is a follow-up in the same session (D1's `task_followup`), which already
  knows the drawing. Idle stop (D1's tidying) ends it as for any worker.
- **Over the subscription thresholds, drawing waits** instead of falling back to an API
  worker as D2 does for other tasks, unless you say "draw it now on the API" (open
  question 31).

**2. Drawings are sources, with versions.** Each drawing is `{kind, source, version}`,
and the rendered PNG is a cache.
- Kinds: `mermaid` (flowchart, sequence, state, ER, gantt, timeline), `svg` (schemas,
  wireframes, illustrations; a hand-drawn look through rough.js-style strokes), `vega`
  (charts), `html` (small interactive widgets), `image` (G6, and your sketches).
- Files live in the worker's task folder (`drawings/<id>/v<n>.<ext>` + `v<n>.png`), and
  `duck.db` gains `assistant_drawings` (id, thread, task, kind, version, paths, title).
- Editing makes a new version; the canvas can step back through them.

**3. Model-written markup is untrusted and is never rendered in the app's DOM.**
- SVG is shown as `<img src="blob:…">`, which runs no script.
- Mermaid and Vega render inside a sandboxed `iframe` (`sandbox="allow-scripts"`, no
  same-origin, a CSP with no network), and the SVG they produce is shown as above.
- `html` widgets get the same sandbox and stay inside it.
- The renderers (Mermaid, Vega) are lazy-loaded the first time they're needed (idle
  cost ≈ 0).

**4. The worker sees what it drew** (G4). A render service in the app turns any kind into
a PNG; the worker gets it as an image and fixes overlaps, clipped labels, arrows into
nothing and unreadable text, at most twice, by a rubric in the workspace `CLAUDE.md`.

**5. Attachments are stored once and referenced.** A file you paste or drop is copied
into Duck's data folder (`attachments/`, content-addressed), and the message keeps a
reference. At send time the engine expands it into API blocks: an image block (downscaled),
a PDF `document` block, a text block for small text files (wrapped as untrusted data),
or only its name, size and path for anything else. The expansion is recorded with the
message, so the history stays byte-identical (caching, append-only).
- **Who looks at a file** follows the same thrift as drawing: Duck looks at a small image
  or a short file itself. Several files, big files, or "do things with them" go to a
  worker, which gets copies in its task folder's `inputs/` and writes `outputs/`. The
  outputs come back as attachments in the thread, which you can drag out to Explorer.

**6. Voice and drops make one turn** (G2). Files dropped while you're talking, or just
before or after, belong to what you're saying. "Have a look at these two files…" with two
drops is one turn with two attachments, whichever comes first.

**7. Sketching goes both ways** (G5). A sketch pad on the PC and the phone. What you draw
is sent to Duck as an image; what Duck draws can be the pad's background for you to mark
up ("change this", with a circle around it).

### Storage

- **SQLite: Duck's own `duck.db`** (`duck.dev.db` for the debug build; its own append-only
  migrations; see §Separable, not separate). Workbench's `workbench.db` only gains
  `instances.owner`.
  - `assistant_threads` (id, title, created, mode).
  - `assistant_tasks` (worker tasks: instance id, folder, tier, backend, state).
  - `assistant_messages` (thread id, seq, role, content blocks as JSON, source = desktop /
    phone / voice). Append-only, matching the API's preserved-thinking rule.
  - `assistant_usage` (per API call).
  - `assistant_pending` (open confirmation cards, so a reload doesn't lose them).
  - `assistant_decisions` (the trust audit log) and `assistant_rules` (trust rules,
    floor overrides, per-project live / shadow mode).
- **Context hygiene:** keep one rolling thread with a "new thread" button. Old tool results
  are cleared with context editing (`clear_tool_uses`). Very long threads use server-side
  compaction. A small **memory** file (preferences, project nicknames such as "the game" =
  project X) is injected as a mid-conversation system message, not by editing `system`.
- **Prefs:** hotkeys, voice settings, budget limits, default Opus model, auto-summary on/off.
  The key lives in the keychain, not here.

---

## Current state (audit, 2026-10-18)

| Where | Finding |
|---|---|
| `src-tauri/Cargo.toml` | No Anthropic client, no keychain, no audio. Outbound HTTP is Web Push only (`ureq`); the comment says nothing else makes outbound requests. `reqwest` is in `Cargo.lock` through Tauri. |
| `src/state/status.ts:44`, `:245` | `StatusPhase` idle/working/needs_you/done/ended plus `compacting`/`subagents`; `onStatusTransition(cb)` is the hook for "tell me when X finishes". |
| `src/state/pendingChoice.ts:337` | `getPendingChoice` gives permission/question/plan options (labels read off the screen, the one approved exception). |
| `src/state/remoteActions.ts:29-85` | prompt / approve / deny / interrupt / start / stop / create / choose; `answerChoice`. **The keystroke module the Assistant must reuse.** |
| `src/panels/promptDelivery.ts:16`, `src/state/queue.ts` | `sendOrQueue()`: send now if at rest, else queue until `done`. One queued prompt per instance. |
| `src/state/remoteCreate.ts` | Idempotent create-session-with-first-prompt, waiting for `promptBoxReady`. |
| `src/panels/Diff/reviewRun.ts` | The full "spawn an agent, prompt it, wait, read the answer" flow, already in TS. |
| `src-tauri/src/pty/mod.rs:995-1026` | `claude_command` passes only `--session-id`/`--resume`. **No model selection**; `Instance` has no model field (`registry/mod.rs:64-200`). |
| `src/transcript/feed.ts:185` | `readLastResponse`. There is no "last N messages as plain text" helper; it needs `readTranscriptBack` + `createTranscript().prepend()` + serialize. |
| `src-tauri/src/remote/server.rs:80-107` | Routes; `authed()` :265, `ws_authed()` :285. No `DefaultBodyLimit`, so axum's 2 MB default applies. |
| `src-tauri/src/hooks/server.rs`, `hooks/mod.rs:75` | Loopback axum server with a persisted port. The natural home for the `/anthropic` proxy. |
| `src/keyboard/keymap.ts:36-98`, `bus.ts` | `CommandId` union + `registerCommand`; the palette lists commands automatically. |
| `src/util/speech.ts` | TTS via `speechSynthesis`; notes WebView2 has **no** speech recognition. |
| `tauri.conf.json` | CSP is `null`. Webview fetch to loopback is not blocked. |
| `workbench-improvement-plan.md` Track M | "Run summary on done, as a Claude Code mod". **Check its As-built before W3** so there aren't two summary mechanisms. |

---

## Guardrails (settled — don't violate)

- **Your sessions are driven only through the PTY.** Every session you start or can type
  into is a terminal, and everything Duck does to one goes through `remoteActions.ts` /
  `promptDelivery.ts`, the same keystrokes the phone sends. Duck runs Claude Code headless
  (`claude -p` with stream-json) in exactly two places, both on your subscription:
  - **its own workers** (D4), which have no terminal until you "take over", and then
    become ordinary PTY sessions;
  - **the subscription brain** (M3), Duck's fallback main thread.

  Nothing else: no Agent SDK, no headless runs of your sessions, no other `claude -p` use.
  (Revised 2026-10-20 when D4 was planned; until then it said Duck never runs Claude Code
  headless, which M3 already contradicted.)
- **Duck's main thread never blocks on long work.**
  - Every tool has a time budget (default 10 s). Anything that can take longer is started
    as a background task or job, and returns at once with a task card. Waiting is done by
    subscription (`onStatusTransition`, task completion events), never inside a turn.
  - New input while Duck is replying interrupts or queues (your choice per surface); it is
    never dropped.
- **Duck touches Workbench only through `WorkbenchPort`**, and surfaces talk to Duck only
  through the Duck Protocol. The ESLint rule is part of `npm run lint`. Duck's data lives in
  `duck.db`, its prefs file and its keychain namespace.
- **Duck never changes itself unreviewed.** Config changes need an approved diff; code changes come from an Opus worker on a branch, and **merging Duck's own code is always yours** (trust floor), with a second confirm when the safety layer is touched. It never hot-patches itself while running. Every Duck step keeps `documentation/duck-architecture.md` current.
- **Memory never stores secrets** (a filter before every write), and lives in a local git repo with no remote unless you add one.
- **Worker sessions are ordinary sessions.**
  - They are visible in the instance manager, with the same session id, transcript and
    hooks as any session, so status, summaries and the trust log work the same.
  - A PTY worker is created, prompted and answered through the same `create_session` /
    `sendOrQueue` / `answerChoice` paths as everything else. A headless worker (D4) is
    prompted and answered over stream-json instead, and permission requests still go
    through the trust policy.
  - They differ only in ownership: notifications go to Duck first.
  - Results are exchanged through files in the task folder, never by scraping the terminal.
- **Status from hooks, content from the transcript.** The Assistant answers "is X done?" from
  `status.ts` and "what did X do?" from the transcript, never by reading the screen, apart
  from the existing pending-choice exception.
- **The API key never enters JavaScript, prefs, SQLite, logs or a child process environment.**
- **Consequential actions go through the trust policy, in code, never on the model's say-so.**
  The kill switch and the floor always win; the judge can only allow or ask, never deny;
  every automatic decision is logged. A new project starts in shadow mode.
- **Tool results from transcripts, tool inputs and the web are untrusted data.** They are
  wrapped and labelled, and markdown is rendered through `marked` + `DOMPurify`.
  Model-written drawings (SVG, Mermaid, HTML; track G) are never put in the app's DOM:
  SVG is shown as an image, and everything that runs script stays in a sandboxed iframe
  with no network access.
- **Idle cost ≈ 0.** No model loaded, no mic open, no browser or MCP process, nothing polling
  while the Assistant isn't in use. Anything heavy is lazy and unloads itself.
- **Append-only conversation history**, a stable tool list and a stable system prompt
  (prompt caching and preserved thinking both depend on it).
- **Remote: same auth as everything else.** New routes use `authed()`/`ws_authed()`; nothing
  new is reachable without a paired, approved device.
- **Dev and release stay isolated:** separate keychain entry names, DB, ports and model cache
  folders.
- **Windows first:** `CREATE_NO_WINDOW` for spawned MCP servers, backslash paths, no shell
  interpolation.

---

## Steps

### Track X — Spike

Done (X0). Its steps, with their As built notes, are in [archive/assistant-plan-done.md](archive/assistant-plan-done.md#track-x--spike).

### Track A — Core

Done (A1, A2, A3, A4, A5, A6, A7). Its steps, with their As built notes, are in [archive/assistant-plan-done.md](archive/assistant-plan-done.md#track-a--core).

### Track W — Workbench tools

Done (W1, W2, W3, W4, W5, W6). Its steps, with their As built notes, are in [archive/assistant-plan-done.md](archive/assistant-plan-done.md#track-w--workbench-tools).

### Track M — Models

Done (M1, M2, M3, M4). Its steps, with their As built notes, are in [archive/assistant-plan-done.md](archive/assistant-plan-done.md#track-m--models).

### Track B — Web & browser

#### Step B1 — Web search and fetch

- **Goal:** The Assistant can do *quick* lookups itself, with citations. Real research goes
  to a worker session (D1).
- **Depends on:** M2.
- **Build:**
  - Add the server tools (type strings confirmed in X0) to the main Sonnet thread, with
    `max_uses` 5 (search) / 8 (fetch) per turn. Raise the message's effort to `medium` when
    they are used.
  - Render citations as links in the drawer.
  - Count searches in `assistant_usage`.
  - In the Haiku-degraded mode, offer the basic variants only if X0 found Haiku supports
    them.
- **Done when:** "what's new in the latest Tauri release?" returns a cited answer, and the
  search count and cost are recorded.
- **Out of scope:** local scraping.
- **As built (2026-10-22):**
  - **The tools** (`src/assistant/tools/web.ts`):
    - X0's basic versions, `web_search_20250305` (5 a reply) and `web_fetch_20250910`
      (8 a reply).
    - Search gets the user's timezone as an approximate location, for local answers.
    - A fetched page is cut to 12k tokens (`max_content_tokens`), since it stays in the
      thread.
  - **Where they go:**
    - The registry takes them as `server` tools, sent as they are after the tool search
      (the frozen prefix changes once).
    - The assistant has them, and so does the chat mode now: a quick fact is a
      conversation partner's job. Its prompt moves only real research to an assistant
      thread. The rubber duck doesn't get them.
    - A skill may name them in `tools:` (`TOOL_NAMES`).
  - **The engine:** nothing to run; the server does the search inside the reply. A
    `pause_turn` was already resent, and the reply is stored whole, so its
    `server_tool_use` and result blocks go back as they came. While one runs, the thread
    shows `tool`. They never reach the gate: they only read, and the API lets a fetch
    open only a URL already in the conversation.
  - **Effort:** "raise to medium when they are used" needed nothing: the assistant and
    the chat already start at medium (S1), and only the user's own toggle goes lower.
  - **Routing:** the system prompt's rules now give Duck a quick lookup (a fact, a
    release note, one topic's news, what one page says, such as a shared link from R3),
    a few searches at most, citing where the answer came from. Comparing sources, many
    pages and reports stay `run_task`. The examples gained "What's new in the latest
    Tauri release?" → yourself, `web_search`.
  - **Citations** (`view.ts`, so the drawer and the phone both get them):
    - A search or fetch shows as a tool chip with its query or URL. The result inside
      lists the pages (title — link), or the error.
    - A cited text block ends in superscript links (`[¹](url)`), and the reply ends
      with a "Sources" line.
    - Speech is unchanged: links are added for display only.
  - **Counted:** the proxy's meter already took `server_tool_use.web_search_requests`
    into `assistant_usage.searches` and priced them ($0.01 each, A1). A fetch costs its
    tokens only.
  - **Haiku past the soft limit** keeps both tools: X0 found Haiku 5.5 takes the basic
    versions.
  - **Not covered:**
    - A skill's `tools:` narrowing doesn't hold back the server tools: that would mean
      dropping them from the request's tool list, which breaks the cache.
    - The subscription brain (M3) doesn't get them: `mcpTools` passes only tools with a
      schema.
  - **Tests:**
    - The registry's lists: the assistant's and the chat's have the web, the duck's
      doesn't, and the limits are as above.
    - A paused search reply stored whole and sent back unchanged, with the `tool`
      state and no local run.
    - The drawer's chips for a search and a failed fetch, the tool search's own call
      hidden, and citations numbered once each, with brackets and parentheses made safe.
    - **Results:** vitest 751 (3 new). tsc is clean; eslint shows only the existing
      warning.
  - **Not tried in the app** (yours): the done-when question, "what's new in the latest
    Tauri release?", with its cited answer, and its search in the spend line.

#### Step B2 — MCP host + your Firefox (quick browser actions)

> **Revised by track D:** browser *chores* (multi-step, research-y) go to worker sessions,
> which already have your `firefox` MCP through Claude Code. This step is only for **quick,
> interactive** browser actions from Duck's own thread ("open my notifications", "what's in
> the current tab"), where a worker's start-up time would be annoying. Build it after D1,
> and only if that latency proves to matter in practice.

- **Goal:** The Assistant can do things in your real Firefox, through the bridge you already
  use, at no idle cost.
- **Depends on:** M2.
- **Build:**
  - `src-tauri/src/assistant/mcp_host.rs`, built on `rmcp` (client, `TokioChildProcess`):
    - Commands `mcp_host_tools(server)`, `mcp_host_call(server, tool, args)`.
    - The server definitions come from your **Claude Code MCP config**. Reuse
      `src-tauri/src/mcp/mod.rs` (`mcp_list`) to read the `firefox` entry's command and args
      (`uvx --from git+…mcp-bridge-for-firefox@<commit> mcp-bridge-for-firefox --stdio`).
      Each server is opt-in for the Assistant (a checkbox list in Assistant settings), so a
      new MCP server isn't exposed automatically.
    - Lazy spawn on first call (`CREATE_NO_WINDOW`, no shell) and kill after 10 minutes
      idle. The add-on reconnects by itself, so start order doesn't matter.
    - Tool lists are cached per server command line, so the main thread's tool list stays
      stable.
  - TS adapter: MCP tool schemas → API tools, namespaced `firefox__*`. Default tiers by tool:
    - Listing browsers, tabs, history and bookmarks, reading a page and screenshots are
      **read**.
    - Navigating, clicking and typing are **in-app**.
    - File upload, and anything on a page whose element refs look like submit / pay / login /
      password, are **consequential**. The trust floor covers login, payment and sending
      messages.
  - The tools are registered with `defer_loading: true` (tool search, M2). The system
    prompt says to call `browsers_select` with the agent profile when one exists.
  - **Two profiles:**
    - **Agent** is the default: the existing `claude-agent` profile, the only one with the
      add-on (X0). Firefox's new profile switcher doesn't list it, so Duck starts it on
      demand with `firefox.exe -P claude-agent --no-remote` when a browser task needs it and
      the bridge sees no add-on. The add-on connects ~5 s after the profile opens. Sites you
      log into there once stay logged in.
    - **Personal** is your everyday profile. Using it is the trust request
      `assistant:firefox(profile:personal)`, which asks by default; a rule can allow it per
      site or task.
    - A tool `use_personal_browser(reason)` makes the switch explicit, so the card says *why*
      ("needs your logged-in YouTrack").
    - Every browser chip shows which profile it acted in.
  - **When a site needs login**, the Assistant stops and asks, with three choices on the card:
    - "I'll log in in the agent profile" (opens the page there and waits);
    - "use my personal profile";
    - "skip".

    It never types a password itself: login stays on the trust floor.
  - Settings: the profile names / `browsers_list` ids for agent and personal; a site
    allowlist for the personal profile.
- **Key files:** `src-tauri/src/assistant/mcp_host.rs`, `src-tauri/src/mcp/mod.rs`,
  `src/assistant/tools/mcp.ts`, `Cargo.toml` (`rmcp`).
- **Done when:**
  - "open my GitHub notifications and list the unread ones" works in the agent profile
    (logged in once), *while* a Claude Code session also has the bridge connected.
  - A task that needs your personal tabs shows a card naming the profile and the reason, and
    runs there after Allow.
  - A login page produces the three-choice card, not typed credentials.
  - No `uvx` / Python process remains 10 minutes later.
- **Out of scope:** other browsers, and Anthropic's client-side `browser_toolset` (it would
  need a Firefox executor; revisit only if the bridge falls short).
- **As built (2026-10-22):** built ahead of its gate, on request, before D1's latency was
  shown to matter.
  - **The host** (`src-tauri/src/assistant/mcp_host.rs`, on `rmcp` 3.5 with
    `TokioChildProcess`):
    - Commands `mcp_host_tools(server, refresh)`, `mcp_host_call(server, tool, args)`,
      plus `mcp_host_servers`, `mcp_host_running`, `mcp_host_stop` and
      `firefox_start_profile`.
    - A server's definition comes from `mcp_list` over your home folder (user scope
      first). Only stdio servers: http ones are X1's. Its environment goes to the
      child and never back to the webview; the settings list shows a server's name and
      its command's name only, since the arguments can hold a token.
    - Lazy spawn on first call (`CREATE_NO_WINDOW`; no shell, except `cmd /c` for a
      `.cmd` shim such as `npx`). A reaper stops a server idle 10 minutes; stopping is
      `kill_tree` on its pid, so uvx's Python child goes too, and every server is
      stopped on exit. rmcp's own kill-on-drop only kills uvx, and its job-object
      wrapper would drop `CREATE_NO_WINDOW` (it needs `windows` 0.62's flag type).
    - **The tool list is kept in `duck.db`** (`mcp_tool_cache`), by a hash of the
      command line. At start Duck knows a server's tools without starting it, and a
      new commit of the bridge is a new key.
    - Live check (an ignored test, `live_firefox_bridge_starts_lists_and_dies`): your
      real bridge starts, lists 51 tools, answers `browsers_list`, and after the stop
      neither uvx nor its two children are running.
  - **The tools** (`src/assistant/tools/mcpHost.ts`, `hosted.ts`):
    - Each opted-in server's tools become `<server>__<tool>` (`firefox__tabs_list`),
      with the server's own JSON Schema. They're always deferred, added after Duck's
      own (`Registry.setExternal`): a deferred tool nothing has found yet doesn't
      touch the cached prefix, so turning a server on costs nothing.
    - They're rebuilt at start and after each settings change. "refresh" asks the
      server again (it starts).
    - **The tiers** are the plan's:
      - read: browsers, tabs, windows, history, bookmarks, a page's text, HTML,
        snapshot or screenshot;
      - in-app (reversible): navigating, tabs, clicking, typing, keys;
      - consequential: upload, running a script, changing bookmarks or history,
        pasting your own clipboard, and any tool not in the lists.
    - **By the element.** A click, a submitted field or an Enter on something that
      reads as submit, pay, log in or send is consequential. What it reads as comes
      from its text, its selector, or the tab's last snapshot line for its ref; the
      host keeps the latest snapshot per tab.
      - Logging in, paying and sending also trip a new floor entry,
        `browser-account` ("in your browser: logging in, paying, or sending a
        message").
      - Typing into a password, card or one-time-code field is refused before any
        card.
    - Results come back in `<mcp_result … profile="agent" untrusted>`, screenshots as
      images. Another server's tools are read when the server marks them
      `readOnlyHint`, consequential otherwise.
    - The system prompt has a line on quick Firefox actions: do them yourself, in the
      agent profile; the personal profile only with a reason; `browser_login` on a
      login page.
  - **The two profiles** (`src/assistant/browser.ts`):
    - **`browsers_select` isn't offered to the model** (changed from the Build, which
      had the prompt tell it to select the agent). Duck keeps each thread in its
      profile and selects it before every call, one call at a time, so a page can't
      talk Duck into your personal browser.
    - **Agent** is the default. If it isn't connected, Duck waits up to 8 s first
      (found live: a bridge Duck has just started sees no browser for a few seconds,
      and starting the profile again would make Firefox say it's already running).
      Then it runs `firefox.exe -P claude-agent --no-remote` and waits up to 25 s for
      the add-on.
    - **Which browser is which.** The agent is the browser named in the settings, else
      the one whose name has the profile's name, else the only connected one that isn't
      yours. Yours is the one you name.
    - **`use_personal_browser(reason, site?)`**:
      - Consequential, so it asks. Its trust request is `assistant:firefox` with the
        specifier `profile:personal` or `profile:personal@<site>`: allow the whole
        profile with `assistant:firefox(profile:personal*)`, one site with
        `assistant:firefox(profile:personal@<site>)`. That's a deviation from the
        Build's literal `profile:personal`, so that a rule can name a site.
      - A site on the settings' list (subdomains too) runs without asking.
      - `use_agent_browser` moves the thread back.
    - Every browser chip shows "agent profile" or "your profile".
  - **The login card**:
    - `browser_login(url, why)` always asks (`asks`, so no rule allows it).
    - The card has the Build's three choices: "I'll log in in the agent profile",
      "Use my personal profile", "Skip".
    - The agent choice opens the page in a new tab there and tells Duck to wait for
      you. Yours moves the thread to your profile.
    - For this, a confirmation card can now offer choices: `ToolDef.choices`
      and `denyLabel`, `ConfirmRequest.choices`, and `confirm`'s `choice`, which `run`
      reads as `prepared.choice`. A plain allow from an older surface takes the first
      choice. The drawer and the phone show a button per choice.
  - **Settings → skills:**
    - "From your Claude Code config": each stdio server with an on/off (`mcpHost`), its
      tool count, whether it's running, its last error, and "refresh".
    - "Firefox": the agent profile's name, the agent's and your profile's names as
      `browsers_list` shows them, and the sites your profile may be used for without
      asking.
  - **Tests:**
    - the browser list and which browser is which; selecting per thread, one call at a
      time; the grace before starting the profile, the start, and an add-on that
      never connects; the snapshot refs;
    - the tiers, the floor, the password refusal; the names; untrusted results and
      images;
    - the personal profile's card and site list; the login card's three ways;
    - the registry's runtime tools in a real request; a card's choice reaching `run`;
    - the hosted sync and its view, the settings, the chips' profile;
    - Rust: the cache key and table, and profile names.
    - **Results:** vitest 803 and cargo 326, plus the live test. tsc is clean; eslint
      and clippy show only the existing warnings.
  - **Not done yet** (the done-when needs you, in the app):
    - "open my GitHub notifications and list the unread ones" in the agent profile
      (logged in once there), while a Claude Code session also has its bridge;
    - your personal profile, which needs the add-on installed there and its name in
      the settings, then the card naming the profile and the reason;
    - a login page giving the three-choice card;
    - no uvx or Python process 10 minutes after the last call. The stop itself is
      checked live; the 10-minute reaper isn't.

### Track V — Voice

#### Step V1 — Push-to-talk with local STT on the GPU (desktop)

- **Goal:** Hold a key anywhere, speak English, Russian, Spanish or a mix, and the words go to the
  Assistant within a second of release.
- **Depends on:** A3, X0 (engine choice and measurements).
- **Build:**
  - `src-tauri/src/voice/`:
    - `capture.rs`: `cpal` default input → mono f32 → 16 kHz resample (`rubato`, or the one
      `transcribe-rs` ships). Ring buffer; start and stop on command.
    - `stt.rs`: a `Transcriber` trait, implemented by Parakeet v3 via `transcribe-rs` (the
      X0 winner; Whisper is dropped). Pin `ort = "=2.0.0-rc.12"` with `load-dynamic`; rc.14
      breaks `transcribe-rs`.
      - **Bring VRAM down** from X0's 3.6 GB (an fp16 export, or an ORT arena cap), and look
        at why the Rust path was 2.5–3× slower than Python's `onnx-asr` (likely the decoder
        loop).
      - Every clip is trimmed to the VAD's speech bounds (~200 ms of padding). **An empty
        result from the int8 CPU model is retried once in fp32:** X0 saw int8 return
        nothing on clips with ~1 s of leading silence.
      - The model is held in an `Arc<Mutex<Option<Model>>>`: load on the hotkey press, in
        parallel with recording; unload after the idle timeout.
      - Execution provider chosen from the "GPU for voice" pref and the power state: CUDA →
        DirectML → CPU int8 (3 threads, below-normal priority). The fallback chain is
        automatic, and the provider in use is shown in settings.
    - `models.rs`: download from Hugging Face into `<appdata>/models/` (`models.dev/` in the
      debug build), with progress events, a checksum, and resume.
    - Silero VAD trims leading and trailing silence (required, see above).
  - `tauri-plugin-global-shortcut`: hold-to-talk (default Ctrl+Alt+Space, rebindable).
    **The dedicated desk button** (2026-10-20) is the main way in: set it to send a key
    nothing else uses (F13–F24) and bind that as the push-to-talk key with no modifiers.
    Hold is push-to-talk, using the plugin's pressed and released states. A double tap
    toggles conversation mode (V4) if the button sends key up and down events.
    Release → transcribe → emit `voice-transcript {text, source: "desktop"}` → the engine
    submits it to the current thread, marked `voice`.
  - A small "listening…" / "transcribing…" HUD: the drawer opens if closed; with the window
    hidden, a tray icon state.
  - Settings: engine, "GPU for voice" (always / on AC power only / never), idle unload, mic
    device, and a "send without review" toggle (off = the text lands in the composer for a
    quick edit).
  - **A name fixer** for the Cyrillic spellings Parakeet gives English names in mixed speech
    (X0: «воркбенч», «колод код», «пул реквест»). Known names (project names, session titles,
    a short term list: Claude Code, pull request, commit, main, npm, worktree) are
    transliterated to Cyrillic once, then fuzzy-matched in the transcript and replaced
    with the original spelling. The raw text is kept beside it for the model.
- **Key files:** `src-tauri/src/voice/*`, `src-tauri/src/lib.rs`, `Cargo.toml` (`cpal`,
  `transcribe-rs`, `tauri-plugin-global-shortcut`), `src/panels/Assistant/*`.
- **Done when:**
  - A 5 s command is transcribed in < 1 s on the GPU (< 1.5 s on the CPU path) with the PC
    under load.
  - Mixed RU/EN commands come out with project names and the term list spelled in English
    (X0's mx01–mx04 recordings are the test set).
  - After the timeout, idle RSS and VRAM return to the pre-voice baseline and the dGPU can
    sleep.
  - No mic indicator shows in Windows while the key isn't held.
- **Out of scope:** wake word (V6, experimental); dictation into consoles.
- **As built, part 1: the engine (2026-10-20).** Microphone capture, the push-to-talk
  key, the HUD and the name fixer are part 2.
  - **Our own Parakeet runner** (`src-tauri/src/voice/parakeet.rs`), adapted from
    `transcribe-rs` 0.3.12 (MIT) on `ort` `=2.0.0-rc.12`, for two reasons:
    - **TDT durations.** The joint network's logits past the vocabulary are the duration
      head, and their argmax is the number of encoder frames to skip, as `onnx-asr`
      decodes it. `transcribe-rs` ignores them and steps one frame at a time. That was
      X0's "2.5–3× slower than Python". The decoder now takes 4–20 ms per command.
    - **Our sessions:** the provider, the GPU adapter and the CPU threads are ours to
      set. `transcribe-rs` always takes DirectML's default adapter, which is the iGPU
      here.
  - **ONNX Runtime 1.24.2 is downloaded, not linked** (`load-dynamic`):
    - `onnxruntime.dll` and `DirectML.dll` come from PyPI's `onnxruntime-directml`
      wheel: 25 MB, where NuGet's DirectML package alone is 200 MB.
    - Our `DirectML.dll` is loaded by full path first, since System32 has an older one.
    - **The CUDA path is dropped.** ORT's CUDA provider needs cuDNN 9, which this PC has
      only inside Python caches. X0's CUDA timings relied on it.
  - **Downloads** (`voice/assets.rs`) go to `<app local data>/models/` (`models.dev/` in
    debug), every file pinned by URL, size and SHA-256 (the Hugging Face repo at a fixed
    commit; Silero VAD v6.2.1, the X0 model). A download goes to a `.part` file, resumes
    with `Range`, and only a matching hash is renamed into place. Progress comes as
    `voice-download` events.
  - **The engine** (`voice/engine.rs`):
    - Silero VAD trims each clip to its speech plus 200 ms each side (`vad.rs`).
    - An empty int8 result is retried once in fp32 when those files are there. On X0's
      20 trimmed recordings int8 never came back empty.
    - The model loads on first use or `voice_preload`, and is dropped after 3 minutes
      idle unless `voice_keep_warm` holds it. `GpuPref` is always / on AC power only /
      never.
    - A GPU that fails falls back to the CPU, with the reason shown in settings.
  - **Measured on X0's 20 recordings** (`voice_bench`, an ignored test):

    | Path | Idle PC | CPU fully loaded (22 busy threads) | Memory |
    |---|---|---|---|
    | **CPU int8, 3 threads** | **0.09–0.38 s** | **0.10–0.57 s** | ~0.8 GB RAM while loaded |
    | GPU fp32, DirectML on the RTX (decoder on the CPU) | 0.21–0.50 s | 0.60–1.10 s | +2.5 GB VRAM, a 2.5 GB download |

    - Accuracy is the same on both paths and matches X0: English and Russian nearly
      exact; mixed sentences get English terms in Cyrillic («колодкод», «Сиай»), the
      name fixer's job in part 2.
    - **So the CPU is the default** (`GpuPref::Never`), and the GPU is opt-in. This
      reverses the design's GPU-first plan, which rested on X0's slow Rust decoder.
    - The decoder on DirectML too was no faster, and its first call took 2.5 s.
    - Loading takes ~2 s on the CPU and ~6.7 s on the GPU.
  - **Commands:** `voice_status`, `voice_prepare` (download), `voice_preload`,
    `voice_transcribe_wav` (16 kHz WAV, the format R2's phone uploads), `voice_keep_warm`
    and `voice_unload`.
  - **The UI:** a Voice section in Duck's settings (`VoiceSettings.tsx`): the GPU
    choice, the download and its progress, the engine in use, and "transcribe a WAV
    file…" to check it.
  - **Verified:** 9 Rust unit tests (the duration pick, the vocabulary, the VAD bounds,
    the provider choice, the pins, the WAV reader); the network test of the pinned
    downloads with a resume; the benchmark above. 238 Rust tests pass; clippy, tsc and
    eslint are clean.
  - **Not verified yet:** the download of the 670 MB / 2.5 GB model files from inside
    the app (the dev models folder was seeded with hard links to X0's copies), and
    RSS/VRAM returning to baseline after the idle unload.
- **As built, part 2: push-to-talk (2026-10-20).**
  - **Capture** (`voice/capture.rs`, cpal 0.16):
    - The chosen microphone, or the default input, mixed to mono and capped at 2
      minutes, on its own thread and only while the key is held.
    - Resampled to 16 kHz by a Blackman-windowed sinc, which keeps 1 kHz at level and
      cuts 12 kHz.
  - **The key:**
    - `tauri-plugin-global-shortcut` 2.3 is registered from Rust, so it works with the
      window in the background or hidden. Its Windows backend registers with
      `MOD_NOREPEAT` and reports the release.
    - The default is Ctrl+Alt+Space, rebindable in Duck's settings. A desk button set to
      F13 works as the key with no modifiers.
    - A press shorter than 300 ms is dropped.
    - Press starts the recording and loads the model in parallel. Release transcribes.
      The webview hears `voice-state` and `voice-transcript`.
    - The drawer has a hold-to-talk "🎙 talk" button on the same path (`voice_ptt`).
  - **Versions:** `cargo add` of the newest plugin and cpal upgraded Tauri and
    webview2-com and broke `accel.rs`. The older versions resolve with no upgrades.
  - **In the drawer** (`voiceState.ts`):
    - A press opens the drawer, unless the window is hidden.
    - A line over the composer shows "● listening…", "transcribing…", "Nothing was
      heard." or the error.
    - The transcript goes to the open thread as a `voice` message. With "Send what you
      say to Duck at once" off, it lands in the box for an edit instead.
    - The settings add the key, the microphone list and that toggle.
  - **The name fixer** (`assistant/voiceNames.ts`):
    - Project and session names are transliterated to Cyrillic, and a term list gives
      how terms are said (Claude Code, pull request, commit, main, npm, worktree, CI,
      backend, frontend).
    - Names of five or more letters match loosely: vowels as one class, an edit or two,
      a case ending on the last word, runs of up to three words. The closest match
      wins, the shorter run on a tie.
    - Shorter names match exactly.
    - On X0's transcripts it fixes «колодкод», «фронт энд», «мейн», «комит», «Сиай»,
      «пул реквест», «воркбенча» and «бэкэнд-сессии», and leaves all eight Russian
      sentences alone.
    - When it changed something, the message carries `(voice; as heard: "…")`. The
      system prompt tells Duck that spoken messages are transcripts to read generously,
      and to trust the raw words over a correction that looks wrong.
  - **Verified:** the resampler test, and 4 vitest cases for the fixer and the message
    (455 in all). 239 Rust tests pass; clippy, tsc and eslint are clean.
  - **Not verified live (yours to try):**
    - holding the key and the button in the app;
    - the mic indicator only while held;
    - the transcript reaching Duck, timed from release.
  - **Known gaps:**
    - No tray-icon state while the window is hidden. The transcript still goes to Duck,
      and the reply waits in the thread.
    - No double tap: V4 made conversation mode the key's default press instead.
    - No Spanish clips are in the test set yet.

#### Step V2 — Natural spoken replies

- **Goal:** Answers to spoken requests are spoken back in a natural voice, in English,
  Russian or a mix, on the desktop and the phone.
- **Depends on:** V1, X0 (listening test decided: Kokoro `af_heart` for English, Silero
  `kseniya` for Russian, both local on the CPU).
- **Build:**
  - `src-tauri/src/voice/tts.rs`, a `Speaker` trait: `speak(text, lang_hint) → stream of
    PCM chunks`.
    - **Local implementation (default):** a **`uv`-managed Python sidecar** hosting Kokoro
      v1.0 (`kokoro-onnx`, voice `af_heart`) and Silero v5_6_ru (torch CPU, speaker
      `kseniya`, `put_accent`/`put_yo`/`put_stress_homo` on).
      - A pinned `pyproject` in `<appdata>/voice-runtime/`, models downloaded there on
        first use; stdin/stdout framing; `CREATE_NO_WINDOW`.
      - Spawned on first use, Silero loaded only when a Russian sentence arrives, killed
        after 5 minutes idle.
      - X0 reference: first audio 0.18 s, 1.4 GB RSS with both engines loaded.
    - **Chirp 3 HD (optional):** streaming synthesis over REST with `reqwest`, key in the
      keychain (`duck/google-tts-key`, already stored). Used when chosen in settings, or as
      the fallback if the sidecar fails to start. Characters are counted per calendar month
      into `assistant_usage` (`purpose: tts`); it never goes past the free 1M silently.
  - **Sentence pipeline:**
    - Split the reply into sentences and strip markdown and code (a code block becomes "see
      the code on screen").
    - Read paths and identifiers in a speakable form.
    - Synthesize sentence 1 and start playback through `rodio` while sentence 2 is
      synthesized.
    - The push-to-talk key or Esc stops playback (barge-in).
    - Route per sentence: any Cyrillic → Silero, otherwise → Kokoro.
    - **Speakable pass (mandatory for Silero, which drops non-Cyrillic text):** a
      Silero-bound sentence that still has a digit or a Latin letter gets a one-sentence
      Haiku rewrite (numbers to words with correct case, English terms respelled in
      Cyrillic), or a rule-based pass offline. English sentences get a small rule pass
      ("3.5" → "three point five", "#128" → "number 128").
  - **Voice-mode answers:** when the user message is marked `voice`, add a short system note
    ("answer in one or two speakable English sentences, whatever language the user spoke;
    put detail after; any Russian you must quote is written speakably: numbers in words,
    English terms in Cyrillic") through
    the mid-conversation system message.
  - **Phone:**
    - The desktop synthesizes and stores the audio briefly (compressed). The PWA fetches
      `GET /api/assistant/tts/<messageId>` (authed) and plays it.
    - A per-surface setting: "desktop voice" (default) or "phone native voice".
      `speechSynthesis` is the offline fallback in both cases.
  - **The ASCII duck** (`DuckAvatar.tsx`, built 2026-10-20) moves its beak to a stand-in
    rhythm while a reply streams. V2 feeds it the playback loudness instead (the `level`
    argument of `Animator.step`), so the beak opens on the syllables actually spoken, and
    it talks while audio plays rather than while text streams.
  - **Workbench "speak selection"** (`src/util/speech.ts`, Ctrl+Shift+L) is switched to the
    `Speaker` through a command, keeping `speechSynthesis` as the fallback.
  - Settings:
    - Voice per language (defaults `af_heart` / `kseniya`), speaking rate, and engine
      (local / Chirp).
    - "Speak replies": off / only for voice input / always, per surface.
- **Key files:** `src-tauri/src/voice/tts.rs`, `src-tauri/src/voice/sidecar.rs`,
  `src-tauri/src/remote/assistant.rs`, `src/panels/Assistant/*`, `src/pwa/assistant.ts`.
- **Done when:**
  - "what needs my attention?" by voice gets a spoken English one-liner within ~0.5 s of the
    reply starting.
  - "что требует моего внимания?" gets a spoken Russian one-liner in `kseniya`'s voice, with
    session names, times and numbers all audible (none dropped).
  - The same works from the phone.
  - With the sidecar made to fail, Chirp speaks instead (if enabled).
  - Ctrl+Shift+L speaks a selection in the new voice.
  - Nothing stays resident 5 minutes later.
- **Out of scope:** voice cloning; wake word.
- **As built, part 1: the desktop (2026-10-20).** The phone (`GET
  /api/assistant/tts/<messageId>`, the per-surface setting) needed R1's endpoints, so
  it moved: R1 built the audio side, R2 the playback and the per-surface setting.
  - **The sidecar** (`voice/sidecar.rs`, `resources/voice-runtime/`):
    - `pyproject.toml` + `uv.lock` (kokoro-onnx 0.4.9, torch 2.8.0+cpu from
      PyTorch's CPU index, Python 3.12) are compiled into the app. "download" writes
      them to `<app local data>/voice-runtime/` (`.dev` in debug) and runs `uv sync
      --frozen`. A marker holds the pins' hash, so new pins reinstall. `uv` comes from
      PATH or `~/.local/bin`; without it the download says to install it.
    - It runs the venv's own `python.exe`, not `uv run`, whose child would outlive a
      kill. It has no window, runs below normal priority, and is killed after 5
      minutes idle. The script is rewritten on every start.
    - Protocol: a JSON line in; a JSON header line out, then int16 PCM at 24 kHz.
    - **Models** (`TTS_ASSETS`, pinned like V1's, under `<models>/tts/`): Kokoro
      v1.0 **int8** (92 MB; faster than fp32 with this PC busy: 0.67 against 1.04 s
      for 1.6 s of audio), its voices (28 MB), and Silero `v5_6_ru.pt` (148 MB).
      models.silero.ai served it at ~150 KB/s and replaces files in place, so a
      changed file fails its checksum.
  - **Measured** (CPU at ~75% from other work): the sidecar starts in 0.3 s. A warm
    Kokoro does 1.6 s of audio in 0.44 s and 4.9 s in 1.8 s. Silero does a short
    sentence in 0.2 s but **takes 10–20 s to load cold** (X0's numbers were on an
    idle PC). So, when replies will be spoken, the push-to-talk press **warms** the
    sidecar (loads Kokoro and runs it once) while you speak, and a spoken message with
    Cyrillic in it warms Silero too, while Duck thinks.
  - **Playback** (`voice/playback.rs`): cpal's default output (rodio would bring a
    second cpal), resampled to the device rate. The stream opens only while audio is
    queued, plus a 1.5 s tail. Loudness goes to the webview every 33 ms as
    `tts-level`.
  - **The queue** (`voice/tts.rs`): a `Speaker` trait, `LocalSpeaker` and
    `ChirpSpeaker`.
    - Sentences of a reply (an *utterance*, numbered by the webview) are made and
      played in order; sentence 2 is synthesized while sentence 1 plays.
    - `tts_stop` bumps an epoch, so sentences still in flight are dropped. Esc in
      the drawer, a new message, the push-to-talk press and Ctrl+Shift+L all stop
      it.
    - Chirp (REST, LINEAR16 at 24 kHz, `x-goog-api-key` from `duck/google-tts-key`)
      speaks when chosen, or when the local engine fails and "use Chirp when the
      voice on this PC fails" is on. Its characters go into `assistant_usage`
      (`chirp-3-hd` / `tts`, cost 0). A sentence that would pass 1M characters this
      month is refused.
  - **The words** (`assistant/speakable.ts`, all in the webview):
    - `Sentences` cuts the streaming markdown into sentences. Code blocks become
      "See the code on screen.", tables "See the table on screen.", and URLs "a
      link". It doesn't cut at "3.5", "engine.ts" or "e.g. the".
    - `toSpoken`: paths by their file name ("engine dot ts"), identifiers as words,
      "#128" → "number 128", "2.1.304" → "2 point 1 point 304", "%", "~", "→".
    - Any Cyrillic goes to Silero, otherwise Kokoro. A Russian sentence that still
      has a digit or a Latin letter gets the Haiku primitive `speakable_ru` (4 s
      timeout). Its fallback is `russianFallback`: numbers in nominative words,
      times, known terms by how they're said, letter-by-letter abbreviations, and
      transliteration. The test sentences come out with nothing Silero would drop.
  - **Which replies** (`replySpeech.ts`): "Speak Duck's replies: never / when you
    spoke (default) / always". It applies only to your own messages in the open
    thread, so a thread Duck splits off doesn't cut the one speaking. The reply is
    complete at `idle` or `waiting`.
  - **The voice note:** a `voice` message gets one mid-conversation system message
    (`VOICE_NOTE`: lead with one or two short speakable English sentences, detail
    after, any quoted Russian written speakably). It goes with the effort change
    when both apply, since a system message must be followed by the reply.
  - **The duck** talks while audio plays, its beak on `tts-level`, not while text
    streams under a spoken reply.
  - **Ctrl+Shift+L** speaks through the same voice when it's set up, otherwise
    `speechSynthesis`.
  - **Settings** (the voice tab, `SpeechSettings.tsx`): when to speak, local or
    Chirp, the English voice (8 Kokoro voices) and the Russian one (5 Silero
    speakers), the rate (0.8–1.3), the Chirp fallback, the download, and "try
    English" / "try Russian".
  - **Verified:**
    - 9 vitest cases for the sentence cutter, `toSpoken` and the Russian pass, plus
      1 engine case for the voice note (470 in all; tsc and eslint clean);
    - 1 Rust test for the pins (240 pass, clippy clean);
    - ignored tests: `tts_sidecar_speaks` (a real `uv sync` install, warm-up, both
      engines, Silero refusing Latin) and `tts_playback_reports_level_and_closes`
      (the real output device).
    - **Live:** a spoken question gets its reply spoken in English (2026-10-20).
  - **Found live:** with the runtime not installed, replies went silently unspoken.
    Now a qualifying reply is always tried, and the line over the composer shows
    "speaking… (Esc to stop)" or why it couldn't speak.
  - **Not verified yet (yours to try):**
    - the in-app download (the dev install ran the same `uv sync` from a test);
    - the ~0.5 s from the reply starting to the first audio;
    - the Russian one-liner end to end, including the Haiku rewrite through the
      proxy (only the rule fallback is tested);
    - Chirp, by forcing a sidecar failure;
    - Ctrl+Shift+L in the new voice;
    - nothing resident 5 minutes later.

#### Step V3 — Read-aloud and screen reading

- **Goal:** "Read me what the backend session said", "read me that note", and "take a
  screenshot and read me the error" all work, by voice or text, on the desktop and the phone.
- **Depends on:** V2, W3 (summaries).
- **Build:**
  - Tool `read_aloud(source, mode: summary | narrate | verbatim, maxMinutes?)`.
    - Sources: `session(instanceId, lastTurns)`, `summary(instanceId)`, `note(id)`,
      `page(url | firefox tab)`, `selection`, `text` (e.g. from a screenshot).
    - `narrate` is a Haiku rewrite (`x-wb-purpose: narrate`, frozen prompt). Code and diffs
      become one-line descriptions, tool calls become outcomes, and identifiers are made
      speakable. It keeps the original language.
    - A long source is split into sections, each synthesized on demand (not all up front),
      so stopping early doesn't spend characters.
  - Playback controller (Rust):
    - Commands: stop, pause/resume, next/previous section, rate.
    - The position is saved per source, so "continue reading" picks up where it left off.
    - Controls in the drawer, the phone tab, and the push-to-talk key (tap = pause).
  - Tool `screenshot(target: activeWindow | monitor(n) | window(title) | all, question?)`:
    - `src-tauri/src/voice/screen.rs` captures with `xcap`, downscales, and encodes PNG in
      memory. Command `assistant_screenshot` returns base64 to the engine, which sends it as
      an `image` block.
    - Nothing is written to disk unless you say "save it" (→ scratch folder).
    - It shows a toast ("screenshot: monitor 2").
    - Tier **in-app**; T1 rules can raise it to ask.
  - Optional local OCR: `Windows.Media.Ocr` (`windows` crate, `Media_Ocr` feature) for
    `verbatim` reading of dense text. Use it when the language packs are present; else fall
    back to Haiku's extraction.
  - The monitor list (names, which one is "left/right/main") is exposed to the model, so
    "the right monitor" resolves.
- **Key files:** `src/assistant/tools/readAloud.ts`, `src/assistant/narrate.ts`,
  `src-tauri/src/voice/playback.rs`, `src-tauri/src/voice/screen.rs`, `Cargo.toml` (`xcap`,
  `windows` features).
- **Done when:**
  - "прочитай, что ответила backend-сессия" narrates the last response in Russian without
    reading code, and stopping halfway stops synthesis.
  - "screenshot the right monitor and read me the error" reads the error from a DisplayLink
    screen.
  - "continue reading" resumes a note where it stopped.
  - Characters for a 10-minute read land in the counters.
- **Out of scope:** continuous screen watching; reading video subtitles.
- **As built (2026-10-21).**
  - **The reader** (`src/assistant/reader.ts`, one for the app, made in `index.ts`):
    - A source is cut into sections (`sections`): paragraphs merged up to 700
      characters (2,500 before narration), a code block kept whole, a long paragraph
      cut at its sentences.
    - Each section is made only when its turn comes; in `narrate` mode Haiku rewrites
      the next one while this one plays. Stopping early spends nothing on the rest.
    - It starts once the reply that asked for it is over (`quiet`: the turn idle,
      then the desktop's or the phone's speech of that reply done; a minute at most).
    - **Controls are in the webview, not Rust:** pause, resume, next, previous and
      stop, on a reader bar in the drawer and on the phone (`reader` events and
      messages in the Duck Protocol). Pause holds the place by section, and resume
      restarts that section. Rate is the voice settings' rate.
    - A cut from outside pauses it: Esc, the push-to-talk key, a new message of
      yours, the phone hushing or going to the background. `tts_stop` now always
      says `stopped`, so a read with sentences queued but not playing yet hears it.
    - **Positions** (prefs `readAloud`, the newest 30) are kept per source key with a
      hash of the text. Reading the same unchanged source picks up where it stopped;
      one read to the end, or one that changed, starts over. "Continue reading"
      resumes the paused read, or re-reads the newest kept source from its place.
    - A read that stops before its end (the length cap, a failure) leaves a ♪
      notice in the thread.
  - **Where it's heard:** on the phone that sent the thread's latest message while
    it's connected (`remoteBridge.voiceFor`), as `tts` parts like a reply's, paced by
    the parts' lengths. A new `ttsCut` frame drops what the phone still has queued.
    Otherwise it's heard on this PC (`desktopVoice` in `replySpeech.ts`), a section
    per utterance. On the phone it's always the desktop's voice.
  - **Tool `read_aloud`** (`tools/readAloud.ts`, tier read):
    - Sources: `session` (its last reply, or `items` recent items of its
      conversation), `summary` (W3's summary, read as it is), `note`, `text`, and
      `continue`.
    - Modes: `verbatim` (the default for notes and text; code becomes "see the code
      on screen"), `narrate` (the default for sessions; the Haiku primitive `narrate`,
      in the passage's language and voice), `summary` (the primitive
      `spoken_summary`, about 150 words, kept apart from the full read).
    - `maxMinutes` (default 20, at ~900 characters a minute) and `fromStart`.
    - The result tells Duck to reply in a few words and not repeat the text.
    - **Not built:** `page(url | firefox tab)` waits for B1/B2, which aren't built.
      `selection` is left to Ctrl+Shift+L.
  - **Tool `screenshot`** (`tools/screenshot.ts`, `src-tauri/src/voice/screen.rs`,
    `xcap` 0.9 over GDI, `image` for PNG):
    - Targets: the active window (the foreground one, or the frontmost other app
      when Workbench is in front), a monitor, a window by title or app name, or all
      monitors (one image each).
    - Downscaled with area averaging to at most 1568 px a side and 1.15 MP
      (2880×1800 → 1356×848, ~400 KB PNG).
    - Monitors are numbered left to right, with left / middle / right and main, in
      the result; the tool takes a number or a position word (`pickMonitor`).
    - Tier read. Each capture leaves a ▣ line in the thread ("screenshot: monitor 2
      (right, main)") instead of a toast. `question` was dropped: the main model
      reads the image itself.
    - **Nothing reaches the disk:** images stay in the thread store's memory. What's
      written to duck.db, messages and parked batches, has a line in their place
      (`withoutImages`), and so does what goes to the phone. `save_screenshot` (tier
      reversible) writes the last capture at full size to `Pictures\Workbench`.
    - Windows OCR wasn't built: the model reads the text from the image.
  - **Verified:**
    - 11 vitest cases for the reader, 7 for the tools, 2 for the bridge's phone
      reads and image stripping, 1 for `withoutImages` (510 in all); tsc and eslint
      clean;
    - 2 Rust tests, plus an ignored `screenshot_captures` run on this PC's two
      monitors (2880×1800 left, 1920×1080 right and main); clippy clean;
    - **live, from the phone page in headless Edge against the dev app:**
      - a screenshot of the right monitor described correctly, the biggest frame to
        the phone 734 characters (no image);
      - a three-section text read on the phone, its first part 6.9 s after the send
        (the turn included);
      - pause (with `ttsCut`), resume, next, stop, "continue reading" (it went on at
        section 2), and a new message pausing it all worked;
      - a session's last reply narrated.
  - **Found live:** Haiku narrated a session's reply as "You're describing a
    paragraph…". The `narrate` prompt now says to keep the passage's own voice. That
    change wasn't run again.
  - **Not verified yet (yours to try):**
    - a read on this PC's speakers from the drawer (its bar, Esc, the push-to-talk
      key);
    - "прочитай, что ответила backend-сессия" in Russian;
    - a DisplayLink screen;
    - the characters of a 10-minute read in the counters (Chirp only; the local
      voice isn't counted).

#### Step V4 — Hands-free conversation mode

- **Goal:** Talk without pressing anything. It knows when you've finished, waits through long
  thinking pauses, and you can talk over it.
- **Depends on:** V2, X0 (turn-detection and echo findings).
- **Build:**
  - `src-tauri/src/voice/conversation.rs`, a state machine: `off → listening → speaking-user
    → pause → (turn-check) → grace → thinking → assistant-speaking → listening`.
    - **VAD:** Silero (`voice_activity_detector` crate or `sherpa-onnx` VAD) on 32 ms frames
      from the `cpal` stream.
    - **Turn check:** Smart Turn v3.2 ONNX via `ort` (CPU, 1 thread) on the last ≤ 8 s of
      audio. When it's asked, the threshold and the ceiling come from the thread's mode,
      using X0's measured policies:
      - assistant: from 250 ms of silence, threshold 0.5, ceiling 1.5 s;
      - chat: from 1.5 s, threshold 0.7, ceiling 8 s;
      - duck: only from 3 s, threshold 0.8, ceiling 8 s.
    - **Grace and merge:**
      - On end-of-turn, emit `voice-turn {text, provisional: true}`. The engine starts the
        request with an AbortController.
      - Speech within the grace window → `voice-turn-continue` → the engine aborts and the
        drawer shows the merged text. The next end-of-turn sends the merged turn.
      - History stays append-only: an aborted request is never appended.
    - **Verbal controls:** a tiny matcher on the STT text ("wait / подожди / hold on",
      "that's it / всё / over", "stop / хватит").
    - **Incremental STT:** each VAD segment is transcribed as it closes; the turn text is the
      concatenation. The STT model stays loaded while the mode is on.
    - **Barge-in:** user speech during TTS playback stops playback, through the echo chain in
      §Design (`voice/aec.rs`):
      - endpoint form-factor detection, with a re-check on device change;
      - AEC3 fed the exact playback PCM from `playback.rs` (X0: ~30 dB on the laptop
        speakers). X0 ran it through livekit's prebuilt WebRTC `AudioProcessingModule`. Check
        at the start of V4 whether livekit's Rust `libwebrtc` crate exposes the same module;
        `webrtc-audio-processing` needs a meson build. Headphones skip AEC (X0: no echo);
        a device of unknown type gets the full chain;
      - the adaptive barge-in gate;
      - the self-voice check against the sentence being spoken.

      A pref "echo handling: auto / force full / force half-duplex" shows the measured
      suppression for the current device.
    - **Auto-off** after N minutes of silence; turning it off releases the mic immediately.
  - **The push-to-talk key starts it** (asked for 2026-10-21): one press turns
    conversation mode on, and from then on you just talk, hear the reply and talk
    again, without pressing anything; another press turns it off. A voice setting
    picks what a press does: start/stop conversation mode, or one dictation (V1's
    toggle or hold, as now). The drawer's mic button follows the same choice.
  - **The listening sign** (V5's overlay) shows whenever the mic is being listened
    to in conversation mode, as it does for push-to-talk, and only then. It isn't
    shown while Duck thinks or speaks with the mic released.
  - **V5's short reply window** moved here (built, then removed in V8): after a
    spoken announcement, the mic
    opens for ~8 s through this pipeline (VAD, turn detection, echo cancellation).
    A reply goes to the thread as a normal message ("yes, read it" starts
    read-aloud), silence closes it, and the listening sign shows while it's open.
  - UI:
    - Drawer: a conversation-mode toggle (+ `CommandId` `toggleConversation`).
    - A live state pill (listening / thinking / speaking), and a level meter.
    - The tray shows the state when the window is hidden.
    - A soft end-of-turn cue sound (pref).
  - Phone:
    - PWA conversation button: `@ricky0123/vad-web` in the page, sending speech segments
      (16 kHz PCM) over the assistant WS as `audioSegment` frames.
    - The desktop runs the turn check and STT, and returns `turnState` frames.
    - Playback barge-in uses the browser's echo cancellation.
- **Key files:** `src-tauri/src/voice/conversation.rs`, `src-tauri/src/voice/aec.rs`,
  `src/assistant/engine.ts` (provisional turns), `src/panels/Assistant/*`,
  `src/pwa/assistant.ts`, `Cargo.toml` (`ort`, the AEC3 binding).
- **Test kit from X0:** `tools/voice-eval/` (`record_echo.py`, `score_echo.py`,
  `score_turns.py`) and the recordings in `~/repos/Duck/voice-eval` are the regression set.
- **Done when:**
  - A 2-minute rubber-duck monologue with 4–6 s pauses is sent as one turn.
  - A quick "what needs me?" is answered with < 1.5 s from end of speech to the start of the
    spoken reply.
  - Resuming within the grace window merges, with no duplicate reply in the thread.
  - Talking over the reply stops it, **on headphones and on the laptop speakers**.
  - On speakers at normal volume: **0 false barge-ins in 10 minutes** of the Assistant
    talking, and a real interruption is caught within ~300 ms in at least 9 of 10 tries.
  - Switching from headphones to speakers mid-conversation keeps working.
  - CPU while silently listening stays < 2% of one core.
  - The mic indicator is off whenever the mode is off.
- **Out of scope:** wake word; speaker identification (other people's speech in the room
  will be heard — headphones or the pause key).
- **As built, part 1: the desktop loop (2026-10-21).** Echo cancellation (talking over
  Duck on speakers) is part 2, the phone part 3.
  - **The turn detector** (`voice/turn.rs`): Smart Turn v3.2 in Rust, with the
    Whisper log-mel front end written out (normalize, 400-point STFT through
    `rustfft`, 80 Slaney mel filters, log10, floor, scale). It matches X0's Python
    to four decimals on a monologue, at ~80 ms a check on one thread.
    - **fp32, not int8.** X0's int8 model gives different numbers on different ONNX
      Runtime versions and graph optimizations: one pause read 0.27 on our 1.24.2,
      0.68 on X0's 1.31, 0.57 with optimizations off. The fp32 model (Pipecat's "gpu"
      file, 32 MB) agrees with itself to 1e-5 everywhere. It runs on the CPU, pinned
      like V1's files (`assets::TURN`), fetched when conversation mode first starts and
      part of the settings' download.
    - Re-scored with fp32 (`score_turns.py`, now fp32 on 1.24.2 by default,
      `--model int8` for X0's): patient 17 false ends, all taken back in the grace
      window (X0: 18); strict 1 (X0: 1). X0's policies stand.
  - **Streaming:** `capture::listen` streams the mic, resampled a block at a time
    (`StreamResampler`, the same output as resampling it whole). `Vad::step` carries
    Silero's state between frames.
  - **The turn** (`voice/conversation.rs`, `Machine`): a frame-by-frame state
    machine with no audio in it, unit-tested on scripted speech.
    - Speech of ≥ 3 frames (~100 ms) starts a turn.
    - In a pause, the policy asks the turn detector at its silence lengths, about
      the turn's audio so far (its last 8 s), and ends the turn at its threshold or
      the ceiling.
    - A 0.6 s pause closes a stretch, which is transcribed then. Past 20 s a stretch
      closes at a 0.25 s pause, and at 30 s wherever it is.
    - The end opens a 2 s grace window. ≥ 8 frames (~250 ms) of speech in it take
      the turn back (a cough doesn't); quiet commits it.
    - The policies are the "pauses" setting: **quick** (commands, the default),
      **patient** (chat), **thinking aloud** (rubber duck). S1's modes will pick
      them per thread.
  - **The whole pipeline over X0's 10 monologues** (`conversation_on_monologues`,
    an ignored test: VAD, the machine, the turn detector, Parakeet per stretch):
    thinking aloud sent every monologue as one turn (1 early end, taken back);
    patient 19 early ends, all taken back; quick 92, 83 taken back. The stretches'
    text reads as well as V1's whole-clip transcripts, with the occasional stray
    "Yeah." on a breath.
  - **Verbal controls** (`control::classify`), only as a stretch's last phrase,
    after its last `.`, `!`, `?` or `,`, so "the game is over" isn't "over":
    "wait / hold on / подожди" holds the turn open (no checks, no ceiling) until "go
    on / давай"; "that's it / over / всё" ends it now; "stop / хватит" cuts Duck's
    voice; "that's all for now / на этом всё" sends what's left and turns the mode
    off.
  - **Provisional turns** (`engine.ts`): a `provisional` send starts the request at
    once, its opening (your message and the voice note) held in memory. Nothing is
    stored, and no tool runs, until `turn.commit`. `turn.withdraw` aborts it and keeps
    nothing (a `withdrawn` event); the merged turn after it is the one kept. A
    stopped provisional turn is kept, with "Stopped."; an undecided one is kept
    after 15 s. Behind a busy thread a turn waits to be final and goes as a plain
    message.
  - **Duck's voice:** the default output's form factor (`voice/endpoint.rs`, Core
    Audio's `PKEY_AudioEndpoint_FormFactor`, re-read every 3 s, so a switch is
    followed). Headphones: you can talk over Duck, and ~0.3 s of your speech stops
    it. Speakers or unknown (this PC reads "Speakers"): Duck doesn't listen while
    its voice plays, nor for 0.4 s after (half-duplex) until part 2. A setting
    forces either way.
  - **The key** follows the new setting: conversation mode on and off (the default,
    as asked), or one message (V1's toggle or hold); so does the drawer's mic button
    ("🎙 talk" / "◉ talking"). A dictation takes the mic from the
    mode, and the mode drops a dictation in progress.
  - **The listening sign** shows while the mic is listened to: from the first frame
    after loading, hidden while Duck's voice plays on speakers, gone when the mode
    stops. Events carry a run number, so a replaced run's late "off" doesn't hide
    the new run's sign.
  - **The reply window** (V5's, built here as an 8 s window after a spoken
    announcement) was removed in V8: an announcement no longer turns the mic on
    (`voice_reply_window` and its setting are gone).
  - **UI:** a line over the composer (getting ready / listening / hearing you /
    sent, keep talking / thinking / speaking / holding) with a level meter; the
    heard words as a dashed bubble during the grace window; the tray tooltip ("Duck
    is listening"); a soft two-note chime as a turn goes out (setting, on); the
    command `toggleConversation` (unbound); settings for the key, the pauses,
    talking over Duck and the auto-off (5 minutes by default).
  - **Verified:**
    - 9 Rust unit tests for the machine and the controls, 1 for the streaming
      resampler, 2 for the mel front end; ignored tests: Smart Turn against Python,
      the monologues, the form factor, a second of the real mic (15,984 samples).
      257 Rust tests pass (10 ignored); clippy clean.
    - 5 vitest cases for provisional turns in the engine, 2 for routing turns (533
      in all); tsc and eslint clean; the app builds.
  - **Not verified live (yours to try):**
    - the mode in the app: key on, talk, hear the reply, talk again, key off;
    - the < 1.5 s from the end of a quick question to the spoken reply;
    - resuming in the grace window, live (no duplicate reply in the thread);
    - talking over Duck on headphones, and the switch from headphones to speakers;
    - CPU while listening in silence (X0's Python: 3.8% of one core);
  - **Not built in part 1:** echo cancellation (AEC3), the barge-in gate and the
    self-voice check (part 2, below); the phone's button (part 3, below); starting it
    by saying so in push-to-talk ("let's talk"), a tool for Duck, with S1.
- **As built, part 2: echo cancellation (2026-10-21).** You can talk over Duck on
  speakers too.
  - **AEC3 is `sonora`**, a pure-Rust port of WebRTC's audio processing, not
    livekit's `libwebrtc` crate. That crate does expose the `AudioProcessingModule`,
    but it pulls in a prebuilt WebRTC of several hundred MB. On X0's speaker
    recording, scored with X0's own script, sonora matched livekit:

    | | Echo removed | False barge-ins (3 min) | Interruptions caught |
    |---|---|---|---|
    | livekit (X0) | 29.6 dB | 0 | 8/10 |
    | sonora at 48 kHz | 29.7 dB | 0 | 8/10 |
    | **sonora at 16 kHz** (as built) | **29.3 dB** | **0** | **8/10** |

    It costs 0.34% of one core at 16 kHz. With the echo arriving 150 or 300 ms
    after the reference it still removed 29 dB; at 500 ms it broke (2 dB). So the
    reference must come from where the samples are played.
  - **The reference** (`voice/aec.rs`, `tap`): the output callback in
    `playback.rs` hands over what it's about to play, silence included, while a
    canceller runs, and the speakers' stream is held open meanwhile
    (`Player::hold_open`, counted per holder), so the timing stays put between
    replies. A held stream reopens when the default output changes.
  - **The canceller** (`Canceller`): 10 ms chunks at 16 kHz. Before each chunk of
    the mic it's given the reference that came in meanwhile, resampled. AEC3
    estimates the delay itself. VAD, the turn detector and STT all hear the cleaned
    audio.
  - **When it runs:** by the output, re-read every 3 s. Headphones as they are,
    speakers or unknown through the canceller. The setting "talking over Duck" is
    now: yes (by the output) / yes, cancel whatever the output / no (part 1's
    half-duplex). A switch of output starts a fresh canceller and gate (another
    room's echo).
  - **The barge-in gate** (`Gate`): while Duck's voice reaches the mic, a frame
    counts as speech only if the cleaned mic is ≥ 6 dB over the echo expected from
    the playback level. The expected echo is the 90th percentile of leftover over
    playback, learned from frames of Duck alone, the louder half of them, the last
    ~20 s, with a floor from quiet. Until 30 frames are learned, the VAD alone
    decides, as on X0's runs. Masked frames don't start turns either. The barge-in
    is still ≥ 9 frames (~0.3 s) of speech.
  - **The self-voice check** (`self_voice`): a stretch heard while Duck spoke
    through the canceller, whose words are at least half among the sentences Duck
    played in the last 30 s (`TtsState::said_lately`), is dropped as echo.
  - **The measured suppression:** the gate also adds up the echo removed on frames
    of Duck alone. The settings show "Echo cancellation removed N dB of Duck's
    voice on <output>", as last measured, with a hint below 20 dB.
  - **Verified:**
    - 3 unit tests (a delayed, smeared echo through the tap at 48 kHz: > 30 dB after
      3 s; the gate; the word check);
    - `barge_in_on_x0_speakers` (ignored): X0's speaker recording through this
      chain, the echo 170 ms behind the reference as live, the reference through the
      tap. 0 false barge-ins in 3 minutes, 0 in phase 2, 8/10 interruptions caught
      (X0's livekit: 8/10). AEC3's delay estimate is 164 ms (X0: ~165);
    - `live_echo` (ignored), on this PC's speakers and mic: seven of X0's clips
      played through the player. 37.7 dB removed, a 148 ms delay;
    - 260 Rust tests pass (12 ignored); clippy, tsc and eslint clean; 533 vitest.
  - **Not verified live (yours to try):**
    - talking over Duck on the laptop speakers in the app;
    - the done-when's 10 minutes with 0 false barge-ins, and 9 of 10 interruptions
      within ~300 ms;
    - switching from headphones to speakers mid-conversation.
- **As built, part 3: the phone (2026-10-21).** A "talk" button beside the phone's
  mic.
  - **Changed from the plan: the desktop runs the VAD too,** not `@ricky0123/vad-web`
    in the page. The phone page is one HTML file compiled into the app
    (`include_str!`), and vad-web would add onnxruntime-web's WASM (~10 MB) and a
    model to it. Instead the page streams its mic, and the desktop runs part 1's
    pipeline on it unchanged (Silero, the turn, Smart Turn, Parakeet per stretch,
    the grace window, the verbal controls). One pipeline to keep right, and the
    phone's turns are judged exactly as the desktop's.
  - **The stream** (`src/pwa/converse.ts`): getUserMedia with the browser's echo
    cancellation, noise suppression and gain on, a worklet, and a streaming
    downsampler to 16 kHz (`StreamDownsampler`, the same output as R2's
    whole-clip one). Binary frames on Duck's socket: `AUDIO_PCM` (int16) while
    there's sound, `AUDIO_GAP` (a sample count) for silence, which the desktop
    fills with zeros, so its clock for pauses keeps running. The gate (`Framer`) is
    loose: over 2.5× the room's noise floor, 4 frames kept before a sound, 320 ms
    after it sent live (the quick policy's 0.25 s check runs on real audio), longer
    silence in gaps of 4 frames. A quiet room costs a few bytes a second, not 32 KB.
  - **The desktop** (`remote/assistant.rs`): the socket's `conv.start` (the
    desktop's pauses setting unless the phone names one), `conv.stop` and
    `conv.playing` frames, and the audio, are handled there and never reach the
    webview. A run per socket (`voice::start_phone_conversation`), through
    `conversation::Surface`: part 1's loop now speaks to a surface, the desktop
    (`Desktop`: mic, speakers, events, sign, tray, echo cancellation) or a phone
    (`Phone`: its socket, no echo handling, since the browser does it). It answers
    with `conv.state`, `conv.turn`, `conv.cut` and `conv.cue`. Closing the socket
    ends the run. The speech model's "keep warm" is now counted, for two runs at
    once.
  - **The turns** go to Duck from the page, as any message: a `provisional`
    `send` (spoken, `phone-voice`) into the open thread when it's free, then
    `turn.commit` or `turn.withdraw`. A busy thread, or none, gets it as a plain
    message when it's final. The bridge speaks a provisional turn's reply as it
    streams, keeps speaking when it's committed, and cuts it (`ttsCut`) when it's
    withdrawn. The phone's own voice does the same. Conversation mode's replies
    are always spoken.
  - **Talking over Duck:** the page says when its queue is playing
    (`conv.playing`). ~0.3 s of your speech then gets a `conv.cut`, which hushes
    the reply, as tapping the duck does.
  - **UI:** "talk" lights while on. The voice line says getting ready / listening
    / hearing you / sent, keep talking / thinking / speaking, talk to interrupt /
    holding. The duck listens while you talk. Off by "talk" again, the mic button,
    "that's all for now", the desktop's quiet minutes, closing Duck, or the page
    going to the background (the socket closes then, as before), so the screen
    must stay on.
  - **Verified:**
    - `a_streamed_turn_comes_out_whole` (ignored): one of X0's recordings streamed
      in 32 ms blocks, then quiet as one gap, through a stream run. It came out as
      a provisional turn ("What is the backend session doing right now?"), then
      final, and the run ended with the stream;
    - unit tests: the audio frames (Rust); the streaming downsampler against the
      whole-clip one, the gate (every sample accounted for, a noisy room's floor),
      the frame encoding, and the bridge speaking a provisional turn's reply and
      cutting a withdrawn one (vitest);
    - 261 Rust tests pass (14 ignored), clippy clean; 538 vitest, tsc and eslint
      clean; the phone page builds.
  - **Not verified live (yours to try):** conversation mode on a real phone over
    the Funnel address: a turn, the grace window, talking over Duck's voice on
    the phone's speaker (the browser's echo cancellation), "that's all for now",
    and the mobile data it uses.
  - **Not built:** listening with the screen off (the page's socket closes when
    it's hidden, as R2's does; that's R4's Android app).

### Track S — Modes & skills

Done (S1, S2). Its steps, with their As built notes, are in [archive/assistant-plan-done.md](archive/assistant-plan-done.md#track-s--modes--skills).

### Track R — Remote

Done (R1, R2, R3, R4). Its steps, with their As built notes, are in [archive/assistant-plan-done.md](archive/assistant-plan-done.md#track-r--remote).

### Track D — Delegation to sessions

#### Step D1 — Worker sessions: workspace, brief, result contract

- **Goal:** Duck can hand a heavy task to a Claude Code session on your subscription, and get
  a reliable result back when it's done.
- **Depends on:** W2 (`create_session`, `wait_for_session`), M1 (model per session).
- **Build:**
  - **Duck workspace:**
    - `C:\Users\mrsha\repos\Duck` (a pref; the debug build uses the sibling
      `C:\Users\mrsha\repos\Duck.dev`), registered as a Workbench project "Duck" on first use.
      It gets `tasks/`, a `CLAUDE.md` describing the worker role and the output contract,
      and `.claude/settings.json`.
    - Optionally a git repo, so task results have history. Workers never push.
    - The settings allow WebSearch, WebFetch, Read/Write/Edit/Glob/Grep inside the workspace,
      and the read-only `firefox` MCP tools. Nothing outside the folder.
  - Tool **`run_task(title, brief, kind: research|writing|browser|analysis|code,
    tier: standard|involved|serious, projectId?, model?, effort?)`**:
    - Creates `tasks/<date>-<slug>/brief.md`.
    - Resolves the tier through the tier table (§Design → Worker tiers: standard = Sonnet
      `medium`, involved = Sonnet `high`, serious = Opus `medium`). Explicit
      `model` / `effort` overrides it.
    - Spawns with `--model <m> --effort <e> --permission-mode dontAsk`, through M1's model
      plumbing, which this step extends with `effort` and `permissionMode` arguments on
      `pty_spawn` (effort validated against Claude Code's `low|medium|high|xhigh|max`).
      - The flags are always explicit: without them a worker inherits your defaults (Opus,
        `xhigh`, `auto`). The first hook's `effort.level` and model confirm the tier.
      - Non-browser kinds also get `--strict-mcp-config --mcp-config <minimal>`, so they
        don't each start a Firefox bridge (~140 MB, X0).
      - The Duck folder is pre-trusted on first use: Claude Code's trust dialog for a new
        folder defaults to "No, exit".
    - Picks the place: the workspace, or the target project's worktree for `code`.
    - Starts the session with a first prompt: "Read `brief.md`, do the task, then write
      `result.md` + `result.json` here", plus the contract.
    - Returns a task id immediately. The thread shows a **task card** with status, model,
      elapsed time, and "open console".
  - `src/assistant/tasks.ts`, a task store (in memory, plus `assistant_tasks` in SQLite):
    task id ↔ instance id, folder, state, timestamps.
    - On `done`: read `result.json`. A missing or invalid file triggers one automatic nudge
      ("write the result files"), then a fallback to `readLastResponse`.
    - Posts a follow-up message into Duck's thread, so Duck reports without being asked.
  - Tools `task_status(taskId)` (with an optional Haiku progress summary), `task_followup(
    taskId, prompt)` (`sendOrQueue` into the same session), `task_close(taskId)` (close the
    console, keep everything on disk), and `list_tasks`.
  - **Ownership:** instances created by `run_task` carry `owner: "duck"` (an instance
    field). `notifications.ts` skips desktop toasts and push for them; Duck gets them
    instead. The instance card shows "Duck · <task title>".
  - **Concurrency:** at most N running workers (pref, default 2); further tasks queue and
    start when one finishes.
- **Key files:** `src/assistant/tasks.ts`, `src/assistant/tools/tasks.ts`,
  `src/state/notifications.ts`, `src-tauri/src/registry/mod.rs` (`owner` column),
  `src-tauri/src/assistant/workspace.rs`.
- **Done when:**
  - "research how other Tauri apps do auto-update and recommend one" runs as a Sonnet
    worker that uses web search on the subscription. Duck announces the headline when it
    finishes, with $0 of API spend for the research itself (checked in `assistant_usage`).
  - A follow-up goes into the same session.
  - The worker never pinged you directly.
  - With 3 tasks requested, the third waits for a free slot.
- **Out of scope:** routing heuristics and limit awareness (D2).
- **As built (2026-10-20):**
  - **Workspace** (`src-tauri/src/assistant/workspace.rs`): `~/repos/Duck`
    (`Duck.dev` in a debug build) or the folder in Duck's settings. Made on first use
    with `tasks/` and a `CLAUDE.md` (the worker's role and the result contract; an
    edited one is left alone), and registered as the project "Duck" when its first
    worker starts (`port.ensureProject`, once even when workers start together).
    - **A git repo since L1** (`git init -b main` on its first change; memory and
      config are committed, see L1 and L4).
    - **The allow list isn't in the workspace's `.claude/settings.json`** but in a
      per-worker settings file in app data (`duck-sessions[.dev]/workers/
      <instance>.json`, passed with `--settings`), so a worker can't rewrite its own
      permissions. Rules are absolute (`Read/Edit/Write(//c/…/Duck/**)`), plus
      `WebSearch`, `WebFetch`, and for a browser task X0's Firefox tools.
  - **Launch flags:** a worker is registered by instance id (`worker_sessions`,
    main-DB migration v15) in `startNewSession`'s `beforeLaunch`, and `pty_spawn` adds
    `workspace::launch_args` at every launch and resume: `--effort`,
    `--permission-mode dontAsk`, `--settings <file>`, and for research / writing /
    analysis `--strict-mcp-config --mcp-config <no servers>`. The model goes through
    M1's `instances.model`.
    - Checked with the CLI first (Haiku, `-p`): `permissionMode: dontAsk`, no MCP
      servers, a write in the workspace allowed, and a write one folder up refused
      ("denied because Claude Code is running in don't ask mode").
    - **No `effort` column or picker** on instances: effort is a worker's launch flag
      only.
    - A worker's own mode wins over a picked one, as for drafting sessions.
  - **Code tasks** run in the target project's own worktree (`worktree: true`), in the
    project's own mode (so T2 judges their prompts), with the user's MCP servers, and
    `--add-dir <task folder>` plus an allow rule for that folder only. Remote projects
    are refused.
  - **Pre-trust:** no write to `~/.claude.json`. `deliverWhenReady` takes
    `trustFolder`, which picks the dialog's "Yes, I trust this folder" by its words
    (Claude Code has drawn it with Yes first and with No first). Only Duck's workspace
    asks for it.
  - **Background start:** a worker doesn't switch your project or take the focus.
    `openConsole(…, {background})` opens it unfocused, and `BackgroundConsoles` (mounted
    in `App.tsx`) holds its terminal off screen until it's running, since the dock only
    mounts the shown project's consoles. It docks normally when you open the project.
    A follow-up to a worker whose console isn't running starts it the same way.
  - **Tasks** (`src/assistant/tasks.ts`, `createTaskManager`): records in
    `assistant_tasks` (duck.db, JSON). States: queued, running, done, blocked,
    needs_decision, failed, closed.
    - **Concurrency:** `maxWorkers` (setting, default 3, up to 5; raised from the
      planned 2 on 2026-10-20: ~430 MB per worker). A start takes its slot before its
      first await, so tasks asked for together start side by side, and the rest queue
      in order.
    - **Turn end:** a fresh `result.json` (written after the run began, valid against
      `{status, headline, question?}`) settles the task. Otherwise one nudge prompt,
      then the last reply (`port.lastResponse`) stands in (`resultFrom: "reply"`). A
      session that ends without a result fails the task.
    - **Reporting:** every outcome goes to the asking thread as a
      `<workbench_event>`. A worker waiting on a prompt is reported once per prompt.
      Reports drop the worker's own trailing full stop.
    - **Follow-up:** the same session, the task back to running, and only a result
      newer than the follow-up counts.
    - **After a restart:** a task that was running is settled from its result files,
      or failed with a word on how to go on (its console went with the app).
  - **Tools** (`src/assistant/tools/tasks.ts`): `run_task(title, brief, kind, tier,
    project?, model?, effort?)` (reversible; posts the task card), `task_status(task,
    progress?)` (with `progress`, the start of the latest reply rather than a Haiku
    summary), `task_followup`, `task_close`, `list_tasks`. Tasks are named by id or
    exact title. The tier phrases ("quick", "thoroughly", «это важно») are in
    `run_task`'s description, and the system prompt has one line on offloading.
  - **Ownership:** no `owner` column. `state/duckOwned.ts` holds instance → task,
    filled by the task manager (and again from the records at start). It drives the
    card's "duck ·" mark, keeps `notifications.ts` quiet (needs-you, escalation,
    stuck and done), and drops the "shared" warning (workers share the workspace by
    design). Closing a task gives the session back to you.
  - **UI:** the task card in the thread (state, `model · effort`, elapsed time, the
    headline, "open console", "close"); the `tasks` event and `task.close` message in
    the protocol; settings for workers at once, the workspace and each tier's model
    and effort. `list_sessions` now reports each session's permission mode and
    `workerTask` (M4's leftover).
  - **Verified:**
    - 19 vitest cases (task manager and tools; 368 in all) and 2 for the trust
      dialog; 6 Rust tests (222 in all). tsc, eslint and clippy are clean.
    - **Live in the dev app:** "research how other Tauri apps do auto-update and
      recommend one" ran as a Sonnet `medium` worker with the planned flags, without
      leaving your project. It finished in 1m 14s, and Duck announced the headline
      unprompted. Duck's own turns cost $0.039; the research ran on the subscription.
      A follow-up went into the same session and updated the result. Three haikus asked
      for at once: two ran together and the third started the moment one finished
      (that run had a limit of 2; the default is now 3). The
      cards kept their "duck ·" mark after a restart, and the card's "close" worked.
  - **Not verified live:** that a worker's done or needs-you raises no toast (the
    path is the same check as `watching()`); a code task; a browser task.

- **Tidying up (added 2026-10-20).** Finished workers used to stay running, and their
  cards stayed on the rail, until a `task_close`. Now `tasks.tidy()` runs every minute:
  - **Idle stop.** A finished task's worker process is stopped once it has been idle for
    `workerIdleStopMinutes` (default 30). Idle counts from the later of the result and
    the session's last activity, and only between turns. A follow-up resumes its session.
  - **Close.** After `closeFinishedHours` (default 24) the task is closed and its session
    leaves the rail (`killSession`). A worktree's session stays on the rail rather than
    strand the worktree. The folder, result and transcript stay, and the tasks view
    still lists the task.
  - Blocked and needs-a-decision tasks are never touched: they wait on you.
  - Both waits are in the settings' workers tab, with "never" for each.
  - Verified: 3 vitest cases (460 in all).

#### Step D2 — Offload routing, subscription-limit awareness, Duck as the worker's user

- **Goal:** Duck decides on its own when to offload, respects your subscription limits, and
  handles its workers' questions.
- **Depends on:** D1, W3, T2.
- **Build:**
  - **Routing rules** in the system prompt (§Design → Offloading), with 8–10 examples
    measured in X0: what Duck does itself vs `haiku_task` vs `run_task`. A
    "do it here" / "send it to a session" phrase overrides.
  - **Tier choice:** rules and examples for standard / involved / serious, plus the phrase
    overrides. The chosen tier is shown on the task card, with an "upgrade and re-run"
    action.
  - **Limit awareness:** before `run_task`, read `usage_limits`.
    - Under the thresholds (5-hour < 70%, weekly < 80%; agreed 2026-10-18): run a session
      worker.
    - Over them: **automatically run an API worker** (`src/assistant/apiWorker.ts`).
      - The same brief, tier and result contract; it writes the same `result.md` /
        `result.json` into the task folder, so the rest of the flow doesn't care.
      - It runs as a Sonnet 5.5 sub-loop with web tools at the tier's effort (Opus 5.5 for
        serious), `x-wb-purpose: api-worker`.
      - The card is labelled "API · over subscription limit · $0.18".
    - It is subject to Duck's API soft limit and cap like everything else; if those are hit
      too, the task queues until the window resets.
  - **Duck as the worker's user:**
    - A worker's `AskUserQuestion` (pendingChoice `question`) in a Duck-owned session is
      answered by Duck from the thread's context, through `choose` (`remoteActions.ts`), and
      logged in the task card ("Duck answered: Postgres, because you said earlier…").
    - If the brief or the conversation doesn't settle it, Duck asks you, and relays your
      answer.
    - Plan approvals in workers follow T3's plan review.
  - **Results archive:** a "Tasks" list in the drawer (title, model, duration, headline),
    opening `result.md` in the editor panel. An optional "save to project notes" per result.
- **Done when:**
  - Asked for a heavy comparison, Duck picks `run_task` without being told.
  - A one-URL question stays on the API.
  - With `usage_limits` forced to 85% weekly, the task runs as an API worker, labelled with
    its cost, and produces the same result files.
  - "Compare X and Y" picks standard, "thoroughly compare…" picks involved, and "this
    decides our architecture, think it through" picks serious (Opus).
  - A worker's clarifying question is answered by Duck with a logged reason.
- **Out of scope:** session-backed conversation (D3).
- **As built (2026-10-20):**
  - **Routing:** the system prompt's one offloading line became the rules (what
    Duck does itself, what goes to `run_task`), the "do it here" / "use a worker"
    overrides, and ten examples with their kind and tier (`prompt.ts`; the prefix
    is re-billed once). Since M2 and B1 the rules also send reading more than a
    screenful to `haiku_task`, and a quick lookup (a fact, one page, a shared link) to
    Duck's own `web_search` / `web_fetch`; **anything needing more of the web
    (comparing sources, many pages, a report) goes to a worker**.
  - **Tiers:** the card shows `model · effort (tier)` and offers "re-run involved /
    serious". That is `tasks.rerun` and the tool `task_rerun`: a **new task** from
    the stored brief (`Task.brief`) at the next tier, closing the old one. Not a
    follow-up in the same session as planned: a session's effort is a launch flag.
  - **Limits** (`tasks.ts` `route`, at the moment a task takes its slot): the
    5-hour window at 70% or the week at 80% (`LIMITS`) makes it an **API worker**
    (`apiWorker.ts`):
    - The tier's model (`sonnet` → `claude-sonnet-5-5`, `opus` → `claude-opus-5-5`)
      at the tier's effort, adaptive thinking, `fallbacks: "default"`, the server's
      `web_search_20260209` / `web_fetch_20260209` (the basic versions for Haiku),
      and one client tool, `submit_result {status, headline, question, markdown}`
      (strict). `pause_turn` is sent back as it is; a text answer gets one reminder,
      then stands as the result; at most 12 rounds. Streamed, `x-wb-purpose:
      api-worker`.
    - The result goes into `result.md` / `result.json` (new command
      `assistant_task_write_result`, task folders only). Its cost is estimated from
      each reply's usage with a small price table mirroring `usage.rs` (the ledger
      stays the record) and shown on the card: "API · sonnet · high (involved) · 2m ·
      $0.18", with the reason under it.
    - A follow-up re-runs it with the brief, the previous `result.md` and the
      follow-up. Closing aborts it.
    - **Code tasks keep their session** (an API worker has no files to work on), and
      the thread is told why.
    - Past Duck's API soft limit (or the cap) as well, the task **waits** in the
      queue (`notBefore`): the latest reset of the windows that are over, but read
      again within 15 minutes. The thread is told once.
  - **Duck as the worker's user:** a worker's question goes to its thread with the
    options and the instruction to answer it when the brief or the conversation
    settles it, otherwise to ask you and pass on your answer. `answer_choice` is
    `reversible` for a question in a Duck worker (no card) and takes a `reason`; each
    answer is kept on the task (`Task.answers`) and shown on its card. Questions the
    app can't answer (several, multi-select) and plan approvals go to you, with a word
    on why. T3's delegated answers and plan reviews leave Duck's workers to this
    path (Duck is their user).
  - **Tasks view** in the drawer (the header's "tasks · N"): every task with its
    state, worker, time, cost and headline; "open result" (in the editor of the
    worker's project, the workspace's, or yours, with the preview on), "save to
    <project> notes" (the project you're in), console, its thread, re-run and close.
  - **Verified:** 33 new vitest cases (426 in all) and one Rust test (226 in all);
    tsc, eslint and clippy are clean.
  - **Not verified live:** the done-when's behaviour in the app: that Duck routes
    the examples as written, an API worker run end to end (forcing the limits needs
    a session to report 85%), and a worker's question answered by Duck.

#### Step D3 — Session-backed thinking modes (experiment)

- **Goal:** Find out whether rubber duck and deep chat can run their *thinking* in a session
  too, with Duck relaying voice and text, so long conversations also cost no API.
- **Depends on:** D1, S1, V4.
- **Build:**
  - A mode flag `backend: api | session` on S1 modes.
  - With `session`, the mode's thread is bound to a dedicated worker session (Sonnet or Opus;
    workspace `conversations/`).
    - Each user turn is pasted as a prompt.
    - The reply is read from the transcript on `done` (`readLastResponse`) and spoken.
  - Duck stays in the loop only for app actions it notices in the reply ("want me to start
    that?").
  - Measure the time from end of speech to the start of the spoken reply, and subscription
    usage per hour, against the API version.
- **Done when:** a 15-minute session-backed rubber duck runs end to end, the numbers are in
  As built, and you've decided whether to keep it as an option, make it the default, or drop
  it.
- **Out of scope:** making it the default before the measurements.
- **As built (2026-10-22):**
  - **On M3's brain, not a worker session** (changed from the Build). The plan was a
    worker console with each turn pasted in and the reply read off the transcript on
    `done`. M3 has since given Duck a headless Claude Code per thread: stream-json, its
    session kept, and Duck's tools over MCP. A mode that thinks on the subscription
    uses that. So:
    - the reply streams and is spoken a sentence at a time, as on the API, instead of
      waiting for `done`;
    - the mode's own tools work there, through the same trust gate. "Duck stays in the
      loop for app actions" needs nothing new: a request to act goes to `switch_mode`
      as in any chat or duck thread;
    - it runs in `<workspace>/brain` like M3's, not `conversations/`.
  - **The flag** (`modes.ts`):
    - `Mode.backend: "api" | "session"`, with `thinksOnSession(mode, sessionModes)`.
    - The built-in chat and duck are set in Settings → sessions, "Think on your
      subscription (experiment): rubber duck, chat, on Sonnet / Opus" (`sessionModes`,
      `sessionModel`; both off, Sonnet, by default).
    - Your own modes set it with `backend: session` in the skill.
    - The assistant is never moved by it: M3's `brainPolicy` decides that.
  - **The policy** (`brain/policy.ts`). Such a thread goes to the subscription whatever
    the API budget.
    - It's back on the API while the 5-hour window is at 70% or the weekly one at 80%:
      "Back on the API: this mode thinks on your subscription, but it's busy (its
      5-hour limit is at 75%)."
    - `brainPolicy: "api"` still pins everything to the API.
    - Its first turn there gets the card "Now answering on your subscription: this
      mode is set to think there."
  - **The process.**
    - `brain_spawn` takes a `model` (`sonnet` or `opus`).
    - The thread's brain runs at the mode's effort (the duck `high`, a chat `medium`)
      instead of M3's fixed `medium`.
    - Its prompt says it's there by choice, not for want of credits.
    - A brain running with other options (the model changed in the settings) is
      restarted on the next turn, resuming its session.
  - **The numbers** (`timings.ts`, table `turn_timings`). Every turn you start is timed
    from its start to the first words, the first sentence and the end.
    - **Where a spoken turn starts.** A spoken turn starts with V4's provisional turn,
      about when you stopped talking. The first sentence is where the voice starts
      speaking. The transcript before and the speech after are the same on either
      brain, so this is the part that differs.
    - **What else a row records.** An API turn carries its cost. Every turn carries the
      5-hour window before and after.
    - **"how they compare"** (under the setting) gives, per mode, brain and model for
      the past 30 days:
      - the medians;
      - $ an hour on the API;
      - the 5-hour window's % an hour on the subscription.
      The rates count only conversations of 5 minutes or more (turns at most 10 minutes
      apart), and a window reset leaves that conversation out of the rate.
  - **Tests:**
    - the policy for such a mode, and the spawn options;
    - a duck thread on Opus at high effort while an assistant thread stays on the API,
      and the duck back on the API when the subscription is busy;
    - the brain's prompt, the skill field and the settings;
    - the clock: a spoken turn on the subscription, only your own turns, the cost, a
      queued turn;
    - the readout's medians and rates;
    - Rust: the table and its pruning.
    - **Results:** vitest 784 and cargo 324. tsc is clean; eslint and clippy show only
      the existing warnings.
  - **Not done yet** (the done-when needs you):
    - a 15-minute session-backed rubber duck, end to end;
    - its numbers against the API's (from "how they compare");
    - the decision: keep it as an option, make it the default, or drop it.

#### Step D4 — Headless workers over stream-json

- **Goal:** Duck's workers run without a terminal: Claude Code speaking its structured
  protocol (`claude -p --input-format stream-json --output-format stream-json`, as the
  Agent SDK does), so Duck sends messages, sees every event, answers permission
  requests as data and interrupts cleanly. No screen reading and no timing guesses.
  Asked for on 2026-10-20 with W6 and T4.
- **Depends on:** D1, D2; shares the stream-json process code with M3.
- **Build:**
  - **A worker kind of session** with no PTY: a backend process per worker, its
    stdin/stdout framed as stream-json; events go to the webview as they arrive. The
    session id, the transcript file and the hooks stay as for any session, so the
    status engine, summaries (W3) and the trust log keep working.
  - **The transcript view is its console:** the drawer's "open console" opens the
    transcript view (it already renders transcripts), with its composer sending
    through the protocol. A "take over" turns it into a normal terminal session
    (`--resume` in a PTY) when you want the TUI.
  - **Permissions as data:** `--permission-prompt-tool` (a tool on Duck's MCP server,
    M3) or the protocol's own permission requests go to the trust watcher; no menu,
    no keys.
  - **Delivery:** follow-ups are messages on stdin, taken when Claude Code says so;
    `interrupt` is a protocol message. `promptOutbox` is not needed for them.
  - The worker's flags (effort, allow list, MCP, `--add-dir`) carry over from D1.
- **Check first:** which slash commands work headless (`/compact` at least), whether
  `--resume` with stream-json keeps the conversation, and what a long run costs in
  memory against a PTY session.
- **Key files:** `src-tauri/src/assistant/` (a worker process module), `src/assistant/tasks.ts`,
  the transcript view.
- **Done when:** a research task and a code task run headless end to end, a follow-up and
  an interrupt work, a permission request is answered without a menu, and "take over"
  opens the same conversation in a terminal.
- **Out of scope:** your own sessions (they stay terminals: you use slash commands and
  the full TUI).
- **Check first, done (2026-10-20, Claude Code 2.1.304, scratch harness on Haiku):**
  - `claude -p --input-format stream-json --output-format stream-json --verbose
    --permission-prompt-tool stdio`, after an `initialize` control request:
    - Anything that would prompt arrives as a `can_use_tool` control request.
    - Allow (`updatedInput`) and deny (`message`, which reaches the model as the
      tool's error) both work.
    - `AskUserQuestion` is answered by allowing it with `updatedInput.answers`
      (`{question: label}`).
  - **Hooks fire headless** (`UserPromptSubmit`, `PreToolUse`, `PermissionRequest`,
    `PostToolUse`, `Stop`, `SessionEnd`). `SessionStart` and `Notification` don't.
  - The `PermissionRequest` hook and `can_use_tool` race:
    - A hook decision makes the CLI cancel the request (`control_cancel_request`).
    - An empty hook reply leaves the request to the host.
    - So T4's hold and the trust watcher work unchanged.
  - A user message between turns starts the next turn; each turn ends in a `result`.
  - The `interrupt` control request stops generation or a foreground tool (the tool
    is killed and the turn ends `error_during_execution`). The session takes the next
    message as usual.
  - `/compact` (the `status: compacting` messages, `compact_boundary`) and `/cost` work
    as messages.
  - `--resume <id>` with stream-json keeps the conversation and the session id.
  - Memory: about 280–300 MB per headless process, against 260–460 MB for the TUI
    sessions that were running.
- **As built (2026-10-20):**
  - **The process** (`src-tauri/src/assistant/headless.rs`, `HeadlessManager`): one
    `claude -p` per instance, with no window.
    - It launches with the arguments its terminal would have. The model, mode and
      worker flags moved out of `pty_spawn` into `pty::session_args`, which both use.
    - It carries `WORKBENCH_INSTANCE_ID`. Its session id is mapped in `PtyManager`
      (`register_session`), so hooks, the transcript stream and summaries treat it as
      any session.
    - On start it sends `initialize`, then the first prompt.
    - Its stdout's control requests, cancels, results and `system` messages are
      forwarded to the webview as `headless-event`. The conversation comes from the
      transcript, as for a terminal.
    - A process that ends on its own emits `headless-exited` with its last stderr
      lines. Every worker is stopped when the app quits.
    - Commands: `headless_spawn`, `headless_send`, `headless_interrupt`,
      `headless_answer`, `headless_kill`.
  - **The console** (`state/headless.ts`, `state/headlessFlag.ts`): a console opened for
    an instance flagged headless has `headless: true`.
    - Its process follows the console: started when it opens (taking the launch
      prompt), stopped when it closes. Each instance's backend calls are chained, so a
      relaunch's stop and start can't pass each other.
    - `ConsolePanel` shows it as the transcript view, with no terminal or view toggle,
      "starting the worker" while it starts, and a **take over** button.
    - Take over stops the process and resumes the same session in a terminal
      (`resumeConsole` with its id).
    - A dead worker shows its exit and an "open in a terminal" button.
    - `BackgroundConsoles` doesn't mount it, and it can't be torn off.
  - **What isn't a hook is made up for the status engine:** `SessionStart` when the
    process is up, `Stop` on a `result` if the card still says working, `PreCompact` /
    `PostCompact` from the `status` messages, and `SessionEnd` when the process dies.
  - **Delivery:** `submitToTerminal` (so the composer, the queue, the outbox and the
    phone) sends a headless worker's prompt as a protocol message.
    - The outbox hands it any first prompt at launch (no command-line length limit, no
      trust dialog), sends later ones as messages, and waits on the same
      `UserPromptSubmit` signal.
    - Interrupts go through one `interruptSession` (composer, phone, Duck's port).
    - Slash commands whose menu exists only in the TUI are refused in the composer
      with "take the worker over first".
  - **Answers:** `can_use_tool` requests are kept per instance and dropped when
    cancelled.
    - A card's or Duck's answer takes T4's hold first, as before. When there is none,
      `answerHeadless` sends it over the protocol:
      - a permission: allow with its input;
      - a question: its option's label (or typed text) in `answers`;
      - a denial: `interrupt: true`, which ends the turn as Esc does.
    - No keys are sent to a headless worker. A plan's card offers "Yes, go ahead with
      the plan" (a plain allow), since there is no menu to read.
    - Duck's `read_screen` / `press_keys` refuse a headless worker with a pointer to
      `answer_choice`.
  - **Tasks:** `headlessWorkers` (Duck settings, on by default). A session worker starts
    headless and its task records `headless`. After a restart a follow-up relaunches it
    headless with `--resume`. Closing a task hands the session back as a terminal one.
  - **Verified:** 10 new vitest cases (436 in all) covering:
    - the process following its console, with its launch prompt;
    - a question, typed text, a permission and a denial answered over the protocol;
    - a cancelled request;
    - the turn's end and the process's death;
    - a plan's approval;
    - take-over;
    - outbox delivery;
    - the phone's actions;
    - the setting.

    One Rust test (227 in all). tsc, eslint and clippy are clean.
  - **Not verified live:** the done-when in the app: a research task and a code task
    headless end to end, a follow-up, an interrupt, a permission answered without a
    menu, and take over.
  - **Known gaps:**
    - An image pasted into a headless worker's composer goes as its path text.
    - A worker taken over and then relaunched after a restart is headless again: the
      task's flag isn't cleared by a take-over.
    - The protocol's `rate_limit_event` is not read yet (M3 plans to).

### Track L — Learning & self-development

Done (L1, L2, L3, L4). Its steps, with their As built notes, are in [archive/assistant-plan-done.md](archive/assistant-plan-done.md#track-l--learning--self-development).

### Track P — Plan autopilot

Done (P1, P2). Its steps, with their As built notes, are in [archive/assistant-plan-done.md](archive/assistant-plan-done.md#track-p--plan-autopilot).

### Track T — Trust

Done (T1, T2, T3, T4). Its steps, with their As built notes, are in [archive/assistant-plan-done.md](archive/assistant-plan-done.md#track-t--trust).

### Track H — Everyday and home

#### Step H1 — Host-bound tools

- **Goal:** A tool can run on the machine it acts on (the PC, the phone), not only in the
  main webview.
- **Depends on:** W2, R1 (the WebSocket a remote host connects over).
- **Build:**
  - `defineTool` gains `host: 'workbench' | 'pc' | 'phone' | 'any'` (default
    `workbench`). The registry keeps a host tool's schema and `trust` in the engine and
    only its `run` on the host.
  - Protocol: `hello {host, tools, version}` from a host; `device.call {id, tool, input}`
    down, `device.result {id, ok, output}` up. The desktop's `pc` tools use the
    in-process transport; the phone's use R1's socket.
  - Host tools are deferred (`defer_loading`, tool search), so the fixed prefix doesn't
    grow and doesn't change with what's connected. A call to a missing host or tool
    fails at once with a plain reason ("the phone isn't connected").
  - Timeouts and stops as for any tool: a call left unanswered is an `is_error` result,
    and a stop sends `device.cancel {id}`.
  - Trust: the gate runs in the engine with the engine's facts; a host only runs what it
    was sent, and refuses a tool it didn't announce.
- **Key files:** `src/assistant/tools/registry.ts`, `src/assistant/protocol.ts`,
  `src/assistant/engine.ts`, `src/assistant/hosts.ts` (new).
- **Done when:** a fake host over a scripted WS client announces a tool, runs a call and
  answers; a stop cancels a running call; a call while the host is away fails cleanly; the
  request's tool list is byte-identical with and without the host connected.
- **Out of scope:** the real phone host (H5), waking the PC (H6).
- **As built (2026-10-23):**
  - **`src/assistant/hosts.ts`** holds the connected hosts. `call` sends `device.call`,
    settles on `device.result`, and sends `device.cancel` when the turn's signal aborts.
    That covers a stop and the tool's own timeout, because `runTool` already aborts on
    both. A missing host or tool fails at once ("the phone isn't connected", "the phone
    doesn't offer X"). A host that closes fails its open calls ("the phone
    disconnected"), and so does one that reconnects. `serveHost` is the host's side:
    it refuses a tool it didn't announce, and doesn't start a call cancelled before it
    began.
  - **A host tool has no `run` in the engine.** `defineTool` with `host: "pc" | "phone"`
    supplies one that goes through `ctx.hosts`, and refuses a `run` given anyway. The
    registry defers every such tool on its own, so `DEFERRED` doesn't list them.
  - **Of what a host announces, only the engine's tools for that host count.** A host
    can't add a tool, and can't take one that's declared for the other host.
  - **The phone's socket only takes `phone` as a host.** The bridge routes `hello` and
    `device.result` before the phone-message check. A `hello` claiming `pc` is refused,
    so a paired phone can't take over the desktop's tools. `pc` is the desktop's own, in
    process (`connectLocal` in `index.ts`); its tools came with H2. No Rust change was
    needed: the server already relays every frame that isn't `conv.*`.
  - **The scripted host is the bridge with a fake link.** The engine tests check four
    things: a call while the phone is away fails, a call after `hello` runs and
    answers, a stop sends `device.cancel`, and closing the socket fails the open call.
    Every request's `tools` serializes the same whether the host is connected or not.

#### Step H2 — PC tools: Steam, media keys, weather

- **Goal:** "Launch Hades", "what have I been playing?", "pause the music", "is it going
  to rain?".
- **Depends on:** W2 (H1 for the `pc` host tag; before H1 these run as `workbench`
  tools and move over unchanged).
- **Build:**
  - **Steam** (Rust, `src-tauri/src/assistant/steam.rs`): find Steam from the registry
    (`HKCU\Software\Valve\Steam\SteamPath`), parse `libraryfolders.vdf` and the
    `appmanifest_*.acf` files (installed games, size, last played). Tools:
    `steam_library` (read), `steam_launch` and `steam_install` (reversible; open
    `steam://rungameid/<id>` / `steam://install/<id>`), the game named by fuzzy match with
    the choices on a miss. An optional Steam Web API key (`duck/steam-api-key`) adds
    `steam_activity` (playtime, recently played, achievements, friends online).
  - **Media keys** (Rust, the `windows` crate's
    `GlobalSystemMediaTransportControlsSessionManager`): `media_now_playing` (read),
    `media_control` (play, pause, next, previous; reversible), across whatever app plays.
  - **`open_on_pc`**: a URL in the default browser (reversible; `http(s)` and `steam://`
    only).
  - **`weather`** (`any`): Open-Meteo, no key; the place from a pref, or named.
- **Key files:** `src-tauri/src/assistant/steam.rs`, `src-tauri/src/assistant/media.rs`,
  `src/assistant/tools/pc.ts`.
- **Done when:** a game launches and another starts installing by name; "what's playing"
  names a YouTube Music tab in the browser, and pause pauses it; the weather answers for
  home and for a named city.
- **Out of scope:** Steam store prices and wishlists, Big Picture.
- **As built (2026-10-23):**
  - **`tools/pc.ts`** declares the `pc` host's tools (deferred): `steam_library`,
    `steam_launch`, `steam_install`, `steam_activity`, `media_now_playing`,
    `media_control`, `open_on_pc`. Their handlers (`pcHandlers`) are served in process
    from `index.ts` over `ipc/pc.ts`, and re-check their input against the schema, as a
    host does.
  - **Steam** (`steam.rs`): a small KeyValues parser; the libraries from
    `libraryfolders.vdf`, the games from their manifests. An installed game is found
    by `rankGames` (the name's start, every word, an acronym, a typo, roman numerals as
    digits); a game to install, by the store's search, which needs no key. A weak or
    close match returns up to five choices with their app ids instead of guessing
    ("hades" picks Hades over Hades II; "dark souls" asks).
  - **`steam_activity`** is always declared, so the tool list doesn't depend on a
    key. Without `duck/steam-api-key` it says how to store one. The account is the
    one that last signed in (`config/loginusers.vdf`). The key is kept out of errors
    (`without_url`).
  - **Media** (`media.rs`, the `windows` crate's `Media_Control`): every app's
    session, with its title, artist and state. A control goes to the session that
    plays, else to the current one. A browser is named from its AppUserModelID
    (Firefox's is a hash).
  - **`open_on_pc`** opens http(s), and only Steam's `rungameid`, `install` and
    `store` links with a numeric id. Other `steam://` links can pass arguments to a
    game, so they're refused.
  - **`weather`** (`tools/weather.ts`, `any`, deferred): Open-Meteo geocoding and
    forecast from the engine's `fetch`. "Portland, Oregon" picks by region or country.
    Without a place it uses the new `home` setting (Home, on the drawer tab).
  - Checked by hand on this PC (ignored tests): the real Steam library reads, and the
    media sessions answer. The done-when's voice trials wait for the user.

#### Step H3 — Music and video

- **Goal:** "Play Bohemian Rhapsody", "play some lo-fi on the PC", "put on that video about
  …".
- **Depends on:** H2; H5 for playing on the phone.
- **Build:**
  - A `MusicProvider` interface (`search`, `play(item, device)`); the first provider is
    **YouTube Music**: search through the YouTube Data API (`duck/youtube-api-key`; music
    category, top results with title, artist and length), play by opening
    `music.youtube.com/watch?v=<id>` on the target.
  - Tools: `play_music {query, on: phone | pc}` (reversible; the top match, or the choices
    when the match is weak), `find_video {query}` (read), `play_video {id, on}`.
  - Where it plays: `phone` when the request came from the phone, else `pc`; said aloud
    overrides it.
  - After it starts, pause, skip and "what's this" are the media tools (H2 on the PC, H5
    on the phone).
  - **Spotify** stays a second provider, written only if you switch (Web API with PKCE,
    refresh token in the keychain, Connect devices, Premium for playback).
- **Key files:** `src/assistant/music/`, `src/assistant/tools/media.ts`.
- **Done when:** a song asked for by name plays in YouTube Music on the PC and on the
  phone; a video plays on the named device; the day's quota use is in the spend line's
  details.
- **Out of scope:** your YouTube Music library and playlists (no official API).
- **As built (2026-10-23):**
  - **`music/provider.ts`**: the `MusicProvider` interface is `search(query, kind)`
    and `play(item, device, open)`. `open` opens a link on a device, so YouTube Music
    plays by opening a link; Spotify would ignore it and play through its own API.
    `pickItem` takes the first result, in YouTube's order, that names at least 60%
    of the query's words (filler like "play some" is left out; "lo-fi" finds
    "lofi"). A weaker match returns up to five choices with their ids.
  - **`music/youtube.ts`** (the provider) keeps a search for an hour, so "play that
    again" costs no quota. It opens `music.youtube.com/watch?v=<id>` for a song and
    `www.youtube.com/watch?v=<id>` for a video, and only for an 11-character id.
  - **Search** (`youtube.rs`) runs in Rust, so `duck/youtube-api-key` never reaches
    the webview: `search.list` (100 units, the Music category for songs) for the ids,
    then `videos.list` (1 unit) for plain titles, the channel ("Queen - Topic" →
    "Queen") and the length. A used-up quota is said as such.
  - **Quota:** every search records 101 units in a new `assistant_quota` table.
    `Spend.youtubeUnitsToday` puts the day's use in the spend line's tooltip ("today
    $… · YouTube search 202 of 10,000 free units") and in `duck_spend`. The day is
    local; YouTube's resets at midnight Pacific.
  - **Tools** (`tools/media.ts`, deferred): `play_music {query, id?, on?}`
    (reversible; the extra `id` plays one of the choices), `find_video {query}`
    (read), `play_video {id, on?}` (reversible). They run in the engine and play
    through the device's own host tool over `ctx.hosts`: `open_on_pc` (H2), or
    `open_on_phone`, declared here as a `phone` tool and served by the phone's app
    (H5); with no phone connected a request says "the phone isn't connected".
  - **Where it plays:** `on` when the user names a device, else where their latest
    message came from (the new `ctx.surface`, from `surfaceOf`).
  - **Not tried yet:** no YouTube key is stored on this PC, so no real search has
    run; the tests use a fake search and fake hosts. The done-when's trials wait for
    the key and the user, and on the phone for the app on a real phone (H5 is
    emulator only).

#### Step H8 — Reminders: project and general, with a widget

- **Goal:** "Remind me to rotate the signing key next time I work on Workbench", "remind
  me to call the bank", "remind me on Friday at 10 to send the invoice". A project's
  reminders come up each time you start a new task in that project, and general ones each
  time you start talking to Duck, until you say they're done or dismiss them. Reminders
  with a time are announced when they're due. None of it fills the chat: a small widget
  shows that reminders exist, and Duck can recite them when asked. Asked for on
  2026-10-23.
- **Depends on:** W2 (tools, chips), L1 (Duck's repo and its commits through `gitqueue`),
  V5 (announcements), A5 (which thread a notice goes to).
- **Decided: where reminders live.** In **Duck's repo**, as `reminders.json` at its root
  (`Duck.dev` in a debug build), not in `duck.db`.
  - A reminder is something you asked Duck to remember about your intentions, which is
    the same kind of thing as its memory (L1). It belongs where the memory is: in plain
    files you can read, versioned (one commit per change, so a reminder dismissed by
    mistake comes back from history), backed up by L4's private remote, and carried along
    when Duck moves to the home server (H6) with the repo.
  - `duck.db` is the app's working store. It can be rebuilt or reset, and it isn't backed
    up or synced. A reminder is the one thing you'd least want to lose there.
  - Not in `memory/`: recall (L1's index) and consolidation (L2) would treat reminders
    as facts, merge them and age them. Reminders have a lifecycle (open, done,
    dismissed) that facts don't have.
  - **Only the reminder's facts are committed.** Delivery bookkeeping (when each was last
    mentioned or announced, so it isn't repeated) is in `duck.db` `meta`
    (`reminder_seen:<id>`). It changes often, means nothing in a backup, and would
    otherwise make a commit every time Duck mentions something.
  - JSON rather than Markdown: Duck writes it only through its tools, which keep it valid
    and make the commit. A file edited by hand is re-read and checked on change, like
    `plugins.json`; a broken one is reported and left as it is, never overwritten.
- **Build:**
  - **The record:** `{id, title, details?, project? (id and name), due? (local date-time,
    or a date for "on Friday"), state: open | done | dismissed, created, closed?,
    createdIn? (thread id)}`. The `title` is the short header the widget shows, at most
    about 60 characters; Duck writes it from your words, and the full wording goes in
    `details`. Done and dismissed reminders stay in the file, so you can see what was
    finished; L4's housekeeping can archive old ones.
  - **The store** (`src-tauri/src/assistant/reminders.rs`): read, add, update state,
    with a revision so a stale write is refused (as `plugins_write`). Each change
    commits only `reminders.json`, as `Duck <duck@workbench.local>`, with messages like
    `reminders: added "rotate the signing key" (Workbench)` and `reminders: done "call
    the bank"`. A `notify` watcher reloads a hand edit.
  - **Tools** (`src/assistant/tools/reminders.ts`):
    - `list_reminders(project?, state?)` (read): open ones by default, grouped as due,
      project and general, so "what are my reminders?" and "anything for Backend?" are
      answered from it.
    - `add_reminder(title, details?, project?, due?)` (reversible, with a chip and an
      undo): `due` is parsed by the model into an absolute local time and read back in
      the reply ("Friday 24 Oct, 10:00").
    - `complete_reminder(reminder)` and `dismiss_reminder(reminder)` (reversible, chip
      and undo). A reminder is named by id or by its title.
    - `edit_reminder(reminder, title?, details?, project?, due?)` for "move it to Monday".
  - **Project reminders on a new task:** when a session starts in a project (yours from
    the rail, or Duck's through `create_session` / `run_task`), its open reminders come up:
    - Duck's own start: the tool's result carries the project's open reminder titles, and
      Duck mentions them in its reply in a sentence.
    - Your start from the rail: one notice line in Duck's active thread ("Workbench · 2
      reminders: rotate the signing key; update the changelog"), and the widget blinks.
      There's no model turn for it, so no API cost, and the line goes in once per new
      session, not on every resume or restart.
    - It keeps coming up on every new task until the reminder is done or dismissed.
  - **General reminders when you start talking:** your first message in a new thread, or
    after a quiet spell (no message from you for 30 minutes, a setting), gets the open
    general reminders' titles as a mid-conversation system message (so the cached prefix
    is untouched). Duck mentions them briefly before or after its answer, in one line. The
    system prompt gets one line on how: titles only, at most once per conversation spell,
    and never instead of answering.
  - **Timed reminders:** a scheduler in the engine's host keeps a timer for the next
    due reminder. When one is due, it goes through V5's announcement queue (`level:
    report`): a notice in the active thread, spoken when Speak is on and you're present,
    and the widget's dot pulses. A reminder that came due while the app was closed is
    announced at the next start, marked late. It stays open until done or dismissed,
    and is then treated like a general (or project) one. It's announced once, not
    repeated (repeats and snooze are H4's).
  - **The widget** (`src/panels/Assistant/RemindersBadge.tsx`):
    - A red dot with the count of open reminders, in the upper-left corner of the ASCII
      duck section of the drawer. With the duck hidden, it moves to the upper-left corner
      of the chat. It shows nothing when there are none.
    - Clicking it expands a small list of every open reminder's **title only**: due ones
      first (with the time), then the shown project's, then general. A second click or
      Escape closes it. The full text stays with Duck (`list_reminders`). Done and dismiss
      happen through Duck in this step.
    - It updates live from the store (a `reminders` event in the protocol), so a reminder
      added from the phone or by hand shows at once.
- **Key files:** `src-tauri/src/assistant/reminders.rs`, `src/assistant/reminders.ts` (the
  scheduler and the resurfacing rules), `src/assistant/tools/reminders.ts`,
  `src/panels/Assistant/RemindersBadge.tsx`, `src/assistant/protocol.ts`.
- **Done when:**
  - "Remind me to rotate the signing key when I'm working on Workbench" adds a project
    reminder: `reminders.json` has it and the Duck repo has its commit. Starting a new
    session in Workbench, from the rail and through Duck, brings it up each time, until
    "that's done" closes it.
  - A general reminder is mentioned in one line on your first message of a new thread, and
    again after a quiet spell, not on every message.
  - A reminder due in two minutes is announced in the thread and spoken with Speak on.
    One that came due while the app was closed is announced at the next start, marked
    late.
  - The widget shows the red dot and the right count in the duck's corner, and in the
    chat's corner with the duck hidden. Expanding it lists the titles only, and it updates
    when a reminder is added or closed.
  - "What are my reminders?" gets the open ones from `list_reminders`.
  - A dismissed reminder can be undone from its chip, and a hand-broken
    `reminders.json` is reported, not overwritten.
- **Out of scope:** timers, repeating reminders, snooze, and phone push with actions
  (H4, on this store); location reminders (H5); a calendar mirror.
- **As built (2026-10-23):**
  - **The store** (`reminders.rs`): `reminders.json` at the root of Duck's repo is
    `{"reminders": [...]}`, with the record as planned. A due time is a local
    `2026-10-24T10:00`, or a day (`2026-10-24`), which counts as due at 09:00.
    Fields this version doesn't know (H4's `repeat`) are kept on every write.
    - **Writes:** one, `put(id, before, after)`, replaces, adds or removes one record
      if it is still `before`, else fails with `stale:`. That is the revision check,
      per record rather than per file, so an edit to another reminder doesn't refuse
      this one.
    - **Commits:** each write commits only `reminders.json`, as Duck, through
      `memory::commit`, with messages like `reminders: added "…" (Workbench)`,
      `reminders: done "…"` and `reminders: undo "…"`. Weekly housekeeping also
      commits a hand edit.
    - **A broken file** (it doesn't parse, or a record is bad: two with the same id,
      a due that isn't a date, an empty title) is shown in the widget and by
      `list_reminders`. Nothing is written over it until it's fixed.
    - **The watcher** watches the workspace folder, not the file, because a save
      replaces the file, and emits `duck-reminders-changed`. Delivery bookkeeping is
      `meta` `reminder_seen:<id>` = `{announced: <due>}`.
  - **The engine's side** (`src/assistant/reminders.ts`): the latest read, matching
    a reminder by its id, its title or the words it holds, the timing rules and the
    clock.
    - **What comes up:** a timed reminder comes up (in the notes, the project line and
      Duck's starts) only once it's due; before that, only the widget and the list
      show it.
    - **The clock** keeps one timer for the next reminder, waiting at most an hour.
      Each reminder is announced once for its due, and again if moved to a new time.
  - **Tools** (`tools/reminders.ts`):
    - `list_reminders`, `add_reminder` and `complete_reminder` load up front;
      `dismiss_reminder` and `edit_reminder` are deferred.
    - Each change is a `reminder` notice: a chip with the record's diff and an undo.
      The undo writes `before` back over `after`, and is refused when the reminder
      changed since.
    - `add_reminder` refuses a due in the past, which is usually a misread date,
      and gives the time back ("Saturday 24 Oct, 10:00").
    - A write that meets a stale record reads the file and tries once more.
    - The chat and rubber-duck modes have the tools too (`COMMON_TOOLS`).
  - **Project reminders:**
    - **Duck's starts:** `create_session`, and `run_task` for a code task, return
      the project's open titles with a note to mention them.
    - **Your starts:** a new `onSessionYouStarted` event in the registry (the rail's
      new instance and the phone's new session; Duck's own starts aren't told) puts
      one notice line in the thread. That's the thread the drawer shows, else the
      latest (or a new "Reminders" thread when there is none).
  - **General reminders:**
    - The note is a turn-scoped system message (`clear_at`), after the recall note.
      It comes on your first message in a new thread, and on the first after
      `reminderSpellMinutes` (default 30) without a message from you.
    - **A change from the plan:** the instruction for how to mention them is in the
      note itself, not the system prompt. It costs tokens only when the note is
      there, and it stays even when your workspace has its own system prompt (L3).
  - **Timed reminders** go to V5's announcer at `report`, with a notice ("Reminder:
    …", or "Reminder, late (it was due …): …") and the widget's pulse.
  - **The widget** (`RemindersBadge.tsx`):
    - The red dot shows the count, or "!" for a broken file, and pulses three times
      when a reminder comes up.
    - The list sorts timed first, then the shown project's, then general, then other
      projects'.
    - It follows the `reminders` event, sent on `sync` and after every change.
  - **On the phone**, the PWA shows the chips; its widget is not built.
  - **Not tried yet:** the trials in "Done when" wait for you. The tests cover the
    store, the timing rules, the clock (including a restart and a reminder moved to a
    new time), the tools, and the note through the engine.

#### Step H4 — Duck's reminders and timers

- **Goal:** "Remind me to call the bank tomorrow at 10", "remind me when I get home" (later),
  "10-minute timer", with nothing lost when a device sleeps.
- **Depends on:** W2, H8 (the store, the tools, the scheduler and the widget). Web Push
  from the remote (exists). H5 adds phone delivery.
- **Build** (on H8's store, `reminders.json` in Duck's repo, not a `duck.db` table, as
  first planned here; H8 already announces timed reminders on the desktop and catches up
  on missed ones):
  - The record gains `repeat` (daily, weekdays, weekly, monthly) and `snoozedUntil`; the
    scheduler re-arms a repeating reminder when it's done.
  - Tools (`any`): `snooze_reminder`, and `set_timer {duration, label?}` (a timer is a
    short timed reminder, not committed to the repo: kept in `duck.db`, since it
    matters only for minutes). `add_reminder` takes `repeat`.
  - Delivery, every channel at once: a thread notice, a Web Push to the phone (with Done
    and Snooze actions), and a spoken line when Speak is on (V5). With the phone app
    (H5) the reminder is also handed to the phone as an exact alarm, so it fires with
    the server unreachable.
  - Optional mirror to Google Calendar (later; its own key).
- **Key files:** `src/assistant/reminders.ts`, `src-tauri/src/assistant/reminders.rs`,
  `src-tauri/src/remote/push.rs`.
- **Done when:** a reminder set from the drawer arrives on the phone as a push on time;
  one due while the app was closed arrives at the next start, marked late; Snooze from
  the notification moves it.
- **Out of scope:** location reminders (need the phone app's geofencing; a follow-up to
  H5).
- **As built (2026-10-23):**
  - **The record** (`reminders.rs`) gains `repeat` (daily, weekdays, weekly, monthly)
    and `snoozedUntil` (a local time). A repeat needs a due; a snooze needs a time.
  - **Repeats:** one record, whose `due` is the occurrence not yet done. Done moves
    `due` to the next occurrence after now (commit: `reminders: done "…", next
    Monday 26 Oct, 15:30`); dismissed ends it. Monthly keeps the due's day, clamped
    to a short month (31 Jan, 28 Feb, then 28th onwards once done in February).
    - **A change from the plan:** "the scheduler re-arms it when it's done" became
      "each later occurrence is announced whether or not it was done". A daily
      reminder you never tap Done on still comes up each day, and the clock never
      writes the file, so there's no commit a day.
  - **Snooze** sets `snoozedUntil`, when it comes up and is announced instead. A new
    due, or done, clears it. A repeat's later occurrence wins over an old snooze.
  - **Tools:** `add_reminder` and `edit_reminder` take `repeat` (null stops it).
    `snooze_reminder(reminder, for? | until?)` defaults to 10 minutes. `set_timer
    (duration, label?)` takes "10m", "1h30m", "90s" or "8 minutes", up to a day.
    `cancel_timer(timer?)` was added, since a timer you can't stop is a nuisance.
    `list_reminders` also lists running timers with what's left. The new tools and the
    H8 ones are `host: "any"`; `snooze_reminder` and `cancel_timer` are deferred.
  - **Timers** are `duck.db` `meta` rows (`duck_timer:<id>`), not committed. The
    clock rings each once and drops it. One that ran out while the app was closed
    rings at the next start, marked late. Its line goes to the thread it was set in.
  - **Delivery, every channel at once:** a notice, the announcer (spoken with Speak
    on), the widget's pulse, and a Web Push to the phones (`⏰ title`; the body says
    late, the details and the repeat).
    - **The buttons:** the service worker can't sign in (the token is in the page's
      storage, and with a device key a token alone opens nothing). So the push
      carries a one-use token (`meta` `reminder_action:<token>`, good for a day)
      that Done and Snooze post to `POST /api/reminders/action`. It can only close
      or snooze that one reminder.
    - The desktop then makes the same change Duck's tools make, with a chip and an
      undo in the thread. Snooze from the notification is 10 minutes. When the post
      fails, the phone shows "Not marked done" (or "Not snoozed") with why.
    - A timer's push has no buttons.
  - **Not built:** the calendar mirror and timers in the widget. Phone alarms that
    fire with the server unreachable came with H5 (`ReminderAlarms.kt`).
  - **Not tried yet:** the trials in "Done when" wait for you. The tests cover the
    next-occurrence rules and durations; the clock with a repeat left undone, a snooze
    and timers (one late); the tools; the push token (one use, a day, unknown ones
    refused).

#### Step H5 — The phone as a host (with R4)

- **Goal:** Duck does on the phone what a default assistant does.
- **Depends on:** H1, R4 (built together: R4 adds a host role to the app).
- **Build** (Kotlin plugin, `phone` tools):
  - **Clock:** `set_timer`, `set_alarm`, `show_alarms` (`AlarmClock` intents,
    `EXTRA_SKIP_UI`).
  - **Reminders:** the app takes H4's reminders as exact `AlarmManager` alarms
    (`USE_EXACT_ALARM`) and shows them as notifications with Done and Snooze.
  - **Media:** `phone_media_now_playing`, `phone_media_control` over `MediaSessionManager`.
  - **Notifications:** `NotificationListenerService`; `list_notifications` (read; text
    wrapped as untrusted), `reply_to_notification` (consequential; through the
    notification's own reply action).
  - **Calls, SMS, contacts:** `call`, `send_sms` (consequential; floor entries so they
    always ask), `find_contact` (read).
  - **Small things:** `flashlight`, `do_not_disturb`, `volume`, `navigate_to`, `open_app`,
    `open_url`.
  - **Screen context:** when Duck is summoned with the assistant gesture, the session's
    screen text and screenshot go with the first message ("what's this?").
  - **Fast path:** timers, alarms, flashlight and media commands parsed on the phone
    before any model, so they work with the server unreachable.
  - Each permission is asked for when its first tool is used, not at install.
- **Key files:** `duck-android/` (the R4 app), its Kotlin plugin.
- **Done when:** by voice from the power-button gesture: a timer and an alarm are set
  without the clock app opening; "pause" pauses YouTube Music; "what did I miss?" reads
  the new notifications, and a reply to a Telegram message goes after a card; a reminder
  fires with the phone in airplane mode.
- **Out of scope:** the accessibility service; Wi-Fi and Bluetooth toggles (not allowed);
  a wake word (not wanted on the phone, 2026-10-20).
- **As built (2026-10-23), with R4:**
  - **The tools** are `phone_*` (`tools/phone.ts`), not the plan's bare names, since
    `set_timer` was already Duck's own timer (H4): `phone_set_timer`,
    `phone_set_alarm`, `phone_show_alarms`, `phone_media_now_playing`,
    `phone_media_control`, `phone_notifications`, `phone_reply`, `phone_find_contact`,
    `phone_call`, `phone_send_sms`, `phone_flashlight`, `phone_do_not_disturb`,
    `phone_volume`, `phone_navigate` and `phone_open_app`. `open_url` is H3's
    `open_on_phone`, now served.
  - **Calls, texts and replies** are consequential and always ask (`asks`, the
    floor's way), whatever the rules.
  - **A notification's text** comes back wrapped as untrusted, by a new optional
    `shape` on a host tool, run in the engine.
  - **The phone host** is the page in the app: on each connect it says `hello` with
    the app's tools and runs each call through the plugin. A test checks that the
    Kotlin's list matches the engine's.
  - **Timers and alarms:** a second Clock request while the Clock's handler was still
    open reached it as a new intent, which it ignores, so Clock requests now start in a
    fresh task.
  - **Media:** controlling playback through the media sessions needs notification
    access; without it, play / pause / skip go as media keys.
  - **Special access:** notification access and Do Not Disturb access can't be asked
    for in a dialog. The tool opens their settings page and says so. A sideloaded app
    first needs "Allow restricted settings".
  - **Reminders on the phone:**
    - The desktop sends a phone host the open reminders' coming times
      (`phone.reminders`), two weeks of a repeat's, on hello and on every change. The
      app arms each as an exact alarm (`USE_EXACT_ALARM`) and re-arms them after a
      reboot.
    - Done and Snooze 10 min on the app's notification: Snooze re-arms at once. Both
      are kept until the page next connects, then sent as `reminder.action` and
      handled like the push's buttons (`actOnReminder`), from a socket that said
      hello only.
    - With the PWA's Web Push also on, a reminder can show twice.
  - **Screen context:** the screen's text goes with the next message within two
    minutes, in `<shared>` (data, not instructions).
    - **Not built:** the screenshot (the assist session sends only the screen's text).
      Other images from the phone come through G1's uploads and shares.
  - **The fast path** (`src/pwa/fastPath.ts`): timers, alarms, the flashlight and
    play / pause / skip / back are parsed on the phone before any model, typed,
    dictated or in conversation mode.
    - It's English only, and only the whole utterance counts.
    - With the desktop unreachable, the loader (or the page) hears through the
      phone's own recognizer and runs only those.
  - **Permissions** (contacts, calls, SMS, mic, notifications) are asked for on first
    use.
  - **Checked on the emulator:** a timer and an alarm set without the Clock opening;
    volume, flashlight, media keys; notifications read, then nothing new on the second
    look; a reminder ringing in airplane mode, and Snooze tapped (re-armed, the tap
    kept); unknown tools and non-http links refused.
  - **Not tried yet:** the "Done when" on the phone, by voice from the power button; a
    call, a text.

#### Step H6 — Duck on the home server

> **Superseded (2026-11-19) by `fleet-plan.md`.** Duck is no longer fixed on the server:
> one Duck runs on whichever instance is main (desktop → server → laptop), the others
> are hosts, and the server runs research sessions only. The outline below is kept for
> history; build from the fleet plan.

- **Goal:** Duck works while the PC is off; Workbench is one more host.
- **Depends on:** H1, H4. **Gate:** the server exists. **Design first:** a design pass
  fills in this step before any code (the server's OS and hardware, the process model,
  migrating `duck.db`).
- **Build** (outline):
  - The engine runs headless under Node on the server, with its own proxy, budget, key
    and `duck.db` (moved over once). Pairing and device tokens move there too, with the
    Funnel endpoint the phone uses.
  - `port.remote.ts`: Workbench connects as the `workbench` and `pc` host and serves the
    port over the protocol; the Workbench tools are host tools from then on.
  - Wake-on-LAN: a call to `pc` / `workbench` while it's away sends the magic packet,
    then waits up to a limit (default 90 s) for the host to connect, and says so in the
    thread.
  - The drawer becomes a remote surface; the voice engines (STT, TTS) stay on the PC
    or move with the server, settled in the design pass.
- **Done when:** with the PC asleep, the phone sets a reminder and plays music; "launch
  Hades" wakes the PC and launches it; a thread started on the phone continues in the
  drawer.
- **Out of scope:** running Claude Code sessions on the server.

#### Step H7 — The phone's fallback brain

- **Goal:** When the server can't be reached, Duck on the phone still talks and acts.
- **Depends on:** H5. Most useful after H6.
- **Build:**
  - A phone key from its own Console workspace with a monthly spend limit (set in the
    Console, plus the app's own cap), entered once and kept in the Android Keystore.
  - The engine's loop, compiled for the app from the shared TypeScript, with only the
    `phone` tools and a local reminder store; the same system prompt with a note that
    it's the offline brain.
  - Offline reminders and the thread's messages sync to the server when it's back
    (reminders by id; messages as a separate thread marked "offline").
  - The app shows which brain answers (server or phone).
- **Done when:** with the server stopped, a voice request sets a reminder and replies; the
  reminder shows up on the server after it's back; the phone key's spend shows in the
  app.
- **Out of scope:** Workbench tools offline.
- **As built (2026-10-23):**
  - **Built before H6.** The home server doesn't exist yet, so "the server" is the
    desktop: the phone brain answers whenever the app can't reach Workbench.
  - **Where it runs:** the app's loader page (`duck-android/web/loader.ts`), which
    already shows when Workbench is unreachable, now runs Duck's own engine
    (`src/pwa/phoneBrain.ts`, `createEngine` from the shared TypeScript).
    - Its tools: the `phone` ones (served in the same page through `connectLocal`),
      the reminder tools and `get_time`. `set_timer` / `cancel_timer` are left out
      (Duck's own timers ring on the desktop); `phone_set_timer` covers it.
    - Its port to Workbench refuses every call; its system prompt is the built-in one
      plus `OFFLINE_NOTE` (`src/assistant/offline.ts`).
    - The gate is the tier one: consequential calls (call, text, reply) ask on a card
      in the loader.
    - One conversation carries on until it's been idle two hours, or "New
      conversation".
  - **The key never reaches the page.** The SDK's `fetch` is the app's
    (`native.ts` `apiFetch` → Kotlin `api_fetch`, `PhoneBrain.kt`):
    - Kotlin adds the key (sealed in the Keystore like the token) and sends only
      `POST /v1/messages` to api.anthropic.com.
    - It streams the answer back over a channel, an SSE event a frame.
    - It reads the usage from the stream and prices it like `usage.rs`, into a
      month's ledger.
    - At the cap (the app's setting, $5 by default), it answers with the desktop
      proxy's own 402 `budget_exceeded`, so the engine words it the same way.
    - Past 80% of the cap, turns run on Haiku (the engine's `degraded`).
  - **Replies:** text in the loader's chat, and said with the phone's own
    text-to-speech (`Speech`) when you spoke. The fast path still runs first, with no
    model.
  - **Which brain answers:** the loader's line says Duck is answering on the phone,
    with the month's spend against the cap.
  - **Setting the key:** in the loader ("The phone brain"), or in Duck's settings on
    the desktop's page inside the app; both show the key's last four characters and the
    spend.
  - **Sync** (`offline.sync` / `offline.synced`, from a phone host that said hello):
    - The app keeps the brain's threads and reminders (`offline:*` in its store).
    - The phone's own reminders are armed as a second alarm list next to the
      desktop's (`ReminderAlarms.setList`).
    - On the next connect, the desktop's page sends them before the kept Done /
      Snooze taps.
    - The desktop adds each reminder it doesn't have (by id, with a chip), and makes
      each conversation a thread of its own, titled "Offline: …" (`importThread`).
      Your words and Duck's replies come as text, with a line for each tool used.
    - It answers with the ids taken; the app drops those, and the desktop's list arms
      the reminders from then on.
  - **Limits:**
    - A Done tapped on an offline reminder's notification while offline reaches the
      desktop after the sync, but the phone brain's own list shows it open until then.
    - An acknowledgement lost between the desktop taking a sync and the app hearing
      it is harmless: reminders and threads already there are skipped by id.
    - The switch to Haiku shows the desktop's card, which speaks of "Duck's API
      budget".
  - **Checked on an Android 16 emulator** (a throwaway AVD, removed after):
    - with an unreachable address, the loader answers;
    - with no key, only the fast path works (flashlight checked); a key that isn't
      `sk-ant-…` is refused;
    - with a made-up key, a request went through Kotlin to the real API, and its
      "invalid x-api-key" came back as a line in the chat;
    - with the cap at $0, the cap refusal;
    - the conversation kept across an app restart;
    - the page sees only the key's last four characters;
    - a new desktop list replaced the desktop's alarms and kept the phone's;
    - the phone's TTS synthesized a reply.
  - **Tested over a scripted API stream:** a voice request adding a reminder and
    replying, the reminder kept and armed, the thread's transcript, Haiku near the cap,
    the sync on reconnect, the bridge's checks, `importThread`.
  - **Not tried yet:**
    - a real phone key (a successful turn on the phone, its spend in the app);
    - the Done when on the phone: with Workbench closed, a voice request sets a
      reminder and replies; the reminder shows up on the desktop once it's back;
    - whether the phone's TTS is heard (the emulator logged that the TTS service's
      background playback "would be muted").

### Track G — Pictures and files

#### Step G1 — Attachments: paste, drop and pick files into Duck

- **Goal:** You can give Duck images and files on the desktop and the phone, and Duck
  either looks at them itself or hands them to a worker.
- **Depends on:** A3, D1. The phone part needs R2; R3's share target uses the same path.
- **Build:**
  - **Attachment store** (`src-tauri/src/assistant/attachments.rs`): copies a file into
    `attachments/<sha256>.<ext>` under Duck's data folder (dev build: its own folder),
    returns `{id, name, mime, size}`, and makes a thumbnail for images. Commands
    `assistant_attach_paths` (from a drop or the picker) and `assistant_attach_bytes`
    (from a paste or the phone).
  - **Desktop drawer:**
    - Paste: images on the clipboard, and files copied in Explorer (check whether
      WebView2 gives them as `clipboardData.files` with paths, or only the bytes).
    - Drop: the whole Duck window is a drop target, reusing `ipc/osDrop` (as
      `FileDropZone` does) for OS drops and `state/fileDrag` for drags from the editor
      tree, the Diff list and the Git list.
    - A 📎 button with the dialog plugin's file picker.
    - Staged attachments show as chips above the composer (thumbnail or icon, name, size,
      ×). Nothing is sent until you send the message.
  - **Phone (PWA):** a 📎 button (`<input type="file" multiple>`, with the camera
    offered for images), paste, and the bytes uploaded over the Duck Protocol in chunks
    (`attach.chunk` / `attach.done` frames on the authed socket), staged the same way.
  - **Shares:** R3's share target takes title, text and link only. Add `files`
    (images, PDFs) to the manifest's `share_target` and to `takeShare` in `sw.js`, and
    stage them like a 📎 pick.
  - **Engine:** a user message carries `attachment` parts. `toApiMessages` expands them
    as §Pictures and files says (images to at most 1568 px on the long side, PDFs as
    `document` blocks, text files up to 50 KB as text in an `<attachment>` wrapper,
    anything else as name, size and path), and the expansion is stored with the message.
  - **Thrift rule** in the system prompt, with examples: what Duck reads itself and what
    goes to a worker. A setting "Duck reads attachments itself up to ~N tokens" (default
    20k) caps the first.
  - **Workers get files:** `run_task` gains `files: attachmentId[]`. They are copied into
    the task folder's `inputs/`, and the brief lists them. Files the worker writes to
    `outputs/` are registered as attachments and posted in the thread with the result.
  - **Drag out:** an attachment or output chip can be dragged to Explorer (check whether
    a Tauri drag plugin works with the drawer window).
  - Text from files is untrusted data, like tool results: wrapped and labelled.
- **Key files:** `src-tauri/src/assistant/attachments.rs`, `src/assistant/engine.ts`,
  `src/assistant/protocol.ts`, `src/panels/Assistant/Drawer.tsx`, `src/pwa/duck.ts`,
  `src/assistant/tasks.ts`.
- **Done when:**
  - A pasted screenshot gets an answer about what's in it.
  - Two files dropped from Explorer, plus a file dragged from the editor tree, show as
    three chips and go with one message.
  - "Convert these three CSVs into one spreadsheet" sends them to a worker, and the
    spreadsheet comes back as a chip that drags out to the desktop.
  - A photo taken on the phone reaches Duck.
  - Reloading the thread shows the same attachments, and the next turn's request
    prefix is unchanged (the cache read is in `assistant_usage`).
- **Out of scope:** voice and drops together (G2); video and audio files (sent as name and
  path only).
- **As built (2026-10-23):**
  - **The store** (`attachments.rs`): `<app data>/duck-attachments/<id>/<name>`
    (`.dev` for the debug build). The id is the SHA-256's first 32 hex digits, so the
    same bytes are kept once under each name they came with.
    - Images get a JPEG thumbnail (a data URL) for the chips.
    - What's sent is made once, beside the file in `.duck/`: an image downscaled to
      1568 px (a JPEG stays one, anything else is a PNG), so a thread's later requests
      send the same bytes.
  - **How a file is sent** (`prepare`, then `expand` in `attachments.ts`), chosen when
    you send and stored in your message as an `attachment` block, before your words:
    - an image as an image;
    - a PDF (up to 32 MB and 100 pages) as a `document`;
    - UTF-8 text up to 50 KB as its text, wrapped `untrusted` (a closing tag inside it
      can't end the wrapper);
    - anything else, or anything past the thrift's budget, as a reference: name,
      size, path, and "a worker can: run_task with files".
  - **The thrift:** Duck reads a message's files itself, in order, up to
    `attachmentTokens` (20k, a setting with no UI yet); the system prompt has the
    examples. The safety rules now call what's inside an attachment data.
  - **Desktop:**
    - The whole drawer is a drop target: Explorer through `ipc/osDrop` (paths), and
      the editor tree, Diff and Git lists through `state/fileDrag`.
    - Paste: `clipboardData.files`, which in WebView2 carries the bytes (a
      screenshot, and files copied in Explorer), stored by `assistant_attach_bytes`.
    - 📎 opens the dialog plugin's picker.
    - Chips sit above the composer; a message may be files only (its thread is named
      "Files: …").
    - A chip opens its file on a click and drags out to Explorer when pulled
      (`assistant_attach_drag`, the `drag` crate's OLE drag on the window's thread).
  - **Phone:**
    - 📎 (`<input type=file multiple accept="image/*,*/*">`, so Android offers the
      camera), and paste.
    - The bytes go up over Duck's socket as `attach.chunk` parts (147,456 bytes each,
      under the server's 256 KB frame), and `attached` answers with the stored file.
    - A `send` names its files by id, and the bridge only takes files uploaded to it;
      the name and path are the desktop's record, never the phone's word.
    - Shares: the manifest's `share_target` takes `files` (images, PDFs); `sw.js`
      keeps each one in the share cache, and `takeShare` stages them like a 📎 pick.
  - **Engine:**
    - `toApiMessages(history, files)` expands each block. The bytes of the history's
      images and PDFs are read at request time (`createFileCache`, the latest 24
      kept), always from the same file.
    - The subscription brain gets a line per file; it can't see them.
  - **Workers:**
    - `run_task` takes `files` (ids found in the thread: your messages, or files a
      worker made). They are copied into `inputs/` and listed in `brief.md`, as data.
    - Such a task always runs in a session: the API worker can't read files.
    - The contract asks for files for the user in `outputs/`. When the task ends they
      are stored, posted in the thread as a `files` notice (chips that open and drag
      out) and named in Duck's report.
  - **Kept (question 33):** while a message or task names them, plus a week. The
    weekly housekeeping prunes the rest (`assistant_attach_prune`).
  - **Checked live on the dev app,** acting as the phone over its Duck socket (a
    throwaway device row, removed after):
    - A 2400 × 900 PNG went up, was stored and downscaled to 1568 × 588. Duck
      answered 'The code is 7Q3K (the image reads "CODE 7Q3K"), and the circle is
      red.'
    - The follow-up in that thread read all 26,067 tokens of the first request from
      the cache (`assistant_usage` `cache_r`), so the prefix with the image holds.
    - Three CSVs with "convert these into one spreadsheet": Duck read them (small),
      still sent the conversion to a worker with `files`, the worker had them in
      `inputs/`, and its output came back as a chip with the report.
    - The drawer renders with 📎 (a screenshot of the dev window).
  - **The worker made a CSV, not the .xlsx:** a worker in Duck's workspace runs under
    `dontAsk` with Read, Edit, Write and the web tools only, so it has no shell to
    build an Excel file. It said so and wrote the merged CSV instead. Making
    spreadsheets needs a shell for those workers (`Bash(python:*)` or broader in
    `workspace.rs` `allow_rules`), which is a trust decision left to you.
  - **Tested** (Rust and TypeScript): the store, names, the downscale, text / PDF /
    other, inputs and outputs, prune; the thrift and the blocks; a turn with an image
    sent the same twice; a phone upload in parts through the bridge, and its refusals;
    `run_task` `files`; a task's inputs, outputs and report, and the routing to a
    session; the chips in the view.
  - **Not tried yet:**
    - paste, drop from Explorer and from the editor tree, and the picker, by hand on
      the desktop (no keys were scripted into your app);
    - dragging a chip out to Explorer;
    - a photo from the phone's camera and a share of an image (the phone side ran as
      a script).

#### Step G2 — Talking about what you drop

- **Goal:** "I want you to look at these two files and do a couple of things with them",
  said while dropping the files, works the first time, by push-to-talk or hands-free, on
  the PC or the phone.
- **Depends on:** G1, V1. Hands-free needs V4.
- **Build:**
  - **Staging follows the voice turn.** While a voice turn is open (the push-to-talk key
    is held, or conversation mode is in `speaking-user` or `pause`), and for 10 s after
    it ends, a drop or paste is staged for that turn and shown in the voice pill
    ("🎤 + 2 files"), not in the composer.
  - **End of turn takes everything staged.** The turn goes out as the transcript plus
    the attachments, with a one-line manifest ("2 files: plan.md, error.png") that the
    model sees ahead of them.
  - **Late drops merge like late speech.** A drop during V4's grace window, or before
    Duck's first spoken sentence, aborts the provisional request and resends the turn
    with the files (as `voice-turn-continue` does). After that, a drop while Duck is
    speaking stops the speech and goes as a follow-up.
  - **Counting:** a small local matcher on the turn text reads a number of files ("these
    two", "both", "три файла", "estos dos"). If fewer are staged at end of turn, the
    turn waits up to 6 s with "waiting for 1 more file…" in the pill; a drop or the
    timeout releases it. "These files" without a number doesn't wait.
  - **A quick spoken receipt** when the work goes to a worker ("Got both, sending them
    to a worker"), so you're not left in silence while it starts.
  - **Phone:** the 📎 button and the share target stage into an open voice turn in the
    same way; a share made within 10 s of a turn ending joins that turn.
- **Key files:** `src/assistant/engine.ts`, `src/panels/Assistant/voiceState.ts`,
  `src-tauri/src/voice/conversation.rs` (V4), `src/pwa/duck.ts`, `src/pwa/mic.ts`.
- **Done when:**
  - Push-to-talk: hold, say "have a look at these two files and…", drop both while
    talking, release. One turn with two attachments.
  - The same with the files dropped 3 s before speaking, and with one dropped 2 s
    after release.
  - Saying "these two" with one file dropped waits, and takes the second when it lands.
  - Hands-free (after V4): a drop during the grace window gives no duplicate reply.
  - On the phone: speak, then share a file from the Files app within 10 s; it joins
    the turn.
- **Out of scope:** pointing at things on screen ("this window") without a screenshot.
- **As built (2026-10-23):**
  - **One core for both surfaces** (`src/assistant/voiceFiles.ts`, `createVoiceFiles`):
    - A turn opens when you start talking (push-to-talk listening; conversation mode
      `hearing`, which is V4's name for `speaking-user`) and closes when you stop.
    - Files staged in the composer up to 10 s before it opens move over to it
      (`takeRecent`); a drop while it's open, or within 10 s of its end, is its own.
    - The words go with every file the turn has. A file still being stored or
      uploaded holds them until it's there.
    - A drop after the words went, still within 10 s, is late (`Sent.late`).
    - Files no turn took (nothing was heard) go back to the composer after 10 s.
  - **Counting** (`spokenCount`): "these two", "both", "три файла", "эти два", "estos
    dos", "ambos", "zwei Dateien", "les deux", "3 screenshots". Bare numbers count
    only after a pointing word or before a file word, so "a couple of things" and "two
    questions" don't. When fewer files are there, the words wait up to 6 s ("waiting
    for 1 more file…"), and a drop releases them. Bare "these two" with no file at all
    doesn't wait (it's about something else); "two files" always does.
  - **The manifest:** the engine puts `[2 files: plan.md, error.png]` ahead of a spoken
    message's files. The chats hide it (`withoutManifest`), since the chips show the
    files.
  - **Late files** (`Engine.lateFiles`, the `turn.files` message on both protocols):
    - A turn that hasn't stood is withdrawn and started again with the files, still
      provisional, first in line once the old request is gone.
    - Otherwise they go as a follow-up message (files only).
    - The surface stops Duck's voice first if it's speaking.
  - **Desktop:**
    - Push-to-talk's words now go provisionally when the thread is free. They stand
      when the reply first acts (a sentence spoken, or a tool call started:
      `onReplyActs`), or after 4 s (`MERGE_MS`). So a drop 2 s after release joins the
      turn unless Duck has already started talking; then it's a follow-up.
    - A tool-first reply's tools wait up to those 4 s.
    - Conversation mode: each provisional send carries the files. A drop during the
      grace window starts the turn again with it (no second reply). After `final`,
      it's a follow-up.
    - The pill (`TurnFilesLine`, over the voice line): "🎤 + 2 files" and their chips,
      or the wait. The drop overlay says "drop to send with what you say" while you're
      talking.
    - With "send at once" off, the files go to the composer with the words.
  - **Phone:**
    - 📎 and paste stage into an open turn the same way (push-to-talk or
      conversation). The pill sits in the staged-files box.
    - A share reloads the page (the service worker's redirect), so the last voice
      turn's thread and time are kept in `localStorage`. A share of files within 10 s
      of it goes to that thread as `turn.files`, not into a new thread.
    - The phone's push-to-talk stays a plain send, so a share after it is a follow-up
      (picking a file takes longer than the 4 s anyway).
  - **The receipt:** the voice note asks Duck, when files came and the work goes to a
    worker, to say so in a few words before the call ("Got both, sending them to a
    worker."). The text before a tool call is spoken at once (`onToolStart`).
  - **Tested:** the counting in five languages, and what doesn't count; which turn a
    drop belongs to, before, during and after; the wait and its timeout, files still
    being stored, late drops; withdrawn words keeping their files, files going back, a
    reload's turn; conversation turns carrying files on each send; the engine's
    restart with late files (one turn kept, manifest ahead), the follow-up, and a typed
    message without a manifest; the phone's `turn.files` (only uploaded files).
  - **Checked live on the dev app,** acting as the phone over its Duck socket (a
    throwaway device row, removed after):
    - **Merged:** a spoken turn went provisionally with the PNG from G1. The CSV was
      shared 0.6 s later (`turn.files`), and the turn was withdrawn and started again
      with both, then committed. One message was stored: `[2 files: g1_shot.png,
      g1_sales1.csv]`, the image, the CSV's text, then the words. One reply covered
      both files, each in a line ("CODE 7Q3K" and the red circle; the Lisbon sales
      table).
    - **Followed:** a spoken turn with the PNG stood and was answered. The CSV shared
      6 s later went as a follow-up message (`[1 file: g1_sales1.csv]` and the file),
      and Duck asked what to do with it.
  - **Not tried yet:**
    - push-to-talk with a real drop on the desktop, and conversation mode's grace
      window by hand (no keys or mic were driven in your app);
    - the phone's 📎 during a turn, and a share from the Files app within 10 s;
    - the spoken receipt out loud.

#### Step G3 — Drawing workers and the canvas

- **Goal:** Ask for a diagram, schema, wireframe or chart, by voice or text, and it
  appears on a canvas next to the thread on the PC and the phone. You can edit it by
  asking, and step back through versions. Your API credits pay only for Duck's brief.
- **Depends on:** D1, D4. The phone part needs R2.
- **Build:**
  - **Tool `draw(title, brief, kind?, drawing?, files?)`:** a new drawing, or with
    `drawing` an edit to an existing one. It starts (or follows up) the thread's drawing
    worker and returns a drawing card at once. `kind` is the worker's choice when left
    out. Tier: standard by default; involved for "carefully" or a schema with many parts.
  - **The worker's contract** (the workspace `CLAUDE.md` gains a drawing section): write
    `drawings/<id>/v<n>.<ext>`, keep each kind's rules (Mermaid syntax that the bundled
    version renders, SVG with a `viewBox` and no external references, readable at
    400 px wide, colours that work on light and dark), then `result.json` with the
    headline and the version.
  - **The drawing worker stays warm** while the thread's canvas is open, and edits go to
    it as follow-ups. When it's been stopped, a new one gets the latest source to start
    from.
  - **Over the thresholds** (D2's `route`), a drawing task waits for the window with
    "drawing waits for your subscription window (resets 14:00)", unless the brief says
    `allowApi` ("draw it now on the API").
  - **Rendering for display** (`src/drawing/`): kind → SVG or PNG, in the sandbox of
    §Pictures and files 3. Mermaid and Vega-Lite pinned and lazy-loaded.
  - **The canvas:** a drawer view (and a dockview panel to pop it out) with pan and zoom,
    the version strip, "copy as PNG", "save as…", "open source", and "mark up" (G5).
    A drawing card in the thread opens it.
  - **Phone:** the rendered PNG (and the SVG when there is one) goes over the Duck
    Protocol as a `drawing` event; the PWA shows it full-screen with pinch zoom.
  - **Voice:** Duck says where it went ("It's on the canvas"), and opens the canvas on
    the surface the request came from.
  - **When to draw:** in the system prompt, draw when asked; offer a drawing when it
    would clearly help, at most once per topic.
- **Key files:** `src/assistant/tools/draw.ts`, `src/assistant/tasks.ts`,
  `src-tauri/src/assistant/workspace.rs` (the `CLAUDE.md` text), `src/drawing/`,
  `src/panels/Assistant/Canvas.tsx`, `src/pwa/duck.ts`, `src/remote/protocol.ts`.
- **Check first:** the time from `draw` to the picture for a small flowchart (headless
  worker start plus Sonnet writing it), cold and warm. If cold is over ~20 s, start the
  drawing worker when a thread's voice conversation turns to design talk, not at the
  first `draw`.
- **Done when:**
  - "Draw how a prompt goes from my phone to a session" gives a sequence diagram on the
    canvas, and the thread's API cost for it is only Duck's turn.
  - "Add the trust check between them" makes version 2 from the warm worker.
  - A wireframe (SVG), a chart from numbers in the thread (Vega), and a hand-drawn-style
    sketch each render, and none can run script in the app (an SVG with `<script>` and
    `onload` is shown inert).
  - The same drawing opens on the phone.
- **Out of scope:** the worker looking at its own render (G4); images from an image
  model (G6).
- **As built (2026-10-23):**
  - **Check first:** a headless Sonnet worker writing a small flowchart took about 10 s
    cold (process start plus the turn) and about 6 s for a warm follow-up (v2), well
    under 20 s, so the drawing worker starts at the first `draw` with no pre-warming.
    In the app, request to picture was 45 s cold (Duck's turn, the worker's session,
    its turn, the render) and 13 to 25 s for later drawings and edits.
  - **`draw(title, brief, kind?, drawing?, tier?, files?, allowApi?)`**
    (`tools/draw.ts`, in every mode): a D1 task of kind `drawing`
    (`src/assistant/drawings.ts`).
    - The worker writes `drawings/<id>/v<n>.<ext>` (`mmd`, `svg`, `json`) in its task
      folder.
    - One drawing worker per thread: while its last run is done and its session is
      up, a new drawing or an edit goes to it as a follow-up. Otherwise a new worker
      starts, with the latest version's path to work from.
    - An edit is the next version; a drawing being drawn refuses another edit.
  - **The rules travel in the brief** (`KIND_RULES`): Mermaid that v12 renders (the
    hand-drawn look only on flowcharts and state diagrams, which is Mermaid's limit),
    SVG with a `viewBox` and no script, event attributes, `foreignObject` or external
    references, and Vega-Lite with inline data. Readable at 400 px, shown on white.
    They're in each brief because only new workspaces get a short drawing section in
    `CLAUDE.md`; an existing one is yours and isn't rewritten.
  - **Over the limits** a drawing waits ("drawing waits for your subscription window
    (resets 14:00)") unless `allowApi`. An API worker hands the source in `result.md` as
    a fenced block, which is written as the version.
  - **Rendering** (`src/drawing/`):
    - Mermaid 12.1.0, Vega 6.4.0 and Vega-Lite 6.4.3, pinned, are loaded as text into
      a sandboxed iframe (`allow-scripts`, no same origin, a CSP with no network) the
      first time they're needed, and only the SVG comes back.
    - Every SVG is shown as an `<img>` from a data URL, and the PNG is that image on a
      canvas, white behind it.
    - A version that doesn't render goes back to its worker once with the error.
    - The SVG and PNG are stored as attachments.
  - **When it's drawn**, the task manager's `report` hook (new) gives Duck a short
    report ("It's on the canvas"), the thread gets a `drawing` card, and the `drawing`
    event opens the canvas on the surface the request came from.
  - **Desktop canvas** (`Canvas.tsx`): above the thread in the drawer, with pan, wheel
    zoom, double-click to fit, the version strip, copy as PNG, save as…, open source in
    the editor, and ⇱ to pop it out as a dockview tab (`drawing`).
  - **Warm:** while a canvas (the drawer's, or the phone's viewer) shows one of a
    thread's drawings, that thread's drawing worker isn't stopped for being idle (the
    task manager's `keepWarm` hook). A popped-out tab doesn't count yet.
  - **Phone:** a card in the thread and a full-screen viewer with pinch zoom
    (`src/pwa/drawingView.ts`). The `drawing` event carries the version's files by
    reference, and the PNG comes from `GET /api/assistant/image/{id}/{name}` (images
    only, never an SVG, which would be a page on that origin), not inside the event.
  - **Tested:** the kinds' helpers (Vega-Lite or Vega, an SVG's size, Mermaid's 100%
    width, fenced sources); a drawing from start to card; an edit going to the warm
    worker as v2, and a new worker once it's closed; the fix round, then the failure;
    the API worker's fenced source; warmth while viewed, the tool; the task manager's
    wait over the limits, `allowApi`, the report hook and `keepWarm`; the phone's
    `canvas` and `drawing.get`; the Rust sources and records.
  - **Checked live on the dev app,** acting as the phone over its Duck socket (a
    throwaway device row, removed after):
    - **Fixed on the way:** every Mermaid render failed at first ("Cannot read
      properties of undefined (reading 'mermaid')"). Mermaid's bundle is strict code,
      so `eval` kept its top-level `var` to itself. The sandbox now loads the bundles as
      a classic `<script>`.
    - **"Draw how a prompt goes from my phone to a session":** a Mermaid flowchart (v1,
      45 s, Duck's turn $0.0033). Duck picked a flowchart; the tool now says a path
      between parties is a sequence diagram.
    - **"Add the trust check between them":** v2 from the warm worker (17 s), with a
      trust-check decision, the confirmation card and the decline path.
    - **A login wireframe** (SVG, 24 s), **a bar chart** from four numbers (Vega-Lite,
      19 s), and **a hand-drawn sketch** of app, cache and database (a Mermaid
      flowchart with `look: handDrawn`, after the tool's hint was fixed: Duck had
      briefed a sequence diagram, which has no hand-drawn look).
    - **Inert:** a worker wrote an SVG with a `<script>` and an `onload`, each calling
      a local listener. It rendered to a PNG in the app, and the listener got 0
      requests.
    - **The phone's PNGs:** fetched over the image route (200, `image/png`, 14 to
      231 KB); the SVG on the same route got 415.
    - Each turn cost Duck about $0.003; the drawing itself ran on the subscription.
  - **Not tried yet:**
    - the drawer's canvas by hand (pan, zoom, copy, save, source, pop-out): the
      requests came from the phone;
    - the PWA's viewer on a real phone (pinch zoom);
    - a drawing over the limits, and `allowApi`, live.

#### Step G4 — The worker sees its drawing

- **Goal:** Drawings come out clean: the worker renders what it wrote, looks at it, and
  fixes it before you see it.
- **Depends on:** G3. Shares Duck's MCP server with M3 (built here if M3 isn't yet).
- **Build:**
  - **Render service in the app:** `render(kind, source, width?, theme?) → PNG`.
    - SVG to PNG with `resvg` in Rust (no webview, fast).
    - Mermaid, Vega and `html` through a hidden render webview, then the SVG through
      `resvg`, or for `html` a WebView2 capture of the page.
    - It refuses external references and caps the size and time (5 s).
  - **A `render` tool for workers** on Duck's MCP server, given to drawing workers
    through their `--mcp-config`, returning the PNG as image content (and the parse
    error for broken Mermaid).
  - **The rubric**, in the drawing section of the workspace `CLAUDE.md`: overlaps,
    clipped or tiny text, arrows that end in nothing, crossings that a layout change
    removes, contrast in both themes, and readability at phone width. At most two fix
    rounds; then it delivers with a note.
  - The card shows "checked ×2" when it took a fix.
- **Check first:** that WebView2 renders and captures in a hidden window (the throttling
  question from X0), else a small offscreen window in the corner of the work area.
- **Key files:** `src-tauri/src/assistant/render.rs`, Duck's MCP server (M3),
  `src-tauri/src/assistant/workspace.rs`.
- **Done when:** on ten varied requests (diagrams, wireframes, a schema with 20+ boxes),
  none has overlapping labels or broken Mermaid, and the rounds and time per drawing are
  written in As built.
- **Out of scope:** pixel comparisons against a reference.
- **As built (2026-10-23):**
  - **No hidden webview, no `resvg`:** the render service is the canvas's own
    (`src/drawing/render.ts`, G3's sandboxed iframe in the main window), so a worker
    sees exactly what you'll see.
    - **Check first:** it renders with the main window minimized. All ten drawings
      below ran with the dev window minimized.
    - Its limits are G3's: no network in the sandbox, 15 s a render (not the Build's
      5 s; `RENDER_MS`), and the PNG at
      most 2400 px.
  - **`render(file, width?)`** on Duck's MCP server (`mcp_server.rs`):
    - A drawing worker gets a token at registration (`<instance>.render` beside its
      settings). Each launch makes its `--mcp-config` for Duck's server at today's
      port (`workspace.rs` `render_config`) and registers the token.
    - `render` is the only tool that token lists, and `mcp__duck__render` is on the
      worker's allow list.
    - A call goes to the webview as `worker-render-call` and is answered by
      `drawings.renderFor`. It accepts only a version file
      (`drawings/<id>/v<n>.<ext>`) in that worker's own task folder, and returns the
      PNG as image content (800 px wide unless `width`), or the renderer's error
      ("It doesn't render: Parse error on line 3").
  - **The rubric** is in `KIND_RULES`, so in every drawing brief:
    - render, and once more at 400 px for a phone;
    - check overlaps, clipped or tiny text, arrows into nothing, crossings a layout
      change removes, and contrast;
    - at most two fix rounds, then deliver with what's left in the headline.
    - The API worker has no render tool and skips it.
  - **The card** says how often the worker looked ("checked ×3"). The version
    records `checks` and `ms` (request to picture). This differs from the Build: the
    count is every look, not fixes, so a clean pass is ×2 (800 px and 400 px).
  - **Ten varied requests on the dev app** (as the phone, window minimized). Looks
    count the 800 px and 400 px renders, so ×2 means no fix was needed:

    | Request | Kind | Time | Looks |
    |---|---|---|---|
    | CI pipeline with failure paths | Mermaid flowchart | 38 s | ×3 |
    | OAuth login with token refresh | Mermaid sequence | 29 s | ×3 |
    | Shop schema, 22 entities with keys | Mermaid ER | 32 s | ×2 |
    | Worker task states | Mermaid state | 20 s | ×3 |
    | Settings page wireframe | SVG | 25 s | ×2 |
    | Revenue vs costs, 12 months | Vega-Lite | 19 s | ×2 |
    | Workbench architecture | SVG | 99 s | ×3 |
    | 6-week release plan | Mermaid gantt | 24 s | ×3 |
    | Moving-house mind map | SVG (third try) | 95 s | ×2 |
    | Voice request, hand-drawn | Mermaid flowchart | 28 s | ×4 |

    None has broken Mermaid, and none has overlapping labels in the end. Two rule
    fixes came out of it:
    - **Mermaid's mindmap** overlapped leaves and put the root's label off its box
      (×4 in an earlier try, the worker couldn't fix it). The rules now say to draw a mind map as a
      flowchart or an SVG.
    - **A flowchart's edges came out as thick bands** (×5, an earlier try): the worker had named a
      classDef `root`, which styles Mermaid's own `g.root` group. The rules now ask
      for prefixed class names.

    Large diagrams (the ER, the gantt's date axis) still say in the headline that
    their text is small at 400 px; that's the honest outcome of the rubric, not a
    defect.
  - **Tested:** `renderFor` (only a drawing worker, only its own version files, a
    missing file, the renderer's error, the picture at a width, the count on the card).
    In Rust, `render` on the drawing worker's allow list.
  - **Not tried yet:** the class-name rule live (the edit landed after the last run;
    the mind map came back as an SVG).

#### Step G5 — Sketch pad on the PC and the phone

- **Goal:** You draw, Duck sees it; Duck draws, you mark it up. Like a whiteboard in a
  call.
- **Depends on:** G1 (sending the sketch), G3 (Duck's drawings as a background).
- **Build:**
  - **One sketch core** in plain TypeScript (`src/sketch/`), used by the drawer's React
    view and the PWA alike: pointer events with pressure (pen, touch, mouse),
    `perfect-freehand` strokes, pen, highlighter, eraser, arrow, text, colours,
    undo/redo, clear.
  - **Backgrounds:** blank, grid, a screenshot (V3's capture), a photo, or one of Duck's
    drawings ("mark up" on the canvas).
  - **Sending:** "send to Duck", or by voice. With "live" on, the pad goes with the
    voice turn when it has changed since the last one (through G2's staging), so you can
    talk and draw.
  - Each sketch is sent as a flattened PNG (an attachment), and kept with its strokes as
    JSON so it can be reopened and edited.
  - **Duck's answer can be a drawing:** "clean this up" goes to the drawing worker with
    the sketch, and comes back as a G3 drawing that opens as the pad's background.
  - **PC:** a drawer view and a dockview panel; it works with the mouse, and with a pen
    or touch screen if you have one.
  - **Phone:** a full-screen view in the PWA, landscape, with 📎 and the mic on the
    same screen.
  - **Shared pad (stretch):** strokes stream over the Duck Protocol (`sketch.stroke`),
    so a sketch drawn on the phone builds up live on the PC canvas.
- **Key files:** `src/sketch/`, `src/panels/Assistant/SketchView.tsx`, `src/pwa/sketch.ts`,
  `src/remote/protocol.ts`.
- **Done when:**
  - A boxes-and-arrows sketch drawn with the mouse, sent with "make this a proper
    diagram", comes back as a Mermaid drawing.
  - Circling a box on one of Duck's diagrams and saying "split this into two services"
    gives the next version with that change.
  - A sketch drawn with a finger on the phone reaches Duck the same way.
- **Out of scope:** handwriting recognition beyond what the model reads from the image.
- **As built (2026-10-23):**
  - **The core** (`src/sketch/`), shared by the desktop and the phone:
    - `model.ts`: marks (pen, highlighter, arrow, text) over a background (blank,
      grid, or a picture), an eraser that removes whole marks, undo and redo (200
      steps), clear, a `dirty` flag for "live", and JSON.
    - `render.ts`: `perfect-freehand` 1.2.3 strokes on a 2D canvas.
    - `pad.ts`: pointer events from a pen (with pressure), touch or the mouse, with
      coalesced points.
  - **Desktop** (`SketchView.tsx`, `sketchState.ts`):
    - ✏ beside 📎 opens the pad in the drawer, where the canvas goes, with the
      thread below. ⇱ pops it out as a dock tab (`sketch`).
    - The toolbar: the tools, six colours, three sizes, undo, redo, clear, and the
      background (blank, grid, a screenshot of the main monitor through V3's capture,
      or a photo).
    - "open ▾" lists the last 12 sketches sent; their strokes are kept in the
      webview's storage, so they open again and can be edited. A picture background
      isn't kept with them, so it opens on white.
  - **Sending:** the pad is flattened to a PNG and staged like a dropped file
    (`staging.stageMade`): while you talk it goes with what you say (G2), else it
    waits in the composer for your words. With "live" on, it goes with each voice
    turn when it changed since it last went.
  - **Mark up:** "mark up" on the canvas, or on the phone's viewer, opens the pad on
    that version's picture. The sketch is sent as "mark-up of drawing <id> v<n>
    <title> …", and the prompt tells Duck that such a file means a change to that
    drawing (`draw` with `drawing` and the mark-up in `files`). A plain "sketch …" with
    "make this a proper diagram" is a new `draw` with the sketch in `files`.
  - **Phone** (`src/pwa/sketch.ts`):
    - ✏ beside 📎 opens the pad full screen (landscape where the phone allows it).
    - Its 📎 and mic are the page's own, forwarded.
    - "send" stages the PNG like a 📎 pick.
    - No "live" here yet.
  - **Duck's answer as the pad's background:** a drawing made from a sketch lands on
    the canvas as any drawing; "mark up" there puts it under the pad. It doesn't open
    as the background by itself.
  - **Shared pad (stretch):** not built.
  - **Tested:** the model (marks, the eraser, undo and redo, dirty, JSON, the names a
    sketch is sent under).
  - **Checked live on the dev app,** acting as the phone over its Duck socket (a
    throwaway device row, removed after):
    - **A boxes-and-arrows sketch** (phone → gateway → auth + billing, orders; made
      the way the pad sends one) with "make this a proper diagram": Duck called
      `draw` with the sketch in `files` (it was in the worker's `inputs/`). A
      Mermaid flowchart with the same boxes and labels arrived in 39 s (checked ×4).
    - **"auth + billing" circled in red** on that drawing, sent as "mark-up of
      drawing 8dd1a7e8 v1 …" with "split this into two services": `draw` with
      `drawing: 8dd1a7e8` and the mark-up. Version 2 has separate "auth" and
      "billing" boxes, each with its own arrow from the gateway (23 s).
  - **Not tried yet (yours):** drawing on the pad by hand on the desktop (mouse, pen
    or touch) and on the phone with a finger; "live" while talking; the screenshot
    and photo backgrounds; the dock tab.

#### Step G6 — Concept images through your Gemini subscription

- **Goal:** For moods, concepts and anything photoreal, Duck gets a real image model,
  paid for by your Google subscription rather than API credits.
- **Depends on:** G3 (the canvas, images as drawings); G1 (references from attachments).
- **Check first (decides the route):**
  1. **The Gemini API on the subscription's developer credits.** Google AI Pro is said to
     include about $10 a month of Google Cloud credits for the Developer Program, and
     Ultra $40–100. They are applied to a Cloud billing account and expire after a year,
     and a prepaid balance may be needed for API calls to keep running. Unverified (from
     third-party write-ups, 2026-10-21): whether the credits pay for the image models,
     today's model ids and price per image, and the API's free image quota. Confirm in
     your Google account and the Gemini API docs.
  2. **Gemini CLI signed in with your Google account**, which uses the subscription's
     quota for text. Check whether it can produce images on that quota at all; its image
     extensions seem to want an API key, which is route 1.
  3. **The Gemini web app in the agent Firefox profile** (B2). It has the app's own image
     quota (reported around 100 a day on Pro), but it means automating your account's UI,
     the ToS concern that dropped Discord. Last resort, and only if you decide so.

  Expected: route 1, with route 2 if it turns out to work on the subscription.
- **Build (route 1):**
  - A provider interface `imageGen` (Gemini first) in Rust. The key goes in the
    keychain under Duck's namespace and never reaches JavaScript.
  - Tool `generate_image(prompt, refs?, aspect?, count?)`: a background job (over the
    10 s budget) that returns an image card. `refs` are attachments, sketches or
    drawings, so "turn my sketch into a render" and "same, but at night" work, as the
    Gemini image models take reference images.
  - **The prompt:** Duck writes a short one itself; an elaborate one ("a concept sheet
    for…") is written by the drawing worker, which also gets the image back to judge.
  - Images land as `image` drawings: versions, the canvas, the phone, mark-up.
  - **Spend:** an `image` line in the ledger with the cost per image, a monthly cap
    (default: the monthly credit), and the trust tier `reversible` under the cap and
    `ask` above it.
- **Key files:** `src-tauri/src/assistant/imagegen.rs`, `src/assistant/tools/image.ts`,
  `src/assistant/spend.ts`.
- **Done when:** "show me three moods for Duck's app icon" gives three images on the
  canvas, "the second one, but flatter" gives a variation from it, a sketch is turned
  into a render, and the month's image spend shows next to the API spend.
- **Out of scope:** video and animation; an on-device diffusion model (too slow and
  rough on the 4060 for the quality wanted; revisit if that changes).
- **As built (2026-10-23), route 1:**
  - **Check first, from Google's docs (2026-10-23):**
    - **Models:** `gemini-nano-banana-2.1` (recommended), `gemini-3.1-flash-image`,
      `gemini-3.1-flash-lite-image` (1K only) and `gemini-3-pro-image`.
    - **The API:** the Interactions endpoint (`POST /v1beta/interactions`). Reference
      images go as `image` input blocks (up to 14); `response_format` sets the aspect
      and the size (`1K`, `2K`, `4K`).
    - **Price:** image generation is paid-tier only, with no free images on the API.
      Nano Banana 2.1 is $0.0336 at 1K, $0.0504 at 2K, $0.113 at 4K; 3 Pro Image is
      $0.134 at 1K or 2K.
    - **Not checked (yours):** whether your subscription's developer credits pay for
      them; that's in your Google account.
    - **Not tried:** route 2 (Gemini CLI on the subscription).
  - **Rust** (`imagegen.rs`):
    - The key is `duck/gemini-api-key` in Credential Manager, stored with `cmdkey`
      (as the other keys); it never reaches the webview. The settings show whether
      it's stored.
    - `assistant_image_generate` sends the prompt and the references, read from the
      attachment store. Each image that comes back is stored as an attachment and
      recorded in `assistant_image_spend` at list price.
    - It skips interim "thought" images, and passes a refusal's text back.
  - **`generate_image(title, prompt, count?, refs?, drawing?, aspect?, size?)`**
    (`tools/image.ts`, deferred, in every mode):
    - Duck writes the prompt itself. A prompt written by the drawing worker, which
      would also judge the image, isn't built.
    - It's a background job: each image lands as an `image` drawing (a card, the
      canvas where it was asked for, the phone's viewer, mark-up), and Duck hears
      once all are in.
    - `refs` are attachments (a sketch, a photo) or drawing ids (that drawing's
      newest picture). `drawing` makes the result that image's next version
      ("the second one, but flatter").
  - **Spend:**
    - The settings set the model and a monthly cap (default $10). Within the cap a
      request runs unasked (`reversible`); past it each request asks
      (`consequential`), with the estimate on the card.
    - The spend line shows "images $x (n)" next to the API month. It isn't counted
      in the API budget, since Google bills it.
  - **The prompt** says what's `draw` and what's `generate_image`.
  - **Tested:** the request body, the response parsing (thoughts skipped, the
    `output_image` fallback, a refusal), prices, the month's sum, the tool (cards
    and the report for three images, references from a sketch and from an image, the
    next version, no key, failures and refusals, the cap), and image drawings.
  - **Not tried yet (yours):** a real request. No Gemini API key is stored on this
    machine. With one: "show me three moods for Duck's app icon", "the second one,
    but flatter", a sketch turned into a render, and the month's line.

---

## Sequencing

```
X0 ─┬─▶ A1 ─▶ A2 ─┬─▶ A3 ─┬─▶ W2 ─┬─▶ T1 ─▶ T2 (needs M1) ─▶ T3
    │             │       │       ├─▶ D1 (needs M1) ─▶ D2 (needs W3, T2) ─▶ D3 (needs S1, V4)
    │             │       │       ├─▶ M2 ─┬─▶ B1
    │             │       │       │       └─▶ B2 (after D1, only if needed)
    │             └─▶ W1 ─┴───────┤
    │                     └─▶ W3 ─┤
    │                             ├─▶ W4
    │                             └─▶ R1 ─▶ R2 (needs V1) ─▶ R3 (needs V4) ─▶ R4 (gate: real phone use)
    ├─▶ M1 ─▶ M4 (permission mode at launch)
    └─▶ V1 (after A3) ─▶ V2 (after X0's listening test) ─┬─▶ V3 (needs W3)
                                                          └─▶ V4
    V1 ─▶ V6 (experimental; better after V2, V4) ;  V4 ─▶ V7 (high priority) ;  V5 ─▶ V8 (small)
    M2 + W4 ─▶ S1 ─▶ S2 ;  M2 + D2 ─▶ M3
    W4 + D1 ─▶ L1 ─▶ L2 ;  D2 + S2 + L1 + T1 ─▶ L3 ;  L1 + D2 + S2 ─▶ L4
    V2 + V4 + D1 ─▶ V5 ;  W2 + W3 + T2 + D2 ─▶ P1 (V5 for spoken stops) ─▶ P2
    W2 + K1 (improvement plan; merged 2026-10-19) ─▶ W5
    W2 ─▶ H2 ─▶ H3 ;  W2 ─▶ H4 ;  W2 + R1 ─▶ H1 ─▶ H5 (with R4) ─▶ H7 ;  H1 + H4 ─▶ H6 (gate: the server)
    A3 + D1 ─▶ G1 (phone: R2) ─▶ G2 (needs V1; V4 for hands-free)
    A5 + V4 ─▶ A7 (moving the conversation between threads)
    D4 ─▶ G3 ─▶ G4 (shares M3's MCP server) ;  G1 + G3 ─▶ G5 ;  G1 + G3 ─▶ G6
```

**Suggested order:**
1. X0, A1, A2, A3, A4, W1, M1, W2, T1, W5, T2, M4, D1 (done). *First
   milestone: text control of the app that acts without asking about the small things,
   with heavy work offloaded to sessions.* (Reordered 2026-10-19: trust moved ahead of
   D1, because a card for every action defeats the point of Duck. W5 moved ahead of T2
   once K1 merged: its plugin runs are Duck's own consequential tools, so T1's rules
   already cover them per action, while T2 is the larger step.)
2. W3 (done), W6, T4, **D2**, D4, **P1**. *Autopilot milestone: sessions, Duck's workers
   included, keep going while you're away, and plans run step by step.* (W6, T4 and D4
   added 2026-10-20: Duck's control of sessions without guessing from the screen. W6 is
   small and comes first; T4 starts with a CLI check and is dropped if the hook can't
   decide; D4 follows D2, when the workers' reliability matters most.)
3. V1, V2, R1, R2, V3, **V5**, **P2**. *Voice + phone milestone, including read-aloud,
   screenshots, proactive spoken updates, and unattended autopilot runs.*
4. M2, **M3**, W4, L1, S1, V4. *Conversation milestone: chat and rubber duck, hands-free, with
   long-term memory.*
5. L2, S2, **L3** (self-development: from here Duck can help build the rest), **L4**,
   **V7** (high priority, added 2026-10-22: Duck on the phone cuts itself off hearing its
   own voice; right after the step in progress), **V8** (small, added 2026-10-22:
   announcements no longer turn the mic on; alongside V7, right after it), R3, then B1,
   T3, D3; B2 only if quick browser actions turn out to need it; **R4** once
   R3 shows you really use Duck from the phone.

Track H (added 2026-10-20) runs alongside. **H8** (reminders, added 2026-10-23) comes
first of the track, right after the step in progress: it needs only steps that are built (W2, L1, V5, A5),
and it's something you'd use every day. H4 follows it on the same store. H2 is small and
needs only W2, so it can slot in anywhere for an early taste; H1 with R1; H3 after H2; H5 with R4, whose gate
it widens (the phone as the default assistant counts as real use); H6 when the home
server exists; H7 after H5. V6 is an experiment for any time after V1, best after V2 and
V4.

Track G (added 2026-10-21) also runs alongside. G1 is useful on its own and comes first,
then G3 and G4 (drawing, and drawing well) and G2 with the voice work. G5 follows G3. G6's
check-first can run any time; it decides whether G6 is built.

T2 goes live after the replay check in its done-when (the past week's prompts through
`decide`), not after days in shadow mode. Shadow stays available per project.

---

## Research notes (2026-10-18)

- **STT options compared:**
  - Parakeet TDT 0.6B v3 int8 (best accuracy per CPU unit, ~650 MB) vs Moonshine v2 (tiny,
    single-language models).
  - whisper.cpp (small is several seconds on CPU; turbo only on a GPU; some Windows Vulkan
    overlay layers crash it).
  - faster-whisper (needs Python: rejected) and Voxtral / Kyutai (too heavy for CPU).
  - Crates: `transcribe-rs` 0.3.x (Handy), `sherpa-onnx` 1.13.x (ASR + VAD + KWS + TTS in one),
    `whisper-rs` 0.16.
  - Wake words: Porcupine needs an online AccessKey; the sherpa-onnx KWS is the in-process
    choice if ever wanted.
- **STT on the GPU:** `transcribe-rs` has `ort-cuda` / `ort-directml` features; `whisper-rs`
  has `cuda` / `vulkan`. DirectML is reportedly in maintenance in favour of Windows ML (not
  verified), so CUDA is the primary path on the RTX 4060.
- **TTS (EN+RU) compared:**
  - Kokoro-82M: Apache, top open English model, **no Russian** (a Habr test got
    gibberish). Runs in Rust through `sherpa-onnx` / `ort`.
  - Silero `v5_6_ru`: neural auto-stress and intonation, about 91% homograph stress accuracy;
    **CC BY-NC**; PyTorch only, so a sidecar.
  - `kokoro-ru`: a community retrain with the Kokoro ONNX layout, OpenRAIL. Young, with
    ж/ш/х artifacts; good stress needs RUAccent (Python).
  - Qwen3-TTS 0.6B: Apache, 10 languages including RU, streams. Russian stress quality
    unverified; Rust ports experimental; ~2–3 GB VRAM (est.).
  - Piper `ru_RU`: tiny, espeak stress, noticeably robotic.
  - Skipped for Russian:
    - Chatterbox Multilingual: no Russian stress model per NVIDIA's own card.
    - XTTS-v2: non-commercial, and the company is defunct.
    - Fish/OpenAudio: CC-BY-NC-SA.
    - ESpeech / F5: needs reference audio; base checkpoint NC.
    - Orpheus, Kyutai, CSM, Zonos and similar: no usable Russian.
- **Windows Natural voices:** there is **no Russian natural voice** for Narrator, and the SAPI
  adapter is a self-described hack. edge-tts is natural and free, but uses an undocumented
  endpoint (ToS risk): fine for X0's listening test, not as a foundation.
- **Cloud TTS** at ≈ 0.9M chars a month:
  - Google Chirp 3 HD: $0 (1M free, then $30 per 1M).
  - Azure Neural: ~$6 (0.5M free; multilingual voices).
  - Yandex SpeechKit: ~$8 (best Russian prosody, weak English).
  - OpenAI gpt-4o-mini-tts: ~$15.
  - ElevenLabs: ~$45 or more.
- **End-of-turn detection:**
  - Pipecat **Smart Turn v3.x**: audio-based; BSD-2; ~8 MB ONNX; 23 languages including
    Russian; ~12 ms on a modern CPU (Daily's figure; third-party runs 36–83 ms). No published
    Russian accuracy, hence X0's own recordings.
  - LiveKit's turn detector: text-based, a Qwen2.5-0.5B fine-tune, ~400 MB RAM, Russian
    supported, under the custom "LiveKit Model License". Kept as an alternative if
    audio-only detection misfires.
  - Silero VAD for speech start and stop.
- **Cloud STT fallback** if ever needed: Groq whisper-large-v3-turbo at $0.04 per audio hour.
  The Claude API has no audio input.
- **MCP:**
  - The Messages API MCP connector reaches only public URL servers, not local stdio, hence
    the local `rmcp` host.
  - The Agent SDK spawns a Claude Code process per session and carries a coding-agent system
    prompt; wrong shape for a light assistant, and the guardrails rule it out.
- **No official Rust SDK.** The official TS SDK in the webview through the proxy gets typed,
  maintained API coverage without hand-written Rust types.
- **Firefox MCP bridge:**
  - An add-on plus a local MCP server on port 8765 and up. One server per client, and the
    add-on connects to all of them.
  - It works in your everyday profile (no `navigator.webdriver`).
  - Clicks are synthetic events, and some sites ignore them.
  - It needs `uv` / Python 3.10+.
- **Discord (dropped 2026-10-18):** a bot can only see DMs to itself and servers it has
  joined, and automating your own account is against the ToS. Not worth it next to the
  phone remote.
- **Unverified (X0 must confirm):**
  - STT VRAM and latency on the RTX 4060, the dGPU wake cost, and mixed-language accuracy.
  - TTS naturalness (only a listening test settles it), Qwen3-TTS Russian stress, and local
    first-audio latency.
  - The `web_search` / `web_fetch` type-string versions and Haiku support.
  - WebView2 hidden-window throttling.
  - Claude Code's permission modes and the exact `PermissionRequest` payloads.

---

## Open questions

| # | Question | Resolved in |
|---|---|---|
| 1 | ~~Languages?~~ **English and Russian** (decided 2026-10-18). Mixed-language utterances are the key test. | ✔ |
| 2 | ~~GPU?~~ **RTX 4060 Laptop, 8 GB; use it for voice** (decided 2026-10-18), on AC power by default. | ✔ |
| 3 | ~~Haiku or Sonnet as the main model?~~ **Sonnet; Haiku for summaries and other primitives** (2026-10-18). About $60 a month at moderate use; the soft limit degrades to Haiku on heavy months. Still open: the measured per-turn cost. | X0 |
| 4 | Do the consoles here bill to the subscription (so Opus sessions cost no API credits)? | X0 |
| 5 | ~~Budget defaults?~~ **Soft limit 80%, hard cap $90** (agreed 2026-10-18). | ✔ |
| 6 | ~~May the Assistant answer prompts?~~ **Yes, most of them, under the trust policy** (track T; decided 2026-10-18). The starter rules are in T1; they're tuned with the replay in T2. | T2 |
| 7 | Is the phone mic over Funnel/HTTPS acceptable, or do we also want Tailscale Serve HTTPS on the tailnet name? | R2 |
| 8 | ~~Discord?~~ **Dropped** (2026-10-18). | ✔ |
| 9 | Hotkeys: Ctrl+Space (drawer), Ctrl+Alt+Space (push-to-talk) and a trust-pause key: free of conflicts? | A3 / V1 / T1 |
| 10 | ~~Which TTS?~~ **Local: Kokoro `af_heart` (EN) + Silero `kseniya` (RU)**, chosen in the X0 listening test (2026-10-19). Chirp stays optional. | ✔ |
| 11 | ~~Firefox profile?~~ **Agent profile by default; personal profile on an explicit, reasoned request** (2026-10-18). | ✔ |
| 12 | ~~Paid TTS overage?~~ **Moot: local engines by default** (2026-10-19). Chirp is optional and never pays silently. | ✔ |
| 13 | ~~OCR language packs?~~ **Installed: `en-US`, `ru`** (checked 2026-10-18). | ✔ |
| 14 | ~~Phone voice?~~ **Desktop-synthesized (the same Kokoro/Silero voice everywhere)**; the phone's native TTS stays the offline fallback (2026-10-19). | ✔ |
| 15 | ~~Speakers or headphones?~~ **Both: talk-over must work on speakers too** (2026-10-18). **AEC3 with the playback reference** (X0, 2026-10-19: ~30 dB on the laptop speakers, no false barge-ins, interruptions caught in ~0.29 s; headphones need no AEC). Windows' communications processing isn't needed. | ✔ |
| 16 | ~~Name?~~ **D.U.C.K.**, "Duck" (2026-10-18). "Duck" is a common word, so a future wake word would be the phrase "Hey Duck" / «Эй, Дак», not the bare name. | ✔ |
| 17 | ~~Workspace?~~ **`C:\Users\mrsha\repos\Duck`** (created 2026-10-18); debug build uses `Duck.dev`. Still open: clean up old task folders after N days, or keep them (default: keep; the folder can be a git repo). | D1 |
| 18 | ~~Thresholds?~~ **5-hour < 70%, weekly < 80%; over them, run automatically on the API** (2026-10-18). | ✔ |
| 19 | ~~Worker model?~~ **Tiers: standard = Sonnet `medium`, involved = Sonnet `high`, serious = Opus `medium`**, chosen by Duck per task (2026-10-18). | ✔ |
| 20 | ~~Separate Duck from Workbench now?~~ **No: separable, not separate.** A `WorkbenchPort` boundary, the Duck Protocol for all surfaces, its own `duck.db` (2026-10-18). | ✔ |
| 21 | ~~Tailscale or public for the phone app?~~ **Public (Funnel) by default; Tailscale used automatically when it's on**, plus device-bound keys (2026-10-18). Device: **Nothing Phone (2a), Nothing OS 4.1, Android 16**. | ✔ |
| 22 | Glyph lights for Duck's state on the Phone (2a): worth the Nothing GDK API-key registration? | R4 |
| 23 | ~~Private GitHub repo for Duck's data?~~ **Yes** (2026-10-18). All Duck git work runs in the background: a mechanical lane for commits and pushes, Sonnet `medium` worker sessions for anything needing judgment. | ✔ |
| 24 | ~~Housekeeping cadence?~~ **Weekly on Sunday; if missed, on the next Duck start** (2026-10-18). Retention default: keep results, prune bulky intermediates after 30 days. | ✔ |
| 25 | ~~Autopilot defaults?~~ **Compact only after a finished step, judged per step (usually yes); never mid-job. Continue with "continue the implementation" / "proceed to the next step", or a situational prompt** (2026-10-18). Max steps per run: default 5, adjustable. | ✔ |
| 26 | ~~Quiet hours?~~ **All etiquette is configurable; quiet hours optional and off by default; manual DND (with durations and a voice command) is the main control; a master Speak toggle gates all voice output** (2026-10-18). | ✔ |
| 27 | ~~Music service?~~ **YouTube Music** (comes with the YouTube subscription), behind a provider interface; **Spotify** only if you switch for its API (2026-10-20). | ✔ |
| 28 | ~~Duck with the PC off?~~ **An always-on home server runs Duck's core** (H6), **plus a fallback brain on the phone with its own capped key** (H7) (2026-10-20). Revised 2026-11-19: the core runs on whichever instance is main, the server is Fedora (`fleet-plan.md`). Still open: the server's hardware. | H6 → fleet |
| 29 | Steam Web API key for playtime and friends, or the local files only? | H2 |
| 30 | Which Google plan do you have (AI Pro or Ultra), and do its developer credits pay for Gemini image generation? Decides G6's route. | G6 |
| 31 | Drawing over the subscription thresholds: **wait for the window** (proposed default, to keep API credits) or fall back to an API worker as other tasks do? | G3 |
| 32 | A pen or touch screen on the PC? Changes how much the desktop sketch pad needs beyond the mouse. | G5 |
| 33 | ~~How long to keep attachments?~~ **As long as a message or task names them, plus a week** (G1, 2026-10-23). | ✔ |

---

## Progress tracker

| Step | Title | Status |
|---|---|---|
| X0 | Spike: check the assumptions | ☑ (the phone echo run waits for R2) |
| A1 | API key in the keychain + loopback proxy + usage ledger | ☑ |
| A2 | Assistant engine: loop, tool registry, threads | ☑ |
| A3 | The Assistant drawer (desktop UI) | ☑ |
| A4 | Deleting threads | ☑ |
| A5 | Several threads at once: unread, the overview, threads Duck starts | ☑ |
| A6 | Thread compaction | ☑ (a real long thread not tried yet) |
| A7 | Moving the conversation between threads | ☑ (live: by voice on the desktop and the phone, not tried yet) |
| W1 | Read tools | ☑ |
| W2 | Action tools + the confirmation policy | ☑ |
| W3 | Session summaries | ☑ |
| W4 | Core memory (the always-loaded profile) | ☑ (not tried in the app yet) |
| W5 | Project toolbar tools | ☑ |
| W6 | Screen and keys: Duck's hands on the terminal | ☑ |
| M1 | Model per Claude Code session | ☑ |
| M2 | Effort routing, Haiku workers, budget-aware degrade | ☑ (not tried live yet) |
| M3 | Subscription brain: headless Claude Code as the fallback main thread | ☑ (not tried in the app yet) |
| M4 | Permission mode at launch | ☑ |
| D1 | Worker sessions: workspace, brief, result contract | ☑ |
| D2 | Offload routing, subscription-limit awareness, Duck as the worker's user | ☑ |
| D3 | Session-backed thinking modes (experiment) | ☐ (built 2026-10-22; done when you've run a 15-minute duck on it and decided) |
| D4 | Headless workers over stream-json | ☑ |
| B1 | Web search and fetch | ☑ (not tried in the app) |
| B2 | MCP host + your Firefox | ☐ (built 2026-10-22; done when you've tried the done-when items in the app) |
| V1 | Push-to-talk with local STT on the GPU (desktop) | ☑ (holding the key in the app not tried yet) |
| V2 | Natural spoken replies | ☑ (the phone half built in R1/R2) |
| V3 | Read-aloud and screen reading | ☑ (the desktop's speakers not tried live) |
| V4 | Hands-free conversation mode | ☑ (live: talking over Duck on speakers, and the phone, not tried yet) |
| V5 | Proactive announcements | ☑ (the reply window, built with V4, removed in V8) |
| V6 | Wake word on the PC (experimental) | ☐ (built 2026-10-22, off by default, sensitivity 0.5 from the sweep; done when measured in your room) |
| V7 | Duck stops hearing itself on the phone (high priority) | ☐ (built 2026-10-22; done when measured on your phone) |
| V8 | Announcements don't turn the mic on (small fix) | ☑ |
| V9 | Voice messages to sessions (desktop and phone) | ☑ (live test owed) |
| L1 | Long-term memory: files, index, recall | ☑ (not tried in the app yet) |
| L2 | Consolidation, journal, and recall quality | ☑ (not tried in the app; hit-rate review 2026-11-05) |
| L3 | Self-development through Opus sessions | ☑ (not tried in the app; no real Opus branch yet) |
| L4 | Routines, backup and housekeeping | ☑ (not tried in the app; the backup remote waits for your OK) |
| S1 | Modes: chat and rubber duck | ☑ |
| S2 | Skills and user-defined modes | ☑ (not tried in the app) |
| R1 | Assistant endpoints on the remote server | ☑ |
| R2 | PWA Assistant tab with mic | ☑ (a real phone not tried yet) |
| R3 | The PWA as an app: shortcuts, share target, Duck start view | ☑ (not tried on the phone) |
| R4 | Android companion app (gate: R3 sees real use) | ☑ (built ahead of the gate; emulator only) |
| T1 | Trust engine for the Assistant's own actions | ☑ |
| T2 | Auto-answering Claude Code permission prompts | ☑ |
| T3 | Learning loop: promote rules, questions and plans | ☑ (not tried in the app) |
| T4 | Permission answers through the `PermissionRequest` hook | ☑ |
| P1 | Autopilot loop for one session | ☑ |
| P2 | Unattended runs: limits, windows, stalls, checklists, several sessions | ☑ (the overnight run not tried yet) |
| H1 | Host-bound tools | ☑ |
| H2 | PC tools: Steam, media keys, weather | ☑ |
| H3 | Music and video | ☑ |
| H4 | Duck's reminders and timers | ☑ |
| H8 | Reminders: project and general, with a widget | ☑ |
| H5 | The phone as a host (with R4) | ☑ (emulator only) |
| H6 | Duck on the home server: superseded by `fleet-plan.md` (F1–F8) | ☐ |
| H7 | The phone's fallback brain | ☑ (before H6; emulator only, no real phone key yet) |
| G1 | Attachments: paste, drop and pick files into Duck | ☑ (desktop by hand and the phone's camera not tried; workers can't make .xlsx without a shell) |
| G2 | Talking about what you drop | ☑ (by hand with the key, the mic and a phone share not tried yet) |
| G3 | Drawing workers and the canvas | ☑ (the drawer's canvas and the phone's viewer not tried by hand yet) |
| G4 | The worker sees its drawing | ☑ |
| G5 | Sketch pad on the PC and the phone | ☐ (built and checked through the engine; drawing on the pad by hand is yours to try) |
| G6 | Concept images through your Gemini subscription | ☐ (built, route 1; done when tried with your Gemini API key) |
