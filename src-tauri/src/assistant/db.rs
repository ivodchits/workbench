//! Duck's own database, `duck.db` (`duck.dev.db` for a debug build), next to
//! `workbench.db` (step A1).
//!
//! Duck's state lives in its own file with its own migrations rather than in
//! Workbench's tables (design → Separable, not separate), so Duck can be lifted out
//! later without untangling a shared schema. The rules are Workbench's: `MIGRATIONS`
//! is append-only, each entry bumps `PRAGMA user_version` by one, and a shipped entry
//! is never edited.

use std::path::Path;
use std::sync::Mutex;

use rusqlite::{Connection, OptionalExtension};

pub const FILE_NAME: &str = if cfg!(debug_assertions) {
    "duck.dev.db"
} else {
    "duck.db"
};

pub struct DuckDb {
    pub conn: Mutex<Connection>,
}

impl DuckDb {
    pub fn open(path: &Path) -> rusqlite::Result<Self> {
        let conn = Connection::open(path)?;
        conn.execute_batch("PRAGMA foreign_keys = ON; PRAGMA journal_mode = WAL;")?;
        crate::db::run_migrations(&conn, MIGRATIONS)?;
        // The replication log's triggers, from the schema as it is now (fleet F5.1).
        crate::fleet::repl::install(&conn)?;
        Ok(Self {
            conn: Mutex::new(conn),
        })
    }

    #[cfg(test)]
    pub fn open_in_memory() -> rusqlite::Result<Self> {
        let conn = Connection::open_in_memory()?;
        crate::db::run_migrations(&conn, MIGRATIONS)?;
        Ok(Self {
            conn: Mutex::new(conn),
        })
    }

    /// Become the copy of another machine's `duck.db` (fleet plan F6.1: this machine
    /// takes over as Duck's main). The live file goes aside as `backup`; the copy is
    /// put at `live`, migrated, and given a fresh replication log. Returns the new
    /// connection's handle for what the caller does next (the paths' rebase).
    pub fn become_copy(&self, live: &Path, copy: &Path, backup: &Path, then: impl FnOnce(&Connection) -> Result<(), String>) -> Result<(), String> {
        let mut conn = self.conn.lock().expect("duck db lock poisoned");
        let placeholder = Connection::open_in_memory().map_err(|e| e.to_string())?;
        drop(std::mem::replace(&mut *conn, placeholder)); // closes the live file
        let side = |p: &Path, ext: &str| std::path::PathBuf::from(format!("{}{ext}", p.display()));
        for ext in ["", "-wal", "-shm"] {
            let _ = std::fs::remove_file(side(backup, ext));
            if side(live, ext).exists() {
                std::fs::rename(side(live, ext), side(backup, ext)).map_err(|e| format!("keeping the old duck.db: {e}"))?;
            }
        }
        let reopen = |p: &Path| -> Result<Connection, String> {
            let c = Connection::open(p).map_err(|e| e.to_string())?;
            c.execute_batch("PRAGMA foreign_keys = ON; PRAGMA journal_mode = WAL;").map_err(|e| e.to_string())?;
            Ok(c)
        };
        let installed = install_copy(copy, live).and_then(|_| {
            let c = reopen(live)?;
            check_integrity(&c)?;
            crate::db::run_migrations(&c, MIGRATIONS).map_err(|e| e.to_string())?;
            // A new history: the other machines take a snapshot of this one.
            c.execute_batch("DELETE FROM repl_state; DELETE FROM repl_log;").map_err(|e| e.to_string())?;
            crate::fleet::repl::install(&c).map_err(|e| e.to_string())?;
            then(&c)?;
            Ok(c)
        });
        match installed {
            Ok(c) => {
                *conn = c;
                Ok(())
            }
            Err(e) => {
                // Put the old one back, as it was.
                for ext in ["", "-wal", "-shm"] {
                    let _ = std::fs::remove_file(side(live, ext));
                    let _ = std::fs::rename(side(backup, ext), side(live, ext));
                }
                *conn = reopen(live).map_err(|x| format!("{e}; and reopening the old one: {x}"))?;
                Err(e)
            }
        }
    }

    pub fn meta_get(&self, key: &str) -> rusqlite::Result<Option<String>> {
        let conn = self.conn.lock().expect("duck db lock poisoned");
        conn.query_row("SELECT value FROM meta WHERE key = ?1", [key], |r| r.get(0))
            .optional()
    }

    pub fn meta_set(&self, key: &str, value: &str) -> rusqlite::Result<()> {
        let conn = self.conn.lock().expect("duck db lock poisoned");
        conn.execute(
            "INSERT INTO meta (key, value) VALUES (?1, ?2)
             ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            (key, value),
        )?;
        Ok(())
    }
}

/// Put a consistent copy of the database at `copy` (WAL and all) at `to`. Not a
/// file copy: a WAL-mode file on its own can be half a checkpoint, and a file
/// copied from that is corrupt. `VACUUM INTO` reads it through SQLite, in one
/// read transaction, so a write to it meanwhile can't tear it either.
fn install_copy(copy: &Path, to: &Path) -> Result<(), String> {
    let src = Connection::open_with_flags(copy, rusqlite::OpenFlags::SQLITE_OPEN_READ_WRITE)
        .map_err(|e| format!("opening the copy: {e}"))?;
    let _ = std::fs::remove_file(to);
    src.execute("VACUUM INTO ?1", [to.to_string_lossy()]).map_err(|e| {
        use rusqlite::ErrorCode::{DatabaseCorrupt, NotADatabase};
        match e.sqlite_error_code() {
            Some(DatabaseCorrupt | NotADatabase) => format!("{} ({e})", crate::fleet::repl::DAMAGED),
            _ => format!("installing the copy: {e}"),
        }
    })?;
    Ok(())
}

/// Refuse a damaged database before it becomes Duck's.
fn check_integrity(c: &Connection) -> Result<(), String> {
    let mut stmt = c.prepare("PRAGMA integrity_check").map_err(|e| e.to_string())?;
    let rows: Vec<String> = stmt.query_map([], |r| r.get(0)).map_err(|e| e.to_string())?.collect::<Result<_, _>>().map_err(|e| e.to_string())?;
    if rows == ["ok"] {
        Ok(())
    } else {
        Err(format!("{} ({})", crate::fleet::repl::DAMAGED, rows.into_iter().take(3).collect::<Vec<_>>().join("; ")))
    }
}

/// Ordered schema migrations. Append-only: index `i` upgrades `user_version` from
/// `i` to `i + 1`.
pub(super) const MIGRATIONS: &[&str] = &[
    // v0 -> v1 (step A1): the usage ledger, one row per metered API call, written by
    // the proxy from the response's own `usage`. `ts` is epoch milliseconds; `purpose`
    // is what the caller said the call was for (`x-wb-purpose`); `cache_w` sums the
    // 5-minute and 1-hour cache writes (they're priced apart, which `cost_usd` already
    // reflects); `searches` counts server-side web searches. `meta` holds Duck's
    // backend-owned settings (the budget).
    r#"
    CREATE TABLE assistant_usage (
        id        INTEGER PRIMARY KEY,
        ts        INTEGER NOT NULL,
        model     TEXT NOT NULL,
        purpose   TEXT NOT NULL,
        "in"      INTEGER NOT NULL,
        out       INTEGER NOT NULL,
        cache_w   INTEGER NOT NULL,
        cache_r   INTEGER NOT NULL,
        searches  INTEGER NOT NULL,
        cost_usd  REAL NOT NULL
    );
    CREATE INDEX idx_assistant_usage_ts ON assistant_usage(ts);

    CREATE TABLE meta (
        key    TEXT PRIMARY KEY,
        value  TEXT NOT NULL
    );
    "#,
    // v1 -> v2 (step A2): conversation threads. `assistant_messages` is append-only
    // (thinking blocks are bound to the history they were made in, and the prompt
    // cache is a prefix match), so an UPDATE is refused outright; `seq` counts from 0
    // per thread. `content` is the message's API content blocks as JSON; `role` is
    // `user` / `assistant` / `system` (a mid-conversation system message, sent to the
    // API) or `notice` (shown in the thread, never sent). `assistant_pending` holds one
    // row per tool batch waiting on a confirmation, so a reload doesn't lose it.
    r#"
    CREATE TABLE assistant_threads (
        id       TEXT PRIMARY KEY,
        title    TEXT NOT NULL DEFAULT '',
        mode     TEXT NOT NULL DEFAULT 'chat',
        created  INTEGER NOT NULL,
        updated  INTEGER NOT NULL
    );

    CREATE TABLE assistant_messages (
        thread_id  TEXT NOT NULL REFERENCES assistant_threads(id) ON DELETE CASCADE,
        seq        INTEGER NOT NULL,
        ts         INTEGER NOT NULL,
        role       TEXT NOT NULL,
        content    TEXT NOT NULL,
        source     TEXT NOT NULL,
        PRIMARY KEY (thread_id, seq)
    ) WITHOUT ROWID;
    CREATE TRIGGER assistant_messages_append_only BEFORE UPDATE ON assistant_messages
    BEGIN
        SELECT RAISE(ABORT, 'assistant_messages is append-only');
    END;

    CREATE TABLE assistant_pending (
        id         TEXT PRIMARY KEY,
        thread_id  TEXT NOT NULL REFERENCES assistant_threads(id) ON DELETE CASCADE,
        created    INTEGER NOT NULL,
        data       TEXT NOT NULL
    );
    "#,
    // v2 -> v3 (step T1): the trust engine. `assistant_rules` holds your rules in
    // Claude Code's syntax (`assistant:write_note`, `Bash(npm test:*)`); a null
    // `project_id` is global. `assistant_decisions` is the audit log: every call the
    // engine decided, kept after its thread is deleted (no foreign key). `shadow` = it
    // was only logged, the card still showed. `assistant_trust_modes` holds a
    // project's mode when it isn't the default (`live`).
    r#"
    CREATE TABLE assistant_rules (
        id          TEXT PRIMARY KEY,
        effect      TEXT NOT NULL CHECK (effect IN ('allow', 'ask', 'deny')),
        pattern     TEXT NOT NULL,
        project_id  TEXT,
        created     INTEGER NOT NULL
    );

    CREATE TABLE assistant_decisions (
        id           INTEGER PRIMARY KEY,
        ts           INTEGER NOT NULL,
        thread_id    TEXT NOT NULL,
        tool_use_id  TEXT NOT NULL,
        project_id   TEXT,
        tool         TEXT NOT NULL,
        summary      TEXT NOT NULL,
        input        TEXT NOT NULL,
        decision     TEXT NOT NULL,
        layer        TEXT NOT NULL,
        reason       TEXT NOT NULL,
        rule_id      TEXT,
        shadow       INTEGER NOT NULL DEFAULT 0
    );
    CREATE INDEX idx_assistant_decisions_ts ON assistant_decisions(ts);

    CREATE TABLE assistant_trust_modes (
        project_id  TEXT PRIMARY KEY,
        mode        TEXT NOT NULL CHECK (mode IN ('off', 'shadow', 'live'))
    );
    "#,
    // Step D1: the tasks Duck handed to worker sessions. `data` is the engine's
    // JSON record (instance, folder, state, timestamps, the result's headline);
    // `updated_at` (epoch ms) orders the list.
    r#"
    CREATE TABLE assistant_tasks (
        id          TEXT PRIMARY KEY,
        data        TEXT NOT NULL,
        updated_at  INTEGER NOT NULL
    );
    "#,
    // Step T4: how a Claude Code permission prompt was answered, `hook` (the
    // PermissionRequest hook's response) or `keys` (keystrokes into its menu); null
    // for one left to you, and for Duck's own calls.
    r#"
    ALTER TABLE assistant_decisions ADD COLUMN answered_by TEXT;
    "#,
    // Step P1: plan autopilots, one per session. `data` is the engine's JSON record
    // (plan, state, steps done, the step log); `updated_at` (epoch ms) orders them.
    r#"
    CREATE TABLE assistant_autopilots (
        instance_id  TEXT PRIMARY KEY,
        data         TEXT NOT NULL,
        updated_at   INTEGER NOT NULL
    );
    "#,
    // Morning routine (phase 3): every Google Drive file Duck created, the only ones
    // its `drive.file` scope lets it change. `kind` is `folder` (the drafts folder,
    // `name` its name) or `draft` (an invoice copy of `source`, for `month`
    // "YYYY-MM": one per source and month). `how` is the way the copy was made
    // (`copy` or `upload`).
    r#"
    CREATE TABLE assistant_google_files (
        file_id  TEXT PRIMARY KEY,
        kind     TEXT NOT NULL CHECK (kind IN ('folder', 'draft')),
        name     TEXT NOT NULL,
        source   TEXT,
        month    TEXT,
        url      TEXT,
        how      TEXT,
        created  INTEGER NOT NULL
    );
    CREATE INDEX idx_assistant_google_files_draft ON assistant_google_files(source, month);
    "#,
    // Step M3: the turns Duck's subscription brain answered, priced as the API would
    // have priced them (`api_usd`): what they spared of the API credits. Never part
    // of the spend, which `assistant_usage` alone makes up.
    r#"
    CREATE TABLE assistant_subscription_usage (
        id       INTEGER PRIMARY KEY,
        ts       INTEGER NOT NULL,
        model    TEXT NOT NULL,
        api_usd  REAL NOT NULL
    );
    CREATE INDEX idx_assistant_subscription_usage_ts ON assistant_subscription_usage(ts);
    "#,
    // Step L1: the index over Duck's long-term memory (`memory/*.md` in the
    // workspace) and, read-only, over the project notes. The files are the truth;
    // these are rebuilt from them (`memory_index_files` says which file was read at
    // which size and time). Trigram, so a substring matches in any language.
    r#"
    CREATE TABLE memory_index_files (
        kind   TEXT NOT NULL,
        path   TEXT NOT NULL,
        mtime  INTEGER NOT NULL,
        size   INTEGER NOT NULL,
        PRIMARY KEY (kind, path)
    ) WITHOUT ROWID;
    CREATE VIRTUAL TABLE memory_fts USING fts5(
        body, path UNINDEXED, line UNINDEXED, entry UNINDEXED, tokenize = 'trigram'
    );
    CREATE VIRTUAL TABLE notes_fts USING fts5(
        body, path UNINDEXED, line UNINDEXED, label UNINDEXED, tokenize = 'trigram'
    );
    "#,
    // Step L2: every automatic recall, what it showed and how much of that the reply
    // used, for the hit rate. `hits` is JSON; rows older than 90 days are pruned.
    r#"
    CREATE TABLE recall_log (
        id           INTEGER PRIMARY KEY,
        at           INTEGER NOT NULL,
        thread_id    TEXT NOT NULL,
        query        TEXT NOT NULL,
        candidates   INTEGER NOT NULL,
        shown        INTEGER NOT NULL,
        used         INTEGER NOT NULL,
        self_recall  INTEGER NOT NULL,
        hits         TEXT NOT NULL
    );
    CREATE INDEX idx_recall_log_at ON recall_log(at);
    "#,
    // Step L3: the prompts each thread started with (`config.rs`): one snapshot per
    // distinct set of prompts, by its hash, and each thread's hash.
    r#"
    CREATE TABLE config_snapshots (
        hash  TEXT PRIMARY KEY,
        json  TEXT NOT NULL
    );
    CREATE TABLE config_pins (
        thread_id  TEXT PRIMARY KEY,
        hash       TEXT NOT NULL
    );
    "#,
    // Step L4: Duck's routines (`routines.rs`), the engine's JSON record each, and
    // the pin that keeps a thread from the clean-up of idle threads.
    r#"
    CREATE TABLE routines (
        id          TEXT PRIMARY KEY,
        data        TEXT NOT NULL,
        updated_at  INTEGER NOT NULL
    );
    ALTER TABLE assistant_threads ADD COLUMN keep INTEGER NOT NULL DEFAULT 0;
    "#,
    // Step S1: modes. Every thread so far was the assistant's, stored as "chat",
    // which is now the chat partner's mode.
    r#"
    UPDATE assistant_threads SET mode = 'assistant' WHERE mode = 'chat';
    "#,
    // Step D3: how long each of your turns took, and on which brain (`timings.rs`):
    // the engine's JSON per turn, by when it started (epoch ms).
    r#"
    CREATE TABLE turn_timings (
        id    INTEGER PRIMARY KEY,
        at    INTEGER NOT NULL,
        data  TEXT NOT NULL
    );
    CREATE INDEX idx_turn_timings_at ON turn_timings(at);
    "#,
    // Step B2: an MCP server's tool list (`mcp_host.rs`), by a hash of its command
    // line, so Duck's tools are known at start without spawning the server.
    r#"
    CREATE TABLE mcp_tool_cache (
        key    TEXT PRIMARY KEY,
        tools  TEXT NOT NULL,
        at     INTEGER NOT NULL
    );
    "#,
    // Step H3: the free quotas Duck's searches use (`youtube.rs`): one row per
    // call, in the service's own units, for the spend line's "today".
    r#"
    CREATE TABLE assistant_quota (
        id       INTEGER PRIMARY KEY,
        ts       INTEGER NOT NULL,
        service  TEXT NOT NULL,
        units    INTEGER NOT NULL
    );
    CREATE INDEX idx_assistant_quota_ts ON assistant_quota(ts);
    "#,
    // Step G3: drawings (`drawings.rs`), as JSON the engine writes.
    r#"
    CREATE TABLE assistant_drawings (
        id          TEXT PRIMARY KEY,
        data        TEXT NOT NULL,
        updated_at  INTEGER NOT NULL
    );
    "#,
    // Step G6: images from an image model (`imagegen.rs`), at their list price.
    r#"
    CREATE TABLE assistant_image_spend (
        id      INTEGER PRIMARY KEY,
        ts      INTEGER NOT NULL,
        model   TEXT NOT NULL,
        images  INTEGER NOT NULL,
        usd     REAL NOT NULL
    );
    CREATE INDEX idx_assistant_image_spend_ts ON assistant_image_spend(ts);
    "#,
    // Fleet plan F3.2: work waiting for a machine that's off (`waiting.rs`), as JSON
    // the engine writes.
    r#"
    CREATE TABLE assistant_waiting (
        id          TEXT PRIMARY KEY,
        data        TEXT NOT NULL,
        created_at  INTEGER NOT NULL
    );
    "#,
    // Read marks that follow you between machines: each thread read up to `seen`
    // (epoch ms), kept here rather than on each surface. What's there now counts
    // as read, so nothing floods in as unread on the first start.
    r#"
    ALTER TABLE assistant_threads ADD COLUMN seen INTEGER NOT NULL DEFAULT 0;
    UPDATE assistant_threads SET seen = updated;
    "#,
    // Autonomous mode, step AM1.1 (`autonomous/`): a run's ledger. `auto_runs` is one
    // row per run; at most one per project isn't `off` (the partial index).
    // `resume_to` is what a paused run continues as (`running` or `finishing`);
    // `past_threads` the orchestrator's earlier threads, a JSON array. The value
    // sets (states, kinds, sources) are checked in Rust, not here, so a later step
    // can add one without rebuilding a table. JSON columns (`settings`, `options`,
    // `media`, `origin`, `data`) are the engine's. `auto_posts` and `auto_events`
    // number their rows: the feed and the orchestrator's inbox and outbox, in order;
    // an inbox event is `handled` (epoch ms) once the orchestrator took it.
    r#"
    CREATE TABLE auto_runs (
        id              TEXT PRIMARY KEY,
        project_id      TEXT NOT NULL,
        brief           TEXT NOT NULL,
        stop_when_done  INTEGER NOT NULL,
        settings        TEXT NOT NULL,
        state           TEXT NOT NULL,
        resume_to       TEXT,
        started         INTEGER NOT NULL,
        ended           INTEGER,
        end_reason      TEXT,
        spent_usd       REAL NOT NULL DEFAULT 0,
        thread_id       TEXT,
        past_threads    TEXT NOT NULL DEFAULT '[]',
        updated         INTEGER NOT NULL
    );
    CREATE UNIQUE INDEX idx_auto_runs_live ON auto_runs(project_id) WHERE state != 'off';
    CREATE INDEX idx_auto_runs_project ON auto_runs(project_id, started);

    CREATE TABLE auto_tasks (
        id         TEXT PRIMARY KEY,
        run_id     TEXT NOT NULL REFERENCES auto_runs(id) ON DELETE CASCADE,
        title      TEXT NOT NULL,
        body       TEXT NOT NULL DEFAULT '',
        source     TEXT NOT NULL,
        plan_path  TEXT,
        state      TEXT NOT NULL,
        ord        REAL NOT NULL,
        slot       TEXT,
        session    TEXT,
        model      TEXT,
        effort     TEXT,
        created    INTEGER NOT NULL,
        started    INTEGER,
        ended      INTEGER,
        updated    INTEGER NOT NULL
    );
    CREATE INDEX idx_auto_tasks_run ON auto_tasks(run_id, ord);

    CREATE TABLE auto_decisions (
        id              TEXT PRIMARY KEY,
        run_id          TEXT NOT NULL REFERENCES auto_runs(id) ON DELETE CASCADE,
        task_id         TEXT,
        kind            TEXT NOT NULL,
        question        TEXT NOT NULL,
        context         TEXT NOT NULL DEFAULT '',
        options         TEXT NOT NULL DEFAULT '[]',
        default_option  TEXT,
        media           TEXT NOT NULL DEFAULT '[]',
        origin          TEXT NOT NULL DEFAULT 'null',
        state           TEXT NOT NULL,
        answer          TEXT,
        answered_by     TEXT,
        created         INTEGER NOT NULL,
        due             INTEGER,
        answered        INTEGER,
        updated         INTEGER NOT NULL
    );
    CREATE INDEX idx_auto_decisions_run ON auto_decisions(run_id, state);

    CREATE TABLE auto_posts (
        id        INTEGER PRIMARY KEY,
        run_id    TEXT NOT NULL REFERENCES auto_runs(id) ON DELETE CASCADE,
        task_id   TEXT,
        kind      TEXT NOT NULL,
        body      TEXT NOT NULL,
        media     TEXT NOT NULL DEFAULT '[]',
        reply_to  INTEGER,
        author    TEXT NOT NULL,
        at        INTEGER NOT NULL
    );
    CREATE INDEX idx_auto_posts_run ON auto_posts(run_id, id);

    CREATE TABLE auto_events (
        id       INTEGER PRIMARY KEY,
        run_id   TEXT NOT NULL REFERENCES auto_runs(id) ON DELETE CASCADE,
        dir      TEXT NOT NULL,
        kind     TEXT NOT NULL,
        data     TEXT NOT NULL,
        at       INTEGER NOT NULL,
        handled  INTEGER
    );
    CREATE INDEX idx_auto_events_run ON auto_events(run_id, dir, handled);
    "#,
    // v21 -> v22 (autonomous plan AM2.1): a task's branch in its slot, and the
    // exclusive resources it needs (a JSON list of names from the run's settings:
    // two running tasks never share one).
    r#"
    ALTER TABLE auto_tasks ADD COLUMN branch TEXT;
    ALTER TABLE auto_tasks ADD COLUMN needs TEXT NOT NULL DEFAULT '[]';
    "#,
    // v22 -> v23 (autonomous plan AM6.4): the machine a task runs on, by its fleet
    // id; empty for the run's home machine.
    r#"
    ALTER TABLE auto_tasks ADD COLUMN machine TEXT;
    "#,
    // v23 -> v24 (autonomous plan AM6.7): a run's folder kept in Duck's database
    // too, so it reaches the machine Duck's lease moves to with the rest of the
    // run. A file is its parts in order: a write replaces them with one, an append
    // adds one.
    r#"
    CREATE TABLE auto_file_parts (
        run_id  TEXT NOT NULL REFERENCES auto_runs(id) ON DELETE CASCADE,
        name    TEXT NOT NULL,
        seq     INTEGER NOT NULL,
        text    TEXT NOT NULL,
        PRIMARY KEY (run_id, name, seq)
    );
    "#,
    // v24 -> v25 (efficiency plan S1): what a subscription row was for, as
    // `assistant_usage.purpose` says it for the API. The rows before it were the
    // subscription brain's turns.
    r#"
    ALTER TABLE assistant_subscription_usage ADD COLUMN purpose TEXT NOT NULL DEFAULT 'thread';
    "#,
];

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_machine_becomes_the_copy_and_keeps_its_old_state() {
        let dir = std::env::temp_dir().join(format!("wb-become-{}", uuid::Uuid::new_v4().simple()));
        std::fs::create_dir_all(&dir).unwrap();
        let (live, copy, backup) = (dir.join("duck.db"), dir.join("copy.db"), dir.join("duck.db.before"));
        let db = DuckDb::open(&live).unwrap();
        db.meta_set("who", "the old me").unwrap();
        {
            let other = DuckDb::open(&copy).unwrap();
            other.meta_set("who", "the main's").unwrap();
        }
        let mut seen = None;
        db.become_copy(&live, &copy, &backup, |c| {
            seen = c.query_row("SELECT value FROM meta WHERE key = 'who'", [], |r| r.get::<_, String>(0)).ok();
            Ok(())
        })
        .unwrap();
        assert_eq!(seen.as_deref(), Some("the main's"));
        assert_eq!(db.meta_get("who").unwrap().as_deref(), Some("the main's"));
        // A fresh log: a new epoch, nothing in it from before.
        let n: i64 = db.conn.lock().unwrap().query_row("SELECT COUNT(*) FROM repl_log", [], |r| r.get(0)).unwrap();
        assert_eq!(n, 0);
        // The old state is kept beside it.
        let old = Connection::open(&backup).unwrap();
        let who: String = old.query_row("SELECT value FROM meta WHERE key = 'who'", [], |r| r.get(0)).unwrap();
        assert_eq!(who, "the old me");

        // A copy that can't be installed puts the live one back.
        std::fs::write(dir.join("broken.db"), b"not a database").unwrap();
        let err = db.become_copy(&live, &dir.join("broken.db"), &dir.join("again"), |_| Ok(()));
        assert!(err.is_err());
        assert_eq!(db.meta_get("who").unwrap().as_deref(), Some("the main's"));
    }

    #[test]
    fn the_copy_is_installed_with_its_wal_and_a_damaged_one_is_refused() {
        let dir = std::env::temp_dir().join(format!("wb-become-wal-{}", uuid::Uuid::new_v4().simple()));
        std::fs::create_dir_all(&dir).unwrap();
        let (live, copy) = (dir.join("duck.db"), dir.join("copy.db"));
        let db = DuckDb::open(&live).unwrap();
        db.meta_set("who", "the old me").unwrap();
        // The copy's latest write is only in its WAL (no checkpoint, still open):
        // a file copy of `copy.db` alone wouldn't have it.
        let other = DuckDb::open(&copy).unwrap();
        other.conn.lock().unwrap().execute_batch("PRAGMA wal_autocheckpoint = 0;").unwrap();
        other.meta_set("who", "the main's").unwrap();
        db.become_copy(&live, &copy, &dir.join("before-1"), |_| Ok(())).unwrap();
        assert_eq!(db.meta_get("who").unwrap().as_deref(), Some("the main's"));
        drop(other);

        // A copy with a damaged page is refused, and the live one stays.
        let bad = dir.join("bad.db");
        {
            let c = Connection::open(&bad).unwrap();
            c.execute_batch("CREATE TABLE t (x TEXT); CREATE INDEX t_x ON t (x);").unwrap();
            for i in 0..500 {
                c.execute("INSERT INTO t VALUES (?1)", [format!("row {i} {}", "x".repeat(50))]).unwrap();
            }
        }
        let mut bytes = std::fs::read(&bad).unwrap();
        let page = 4096;
        let last = bytes.len() / page - 1;
        for b in &mut bytes[last * page + 100..last * page + 600] {
            *b = 0x5a;
        }
        std::fs::write(&bad, bytes).unwrap();
        assert!(db.become_copy(&live, &bad, &dir.join("before-2"), |_| Ok(())).is_err());
        assert_eq!(db.meta_get("who").unwrap().as_deref(), Some("the main's"));
        db.meta_set("who", "still writable").unwrap();
    }

    #[test]
    fn s1_threads_from_before_modes_are_the_assistants() {
        let conn = Connection::open_in_memory().unwrap();
        // Up to S1's migration (index 12), not counted from the end: more come.
        crate::db::run_migrations(&conn, &MIGRATIONS[..12]).unwrap();
        conn.execute("INSERT INTO assistant_threads (id, mode, created, updated) VALUES ('old', 'chat', 1, 1)", []).unwrap();
        crate::db::run_migrations(&conn, MIGRATIONS).unwrap();
        let mode: String = conn.query_row("SELECT mode FROM assistant_threads WHERE id = 'old'", [], |r| r.get(0)).unwrap();
        assert_eq!(mode, "assistant");
    }
}
