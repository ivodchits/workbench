# Autonomous mode — Design and Development Plan

> **Status: design agreed (2026-12-05); AM1.1–AM6.4 and AM4.3 built (2026-12-05/06).** The three big
> questions are settled (see "Settled decisions"). The proposed defaults stand unless
> changed.

Workbench 3.0.0. A project can be switched into **autonomous mode**: instead of tabs and
sessions, the project shows a control room. An orchestrator keeps worker sessions busy
on the project. It sends you the decisions it shouldn't make alone, and posts the news
you should know. You can interject at any moment.

The goal is faster development without losing quality and without losing your say.

Steps follow the main plan's format (`claude-code-workbench-development-plan.md`): one
step per Claude Code pass, each with **Depends on**, **Build**, **Key files** and
**Done when**. The main plan's Definition of Done applies. A step that can only be
proven over hours of real use is built and tested against fakes and a scripted
engine, and gets "live test owed".

---

## Words

| Word | Meaning |
|---|---|
| **Run** | One use of autonomous mode on a project: from the prompt you start it with to Turn Off (or its own finish). It is kept afterwards as history. |
| **Brief** | What you asked the run to do: the start prompt, plus the "turn off when done" checkbox. |
| **Task** | A unit of work on the run's board. It comes from the brief, a project plan, your later messages, or the orchestrator's own proposal (approved or defaulted). |
| **Worker** | A Claude Code session doing one task in a worker slot. It is a normal Workbench session, visible in the regular view. |
| **Slot** | A long-lived worktree that a worker runs in. It is reset to main for each new task, so builds stay warm. |
| **Shepherd** | The per-worker loop: today's autopilot (`autopilot.ts`), reporting to the orchestrator instead of to Duck's thread. |
| **Orchestrator** | The run's big-picture mind: one Opus thread on Duck's engine, in its own mode with its own tools. |
| **Decision** | Something put to you in the decision panel: a question, its options, an optional default and the task it belongs to. |
| **Post** | An entry in the feed: news, a decision the orchestrator made itself (open to overrule), your answered decisions, your messages and the replies to them. |
| **Ledger** | The run's durable record: tasks, decisions, posts, your messages (verbatim), events and the notebook. Everything the run must not forget lives here, not in a model's context. |
| **Notebook** | A markdown file the orchestrator keeps for itself: standing instructions, what it has learned, current priorities. |

## How it fits together

```
 you ── autonomous view (desktop / phone) ──▶ run store (duck.db: auto_* tables + run folder)
            ▲  decisions, feed                     │ events (batched)
            │                                      ▼
            └──────── posts, asks ◀──────── orchestrator (Opus thread, Duck engine, mode "orchestrator")
                                                   │ tools: board, workers, ask, post, docs, digests
                                                   ▼
                               shepherds (autopilot per worker, Sonnet low)
                                                   │ prompts, answers, /compact
                                                   ▼
                     workers (Claude Code sessions, Opus medium, one per slot worktree)
                                                   │ land: rebase → tests → ff-merge (one at a time)
                                                   ▼
                                               main branch
```

- **Duck's boundaries hold.** The orchestrator reaches Workbench only through
  `WorkbenchPort`. Its state lives in duck.db (`auto_*` tables) and in a run folder:
  `<app data>/autonomous(.dev)/<run id>/`. The UI talks to it through the Duck Protocol,
  so the phone gets it for free.
- **Duck stays your assistant.** It isn't the orchestrator: the jobs differ in prompt,
  tools, model and context lifecycle. It gets read tools over runs ("how's the run
  going?") and can relay a message into a run's inbox (AM6.3).

## Who thinks what

Each layer does the cheapest job that is still good enough. The expensive model sees
only what the cheap ones distil.

| Layer | Model | Runs on | Sees | Decides |
|---|---|---|---|---|
| Workers | Opus 5.5, medium (high when you ask) | subscription, PTY sessions | the code | how to do the task |
| Shepherds | Sonnet 5.5, low (today's autopilot review) | API | one worker's latest turn, its plan and checklist | continue, compact, wait; answers small single questions; flags news |
| Orchestrator | Opus 5.5, medium (high for planning turns) | API up to a daily cap ($7), then the subscription brain | events, digests, the board, the docs it chooses to read | what to work on, which questions are yours, what's newsworthy, routing your messages |
| Primitives | Haiku 5.5 | API | a transcript slice | digests, titles, deduplicating news |

**Why Opus for the orchestrator.** Opus 5.5 costs $4/$20 per MTok, about twice Sonnet
5.5 ($2/$10), not five times as older Opus did. The orchestrator's judgments are the
ones where quality compounds: what matters to you, what can wait, what to do next.
Sonnet stays in the shepherd, where the judgments are narrow and checklist-shaped and
already proven.

**Rough cost, on the API** (an estimate to check in AM7.1). The thread grows from the
briefing (~30K) to the refresh threshold (350K), so the cached context averages ~190K. A
turn reads that (~$0.04), writes ~5K of new input to the 1-hour cache (~$0.04) and
produces ~3K of output, thinking included (~$0.06): **≈ $0.12–0.15**. With events
batched, that's 10–20 turns an active hour: **≈ $1.5–3 an hour**. The $7 cap therefore
buys roughly 3–4 active hours on the API a day. Shepherd reviews add roughly $0.3–0.5
an hour for 3 workers. Haiku is noise.

**The daily cap.** The orchestrator thinks on the API until autonomous spend for the day
reaches a cap ($7 by default; a setting). It then moves to the subscription brain
(M3: headless `claude -p` with the orchestrator's tools over `/duck/mcp`) for the rest
of the day, and back to the API after local midnight.

**Overriding it.** The brain has three settings:
- **auto:** the cap rule above. The default.
- **API:** stays on the API past the cap.
- **subscription:** moves to the subscription now, even under the cap.

You set it by saying so in the feed ("keep using the API", "switch to the
subscription") or with the brain chip in the view's header. The chip shows "API · $3.20
of $7" or "subscription". An override holds until you change it or the run ends: it
doesn't lapse at midnight. Every switch is a post. On API past the cap, Duck's monthly
budget is still the hard stop: at its cap the proxy refuses, and the run moves to the
subscription and says so.

The move is a rotation (below): the new thread, on the other brain, starts from the
briefing. Nothing is carried in either brain's private context, so there's nothing to
lose. The cap is on top of Duck's own monthly budget, metered under purpose
`autonomous`, so a run can't eat Duck's month. Shepherd reviews and Haiku calls stay on
the API past the cap: they cost cents. The main plan's "never headless on the
subscription" guardrail is relaxed for the orchestrator only. Workers stay PTY sessions.

## The orchestrator's context: lossless by design

The fear is that a long run compacts the orchestrator and something you said gets lost.
The design answer is that **the orchestrator's context is a cache, never the record**.

1. **Everything that must survive is written to the ledger when it happens.** This
   covers:
   - your brief and every message, verbatim
   - every decision with its answer and who answered it
   - every task and its state
   - every post
   - the orchestrator's own decisions with their reasons
   - the notebook

   The orchestrator's tools write the ledger. Its prose doesn't count until it is
   written there.
2. **Workers' transcripts never enter it raw.** It gets the following, all bounded in
   size:
   - the shepherds' verdicts and news candidates
   - Haiku digests on demand (`worker_digest`)
   - bounded raw tails only when it asks (`read_worker_tail`)
3. **Events are batched.** These wake it at once:
   - your message
   - a question escalated by a shepherd
   - a task finishing, landing or failing
   - a decision's timer running out

   News candidates and progress wait in a batch, flushed every ~10 minutes or at 5
   items. A heartbeat every 30–60 minutes fires only if something changed.
4. **Rotation instead of compaction.** Past a threshold (default 350K input tokens, a
   setting; the window is 1M),
   after the turn in progress ends:
   - the orchestrator writes a handoff into the notebook;
   - a new thread starts. Its first message is a **briefing built by code from the
     ledger**, not by a model: the brief, the settings, every standing instruction of
     yours (verbatim), the board, the open decisions, the last N posts, the notebook and
     an index of the project's docs;
   - `search_run` lets it look up anything older (posts, messages, decisions) on demand.

   The same path moves the orchestrator between brains at the daily cap. A rotation
   can then lose nothing that was in the ledger. A test (AM5.1) runs a long
   scripted run through several rotations and checks a list of things that must
   survive.
5. **Caching.** A stable system prompt and tool list (1-hour cache breakpoint).
   Volatile state goes in event messages, never in the prefix. Old tool results are
   cleared with context editing, as Duck's threads do today.

## Keeping the work going

- **How many workers.** A worker blocked on your answer counts toward none of the
  numbers below.
  - **Your tasks:** tasks you set explicitly, in the brief or later in the feed, get as
    many workers as there are independent tasks ready to start. That can be more than
    3, and continues up to the pause line and the ceiling.
  - **Ceiling:** at most 10 workers at once, a run setting. Tasks beyond it wait in the
    queue. Slots made beyond the usual target are deleted when the run ends, to reclaim
    disk.
  - **Work the run chose:** plans beyond the brief, proposals and improvement get the
    target, a setting (default 3), and are throttled first.
  - **Never idle:** at least one worker is always busy, except as noted below.
  - **Not a project limit:** there is no limit on how many projects run at once. Each
    project has one live run.
- **A task you add mid-run:** the orchestrator either starts a new worker for it or
  hands it to a running worker. It hands it over when the task belongs to that worker's
  task: a fix to what it is building, or a follow-up that needs its context.
- **A question from a worker:**
  1. The shepherd settles small single-choice questions itself (as autopilot does now)
     and logs them.
  2. Everything else goes to the orchestrator. It decides by the docs:
     - **Answer it itself** when the answer is low-stakes, easy to overrule later, and
       the docs or your earlier words support it. The answer is posted as
       "decided — reply to overrule".
     - **Ask you** when the docs don't cover it, it's costly to undo, it's about
       product or UX taste, or you asked to be asked about this kind of thing.
- **The one-minute rule:** a question waiting on you for 60 s, with that worker unable
  to go on, means another worker starts on the next task, if the brief allows more work.
- **Choosing the next task:**
  1. Open tasks from the brief.
  2. Then the project's plans, in their order, if the brief or the checkbox allows going
     beyond the brief.
  3. Then proposals.

  When the choice isn't obvious, it is posted as a decision with a default that
  **starts at once**. If you later pick something else, you get three choices:
  - discard the started work
  - keep it and run yours in parallel
  - keep only the started work
- **The checkbox:**
  - **On (turn off when done):** no new tasks beyond the brief. The last workers finish,
    then the run writes its report and turns itself off.
  - **Off:** the run continues past the brief.
- **Improvement sessions:** when there's no clear task and the next-task question goes
  unanswered, at most **one a day per project**. It starts as a read-only review that
  produces findings, with evidence. The orchestrator then holds them to an importance
  bar (real bugs, fragility, risk; never taste or churn). Only what passes is built,
  with a post saying what and why. Nothing passes → nothing changes, and that's a
  valid outcome.
- **Subscription limits:**
  - Work the run chose is throttled first: past 70% of the 5-hour window, at most 2 of
    those workers; past 80%, at most 1.
  - Your tasks aren't throttled. The whole run pauses at the pause line: 90% of the
    5-hour window or 85% of the week (autopilot's existing lines). It posts the reset
    time.
  - **Ignore the limits** (a run setting, or just say so in the feed at any time): the
    pause line moves to 95% of both the 5-hour window and the week.

  The rule "at least one worker always" yields only to these limits and to the
  checkbox.
- **Stop / Continue:** Stop is for "this is going the wrong way".
  - **Stop:** interrupts every worker's turn (Esc; the conversation is kept), freezes
    the decision timers, and starts nothing new.
  - **While stopped:** the orchestrator keeps listening. What you say is acted on at
    once: the board is changed, tasks are dropped or rewritten, and corrections are
    prepared for the right workers.
  - **Continue:** each worker gets its own next message: the correction meant for it,
    or "carry on" if nothing changed. A worker whose task was dropped isn't resumed.
  - **Stopped workers stay stopped.** While stopped, a reply only drafts what Continue
    sends. Nothing is sent to a worker before Continue.
- **Turn Off:** ends the run. You choose "stop now" or "let the running steps finish".
  Worker sessions stay as ordinary sessions. Unlanded work is listed in the final
  report with its slot and branch, never deleted.

## Where the work happens

- **Slots.** Each slot is a worktree made once with the project's
  `worktreeSetupCommand`. It is reused task after task: `git checkout -B
  agent/<run>-<task> <main>`, then a clean check. Warm builds matter. For Workbench
  itself, a fresh worktree means npm ci, the PWA and office builds, and a cold cargo
  build. A slot is never shared by two live workers.
- **Workers are ordinary PTY sessions.** They get hooks, the statusline, context
  percentage, `/compact` and the media tool. You can take one over in the regular view.
  Ordinary sessions gain an effort setting (today only Duck's workers have one).
- **Permissions** (settled):
  - Workers run in Claude Code's **auto** permission mode, so almost nothing asks.
  - The rare prompt that still comes up (a force-push, something potentially harmful)
    goes from the trust watcher to the orchestrator, and from there to you, always.
  - The watcher adds its assessment and the orchestrator adds the task's context.
    Neither approves it on its own.
  - The worker waits. The one-minute rule starts other work meanwhile.
- **Landing a task** (straight to main, settled):
  1. The worker rebases onto the current target, runs the tests its project's docs
     require, and commits.
  2. Workbench merges with `--ff-only` under a per-project land lock.
  3. If the target moved meanwhile, it repeats.
  4. Conflicts go back to the same worker, which has the context to resolve them.
  5. A failure after two tries becomes a decision for you.
  6. **Your own checkout.** A fast-forward updates the project's main checkout, the
     one you work in.
     - If your uncommitted changes touch the same files, git refuses. The landing waits
       and posts why, and retries when they're committed or gone.
     - A dev server running from that checkout will reload on landed changes.
  7. **Nothing is pushed during the run** (settled). When the run ends, after the final
     report, main is pushed once. A failed push is a post, and the report says so.
- **Exclusive resources** (one dev server port, one device):
  - The project's docs or the run settings name them.
  - The orchestrator serialises the tasks that need them.
  - Later, workers may get a small `autonomous` MCP tool (beside `show_media`) to take
    and release them, and to report news or media directly.
  - Resources belong to a machine: a dev server port on the laptop doesn't clash with
    one on the desktop (see below).

### Which machine does the work (agreed 2026-12-05; built in AM6.4–AM6.7)

- **The home machine** is the device where you turned autonomous mode on: the machine
  of the run's project. The run records it (its fleet id, and its name for showing).
  The orchestrator thinks where Duck runs (the main), wherever the work happens.
- **By default every task runs at home:** its slot, its worker session, its tests and
  its landing are all on the home machine. A user with one machine never sees any of
  this.
- **You can put a task on another machine.** Each task has a `machine`: empty means
  home. You set it:
  - in words, in the brief or a message ("do the shader task on the laptop"), which
    the orchestrator carries out with `add_task` / `update_task`;
  - or from the task's machine chip in the feed and the decision cards: a menu of your
    machines that have the project, home first, and those that are off marked "wakes"
    or "off";
  - or from the phone (AM6.2) and through Duck (AM6.3).

  The orchestrator never moves a task to another machine on its own, only on your
  words, as with the brain. Only a task that hasn't started can move. A started one is
  stopped and put back in the queue first; its work stays on its branch where it ran.
- **Starting it there.** `start_worker` finds the run's project on that machine with
  the existing multi-machine support. That is the same project by its git remote,
  else by name: `name@machine`, resolved when the task starts, not when you set the
  machine. Then:
  1. The home machine's target branch goes there first, as a git bundle over the
     fleet link (F5.2's bundles), so the worker starts from the run's main, not from
     whatever that machine's checkout holds.
  2. The fleet port routes `startWorker` to that machine's Workbench, which makes its
     slot (that machine's worktree area and setup command) and opens the session in
     auto mode.
  3. Its trust watcher routes a permission prompt to the run, as at home. The
     shepherd drives the session from the main through the fleet port, as Duck's
     autopilot does for remote sessions today.

  The task's posts and cards show `@laptop` beside its title, and its start post names
  the machine.
- **The machine is off:**
  - If it can be woken (`list_machines`' canWake), `start_worker` wakes it
    (`wake_machine`, up to 90 s) and starts the task once it connects.
  - If it can't be woken, or doesn't come up, the task stays queued and waits for
    that machine. This is the run's own version of `wait_for_machine`. A post says so,
    and when the machine connects an inbox event (`machine_online`) wakes the
    orchestrator, which starts it then.
  - Meanwhile the run's other work goes on: the free slot takes the next task.
  - It never falls back to home silently. After 30 minutes of waiting it becomes a
    decision: "wait for the laptop" (the default), "run it here instead", or "drop
    it".
- **The machine goes off mid-task:** the task is blocked ("the laptop went away"),
  and its work stays on its branch in that machine's slot. When the machine
  reconnects, the shepherd picks the session up again. After 30 minutes you get the
  same decision. "Run it here" then starts again at home, and the post says the
  partial work waits on the laptop's branch.
- **The machine doesn't have the project:** nothing is started there. A decision asks
  where it should run instead: here, another machine that has the project, or drop
  it. There is no default. The menu never offers such a machine in the first place.
- **Landing a task from another machine.** The worker rebases onto the home target,
  which is sent to it as a fresh bundle, and runs the docs' tests on its machine.
  Its branch then comes back home as a bundle. The lander fetches it as
  `agent/<run>-<task>` and fast-forwards the home target under the land lock, as for
  any task; if the target moved meanwhile, it repeats. Nothing is pushed to origin
  during the run, so settled decision 2 holds. Conflicts go back to the same worker,
  on its machine.
- **Limits:** the run's ceiling counts workers on every machine. Exclusive resources
  are per machine. The subscription's limits are the same account wherever a worker
  runs.

## The view

**Desktop** (replaces `<Workspace/>` in `App.tsx`. The dock is hidden, not unmounted,
so its API and sessions keep working):

- **Before a run:**
  - one prompt box, in the same style as the session composer
  - the checkbox "turn off when everything asked is done"
  - a settings line: workers (3), model and effort for workers (Opus · medium)
  - below them, the project's past runs
- **During a run:** two vertical panels under the title bar.
  - **Decide (left).** One tab per task or worker with open decisions, each with a
    count. Each decision shows:
    - the question and its context
    - the media
    - the options (with the default marked)
    - "type your own"
    - for worker questions, which worker is waiting and for how long

    Answered decisions leave the panel and are recorded in the feed.
  - **Now (top, AM4.3).** Under the header, always in view: each task a worker has
    in hand, what it's doing, where, for how long and the last thing posted about
    it, then the rest of the board counted.
  - **Feed (right).** A chat-like stream. Each post is tagged with its task, can carry
    media, and has a reply button (which puts "replying to …" over the composer).
    The orchestrator's own decisions are marked "decided — reply to overrule". At the
    bottom is the composer, which sends to the run's inbox.
- **Controls:**
  - At the top right of the view: **Turn Off** and **Stop / Continue**.
  - In the title bar, right of Duck's cluster: **Switch**, which toggles this view
    against tabs and sessions for the active project. It is shown only for a project
    that is in autonomous mode.
- **The rail:** a project in autonomous mode gets a badge: running, paused or waiting
  on you, with the count of open decisions.

**Phone** (PWA, plain DOM like the rest of it): a per-project autonomous screen with
one pane at a time and a button to switch between Decide and Feed. It has the same
cards and the same composer. It is reached from the dashboard's project label when
that project has a run.

**History:** a past run opens read-only in the same two panels, plus:
- the board
- each worker's decisions log
- links to the worker sessions' transcripts
- media for as long as the files are still on disk; a missing file shows as gone

Run folders and their decision logs are exempt from the weekly prune.

## Data

duck.db, migration `auto_*`:

- `auto_runs`: id, project, brief, `stop_when_done`, settings JSON, state (`running`,
  `paused`, `finishing`, `off`), started, ended, budget spent, the orchestrator's
  thread id (and its predecessors), the home machine (AM6.4).
- `auto_tasks`: id, run, title, source (`brief`, `plan`, `user`, `proposal`,
  `improvement`), plan path, state (`queued`, `running`, `blocked`, `landing`, `landed`,
  `dropped`, `failed`), slot, session, model, effort, timestamps, machine (empty for
  home; AM6.4).
- `auto_decisions`: id, run, task, kind (`worker_question`, `ask`, `next_task`,
  `overrule_followup`), question, options JSON, default, media ids, state (`open`,
  `answered`, `defaulted`, `withdrawn`), answer, answered by, timestamps.
- `auto_posts`: id, run, task, kind, body, media ids, reply_to, author (`you`,
  `orchestrator`, `system`), at.
- `auto_events`: the orchestrator's inbox and outbox, for replay and debugging.

Files under `<app data>/autonomous(.dev)/<run id>/`: `notebook.md`, task plans (the
generated-plan format), worker decision logs and the final report.

## Settled decisions (2026-12-05)

1. **The orchestrator's brain:** Opus 5.5 on the API until a daily cap ($7 default),
   then the subscription brain (headless) for the rest of the day. You can override it
   either way at any time: API past the cap, or the subscription under it. The
   orchestrator refreshes its thread at ~350K tokens.
2. **Landing:** straight to main: rebase, the docs' tests, fast-forward merge, one task
   at a time. Every landing is posted. The push happens once, when the run ends.
3. **Autonomy:** normal from the start.
4. **Worker counts:**
   - Your explicit tasks run as many workers as they need, with no throttle and a
     ceiling of 10.
   - Work the run chose runs at a target of 3, throttled at 70% and 80% of the 5-hour
     window.
   - Everything pauses at 90% of the 5-hour window or 85% of the week, or at 95% of
     both when you say to ignore the limits.
5. **Permissions:** workers in auto mode. A rare permission prompt goes from the watcher
   to the orchestrator and on to you, and is never approved without you.
6. **Notifications:** every decision that reaches the panel notifies you. On the desktop
   that's the needs-you alert and an OS notification, and the phone gets a push. A
   decision the orchestrator settles itself is a post, not a notification.
7. **Where tasks run** (added 2026-12-05): by default on the machine where you turned
   the mode on. You can put any task on another of your machines, and its session
   starts there; it lands back home without a push. A machine that's off is woken or
   waited for, never silently replaced. See "Which machine does the work".

## Defaults (agreed 2026-12-05 unless marked)

1. One live run per project. Several projects may each have one, and they share the
   subscription throttle.
2. **Workers are full PTY sessions** (agreed), never headless. They have more
   capabilities, and you can take one over.
3. The orchestrator decides from the project's docs and plans (`CLAUDE.md`,
   `documentation/`, plan files). What they don't cover goes to you.
4. Normal autonomy from the first run (settled): the orchestrator answers small,
   easily overruled questions itself and posts them as "decided — reply to overrule".
   The metrics in AM7.1 watch its overrule rate.
5. **The feed bar** (agreed): anything you might need to know about the work, or might
   want to overrule. That covers tasks started and landed, decisions made, design
   choices, surprises, failures, scope changes and media. A finished plan step gets a
   one-line post too, written from the shepherd's review with no orchestrator turn.
   Routine progress stays out.
6. **Media** (agreed): only what a session shares on purpose, through `show_media`,
   reaches the run. It attaches to the worker's open decision, else to its next post.
   Screenshots a session takes for itself (scratchpad files it reads) never do.
7. **Stop and Continue** (agreed), as described under "Keeping the work going". Your
   words while stopped shape what Continue sends.
8. **No limit on projects** (agreed): one live run per project, any number of
   projects.

---

## Phase AM0 — Design sign-off

This document. The three questions were settled on 2026-12-05. The defaults stand
unless changed.

## Phase AM1 — The shell

### Step AM1.1 — Runs: records and lifecycle
- **Goal:** A run exists, persists and moves through its states, with no orchestrator
  yet.
- **Depends on:** AM0.
- **Build:**
  - The `auto_*` tables and Rust commands under `src-tauri/src/assistant/autonomous/`.
  - The run folder.
  - The run state machine (`running`, `paused`, `finishing`, `off`), with one live run
    per project.
  - Protocol messages and events for runs, decisions, posts and the inbox.
  - The webview store `src/autonomous/` (behind `WorkbenchPort` for anything outside
    Duck).
  - Exempting run files from housekeeping's prunes.
- **Key files:** `src-tauri/src/assistant/autonomous/` (new), `src-tauri/src/db/`,
  `src/assistant/protocol.ts`, `src/assistant/housekeeping.ts`, `src/autonomous/`
  (new).
- **Done when:** runs can be created, paused, continued and turned off from tests and
  survive a restart. A run that was live when the app quit comes back paused. Prunes
  leave run files alone.
- **Built (2026-12-05):**
  - The state machine is checked in Rust (`autonomous/store.rs`), where two surfaces'
    presses meet. A paused run remembers what it continues as (`resume_to`: running or
    finishing). Pressing what's already true is allowed and changes nothing.
  - Value sets (states, kinds, sources) are checked in Rust, not by `CHECK`
    constraints, so later steps can add one without rebuilding a table. Decision
    kinds `permission` and `landing` were added for AM2.1 and AM2.3.
  - A decision is closed once: a second answer (the phone, a moment later) is refused.
  - Everything you do to a run is written twice: a post (the feed) and an inbox event
    (the orchestrator's, kept until it marks it handled). A reply carries the quoted
    post's text.
  - The run folder (`autonomous(.dev)/<run>/`: `notebook.md`, `plans/`, `decisions/`)
    lies outside every prune's root; a test runs the prunes and checks it.
  - Duck's clean-up of idle threads keeps a live run's orchestrator thread.
  - The phone's message allowlist (`remoteBridge.ts`) doesn't take `auto.*` yet: that
    is AM6.2. Events already reach every surface.

### Step AM1.2 — The view and the switch
- **Goal:** Entering autonomous mode on a project shows the control room in place of
  the dock.
- **Depends on:** AM1.1.
- **Build:**
  - **Mode store:** a per-project store shaped like `state/viewMode.ts`.
  - **App:** `App.tsx` hides `<Workspace/>` (never unmounts it) and shows
    `<AutonomousView/>`.
  - **Title bar:** a Switch button right of `DuckButton`, in `PaletteButton`'s style.
  - **The start screen:**
    - a project-level composer: `PromptComposer`'s pure parts plus its own send path,
      with image paste and file drops
    - the checkbox
    - the settings line
    - the past runs list
  - **The running layout:** the two panels, still empty, and the controls wired to
    AM1.1.
  - **Rail:** the rail badge.
  - **Entry points:** "Autonomous mode" in the project's context menu and the command
    palette.
- **Key files:** `src/App.tsx`, `src/panels/Autonomous/` (new), `src/state/autoMode.ts`
  (new), `src/panels/PromptComposer.tsx` (split out the reusable parts),
  `InstanceManager`.
- **Done when:**
  - Entering the mode and switching back and forth keeps every session alive.
  - Starting a run with a brief moves to the running layout. Stop, Continue and Turn
    Off change the state.
  - The past runs list shows finished runs.
- **Built (2026-12-05):**
  - The control room covers the dock rather than replacing it: the dock stays mounted
    at its size (`visibility: hidden`), so its terminals are never resized and its
    sessions run on.
  - `state/autoMode.ts`: a project is in the mode once entered, and always while it
    has a live run; leaving is refused while one is live.
  - `autonomous/client.ts` follows the `auto.*` events, and opens every live run so the
    Switch and the rail badge can count its open decisions.
  - The composer (`RunComposer`) is the session composer's look with its own send
    path: pasted images and dropped files are stored as Duck attachments, which the
    weekly prune now keeps while a post or decision refers to them.
  - A past run opens read-only in the running layout (AM6.1 adds the board, the logs
    and the transcripts).
  - The decision cards and the feed are basic (options, type your own, reply). AM4.1
    and AM4.2 grow them.
  - Checked in the dev app, from seeded data and window captures only: the start
    screen, the Switch, the rail badge, and a run live at quit coming back stopped
    with its decision and feed.
  - **Live test owed:** clicking through Start, Stop, Continue and Turn Off, and
    answering a decision, in the real app. Not scripted, to keep out of a desktop in
    use.

## Phase AM2 — Workers

### Step AM2.1 — Slots and workers
- **Goal:** A run can put a task into a worker session in its own warm worktree.
- **Depends on:** AM1.1.
- **Build:**
  - **Slots:** made with the setup command and reused per task (branch reset plus a
    clean check), listed in the run settings.
  - **Effort:** an effort setting for ordinary sessions (`--effort` through
    `session_args`).
  - **Permission mode:** workers launch in auto. A permission prompt from a run's
    worker is routed to the run (watcher assessment attached) and never auto-approved.
  - **Port:** `port.startWorker(run, task, slot, model, effort, prompt)`. The session is
    tagged with its run and task, and the rail groups a run's workers under the
    project.
  - **Resources:** the exclusive-resource setting.
- **Key files:** `src-tauri/src/git/mod.rs`, `src/state/worktree.ts`,
  `src-tauri/src/pty/mod.rs` (`session_args`), `src/assistant/port.local.ts`.
- **Done when:**
  - Three workers run at once in three slots on a scratch repo.
  - A second task in a slot starts from fresh main with the build cache intact.
  - Worker sessions show in the regular view.
- **Built (2026-12-05):**
  - **Slots** (`git::prepare_slot`): `<project folder>-slot-<n>` in the worktree area,
    made with `git worktree add -B` and the project's setup command the first time;
    after that, a clean check (`git status --porcelain`) and `git checkout -B
    agent/<run>-<task> <target>`. Ignored files (dependencies, builds) stay warm. A
    dirty slot is refused, never cleaned: it may hold a task's unlanded work, and
    the earlier task's branch keeps its commits. The lowest free slot is taken
    first (the warmest). A worker blocked on you keeps its slot, so a run can hold
    more slots than its ceiling. The run's settings list the slots it used.
  - **Effort:** `instances.effort` (workbench.db v24), passed as `--effort` by
    `session_args` unless a Duck worker's own flags carry one; picked on the
    session card beside the model and the permission mode.
  - **Port:** `port.startWorker` makes the slot ready and opens an ordinary session
    there (the existing-worktree path, so the slot isn't removed with it) in auto
    mode, in the background, with the task as its first prompt. It runs on the
    project's own machine only (AM6.4 adds tasks on your other machines). `autonomous/workers.ts` (`startTaskWorker`) holds
    the run's rules: a running run only, the ceiling (blocked workers don't count),
    one active task per slot, and starts serialised per run. The task records its
    slot, branch, session, model and effort; the start is posted.
  - **Tagging:** the task's `session` is the tag. The rail lists a live run's
    workers under the project's own sessions, behind a "run workers" line.
  - **Permissions:** the trust watcher never answers a run worker's prompt, even
    with a rule or Duck's answering on. It assesses it (rule or judge, in shadow),
    lets its menu show, and puts it to the run as a `permission` decision with no
    default; the task is blocked and the orchestrator's inbox told
    (`autonomous/permissions.ts`). "allow once" presses the prompt's Yes; anything
    else refuses it. A prompt closed some other way (the terminal, a restart)
    withdraws its decision. Until AM3.1 the decision goes straight to you; the
    orchestrator adds the task's context then. Without the trust store (it failed
    to load) prompts stay ordinary needs-you.
  - **Resources:** the run setting "one at a time" (names, comma-separated) and a
    task's `needs` (duck.db v22, with its `branch`): two active tasks never share a
    resource. The orchestrator also takes names from the docs (AM3.1).
  - Checked: the slot tests on a scratch repo in `cargo test` (made once, a second
    task from fresh main with an ignored build cache kept, a dirty slot refused);
    the dev app boots with both migrations applied.
  - **Live test owed:** three real workers at once in three slots on a scratch
    repo, seen in the regular view. Nothing starts a worker from the UI yet: it
    comes with AM3.1's `start_worker`.

### Step AM2.2 — Shepherds
- **Goal:** Each worker is driven by today's autopilot and reports to the run, not to
  Duck's thread.
- **Depends on:** AM2.1.
- **Build:**
  - **Sink:** the autopilot gains a sink interface (Duck thread | run). For a run sink,
    every "needs you" goes to the run as an event: an open question, several
    questions, a plan approval, a terminal-only prompt, a pause.
  - **News:** the review schema gains `news` (one line, or null) and `stepDone` (a
    one-line summary). A finished step becomes a short post straight away, with no
    orchestrator turn.
  - **Plans:** per-task plans, in the generated-plan format, in the run folder. A task
    from a project plan uses that plan and its step.
  - **Logs:** the decisions log is written into the run folder.
  - **Media:** `media-shown` from a run's worker is routed to the run.
- **Key files:** `src/assistant/autopilot.ts`, `src/assistant/generatedPlan.ts`,
  `src/assistant/decisionsLog.ts`, `src/state/media.ts`.
- **Done when:** in scripted tests, a run-sinked autopilot sends each kind of
  escalation to the run and never to a thread. News lines arrive. Media attaches.
  Today's autopilot behaviour is unchanged (its tests pass).
- **Built (2026-12-05):**
  - **Sink:** an autopilot record carries `run` (run and task). A shepherd's
    reports go through `ShepherdSink` (`autonomous/shepherd.ts`), never to a
    thread, a step-log notice or an alert: a pause, its end (`task_done` when the
    plan is done, `worker_stopped` otherwise), a wait for the limits, a prompt
    that isn't its to answer (a plan approval, a terminal-only question, several
    questions), and each small question it settled. Each is an inbox event; a
    pause or such a prompt also blocks the task. Shepherds aren't in the
    summary on your return.
  - **News:** the review gives `stepDone` and `news` (both nullable, so stored
    held verdicts still parse; the review prompt gained two lines). A finished
    step is posted at once ("step"), and news goes to the inbox for the
    orchestrator to judge.
  - **Plans:** `startShepherd` waits for the worker's session to come up, then
    starts an autopilot until the plan is done: on the task's project plan
    (read in the slot), else a plan in the generated format, written and ticked
    in the run folder (`plans/<task>.md`).
  - **Logs:** the task's decisions log is `decisions/<task>.md` in the run
    folder.
  - **Media:** what a run's worker shows is copied into Duck's attachments (so it
    outlives the session's files) and attached to the worker's open decision;
    with none open it gets a post of its own rather than waiting for the next
    one, so nothing hangs on a post that may not come.
  - The session card hides the "step log (Duck's thread)" link for a shepherd.
  - Checked in scripted tests only (`autopilot.test.ts`, `shepherd.test.ts`); the
    existing autopilot tests pass unchanged. Live use comes with AM3.1.

### Step AM2.3 — Landing
- **Goal:** A finished task's work reaches its target one task at a time, tested.
- **Depends on:** AM2.2.
- **Build:**
  - **Lock:** a per-project land lock.
  - **The landing prompt:** rebase onto the target, run the docs' tests, commit.
  - **Merge:** `integrate_worktree` with `--ff-only`.
  - **Retry and conflicts:** retry when the target moved. Conflicts go back to the same
    worker. Two failures become a decision.
  - **Afterwards:** the task is marked landed and a post is made. The slot returns to
    the pool, and the session ends after its idle time.
- **Key files:** `src-tauri/src/git/mod.rs`, `src/state/worktree.ts`,
  `src/autonomous/landing.ts` (new).
- **Done when:** on a scratch repo, two tasks finishing together land one after the
  other. A conflicting pair is sent back and then lands. A failing test blocks the
  landing and is reported.
- **Built (2026-12-05):**
  - **Merge:** `git::land_branch` rather than `integrate_worktree` (which merges
    or rebases on the main side): it only ever fast-forwards the target to the
    task's branch, finding the worktree by the branch checked out there (or a
    rebase of it in progress). Outcomes: `landed`, `empty`, `behind` (rebase
    again), `dirty` (the worker's worktree, a rebase in progress included),
    `blocked` (your checkout's uncommitted changes: git refuses and your files
    are untouched) and `failed`. With the target checked out in your folder it's
    `merge --ff-only` there, so your checkout follows; otherwise only the ref
    moves (`fetch . branch:target`). Nothing is pushed.
  - **Target:** the run records the branch its first worker started from
    (`settings.target`), and later slots reset to it.
  - **Lock and prompt** (`autonomous/landing.ts`): landings queue per project
    from the landing prompt to the fast-forward, so the second of two rebases
    onto the first. The worker commits, rebases (resolving conflicts itself),
    runs the docs' tests, commits, and ends its reply with `LANDING: READY` or
    `LANDING: FAILED — why`. Its shepherd is stopped first.
  - **Retry:** a moved target sends it back to rebase (more than 3 counts as a
    failure); a failure, a dirty worktree or a session that ends goes back to the
    same worker with the reason. Two failures make a `landing` decision ("try
    again" / "leave it unlanded", no default). Blocked by your changes, it posts
    once, lets the lock go and retries every 2 minutes without asking the worker
    again.
  - **Afterwards:** the task is landed and posted, the orchestrator's inbox told;
    the slot is free; the session is closed after 10 idle minutes unless another
    task took it on. An unlanded task is `failed`, with a post naming its branch
    and slot.
  - Checked: the git mechanics on scratch repos in `cargo test` (two landing in
    turn as a straight line, a conflicting pair refused while the rebase is
    unresolved and then landing, your uncommitted changes holding a landing
    back, a target not checked out moving alone); the lander with a scripted
    worker in `landing.test.ts` (the lock's order, a re-rebase, a conflict sent
    back, a failing test reported and put to you, both answers, the wait for
    your checkout, the idle close).
  - **Live test owed:** real workers landing on a scratch repo, with AM3.1's
    `land_task`.

## Phase AM3 — The orchestrator

### Step AM3.1 — The orchestrator thread
- **Goal:** A run has a mind: it starts tasks, routes questions and messages, and
  posts.
- **Depends on:** AM2.2.
- **Build:**
  - **Engine:** an Opus brain in `routing.ts` and a mode `orchestrator` (system prompt
    in `config/`, effort medium, high for planning turns).
  - **The event pump:** immediate events, batches and the heartbeat, with
    `x-wb-purpose: autonomous` and the daily autonomous spend meter.
  - **Tools:**
    - board: `add_task`, `update_task`, `drop_task`, `reorder_tasks`
    - workers: `start_worker`, `send_to_worker`, `answer_worker`, `interrupt_worker`,
      `stop_worker`, `land_task`
    - reading: `worker_digest`, `read_worker_tail`, `run_state`, `read_project_file`,
      `search_project`, `git_log`
    - you: `ask_user`, `post`, `note`
    - the run: `finish_run`
  - **The first turn:** it reads the brief and the docs index, makes the board, and
    starts workers.
- **Key files:** `src/assistant/routing.ts`, `src/assistant/modes.ts`,
  `src/assistant/tools/autonomous.ts` (new), `src/autonomous/pump.ts` (new),
  `config/orchestrator.md` (new).
- **Done when:** against the scripted engine, a brief becomes tasks and workers. A
  worker's escalation becomes an `ask_user` or a self-decision with a post. Your
  message reaches the right worker. Spend is metered per run and per day.
- **Built (2026-12-05):**
  - **The engine:** a second instance of Duck's engine
    (`src/autonomous/orchestrator.ts`), with its own thread store over the same
    duck.db tables (`onlyThreads`: Duck's store leaves out mode `orchestrator`'s
    threads, so they never show in the drawer or its clean-up). The mode
    `orchestrator` is found by id but never listed. It names its model (Opus 5.5,
    a new `opus` brain in `routing.ts`, past Duck's soft limit too) and takes its
    prompt from `config/orchestrator.md`, a third config file seeded like the
    others, which keeps the safety rules verbatim. Its registry holds only the
    run's tools, all run without a card (`gate: run`), and every call goes out as
    `x-wb-purpose: autonomous` (the engine's new `purpose`). Compaction stays at
    350K until AM5.1's rotation replaces it.
  - **The pump** (`src/autonomous/pump.ts`): the inbox is the record. A turn
    reads every unhandled event and marks them handled only once it went
    through; a failed turn (any failing notice) keeps them, posts once and
    retries after 1, 5 and 15 minutes. Immediate events wake it at once; news,
    finished steps, a shepherd's own decisions and limit waits batch (10 min or
    5). The heartbeat (30 min) fires only when the board, decisions or feed
    changed. One turn per run at a time; what arrives meanwhile waits for the
    next. The first turn gets the brief, the run's terms and the docs index (the
    project's tracked markdown, via the new `git_files`) at high effort, as does
    a turn whose words from you ask for hard thought. Events render as
    `<run_events>`, your words inside `<user_message>` (which can't be closed
    from inside), worker text inside `<worker_report untrusted>`.
  - **The tools** (`src/assistant/tools/autonomous.ts`): the 20 the step names,
    finding their run by the calling thread. `start_worker` starts the slot's
    session (with a worker prompt: its branch, commit as you go, no push) and
    then its shepherd. `answer_worker` answers an open question or plan
    approval by its option's label or in words, or resumes a paused shepherd
    with the answer, and posts it as "decided" unless it carries out your
    decision; a permission prompt is refused (only you answer those).
    `interrupt_worker` pauses the shepherd and sends Esc; `send_to_worker`
    resumes it with the correction. While the run is stopped nothing goes to a
    worker. `land_task` hands off to the lander. `search_project` is the new
    `git_grep` command; `read_project_file` keeps to the project's folder;
    `note` writes `notebook.md`; `finish_run` writes `report.md`, posts it and
    turns the run off, refusing while a worker is still on a task.
  - **Spend:** `createRunMeter` adds each `autonomous` call to the runs thinking
    when it's made (split between several); the day's total is the ledger's
    (`assistant_spend_today`, a new query by purpose and local day), shown by
    `run_state` against the cap. The cap's switch is AM3.2.
  - Checked: `orchestrator.test.ts` runs the real engine and tools on a scripted
    Opus: a brief read with the docs index becomes two tasks, both started with
    shepherds; a worker's pause becomes your decision, or a decision of its own
    posted as decided; your message reaches the right worker, and nothing does
    while stopped; spend per run and split; batching, the heartbeat, a failed
    turn's retry, events arriving mid-turn, an off run; the tools' limits. Rust
    tests for `git_grep`/`git_files` and the daily meter. The dev app boots with
    Duck's core up.
  - **Live test owed:** a real run on a scratch repo, which also proves AM2.1
    (three real workers) and AM2.3 (real landings).

### Step AM3.2 — The daily cap and the brain switch
- **Goal:** Past $7 a day, the orchestrator keeps working on the subscription without
  losing anything, and you can pick its brain yourself at any time.
- **Depends on:** AM3.1, AM5.1 (the switch is a rotation; until AM5.1 it's a plain
  handover with the briefing).
- **Build:**
  - the cap setting (default $7, local day)
  - the switch at the cap: finish the turn, rotate into a subscription-brain thread
    started from the briefing
  - back to the API after midnight
  - the override (`auto` / `API` / `subscription`), set from the feed (the orchestrator's
    `set_brain` tool, only on your words) or the header's brain chip. It holds until
    changed or the run ends. Duck's monthly cap still forces the subscription.
  - a post when it switches
  - prove M3 live in the app (its first real run)
  - if the subscription is also over its limits, the run pauses as for workers
- **Key files:** `src/assistant/brain/policy.ts`, `src/assistant/brain/subscription.ts`,
  `src/autonomous/rotation.ts`, `src-tauri/src/assistant/budget.rs`.
- **Done when:** with a fake ledger:
  - crossing the cap moves the next turn to the brain with the briefing
  - midnight moves it back
  - "keep using the API" keeps it there past the cap, until Duck's monthly cap
  - "switch to the subscription" moves it under the cap, and it stays there past
    midnight

  Live: one switch in a real run, with its tools working over `/duck/mcp`.
- **Built (2026-12-05):**
  - **The pick** (`pickRunBrain` in `brain/policy.ts`), before every turn: `auto` is
    the API while the day's autonomous spend (the ledger's, every run's) is under
    the run's cap, and the subscription from the cap until local midnight; `api`
    and `subscription` hold. Duck's monthly cap (the proxy's `capReached`) sends
    any setting but `subscription` to the subscription. Where the current thread
    thinks is kept on the run (`brainNow`, a setting only the run sets: the view,
    the phone and the feed can't).
  - **The switch** (`pump.ts`, `rotation.ts`): a pick unlike the thread's brain
    starts a new thread (the old one goes to `pastThreads`), whose first message
    is a briefing built by code from the record (the brief verbatim, the terms,
    the board with where each task's work is, the open decisions, the feed's
    latest 30 posts with your words fenced, the notebook, the docs index), then
    the events. The turn in progress always ends where it began. Each switch is a
    `brain` post saying why, as is a first turn on the subscription. AM5.1 adds
    the refresh at the threshold, the handoff note and `search_run` to this path.
  - **The subscription brain:** the orchestrators' engine gets its own brain host
    and an engine hook (`backendFor`) that puts a thread on the brain its run
    recorded, started as Opus at the mode's effort with a prompt that says it's
    the run's orchestrator (`BrainRole`). Each engine now answers only its own
    brains' tool calls (two were listening). Each brain process gets its own
    prompt file (`duck-brain-prompts/<thread>-<gen>.md`, removed when it exits):
    two brains starting at once used to share one.
  - **Its limits:** past the run's pause line (90% of the 5-hour window or 85% of
    the week; 95% of either when the limits are ignored, `limits.ts`) the
    subscription brain waits: one post with the reset time, events kept, woken
    when the window resets. The run-wide pause at that line comes with AM5.2.
  - **The override:** `set_brain` (only when the quote is from your message in
    that turn's events; a post says it's set) and the header's brain chip ("API
    · $3.20 of $7" or "subscription", held or not, with a menu). `run_state`
    shows the setting and where it thinks.
  - Checked: with a fake ledger, crossing the cap moves the next turn to a
    subscription thread with the briefing, whose `post` call runs over the fake
    MCP; midnight moves it back; "keep using the API" holds past the cap until
    Duck's month is spent; "switch to the subscription" holds past midnight;
    `set_brain` refuses words that aren't yours; the pause line waits and picks
    up at the reset. Unit tests for the pick, the briefing, the pause line and the
    run's own settings. The dev app boots with Duck's core and both brain hosts.
  - **Live test owed:** one switch in a real run (M3's first real run in the app),
    its tools over `/duck/mcp`.

## Phase AM4 — Your half

### Step AM4.1 — The decision panel
- **Goal:** Every decision waiting on you is in one place and answerable in one click
  or one line.
- **Depends on:** AM3.1, AM1.2.
- **Build:**
  - **Tabs:** one per task or worker, with counts.
  - **Cards:** options, the default, "type your own", media (`transcript/media.ts`'s
    viewer), how long the worker has been waiting.
  - **Answers go back to their source:** a worker's `AskUserQuestion` through
    `answerChoice`; the orchestrator's asks as events.
  - **The next-task decision** with its default already started, and the three-way
    follow-up.
  - **The record:** each answered decision becomes a feed post.
  - **Notifications:** every new decision raises the desktop needs-you alert and an OS
    notification (settled decision 6). The phone's push comes in AM6.2.
- **Key files:** `src/panels/Autonomous/DecisionPanel.tsx` (new),
  `src/state/remoteActions.ts`, `src/state/pendingChoice.ts`.
- **Done when:** a real worker's question is answered from the panel (click and typed).
  A next-task default starts, and picking another task offers discard, keep both, or
  keep only the started work.
- **Built (2026-12-05):**
  - **The panel** (`DecisionPanel.tsx`, its pure parts in `decisionView.ts`):
    - tabs: all, one per task in the board's order, and "the run", each with its count;
    - each card shows its kind, its task, who waits and for how long, the question and
      context, and the worker's media (the transcript's viewer over the panel: pictures
      fetched whole when opened, other files as cards that open or reveal);
    - the options, with the default marked ("started" on a next-task decision) and each
      option's description, when the default applies by itself (or "once the run
      continues" while it's stopped), and "type your own".
  - **A worker's own question** goes to you as it stands: `ask_user` with its task and
    no question or options. The worker's question, its options and its prompt's id are
    kept on the decision. Your answer goes straight to its prompt through
    `answerChoice`:
    - an option by its label, else your words typed in;
    - its paused shepherd resumes and the task unblocks;
    - a plan approval becomes "approve the worker's plan?" with the plan as context.

    A prompt that closes some other way withdraws the decision, with a post and an
    event. An answer that can't reach the prompt is an `answer_undelivered` event for
    the orchestrator to pass on. The orchestrator's own asks still reach it as events,
    which now say what Workbench carries out itself.
  - **Timers** (`src/autonomous/decisions.ts`, the decision keeper started with the
    orchestrator):
    - a decision with a default and a due time takes its default when nobody answered
      (posted "nobody answered", the orchestrator told);
    - frozen while the run is stopped: on Continue each due time moves on by the stop's
      length, written with the new `assistant_auto_decision_due`;
    - after a restart they start again;
    - nothing reaches a worker while the run is stopped: what you answered then is
      carried out at Continue.
  - **The next task:** a new orchestrator tool, `choose_next_task`. It starts its pick
    at once and puts the queued candidates to you, with its pick marked as started.
    Pick another, and Workbench asks what becomes of the started work and carries it
    out:
    - **discard the started work:** its worker stops and it goes back to the queue, to
      start afresh; yours starts;
    - **keep both:** yours starts beside it;
    - **keep only the started work:** yours stays queued.

    An answer in your own words goes to the orchestrator.
  - **The record:** answered decisions were already posted (AM1.1). A withdrawal and an
    undelivered answer are posted too.
  - **Notifications:**
    - each new open decision raises an OS notification ("● needs you · <project> run",
      the question), unless you're looking at that run's panel or desktop alerts are
      off;
    - the rail's badge counts the decisions, and the tray's needs-you count includes
      them.
  - **Verified:** the orchestrator's tests, with a scripted stream and a fake port:
    - a worker's question passed on as it stands, answered by a click (option 2, the
      shepherd resumed, the task unblocked) and by typing (the text sent);
    - withdrawn when its prompt closes in the terminal;
    - an undelivered answer told to the orchestrator;
    - a default taken at its time, its timer off while stopped and moved on by the
      stop's length at Continue;
    - `choose_next_task` starts its pick and asks; picking it changes nothing;
    - picking another offers the three ways, and each is carried out (discard requeues
      the started task and starts yours);
    - a follow-up answered while stopped is carried out at Continue.

    Unit tests cover the tabs, the time words and the media refs. The store's Rust test
    covers the due time. The dev app boots with the keeper running.
  - **Live test owed:** a real worker's question answered from the panel (click and
    typed), a real next-task pick with its follow-up, and the OS notification in a real
    run.

### Step AM4.2 — The feed and the composer
- **Goal:** You see the big picture and can say anything, to the whole run or to one
  post.
- **Depends on:** AM4.1.
- **Build:**
  - the post list (tagged, with media)
  - replies (`reply_to` travels with your message to the orchestrator, with the post's
    text)
  - overruling an orchestrator decision
  - the composer sending to the inbox, with images and file drops
  - unread marking
- **Key files:** `src/panels/Autonomous/Feed.tsx` (new), `src/autonomous/inbox.ts`
  (new).
- **Done when:** a reply to a "decided" post reaches the right worker as a correction.
  A plain message is routed to the right task. An image you paste reaches the worker
  it's meant for.
- **Built (2026-12-05):**
  - **The inbox** (`autonomous/inbox.ts`) makes what you say into the orchestrator's
    event:
    - A reply carries its post's text, kind, author and task.
    - A reply to a decision made without you (the orchestrator's, or a default
      nobody answered) is an overrule. Its post is kind `overrule` (AM7.1 counts
      them), and the event tells the orchestrator to carry it to that task's worker
      and reply with what changed.
    - A plain message comes with the board's live tasks to route it by. It asks
      when it can't tell.
    - Your posts are tagged with the task of the post they reply to.
  - **Files:** what you attach to the brief or a message is listed by id in the
    event, and sent with it, so the orchestrator sees your images (Duck's attachment
    budget applies). `send_to_worker` takes `files`: ids of files you attached to the
    run (found among your posts, nobody else's). They're copied into the worker's
    worktree (`.duck-attachments/`, as `send_prompt` does), and the prompt ends with
    their paths. The orchestrator's engine now has Duck's attachment host.
  - **The feed** (`Feed.tsx`):
    - Each post shows its author, its kind's tag and its task's tag. Clicking the
      task tag shows only that task's posts.
    - Each post also shows the post it replies to, and its media in the transcript's
      viewer (`RunMedia.tsx`, shared with the decision cards).
    - The reply button reads "overrule" on a decision made without you. The bar over
      the composer then says "overruling" and the field asks what it should be
      instead.
  - **Unread:** per run, on this computer, in localStorage:
    - What you've read is the newest post seen at the end of the feed, with the
      window in front.
    - The heading counts what's new (never your own posts).
    - A "new" divider marks where you left off.
    - "↓ N new" jumps to the end while you're scrolled up.
  - **Checked by tests:** in `orchestrator.test.ts`, with the scripted orchestrator:
    - a reply to its decision reaches that task's worker as a correction;
    - a plain message's event lists the live tasks and is routed to the right worker;
    - a pasted image goes with the event and reaches the right worker's worktree,
      its path ending the prompt;
    - files that aren't yours are refused.

    Unit tests cover the inbox's texts and file lookup (`inbox.test.ts`), and the
    feed's unread, overrule and filter logic (`feedView.test.ts`). The store's test
    covers the overrule kind and the task tag.
  - **Checked in the dev app,** from seeded data and a window capture: the feed with
    tags, quotes, an overrule, an image, and the unread count and divider.
  - **Live test owed:** in a real run, an overrule reaching a real worker, a real
    pasted image reaching a worker and being read by it, and the unread marks.

### Step AM4.3 — What it's on now (added 2026-12-06)

- **Asked for:** "I should always be able to see exactly what the autonomous mode is
  working on at the moment." The live view had only the decisions and the feed; the
  board showed only in a past run's history.
- **Build:** a "now" strip under the run's header, on the desktop and the phone.
- **Built (2026-12-06):**
  - **What it shows** (`autonomous/nowView.ts`, shared by both):
    - one line per task a worker has in hand, in the board's order: what it's doing
      (working, landing, waits on you, held), its title, its machine (`@laptop`, on
      the desktop), how long since its worker started, and the first line of the
      newest post about it by the run (not you);
    - the rest of the board counted: "3 queued · 4 landed";
    - when no worker has a task, why: stopped, decisions waiting for you,
      finishing, nothing queued yet, or the board still empty.
  - **Desktop** (`NowStrip.tsx`): always in view under the header, while the run is
    live. Clicking a task shows only its posts in the feed (the feed's task filter,
    now held by the view, so the strip and the feed's tags pick the same one);
    clicking it again shows every post. The times move every 30 s.
  - **Phone:** the same lines under the header of the run screen, above the
    Decide / Feed switch, redrawn with the run and every 30 s.
  - **Checked by tests:** `nowView.test.ts` (the order and words, the last post, the
    machine, each idle reason). All 1919 tests pass; tsc, eslint (the old warning)
    and the build are clean. No Rust changed.
  - **Live test owed:** the strip on a real run, desktop and phone.

## Phase AM5 — Long runs

### Step AM5.1 — The ledger and rotation
- **Goal:** The orchestrator can run for days and forget nothing that mattered.
- **Depends on:** AM3.1.
- **Build:**
  - the briefing builder (code, not a model)
  - the notebook
  - `search_run`
  - rotation at the threshold, after the turn in progress, with a handoff note
  - each rotation recorded on the run
- **Key files:** `src/autonomous/briefing.ts` (new), `src/autonomous/rotation.ts`
  (new), `src/assistant/engine.ts`.
- **Done when:** a scripted 2-day run with five rotations still holds every item on the
  must-survive list (your standing instructions, open decisions, task states,
  overrules), checked by a test.
- **Built (2026-12-05):**
  - **The briefing** (`autonomous/briefing.ts`, code only) now carries the whole
    must-survive list, however old:
    - the brief, verbatim;
    - your standing instructions, verbatim;
    - every overrule: the decision it overruled and your words;
    - your other words, verbatim, newest first up to 30K characters, with the rest
      counted and left to `search_run`;
    - the board and the open decisions;
    - the feed's latest 30 posts (your own shown above, not twice);
    - the notebook's tail, whose newest entry is the handoff;
    - the docs index.
  - **Standing instructions:** the orchestrator keeps one of your posts with
    `keep_instruction`; only your own posts can be kept. `drop_instruction` drops it
    when you take it back. The kept post ids are the run's own setting (`standing`,
    at most 200), and the feed tags those posts "kept for the run".
  - **`search_run`:** every word of the query, case ignored, across every post (yours
    among them), the decisions with their answers, the tasks and the notebook. Newest
    first, 20 hits by default.
  - **Rotation:**
    - A turn that ends past the run's `refreshTokens` (350K by default, now at most
      800K) gets one more turn on the old thread: the handoff, written with `note`.
      The run is then marked `rotateNext`, and its next turn starts a new thread from
      the briefing. The mark is on the run, so a restart in between still rotates.
    - Brain moves (AM3.2) take the same path.
    - Each move is recorded on the run: the old thread joins `pastThreads`,
      `rotations` counts them (for AM7.1), and the outbox logs `rotation` (size or
      brain) and `handoff`.
    - Compaction of the orchestrator's thread stays as a backstop at 900K.
    - The engine reports a thread's size (`contextSize`). The subscription brain's
      thread is the CLI's to size, so rotation by size applies on the API.
  - **The prompt:** keep lasting wishes with `keep_instruction`, write a handoff when
    asked, and `search_run` before asking something you may have answered already.
  - **Checked by tests:**
    - The Done-when test, in `orchestrator.test.ts`: a scripted run over 35 hours
      makes five size rotations, each with its handoff. Every briefing holds the
      standing rule, the overrule, the open decision, every task's state at that
      moment and the latest handoff, though the rule and the overrule left the
      feed's window long before. The rotations are recorded (5 past threads, the
      count, the log).
    - Only your posts can be kept, and drop works.
    - `search_run` finds a message 600 posts back, a decision and a task.
    - Unit tests (`rotation.test.ts`): the budget for your words, nothing repeated,
      and the settings the run keeps for itself.
  - **Checked in the dev app,** from seeded data and a window capture: the "kept for
    the run" tag.
  - **Live test owed:** a real run long enough to rotate: its handoff, and the new
    thread carrying on.

### Step AM5.2 — Keeping busy
- **Goal:** Work never stops for no reason, and never runs away.
- **Depends on:** AM4.1, AM5.1.
- **Build:**
  - worker counts: your tasks unthrottled up to the pause line, chosen work at the
    target; blocked workers not counted
  - "ignore the limits" (95%)
  - mid-run tasks: a new worker or handed to a running one
  - the one-minute rule
  - next-task selection (brief → plans → proposals)
  - the checkbox's finish and the final report
  - the throttle on subscription limits
  - Stop and Continue on live workers: your words while stopped are acted on at once
    and shape each worker's Continue
- **Key files:** `src/autonomous/scheduler.ts` (new), `src/assistant/autopilot.ts`
  (limits).
- **Done when:** with fake clocks and limits:
  - a blocked worker starts another after 60 s
  - five explicit tasks run five workers; twelve run ten, and two wait
  - chosen work throttles at 70% and 80%
  - everything pauses at 90%, or at 95% when the limits are ignored
  - the run finishes and turns itself off when the box is ticked
  - a correction given while stopped reaches only its worker, on Continue
- **Built (2026-12-05):**
  - **The rules** (`scheduler.ts`: `cantStart`, `nextTask`), checked at every start
    (`workers.ts` now reads the subscription's limits for them):
    - Your tasks (source `brief` or `user`) start up to the ceiling. The chosen
      work (`plan`, `proposal`, `improvement`) gets the target, throttled to 2
      workers past 70% of the 5-hour window and 1 past 80%. A run that stops when
      its brief is done starts none of it. A blocked worker counts toward nothing.
    - Past the pause line nothing starts: 90% of the 5-hour window or 85% of the
      week, or 95% of both when the limits are ignored. Autopilot has a new limits
      mode for this, `near` (95% of both), and the run's shepherds start in it or
      in `none`.
    - The next task: the first that can start, in this order: your tasks, then plan
      steps, then proposals, each by the board's order.
  - **The watcher** (`startScheduler`, one per app, on every live run):
    - **The one-minute rule:** a worker blocked on you for a minute starts the next
      task (once per wait). So does a run with no busy worker for a minute. Each
      start is posted, and the orchestrator hears it with its next batch. While the
      orchestrator is mid-turn, the watcher waits for it. Past the brief, with
      nothing queued, the orchestrator gets an `idle` event to queue the plans'
      next steps or proposals.
    - **The checkbox:** once every task of the brief is over, the orchestrator gets
      `brief_done` and calls `finish_run`. If it hasn't after 15 minutes, Workbench
      turns the run off with its own report. `finish_run` now adds where each
      unlanded task's work is (branch and slot).
    - **Turn Off, letting the steps finish:** each shepherd ends after its step
      (autopilot's new `tune`, `lastStep`). The run turns off once no task is
      active.
    - **Turn Off now:** the shepherds stop and working turns are interrupted; the
      sessions stay. Workbench writes the report when the orchestrator didn't.
    - **The limits:** read every 4 minutes. Crossing the pause line is posted with
      the reset time, and so is picking up again.
    - **"Ignore the limits":** say it in the feed (the new `set_limits`, on your
      words only, like `set_brain`), or use the run header's new "limits" chip.
      Live shepherds are retuned at once.
    - **Stop:** every running worker's turn is interrupted (Esc) and its shepherd
      paused. While stopped, `send_to_worker` drafts the correction (the run's own
      `corrections` setting), and nothing is sent.
    - **Continue:** each worker gets its own correction, or "Carry on where you
      were stopped." A blocked worker goes on only with a correction. A task
      dropped meanwhile isn't resumed. The feed says who got corrections.
  - **Mid-run tasks:** the prompt says when to hand a task to a running worker
    (`send_to_worker`) and when to add it (source `user`) and start a worker. It
    also explains the numbers, the one-minute rule (keep the queue in the order
    you want; give tasks that mustn't overlap a shared `needs` name), Stop and
    Continue, `set_limits`, `brief_done` and `idle`. `run_state` shows the busy
    counts, the throttle and the pause.
  - **Checked by tests:**
    - Unit tests (`scheduler.test.ts`): five tasks run five and twelve run ten;
      blocked workers don't count; the throttle at 70% and 80%; the pause at
      90%/85%, and at 95% when ignored; the queue's order; the report.
    - With the whole orchestrator and fake clocks and limits
      (`orchestrator.test.ts`, "keeping busy"):
      - a blocked worker starts the next task at 60 s, not at 30 s, and only one;
      - the `idle` event;
      - the throttle refusing a fourth plan step;
      - the pause posted with its reset;
      - `set_limits` retuning the shepherds, and a new one starting at `near`;
      - the finish by `finish_run` and by Workbench after 15 minutes;
      - Turn Off letting the steps finish, and Turn Off now;
      - Stop and Continue with one correction and a dropped task.
  - **Checked in the dev app,** from seeded data and a window capture: the "limits"
    chip and the feed's `limits` posts.
  - **Not built here:** deleting the slots made beyond the usual target when a run
    ends (the design's "Keeping the work going"). It deletes worktrees, and no step
    lists it yet.
  - **Live test owed:** a real run hitting the one-minute rule, a real Stop and
    Continue with a correction, a real finish when the box is ticked, and the
    throttle under real limits.

### Step AM5.3 — Improvement sessions
- **Goal:** Idle time goes to careful hardening, never to churn.
- **Depends on:** AM5.2.
- **Build:**
  - the daily allowance per project
  - the review-first worker (read-only, findings with evidence)
  - the orchestrator's importance bar
  - building only what passes, with a post explaining it
- **Key files:** `src/autonomous/improve.ts` (new), `config/improvement.md` (new).
- **Done when:** a second improvement on the same day is refused. A review with only
  taste-level findings changes nothing and says so.
- **Built (2026-12-05):**
  - **`config/improvement.md`**, a new Duck config file (seeded, editable, followed
    like the prompts; Rust's list has it too). It has two parts:
    - **"## The review":** what the reviewer is told. It's read-only: no edits, no
      commits, nothing run that writes. It looks for real bugs, fragility and
      risk, never taste, and gives every finding a kind, a place, evidence, an
      impact and the smallest fix.
    - **"## The bar":** what a finding must meet to be built.

    A file missing either part is refused and the built-in default (in
    `autonomous/improve.ts`) is used.
  - **`start_improvement`** (the orchestrator's tool):
    - **The daily allowance:** one a day per project, by local day. Every run of
      the project counts: the review is recorded on its run (`reviews`, the run's
      own setting). A start that fails doesn't spend it.
    - **Refused:** with work queued, and in a run that stops when its brief is done.
    - **The worker** gets the reviewer's prompt instead of a builder's, plus a
      focus when one is given. The start is posted.
  - **The review never lands.** `land_task` refuses it. Its `task_done` event says
    it's a review and carries the bar from the config file.
  - **`judge_improvement`:** every finding with the orchestrator's verdict.
    - **The bar's checkable part, in code:** taste and churn never build, and a
      finding that builds needs evidence, a place and a fix.
    - **Each passing finding** becomes a queued `improvement` task. The task's body
      holds the evidence, the fix, why it passed, and "nothing else". A post says
      what and why.
    - **Nothing passing** queues nothing, and the feed says so ("… of taste and
      churn only, and none cleared the bar … Nothing changes").
    - **Either way:** the review closes as landed with nothing to land, its worker
      ends (the session stays), and every finding with its verdict is written to
      `improvement-<day>.md` in the run folder.
  - **The trigger** follows the design. On `idle`, with nothing clearly next, the
    orchestrator asks you what's next, offering the review as the default. If
    nobody answers, it starts the review. The prompt and the `idle` event say so,
    and `run_state` shows `improvementToday`.
  - **The feed** has an "improvement" tag.
  - **Checked by tests:**
    - Unit tests (`improve.test.ts`): the guide's parts and its refusal, the
      reviewer's prompt, the allowance by local day across runs, the bar's checks,
      the passing task's body, the feed's lines and the record.
    - With the whole orchestrator (`orchestrator.test.ts`, "improvement
      sessions"):
      - a second review the same day is refused, in the same run and in a new run
        of the project, and the next day it starts;
      - it isn't started with work queued, or in a run that stops when done;
      - a taste-only review changes nothing and says so: taste with build is
        refused, `land_task` is refused, nothing is queued, and the review is
        closed and kept;
      - a bug that clears the bar is queued with its post, and the taste beside it
        isn't.
  - **Not checked in the dev app:** the "improvement" tag. It's one entry in the
    same tag map as "limits", which was.
  - **Live test owed:** a real review on a real project, its findings judged, and a
    passing fix built and landed.

## Phase AM6 — Everywhere

### Step AM6.1 — History
- **Goal:** Any past run can be read back.
- **Depends on:** AM4.2.
- **Build:** the read-only run viewer (panels, board, decision logs, transcript links,
  media while on disk). The board shows each task's machine. The final report lists
  unlanded work with its machine, slot and branch.
- **Done when:**
  - A finished run's feed, decisions and media reopen after a restart.
  - A past run's tasks show the machine each ran on, and unlanded work on another
    machine is listed with that machine (a test, once AM6.4 is in).
- **Built (2026-12-05):**
  - **In place of the decision panel:** once a run is off, the left panel is its
    history (`History.tsx`), with three tabs.
    - **Board:** every task, with what's left first. Each shows:
      - its state, where it came from, when it ran, and its model and effort;
      - for work that didn't land, "its work is on <branch> in <slot>";
      - its worker's decisions log, opened in place;
      - its transcript.
    - **Decisions:** every decision the run put, closed ones too, with its media
      and how it ended: you answered, the run decided, nobody answered and the
      default applied, or withdrawn.
    - **Files:** the run folder's files, named for people: the final report first,
      then the notebook, the improvement reviews, the decisions logs and the plans.
      Each is read when opened.
  - **Transcripts** open read-only in the panel (`PastTranscript.tsx`), read by the
    worker's Claude Code session id through the console's own feed and renderer. So
    a transcript opens whether or not the worker's session is still in the dock.
    The id is kept on the run (`settings.transcripts`, the run's own) whenever one
    of its tasks changes, and for every task when the run turns off
    (`recordTranscripts`). A transcript no longer on disk says so.
  - **Media:** a post's or a decision's file that's gone from disk shows as gone
    from the start, in the feed and in the decisions, rather than failing when
    opened.
  - **Protocol:** `auto.history` answers with every decision, the folder's file
    names, each worker's session and transcript, and the media that's gone.
    `auto.file` answers with one file's text. On Duck's side, `history.ts` gathers
    them, from two new commands: the run folder's file list and which attachments
    are still on disk. The port's `SessionRef` gains `transcript`.
  - **Moved to AM6.4:** each task's machine on the board and in the report. The
    task records have no machine until AM6.4's migration adds one. The report
    already lists unlanded work with its slot and branch.
  - **Checked by tests:**
    - a finished run's feed, every decision and its media come back after a
      restart (the fake backend restarted under a new store);
    - a closed worker's transcript is the one recorded on the run, a live one its
      session's current one, and the media gone from disk is named;
    - transcripts are recorded as tasks change and again at turn-off (a /clear
      since is caught);
    - the board's order and "where its work is", the decisions' outcomes and the
      files' names;
    - the run folder's list (Rust), which leaves out anything that can't be a run
      file, and the attachments' presence.
  - **Not checked in the dev app:** the history panel itself. Opening a past run
    takes a click in the app, which isn't scripted while the desktop may be in use.
  - **Live test owed:** open a finished run after a restart, and read its board,
    decisions, files, a transcript (one whose session was closed too) and a picture
    that was deleted.

### Step AM6.2 — The phone
- **Goal:** Answer decisions and read the feed away from the desk.
- **Depends on:** AM4.2.
- **Build:**
  - the PWA's autonomous screen (Decide / Feed switch, cards, composer)
  - the snapshot's run summary
  - a push for every new decision (settled decision 6)
  - each task's machine shown, and the machine menu for a task that hasn't started
    (AM6.4)
- **Key files:** `src/pwa/` (new `autonomous.ts`), `src/remote/protocol.ts`.
- **Done when:**
  - On the emulator, a decision is answered and a reply is posted.
  - A queued task is moved to another machine from the phone, and the run's board
    shows it.
  - Live test owed: the phone.
- **Built (2026-12-05):**
  - **The screen** (`src/pwa/autonomous.ts`): a full-screen overlay with Decide or
    Feed, one at a time, and a switch whose buttons carry the open decisions and
    the posts you haven't read.
    - **Decide:** the desktop's cards. Each has:
      - its kind and task, and who waits and for how long;
      - the question and its context, and what the worker showed (tap to view, or
        to save);
      - the options with the default marked ("started" for a next task), and the
        options' descriptions;
      - when the default applies by itself;
      - your own answer.

      An answered card holds until the run closes it, here or anywhere; after 5 s
      without that it's live again.
    - **Feed:** the posts, with their tags, tasks and times; replies quote their
      post; older posts come a page at a time. Each post has reply, or overrule for
      a decision the run made. The composer sends to the run's inbox, with files (📎)
      uploaded first as Duck's are.
    - **Header:** the run's state, Stop or Continue, and the link.
  - **The way in:**
    - the dashboard's runs bar: one line per live run, with its project, state,
      decisions, tasks and new posts;
    - a tapped decision push (`#auto=<project>`, or the service worker's
      `open-auto`).
  - **Changed from the plan:** the plan reached the screen from the dashboard's
    project label. The dashboard has no project labels, only session cards, so the
    runs bar stands in for them.
  - **The link:** the screen opens its own Duck socket while it's on and the page
    is in front, and speaks `auto.open`, `auto.posts`, `auto.say`, `auto.answer` and
    `auto.act`.
    - `remoteBridge.ts` lets those through, with Stop and Continue only.
    - Starting a run, its settings, Turn Off and history stay on the desktop.
    - A post's files must be ones uploaded on that socket.
  - **The snapshot's run summary:** `runs` (`RemoteRun`, from `autonomous/phone.ts`
    in `RemoteMirror`): each live run's state, title, open decisions, tasks working,
    waiting and landed, and its newest post.
  - **A push for every new decision** (settled decision 6): `pushDecisions` on the
    run store, once per decision as it's put. It's titled
    "● needs you · <project> run", the body is the question, and it's tagged by
    decision (`remote_push_run`).
  - **Shared with the desktop:** the cards' words (`autonomous/decisionWords.ts`:
    the kind, who waits, when the default applies, the default's mark), so the
    phone says what the panel says.
  - **Moved to AM6.4:** each task's machine on the phone, and the machine menu.
    Tasks have no machine until AM6.4. Its "Setting it" bullet covers the phone too.
  - **Checked by tests:**
    - the screen on the page's own markup over a fake socket: opened from the runs
      bar; a decision answered once, its card held, then gone when the run closes
      it; the run's decision overruled from the feed with the quote; your post
      coming back; Stop; a refusal said; closing drops the socket; and the push's
      `#auto=` way in;
    - the screen's state from Duck's frames: snapshot, decisions leaving, posts
      once, older pages, other runs' events left alone;
    - the summary, and the push: once per decision, not after it closes, and not
      once stopped;
    - the bridge: what a phone may and may not send of a run, and files only if
      uploaded there;
    - the push's payload (Rust).
  - **Seen:** the built page in headless Edge at phone size, with a fake desktop
    behind it: the runs bar, Decide and Feed.
  - **Live test owed:** on the phone (or the emulator) against a real run: answer
    a decision, post a reply with a picture, Stop and Continue, and a decision's
    push opening the run.

### Step AM6.3 — Duck knows
- **Goal:** Duck can tell you about a run and pass things into it.
- **Depends on:** AM4.2.
- **Build:** Duck tools `run_status` and `tell_run`, with news aloud following Duck's
  existing rules. `run_status` names each task's machine, and "run the shader task on
  the laptop" said to Duck reaches the run as your words.
- **Done when:**
  - "How's the autonomous run going?" in Duck's drawer gets a correct summary, naming
    the machine of any task that isn't at home.
  - A message given through Duck lands in the run's inbox, including one that moves a
    task to another machine.
- **Built (2026-12-05):**
  - **`run_status`** (`src/assistant/tools/runs.ts`, read). For every run that's on,
    or a named project's, or the latest one when none is on, it gives:
    - the run's state, brief and spend;
    - its tasks, with the run's own picks marked, and their counts;
    - the decisions waiting for you: their ids, kinds, questions, options, defaults
      and when the default applies by itself, in the panel's words
      (`decisionWords.ts`);
    - its newest posts.
  - **`tell_run`** (reversible). Your message goes to the run's feed and inbox as
    yours (`store.say`), so the orchestrator reads it as a `<user_message>`. With
    `decision`, it answers that open decision instead, with one of its options or
    your own answer.
    - **Your words only.** What reaches a run as you must be quoted from your latest
      message to Duck (whole words, case and punctuation aside), or be one of the
      decision's options. Nothing Duck read elsewhere (a web page, a mail) can reach
      the orchestrator dressed as you.
    - **Which run:** a project by name, or the only run that's on; with several on,
      it asks which.
  - **Both are Duck's,** loaded up front in every mode that offers all tools. They
    act on the app's run store (`ToolContext.runs`).
  - **News aloud** (`src/autonomous/duckNews.ts`): a run's news goes to Duck's
    announcer, in the thread the drawer shows (else the latest), only where Duck's
    lease is.
    - **A new open decision** is needs_you: "The Workbench run needs you. A worker
      asks: …". It's said aloud by the announcer's rules: when you'd want it aloud,
      not in quiet, batched, repeated once. It's taken back when it's answered
      anywhere.
    - It already has its own push and OS notification, so the announcer never pushes
      it again (the announcement's new `pushed`).
    - **The run's report** (it's over) is report: said when you're around, pushed
      when you're away.
  - **Moved to AM6.4:**
    - each task's machine in `run_status` (tasks have no machine until then);
    - the check that a message moving a task to another machine is carried out. The
      message reaches the inbox already, as any other does; the orchestrator's
      `update_task` gains `machine` in AM6.4.
  - **Checked by tests:**
    - `run_status` over a real store: the summary, a named project, the latest run
      when none is on, an unknown project;
    - `tell_run`: your words land in the feed and inbox as yours;
    - refused: words you didn't say, no message to check against, two runs on with
      none named;
    - a decision answered with an option and with your own words, and refused once
      closed;
    - a stopped run's note;
    - through Duck's engine: a scripted turn calls both, with the turn's message as
      the words to check against;
    - the news: each decision once, taken back when answered, the report once,
      nothing from a run that's off;
    - the announcer: what has its own push is said, never pushed, alone or batched
      with what isn't.
  - **Live test owed:** "How's the autonomous run going?" in Duck's drawer against a
    real run, and a message through Duck seen in the run's feed. Both spend Duck API
    turns.

### Step AM6.4 — Tasks on other machines
- **Goal:** A run's work happens at home by default, and on whichever of your
  machines you name for a task (see "Which machine does the work").
- **Depends on:** AM4.2 (the feed's task chips), AM2.3 (landing), the fleet (F3.1,
  F3.2, F4.1, F5.2).
- **Split (2026-12-05):** this step held three steps' worth. It's now:
  - **AM6.4:** a task's machine, starting it there and landing it home.
  - **AM6.5:** machines that are off or go away, a machine without the project,
    and permission prompts from another machine.
  - **AM6.6:** the machine on the phone, in Duck and in history (the items moved
    from AM6.1–AM6.3), and a run on another machine's project.
- **Build:**
  - **Data:** `auto_runs.machine` (the home machine's fleet id and name, set at start
    from the activating device) and `auto_tasks.machine` (empty for home). The run's
    snapshot and `run_state` carry both. The rotation briefing (AM5.1) carries each
    task's machine.
  - **Setting it:**
    - `add_task` and `update_task` take `machine`, for your words only (the prompt
      says so). It is refused for a started task, an unknown machine, or one without
      the project.
    - The machine chip in the feed's and cards' task tags opens the menu: your
      machines that have the project, home first, off ones marked. Picking one posts
      "You moved … to the laptop" and tells the orchestrator (`task_machine`). A
      started task's chip shows its machine with no menu.
  - **Starting there:**
    - `startTaskWorker` resolves the task's project on its machine (git remote, else
      name).
    - It sends the home target as a bundle (`fleet/files.rs` gains a branch bundle
      and its fetch into a named ref).
    - It starts the worker through the fleet port: `port.fleet.ts` routes
      `startWorker` to that machine instead of refusing. That machine's host serves
      `startWorker` and slot preparation.
    - The shepherd works on the remote session.
  - **Landing:** the base bundle before the worker's rebase, then the branch bundle
    home. The lander fetches it and lands as usual. Nothing is pushed.
  - **Resources:** `needs` clash only on the same machine. The ceiling counts every
    machine.
  - **Shown:** `@machine` beside a task's title (feed, cards, rail divider), and the
    machine in its start post.
- **Key files:** `src/autonomous/workers.ts`, `src/autonomous/landing.ts`,
  `src/assistant/port.fleet.ts`, the fleet host's serve list,
  `src-tauri/src/fleet/files.rs`, `src-tauri/src/assistant/autonomous/store.rs`
  (migration), `src/assistant/tools/autonomous.ts`, `src/panels/Autonomous/Feed.tsx`,
  `DecisionPanel.tsx`.
- **Done when:**
  - **Default:** a run entered on the desktop starts every task on the desktop when
    none is named (a test: the worker starts on the local port with the home
    project).
  - **Another machine:** a task you put on the laptop has its session start in a slot
    on the laptop, from the desktop's current main. It lands into the desktop's main
    with nothing pushed. Tests:
    - with a fake fleet: `startWorker` goes to the laptop's port with the laptop's
      project id, and the base bundle is sent first;
    - a Rust test on two scratch repos: the branch bundle is fetched and
      fast-forwarded, and a moved target makes it repeat.
  - **Your words only:** a machine is set only from your words or the menu, the
    orchestrator's prompt says so, and a started task can't be moved (tests on the
    tools and the menu's guard).
  - **Resources per machine:** two tasks needing the same resource on different
    machines run together; on the same machine they don't (a test).
  - **Rotation:** after a rotation the briefing still names each task's machine (a
    test).
  - **Live test owed:** a real run on the desktop with one task on the laptop: started
    there, landed home.
- **Built (2026-12-05):**
  - **Where runs live.** Every surface's view of runs talks to Duck's main (the
    drawer's switch transport), so a run's store, orchestrator and lander are on the
    main, and the main holds a link to each other machine's Workbench (F3.1). A run's
    home is that machine. A run on another machine's project would need its reads
    and landing done there: it's refused at start, saying so (moved to AM6.6). Its
    tasks can still go to that machine.
  - **Data:**
    - `auto_tasks.machine` (migration v23): the fleet id of the machine a task runs
      on; empty is home. The store checks it's an id.
    - The run's home is in its settings (`home`: fleet id and name, set at start, never
      from outside), not a column: the run's snapshot and `run_state` carry it as
      they carry every setting.
  - **The machines** (`src/autonomous/away.ts`):
    - `RunMachines`: this machine (home), the machines connected now with their
      projects (the fleet port's new `machines()`), and any member's name.
    - `projectOn`: the run's project there is the same repo by its git remote, else
      the one project of the same name. Projects over SSH never count.
    - `placeOf`: where a task runs now, refused when its machine isn't connected or
      hasn't the project.
    - `sendBranch`: a branch to another machine's repo as a bundle of only what that
      repo lacks.
  - **Setting it:**
    - `add_task` and `update_task` take `machine`, by name; "home" brings a task back.
      A machine is taken only when the brief or the user's messages this turn name it
      (so "run the shader task on the laptop" through Duck's `tell_run` works);
      otherwise it's refused. Only a queued task moves. `update_task` posts "Moved …
      to the laptop, as you asked."
    - The orchestrator's prompt says a task's machine follows the user's words only,
      and how to move a started one (stop_worker with requeue first).
    - The machine chip (`MachineChip.tsx`, `machineView.ts`) beside a task's title in
      the feed and on its decision cards: `@laptop`. While the task is queued it opens
      a menu of your machines that have the project, home first (`auto.machines`,
      asked again when it opens). Picking one sends `auto.move`: posted as yours
      ("You moved … to the laptop."), and the orchestrator gets `task_machine`. With
      one machine there's no chip at all.
    - `run_state` names each task's machine and the machines that have the project,
      home first.
  - **Starting there** (`workers.ts`):
    - The task's machine's copy of the project, its own slots (a slot is free per
      machine), and first the run's target sent there as `agent/<run>-home`.
    - Then `startWorker` with that machine's project id, from that branch. The fleet
      port routes it (and the bundle calls) to that machine, with room for a new
      slot's setup (20 minutes). That machine serves `startWorker`, `gitHeads`,
      `bundleBranch` and `fetchBundle` to the main.
    - The run's slot list and target stay home's; the first worker on the laptop sets
      the target from home's checkout. The start post says "on laptop".
    - The worker's first prompt names the branch it starts from.
    - Its shepherd, prompts, answers and phases work through the fleet port: the
      orchestrator, the lander, the scheduler and the permission answers run on it
      now. With one machine it is the local port.
  - **Landing** (`landing.ts`):
    - Before each landing turn, home's target goes there again; the worker rebases
      onto `agent/<run>-home`, and the prompt says it's the run's target from home.
    - Once ready, the branch comes home under its own name, and `land_fetched`
      fast-forwards the target to it (the same rules as `land_branch`, minus the
      worktree it isn't in). Behind: again, from a fresh base. Nothing is pushed.
    - An unlanded task's decision and post say which machine its work is on.
  - **Rust** (`fleet/files.rs`, `git/mod.rs`): `ref_heads`, `branch_bundle` (`--not`
    what the other repo has, unknown commits ignored; at most 64 MB) and
    `fetch_branch_bundle` (into a branch never checked out, the commit checked);
    commands `git_ref_heads`, `git_branch_bundle`, `git_fetch_bundle` and
    `land_fetched`.
  - **Resources and the ceiling:** `needs` clash only between tasks on the same
    machine (`sameMachine`); the ceiling counts every machine's.
  - **Shown:** `@machine` on the feed's and the cards' task tags, the start post, and
    the rail's run-workers divider ("· 1 @laptop"; those sessions show under the
    laptop in the rail).
  - **Rotation:** the briefing's board says "on laptop (the user's choice)".
  - **Checked by tests:**
    - Rust, on two scratch repos: home's main goes to a clone that's behind, a slot
      there starts from it, the branch comes home and lands; a second task made
      before home moved is behind, rebases onto a fresh base and lands; a checked-out
      branch is never replaced; a branch never sent isn't landed. The store keeps a
      task's machine.
    - With fake machines: a task starts at home with the home project and no bundle;
      a task on the laptop gets the bundle first, then starts with the laptop's
      project, its own slot and `agent/<run>-home`; the first worker there sets the
      target; refused when the laptop is off or lacks the project, the task still
      queued.
    - Landing from the laptop: the base before each turn, the branch home, the
      fast-forward from there, a behind target repeating; the unlanded work's machine
      named.
    - The real fleet port over a back-to-back link: `startWorker` and the bundle
      calls reach the laptop's Workbench; the home project's worker starts here.
    - Moving: from the menu, posted as yours and told; never a started task, never to
      a machine without the project or one that's off; the menu's choices. The tools:
      a machine only from the brief's or this turn's words, "home" always, refused for
      a started task; `run_state` shows them. Resources per machine; the briefing; the
      chip's view; the run's home.
  - **Live test owed:** a real run on the desktop with one task on the laptop, started
    there and landed home. It needs both machines.

### Step AM6.5 — Machines that are off
- **Goal:** A task whose machine is off, or goes away, waits for it, wakes it, or
  comes to you. It never runs at home silently.
- **Depends on:** AM6.4, the fleet's wake (F4.1).
- **Build:**
  - **Off machines:**
    - Wake it when it can be woken. Otherwise the task waits for that machine: a run
      queue, the `machine_online` inbox event on the machine's hello, and
      `machine_offline` when a running task's machine drops.
    - The 30-minute decision: wait (default), run it here, or drop it.
    - Wherever it waits, the next task gets the slot.
    - Today (AM6.4) `start_worker` refuses it, saying the machine isn't connected,
      and the task stays queued.
  - **Gone mid-task:** the task is blocked ("the laptop went away"), its work stays
    on its branch there, and the shepherd picks the session up again when the
    machine reconnects. After 30 minutes, the same decision; "run it here" starts
    again at home, and the post says where the partial work waits.
  - **Missing project:** a decision with no default: here, another machine that has
    it, or drop. Today the start is refused, saying so.
  - **Permission prompts there:** a worker's permission prompt on the laptop goes to
    the run as at home (a decision with no default). Today the laptop's own trust
    watcher sees it as any session's prompt.
  - **Shown:** "waits for the laptop" while it waits; off machines marked in the
    chip's menu.
  - **Cleaning up after a run (added 2026-12-06):** when a run turns off, the extra
    slots and worktrees it made are deleted, on every machine it used. A slot whose
    branch holds work that didn't land is kept, and the final report says where it
    is. The project's own checkout and branches that landed are never touched. A
    machine that's off is cleaned when it next connects.
- **Done when:**
  - **Off but wakeable:** the laptop is woken and the task starts once it connects (a
    test with a fake waker).
  - **Off for good:** the task waits, which is posted. The other tasks go on, and it
    starts when the laptop connects. After 30 minutes you're asked, and "run it here"
    starts it at home. Tests use a fake clock and fake connects.
  - **Gone mid-task:** a running task's machine dropping blocks it and keeps its
    branch, and it carries on when the machine reconnects (a test).
  - **No project there:** nothing starts there, the decision has no default, and the
    machine menu never offers that machine (tests).
  - **A prompt there** reaches the decision panel, and your answer reaches it (a
    test).
  - **Cleaned up:** a run turned off deletes its clean slots at home and on the
    laptop, keeps the one with unlanded work and lists it, and a laptop that was off
    is cleaned when it connects (tests on scratch repos and fake machines).
  - **Live test owed:** the same run with the laptop off: woken, or waited for.
- **Built (2026-12-06):**
  - **The machines** (`away.ts`): `RunMachines` also lists the members that are off
    (`members()`: whether each can be woken, and the projects it last showed),
    wakes one (`wake`, the fleet's F4.1 packet), and says when one comes and goes
    (`onChange`). The hub announces a machine's Workbench once its first state is
    in, its projects with it, and again when its link goes (`fleetHosts.ts`'s
    `workbench`), so a waiting task never starts before the laptop's projects are
    known.
  - **Waiting** (`offline.ts`, `startMachineWatch`), kept in the run's settings
    (`away`, by task: which machine, off / gone / project, since when, the decision
    asked, whether its shepherd was held), so a restart loses nothing:
    - **Off when it's to start:** every start goes through `beforeStart` first.
      A machine that can be woken is woken; either way the task waits, posted
      once ("waits for laptop, which is off"), and the start throws `Waits`.
      `cantStart` skips a waiting task, so the scheduler's next pick and the
      one-minute rule go to the next task; `start_worker` returns `waits`
      instead of an error. When the machine connects, the task starts there
      (`machine_online` tells the orchestrator).
    - **Gone mid-task:** its running tasks are blocked and their shepherds held,
      posted with where the work is; `machine_offline` tells the orchestrator. The
      prompt sweeps and unblocks leave that task's decisions alone meanwhile
      (`goneAway`). When it's back and the worker's session shows up again
      (looked for over a minute), the task runs on and its shepherd goes on;
      a session that didn't come back is posted, and the orchestrator hears
      `worker_stopped`.
    - **30 minutes on**, a `machine` decision (new kind): wait (the default, with
      no timer), run it here, or drop it. "Run it here" starts it at home; for a
      task that had started, afresh, with the post saying where its partial work
      waits on the other machine.
    - **No project there:** a decision with no default: here, each connected
      machine that has it ("on server"), or drop it. Asked once; no 30-minute
      question on top.
    - Moving the task, or it ending some other way, ends its wait and withdraws
      its question.
  - **Permission prompts there:** the laptop knows the sessions it started for a
    run elsewhere (`isRunWorkerSession`), and its trust watcher leaves their
    prompts alone. The main puts them to the run (`startRemotePrompts`), once each,
    as at home: a `permission` decision with no default, the task blocked. Your
    answer goes back over the fleet's port.
  - **Shown:** the now strip (desktop and phone) lists a task waiting for its
    machine, "◌ waits for laptop", timed from when it began to wait; a gone one too.
    The chip's menu lists the machines that are off, marked "off" (never one that
    last showed no such project), and moving a task to one is posted as a wait.
    `run_state` marks the waiting tasks and the machines that are off; the
    orchestrator's prompt says a task on a machine that's off waits, and never
    runs at home on its own.
  - **Cleanup** (`cleanup.ts`, `cleanUpRun`): after Turn Off's report, every slot
    the run used (home's, and other machines' in the new `slotsAway`) goes through
    `clear_slot` (Rust): removed only when it's one of the repo's linked worktrees,
    clean, not mid-rebase, and every commit it has out is in the run's target (on
    another machine, home's target is sent there first as `agent/<run>-home` so it
    can tell). Its folder goes the link-safe way, then `git worktree prune`; no
    branch is deleted. The port's `clearSlot` ends the run's own workers' sessions
    there first; anyone else's session keeps the slot, as does another run's task.
    A machine that's off is owed (`settings.cleanup`) and cleaned when it next
    connects. What was removed and kept is posted and added to the report under
    "Cleanup".
  - **Checked by tests:**
    - Rust, on a scratch repo: a landed slot is removed with its branch kept, a slot
      with an unlanded commit and a dirty one are kept saying why, a dry run deletes
      nothing, an unknown target can't be told, and the project's own folder is
      never a slot.
    - With a fake clock and fake connects: a wakeable laptop is woken and the task
      starts once it connects; one that's off makes the task wait (posted once),
      the next task is picked, and it starts on connect; at 30 minutes you're
      asked once, and "run it here" starts it at home; "drop it"; moving it ends
      the wait. Through the whole orchestrator, the one-minute rule skips the
      waiting task and starts the next, with no "didn't start".
    - Gone mid-task: blocked, shepherd held, posted, `machine_offline`; back with
      its session, it runs on; at 30 minutes "run it here" starts afresh at home
      and says where the partial work is; a session that didn't come back is
      posted and told.
    - No project: nothing starts, no default, here / another machine / drop, asked
      once, and the menu never offers it (on or off).
    - A prompt on the laptop reaches the decision panel once, even after a
      restart, and your answer reaches it.
    - Cleanup: home's clean slot removed, the unlanded one kept and listed, the
      laptop that was off owed and cleaned on connect against home's target sent
      there, a later run's slot left alone; the report's section.
    - The hub's up and down; the orchestrator's words for both events; the now
      strip's waiting tasks.
  - **Live test owed:** the same run with the laptop off: woken, or waited for; the
    laptop's Wi-Fi turned off mid-task and back; a permission prompt on the laptop;
    a run turned off with slots on both machines. They need both machines.

### Step AM6.6 — Everywhere, per machine
- **Goal:** Every surface knows where a task runs.
- **Depends on:** AM6.4.
- **Build:**
  - **The phone (from AM6.2):** each task's machine on the phone's cards and posts,
    and the machine menu there for a task that hasn't started. On the phone, move
    a queued task to another machine; the run's board shows it.
  - **Duck (from AM6.3):** `run_status` names each task's machine that isn't home.
    "Run the shader task on the laptop", said to Duck, reaches the run through
    `tell_run` and is carried out with `update_task`'s `machine` (works since AM6.4:
    a test through Duck's tool).
  - **History (from AM6.1):** each task's machine on the history board, and the
    machine of each unlanded task in the final report (`workLeft`) and the board's
    "its work is on …" line. A worker on another machine: its transcript and its
    media (`show_media` there) reach the run.
  - **Where runs live (found in AM6.4):** moved to AM6.7 (2026-12-06).
- **Done when:** each item has its test, and a live test owed: the phone and Duck
  against a real run with a task on the laptop.
- **Built (2026-12-06):**
  - **Split:** runs that live elsewhere (a run on another machine's project, and the
    lease moving mid-run) are AM6.7. Both come down to a run whose home isn't the
    machine Duck runs on, and the lease move also needs the run's folder (in app
    data, not mirrored) to reach the new main.
  - **The phone** (`src/pwa/autonomous.ts`):
    - The run screen asks for the run's machines (`auto.machines`) with the
      snapshot, and keeps them (`AutoView.machines`).
    - Each task's chip (`machineChip`, as on the desktop) beside its title on the now
      strip, the cards and the posts; none for a user with one machine. A chip is a
      slot repainted on every change, so a moved task's chips all follow.
    - A queued task's chip opens a menu: home first, off ones marked. Picking one
      sends `auto.move`. The bridge lets a phone send `auto.machines` and
      `auto.move` (home is null).
    - The now strip's "waits for laptop" uses the machines' names.
  - **Duck** (`tools/runs.ts`): `run_status` gives a task's machine when it isn't
    home, the machine a waiting task waits for, and the run's home once a task is
    elsewhere. Names come from Duck's fleet list.
  - **History:**
    - `workLeft` and Workbench's report say which machine unlanded work is on ("…
      in slot game-slot-1 on laptop"), as does `finish_run`'s list.
    - `RunHistory` carries the names of the machines the tasks ran on, and each
      worker's machine. The board shows `@laptop` on every card once a task ran
      elsewhere, and "its work is on … on laptop".
    - The history reads a worker's session through the fleet port, so a laptop
      worker still in its dock is found.
  - **A worker's transcript on another machine:**
    - The transcript socket (`remote/transcript.rs`) serves a session by its Claude
      Code session id with no instance (`?transcript=<id>`): `start` at the file's
      end, then `back` pages. Nothing is followed.
    - `fleetSessionSource` opens it on that machine over the fleet view.
      `PastTranscript` uses it for a worker that ran elsewhere, with that machine's
      media (`fleetMedia`), and says "transcript on laptop".
  - **A worker's media on another machine:**
    - The laptop's served port passes `show_media` on as a port event
      (`mediaShown`: the session and the files' ids).
    - The main's fleet port hands it out with the machine's id (`onRemoteMedia`).
      If the session is a run's worker, the files are fetched whole first
      (`fleet_media_fetch`, to the fleet cache under their own names, up to 50 MB
      each). They then go to the run as at home (`routeWorkerMedia`).
  - **Checked by tests:**
    - The phone's chips and menu on its own markup: none with one machine, a move
      sent, the moved task's chips following.
    - The bridge passes `auto.machines` and `auto.move`.
    - `run_status`: the machine, the wait, home.
    - "Run the shader task on the laptop" through `tell_run`: refused before, and
      `update_task` moves it after.
    - The report's and the board's machine. The history's workers and machines.
    - A laptop's `show_media` reaches the main with the laptop's id, and stops with
      the link.
    - Rust: a fetched file keeps its name and nothing a path could use.
  - **Live test owed:**
    - the phone and Duck against a real run with a task on the laptop: the chip,
      the menu and `run_status`;
    - a laptop worker's transcript opened from the history;
    - a picture a laptop worker shows, reaching the run's feed.

### Step AM6.7 — Runs that live elsewhere (split from AM6.6, 2026-12-06)
- **Goal:** A run's home can be another machine than the one Duck runs on: you
  start one on the laptop's project, or Duck's lease moves mid-run.
- **Depends on:** AM6.6, F6.1.
- **Build:**
  - **The run's home is a machine, not "here".** A task with no machine runs at the
    run's home (`settings.home`), whichever machine Duck is on. Its slots, workers,
    landing, cleanup and reads go through the fleet port to that machine. That means
    a port call for landing (`landBranch`, and `landFetched` there), the
    orchestrator's reads (files, grep), and home workers' prompts routed as remote
    ones.
  - **A run on another machine's project:** no longer refused at start; its home is
    that machine.
  - **The lease moving mid-run:** the new main finds the runs in Duck's database
    and carries on. Their home stays where it was, so its tasks are now another
    machine's. The run's folder (notebook, plans, decisions logs, report) has to
    reach the new main: mirrored with the workspace, or read from home.
- **Done when:** a run on the laptop's project started from the desktop lands on
  the laptop (a test with fake machines); a lease move keeps a run going with its
  folder (a test); live test owed on both machines.
- **Built (2026-12-06):**
  - **A run's home is its project's machine.** The store records it at start
    (`projectElsewhere`, else this machine). Starting a run on another machine's
    project is no longer refused. You start it from that machine's window (its
    project's Autonomous view), and the run lives at Duck's main.
  - **The machines as a run sees them** (`runMachines` in `away.ts`): its home,
    and the others. Duck's own machine (`here()`, with its projects) is one of the
    others when the home is elsewhere. The workers, the lander, the cleanup, the
    machine watch, the orchestrator's tools and the chip menu each take this view
    per run.
    - So a task with no machine starts and lands at the home, through the fleet
      port by the project's id.
    - A task put on Duck's own machine is the one that travels: it gets the home's
      target as a bundle and comes back the same way.
    - Machine names know this machine too, so a task here shows `@desktop`.
  - **New port members** (local, served to the main, routed by project):
    - `landBranch` (the fast-forward, a slot's or a fetched branch). The lander
      uses it when it isn't given its own.
    - `readProjectFile`, `grepProject` and `projectFiles` for the orchestrator's
      `read_project_file`, `search_project` and its docs list. The path check moved
      to `util/projectPath.ts`, and each side checks it.
  - **Home workers on the laptop:**
    - Their prompts reach the run by where the session is (`startRemotePrompts`
      with `here`), not by whether the task has a machine.
    - Their digests read the transcript over the fleet port: the summarizer is on
      it now.
    - The run's project name, for pushes and Duck's news, comes from every
      machine's list.
  - **A home that's off** (`offline.ts`): home tasks wait for it as for any
    machine: woken when it can be, started when it connects, held when it goes
    mid-task and picked up when it's back. After 30 minutes the question is wait
    or drop only, since nothing can land anywhere else. Its slots' cleanup is owed
    until it connects (`""` in `settings.cleanup`).
  - **Duck's lease moving mid-run:**
    - The runs' records were in `duck.db` already. Their folder now is too:
      `auto_file_parts` (migration v24) holds each run file as parts: a write
      replaces them, an append adds one. It rides the replication like every table.
    - The database's copy is the file. The folder follows it on each read, and
      `assistant_auto_folder` restores every kept file. The list is both.
    - A file from before AM6.7 is read from the folder, and goes into the database
      at its next append or write.
    - `promote_here` leaves a mark (`lease-moved-here` in the runs' folder, never
      replicated). The next start takes it, and the live runs go on with a post
      ("Duck moved to laptop: the run goes on from there") instead of pausing as
      after a restart. Their home stays where it was, so the old main's tasks are
      now another machine's.
  - **Checked by tests:**
    - `elsewhere.test.ts`, with two fake machines and a router:
      - a run on the laptop's project has the laptop for its home and the desktop
        among the others;
      - started from the desktop, its home task starts and lands on the laptop
        with nothing sent, and a task put on the desktop gets the laptop's target
        first and lands on the laptop as fetched;
      - a home that's off makes the task wait, and it starts when the home
        connects;
      - after a lease move to the laptop, the run found in the same database isn't
        paused, and its home task starts and lands on the desktop.
    - Over the real fleet link (`fleetHosts.test.ts`): landing and the three reads
      reach the laptop for its project, and stay here for this one's.
    - Prompts by where the session is.
    - Rust: a run's files reach the new main's folder from the database (read,
      appended, restored); an older copy follows; a file from before goes in whole.
      The lease mark is taken once, and the runs go on with their post.
  - **Not done:** a file you attach and `send_to_worker` hands on is copied into
    a folder on Duck's machine, so a worker elsewhere doesn't get it. That's true
    of AM6.4's tasks too.
  - **Live test owed:** a run started from the laptop's window on its project,
    landing there; Duck's lease moved to the laptop mid-run, the run going on with
    its notebook; the laptop off with home tasks queued.

## Phase AM7 — Calibration and 3.0.0

### Step AM7.1 — A first run on a small project
- **Goal:** Measure before trusting.
- **Build:** run metrics on the run:
  - escalations versus self-decisions
  - overrules
  - landed tasks an hour
  - tokens and $ by layer
  - rotations
  - idle worker-minutes

  Then a run on a small project, followed by tuning the prompts, the escalation bar and
  the feed bar. When a second machine is on, one of the run's tasks goes to it (AM6.4).
- **Done when:** a day's run lands tasks, and the numbers are recorded here, with a
  task run on the second machine landed home, when there is one.
- **Built so far (the metrics; the run itself is owed):**
  - `src/autonomous/metrics.ts` computes a run's numbers from what it already
    records:
    - **escalations:** the decisions put to you, and how each ended (answered,
      defaulted, withdrawn, open);
    - **self-decisions:** the ones the orchestrator settled itself (its `decided`
      posts), and the share escalated;
    - **overrules:** `overrule` posts;
    - **landed tasks an hour:** over the hours the run was on, with its stops (read
      back from its `state` posts) left out; tasks on other machines and how many
      of them landed home are counted too;
    - **rotations;**
    - **idle worker-minutes:** while the run was on, the chosen workers not busy (a
      task's worker counts as busy from its start to its end). Apart from them,
      **waiting worker-minutes:** workers sitting on a decision of theirs.
  - **Tokens and $ by layer:** each run keeps a usage tally (`settings.usage`, its
    own, in `usage.ts`), added one write at a time:
    - **orchestrator (API):** the `autonomous` calls the proxy meters, split like
      the spend;
    - **orchestrator (subscription):** turns, counted only;
    - **shepherds:** each call of a run's shepherd (the calls now carry their
      `run`), read off the response's usage and priced like the API worker's card.
    - The workers are Claude Code sessions on the subscription, so they aren't
      metered.
  - **Where the numbers show:**
    - at the run's end, in the feed (a `numbers` post) and under the report's
      `## Numbers`, before the cleanup's section;
    - for a past run, in the history's new **numbers** tab.
  - **Live test owed:** the run itself. It starts real workers and spends on the
    API, so it waits for your go-ahead.
- **The run: how to start it** (on your go, not before):
  1. **The project.** A small repo of your choice, already a Workbench project. It
     needs 3–6 independent tasks a worker can each finish in under an hour, and
     tests that run in under a minute, so landings are checked quickly. A brief of
     5–10 lines, naming the tasks and what "done" means for each. Name one task as
     a good one for the laptop (no exclusive resource, no Duck-only folder).
  2. **The build.** `npm run tauri:dev` in `A:\repos\workbench`, waited for as in
     the memory note (count `debug.workbench.exe` lines). The run lives in the dev
     Duck, so its record is in `%APPDATA%\com.workbench.app\duck.dev.db`. The
     installed app stays untouched.
  3. **The laptop, if it's on.** Its Workbench is joined to Duck and shows in the
     machine chip (AM6.4). If it's off, the run goes on without it, and "landed
     home" is left out of Done.
  4. **The start screen** (you, in the dev window; I don't drive it):
     - the project's autonomous switch → the control room;
     - settings line: **workers 2**, **ceiling 3**, opus · **medium**, "ignore the
       limits" **off**, "one at a time" filled in only if the project has a dev
       server or device;
     - brain **auto**, daily cap **$7** (the defaults): the first 3–4 hours on
       the API, then the subscription, so both orchestrator layers get numbers;
     - "turn off when done" **on**, so the run ends itself and writes its numbers;
     - the brief in the box → **start**.
  5. **During the run:**
     - You answer what reaches the Decide panel as you normally would, and say
       so in the feed when you'd rather it had decided by itself. Those are the
       escalation-bar data. A reply that overrules counts as an overrule.
     - I watch without touching the window: screenshots of the dev window only,
       and the dev DB read every 30–60 minutes (`auto_runs.settings` → `usage`,
       `rotations`; `auto_tasks` states; `auto_decisions` by `answered_by`;
       `auto_posts` kinds `decided`, `overrule`, `state`). Anything that goes
       wrong is noted with the time and the post's id.
     - If spend runs well past the estimate (over $4 in an hour), I tell you and
       the run is stopped, not left to the cap.
  6. **The end:** the run turns itself off when the brief is done, or you press
     Turn Off at the end of the day. Its `## Numbers` and the history's
     **numbers** tab then hold the final figures.
- **What to record here, after the run** (a "First run" note under this step):
  - the project (by kind, not name), the brief's task count, hours on, the date;
  - the numbers block as the report gives it;
  - **against the estimate** (the cost note above):
    - $ per orchestrator call (estimate $0.12–0.15);
    - calls an active hour (10–20);
    - $ an active hour on the API ($1.5–3);
    - shepherd $ an hour (estimate $0.3–0.5 for 3 workers; 2 here);
    - the hour the cap was reached, if it was;
  - escalation share and overrule share, and **which** decisions you'd have
    rather it settled, and which it settled that should have reached you;
  - idle worker-minutes against waiting worker-minutes, and what caused the idle
    (no tasks queued, a resource held, a slot stuck);
  - the laptop task: sent, landed home, or why not;
  - every bug or rough edge seen, each with what fixed it (the fixes are their
    own commits);
  - the tuning done after it: each change to the orchestrator's prompt, the
    escalation bar or the feed bar, with the number that prompted it.
  - Then AM7.1 is ticked.
- **First run (2026-12-06):** Workbench itself, the Workbench side of
  `tutors-plan.md`. Four parallel tracks: T1.1 → T1.2, T1.3 (Rust), T1.5 with a shared
  lenient compare, T3.2 Sort → Type. Workers 3, ceiling 4, brain auto, $7 cap, turn
  off when done. 15:12–16:22, of which 0.92 h on (a 10-minute stop, below).
  - **It landed the whole brief:** T1.1, T1.2, T1.3, T1.5, and T3.2 as two tasks, in
    10 commits on `main`. Each step is ticked in `tutors-plan.md` with its live test
    owed. The report was accurate: it named every commit, every owed live test, the
    redundant branch, and what it left open (the clippy lints already on the base,
    one CRLF test in worktrees, an idea of its own it chose not to build).
  - **The numbers**, as the report gave them. "On for" counted the stop; fixed
    since, see Tuning:

    ```
    - On for 1.1 h            (0.92 h with the stop left out)
    - Tasks: 6 landed of 7, 1 dropped; 5.48 landed an hour   (6.5 over 0.92 h)
    - Decisions: 3 put to you (3 answered), 0 settled by the orchestrator: 100% escalated
    - Overrules: 0
    - Rotations: 0
    - Worker-minutes idle: 107; waiting on a decision: 4
    - Thinking: $1.99 on the API
      - orchestrator (API): 82 calls, 1K in, 2.98M cache read, 144K cache write, 24K out: $1.81
      - shepherds: 11 calls, 73K in, 0 cache read, 0 cache write, 4K out: $0.18
    - Workers: on the subscription, not metered
    ```
  - **Against the estimate:**
    - **A turn:** 25 turns of 83 API calls, so $0.074 a turn and $0.022 a call. The
      estimate was $0.12–0.15 a turn. The thread stayed small (about 36K read a
      call; no rotation).
    - **Turns:** 27 an active hour (estimate 10–20). Events came often with four
      workers landing in an hour.
    - **The orchestrator:** $2.0 an active hour (estimate $1.5–3).
    - **Shepherds:** $0.20 an hour with 3–4 workers (estimate $0.3–0.5).
    - **The cap** wasn't reached, so the subscription brain wasn't used.
  - **Escalations (3):**
    - **Two were permission prompts** that the trust watcher's note itself said it
      "would allow": a worker's headless-Chrome check script in its own scratchpad,
      asked again at each edit. Both should have been settled without you.
    - **One was right to ask:** a landing stuck after the restart, with no tool
      able to clear it.
    - "0 settled" reads worse than the run was. The orchestrator's own calls
      (keeping the base's clippy failures out of scope; decks served by id through
      Rust, after the plan's trust rule) were posted as `news`, and only `decided`
      posts count.
  - **Idle (107 worker-minutes):** about 30 are the stop, about 30 are the brief's
    tail (one task left for 3 workers), and the rest are slots held by finished
    sessions (below).
  - **The laptop:** not tried. The dev build's own fleet identity is the member
    named igor_proart, so the real laptop isn't in the dev fleet.
  - **What went wrong, and the step that fixes each:**
    - **Setup.** The dev app ran under `tauri dev` from the checkout the run lands
      into. T1.1's landing hot-reloaded the page, which restarted Duck's main.
      - The run paused ("the app was closed while it ran"), and every worker's
        session died with the reload.
      - The run went on from a debug build (`tauri build --debug --no-bundle`)
        copied out of the repo. Later landings, Rust included, didn't touch it.
      - The setup for AM7.6 follows from it; the guard and the sessions that
        die are AM7.4.
    - **After Continue, nothing picked the work back up** (AM7.4):
      - T1.3 stayed "running" with a dead session;
      - T3.2a stayed "landing" with nothing landing it;
      - a session resumed by hand counted as offline until its first prompt;
      - `land_task` refused a task stuck in "landing", and nothing could clear one.
    - **Slots** (AM7.4):
      - a landed task's session kept its slot until you closed it;
      - a requeue failed because the old slot still had the branch checked out;
      - a start that couldn't open its worktree retried every second, posting a
        `problem` each time (about 165 posts in 3 minutes).
    - **Landings:** two of the four landings that needed retries failed with "no
      LANDING line", where the worker had reported in prose (AM7.4).
    - **The orchestrator recovered well where its tools allowed:**
      - it corrected its own wrong "I told T1.3" a minute later;
      - it noticed a worker that took "continue landing" as done;
      - it replaced the stuck Sort task with one that cherry-picked the finished
        commit.
  - **Tuning done:**
    - `onSpans` now also reads the app-closed pause (`CLOSED_LINE`) as a stop.
    - The prompt and bar changes the run calls for need the AM7.4 tools first, so
      they're built there, with numbers to beat:
      - escalations of permission prompts the watcher would allow: 0;
      - landings that fail for a missing LANDING line: 0;
      - leftover sessions closed by you: 0.
  - **Owed for Done:**
    - a longer run, after AM7.4, with the laptop paired to the dev build and one
      task landed home from it;
    - its numbers recorded here.

### Step AM7.2 — Duck starts a run
- **Goal:** "Run demiurge autonomously" said to Duck starts a run on that project,
  without you naming tasks.
- **Build:**
  - A Duck tool `start_autonomous`, beside `run_status` and `tell_run`
    (`src/assistant/tools/runs.ts`). It takes:
    - `project`: matched by name like the other project tools;
    - `tasks` (optional): your words, quoted from your latest message, that become
      the brief. With none, the brief is "continue the project's unfinished work",
      and the run picks what to do (AM7.3);
    - `machine` (optional): the machine the run lives on (AM6.7), by name;
    - `brain` (optional): `api`, `subscription` or `auto` (the default);
    - `stopWhenDone` (optional, default off).

    The other settings are the project's last run's, or the defaults.
  - It sends the same `auto.start` the start screen sends (`autonomous/client.ts`).
    A project that already has a live run gets that run's status back instead of a
    second run. A project not in autonomous mode is switched to it.
  - Like `tell_run`, only your own words start a run: the tool takes them quoted
    from your latest message, so a page or a mail Duck read can't start one.
  - Duck says what it started: the project, the brain, the machine, and the brief's
    first line.
- **Done when:** saying "run <project> autonomously" to Duck (typed or spoken)
  starts a run there with no tasks named, it shows in the control room, and a
  second ask while it runs gets its status, not a second run. Tests cover the tool's
  arguments, the quoted-words check and the live-run case.
- **Built (2026-12-06):**
  - **Duck's `start_autonomous`** (`tools/runs.ts`, with `run_status` and
    `tell_run`) starts the run through the run store, as `auto.start` does.
    - A project with a run on gets that run's status back (`alreadyOn`), and
      nothing new starts.
    - A run that's live puts its project in autonomous mode by itself
      (`inAutoMode`), so it's in the control room.
  - **Arguments:**
    - `project` is matched by name.
    - `machine` picks that machine's copy (the fleet's `machine` tag), where the
      run then lives (AM6.7). Without it, this machine's copy comes first, as the
      fleet lists it.
    - `tasks` (quoted) becomes the brief. With none, the brief is
      `UNFINISHED_BRIEF`: continue the unfinished work, oldest first, leaving
      alone what a session is on (AM7.3).
    - `brain`, and `stop_when_done` (default off).
    - The other settings are the project's last run's (its bookkeeping left out:
      `settingsPatch`), else the defaults.
  - **Only your words:**
    - `tasks` must be quoted from your latest message, as for `tell_run`.
    - A `machine` you didn't name is refused.
    - So is a `brain` other than auto, unless you said "api" or "subscription".
  - Duck's reply names the project, where the run lives, the brief's first line,
    the brain, and whether it stops when done.
  - Tests: no tasks gives the unfinished brief; your tasks, brain and stop come
    only from your words, and the last run's settings carry over; a run that's on
    gives its status, not a second run; the machine you name, else this one's
    copy.
  - **Live test owed:** "run workbench autonomously", typed and spoken, starting
    a run that shows in the control room.

### Step AM7.3 — Unfinished work first
- **Goal:** A run with no tasks given, and the orchestrator whenever it picks
  something new by itself, finishes older work before starting new work.
- **Build:**
  - A read-only `unfinished_work` tool for the orchestrator. For the project it
    lists:
    - plan steps not ticked in the plan trackers (`documentation/*-plan.md`
      Progress lists, `[ ]` items), each with its plan and section;
    - unmerged branches and worktrees, with their last commit and age;
    - for each, whether it's being worked on now: an open session in that worktree
      or on that branch (any machine Duck knows), or a task of a live run with that
      plan step or branch.
  - The orchestrator's prompt: when it picks work by itself (no tasks given, the
    queue empty, or the brief done with "keep busy" on), it calls
    `unfinished_work` first. It continues the oldest unfinished item nobody is on,
    a plan's steps in their order. It starts new work only when nothing unfinished
    is left, and says in the feed which item it picked and why.
  - An item already being worked on is never taken. One whose branch has no
    session is continued on that branch, not started over.
- **Done when:** on a project with an unticked plan step, an abandoned branch and a
  step in an open session, a run with no tasks picks the plan step or the branch,
  never the one in the session, and starts nothing new while either is left. Tests
  cover the tracker parsing, the "being worked on" check and the order.
- **Built (2026-12-06):**
  - **`unfinished.ts`:**
    - `trackerSteps` reads the `- [ ]` items of a plan's "Progress" list only,
      with their ids (`stepId`: "T1.4", "AM7.2", "T3.2b"). A plan's other
      checkboxes are notes.
    - `stepTakenBy` and `branchTakenBy`: an open task of any live run on the
      project, or a live session on any machine the fleet port lists.
      - A step is taken when its whole id is in the title, or in a live task's
        body. "T1.4" is not matched by "T1.45" or "T1.4.1".
      - A branch is taken when it's a session's worktree branch, or a started
        task's branch.
    - `unfinishedItems`: free items oldest first. A plan's steps carry the date
      the plan was first committed and keep their tracker order; a branch carries
      its tip's date. Taken items come last, listed but never picked.
  - **Rust `git_unfinished`:** the branches with commits the target hasn't
    (`for-each-ref --no-merged`, with commits ahead and the last one; a run's
    `agent/<run>-home` copies left out), and each plan's first commit. It's the
    port's `unfinishedGit`, routed by project to the machine that has it.
  - **The orchestrator's `unfinished_work` tool:** the target (the run's, else
    the checkout's branch), how many items are free and taken, and the items.
  - **`add_task` takes `continue_branch`:**
    - it's refused for a branch that isn't unfinished, or that someone is on;
    - its worker starts on that branch, with its commits (`prepare_slot` keeps a
      branch's work, AM7.4);
    - the worker is told to read those commits and carry on.
  - **The prompt:** whenever the orchestrator picks work by itself (a brief with no
    tasks, an empty queue, an idle event), it calls `unfinished_work` first and
    takes the oldest free item: a plan step as a task with its `plan_path` and id,
    a branch with `continue_branch`. It starts new work only when nothing is free,
    and says in the feed what it picked and why. The idle event and the first
    turn's opening say the same.
  - Tests: the tracker parsing, the ids, the taken checks (whole ids, closed
    sessions and finished tasks don't count), the order, and the tool end to end
    (an open session's branch and step are listed as taken; a free branch becomes
    a task, a taken one is refused). Also starting on a carried-on branch, and
    Rust's unmerged-branch and plan-date test.
  - **Live test owed:** a run with no tasks on a project with an unticked step,
    an abandoned branch and a step in an open session (with AM7.2, from Duck).

### Step AM7.4 — Recovery and tidy slots (from the first run)
- **Goal:** A run picks its own work back up after a restart and keeps its slots
  clean, so you close nothing by hand.
- **Build:**
  - **Resuming:**
    - On Continue, and when a run comes back after the app closed, each task
      "running" with a dead session has it resumed in place (`claude --resume` in its
      slot), with a prompt to carry on its step.
    - A task "landing" with no landing in flight is landed again.
    - The orchestrator gets `resume_worker` for the same at any time.
    - A fresh start (`stop_worker` requeue) is the fallback only.
  - **A resumed session is live at once:** its SessionStart (resume) makes it idle
    for Duck's port, not offline until its first prompt.
  - **Sessions survive Duck's main restarting:** a page reload doesn't close the
    workers' PTYs. Checked.
  - **Slots:**
    - a landed or dropped task's session closes and its slot frees;
    - the orchestrator gets `close_session` for leftovers, which doesn't mark a task
      failed;
    - a requeue reuses the task's slot, or detaches its branch there.
  - **Starts that fail:**
    - a task that can't open its worktree goes back to the queue;
    - it's retried with backoff (30 s, doubling to 5 min);
    - it's posted once per reason, not on every attempt.
  - **Landings:**
    - the landing prompt ends with the LANDING line's exact form and an example;
    - a reply without the line, but saying the branch is ready, gets one short
      follow-up asking for the line, before the attempt counts as failed.
  - **The escalation bar:**
    - a worker's permission prompt the trust watcher would allow, with nothing
      outside the worker's worktree or scratchpad, is answered by the orchestrator
      (`decided`), not put to you;
    - a run can allow a command for the rest of a task ("allow for this task"), so
      the same script doesn't ask at each edit.
  - **Decisions it makes itself count:** the orchestrator's prompt says to post a
    choice it made itself with `post` kind `decided`, so the metrics count it.
  - **A guard:** starting a run warns when Duck's main is a dev server (`tauri dev`)
    serving from the run's own project folder: its landings would reload the app.
  - **When it can't fix it, it says what to do** (your note after the first run):
    - the orchestrator fixes what its tools can first;
    - otherwise it posts what's wrong, what it tried, and what you do now, step by
      step, with Workbench's real controls only;
    - it adds what to fix in Workbench later, and notes it for the report;
    - its prompt lists your real controls, so it never sends you to one that
      doesn't exist (in the first run it pointed you to a "landing UI").
- **Done when:**
  - tests cover each item;
  - a run in the dev build survives a restart mid-task and mid-landing with no help
    from you;
  - leftover sessions closed by you: 0, over a run of an hour or more.
- **Built (2026-12-06):**
  - **Why 5 of 6 landings failed their first try:** the workers did write
    `LANDING: READY`. Workbench read the reply about 0.1 s after the turn's end,
    before its last lines reached the transcript file, so it got an older message.
    - The lander now reads the reply again after 1, 2 and 4 s (`VERDICT_READS`).
    - If there's still no line, it sends one short follow-up asking for it
      (`VERDICT_PROMPT`).
    - The landing prompt ends with both lines' exact form, each alone on its line.
  - **Live after a reload or a resume:** no `SessionStart` arrives over the http
    hooks, and the live status map lived only in the page. So after a reload,
    every worker read offline until its next hook, and so did a resumed one.
    - `adoptStrays` (`consoles.ts`): four seconds after the app starts, every
      session whose PTY still runs but that no layout brought back comes back as a
      background console attached to it. The PTYs live in the backend, so they
      survive the page.
    - The status watchdog gives a running console that no hook has spoken for the
      status its screen shows: idle at the prompt box, working under a spinner
      (`seedStatus`).
  - **Resuming** (`port.resumeWorker`, local, fleet and remote):
    - It relaunches the worker's console on its last conversation in the
      background, and resolves once the session is live.
    - A run's workers are marked at startup, so a prompt to a closed one
      relaunches it in the background, never in front of you.
    - **Continue** resumes each live task's dead session first, sending "Workbench
      was restarted… carry on" (or your correction).
    - It also lands again a task left in "landing" whose landing isn't in flight
      (`lander.inFlight`).
    - A session that can't be resumed is posted with what to do now.
    - The orchestrator gets `resume_worker`, and `land_task` takes a cut-off
      landing.
  - **Slots:**
    - The scheduler closes a landed or dropped task's session once it's idle. Each
      is closed once.
    - A start closes such a session still in the slot it takes.
    - A failed task's open session keeps its slot, since its work is there.
    - The orchestrator gets `close_session`, which leaves the task's state alone.
  - **Requeue keeps the work:**
    - `stop_worker` with requeue keeps the task's slot and branch.
    - The next start prefers that slot.
    - `prepare_slot` (Rust) no longer resets a branch that has commits of its own
      onto the base. Before, a requeue lost them, or failed because the branch was
      out in its old slot. It checks the branch out as it is, detaching it first in
      another slot if that one is clean.
    - The new worker is told to read the earlier commits and carry on.
  - **Starts that fail** stay queued and are skipped until their retry: 30 s,
    doubling to 5 min. They're posted once per reason. This ends the first run's
    loop of 165 posts: a failed start's own task change woke the scheduler, which
    started it again at once.
  - **Permissions** (`permissions.ts`):
    - Workbench answers Yes itself, posted as `decided`, to a prompt the trust
      watcher allows (not in shadow mode) whose every absolute path is inside the
      worker's folder or the temp folder, with no `..`, push, `--force` or sudo
      (`staysInside`).
    - The decision panel has a third option, "allow for this task". It's
      remembered in the run's `allowed`, and the same call from that task's worker
      is answered Yes again.
    - The numbers count Workbench's own `decided` posts as self-decisions, and
      still leave defaults nobody answered apart (`NOBODY_ANSWERED`).
  - **The orchestrator's prompt:**
    - it posts its own choices as `decided`;
    - it fixes what it can with its tools, in order;
    - when it can't, it posts in the shape above, with your real controls listed
      and a "fix later" line in its notebook;
    - it keeps slots tidy.
  - **The guard:** under a dev server (HMR on), a run whose project is the folder
    the server serves gets a problem post saying what to do (`SELF_HOSTED`,
    `__WB_SOURCE_ROOT__` from `vite.config.ts`).
  - Tests: the landing verdict re-read and follow-up; Continue's resume and
    re-landing; the start backoff posted once; finished sessions closed; the new
    tools and the requeue; the requeue prompt; slot choice; permission settling and
    "allow for this task"; containment; stray adoption; status seeding; the guard;
    and Rust's requeued-branch slot test.
  - **Off the rail, not only closed (2026-12-09, from the demiurge run):** closing
    left every finished worker on the rail as a dead session (7 landed tasks' and a
    failed start's in one day). Now the scheduler takes a landed or dropped task's
    session off the rail (`killSession`) once it's at rest, one closed already
    included, after pinning its transcript to the run for the history. A start
    takes the slot's leftover and the task's own replaced session off too, and
    `close_session` does the same. A failed task's session stays. Branches and
    slots are untouched (the cleanup at Turn Off still owns the slots).
  - **A live worker closed from the rail; a dirty slot nobody holds (2026-12-10,
    same run):**
    - **The closed worker:** a running task's session, closed from the rail with
      the idle ones, left the task "running" with no worker for an hour. Then
      `resume_worker` and `stop_worker` both failed with "no session". Now:
      - the scheduler keeps each live worker's transcript on the run;
      - a live task whose session is off the rail for 30 s is queued again and
        started in its own slot, resuming that conversation (`WorkerStart.resume`);
      - with no transcript, it waits in the queue for a fresh start on its branch;
      - it's posted, and the orchestrator is told (`worker_revived`);
      - `resume_worker` does the same, and so does Continue;
      - `stop_worker` doesn't touch a session that's gone.
    - **The dirty slot:** every queued task tried slot 1, where the user's own
      lane left uncommitted import files, and none of them started. Now a start
      that picked its slot itself passes over a slot with uncommitted changes on
      another branch, takes the next free one, and posts the dirty slot once.
  - **Live test owed** (the next longer run, with AM7.1's):
    - a restart mid-task and mid-landing with no help from you;
    - a page reload with workers running;
    - an hour or more with no leftover sessions closed by hand;
    - a contained permission prompt answered without you.

### Step AM7.5 — The control room, polished (your notes from the first run)
- **Goal:** The control room is as good to work in as a session.
- **Build:**
  - **The switch:**
    - the title bar's ⇄ switch (`AutoSwitch.tsx`) shows for every project, not only
      one in autonomous mode, and takes you to that project's control room;
    - a keyboard shortcut switches between the sessions and the control room.
  - **The feed's composer** (`RunComposer.tsx`) gets the transcript composer's
    controls (`PromptComposer.tsx`): voice input and drawing.
  - **The decision panel's own-answer field** (`DecisionPanel.tsx`, text only today)
    gets the same, and paste and drag-and-drop of pictures and files.
  - **Drawing into a prompt, everywhere:**
    - a sketch pad in every composer (sessions, Duck, the feed, decisions);
    - what you draw is attached to the prompt as a picture.
  - **Reply:** pressing Reply on a feed post moves the focus to the composer, ready
    to type.
  - **No notifications from a run's workers:** a session that belongs to a run sends
    no toast, phone push or escalation of its own. The orchestrator reports what
    matters. `quiet()` in `src/state/notifications.ts` already does this for Duck's
    workers.
- **Done when:**
  - each is in the dev build;
  - tests cover the switch's visibility, the mute and the attachments;
  - a drawing reaches a worker as a picture.
- **Built (2026-12-06):**
  - **The Switch** (`AutoSwitch.tsx`, `switchView.ts`) shows for whichever project
    is active. For one not in the mode it reads "autonomous" and enters the mode,
    which opens the control room's start screen. **Alt+Shift+A**
    (`toggleAutonomous`, unbound before) does the same, and switches views once
    in the mode.
  - **`useNoteMic`:** the session composer's 🎤 voice message, for any composer
    with a draft key. The transcript lands in that draft; Esc drops a recording.
  - **`SketchPopover`:** the drawer's sketch pad (`src/sketch/`) over any composer.
    It has pen, highlighter, arrow, text and eraser, colours, sizes, undo and
    clear. "Attach" turns the drawing into a PNG (`sketch/file.ts`), which goes
    down the composer's paste path:
    - the session composer: an image token (and to another machine, uploaded
      there), through `attachImages`, now shared with paste;
    - the feed and decisions: a stored file.
    - Duck's composer already had its sketch pad (G5).
  - **The feed's composer** (`RunComposer`) gets 🎤 and ✎ draw beside paste and
    drop. `focusOn` puts the caret in the field when Reply is pressed.
  - **The decision panel's own answer** is that composer now (voice, drawing,
    paste, drop), with its own draft per decision.
    - The files reach the orchestrator: `auto.answer` carries them,
      `store.answer` posts and tells them, and `eventFiles` and the event's text
      list them.
    - It passes them to the worker with `send_to_worker`'s files, as it does
      for a message.
  - **No notifications from a run's workers:** the alerts' `quiet` (toast, phone
    push, escalation, stuck, done) also skips a run's worker sessions. `port.local`
    registers its `isRunWorkerSession`, which knows the workers started here or
    marked at startup.
  - Tests: the Switch's label and action in and out of the mode; a run worker's
    done alert muted and another's not; an answer's files in its post, its event
    and the orchestrator's text, with none added without files; an empty
    drawing gives no file.
  - **Live test owed:** each in the dev build (not yet looked at on screen), and
    a drawing reaching a worker as a picture.

### Step AM7.6 — Normal autonomy on Workbench, and 3.0.0
- **Goal:** Dogfood it on its own repo, then ship.
- **Build:**
  - run it on Workbench, from an installed or copied build, never `tauri dev` over the
    same checkout (AM7.1's first run)
  - fix what the run finds
  - update `duck-architecture.md`
  - bump to 3.0.0 (the make-a-build flow)
- **Done when:** a multi-hour run on Workbench lands work you keep, with overrules rare
  and nothing lost across rotations.

### Step AM7.7 — Logging for diagnosis (added 2026-12-06, built before AM7.6)
- **Goal:** After any run, what went wrong inside Workbench can be found out, not
  only what the run did.
- **Why:** The first run was diagnosed from the feed, the decisions and the
  orchestrator's thread. That was enough for what the run did and decided. But:
  - about 20 failure paths only went to the page's DevTools console, kept nowhere;
  - only a task's current state was kept, not its history;
  - a landing's verdict reads, which would have explained the `LANDING` failures
    at once, weren't recorded;
  - session resumes and closes, start retries, and permission settles weren't
    recorded either;
  - a reload couldn't be told from a quit.
- **Build:**
  - **A run's trace** (`src/autonomous/trace.ts`): lines in the run's outbox
    (`auto_events`, dir "out"), beside the orchestrator's `turn`, `worker_started`,
    `rotation` and `handoff`.
    - `task`: each change of a task's state, with from, to, why, slot, session,
      branch and machine. The store writes it in `putTask`; callers give `why`
      (`NewTask.why`, not stored).
    - `landing`: the start, each verdict read (the reply's last 600 characters, the
      verdict, the re-reads, the follow-up), each failure, and the fast-forward's
      outcome.
    - `session`:
      - a resume at Continue or by `resume_worker`;
      - a close (a leftover in the scheduler's sweep or in a slot about to start,
        idle after landing, `stop_worker`, `close_session`), with the reason.
    - `schedule`:
      - a start, with why;
      - a start that failed, with its tries and backoff;
      - a start waiting for its machine;
      - "nothing to start", once per stretch.
    - `permission`: each worker prompt routed, with the assessment, and the rule
      that settled it or that it went to you.
    - `error`: every caught failure that hit a run (`traceError`, `failed`). These
      are the autonomous `console.warn`s of the scheduler, decisions, offline,
      landing, permissions, shepherd, history, cleanup and the store's listeners.
  - **The app log file** (`src-tauri/src/applog.rs`, `src/ipc/appLog.ts`):
    - `logs/workbench.log` in app data (`workbench.dev.log` for a debug build).
      Past 2 MB it moves to `….1.log`. Times are UTC.
    - The page's `console.warn` and `console.error`, uncaught errors and unhandled
      rejections are kept: batched every 2 s, at most 300 lines a minute (the
      dropped ones are counted), and flushed on `pagehide`. Each line says which
      page it came from (main, torn, voice, daylog).
    - On the app's side:
      - its start, with the version;
      - panics, with their thread and place;
      - the renderer watchdog's recoveries (`[renderer] …`, which reload the page).
    - A page load is logged, and so is how many running terminals were taken back
      4 s later. That's how a reload is told from a start. A console whose status
      was seeded from its screen is logged too.
  - **A run's diagnostics file** (`src/autonomous/diagnostics.ts`, `diagnostics.md`
    in the run folder), all in one file, times in UTC:
    - the run: its state, ending, settings, spend and usage;
    - the tasks: state, slot, branch, session (and its phase now), machine,
      transcript id, start and end;
    - every decision;
    - the timeline: posts, inbox and outbox (the trace included), merged by time,
      its start cut to fit the folder's 2 MB;
    - the app log's lines from the run's time.
    - It's written at Turn Off, after the cleanup, and by the History's Files
      button "write diagnostics" (`auto.diagnose`).
- **Built (2026-12-06):** as above.
  - Tests:
    - task moves traced with why, and unchanged states not traced;
    - errors traced with their run, console-only without one;
    - long fields cut;
    - a failing sink never fails its caller;
    - a landing's verdict reads in the trace, the late-reply case included;
    - the app log's line format, batching, per-minute cap and one-time failure
      notice;
    - the diagnostics file's sections, the app log's time window, the size cut,
      and a missing run refused;
    - Rust: the UTC stamps, append, rotate, tail, the line cut and the flood cap.
  - **Live test owed** (with AM7.1's longer run):
    - the log file filling in a real run, a reload in it, and a renderer recovery
      if one happens;
    - `diagnostics.md` written at Turn Off and from the button;
    - a problem looked into from it alone.


### Step AM7.8 — The orchestrator in the office (added 2026-12-07)
- **Goal:** The control room opens from the office: the orchestrator stands in the
  meeting room, and clicking him opens it in a window over the office.
- **Build:**
  - **Him:** a character of his own (`art/orchestrator.ts`), standing in the meeting
    room at all times, by the far end of the table (Otto has the whiteboard end). A
    headset and a clipboard. He acts out the runs:
    - no run, or every run stopped: standing about;
    - a run working: directing (clipboard up, ticking it off, talking into the headset);
    - a decision open in any run: the clipboard held up with a `?`, and the `?` bubble.
    His tooltip says which, for how many runs.
  - **The click:**
    - no live run: a picker. Your projects (a tutor's left out), what the run should
      do (empty: the project's unfinished work, as Duck's `start_autonomous`), and
      "turn off when everything asked is done". Start starts it with the project's
      last run's settings, else the defaults, and the window becomes its control room.
    - a run is live: its control room, no picker. With more than one, a tab each.
  - **The window** (`controlRoom.ts`), the desktop control room's run view: the
    header (state, the brief's first line, model · effort · spent, Stop / Continue,
    Turn off: finish or now), the now strip, Decide on the left (the cards, their
    options and your own answer), the Feed on the right (posts, reply / overrule,
    older pages) with the composer under it, and "open on the desktop", which
    switches the app to that project's control room. Settings and past runs stay on
    the desktop; the office uploads no files.
  - **Over the bridge:** the window has its own Duck socket, as the phone's run screen
    does (`auto.open`, `auto.posts`, `auto.say`, `auto.answer`, `auto.act`,
    `auto.machines`). New, for the office only (a page on this PC; refused from a
    phone): `auto.begin { projectId, brief, stopWhenDone }`, refused when the project
    has a live run, and `auto.act` with `finish` and `off`. "Open on the desktop" is a
    remote action, `openControlRoom { projectId }`.
- **Done when:** in the office, clicking him with no run shows the picker, Start
  starts a run that shows in his window and on the desktop, and a second click opens
  it straight away; a decision makes him hold up the `?`, and it's answered from the
  window.
- **Built** (2026-12-07; live test owed: in the real app, with a real run):
  - **The Orchestrator** (no other name; `art/orchestrator.ts`, drawn as a tutor: `ORCHESTRATOR_SPRITE` in
    `art/tutors.ts`, which no manifest's key names): 24×27 as Otto, a headset and a
    clipboard, a navy waistcoat. Standing about: breathes, blinks, glances either way,
    the clipboard at his side. Directing: the clipboard up, lines ticked off, a word
    into the headset. A run needs you: the clipboard held up with a `?`, shaken, and
    the `?` bubble. His accent is the pen's teal.
  - **His spot:** `ORCHESTRATOR_AT` (352, 348), the far end of the meeting table
    (Otto's at the whiteboard end), a foot in the walk grid as a tutor's. The world
    has him as `world.orchestrator` from the start (`ORCHESTRATOR_ID` "@orchestrator",
    which no manifest id can be); drawing, hovering and name tags take him with the
    tutors (`standing`).
  - **What he acts out** (`office/orchestrator.ts`, from the snapshot's `runs`): a
    decision in any run, the `?`; a run not stopped, directing; else standing about.
    His tooltip is a short line a run (the tooltip cuts long ones): "workbench ·
    running · 1 to decide".
  - **The window** (`office/controlRoom.ts`, `#control`):
    - the picker: this machine's projects (another machine's left out, a tutor's
      too, any with a run on), the latest committed first; what to do (empty: the
      unfinished work); "turn off when everything asked is done"; Start. It shows the
      run's room as soon as the snapshot has it, or says after 20 s that it didn't.
    - the room, as the desktop's: the header (state, brief, model · effort · spent,
      Stop / Continue, Turn off with its two choices, "open on the desktop"), the now
      strip, Decide (the cards: options, the default marked, your own answer, who
      waits and when the default applies) and the Feed (reply / overrule, earlier
      pages, unread marks kept as the desktop's) with the composer. A tab each with
      several runs, the one with decisions first. A run that goes off falls back to
      another, else the picker, saying so.
    - Its own Duck socket while open; a run's files are named, not opened (the office
      sends no files); settings and past runs stay on the desktop.
  - **Bridge:** `auto.begin { projectId, brief, stopWhenDone }` and `auto.act` with
    `finish` / `off` are the office's only: a phone gets "a run is started (turned off)
    from the desktop or the office". `auto.begin` becomes Duck's `auto.start` with
    `carry`, which runs `startCarried` (`tools/runs.ts`, now shared with
    `start_autonomous`): refused with a run on, the last run's settings, an empty
    brief the unfinished work. "Open on the desktop" is the remote action
    `openControlRoom { projectId }` (`openControlRoom` in `state/remoteActions.ts`:
    the project made active, its control room shown).
  - Checked in headless Edge against a fake Workbench with a fake Duck socket: the
    tooltip with no run, the picker (two projects, the tutors' left out), Start →
    `auto.begin` → the room with the run's task, a decision and the feed; closed, he
    held up the `?`, and a click opened the room straight away; the decision
    answered, a message sent, Stop and Continue, `openControlRoom` sent, Turn off →
    the picker with "The run on workbench is off"; two runs → two tabs.
  - Tests: `art/orchestrator.test.ts`, `office/orchestrator.test.ts` (mood, tooltip,
    the picker's projects, which run opens), `entities.test.ts` (his place, hit as a
    tutor, kept when tutors change), `remoteBridge.test.ts` (office-only frames),
    `runs.test.ts` (`startCarried`).

### Step AM8.1 — Plan the Run (added 2026-12-11)
- **Goal:** Before a run starts, plan it with a planner that knows the project: what
  can be done now in parallel with your open sessions, given the recent git history
  and the last run. You pick from what it proposes, with a note and a follow-up for
  each, and the run starts from the picks. On the desktop and in the office alike.
  Design approved 2026-12-11 (the canvas "Plan the Run — design"; the bottom bar's
  "preview the brief" removed: the brief tab shows it).
- **Build:**
  - **The plan** (`autonomous/plan.ts`, pure): one per project. Tasks by lane: runs
    alongside you now (touches nothing an open session is in), waits for an open
    session, needs your word. Each: title, body, why, size, what it touches, yours or
    the planner's, picked, your note for its worker, a thread with the planner. The
    talk; what the planner was shown (open sessions, 40 commits, uncommitted files,
    the last run). The planner's replies end with a json block of the whole list,
    merged by id so your picks, notes and threads stay. `planBrief` is the brief, the
    same text the brief tab shows; `seedTasks` the picked "now" tasks.
  - **The planner** (`autonomous/planner.ts`, in Duck): a session in the project's
    root ("planning the run" on the rail) started with what's open and your goal;
    told to read and not change. Each thing you say, in the talk or about one task,
    is a turn of that session, one at a time; an answer without the block is asked
    for it once, then the plan says it stopped. Re-plan looks at the sessions again.
    Start or discard closes the session. Plans are in memory: a restart forgets them.
  - **Your own tasks:** said in the talk ("also: …"); the planner adds them as yours,
    in the lane that fits, picked.
  - **The start:** `runs.start` takes the seed: the picked tasks that can run now go
    on the board as yours (source user), in order, before the brief wakes the
    orchestrator. Picked tasks that wait, or that need your word, go in the brief
    (add them once what they wait for has landed; ask first); the ones not picked are
    named as not to start. The opening and the system prompt say the board is made.
  - **Protocol:** `auto.plan.get/begin/say/ask/replan/edit/lane/start/discard`; the
    `auto.plan` and `auto.plans` events (on `sync` too). The office may send them, the
    phone may not; the office's start carries the last run's settings.
  - **Desktop** (`PlanScreen.tsx`): "plan the run" on the start screen, what you typed
    its goal; the plan screen as designed. "← start screen" keeps the plan open.
  - **Office** (`office/planPane.ts`): "Plan it first" beside Start in the picker; the
    window's plan pane, the same parts; a plan open when the window opens shows.
  - Tests: `plan.test.ts`, `planner.test.ts` (a fake port: plan, your task, a
    follow-up, the start's board and brief; no block; a run on; a late answer),
    `remoteBridge.test.ts` (office-only plan frames).

---

## Progress

**Every live test owed below is done** (the user, 2026-12-20). Autonomous mode is finished.

- [x] AM0 Design sign-off
- [x] AM1.1 Runs: records and lifecycle
- [x] AM1.2 The view and the switch (live test owed: the click-through)
- [x] AM2.1 Slots and workers (live test owed: three real workers, with AM3.1)
- [x] AM2.2 Shepherds
- [x] AM2.3 Landing (live test owed: real workers, with AM3.1)
- [x] AM3.1 The orchestrator thread (live test owed: a real run on a scratch repo, with AM2.1's and AM2.3's)
- [x] AM3.2 The daily cap and the brain switch (live test owed: one switch in a real run, its tools over `/duck/mcp`)
- [x] AM4.1 The decision panel (live test owed: a real worker's question answered from the panel, a real next-task follow-up, the OS notification)
- [x] AM4.2 The feed and the composer (live test owed: a real overrule reaching a worker, a real pasted image read by a worker, the unread marks)
- [x] AM4.3 What it's on now (added 2026-12-06; live test owed: the strip on a real run, desktop and phone)
- [x] AM5.1 The ledger and rotation (live test owed: a real run rotating by size)
- [x] AM5.2 Keeping busy (live test owed: the one-minute rule, Stop/Continue with a correction, the finish, the throttle under real limits)
- [x] AM5.3 Improvement sessions (live test owed: a real review judged, and a passing fix built and landed)
- [x] AM6.1 History (live test owed: a finished run opened after a restart, a closed worker's transcript, a deleted picture; the machine column moved to AM6.4)
- [x] AM6.2 The phone (live test owed: the phone against a real run; the machine menu moved to AM6.4)
- [x] AM6.3 Duck knows (live test owed: Duck's drawer against a real run; the task's machine moved to AM6.4)
- [x] AM6.4 Tasks on other machines (live test owed: a real run with one task on the laptop; off machines moved to AM6.5, the surfaces to AM6.6)
- [x] AM6.5 Machines that are off (live test owed: the laptop off, gone mid-task and back, a prompt there, the cleanup on both machines)
- [x] AM6.6 Everywhere, per machine (live test owed: the phone and Duck against a real run with a task on the laptop, a laptop worker's transcript and picture; runs elsewhere moved to AM6.7)
- [x] AM6.7 Runs that live elsewhere (live test owed: a run on the laptop's project landing there, the lease moved mid-run, the home off)
- [x] AM7.1 A first run on a small project (first run done 2026-12-06 and recorded; owed: a longer run after AM7.4, with the laptop)
- [x] AM7.2 Duck starts a run (live test owed: "run workbench autonomously" typed and spoken, the run in the control room)
- [x] AM7.3 Unfinished work first (live test owed: a run with no tasks picking the oldest free item, never one in an open session)
- [x] AM7.4 Recovery and tidy slots (from the first run; live test owed: a restart mid-task and mid-landing, a reload with workers running, an hour with no leftovers, a contained prompt settled — with AM7.1's longer run)
- [x] AM7.5 The control room, polished (your notes from the first run; live test owed: each on screen in the dev build, a drawing reaching a worker)
- [x] AM7.6 Normal autonomy on Workbench, and 3.0.0
- [x] AM7.7 Logging for diagnosis (added 2026-12-06, built before AM7.6; live test owed: the log in a real run, diagnostics.md at Turn Off and from the button, a problem looked into from it alone)
- [x] AM7.8 The orchestrator in the office (added 2026-12-07; live test owed: in the real app with a real run, started from the picker)
- [x] AM8.1 Plan the Run (added 2026-12-11; live test owed: a real planner session's proposals, a follow-up and a task of yours, started from the desktop and from the office)
- [x] Fix (2026-12-11, from run 1adae8eee49b): a run lost its target branch and its slots. Run settings were written read-merge-write with no ordering, so the four workers' starts and the usage counted in the same seconds undid each other: every landing failed with "no target branch yet", and the cleanup kept every slot. Settings writes now go one at a time, merged into the latest settings, with function patches for lists and counts (workers' slots, transcripts, reviews, standing instructions, corrections, allowed calls). A run with no target lands on the project's checked-out branch and records it; the cleanup does the same.
- [x] Fix (2026-12-13, from the demiurge plan): the planner read each answer a turn behind. Its reply was read the moment the turn ended, before the transcript had the answer, so it got the turn before's (the first turn got a progress line and a needless nudge; asking for tasks showed the old list until you asked again). A reply that is the answer taken last time, or has no list, is now read again after 1, 2 and 4 seconds before the nudge.
- [x] Fix (2026-12-13, from the demiurge plan): the brief's "what the user wants" was every message you typed in the talk, questions included ("what about my proposals from the previous message?"). The planner now restates what you want each turn (`wants` in its json: goals, limits, preferences, not questions or the tasks), and the brief uses that; before its first answer, the words the plan began with.
