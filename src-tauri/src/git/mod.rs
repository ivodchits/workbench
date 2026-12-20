//! Git inspection (step 1.3) + worktree provisioning (step 2.4).
//!
//! Started as just enough git to support project registration: given a folder the
//! user picked, report whether it's a git repo and what its default branch is, plus
//! a suggested project name (the folder's basename). Step 2.4 adds the other half of
//! design §6 / decision 5/7: provisioning an isolated git worktree on its own
//! `agent/<slug>` branch when an instance flips its worktree toggle on.
//!
//! We shell out to `git` (design §9: "git2 or shell-out") rather than pull in
//! libgit2 — repo detection works from the `.git` entry alone, and `git worktree
//! add` is a single, well-trodden command — so a missing or broken `git` binary
//! degrades to "no branch detected" / a clear provisioning error instead of
//! failing the whole flow.

use std::path::{Path, PathBuf};
use std::process::Command;

use serde::{Deserialize, Serialize};

pub mod cleanup;
pub mod noise;
pub(crate) mod run;
mod watch;

use run::Spec;

/// What `detect_repo` learns about a candidate project folder.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RepoInfo {
    /// True when the folder contains a `.git` entry (directory, or a file for
    /// linked worktrees/submodules).
    pub is_git_repo: bool,
    /// The repo's default branch — the remote's `origin/HEAD` if known, else the
    /// currently checked-out branch. `None` for non-repos or a detached HEAD.
    pub default_branch: Option<String>,
    /// Suggested project name: the folder's file name.
    pub suggested_name: Option<String>,
}

/// Inspect `path` for project registration (the folder picker hands us a path).
#[tauri::command]
pub fn detect_repo(path: String) -> Result<RepoInfo, String> {
    let p = Path::new(&path);
    if !p.is_dir() {
        return Err(format!("not a directory: {path}"));
    }
    let suggested_name = p
        .file_name()
        .and_then(|s| s.to_str())
        .map(str::to_owned);
    let is_git_repo = p.join(".git").exists();
    let default_branch = if is_git_repo {
        detect_default_branch(p)
    } else {
        None
    };
    Ok(RepoInfo {
        is_git_repo,
        default_branch,
        suggested_name,
    })
}

/// Prefer the remote's default branch (`origin/HEAD`); fall back to the current
/// branch. A detached HEAD reports `"HEAD"`, which we treat as "no branch".
fn detect_default_branch(path: &Path) -> Option<String> {
    if let Some(remote_head) =
        git_output(path, &["symbolic-ref", "--short", "refs/remotes/origin/HEAD"])
    {
        // e.g. "origin/main" -> "main"
        let branch = remote_head
            .rsplit('/')
            .next()
            .unwrap_or(&remote_head)
            .to_owned();
        if !branch.is_empty() {
            return Some(branch);
        }
    }
    git_output(path, &["rev-parse", "--abbrev-ref", "HEAD"]).filter(|b| b != "HEAD")
}

/// Run `git -C <path> <args>` and return trimmed stdout on success, or `None` if
/// git is missing, errors, or prints nothing. Goes through `run::exec` (G8), so
/// it inherits the no-prompt environment, the deadline, and the scrollback — and
/// on Windows the suppressed console window that spawning git would otherwise
/// flash.
fn git_output(path: &Path, args: &[&str]) -> Option<String> {
    let out = run::exec(path, Spec::local(args)).ok()?;
    if !out.ok {
        return None;
    }
    let s = out.stdout.trim().to_owned();
    if s.is_empty() {
        None
    } else {
        Some(s)
    }
}

// ---------------------------------------------------------------------------
// Worktree provisioning (step 2.4) — design §6, decisions 5 & 7.
// ---------------------------------------------------------------------------

/// The worktree created for an instance: where it lives on disk and the branch it
/// was checked out on. The frontend points the instance's working dir at `path`
/// and relaunches `claude` there (design §6, step 2.4).
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorktreeResult {
    pub path: String,
    pub branch: String,
}

/// Provision an isolated worktree for an instance whose worktree toggle just went
/// on (design §6). Runs `git worktree add -b agent/<slug> <path>` from `repo_root`,
/// placing the worktree under `base_dir` (when given) or — per decision 7 — a
/// sibling `.workbench/worktrees/` next to the repo. The branch and folder name are
/// uniquified so re-using a title (or two projects sharing a sibling area) never
/// collides. Teardown/merge is the next step (2.5); this only creates.
///
/// `branch` names the branch outright instead (the user typed one): it isn't
/// uniquified, only its folder is. A branch that already exists is checked out in
/// the new worktree rather than created; git refuses one checked out elsewhere.
#[tauri::command]
pub fn provision_worktree(
    repo_root: String,
    slug: String,
    base_dir: Option<String>,
    branch: Option<String>,
) -> Result<WorktreeResult, String> {
    let root = Path::new(&repo_root);
    if !root.join(".git").exists() {
        return Err(format!("not a git repository: {repo_root}"));
    }

    let base = match base_dir.map(|s| s.trim().to_owned()).filter(|s| !s.is_empty()) {
        Some(b) => PathBuf::from(b),
        None => default_worktree_base(root),
    };

    let named = branch.map(|b| b.trim().to_owned()).filter(|b| !b.is_empty());
    let (branch, path, existing) = match named {
        Some(b) => {
            let b = b.strip_prefix("refs/heads/").unwrap_or(&b).to_owned();
            if git_run(root, &["check-ref-format", "--branch", &b]).is_err() {
                return Err(format!("'{b}' isn't a valid branch name"));
            }
            let folder = sanitize_slug(b.strip_prefix("agent/").unwrap_or(&b));
            let path = unique_dir(&base, &folder)?;
            let existing = branch_exists(root, &b);
            (b, path, existing)
        }
        None => {
            let (b, p) = unique_worktree(root, &base, &sanitize_slug(&slug))?;
            (b, p, false)
        }
    };

    std::fs::create_dir_all(&base)
        .map_err(|e| format!("could not create worktree dir {}: {e}", base.display()))?;

    let path_str = path.to_string_lossy().into_owned();
    if existing {
        git_run(root, &["worktree", "add", &path_str, &branch])?;
    } else {
        // Options before the path: the canonical `git worktree add -b <branch> <path>`
        // form, which creates `branch` off the repo's current HEAD.
        git_run(root, &["worktree", "add", "-b", &branch, &path_str])?;
    }

    // If the worktree area lives inside the repo, keep `git status` clean by adding
    // it to the repo's *local* excludes (not the committed `.gitignore`).
    ensure_excluded(root, &base);

    Ok(WorktreeResult {
        path: path_str,
        branch,
    })
}

/// Decision 7's default location: a `.workbench/worktrees/` dir sitting next to the
/// repo (its parent), so worktrees never clutter the repo's own working tree. Falls
/// back to inside the repo when it has no parent (e.g. a drive root).
fn default_worktree_base(root: &Path) -> PathBuf {
    let anchor = root.parent().unwrap_or(root);
    anchor.join(".workbench").join("worktrees")
}

/// Slugify an instance title into a branch/dir-safe token: lowercase, runs of
/// non-alphanumeric chars collapse to a single `-`, edges trimmed. Empty input
/// (or all-punctuation) falls back to `agent` so we always have a usable name.
fn sanitize_slug(raw: &str) -> String {
    let mut out = String::new();
    let mut prev_dash = false;
    for ch in raw.trim().chars() {
        let c = ch.to_ascii_lowercase();
        if c.is_ascii_alphanumeric() || c == '_' {
            out.push(c);
            prev_dash = false;
        } else if !out.is_empty() && !prev_dash {
            out.push('-');
            prev_dash = true;
        }
    }
    let trimmed = out.trim_matches('-');
    if trimmed.is_empty() {
        "agent".to_owned()
    } else {
        trimmed.to_owned()
    }
}

/// Find a free `(branch, path)` pair for `slug`: try `slug`, then `slug-2`,
/// `slug-3`, … until both the `agent/<n>` branch is absent and the target dir
/// doesn't already exist. Bounded so a pathological repo can't spin forever.
fn unique_worktree(root: &Path, base: &Path, slug: &str) -> Result<(String, PathBuf), String> {
    for n in 1..=100 {
        let name = if n == 1 {
            slug.to_owned()
        } else {
            format!("{slug}-{n}")
        };
        let branch = format!("agent/{name}");
        let path = base.join(&name);
        if !branch_exists(root, &branch) && !path.exists() {
            return Ok((branch, path));
        }
    }
    Err(format!("could not find a free worktree name for '{slug}'"))
}

/// A folder under `base` for `name` that doesn't exist yet: `name`, `name-2`, …
fn unique_dir(base: &Path, name: &str) -> Result<PathBuf, String> {
    (1..=100)
        .map(|n| if n == 1 { base.join(name) } else { base.join(format!("{name}-{n}")) })
        .find(|p| !p.exists())
        .ok_or_else(|| format!("could not find a free worktree folder for '{name}'"))
}

/// True when `branch` already exists in `root` (local ref). Uses `show-ref
/// --verify --quiet`, which exits 0 only when the ref resolves.
fn branch_exists(root: &Path, branch: &str) -> bool {
    git_run(root, &["show-ref", "--verify", "--quiet", &format!("refs/heads/{branch}")]).is_ok()
}

/// When the worktree base lives inside the repo, add it to `.git/info/exclude`
/// (the repo's *local*, uncommitted ignore list) so its dirs don't show up as
/// untracked noise. Best-effort and idempotent; a no-op for the default sibling
/// location (outside the repo) and for linked worktrees (`.git` is a file).
fn ensure_excluded(root: &Path, base: &Path) {
    let rel = match base.strip_prefix(root) {
        Ok(r) => r.to_string_lossy().replace('\\', "/"),
        Err(_) => return, // outside the repo — nothing to ignore
    };
    let rel = rel.trim_matches('/');
    if rel.is_empty() {
        return;
    }
    let git_dir = root.join(".git");
    if !git_dir.is_dir() {
        return;
    }
    let entry = format!("/{rel}/");
    let exclude = git_dir.join("info").join("exclude");
    let current = std::fs::read_to_string(&exclude).unwrap_or_default();
    if current.lines().any(|l| l.trim() == entry) {
        return;
    }
    let mut next = current;
    if !next.is_empty() && !next.ends_with('\n') {
        next.push('\n');
    }
    next.push_str(&entry);
    next.push('\n');
    let _ = std::fs::create_dir_all(git_dir.join("info"));
    let _ = std::fs::write(&exclude, next);
}

// ---------------------------------------------------------------------------
// Worker slots (autonomous plan AM2.1): a run's long-lived worktrees, reused task
// after task so their builds stay warm.
// ---------------------------------------------------------------------------

/// A slot made ready for a task.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SlotResult {
    pub path: String,
    /// The task's branch, now checked out there.
    pub branch: String,
    /// What the branch was reset to (the target branch's name).
    pub base: String,
    /// The worktree was made just now: the project's setup command is still owed.
    pub created: bool,
    /// Uncommitted changes found there and kept (`git status --porcelain` lines, at
    /// most 5): the slot was on this very branch, so they're the task's own
    /// unfinished work (a requeue mid-merge, say). Empty otherwise.
    pub kept: Vec<String>,
}

/// Make the slot `name` ready for a task: check `branch` out there, reset to
/// `base` (the main checkout's branch when omitted). A slot that doesn't exist yet
/// is made (`git worktree add -B`); one that does must be one of this repo's linked
/// worktrees and clean (`git status --porcelain` empty), and is switched with
/// `git checkout -B`, so ignored files (dependencies, build output) stay warm. A
/// dirty slot is refused rather than cleaned: what's there may be a task's
/// unlanded work.
#[tauri::command]
pub fn prepare_slot(
    repo_root: String,
    base_dir: Option<String>,
    name: String,
    branch: String,
    base: Option<String>,
) -> Result<SlotResult, String> {
    let root = Path::new(&repo_root);
    if !root.join(".git").is_dir() {
        return Err(format!("not a git repository's main folder: {repo_root}"));
    }
    if name.is_empty()
        || name.len() > 80
        || !name.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
    {
        return Err(format!("'{name}' isn't a slot name"));
    }
    let branch = branch.trim().to_owned();
    if git_run(root, &["check-ref-format", "--branch", &branch]).is_err() {
        return Err(format!("'{branch}' isn't a valid branch name"));
    }
    let base = match base.map(|b| b.trim().to_owned()).filter(|b| !b.is_empty()) {
        Some(b) => b,
        None => git_output(root, &["rev-parse", "--abbrev-ref", "HEAD"])
            .filter(|b| b != "HEAD")
            .or_else(|| detect_default_branch(root))
            .ok_or("the project's checkout has no branch to start from")?,
    };
    if git_output(root, &["rev-parse", "--verify", "--quiet", &format!("{base}^{{commit}}")]).is_none() {
        return Err(format!("'{base}' isn't a branch or commit of this repo"));
    }
    let dir = match base_dir.map(|s| s.trim().to_owned()).filter(|s| !s.is_empty()) {
        Some(b) => PathBuf::from(b),
        None => default_worktree_base(root),
    };
    let path = dir.join(&name);
    let path_str = path.to_string_lossy().into_owned();
    // A branch with work of its own (a task started again after a requeue, AM7.4)
    // is checked out as it is, never reset onto the base.
    let has_work = git_output(root, &["rev-parse", "--verify", "--quiet", &format!("refs/heads/{branch}")]).is_some()
        && git_output(root, &["rev-list", "--count", &format!("{base}..refs/heads/{branch}")]).is_some_and(|n| n != "0");
    // Out in another slot (the one it ran in before): let go there first, when
    // that slot is clean, so it can come out here. Its commits stay on the branch.
    if has_work {
        let key = path_key(&path_str);
        let other = worktrees_of(root)?
            .into_iter()
            .find(|w| !w.is_main && !w.missing && w.branch.as_deref() == Some(branch.as_str()) && path_key(&w.path) != key);
        if let Some(w) = other {
            let there = Path::new(&w.path);
            let dirty = git_stdout(there, &["status", "--porcelain"]).ok_or("couldn't read the other slot's status")?;
            if !dirty.trim().is_empty() {
                return Err(format!("{branch} is out in {} with uncommitted changes", w.path));
            }
            git_run(there, &["checkout", "-q", "--detach"])?;
        }
    }

    if path.exists() {
        let key = path_key(&path_str);
        let known = worktrees_of(root)?.into_iter().find(|w| path_key(&w.path) == key);
        match known {
            Some(w) if !w.is_main && !w.missing => {}
            _ => return Err(format!("{path_str} exists and isn't a worktree of this repo")),
        }
        let dirty = git_stdout(&path, &["status", "--porcelain"]).ok_or("couldn't read the slot's status")?;
        if !dirty.trim().is_empty() {
            let files: Vec<String> = dirty.lines().take(5).map(str::to_owned).collect();
            // On this very branch already: the changes are the task's own unfinished
            // work (a requeued task's half-done merge), so it carries on with them.
            if git_output(&path, &["rev-parse", "--abbrev-ref", "HEAD"]).as_deref() == Some(branch.as_str()) {
                return Ok(SlotResult { path: path_str, branch, base, created: false, kept: files });
            }
            return Err(format!("slot {name} has uncommitted changes: {}", files.join("; ")));
        }
        if has_work {
            git_run(&path, &["checkout", "-q", &branch])?;
        } else {
            git_run(&path, &["checkout", "-q", "-B", &branch, &base])?;
        }
        return Ok(SlotResult { path: path_str, branch, base, created: false, kept: Vec::new() });
    }

    // A record of a folder that's gone would make `worktree add` refuse the path.
    let _ = git_run(root, &["worktree", "prune"]);
    std::fs::create_dir_all(&dir).map_err(|e| format!("could not create {}: {e}", dir.display()))?;
    if has_work {
        git_run(root, &["worktree", "add", &path_str, &branch])?;
    } else {
        git_run(root, &["worktree", "add", "-B", &branch, &path_str, &base])?;
    }
    ensure_excluded(root, &dir);
    Ok(SlotResult { path: path_str, branch, base, created: true, kept: Vec::new() })
}

/// A branch whose work hasn't reached a run's target (autonomous plan AM7.3).
#[derive(Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct UnmergedBranch {
    pub name: String,
    /// Its commits not in the target.
    pub ahead: u32,
    /// `<short sha> <subject>` of its tip.
    pub last: String,
    /// Its tip's commit time, epoch seconds.
    pub date: i64,
}

/// What a project has unfinished in git (AM7.3): its branches with commits the
/// target hasn't (`agent/<run>-home` copies left out), and when each plan file
/// in `plans` was first committed (epoch seconds; absent when it never was).
#[derive(Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Unfinished {
    pub branches: Vec<UnmergedBranch>,
    pub plans_added: std::collections::BTreeMap<String, i64>,
}

#[tauri::command]
pub fn git_unfinished(repo_root: String, target: String, plans: Vec<String>) -> Result<Unfinished, String> {
    let root = Path::new(&repo_root);
    if git_run(root, &["check-ref-format", "--branch", &target]).is_err() {
        return Err(format!("'{target}' isn't a valid branch name"));
    }
    let out = git_run(
        root,
        &["for-each-ref", &format!("--no-merged={target}"), "--format=%(refname:short)%09%(committerdate:unix)%09%(objectname:short) %(subject)", "refs/heads"],
    )?;
    let mut branches = Vec::new();
    for line in out.lines() {
        let mut f = line.splitn(3, '\t');
        let (Some(name), Some(date), Some(last)) = (f.next(), f.next(), f.next()) else { continue };
        if name.ends_with("-home") && name.starts_with("agent/") {
            continue;
        }
        let ahead = git_output(root, &["rev-list", "--count", &format!("{target}..refs/heads/{name}")]).and_then(|n| n.parse().ok()).unwrap_or(0);
        if ahead == 0 {
            continue;
        }
        branches.push(UnmergedBranch { name: name.to_owned(), ahead, last: last.to_owned(), date: date.parse().unwrap_or(0) });
    }
    let mut plans_added = std::collections::BTreeMap::new();
    for p in plans.iter().take(100) {
        if p.contains("..") || p.starts_with('-') {
            continue;
        }
        let added = git_output(root, &["log", "--diff-filter=A", "--format=%ct", "--", p]).and_then(|o| o.lines().last().and_then(|l| l.trim().parse().ok()));
        if let Some(t) = added {
            plans_added.insert(p.clone(), t);
        }
    }
    Ok(Unfinished { branches, plans_added })
}

/// What became of a slot at a run's end (autonomous plan AM6.5).
#[derive(Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SlotClear {
    pub path: String,
    /// `removed`; `clear` (a dry run: it would be removed); `kept` (`why` says why);
    /// `absent` (no such slot).
    pub outcome: String,
    /// The branch it had out, if any.
    pub branch: Option<String>,
    pub why: String,
}

/// Remove a run's slot `name` when it ends (autonomous plan AM6.5), only when
/// nothing would be lost: it must be one of this repo's linked worktrees, clean,
/// not mid-rebase, and every commit it has out must be in `target` (the run's
/// target, or the copy of it sent to this machine). Otherwise it's kept, saying
/// why. Its folder goes the link-safe way (`delete_tree`), then git's record of
/// it; no branch is deleted. `dry_run` only says what it would do.
#[tauri::command]
pub fn clear_slot(repo_root: String, base_dir: Option<String>, name: String, target: String, dry_run: bool) -> Result<SlotClear, String> {
    let root = Path::new(&repo_root);
    if !root.join(".git").is_dir() {
        return Err(format!("not a git repository's main folder: {repo_root}"));
    }
    if name.is_empty() || name.len() > 80 || !name.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_') {
        return Err(format!("'{name}' isn't a slot name"));
    }
    let dir = match base_dir.map(|s| s.trim().to_owned()).filter(|s| !s.is_empty()) {
        Some(b) => PathBuf::from(b),
        None => default_worktree_base(root),
    };
    let path = dir.join(&name);
    let path_str = path.to_string_lossy().into_owned();
    let key = path_key(&path_str);
    let known = worktrees_of(root)?.into_iter().find(|w| path_key(&w.path) == key);
    let kept = |branch: Option<String>, why: String| Ok(SlotClear { path: path_str.clone(), outcome: "kept".into(), branch, why });
    let Some(w) = known else {
        if path.exists() {
            return kept(None, format!("{path_str} isn't a worktree of this repo"));
        }
        return Ok(SlotClear { path: path_str, outcome: "absent".into(), branch: None, why: String::new() });
    };
    if w.is_main {
        return kept(None, "it's the project's own folder".into());
    }
    if w.locked {
        return kept(w.branch, "it's locked".into());
    }
    if !w.missing {
        let Some(dirty) = git_stdout(&path, &["status", "--porcelain"]) else {
            return kept(w.branch, "its status couldn't be read".into());
        };
        if !dirty.trim().is_empty() {
            return kept(w.branch, "it has uncommitted changes".into());
        }
        if let Some(b) = rebasing(&path) {
            return kept(w.branch, format!("a rebase of {b} is in progress there"));
        }
        if git_output(root, &["rev-parse", "--verify", "--quiet", &format!("{target}^{{commit}}")]).is_none() {
            return kept(w.branch, format!("{target} isn't in this repo, so whether its work landed can't be told"));
        }
        let ahead = git_output(&path, &["rev-list", "--count", "HEAD", "--not", &target]).and_then(|n| n.parse::<u32>().ok());
        match ahead {
            Some(0) => {}
            Some(n) => {
                let on = w.branch.clone().unwrap_or_else(|| "its detached HEAD".into());
                return kept(w.branch, format!("{n} commit{} on {on} didn't land on {target}", if n == 1 { "" } else { "s" }));
            }
            None => return kept(w.branch, "its commits couldn't be compared".into()),
        }
    }
    if dry_run {
        return Ok(SlotClear { path: path_str, outcome: "clear".into(), branch: w.branch, why: String::new() });
    }
    if path.exists() {
        delete_tree(&path).map_err(|e| format!("couldn't delete {path_str}: {e}"))?;
    }
    git_run(root, &["worktree", "prune"])?;
    Ok(SlotClear { path: path_str, outcome: "removed".into(), branch: w.branch, why: String::new() })
}

/// How a landing went (autonomous plan AM2.3).
#[derive(Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct LandResult {
    /// `landed`; `empty` (nothing to land); `behind` (the target moved: rebase
    /// again); `dirty` (the worker's worktree has uncommitted changes);
    /// `blocked` (your checkout's uncommitted changes are in the way: wait);
    /// `failed` (anything else).
    pub outcome: String,
    /// The target's commit after it (short), when landed.
    pub head: Option<String>,
    pub message: String,
}

impl LandResult {
    fn new(outcome: &str, head: Option<String>, message: impl Into<String>) -> Self {
        Self { outcome: outcome.into(), head, message: message.into() }
    }
}

/// The branch a rebase in progress in `worktree` is rebasing, if any.
fn rebasing(worktree: &Path) -> Option<String> {
    let git_dir = git_output(worktree, &["rev-parse", "--absolute-git-dir"])?;
    ["rebase-merge", "rebase-apply"].iter().find_map(|d| {
        let name = std::fs::read_to_string(Path::new(&git_dir).join(d).join("head-name")).ok()?;
        Some(name.trim().strip_prefix("refs/heads/").unwrap_or(name.trim()).to_owned())
    })
}

/// Fast-forward `target` to a task's `branch` (autonomous plan AM2.3), never
/// anything else: the branch must be checked out in a clean worktree of this repo
/// and already contain `target`. With `target` checked out in the project's own
/// folder that's `git merge --ff-only` there, so your checkout follows (and git
/// refuses when your uncommitted changes touch the same files: `blocked`);
/// otherwise the branch ref alone moves (`git fetch . branch:target`, which also
/// refuses anything but a fast-forward). Nothing is pushed.
#[tauri::command]
pub fn land_branch(repo_root: String, branch: String, target: String) -> Result<LandResult, String> {
    let root = Path::new(&repo_root);
    if !root.join(".git").is_dir() {
        return Err(format!("not a git repository's main folder: {repo_root}"));
    }
    for b in [&branch, &target] {
        if git_run(root, &["check-ref-format", "--branch", b]).is_err() {
            return Err(format!("'{b}' isn't a valid branch name"));
        }
    }
    let all = worktrees_of(root)?;
    let Some(wt) = all.iter().find(|w| w.branch.as_deref() == Some(branch.as_str()) && !w.is_main) else {
        // Mid-rebase a worktree's HEAD is detached: the branch is still its work.
        if let Some(w) = all.iter().find(|w| !w.is_main && rebasing(Path::new(&w.path)).as_deref() == Some(branch.as_str())) {
            return Ok(LandResult::new("dirty", None, format!("a rebase of {branch} is in progress in {}", w.path)));
        }
        return Ok(LandResult::new("failed", None, format!("{branch} isn't checked out in any of the project's worktrees")));
    };
    let wt_path = PathBuf::from(&wt.path);
    let dirty = git_stdout(&wt_path, &["status", "--porcelain"]).unwrap_or_default();
    if !dirty.trim().is_empty() {
        let files: Vec<&str> = dirty.lines().take(5).collect();
        return Ok(LandResult::new("dirty", None, format!("uncommitted changes in the worktree: {}", files.join("; "))));
    }
    Ok(fast_forward(root, &branch, &target))
}

/// Fast-forward `target` to `branch` (both checked already), never anything else:
/// the landing's last part, whichever way the branch came.
fn fast_forward(root: &Path, branch: &str, target: &str) -> LandResult {
    if git_run(root, &["merge-base", "--is-ancestor", target, branch]).is_err() {
        return LandResult::new("behind", None, format!("{target} has moved on: {branch} needs rebasing onto it"));
    }
    let ahead = git_output(root, &["rev-list", "--count", &format!("{target}..{branch}")]).unwrap_or_default();
    if ahead.trim() == "0" {
        return LandResult::new("empty", None, format!("{branch} has nothing {target} hasn't"));
    }
    let current = git_output(root, &["rev-parse", "--abbrev-ref", "HEAD"]).unwrap_or_default();
    let merged = if current == target {
        git_run(root, &["merge", "--ff-only", "-q", branch])
    } else {
        git_run(root, &["fetch", "-q", ".", &format!("{branch}:{target}")])
    };
    if let Err(e) = merged {
        let outcome = if e.contains("would be overwritten") || e.contains("untracked working tree files") {
            "blocked"
        } else if git_run(root, &["merge-base", "--is-ancestor", target, branch]).is_err() {
            "behind"
        } else {
            "failed"
        };
        return LandResult::new(outcome, None, e);
    }
    let head = git_output(root, &["rev-parse", "--short", target]);
    LandResult::new("landed", head, format!("{target} is at {branch}"))
}

/// Fast-forward `target` to `branch`, a task's branch fetched from the machine it
/// ran on (autonomous plan AM6.4: `fleet::files::fetch_branch_bundle`). It isn't
/// checked out here, so only the fast-forward's rules apply. Nothing is pushed.
#[tauri::command]
pub fn land_fetched(repo_root: String, branch: String, target: String) -> Result<LandResult, String> {
    let root = Path::new(&repo_root);
    if !root.join(".git").is_dir() {
        return Err(format!("not a git repository's main folder: {repo_root}"));
    }
    for b in [&branch, &target] {
        if git_run(root, &["check-ref-format", "--branch", b]).is_err() {
            return Err(format!("'{b}' isn't a valid branch name"));
        }
    }
    if git_output(root, &["rev-parse", "--verify", "--quiet", &format!("refs/heads/{branch}")]).is_none() {
        return Ok(LandResult::new("failed", None, format!("{branch} hasn't come here from its machine")));
    }
    Ok(fast_forward(root, &branch, &target))
}

/// A branch on its way to another machine (autonomous plan AM6.4).
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BranchBundleOut {
    pub branch: String,
    pub sha: String,
    /// The bundle, base64; None when the other repo has the commit already.
    pub data: Option<String>,
}

fn main_folder(repo_root: &str) -> Result<PathBuf, String> {
    let root = PathBuf::from(repo_root);
    if !root.join(".git").is_dir() {
        return Err(format!("not a git repository's main folder: {repo_root}"));
    }
    Ok(root)
}

fn bundle_scratch() -> PathBuf {
    std::env::temp_dir().join(format!("wb-branch-{}.bundle", uuid::Uuid::new_v4().simple()))
}

/// The commits the project's branches and remote branches point at: what another
/// machine leaves out of a bundle it sends here.
#[tauri::command]
pub async fn git_ref_heads(repo_root: String) -> Result<Vec<String>, String> {
    tauri::async_runtime::spawn_blocking(move || crate::fleet::files::ref_heads(&main_folder(&repo_root)?))
        .await
        .map_err(|e| e.to_string())?
}

/// A bundle of `branch` (the checkout's when null) for a repo that has `have`.
#[tauri::command]
pub async fn git_branch_bundle(repo_root: String, branch: Option<String>, have: Vec<String>) -> Result<BranchBundleOut, String> {
    use base64::Engine;
    tauri::async_runtime::spawn_blocking(move || {
        let b = crate::fleet::files::branch_bundle(&main_folder(&repo_root)?, branch.as_deref(), &have, &bundle_scratch())?;
        Ok(BranchBundleOut { branch: b.branch, sha: b.sha, data: b.data.map(|d| base64::engine::general_purpose::STANDARD.encode(d)) })
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Point the project's branch `into` at `sha`, fetched from `data` (a bundle of
/// `branch`, base64) or already here.
#[tauri::command]
pub async fn git_fetch_bundle(repo_root: String, data: Option<String>, branch: String, sha: String, into: String) -> Result<String, String> {
    use base64::Engine;
    tauri::async_runtime::spawn_blocking(move || {
        let bytes = match data {
            Some(d) => Some(base64::engine::general_purpose::STANDARD.decode(d.trim()).map_err(|e| e.to_string())?),
            None => None,
        };
        crate::fleet::files::fetch_branch_bundle(&main_folder(&repo_root)?, bytes.as_deref(), &branch, &sha, &into, &bundle_scratch())
    })
    .await
    .map_err(|e| e.to_string())?
}

/// One line `git_grep` found.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GrepHit {
    pub path: String,
    pub line: u32,
    pub text: String,
}

/// The project's tracked text files' lines matching `pattern` (an extended
/// regex, case-insensitive unless it has a capital), in the files `paths` names
/// (git pathspecs: `src/`, `*.md`; all when empty), at most `max` hits, each line
/// cut to 300 characters (autonomous plan AM3.1: the orchestrator's
/// `search_project`). Ignored and untracked files aren't searched.
#[tauri::command]
pub fn git_grep(repo_root: String, pattern: String, paths: Vec<String>, max: usize) -> Result<Vec<GrepHit>, String> {
    if pattern.trim().is_empty() {
        return Err("an empty pattern".into());
    }
    let root = Path::new(&repo_root);
    let mut args: Vec<String> = vec!["grep".into(), "-n".into(), "-I".into(), "-E".into(), "--no-color".into()];
    if !pattern.chars().any(|c| c.is_uppercase()) {
        args.push("-i".into());
    }
    args.push("-e".into());
    args.push(pattern);
    if !paths.is_empty() {
        args.push("--".into());
        args.extend(paths);
    }
    let refs: Vec<&str> = args.iter().map(String::as_str).collect();
    let out = run::exec(root, Spec::local(&refs))?;
    // Exit 1 with nothing said is "no match".
    if !out.ok && !out.stderr.trim().is_empty() {
        return Err(out.stderr.trim().to_owned());
    }
    let max = max.clamp(1, 500);
    Ok(out
        .stdout
        .lines()
        .filter_map(|l| {
            let (path, rest) = l.split_once(':')?;
            let (line, text) = rest.split_once(':')?;
            Some(GrepHit { path: path.to_owned(), line: line.parse().ok()?, text: text.trim_end().chars().take(300).collect() })
        })
        .take(max)
        .collect())
}

/// The project's tracked files matching the git pathspecs `paths` (all when
/// empty), at most `max`: the orchestrator's index of the docs.
#[tauri::command]
pub fn git_files(repo_root: String, paths: Vec<String>, max: usize) -> Result<Vec<String>, String> {
    let mut args: Vec<&str> = vec!["ls-files", "--"];
    args.extend(paths.iter().map(String::as_str));
    let out = git_run(Path::new(&repo_root), &args)?;
    Ok(out.lines().map(str::to_owned).take(max.clamp(1, 5000)).collect())
}

// ---------------------------------------------------------------------------
// Existing worktrees: opening a session in a worktree that's already there (one a
// killed session left behind, or one made outside Workbench) instead of a new one.
// ---------------------------------------------------------------------------

/// One of a project's worktrees, as `git worktree list` knows it, with its last
/// commit. Which sessions use it is the frontend's to work out (it has the rail).
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorktreeEntry {
    pub path: String,
    /// The branch checked out there; `None` on a detached HEAD.
    pub branch: Option<String>,
    /// Short sha of its HEAD.
    pub head: String,
    /// Subject of the HEAD commit; empty when it couldn't be read.
    pub subject: String,
    /// Commit time of HEAD (epoch seconds).
    pub committed_at: Option<i64>,
    /// The project's own folder (the main worktree), not a linked one.
    pub is_main: bool,
    pub locked: bool,
    /// Its folder is gone (git would prune it).
    pub missing: bool,
}

/// A record of `git worktree list --porcelain`, before the commit is looked up.
#[derive(Debug, Default, PartialEq)]
struct PorcelainWorktree {
    path: String,
    head: String,
    branch: Option<String>,
    bare: bool,
    locked: bool,
    prunable: bool,
}

/// Parse `git worktree list --porcelain`: blank-line separated records, the first
/// being the main worktree.
fn parse_worktree_porcelain(out: &str) -> Vec<PorcelainWorktree> {
    let mut all = Vec::new();
    let mut cur: Option<PorcelainWorktree> = None;
    for line in out.lines() {
        let line = line.trim_end();
        if let Some(p) = line.strip_prefix("worktree ") {
            all.extend(cur.take());
            cur = Some(PorcelainWorktree { path: p.trim().to_owned(), ..Default::default() });
            continue;
        }
        let Some(w) = cur.as_mut() else { continue };
        if let Some(h) = line.strip_prefix("HEAD ") {
            w.head = h.trim().to_owned();
        } else if let Some(b) = line.strip_prefix("branch ") {
            let b = b.trim();
            w.branch = Some(b.strip_prefix("refs/heads/").unwrap_or(b).to_owned());
        } else if line == "bare" {
            w.bare = true;
        } else if line == "locked" || line.starts_with("locked ") {
            w.locked = true;
        } else if line == "prunable" || line.starts_with("prunable ") {
            w.prunable = true;
        } else if line.is_empty() {
            all.extend(cur.take());
        }
    }
    all.extend(cur);
    all
}

/// A path as this OS writes it: git prints forward slashes even on Windows, while
/// the rest of Workbench (and the worktrees it provisions) use backslashes there.
fn native_path(p: &str) -> String {
    if cfg!(windows) {
        p.replace('/', "\\")
    } else {
        p.to_owned()
    }
}

/// A path folded for comparison: one separator, no trailing one, and case-folded
/// on Windows.
fn path_key(p: &str) -> String {
    let s = p.trim().replace('\\', "/");
    let s = s.trim_end_matches('/');
    if cfg!(windows) {
        s.to_lowercase()
    } else {
        s.to_owned()
    }
}

/// Every worktree of the repo at `root`, main one first.
fn worktrees_of(root: &Path) -> Result<Vec<WorktreeEntry>, String> {
    let out = git_run(root, &["worktree", "list", "--porcelain"])?;
    let mut list = Vec::new();
    for (n, w) in parse_worktree_porcelain(&out).into_iter().enumerate() {
        if w.bare {
            continue;
        }
        // The objects are shared, so the commit reads from the root even when the
        // worktree's own folder is gone.
        let log = (!w.head.is_empty())
            .then(|| git_stdout(root, &["log", "-1", "--format=%h%x1f%ct%x1f%s", &w.head]))
            .flatten()
            .unwrap_or_default();
        let mut parts = log.trim().splitn(3, '\u{1f}');
        let short = parts.next().unwrap_or("").to_owned();
        let committed_at = parts.next().and_then(|t| t.parse().ok());
        let subject = parts.next().unwrap_or("").to_owned();
        let path = native_path(&w.path);
        let missing = w.prunable || !Path::new(&path).is_dir();
        list.push(WorktreeEntry {
            head: if short.is_empty() { w.head.chars().take(7).collect() } else { short },
            subject,
            committed_at,
            is_main: n == 0,
            locked: w.locked,
            missing,
            branch: w.branch,
            path,
        });
    }
    Ok(list)
}

/// List the worktrees of the project at `repo_root`, main one first, for the
/// "open in an existing worktree" picker and Duck's `create_session`.
#[tauri::command]
pub fn list_worktrees(repo_root: String) -> Result<Vec<WorktreeEntry>, String> {
    let root = Path::new(&repo_root);
    if !root.join(".git").exists() {
        return Err(format!("not a git repository: {repo_root}"));
    }
    worktrees_of(root)
}

/// Find the linked worktree of the project at `repo_root` that `target` names: its
/// folder, or the branch checked out there (`agent/2` or `refs/heads/agent/2`).
/// Refused for anything that isn't one of the project's own linked worktrees: a
/// folder outside it, the project's main folder (that's a session without a
/// worktree), or a worktree whose folder is gone.
#[tauri::command]
pub fn resolve_worktree(repo_root: String, target: String) -> Result<WorktreeEntry, String> {
    let target = target.trim();
    if target.is_empty() {
        return Err("name a worktree: its folder or its branch".into());
    }
    let list = list_worktrees(repo_root.clone())?;
    let want = path_key(target);
    let branch = target.strip_prefix("refs/heads/").unwrap_or(target);
    let found = list
        .iter()
        .find(|w| path_key(&w.path) == want)
        .or_else(|| list.iter().find(|w| w.branch.as_deref() == Some(branch)));
    let Some(w) = found else {
        let others: Vec<String> = list
            .iter()
            .filter(|w| !w.is_main)
            .map(|w| format!("{} ({})", w.path, w.branch.as_deref().unwrap_or("detached")))
            .collect();
        return Err(format!(
            "{target} isn't a worktree of {repo_root}{}",
            if others.is_empty() {
                ": it has no worktrees besides its own folder".to_owned()
            } else {
                format!(". Its worktrees: {}", others.join("; "))
            }
        ));
    };
    if w.is_main {
        return Err(format!(
            "{} is the project's own folder, not a separate worktree: start the session without a worktree",
            w.path
        ));
    }
    if w.missing {
        return Err(format!("the worktree {} is gone from disk (git would prune it)", w.path));
    }
    Ok(w.clone())
}

// ---------------------------------------------------------------------------
// Worktree post-create setup (step 2.5) — design §6 "gotcha".
// ---------------------------------------------------------------------------

/// Outcome of the optional post-create setup run for a fresh worktree. The
/// worktree exists regardless of this result — a failing setup command is
/// surfaced but never unwinds the provisioning (design §6: the setup step is a
/// convenience, not a gate).
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SetupResult {
    /// True when nothing was configured (no `.env` copy, no command) so no work ran.
    pub skipped: bool,
    /// Top-level `.env*` filenames copied from the repo root into the worktree.
    pub copied_env: Vec<String>,
    /// The setup command that ran (echoed back for display), if any.
    pub command: Option<String>,
    /// Combined stdout+stderr of the setup command, tail-capped for display.
    pub output: String,
    /// The command's exit code, or `None` if it couldn't be launched / none ran.
    pub exit_code: Option<i32>,
    /// True when the command exited non-zero or failed to launch.
    pub failed: bool,
}

/// Run the optional post-create steps for a just-provisioned worktree (design
/// §6): copy the repo root's `.env*` files (which worktrees don't share) and/or
/// run a user-defined setup command (`npm install`, deps symlink, …) in the
/// worktree. Both are optional; an absent command and `copy_env == false` make
/// this a no-op (`skipped`). The worktree is left intact even if the command
/// fails — the caller surfaces `failed`/`output` so the user can fix it by hand.
#[tauri::command]
pub fn run_worktree_setup(
    repo_root: String,
    worktree_path: String,
    command: Option<String>,
    copy_env: bool,
) -> Result<SetupResult, String> {
    let wt = Path::new(&worktree_path);
    if !wt.is_dir() {
        return Err(format!("worktree path is not a directory: {worktree_path}"));
    }
    let cmd = command.map(|s| s.trim().to_owned()).filter(|s| !s.is_empty());

    let copied_env = if copy_env {
        copy_env_files(Path::new(&repo_root), wt)
    } else {
        Vec::new()
    };

    if cmd.is_none() && !copy_env {
        return Ok(SetupResult {
            skipped: true,
            copied_env,
            command: None,
            output: String::new(),
            exit_code: None,
            failed: false,
        });
    }

    let (exit_code, output, failed) = match &cmd {
        Some(c) => {
            let (code, out) = run_setup_command(wt, c);
            (code, tail(&out, 8_000), code != Some(0))
        }
        None => (None, String::new(), false),
    };

    Ok(SetupResult {
        skipped: false,
        copied_env,
        command: cmd,
        output,
        exit_code,
        failed,
    })
}

/// Copy every top-level `.env` / `.env.*` file from `src` into `dst`, skipping any
/// the worktree already has (never clobber). Returns the filenames copied. Worktrees
/// don't share these (they're typically git-ignored), so a fresh one needs them
/// re-seeded before `claude` or a dev server runs there. Best-effort: a read/copy
/// error on one file is silently skipped rather than failing the whole setup.
fn copy_env_files(src: &Path, dst: &Path) -> Vec<String> {
    let mut copied = Vec::new();
    let entries = match std::fs::read_dir(src) {
        Ok(e) => e,
        Err(_) => return copied,
    };
    for entry in entries.flatten() {
        if !entry.file_type().map(|t| t.is_file()).unwrap_or(false) {
            continue;
        }
        let name = entry.file_name();
        let name = match name.to_str() {
            Some(n) => n,
            None => continue,
        };
        // `.env` exactly, or `.env.<something>` (`.env.local`, `.env.production`),
        // but not unrelated dotfiles like `.environment`.
        if name != ".env" && !name.starts_with(".env.") {
            continue;
        }
        let target = dst.join(name);
        if target.exists() {
            continue; // the worktree already has one — leave it
        }
        if std::fs::copy(entry.path(), &target).is_ok() {
            copied.push(name.to_owned());
        }
    }
    copied
}

/// Run `command` through the platform shell in `dir`, returning its exit code (or
/// `None` if it couldn't launch) and combined stdout+stderr. Uses `cmd /C` on
/// Windows and `sh -c` elsewhere so a user's setup line ("npm ci && cp ../.env .")
/// behaves the way it would in their terminal.
fn run_setup_command(dir: &Path, command: &str) -> (Option<i32>, String) {
    let mut cmd = if cfg!(windows) {
        let mut c = Command::new("cmd");
        c.args(["/C", command]);
        c
    } else {
        let mut c = Command::new("sh");
        c.args(["-c", command]);
        c
    };
    cmd.current_dir(dir);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    match cmd.output() {
        Ok(out) => {
            let mut s = String::from_utf8_lossy(&out.stdout).into_owned();
            let err = String::from_utf8_lossy(&out.stderr);
            if !err.trim().is_empty() {
                if !s.is_empty() && !s.ends_with('\n') {
                    s.push('\n');
                }
                s.push_str(&err);
            }
            (out.status.code(), s)
        }
        Err(e) => (None, format!("failed to launch setup command: {e}")),
    }
}

/// Keep only the last `max` characters of `s` (on a char boundary), prefixing an
/// elision marker when truncated — so a chatty `npm install` log doesn't flood the
/// UI but its tail (where errors land) is preserved.
fn tail(s: &str, max: usize) -> String {
    if s.chars().count() <= max {
        return s.to_owned();
    }
    let kept: String = s.chars().rev().take(max).collect::<Vec<_>>().into_iter().rev().collect();
    format!("…\n{kept}")
}

// ---------------------------------------------------------------------------
// Worktree teardown (step 2.5) — design §6 / §7 "one-click merge".
// ---------------------------------------------------------------------------

/// A `git diff --stat`-style summary of what a worktree changed versus the branch
/// it would integrate into — a compact at-a-glance figure for the teardown dialog
/// (the full file-by-file review lives in the Diff/Review panel, step 2.7).
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DiffStat {
    pub files_changed: u32,
    pub insertions: u32,
    pub deletions: u32,
    /// The per-file `--stat` text, for display in the dialog.
    pub stat: String,
    /// The ref the diff was taken against (the integration target).
    pub base: String,
}

/// What the teardown dialog needs to render before the user picks an action: the
/// branch the worktree would integrate into (the main repo's current branch) and a
/// diff summary against it.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TeardownInfo {
    /// The main repo's currently checked-out branch — the merge/rebase target.
    /// `None` for a detached HEAD (integration is then unavailable in the UI).
    pub target_branch: Option<String>,
    pub diff: DiffStat,
}

/// Gather the teardown dialog's read-only context (design §7): the integration
/// target branch and a diff summary of the worktree against it. Pure inspection —
/// no repo state changes here.
#[tauri::command]
pub fn worktree_teardown_info(
    repo_root: String,
    worktree_path: String,
) -> Result<TeardownInfo, String> {
    let root = Path::new(&repo_root);
    let wt = Path::new(&worktree_path);
    if !wt.is_dir() {
        return Err(format!("worktree path is not a directory: {worktree_path}"));
    }
    // The integration target is whatever the main repo has checked out; fall back
    // to its detected default branch for a detached HEAD so the diff still has a base.
    let target_branch = git_output(root, &["rev-parse", "--abbrev-ref", "HEAD"]).filter(|b| b != "HEAD");
    let base = target_branch
        .clone()
        .or_else(|| detect_default_branch(root))
        .unwrap_or_else(|| "HEAD".to_owned());

    // Diff the worktree's working tree (committed + uncommitted) against the base,
    // so "what did this agent change" captures everything, staged or not.
    let stat = git_output(wt, &["diff", "--stat", &base]).unwrap_or_default();
    let shortstat = git_output(wt, &["diff", "--shortstat", &base]).unwrap_or_default();
    let (files_changed, insertions, deletions) = parse_shortstat(&shortstat);

    Ok(TeardownInfo {
        target_branch,
        diff: DiffStat {
            files_changed,
            insertions,
            deletions,
            stat,
            base,
        },
    })
}

/// Parse git's `--shortstat` line — e.g. `3 files changed, 45 insertions(+), 2
/// deletions(-)` — into its three counts. Any field git omits (a change with no
/// insertions, say) defaults to 0.
fn parse_shortstat(line: &str) -> (u32, u32, u32) {
    let mut files = 0;
    let mut ins = 0;
    let mut del = 0;
    for part in line.split(',') {
        let part = part.trim();
        let num: u32 = part
            .split_whitespace()
            .next()
            .and_then(|n| n.parse().ok())
            .unwrap_or(0);
        if part.contains("file") {
            files = num;
        } else if part.contains("insertion") {
            ins = num;
        } else if part.contains("deletion") {
            del = num;
        }
    }
    (files, ins, del)
}

/// Integrate a worktree's `agent/<slug>` branch into the main repo (design §7
/// one-click merge). With `rebase == false` this merges `branch` into the main
/// repo's current branch; with `rebase == true` it first replays the worktree's
/// commits onto `target_branch` (in the worktree) for a linear history, then
/// fast-forwards the main branch onto the result.
///
/// Conflicts (or a dirty tree) surface as an error with git's message — the user
/// resolves them in the Project Shell. A failed rebase is aborted so the worktree
/// is left clean for a retry. This only integrates; `remove_worktree` does cleanup.
#[tauri::command]
pub fn integrate_worktree(
    repo_root: String,
    worktree_path: String,
    branch: String,
    target_branch: String,
    rebase: bool,
) -> Result<String, String> {
    let root = Path::new(&repo_root);
    let wt = Path::new(&worktree_path);

    if rebase {
        // Replay the agent commits onto the target in the worktree; abort on
        // conflict so we don't leave a half-rebased detached state behind.
        if let Err(e) = git_run(wt, &["rebase", &target_branch]) {
            let _ = git_run(wt, &["rebase", "--abort"]);
            return Err(format!("rebase onto {target_branch} failed: {e}"));
        }
        // The branch is now ahead of the target by exactly its commits — a
        // fast-forward keeps history linear with no merge commit.
        git_run(root, &["merge", "--ff-only", &branch])
    } else {
        git_run(root, &["merge", &branch])
    }
}

/// Remove a worktree and (optionally) its branch (design §6 cleanup). `force`
/// removes even with uncommitted changes in the worktree — used by the "discard"
/// path; the default merge path removes cleanly. Branch deletion is best-effort
/// (`-D`): a lingering branch is harmless and visible later in the Git panel, so a
/// failure there doesn't fail the whole teardown once the worktree itself is gone.
#[tauri::command]
pub fn remove_worktree(
    repo_root: String,
    worktree_path: String,
    branch: Option<String>,
    delete_branch: bool,
    force: bool,
) -> Result<(), String> {
    let root = Path::new(&repo_root);
    let mut args = vec!["worktree", "remove", &worktree_path];
    if force {
        args.push("--force");
    }
    git_run(root, &args)?;

    if delete_branch {
        if let Some(b) = branch.as_deref().filter(|b| !b.is_empty()) {
            let _ = git_run(root, &["branch", "-D", b]);
        }
    }
    Ok(())
}

/// Clean up a linked worktree from the Git panel's branch menu: delete its folder,
/// prune git's record of it, and force-delete the branch it had checked out.
///
/// Unlike `remove_worktree` (session teardown), the folder isn't handed to `git
/// worktree remove --force`: on Windows git's recursive delete walks *through*
/// junctions, and a worktree borrowing the main checkout's `node_modules` that way
/// would take the main checkout's packages with it. `delete_tree` unlinks links
/// instead of entering them. Uncommitted work in the worktree goes too — the panel
/// asks first. Refused for the main worktree and for anything that isn't one of
/// this repo's worktrees.
#[tauri::command]
pub fn cleanup_worktree(repo_root: String, worktree_path: String) -> Result<String, String> {
    let root = Path::new(&repo_root);
    let list = worktrees_of(root)?;
    let key = path_key(&worktree_path);
    let w = list
        .iter()
        .find(|w| path_key(&w.path) == key)
        .ok_or_else(|| format!("{worktree_path} isn't a worktree of this repo"))?;
    if w.is_main {
        return Err(format!("{} is the project's own folder — it can't be cleaned up", w.path));
    }
    if w.locked {
        return Err(format!("{} is locked (git worktree unlock it first)", w.path));
    }
    let dir = PathBuf::from(&w.path);
    if dir.exists() {
        delete_tree(&dir).map_err(|e| format!("couldn't delete {}: {e}", w.path))?;
    }
    git_run(root, &["worktree", "prune"])?;
    let mut done = vec![format!("removed worktree {}", w.path)];
    if let Some(b) = w.branch.as_deref().filter(|b| !b.is_empty()) {
        git_run(root, &["branch", "-D", b])
            .map_err(|e| format!("removed the worktree, but deleting {b} failed: {e}"))?;
        done.push(format!("deleted branch {b}"));
    }
    Ok(done.join("\n"))
}

/// Delete a directory tree without ever following a link out of it: a symlink or
/// junction is removed as a link, its target untouched. Read-only files are made
/// writable first (Windows refuses to delete them otherwise).
fn delete_tree(dir: &Path) -> std::io::Result<()> {
    for entry in std::fs::read_dir(dir)? {
        let path = entry?.path();
        let meta = std::fs::symlink_metadata(&path)?;
        let ft = meta.file_type();
        if ft.is_symlink() || is_reparse_point(&meta) {
            // A directory link (symlink-to-dir or junction) goes with remove_dir on
            // Windows, a file link with remove_file. Neither touches the target.
            std::fs::remove_dir(&path).or_else(|_| std::fs::remove_file(&path))?;
        } else if ft.is_dir() {
            delete_tree(&path)?;
        } else {
            let mut perms = meta.permissions();
            if perms.readonly() {
                #[allow(clippy::permissions_set_readonly_false)]
                perms.set_readonly(false);
                std::fs::set_permissions(&path, perms)?;
            }
            std::fs::remove_file(&path)?;
        }
    }
    std::fs::remove_dir(dir)
}

/// Whether `meta` (from `symlink_metadata`) is a reparse point — a junction, which
/// `is_symlink` doesn't promise to report.
#[cfg(windows)]
fn is_reparse_point(meta: &std::fs::Metadata) -> bool {
    use std::os::windows::fs::MetadataExt;
    const FILE_ATTRIBUTE_REPARSE_POINT: u32 = 0x400;
    meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0
}

#[cfg(not(windows))]
fn is_reparse_point(_meta: &std::fs::Metadata) -> bool {
    false
}

// ---------------------------------------------------------------------------
// Diff / Review (step 2.7) — design §5 "Diff / Review".
// ---------------------------------------------------------------------------

/// One changed file in an instance's diff against its base (step 2.7). The list
/// entry the Diff/Review panel renders: a status glyph, the path, and ± counts.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DiffFile {
    /// Path relative to the working dir, forward-slashed — the list label + key.
    pub path: String,
    /// Absolute on-disk path the panel reads/writes for inline edits; `None` for a
    /// deleted file (nothing to open).
    pub abs_path: Option<String>,
    /// `"added" | "modified" | "deleted" | "typechange" | "untracked"`.
    pub status: String,
    /// Lines added (0 for a binary or deleted-only change).
    pub insertions: u32,
    /// Lines removed (0 for an addition / binary).
    pub deletions: u32,
    /// True when git reports the file binary — no textual diff, no inline edit.
    pub binary: bool,
    /// Changes whenever the file's change does (V2): its size and modification time
    /// on disk, and its counts. The review panel clears a "viewed" mark when it
    /// moves. Only the instance diff sets it.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub stamp: Option<String>,
}

/// An instance's changes versus its base ref (step 2.7, design §5) — the answer to
/// "what did this agent change?": tracked changes (committed + uncommitted) against
/// the base, plus untracked new files.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InstanceDiff {
    /// The ref the diff was taken against (the panel shows "vs &lt;base&gt;").
    pub base: String,
    pub files: Vec<DiffFile>,
    pub files_changed: u32,
    pub insertions: u32,
    pub deletions: u32,
}

/// List what an instance changed versus its base (step 2.7). The base is resolved
/// by `resolve_base` unless `base` is given. Pure inspection — no repo state
/// changes. Renames are intentionally *not* detected (`-M` omitted): a rename shows
/// as an add + a delete, which keeps the `--numstat` and `--name-status` paths
/// aligned (no `{old => new}` munging) — fine for a review pane (staging is out of
/// scope here).
#[tauri::command]
pub fn instance_diff(
    repo_root: String,
    working_dir: String,
    base: Option<String>,
) -> Result<InstanceDiff, String> {
    let wd = Path::new(&working_dir);
    if !wd.is_dir() {
        return Err(format!("working dir is not a directory: {working_dir}"));
    }
    let base = resolve_base(Path::new(&repo_root), wd, base);

    // Counts (and the binary flag) from --numstat; the change kind from
    // --name-status. `core.quotePath=false` keeps non-ASCII paths verbatim so they
    // match what we hand back for the editor to open.
    let mut files: Vec<DiffFile> = Vec::new();
    let mut seen: std::collections::HashSet<String> = std::collections::HashSet::new();

    let status_by_path = parse_name_status(
        &git_output(wd, &["-c", "core.quotePath=false", "diff", "--name-status", &base])
            .unwrap_or_default(),
    );
    let numstat =
        git_output(wd, &["-c", "core.quotePath=false", "diff", "--numstat", &base]).unwrap_or_default();
    for line in numstat.lines() {
        let mut cols = line.splitn(3, '\t');
        let ins_raw = cols.next().unwrap_or("");
        let del_raw = cols.next().unwrap_or("");
        let path = match cols.next() {
            Some(p) if !p.is_empty() => p.to_owned(),
            _ => continue,
        };
        let binary = ins_raw == "-" || del_raw == "-";
        let insertions = ins_raw.parse().unwrap_or(0);
        let deletions = del_raw.parse().unwrap_or(0);
        let status = status_by_path
            .get(&path)
            .cloned()
            .unwrap_or_else(|| "modified".to_owned());
        let abs_path = if status == "deleted" {
            None
        } else {
            Some(wd.join(&path).to_string_lossy().into_owned())
        };
        seen.insert(path.clone());
        files.push(DiffFile { path, abs_path, status, insertions, deletions, binary, stamp: None });
    }

    // Untracked files never appear in `git diff` — list them separately and count
    // their lines as additions (the whole file is "new").
    let untracked =
        git_output(wd, &["-c", "core.quotePath=false", "ls-files", "--others", "--exclude-standard"])
            .unwrap_or_default();
    for path in untracked.lines() {
        if path.is_empty() || seen.contains(path) {
            continue;
        }
        let abs = wd.join(path);
        let (insertions, binary) = count_added_lines(&abs);
        files.push(DiffFile {
            path: path.to_owned(),
            abs_path: Some(abs.to_string_lossy().into_owned()),
            status: "untracked".to_owned(),
            insertions,
            deletions: 0,
            binary,
            stamp: None,
        });
    }

    files.sort_by(|a, b| a.path.cmp(&b.path));
    for f in &mut files {
        f.stamp = Some(file_stamp(f));
    }
    let files_changed = files.len() as u32;
    let insertions = files.iter().map(|f| f.insertions).sum();
    let deletions = files.iter().map(|f| f.deletions).sum();
    Ok(InstanceDiff { base, files, files_changed, insertions, deletions })
}

/// See `DiffFile::stamp`. A deleted or unreadable file stamps as `gone`.
fn file_stamp(f: &DiffFile) -> String {
    let disk = f
        .abs_path
        .as_deref()
        .and_then(|p| std::fs::metadata(p).ok())
        .map(|m| {
            let mtime = m
                .modified()
                .ok()
                .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
                .map_or(0, |d| d.as_nanos());
            format!("{}@{mtime}", m.len())
        })
        .unwrap_or_else(|| "gone".to_owned());
    format!("{disk}:+{}-{}", f.insertions, f.deletions)
}

/// One file's unified diff against the base (step 2.7) — fetched on demand when the
/// user selects a file in the panel. `untracked` files have no base version, so we
/// synthesize an all-added diff from the file's current content.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileDiff {
    pub path: String,
    pub base: String,
    /// Unified-diff text — each line led by `+`/`-`/` `/`@`. Empty when binary.
    pub text: String,
    pub binary: bool,
    pub untracked: bool,
}

/// Read one file's unified diff for the Diff/Review panel (step 2.7). For tracked
/// files this is `git diff <base> -- <path>` (untrimmed, so leading context isn't
/// lost); for `untracked` files it's an all-added synthesis from disk.
#[tauri::command]
pub fn instance_file_diff(
    working_dir: String,
    base: String,
    path: String,
    untracked: bool,
) -> Result<FileDiff, String> {
    let wd = Path::new(&working_dir);
    if untracked {
        let (text, binary) = synth_added_diff(&wd.join(&path));
        return Ok(FileDiff { path, base, text, binary, untracked: true });
    }
    let out = git_stdout(wd, &["-c", "core.quotePath=false", "diff", &base, "--", &path])
        .unwrap_or_default();
    let binary = out.contains("Binary files ");
    Ok(FileDiff {
        text: if binary { String::new() } else { out },
        path,
        base,
        binary,
        untracked: false,
    })
}

/// Larger than this on either side, the review panel shows git's unified diff
/// instead of the two whole versions (step V1) — the guard against pathological
/// files that the old 4,000-line cap was.
const MAX_VERSION_BYTES: usize = 2 * 1024 * 1024;

/// Both sides of one file for the review panel's merge view (step V1): the file at
/// the base and in the working tree, read in one call.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileVersions {
    pub path: String,
    pub base: String,
    /// The file at `base`; `None` when it didn't exist there (added, untracked).
    pub original: Option<String>,
    /// The working-tree file; `None` when it is gone (deleted).
    pub current: Option<String>,
    /// Either side has a NUL byte or isn't UTF-8 — no text to show.
    pub binary: bool,
    /// Either side is over `MAX_VERSION_BYTES`; the texts are left out.
    pub too_large: bool,
    /// The working-tree file uses CRLF, so a save from the panel writes CRLF back.
    pub crlf: bool,
}

/// Read one file at `base` (`git show <base>:<path>`) and on disk (step V1). `path`
/// is the diff list's path, relative to the repo top level as git prints it.
#[tauri::command]
pub fn instance_file_versions(
    working_dir: String,
    base: String,
    path: String,
    untracked: bool,
) -> Result<FileVersions, String> {
    let wd = Path::new(&working_dir);
    let mut out = FileVersions {
        path: path.clone(),
        base: base.clone(),
        original: None,
        current: None,
        binary: false,
        too_large: false,
        crlf: false,
    };
    if !untracked {
        // A failed `show` means the path isn't in the base: an added file.
        let spec = format!("{base}:{path}");
        if let Ok(o) = run::exec(wd, Spec::local(&["show", &spec])) {
            if o.ok {
                out.original = text_side(o.raw, &mut out);
            }
        }
    }
    match std::fs::read(wd.join(&path)) {
        Ok(bytes) => {
            out.crlf = bytes.windows(2).any(|w| w == [b'\r', b'\n']);
            out.current = text_side(bytes, &mut out);
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
        Err(e) => return Err(format!("cannot read {path}: {e}")),
    }
    if out.binary || out.too_large {
        out.original = None;
        out.current = None;
    }
    Ok(out)
}

/// One side of `FileVersions` as text, or `None` with the reason flagged.
fn text_side(bytes: Vec<u8>, out: &mut FileVersions) -> Option<String> {
    if bytes.len() > MAX_VERSION_BYTES {
        out.too_large = true;
        return None;
    }
    if bytes.iter().take(8000).any(|&b| b == 0) {
        out.binary = true;
        return None;
    }
    String::from_utf8(bytes).map_err(|_| out.binary = true).ok()
}

/// Pick the ref to diff an instance's working dir against (step 2.7). An explicit
/// `base` wins. Otherwise a *linked worktree* (a dir other than the repo root)
/// diffs against the main repo's current branch — the branch it would integrate
/// into, mirroring `worktree_teardown_info`. A root instance diffs against `HEAD`,
/// surfacing the agent's uncommitted (and any committed) work since HEAD.
fn resolve_base(repo_root: &Path, working_dir: &Path, explicit: Option<String>) -> String {
    if let Some(b) = explicit.map(|s| s.trim().to_owned()).filter(|s| !s.is_empty()) {
        return b;
    }
    if !same_path(repo_root, working_dir) {
        if let Some(b) =
            git_output(repo_root, &["rev-parse", "--abbrev-ref", "HEAD"]).filter(|b| b != "HEAD")
        {
            return b;
        }
        if let Some(b) = detect_default_branch(repo_root) {
            return b;
        }
    }
    "HEAD".to_owned()
}

/// Parse `git diff --name-status` into a `path → status` map. Status letters map to
/// our display vocabulary; unknown letters fall back to "modified". (No `-M`, so we
/// only ever see single-path A/M/D/T lines — see `instance_diff`.)
fn parse_name_status(out: &str) -> std::collections::HashMap<String, String> {
    let mut map = std::collections::HashMap::new();
    for line in out.lines() {
        let mut cols = line.splitn(2, '\t');
        let code = cols.next().unwrap_or("");
        let path = match cols.next() {
            Some(p) if !p.is_empty() => p,
            _ => continue,
        };
        let status = match code.chars().next() {
            Some('A') => "added",
            Some('D') => "deleted",
            Some('T') => "typechange",
            Some('M') => "modified",
            _ => "modified",
        };
        map.insert(path.to_owned(), status.to_owned());
    }
    map
}

/// Count a file's lines (as all-added) and detect binary, for an untracked entry.
/// A NUL byte in the first chunk marks it binary (git's own heuristic); an unreadable
/// file counts as 0 lines, non-binary.
fn count_added_lines(path: &Path) -> (u32, bool) {
    match std::fs::read(path) {
        Ok(bytes) => {
            if bytes.iter().take(8000).any(|&b| b == 0) {
                return (0, true);
            }
            let text = String::from_utf8_lossy(&bytes);
            let mut n = text.lines().count() as u32;
            // A trailing newline-less final line still counts; `lines()` already
            // yields it, but an empty file has zero lines.
            if text.is_empty() {
                n = 0;
            }
            (n, false)
        }
        Err(_) => (0, false),
    }
}

/// Synthesize an all-added unified diff for an untracked file from its content, so
/// the panel renders it the same way as a tracked diff. Returns empty text + binary
/// when the file is binary or unreadable.
fn synth_added_diff(path: &Path) -> (String, bool) {
    let bytes = match std::fs::read(path) {
        Ok(b) => b,
        Err(_) => return (String::new(), false),
    };
    if bytes.iter().take(8000).any(|&b| b == 0) {
        return (String::new(), true);
    }
    let text = String::from_utf8_lossy(&bytes);
    if text.is_empty() {
        return (String::new(), false);
    }
    let lines: Vec<&str> = text.lines().collect();
    let mut out = format!("@@ -0,0 +1,{} @@\n", lines.len());
    for line in lines {
        out.push('+');
        out.push_str(line);
        out.push('\n');
    }
    (out, false)
}

/// True when two paths point at the same location (canonicalized; falls back to a
/// raw compare when either can't be canonicalized).
fn same_path(a: &Path, b: &Path) -> bool {
    match (std::fs::canonicalize(a), std::fs::canonicalize(b)) {
        (Ok(x), Ok(y)) => x == y,
        _ => a == b,
    }
}

/// Like `git_output` but returns stdout **untrimmed** — diff text must keep its
/// leading/trailing whitespace and newlines intact. `None` on a missing/erroring git.
fn git_stdout(path: &Path, args: &[&str]) -> Option<String> {
    let out = run::exec(path, Spec::local(args)).ok()?;
    if !out.ok {
        return None;
    }
    Some(out.stdout)
}

/// Run `git -C <path> <args>`, returning trimmed stdout on success or the captured
/// stderr on failure. Unlike `git_output` (which swallows errors into `None`), this
/// surfaces *why* a command failed so provisioning can report it to the user.
fn git_run(path: &Path, args: &[&str]) -> Result<String, String> {
    finish(run::exec(path, Spec::local(args))?, args, false)
}

/// A cancellable `git_run` for commands that talk to a remote (G8): a longer
/// deadline, and the child registered under `path` so `git_cancel` can end it.
/// Reports the full output on failure the way `git_run_full` does — an auth
/// failure's useful half ("could not read Username for …") is often on stdout.
fn git_run_net(path: &Path, args: &[&str]) -> Result<String, String> {
    let key = path.to_string_lossy().into_owned();
    finish(run::exec(path, Spec::network(args, &key))?, args, true)
}

/// Turn a completed invocation into the `Result<String, String>` the commands
/// hand the frontend. `full` picks how much of a failure to report: stderr only
/// (the concise shape most write paths want), or stderr *and* stdout for the
/// commands whose interesting half lands on stdout.
fn finish(out: run::Output, args: &[&str], full: bool) -> Result<String, String> {
    let stdout = out.stdout.trim().to_owned();
    let stderr = out.stderr.trim().to_owned();
    if out.ok {
        // Rebase and fetch report progress on stderr and say nothing on stdout;
        // merge is the other way round. Prefer whichever spoke.
        return Ok(if full && stdout.is_empty() { stderr } else { stdout });
    }
    let joined = if full {
        [stderr, stdout]
            .into_iter()
            .filter(|s| !s.is_empty())
            .collect::<Vec<_>>()
            .join("\n")
    } else {
        stderr
    };
    Err(if joined.is_empty() {
        format!("git {} failed", args.first().copied().unwrap_or("command"))
    } else {
        joined
    })
}

// ---------------------------------------------------------------------------
// Git panel (step 3.11) — design §5 "Git" / §7. A project-scoped repo lens:
// history, branches, working tree, stash, and remote ops — the repo-level
// counterpart to the instance-scoped Diff/Review panel (step 2.7).
//
// Read paths each run a *single* batched `git` command (a whole log, the whole
// branch list, the whole status — never one invocation per row); write paths
// shell out exactly like the worktree code above. Design §9 allows "git2 or
// shell-out"; we stay shell-out for consistency with the rest of this module —
// one toolchain, the same `CREATE_NO_WINDOW` + error-capture helpers, and no
// libgit2 build dependency. Destructive ops (branch -D, discard, clean,
// force-push) are gated behind a confirm in the UI, not here.

/// Field/record separators for `git log --format` (and friends): characters that
/// never occur in commit metadata, so a subject with spaces/commas/newlines stays
/// in one piece. ASCII unit-separator (0x1f) between fields, record-separator
/// (0x1e) between commits.
const US: char = '\u{1f}';
const RS: char = '\u{1e}';

/// One commit in the history view (step 3.11).
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Commit {
    pub sha: String,
    pub short: String,
    pub subject: String,
    pub author: String,
    /// Author date, epoch seconds (the panel formats it locally).
    pub date: i64,
    /// Parent SHAs (≥2 ⇒ a merge) — lets the panel draw a minimal graph gutter.
    pub parents: Vec<String>,
    /// Ref decorations on this commit (branch tips, tags), e.g. `main`, `tag: v1`.
    pub refs: Vec<String>,
}

/// Which slice of history to read (G7). Every field maps to a `git log` argument,
/// so the filtering happens *in git*: the panel used to fetch a fixed 200 commits
/// and had no way to look past them, and sieving those 200 client-side would have
/// been a search of the window rather than of the repo.
#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct LogQuery {
    /// How many commits to read (default 200, hard-capped at 2000).
    pub limit: Option<u32>,
    /// How many to skip first — the *load more* cursor.
    pub skip: Option<u32>,
    /// What to walk: a branch / tag / SHA, the literal `--all`, or `None` for HEAD.
    pub reference: Option<String>,
    /// Commit-message text. Matched literally and case-insensitively, so a typed
    /// `(` is a bracket rather than a regex error.
    pub search: Option<String>,
    pub author: Option<String>,
    /// Only commits touching this path.
    pub path: Option<String>,
    /// `--since` / `--until`, parsed by git — `2 weeks ago` works as well as a date.
    pub since: Option<String>,
    pub until: Option<String>,
}

/// The `git log --format` string every history read shares. Field order is fixed
/// by `parse_log`; the subject stays last because it's the one field that could
/// carry something odd.
fn log_format() -> String {
    format!("--format=%H{US}%h{US}%an{US}%at{US}%P{US}%D{US}%s{RS}")
}

/// Parse `log_format()` output into commits, newest first.
fn parse_log(out: &str) -> Vec<Commit> {
    let mut commits = Vec::new();
    for rec in out.split(RS) {
        let rec = rec.trim_matches(|c| c == '\n' || c == '\r');
        if rec.is_empty() {
            continue;
        }
        let mut f = rec.split(US);
        let sha = f.next().unwrap_or("").to_owned();
        if sha.is_empty() {
            continue;
        }
        let short = f.next().unwrap_or("").to_owned();
        let author = f.next().unwrap_or("").to_owned();
        let date = f.next().unwrap_or("").trim().parse::<i64>().unwrap_or(0);
        let parents = f
            .next()
            .unwrap_or("")
            .split_whitespace()
            .map(str::to_owned)
            .collect();
        let refs = f
            .next()
            .unwrap_or("")
            .split(", ")
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_owned)
            .collect();
        let subject = f.next().unwrap_or("").to_owned();
        commits.push(Commit { sha, short, subject, author, date, parents, refs });
    }
    commits
}

/// A ref about to reach git as a bare argument (G7). Everything else the panel
/// sends — search text, author, dates — is embedded in a single `--flag=value`
/// argument and can't be mistaken for an option, but a ref stands alone: one that
/// starts with `-` would arrive as a flag. Names starting with `-` aren't legal
/// refs anyway, so refusing them costs nothing.
fn safe_ref(reference: &str) -> Result<&str, String> {
    let r = reference.trim();
    if r.is_empty() {
        return Err("no ref given".into());
    }
    if r.starts_with('-') {
        return Err(format!("not a ref: {r}"));
    }
    Ok(r)
}

/// When the repo's latest commit on any branch was made (epoch seconds), or `None`
/// when `repo_root` isn't a repo or has no commits (office plan O0.3).
pub fn last_commit_at(repo_root: &Path) -> Option<i64> {
    git_output(repo_root, &["log", "--all", "-1", "--format=%ct"])?.parse().ok()
}

/// How many commits on any branch were made at or after `since` (epoch seconds), or
/// `None` when `repo_root` isn't a repo (office plan O1.6: commits today).
pub fn commits_since(repo_root: &Path, since: i64) -> Option<u32> {
    if git_output(repo_root, &["rev-parse", "--git-dir"]).is_none() {
        return None;
    }
    let since = format!("--since=@{since}");
    let out = git_output(repo_root, &["log", "--all", &since, "--format=%ct"]).unwrap_or_default();
    Some(out.lines().filter(|l| !l.trim().is_empty()).count() as u32)
}

/// History for a project's repo (step 3.11, extended in G7): commits newest first,
/// filtered and paged by `query`. Pure inspection, and still a single invocation
/// however many filters are set.
#[tauri::command]
pub fn git_log(repo_root: String, query: Option<LogQuery>) -> Result<Vec<Commit>, String> {
    let q = query.unwrap_or_default();
    let root = Path::new(&repo_root);
    let mut args: Vec<String> = vec![
        "-c".into(),
        "core.quotePath=false".into(),
        "log".into(),
        "--no-color".into(),
        "-n".into(),
        q.limit.unwrap_or(200).clamp(1, 2000).to_string(),
        format!("--skip={}", q.skip.unwrap_or(0)),
        log_format(),
    ];

    let text = |v: &Option<String>| -> Option<String> {
        v.as_deref().map(str::trim).filter(|s| !s.is_empty()).map(str::to_owned)
    };

    // `--all` is a flag, not a ref, and it's the one bare argument here that's
    // allowed to start with a dash.
    if let Some(r) = text(&q.reference) {
        if r == "--all" || r == "all" {
            args.push("--all".into());
        } else {
            args.push(safe_ref(&r)?.to_owned());
        }
    }
    let search = text(&q.search);
    let author = text(&q.author);
    if let Some(s) = &search {
        args.push(format!("--grep={s}"));
    }
    if let Some(a) = &author {
        args.push(format!("--author={a}"));
    }
    if search.is_some() || author.is_some() {
        // Both limiting patterns are typed into a search box, not written as
        // regexes: `-F` keeps an unbalanced bracket a character rather than an
        // error, and `-i` is what anyone typing lowercase into a filter expects.
        args.push("--fixed-strings".into());
        args.push("--regexp-ignore-case".into());
    }
    if let Some(s) = text(&q.since) {
        args.push(format!("--since={s}"));
    }
    if let Some(u) = text(&q.until) {
        args.push(format!("--until={u}"));
    }
    if let Some(p) = text(&q.path) {
        args.push("--".into());
        args.push(p);
    }

    let argv: Vec<&str> = args.iter().map(String::as_str).collect();
    Ok(parse_log(&git_stdout(root, &argv).unwrap_or_default()))
}

/// One local branch in the branch list (step 3.11), with its upstream tracking.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Branch {
    pub name: String,
    /// The configured upstream (e.g. `origin/main`), or `None` if unset.
    pub upstream: Option<String>,
    pub ahead: u32,
    pub behind: u32,
    /// True for the currently checked-out branch.
    pub is_head: bool,
    /// The branch tip's short SHA.
    pub short: String,
    /// The tip commit's subject (G4) — a branch name alone rarely says what's on it.
    pub subject: String,
    /// The tip's committer date, epoch seconds (G4); 0 when git didn't give one.
    pub date: i64,
    /// The path of *another* worktree that has this branch checked out (G4), or
    /// `None`. Git refuses to check such a branch out here, so the panel marks the
    /// row instead of letting the click fail.
    pub worktree: Option<String>,
    /// That worktree is the project's own folder (the main worktree), which only
    /// happens when the panel is looking at a linked one. It's never cleaned up.
    pub worktree_main: bool,
}

/// The project's branches (step 3.11): local branches with ahead/behind, the
/// current branch (or a detached-HEAD flag), and the remote branch names.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Branches {
    /// The checked-out branch, or `None` when HEAD is detached.
    pub current: Option<String>,
    pub detached: bool,
    pub local: Vec<Branch>,
    pub remote: Vec<String>,
    /// Configured remote *names* (`origin`, …) — G4, so the branch tab can group
    /// `remote` per remote instead of under one flat heading. Carried here rather
    /// than in a separate `git_remotes` command: it's the same read the panel
    /// already makes, and a second round trip would buy nothing.
    pub remotes: Vec<String>,
}

#[tauri::command]
pub fn git_branches(repo_root: String) -> Result<Branches, String> {
    let root = Path::new(&repo_root);
    // Subject stays last: it's the only field that could plausibly carry something
    // odd, and anything trailing it would shift if it ever did.
    let fmt = format!(
        "%(HEAD){US}%(refname:short){US}%(upstream:short){US}%(upstream:track){US}%(objectname:short){US}%(committerdate:unix){US}%(contents:subject)"
    );
    let out = git_stdout(root, &["branch", "--format", &fmt]).unwrap_or_default();
    let held = worktree_branches(root);
    let mut local = Vec::new();
    let mut current = None;
    for line in out.lines() {
        if line.trim().is_empty() {
            continue;
        }
        let mut f = line.split(US);
        let head = f.next().unwrap_or("").trim();
        let name = f.next().unwrap_or("").to_owned();
        if name.is_empty() {
            continue;
        }
        let upstream = f.next().unwrap_or("").trim();
        let track = f.next().unwrap_or("");
        let short = f.next().unwrap_or("").to_owned();
        let date = f.next().unwrap_or("").trim().parse::<i64>().unwrap_or(0);
        let subject = f.next().unwrap_or("").trim().to_owned();
        let is_head = head == "*";
        if is_head {
            current = Some(name.clone());
        }
        let (ahead, behind) = parse_track(track);
        // The current worktree is in that map too, under the branch it has checked
        // out — which is this one when `is_head`. Skipping it there is what makes
        // the flag mean "held *somewhere else*" without comparing any paths.
        let (worktree, worktree_main) = match held.get(&name).filter(|_| !is_head) {
            Some((path, main)) => (Some(path.clone()), *main),
            None => (None, false),
        };
        local.push(Branch {
            name,
            upstream: (!upstream.is_empty()).then(|| upstream.to_owned()),
            ahead,
            behind,
            is_head,
            short,
            subject,
            date,
            worktree,
            worktree_main,
        });
    }
    // HEAD is detached when no branch row was the current one, yet HEAD resolves.
    let detached = current.is_none()
        && git_output(root, &["rev-parse", "--abbrev-ref", "HEAD"]).as_deref() == Some("HEAD");
    let remote = git_stdout(root, &["branch", "-r", "--format", "%(refname:short)"])
        .unwrap_or_default()
        .lines()
        .map(str::trim)
        .filter(|s| !s.is_empty() && !s.ends_with("/HEAD"))
        .map(str::to_owned)
        .collect();
    let remotes = git_stdout(root, &["remote"])
        .unwrap_or_default()
        .lines()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_owned)
        .collect();
    Ok(Branches { current, detached, local, remote, remotes })
}

/// Branch name → the path of the worktree holding it (G4), read from a single
/// `git worktree list --porcelain`. Git refuses to check out a branch that's
/// already checked out in another worktree; until now that surfaced as a raw error
/// string *after* the click. Display-only — the worktree lifecycle itself stays an
/// instance-card action (steps 2.4 / 2.5).
///
/// Each path comes with whether it's the main worktree — the first record git prints.
fn worktree_branches(root: &Path) -> std::collections::HashMap<String, (String, bool)> {
    let mut map = std::collections::HashMap::new();
    let Some(out) = git_stdout(root, &["worktree", "list", "--porcelain"]) else {
        return map;
    };
    // Records are blank-line separated, `worktree <path>` first and an optional
    // `branch <ref>` later; a detached worktree has no branch line at all.
    let mut path: Option<&str> = None;
    let mut records = 0usize;
    for line in out.lines() {
        let line = line.trim_end();
        if let Some(p) = line.strip_prefix("worktree ") {
            path = Some(p.trim());
            records += 1;
        } else if let Some(b) = line.strip_prefix("branch ") {
            let b = b.trim();
            let name = b.strip_prefix("refs/heads/").unwrap_or(b);
            if let Some(p) = path {
                map.insert(name.to_owned(), (p.to_owned(), records == 1));
            }
        } else if line.is_empty() {
            path = None;
        }
    }
    map
}

/// Parse git's `%(upstream:track)` token — `[ahead 1, behind 2]`, `[ahead 3]`,
/// `[behind 4]`, `[gone]`, or empty — into `(ahead, behind)`.
fn parse_track(track: &str) -> (u32, u32) {
    let mut ahead = 0;
    let mut behind = 0;
    let inner = track.trim().trim_start_matches('[').trim_end_matches(']');
    for part in inner.split(',') {
        let p = part.trim();
        if let Some(n) = p.strip_prefix("ahead ") {
            ahead = n.trim().parse().unwrap_or(0);
        } else if let Some(n) = p.strip_prefix("behind ") {
            behind = n.trim().parse().unwrap_or(0);
        }
    }
    (ahead, behind)
}

/// One entry in the working-tree status (step 3.11). The porcelain `XY` pair:
/// `index` is the staged column, `worktree` the unstaged column (each `M`/`A`/
/// `D`/`R`/`C`/`U`/`?`/` `). The panel buckets these into conflicted/staged/
/// unstaged/untracked.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StatusEntry {
    pub path: String,
    pub index: String,
    pub worktree: String,
    pub untracked: bool,
    /// The file is unmerged (G6) — it belongs to *neither* the staged nor the
    /// unstaged bucket, whatever its two chars would otherwise suggest.
    pub conflicted: bool,
}

/// True for the porcelain `XY` pairs that mean **unmerged** (G6): `DD`, `AU`,
/// `UD`, `UA`, `DU`, `AA`, `UU`.
///
/// An explicit list rather than "either column is `U`", because `AA` (both added)
/// and `DD` (both deleted) carry no `U` at all — and missing those is half of the
/// bug this fixes: a conflicted file satisfied the panel's staged *and* unstaged
/// filters and rendered in two groups at once, where staging it silently marked
/// it resolved with nothing on screen saying so.
fn is_conflicted(index: &str, worktree: &str) -> bool {
    matches!(
        (index, worktree),
        ("D", "D") | ("A", "U") | ("U", "D") | ("U", "A") | ("D", "U") | ("A", "A") | ("U", "U")
    )
}

#[tauri::command]
pub fn git_status_entries(repo_root: String) -> Result<Vec<StatusEntry>, String> {
    let root = Path::new(&repo_root);
    // `-z` (NUL-terminated) is essential: without it, porcelain C-quotes any path
    // with a space/quote/control char (e.g. `"Art/Impacted2.0 SDF.asset"`), and
    // `core.quotePath=false` only suppresses quoting of non-ASCII bytes, not those.
    // We'd then hand the literal quotes to `git add` and it would reject the
    // pathspec. With `-z`, paths come through verbatim and records are NUL-split.
    let out = git_stdout(
        root,
        &[
            "-c",
            "core.quotePath=false",
            "status",
            "--porcelain=v1",
            "-z",
            "--untracked-files=all",
        ],
    )
    .unwrap_or_default();
    let mut entries = Vec::new();
    let mut fields = out.split('\0');
    while let Some(record) = fields.next() {
        // Each record is `XY <path>`; the first three bytes are ASCII so slicing
        // by byte index is safe even when the path itself is non-ASCII.
        if record.len() < 4 {
            continue;
        }
        let index = &record[0..1];
        let worktree = &record[1..2];
        let path = record[3..].to_owned();
        // Renames/copies emit the new path here and the old path as the *next*
        // NUL-separated field — consume and discard it so it isn't mis-parsed as
        // its own record.
        if index == "R" || index == "C" || worktree == "R" || worktree == "C" {
            fields.next();
        }
        entries.push(StatusEntry {
            path,
            conflicted: is_conflicted(index, worktree),
            index: index.to_owned(),
            worktree: worktree.to_owned(),
            untracked: index == "?",
        });
    }
    entries.sort_by(|a, b| a.path.cmp(&b.path));
    Ok(entries)
}

/// One stash entry (step 3.11): its ref (`stash@{0}`) and one-line description.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Stash {
    pub reference: String,
    pub message: String,
}

#[tauri::command]
pub fn git_stash_list(repo_root: String) -> Result<Vec<Stash>, String> {
    let root = Path::new(&repo_root);
    let fmt = format!("%gd{US}%s");
    let out = git_stdout(root, &["stash", "list", &format!("--format={fmt}")]).unwrap_or_default();
    let mut stashes = Vec::new();
    for line in out.lines() {
        if line.trim().is_empty() {
            continue;
        }
        let mut f = line.split(US);
        let reference = f.next().unwrap_or("").to_owned();
        if reference.is_empty() {
            continue;
        }
        let message = f.next().unwrap_or("").to_owned();
        stashes.push(Stash { reference, message });
    }
    Ok(stashes)
}

/// The files a commit changed (step 3.11) — the per-commit changed-file list shown
/// when you click a row in the history. Renames are *not* detected (no `-M`), so a
/// rename shows as an add + delete and the `--numstat`/`--name-status` paths stay
/// aligned (same simplification as `instance_diff`). `abs_path` is always `None`:
/// this is historical content, not the working tree, so it isn't inline-editable.
#[tauri::command]
pub fn git_commit_files(repo_root: String, sha: String) -> Result<Vec<DiffFile>, String> {
    let root = Path::new(&repo_root);
    let status_by_path = parse_name_status(
        &git_output(
            root,
            &["-c", "core.quotePath=false", "show", "--name-status", "--format=", &sha],
        )
        .unwrap_or_default(),
    );
    let numstat = git_output(
        root,
        &["-c", "core.quotePath=false", "show", "--numstat", "--format=", &sha],
    )
    .unwrap_or_default();
    let mut files = Vec::new();
    for line in numstat.lines() {
        let mut cols = line.splitn(3, '\t');
        let ins_raw = cols.next().unwrap_or("");
        let del_raw = cols.next().unwrap_or("");
        let path = match cols.next() {
            Some(p) if !p.is_empty() => p.to_owned(),
            _ => continue,
        };
        let binary = ins_raw == "-" || del_raw == "-";
        let status = status_by_path
            .get(&path)
            .cloned()
            .unwrap_or_else(|| "modified".to_owned());
        files.push(DiffFile {
            path,
            abs_path: None,
            status,
            insertions: ins_raw.parse().unwrap_or(0),
            deletions: del_raw.parse().unwrap_or(0),
            binary,
            stamp: None,
        });
    }
    files.sort_by(|a, b| a.path.cmp(&b.path));
    Ok(files)
}

/// One file's unified diff within a commit (step 3.11) — fetched on demand when a
/// changed file is selected in the history. `git show --format=` drops the commit
/// header, leaving just the file's patch (which `git` already diffs against the
/// commit's parent). Empty text + `binary` for a binary blob.
#[tauri::command]
pub fn git_commit_file_diff(
    repo_root: String,
    sha: String,
    path: String,
) -> Result<FileDiff, String> {
    let root = Path::new(&repo_root);
    let out = git_stdout(
        root,
        &["-c", "core.quotePath=false", "show", "--format=", &sha, "--", &path],
    )
    .unwrap_or_default();
    let binary = out.contains("Binary files ");
    Ok(FileDiff {
        text: if binary { String::new() } else { out },
        path,
        base: sha,
        binary,
        untracked: false,
    })
}

// --- write paths (each shells out; the UI gates the destructive ones) --------

/// Check out a branch, tag, or commit (step 3.11). On success returns git's
/// stdout; on a dirty-tree / unknown-ref failure returns git's stderr message.
#[tauri::command]
pub fn git_checkout(repo_root: String, reference: String) -> Result<String, String> {
    git_run(Path::new(&repo_root), &["checkout", &reference])
}

/// Create a branch (step 3.11), optionally from `start_point` and optionally
/// checking it out. With `checkout` it's `checkout -b`; otherwise `branch`.
#[tauri::command]
pub fn git_create_branch(
    repo_root: String,
    name: String,
    start_point: Option<String>,
    checkout: bool,
) -> Result<String, String> {
    let sp = start_point.map(|s| s.trim().to_owned()).filter(|s| !s.is_empty());
    let mut args: Vec<&str> = if checkout {
        vec!["checkout", "-b", name.as_str()]
    } else {
        vec!["branch", name.as_str()]
    };
    if let Some(s) = sp.as_deref() {
        args.push(s);
    }
    git_run(Path::new(&repo_root), &args)
}

/// Rename a branch (step 3.11).
#[tauri::command]
pub fn git_rename_branch(repo_root: String, old: String, new: String) -> Result<String, String> {
    git_run(Path::new(&repo_root), &["branch", "-m", &old, &new])
}

/// Delete a branch (step 3.11). `force` uses `-D` (drops unmerged work) — gated
/// behind a confirm in the UI; the default `-d` refuses to delete unmerged work.
#[tauri::command]
pub fn git_delete_branch(repo_root: String, name: String, force: bool) -> Result<String, String> {
    git_run(
        Path::new(&repo_root),
        &["branch", if force { "-D" } else { "-d" }, &name],
    )
}

/// Stage paths (step 3.11) — `git add`, which also stages deletions.
#[tauri::command]
pub fn git_stage(repo_root: String, paths: Vec<String>) -> Result<String, String> {
    let mut args = vec!["add", "--"];
    args.extend(paths.iter().map(String::as_str));
    git_run(Path::new(&repo_root), &args)
}

/// Unstage paths (step 3.11) — `git restore --staged`, leaving the working tree
/// changes in place.
#[tauri::command]
pub fn git_unstage(repo_root: String, paths: Vec<String>) -> Result<String, String> {
    let mut args = vec!["restore", "--staged", "--"];
    args.extend(paths.iter().map(String::as_str));
    git_run(Path::new(&repo_root), &args)
}

/// Discard tracked changes to paths (step 3.11) — revert both the staged and the
/// working-tree copy to HEAD. Destructive (gated behind a confirm). Untracked
/// files aren't touched here — `git_clean` removes those.
#[tauri::command]
pub fn git_discard(repo_root: String, paths: Vec<String>) -> Result<String, String> {
    let mut args = vec!["restore", "--staged", "--worktree", "--source=HEAD", "--"];
    args.extend(paths.iter().map(String::as_str));
    git_run(Path::new(&repo_root), &args)
}

/// Remove untracked files/dirs at paths (step 3.11) — `git clean -fd`. Destructive
/// (gated behind a confirm); the working-tree counterpart to `git_discard`.
#[tauri::command]
pub fn git_clean(repo_root: String, paths: Vec<String>) -> Result<String, String> {
    let mut args = vec!["clean", "-fdq", "--"];
    args.extend(paths.iter().map(String::as_str));
    git_run(Path::new(&repo_root), &args)
}

/// Stash the working tree (step 3.11), optionally including untracked files and
/// with a message.
#[tauri::command]
pub fn git_stash_push(
    repo_root: String,
    message: Option<String>,
    include_untracked: bool,
) -> Result<String, String> {
    let msg = message.map(|m| m.trim().to_owned()).filter(|m| !m.is_empty());
    let mut args = vec!["stash", "push"];
    if include_untracked {
        args.push("--include-untracked");
    }
    if let Some(m) = msg.as_deref() {
        args.push("-m");
        args.push(m);
    }
    git_run(Path::new(&repo_root), &args)
}

/// Pop a stash back onto the working tree (step 3.11). A conflict surfaces git's
/// message for the user to resolve in the Project Shell.
#[tauri::command]
pub fn git_stash_pop(repo_root: String, reference: String) -> Result<String, String> {
    git_run(Path::new(&repo_root), &["stash", "pop", &reference])
}

/// Drop a stash without applying it (step 3.11) — destructive (gated by a confirm).
#[tauri::command]
pub fn git_stash_drop(repo_root: String, reference: String) -> Result<String, String> {
    git_run(Path::new(&repo_root), &["stash", "drop", &reference])
}

/// Apply a stash but *keep* it in the list (G3). The non-destructive half of
/// `git_stash_pop`, which until now was the only way to get a stash back: apply
/// lets the same stash be tried on more than one branch, and leaves it recoverable
/// if the result isn't what you wanted. A conflict surfaces git's message.
#[tauri::command]
pub fn git_stash_apply(repo_root: String, reference: String) -> Result<String, String> {
    git_run(Path::new(&repo_root), &["stash", "apply", &reference])
}

/// One stash's patch (G3) — pure inspection, so a stash can be read before you
/// decide to pop, apply, or drop it. Untracked files stashed with
/// `--include-untracked` don't appear: `git stash show`'s flag for them is too new
/// to rely on, and a missing patch reads better than a hard error on older git.
#[tauri::command]
pub fn git_stash_show(repo_root: String, reference: String) -> Result<String, String> {
    git_run(
        Path::new(&repo_root),
        &["-c", "core.quotePath=false", "stash", "show", "-p", "--no-color", &reference],
    )
}

/// Branch off a stash (G3) — `git stash branch`, which checks out a new branch at
/// the commit the stash was made on, applies the stash there, and drops it if that
/// succeeded. The escape hatch for a stash that no longer applies to HEAD. Moves
/// HEAD, so the UI runs it through the §6 shared-working-dir warning.
#[tauri::command]
pub fn git_stash_branch(
    repo_root: String,
    name: String,
    reference: String,
) -> Result<String, String> {
    git_run(Path::new(&repo_root), &["stash", "branch", &name, &reference])
}

/// Append patterns to the repo's `.gitignore` (G3 — the file row's "add to
/// .gitignore"), creating the file when it doesn't exist yet and skipping any
/// pattern it already lists verbatim. The path join happens here so the frontend
/// never has to guess the separator, and `fs::write_file` refuses to create new
/// files, so this can't route through the editor's write path.
///
/// Returns a short summary for the panel's notice line.
#[tauri::command]
pub fn git_ignore_add(repo_root: String, patterns: Vec<String>) -> Result<String, String> {
    let file = Path::new(&repo_root).join(".gitignore");
    let existing = std::fs::read_to_string(&file).unwrap_or_default();
    let present: std::collections::HashSet<&str> =
        existing.lines().map(str::trim).filter(|l| !l.is_empty()).collect();

    let mut added: Vec<String> = Vec::new();
    for p in patterns {
        let p = p.trim().to_owned();
        if p.is_empty() || present.contains(p.as_str()) || added.contains(&p) {
            continue;
        }
        added.push(p);
    }
    if added.is_empty() {
        return Ok("already in .gitignore".to_owned());
    }

    // Keep the file's own line ending habit rather than forcing `\n` into a CRLF
    // .gitignore — this is a tracked file, and a wholesale line-ending flip would
    // show up as every line changed in the very panel that wrote it.
    let crlf = existing.contains("\r\n");
    let eol = if crlf { "\r\n" } else { "\n" };
    let mut next = existing;
    if !next.is_empty() && !next.ends_with('\n') {
        next.push_str(eol);
    }
    for p in &added {
        next.push_str(p);
        next.push_str(eol);
    }
    std::fs::write(&file, next).map_err(|e| format!("cannot write .gitignore: {e}"))?;
    Ok(if added.len() == 1 {
        format!("added {} to .gitignore", added[0])
    } else {
        format!("added {} patterns to .gitignore", added.len())
    })
}

/// The repo's `origin` URL, or None (fleet plan F3.2: telling the same project apart
/// on several machines).
#[tauri::command]
pub fn git_origin_url(repo_root: String) -> Option<String> {
    git_output(Path::new(&repo_root), &["remote", "get-url", "origin"])
}

/// Fetch from a remote (step 3.11), pruning deleted remote branches. No remote ⇒
/// the default (usually `origin`).
#[tauri::command]
pub fn git_fetch(repo_root: String, remote: Option<String>) -> Result<String, String> {
    let r = remote.map(|s| s.trim().to_owned()).filter(|s| !s.is_empty());
    let mut args = vec!["fetch", "--prune"];
    if let Some(s) = r.as_deref() {
        args.push(s);
    }
    git_run_net(Path::new(&repo_root), &args)
}

/// Pull the current branch (step 3.11). A merge conflict / non-fast-forward
/// surfaces git's message; resolve in the Project Shell.
#[tauri::command]
pub fn git_pull(repo_root: String) -> Result<String, String> {
    git_run_net(Path::new(&repo_root), &["pull"])
}

/// Push the current branch (step 3.11; `set_upstream` added in G1). **Never**
/// auto-pushes — only called from an explicit button. `force` uses
/// `--force-with-lease` (refuses to clobber remote work it hasn't seen) rather than
/// a bare `--force`, and is gated by a confirm.
///
/// `set_upstream` is the *publish* path for a branch that has no upstream yet:
/// `push -u <remote> <branch>`, defaulting to `origin` (else the first configured
/// remote) and the checked-out branch. Without it a bare `push` on such a branch
/// just fails, which is the confusing shape the panel used to surface.
#[tauri::command]
pub fn git_push(
    repo_root: String,
    force: bool,
    set_upstream: bool,
    remote: Option<String>,
    branch: Option<String>,
) -> Result<String, String> {
    let root = Path::new(&repo_root);
    let mut args: Vec<String> = vec!["push".to_owned()];
    if force {
        args.push("--force-with-lease".to_owned());
    }
    if set_upstream {
        let remote = remote
            .map(|s| s.trim().to_owned())
            .filter(|s| !s.is_empty())
            .or_else(|| default_remote(root))
            .ok_or_else(|| "no remote configured to publish to".to_owned())?;
        let branch = branch
            .map(|s| s.trim().to_owned())
            .filter(|s| !s.is_empty())
            .or_else(|| current_branch(root))
            .ok_or_else(|| "HEAD is detached — check out a branch to publish it".to_owned())?;
        args.push("-u".to_owned());
        args.push(remote);
        args.push(branch);
    }
    let argv: Vec<&str> = args.iter().map(String::as_str).collect();
    git_run_net(root, &argv)
}

/// The repo's default push remote: `origin` when it exists, else the first
/// configured remote. `None` for a repo with no remotes at all.
fn default_remote(root: &Path) -> Option<String> {
    let out = git_output(root, &["remote"])?;
    let names: Vec<&str> = out.lines().map(str::trim).filter(|s| !s.is_empty()).collect();
    if names.contains(&"origin") {
        return Some("origin".to_owned());
    }
    names.first().map(|s| (*s).to_owned())
}

/// The checked-out branch's name, or `None` when HEAD is detached.
pub fn current_branch(root: &Path) -> Option<String> {
    git_output(root, &["rev-parse", "--abbrev-ref", "HEAD"]).filter(|b| b != "HEAD")
}

// --- commit composer (step G1) ----------------------------------------------

/// Commit the index (step G1) — the one operation the panel used to have no path
/// for at all. The message is handed to git via `-m`, so an editor never opens
/// (with no terminal attached that would hang the call forever). `stage_all` maps
/// to `commit -a`, which picks up *tracked* modifications only and never untracked
/// files. Returns the new commit's short SHA.
///
/// Everything that can go wrong — nothing staged, an unconfigured `user.email`, a
/// failing `pre-commit` hook — comes back as git's own stderr for the panel to show.
/// Hooks deliberately still run; this is not a `--no-verify` path.
#[tauri::command]
pub fn git_commit(
    repo_root: String,
    message: String,
    amend: bool,
    signoff: bool,
    allow_empty: bool,
    stage_all: bool,
) -> Result<String, String> {
    let msg = message.trim().to_owned();
    if msg.is_empty() {
        return Err("commit message is empty".to_owned());
    }
    let root = Path::new(&repo_root);
    let mut args = vec!["commit", "-m", msg.as_str()];
    if amend {
        args.push("--amend");
    }
    if signoff {
        args.push("--signoff");
    }
    if allow_empty {
        args.push("--allow-empty");
    }
    if stage_all {
        args.push("--all");
    }
    git_run(root, &args)?;
    Ok(git_output(root, &["rev-parse", "--short", "HEAD"]).unwrap_or_default())
}

/// HEAD's commit (step G1): its identity, full message, and *published* state —
/// what the commit box needs to prefill an amend and to warn that amending an
/// already-pushed commit will require a force-push.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HeadCommit {
    pub sha: String,
    pub short: String,
    /// The full message: subject, blank line, body — exactly as stored.
    pub message: String,
    /// The first line.
    pub subject: String,
    /// Everything after the subject's blank separator; empty when there's no body.
    pub body: String,
    /// The current branch's upstream (e.g. `origin/main`), or `None` if unset.
    pub upstream: Option<String>,
    /// True when HEAD is already contained in its upstream — amending it rewrites
    /// published history.
    pub pushed: bool,
}

/// Read HEAD's commit (step G1). `Ok(None)` for a repo with no commits yet — a
/// fresh repo is a normal state here, not an error. Three fixed scalar reads, not
/// one per row.
#[tauri::command]
pub fn git_head_commit(repo_root: String) -> Result<Option<HeadCommit>, String> {
    let root = Path::new(&repo_root);
    let fmt = format!("%H{US}%h{US}%B");
    let Some(out) = git_output(root, &["log", "-1", "--no-color", &format!("--format={fmt}")]) else {
        return Ok(None);
    };
    let mut f = out.split(US);
    let sha = f.next().unwrap_or("").trim().to_owned();
    if sha.is_empty() {
        return Ok(None);
    }
    let short = f.next().unwrap_or("").trim().to_owned();
    let message = f.next().unwrap_or("").trim().to_owned();
    let (subject, body) = split_message(&message);
    // `@{u}` fails outright when the branch has no upstream — that's "unpublished",
    // not an error worth surfacing.
    let upstream = git_output(root, &["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{u}"]);
    let pushed = upstream.is_some()
        && git_output(root, &["rev-list", "--count", "@{u}..HEAD"])
            .and_then(|n| n.parse::<u32>().ok())
            == Some(0);
    Ok(Some(HeadCommit { sha, short, message, subject, body, upstream, pushed }))
}

/// Split a commit message into subject (first line) and body (everything past the
/// blank separator line), the way git's own `%s` / `%b` do.
fn split_message(message: &str) -> (String, String) {
    let mut lines = message.lines();
    let subject = lines.next().unwrap_or("").trim_end().to_owned();
    let rest: Vec<&str> = lines.collect();
    let body = match rest.iter().position(|l| !l.trim().is_empty()) {
        Some(i) => rest[i..].join("\n").trim_end().to_owned(),
        None => String::new(),
    };
    (subject, body)
}

// --- branch operations (step G4) --------------------------------------------
// Merge, rebase, fast-forward, upstream, remote-branch delete: the §5 "Git"
// promise of "fast-forward/merge from the panel" that step 3.11 never built. All
// of these can *fail informatively* — a conflicting merge is a normal outcome, not
// a broken call — so they run through `git_run_full` and hand the whole message
// back for the panel to show in full.

/// `git_run`, but for commands whose failure is worth reading in full.
///
/// It returns **stdout as well as stderr** on failure: a merge that conflicts
/// exits non-zero having written `CONFLICT (content): …` and `Automatic merge
/// failed` to *stdout*, so `git_run` would report an empty error for the single
/// most interesting case.
///
/// It used to also force `GIT_EDITOR=true` (a merge that wants a commit message
/// would otherwise launch an editor against a process with no terminal and block
/// forever). G8 moved that to `run::harden`, where it covers every invocation —
/// the hazard was never specific to merges.
fn git_run_full(path: &Path, args: &[&str]) -> Result<String, String> {
    finish(run::exec(path, Spec::local(args))?, args, true)
}

/// Merge `reference` into the current branch (G4). `mode` picks the shape:
///
/// * `merge` — the default: fast-forward when it can, merge commit otherwise.
/// * `noFf` — always record a merge commit, even when a fast-forward was possible.
/// * `squash` — apply the changes and *stage* them without committing, so the
///   commit box writes the message.
/// * `ffOnly` — the branch-tab "fast-forward" item: advance the current branch
///   only if it's a strict ancestor, and refuse rather than merge if it isn't.
///
/// A conflict comes back as `Err` holding git's whole message; the working tree is
/// left mid-merge for the panel's banner (abort) and the user's editor.
#[tauri::command]
pub fn git_merge(repo_root: String, reference: String, mode: String) -> Result<String, String> {
    let mut args = vec!["merge"];
    match mode.as_str() {
        "merge" => args.push("--no-edit"),
        "noFf" => {
            args.push("--no-edit");
            args.push("--no-ff");
        }
        // No `--no-edit` beside these two: neither writes a commit message here
        // (squash doesn't commit at all), and git rejects the combination.
        "squash" => args.push("--squash"),
        "ffOnly" => args.push("--ff-only"),
        other => return Err(format!("unknown merge mode: {other}")),
    }
    args.push(&reference);
    git_run_full(Path::new(&repo_root), &args)
}

/// Abandon a conflicted merge and restore the pre-merge state (G4).
#[tauri::command]
pub fn git_merge_abort(repo_root: String) -> Result<String, String> {
    git_run_full(Path::new(&repo_root), &["merge", "--abort"])
}

/// Rebase the current branch onto `onto` (G4). Non-interactive by design — the
/// plan puts todo-list editing out of scope, and an interactive rebase would need
/// a terminal this process doesn't have.
#[tauri::command]
pub fn git_rebase(repo_root: String, onto: String) -> Result<String, String> {
    git_run_full(Path::new(&repo_root), &["rebase", &onto])
}

/// Drive a rebase that stopped (G4): `continue` after resolving, `skip` to drop
/// the offending commit, `abort` to put the branch back where it started.
#[tauri::command]
pub fn git_rebase_control(repo_root: String, action: String) -> Result<String, String> {
    let flag = match action.as_str() {
        "continue" => "--continue",
        "skip" => "--skip",
        "abort" => "--abort",
        other => return Err(format!("unknown rebase action: {other}")),
    };
    git_run_full(Path::new(&repo_root), &["rebase", flag])
}

/// Point a branch at an upstream (G4), or clear it when `upstream` is `None`.
/// Purely a config write — it moves nothing and fetches nothing.
#[tauri::command]
pub fn git_set_upstream(
    repo_root: String,
    branch: String,
    upstream: Option<String>,
) -> Result<String, String> {
    let root = Path::new(&repo_root);
    match upstream.map(|s| s.trim().to_owned()).filter(|s| !s.is_empty()) {
        Some(u) => {
            let flag = format!("--set-upstream-to={u}");
            git_run(root, &["branch", &flag, &branch])
        }
        None => git_run(root, &["branch", "--unset-upstream", &branch]),
    }
}

/// Delete a branch **on the remote** (G4) — `git push <remote> --delete <branch>`.
/// Destructive and irreversible from here, so the UI confirms it; `git_run_full`
/// because a rejected delete (protected branch, no permission) explains itself
/// across several lines.
#[tauri::command]
pub fn git_delete_remote_branch(
    repo_root: String,
    remote: String,
    branch: String,
) -> Result<String, String> {
    // A push, so it goes down the cancellable network path like the others.
    git_run_net(Path::new(&repo_root), &["push", &remote, "--delete", &branch])
}

/// Whether the repo is in the middle of something (G4's half of what the plan
/// files under G6).
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RepoState {
    /// `merge` / `rebase` / `cherry-pick` / `revert`, or `None` when idle.
    pub operation: Option<String>,
}

/// Detect a half-finished merge / rebase / cherry-pick / revert (G4).
///
/// The plan files `git_repo_state` under G6, but G4's own definition of done asks
/// for "a conflicting merge leaves the panel in a clear conflicted state with abort
/// available", and a banner driven only by the result of the command you just ran
/// would evaporate the moment the panel remounted — claiming the repo was clean
/// while it sat mid-merge. So the narrow half lands here: *which* operation is in
/// flight. G6 adds the conflicted-file grouping that goes beside it.
///
/// Read from the git dir rather than by parsing `git status`, because that's where
/// the state actually is; `--absolute-git-dir` resolves it correctly inside a
/// worktree, where `.git` is a file rather than a directory.
#[tauri::command]
pub fn git_repo_state(repo_root: String) -> Result<RepoState, String> {
    let Some(dir) = git_output(Path::new(&repo_root), &["rev-parse", "--absolute-git-dir"]) else {
        return Ok(RepoState { operation: None });
    };
    let dir = Path::new(&dir);
    // Rebase first: `rebase --continue` on a conflicted pick leaves both a
    // `REBASE_HEAD` and (for a merge-backend rebase) a `CHERRY_PICK_HEAD`, and
    // calling that a cherry-pick would offer the wrong controls.
    let operation = if dir.join("rebase-merge").is_dir() || dir.join("rebase-apply").is_dir() {
        Some("rebase")
    } else if dir.join("MERGE_HEAD").is_file() {
        Some("merge")
    } else if dir.join("CHERRY_PICK_HEAD").is_file() {
        Some("cherry-pick")
    } else if dir.join("REVERT_HEAD").is_file() {
        Some("revert")
    } else {
        None
    };
    Ok(RepoState { operation: operation.map(str::to_owned) })
}

// --- working tree: side-scoped diffs + hunk staging (step G5) ----------------
// Hunk staging is the feature that needs the *sides* kept apart. Until now the
// working-tree tab read one diff per file — `git diff HEAD` — which is the right
// thing to review but the wrong thing to apply from: a hunk cut out of a
// HEAD-based diff describes a file that may already be half-staged, and
// `git apply --cached` would be applying it against an index that doesn't match.
//
// So `git_file_diff` reads exactly one side (index→worktree, or HEAD→index), and
// `git_apply_patch` feeds a patch built from that side's hunks back to the same
// side. Old-side line numbers in each hunk are then exact, which is what lets the
// panel ship the selected hunks *verbatim* instead of renumbering them.

/// Run git with `input` on stdin, returning its whole output (stdout + stderr) on
/// failure the way `git_run_full` does — `git apply` says which line of the patch
/// it choked on, and that's the only useful thing to show when it does.
///
/// G5 wrote the patch and *then* read the reply, which would have deadlocked
/// against a child that filled its stdout pipe first — safe for `git apply` (one
/// file's diff in, a line or two of error out) but only by luck. G8's `run::exec`
/// writes stdin and drains both output pipes on their own threads, so the size of
/// the patch no longer has anything to do with whether this returns.
fn git_run_stdin(path: &Path, args: &[&str], input: &str) -> Result<String, String> {
    finish(run::exec(path, Spec::local(args).with_stdin(input))?, args, true)
}

/// One working-tree file's diff for **one side** (G5).
///
/// * `staged: false` — `git diff -- <path>`: index → working tree. Its hunks are
///   what "stage this hunk" applies (`--cached`).
/// * `staged: true` — `git diff --cached -- <path>`: HEAD → index. Its hunks are
///   what "unstage this hunk" applies in reverse.
/// * `untracked` — no side to diff against, so the same all-added synthesis the
///   review panel uses. Not applyable, and the panel says so.
#[tauri::command]
pub fn git_file_diff(
    repo_root: String,
    path: String,
    staged: bool,
    untracked: bool,
) -> Result<FileDiff, String> {
    let root = Path::new(&repo_root);
    if untracked {
        let (text, binary) = synth_added_diff(&root.join(&path));
        return Ok(FileDiff { path, base: "∅".into(), text, binary, untracked: true });
    }
    // `core.quotePath=false` for the guardrail's reason *and* a second one here: a
    // C-quoted path in the `diff --git` header would come back around as a patch
    // git apply couldn't match to a file.
    let mut args = vec!["-c", "core.quotePath=false", "diff"];
    if staged {
        args.push("--cached");
    }
    args.push("--");
    args.push(&path);
    let out = git_stdout(root, &args).unwrap_or_default();
    let binary = out.contains("Binary files ");
    Ok(FileDiff {
        text: if binary { String::new() } else { out },
        path,
        base: if staged { "HEAD".into() } else { "index".into() },
        binary,
        untracked: false,
    })
}

/// Apply a patch the panel built from selected hunks (G5).
///
/// The four combinations the working-tree tab uses:
///
/// | intent | `cached` | `reverse` |
/// |---|---|---|
/// | stage a hunk | true | false |
/// | unstage a hunk | true | true |
/// | discard a hunk | false | true |
///
/// (`cached: false, reverse: false` — applying a patch to the working tree — isn't
/// reachable from the panel, but the command doesn't forbid it.)
///
/// Rejects with git's own message, which names the patch line it failed on. That's
/// the honest failure here: it means the file moved under the panel between the
/// read and the click, and re-reading is the fix.
#[tauri::command]
pub fn git_apply_patch(
    repo_root: String,
    patch: String,
    cached: bool,
    reverse: bool,
) -> Result<String, String> {
    if patch.trim().is_empty() {
        return Err("nothing to apply".into());
    }
    // `--whitespace=nowarn`: the patch came out of `git diff` moments ago, so any
    // whitespace git would complain about is already in the file — warning about it
    // (or worse, "fixing" it) would corrupt a straight round trip.
    let mut args = vec!["apply", "--whitespace=nowarn"];
    if cached {
        args.push("--cached");
    }
    if reverse {
        args.push("--reverse");
    }
    args.push("-");
    // git rejects a patch whose last line has no newline ("corrupt patch at line N"),
    // and a trimmed-in-transit patch is easy to arrive at from the UI side.
    let mut text = patch;
    if !text.ends_with('\n') {
        text.push('\n');
    }
    git_run_stdin(Path::new(&repo_root), &args, &text)
}

// --- merge conflicts (step G6) ----------------------------------------------
// `checkout --ours/--theirs` is only half the story, and the half that's wrong on
// its own. Those flags read the index's *stages* — 1 base, 2 ours, 3 theirs — and
// a conflict where one side deleted the file has no stage for that side at all:
// `git checkout --theirs -- b.txt` on a modify/delete conflict fails outright with
// "path 'b.txt' does not have their version". "Take theirs" there means *delete
// the file*, so the resolve below reads the stages first and splits the paths into
// the ones it checks out and the ones it removes.

/// Resolve conflicted files by taking one side of the merge wholesale (G6).
///
/// `side` is `ours` (stage 2, the branch you're on) or `theirs` (stage 3, the one
/// being merged in). Per path:
///
/// * that side has a stage → `checkout --ours/--theirs` + `add` (the plan's shape)
/// * it doesn't → `rm -f`, because that side deleted the file and "take it" means
///   the deletion, not an error
///
/// Paths that aren't unmerged are skipped rather than failing the batch: a stale
/// selection after a background refresh is a normal way to get here.
///
/// Three git invocations at most, whatever the number of files — the same
/// batched-write shape the rest of the panel keeps.
#[tauri::command]
pub fn git_resolve(repo_root: String, paths: Vec<String>, side: String) -> Result<String, String> {
    let root = Path::new(&repo_root);
    let (want, flag) = match side.as_str() {
        "ours" => ('2', "--ours"),
        "theirs" => ('3', "--theirs"),
        other => return Err(format!("unknown side `{other}` — expected ours or theirs")),
    };
    if paths.is_empty() {
        return Err("nothing to resolve".into());
    }

    // One read for the whole batch. `ls-files -u -z` emits `<mode> <sha> <stage>\t
    // <path>` per stage, NUL-terminated — `-z` for the same reason status uses it,
    // and because without it a path with a tab in it would be unsplittable.
    let mut read: Vec<&str> = vec!["-c", "core.quotePath=false", "ls-files", "-u", "-z", "--"];
    read.extend(paths.iter().map(String::as_str));
    let out = git_stdout(root, &read).unwrap_or_default();
    let mut stages: std::collections::HashMap<String, Vec<char>> =
        std::collections::HashMap::new();
    for record in out.split('\0') {
        let Some((meta, path)) = record.split_once('\t') else {
            continue;
        };
        let Some(stage) = meta.split_whitespace().nth(2).and_then(|s| s.chars().next()) else {
            continue;
        };
        stages.entry(path.to_owned()).or_default().push(stage);
    }

    let mut take: Vec<&str> = Vec::new();
    let mut remove: Vec<&str> = Vec::new();
    for path in &paths {
        match stages.get(path.as_str()) {
            None => continue,
            Some(present) if present.contains(&want) => take.push(path),
            Some(_) => remove.push(path),
        }
    }
    if take.is_empty() && remove.is_empty() {
        return Err("nothing to resolve — none of those files are conflicted any more".into());
    }

    if !take.is_empty() {
        let mut args = vec!["checkout", flag, "--"];
        args.extend(take.iter().copied());
        git_run(root, &args)?;
        let mut args = vec!["add", "--"];
        args.extend(take.iter().copied());
        git_run(root, &args)?;
    }
    if !remove.is_empty() {
        // `-f` isn't optional: git refuses to remove a path whose content differs
        // from HEAD, and an unmerged path always does.
        let mut args = vec!["rm", "-f", "-q", "--"];
        args.extend(remove.iter().copied());
        git_run(root, &args)?;
    }

    let n = take.len() + remove.len();
    Ok(format!(
        "resolved {n} {} with {side}",
        if n == 1 { "file" } else { "files" }
    ))
}

// --- history parity (step G7) ------------------------------------------------
// Everything the History tab needs to stop being a fixed list of the last 200
// subjects: a commit's whole story (`git_commit_detail`), one file's story
// (`git_file_history`), the comparison pair (`git_range_*`), tags — absent from
// the model entirely until now — and the four ops that *rewrite* where a branch
// points or what's on it.
//
// The rewrite ops all go through `git_run_full` for the same reason G4's do: a
// cherry-pick or revert that conflicts is an outcome, not a broken call, and the
// part worth reading (which files conflicted) is on stdout, which plain `git_run`
// throws away.

/// One commit, in full (G7) — what the history tab's detail pane reads. `git_log`
/// deliberately doesn't carry this: a body can be forty lines, and multiplying
/// that by 200 rows to show one is the wrong trade.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CommitDetail {
    pub sha: String,
    pub short: String,
    pub subject: String,
    /// Everything past the subject's blank separator; `""` when there's no body.
    pub body: String,
    pub author: String,
    pub author_email: String,
    /// Author date, epoch seconds — when the work was written.
    pub author_date: i64,
    pub committer: String,
    pub committer_email: String,
    /// Committer date, epoch seconds — when it last landed. A rebase or amend
    /// moves this and leaves the author date alone, which is usually the question
    /// being asked when someone opens a commit's detail.
    pub committer_date: i64,
    pub parents: Vec<String>,
    pub refs: Vec<String>,
}

/// Read one commit in full (G7).
#[tauri::command]
pub fn git_commit_detail(repo_root: String, sha: String) -> Result<CommitDetail, String> {
    let root = Path::new(&repo_root);
    let sha = safe_ref(&sha)?;
    // `%B` (the raw message) goes last: it's the only multi-line field, so nothing
    // can shift behind it.
    let fmt = format!(
        "--format=%H{US}%h{US}%an{US}%ae{US}%at{US}%cn{US}%ce{US}%ct{US}%P{US}%D{US}%B"
    );
    let out = git_stdout(root, &["show", "-s", "--no-color", &fmt, sha])
        .ok_or_else(|| format!("no such commit: {sha}"))?;
    let mut f = out.split(US);
    let mut next = || f.next().unwrap_or("").to_owned();
    let full = next();
    let short = next();
    let author = next();
    let author_email = next();
    let author_date = next().trim().parse::<i64>().unwrap_or(0);
    let committer = next();
    let committer_email = next();
    let committer_date = next().trim().parse::<i64>().unwrap_or(0);
    let parents: Vec<String> = next().split_whitespace().map(str::to_owned).collect();
    let refs: Vec<String> = next()
        .split(", ")
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_owned)
        .collect();
    let message = next();
    let (subject, body) = split_message(message.trim_end_matches('\n'));
    if full.is_empty() {
        return Err(format!("no such commit: {sha}"));
    }
    Ok(CommitDetail {
        sha: full,
        short,
        subject,
        body,
        author,
        author_email,
        author_date,
        committer,
        committer_email,
        committer_date,
        parents,
        refs,
    })
}

/// The log for a single path (G7) — the file-row menu's "file history".
///
/// Not `git_log` with a path filter: `--follow` tracks the file back through
/// renames, which is the whole point of asking for one file's history, and git
/// only accepts it for a single pathspec.
#[tauri::command]
pub fn git_file_history(
    repo_root: String,
    path: String,
    limit: Option<u32>,
) -> Result<Vec<Commit>, String> {
    let root = Path::new(&repo_root);
    let n = limit.unwrap_or(100).clamp(1, 1000).to_string();
    let out = git_stdout(
        root,
        &[
            "-c",
            "core.quotePath=false",
            "log",
            "--no-color",
            "--follow",
            "-n",
            &n,
            &log_format(),
            "--",
            &path,
        ],
    )
    .unwrap_or_default();
    Ok(parse_log(&out))
}

/// The changed files between two points (G7) — `to = None` means the working
/// tree, which is what "compare with working tree" asks for.
///
/// Same two-invocation shape as `git_commit_files` (`--numstat` for the counts,
/// `--name-status` for the letters) and the same rename simplification: `-M` is
/// off, so a rename reads as an add plus a delete and the two reads stay aligned.
#[tauri::command]
pub fn git_range_files(
    repo_root: String,
    from: String,
    to: Option<String>,
) -> Result<Vec<DiffFile>, String> {
    let root = Path::new(&repo_root);
    let mut ends: Vec<String> = vec![safe_ref(&from)?.to_owned()];
    if let Some(t) = to.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        ends.push(safe_ref(t)?.to_owned());
    }
    let head: Vec<&str> = vec!["-c", "core.quotePath=false", "diff"];
    let tail: Vec<&str> = ends.iter().map(String::as_str).collect();

    let mut name_args = head.clone();
    name_args.push("--name-status");
    name_args.extend(tail.iter().copied());
    let status_by_path = parse_name_status(&git_output(root, &name_args).unwrap_or_default());

    let mut stat_args = head;
    stat_args.push("--numstat");
    stat_args.extend(tail.iter().copied());
    let numstat = git_output(root, &stat_args).unwrap_or_default();

    let mut files = Vec::new();
    for line in numstat.lines() {
        let mut cols = line.splitn(3, '\t');
        let ins_raw = cols.next().unwrap_or("");
        let del_raw = cols.next().unwrap_or("");
        let path = match cols.next() {
            Some(p) if !p.is_empty() => p.to_owned(),
            _ => continue,
        };
        let binary = ins_raw == "-" || del_raw == "-";
        let status = status_by_path
            .get(&path)
            .cloned()
            .unwrap_or_else(|| "modified".to_owned());
        files.push(DiffFile {
            path,
            abs_path: None,
            status,
            insertions: ins_raw.parse().unwrap_or(0),
            deletions: del_raw.parse().unwrap_or(0),
            binary,
            stamp: None,
        });
    }
    files.sort_by(|a, b| a.path.cmp(&b.path));
    Ok(files)
}

/// One file's diff between two points (G7). `base` comes back as the range the
/// panel asked for, so the pane can label what it's showing.
#[tauri::command]
pub fn git_range_file_diff(
    repo_root: String,
    from: String,
    to: Option<String>,
    path: String,
) -> Result<FileDiff, String> {
    let root = Path::new(&repo_root);
    let from = safe_ref(&from)?.to_owned();
    let to = match to.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        Some(t) => Some(safe_ref(t)?.to_owned()),
        None => None,
    };
    let mut args: Vec<&str> = vec!["-c", "core.quotePath=false", "diff", &from];
    if let Some(t) = &to {
        args.push(t);
    }
    args.push("--");
    args.push(&path);
    let out = git_stdout(root, &args).unwrap_or_default();
    let binary = out.contains("Binary files ");
    Ok(FileDiff {
        text: if binary { String::new() } else { out },
        path,
        base: match &to {
            Some(t) => format!("{from}..{t}"),
            None => format!("{from}..working tree"),
        },
        binary,
        untracked: false,
    })
}

/// One tag (G7). Tags were absent from the model entirely — a tagged commit only
/// ever showed up as a `tag: v1` decoration on a log row.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Tag {
    pub name: String,
    /// The *commit* the tag resolves to, short — dereferenced for an annotated tag,
    /// which points at a tag object rather than straight at the commit.
    pub short: String,
    /// The commit's subject.
    pub subject: String,
    /// Tagger date for an annotated tag, commit date for a lightweight one.
    pub date: i64,
    /// An annotated tag is its own object with a message and a tagger; a
    /// lightweight one is just a ref, and `message` is empty for it.
    pub annotated: bool,
    pub message: String,
}

/// Every tag in the repo (G7), newest first — one `for-each-ref`, not one read
/// per tag.
#[tauri::command]
pub fn git_tags(repo_root: String) -> Result<Vec<Tag>, String> {
    let root = Path::new(&repo_root);
    // The `*` fields dereference an annotated tag to the commit under it and are
    // empty for a lightweight one, which is exactly how the two are told apart.
    let fmt = format!(
        "%(refname:short){US}%(objecttype){US}%(objectname:short){US}%(*objectname:short){US}%(creatordate:unix){US}%(contents:subject){US}%(*contents:subject)"
    );
    let out = git_stdout(root, &["for-each-ref", "--format", &fmt, "refs/tags"])
        .unwrap_or_default();
    let mut tags = Vec::new();
    for line in out.lines() {
        if line.trim().is_empty() {
            continue;
        }
        let mut f = line.split(US);
        let name = f.next().unwrap_or("").trim().to_owned();
        if name.is_empty() {
            continue;
        }
        let kind = f.next().unwrap_or("").trim();
        let own = f.next().unwrap_or("").trim().to_owned();
        let deref = f.next().unwrap_or("").trim().to_owned();
        let date = f.next().unwrap_or("").trim().parse::<i64>().unwrap_or(0);
        let own_subject = f.next().unwrap_or("").trim().to_owned();
        let deref_subject = f.next().unwrap_or("").trim().to_owned();
        let annotated = kind == "tag";
        tags.push(Tag {
            name,
            short: if annotated && !deref.is_empty() { deref } else { own },
            subject: if annotated { deref_subject } else { own_subject.clone() },
            date,
            annotated,
            message: if annotated { own_subject } else { String::new() },
        });
    }
    tags.sort_by(|a, b| b.date.cmp(&a.date).then_with(|| a.name.cmp(&b.name)));
    Ok(tags)
}

/// Create a tag (G7). With a `message` it's annotated (its own object, carrying a
/// tagger and that text); without, it's a lightweight ref at `reference`.
#[tauri::command]
pub fn git_tag_create(
    repo_root: String,
    name: String,
    reference: Option<String>,
    message: Option<String>,
) -> Result<String, String> {
    let name = safe_ref(&name)?.to_owned();
    let message = message.map(|m| m.trim().to_owned()).filter(|m| !m.is_empty());
    let reference = match reference.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        Some(r) => Some(safe_ref(r)?.to_owned()),
        None => None,
    };
    let mut args: Vec<&str> = vec!["tag"];
    if let Some(m) = &message {
        args.push("-a");
        args.push("-m");
        args.push(m);
    }
    args.push(&name);
    if let Some(r) = &reference {
        args.push(r);
    }
    git_run(Path::new(&repo_root), &args)?;
    Ok(format!("tagged {}", reference.as_deref().unwrap_or("HEAD")))
}

/// Delete a tag locally (G7). The remote's copy, if it has one, stays — deleting
/// that is a push, and the panel doesn't quietly turn one gesture into two.
#[tauri::command]
pub fn git_tag_delete(repo_root: String, name: String) -> Result<String, String> {
    let name = safe_ref(&name)?;
    git_run(Path::new(&repo_root), &["tag", "-d", name])
}

/// Revert a commit (G7): apply its inverse. `no_commit` stages the inverse without
/// committing, for reverting several at once or editing the result first.
#[tauri::command]
pub fn git_revert(repo_root: String, sha: String, no_commit: bool) -> Result<String, String> {
    let sha = safe_ref(&sha)?;
    let mut args = vec!["revert"];
    if no_commit {
        args.push("-n");
    } else {
        args.push("--no-edit");
    }
    args.push(sha);
    git_run_full(Path::new(&repo_root), &args)
}

/// Cherry-pick a commit onto the current branch (G7). `no_commit` applies it to
/// the index and stops there.
#[tauri::command]
pub fn git_cherry_pick(repo_root: String, sha: String, no_commit: bool) -> Result<String, String> {
    let sha = safe_ref(&sha)?;
    let mut args = vec!["cherry-pick"];
    if no_commit {
        args.push("-n");
    } else {
        args.push("--no-edit");
    }
    args.push(sha);
    git_run_full(Path::new(&repo_root), &args)
}

/// Drive a stopped cherry-pick or revert (G7) — the pair `git_rebase_control` is
/// for rebases. `git_repo_state` already reported these two operations; until now
/// the banner could only name them, because nothing here could finish or undo one.
#[tauri::command]
pub fn git_sequencer_control(
    repo_root: String,
    operation: String,
    action: String,
) -> Result<String, String> {
    let cmd = match operation.as_str() {
        "cherry-pick" => "cherry-pick",
        "revert" => "revert",
        other => return Err(format!("unknown operation: {other}")),
    };
    let flag = match action.as_str() {
        "continue" => "--continue",
        "skip" => "--skip",
        "abort" => "--abort",
        other => return Err(format!("unknown action: {other}")),
    };
    git_run_full(Path::new(&repo_root), &[cmd, flag])
}

/// Move the current branch to `reference` (G7).
///
/// * `soft` — move the tip, keep the index and working tree (the "uncommit" move).
/// * `mixed` — move the tip and reset the index; changes survive as unstaged edits.
/// * `hard` — move all three. **Destroys uncommitted work**, which is why the UI
///   puts it behind its own confirm with that sentence in it.
#[tauri::command]
pub fn git_reset(repo_root: String, reference: String, mode: String) -> Result<String, String> {
    let reference = safe_ref(&reference)?;
    let flag = match mode.as_str() {
        "soft" => "--soft",
        "mixed" => "--mixed",
        "hard" => "--hard",
        other => return Err(format!("unknown reset mode: {other}")),
    };
    git_run_full(Path::new(&repo_root), &["reset", flag, reference])
}

// --- freshness and robustness (step G8) -------------------------------------
// The panel's own upkeep: a filesystem watch that tells it when the repo moved
// underneath it, a way out of a network op that won't finish, and the record of
// what was actually run — the three things that separate "a view of the repo"
// from "a view of the repo as it was when you last clicked".

/// Start watching `repo_root` for changes; the frontend gets a `git-changed`
/// event naming which slices went stale. Reference-counted, so two panels on the
/// same repo share one watch. Errors are worth surfacing but not worth failing
/// over — the panel keeps working with manual refresh.
#[tauri::command]
pub fn git_watch_start(app: tauri::AppHandle, repo_root: String) -> Result<(), String> {
    watch::start(&app, &repo_root)
}

/// Drop this panel's reference to the watch on `repo_root`.
#[tauri::command]
pub fn git_watch_stop(repo_root: String) {
    watch::stop(&repo_root);
}

/// Kill whatever network op is in flight for `repo_root` (G8).
///
/// Returns the number of processes signalled: zero means it had already
/// finished, which is a normal race — the button and the command's own
/// completion are two ways of ending the same wait, and either may win.
#[tauri::command]
pub fn git_cancel(repo_root: String) -> usize {
    run::cancel(&repo_root)
}

/// The recent git commands run against `repo_root`, oldest first — what the
/// panel's expandable output area shows. This is the whole reason a multi-line
/// error is readable: the banner shows a summary, and the scrollback holds the
/// message git actually printed, along with everything that led up to it.
#[tauri::command]
pub fn git_command_log(repo_root: String) -> Vec<run::CommandRecord> {
    run::history(&repo_root)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{SystemTime, UNIX_EPOCH};

    /// A throwaway directory under the OS temp dir, removed on drop.
    fn temp_dir(tag: &str) -> std::path::PathBuf {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let dir = std::env::temp_dir().join(format!("wb-git-test-{tag}-{nanos}"));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn non_repo_folder_reports_no_git_and_a_name() {
        let dir = temp_dir("plain");
        let info = detect_repo(dir.to_string_lossy().into_owned()).unwrap();
        assert!(!info.is_git_repo);
        assert_eq!(info.default_branch, None);
        assert!(info.suggested_name.unwrap().starts_with("wb-git-test-plain"));
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn detects_git_repo_by_dot_git_entry() {
        let dir = temp_dir("repo");
        std::fs::create_dir_all(dir.join(".git")).unwrap();
        let info = detect_repo(dir.to_string_lossy().into_owned()).unwrap();
        assert!(info.is_git_repo, "a `.git` entry should mark the folder a repo");
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn missing_path_is_an_error() {
        let result = detect_repo("/no/such/workbench/path/xyz".into());
        assert!(result.is_err());
    }

    #[test]
    fn sanitize_slug_is_branch_safe() {
        assert_eq!(sanitize_slug("Fix Auth Redirect"), "fix-auth-redirect");
        assert_eq!(sanitize_slug("  multiple   spaces  "), "multiple-spaces");
        assert_eq!(sanitize_slug("weird/chars*&^%"), "weird-chars");
        assert_eq!(sanitize_slug("keep_underscores"), "keep_underscores");
        assert_eq!(sanitize_slug("---"), "agent");
        assert_eq!(sanitize_slug(""), "agent");
    }

    /// Initialize a repo with one empty commit so `git worktree add -b` has a HEAD
    /// to branch from. Returns false (skip the test) when git isn't installed.
    fn init_repo(dir: &Path) -> bool {
        if which::which("git").is_err() {
            return false;
        }
        for args in [
            &["init", "-q"][..],
            &["config", "user.email", "t@example.com"],
            &["config", "user.name", "Test"],
            &["commit", "--allow-empty", "-q", "-m", "init"],
        ] {
            if git_run(dir, args).is_err() {
                return false;
            }
        }
        true
    }

    #[test]
    fn provisions_worktree_and_uniquifies_repeats() {
        let dir = temp_dir("wt");
        if !init_repo(&dir) {
            std::fs::remove_dir_all(&dir).ok();
            return;
        }
        // Keep the worktrees inside the temp repo so the test is self-contained
        // (the production default is a sibling dir — covered by the path assertion).
        let base = dir.join("worktrees").to_string_lossy().into_owned();

        let res = provision_worktree(
            dir.to_string_lossy().into_owned(),
            "Fix Auth Redirect".into(),
            Some(base.clone()),
            None,
        )
        .unwrap();
        assert_eq!(res.branch, "agent/fix-auth-redirect");
        // A linked worktree has a `.git` *file* (a gitdir pointer) — its presence
        // confirms the checkout exists.
        assert!(Path::new(&res.path).join(".git").exists());

        // Re-provisioning the same title must not collide — branch + dir uniquify.
        let res2 = provision_worktree(
            dir.to_string_lossy().into_owned(),
            "Fix Auth Redirect".into(),
            Some(base),
            None,
        )
        .unwrap();
        assert_eq!(res2.branch, "agent/fix-auth-redirect-2");
        assert_ne!(res.path, res2.path);

        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn provisions_worktree_on_a_named_branch() {
        let dir = temp_dir("wt-named");
        if !init_repo(&dir) {
            std::fs::remove_dir_all(&dir).ok();
            return;
        }
        let root = dir.to_string_lossy().into_owned();
        let base = dir.join("worktrees").to_string_lossy().into_owned();
        let named = |b: &str| provision_worktree(root.clone(), "1".into(), Some(base.clone()), Some(b.into()));

        // A new branch is taken as typed, not uniquified; its folder drops `agent/`.
        let res = named("feature/login").unwrap();
        assert_eq!(res.branch, "feature/login");
        assert!(res.path.ends_with("feature-login"), "{}", res.path);
        let res = named("agent/custom").unwrap();
        assert_eq!(res.branch, "agent/custom");
        assert!(res.path.ends_with("custom"), "{}", res.path);

        // An existing branch with no worktree is checked out, not re-created.
        git_run(&dir, &["branch", "spare"]).unwrap();
        let res = named("spare").unwrap();
        assert_eq!(res.branch, "spare");
        assert!(Path::new(&res.path).join(".git").exists());

        // One already checked out elsewhere is git's to refuse; a bad name is ours.
        assert!(named("agent/custom").is_err());
        assert!(named("bad..name").unwrap_err().contains("valid branch name"));

        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn parses_worktree_porcelain_records() {
        let out = "worktree C:/r/main\nHEAD 1111111111111111111111111111111111111111\nbranch refs/heads/main\n\n\
                   worktree C:/r/.workbench/worktrees/2\nHEAD 2222222222222222222222222222222222222222\nbranch refs/heads/agent/2\nlocked\n\n\
                   worktree C:/r/old\nHEAD 3333333333333333333333333333333333333333\ndetached\nprunable gitdir file points to non-existent location\n";
        let list = parse_worktree_porcelain(out);
        assert_eq!(list.len(), 3);
        assert_eq!(list[0].branch.as_deref(), Some("main"));
        assert_eq!(list[1].path, "C:/r/.workbench/worktrees/2");
        assert_eq!(list[1].branch.as_deref(), Some("agent/2"));
        assert!(list[1].locked && !list[1].prunable);
        assert_eq!(list[2].branch, None);
        assert!(list[2].prunable);
    }

    #[test]
    fn path_key_folds_separators_and_trailing_slash() {
        assert_eq!(path_key("C:/a/b/"), path_key(r"C:\a\b"));
        if cfg!(windows) {
            assert_eq!(path_key(r"C:\A\B"), path_key("c:/a/b"));
        }
    }

    #[test]
    fn lists_and_resolves_existing_worktrees() {
        let dir = temp_dir("existing");
        if !init_repo(&dir) {
            std::fs::remove_dir_all(&dir).ok();
            return;
        }
        let root = dir.to_string_lossy().into_owned();
        let base = dir.join("worktrees").to_string_lossy().into_owned();
        let made = provision_worktree(root.clone(), "two".into(), Some(base), None).unwrap();

        let list = list_worktrees(root.clone()).unwrap();
        assert_eq!(list.len(), 2);
        assert!(list[0].is_main);
        let wt = &list[1];
        assert!(!wt.is_main && !wt.missing);
        assert_eq!(wt.branch.as_deref(), Some("agent/two"));
        assert_eq!(path_key(&wt.path), path_key(&made.path));
        assert_eq!(wt.subject, "init");
        assert!(wt.committed_at.is_some());
        assert_eq!(wt.head.len(), 7);

        // By branch (bare or as a ref) and by folder, either separator style.
        for target in ["agent/two", "refs/heads/agent/two", &made.path, &made.path.replace('\\', "/")] {
            let got = resolve_worktree(root.clone(), target.to_owned()).unwrap();
            assert_eq!(got.branch.as_deref(), Some("agent/two"), "{target}");
        }

        // Not a worktree of this project: refused, naming the ones it has.
        let other = temp_dir("not-a-worktree").to_string_lossy().into_owned();
        let err = resolve_worktree(root.clone(), other.clone()).unwrap_err();
        assert!(err.contains("isn't a worktree") && err.contains("agent/two"), "{err}");
        assert!(resolve_worktree(root.clone(), "agent/nope".into()).is_err());
        // The project's own folder is a session without a worktree.
        let err = resolve_worktree(root.clone(), root.clone()).unwrap_err();
        assert!(err.contains("project's own folder"), "{err}");

        // A worktree whose folder is gone is listed as missing and refused.
        std::fs::remove_dir_all(&made.path).unwrap();
        let list = list_worktrees(root.clone()).unwrap();
        assert!(list[1].missing);
        assert!(resolve_worktree(root.clone(), "agent/two".into()).unwrap_err().contains("gone"));

        std::fs::remove_dir_all(&other).ok();
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn last_commit_at_reads_the_newest_commit() {
        let dir = temp_dir("last");
        assert_eq!(last_commit_at(&dir), None, "not a repo");
        if !init_repo(&dir) {
            std::fs::remove_dir_all(&dir).ok();
            return;
        }
        let now = SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_secs() as i64;
        let at = last_commit_at(&dir).expect("a commit time");
        assert!((now - at).abs() < 120, "{at} is not about now ({now})");
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn commits_since_counts_the_recent_ones() {
        let dir = temp_dir("since");
        assert_eq!(commits_since(&dir, 0), None, "not a repo");
        if !init_repo(&dir) {
            std::fs::remove_dir_all(&dir).ok();
            return;
        }
        let now = SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_secs() as i64;
        assert!(commits_since(&dir, now - 3600).is_some_and(|n| n >= 1));
        assert_eq!(commits_since(&dir, now + 3600), Some(0));
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn a_slot_is_made_once_and_reset_per_task() {
        let dir = temp_dir("slot");
        if !init_repo(&dir) {
            std::fs::remove_dir_all(&dir).ok();
            return;
        }
        let root = dir.to_string_lossy().into_owned();
        let base = Some(dir.join("slots").to_string_lossy().into_owned());
        let main = git_output(&dir, &["rev-parse", "--abbrev-ref", "HEAD"]).unwrap();
        let prep = |b: &str| prepare_slot(root.clone(), base.clone(), "proj-slot-1".into(), b.into(), None);

        let first = prep("agent/r1-t1").unwrap();
        assert!(first.created);
        assert_eq!((first.branch.as_str(), first.base.as_str()), ("agent/r1-t1", main.as_str()));
        let slot = PathBuf::from(&first.path);
        // The task commits there, and leaves an ignored build cache behind.
        std::fs::write(slot.join(".gitignore"), "target/\n").unwrap();
        git_run(&slot, &["add", "."]).unwrap();
        git_run(&slot, &["commit", "-q", "-m", "task one"]).unwrap();
        std::fs::create_dir_all(slot.join("target")).unwrap();
        std::fs::write(slot.join("target").join("cache"), "warm").unwrap();
        // Main moves on meanwhile.
        git_run(&dir, &["commit", "--allow-empty", "-q", "-m", "on main"]).unwrap();

        let second = prep("agent/r1-t2").unwrap();
        assert!(!second.created);
        assert_eq!(second.path, first.path);
        let head = git_output(&slot, &["rev-parse", "HEAD"]).unwrap();
        assert_eq!(head, git_output(&dir, &["rev-parse", &main]).unwrap(), "the next task starts from fresh main");
        assert_eq!(git_output(&slot, &["rev-parse", "--abbrev-ref", "HEAD"]).unwrap(), "agent/r1-t2");
        // Main has no .gitignore, so the cache shows as untracked: that's a dirty slot.
        assert!(prep("agent/r1-t3").unwrap_err().contains("uncommitted"));
        // The same task again (a requeue): its uncommitted work is its own, and kept.
        let again = prep("agent/r1-t2").unwrap();
        assert!(again.kept.iter().any(|l| l.contains("target")), "{:?}", again.kept);
        assert!(slot.join("target").join("cache").exists());
        std::fs::remove_dir_all(slot.join("target")).unwrap();
        // The first task's branch keeps its unlanded commit.
        assert!(git_output(&dir, &["log", "-1", "--format=%s", "agent/r1-t1"]).unwrap().contains("task one"));
        assert!(prep("agent/r1-t3").is_ok());
        // A task started again on its own branch (a requeue) keeps its work there.
        prep("agent/r1-t1").unwrap();
        assert_eq!(git_output(&slot, &["log", "-1", "--format=%s"]).unwrap(), "task one", "a branch with work isn't reset");
        // In another slot too: the first lets go of the branch.
        let other = prepare_slot(root.clone(), base.clone(), "proj-slot-2".into(), "agent/r1-t1".into(), None).unwrap();
        assert_eq!(git_output(Path::new(&other.path), &["log", "-1", "--format=%s"]).unwrap(), "task one");
        assert_eq!(git_output(&slot, &["rev-parse", "--abbrev-ref", "HEAD"]).unwrap(), "HEAD", "the old slot is detached");
        assert!(prepare_slot(root.clone(), base.clone(), "../x".into(), "agent/x".into(), None).is_err());
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn unfinished_lists_unmerged_branches_and_when_plans_came() {
        let dir = temp_dir("unfinished");
        if !init_repo(&dir) {
            std::fs::remove_dir_all(&dir).ok();
            return;
        }
        let root = dir.to_string_lossy().into_owned();
        let main = git_output(&dir, &["rev-parse", "--abbrev-ref", "HEAD"]).unwrap();
        std::fs::create_dir_all(dir.join("documentation")).unwrap();
        std::fs::write(dir.join("documentation").join("a-plan.md"), "# A\n").unwrap();
        git_run(&dir, &["add", "."]).unwrap();
        git_run(&dir, &["commit", "-q", "-m", "plan a"]).unwrap();
        // One branch with work, one merged, one a run's home copy.
        git_run(&dir, &["checkout", "-q", "-b", "agent/old"]).unwrap();
        git_run(&dir, &["commit", "--allow-empty", "-q", "-m", "half done"]).unwrap();
        git_run(&dir, &["checkout", "-q", &main]).unwrap();
        git_run(&dir, &["branch", "merged"]).unwrap();
        git_run(&dir, &["branch", "agent/r1-home", "agent/old"]).unwrap();
        let u = git_unfinished(root.clone(), main.clone(), vec!["documentation/a-plan.md".into(), "documentation/none-plan.md".into()]).unwrap();
        assert_eq!(u.branches.len(), 1);
        assert_eq!((u.branches[0].name.as_str(), u.branches[0].ahead), ("agent/old", 1));
        assert!(u.branches[0].last.ends_with("half done"));
        assert!(u.plans_added.contains_key("documentation/a-plan.md"));
        assert!(!u.plans_added.contains_key("documentation/none-plan.md"));
        assert!(git_unfinished(root, "bad..name".into(), vec![]).is_err());
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn a_slot_is_cleared_only_when_nothing_would_be_lost() {
        let dir = temp_dir("slotclear");
        if !init_repo(&dir) {
            std::fs::remove_dir_all(&dir).ok();
            return;
        }
        let root = dir.to_string_lossy().into_owned();
        let base = Some(dir.join("slots").to_string_lossy().into_owned());
        let main = git_output(&dir, &["rev-parse", "--abbrev-ref", "HEAD"]).unwrap();
        let clear = |n: &str, dry: bool| clear_slot(root.clone(), base.clone(), n.into(), main.clone(), dry).unwrap();
        let landed = PathBuf::from(prepare_slot(root.clone(), base.clone(), "s1".into(), "agent/r-t1".into(), None).unwrap().path);
        let open = PathBuf::from(prepare_slot(root.clone(), base.clone(), "s2".into(), "agent/r-t2".into(), None).unwrap().path);
        let dirty = PathBuf::from(prepare_slot(root.clone(), base.clone(), "s3".into(), "agent/r-t3".into(), None).unwrap().path);
        // t1 lands (main fast-forwards to it); t2 commits but doesn't land; t3 has a stray file.
        git_run(&landed, &["commit", "--allow-empty", "-q", "-m", "t1"]).unwrap();
        git_run(&dir, &["merge", "-q", "--ff-only", "agent/r-t1"]).unwrap();
        git_run(&open, &["commit", "--allow-empty", "-q", "-m", "t2"]).unwrap();
        std::fs::write(dirty.join("stray.txt"), "x").unwrap();

        assert_eq!(clear("s1", true).outcome, "clear");
        assert!(landed.exists(), "a dry run deletes nothing");
        let r = clear("s1", false);
        assert_eq!((r.outcome.as_str(), r.branch.as_deref()), ("removed", Some("agent/r-t1")));
        assert!(!landed.exists());
        assert!(git_output(&dir, &["rev-parse", "--verify", "--quiet", "agent/r-t1"]).is_some(), "the landed branch stays");
        let k = clear("s2", false);
        assert_eq!(k.outcome, "kept");
        assert!(k.why.contains("1 commit on agent/r-t2"), "{}", k.why);
        assert!(open.exists());
        assert!(clear("s3", false).why.contains("uncommitted"));
        assert!(dirty.exists());
        assert_eq!(clear("s9", false).outcome, "absent");
        assert!(clear_slot(root.clone(), base.clone(), "s2".into(), "nope".into(), false).unwrap().why.contains("can't be told"));
        assert!(clear_slot(root.clone(), base.clone(), "../x".into(), main.clone(), false).is_err());
        // The project's own folder is never a slot.
        let own = clear_slot(root.clone(), Some(dir.parent().unwrap().to_string_lossy().into_owned()), dir.file_name().unwrap().to_string_lossy().into_owned(), main.clone(), false).unwrap();
        assert_eq!(own.outcome, "kept");
        assert!(dir.join(".git").is_dir());
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn a_slot_keeps_ignored_files() {
        let dir = temp_dir("slotwarm");
        if !init_repo(&dir) {
            std::fs::remove_dir_all(&dir).ok();
            return;
        }
        std::fs::write(dir.join(".gitignore"), "target/\n").unwrap();
        git_run(&dir, &["add", "."]).unwrap();
        git_run(&dir, &["commit", "-q", "-m", "ignore target"]).unwrap();
        let root = dir.to_string_lossy().into_owned();
        let base = Some(dir.join("slots").to_string_lossy().into_owned());
        let first = prepare_slot(root.clone(), base.clone(), "s1".into(), "agent/a".into(), None).unwrap();
        let cache = PathBuf::from(&first.path).join("target").join("cache");
        std::fs::create_dir_all(cache.parent().unwrap()).unwrap();
        std::fs::write(&cache, "warm").unwrap();
        prepare_slot(root, base, "s1".into(), "agent/b".into(), None).unwrap();
        assert_eq!(std::fs::read_to_string(&cache).unwrap(), "warm");
        std::fs::remove_dir_all(&dir).ok();
    }

    /// A scratch repo with a tracked file, and a slot for each of `tasks`.
    fn land_setup(tag: &str, tasks: &[&str]) -> Option<(PathBuf, String, Vec<PathBuf>)> {
        let dir = temp_dir(tag);
        if !init_repo(&dir) {
            std::fs::remove_dir_all(&dir).ok();
            return None;
        }
        std::fs::write(dir.join("a.txt"), "one\ntwo\nthree\n").unwrap();
        git_run(&dir, &["add", "."]).unwrap();
        git_run(&dir, &["commit", "-q", "-m", "a"]).unwrap();
        let main = git_output(&dir, &["rev-parse", "--abbrev-ref", "HEAD"]).unwrap();
        let base = Some(dir.join("slots").to_string_lossy().into_owned());
        let root = dir.to_string_lossy().into_owned();
        let slots = tasks
            .iter()
            .enumerate()
            .map(|(i, t)| PathBuf::from(prepare_slot(root.clone(), base.clone(), format!("s{i}"), format!("agent/{t}"), None).unwrap().path))
            .collect();
        Some((dir, main, slots))
    }

    fn commit_in(dir: &Path, file: &str, text: &str, msg: &str) {
        std::fs::write(dir.join(file), text).unwrap();
        git_run(dir, &["add", "."]).unwrap();
        git_run(dir, &["commit", "-q", "-m", msg]).unwrap();
    }

    #[test]
    fn two_tasks_land_one_after_the_other() {
        let Some((dir, main, slots)) = land_setup("land2", &["t1", "t2"]) else { return };
        let root = dir.to_string_lossy().into_owned();
        commit_in(&slots[0], "b.txt", "b\n", "task one");
        commit_in(&slots[1], "c.txt", "c\n", "task two");
        let first = land_branch(root.clone(), "agent/t1".into(), main.clone()).unwrap();
        assert_eq!(first.outcome, "landed", "{}", first.message);
        // Your checkout follows the landing.
        assert!(dir.join("b.txt").exists());
        // The second was made before the first landed: it rebases, then lands.
        assert_eq!(land_branch(root.clone(), "agent/t2".into(), main.clone()).unwrap().outcome, "behind");
        git_run(&slots[1], &["rebase", "-q", &main]).unwrap();
        let second = land_branch(root.clone(), "agent/t2".into(), main.clone()).unwrap();
        assert_eq!(second.outcome, "landed", "{}", second.message);
        assert!(dir.join("c.txt").exists());
        let log = git_output(&dir, &["log", "--format=%s", "-3"]).unwrap();
        assert_eq!(log.lines().collect::<Vec<_>>(), ["task two", "task one", "a"], "a straight line, no merge commits");
        assert_eq!(land_branch(root, "agent/t2".into(), main).unwrap().outcome, "empty");
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn a_conflicting_pair_is_sent_back_and_then_lands() {
        let Some((dir, main, slots)) = land_setup("landc", &["t1", "t2"]) else { return };
        let root = dir.to_string_lossy().into_owned();
        commit_in(&slots[0], "a.txt", "ONE\ntwo\nthree\n", "upper one");
        commit_in(&slots[1], "a.txt", "uno\ntwo\nthree\n", "spanish one");
        assert_eq!(land_branch(root.clone(), "agent/t1".into(), main.clone()).unwrap().outcome, "landed");
        assert_eq!(land_branch(root.clone(), "agent/t2".into(), main.clone()).unwrap().outcome, "behind");
        // The worker's rebase stops on the conflict: its worktree isn't clean, so
        // nothing lands until it's resolved.
        assert!(git_run(&slots[1], &["rebase", &main]).is_err());
        assert_eq!(land_branch(root.clone(), "agent/t2".into(), main.clone()).unwrap().outcome, "dirty");
        std::fs::write(slots[1].join("a.txt"), "ONE uno\ntwo\nthree\n").unwrap();
        git_run(&slots[1], &["add", "a.txt"]).unwrap();
        git_run(&slots[1], &["-c", "core.editor=true", "rebase", "--continue"]).unwrap();
        let landed = land_branch(root, "agent/t2".into(), main).unwrap();
        assert_eq!(landed.outcome, "landed", "{}", landed.message);
        assert_eq!(std::fs::read_to_string(dir.join("a.txt")).unwrap().replace("\r\n", "\n"), "ONE uno\ntwo\nthree\n");
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn your_uncommitted_changes_hold_a_landing_back() {
        let Some((dir, main, slots)) = land_setup("landb", &["t1"]) else { return };
        let root = dir.to_string_lossy().into_owned();
        commit_in(&slots[0], "a.txt", "ONE\ntwo\nthree\n", "upper one");
        std::fs::write(dir.join("a.txt"), "mine\ntwo\nthree\n").unwrap();
        let r = land_branch(root.clone(), "agent/t1".into(), main.clone()).unwrap();
        assert_eq!(r.outcome, "blocked", "{}", r.message);
        assert_eq!(std::fs::read_to_string(dir.join("a.txt")).unwrap().replace("\r\n", "\n"), "mine\ntwo\nthree\n", "your work is untouched");
        git_run(&dir, &["checkout", "--", "a.txt"]).unwrap();
        assert_eq!(land_branch(root.clone(), "agent/t1".into(), main).unwrap().outcome, "landed");
        assert!(land_branch(root.clone(), "agent/nope".into(), "x y".into()).is_err());
        assert_eq!(land_branch(root, "agent/nope".into(), "agent/t1".into()).unwrap().outcome, "failed");
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn a_target_not_checked_out_just_moves() {
        let Some((dir, main, slots)) = land_setup("landr", &["t1"]) else { return };
        let root = dir.to_string_lossy().into_owned();
        git_run(&dir, &["branch", "release", &main]).unwrap();
        git_run(&slots[0], &["reset", "-q", "--hard", "release"]).unwrap();
        commit_in(&slots[0], "d.txt", "d\n", "for release");
        let r = land_branch(root, "agent/t1".into(), "release".into()).unwrap();
        assert_eq!(r.outcome, "landed", "{}", r.message);
        assert!(!dir.join("d.txt").exists(), "your checkout stays on its own branch");
        assert!(git_output(&dir, &["log", "-1", "--format=%s", "release"]).unwrap().contains("for release"));
        std::fs::remove_dir_all(&dir).ok();
    }

    /// Send `branch` of `from` to `to` as `into`, as the run does between machines.
    fn send_branch(from: &Path, to: &Path, branch: &str, into: &str) -> (String, bool) {
        use crate::fleet::files::{branch_bundle, fetch_branch_bundle, ref_heads};
        let scratch = std::env::temp_dir().join(format!("wb-send-{}.bundle", uuid::Uuid::new_v4().simple()));
        let b = branch_bundle(from, Some(branch), &ref_heads(to).unwrap(), &scratch).unwrap();
        let sent = b.data.is_some();
        (fetch_branch_bundle(to, b.data.as_deref(), &b.branch, &b.sha, into, &scratch).unwrap(), sent)
    }

    #[test]
    fn a_task_on_another_machine_starts_from_home_and_lands_home() {
        // Home, and the laptop's clone of the same project.
        let Some((home, main, _)) = land_setup("away-home", &[]) else { return };
        let laptop = temp_dir("away-laptop");
        std::fs::remove_dir_all(&laptop).ok();
        git_run(&home, &["clone", "-q", &home.to_string_lossy(), &laptop.to_string_lossy()]).unwrap();
        for (k, v) in [("user.email", "t@example.com"), ("user.name", "Test")] {
            git_run(&laptop, &["config", k, v]).unwrap();
        }
        // Home moves on after the clone: the laptop gets the run's main as a bundle
        // of what it lacks, into a branch of its own.
        commit_in(&home, "home.txt", "home\n", "home moved");
        let (base, sent) = send_branch(&home, &laptop, &main, "agent/r-home");
        assert!(sent, "the laptop lacked a commit");
        assert_eq!(Some(base.clone()), git_output(&home, &["rev-parse", &main]));
        // Nothing new: nothing sent, the branch still set.
        assert!(!send_branch(&home, &laptop, &main, "agent/r-home").1);

        // The task works in a slot on the laptop, from home's main.
        let lroot = laptop.to_string_lossy().into_owned();
        let lbase = Some(laptop.join("slots").to_string_lossy().into_owned());
        let slot = PathBuf::from(prepare_slot(lroot.clone(), lbase.clone(), "s1".into(), "agent/r-t1".into(), Some("agent/r-home".into())).unwrap().path);
        assert!(slot.join("home.txt").exists(), "it starts from home's main, not the laptop's checkout");
        commit_in(&slot, "shader.txt", "shader\n", "the shader task");
        // Its branch comes home and lands; nothing was pushed anywhere.
        send_branch(&laptop, &home, "agent/r-t1", "agent/r-t1");
        let root = home.to_string_lossy().into_owned();
        let landed = land_fetched(root.clone(), "agent/r-t1".into(), main.clone()).unwrap();
        assert_eq!(landed.outcome, "landed", "{}", landed.message);
        assert!(home.join("shader.txt").exists(), "your checkout follows");

        // A second task started before home moved again: behind, so it rebases onto
        // a fresh base and lands then.
        let slot2 = PathBuf::from(prepare_slot(lroot, lbase, "s2".into(), "agent/r-t2".into(), Some("agent/r-home".into())).unwrap().path);
        commit_in(&slot2, "level.txt", "level\n", "the level task");
        send_branch(&laptop, &home, "agent/r-t2", "agent/r-t2");
        assert_eq!(land_fetched(root.clone(), "agent/r-t2".into(), main.clone()).unwrap().outcome, "behind");
        send_branch(&home, &laptop, &main, "agent/r-home");
        git_run(&slot2, &["rebase", "-q", "agent/r-home"]).unwrap();
        send_branch(&laptop, &home, "agent/r-t2", "agent/r-t2");
        let second = land_fetched(root.clone(), "agent/r-t2".into(), main.clone()).unwrap();
        assert_eq!(second.outcome, "landed", "{}", second.message);
        let log = git_output(&home, &["log", "--format=%s", "-3"]).unwrap();
        assert_eq!(log.lines().collect::<Vec<_>>(), ["the level task", "the shader task", "home moved"]);

        // A branch checked out here is never replaced by a fetch; one never sent isn't landed.
        let scratch = std::env::temp_dir().join(format!("wb-send-{}.bundle", uuid::Uuid::new_v4().simple()));
        let head = git_output(&laptop, &["rev-parse", "HEAD"]).unwrap();
        let checked_out = git_output(&laptop, &["rev-parse", "--abbrev-ref", "HEAD"]).unwrap();
        assert!(crate::fleet::files::fetch_branch_bundle(&laptop, None, &checked_out, &head, &checked_out, &scratch).is_err());
        assert_eq!(land_fetched(root, "agent/r-nope".into(), main).unwrap().outcome, "failed");
        std::fs::remove_dir_all(&home).ok();
        std::fs::remove_dir_all(&laptop).ok();
    }

    #[test]
    fn the_orchestrator_searches_and_lists_tracked_files() {
        let Some((dir, _main, _slots)) = land_setup("grep", &[]) else { return };
        let root = dir.to_string_lossy().into_owned();
        std::fs::create_dir_all(dir.join("docs")).unwrap();
        std::fs::write(dir.join("docs/plan.md"), "# Plan
The Lobby waits.
").unwrap();
        std::fs::write(dir.join("untracked.md"), "lobby
").unwrap();
        git_run(&dir, &["add", "docs"]).unwrap();
        git_run(&dir, &["commit", "-q", "-m", "docs"]).unwrap();
        let hits = git_grep(root.clone(), "lobby".into(), vec![], 10).unwrap();
        assert_eq!(hits, vec![GrepHit { path: "docs/plan.md".into(), line: 2, text: "The Lobby waits.".into() }]);
        // A capital makes it case-sensitive; no match is an empty list.
        assert!(git_grep(root.clone(), "LOBBY".into(), vec![], 10).unwrap().is_empty());
        assert_eq!(git_grep(root.clone(), "t".into(), vec!["*.txt".into()], 10).unwrap()[0].path, "a.txt");
        assert_eq!(git_files(root.clone(), vec!["*.md".into()], 10).unwrap(), vec!["docs/plan.md".to_string()]);
        assert!(git_grep(root, "(".into(), vec![], 10).is_err());
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn provision_on_non_repo_errors() {
        let dir = temp_dir("notrepo");
        let result = provision_worktree(dir.to_string_lossy().into_owned(), "x".into(), None, None);
        assert!(result.is_err());
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn parse_shortstat_handles_missing_fields() {
        assert_eq!(
            parse_shortstat(" 3 files changed, 45 insertions(+), 2 deletions(-)"),
            (3, 45, 2)
        );
        // git omits a side that's zero.
        assert_eq!(parse_shortstat(" 1 file changed, 7 insertions(+)"), (1, 7, 0));
        assert_eq!(parse_shortstat(" 1 file changed, 4 deletions(-)"), (1, 0, 4));
        assert_eq!(parse_shortstat(""), (0, 0, 0));
    }

    #[test]
    fn tail_caps_and_marks_truncation() {
        assert_eq!(tail("short", 100), "short"); // under the cap → untouched
        let big = "x".repeat(50);
        let out = tail(&big, 10);
        assert!(out.starts_with("…\n"));
        assert!(out.ends_with(&"x".repeat(10)));
    }

    #[test]
    fn copy_env_files_seeds_only_env_files_without_clobbering() {
        let src = temp_dir("envsrc");
        let dst = temp_dir("envdst");
        std::fs::write(src.join(".env"), "A=1").unwrap();
        std::fs::write(src.join(".env.local"), "B=2").unwrap();
        std::fs::write(src.join(".environment"), "nope").unwrap(); // not an env file
        std::fs::write(src.join("README.md"), "hi").unwrap();
        std::fs::write(dst.join(".env.local"), "EXISTING").unwrap(); // must not clobber

        let mut copied = copy_env_files(&src, &dst);
        copied.sort();
        assert_eq!(copied, vec![".env".to_owned()]); // .env.local already present, others ignored
        assert_eq!(std::fs::read_to_string(dst.join(".env")).unwrap(), "A=1");
        assert_eq!(std::fs::read_to_string(dst.join(".env.local")).unwrap(), "EXISTING");
        assert!(!dst.join(".environment").exists());

        std::fs::remove_dir_all(&src).ok();
        std::fs::remove_dir_all(&dst).ok();
    }

    #[test]
    fn setup_runs_command_in_the_worktree() {
        let dir = temp_dir("setup");
        if which::which("git").is_err() {
            std::fs::remove_dir_all(&dir).ok();
            return;
        }
        // A worktree-shaped target (any dir works — the command runs in `current_dir`).
        // Write a marker file from the setup command and confirm it lands in `dir`.
        let cmd = if cfg!(windows) {
            "echo done> setup-ran.txt"
        } else {
            "echo done > setup-ran.txt"
        };
        let res = run_worktree_setup(
            dir.to_string_lossy().into_owned(),
            dir.to_string_lossy().into_owned(),
            Some(cmd.into()),
            false,
        )
        .unwrap();
        assert!(!res.skipped);
        assert_eq!(res.exit_code, Some(0));
        assert!(!res.failed);
        assert!(dir.join("setup-ran.txt").exists());
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn setup_with_nothing_configured_is_skipped() {
        let dir = temp_dir("setup-skip");
        let res = run_worktree_setup(
            dir.to_string_lossy().into_owned(),
            dir.to_string_lossy().into_owned(),
            None,
            false,
        )
        .unwrap();
        assert!(res.skipped);
        assert!(res.copied_env.is_empty());
        std::fs::remove_dir_all(&dir).ok();
    }

    /// End-to-end teardown: provision a worktree, commit a change in it, read the
    /// diff summary, merge it into the main repo, and remove the worktree + branch.
    #[test]
    fn integrate_merge_then_remove_worktree() {
        let dir = temp_dir("teardown");
        if !init_repo(&dir) {
            std::fs::remove_dir_all(&dir).ok();
            return;
        }
        let base = dir.join("worktrees").to_string_lossy().into_owned();
        let wt = provision_worktree(
            dir.to_string_lossy().into_owned(),
            "add feature".into(),
            Some(base),
            None,
        )
        .unwrap();
        let wt_path = Path::new(&wt.path);

        // Make a committed change in the worktree.
        std::fs::write(wt_path.join("feature.txt"), "hello").unwrap();
        git_run(wt_path, &["add", "."]).unwrap();
        git_run(wt_path, &["commit", "-q", "-m", "add feature"]).unwrap();

        // The teardown summary should see one changed file against the main branch.
        let info = worktree_teardown_info(
            dir.to_string_lossy().into_owned(),
            wt.path.clone(),
        )
        .unwrap();
        assert!(info.target_branch.is_some());
        assert_eq!(info.diff.files_changed, 1);
        assert!(info.diff.insertions >= 1);

        // Merge the branch into the main repo, then remove the worktree + branch.
        integrate_worktree(
            dir.to_string_lossy().into_owned(),
            wt.path.clone(),
            wt.branch.clone(),
            info.target_branch.unwrap(),
            false,
        )
        .unwrap();
        assert!(dir.join("feature.txt").exists(), "merge landed the file in main");

        remove_worktree(
            dir.to_string_lossy().into_owned(),
            wt.path.clone(),
            Some(wt.branch.clone()),
            true,
            false,
        )
        .unwrap();
        assert!(!wt_path.exists(), "worktree dir removed");
        assert!(
            !branch_exists(&dir, &wt.branch),
            "agent branch deleted after merge"
        );

        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn parse_name_status_maps_change_codes() {
        let map = parse_name_status("A\tnew.rs\nM\tlib.rs\nD\told.rs\nT\tlink");
        assert_eq!(map.get("new.rs").unwrap(), "added");
        assert_eq!(map.get("lib.rs").unwrap(), "modified");
        assert_eq!(map.get("old.rs").unwrap(), "deleted");
        assert_eq!(map.get("link").unwrap(), "typechange");
        assert!(!map.contains_key("missing"));
    }

    #[test]
    fn synth_added_diff_prefixes_every_line() {
        let dir = temp_dir("synth");
        let f = dir.join("a.txt");
        std::fs::write(&f, "one\ntwo\n").unwrap();
        let (text, binary) = synth_added_diff(&f);
        assert!(!binary);
        assert!(text.starts_with("@@ -0,0 +1,2 @@\n"));
        assert!(text.contains("\n+one\n"));
        assert!(text.contains("\n+two\n"));

        // A NUL byte marks the file binary (no diff text).
        std::fs::write(&f, [b'a', 0, b'b']).unwrap();
        let (text, binary) = synth_added_diff(&f);
        assert!(binary);
        assert!(text.is_empty());
        std::fs::remove_dir_all(&dir).ok();
    }

    /// End-to-end diff: an uncommitted edit, a deletion, and an untracked file in a
    /// root instance show up against HEAD with the right statuses + a per-file diff.
    #[test]
    fn instance_diff_reports_tracked_and_untracked_changes() {
        let dir = temp_dir("diff");
        if !init_repo(&dir) {
            std::fs::remove_dir_all(&dir).ok();
            return;
        }
        // Seed two tracked files and commit them, so HEAD has a baseline.
        std::fs::write(dir.join("keep.txt"), "v1\n").unwrap();
        std::fs::write(dir.join("gone.txt"), "bye\n").unwrap();
        git_run(&dir, &["add", "."]).unwrap();
        git_run(&dir, &["commit", "-q", "-m", "seed"]).unwrap();

        // Now: modify one, delete the other, and add an untracked file.
        std::fs::write(dir.join("keep.txt"), "v1\nv2\n").unwrap();
        std::fs::remove_file(dir.join("gone.txt")).unwrap();
        std::fs::write(dir.join("fresh.txt"), "hello\nworld\n").unwrap();

        // Root instance → base is HEAD (working_dir == repo_root).
        let root = dir.to_string_lossy().into_owned();
        let diff = instance_diff(root.clone(), root.clone(), None).unwrap();
        assert_eq!(diff.base, "HEAD");
        assert_eq!(diff.files_changed, 3);

        let by_path = |p: &str| diff.files.iter().find(|f| f.path == p).unwrap();
        assert_eq!(by_path("keep.txt").status, "modified");
        assert_eq!(by_path("gone.txt").status, "deleted");
        assert!(by_path("gone.txt").abs_path.is_none(), "deleted files aren't editable");
        let fresh = by_path("fresh.txt");
        assert_eq!(fresh.status, "untracked");
        assert_eq!(fresh.insertions, 2);
        assert!(by_path("gone.txt").stamp.as_deref().unwrap().starts_with("gone:"));

        // A further edit moves the file's stamp, which is what clears "viewed" (V2).
        std::fs::write(dir.join("keep.txt"), "v1\nv2\nv3\n").unwrap();
        let again = instance_diff(root.clone(), root.clone(), None).unwrap();
        let stamp = |d: &InstanceDiff| d.files.iter().find(|f| f.path == "keep.txt").unwrap().stamp.clone();
        assert_ne!(stamp(&diff), stamp(&again));
        std::fs::write(dir.join("keep.txt"), "v1\nv2\n").unwrap();

        // A tracked file's diff comes from git; an untracked file's is synthesized.
        let tracked = instance_file_diff(root.clone(), "HEAD".into(), "keep.txt".into(), false).unwrap();
        assert!(tracked.text.contains("+v2"), "diff shows the added line");
        let synth = instance_file_diff(root.clone(), "HEAD".into(), "fresh.txt".into(), true).unwrap();
        assert!(synth.untracked);
        assert!(synth.text.contains("+hello") && synth.text.contains("+world"));

        // Both versions of each, for the merge view (V1).
        let v = |p: &str, untracked: bool| {
            instance_file_versions(root.clone(), "HEAD".into(), p.into(), untracked).unwrap()
        };
        let keep = v("keep.txt", false);
        assert_eq!(keep.original.as_deref(), Some("v1\n"));
        assert_eq!(keep.current.as_deref(), Some("v1\nv2\n"));
        assert!(!keep.crlf && !keep.binary && !keep.too_large);
        let gone = v("gone.txt", false);
        assert_eq!((gone.original.as_deref(), gone.current.as_deref()), (Some("bye\n"), None));
        let fresh = v("fresh.txt", true);
        assert_eq!((fresh.original.as_deref(), fresh.current.as_deref()), (None, Some("hello\nworld\n")));
        std::fs::write(dir.join("keep.txt"), b"a\r\nb\0\r\n").unwrap();
        let bin = v("keep.txt", false);
        assert!(bin.binary && bin.crlf && bin.original.is_none() && bin.current.is_none());

        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn parse_track_reads_ahead_behind() {
        assert_eq!(parse_track("[ahead 1, behind 2]"), (1, 2));
        assert_eq!(parse_track("[ahead 3]"), (3, 0));
        assert_eq!(parse_track("[behind 4]"), (0, 4));
        assert_eq!(parse_track("[gone]"), (0, 0));
        assert_eq!(parse_track(""), (0, 0));
    }

    /// The Git panel's read paths over a real repo: log lists the commit, branches
    /// reports a current branch, status surfaces an unstaged edit + an untracked
    /// file, and a commit's changed-file list + per-file diff come back.
    #[test]
    fn git_panel_reads_log_branches_status_and_commit() {
        let dir = temp_dir("panel");
        if !init_repo(&dir) {
            std::fs::remove_dir_all(&dir).ok();
            return;
        }
        std::fs::write(dir.join("a.txt"), "1\n").unwrap();
        git_run(&dir, &["add", "."]).unwrap();
        git_run(&dir, &["commit", "-q", "-m", "first commit"]).unwrap();
        let root = dir.to_string_lossy().into_owned();

        let log = git_log(root.clone(), None).unwrap();
        let head = log.iter().find(|c| c.subject == "first commit").expect("commit in log");
        assert!(!head.sha.is_empty());

        let br = git_branches(root.clone()).unwrap();
        assert!(br.current.is_some());
        assert!(!br.detached);
        assert!(br.local.iter().any(|b| b.is_head));

        // The commit's file list + a per-file diff.
        let files = git_commit_files(root.clone(), head.sha.clone()).unwrap();
        let a = files.iter().find(|f| f.path == "a.txt").expect("a.txt in commit");
        assert_eq!(a.status, "added");
        let fd = git_commit_file_diff(root.clone(), head.sha.clone(), "a.txt".into()).unwrap();
        assert!(fd.text.contains("+1"));

        // An unstaged modification + an untracked file show up in status.
        std::fs::write(dir.join("a.txt"), "1\n2\n").unwrap();
        std::fs::write(dir.join("b.txt"), "new\n").unwrap();
        let st = git_status_entries(root).unwrap();
        assert!(st.iter().any(|e| e.path == "a.txt" && e.worktree == "M"));
        assert!(st.iter().any(|e| e.path == "b.txt" && e.untracked));

        std::fs::remove_dir_all(&dir).ok();
    }

    /// Write paths: create + checkout a branch, stage a change, stash it (which
    /// cleans the tree), then pop it back.
    #[test]
    fn git_panel_branch_stage_stash_roundtrip() {
        let dir = temp_dir("panel-write");
        if !init_repo(&dir) {
            std::fs::remove_dir_all(&dir).ok();
            return;
        }
        std::fs::write(dir.join("a.txt"), "1\n").unwrap();
        git_run(&dir, &["add", "."]).unwrap();
        git_run(&dir, &["commit", "-q", "-m", "seed"]).unwrap();
        let root = dir.to_string_lossy().into_owned();

        git_create_branch(root.clone(), "feature".into(), None, true).unwrap();
        let br = git_branches(root.clone()).unwrap();
        assert_eq!(br.current.as_deref(), Some("feature"));

        // A staged change, stashed (tree goes clean), then popped back.
        std::fs::write(dir.join("a.txt"), "1\n2\n").unwrap();
        git_stage(root.clone(), vec!["a.txt".into()]).unwrap();
        git_stash_push(root.clone(), Some("wip".into()), false).unwrap();
        assert!(git_status_entries(root.clone()).unwrap().is_empty(), "stash cleaned the tree");
        let stashes = git_stash_list(root.clone()).unwrap();
        assert_eq!(stashes.len(), 1);
        git_stash_pop(root.clone(), stashes[0].reference.clone()).unwrap();
        assert!(
            git_status_entries(root).unwrap().iter().any(|e| e.path == "a.txt"),
            "pop restored the change"
        );

        std::fs::remove_dir_all(&dir).ok();
    }

    /// A path with a space must come back unquoted from the status (porcelain would
    /// otherwise C-quote it) so it round-trips straight into `git add`.
    #[test]
    fn git_status_unquotes_paths_with_spaces() {
        let dir = temp_dir("panel-spaces");
        if !init_repo(&dir) {
            std::fs::remove_dir_all(&dir).ok();
            return;
        }
        let root = dir.to_string_lossy().into_owned();
        let name = "Impacted2.0 SDF.asset";
        std::fs::write(dir.join(name), "x\n").unwrap();

        let entries = git_status_entries(root.clone()).unwrap();
        let entry = entries.iter().find(|e| e.path == name);
        assert!(entry.is_some(), "spaced path returned verbatim (no surrounding quotes), got {entries:?}");
        // The path is usable as a pathspec: staging it succeeds and clears untracked.
        git_stage(root.clone(), vec![name.into()]).unwrap();
        let staged = git_status_entries(root).unwrap();
        assert!(staged.iter().any(|e| e.path == name && e.index == "A"), "staged via add: {staged:?}");

        std::fs::remove_dir_all(&dir).ok();
    }

    // --- commit composer (G1) ------------------------------------------------

    #[test]
    fn split_message_separates_subject_from_body() {
        assert_eq!(split_message("just a subject"), ("just a subject".into(), String::new()));
        assert_eq!(
            split_message("subject line\n\nbody line one\nbody line two"),
            ("subject line".into(), "body line one\nbody line two".into())
        );
        // Extra blank separators collapse; trailing whitespace is dropped.
        assert_eq!(
            split_message("subject\n\n\n  body  \n\n"),
            ("subject".into(), "  body".into())
        );
        assert_eq!(split_message(""), (String::new(), String::new()));
    }

    /// Staging then committing produces a commit whose short SHA is returned and
    /// whose full message round-trips through `git_head_commit`.
    #[test]
    fn commits_the_index_and_reads_head_back() {
        let dir = temp_dir("panel-commit");
        if !init_repo(&dir) {
            std::fs::remove_dir_all(&dir).ok();
            return;
        }
        let root = dir.to_string_lossy().into_owned();
        std::fs::write(dir.join("a.txt"), "one\n").unwrap();
        git_stage(root.clone(), vec!["a.txt".into()]).unwrap();

        let short = git_commit(
            root.clone(),
            "add a.txt\n\nwhy it matters".into(),
            false,
            false,
            false,
            false,
        )
        .unwrap();
        assert!(!short.is_empty(), "commit returns the new short SHA");

        let head = git_head_commit(root.clone()).unwrap().expect("a commit exists");
        assert_eq!(head.short, short);
        assert_eq!(head.subject, "add a.txt");
        assert_eq!(head.body, "why it matters");
        // No remote in a bare temp repo ⇒ unpublished, so an amend needs no warning.
        assert_eq!(head.upstream, None);
        assert!(!head.pushed);
        assert!(git_status_entries(root).unwrap().is_empty(), "working tree is clean after commit");

        std::fs::remove_dir_all(&dir).ok();
    }

    /// `--amend` replaces HEAD rather than adding a commit, and `commit -a` picks up
    /// a tracked modification without a prior `add` (but never an untracked file).
    #[test]
    fn amend_rewrites_head_and_commit_all_skips_untracked() {
        let dir = temp_dir("panel-amend");
        if !init_repo(&dir) {
            std::fs::remove_dir_all(&dir).ok();
            return;
        }
        let root = dir.to_string_lossy().into_owned();
        std::fs::write(dir.join("a.txt"), "one\n").unwrap();
        git_stage(root.clone(), vec!["a.txt".into()]).unwrap();
        git_commit(root.clone(), "first".into(), false, false, false, false).unwrap();
        let before = git_log(root.clone(), None).unwrap().len();

        git_commit(root.clone(), "first, reworded".into(), true, false, false, false).unwrap();
        let log = git_log(root.clone(), None).unwrap();
        assert_eq!(log.len(), before, "amend replaces HEAD, it doesn't add a commit");
        assert_eq!(log[0].subject, "first, reworded");

        // A tracked edit + an untracked file: `commit -a` takes only the former.
        std::fs::write(dir.join("a.txt"), "two\n").unwrap();
        std::fs::write(dir.join("b.txt"), "new\n").unwrap();
        git_commit(root.clone(), "edit a".into(), false, false, false, true).unwrap();
        let left = git_status_entries(root).unwrap();
        assert_eq!(left.len(), 1, "only the untracked file is left: {left:?}");
        assert_eq!(left[0].path, "b.txt");
        assert!(left[0].untracked);

        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn commit_rejects_an_empty_message_instead_of_opening_an_editor() {
        let dir = temp_dir("panel-emptymsg");
        if !init_repo(&dir) {
            std::fs::remove_dir_all(&dir).ok();
            return;
        }
        let err = git_commit(
            dir.to_string_lossy().into_owned(),
            "   \n  ".into(),
            false,
            false,
            false,
            false,
        )
        .unwrap_err();
        assert!(err.contains("empty"), "got {err}");
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn publish_without_a_remote_reports_it_plainly() {
        let dir = temp_dir("panel-publish");
        if !init_repo(&dir) {
            std::fs::remove_dir_all(&dir).ok();
            return;
        }
        let root = dir.to_string_lossy().into_owned();
        assert_eq!(default_remote(&dir), None);
        let err = git_push(root, false, true, None, None).unwrap_err();
        assert!(err.contains("no remote"), "got {err}");
        std::fs::remove_dir_all(&dir).ok();
    }

    // --- branch operations (G4) ----------------------------------------------

    /// A repo with a seeded base branch and a `feature` branch one commit ahead
    /// of it, both touching `a.txt`, left checked out on base. Returns the base
    /// branch's name: `git init` calls it `master` on some installs and `main` on
    /// others, and none of these tests may assume either.
    fn diverged_repo(dir: &Path) -> Option<String> {
        if !init_repo(dir) {
            return None;
        }
        let root = dir.to_string_lossy().into_owned();
        std::fs::write(dir.join("a.txt"), "base\n").ok()?;
        git_run(dir, &["add", "."]).ok()?;
        git_run(dir, &["commit", "-qm", "seed"]).ok()?;
        let base = git_branches(root.clone()).ok()?.current?;
        git_create_branch(root.clone(), "feature".into(), None, true).ok()?;
        std::fs::write(dir.join("a.txt"), "feature\n").ok()?;
        git_run(dir, &["commit", "-aqm", "on feature"]).ok()?;
        git_checkout(root, base.clone()).ok()?;
        Some(base)
    }

    #[test]
    fn merge_fast_forwards_when_it_can_and_commits_when_told_not_to() {
        let dir = temp_dir("g4-merge");
        let Some(base) = diverged_repo(&dir) else {
            std::fs::remove_dir_all(&dir).ok();
            return;
        };
        let root = dir.to_string_lossy().into_owned();

        // base is a strict ancestor of feature, so --ff-only is allowed to move it.
        git_merge(root.clone(), "feature".into(), "ffOnly".into()).unwrap();
        // Trimmed: a checkout under `core.autocrlf` writes CRLF, and which
        // *version* of the file landed is the whole point of the assertion.
        assert_eq!(std::fs::read_to_string(dir.join("a.txt")).unwrap().trim_end(), "feature");
        assert_eq!(
            git_output(&dir, &["rev-parse", "HEAD"]),
            git_output(&dir, &["rev-parse", "feature"]),
            "a fast-forward lands *on* the branch — no merge commit"
        );

        // The same shape merged with --no-ff must record one anyway.
        git_create_branch(root.clone(), "second".into(), None, true).unwrap();
        std::fs::write(dir.join("b.txt"), "b\n").unwrap();
        git_run(&dir, &["add", "."]).unwrap();
        git_run(&dir, &["commit", "-qm", "on second"]).unwrap();
        git_checkout(root.clone(), base).unwrap();
        git_merge(root, "second".into(), "noFf".into()).unwrap();
        let parents = git_output(&dir, &["rev-list", "--parents", "-n", "1", "HEAD"]).unwrap();
        assert_eq!(
            parents.split_whitespace().count(),
            3,
            "commit + two parents, i.e. a merge commit: {parents}"
        );

        std::fs::remove_dir_all(&dir).ok();
    }

    /// The case `git_run` couldn't report: a conflicting merge writes its
    /// `CONFLICT` lines to *stdout* and exits non-zero, so the old helper would
    /// have surfaced an empty error for the most informative failure there is.
    #[test]
    fn a_conflicting_merge_reports_its_output_and_abort_restores_the_tree() {
        let dir = temp_dir("g4-conflict");
        let Some(_base) = diverged_repo(&dir) else {
            std::fs::remove_dir_all(&dir).ok();
            return;
        };
        let root = dir.to_string_lossy().into_owned();
        std::fs::write(dir.join("a.txt"), "base changed\n").unwrap();
        git_run(&dir, &["commit", "-aqm", "on base"]).unwrap();

        assert!(git_repo_state(root.clone()).unwrap().operation.is_none(), "idle to begin with");
        let err = git_merge(root.clone(), "feature".into(), "merge".into()).unwrap_err();
        // Assert on the path rather than on git's wording, which is translated.
        assert!(err.contains("a.txt"), "the message names the conflicted file: {err}");
        assert_eq!(
            git_repo_state(root.clone()).unwrap().operation.as_deref(),
            Some("merge"),
            "and the repo is left mid-merge for the panel's banner"
        );

        git_merge_abort(root.clone()).unwrap();
        assert!(git_repo_state(root).unwrap().operation.is_none(), "abort cleared it");
        assert_eq!(
            std::fs::read_to_string(dir.join("a.txt")).unwrap().trim_end(),
            "base changed",
            "and put the file back"
        );

        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn rebase_replays_the_branch_onto_another() {
        let dir = temp_dir("g4-rebase");
        let Some(base) = diverged_repo(&dir) else {
            std::fs::remove_dir_all(&dir).ok();
            return;
        };
        let root = dir.to_string_lossy().into_owned();
        // base moves on a *different* file, so the replay applies cleanly.
        std::fs::write(dir.join("c.txt"), "c\n").unwrap();
        git_run(&dir, &["add", "."]).unwrap();
        git_run(&dir, &["commit", "-qm", "on base"]).unwrap();

        git_checkout(root.clone(), "feature".into()).unwrap();
        git_rebase(root, base.clone()).unwrap();
        assert_eq!(
            git_output(&dir, &["rev-parse", "HEAD^"]),
            git_output(&dir, &["rev-parse", &base]),
            "feature now sits directly on base's tip"
        );
        assert!(dir.join("c.txt").exists(), "and the working tree carries base's commit");

        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn set_upstream_points_a_branch_and_clears_it() {
        let dir = temp_dir("g4-upstream");
        let Some(base) = diverged_repo(&dir) else {
            std::fs::remove_dir_all(&dir).ok();
            return;
        };
        let root = dir.to_string_lossy().into_owned();
        // Tracking a *local* branch exercises the same config write; a bare repo
        // in the fixture would only add moving parts.
        git_set_upstream(root.clone(), "feature".into(), Some(base.clone())).unwrap();
        let feature = |b: Branches| b.local.into_iter().find(|b| b.name == "feature").unwrap();

        let tracked = feature(git_branches(root.clone()).unwrap());
        assert_eq!(tracked.upstream.as_deref(), Some(base.as_str()));
        assert_eq!(tracked.ahead, 1, "and ahead/behind finally has something to count");

        git_set_upstream(root.clone(), "feature".into(), None).unwrap();
        assert!(feature(git_branches(root).unwrap()).upstream.is_none(), "cleared");

        std::fs::remove_dir_all(&dir).ok();
    }

    /// Git refuses to check out a branch another worktree holds; the branch list
    /// has to say so before the click, not after it fails.
    #[test]
    fn branches_mark_one_checked_out_in_another_worktree() {
        let dir = temp_dir("g4-held");
        let Some(_base) = diverged_repo(&dir) else {
            std::fs::remove_dir_all(&dir).ok();
            return;
        };
        let root = dir.to_string_lossy().into_owned();
        let wt = dir.join("wt").to_string_lossy().into_owned();
        if git_run(&dir, &["worktree", "add", "-q", &wt, "feature"]).is_err() {
            std::fs::remove_dir_all(&dir).ok();
            return;
        }

        let branches = git_branches(root).unwrap();
        let feature = branches.local.iter().find(|b| b.name == "feature").unwrap();
        assert!(feature.worktree.is_some(), "held elsewhere: {feature:?}");
        let head = branches.local.iter().find(|b| b.is_head).unwrap();
        assert!(
            head.worktree.is_none(),
            "but the branch *this* worktree has out isn't 'held elsewhere': {head:?}"
        );
        assert!(!head.subject.is_empty(), "and every row carries its tip subject");
        assert!(!feature.worktree_main, "a linked worktree isn't the main one");

        // Seen from the linked worktree, the root's branch is held by the main one.
        let from_wt = git_branches(wt.clone()).unwrap();
        let main = from_wt.local.iter().find(|b| b.worktree.is_some()).unwrap();
        assert!(main.worktree_main, "the main worktree is flagged: {main:?}");

        std::fs::remove_dir_all(&dir).ok();
    }

    /// The Git panel's worktree cleanup deletes the folder, its git record and the
    /// branch — and unlinks a junction inside it rather than emptying its target.
    #[test]
    fn cleanup_worktree_removes_folder_record_and_branch_but_not_link_targets() {
        let dir = temp_dir("cleanup-wt");
        let Some(_base) = diverged_repo(&dir) else {
            std::fs::remove_dir_all(&dir).ok();
            return;
        };
        let root = dir.to_string_lossy().into_owned();
        let wt_dir = dir.join("wt");
        let wt = wt_dir.to_string_lossy().into_owned();
        if git_run(&dir, &["worktree", "add", "-q", &wt, "feature"]).is_err() {
            std::fs::remove_dir_all(&dir).ok();
            return;
        }
        // Something outside the worktree that a link inside it points at.
        let shared = dir.join("shared");
        std::fs::create_dir_all(&shared).unwrap();
        std::fs::write(shared.join("keep.txt"), "keep").unwrap();
        let link = wt_dir.join("node_modules");
        #[cfg(windows)]
        let linked = std::process::Command::new("cmd")
            .args(["/C", "mklink", "/J"])
            .arg(&link)
            .arg(&shared)
            .output()
            .map(|o| o.status.success())
            .unwrap_or(false);
        #[cfg(unix)]
        let linked = std::os::unix::fs::symlink(&shared, &link).is_ok();
        // An untracked, read-only file — the kind a plain delete trips on.
        let ro = wt_dir.join("ro.txt");
        std::fs::write(&ro, "x").unwrap();
        let mut perms = std::fs::metadata(&ro).unwrap().permissions();
        perms.set_readonly(true);
        std::fs::set_permissions(&ro, perms).unwrap();

        // The main worktree is refused outright.
        assert!(cleanup_worktree(wt.clone(), root.clone()).is_err());

        cleanup_worktree(root.clone(), wt.clone()).unwrap();
        assert!(!wt_dir.exists(), "the folder is gone");
        assert!(
            !worktrees_of(&dir).unwrap().iter().any(|w| !w.is_main),
            "git no longer lists it"
        );
        assert!(
            !git_branches(root.clone()).unwrap().local.iter().any(|b| b.name == "feature"),
            "the branch is deleted"
        );
        if linked {
            assert!(shared.join("keep.txt").exists(), "the link's target survives");
        }

        std::fs::remove_dir_all(&dir).ok();
    }

    /// A tracked file with a committed body, one staged edit and one unstaged edit
    /// on top of it — the state that makes the two diff sides differ. Returns false
    /// (skip) when git is missing.
    fn half_staged_repo(dir: &Path) -> bool {
        if !init_repo(dir) {
            return false;
        }
        // Twelve lines so two edits at opposite ends land in two separate hunks
        // (default context is 3 lines).
        let base: String = (1..=12).map(|n| format!("line {n}\n")).collect();
        std::fs::write(dir.join("a.txt"), &base).unwrap();
        git_run(dir, &["add", "."]).unwrap();
        git_run(dir, &["commit", "-qm", "seed"]).unwrap();
        true
    }

    #[test]
    fn file_diff_reads_one_side_at_a_time() {
        let dir = temp_dir("g5-sides");
        if !half_staged_repo(&dir) {
            std::fs::remove_dir_all(&dir).ok();
            return;
        }
        let root = dir.to_string_lossy().into_owned();

        // Stage one edit, then make a second one that stays unstaged.
        std::fs::write(dir.join("a.txt"), "STAGED\n".to_owned() + &(2..=12).map(|n| format!("line {n}\n")).collect::<String>()).unwrap();
        git_run(&dir, &["add", "a.txt"]).unwrap();
        std::fs::write(dir.join("a.txt"), "STAGED\n".to_owned() + &(2..=11).map(|n| format!("line {n}\n")).collect::<String>() + "WORKTREE\n").unwrap();

        let staged = git_file_diff(root.clone(), "a.txt".into(), true, false).unwrap();
        assert!(staged.text.contains("+STAGED"), "the staged side has the first edit: {}", staged.text);
        assert!(!staged.text.contains("WORKTREE"), "and not the second one: {}", staged.text);

        let unstaged = git_file_diff(root, "a.txt".into(), false, false).unwrap();
        assert!(unstaged.text.contains("+WORKTREE"), "the unstaged side has the second edit: {}", unstaged.text);
        assert!(!unstaged.text.contains("+STAGED"), "and not the first one: {}", unstaged.text);

        std::fs::remove_dir_all(&dir).ok();
    }

    /// The point of the step: stage *part* of a file's changes and leave the rest
    /// unstaged, then put it back. The patch is the preamble plus one hunk, sliced
    /// out verbatim — exactly what the panel's builder does.
    #[test]
    fn applying_one_hunk_stages_it_and_leaves_the_other_alone() {
        let dir = temp_dir("g5-hunk");
        if !half_staged_repo(&dir) {
            std::fs::remove_dir_all(&dir).ok();
            return;
        }
        let root = dir.to_string_lossy().into_owned();

        // Two edits, first and last line — far enough apart to be two hunks.
        let edited = "FIRST\n".to_owned()
            + &(2..=11).map(|n| format!("line {n}\n")).collect::<String>()
            + "LAST\n";
        std::fs::write(dir.join("a.txt"), &edited).unwrap();

        let diff = git_file_diff(root.clone(), "a.txt".into(), false, false).unwrap().text;
        let at = diff.match_indices("\n@@").map(|(i, _)| i + 1).collect::<Vec<_>>();
        assert_eq!(at.len(), 2, "two hunks to choose between: {diff}");
        let first_hunk_only = diff[..at[1]].to_owned();

        git_apply_patch(root.clone(), first_hunk_only.clone(), true, false).unwrap();

        let staged = git_file_diff(root.clone(), "a.txt".into(), true, false).unwrap().text;
        assert!(staged.contains("+FIRST"), "the picked hunk is in the index: {staged}");
        assert!(!staged.contains("+LAST"), "and only that one: {staged}");
        let left = git_file_diff(root.clone(), "a.txt".into(), false, false).unwrap().text;
        assert!(left.contains("+LAST"), "the other hunk is still unstaged: {left}");
        assert_eq!(
            std::fs::read_to_string(dir.join("a.txt")).unwrap().replace("\r\n", "\n"),
            edited,
            "and staging never touches the file on disk"
        );

        // Unstaging is the same patch applied to the index in reverse.
        git_apply_patch(root.clone(), first_hunk_only, true, true).unwrap();
        assert!(
            git_file_diff(root.clone(), "a.txt".into(), true, false).unwrap().text.is_empty(),
            "nothing staged again"
        );

        // Discarding is the reverse applied to the *working tree*: the second hunk
        // goes back to the index's version, the first stays.
        let both = git_file_diff(root.clone(), "a.txt".into(), false, false).unwrap().text;
        let split = both.match_indices("\n@@").map(|(i, _)| i + 1).collect::<Vec<_>>();
        let last_hunk = both[..split[0]].to_owned() + &both[split[1]..];
        git_apply_patch(root, last_hunk, false, true).unwrap();
        let on_disk = std::fs::read_to_string(dir.join("a.txt")).unwrap().replace("\r\n", "\n");
        assert!(on_disk.starts_with("FIRST\n"), "the untouched hunk survived: {on_disk}");
        assert!(on_disk.ends_with("line 12\n"), "the discarded one reverted: {on_disk}");

        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn applying_a_patch_that_no_longer_fits_says_so() {
        let dir = temp_dir("g5-stale");
        if !half_staged_repo(&dir) {
            std::fs::remove_dir_all(&dir).ok();
            return;
        }
        let root = dir.to_string_lossy().into_owned();
        std::fs::write(dir.join("a.txt"), "changed\n").unwrap();
        let diff = git_file_diff(root.clone(), "a.txt".into(), false, false).unwrap().text;

        // Something else stages a different edit to the same lines — an agent
        // committing under the panel is exactly the case this has to survive. The
        // patch describes an index that no longer exists.
        std::fs::write(dir.join("a.txt"), "elsewhere\n").unwrap();
        git_run(&dir, &["add", "a.txt"]).unwrap();

        let err = git_apply_patch(root.clone(), diff, true, false).unwrap_err();
        assert!(!err.is_empty(), "git's own message comes back, not a silent success");
        let staged = git_file_diff(root, "a.txt".into(), true, false).unwrap().text;
        assert!(
            staged.contains("+elsewhere") && !staged.contains("+changed"),
            "and nothing was half-applied over it: {staged}"
        );

        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn unmerged_pairs_without_a_u_still_count_as_conflicts() {
        // The two the "either column is U" shortcut misses.
        assert!(is_conflicted("A", "A"));
        assert!(is_conflicted("D", "D"));
        assert!(is_conflicted("U", "U"));
        assert!(is_conflicted("U", "D"));
        // And the ordinary states it must not claim.
        assert!(!is_conflicted("M", "M"));
        assert!(!is_conflicted("A", "M"));
        assert!(!is_conflicted("D", " "));
        assert!(!is_conflicted("?", "?"));
    }

    /// A repo stopped mid-merge with one conflict of each shape that matters (G6):
    /// `a.txt` both-modified, `b.txt` modified by us and deleted by them, `c.txt`
    /// added on both sides. Returns false (skip) when git is missing.
    fn conflicted_repo(dir: &Path) -> bool {
        if !init_repo(dir) {
            return false;
        }
        std::fs::write(dir.join("a.txt"), "one\ntwo\nthree\n").unwrap();
        std::fs::write(dir.join("b.txt"), "keep\n").unwrap();
        git_run(dir, &["add", "-A"]).unwrap();
        git_run(dir, &["commit", "-qm", "base"]).unwrap();
        let ours = current_branch(dir).unwrap_or_else(|| "master".into());

        git_run(dir, &["checkout", "-qb", "topic"]).unwrap();
        std::fs::write(dir.join("a.txt"), "one\nTHEIRS\nthree\n").unwrap();
        std::fs::remove_file(dir.join("b.txt")).unwrap();
        std::fs::write(dir.join("c.txt"), "theirs-only\n").unwrap();
        git_run(dir, &["add", "-A"]).unwrap();
        git_run(dir, &["commit", "-qm", "theirs"]).unwrap();

        git_run(dir, &["checkout", "-q", &ours]).unwrap();
        std::fs::write(dir.join("a.txt"), "one\nOURS\nthree\n").unwrap();
        std::fs::write(dir.join("b.txt"), "keep\nours\n").unwrap();
        std::fs::write(dir.join("c.txt"), "ours-only\n").unwrap();
        git_run(dir, &["add", "-A"]).unwrap();
        git_run(dir, &["commit", "-qm", "ours"]).unwrap();

        // Expected to fail — the conflict *is* the fixture.
        git_run(dir, &["merge", "topic"]).ok();
        true
    }

    #[test]
    fn conflicted_files_are_marked_whatever_their_two_chars_are() {
        let dir = temp_dir("g6-status");
        if !conflicted_repo(&dir) {
            std::fs::remove_dir_all(&dir).ok();
            return;
        }
        std::fs::write(dir.join("d.txt"), "unrelated\n").unwrap();
        let entries = git_status_entries(dir.to_string_lossy().into_owned()).unwrap();
        let at = |p: &str| entries.iter().find(|e| e.path == p).unwrap();

        assert!(at("a.txt").conflicted, "UU");
        assert!(at("b.txt").conflicted, "UD — modified by us, deleted by them");
        // The one the old rule couldn't see: `AA` has no `U` in it at all, so the
        // panel filed it under staged *and* unstaged at once.
        assert_eq!((at("c.txt").index.as_str(), at("c.txt").worktree.as_str()), ("A", "A"));
        assert!(at("c.txt").conflicted, "AA");
        assert!(!at("d.txt").conflicted && at("d.txt").untracked);

        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn resolving_takes_a_side_and_deletes_where_that_side_did() {
        let dir = temp_dir("g6-resolve");
        if !conflicted_repo(&dir) {
            std::fs::remove_dir_all(&dir).ok();
            return;
        }
        let root = dir.to_string_lossy().into_owned();
        assert_eq!(git_repo_state(root.clone()).unwrap().operation.as_deref(), Some("merge"));

        // Two mechanisms in one batch: `a.txt`/`c.txt` have a stage 2 to check out,
        // `b.txt` has none on the theirs side because that side deleted it.
        git_resolve(root.clone(), vec!["a.txt".into(), "c.txt".into()], "ours".into()).unwrap();
        git_resolve(root.clone(), vec!["b.txt".into()], "theirs".into()).unwrap();

        let a = std::fs::read_to_string(dir.join("a.txt")).unwrap();
        assert!(a.contains("OURS") && !a.contains("<<<<<<<"), "our side, markers gone: {a}");
        assert!(
            !dir.join("b.txt").exists(),
            "taking theirs on a modify/delete means taking the delete, not erroring"
        );

        let entries = git_status_entries(root.clone()).unwrap();
        assert!(entries.iter().all(|e| !e.conflicted), "nothing unmerged is left: {entries:?}");
        // Resolved, so the merge is an ordinary commit away — which is exactly what
        // the panel's banner tells you to do next.
        git_run(&dir, &["commit", "-qm", "resolved"]).unwrap();
        assert_eq!(git_repo_state(root.clone()).unwrap().operation, None);

        // And a stale selection (or a bad side) says so rather than doing something.
        assert!(git_resolve(root.clone(), vec!["a.txt".into()], "ours".into()).is_err());
        assert!(git_resolve(root, vec!["a.txt".into()], "base".into()).is_err());

        std::fs::remove_dir_all(&dir).ok();
    }

    // --- history parity (step G7) -------------------------------------------

    /// Three commits by two authors touching two files, so every `LogQuery` field
    /// has something to select *and* something to leave out.
    fn history_repo(dir: &Path) -> bool {
        if !init_repo(dir) {
            return false;
        }
        let commit = |name: &str, file: &str, body: &str, msg: &str| {
            std::fs::write(dir.join(file), body).unwrap();
            git_run(dir, &["add", "-A"]).unwrap();
            git_run(dir, &["-c", &format!("user.name={name}"), "commit", "-qm", msg]).unwrap();
        };
        commit("Ada", "alpha.txt", "one\n", "alpha: first");
        commit("Bob", "beta.txt", "two\n", "beta: second");
        commit("Ada", "alpha.txt", "one\ntwo\n", "alpha: third");
        true
    }

    #[test]
    fn log_query_filters_and_pages_in_git() {
        let dir = temp_dir("g7-log");
        if !history_repo(&dir) {
            std::fs::remove_dir_all(&dir).ok();
            return;
        }
        let root = dir.to_string_lossy().into_owned();
        let subjects = |q: LogQuery| -> Vec<String> {
            git_log(root.clone(), Some(q))
                .unwrap()
                .into_iter()
                .map(|c| c.subject)
                .collect()
        };

        let all = subjects(LogQuery::default());
        assert_eq!(all.len(), 4, "three commits plus the fixture's `init`: {all:?}");

        // Paging: the cursor is git's, so page two is the rest of the repo and not
        // the tail of a window the panel happened to have.
        let page = subjects(LogQuery { limit: Some(2), skip: Some(2), ..Default::default() });
        assert_eq!(page, all[2..].to_vec());

        assert_eq!(
            subjects(LogQuery { author: Some("Ada".into()), ..Default::default() }).len(),
            2
        );
        assert_eq!(
            subjects(LogQuery { path: Some("beta.txt".into()), ..Default::default() }),
            vec!["beta: second"]
        );
        // Literal and case-insensitive: a search box isn't a regex field.
        assert_eq!(
            subjects(LogQuery { search: Some("ALPHA:".into()), ..Default::default() }).len(),
            2
        );
        assert!(
            subjects(LogQuery { search: Some("alpha: (".into()), ..Default::default() }).is_empty(),
            "an unbalanced bracket is a character, not an error"
        );
        // A ref is the one argument that reaches git bare.
        assert!(git_log(root, Some(LogQuery {
            reference: Some("--exec=boom".into()),
            ..Default::default()
        }))
        .is_err());

        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn commit_detail_separates_body_from_subject_and_keeps_both_dates() {
        let dir = temp_dir("g7-detail");
        if !init_repo(&dir) {
            std::fs::remove_dir_all(&dir).ok();
            return;
        }
        std::fs::write(dir.join("f.txt"), "x\n").unwrap();
        git_run(&dir, &["add", "-A"]).unwrap();
        git_run(&dir, &["commit", "-qm", "subject line", "-m", "body one\nbody two"]).unwrap();

        let root = dir.to_string_lossy().into_owned();
        let head = git_log(root.clone(), None).unwrap().remove(0);
        let d = git_commit_detail(root.clone(), head.sha.clone()).unwrap();
        assert_eq!(d.subject, "subject line");
        assert_eq!(d.body, "body one\nbody two");
        assert_eq!(d.parents.len(), 1);
        assert!(d.author_date > 0 && d.committer_date > 0);
        assert!(d.author_email.contains('@'));

        assert!(git_commit_detail(root, "--not-a-ref".into()).is_err());
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn tags_dereference_annotated_ones_to_their_commit() {
        let dir = temp_dir("g7-tags");
        if !init_repo(&dir) {
            std::fs::remove_dir_all(&dir).ok();
            return;
        }
        let root = dir.to_string_lossy().into_owned();
        git_tag_create(root.clone(), "light".into(), None, None).unwrap();
        git_tag_create(root.clone(), "heavy".into(), None, Some("a release".into())).unwrap();

        let tags = git_tags(root.clone()).unwrap();
        let at = |n: &str| tags.iter().find(|t| t.name == n).unwrap();
        assert!(!at("light").annotated && at("light").message.is_empty());
        assert!(at("heavy").annotated && at("heavy").message == "a release");
        // Both must name the *commit*, not the tag object the annotated one wraps.
        assert_eq!(at("light").short, at("heavy").short);
        assert_eq!(at("light").subject, "init");

        git_tag_delete(root.clone(), "light".into()).unwrap();
        assert!(git_tags(root).unwrap().iter().all(|t| t.name != "light"));
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn revert_undoes_a_commit_and_reset_moves_the_tip() {
        let dir = temp_dir("g7-rewrite");
        if !history_repo(&dir) {
            std::fs::remove_dir_all(&dir).ok();
            return;
        }
        let root = dir.to_string_lossy().into_owned();
        let log = git_log(root.clone(), None).unwrap();
        let head = log[0].sha.clone();
        // Read through a normalizer: `core.autocrlf` is on by default on Windows,
        // so what git checks out isn't byte-for-byte what the fixture wrote.
        let alpha = || std::fs::read_to_string(dir.join("alpha.txt")).unwrap().replace("\r\n", "\n");
        let before = alpha();

        git_revert(root.clone(), head.clone(), false).unwrap();
        assert_eq!(alpha(), "one\n");
        assert_eq!(git_repo_state(root.clone()).unwrap().operation, None, "a clean revert commits");

        // `--soft` moves the tip and leaves the tree alone: the revert's changes
        // are still on disk, just uncommitted again.
        git_reset(root.clone(), head.clone(), "soft".into()).unwrap();
        assert_eq!(git_log(root.clone(), None).unwrap()[0].sha, head);
        assert_eq!(alpha(), "one\n");

        git_reset(root.clone(), head.clone(), "hard".into()).unwrap();
        assert_eq!(alpha(), before);
        assert!(git_reset(root, head, "sideways".into()).is_err());

        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn a_range_reads_both_ends_and_the_working_tree() {
        let dir = temp_dir("g7-range");
        if !history_repo(&dir) {
            std::fs::remove_dir_all(&dir).ok();
            return;
        }
        let root = dir.to_string_lossy().into_owned();
        let log = git_log(root.clone(), None).unwrap();
        let (head, base) = (log[0].sha.clone(), log[2].sha.clone());

        let files = git_range_files(root.clone(), base.clone(), Some(head.clone())).unwrap();
        let paths: Vec<&str> = files.iter().map(|f| f.path.as_str()).collect();
        assert_eq!(paths, vec!["alpha.txt", "beta.txt"]);

        // `to = None` is "compare with working tree" — an uncommitted edit shows up
        // there and nowhere else.
        std::fs::write(dir.join("beta.txt"), "two\nthree\n").unwrap();
        let vs_tree = git_range_files(root.clone(), head.clone(), None).unwrap();
        assert_eq!(vs_tree.len(), 1);
        assert_eq!(vs_tree[0].path, "beta.txt");

        let d = git_range_file_diff(root, head, None, "beta.txt".into()).unwrap();
        assert!(d.text.contains("+three"), "{}", d.text);
        assert!(d.base.ends_with("working tree"));

        std::fs::remove_dir_all(&dir).ok();
    }
}
