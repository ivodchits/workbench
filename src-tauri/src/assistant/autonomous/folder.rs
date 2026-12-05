//! A run's folder (autonomous plan, step AM1.1): `<app data>/autonomous(.dev)/<run
//! id>/`, holding the orchestrator's `notebook.md`, the task plans, the workers'
//! decision logs and the final report. Kept as long as the run is: none of
//! housekeeping's prunes looks here (they each own their folder: `duck-plans`,
//! `duck-decisions`, the attachments).

use std::io::Write;
use std::path::{Path, PathBuf};

use super::store::check_id;

/// A file in a run's folder is text, and not a huge one.
const MAX_BYTES: usize = 2 * 1024 * 1024;

pub fn root(app_data: &Path) -> PathBuf {
    app_data.join(if cfg!(debug_assertions) { "autonomous.dev" } else { "autonomous" })
}

pub fn run_dir(root: &Path, run_id: &str) -> Result<PathBuf, String> {
    check_id(run_id)?;
    Ok(root.join(run_id))
}

/// Make the run's folder, with an empty notebook. Returns the folder.
pub fn create(root: &Path, run_id: &str) -> Result<PathBuf, String> {
    let dir = run_dir(root, run_id)?;
    for sub in ["plans", "decisions"] {
        std::fs::create_dir_all(dir.join(sub)).map_err(|e| e.to_string())?;
    }
    let notebook = dir.join("notebook.md");
    if !notebook.exists() {
        std::fs::write(&notebook, "# Notebook\n\n").map_err(|e| e.to_string())?;
    }
    Ok(dir)
}

/// `name` is a path in the run's folder: at most two parts (`plans/<task>.md`), each
/// of letters, digits, `-`, `_` and `.`, ending `.md`, `.json` or `.txt`. Nothing
/// can name a path outside the folder.
fn file_in(root: &Path, run_id: &str, name: &str) -> Result<PathBuf, String> {
    let dir = run_dir(root, run_id)?;
    let parts: Vec<&str> = name.split('/').collect();
    let ok_part = |p: &&str| {
        !p.is_empty()
            && p.len() <= 100
            && !p.starts_with('.')
            && p.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_' || b == b'.')
    };
    let ext_ok = [".md", ".json", ".txt"].iter().any(|e| name.ends_with(e));
    if parts.len() > 2 || !parts.iter().all(ok_part) || !ext_ok {
        return Err(format!("not a run file: {name}"));
    }
    Ok(parts.iter().fold(dir, |d, p| d.join(p)))
}

/// Write a run file whole; returns its path.
pub fn write(root: &Path, run_id: &str, name: &str, text: &str) -> Result<PathBuf, String> {
    if text.len() > MAX_BYTES {
        return Err("a run file is at most 2 MB".into());
    }
    let path = file_in(root, run_id, name)?;
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    std::fs::write(&path, text).map_err(|e| e.to_string())?;
    Ok(path)
}

/// Add `text` to a run file (a decisions log), as a line of its own.
pub fn append(root: &Path, run_id: &str, name: &str, text: &str) -> Result<PathBuf, String> {
    let path = file_in(root, run_id, name)?;
    let size = std::fs::metadata(&path).map(|m| m.len() as usize).unwrap_or(0);
    if size + text.len() > MAX_BYTES {
        return Err("a run file is at most 2 MB".into());
    }
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let mut f = std::fs::OpenOptions::new().create(true).append(true).open(&path).map_err(|e| e.to_string())?;
    let mut out = text.trim_end().to_string();
    out.push('\n');
    f.write_all(out.as_bytes()).map_err(|e| e.to_string())?;
    Ok(path)
}

/// A run file's text, or None when it isn't there.
pub fn read(root: &Path, run_id: &str, name: &str) -> Result<Option<String>, String> {
    let path = file_in(root, run_id, name)?;
    match std::fs::read_to_string(&path) {
        Ok(s) => Ok(Some(s)),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(e.to_string()),
    }
}

/// The run's files (AM6.1's history): every name `file_in` accepts, in the folder
/// and its subfolders, sorted. A missing folder has none.
pub fn list(root: &Path, run_id: &str) -> Result<Vec<String>, String> {
    let dir = run_dir(root, run_id)?;
    let mut out = Vec::new();
    let names = |d: &Path| -> Vec<(String, bool)> {
        std::fs::read_dir(d)
            .map(|it| {
                it.flatten()
                    .filter_map(|e| Some((e.file_name().into_string().ok()?, e.file_type().ok()?.is_dir())))
                    .collect()
            })
            .unwrap_or_default()
    };
    for (name, is_dir) in names(&dir) {
        if is_dir {
            for (sub, sub_dir) in names(&dir.join(&name)) {
                let full = format!("{name}/{sub}");
                if !sub_dir && file_in(root, run_id, &full).is_ok() {
                    out.push(full);
                }
            }
        } else if file_in(root, run_id, &name).is_ok() {
            out.push(name);
        }
    }
    out.sort();
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tmp() -> PathBuf {
        let d = std::env::temp_dir().join(format!("wb-auto-folder-{}", uuid::Uuid::new_v4().simple()));
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    #[test]
    fn a_run_folder_holds_its_files() {
        let root = tmp();
        let dir = create(&root, "abc123").unwrap();
        assert_eq!(std::fs::read_to_string(dir.join("notebook.md")).unwrap(), "# Notebook\n\n");
        // Made again (a restart): the notebook is kept.
        write(&root, "abc123", "notebook.md", "# Notebook\n\nkeep tests green\n").unwrap();
        create(&root, "abc123").unwrap();
        assert!(read(&root, "abc123", "notebook.md").unwrap().unwrap().contains("keep tests green"));

        write(&root, "abc123", "plans/t1.md", "# Plan").unwrap();
        append(&root, "abc123", "decisions/t1.md", "- one").unwrap();
        append(&root, "abc123", "decisions/t1.md", "- two\n\n").unwrap();
        assert_eq!(read(&root, "abc123", "decisions/t1.md").unwrap().unwrap(), "- one\n- two\n");
        assert_eq!(read(&root, "abc123", "report.md").unwrap(), None);

        // The history lists what a run file can be, and nothing else.
        std::fs::write(dir.join("stray.exe"), "x").unwrap();
        std::fs::create_dir_all(dir.join("plans").join("deeper")).unwrap();
        std::fs::write(dir.join("plans").join("deeper").join("x.md"), "x").unwrap();
        assert_eq!(list(&root, "abc123").unwrap(), vec!["decisions/t1.md", "notebook.md", "plans/t1.md"]);
        assert!(list(&root, "nope").unwrap().is_empty());
    }

    #[test]
    fn nothing_outside_the_folder_can_be_named() {
        let root = tmp();
        for bad in ["../x.md", "a/../../x.md", "/etc/passwd", "a/b/c.md", ".hidden.md", "x.exe", "", "a\\..\\x.md", "C:x.md"] {
            assert!(write(&root, "r1", bad, "x").is_err(), "{bad} was allowed");
        }
        assert!(write(&root, "../r1", "x.md", "x").is_err());
        assert!(read(&root, "r1/..", "x.md").is_err());
    }

    #[test]
    fn the_weekly_prunes_leave_run_files_alone() {
        // The prunes each walk their own folder; a run's folder is none of them.
        let data = tmp();
        let run = create(&root(&data), "r1").unwrap();
        write(&root(&data), "r1", "decisions/t1.md", "- kept").unwrap();
        let old = std::time::SystemTime::now() - std::time::Duration::from_secs(30 * 86_400);
        for f in ["notebook.md", "decisions/t1.md"] {
            std::fs::File::options().write(true).open(run.join(f)).unwrap().set_modified(old).unwrap();
        }
        // Each prune as housekeeping runs it, over its own root under the same data
        // folder, with nothing young enough to keep.
        crate::assistant::decisions_log::prune(&crate::assistant::decisions_log::root(&data), 0);
        crate::assistant::autopilot_plans::prune(&crate::assistant::autopilot_plans::root(&data), 0, &[]);
        crate::assistant::attachments::prune(&crate::assistant::attachments::root(&data), 0, |_| false);
        assert!(run.join("decisions").join("t1.md").exists());
        assert!(run.join("notebook.md").exists());
    }
}
