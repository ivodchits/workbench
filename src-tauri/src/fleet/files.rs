//! Duck's repo and files across the fleet (fleet plan F5.2).
//!
//! - **The repo.** The main commits to Duck's workspace as today; another machine
//!   keeps a mirror of it in its own folder (`duck-replica-workspace`), never its own
//!   workspace (its Duck still writes that until the election, F6), and never
//!   commits there. The mirror asks for a bundle of what it doesn't have
//!   ([`bundle`]: since its head when that's an ancestor, else whole), fetches it and
//!   moves to the main's head ([`apply_bundle`]).
//! - **Files.** An attachment is stored under the first 32 hex digits of its
//!   SHA-256, so a machine missing one asks the others for it by id and checks the
//!   bytes against the id before keeping it (`Fleet::fetch_attachment`).

use std::path::Path;

use crate::gitqueue;

/// The repo's head commit, or None (no repo, or no commit yet).
pub fn head(repo: &Path) -> Option<String> {
    if !repo.join(".git").exists() {
        return None;
    }
    gitqueue::run(repo, &["rev-parse", "--verify", "-q", "HEAD"]).ok().map(|s| s.trim().to_string()).filter(|s| !s.is_empty())
}

/// A bundle of `repo`'s HEAD for a mirror at `have`: what it lacks when `have` is an
/// ancestor of HEAD, else everything. None: the mirror is up to date (or there's
/// nothing to send).
pub fn bundle(repo: &Path, have: Option<&str>, scratch: &Path) -> Result<Option<Vec<u8>>, String> {
    let Some(mine) = head(repo) else { return Ok(None) };
    if have == Some(mine.as_str()) {
        return Ok(None);
    }
    let since = have.filter(|h| {
        h.len() >= 7
            && h.bytes().all(|b| b.is_ascii_hexdigit())
            && gitqueue::output(repo, &["merge-base", "--is-ancestor", h, "HEAD"]).is_ok_and(|o| o.ok)
    });
    let _ = std::fs::remove_file(scratch);
    let out = scratch.to_string_lossy().into_owned();
    let range = since.map(|h| format!("{h}..HEAD"));
    let mut args = vec!["bundle", "create", "-q", out.as_str()];
    match &range {
        Some(r) => args.push(r),
        None => args.push("HEAD"),
    }
    gitqueue::run(repo, &args)?;
    let bytes = std::fs::read(scratch).map_err(|e| e.to_string());
    let _ = std::fs::remove_file(scratch);
    bytes.map(Some)
}

/// Bring the mirror to the bundle's HEAD (made first when there's none). Returns
/// the mirror's new head.
pub fn apply_bundle(mirror: &Path, bytes: &[u8], scratch: &Path) -> Result<String, String> {
    if !mirror.join(".git").exists() {
        std::fs::create_dir_all(mirror).map_err(|e| e.to_string())?;
        gitqueue::run(mirror, &["init", "-q"])?;
    }
    std::fs::write(scratch, bytes).map_err(|e| e.to_string())?;
    let path = scratch.to_string_lossy().into_owned();
    let fetched = gitqueue::run(mirror, &["fetch", "-q", &path, "HEAD"]);
    let res = fetched.and_then(|_| gitqueue::run(mirror, &["reset", "-q", "--hard", "FETCH_HEAD"]));
    let _ = std::fs::remove_file(scratch);
    res?;
    head(mirror).ok_or_else(|| "the mirror has no head after the bundle".into())
}

/// After a takeover moved `repo` to the mirror's head: merge back what `kept` (the
/// head it had) has that the new head doesn't. That's what this machine wrote while
/// it was Duck's main and the other machine didn't have: commits after a split
/// (F6.2), or ones the mirror missed. Its backup may have pushed them, so leaving
/// them out makes the next push a rejected one. Ok(true) when a merge was made; a
/// merge that conflicts is undone (Err), and the backup's repair merges it then.
pub fn merge_kept(repo: &Path, kept: &str, term: u64) -> Result<bool, String> {
    let behind = gitqueue::output(repo, &["merge-base", "--is-ancestor", kept, "HEAD"]).map_err(|e| e.to_string())?;
    if behind.ok {
        return Ok(false);
    }
    let msg = format!("fleet: merge what this machine had before term {term}");
    let merged = gitqueue::run(
        repo,
        &["-c", "user.name=Duck", "-c", "user.email=duck@workbench.local", "-c", "commit.gpgsign=false", "merge", "-q", "--no-edit", "-m", &msg, kept],
    );
    if let Err(e) = merged {
        let _ = gitqueue::run(repo, &["merge", "--abort"]);
        return Err(e);
    }
    Ok(true)
}

// ── a run's branches across machines (autonomous plan AM6.4) ──
//
// A task on another machine starts from the home machine's target and lands back
// on it, with nothing pushed to origin: the target goes there as a bundle of what
// that machine's repo lacks (`branch_bundle` against its `ref_heads`), fetched
// into a branch of its own (`fetch_branch_bundle`), and the finished task's branch
// comes home the same way.

/// The most a branch bundle may weigh.
pub const BRANCH_BUNDLE_MAX: usize = 64 * 1024 * 1024;
/// The most commits a repo says it has (its branches' and remote branches' tips).
const HEADS_MAX: usize = 500;

fn is_sha(s: &str) -> bool {
    (s.len() == 40 || s.len() == 64) && s.bytes().all(|b| b.is_ascii_hexdigit())
}

fn check_branch(repo: &Path, b: &str) -> Result<(), String> {
    if b.is_empty() || gitqueue::run(repo, &["check-ref-format", "--branch", b]).is_err() {
        return Err(format!("'{b}' isn't a valid branch name"));
    }
    Ok(())
}

/// The commits `repo`'s branches and remote-tracking branches point at: what a
/// machine sending it a branch leaves out of the bundle.
pub fn ref_heads(repo: &Path) -> Result<Vec<String>, String> {
    let out = gitqueue::run(repo, &["for-each-ref", "--format=%(objectname)", "refs/heads", "refs/remotes"])?;
    let mut v: Vec<String> = out.lines().map(str::trim).filter(|l| is_sha(l)).map(str::to_string).collect();
    v.sort();
    v.dedup();
    v.truncate(HEADS_MAX);
    Ok(v)
}

/// A branch, and the bundle of it for a repo that has the commits `have`.
#[derive(Debug, Clone, PartialEq)]
pub struct BranchBundle {
    pub branch: String,
    pub sha: String,
    /// None: the other repo has the branch's commit already.
    pub data: Option<Vec<u8>>,
}

/// A bundle of `branch` (the checkout's branch when None) holding what a repo with
/// the commits `have` lacks. `have` may name commits this repo doesn't know.
pub fn branch_bundle(repo: &Path, branch: Option<&str>, have: &[String], scratch: &Path) -> Result<BranchBundle, String> {
    let branch = match branch.map(str::trim).filter(|b| !b.is_empty()) {
        Some(b) => b.to_string(),
        None => gitqueue::run(repo, &["rev-parse", "--abbrev-ref", "HEAD"])?.trim().to_string(),
    };
    if branch == "HEAD" {
        return Err("the project's checkout isn't on a branch".into());
    }
    check_branch(repo, &branch)?;
    let full = format!("refs/heads/{branch}");
    let sha = gitqueue::run(repo, &["rev-parse", "--verify", "-q", &format!("{full}^{{commit}}")])
        .map(|s| s.trim().to_string())
        .map_err(|_| format!("there's no branch {branch} here"))?;
    if have.iter().any(|h| h == &sha) {
        return Ok(BranchBundle { branch, sha, data: None });
    }
    let _ = std::fs::remove_file(scratch);
    let out = scratch.to_string_lossy().into_owned();
    let mut args: Vec<&str> = vec!["bundle", "create", "-q", &out, &full, "--ignore-missing", "--not"];
    args.extend(have.iter().filter(|h| is_sha(h)).take(HEADS_MAX).map(String::as_str));
    let made = gitqueue::run(repo, &args);
    let bytes = made.and_then(|_| std::fs::read(scratch).map_err(|e| e.to_string()));
    let _ = std::fs::remove_file(scratch);
    let bytes = bytes?;
    if bytes.len() > BRANCH_BUNDLE_MAX {
        return Err(format!("{branch} is too big to send ({} MB of history the other machine lacks)", bytes.len() / (1024 * 1024)));
    }
    Ok(BranchBundle { branch, sha, data: Some(bytes) })
}

/// Point `into` at `sha`: fetched from `data` (a bundle of `branch`) when given,
/// else a commit this repo has already. `into` is never a branch checked out in one
/// of the repo's worktrees (the fetch refuses one). Returns the commit.
pub fn fetch_branch_bundle(repo: &Path, data: Option<&[u8]>, branch: &str, sha: &str, into: &str, scratch: &Path) -> Result<String, String> {
    check_branch(repo, branch)?;
    check_branch(repo, into)?;
    if !is_sha(sha) {
        return Err(format!("'{sha}' isn't a commit id"));
    }
    let dest = format!("refs/heads/{into}");
    let worktrees = gitqueue::run(repo, &["worktree", "list", "--porcelain"]).unwrap_or_default();
    if worktrees.lines().any(|l| l.trim() == format!("branch {dest}")) {
        return Err(format!("{into} is checked out here: it can't be replaced by a fetch"));
    }
    match data {
        Some(bytes) => {
            std::fs::write(scratch, bytes).map_err(|e| e.to_string())?;
            let path = scratch.to_string_lossy().into_owned();
            let res = gitqueue::run(repo, &["fetch", "-q", "--no-tags", &path, &format!("+refs/heads/{branch}:{dest}")]);
            let _ = std::fs::remove_file(scratch);
            res?;
        }
        None => {
            gitqueue::run(repo, &["cat-file", "-e", &format!("{sha}^{{commit}}")]).map_err(|_| format!("this repo doesn't have {sha}"))?;
            gitqueue::run(repo, &["update-ref", &dest, sha])?;
        }
    }
    let got = gitqueue::run(repo, &["rev-parse", "--verify", "-q", &dest])?.trim().to_string();
    if got != sha {
        return Err(format!("{into} came as {got}, not {sha}"));
    }
    Ok(got)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp(name: &str) -> std::path::PathBuf {
        std::env::temp_dir().join(format!("wb-files-{}-{name}", uuid::Uuid::new_v4().simple()))
    }

    fn commit(repo: &Path, file: &str, text: &str) {
        std::fs::write(repo.join(file), text).unwrap();
        gitqueue::run(repo, &["add", "-A"]).unwrap();
        gitqueue::run(repo, &["-c", "user.name=Duck", "-c", "user.email=duck@localhost", "commit", "-q", "-m", file]).unwrap();
    }

    #[test]
    fn a_mirror_follows_the_repo_by_bundles() {
        let repo = temp("repo");
        std::fs::create_dir_all(&repo).unwrap();
        gitqueue::run(&repo, &["init", "-q"]).unwrap();
        let mirror = temp("mirror");
        let scratch = temp("bundle");
        // No commit yet: nothing to send.
        assert!(bundle(&repo, None, &scratch).unwrap().is_none());

        commit(&repo, "memory.md", "the user likes tea");
        let whole = bundle(&repo, None, &scratch).unwrap().unwrap();
        let h1 = apply_bundle(&mirror, &whole, &scratch).unwrap();
        assert_eq!(Some(h1.clone()), head(&repo));
        assert_eq!(std::fs::read_to_string(mirror.join("memory.md")).unwrap(), "the user likes tea");
        assert!(bundle(&repo, Some(&h1), &scratch).unwrap().is_none(), "up to date");

        commit(&repo, "reminders.json", "[]");
        let since = bundle(&repo, Some(&h1), &scratch).unwrap().unwrap();
        assert!(since.len() < whole.len() + 1024);
        let h2 = apply_bundle(&mirror, &since, &scratch).unwrap();
        assert_eq!(Some(h2), head(&repo));
        assert!(mirror.join("reminders.json").exists());

        // A mirror on a history the repo doesn't have gets everything.
        let stranger = "0123456789abcdef0123456789abcdef01234567";
        let again = bundle(&repo, Some(stranger), &scratch).unwrap().unwrap();
        assert!(apply_bundle(&mirror, &again, &scratch).is_ok());
    }

    #[test]
    fn a_takeover_keeps_what_this_machine_wrote_before() {
        let repo = temp("kept");
        std::fs::create_dir_all(&repo).unwrap();
        gitqueue::run(&repo, &["init", "-q", "-b", "main"]).unwrap();
        commit(&repo, "base.md", "base");
        let base = head(&repo).unwrap();
        // This machine wrote on (and pushed) while the other one, split off, did too.
        commit(&repo, "mine.md", "mine");
        gitqueue::run(&repo, &["branch", "-f", "fleet/before-term-4", "HEAD"]).unwrap();
        gitqueue::run(&repo, &["reset", "-q", "--hard", &base]).unwrap();
        commit(&repo, "theirs.md", "theirs");
        let theirs = head(&repo).unwrap();
        assert!(merge_kept(&repo, "fleet/before-term-4", 4).unwrap());
        assert!(repo.join("mine.md").exists() && repo.join("theirs.md").exists());
        for c in ["fleet/before-term-4", theirs.as_str()] {
            assert!(gitqueue::output(&repo, &["merge-base", "--is-ancestor", c, "HEAD"]).unwrap().ok, "{c} is in the new head");
        }
        // Already in: nothing to do.
        assert!(!merge_kept(&repo, "fleet/before-term-4", 4).unwrap());

        // Both changed the same file: undone, left for the repair.
        gitqueue::run(&repo, &["branch", "-f", "fleet/before-term-6", "HEAD"]).unwrap();
        commit(&repo, "theirs.md", "theirs, then more");
        let at = head(&repo).unwrap();
        gitqueue::run(&repo, &["checkout", "-q", "fleet/before-term-6"]).unwrap();
        commit(&repo, "theirs.md", "mine instead");
        gitqueue::run(&repo, &["checkout", "-q", "main"]).unwrap();
        assert!(merge_kept(&repo, "fleet/before-term-6", 6).is_err());
        assert_eq!(head(&repo), Some(at));
        assert_eq!(gitqueue::run(&repo, &["status", "--porcelain"]).unwrap(), "");
    }
}
