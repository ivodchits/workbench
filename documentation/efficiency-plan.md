# Efficiency — Development Plan

> **Status: design agreed (2026-12-20).** Nothing is built yet. Phase H goes first, with
> you; then autopilot (see "Order").

Less time spent by hand between an agent finishing and the next useful thing happening.
From the review of git history and 389 sessions (mostly 2026-11-09 to 2026-12-20).

Steps follow the main plan's format and its Definition of Done
(`claude-code-workbench-development-plan.md`). The improvement plan's guardrails apply.

## Why

| What was measured | Number | Answered by |
|---|---|---|
| Compactions run by hand | 471; 155 of the 470 with a next prompt were followed by little more than "continue" | N1, N2 |
| Wait for you after a turn over 5 min | median 7 min; 36% waited 10 min to 3 h | I1–I5 |
| Media shown in one VFX session | 301 posts over 406 prompts, about 157 of them small tweaks | M1, M2 |
| TinyWizard stashes holding only font, material or `.asset` files | 15 of 19 | G1 |
| TinyWizard sessions touching localization / dev merges / static data | 19 / 18 / 12 of 63 | T1–T6 |
| Merged branches left in Neon, besides `main` | 72 | G2 |

Counts that come from prompt wording are approximate.

**Compact or start fresh?** Measured on the same sessions:

| | After `/compact` | New session |
|---|---|---|
| Context on the first call (median) | 80k tokens | 56k tokens |
| Wait before it starts (median) | 44 s | none |

So fresh saves about 25k tokens of context on each following call, plus the compaction.
Against that, a fresh session re-reads the files it needs, which these numbers don't
count. N2 makes the two comparable on real steps before either becomes the default.

## Settled decisions (2026-12-20)

1. All the review's proposals go ahead.
2. The inbox shows **needs you** as well as **done**, like the autonomous mode's decisions
   and feed.
3. Plain-language summaries in the inbox are a feature you can toggle.
4. The TinyWizard card also covers the Static Data Manager and the Admin Tool, for you and
   for Claude, with skills.
5. Autonomous mode is done, live tests included. No new autonomous features here.
6. **The office gets no features of its own here.** What is added to the regular app is
   mirrored there in most cases. Each step says whether it is.
7. **Next ▸ compacts by default** until N2's numbers say otherwise (Q1).
8. **The inbox is a column on the right of the window**, not a dock panel. It belongs to no
   project and stays as you switch. That side is barely used, and Duck's drawer opens on the
   left (Q2).
9. **An autonomous run is one row in the inbox** that opens its control room (Q3). In the
   office, the inbox is a window opened from the sidebar (Q5).
10. **Everything that calls the API can use the subscription instead** (Q4, S1).
    Autonomous runs use a lot of the API budget, and they don't run often.
    - Each kind of call can be set to API, subscription or auto. Auto uses the API until
      Duck's monthly cap, then the subscription.
    - Summaries have **no daily cap**. They respect only the total limits: Duck's monthly
      cap on the API, the 5-hour and weekly windows on the subscription.
    - This replaces the main plan's old "never headless on the subscription" guardrail,
      which M3 and D4 already moved past.
11. **The churn guard never restores by itself** (Q6).
12. **The TinyWizard card writes to development only.** Claude prepares a change and you
    confirm each one (Q7).
13. **`claude-home` keeps local git only** (Q8). It's where Claude runs for small things
    that belong to no project, with sub-projects such as `apartment-hunt`.
14. **A machine can be turned on from the phone** (W1). The home server will be on all the
    time and can send the wake packet.

| Feature | Office | Phone |
|---|---|---|
| Next button (N1) | yes, in a worker's chat | yes |
| Inbox (I1–I5) | yes (I5) | yes (I4) |
| Media compare (M1, M2) | no: too small a window for it | no |
| Churn guard, cleanup (G1, G2) | no | no |
| Project cards (T2) | no | later, read-only |
| Waking a machine (W1) | the sidebar's machine list | yes: the main reason for it |

---

## Phase H — Housekeeping (with you, not on autopilot)

These touch other repos or publish something, so each is confirmed as it's done.

### Step H1 — Repos made safe
- **Build:**
  - **Demiurge:** check no session is mid-change in the main checkout. Commit the 323
    untracked `.uid` files (`.gitignore` says they belong in git), leaving the five other
    untracked files for you. Then push `main`, 106 commits ahead of the local
    `origin/main` on 2026-12-20. Fetch first.
  - **claude-home:** `git init` with local history only, no remote. Ignore `listings.db`,
    logs, `__pycache__`, `.mcp.json`, `settings.local.json` and the nested `whatsapp-mcp`
    clone. Sub-projects such as `apartment-hunt` stay folders in it. Read what's left for
    personal data before the first commit.
- **Done when:** both repos have a clean status, and Demiurge's `origin/main` equals `main`.

### Step H2 — Global rules for both profiles
- **Build:** a short `CLAUDE.md` in `~/.claude` and `~/.claude-tinywizard`:
  - Scripts with quotes or backslashes are written to a file and run, never put in a
    heredoc (108 failed commands). Python runs with `PYTHONUTF8=1`.
  - Visual work: offer up to three variants at once, shown side by side, with the values
    you'd tune named. Clips are trimmed to the action.
  - A finished plan step ends with the plan ticked and the next step named, so a fresh
    session can start from the file.
- **Done when:** a new session in each profile shows the file as loaded.

### Step H3 — Plans that are cheap to read
- **Build:**
  - Move finished tracks of `assistant-plan.md` (580 KB) and `workbench-improvement-plan.md`
    (211 KB) to `documentation/archive/`, leaving goals, settled decisions, open steps and
    an index with links. No text is rewritten.
  - The same for Demiurge's `Phase_8_Godot_Shell.md` (728 KB), in a Demiurge session. Its
    section numbers are addresses: keep them.
  - `README.md` still says "Phase 0 — spike": bring it up to date.
- **Done when:** every moved section is reachable from its old file, and links resolve.

---

## Phase N — The next step in one click

### Step N1 — Accept, compact, next
- **Goal:** One action for "good, compact, carry on".
- **Depends on:** Q1.
- **Build:**
  - A split button beside send, shown when the session is at rest:

    ```
    [ type a note for the next step (optional)…               ]
                              effort ▾   [ send ]  [ next ▸ | ▾ ]
                                                     ├ compact, then next   (default)
                                                     ├ fresh context, then next   (N2)
                                                     └ next, keep the context
    ```
  - The prompt is your usual phrase ("proceed to the next step", editable) plus the note.
    `/compact` gets a focus line naming the plan and the finished step, when known.
  - **Order matters.** Between `/compact` being typed and `PreCompact` arriving, the session
    still looks at rest, so `promptDelivery`'s queue watch could send the prompt early. The
    sequence waits for the compaction to start and then end, the way autopilot's
    `compactSession` does. Share that code; don't write a second one.
  - While it runs, the composer says "compacting, then: …" with cancel. A failed or
    interrupted compaction puts the prompt back in the field.
  - Not offered on a session that autopilot or a run is driving.
  - A command in the palette and a key (a free chord, chosen in the step).
  - **Office and phone:** the same action through the remote protocol, so another machine's
    sessions have it too.
- **Key files:** `src/panels/PromptComposer.tsx`, `src/panels/promptDelivery.ts`,
  `src/state/remoteActions.ts`, `src/remote/protocol.ts`, `src/office/panel.ts`,
  `src/pwa/console.ts`.
- **Done when:** one click on a resting session compacts it and starts the next step with
  the note in the prompt. Tests cover: the early-send race, cancel, a failed compaction, and
  a question that opens meanwhile (nothing is typed into it).

### Step N2 — Fresh context per step
- **Goal:** A new context for each plan step, without leaving the tab, and a fair comparison
  with compacting.
- **Depends on:** N1, Q1.
- **Build:**
  - "Fresh context, then next" sends `/clear`, waits for the session to rotate
    (`SessionEnd` with reason `clear`; no `SessionStart` follows) and for the prompt box,
    then sends a prompt that stands alone: the plan's path, the next step's id, your note,
    and "check git status first".
  - The plan and step come from what the session read (`autopilotSources.ts`). With no plan
    found, the note is required and the button says why.
  - Refused, with the reason, while background work is still running.
  - **Autopilot** gets the same choice per run: compact as reviewed (today), always fresh,
    or keep. Fresh applies only after a step reviewed as finished, never to a fix-up.
  - **The comparison:** for each step, the kind of start, tokens by type, turns and minutes,
    added to the autopilot step log.
- **Key files:** `src/assistant/autopilot.ts`, `src/assistant/autopilotSources.ts`,
  `src/state/status.ts`, `src/panels/promptDelivery.ts`.
- **Done when:** an autopilot run on this plan does two steps fresh and two compacted, and
  the log shows both kinds' numbers. The tab, title and history (Ctrl+Shift+R) survive the
  rotation.

---

## Phase I — The inbox

One place for everything waiting on you, across projects and machines.

```
┌ inbox ───────────── 2 need you · 5 done ─ [summaries ✓] ┐
│ ● Plan the arena modes        demiurge · waiting 12 min  │
│   Which store keeps the ratings?                         │
│   [ per account ] [ per character ]   type your own…     │
├──────────────────────────────────────────────────────────┤
│ ○ Mob visuals                 demiurge · done 34 min ago │
│   The cave bodies have three head shapes now. Tests      │
│   pass. It wants you to pick one before the next kit.    │
│   ▣ ▣ ▣        4 files changed      ▸ its full reply     │
│   reply…                    [ open ] [ later ] [ next ▸ ]│
└──────────────────────────────────────────────────────────┘
```

### Step I1 — What's waiting
- **Goal:** A tested list of items that survives a restart.
- **Build:**
  - `src/state/inbox.ts`, pure at its core. Items: **needs you** (question, permission,
    plan), **done**, and **stopped on an error**. Each has its session, machine, since when,
    the last reply, media shown this turn and whether files changed.
  - **Order:** needs you first, then done; longest wait first in each.
  - **An item leaves** when you answer or prompt that session from anywhere, or dismiss it.
    A new turn replaces the session's item. "Later" puts it at the end until its next turn
    or for an hour.
  - **Left out:** shells, Duck's workers and sessions autopilot is driving, until one is
    paused for you. An autonomous run is one row ("3 decisions") that opens its control
    room; its decisions aren't copied (Q3).
  - **Other machines:** from the fleet snapshot, the same rules. Dismissals sync, so an item
    handled on the laptop is gone here.
- **Key files:** `src/state/status.ts`, `src/state/pendingChoice.ts`,
  `src/state/fleetView.ts`, `src/state/latestActivity.ts`.
- **Done when:** tests cover every way in and out, a restart, and two machines.

### Step I2 — The panel
- **Goal:** Clear everything waiting without visiting each session.
- **Depends on:** I1, N1.
- **Build:**
  - **A column on the right of the window**, outside the dock. It doesn't change when you
    switch projects.
    - Resizable, and it can be folded to a thin strip with the counts.
    - Its width and fold persist, like Duck's drawer's (which opens on the left).
    - The dock gets the rest of the width: the column never covers it.
    - Opened and folded by a key and the palette. Below a narrow window width it folds by
      itself.
  - **Cards** look like `DecisionPanel`'s. Needs-you answers reuse `ChoiceCard`, and go
    through `remoteActions`. A prompt that can only be answered in the terminal says so and
    opens it.
  - Done cards: media in the transcript's viewer, the diff, the full reply folded, a reply
    field, and **next ▸** from N1.
  - **Keys:** ↑/↓ move, Enter opens the session, R replies, N is next, L is later, X
    dismisses. Permission answers need a click or their number, never Enter.
  - After an answer, the next item is selected.
- **Key files:** new `src/panels/Inbox.tsx`, `src/panels/ChoiceCard.tsx`,
  `src/panels/Autonomous/RunMedia.tsx`, `src/state/layout.ts`, `src/keyboard/`.
- **Done when:** a question, a permission and three finished turns in two projects are all
  dealt with from the panel by keyboard.

### Step S1 — The subscription route for every API call
- **Goal:** Anything Workbench sends to the API can run on the subscription instead, so
  autonomous runs keep the API budget.
- **Build:**
  - **The list first.** Every purpose that reaches the API through Duck's proxy: Duck's
    threads, the orchestrator, autopilot and shepherd reviews, summaries, the Haiku
    primitives, and any other. Write down for each what it needs (structured output, tools,
    speed), and whether a subscription route already exists (M3's brain, AM3.2's switch).
  - **One setting per purpose:** API, subscription or auto. Auto is the API until Duck's
    monthly cap, then the subscription. The existing switches keep their own rules
    (AM3.2's daily cap for runs) and appear in the same list.
  - **One-shot calls on the subscription** (summaries, reviews, primitives): a warm headless
    Claude Code process per model, with a fresh conversation for each call. That keeps
    context from one call out of the next, without a start-up per call. Structured output
    goes through the same zod schemas, with one retry on a reply that doesn't parse.
  - **Limits:** on the subscription a purpose waits at the pause line of the 5-hour or
    weekly window (`limits.ts`), and then falls back to the API if its setting allows. No
    daily cap for summaries.
  - What stays on the API only, if anything (a call too slow to start, say), is named with
    the reason.
  - The settings and each purpose's spend this month are in Duck's usage view.
- **Key files:** `src/assistant/client.ts` (`oneShot`), `src/assistant/brain/`,
  `src/assistant/routing.ts`, `src-tauri/src/assistant/budget.rs`,
  `src/autonomous/limits.ts`, `src/assistant/autopilot.ts`.
- **Done when:** with a fake ledger and fake processes, each purpose follows its setting.
  Auto switches at the monthly cap, and a subscription call waits at the window's line.
  Live: one autopilot review and one summary run on the subscription, with the output
  schema met.

### Step I3 — Plain-language summaries
- **Goal:** Know what happened without reading the whole reply.
- **Depends on:** I2, S1.
- **Build:**
  - Extend `assistant/summarize.ts`, don't add a second mechanism. A new shape for the
    inbox: what happened (one to three short sentences, no file names or jargon unless you
    need them to decide), what it wants from you, and anything that failed or was skipped.
  - **Sonnet** by default here, Haiku selectable. One call per finished turn rather than one
    long-lived conversation: that would carry every project's history into each summary.
  - The route is S1's: on its own setting, with no daily cap, within the total limits.
  - For a question or plan: what is being decided and what each option means, under the
    original text, never instead of it. Permissions aren't summarized: you see the exact
    command.
  - The toggle is in the panel's header, with a per-project off switch. Short replies
    (under about 600 characters) are shown as they are, with no call.
  - A summary is marked as one, and the full reply is one click away. No summary (off, over
    budget, failed): the reply's last paragraph.
  - It shows in Duck's usage as its own purpose.
- **Key files:** `src/assistant/summarize.ts`, `src/assistant/port.ts`,
  `src/panels/Inbox.tsx`.
- **Done when:** ten real turns, one with a failed test and one with a skipped step, are
  summarized without hiding either. The cost per summary is written down here.

### Step I4 — The inbox on the phone
- **Depends on:** I2 (I3 for summaries).
- **Build:** the same list as the dashboard's first view: answer, reply, next, later. A push
  opens its item. Both apps read the same list, so handling it in one clears the other.
- **Key files:** `src/pwa/dashboard.ts`, `src/pwa/choice.ts`, `src/remote/protocol.ts`.
- **Done when:** a question answered on the phone leaves the desktop's panel, and the other
  way round.

### Step I5 — The inbox in the office
- **Depends on:** I2, Q5.
- **Build:** the same list in a window of its own, opened from the sidebar; picking an item
  selects its worker. The office's answer cards and chat are reused.
- **Key files:** `src/office/panel.ts`, `src/office/askCard.ts`, `src/office/sidebar.ts`.
- **Done when:** the I2 check passes in the office, in the headless Chrome driver.

---

## Phase M — Judging visuals faster

### Step M1 — Compare
- **Goal:** Choose between variants without flipping back and forth.
- **Build:**
  - In the viewer, "compare" puts two to four items side by side: the same zoom and pan for
    pictures, one play/pause, seek and speed for clips. Loop is on by default.
  - A/B: hold a key to swap two pictures in place.
  - `show_media` gains an optional `group` and a short `variant` name per file, so an agent
    can send A/B/C ready to compare. Without it, you tick the thumbnails.
  - "Pick B" puts "I pick B (name)" in the composer, not sent.
- **Key files:** `src/transcript/media.ts`, `src/panels/MediaTray.tsx`,
  `src-tauri/src/media/`, `src/ipc/media.ts`.
- **Done when:** three clips of different lengths play in step and loop, and a pick lands in
  the composer.

### Step M2 — Notes on a frame
- **Goal:** Point at what's wrong instead of describing where it is.
- **Depends on:** M1.
- **Build:**
  - Pause and click to pin a note, or draw (the sketch pad's tools). Several notes make one
    prompt.
  - What the agent gets: the file's path, the time in seconds, the position, your words and
    the marked frame as a picture.
  - Trim marks on a clip: "only this part matters".
- **Key files:** `src/transcript/media.ts`, `src/drawing/`, `src/state/composer.ts`.
- **Done when:** two notes on one clip and one on a picture arrive as a single prompt with
  the frames attached, and the agent names the right moments.

---

## Phase G — Git without the noise

### Step G1 — Churn guard
- **Goal:** Editor noise never blocks a branch switch or ends up in a stash.
- **Depends on:** Q6.
- **Build:**
  - Path patterns per project, kept with the project's notes. For TinyWizard, proposed from
    the 19 stashes: `*SDF*.asset`, `AvenirNext-*.asset`, `UI_RewardFX_*.mat`,
    `*_atlas_*.asset`.
  - The Git panel's working tree gets a **noise** group, folded, with "restore all".
  - Offered when a turn ends with only noise left, and before a checkout, merge or pull that
    it would block.
  - **It never restores by itself.** You also make real font changes: the list shows each
    file's size of change, and anything staged, or edited by a tool call in an open session,
    isn't counted as noise.
  - Restored files are first saved as a patch in the app's data folder for 14 days. Git LFS
    files are saved as copies.
  - Old stashes: one that holds only noise is marked, and can be dropped after a look.
- **Key files:** `src/panels/Git/StatusTab.tsx`, `src-tauri/src/git/mod.rs`,
  `src-tauri/src/git/watch.rs`.
- **Done when:** in a scratch repo, noise is restored and brought back from the saved copy,
  a real font edit stays, and a checkout blocked only by noise goes through after one click.

### Step G2 — Repo cleanup
- **Goal:** Old branches and worktrees go in one look.
- **Build:**
  - "Clean up…" in the Git panel lists, with the reason for each: branches merged into the
    default branch, branches whose upstream is gone, worktrees with nothing unlanded, and
    worktrees in temp folders. Also, for information, unpushed commits and stashes by age.
  - Merged ones are ticked. "Upstream gone" isn't: TinyWizard squash-merges or rebases some
    PRs, so git can't say they landed. It shows the commits that would be lost.
  - In use is never offered: an open session, a run's slot, uncommitted files.
  - A removed branch's name and commit are kept in a list for 30 days, with "bring back".
  - A worktree's `node_modules` junction is removed before the worktree, or the main
    checkout's is emptied.
  - Across projects: one line per repo with something to clean or push.
- **Key files:** `src-tauri/src/git/mod.rs` (`clear_slot`'s checks), new
  `src/panels/Git/CleanupDialog.tsx`.
- **Done when:** Neon's merged agent branches go in one action, one is brought back, and a
  worktree with a junction leaves the main `node_modules` whole.

---

## Phase W — Waking a machine from the phone

### Step W1 — Wake from the phone
- **Goal:** Turn a fleet machine on from the phone in a tap or two, wherever you are.
- **Depends on:** nothing to build it; the server joining the fleet (fleet plan F7, F8) for
  it to work at all hours.
- **What exists (fleet plan F4.1):**
  - Each machine records its wired LAN interface, so it can be woken while off.
  - `Fleet::wake` sends the packet from this machine when it's on the sleeper's network,
    else asks one that is, and waits up to 90 s for the machine to come back.
  - Today it's reached only through Duck's `wake_machine` tool and the desktop's fleet
    menu. The phone has no button.
- **Build:**
  - **Remote endpoint:** `POST /api/fleet/wake`, paired devices only. Whatever machine the
    phone reached relays to one on the sleeper's LAN, which sends the packet. It answers at
    once, then the phone follows the machine's state.
  - **Phone:** off machines in the machine list show **wake** (if "can be woken" is on),
    then "waking…", then "on" when its link is up, or "didn't come up" after the wait, with
    try again.
  - **One tap:** a home-screen shortcut per wakeable machine in the web app's manifest
    ("Wake desktop"), and a quick-settings tile in the Android app. A push says when the
    machine is up.
  - Duck's "wake the desktop" (typed or spoken) uses the same endpoint.
  - **Office:** the sidebar's machine list gets the same button.
  - Wake only. Shutting down or sleeping a machine from the phone is out of scope.
- **Key files:** `src-tauri/src/remote/server.rs`, `src-tauri/src/remote/relay.rs`,
  `src-tauri/src/fleet/mod.rs`, `src/pwa/machine.ts`, `src/pwa/fleetList.ts`,
  `src-tauri/src/remote/pwa/manifest.webmanifest`, `duck-android/`, `src/office/sidebar.ts`.
- **Done when:** tests cover an unpaired device refused, the relay picked, and timing out.
  Live, from the phone off the home network with the laptop or server on: the desktop wakes
  from sleep. F4.1's soft-off (S5) check is done here too: the BIOS's Wake on LAN on,
  ErP/deep sleep off, wired Ethernet, possibly Windows' Fast Startup off.

---

## Phase T — The TinyWizard desk

One card for a branch's release state, with the Static Data Manager's and the Admin Tool's
actions, usable by you and by Claude.

```
┌ TinyWizard · task/TWTW-5202-SeasonPass ──────── ⟳ 2 min ago ┐
│ game version   10.76        backend      up, dev            │
│ static data    000901 ✓ remote    match server  shared dev  │
│ manifest       10.76 → 000901     repo = remote ✓           │
│ dev            14 behind · touches Server/ → needs a build  │
│ Unity          6000.3.26f1, open                            │
│ [download data] [new data version] [map version…] [upload…] │
└─────────────────────────────────────────────────────────────┘
```

**What the code says (2026-12-20):**
- **Static Data Manager** is a thin window over `AwsStaticDataSource`, which can be driven
  from outside through the Editor's Pipeline. Its upload refuses a data version that already
  exists. It then asks in a modal dialog, which blocks the Pipeline, and no check that the
  manifest is unchanged on the remote was seen in that path.
- **Admin Tool** (about 54,500 lines, nearly all by Tristan Chambers) signs in to AWS, GitHub
  and Jenkins. It has per-role permissions, upload checks, undo, conflict handling, and a
  manifest write that can be conditional on the version it read.
- The static data and region manifests are public to read, so the card's reads need no
  sign-in.
- The `unity` CLI isn't installed. The Pipeline's HTTP API works without it.

**Rules:**
1. Writes go through the project's own classes. No second uploader with its own keys: that
   would skip the Admin Tool's permissions.
2. **Every write is shown first** as a before/after, and needs your click in Workbench, also
   when Claude asks for it. Claude can prepare one; it can't confirm it.
3. **Development only.** Staging and live are read-only here (Q7).
4. A manifest write fails if the remote changed since it was read.
5. Uploaded data versions are never edited, and `StaticData_*.json` is never committed.
6. Secrets are never printed, logged or passed as arguments.
7. Nothing is added to the team repo without you deciding so.

### Step T1 — Spike: what can be driven
- **Depends on:** Q7. In a session on the TinyWizard profile, with Unity open.
- **Build:** answer these in writing, with dry runs only and no upload:
  - Are the Admin Tool's classes compiled in your Editor (the `ADMIN_TOOL` define), and does
    its saved sign-in work from there?
  - Can its conditional manifest write and upload checks be called without its window?
  - Which facts can be read with no Editor: versions, manifests, backend state, Jenkins?
  - What would Tristan need to add for a small supported command surface? Draft the message
    to him; you send it.
- **Done when:** each action below is marked: works now, needs Tristan, or not possible.
- **Findings (2026-12-20, from the code and read-only requests; Unity was closed):**
  - **ADMIN_TOOL is compiled in your Editor:** the define is on every platform group in
    `ProjectSettings.asset:897-919`. Admin Tool code has no asmdef, so it is in Assembly-CSharp;
    only non-admin builds strip it (`AdminToolBuildProcessor.cs:49-53`). Its saved sign-in is
    DPAPI-encrypted JSON under `%USERPROFILE%\AppData\LocalLow\TinyWizard\<product>\` (AWS SSO,
    GitHub, Jenkins token). The Editor's copies, under "Overclash", were renewed on 17 Dec.
    They are readable only by your Windows user, which the Editor runs as. Silent restore exists
    (`AccountBase.TryAutoSignIn`, `allowInteractive:false`) but has no static entry point, and
    two instances (the window and a script) could race on a token refresh.
  - **Without the window:** the stores and providers have no UI code. The conditional manifest
    write is S3 If-Match, with a 412 turned into `RemoteRevisionConflictException`
    (`StaticDataProvider.PutManifestAsync`, `RegionDataProvider.PublishManifestAsync`). Data
    files are created with If-None-Match. `VersionUploadValidation` is public and static. The
    rest is in UI classes and can't be called without the window: the read-merge-put-retry loop,
    undo, the Jenkins start, and the image-tag orchestration (`VersionUploadBehaviour`,
    `BuildParametersOverlay`). Gap: `PutVersionSettingsAsync` writes with no If-Match. The
    `builds.start` permission is marked "not yet wired in UI".
  - **Static Data Manager:** not usable for writes under the rules. It uses static AWS keys
    from `TitleData/Editor/awsconfig.json`, which skips the Admin Tool's permissions; that file
    is **tracked in git**, as is `ExternalTools/StaticDataTool/awsconfig.json`. It also
    confirms in a modal dialog, has no remote-unchanged check, and uploads the manifest *before*
    the data files. Its refusal of a taken name checks names only.
  - **"Development" is Sandbox.** The game client's Sandbox and Staging configs read the
    **same** static data root and the same regions file (`EnvironmentConfig-*.asset:16-18`).
    So a Sandbox manifest write is also seen by Staging builds (Q10).
  - **Readable with no Editor and no sign-in** (checked): the data manifest
    (`https://d1t3wiqmms2fwo.cloudfront.net/Manifest.json`; live
    `https://data.cdn.live.twbr.tinywizard.dev/Manifest.json`), the regions file (backend
    gateway and matchmaking per full version, with enabled/maintenance/outOfDate), and whether a
    data version is uploaded (HEAD `StaticData_<v>.json`: 200 exists, 403 missing). The game
    version (`bundleVersion`) and the repo manifest (`TitleData/Resources/Manifest.json`) come
    from the repo. `tools/devharness/twdev/regions.py` already reads the regions and can be
    reused. Jenkins refuses anonymous reads (403), so build status needs the Admin Tool's
    sign-in. The image tags are in a GitHub repo and need GitHub sign-in.
  - **Pipeline:** `com.unity.pipeline` 1.0 is installed. While Unity is open it serves loopback
    HTTP on 7800-7849, and `unity command script eval` runs any C#. Its token file must not be
    read or printed. The `unity` CLI isn't on this machine, and calling it was not tried
    (Unity closed).

  | Action | Verdict |
  |---|---|
  | Card reads: versions, manifest repo vs remote, data uploaded, regions, dev behind | **Works now**, no Editor |
  | Build status | **Needs Tristan** (or the Pipeline plus his session wiring); Jenkins needs sign-in |
  | Download a data version | **Works now**, public GET |
  | Make the next data version locally | **Works now**, local files (T4's script) |
  | Map a game version (Sandbox manifest) | **Needs Tristan**: the conditional write exists, the session entry point doesn't. Until then the card prepares it and opens the Admin Tool's Versions tab |
  | Upload a data version to Sandbox | **Needs Tristan**: the Admin Tool only copies Sandbox to Staging/Live, and the only uploader is the Static Data Manager's static keys. Until then T4's fallback applies: prepare it and open the Static Data Manager for your click |
  | Backend and match server state | Regions **work now**; version settings and image tags **need Tristan** |
  | Start a Sandbox backend build | **Needs Tristan** (`builds.start` not wired, no Sandbox guard) |
  | Set a Sandbox version's image tags | **Needs Tristan** |
  | Any write to Staging or Live | **Not possible** here, by rule 3 |

  - **Live checks owed, with Unity open:** install the `unity` CLI, check that a Pipeline
    `script eval` can see the Admin Tool's types, and that a silent restore of the saved
    sign-in succeeds there. Both are reads; no upload.
  - **Draft message to Tristan** (you send it):

    > Hi Tristan, I'd like to drive a few Admin Tool actions from a script in the Editor (through
    > Unity Pipeline), so I can check a branch's release state without opening the window. I
    > want to reuse your sign-in and permission checks rather than add a second uploader. Would
    > you be up for a small static surface, Sandbox only, something like:
    > 1. `AdminToolSession.TryRestoreSilentlyAsync()`: the saved sign-in plus roles, no prompt,
    >    and one session shared with the window so token refreshes don't race.
    > 2. `GetVersionState(version)`: manifest entry, region entry, version settings and image
    >    tags.
    > 3. `GetBuildStatus(queueOrBuild)` and `StartBackendBuild(branch, version)`, gated on
    >    `builds.start` and refused off Sandbox.
    > 4. `SetImageTags(version, backend, match)`, with your expected-SHA check.
    > 5. `PutManifest(manifest, etag)`, which returns the conflict instead of merging. Could
    >    `PutVersionSettingsAsync` get an If-Match too?
    > 6. `UploadStaticData(version, file)`: If-None-Match into Sandbox, so the Static Data
    >    Manager's committed keys aren't needed.
    >
    > Every write would still be confirmed by me in a before/after view. Happy to write the
    > first draft as a PR for you to review if that's easier.

### Step T2 — Project cards in Workbench
- **Goal:** A generic card any project can define. No TinyWizard code in Workbench.
- **Build:**
  - The plugin file gains `cards`: a `status` command that prints JSON (rows with a label, a
    value and a state) and the actions to offer, with a refresh interval.
  - An action may have `preview`: its output, a before/after list, is shown with confirm and
    cancel. Confirm runs the action with the preview's one-time id, so what runs is what was
    shown. If the state changed meanwhile, it's refused and previewed again.
  - A `plugin_card` MCP tool for sessions: read the card, or ask for an action. Asking opens
    the same preview for you and waits for the answer.
  - Status output is data: no HTML, capped in size, and a slow or broken command shows as
    such. K1's rules on arguments stay.
- **Key files:** `src-tauri/src/plugins/`, `src/panels/ProjectToolbar.tsx`, new
  `src/panels/CardPanel.tsx`, the MCP server behind `show_media`.
- **Done when:** a test project's card refreshes, an action runs only after confirm, a stale
  preview is refused, and a session's request waits for your click.
- **As built (2026-12-20)** — the format T3 and T4 write to:
  - A plugin gets `"card": { "status": [argv], "refresh": 60, "timeout": 30 }`
    (`refresh` 0 = only when asked, else at least 5 s; `timeout` 1–600 s). A card plugin
    has no fields and may have no actions; its actions are the card's buttons. The status
    argv takes `{root}`, `{data}` and `{branch}` only.
  - The status prints `{ "rows": [{ "label", "value", "state": ok|warn|bad|unknown|info,
    "hint"? }], "offer"?: [action ids], "note"? }`. Up to 60 rows and 64 KB; text is cut
    and stripped of control characters. A timeout, a failed exit (with the end of stderr)
    or output not in the format is shown as the card's error.
  - Any action (a toolbar one too) may have `"preview": [argv]`, same argument rules, not
    with `long`. The preview gets `WB_PREVIEW_ID` and prints `{ "changes": [{ "label",
    "before", "after" }], "note"?, "refuse"?, "state"? }`; `refuse` turns confirm off.
    Confirm (the webview only) runs the preview again with the same id and values. If the
    output differs or plugins.json changed, it's refused and a fresh preview is shown. The
    run then gets the previewed values, `WB_PREVIEW_ID` and `WB_PREVIEW_STATE` (the
    preview's `state`, e.g. an ETag for rule 4's conditional write). A spawn of a previewed
    action without a confirmed, unspent id is refused. Previews expire after 15 minutes.
  - `plugin_card` (on the `show_media` MCP server, allowed at launch; sessions in a project
    with a card are told about it): read (cached status unless older than the refresh, or
    `fresh`), or `ask` for an action that has a preview. The ask shows the preview in
    Workbench, marked with the session's name, and waits up to 10 minutes. It answers
    started, failed, cancelled or withdrawn. A refused or empty preview answers at once.
  - Code: `src-tauri/src/plugins/card.rs`, `src/panels/CardPanel.tsx`, `src/state/cards.ts`,
    and the flow in `src/panels/pluginRun.ts`. A demo card with every part of the protocol:
    `tools/cards/demo_card.py` (its docstring has the plugins.json to paste).

### Step T3 — The card, read-only
- **Depends on:** T1, T2.
- **Build:** a Python script in the project's synced `scripts/` folder, standard library
  only: branch and game version, the manifest in the repo against the remote, whether the
  data is uploaded, the backend's regions, commits behind dev and whether they touch
  `Server/` or shared models (with the files, as a hint to check), and Unity's version and
  state. Unknown shows as unknown, never as fine.
- **Done when:** it matches what you see by hand on three branches, with Unity open and
  closed.
- **As built (2026-12-20):** `tw_card.py` in the TinyWizard project's notes `scripts/`
  (`%APPDATA%\com.workbench.app\notes\ef3fe9ee-…\scripts\`); the plugins.json entry is in its
  docstring. `status --root <repo>` prints the card (`--text` for a person). It takes 1–2 s.
  Its rows:
  - **Branch**, and the **game version** (`bundleVersion`; data is looked up under major.minor).
  - **Environment**, from `EnvironmentConfig-Current.asset`, which also gives every URL, so
    nothing is hard-coded.
  - **Data in repo** (the repo's `Manifest.json`; it also says when a local copy is in
    Resources, and warns on `UseLocalData`).
  - **Data on remote**, against the repo. A different mapping is a warn; a missing one is bad.
    The hint says Sandbox and Staging both read it.
  - **Uploaded <v>** for each version named (HEAD; 403/404 means no).
  - **Regions** for the full version: out of date is bad, disabled or maintenance is a warn.
  - **Dev**: behind and ahead of `origin/dev`, with the fetch age. A fetch over 24 h old adds a
    note, and "0 behind" then shows as unknown.
  - **Dev's server changes**: files under `Server/`, `Gateway/`, `Region/Models/` and the backend
    Dockerfiles, without docs and tests, listed as a hint.
  - **Unity**: the project's version, whether it's installed in Hub's folders, and open or
    closed, from `Library/EditorInstance.json` plus a live-process check. A Unity running with
    no instance file shows as unknown. A wrong running version is bad.
  - The script never opens Unity's lockfile, which could block the Editor starting.
  - The one action is **fetch dev** (`git fetch origin dev`). Nothing writes to the project.

### Step T4 — Static data actions
- **Depends on:** T3, and T1's answers.
- **Build:** download a version; make the next free version from dev's latest with this
  branch's changes replayed (from the method in the `ftue-data-000893-rebase` note, as a
  durable script with tests); map a game version; upload. Upload and remote mapping follow
  the rules above. If T1 finds no safe way to upload, the card prepares everything and opens
  the Static Data Manager for the last click.
- **Done when:** a throwaway version goes through the whole path on development, a name that
  is taken is refused, and a manifest changed in between is refused.
- **As built (2026-12-20):** `tw_data.py` beside `tw_card.py` (standard library; its docstring
  has the three plugins.json actions, each with a preview). The card has no fields, so every
  action works out its target from the state:
  - **Dev's latest** is the remote's mapping for dev's game version (what dev builds load), or
    dev's repo mapping if the remote has none. The branch's data is the repo's mapping for its
    own game version. Their shared base is found by walking both `baseVersion` chains together
    (byte-range reads, cached under `%LOCALAPPDATA%\tw-static-data`, outside the synced notes).
  - **download:** the remote's data for this game version into Resources (untracked).
  - **rebase:** a three-way merge of base → branch onto dev's latest. Lists of objects are
    matched by `basic.codeName`, `Basic.CodeName`, `codeName`, `name`, `id` or `key.type+value`;
    number text and the file's CRLF layout are kept. Where both changed a value, the branch's
    is kept and the preview lists it as a conflict. The name is the next number past every
    known one, skipping any the remote has (HEAD). It refuses when the branch's changes are
    already in dev's data, and points to map instead.
  - **map:** the repo's Manifest.json becomes the remote's plus this entry, keeping entries only
    the repo has. So the Static Data Manager's "Override remote" changes only the rows the
    preview marks Remote, with "Staging builds see it too". The preview's state is the remote's
    ETag; the run refuses if it changed.
  - **Upload** stays your click in Unity (T1: no allowed uploader). The card's "Upload <v>" row
    names the window's buttons, and turns bad if the remote manifest changed after map.
  - Live checkouts are refused. A run without a confirmed preview (`WB_PREVIEW_STATE`) is
    refused. State between actions (made version, ETag at map) is per machine, in the same
    folder.

### Step T5 — Admin Tool actions
- **Depends on:** T4, and Tristan's agreement if T1 says it's needed.
- **Build:** the version's backend and match server state, build status and links first. Then
  starting a backend build and setting a version's image tags, each under your own sign-in
  and role.
- **Done when:** a development backend build is started from the card and followed to its
  end.

### Step T6 — The skills
- **Depends on:** T3 (T4 for the data skill). Can start with localization, which needs neither.
- **Build:** in the TinyWizard profile's `skills/`, not in the team repo. Each is made from
  the existing notes, with the scripts kept beside it. Until now they were written to
  scratchpads and lost.
  - **localization-import:** compare the sheet with the live one, show conflicts, write, pull
    into the tables, check every language, list what's new for QA.
  - **merge-dev:** close Unity, the local package files recipe, merge, resolve, compile
    check, "does this need a backend build".
  - **static-data:** the card's actions, and how versions are chosen.
  - **branch-switch:** noise (G1), Unity closed, switch, the right Unity version reopened.
  - The notes they replace are cut down to a link.
  - A worktree for work without Unity (PR reviews, localization checks, backend). The
    existing `twr-locguards` can be that one.
- **Done when:** the next real localization sheet and the next real dev merge are done with
  the skills, and what had to be corrected is written back into them.
- **As built (2026-12-20):** four skills in `~/.claude-tinywizard/skills/`, each a `SKILL.md` with a
  standard-library script and its tests in `scripts/`. Every script is a dry run until `--apply`.
  - **localization-import:** `~/.claude-tinywizard/skills/localization-import/`, with `SKILL.md` and
    `scripts/`. It was made from the translation-sheet note, the six dated import notes, and the
    guard, entry-merge and QA notes. That day's scratchpad scripts, found in old session folders,
    became the one `loc.py` (standard library). Its steps:
    - **read:** an .xlsx, or a Numbers file named .xlsx (through numbers-parser in a private venv).
    - **dump:** the live sheet, read only.
    - **diff:** compares by column header, not position. It writes only translation cells, and lists
      English differences, blanked cells, extra keys and test-language cells as decisions, never
      writes.
    - **write:** refuses a tab whose target cells changed since the dump.
    - **testcells**, **english**, **preview** (the project's own `TranslationSheetPlan.Sync`, in
      full), **pull** and **sync**.
    - **check:** check-tables' new problems since the import's first check, plus the coverage of
      every language.

    Editor steps go through the Pipeline's HTTP API, and the token is never printed. The C# eval
    templates sit beside `loc.py`. The skill holds the Pull-or-Sync rule and every trap the notes
    recorded. `translation-sheet-sync.md` is cut down to a link, kept because 20 notes link to it.
  - **branch-switch:** `switch.py` with `twlocal.py`, which merge-dev shares. Unity's open or closed state
    comes from the card's own `tw_card.py`, so the card and the skills agree. Its steps:
    - **status** and **plan BRANCH:** blockers, the noise the target changes (with sizes), the Unity
      version after, packages added or dropped (Resolve, the Invalid Signature dialog), and a local
      branch behind its upstream.
    - **switch:** refused while Unity isn't known to be closed. Changes that aren't noise, and staged
      noise, block it. Noise in the way is restored only with `--restore-noise`, saved first in
      Workbench's own `git-noise` format, so the Git panel's "bring back" (G1) lists it.
    - **The local package files** (skip-worktree, Coplay) are saved as JSON changes and put back on
      the new version key by key, with the file's own line endings. The old text patch failed on CRLF
      and on neighbouring lines. If git refuses, they're put back and nothing switched.
    - **reopen:** the branch's own Unity version from Hub's folders, detached, waiting for the Pipeline.
    - **worktree REF:** the no-Unity worktree. `twr-locguards` goes detached on `origin/<branch>`,
      `pr/<n>` or a commit; `--server` adds `/Server/`. Refused when it has changes.
  - **merge-dev:** `merge.py`. Its steps:
    - **start:** Unity closed, the local package files kept, `merge --no-ff --no-commit`, and the
      conflicts listed by kind, each with its step.
    - **tables:** per `m_Id` (the 17 Dec scratchpad `locmerge.py`, made durable), then the
      duplicate-key check.
    - **objects:** scenes and prefabs per fileID. An object both sides changed is shown, and chosen
      with `--take`. Every local reference must resolve.
    - **dlls:** takes the side whose `Server/TWBR` source matches, checking the staged LFS pointers.
    - **local**, **finish** (refused while conflicts, markers or a local-only package line are staged;
      a one-line message), **abort**.
    - **server:** does it need a backend build: built server files, client DLLs, the data map,
      `bundleVersion`.
    - **compile:** offline `dotnet build` with the sources the csproj files don't list yet. It removes
      the `Temp/` it made.
    - **editor-errors:** Editor.log's compile errors, whether the DLL is newer than the last commit,
      and the import-worker lock.
  - **static-data:** `sd.py`, read only, over the card's own `tw_data.py` (nothing copied). Its steps:
    - **status:** the data rows.
    - **preview** of download, rebase or map.
    - **chain:** a version's `baseVersion` chain.
    - **local:** uploaded or not, warning only on a staged `StaticData_*.json` or one this branch added
      (the team repo tracks dozens from dev's history).

    The writes stay the card's actions, confirmed in Workbench (`plugin_card ask`). The skill holds how
    versions are chosen, the rules, the upload clicks and the reading recipes.
  - **The replaced notes are cut down to a link:**
    - for merge-dev: the skip-worktree merge, table entry merge, scene object merge and feature-merge
      version notes;
    - for branch-switch: the close-Unity, version-before-launch, Invalid Signature and import-worker
      notes;
    - for static-data: the never-commit, download-via-eval, live-manifest and LiveDataHistory notes.

    The three that hold the user's own rules keep the rule in one line. The originals are backed up in
    the session scratchpad.

---

## Open questions

Q1–Q8 were answered on 2026-12-20; the answers are settled decisions 7–13.

| # | Question | Proposed answer |
|---|---|---|
| Q9 | Does the home server run Workbench, which the fleet needs (F7's Linux build, F8's windowless instance)? | Yes, so the fleet plan's F7 and F8 come next after this plan. Until then W1 works whenever any machine at home is on. |
| Q10 | The game client's Sandbox and Staging read the same static data manifest and regions file, so a "development only" manifest write also reaches Staging builds. Is that acceptable for the card's writes? | Yes, but the before/after view says "also seen by Staging builds" on every manifest change. |

## Order

```
H1 ─ H2 ─ H3                    with you, first
N1 ─ N2
N1 ─ I1 ─ I2 ─ I3 ─ I4 ─ I5
S1 ─ I3
M1 ─ M2
G1     G2
W1 (live check needs a machine at home on; all hours after F7/F8)
T1 ─ T3 ─ T4 ─ T5               TinyWizard profile, Unity open
T2 ─ T3
T6 (localization first; the rest as T3 and T4 land)
```

- **Autopilot run 1 (Workbench):** N1, N2, I1, I2, S1. N2's own check uses this run.
- **Autopilot run 2 (Workbench):** I3, I4, I5, W1, G2.
- **Autopilot run 3 (Workbench):** G1, M1, M2, T2.
- **With you:** H1–H3, T1, T4, T5. T3 and T6 can run on autopilot in a TinyWizard session
  and will stop when they need Unity or a decision.
- Autopilot stops after five steps unless told otherwise.

## Progress

- [x] Design review: Q1–Q8 answered (2026-12-20)
- [x] H1 Repos made safe (2026-12-20: Demiurge `dc599be64` pushed, `main` = `origin/main`;
  five untracked files left for you. claude-home `4d2db64`, no remote.)
- [x] H2 Global rules for both profiles (2026-12-20; live test owed: a new session in each
  profile shows the file loaded)
- [ ] H3 Plans that are cheap to read (2026-12-20: Workbench's two plans split and the
  README brought up to date; Demiurge's Phase 8 plan still to do, in a Demiurge session)
- [x] N1 Accept, compact, next (2026-12-20: `panels/nextStep.ts` and `NextButton.tsx`;
  autopilot's compaction wait moved to `panels/compaction.ts`, now also failing at once on
  an interrupted compaction. Key Ctrl+Alt+N, since Ctrl+Shift+Enter is the template
  library's send. Cancel drops the prompt back in the field; the compaction itself carries
  on. Remote action `next`, in the office's worker chat and the phone's transcript. Live
  test owed: one click on a resting session compacts it and starts the next step, from
  the desktop, the office and the phone.)
- [x] N2 Fresh context per step (2026-12-20: "fresh context, then next" in next ▸'s menu (Ctrl+Alt+N
  stays on compact). `/clear`, then the wait for the rotation (`SessionEnd` reason
  `clear`) and the prompt box in `panels/clearing.ts`; the prompt after it (`assistant/freshStart.ts`)
  names the plan's full path, the step finished, the next open step from the plan's progress
  list, the note, and git status first. Refused while subagents or background work run, on SSH,
  and without a plan unless the field has a note. Remote `next` takes `mode: "fresh"`; the office
  and phone buttons still send the default. Autopilot policy `fresh` (Duck's `compact` argument):
  `/clear` after a finished step only, other turns compact as reviewed. Each finished step's log
  entry carries `stats`: how it started, turns, minutes, tokens by type from the transcript;
  `autopilot_status` shows them and a per-kind average (`starts`). Live test owed: a run on this
  plan with two steps fresh and two compacted, the numbers read off `autopilot_status`; the tab,
  title and Ctrl+Shift+R history survive the rotation.)
- [x] I1 What's waiting (2026-12-20: `state/inbox.ts`, pure reducer over the hooks, the status
  engine's transitions, the media shown and the pending prompts; items kept in `localStorage`
  (`wb.inbox`). A seeded idle (a reload, a resume after a restart) keeps an item; `/clear`,
  `SessionEnd`, a new turn or a prompt declined in the terminal drops it. "Files changed" means the
  turn used Edit, MultiEdit, Write or NotebookEdit. `localRows` leaves out Duck's and a run's workers
  and sessions on a running autopilot; a run with open decisions is one row (`RemoteRun.waitingSince`
  orders it), which can't be dismissed or put off. Each machine's rows ride its snapshot (`inbox`);
  `state/useInbox.ts` merges the fleet's (`useInbox`), and `dismissItem`/`laterItem` send the remote
  action `inbox` to the session's machine. No UI yet: I2's panel is the live check.)
- [x] I2 The panel (2026-12-20: `panels/Inbox.tsx`, right of the dock in `App.tsx`; width and fold in
  prefs (`inboxPanel`, `state/inboxPanel.ts`), folds by itself under 1100 px, never takes the dock's last
  520 px. Key Alt+Shift+I (palette "Inbox: open it, or fold it"): opens and takes the keyboard, folds when
  it has it; Ctrl+Shift+I is DevTools' and the free Ctrl+Shift letters are taken. A prompt is answered on
  `ChoiceCard` / `RemoteChoiceCard` with `inList` (no focus grab, Esc leaves instead of denying; the remote
  card gained digit keys); with no known prompt the card shows the ask and "answer in terminal". Done
  cards: the reply's start (280 chars) with the rest folded, the media strip and viewer (this machine's or
  the fleet's), "files changed ▸ diff" (this machine only), a reply field (↵ sends `prompt` through
  `remoteActions` or to the session's machine) that is also next ▸'s note. A run's row opens its control
  room (another machine's says where it is). Keys in `panels/inboxView.ts`. Seen in the dev app: the column
  beside the dock, empty. Live test owed: a question, a permission and three finished turns in two projects
  dealt with from the panel by keyboard.)
- [x] S1 The subscription route for every API call (2026-12-20: the list is `assistant/routes.ts` (`PURPOSES`:
  each entry's ledger purposes, needs and route), checked against every purpose sent in `routes.test.ts` and
  `state/officePurposes.test.ts`. Own switches: Duck's threads (and `compact`, M3's `brainPolicy`), a run's orchestrator
  (AM3.2's chip). API only: API workers (they are the API's stand-in for a worker session near the limits) and the key's
  test call. The phone brain uses the phone's own key, not Duck's proxy, so it isn't here. Every other purpose has one
  setting (Duck's `routes`, default `auto`): autopilot reviews, judge and delegate, session summaries, titles and memory,
  speech, the day log, office games. `structured()` goes through the router (`assistant/router.ts`, installed in
  `index.ts`; `apiStructured` is the API call); the office's four modules now call `structured()` too, with
  `unusable()` for a reply that came but can't be used. `auto` follows the ledger's cap (read at most every 30 s) and a
  402 from the proxy at once; on the subscription a call waits a minute at a time past `limits.ts`'s pause line (90%
  5-hour, 85% week); at the cap with the subscription busy, Haiku goes to the API (the proxy still admits it) and the rest
  waits. Subscription calls: `src-tauri/src/assistant/oneshot.rs`, up to 2 warm `claude -p` per model (`--tools ""`,
  no settings, no session kept, `--effort low`), each call one message (instructions, input, the zod schema as JSON
  Schema; images kept as blocks), then `/clear`; idle 10 min stops one. One retry on a reply that doesn't parse or fit.
  `assistant_subscription_usage` gained `purpose` (migration v25; brain turns are `thread` or `autonomous`); the usage
  popover's "where calls run" table shows each entry's setting, API spend and subscription use this month. Live, through
  the real CLI with the pool's arguments: a summary (Haiku, 1.3 s cold) and an autopilot review (Sonnet, 2.4 s) met their
  schemas first time. Seen in the dev app: the table. Live test owed: one autopilot review and one summary in the app with
  their route set to subscription, the subscription column showing them.)
- [x] I3 Plain-language summaries (2026-12-20: `assistant/summarize.ts` gained `createInboxSummarizer`: one call per item, standing
  alone (no chain), reading the turn from its start (`UserPromptSubmit`'s time, kept on the item as `turnStart`) plus the whole
  final reply. Two shapes (`InboxSummary` in `assistant/port.ts`): a turn's `happened` / `wants` / `problems`, and a question's or
  plan's `deciding` / `options` (label, what it means) / `watch`, shown under the original card. Permissions and errors aren't
  summarized; replies and decisions under 600 characters are shown as they are. Purpose `inbox_summary`, its own entry
  "inbox summaries" in S1's list (default auto, no daily cap). `state/inboxSummary.ts` decides what to summarize from this
  machine's rows (Duck's and a run's workers left out), two at a time, stops a call whose item moved on, and marks a failure
  `none` (not asked again); the summary is kept on the item, so it rides the snapshot to the fleet and the phone. Items now keep
  their reply's first 5000 and last 3000 characters, so the last paragraph survives. Header select: Sonnet (default), Haiku or
  off; each card with a long reply has "off for <project>" (and "turn on" back); kept in prefs `inboxPanel`. Another machine's
  summaries are made by that machine by its own setting; here the setting only hides them. Cards: a summary is marked
  "summary · Sonnet", the full reply one click away; no summary (off, failed, not yet): the last paragraph, marked. Live through
  the real CLI with the subscription pool's arguments, eleven real turns from this repo's transcripts: every owed check, failed
  build, uncommitted change and the one failing test (`plugins::draft` in S1's report) was listed in `problems`. **Cost per
  summary:** Sonnet $0.009–0.047, about $0.02 on average (1.9k–11k tokens in, 150–330 out, 2–3 s from a cold process); Haiku about
  $0.001. Seen in the dev app: the header select, and the "inbox summaries" row in Duck's usage table. Live test owed: ten turns
  finishing in the app, one with a failed test and one with a skipped step, summarized on their cards; a question's summary
  under its card.)
- [x] I4 The inbox on the phone (`pwa/inbox.ts` draws the shown machine's `RemoteSnapshot.inbox` first on the dashboard, above
  the session cards, in the desktop's order; `pwa/inboxList.ts` is its pure part. The words and the order are shared with the
  desktop's panel through the new framework-free `state/inboxWords.ts` (`orderRows`, `inboxCounts`, `sinceWords`,
  `lastParagraph`, `SHORT_CHARS`, `PARAGRAPH_CHARS`), so both say and sort the same. Needs you: the compact choice card
  (`pwa/choice.ts`, unused on the dashboard until now) answers by `choose`; a prompt the desktop can't describe shows its line and
  "terminal"; a question's or plan's summary sits under it, a permission's never. Done or stopped: the summary (marked "summary ·
  Sonnet") or the reply's last paragraph (marked, "summarizing…" while pending), "▸ its full reply", media count and "files
  changed", a reply field with send (`prompt`), and open, later, dismiss and next ▸ (`next`, the field as its note). A run: "N
  decisions waiting" opens its control room. Every action goes to the desktop whose list it is, so an item handled on either side
  leaves the other with the next snapshot; a reply sent marks the card until its item leaves. A push now opens its item, scrolled
  to and outlined, or the session's console when it has none. Limit: the phone lists the machine the picker shows, not the whole
  fleet as the desktop's panel does. Checked by eye in a harness (the real stylesheet and module, a made-up snapshot, headless
  Edge at 412 px). Live test owed: on a paired phone, a question answered there leaves the desktop's panel and one answered on the
  desktop leaves the phone's; a push opens its item.)
- [x] I5 The inbox in the office (`office/inboxWindow.ts`: a window over the office, opened by the sidebar's new "Inbox · 2 need
  you · 3 done" button, which stays at the top while a session is open, or by `I`. Its cards are the phone's: the card list moved
  out of `pwa/inbox.ts` into `pwa/inboxCards.ts` (`createInboxList`, which takes its own `send` and openers and never touches the
  phone's socket module), so the office's window and the phone's dashboard draw the same cards. The answer card is the compact choice
  card the office's bubbles already use. The list is every machine's, as the desktop's panel is: `office/fleet.ts`'s `mergeFleet` now
  merges peers' inbox rows under their sessions' merged ids and rooms; peers' autonomous-run rows stay on their machine, because the
  office's control room is this machine's. Picking an item (arrows or a click) picks its worker (`liveOffice.seatOf`), so their session
  is in the sidebar beside the list; nobody sits at a tutor's lesson, so picking one picks no one. The keys are the desktop panel's,
  moved to the framework-free `state/inboxKeys.ts` (`keepSelection`, `moveSelection`, `inboxKey`): ↑/↓, Enter opens (the window
  closes, the worker stays picked), R replies (Enter in the field sends, Esc comes back), N next ▸, L later, X dismiss, Esc closes, and
  a prompt's digit answers it, never Enter. An item that leaves selects the next one. The I2 check passed in headless Edge against a
  fake Workbench (the built office page; a snapshot with a question, a permission and three turns in two projects; the actions applied
  to the list as the desktop would): `I`, `2`, `1`, `R` with text and Enter, `N`, `L`, `X`, `Esc` sent exactly the six actions, and
  each item left as the next one's worker opened in the sidebar. Live test owed: the same keys in the dev office against real
  sessions, with one item on another machine of the fleet.)
- [x] W1 Wake from the phone (`remote/wake.rs`: `POST /api/fleet/wake {id}`, paired devices only, hands the wake to `Fleet::wake`,
  which sends from here when this machine is on the sleeper's LAN, else asks one that is (F4.1). It answers at once (202 with who sent
  it, 409 with why none went), then watches the machine's link for 90 s and pushes "desktop is on" when it's up (tag `wake-<id>`; a
  second tap doesn't watch twice). `/api/fleet` gained `wakeable` per machine (allowed, LAN known, not the one answering;
  `Fleet::is_up` beside it). The office has the same route behind its session (`/office/api/fleet/wake`), and its frame now lists every
  other machine, on or off, as `fleet.machines`. The rows are shared: `pwa/wakeState.ts` (pure: off → wake → "waking…" → "on" for
  15 s once its link is up, or "didn't come up" after 90 s, or "couldn't wake" with the reason; try again on both) and
  `pwa/wakeList.ts` (the DOM). Phone: a list under the header (`pwa/wake.ts`) that asks for `/api/fleet` every 3 s while a machine
  wakes. Office: a "Machines" section in the sidebar under the link (`office/machines.ts`); a woken machine's snapshot brings the fresh
  frame. One tap: **one** "Wake a machine" shortcut in the manifest (`/?wake=1`), not one per machine as planned. The manifest is
  served without a token, so per-machine names would show to anyone with the address, and an installed app rarely re-reads it. It
  and the Android app's new Quick Settings tile (`WakeTile`, launch `wake`) wake the one machine that's off and may be woken, read from
  a fresh list, else show the list. Duck's `wake_machine` already ran through `Fleet::wake` at the main, from the phone too, so
  it's unchanged. Tests: an unpaired (or waiting) device refused before anything is sent; the relay picked (the fleet test: the server
  at home sends for the laptop away, and the phone's list says `wakeable` on whichever machine it asks); the watch timing out; the
  row steps (TS). Headless Edge against a fake Workbench (the built phone page and office): wake → waking… → on in both, the
  shortcut's one-tap wake, and a failed wake's reason. Live test owed: from the phone off the home network, with the laptop or
  server on, the desktop wakes from sleep and the push arrives; F4.1's soft-off (S5) check (BIOS Wake on LAN on, ErP/deep sleep off,
  wired Ethernet, maybe Windows' Fast Startup off); the tile in a new APK build.)
- [x] G2 Repo cleanup (`git/cleanup.rs`: `git_cleanup_scan` / `_apply` / `_restore`; `panels/Git/CleanupDialog.tsx` with its pure
  half in `cleanup.ts`. Opened by "clean up…" on the branches tab's local heading, or the palette's "Git: clean up old branches and
  worktrees". Rows with reasons: branches merged into the default branch (origin/HEAD, else main, master, or what's out) and worktrees
  with nothing unlanded (their branch goes too when merged) or whose folder is gone start ticked. Branches whose upstream is gone
  don't, and show the commits only they have (not on the default branch or any remote, 10 listed). Worktrees in a temp folder with
  work on them don't either; a branch's commits stay on it, and a detached HEAD's are listed as lost. For information: unpushed
  branches and stashes by age. Never offered: a folder any session on the rail works in, a run's slot (`<project>-slot-<n>`: the run
  clears those, AM6.5), uncommitted files or a rebase there, a locked worktree, a branch out in a worktree that stays, the current
  and the default branch. Apply re-scans and acts only on what's still offered. Worktrees go first through `delete_tree`, which
  unlinks a `node_modules` junction rather than entering it. A removed branch is kept 30 days: `workbench-removed.json` in the git
  folder plus `refs/workbench/removed/<name>` so gc can't drop the commits; "bring back" recreates it. Across projects: the dialog's
  "other projects" lists one line per local repo with something to clean or push, and opens it in place. Tests: reasons, ticks
  and what's left out; remove, bring back, 30-day expiry; the junction case (Rust); the dialog (jsdom). Checked on a mirror clone of
  Neon: 72 merged agent branches (one out in a worktree with a `node_modules` junction) went in one action in about 9 s, one came
  back, and the main `node_modules` was whole. Live test owed: the dialog in the real app on Neon itself.)
- [x] M1 Compare (done before G1 at your word; `transcript/compare.ts`, sharing `viewerKit.ts` with the viewer. Up to 4
  pictures, clips or sounds side by side over the panel the viewer opens over. Pictures share one zoom and pan (each fits its pane;
  wheel, drag, fit / − / +). Clips share one clock: play/pause (Space), seek, speed 0.25–2×, loop on. The longest clip sets the length,
  a shorter one holds its last frame, and all start again together. Videos are muted, sounds aren't. With two, "A/B" shows one in
  place: hold Space or "hold for B". "pick B" puts "I pick B (name)" in the composer, not sent: desktop transcript (fleet too) and
  tray via `pickInto`, office panel and phone via `withPick`. `show_media` gained `variants` (one short name per path, else it
  refuses); the result adds "Shown side by side to compare as A (…), B (…)". The prompt line says to use it. One call is one set and
  its caption names it, so no separate `group`. The strip shows "A · name" on each thumbnail and "compare A–C". Without variants,
  the viewer's "compare" opens a picker (tick 2–4, the shown one starts ticked; back keeps the ticks). Tests: the clock, shared zoom,
  picks, A/B, the picker, the strip (jsdom); variants parsing and mismatch (Rust). Checked in headless Edge in real time: clips of
  1, 2 and 3 s, the 1 s holding at 0.95 while the others run, and all at 0.3 after wrapping; a pick handed over "I pick B (2 s)".
  Live test owed: an agent's `show_media` with variants in the real app, and a pick into the desktop composer.)
- [x] M2 Notes on a frame (done before G1 at your word; `transcript/notes.ts`. In the viewer, "note" (N) on a picture or a
  clip pauses it and copies the frame on screen (longest side at most 1600 px) under the sketch pad's tools plus a new `pin`
  mark (`sketch/model.ts`: a numbered dot, its words said in the prompt rather than drawn; the pad's `pin` option asks for
  them in a row under the frame). Tools: note, pen, arrow, text, eraser, undo/redo; Enter done, Esc cancel. Pins are numbered
  across every frame in the set. Within 0.05 s of a frame already marked, "note" opens that one again. "in" / "out" (I / O)
  mark the part of a clip that matters. Notes are kept per host while it lives (closing the viewer keeps them); "to prompt
  (N)" makes one draft, not sent: a short head, then per frame the file (its path when known: `refOf` now carries
  `MediaInfo.path`), the time in seconds, its picture, and per pin "n. 40% across, 62% down: words", the other marks counted,
  and "Only 0.8–2.4 s of X matters." for trims. "drop notes" forgets them. Pictures go through each host's upload: desktop
  paste folder tokens (`notesInto`), another machine's session via `fleetNoteUpload`, the phone via `uploadToSession`, the
  office via the new `/office/api/session/upload` (the phone's handler behind the office's session). The `wbmedia` scheme
  now sends `Access-Control-Allow-Origin: *` so a frame can be copied; when a copy can't be read the frame is loaded again
  with CORS, else it is marked "words only" and goes without a picture. Tests: numbering, counts, trims, the text, delivery
  with a failed upload, the editor (pin, Esc), the viewer's buttons, send and drop (jsdom). Checked in headless Edge from
  another origin (the CORS copy path): two notes on a 3 s clip at 0.7 and 1.6 s (with an arrow), one on a picture (with a
  pen ring), in at 0.5 and out at 2.5, arrived as one prompt with three frames attached, each frame showing the clip's own
  timestamp. Notes aren't offered in the compare view. Live test owed: in the real app, notes on a `show_media` clip into the
  desktop composer, sent, and the agent naming the right moments; the same from the phone and the office.)
- [x] G1 Churn guard (`git/noise.rs`. Patterns live in the project's note called `noise` (one per line; `#` and blank lines
  skipped; no `/` matches the name anywhere, with `/` the path; `*` in one folder, `**` across, `?` one character; case ignored).
  The Git panel's "set up…" makes the note (a Unity project, told by `ProjectSettings/ProjectVersion.txt`, gets the four patterns
  proposed above) and opens it; "patterns" opens it later. The working tree tab has a folded **noise** group with "restore all":
  each file with its size of change (`+3 −1 · 10 B → 24 B`, binary or LFS sizes, new, deleted), files held as real work (staged,
  or edited by a tool call in an open session: `state/toolEdits.ts` hears Edit/MultiEdit/Write/NotebookEdit from the hooks and
  forgets a session's at SessionEnd), and restored sets with "bring back". Noise isn't listed in the other groups. A restore
  first saves under app data `git-noise[.dev]/<id>/`: a `--binary` patch of the tracked files, copies of untracked and LFS ones,
  and `meta.json`; kept 14 days. Bring back applies the patch (refused if the files changed since) and copies back. A checkout,
  merge or pull that git refuses ("would be overwritten") only over noise opens "only editor noise is in the way" with the files,
  and "restore and try again" in one click (offered on the refusal rather than by a dry run first). At a session's Stop, if its
  folder has only noise left, a notice offers "restore (saved 14 days)" / "not now", once per set of noise (`state/noiseGuard.ts`).
  Never restored by itself. A stash of only noise (untracked included) is marked "noise only" in the stash list, to drop after a
  look. Tests: patterns and matching; in scratch repos, restore and bring back with a staged font, a session-edited material and
  an untracked atlas, a checkout blocked by a font asset going through after the restore, noise-only stashes, expiry (Rust); git's
  refusal text, the offer rules, the size words, the edit store, and the group in the tab (jsdom). LFS copies aren't tested (no
  git-lfs in the tests). Live test owed: in TinyWizard with Unity open, set up the note, restore real font noise, bring it back,
  and switch branches through the one-click restore; the turn-end notice after a session's turn.)
- [x] T1 Spike: what can be driven (2026-12-20; findings, the verdict per action and the
  message to Tristan are under Step T1. Reads need no Editor; every write needs Tristan's small
  surface, with T4's open-the-window fallback until then. Q10 opened. Live checks owed with
  Unity open: the `unity` CLI, a Pipeline `script eval` seeing the Admin Tool, a silent
  restore of the saved sign-in. Security note for you: two files of static AWS keys are
  tracked in the team repo.)
- [x] T2 Project cards in Workbench (2026-12-20; the format is under Step T2, "As built".
  Tests: the format's card and preview rules; status and preview output, cutting, the digest,
  a confirmed preview spent once and only for its action, a session told of cancel and
  expiry, and the runner's output, failure and timeout (Rust); the shared refresh that never
  overlaps, the worst-row dot and the preview queue (vitest). Live test owed, with the demo
  card (`tools/cards/demo_card.py`) in a dev project: the card refreshes every 10 s; "bump"
  shows 0 → 1 and runs only on confirm; edit `demo-state.json` between the preview and the
  confirm and see it refused and shown again; at 5 the preview refuses; a session's
  `plugin_card` ask opens the preview and its call waits for the click (check a wait of
  2 minutes or more survives Claude Code's MCP time limit); `--slow` in the status shows
  "didn't answer in 30 s".)
- [x] T3 The card, read-only (2026-12-20; the script is `tw_card.py` in TinyWizard's notes
  `scripts/`, described under Step T3, "As built". Checked against git and the remote by hand
  on four branches (this task branch, dev, release/softlaunch-2.2, hotfix/modify-4th-match,
  the last three in throwaway sparse worktrees): versions, both manifests, uploads, regions,
  behind/ahead and dev's server files all matched. The unknown cases were checked too: no network, a
  stale `EditorInstance.json`, a process id reused by another program. Owed: plugins.json
  isn't written yet, because the installed 3.2.2 doesn't know `card` and would show an
  error. Add it from the script's docstring once a build with T2 is installed. Then the
  live test: the card in the toolbar, and the Unity row with Unity open (open, the version,
  and a wrong version shown as bad), plus "fetch dev" clearing the stale-fetch note.)
- [x] T4 Static data actions (2026-12-20; `tw_data.py` and `tw_data_test.py` beside
  `tw_card.py`, described under Step T4, "As built". 20 unit tests pass, including a name
  taken after the preview and a remote manifest changed since it, both refused. On real data
  the merge reproduces the uploaded 000896 byte for byte from 000892 → 000895 replayed onto
  000892-missions-2. Replaying tutorial11 onto 000892 differs from 000893 only where 17 Dec's
  session decided by hand (Skins, the BattlePass move, environmentKillCreditSeconds) or appended
  in reverse. On the task branch the card offers map, since 000901 already has 000896's changes.
  The previews were read on the real repo; none of the three ran. Live test owed, with you: the
  plugins.json entries (once a build with T2 is installed), then a throwaway version through
  rebase, map and the Static Data Manager upload on development.)
- [ ] T5 Admin Tool actions (blocked, 2026-12-20: waiting on Tristan's answer to the draft
  under Step T1; no reply yet. Not to be marked not possible, and Tristan isn't contacted
  from here. T6 goes first meanwhile.)
- [x] T6 The skills (2026-12-20; all four, described under Step T6, "As built"; 43 unit tests pass:
  localization-import 14, branch-switch 12, merge-dev 13, static-data 4.
  - **localization-import, on real data:** the new diff gives exactly the 27 UI and 432 Data cells
    written on 17 Dec, plus that day's two English rewordings, which it lists. On 18 Dec's dump, it
    leaves alone four test-language cells the old script would have put back. `check` ran on the real
    repo: 58 problems, all already there, including three Polish plurals with 3 forms.
  - **merge-dev, on real history (plumbing only):** replaying 17 Dec's dev merge (84593ac665), the 18
    UI tables come out byte for byte as committed. The 20 Data tables match once the 14 duplicate keys
    the check reports are dropped, the same ids that day's session dropped by hand. On 15 Dec's
    MainMenuScreen merge (7a701d9c2d), `objects` stops on exactly two objects (`GameModesButton`, which
    dev made a prefab instance, and its PrefabInstance). With dev's side chosen for them, 259 of 261
    objects match the commit. The other two are prefab instances whose components were re-attached by
    hand, a step the skill describes.
  - **On the task branch, read only:** `status`, `plan dev`, `start` (dry run), `server`,
    `editor-errors`, all of `sd.py`, and `worktree` (dry run). `compile` built Assembly-CSharp in 27 s
    and left no `Temp/`. The checkout and `twr-locguards` are unchanged.
  - **Live test owed:**
    - localization-import's Editor steps (dump, write, preview, pull, sync) with Unity open;
    - a real switch and `reopen`;
    - a real dev merge through `finish`, which is the plan's "done when", with corrections written back
      into the skills;
    - the next real sheet;
    - static-data's previews turned into card actions once plugins.json is written (T3/T4's owed item).)
