// Typed wrapper over the Rust git inspection command (step 1.3). Used by the
// project registration flow to detect whether a picked folder is a git repo and
// what its default branch is, so the Add-Project form can prefill name + branch.

import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";

export interface RepoInfo {
  /** True when the folder contains a `.git` entry. */
  isGitRepo: boolean;
  /** Remote `origin/HEAD` branch, else the current branch; null if neither. */
  defaultBranch: string | null;
  /** Suggested project name — the folder's basename. */
  suggestedName: string | null;
}

/** Inspect a folder path for project registration. */
export function detectRepo(path: string): Promise<RepoInfo> {
  return invoke("detect_repo", { path });
}

/** A provisioned worktree (step 2.4): its on-disk path and `agent/<slug>` branch. */
export interface WorktreeResult {
  path: string;
  branch: string;
}

/**
 * Provision an isolated git worktree for an instance (design §6, step 2.4):
 * `git worktree add -b agent/<slug> <path>` from `repoRoot`. `baseDir` overrides
 * the default location (a sibling `.workbench/worktrees/`, decision 7). The branch
 * + folder are uniquified, so a repeated title never collides. Throws on git error.
 *
 * `branch` names the branch outright instead (taken as typed, only its folder is
 * uniquified); one that already exists is checked out rather than created.
 */
export function provisionWorktree(
  repoRoot: string,
  slug: string,
  baseDir?: string,
  branch?: string,
): Promise<WorktreeResult> {
  return invoke("provision_worktree", { repoRoot, slug, baseDir: baseDir ?? null, branch: branch ?? null });
}

// --- existing worktrees -----------------------------------------------------

/** One of a project's worktrees, from `git worktree list`, with its last commit. */
export interface WorktreeEntry {
  path: string;
  /** The branch checked out there; null on a detached HEAD. */
  branch: string | null;
  /** Short sha of its HEAD. */
  head: string;
  /** Subject of the HEAD commit; empty when it couldn't be read. */
  subject: string;
  /** Commit time of HEAD (epoch seconds). */
  committedAt: number | null;
  /** The project's own folder, not a linked worktree. */
  isMain: boolean;
  locked: boolean;
  /** Its folder is gone (git would prune it). */
  missing: boolean;
}

/** Every worktree of the project at `repoRoot`, its own folder first. */
/** A run's worker slot made ready for a task (autonomous plan AM2.1). */
export interface SlotResult {
  path: string;
  /** The task's branch, now checked out there. */
  branch: string;
  /** What the branch was reset to. */
  base: string;
  /** The worktree was made just now: the project's setup is still owed. */
  created: boolean;
  /** Uncommitted changes found there and kept (`git status --porcelain` lines, at
   *  most 5): it was on this very branch, so they're the task's own unfinished
   *  work, as after a requeue mid-merge. */
  kept?: string[];
}

/** Make the slot `name` (a folder under `baseDir`, else the default worktree area)
 *  ready for a task: `branch` checked out there, reset to `base` (the project
 *  checkout's branch when omitted). Made when missing; refused when it has
 *  uncommitted changes. Ignored files (builds, dependencies) stay. */
export function prepareSlot(
  repoRoot: string,
  name: string,
  branch: string,
  opts: { baseDir?: string; base?: string } = {},
): Promise<SlotResult> {
  return invoke("prepare_slot", { repoRoot, baseDir: opts.baseDir ?? null, name, branch, base: opts.base ?? null });
}

/** How a landing went (autonomous plan AM2.3). */
export interface LandResult {
  outcome: "landed" | "empty" | "behind" | "dirty" | "blocked" | "failed";
  /** The target's commit after it (short), when landed. */
  head: string | null;
  message: string;
}

/** Fast-forward `target` to a task's `branch` (checked out, clean, in one of the
 *  project's worktrees), never anything but a fast-forward; your checkout follows
 *  when it has `target` checked out. Nothing is pushed. */
/** A branch whose work hasn't reached a run's target (autonomous plan AM7.3). */
export interface UnmergedBranch {
  name: string;
  /** Its commits not in the target. */
  ahead: number;
  /** `<short sha> <subject>` of its tip. */
  last: string;
  /** Its tip's commit time, epoch seconds. */
  date: number;
}

/** What a project has unfinished in git (AM7.3): branches with commits `target`
 *  hasn't, and when each of `plans` was first committed (epoch seconds). */
export interface Unfinished {
  branches: UnmergedBranch[];
  plansAdded: Record<string, number>;
}

export function gitUnfinished(repoRoot: string, target: string, plans: string[]): Promise<Unfinished> {
  return invoke("git_unfinished", { repoRoot, target, plans });
}

export function landBranch(repoRoot: string, branch: string, target: string): Promise<LandResult> {
  return invoke("land_branch", { repoRoot, branch, target });
}

/** Fast-forward `target` to `branch`, a task's branch fetched from the machine it
 *  ran on (AM6.4): not checked out here, so only the fast-forward's rules apply. */
export function landFetched(repoRoot: string, branch: string, target: string): Promise<LandResult> {
  return invoke("land_fetched", { repoRoot, branch, target });
}

/** A branch on its way to another machine (autonomous plan AM6.4). */
export interface BranchBundle {
  branch: string;
  sha: string;
  /** The git bundle, base64; null when the other repo has the commit already. */
  data: string | null;
}

/** What became of a run's slot at its end (autonomous plan AM6.5). */
export interface SlotClear {
  path: string;
  /** `clear`: a dry run's "it would go". */
  outcome: "removed" | "clear" | "kept" | "absent";
  branch: string | null;
  /** Why it was kept. */
  why: string;
}

/** Remove a run's slot `name` (under `baseDir`, else the default worktree area)
 *  only when it's clean and everything it has out is in `target`; else it's kept,
 *  saying why. No branch is deleted. */
export function clearSlot(repoRoot: string, name: string, target: string, opts: { baseDir?: string; dryRun?: boolean } = {}): Promise<SlotClear> {
  return invoke("clear_slot", { repoRoot, baseDir: opts.baseDir ?? null, name, target, dryRun: opts.dryRun ?? false });
}

/** The commits the repo's branches and remote branches point at. */
export function gitRefHeads(repoRoot: string): Promise<string[]> {
  return invoke("git_ref_heads", { repoRoot });
}

/** A bundle of `branch` (the checkout's when null) for a repo that has `have`. */
export function gitBranchBundle(repoRoot: string, branch: string | null, have: string[]): Promise<BranchBundle> {
  return invoke("git_branch_bundle", { repoRoot, branch, have });
}

/** Point the repo's branch `into` at a bundle's branch. */
export function gitFetchBundle(repoRoot: string, bundle: BranchBundle, into: string): Promise<string> {
  return invoke("git_fetch_bundle", { repoRoot, data: bundle.data, branch: bundle.branch, sha: bundle.sha, into });
}

/** One line `gitGrep` found. */
export interface GrepHit {
  path: string;
  line: number;
  text: string;
}

/** Tracked text files' lines matching `pattern` (an extended regex; any capital
 *  makes it case-sensitive), in the git pathspecs `paths` (all files when empty). */
export function gitGrep(repoRoot: string, pattern: string, paths: string[], max: number): Promise<GrepHit[]> {
  return invoke("git_grep", { repoRoot, pattern, paths, max });
}

/** Tracked files matching the git pathspecs `paths`. */
export function gitFiles(repoRoot: string, paths: string[], max: number): Promise<string[]> {
  return invoke("git_files", { repoRoot, paths, max });
}

export function listWorktrees(repoRoot: string): Promise<WorktreeEntry[]> {
  return invoke("list_worktrees", { repoRoot });
}

/** The linked worktree of the project at `repoRoot` that `target` names (its folder
 *  or its branch). Throws for one that isn't the project's, for the project's own
 *  folder, and for one whose folder is gone. */
export function resolveWorktree(repoRoot: string, target: string): Promise<WorktreeEntry> {
  return invoke("resolve_worktree", { repoRoot, target });
}

// --- worktree post-create setup + teardown (step 2.5) -----------------------

/** Result of the optional post-create setup run for a fresh worktree (step 2.5). */
export interface SetupResult {
  /** True when nothing was configured, so no work ran. */
  skipped: boolean;
  /** `.env*` filenames copied from the repo root into the worktree. */
  copiedEnv: string[];
  /** The setup command that ran, if any. */
  command: string | null;
  /** Combined stdout+stderr of the setup command, tail-capped. */
  output: string;
  /** The command's exit code, or null if it couldn't launch / none ran. */
  exitCode: number | null;
  /** True when the command exited non-zero or failed to launch. */
  failed: boolean;
}

/**
 * Run a worktree's optional post-create steps (design §6 gotcha): copy the repo
 * root's `.env*` files and/or run `command` in the worktree. A no-op (`skipped`)
 * when nothing is configured. Never unwinds the worktree on a command failure —
 * `failed`/`output` are surfaced instead.
 */
export function runWorktreeSetup(
  repoRoot: string,
  worktreePath: string,
  command: string | null,
  copyEnv: boolean,
): Promise<SetupResult> {
  return invoke("run_worktree_setup", { repoRoot, worktreePath, command, copyEnv });
}

/** `git diff --stat`-style summary of a worktree vs its integration target. */
export interface DiffStat {
  filesChanged: number;
  insertions: number;
  deletions: number;
  /** Per-file `--stat` text, for display. */
  stat: string;
  /** The ref the diff was taken against. */
  base: string;
}

/** Read-only context the teardown dialog needs before the user picks an action. */
export interface TeardownInfo {
  /** The main repo's current branch — the merge/rebase target; null if detached. */
  targetBranch: string | null;
  diff: DiffStat;
}

/** Gather the teardown dialog's context (step 2.5): integration target + diff. */
export function worktreeTeardownInfo(
  repoRoot: string,
  worktreePath: string,
): Promise<TeardownInfo> {
  return invoke("worktree_teardown_info", { repoRoot, worktreePath });
}

/**
 * Integrate a worktree's branch into the main repo (step 2.5). `rebase` replays
 * the worktree's commits onto `targetBranch` for a linear history then
 * fast-forwards; otherwise it merges `branch` into the main repo's current branch.
 * Rejects with git's message on a conflict / dirty tree.
 */
export function integrateWorktree(
  repoRoot: string,
  worktreePath: string,
  branch: string,
  targetBranch: string,
  rebase: boolean,
): Promise<string> {
  return invoke("integrate_worktree", { repoRoot, worktreePath, branch, targetBranch, rebase });
}

/**
 * Remove a worktree and optionally its branch (step 2.5). `force` removes even
 * with uncommitted changes (the discard path); `deleteBranch` force-deletes the
 * `agent/<slug>` branch afterward.
 */
export function removeWorktree(
  repoRoot: string,
  worktreePath: string,
  branch: string | null,
  deleteBranch: boolean,
  force: boolean,
): Promise<void> {
  return invoke("remove_worktree", { repoRoot, worktreePath, branch, deleteBranch, force });
}

/**
 * Clean up a linked worktree from the Git panel: delete its folder (unlinking any
 * junction inside rather than following it), prune git's record, and force-delete
 * the branch it had out. Uncommitted work there is lost. Resolves to a summary.
 */
export function cleanupWorktree(repoRoot: string, worktreePath: string): Promise<string> {
  return invoke("cleanup_worktree", { repoRoot, worktreePath });
}

// --- diff / review (step 2.7) -----------------------------------------------

/** One changed file in an instance's diff vs its base (step 2.7). */
export interface DiffFile {
  /** Path relative to the working dir, forward-slashed — the list key/label. */
  path: string;
  /** Absolute path for the editor to read/write; null for a deleted file. */
  absPath: string | null;
  /** "added" | "modified" | "deleted" | "typechange" | "untracked". */
  status: string;
  insertions: number;
  deletions: number;
  /** True when git reports the file binary (no textual diff / inline edit). */
  binary: boolean;
  /** Moves whenever the file's change does — clears its "viewed" mark (V2). Set
   *  only by `instanceDiff`. */
  stamp?: string;
}

/** An instance's changes vs its base ref (step 2.7) — the Diff/Review summary. */
export interface InstanceDiff {
  /** The ref the diff was taken against (shown as "vs &lt;base&gt;"). */
  base: string;
  files: DiffFile[];
  filesChanged: number;
  insertions: number;
  deletions: number;
}

/**
 * List what an instance changed vs its base (step 2.7, design §5). `base` overrides
 * the auto-resolved default (a worktree diffs against the main repo's current
 * branch; a root instance against `HEAD`). Includes untracked files.
 */
export function instanceDiff(
  repoRoot: string,
  workingDir: string,
  base?: string,
): Promise<InstanceDiff> {
  return invoke("instance_diff", { repoRoot, workingDir, base: base ?? null });
}

/** One file's unified diff (step 2.7). */
export interface FileDiff {
  path: string;
  base: string;
  /** Unified-diff text — each line led by `+`/`-`/` `/`@`. Empty when binary. */
  text: string;
  binary: boolean;
  untracked: boolean;
}

/**
 * Read one file's unified diff against `base` (step 2.7). Untracked files have no
 * base version, so pass `untracked: true` to get an all-added synthesis from disk.
 */
export function instanceFileDiff(
  workingDir: string,
  base: string,
  path: string,
  untracked: boolean,
): Promise<FileDiff> {
  return invoke("instance_file_diff", { workingDir, base, path, untracked });
}

/** Both sides of one file, for the review panel's merge view (step V1). */
export interface FileVersions {
  path: string;
  base: string;
  /** The file at `base`; null when it didn't exist there (added, untracked). */
  original: string | null;
  /** The working-tree file; null when it is gone (deleted). */
  current: string | null;
  /** Either side isn't text — both texts are null. */
  binary: boolean;
  /** Either side is too big for the merge view — both texts are null; show the
   *  unified diff instead. */
  tooLarge: boolean;
  /** The working-tree file uses CRLF; a save writes CRLF back. */
  crlf: boolean;
}

/** Read one file at `base` and on disk in one call (step V1). */
export function instanceFileVersions(
  workingDir: string,
  base: string,
  path: string,
  untracked: boolean,
): Promise<FileVersions> {
  return invoke("instance_file_versions", { workingDir, base, path, untracked });
}

// --- git panel (step 3.11) --------------------------------------------------
// Project-scoped repo lens: history, branches, working tree, stash, remotes.
// Reads each run a single batched git command; writes shell out. The UI gates
// the destructive ones (branch -D, discard, clean, force-push) behind a confirm.

/** One commit in the history view (step 3.11). */
export interface Commit {
  sha: string;
  short: string;
  subject: string;
  author: string;
  /** Author date, epoch seconds. */
  date: number;
  /** Parent SHAs (≥2 ⇒ a merge). */
  parents: string[];
  /** Ref decorations (branch tips, tags), e.g. `main`, `tag: v1`. */
  refs: string[];
}

/**
 * Which slice of history to read (G7). Every field becomes a `git log` argument,
 * so a search is a search of the *repo* — not of the 200 commits the panel
 * happened to have fetched.
 */
export interface LogQuery {
  /** Default 200, hard-capped at 2000. */
  limit?: number;
  /** Commits to skip — the *load more* cursor. */
  skip?: number;
  /** A branch / tag / SHA, the literal `--all`, or omitted for HEAD. */
  reference?: string | null;
  /** Message text. Matched literally and case-insensitively. */
  search?: string | null;
  author?: string | null;
  /** Only commits touching this path. */
  path?: string | null;
  /** git's own date parser — `2 weeks ago` works as well as a date. */
  since?: string | null;
  until?: string | null;
}

/** History for the project's repo (newest first), filtered and paged by `query`. */
export function gitLog(repoRoot: string, query?: LogQuery): Promise<Commit[]> {
  return invoke("git_log", { repoRoot, query: query ?? null });
}

/** One local branch with its upstream tracking (step 3.11). */
export interface Branch {
  name: string;
  upstream: string | null;
  ahead: number;
  behind: number;
  isHead: boolean;
  /** Branch tip short SHA. */
  short: string;
  /** The tip commit's subject (G4). */
  subject: string;
  /** The tip's committer date, epoch seconds (G4); 0 when unknown. */
  date: number;
  /** Path of *another* worktree holding this branch (G4) — git won't let it be
   *  checked out here while that's true. Null when it's free. */
  worktree: string | null;
  /** That worktree is the project's own folder (seen from a linked one) — it's
   *  never offered for cleanup. */
  worktreeMain: boolean;
}

/** The project's branches: locals (with ahead/behind), current, and remotes. */
export interface Branches {
  current: string | null;
  detached: boolean;
  local: Branch[];
  /** Remote-tracking branch names, e.g. `origin/main`. */
  remote: string[];
  /** Configured remote *names* (G4) — what `remote` is grouped by. */
  remotes: string[];
}

export function gitBranches(repoRoot: string): Promise<Branches> {
  return invoke("git_branches", { repoRoot });
}

/** One working-tree status entry — the porcelain `XY` pair (step 3.11). */
export interface StatusEntry {
  path: string;
  /** Staged (index) status char: `M`/`A`/`D`/`R`/`C`/`U`/`?`/` `. */
  index: string;
  /** Unstaged (worktree) status char. */
  worktree: string;
  untracked: boolean;
  /** Unmerged (G6) — `UU`/`AA`/`DD`/`AU`/`UA`/`DU`/`UD`. Its own group in the
   *  panel: it belongs to neither the staged nor the unstaged side. */
  conflicted: boolean;
}

export function gitStatusEntries(repoRoot: string): Promise<StatusEntry[]> {
  return invoke("git_status_entries", { repoRoot });
}

/** One stash entry: its ref (`stash@{0}`) and description (step 3.11). */
export interface Stash {
  reference: string;
  message: string;
}

export function gitStashList(repoRoot: string): Promise<Stash[]> {
  return invoke("git_stash_list", { repoRoot });
}

/** The files a commit changed (reuses the DiffFile shape; `absPath` is null —
 *  historical content isn't inline-editable). */
export function gitCommitFiles(repoRoot: string, sha: string): Promise<DiffFile[]> {
  return invoke("git_commit_files", { repoRoot, sha });
}

/** One file's unified diff within a commit (step 3.11). */
export function gitCommitFileDiff(repoRoot: string, sha: string, path: string): Promise<FileDiff> {
  return invoke("git_commit_file_diff", { repoRoot, sha, path });
}

// --- write paths ------------------------------------------------------------

/** Check out a branch/tag/commit. Rejects with git's message on a dirty tree. */
export function gitCheckout(repoRoot: string, reference: string): Promise<string> {
  return invoke("git_checkout", { repoRoot, reference });
}

/** Create a branch, optionally from `startPoint` and optionally checking it out. */
export function gitCreateBranch(
  repoRoot: string,
  name: string,
  startPoint: string | null,
  checkout: boolean,
): Promise<string> {
  return invoke("git_create_branch", { repoRoot, name, startPoint, checkout });
}

/** Rename a branch. */
export function gitRenameBranch(repoRoot: string, oldName: string, newName: string): Promise<string> {
  return invoke("git_rename_branch", { repoRoot, old: oldName, new: newName });
}

/** Delete a branch. `force` (`-D`) drops unmerged work — gate behind a confirm. */
export function gitDeleteBranch(repoRoot: string, name: string, force: boolean): Promise<string> {
  return invoke("git_delete_branch", { repoRoot, name, force });
}

/** Stage paths (`git add`). */
export function gitStage(repoRoot: string, paths: string[]): Promise<string> {
  return invoke("git_stage", { repoRoot, paths });
}

/** Unstage paths (`git restore --staged`). */
export function gitUnstage(repoRoot: string, paths: string[]): Promise<string> {
  return invoke("git_unstage", { repoRoot, paths });
}

/** Discard tracked changes to paths (revert to HEAD). Destructive. */
export function gitDiscard(repoRoot: string, paths: string[]): Promise<string> {
  return invoke("git_discard", { repoRoot, paths });
}

/** Remove untracked files/dirs at paths (`git clean -fd`). Destructive. */
export function gitClean(repoRoot: string, paths: string[]): Promise<string> {
  return invoke("git_clean", { repoRoot, paths });
}

/** Stash the working tree, optionally including untracked files + a message. */
export function gitStashPush(
  repoRoot: string,
  message: string | null,
  includeUntracked: boolean,
): Promise<string> {
  return invoke("git_stash_push", { repoRoot, message, includeUntracked });
}

/** Pop a stash back onto the working tree. */
export function gitStashPop(repoRoot: string, reference: string): Promise<string> {
  return invoke("git_stash_pop", { repoRoot, reference });
}

/** Drop a stash without applying it. Destructive. */
export function gitStashDrop(repoRoot: string, reference: string): Promise<string> {
  return invoke("git_stash_drop", { repoRoot, reference });
}

/** Apply a stash but keep it in the list (G3) — the non-destructive `pop`. */
export function gitStashApply(repoRoot: string, reference: string): Promise<string> {
  return invoke("git_stash_apply", { repoRoot, reference });
}

/** One stash's patch, for reading before you pop/apply/drop it (G3). Untracked
 *  files stashed alongside aren't included — see the backend's note. */
export function gitStashShow(repoRoot: string, reference: string): Promise<string> {
  return invoke("git_stash_show", { repoRoot, reference });
}

/** Branch off a stash and apply it there (G3). Moves HEAD. */
export function gitStashBranch(
  repoRoot: string,
  name: string,
  reference: string,
): Promise<string> {
  return invoke("git_stash_branch", { repoRoot, name, reference });
}

/** Append patterns to the repo's `.gitignore` (G3), creating it if absent and
 *  skipping any it already lists. Resolves with a summary for the notice line. */
export function gitIgnoreAdd(repoRoot: string, patterns: string[]): Promise<string> {
  return invoke("git_ignore_add", { repoRoot, patterns });
}

/** The repo's `origin` URL, or null (fleet plan F3.2). */
export function gitOriginUrl(repoRoot: string): Promise<string | null> {
  return invoke("git_origin_url", { repoRoot });
}

/** Fetch from a remote (default `origin`), pruning deleted remote branches. */
export function gitFetch(repoRoot: string, remote?: string): Promise<string> {
  return invoke("git_fetch", { repoRoot, remote: remote ?? null });
}

/** Pull the current branch. Rejects with git's message on conflict. */
export function gitPull(repoRoot: string): Promise<string> {
  return invoke("git_pull", { repoRoot });
}

/**
 * Push the current branch. Never auto-pushes; `force` uses `--force-with-lease`.
 * `setUpstream` is the *publish* path for a branch with no upstream — `push -u`
 * against `remote` (default `origin`, else the first configured remote) and
 * `branch` (default the checked-out branch). Without it, pushing an unpublished
 * branch just fails.
 */
export function gitPush(
  repoRoot: string,
  force: boolean,
  setUpstream = false,
  remote: string | null = null,
  branch: string | null = null,
): Promise<string> {
  return invoke("git_push", { repoRoot, force, setUpstream, remote, branch });
}

// --- commit composer (G1) ---------------------------------------------------

/** Modifiers for `gitCommit` — all default to off. */
export interface CommitOptions {
  /** Rewrite HEAD's commit instead of adding one. Needs a force-push if pushed. */
  amend?: boolean;
  /** Append a `Signed-off-by` trailer. */
  signoff?: boolean;
  /** Permit a commit that changes nothing. */
  allowEmpty?: boolean;
  /** `commit -a`: also take every *tracked* modification (never untracked files). */
  stageAll?: boolean;
}

/**
 * Commit the index (G1). The message goes to git verbatim via `-m`, so no editor
 * ever opens; hooks still run. Rejects with git's own message when nothing is
 * staged, the identity is unconfigured, or a hook fails. Resolves to the new
 * commit's short SHA.
 */
export function gitCommit(
  repoRoot: string,
  message: string,
  opts: CommitOptions = {},
): Promise<string> {
  return invoke("git_commit", {
    repoRoot,
    message,
    amend: opts.amend ?? false,
    signoff: opts.signoff ?? false,
    allowEmpty: opts.allowEmpty ?? false,
    stageAll: opts.stageAll ?? false,
  });
}

/** HEAD's commit (G1) — the amend prefill plus its published state. */
export interface HeadCommit {
  sha: string;
  short: string;
  /** Full message: subject, blank line, body. */
  message: string;
  /** The first line. */
  subject: string;
  /** Everything past the subject's blank separator; `""` when there's no body. */
  body: string;
  upstream: string | null;
  /** HEAD is already in its upstream — amending it rewrites published history. */
  pushed: boolean;
}

/** Read HEAD's commit; null in a repo with no commits yet (G1). */
export function gitHeadCommit(repoRoot: string): Promise<HeadCommit | null> {
  return invoke("git_head_commit", { repoRoot });
}

// --- branch operations (G4) -------------------------------------------------
// Each of these can fail *informatively* — a conflicting merge is an outcome, not
// a broken call — so they reject with git's whole message (stdout included, which
// is where the CONFLICT lines are), for the panel to show in full rather than
// truncate into its one-line banner.

/** How a merge should be shaped. */
export type MergeMode =
  /** Fast-forward when possible, merge commit otherwise. */
  | "merge"
  /** Always record a merge commit. */
  | "noFf"
  /** Apply and stage the changes without committing. */
  | "squash"
  /** Only advance if the current branch is a strict ancestor; refuse otherwise. */
  | "ffOnly";

/** Merge a branch/ref into the current branch (G4). Rejects with git's full
 *  output on conflict, leaving the tree mid-merge for `gitMergeAbort`. */
export function gitMerge(repoRoot: string, reference: string, mode: MergeMode): Promise<string> {
  return invoke("git_merge", { repoRoot, reference, mode });
}

/** Abandon a conflicted merge and restore the pre-merge state (G4). */
export function gitMergeAbort(repoRoot: string): Promise<string> {
  return invoke("git_merge_abort", { repoRoot });
}

/** Rebase the current branch onto another ref (G4). Never interactive. */
export function gitRebase(repoRoot: string, onto: string): Promise<string> {
  return invoke("git_rebase", { repoRoot, onto });
}

/** Drive a stopped rebase (G4). */
export function gitRebaseControl(
  repoRoot: string,
  action: "continue" | "skip" | "abort",
): Promise<string> {
  return invoke("git_rebase_control", { repoRoot, action });
}

/** Set a branch's upstream, or clear it with `null` (G4). Config only — nothing
 *  is fetched, pushed, or moved. */
export function gitSetUpstream(
  repoRoot: string,
  branch: string,
  upstream: string | null,
): Promise<string> {
  return invoke("git_set_upstream", { repoRoot, branch, upstream });
}

/** Delete a branch on the remote (G4). Destructive — gate behind a confirm. */
export function gitDeleteRemoteBranch(
  repoRoot: string,
  remote: string,
  branch: string,
): Promise<string> {
  return invoke("git_delete_remote_branch", { repoRoot, remote, branch });
}

/** Whether the repo is mid-operation (G4; G6 extends it with conflict detail). */
export interface RepoState {
  /** `merge` / `rebase` / `cherry-pick` / `revert`, or null when idle. */
  operation: string | null;
}

/** Detect a half-finished merge / rebase / cherry-pick / revert (G4). */
export function gitRepoState(repoRoot: string): Promise<RepoState> {
  return invoke("git_repo_state", { repoRoot });
}

// --- working tree: one side at a time + hunk staging (G5) -------------------
// The working-tree tab reads the staged and unstaged sides *separately* rather
// than one combined `diff HEAD`, because a hunk is only applyable against the
// side it was cut from: staging one means feeding it back to the index, which
// has to be the side the diff's old half describes.

/**
 * One file's diff for a single side (G5): `staged` reads HEAD → index, otherwise
 * index → working tree. `untracked` files have no side, so they come back as the
 * same all-added synthesis the review panel shows (and can't be applied from).
 */
export function gitFileDiff(
  repoRoot: string,
  path: string,
  staged: boolean,
  untracked: boolean,
): Promise<FileDiff> {
  return invoke("git_file_diff", { repoRoot, path, staged, untracked });
}

/**
 * Apply a patch built from selected hunks (G5) — `git apply` over stdin.
 *
 * | intent | `cached` | `reverse` |
 * |---|---|---|
 * | stage a hunk | true | false |
 * | unstage a hunk | true | true |
 * | discard a hunk | false | true |
 *
 * Rejects with git's own message (which names the patch line it failed on) when
 * the file moved between the read and the click.
 */
export function gitApplyPatch(
  repoRoot: string,
  patch: string,
  cached: boolean,
  reverse: boolean,
): Promise<string> {
  return invoke("git_apply_patch", { repoRoot, patch, cached, reverse });
}

// --- merge conflicts (G6) ---------------------------------------------------

/**
 * Resolve conflicted files by taking one side of the merge whole (G6).
 *
 * `ours` is stage 2 (the branch you're on), `theirs` stage 3 (the one coming in).
 * Where the chosen side *deleted* the file it has no stage at all, and taking it
 * means the deletion — the backend splits the batch accordingly rather than
 * failing, which is what `git checkout --theirs` alone would do.
 *
 * Marking a file resolved without picking a side is just `gitStage` — `git add`
 * on an unmerged path is what clears it.
 */
export function gitResolve(
  repoRoot: string,
  paths: string[],
  side: "ours" | "theirs",
): Promise<string> {
  return invoke("git_resolve", { repoRoot, paths, side });
}

// --- history parity (G7) ----------------------------------------------------
// The reads a history browser needs beyond a list of subjects, plus the four ops
// that rewrite where a branch points or what's on it. Like G4's, the rewrite ops
// reject with git's *whole* output — a conflicting cherry-pick or revert is an
// outcome, and which files conflicted is never the first line.

/** One commit in full (G7) — the detail pane's read. */
export interface CommitDetail {
  sha: string;
  short: string;
  subject: string;
  /** Everything past the subject's blank separator; `""` when there's no body. */
  body: string;
  author: string;
  authorEmail: string;
  /** Author date, epoch seconds — when the work was written. */
  authorDate: number;
  committer: string;
  committerEmail: string;
  /** Committer date, epoch seconds — when it last landed. A rebase or amend moves
   *  this and leaves the author date alone. */
  committerDate: number;
  parents: string[];
  refs: string[];
}

/** Read one commit in full (G7): body, both identities, parents, decorations. */
export function gitCommitDetail(repoRoot: string, sha: string): Promise<CommitDetail> {
  return invoke("git_commit_detail", { repoRoot, sha });
}

/** The log for a single path (G7). Uses `--follow`, so it tracks the file back
 *  through renames — which is why it isn't `gitLog` with a path filter. */
export function gitFileHistory(
  repoRoot: string,
  path: string,
  limit?: number,
): Promise<Commit[]> {
  return invoke("git_file_history", { repoRoot, path, limit: limit ?? null });
}

/** The files changed between two points (G7). `to === null` means the working
 *  tree — "compare with working tree". */
export function gitRangeFiles(
  repoRoot: string,
  from: string,
  to: string | null,
): Promise<DiffFile[]> {
  return invoke("git_range_files", { repoRoot, from, to });
}

/** One file's diff between two points (G7). */
export function gitRangeFileDiff(
  repoRoot: string,
  from: string,
  to: string | null,
  path: string,
): Promise<FileDiff> {
  return invoke("git_range_file_diff", { repoRoot, from, to, path });
}

/** One tag (G7) — absent from the model until now; a tagged commit only ever
 *  showed up as a `tag: v1` decoration on a log row. */
export interface Tag {
  name: string;
  /** The *commit* it resolves to, short — dereferenced for an annotated tag. */
  short: string;
  /** The commit's subject. */
  subject: string;
  /** Tagger date for an annotated tag, commit date for a lightweight one. */
  date: number;
  annotated: boolean;
  /** The annotation's subject; `""` for a lightweight tag. */
  message: string;
}

/** Every tag in the repo, newest first (G7). */
export function gitTags(repoRoot: string): Promise<Tag[]> {
  return invoke("git_tags", { repoRoot });
}

/** Create a tag (G7). With a `message` it's annotated; without, lightweight. */
export function gitTagCreate(
  repoRoot: string,
  name: string,
  reference: string | null,
  message: string | null,
): Promise<string> {
  return invoke("git_tag_create", { repoRoot, name, reference, message });
}

/** Delete a tag locally (G7). The remote's copy, if any, stays. */
export function gitTagDelete(repoRoot: string, name: string): Promise<string> {
  return invoke("git_tag_delete", { repoRoot, name });
}

/** Apply a commit's inverse (G7). `noCommit` stages it without committing. */
export function gitRevert(repoRoot: string, sha: string, noCommit = false): Promise<string> {
  return invoke("git_revert", { repoRoot, sha, noCommit });
}

/** Apply a commit onto the current branch (G7). `noCommit` stops at the index. */
export function gitCherryPick(repoRoot: string, sha: string, noCommit = false): Promise<string> {
  return invoke("git_cherry_pick", { repoRoot, sha, noCommit });
}

/** Drive a stopped cherry-pick or revert (G7) — `gitRebaseControl`'s pair. */
export function gitSequencerControl(
  repoRoot: string,
  operation: "cherry-pick" | "revert",
  action: "continue" | "skip" | "abort",
): Promise<string> {
  return invoke("git_sequencer_control", { repoRoot, operation, action });
}

/**
 * Move the current branch to `reference` (G7).
 *
 * | mode | tip | index | working tree |
 * |---|---|---|---|
 * | `soft` | moved | kept | kept |
 * | `mixed` | moved | reset | kept |
 * | `hard` | moved | reset | **reset — uncommitted work is destroyed** |
 */
export function gitReset(
  repoRoot: string,
  reference: string,
  mode: "soft" | "mixed" | "hard",
): Promise<string> {
  return invoke("git_reset", { repoRoot, reference, mode });
}

// --- freshness and robustness (G8) -------------------------------------------

/**
 * Which slices of the panel's state a change invalidated. The backend's watcher
 * speaks this vocabulary and so does the panel's own targeted refresh, so a
 * write and a filesystem event can be handled by exactly the same code path.
 */
export type GitSlice = "status" | "refs" | "history" | "state" | "stashes" | "tags";

/** Everything — the shape a caller passes when it genuinely doesn't know. */
export const ALL_SLICES: GitSlice[] = ["status", "refs", "history", "state", "stashes", "tags"];

/** What changed under a watched repo. */
export interface GitChanged {
  /** The repo root exactly as it was passed to `gitWatchStart`. */
  repoRoot: string;
  slices: GitSlice[];
}

/**
 * Start watching a repo for outside changes (G8). Reference-counted per root, so
 * two panels on one repo share a watch and each must call `gitWatchStop`.
 *
 * Rejects when the path can't be watched; treat that as "no auto-refresh here"
 * rather than an error worth showing — manual refresh still works.
 */
export function gitWatchStart(repoRoot: string): Promise<void> {
  return invoke("git_watch_start", { repoRoot });
}

/** Drop this panel's reference to a repo's watch. */
export function gitWatchStop(repoRoot: string): Promise<void> {
  return invoke("git_watch_stop", { repoRoot });
}

/** Subscribe to watcher notifications. Returns an unlisten function. */
export function onGitChanged(cb: (change: GitChanged) => void): Promise<UnlistenFn> {
  return listen<GitChanged>("git-changed", (event) => cb(event.payload));
}

/**
 * Kill the in-flight fetch/pull/push for a repo (G8). Resolves with how many
 * processes were signalled — zero means it had already finished, which is a race
 * worth reporting calmly rather than as a failure.
 */
export function gitCancel(repoRoot: string): Promise<number> {
  return invoke("git_cancel", { repoRoot });
}

/** One git invocation, as the panel's scrollback shows it (G8). */
export interface GitCommandRecord {
  /** Monotonic id — stable React key, and how "new since last look" is decided. */
  id: number;
  repo: string;
  /** The command as run, e.g. `git push --force-with-lease`. */
  argv: string;
  ok: boolean;
  /** Wall-clock duration in milliseconds. */
  ms: number;
  /** Combined output, tail-capped. Empty for a quiet success. */
  output: string;
}

/** The recent git commands run against a repo, oldest first (G8). */
export function gitCommandLog(repoRoot: string): Promise<GitCommandRecord[]> {
  return invoke("git_command_log", { repoRoot });
}

// --- repo cleanup (efficiency plan G2) ---------------------------------------

/** A branch that could go: `merged` into the default branch (ticked), or `gone`
 *  (its upstream was deleted: unticked, with the commits that would be lost). */
export interface CleanupBranch {
  name: string;
  reason: "merged" | "gone";
  ticked: boolean;
  short: string;
  subject: string;
  date: number;
  lost: string[];
  lostCount: number;
}

/** A worktree that could go: `landed` (nothing the default branch hasn't),
 *  `missing` (its folder is gone already) or `temp` (in a temp folder, with work). */
export interface CleanupWorktree {
  path: string;
  branch: string | null;
  reason: "landed" | "missing" | "temp";
  ticked: boolean;
  /** Its branch goes too: everything on it is merged. */
  withBranch: boolean;
  /** A detached HEAD's commits that would go with the folder. */
  lost: string[];
  lostCount: number;
  /** Commits on its branch the default branch hasn't (they stay on the branch). */
  unlanded: number;
}

export interface CleanupScan {
  base: string;
  branches: CleanupBranch[];
  worktrees: CleanupWorktree[];
  unpushed: { branch: string; ahead: number; upstream: string | null }[];
  stashes: { reference: string; message: string; date: number }[];
  /** Removed in the last 30 days, newest first. */
  removed: { name: string; sha: string; at: number }[];
}

export interface CleanupDone {
  done: string[];
  failed: string[];
}

/** What could be cleaned up; `inUse` are folders sessions work in (left out). */
export function gitCleanupScan(repoRoot: string, inUse: string[]): Promise<CleanupScan> {
  return invoke("git_cleanup_scan", { repoRoot, inUse });
}

/** Remove what's named, if a fresh scan still offers it. */
export function gitCleanupApply(repoRoot: string, inUse: string[], branches: string[], worktrees: string[]): Promise<CleanupDone> {
  return invoke("git_cleanup_apply", { repoRoot, inUse, branches, worktrees });
}

/** Bring back a branch removed in the last 30 days. */
export function gitCleanupRestore(repoRoot: string, name: string): Promise<string> {
  return invoke("git_cleanup_restore", { repoRoot, name });
}

// ── the churn guard (efficiency plan G1, `git/noise.rs`) ──

/** A changed file that matches the project's noise patterns. */
export interface NoiseFile {
  path: string;
  untracked: boolean;
  /** Lines added and removed; null for a binary or untracked file. */
  added: number | null;
  removed: number | null;
  /** Bytes before (the index's) and now. */
  before: number | null;
  after: number | null;
  lfs: boolean;
  /** Why it isn't counted as noise: "staged", "edited in a session". */
  held?: string;
}

export interface NoiseScan {
  patterns: string[];
  /** The project's `noise` note exists. */
  hasNote: boolean;
  noise: NoiseFile[];
  held: NoiseFile[];
  /** Changed files that aren't noise. */
  others: number;
}

/** Restored files, kept 14 days to be brought back. */
export interface NoiseSaved {
  id: string;
  repo: string;
  at: number;
  files: NoiseFile[];
}

/** The working tree sorted by the project's patterns; `edited`: files a tool call
 *  in an open session edited (held, not noise). */
export function gitNoiseScan(repoRoot: string, projectId: string, edited: string[]): Promise<NoiseScan> {
  return invoke("git_noise_scan", { repoRoot, projectId, edited });
}

/** Restore `paths` (those a fresh scan still calls noise), saved first. */
export function gitNoiseRestore(repoRoot: string, projectId: string, paths: string[], edited: string[]): Promise<NoiseSaved> {
  return invoke("git_noise_restore", { repoRoot, projectId, paths, edited });
}

export function gitNoiseSaved(repoRoot: string): Promise<NoiseSaved[]> {
  return invoke("git_noise_saved", { repoRoot });
}

export function gitNoiseBringBack(id: string): Promise<NoiseSaved> {
  return invoke("git_noise_bring_back", { id });
}

/** The stashes that hold only noise. */
export function gitNoiseStashes(repoRoot: string, projectId: string): Promise<string[]> {
  return invoke("git_noise_stashes", { repoRoot, projectId });
}

/** Make the project's `noise` note if it has none; its id. */
export function gitNoiseSetup(repoRoot: string, projectId: string): Promise<string> {
  return invoke("git_noise_setup", { repoRoot, projectId });
}
