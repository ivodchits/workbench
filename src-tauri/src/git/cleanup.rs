//! Repo cleanup (efficiency plan G2): old branches and worktrees, gone in one look.
//!
//! `git_cleanup_scan` lists what could go, each with its reason. Branches merged
//! into the default branch and worktrees with nothing unlanded are ticked. A
//! branch whose upstream is gone isn't ticked, because a squash merge or a rebase
//! hides from git that it landed, so it shows the commits that would be lost. A
//! worktree in a temp folder with work on it is offered unticked too. Unpushed
//! commits and stashes come along for information only.
//!
//! What's in use is never offered: a folder an open session works in (the panel
//! says which), a run's slot (`<project>-slot-<n>`: the run clears those itself),
//! a worktree with uncommitted files or a rebase under way, a locked one, the
//! current branch and the default branch.
//!
//! A removed branch's name and commit are kept for 30 days, so it can be brought
//! back: a list in the repo's git folder, and a ref under `refs/workbench/removed/`
//! so git's housekeeping can't drop the commits meanwhile.

use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use super::{delete_tree, git_output, git_run, git_stdout, path_key, rebasing, worktrees_of, WorktreeEntry, US};

/// How long a removed branch can be brought back.
const KEEP_SECS: i64 = 30 * 24 * 3600;
/// The most commits listed under a branch that would lose them.
const LOST_SHOWN: usize = 10;
/// The list of removed branches, in the repo's (common) git folder.
const REMOVED_FILE: &str = "workbench-removed.json";
/// Where a removed branch's commit is kept.
const KEEP_REF: &str = "refs/workbench/removed/";

#[derive(Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct BranchItem {
    pub name: String,
    /// `merged` (into the default branch) or `gone` (its upstream was deleted).
    pub reason: String,
    pub ticked: bool,
    pub short: String,
    pub subject: String,
    pub date: i64,
    /// The commits only it has (`<short> <subject>`), newest first, at most
    /// `LOST_SHOWN`; `lost_count` is all of them.
    pub lost: Vec<String>,
    pub lost_count: u32,
}

#[derive(Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct WorktreeItem {
    pub path: String,
    pub branch: Option<String>,
    /// `landed` (nothing on it that the default branch hasn't), `missing` (its
    /// folder is gone already) or `temp` (in a temp folder, with work on it).
    pub reason: String,
    pub ticked: bool,
    /// Its branch goes with it: everything on it is in the default branch.
    pub with_branch: bool,
    /// Commits that would be lost: only a detached HEAD's (a branch stays).
    pub lost: Vec<String>,
    pub lost_count: u32,
    /// Commits on its branch the default branch hasn't (they stay on the branch).
    pub unlanded: u32,
}

#[derive(Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Unpushed {
    pub branch: String,
    /// Commits not on its upstream, or (with none) on no remote and not merged.
    pub ahead: u32,
    pub upstream: Option<String>,
}

#[derive(Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct StashAge {
    pub reference: String,
    pub message: String,
    pub date: i64,
}

#[derive(Debug, Serialize, Deserialize, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Removed {
    pub name: String,
    pub sha: String,
    /// When it was removed, epoch seconds.
    pub at: i64,
}

#[derive(Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct CleanupScan {
    /// The default branch everything is measured against.
    pub base: String,
    pub branches: Vec<BranchItem>,
    pub worktrees: Vec<WorktreeItem>,
    pub unpushed: Vec<Unpushed>,
    /// Oldest first.
    pub stashes: Vec<StashAge>,
    /// Removed in the last 30 days, newest first: each can be brought back.
    pub removed: Vec<Removed>,
}

#[derive(Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct CleanupDone {
    /// One line per thing removed.
    pub done: Vec<String>,
    /// One line per thing that wasn't, and why.
    pub failed: Vec<String>,
}

fn now() -> i64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs() as i64).unwrap_or(0)
}

fn main_folder(repo_root: &str) -> Result<&Path, String> {
    let root = Path::new(repo_root);
    if !root.join(".git").is_dir() {
        return Err(format!("not a git repository's main folder: {repo_root}"));
    }
    Ok(root)
}

/// The branch the rest is measured against: the remote's default, else `main`,
/// `master`, or what's checked out.
fn base_branch(root: &Path) -> Option<String> {
    if let Some(r) = git_output(root, &["symbolic-ref", "--short", "refs/remotes/origin/HEAD"]) {
        let b = r.strip_prefix("origin/").unwrap_or(&r);
        if git_output(root, &["rev-parse", "--verify", "--quiet", &format!("refs/heads/{b}")]).is_some() {
            return Some(b.to_owned());
        }
    }
    for b in ["main", "master"] {
        if git_output(root, &["rev-parse", "--verify", "--quiet", &format!("refs/heads/{b}")]).is_some() {
            return Some(b.to_owned());
        }
    }
    git_output(root, &["rev-parse", "--abbrev-ref", "HEAD"]).filter(|b| b != "HEAD")
}

/// A run's slot: a folder named `<project>-slot-<n>` (autonomous `slotName`).
fn is_slot(path: &str) -> bool {
    let name = path_key(path);
    let name = name.rsplit('/').next().unwrap_or("");
    name.rsplit_once("-slot-").is_some_and(|(p, n)| !p.is_empty() && !n.is_empty() && n.chars().all(|c| c.is_ascii_digit()))
}

/// Whether `path` is in a temp folder: the OS's, or any `temp`/`tmp` folder.
fn is_temp(path: &str, temp: &str) -> bool {
    let p = path_key(path);
    let t = path_key(temp);
    (!t.is_empty() && p.starts_with(&format!("{t}/"))) || p.split('/').any(|s| s == "temp" || s == "tmp")
}

/// `<short> <subject>` of the commits `args` names, at most `LOST_SHOWN`, and how
/// many there are in all.
fn commits(root: &Path, range: &[&str]) -> (Vec<String>, u32) {
    let mut count = vec!["rev-list", "--count"];
    count.extend_from_slice(range);
    let n = git_output(root, &count).and_then(|s| s.parse().ok()).unwrap_or(0);
    if n == 0 {
        return (Vec::new(), 0);
    }
    let shown = format!("-n{LOST_SHOWN}");
    let mut log = vec!["log", "--format=%h %s", shown.as_str()];
    log.extend_from_slice(range);
    let list = git_stdout(root, &log).unwrap_or_default().lines().map(str::to_owned).collect();
    (list, n)
}

/// A worktree folder in use by a session: compared the way `path_key` folds.
fn in_use_set(in_use: &[String]) -> HashSet<String> {
    in_use.iter().map(|p| path_key(p)).collect()
}

fn scan(root: &Path, in_use: &[String], temp: &str, at: i64) -> Result<CleanupScan, String> {
    let base = base_branch(root).ok_or("the repo has no default branch to measure against")?;
    let current = git_output(root, &["rev-parse", "--abbrev-ref", "HEAD"]).filter(|b| b != "HEAD");
    let busy = in_use_set(in_use);
    let trees = worktrees_of(root)?;
    // Every branch out in a worktree: the worktree's row speaks for it.
    let held: HashSet<String> = trees.iter().filter_map(|w| w.branch.clone()).collect();

    let merged: HashSet<String> = git_stdout(root, &["for-each-ref", &format!("--merged=refs/heads/{base}"), "--format=%(refname:short)", "refs/heads"])
        .unwrap_or_default()
        .lines()
        .map(str::to_owned)
        .collect();

    let mut worktrees = Vec::new();
    for w in trees.iter().filter(|w| !w.is_main && !w.locked && !busy.contains(&path_key(&w.path)) && !is_slot(&w.path)) {
        if let Some(item) = worktree_item(root, w, &base, &merged, temp) {
            worktrees.push(item);
        }
    }

    let fmt = format!("%(refname:short){US}%(upstream:short){US}%(upstream:track){US}%(objectname:short){US}%(committerdate:unix){US}%(contents:subject)");
    let refs = git_stdout(root, &["for-each-ref", &format!("--format={fmt}"), "refs/heads"]).unwrap_or_default();
    let mut branches = Vec::new();
    let mut unpushed = Vec::new();
    for line in refs.lines() {
        let f: Vec<&str> = line.split(US).collect();
        let [name, upstream, track, short, date, subject] = f[..] else { continue };
        if name == base || Some(name) == current.as_deref() || held.contains(name) {
            continue;
        }
        let date = date.trim().parse().unwrap_or(0);
        let item = |reason: &str, ticked: bool, (lost, lost_count): (Vec<String>, u32)| BranchItem {
            name: name.to_owned(),
            reason: reason.into(),
            ticked,
            short: short.to_owned(),
            subject: subject.trim().to_owned(),
            date,
            lost,
            lost_count,
        };
        if merged.contains(name) {
            branches.push(item("merged", true, (Vec::new(), 0)));
            continue;
        }
        let only_here = [name, "--not", base.as_str(), "--remotes"];
        if track.trim() == "[gone]" {
            branches.push(item("gone", false, commits(root, &only_here)));
            continue;
        }
        let (ahead, _) = super::parse_track(track);
        if !upstream.is_empty() && ahead > 0 {
            unpushed.push(Unpushed { branch: name.to_owned(), ahead, upstream: Some(upstream.to_owned()) });
        } else if upstream.is_empty() {
            let (_, n) = commits(root, &only_here);
            if n > 0 {
                unpushed.push(Unpushed { branch: name.to_owned(), ahead: n, upstream: None });
            }
        }
    }

    let mut stashes: Vec<StashAge> = git_stdout(root, &["stash", "list", &format!("--format=%gd{US}%ct{US}%s")])
        .unwrap_or_default()
        .lines()
        .filter_map(|l| {
            let mut f = l.splitn(3, US);
            let reference = f.next()?.to_owned();
            let date = f.next()?.trim().parse().unwrap_or(0);
            Some(StashAge { reference, date, message: f.next().unwrap_or("").to_owned() })
        })
        .collect();
    stashes.sort_by_key(|s| s.date);

    let mut removed = keep_list(root, at);
    removed.sort_by_key(|r| std::cmp::Reverse(r.at));
    Ok(CleanupScan { base, branches, worktrees, unpushed, stashes, removed })
}

fn worktree_item(root: &Path, w: &WorktreeEntry, base: &str, merged: &HashSet<String>, temp: &str) -> Option<WorktreeItem> {
    let with_branch = |b: &Option<String>| b.as_deref().is_some_and(|b| b != base && merged.contains(b));
    if w.missing {
        return Some(WorktreeItem { path: w.path.clone(), branch: w.branch.clone(), reason: "missing".into(), ticked: true, with_branch: false, lost: Vec::new(), lost_count: 0, unlanded: 0 });
    }
    let dir = Path::new(&w.path);
    let dirty = git_stdout(dir, &["status", "--porcelain"])?;
    if !dirty.trim().is_empty() || rebasing(dir).is_some() {
        return None;
    }
    let unlanded: u32 = git_output(dir, &["rev-list", "--count", "HEAD", "--not", base]).and_then(|n| n.parse().ok())?;
    if unlanded == 0 {
        return Some(WorktreeItem {
            path: w.path.clone(),
            branch: w.branch.clone(),
            reason: "landed".into(),
            ticked: true,
            with_branch: with_branch(&w.branch),
            lost: Vec::new(),
            lost_count: 0,
            unlanded: 0,
        });
    }
    if !is_temp(&w.path, temp) {
        return None;
    }
    // On a branch, the commits stay on it; a detached HEAD's go with the folder.
    let (lost, lost_count) = if w.branch.is_none() { commits(root, &[&w.head, "--not", base, "--remotes", "--branches"]) } else { (Vec::new(), 0) };
    Some(WorktreeItem { path: w.path.clone(), branch: w.branch.clone(), reason: "temp".into(), ticked: false, with_branch: false, lost, lost_count, unlanded })
}

// --- the removed list ------------------------------------------------------

fn common_dir(root: &Path) -> PathBuf {
    let d = git_output(root, &["rev-parse", "--git-common-dir"]).unwrap_or_else(|| ".git".into());
    let p = PathBuf::from(&d);
    if p.is_absolute() {
        p
    } else {
        root.join(p)
    }
}

/// A branch name made into one ref component.
fn keep_ref(name: &str) -> String {
    format!("{KEEP_REF}{name}")
}

fn read_list(root: &Path) -> Vec<Removed> {
    std::fs::read_to_string(common_dir(root).join(REMOVED_FILE)).ok().and_then(|s| serde_json::from_str(&s).ok()).unwrap_or_default()
}

fn write_list(root: &Path, list: &[Removed]) -> Result<(), String> {
    let text = serde_json::to_string_pretty(list).map_err(|e| e.to_string())?;
    std::fs::write(common_dir(root).join(REMOVED_FILE), text).map_err(|e| format!("couldn't save the removed list: {e}"))
}

/// The removed list with anything older than 30 days dropped (its kept commit
/// let go too).
fn keep_list(root: &Path, at: i64) -> Vec<Removed> {
    let list = read_list(root);
    let (keep, old): (Vec<Removed>, Vec<Removed>) = list.into_iter().partition(|r| at - r.at < KEEP_SECS);
    if !old.is_empty() {
        for r in &old {
            if !keep.iter().any(|k| k.name == r.name) {
                let _ = git_run(root, &["update-ref", "-d", &keep_ref(&r.name)]);
            }
        }
        let _ = write_list(root, &keep);
    }
    keep
}

/// Delete branch `name`, keeping its name and commit for 30 days.
fn remove_branch(root: &Path, name: &str, at: i64) -> Result<(), String> {
    let sha = git_run(root, &["rev-parse", "--verify", &format!("refs/heads/{name}^{{commit}}")])?;
    git_run(root, &["update-ref", &keep_ref(name), &sha])?;
    let mut list = keep_list(root, at);
    list.retain(|r| r.name != name);
    list.push(Removed { name: name.to_owned(), sha, at });
    write_list(root, &list)?;
    git_run(root, &["branch", "-D", name]).map(|_| ())
}

// --- commands --------------------------------------------------------------

/// What could be cleaned up in the repo at `repo_root`. `in_use` are the folders
/// open sessions work in: their worktrees aren't offered.
#[tauri::command]
pub fn git_cleanup_scan(repo_root: String, in_use: Vec<String>) -> Result<CleanupScan, String> {
    let root = main_folder(&repo_root)?;
    scan(root, &in_use, &std::env::temp_dir().to_string_lossy(), now())
}

/// Remove the named branches and worktrees, but only those a fresh scan still
/// offers (the list on screen may be out of date). Worktrees go first, the
/// link-safe way, so a branch one held can go after it.
#[tauri::command]
pub fn git_cleanup_apply(repo_root: String, in_use: Vec<String>, branches: Vec<String>, worktrees: Vec<String>) -> Result<CleanupDone, String> {
    let root = main_folder(&repo_root)?;
    apply(root, &in_use, &branches, &worktrees, &std::env::temp_dir().to_string_lossy(), now())
}

fn apply(root: &Path, in_use: &[String], branches: &[String], worktrees: &[String], temp: &str, at: i64) -> Result<CleanupDone, String> {
    let fresh = scan(root, in_use, temp, at)?;
    let mut done = Vec::new();
    let mut failed = Vec::new();
    let offered: HashMap<String, &WorktreeItem> = fresh.worktrees.iter().map(|w| (path_key(&w.path), w)).collect();
    for path in worktrees {
        let Some(w) = offered.get(&path_key(path)) else {
            failed.push(format!("{path}: no longer offered (in use, or changed since the list was made)"));
            continue;
        };
        let dir = Path::new(&w.path);
        if dir.exists() {
            if let Err(e) = delete_tree(dir) {
                failed.push(format!("{}: couldn't delete it: {e}", w.path));
                continue;
            }
        }
        if let Err(e) = git_run(root, &["worktree", "prune"]) {
            failed.push(format!("{}: deleted, but git's record of it stayed: {e}", w.path));
            continue;
        }
        done.push(format!("removed worktree {}", w.path));
        if let Some(b) = w.branch.as_deref().filter(|_| w.with_branch) {
            match remove_branch(root, b, at) {
                Ok(()) => done.push(format!("deleted branch {b}")),
                Err(e) => failed.push(format!("{b}: {e}")),
            }
        }
    }
    let offered: HashSet<&str> = fresh.branches.iter().map(|b| b.name.as_str()).collect();
    for name in branches {
        if !offered.contains(name.as_str()) {
            failed.push(format!("{name}: no longer offered (in use, or changed since the list was made)"));
            continue;
        }
        match remove_branch(root, name, at) {
            Ok(()) => done.push(format!("deleted branch {name}")),
            Err(e) => failed.push(format!("{name}: {e}")),
        }
    }
    Ok(CleanupDone { done, failed })
}

/// Bring back branch `name` from the removed list, at the commit it had.
#[tauri::command]
pub fn git_cleanup_restore(repo_root: String, name: String) -> Result<String, String> {
    let root = main_folder(&repo_root)?;
    restore(root, &name, now())
}

fn restore(root: &Path, name: &str, at: i64) -> Result<String, String> {
    let mut list = keep_list(root, at);
    let Some(r) = list.iter().position(|r| r.name == name).map(|i| list.remove(i)) else {
        return Err(format!("{name} isn't in the removed list (it's kept for 30 days)"));
    };
    if git_output(root, &["rev-parse", "--verify", "--quiet", &format!("refs/heads/{name}")]).is_some() {
        return Err(format!("a branch named {name} exists already"));
    }
    git_run(root, &["branch", name, &r.sha])?;
    let _ = git_run(root, &["update-ref", "-d", &keep_ref(name)]);
    write_list(root, &list)?;
    Ok(format!("brought back {name} at {}", &r.sha[..r.sha.len().min(7)]))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_dir(tag: &str) -> PathBuf {
        let nanos = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos();
        let dir = std::env::temp_dir().join(format!("wb-cleanup-{tag}-{nanos}"));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn git(dir: &Path, args: &[&str]) {
        git_run(dir, args).unwrap_or_else(|e| panic!("git {args:?}: {e}"));
    }

    /// A repo on `main` with: `done` (merged), `topic` (a commit main hasn't),
    /// `gone` (a commit, its upstream deleted), and a worktree `wt` on `landed`
    /// (merged). None when git is missing.
    fn repo(dir: &Path) -> Option<()> {
        which::which("git").ok()?;
        let r = dir.join("r");
        std::fs::create_dir_all(&r).unwrap();
        for args in [
            &["init", "-q", "-b", "main"][..],
            &["config", "user.email", "t@example.com"],
            &["config", "user.name", "Test"],
            &["commit", "--allow-empty", "-qm", "one"],
            &["branch", "done"],
            &["branch", "landed"],
            &["checkout", "-qb", "topic"],
            &["commit", "--allow-empty", "-qm", "topic work"],
            &["checkout", "-qb", "gone", "main"],
            &["commit", "--allow-empty", "-qm", "squashed elsewhere"],
            &["checkout", "-q", "main"],
        ] {
            git(&r, args);
        }
        // `gone` tracked a remote branch that's since been deleted.
        let remote = dir.join("remote.git");
        git(dir, &["init", "-q", "--bare", &remote.to_string_lossy()]);
        git(&r, &["remote", "add", "origin", &remote.to_string_lossy()]);
        git(&r, &["push", "-q", "-u", "origin", "gone"]);
        git(&r, &["push", "-q", "origin", "--delete", "gone"]);
        git(&r, &["fetch", "-q", "--prune"]);
        git(&r, &["worktree", "add", "-q", &dir.join("wt").to_string_lossy(), "landed"]);
        Some(())
    }

    #[test]
    fn reasons_ticks_and_what_is_left_out() {
        let dir = temp_dir("scan");
        if repo(&dir).is_none() {
            return;
        }
        let r = dir.join("r");
        let s = scan(&r, &[], "", 1000).unwrap();
        assert_eq!(s.base, "main");
        let by: HashMap<&str, &BranchItem> = s.branches.iter().map(|b| (b.name.as_str(), b)).collect();
        assert!(by["done"].ticked && by["done"].reason == "merged");
        assert!(!by["gone"].ticked && by["gone"].reason == "gone");
        assert_eq!(by["gone"].lost_count, 1);
        assert!(by["gone"].lost[0].ends_with("squashed elsewhere"), "{:?}", by["gone"].lost);
        assert!(!by.contains_key("topic"), "unmerged with no upstream: not offered");
        assert!(!by.contains_key("main") && !by.contains_key("landed"), "base, and a branch out in a worktree");
        assert_eq!(s.unpushed, vec![Unpushed { branch: "topic".into(), ahead: 1, upstream: None }]);
        assert_eq!(s.worktrees.len(), 1);
        let w = &s.worktrees[0];
        assert!(w.ticked && w.reason == "landed" && w.with_branch, "{w:?}");

        // An open session there, or a file being edited, keeps it out.
        assert!(scan(&r, std::slice::from_ref(&w.path), "", 1000).unwrap().worktrees.is_empty());
        std::fs::write(dir.join("wt").join("new.txt"), "x").unwrap();
        assert!(scan(&r, &[], "", 1000).unwrap().worktrees.is_empty());
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn removed_branches_come_back_and_expire() {
        let dir = temp_dir("apply");
        if repo(&dir).is_none() {
            return;
        }
        let r = dir.join("r");
        let wt = dir.join("wt").to_string_lossy().into_owned();
        let out = apply(&r, &[], &["done".into(), "topic".into()], std::slice::from_ref(&wt), "", 1000).unwrap();
        assert_eq!(out.done.len(), 3, "{out:?}");
        assert_eq!(out.failed.len(), 1, "topic was never offered: {out:?}");
        assert!(!dir.join("wt").exists());
        let s = scan(&r, &[], "", 1000).unwrap();
        let mut names: Vec<&str> = s.removed.iter().map(|x| x.name.as_str()).collect();
        names.sort();
        assert_eq!(names, ["done", "landed"]);
        assert!(s.worktrees.is_empty());

        restore(&r, "done", 2000).unwrap();
        assert!(git_output(&r, &["rev-parse", "--verify", "--quiet", "refs/heads/done"]).is_some());
        assert!(restore(&r, "done", 2000).is_err(), "only once");

        // After 30 days `landed` is let go, its kept commit too.
        let later = 1000 + KEEP_SECS + 1;
        assert!(scan(&r, &[], "", later).unwrap().removed.is_empty());
        assert!(git_output(&r, &["rev-parse", "--verify", "--quiet", &keep_ref("landed")]).is_none());
        std::fs::remove_dir_all(&dir).ok();
    }

    /// A worktree whose `node_modules` is a junction into the main checkout: the
    /// junction goes, the main checkout's packages stay.
    #[test]
    fn a_junction_leaves_the_main_node_modules_whole() {
        let dir = temp_dir("junction");
        if repo(&dir).is_none() {
            return;
        }
        let r = dir.join("r");
        let pkgs = r.join("node_modules");
        std::fs::create_dir_all(pkgs.join("left-pad")).unwrap();
        std::fs::write(pkgs.join("left-pad").join("index.js"), "x").unwrap();
        std::fs::write(r.join(".git").join("info").join("exclude"), "node_modules\n").unwrap();
        let wt = dir.join("wt");
        #[cfg(windows)]
        let linked = std::process::Command::new("cmd").args(["/C", "mklink", "/J"]).arg(wt.join("node_modules")).arg(&pkgs).output().is_ok_and(|o| o.status.success());
        #[cfg(unix)]
        let linked = std::os::unix::fs::symlink(&pkgs, wt.join("node_modules")).is_ok();
        if !linked {
            std::fs::remove_dir_all(&dir).ok();
            return;
        }
        let out = apply(&r, &[], &[], &[wt.to_string_lossy().into_owned()], "", 1000).unwrap();
        assert!(out.failed.is_empty(), "{out:?}");
        assert!(!wt.exists());
        assert!(pkgs.join("left-pad").join("index.js").exists(), "the main checkout's packages stay");
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn slots_and_temp_folders() {
        assert!(is_slot("C:/w/neon-slot-3"));
        assert!(!is_slot("C:/w/neon-slot-x") && !is_slot("C:/w/slot-3") && !is_slot("C:/w/neon"));
        assert!(is_temp("C:\\Users\\me\\AppData\\Local\\Temp\\wt", "C:/nowhere"));
        assert!(is_temp("/var/x/wt", "/var/x"));
        assert!(!is_temp("A:/repos/neon-wt", "C:/Temp"));
    }
}
