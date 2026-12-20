//! The churn guard (efficiency plan G1): editor noise never blocks a branch switch
//! or ends up in a stash.
//!
//! What counts as noise is a list of path patterns kept with the project's notes,
//! in a note called `noise` (one pattern per line; `#` lines and blank ones are
//! skipped). A pattern without a `/` matches a file's name anywhere, one with a `/`
//! the path from the repo's root; `*` stays within one folder, `**` crosses them,
//! `?` is one character. Case is ignored.
//!
//! A matching file isn't counted as noise when it's staged, or when a tool call in
//! an open session edited it (the panel says which, `edited`): those are held, as
//! real work. **Nothing is restored by itself.** The panel offers it, and a restore
//! saves the files first, in the app's data folder for 14 days: a patch of the
//! tracked ones, and copies of the untracked ones and of Git LFS files (whose patch
//! would only hold the pointer). "bring back" puts them back.
//!
//! A stash that holds only noise is marked, so it can be dropped after a look.

use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager};

use super::{git_run, git_run_stdin, git_status_entries, git_stdout, path_key, StatusEntry};

/// The note that holds a project's patterns.
pub const NOTE: &str = "noise";
/// How long restored files can be brought back.
const KEEP_SECS: i64 = 14 * 24 * 3600;
/// Paths per git call, under Windows' command-line limit.
const CHUNK: usize = 200;
/// The saved set's description, beside its patch and copies.
const META: &str = "meta.json";
const PATCH: &str = "changes.patch";
const COPIES: &str = "files";

/// A new note's text. A Unity project gets the patterns proposed from TinyWizard's
/// stashes (TextMeshPro font assets, a reward effect's materials, sprite atlases).
pub fn template(unity: bool) -> String {
    let mut s = String::from(
        "# Noise: files an editor rewrites without being asked. One pattern per line.\n\
         # No `/`: matches a file's name anywhere. With `/`: the path from the repo's root.\n\
         # `*` stays in one folder, `**` crosses folders, `?` is one character.\n",
    );
    if unity {
        s.push_str("*SDF*.asset\nAvenirNext-*.asset\nUI_RewardFX_*.mat\n*_atlas_*.asset\n");
    }
    s
}

/// The patterns in a note's text.
pub fn patterns_in(text: &str) -> Vec<String> {
    text.lines()
        .map(|l| l.trim())
        .map(|l| l.strip_prefix("- ").or_else(|| l.strip_prefix("* ")).unwrap_or(l).trim())
        .map(|l| l.trim_matches('`').trim())
        .filter(|l| !l.is_empty() && !l.starts_with('#'))
        .map(str::to_owned)
        .collect()
}

/// Whether `path` (repo-relative, `/`-separated) matches `pattern`.
pub fn matches(pattern: &str, path: &str) -> bool {
    let pattern = pattern.trim_start_matches("./").trim_start_matches('/');
    let path = path.replace('\\', "/");
    let subject = if pattern.contains('/') { path.as_str() } else { path.rsplit('/').next().unwrap_or(&path) };
    glob(pattern.to_ascii_lowercase().as_bytes(), subject.to_ascii_lowercase().as_bytes())
}

fn glob(p: &[u8], s: &[u8]) -> bool {
    match p.first() {
        None => s.is_empty(),
        Some(b'*') if p.get(1) == Some(&b'*') => {
            // `**/` may also match no folder at all.
            let rest = if p.get(2) == Some(&b'/') { &p[3..] } else { &p[2..] };
            (0..=s.len()).any(|i| glob(rest, &s[i..])) || (p.get(2) == Some(&b'/') && glob(&p[2..], s))
        }
        Some(b'*') => (0..=s.len()).take_while(|&i| i == 0 || s[i - 1] != b'/').any(|i| glob(&p[1..], &s[i..])),
        Some(b'?') => s.first().is_some_and(|&c| c != b'/') && glob(&p[1..], &s[1..]),
        Some(&c) => s.first() == Some(&c) && glob(&p[1..], &s[1..]),
    }
}

/// A file that matches, with how big its change is so a real edit stands out.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct NoiseFile {
    pub path: String,
    pub untracked: bool,
    /// Lines added and removed; none for a binary file or an untracked one.
    pub added: Option<u32>,
    pub removed: Option<u32>,
    /// Its size in bytes before (the index's) and now; none where it has none.
    pub before: Option<u64>,
    pub after: Option<u64>,
    pub lfs: bool,
    /// Why it isn't counted as noise: "staged", "edited in a session".
    #[serde(skip_serializing_if = "Option::is_none")]
    pub held: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NoiseScan {
    pub patterns: Vec<String>,
    /// The note exists (else the panel offers to make it).
    pub has_note: bool,
    pub noise: Vec<NoiseFile>,
    pub held: Vec<NoiseFile>,
    /// Changed files that aren't noise at all.
    pub others: usize,
}

/// The working tree at `root` sorted by `patterns`. `edited`: absolute paths a tool
/// call in an open session edited.
pub fn scan(root: &Path, patterns: &[String], edited: &[String]) -> Result<NoiseScan, String> {
    let entries = git_status_entries(root.to_string_lossy().into_owned())?;
    let edited: HashSet<String> = edited.iter().map(|p| path_key(p)).collect();
    let mut matched: Vec<(&StatusEntry, Option<String>)> = Vec::new();
    let mut others = 0;
    for e in &entries {
        if e.conflicted || !patterns.iter().any(|p| matches(p, &e.path)) {
            others += 1;
            continue;
        }
        let held = if e.index != " " && e.index != "?" {
            Some("staged".to_owned())
        } else if edited.contains(&path_key(&root.join(&e.path).to_string_lossy())) {
            Some("edited in a session".to_owned())
        } else {
            None
        };
        matched.push((e, held));
    }
    let files = details(root, &matched.iter().map(|(e, _)| *e).collect::<Vec<_>>());
    let (mut noise, mut held) = (Vec::new(), Vec::new());
    for ((_, why), mut file) in matched.into_iter().zip(files) {
        if why.is_some() {
            file.held = why;
            held.push(file);
        } else {
            noise.push(file);
        }
    }
    Ok(NoiseScan { patterns: patterns.to_vec(), has_note: false, noise, held, others })
}

/// Each file's change in lines and bytes, and whether Git LFS keeps it.
fn details(root: &Path, entries: &[&StatusEntry]) -> Vec<NoiseFile> {
    let tracked: Vec<&str> = entries.iter().filter(|e| !e.untracked).map(|e| e.path.as_str()).collect();
    let all: Vec<&str> = entries.iter().map(|e| e.path.as_str()).collect();
    let mut lines: HashMap<String, (Option<u32>, Option<u32>)> = HashMap::new();
    let mut blobs: HashMap<String, String> = HashMap::new();
    let mut lfs: HashSet<String> = HashSet::new();
    for chunk in tracked.chunks(CHUNK) {
        let numstat = git_stdout(root, &[&["--literal-pathspecs", "diff", "--numstat", "--no-renames", "-z", "--"], chunk].concat()).unwrap_or_default();
        for rec in numstat.split('\0').filter(|r| !r.is_empty()) {
            let mut f = rec.splitn(3, '\t');
            let (a, r, p) = (f.next().unwrap_or(""), f.next().unwrap_or(""), f.next().unwrap_or(""));
            lines.insert(p.to_owned(), (a.parse().ok(), r.parse().ok()));
        }
        let staged = git_stdout(root, &[&["--literal-pathspecs", "ls-files", "-s", "-z", "--"], chunk].concat()).unwrap_or_default();
        for rec in staged.split('\0').filter(|r| !r.is_empty()) {
            if let Some((meta, path)) = rec.split_once('\t') {
                if let Some(sha) = meta.split(' ').nth(1) {
                    blobs.insert(path.to_owned(), sha.to_owned());
                }
            }
        }
    }
    for chunk in all.chunks(CHUNK) {
        let attrs = git_stdout(root, &[&["check-attr", "-z", "filter", "--"], chunk].concat()).unwrap_or_default();
        let f: Vec<&str> = attrs.split('\0').collect();
        for t in f.chunks(3) {
            if t.len() == 3 && t[2] == "lfs" {
                lfs.insert(t[0].to_owned());
            }
        }
    }
    let shas: Vec<&String> = blobs.values().collect();
    let mut sizes: HashMap<String, u64> = HashMap::new();
    if !shas.is_empty() {
        let input = shas.iter().map(|s| format!("{s}\n")).collect::<String>();
        let out = git_run_stdin(root, &["cat-file", "--batch-check=%(objectname) %(objectsize)"], &input).unwrap_or_default();
        for l in out.lines() {
            if let Some((sha, n)) = l.split_once(' ') {
                if let Ok(n) = n.trim().parse() {
                    sizes.insert(sha.to_owned(), n);
                }
            }
        }
    }
    entries
        .iter()
        .map(|e| {
            let (added, removed) = lines.get(&e.path).copied().unwrap_or((None, None));
            NoiseFile {
                path: e.path.clone(),
                untracked: e.untracked,
                added,
                removed,
                before: blobs.get(&e.path).and_then(|sha| sizes.get(sha)).copied(),
                after: std::fs::metadata(root.join(&e.path)).ok().map(|m| m.len()),
                lfs: lfs.contains(&e.path),
                held: None,
            }
        })
        .collect()
}

// ── saving, restoring, bringing back ──

/// A set of restored files, kept to be brought back.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Saved {
    pub id: String,
    pub repo: String,
    /// When, in epoch seconds.
    pub at: i64,
    pub files: Vec<NoiseFile>,
}

fn now() -> i64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs() as i64).unwrap_or(0)
}

/// Restore `paths` (those still noise) at `root`, saving them first under `saves`.
pub fn restore(saves: &Path, root: &Path, patterns: &[String], paths: &[String], edited: &[String]) -> Result<Saved, String> {
    let wanted: HashSet<&str> = paths.iter().map(String::as_str).collect();
    let files: Vec<NoiseFile> = scan(root, patterns, edited)?.noise.into_iter().filter(|f| wanted.contains(f.path.as_str())).collect();
    if files.is_empty() {
        return Err("none of these files is noise any more".into());
    }
    prune(saves);
    let at = now();
    let nanos = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.subsec_nanos()).unwrap_or(0);
    let id = format!("{at}-{nanos:08x}");
    let dir = saves.join(&id);
    std::fs::create_dir_all(&dir).map_err(|e| format!("couldn't make the saved copy's folder: {e}"))?;
    let patched: Vec<&str> = files.iter().filter(|f| !f.untracked && !f.lfs).map(|f| f.path.as_str()).collect();
    if !patched.is_empty() {
        let patch = dir.join(PATCH);
        let out = format!("--output={}", patch.to_string_lossy());
        git_run(root, &[&["--literal-pathspecs", "diff", "--binary", "--no-renames", &out, "--"], patched.as_slice()].concat())?;
    }
    for f in files.iter().filter(|f| f.untracked || f.lfs) {
        let from = root.join(&f.path);
        if !from.exists() {
            continue; // an LFS file deleted: bringing back deletes it again
        }
        let to = dir.join(COPIES).join(&f.path);
        if let Some(parent) = to.parent() {
            std::fs::create_dir_all(parent).map_err(|e| format!("couldn't save {}: {e}", f.path))?;
        }
        std::fs::copy(&from, &to).map_err(|e| format!("couldn't save {}: {e}", f.path))?;
    }
    let saved = Saved { id, repo: root.to_string_lossy().into_owned(), at, files };
    let meta = serde_json::to_string_pretty(&saved).map_err(|e| e.to_string())?;
    std::fs::write(dir.join(META), meta).map_err(|e| format!("couldn't save the list: {e}"))?;

    // Saved: now put them back as they were.
    let tracked: Vec<&str> = saved.files.iter().filter(|f| !f.untracked).map(|f| f.path.as_str()).collect();
    for chunk in tracked.chunks(CHUNK) {
        git_run(root, &[&["--literal-pathspecs", "checkout", "--"], chunk].concat())?;
    }
    for f in saved.files.iter().filter(|f| f.untracked) {
        let _ = std::fs::remove_file(root.join(&f.path));
    }
    Ok(saved)
}

/// The sets saved from `root`, newest first; the expired ones are deleted.
pub fn saved_for(saves: &Path, root: &Path) -> Vec<Saved> {
    prune(saves);
    let key = path_key(&root.to_string_lossy());
    let mut out: Vec<Saved> = std::fs::read_dir(saves)
        .into_iter()
        .flatten()
        .flatten()
        .filter_map(|d| std::fs::read_to_string(d.path().join(META)).ok())
        .filter_map(|s| serde_json::from_str::<Saved>(&s).ok())
        .filter(|s| path_key(&s.repo) == key)
        .collect();
    out.sort_by_key(|s| std::cmp::Reverse(s.at));
    out
}

/// Put a saved set back where it came from, then forget it. Refused when the files
/// changed since in a way the patch can't go over.
pub fn bring_back(saves: &Path, id: &str) -> Result<Saved, String> {
    if id.is_empty() || !id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-') {
        return Err("no such saved copy".into());
    }
    let dir = saves.join(id);
    let saved: Saved = std::fs::read_to_string(dir.join(META))
        .ok()
        .and_then(|s| serde_json::from_str(&s).ok())
        .ok_or("no such saved copy (it may have expired)")?;
    let root = PathBuf::from(&saved.repo);
    let patch = dir.join(PATCH);
    if patch.metadata().is_ok_and(|m| m.len() > 0) {
        git_run(&root, &["apply", "--binary", "--whitespace=nowarn", &patch.to_string_lossy()])
            .map_err(|e| format!("couldn't bring them back: they changed since ({e})"))?;
    }
    for f in saved.files.iter().filter(|f| f.untracked || f.lfs) {
        let from = dir.join(COPIES).join(&f.path);
        let to = root.join(&f.path);
        if from.exists() {
            if let Some(parent) = to.parent() {
                let _ = std::fs::create_dir_all(parent);
            }
            std::fs::copy(&from, &to).map_err(|e| format!("couldn't bring back {}: {e}", f.path))?;
        } else if f.lfs && !f.untracked {
            let _ = std::fs::remove_file(&to);
        }
    }
    let _ = std::fs::remove_dir_all(&dir);
    Ok(saved)
}

/// Delete the sets older than [`KEEP_SECS`].
fn prune(saves: &Path) {
    let cutoff = now() - KEEP_SECS;
    for d in std::fs::read_dir(saves).into_iter().flatten().flatten() {
        let at = d.file_name().to_string_lossy().split('-').next().and_then(|s| s.parse::<i64>().ok());
        if at.is_some_and(|at| at < cutoff) {
            let _ = std::fs::remove_dir_all(d.path());
        }
    }
}

/// The stashes at `root` that hold only noise.
pub fn noise_stashes(root: &Path, patterns: &[String]) -> Vec<String> {
    if patterns.is_empty() {
        return Vec::new();
    }
    let list = git_stdout(root, &["stash", "list", "--format=%gd"]).unwrap_or_default();
    list.lines()
        .map(str::trim)
        .filter(|r| !r.is_empty())
        .filter(|r| {
            let files = git_stdout(root, &["-c", "core.quotePath=false", "stash", "show", "--include-untracked", "--name-only", "-z", r]).unwrap_or_default();
            let files: Vec<&str> = files.split('\0').map(str::trim).filter(|f| !f.is_empty()).collect();
            !files.is_empty() && files.iter().all(|f| patterns.iter().any(|p| matches(p, f)))
        })
        .map(str::to_owned)
        .collect()
}

// ── commands ──

fn saves_dir(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = app.path().app_data_dir().map_err(|e| e.to_string())?;
    Ok(dir.join(if cfg!(debug_assertions) { "git-noise.dev" } else { "git-noise" }))
}

/// The project's patterns, and whether its note exists.
fn patterns_of(app: &AppHandle, project_id: &str) -> (Vec<String>, bool) {
    let Ok(root) = crate::notes::notes_root(app) else { return (Vec::new(), false) };
    match crate::notes::read(&root, project_id, NOTE) {
        Ok(note) => (patterns_in(&note.content), true),
        Err(_) => (Vec::new(), false),
    }
}

#[tauri::command]
pub fn git_noise_scan(app: AppHandle, repo_root: String, project_id: String, edited: Vec<String>) -> Result<NoiseScan, String> {
    let (patterns, has_note) = patterns_of(&app, &project_id);
    if patterns.is_empty() {
        return Ok(NoiseScan { patterns, has_note, noise: Vec::new(), held: Vec::new(), others: 0 });
    }
    let mut out = scan(Path::new(&repo_root), &patterns, &edited)?;
    out.has_note = has_note;
    Ok(out)
}

#[tauri::command]
pub fn git_noise_restore(app: AppHandle, repo_root: String, project_id: String, paths: Vec<String>, edited: Vec<String>) -> Result<Saved, String> {
    let (patterns, _) = patterns_of(&app, &project_id);
    restore(&saves_dir(&app)?, Path::new(&repo_root), &patterns, &paths, &edited)
}

#[tauri::command]
pub fn git_noise_saved(app: AppHandle, repo_root: String) -> Result<Vec<Saved>, String> {
    Ok(saved_for(&saves_dir(&app)?, Path::new(&repo_root)))
}

#[tauri::command]
pub fn git_noise_bring_back(app: AppHandle, id: String) -> Result<Saved, String> {
    bring_back(&saves_dir(&app)?, &id)
}

#[tauri::command]
pub fn git_noise_stashes(app: AppHandle, repo_root: String, project_id: String) -> Vec<String> {
    noise_stashes(Path::new(&repo_root), &patterns_of(&app, &project_id).0)
}

/// Make the project's `noise` note, with the proposed patterns for a Unity project;
/// one already there is left as it is. Returns the note's id.
#[tauri::command]
pub fn git_noise_setup(app: AppHandle, repo_root: String, project_id: String) -> Result<String, String> {
    let root = crate::notes::notes_root(&app)?;
    if crate::notes::read(&root, &project_id, NOTE).is_err() {
        let unity = Path::new(&repo_root).join("ProjectSettings").join("ProjectVersion.txt").exists();
        crate::notes::write(&root, &project_id, NOTE, &template(unity), None)?;
        crate::notes::notify(&app, &project_id);
    }
    Ok(NOTE.to_owned())
}

#[cfg(test)]
mod tests;
