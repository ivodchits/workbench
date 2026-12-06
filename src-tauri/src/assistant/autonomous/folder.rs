//! A run's folder (autonomous plan, step AM1.1): `<app data>/autonomous(.dev)/<run
//! id>/`, holding the orchestrator's `notebook.md`, the task plans, the workers'
//! decision logs and the final report. Kept as long as the run is: none of
//! housekeeping's prunes looks here (they each own their folder: `duck-plans`,
//! `duck-decisions`, the attachments).
//!
//! **Kept in Duck's database too (AM6.7):** each write and append also goes to
//! `auto_file_parts`, which rides `duck.db`'s replication to the other machines, so
//! the machine Duck's lease moves to has the run's files. The database's copy is
//! the run file; the folder follows it (a file missing or older there is written
//! again when it's read), so the paths handed out stay right.

use std::io::Write;
use std::path::{Path, PathBuf};

use rusqlite::{params, Connection};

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

/// The mark Duck's lease leaves when it moves here (AM6.7): the next start goes on
/// with the live runs instead of pausing them as after a restart. This machine's
/// alone, never replicated. `machine` is this machine's name.
fn lease_mark(root: &Path) -> PathBuf {
    root.join("lease-moved-here")
}

pub fn mark_lease_moved(root: &Path, machine: &str) -> Result<(), String> {
    std::fs::create_dir_all(root).map_err(|e| e.to_string())?;
    std::fs::write(lease_mark(root), machine).map_err(|e| e.to_string())
}

/// The mark, taken: this machine's name when the lease just moved here.
pub fn take_lease_moved(root: &Path) -> Option<String> {
    let mark = lease_mark(root);
    let name = std::fs::read_to_string(&mark).ok()?;
    let _ = std::fs::remove_file(&mark);
    Some(if name.trim().is_empty() { "this machine".into() } else { name.trim().to_string() })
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
    f.write_all(line(text).as_bytes()).map_err(|e| e.to_string())?;
    Ok(path)
}

/// What an append adds: the text as a line of its own.
fn line(text: &str) -> String {
    let mut out = text.trim_end().to_string();
    out.push('\n');
    out
}

/// The database's copy of a run file, or None when it has none (a run from before
/// AM6.7, or a file never written).
pub fn kept(conn: &Connection, run_id: &str, name: &str) -> Result<Option<String>, String> {
    let mut st = conn
        .prepare("SELECT text FROM auto_file_parts WHERE run_id = ?1 AND name = ?2 ORDER BY seq")
        .map_err(|e| e.to_string())?;
    let parts: Vec<String> = st
        .query_map(params![run_id, name], |r| r.get(0))
        .and_then(|it| it.collect())
        .map_err(|e| e.to_string())?;
    Ok(if parts.is_empty() { None } else { Some(parts.concat()) })
}

/// The names of the run files the database keeps.
fn kept_names(conn: &Connection, run_id: &str) -> Result<Vec<String>, String> {
    let mut st = conn
        .prepare("SELECT DISTINCT name FROM auto_file_parts WHERE run_id = ?1")
        .map_err(|e| e.to_string())?;
    let names = st.query_map([run_id], |r| r.get(0)).and_then(|it| it.collect()).map_err(|e| e.to_string())?;
    Ok(names)
}

/// The folder's copy of a run file made what the database keeps, when it differs.
fn follow(root: &Path, run_id: &str, name: &str, text: &str) -> Result<(), String> {
    if read_disk(root, run_id, name)?.as_deref() != Some(text) {
        write(root, run_id, name, text)?;
    }
    Ok(())
}

/// Write a run file whole, in the folder and the database; returns its path.
pub fn write_kept(conn: &Connection, root: &Path, run_id: &str, name: &str, text: &str) -> Result<PathBuf, String> {
    let path = write(root, run_id, name, text)?;
    conn.execute("DELETE FROM auto_file_parts WHERE run_id = ?1 AND name = ?2", params![run_id, name])
        .and_then(|_| conn.execute("INSERT INTO auto_file_parts (run_id, name, seq, text) VALUES (?1, ?2, 0, ?3)", params![run_id, name, text]))
        .map_err(|e| e.to_string())?;
    Ok(path)
}

/// Add a line to a run file, in the folder and the database; returns its path. A
/// file the database had from before (another machine wrote it) is the folder's
/// first.
pub fn append_kept(conn: &Connection, root: &Path, run_id: &str, name: &str, text: &str) -> Result<PathBuf, String> {
    let before = kept(conn, run_id, name)?;
    match &before {
        Some(t) => follow(root, run_id, name, t)?,
        // From before AM6.7: what the folder has goes to the database first.
        None => {
            if let Some(t) = read_disk(root, run_id, name)? {
                write_kept(conn, root, run_id, name, &t)?;
            }
        }
    }
    let path = append(root, run_id, name, text)?;
    conn.execute(
        "INSERT INTO auto_file_parts (run_id, name, seq, text)
         VALUES (?1, ?2, (SELECT COALESCE(MAX(seq), -1) + 1 FROM auto_file_parts WHERE run_id = ?1 AND name = ?2), ?3)",
        params![run_id, name, line(text)],
    )
    .map_err(|e| e.to_string())?;
    Ok(path)
}

/// A run file's text: the database's, the folder made to follow it; else the
/// folder's (a run from before AM6.7).
pub fn read_kept(conn: &Connection, root: &Path, run_id: &str, name: &str) -> Result<Option<String>, String> {
    match kept(conn, run_id, name)? {
        Some(t) => {
            // The folder is a convenience: a failure to follow is no failure to read.
            let _ = follow(root, run_id, name, &t);
            Ok(Some(t))
        }
        None => read(root, run_id, name),
    }
}

/// The run's files, the folder's and the database's.
pub fn list_kept(conn: &Connection, root: &Path, run_id: &str) -> Result<Vec<String>, String> {
    let mut out = list(root, run_id)?;
    for n in kept_names(conn, run_id)? {
        if !out.contains(&n) && file_in(root, run_id, &n).is_ok() {
            out.push(n);
        }
    }
    out.sort();
    Ok(out)
}

/// Every file the database keeps for the run, written to its folder where it's
/// missing or older (a run that came with Duck's lease from another machine).
pub fn restore(conn: &Connection, root: &Path, run_id: &str) -> Result<usize, String> {
    let mut n = 0;
    for name in kept_names(conn, run_id)? {
        if let Some(t) = kept(conn, run_id, &name)? {
            if read_disk(root, run_id, &name)?.as_deref() != Some(t.as_str()) {
                write(root, run_id, &name, &t)?;
                n += 1;
            }
        }
    }
    Ok(n)
}

/// A run file's text in the folder, or None when it isn't there.
pub fn read(root: &Path, run_id: &str, name: &str) -> Result<Option<String>, String> {
    read_disk(root, run_id, name)
}

fn read_disk(root: &Path, run_id: &str, name: &str) -> Result<Option<String>, String> {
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
    fn a_runs_files_reach_the_machine_ducks_lease_moves_to() {
        // One database (as replicated), two machines' folders.
        let db = crate::assistant::db::DuckDb::open_in_memory().unwrap();
        let conn = db.conn.lock().unwrap();
        crate::assistant::autonomous::store::create_run(&conn, "r1", "p1", "Make the level", false, &serde_json::json!({}), 1).unwrap();
        let (desktop, laptop) = (tmp(), tmp());
        create(&desktop, "r1").unwrap();
        write_kept(&conn, &desktop, "r1", "notebook.md", "# Notebook\n\nthe level loads\n").unwrap();
        append_kept(&conn, &desktop, "r1", "decisions/t1.md", "- one").unwrap();
        append_kept(&conn, &desktop, "r1", "decisions/t1.md", "- two\n\n").unwrap();
        assert_eq!(read(&desktop, "r1", "decisions/t1.md").unwrap().unwrap(), "- one\n- two\n");

        // The laptop takes over: nothing in its folder, everything in the database.
        assert_eq!(list_kept(&conn, &laptop, "r1").unwrap(), vec!["decisions/t1.md", "notebook.md"]);
        assert_eq!(read_kept(&conn, &laptop, "r1", "decisions/t1.md").unwrap().unwrap(), "- one\n- two\n");
        // Read there, it's in the laptop's folder too; an append goes on from it.
        assert_eq!(read(&laptop, "r1", "decisions/t1.md").unwrap().unwrap(), "- one\n- two\n");
        append_kept(&conn, &laptop, "r1", "decisions/t1.md", "- three").unwrap();
        assert_eq!(kept(&conn, "r1", "decisions/t1.md").unwrap().unwrap(), "- one\n- two\n- three\n");
        // The folder made there: every kept file is written into it.
        create(&laptop, "r1").unwrap();
        assert_eq!(restore(&conn, &laptop, "r1").unwrap(), 1);
        assert!(read(&laptop, "r1", "notebook.md").unwrap().unwrap().contains("the level loads"));

        // Back on the desktop, its older copies follow the database.
        write_kept(&conn, &laptop, "r1", "notebook.md", "# Notebook\n\nnewer\n").unwrap();
        assert_eq!(read_kept(&conn, &desktop, "r1", "notebook.md").unwrap().unwrap(), "# Notebook\n\nnewer\n");
        assert_eq!(read(&desktop, "r1", "decisions/t1.md").unwrap().unwrap(), "- one\n- two\n");
        append_kept(&conn, &desktop, "r1", "decisions/t1.md", "- four").unwrap();
        assert_eq!(read(&desktop, "r1", "decisions/t1.md").unwrap().unwrap(), "- one\n- two\n- three\n- four\n");

        // A file from before AM6.7, only in the folder: read from there, and kept
        // whole once it's appended to.
        write(&desktop, "r1", "plans/old.md", "# Old plan\n").unwrap();
        assert_eq!(read_kept(&conn, &desktop, "r1", "plans/old.md").unwrap().unwrap(), "# Old plan\n");
        append_kept(&conn, &desktop, "r1", "plans/old.md", "- step").unwrap();
        assert_eq!(kept(&conn, "r1", "plans/old.md").unwrap().unwrap(), "# Old plan\n- step\n");
    }

    #[test]
    fn after_the_lease_moves_here_the_live_runs_go_on_once() {
        use crate::assistant::autonomous::store;
        let db = crate::assistant::db::DuckDb::open_in_memory().unwrap();
        let conn = db.conn.lock().unwrap();
        store::create_run(&conn, "r1", "p1", "Make the level", false, &serde_json::json!({}), 1).unwrap();
        let root = tmp();
        assert_eq!(take_lease_moved(&root), None);
        mark_lease_moved(&root, "laptop").unwrap();
        assert_eq!(take_lease_moved(&root).as_deref(), Some("laptop"));
        // Taken: the next start is an ordinary one.
        assert_eq!(take_lease_moved(&root), None);
        assert_eq!(store::carry_on_here(&conn, "laptop", 2).unwrap(), 1);
        assert_eq!(store::run(&conn, "r1").unwrap().unwrap().state, "running");
        let posts = store::posts(&conn, "r1", None, 10).unwrap();
        assert!(posts.iter().any(|p| p.body.starts_with("Duck moved to laptop: the run goes on")));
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
