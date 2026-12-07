# Tutors — Development Plan

Teachers in the office. Fernando (office plan O5.8) is the first, and he's hard-wired to the
`spanish-lessons` folder. This plan turns him into the first of any number of **tutors**: a study
repo describes its teacher in a manifest, and the office places them, opens their classroom
window, shows the learner's progress and runs the repo's own tools. The second tutor teaches
C++ from a new `cpp-lessons` repo.

Steps follow the main plan's format: one step per Claude Code pass, each with **Depends on**,
**Build**, **Key files**, **Done when**. The main plan's Definition of Done applies. Some steps
happen in the study repos, not in Workbench; they're marked **[spanish-lessons]** or
**[cpp-lessons]**.

---

## Why

The Spanish course has been on a break since 2026-07-27. Coming back from one shows where the
current shape makes studying harder than it has to be:

- **All or nothing.** A lesson is one 40–60 min block. Skipped days pile up as card debt, which
  makes the next lesson heavier still (the daily brief grew to ~1,500 words over six re-entries).
- **The card deck can only be kept alive through Claude.** Every review is a chat turn plus a
  `srs.py` call: slow, token-hungry, and impossible without opening a lesson.
- **Progress can't be seen.** It lives in JSON and Markdown the office never shows.
- **The games are terminal Python scripts**, which the office's transcript panel can't run.

So: **make showing up cheap** (short sessions, reviews without Claude), **make progress visible**
(a classroom dashboard), and **move the mechanical parts out of the model** into the office's own
interface.

## Settled decisions

1. **Tutors come from a manifest** (`.workbench/tutor.json`) in the study repo, not from code.
   More teachers will come; adding one shouldn't need a Workbench change beyond, at most, a sprite.
2. **The repo owns its data and its math.** Workbench never parses a repo's state files. It runs
   commands the manifest declares (`srs.py`, `dashboard.py`, `check.py`), and they print JSON in
   shapes this plan defines. "Tools own the math" (spanish-lessons' rule) holds.
3. **Claude commits and pushes during lessons.** Office actions (reviews, test runs) only change
   the working tree; the next lesson commits them. Lesson prompts pull with `--autostash` so a
   dirty tree from office reviews never blocks the pull.
4. **The Spanish daily routine stays as it is** (cloud run → `progress.json.today` + calendar).
5. **Session length is the learner's choice at the door.** Each tutor offers Short / Standard / Long.
   Lessons are made of blocks that save as they finish, so stopping after any block is clean and
   carrying on is too.
6. **C++ runs on WSL (Ubuntu) with GCC and Clang, C++23**, sanitizers on by default. That's the
   teacher's call (see "The C++ line"); MSVC and the Windows toolchain get their own module later.
7. **`cpp-lessons` is a private GitHub repo**, like `spanish-lessons`. It has no routine, calendar or
   planner tasks.

## The manifest

`.workbench/tutor.json` at the repo root, validated with zod (`src/remote/tutor.ts`). A registered
**local** project with a valid manifest has a tutor. One without a manifest has none (this replaces
matching on the folder name; `spanish-lessons-anya` simply has no manifest here).

```jsonc
{
  "schema": 1,
  "id": "fernando",                 // unique among tutors; keys the office state
  "name": "Fernando",
  "role": "Spanish teacher",        // hover line, window subtitle
  "sprite": "fernando",             // a built-in sprite; unknown → the generic tutor
  "spot": "lounge",                 // a named tutor spot on the map; taken/unknown → next free
  "sessions": [                     // the window's menu, in order
    { "id": "short",    "label": "Short",    "hint": "~15 min · one or two blocks",
      "prompt": "Run `prompts/lesson.md` with length: short." },
    { "id": "standard", "label": "Lesson",   "hint": "~30–45 min", "default": true,
      "prompt": "Run `prompts/lesson.md` with length: standard." },
    { "id": "long",     "label": "Long",     "hint": "keep going",
      "prompt": "Run `prompts/lesson.md` with length: long." },
    { "id": "open",     "label": "Open session", "hint": "no prompt", "prompt": null }
  ],
  "commands": {                     // argv, run in the repo root, no shell
    "dashboard": ["python", "tools/dashboard.py"],
    "due":       ["python", "tools/srs.py", "due", "--office"],
    "grade":     ["python", "tools/srs.py", "review", "--id", "{id}", "--grade", "{grade}", "--office"]
  },
  "extras": ["word-of-day"],        // tutor-specific features Workbench knows by name
  "games": [                        // drill games (T3.2): a deck in the repo, read by id
    { "id": "gender", "title": "El / la", "type": "sort", "deck": "games/decks/gender.json" }
  ]
}
```

**Commands are run only by id.** The office page asks for `dashboard` or `grade` and never sends a
command line. The Rust core reads the argv from the manifest, fills in `{placeholders}` from a fixed
set (`id`, `grade`, `exercise`), each checked against `^[A-Za-z0-9_.\-/]{1,64}$`, then runs it with
the project root as the working directory, no shell, a 30 s timeout (120 s for `test`) and stdout
capped at 1 MiB. The output must parse as JSON. Only registered local projects qualify. This stays
inside the office's existing trust boundary: the repos are the user's own, registered by hand.

### Output shapes

**`dashboard`**: what the classroom window shows. Generic widgets, so Workbench needn't know the
subject:

```jsonc
{
  "today":   { "title": "Topic 0005 · L1 — hay", "mode": "re-entry", "summary": "≤ 400 chars" },
  "resume":  { "label": "Segment 3 of 4 · output", "sessionHint": "standard" },   // optional
  "counters":[ { "label": "cards due", "value": 48, "action": "review" },
               { "label": "lessons", "value": 17 } ],
  "units":   [ { "id": "0004", "title": "Pronouns + regular present", "state": "done" },
               { "id": "0005", "title": "hay, numbers", "state": "current", "progress": [0, 4] },
               { "id": "0006", "title": "…", "state": "todo" } ],
  "lists":   [ { "title": "Write by hand", "items": ["…"] } ],
  "recent":  [ { "date": "2026-07-27", "title": "Consolidation + mastery test", "path": "lessons/2026/…md" } ],
  "forecast":[ { "date": "2026-12-07", "due": 51 } ]                               // optional
}
```

Two fields beyond the example, both optional: `today.date` (the day the directive was written —
Spanish's routine writes it; a stale one is worth showing as such) and a top-level **`exercise`**
(cpp-lessons: the exercise in hand, a folder name for `test`'s `{exercise}`; T2.1's panel reads it).

**`due`**: `{ "cards": [ { "id", "front", "back", "tags": [] } ] }`, oldest due first.
**`grade`**: `{ "id", "due", "interval" }`, the card's new schedule.
**`test`** (C++): `{ "exercise", "build": "ok"|"error", "log": "…", "tests": [ { "name", "ok", "detail" } ] }`.

---

## Phase T1 — Tutors, generalised from Fernando

### Step T1.1 — The manifest and finding tutors
- **Depends on:** —
- **Build:** zod schema and types in `src/remote/tutor.ts`. The webview reads
  `.workbench/tutor.json` from every registered local project (on start and when the registry
  changes) and keeps a `tutors` list, with a reason for each invalid manifest (logged, shown in the
  office's stats). Duplicate `id` → the first registered wins. `/office/api/state` gains `tutors`.
  Fernando's folder match (`SPANISH_FOLDER`) becomes "the tutor whose manifest names the
  `word-of-day` extra", until T1.2 finishes the move.
- **Key files:** `src/remote/tutor.ts`, `src/state/tutors.ts` (+ test), `src/remote/protocol.ts`,
  `src/state/officeSpanish.ts`.
- **Done when:** tests cover valid, invalid and duplicate manifests; the office lists the tutors;
  with `spanish-lessons`' manifest in place (S1.1), Fernando behaves exactly as before.
- **Done (2026-12-06):** `src/remote/tutor.ts` (schema 1; `commands` and `extras` default to
  empty), `src/state/tutors.ts` (read by `RemoteMirror` from the start and on every change to the
  local projects; a missing file is no tutor, any other read error is a problem), the snapshot's
  `tutors: { found, problems }`, a **Tutors** section in the office's stats (problems in the
  needs-you colour), and Fernando's project found by `spanishProjectId`. Tests: `tutors.test.ts`
  (the plan's example, refusals with reasons, duplicates), `officeSpanish.test.ts`,
  `office/stats.test.ts` (the listing).
  **Live test owed: with spanish-lessons' S1.1 manifest**, in the real app: the office's stats list
  Fernando, a broken test manifest shows its reason, and Fernando's window, word of the day and
  seated sessions behave as before. Not run here: another dev app held the shared dev data.
  `cargo clippy -- -D warnings` fails with 12 errors that are already on the base (c02880a, same
  12, checked on a clean checkout): newer Rust 1.100 lints in untouched code (`voice/playback.rs`,
  `voice/vad.rs` and others: `chunks_exact` with a constant size, deprecated `fetch_update`, too
  many arguments). T1.1 changes no Rust; they're left for a fix of their own.

### Step T1.2 — Tutors in the office
- **Depends on:** T1.1.
- **Build:** Named **tutor spots** on the map: Fernando's lounge spot plus at least two more. Each
  tutor stands at their `spot` (taken or unknown → the next free one), drawn from a sprite registry
  (`fernando`, and a **generic tutor** for unknown keys: a worker look with a pointer and a book).
  Everything special-cased for Spanish becomes per tutor: sessions are seated with their tutor and
  get no desk (`liveOffice.ts`), the log names them after the tutor, the hire form leaves tutor
  projects out, and the teaching / `?` poses follow the tutor's live session. The window
  (`spanish.ts` → `tutor.ts`) builds its menu from `sessions`. It keeps "↩ Back to your lesson"
  and adds the dashboard's `resume` line, which starts its `sessionHint` session. The word of the
  day becomes a section that shows only for the `word-of-day` extra.
- **Key files:** `src/office/tutor.ts` (from `spanish.ts`), `src/office/map/office.ts`,
  `src/office/world/entities.ts`, `src/office/liveOffice.ts`, `src/office/main.ts`,
  `src/office/art/tutors.ts`.
- **Done when:** two test manifests place two tutors in two spots; each one's sessions sit with
  them; the menu follows the manifest; Fernando's look, poses and word of the day are unchanged.
  Checked in headless Chrome on a mock link.
- **Done (2026-12-06):**
  - Spots: `TUTOR_SPOTS` in `map/office.ts`: `lounge` (Fernando's), `meeting` (by the meeting
    room's whiteboard) and `kitchen`, each a footprint nobody walks through. `assignSpots`
    (`world/entities.ts`) gives each tutor the spot they name, else the next free one; a spot a
    tutor names is theirs before it's anyone's "next free" one, and tutors past the last spot
    aren't placed.
  - Sprites: `art/tutors.ts`, a registry by key: `fernando` (his art, unchanged) and the generic
    tutor (`tutor`, for any other key): a worker body in a mustard collar, grey hair, beard and
    glasses, a red book in one hand and a pointer in the other, raised to teach and to wave.
  - The office: `world.tutors` replaces `world.fernando`, placed from the snapshot's `tutors`
    (`liveOffice.ts`). Each tutor's project's sessions sit with them (no desk), the log names
    them after the tutor, the hire form leaves tutor projects out, and each tutor's
    teaching / `?` pose follows their own live session. Hover: "Name · role", then the lesson's
    state, or "click for Name's lessons". Fernando no longer waits on `/office/api/spanish` to
    learn his project; the word of the day still comes from there.
  - The window: `spanish.ts` → `tutor.ts`, one window per tutor (made on first click, so each
    keeps its own session and sitting). Title the name, subtitle the role (and the level from
    the word of the day). A line per manifest session in order, the default one marked and
    focused, `prompt: null` an empty session; "↩ Back to your lesson" while one is going;
    "↪ Carry on" from the `dashboard`'s `resume` (its `sessionHint` session) when the tutor has a
    `dashboard` (T1.3 makes that answer); Review Cards only with `due` and `grade`. Under the
    menu, the sections the manifest's extras ask for (`EXTRAS`): the word of the day for
    `word-of-day`. T3.2's games list goes there as another section. The window's accent is the
    sprite's colour (`--tutor`).
  - Tests: `art/tutors.test.ts`, `world/entities.test.ts` (spots, placing, hits),
    `tutor.test.ts` (default session, hints, `resume`).
  - Checked in headless Edge on a mock link (a fake Workbench serving the built page, two test
    manifests: a Spanish-like Fernando with `word-of-day`, `due`/`grade`/`dashboard`, spot
    `lounge`; an Otto with sprite `otto` → the generic tutor, spot `meeting`, three sessions, no
    commands): both stand at their spots with their own sprites and name tags; Fernando's window
    lists Carry on, Short / Lesson (marked) / Long / Open session, Review Cards and the word of the
    day; Otto's lists only his three sessions; each session button sent `create` with its
    project and prompt (none for Otto's open session), the session opened in the window and sat
    with its tutor (log: "Fernando sat down to spanish-lessons", "Otto needs you"); Otto waved
    with his pointer under a `?` when his session needed you; Fernando's window reopened on his
    going lesson and showed "↩ Back to your lesson"; Review Cards opened the sitting; a free
    desk's hire form offered only the non-tutor project.
  - The task's "for a quiz, ask the mode first" has nothing to act on yet: the manifest's schema
    has no quiz session or modes. It'll need a schema field when a repo declares one.
  - **Live test owed: with spanish-lessons' and cpp-lessons' real manifests (S1.1, C1.1).**

### Step T1.3 — Declared commands
- **Depends on:** T1.1.
- **Build:** `POST /office/api/tutor/run` `{ tutor, command, args }` → the Rust core runs the
  manifest's argv as described under "The manifest" (by id, placeholders checked, no shell,
  timeout, output cap, JSON or an error). Only one run per tutor and command at a time; a second
  request waits for the first's result. `grade` and `test` are logged to the office log ("Fernando:
  23 cards reviewed").
- **Key files:** `src-tauri/src/remote/office/tutor.rs` (+ tests), `src-tauri/src/remote/office.rs`,
  `src/office/net.ts`.
- **Done when:** Rust tests cover placeholder checking (bad values refused), timeout, output cap,
  non-JSON output, and an unknown tutor or command; a real `dashboard` run comes back from
  `spanish-lessons`.
- **Built:** `tutor.rs` reads each registered local project's manifest (`id`, `name`, `commands`)
  itself, first registered wins an id. A run with the same arguments as one going on gets that
  run's answer; one with other arguments (another card's `grade`) waits, then runs. A command's
  path (`tools/x`) is the project's; a bare name is looked up on `PATH`. The answer is
  `{status: "ok", result, log?}` or `{status: "error", message}`; `log` is `{text, key?}`, and
  the grades of a sitting (no 30-minute gap) share a key, so the page's log has one line that
  counts up. `link.tutorRun()` in `net.ts` adds it to the log; T1.5's review (`runOn`) goes
  through it, so a sitting's grades are logged. Tests run tiny `.cmd`/`.sh`
  fixtures, including one `dashboard` over HTTP through the handler.
- **Live test owed:** a real `dashboard` run from `spanish-lessons` (needs S1.1), through the
  office's endpoint in a running app.

### Step T1.4 — The classroom dashboard
- **Depends on:** T1.2, T1.3, S1.1.
- **Build:** The window's menu side gets the dashboard: the **today** card, **counters** (one with
  `action: "review"` is a button into T1.5), the **unit map** (a row of tiles: done / current with
  its progress / todo), the **lists**, and **recent** lessons, which open in a reader pane rendered
  with the transcript's markdown renderer (read through the existing file channel, inside the
  project only). It's fetched each time the window opens, and again when a tutor's session ends.
- **Key files:** `src/office/tutorDashboard.ts`, `src/office/tutor.ts`, `src/office/style.css`.
- **Done when:** Fernando's window shows today's directive, 48+ due, Topics 0001–0004 done and 0005
  current, the handwriting list, and opens the 07-27 lesson; a dashboard with missing sections still
  renders.
- **Built** (2026-12-06, live test owed):
  - `src/office/tutorDashboard.ts`: `readDashboard` reads the plan's shape leniently (each section
    optional, a broken entry left out, a `recent` path kept only if it's `.md`); the view beside the
    menu: the today card (its mode and age; a directive over 3 days old is shown stale, e.g.
    "written 2026-08-07, 121 days ago"), counters (a `review` one opens card review), the unit tiles
    (done filled, current filling with its progress, to do outlined; the current one's line under
    them), the lists, a 14-day forecast of cards due, and the recent lessons, each opening in a
    reader in the window (rendered as the notes' preview, `renderMarkdown`).
  - The window widens to two columns when the tutor has `dashboard` or `test` (stacked on a narrow
    screen); it asks `dashboard` when it opens and again when one of the tutor's sessions ends.
  - **The file channel** didn't exist for the office, so: `POST /office/api/tutor/file { tutor,
    path }` (`remote/office/tutor.rs`) reads a `.md` file anywhere in the project but `.git`, or
    `.workbench/sheet.json` (T3.1), from inside the project only (canonical path), at most 512 KiB;
    `{status: "ok", text}`, `{status: "none"}` or an error. `link.tutorFile()`.
  - Fixed on the way: the overlay's grid had auto rows, so the window's `calc(100% - 32px)` height
    never held; a long lesson made the window 9,555 px tall. It's one full-size area now.
  - Checked in headless Edge against copies of both real repos through a fake Workbench running their
    real commands: Fernando's window shows the 08-07 directive as stale, 69 due, Topics 1–4 done and
    5 current at 0/4 (the 30th tile is `30+`), the handwriting list, the forecast, five recent
    lessons; the 07-27 lesson opens in the reader and scrolls in the window. Tests:
    `tutorDashboard.test.ts`; Rust `file_paths_are_markdown_or_the_sheet`,
    `files_are_read_from_the_project_only`.

### Step T1.5 — Card review
- **Depends on:** T1.3.
- **Build:** A review screen for any tutor with `due` and `grade`. It shows one card's front; you
  type an answer (or just think it); **Show** reveals the back next to what you typed. Comparison is
  lenient: case, accents, ñ/n and a leading article are ignored, and a close match is highlighted,
  never auto-graded. Then **Again / Good / Easy** (keys 1/2/3) calls `grade`. You can stop at any
  card; the end screen says how many and what's next due. A sitting is capped at a chosen size
  (10 / 20 / all), so a 48-card backlog can be done in pieces. Cards graded `again` come back once
  at the end of the sitting (not graded twice).
- **Key files:** `src/office/review.ts` (+ test for the lenient compare), `src/office/tutor.ts`.
- **Done when:** a real sitting on `spanish-lessons` updates `state/srs.json` through `srs.py`, and
  the dashboard's count drops; the lenient compare is unit-tested (`la mano` = `mano`,
  `aprender` ≈ `aprendr`).
- **Done** (2026-12-06, live test owed):
  - `src/office/lenient.ts` is the compare T3.2's Type game will share: `compare(answer,
    expected)` → `exact` / `close` / `different`, plus `normalize` and `accepted`. Case, accents
    (ñ = n), punctuation, spacing and one leading article (Spanish or English) are ignored; the
    expected text may list alternatives split on `/` or `;`, and notes in brackets are left out.
    Close is a slip or two (one edit, one more per six letters past six; none under three).
  - `src/office/review.ts`: the sitting (`createSitting`, apart from the page), the client
    (`reviewClient(tutor, run)` over `runOn(link)`: `POST tutor/run { tutor, command, args }`,
    output checked against the `due` / `grade` shapes, an `{ error }` body passed on) and the
    screen. A Stop button ends the sitting at any card; the end says how many were reviewed,
    how many to see again, the next due date and how many are still waiting, with Review more.
    An Again card comes back once at the end as a "once more" card with a Next button, not graded.
  - Entry: **Review Cards** in Fernando's window (`spanish.ts`), tutor id `fernando`, until
    T1.2 builds the menu from the manifest and shows it only for tutors with `due` and `grade`.
  - Checked in headless Edge on a mock link (the real window, a faked endpoint): a 10-card
    sitting of 14 with exact, close and different answers, keys 1/2/3 and Enter, the Again card
    back once (1 `due` + 10 `grade` calls), the end screen, Review more, Stop, and keys ignored
    after leaving.
  - **Live test owed** (needs S1.1 and T1.3/T1.4): a real sitting on `spanish-lessons` updates
    `state/srs.json` through `srs.py`, and the dashboard's due count drops.

## Phase T2 — The C++ tutor

### Step T2.1 — The C++ tutor's look and the test runner
- **Depends on:** T1.4, C1.1.
- **Build:** Otto's sprite (see "The teacher: Otto" below) with his idle, teaching and needs-you
  poses, registered as `otto`. When a manifest has a `test` command, the window gets an **Exercise** panel:
  the current exercise (from the dashboard's `resume`/`today`), **Run tests** (`test` with
  `{exercise}`), and the result: build log on error, else a ✓/✗ list with each failure's detail.
  **Open in Workbench** opens the exercise folder's files in the editor.
- **Key files:** `src/office/art/<tutor>.ts` (+ test), `src/office/exercise.ts`, `src/office/tutor.ts`.
- **Done when:** in the real app, Run tests on a failing then a passing exercise shows both results.
- **Built** (2026-12-06, live test owed: in the real app):
  - **Otto** (`art/otto.ts`, registered as `otto`): 24×27 (a worker is 16×26, not 16×32 as above;
    the extra width is for the mug and the board). Idle: breathes, blinks, sips his tea, a glint as
    he pushes his glasses up, his head tilted at the whiteboard. Teaching: a memory diagram drawn on
    a handheld board, talking. Needs you: the board held up by his head with a `?`, shaken. His
    accent is the cardigan's moss green.
  - **The Exercise panel** (`exercise.ts`), over the dashboard for a tutor with `test`: the
    dashboard's `exercise`, **Run tests** (`test` with `{exercise}`) and the result: "It didn't
    build." with the log scrolled to its end (the compiler's error), else "N of M tests pass." with
    ✓/✗ lines and each failure's detail. **Open in Workbench** opens `exercises/<ex>/README.md` in
    the project's editor (a new `openFile` remote action: `{ projectId, path }`, the path relative and
    checked on both sides by `openFilePathOk`, local projects only, handled by `openRemoteFile` in
    `state/remoteActions.ts`).
  - Checked in headless Edge on a copy of `cpp-lessons` with an exercise in hand: passing (3/3),
    wrong (0/3, with "got 1, expected 0" and UBSan's signed-overflow report), and not building (the
    g++ log). Open in Workbench sent `openFile exercises/0000-sample/README.md`.
  - **Found in cpp-lessons:** `check.py` kept its CMake build folder by exercise name only, so a
    second checkout (a copy, a worktree) failed with "does not match the source … used to generate
    cache". It's keyed by the checkout's path now (cpp-lessons).

## Phase T3 — Doing more in the office than in the chat

### Step T3.1 — Answer sheets
- **Depends on:** T1.2.
- **Build:** A lesson can hand the learner a batch of tasks as a sheet instead of 20 chat turns.
  Claude writes `.workbench/sheet.json`: `{ id, title, tasks: [ { id, kind: "translate"|"fill"|
  "choose"|"fix"|"free", prompt, choices? } ] }` (no answers in it) and says so. The tutor window
  notices the file (the dashboard's `sheet` field), shows the sheet as a form, and on **Hand in**
  sends one `prompt` to the session with every answer, numbered. Claude marks the whole batch in
  one reply and deletes the file. Nothing is graded by Workbench.
- **Key files:** `src/office/sheet.ts`, `src/office/tutor.ts`; lesson prompts (S2.1, C1.2).
- **Done when:** a Spanish practice block runs as a sheet end to end.
- **Built** (2026-12-06, live test owed: a real practice block):
  - `src/office/sheet.ts`: `readSheet` (an id, 1–60 tasks with prompts, `choose` with 2+ choices,
    an unknown kind read as `free`, or why not), the form (choices as radio buttons, `fix`
    prefilled with its text to edit, boxes for the rest), the count answered, answers kept as you
    write (`localStorage`, by tutor and sheet), and `handInText`: one prompt, every task numbered
    with its answer or "(no answer)", asking for one marking reply and the file deleted.
  - The window reads `.workbench/sheet.json` through `tutorFile` (not the dashboard's `sheet` field
    as planned: the file is Workbench's own, so the repos' dashboards needn't change) when it
    opens and every 5 s while open. The sheet is offered in the menu and as a bar over the session.
    Hand in asks first if tasks are empty, then sends the prompt to the tutor's session going, or
    starts one with it; the sheet stays hidden until its file changes.
  - Both lesson prompts hand out batches of six or more as sheets; both repos ignore the file.
  - Checked in headless Edge: a five-task sheet filled, closed and reopened (answers kept),
    handed in with three empty (asked first) → a new session with the numbered prompt; a second
    sheet appeared over that session within the poll and went to it as a `prompt`. Tests:
    `sheet.test.ts`.

### Step T3.2 — Data-driven drill games
- **Depends on:** T1.3, O5.1.
- **Build:** Two game types on the office's game overlay, fed by decks a repo lists in its
  manifest (`"games": [ { "id", "title", "type": "sort"|"type", "deck": "games/decks/x.json" } ]`):
  **Sort** (items fall; send each to the right bin; traps score triple; a miss shows the deck's
  `why`), the shape of `gender_gauntlet.py`; and **Type** (a prompt; type the production against
  the clock; lenient compare as in T1.5), the shape of `raid_orders.py`. Best scores are kept per
  deck. Each tutor's window lists its games.
- **Key files:** `src/office/games/drill/` (+ tests), `src/office/tutor.ts`.
- **Done when:** a gender deck plays as Sort and a conjugation deck as Type, both from the Spanish repo.
- **Sort is in** (T3.2a, 2026-12-06): the deck format (`games/drill/deck.ts`, documented at the
  top, for both games), Sort on the overlay (`sort.ts`), bests per deck (`best.ts`), and
  `drillGame(id, json)` (`drill.ts`) for the tutor window to call. A test deck,
  `decks/spanish-gender.json`, opens with `?drill=spanish-gender` on the office page; checked
  in headless Chromium (Edge) from it (sorting by key, click and arrows, traps, a miss's `why`, the
  results, the best kept). The office font gained Á É Í Ó Ú Ü Ñ ¡ ¿.
- **Built** (T3.2b, 2026-12-06):
  - **Type** (`games/drill/type.ts`): a prompt (doubled when it fits) with a clock draining
    under it; type and press Enter. Compared with `lenient.ts`'s `compare` against each of the
    item's answers (a list, or alternatives split on `/` inside one). Exact scores 10, a trap 30,
    times the combo (grown by answers in the first half of the clock); close shows "CLOSE: <the
    answer>" and scores half, the combo starting again; wrong or out of time costs a life and
    stops on the right answer, what you typed and the deck's `why`. Waves give less time each
    (12 s, then 1.5 s less a wave, never under 6 s). Bests per deck as for Sort. A test deck,
    `decks/spanish-present.json` (`?drill=spanish-present`). The office font gained `·`.
  - **The manifest's `games`** (`remote/tutor.ts`): `[{ id, title, type: "sort"|"type", deck }]`,
    up to 16, ids unique, default `[]`. `deck` is a relative path to a `.json` file in the repo
    (`[A-Za-z0-9_.-]` parts split by `/`, none `.` or `..`); anything else is a reason, as for
    the rest of the manifest.
  - **Decks are read by id, like commands:** `POST /office/api/tutor/deck { tutor, game }`
    (`remote/office/tutor.rs`) reads the path the manifest gives that game, checks it again,
    reads it only from inside the project (canonical path under the root, so a link out isn't
    followed), at most 256 KiB, and answers `{status: "ok", deck}` or `{status: "error",
    message}`. The page checks the deck (`deck.ts`); `link.tutorDeck()` in `net.ts`.
  - **The window's Games** (`tutor.ts`): under the menu, a button per game with its kind and
    best (kept as `<tutor>/<game>`); a click fetches the deck, closes the window and opens the
    game on the overlay under the manifest's title. A deck that can't be had or is wrong says
    why in the window.
  - Tests: `drill.test.ts` (type decks, `judge`, scoring, close, misses, the clock, waves,
    keys, bests), `state/tutors.test.ts` (`games` valid and refused), `tutor.test.ts`
    (`loadDrill`, `gameHint`), and Rust `tutor.rs` (deck paths; decks by game id, the first
    game with an id winning; broken, too big, missing, escaping, unknown).
  - Checked in headless Edge on a mock link (a fake Workbench serving the built page, a test
    manifest naming both test decks): Fernando's window lists Gender gauntlet (Sort) and
    Presente raid (Type); each fetched its deck by id and played on the overlay: Sort by keys
    with traps and a miss's `why`; Type with a right answer (+20, x2), a close one ("CLOSE:
    COMES +5"), a wrong one (the answer, "NOT COME", the `why`) and one run out ("TOO SLOW!");
    the bests showed on the games' lines when the window reopened.
  - **Live test owed: decks from the Spanish repo (S1.3).**

---

## [spanish-lessons] steps

### Step S1.1 — Manifest, JSON tools, dashboard
- **Build:** `.workbench/tutor.json` (as above). `srs.py due --json`; `srs.py forecast --days 14
  --json`. `tools/dashboard.py` builds the dashboard shape from `progress.json`, the master plan's
  topic list, the current topic plan's checklist, `pendingHandwriting` and the newest lessons. Its
  `today.summary` is the **first paragraph** of `today.note`, capped (the routine keeps writing
  what it writes; the dashboard just shows the head).
- **Done when:** both tools print valid JSON on today's state; `srs.py` behaviour is otherwise unchanged.
- **Done** (2026-12-06, spanish-lessons `9070f2b`): the manifest (checked against
  `TutorManifestSchema`); `srs.py due --office` / `review --office` print the `due` / `grade` shapes
  (the flag is `--office`, not `--json`: every srs.py command already prints JSON) and `forecast
  --days N`; `tools/dashboard.py` (today with `date`, resume, counters, the 30 topics with 0005
  current at 0/4, write-by-hand, 5 recent lessons, 14-day forecast). **Found and fixed:** piped on
  Windows, Python wrote cp1252 and `srs.py due` crashed on the first accent — every office run is
  piped, so card review would have failed live. Both tools now always print UTF-8. On 2026-12-06
  all 69 cards are due.

### Step S1.2 — Lessons that fit the time
- **Build:** `prompts/lesson.md`:
  - **Length.** `short` (warm-up, or the next unfinished segment, plus one more if it fits; ~15
    min), `standard` (all four, practice ~10–12 tasks; ~30–45 min), `long` (standard plus an
    extra practice round or a drill game; offers to continue into the next lesson when one is
    done). Stopping after any segment is a clean `incomplete`; the routine's `resume` already
    handles it.
  - **Office reviews.** Pull with `git pull --rebase --autostash`. Start by committing any
    `state/srs.json` change the office made ("SRS reviews from the office"). Cards already
    reviewed today count as done, so warm-up skips them.
  - **Multiple choice** goes through `AskUserQuestion`, which the office shows as clickable cards.
  - **Long gap.** If `lastCompletedLesson` is over 30 days old, the first 10 minutes are a recheck
    of the last two topics (a few production items each) before anything new. Only this goes beyond
    the routine's re-entry mode, and it lives in the lesson prompt; the routine is untouched.
- **Done when:** a short lesson stops cleanly after warm-up and a standard one resumes from it.
- **Written** (2026-12-06, spanish-lessons `1e5ea70`): all four, plus a stale `today` (over 3 days
  old) read as background rather than orders, and a warm-up that sends a backlog over ~20 cards to
  Review Cards. **Owed:** the done-when, in a real short then standard lesson.

### Step S1.3 — Decks for the drill games (after T3.2)
- **Build:** `games/decks/*.json` from the existing games' corpora; `checkpoint.md` writes a deck
  instead of (or as well as) a Python game from now on.
- **Done** (2026-12-06, spanish-lessons): seven decks from the four games: `gender` (Sort, 42 nouns,
  24 traps, accents restored), `plurals` (Type), `tilde` and `cognates` (Sort, from
  `acento_detective.py`), `ser-estar` (Sort) and `agreement` (Type, from `character_sheet.py`),
  `raid` (Type, the rooms and the nosotros boss). All parse with Workbench's `parseDeck`; the
  manifest lists them; `checkpoint.md` writes a deck from now on (a Python game only for what
  neither game can do). Two played from Fernando's window in headless Edge. **Live test owed:** in
  the real app.

---

## The C++ line — `cpp-lessons`

### Toolchain (the teacher's call)
**WSL Ubuntu 26.04 with GCC and Clang, `-std=c++23`, with AddressSanitizer + UndefinedBehaviorSanitizer on
by default**, plus `gdb`, `valgrind`, `objdump`/`nm`/`readelf`, CMake + Ninja. Why: learning "from
the bottom" means *seeing* what the machine does. Linux's binary tools make compiling and linking
inspectable, and the sanitizers turn silent undefined behaviour into a loud, explained crash. That
is the single most useful thing for someone coming from C#/Java, where the runtime caught all of
it. Windows already has GCC 16 (WinLibs) and VS 2022; MinGW GCC has no AddressSanitizer, and MSVC
comes later as a module ("the same code, another toolchain, another ABI"). Installed (checked
2026-12-06): GCC 15.2, Clang 21.1, gdb 17.1, valgrind 3.26, CMake 4.2, Ninja 1.13. `check.py`
calls them through `wsl -e`, with the repo at `/mnt/a/repos/cpp-lessons`.

### The teacher: Otto
An invented character, the C++ tutor's manifest `sprite: "otto"`, `role: "C++ teacher"`.
- **Look:** an older systems engineer: grey hair and a short grey beard, round wire glasses, a
  moss-green cardigan with the sleeves pushed up over a dark T-shirt, brown trousers, a tea mug.
  He's the same 16×32 as a worker, so he reads as staff, not a guest; Fernando's brim is what
  makes Fernando wider.
- **Where:** the meeting room, beside its whiteboard (a new tutor spot; settled in T1.2 so it
  leaves room for O5.7's pitch meetings).
- **Poses:** idle, he sips his tea, pushes his glasses up, and now and then studies the
  whiteboard with his head tilted. **Teaching** (his session working): drawing boxes and arrows on
  a small handheld board, a memory diagram. **Needs you**: holds the board up with a `?`. Hover:
  "Otto · C++ teacher".

### Pedagogy
**The bottom is the machine model, not the syntax.** Each module is introduced by what C#/Java did
for you that C++ won't. A first sketch of the arc (the intake session finalises it):

0. **Toolchain:** source → preprocessor → translation unit → object file → linker → executable.
   Done by hand (`g++ -E/-S/-c`, `nm`, `objdump -d`) before any build system.
1. **Memory and objects:** bytes, `sizeof`/alignment, storage duration (automatic, static,
   dynamic), the stack frame, pointers, arrays and decay, undefined behaviour shown by the sanitizers.
2. **Types:** fundamental types, integer promotion and conversions, `const`, references,
   value categories.
3. **Functions and linkage:** declarations vs definitions, headers, the one-definition rule,
   overloading, name lookup, namespaces.
4. **Lifetime and ownership:** constructors and destructors, **RAII**, rules of 0/3/5, copy vs move.
   The big contrast with garbage collection.
5. **Resources:** `unique_ptr`/`shared_ptr`, exceptions vs error codes, exception safety.
6. **Templates:** compared with C#/Java generics; then the standard library: containers,
   iterators, algorithms.
7. **Modern C++:** `constexpr`, concepts, ranges, modules.
8. **Concurrency:** threads, atomics, the memory model.
9. **Tooling in depth:** CMake, debugging, profiling, MSVC and the Windows ABI.

Nothing is skipped because it's "known from C#": the intake calibrates **pace**, not coverage.

**A lesson is three or four ~10-minute blocks** that save as they finish:
1. **Recall:** concept cards (the shared SRS, through `srs.py`) and a *predict the output / spot
   the UB* item from earlier material.
2. **Concept:** one idea, shown on real compiler output (assembly, symbols, a sanitizer report),
   not described.
3. **Exercise:** write code in `exercises/NNNN-slug/` until `tools/check.py` passes. The tests are
   given; for some exercises you write them.
4. **Explain back:** a short note in your own words in `notes/`, which the teacher checks for
   precision. A module is passed when its exercises pass and the explanations hold up.

Short = blocks 1–2 (or the next unfinished block), Standard = all (~30 min), Long = all plus a
challenge exercise, or carry on into the next lesson.

### Step C1.1 — Repo bootstrap [cpp-lessons]
- **Build:** private GitHub repo `cpp-lessons` at `A:\repos\cpp-lessons`: `plans/` (master plan,
  module plans), `state/` (`progress.json` with per-block status, `srs.json`), `lessons/`,
  `exercises/`, `notes/`, `memory/learner-log.md`, `tools/` (`srs.py`, copied and kept
  subject-neutral; `check.py`, which builds an exercise in WSL with CMake/Ninja and the sanitizers,
  runs its tests and prints the `test` shape; `dashboard.py`), `prompts/` (`intake.md`,
  `planner.md`, `lesson.md`), `.workbench/tutor.json`, `CLAUDE.md`. Workbench registers it as a project.
- **Done when:** a sample exercise fails then passes under `check.py`; `dashboard.py` prints valid
  JSON; the repo is pushed.
- **Done** (2026-12-06, `github.com/ivodchits/cpp-lessons`, private): as built, plus `support/`
  (`check.hpp`, a readable test harness printing `CHECK ok|fail name: detail`; `exercise.cmake`,
  C++23, warnings, ASan + UBSan, `exercise_test()` registering each test program with CTest).
  `check.py` builds in WSL under `~/.cache/cpp-lessons/<exercise>/<gcc|clang>` (`--cxx clang`,
  `--no-sanitize`, `--text` for people), finds the tests from `ctest --show-only=json-v1`, runs
  each with a 10 s limit, and turns a sanitizer report (its head, without the shadow map), a
  timeout or a crash into a failed result. **It always exits 0 with a result** — a failing build is
  `build: "error"`, not a command error, since Workbench treats a non-zero exit as one. Checked
  against a wrong answer, an out-of-bounds read, signed overflow, a compile error and an endless
  loop, under GCC and Clang. Otto's manifest: spot `meeting`, sprite `otto`, sessions Short /
  Lesson / Long / Open, commands `dashboard`, `due`, `grade`, `test`. The master plan is a draft
  until C1.2. **Owed:** registering the folder as a Workbench project (a click).

### Step C1.2 — Intake and the master plan [cpp-lessons]
- **Build:** a ~20-min intake session (what you've written in C++, what you think a pointer/
  reference/destructor is, how you'd find a memory bug) → `memory/learner-log.md` and the master
  plan, then the first module plan with its exercises.
- **Done when:** module 0's plan and exercises exist and lesson 1 can run.

---

## Order

S1.1 → T1.1 → T1.2 → T1.3 → T1.4 → T1.5 → S1.2 gets Spanish moving again on the new footing.
C1.1 → C1.2 can run any time in parallel: C++ lessons work in an ordinary session before the tutor
exists. Then T2.1, then T3.1, T3.2 and S1.3.

## Progress tracker

- [x] S1.1 Manifest, JSON tools, dashboard (spanish-lessons)
- [x] T1.1 The manifest and finding tutors (live test owed: with spanish-lessons' S1.1 manifest; 12 clippy errors pre-existing on base)
- [x] T1.2 Tutors in the office (live test owed: with spanish-lessons' and cpp-lessons' real manifests, S1.1, C1.1)
- [x] T1.3 Declared commands
- [x] T1.4 The classroom dashboard (live test owed)
- [x] T1.5 Card review (live test owed)
- [x] S1.2 Lessons that fit the time (spanish-lessons; a real short + standard lesson owed)
- [x] C1.1 Repo bootstrap (cpp-lessons; registering it in Workbench owed)
- [ ] C1.2 Intake and the master plan (cpp-lessons; the learner's first session with Otto)
- [x] T2.1 The C++ tutor's look and the test runner (live test owed: in the real app)
- [x] T3.1 Answer sheets (live test owed: a real practice block)
- [x] T3.2 Data-driven drill games (live test owed: decks from the Spanish repo, S1.3)
- [x] S1.3 Decks for the drill games (spanish-lessons; live test owed)
