//! The run ledger in `duck.db` (autonomous plan, step AM1.1): runs, their tasks,
//! decisions, posts and events. Plain functions over a connection, so the tests
//! drive them without an app.
//!
//! The run's state machine lives here, not in the webview: two surfaces (the
//! desktop and a phone) can press Stop or answer a decision at once, and the
//! database is the one place that sees both.

use rusqlite::{params, Connection, OptionalExtension, Row};
use serde::{Deserialize, Serialize};
use serde_json::Value;

pub const TASK_STATES: &[&str] = &["queued", "running", "blocked", "landing", "landed", "dropped", "failed"];
pub const TASK_SOURCES: &[&str] = &["brief", "plan", "user", "proposal", "improvement"];
pub const DECISION_KINDS: &[&str] = &["worker_question", "ask", "next_task", "overrule_followup", "permission", "landing", "machine"];
pub const DECISION_STATES: &[&str] = &["open", "answered", "defaulted", "withdrawn"];
pub const AUTHORS: &[&str] = &["you", "orchestrator", "system"];
pub const EVENT_DIRS: &[&str] = &["in", "out"];

/// A brief, a post or a question is text a person reads: generous, not unbounded.
const MAX_TEXT: usize = 64 * 1024;
/// Settings, options, media lists, an event's data.
const MAX_JSON: usize = 256 * 1024;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Run {
    pub id: String,
    pub project_id: String,
    pub brief: String,
    pub stop_when_done: bool,
    pub settings: Value,
    pub state: String,
    /// What a paused run continues as.
    pub resume_to: Option<String>,
    pub started: i64,
    pub ended: Option<i64>,
    pub end_reason: Option<String>,
    pub spent_usd: f64,
    pub thread_id: Option<String>,
    pub past_threads: Vec<String>,
    pub updated: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Task {
    pub id: String,
    pub run_id: String,
    pub title: String,
    #[serde(default)]
    pub body: String,
    pub source: String,
    #[serde(default)]
    pub plan_path: Option<String>,
    pub state: String,
    pub ord: f64,
    #[serde(default)]
    pub slot: Option<String>,
    #[serde(default)]
    pub session: Option<String>,
    #[serde(default)]
    pub model: Option<String>,
    #[serde(default)]
    pub effort: Option<String>,
    /// The branch its worker works on in the slot (`agent/<run>-<task>`).
    #[serde(default)]
    pub branch: Option<String>,
    /// The exclusive resources it needs (names from the run's settings).
    #[serde(default)]
    pub needs: Vec<String>,
    /// The machine it runs on, by fleet id; None for the run's home (AM6.4).
    #[serde(default)]
    pub machine: Option<String>,
    #[serde(default)]
    pub created: i64,
    #[serde(default)]
    pub started: Option<i64>,
    #[serde(default)]
    pub ended: Option<i64>,
    #[serde(default)]
    pub updated: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Decision {
    pub id: String,
    pub run_id: String,
    #[serde(default)]
    pub task_id: Option<String>,
    pub kind: String,
    pub question: String,
    #[serde(default)]
    pub context: String,
    /// The engine's options, a JSON array.
    #[serde(default = "empty_array")]
    pub options: Value,
    #[serde(default)]
    pub default_option: Option<String>,
    #[serde(default = "empty_array")]
    pub media: Value,
    /// Where the answer goes back to (a worker's prompt, the orchestrator), the
    /// engine's JSON.
    #[serde(default)]
    pub origin: Value,
    #[serde(default = "open")]
    pub state: String,
    #[serde(default)]
    pub answer: Option<String>,
    #[serde(default)]
    pub answered_by: Option<String>,
    #[serde(default)]
    pub created: i64,
    /// When its default applies by itself (epoch ms); none: it waits for you.
    #[serde(default)]
    pub due: Option<i64>,
    #[serde(default)]
    pub answered: Option<i64>,
    #[serde(default)]
    pub updated: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Post {
    #[serde(default)]
    pub id: i64,
    pub run_id: String,
    #[serde(default)]
    pub task_id: Option<String>,
    pub kind: String,
    pub body: String,
    #[serde(default = "empty_array")]
    pub media: Value,
    #[serde(default)]
    pub reply_to: Option<i64>,
    pub author: String,
    #[serde(default)]
    pub at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Event {
    pub id: i64,
    pub run_id: String,
    pub dir: String,
    pub kind: String,
    pub data: Value,
    pub at: i64,
    pub handled: Option<i64>,
}

fn empty_array() -> Value {
    Value::Array(vec![])
}

fn open() -> String {
    "open".into()
}

fn json(text: String) -> Value {
    serde_json::from_str(&text).unwrap_or(Value::Null)
}

fn err(e: rusqlite::Error) -> String {
    e.to_string()
}

fn one_of(what: &str, v: &str, set: &[&str]) -> Result<(), String> {
    if set.contains(&v) {
        Ok(())
    } else {
        Err(format!("not a {what}: {v}"))
    }
}

fn text_ok(what: &str, v: &str) -> Result<(), String> {
    if v.len() > MAX_TEXT {
        return Err(format!("the {what} is too long (at most 64 KB)"));
    }
    Ok(())
}

fn json_text(what: &str, v: &Value) -> Result<String, String> {
    let s = v.to_string();
    if s.len() > MAX_JSON {
        return Err(format!("the {what} is too large (at most 256 KB)"));
    }
    Ok(s)
}

/// A run, task or decision id: it names a folder or a file too.
pub fn check_id(id: &str) -> Result<(), String> {
    if id.is_empty() || id.len() > 64 || !id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_') {
        return Err(format!("not an id: {id}"));
    }
    Ok(())
}

pub fn new_id() -> String {
    uuid::Uuid::new_v4().simple().to_string()[..12].to_string()
}

// ── runs ──

const RUN_COLS: &str = "id, project_id, brief, stop_when_done, settings, state, resume_to, started, ended, end_reason, spent_usd, thread_id, past_threads, updated";

fn run_row(r: &Row) -> rusqlite::Result<Run> {
    Ok(Run {
        id: r.get(0)?,
        project_id: r.get(1)?,
        brief: r.get(2)?,
        stop_when_done: r.get::<_, i64>(3)? != 0,
        settings: json(r.get(4)?),
        state: r.get(5)?,
        resume_to: r.get(6)?,
        started: r.get(7)?,
        ended: r.get(8)?,
        end_reason: r.get(9)?,
        spent_usd: r.get(10)?,
        thread_id: r.get(11)?,
        past_threads: serde_json::from_str(&r.get::<_, String>(12)?).unwrap_or_default(),
        updated: r.get(13)?,
    })
}

pub fn run(conn: &Connection, id: &str) -> Result<Option<Run>, String> {
    conn.query_row(&format!("SELECT {RUN_COLS} FROM auto_runs WHERE id = ?1"), [id], run_row)
        .optional()
        .map_err(err)
}

fn must_run(conn: &Connection, id: &str) -> Result<Run, String> {
    run(conn, id)?.ok_or_else(|| format!("there is no run {id}"))
}

/// The project's run that isn't off, if there is one.
pub fn live_run(conn: &Connection, project_id: &str) -> Result<Option<Run>, String> {
    conn.query_row(
        &format!("SELECT {RUN_COLS} FROM auto_runs WHERE project_id = ?1 AND state != 'off'"),
        [project_id],
        run_row,
    )
    .optional()
    .map_err(err)
}

/// Runs, newest first: one project's, or every project's.
pub fn runs(conn: &Connection, project_id: Option<&str>) -> Result<Vec<Run>, String> {
    let mut stmt = conn
        .prepare(&format!(
            "SELECT {RUN_COLS} FROM auto_runs WHERE ?1 IS NULL OR project_id = ?1 ORDER BY started DESC, id"
        ))
        .map_err(err)?;
    let rows = stmt.query_map([project_id], run_row).map_err(err)?;
    rows.collect::<rusqlite::Result<_>>().map_err(err)
}

/// Start a run on a project. Refused while the project has one that isn't off.
pub fn create_run(
    conn: &Connection,
    id: &str,
    project_id: &str,
    brief: &str,
    stop_when_done: bool,
    settings: &Value,
    now: i64,
) -> Result<Run, String> {
    check_id(id)?;
    if project_id.is_empty() {
        return Err("a run needs a project".into());
    }
    if brief.trim().is_empty() {
        return Err("a run needs a brief: what should it do?".into());
    }
    text_ok("brief", brief)?;
    let settings = json_text("settings", settings)?;
    if let Some(r) = live_run(conn, project_id)? {
        return Err(format!("this project already has a run ({}, {})", r.id, r.state));
    }
    conn.execute(
        "INSERT INTO auto_runs (id, project_id, brief, stop_when_done, settings, state, started, updated)
         VALUES (?1, ?2, ?3, ?4, ?5, 'running', ?6, ?6)",
        params![id, project_id, brief, stop_when_done as i64, settings, now],
    )
    .map_err(err)?;
    must_run(conn, id)
}

/// What you (or the run itself) can do to a run.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Action {
    /// Stop: interrupt the workers, freeze the timers, start nothing.
    Stop,
    /// Continue after Stop, as what it was (running or finishing).
    Continue,
    /// Turn Off, letting the running steps finish (or the run's own finish).
    Finish,
    /// Turn Off now (or the finish done): the run ends.
    Off,
}

/// The next `(state, resume_to)`, or why not. Pressing what's already true is
/// allowed and changes nothing: two surfaces may press the same button.
pub fn next_state(state: &str, resume_to: Option<&str>, action: Action) -> Result<(String, Option<String>), String> {
    let s = |x: &str, r: Option<&str>| Ok((x.to_string(), r.map(str::to_string)));
    match (state, action) {
        ("off", _) => Err("the run is off".into()),
        (_, Action::Off) => s("off", None),
        ("running" | "finishing", Action::Stop) => s("paused", Some(state)),
        ("paused", Action::Stop) => s("paused", resume_to),
        ("paused", Action::Continue) => s(resume_to.unwrap_or("running"), None),
        ("running" | "finishing", Action::Continue) => s(state, None),
        ("running" | "paused" | "finishing", Action::Finish) => s("finishing", None),
        _ => Err(format!("a run can't be {state}")),
    }
}

/// Move a run through its state machine. `reason` is kept when it ends (`you`,
/// `done`, …).
pub fn transition(conn: &Connection, id: &str, action: Action, reason: Option<&str>, now: i64) -> Result<Run, String> {
    let r = must_run(conn, id)?;
    let (state, resume_to) = next_state(&r.state, r.resume_to.as_deref(), action)?;
    if state == r.state && resume_to == r.resume_to {
        return Ok(r);
    }
    let ending = state == "off";
    conn.execute(
        "UPDATE auto_runs SET state = ?2, resume_to = ?3, updated = ?4,
             ended = CASE WHEN ?5 THEN ?4 ELSE ended END,
             end_reason = CASE WHEN ?5 THEN ?6 ELSE end_reason END
         WHERE id = ?1",
        params![id, state, resume_to, now, ending, reason.unwrap_or("you")],
    )
    .map_err(err)?;
    must_run(conn, id)
}

/// At start: a run that was live when the app quit comes back paused, to continue
/// as what it was. Returns the runs it paused.
pub fn pause_live(conn: &Connection, now: i64) -> Result<Vec<Run>, String> {
    live_ids(conn)?.iter().map(|id| transition(conn, id, Action::Stop, None, now)).collect()
}

/// The runs that are running or finishing.
fn live_ids(conn: &Connection) -> Result<Vec<String>, String> {
    let mut stmt = conn
        .prepare("SELECT id FROM auto_runs WHERE state IN ('running', 'finishing')")
        .map_err(err)?;
    let rows = stmt.query_map([], |r| r.get(0)).map_err(err)?;
    rows.collect::<rusqlite::Result<_>>().map_err(err)
}

/// Duck's lease moved here (AM6.7): the live runs go on, each told where it
/// thinks from now. Returns how many.
pub fn carry_on_here(conn: &Connection, machine: &str, now: i64) -> Result<usize, String> {
    let ids = live_ids(conn)?;
    for id in &ids {
        let body = format!("Duck moved to {machine}: the run goes on from there. Its tasks stay where they are, and its home is unchanged.");
        let post = Post { id: 0, run_id: id.clone(), task_id: None, kind: "state".into(), body, media: Value::Array(vec![]), reply_to: None, author: "system".into(), at: now };
        add_post(conn, &post, now)?;
    }
    Ok(ids.len())
}

pub fn set_settings(conn: &Connection, id: &str, settings: &Value, now: i64) -> Result<Run, String> {
    let s = json_text("settings", settings)?;
    let n = conn
        .execute("UPDATE auto_runs SET settings = ?2, updated = ?3 WHERE id = ?1", params![id, s, now])
        .map_err(err)?;
    if n == 0 {
        return Err(format!("there is no run {id}"));
    }
    must_run(conn, id)
}

/// The orchestrator's new thread; the one it replaces joins `past_threads`.
pub fn set_thread(conn: &Connection, id: &str, thread_id: &str, now: i64) -> Result<Run, String> {
    let r = must_run(conn, id)?;
    if r.thread_id.as_deref() == Some(thread_id) {
        return Ok(r);
    }
    let mut past = r.past_threads;
    if let Some(old) = r.thread_id {
        past.push(old);
    }
    conn.execute(
        "UPDATE auto_runs SET thread_id = ?2, past_threads = ?3, updated = ?4 WHERE id = ?1",
        params![id, thread_id, serde_json::to_string(&past).expect("strings"), now],
    )
    .map_err(err)?;
    must_run(conn, id)
}

pub fn add_spend(conn: &Connection, id: &str, usd: f64, now: i64) -> Result<Run, String> {
    if !usd.is_finite() || usd < 0.0 {
        return Err("spend is a positive amount".into());
    }
    conn.execute(
        "UPDATE auto_runs SET spent_usd = spent_usd + ?2, updated = ?3 WHERE id = ?1",
        params![id, usd, now],
    )
    .map_err(err)?;
    must_run(conn, id)
}

// ── tasks ──

const TASK_COLS: &str =
    "id, run_id, title, body, source, plan_path, state, ord, slot, session, model, effort, created, started, ended, updated, branch, needs, machine";

fn task_row(r: &Row) -> rusqlite::Result<Task> {
    Ok(Task {
        id: r.get(0)?,
        run_id: r.get(1)?,
        title: r.get(2)?,
        body: r.get(3)?,
        source: r.get(4)?,
        plan_path: r.get(5)?,
        state: r.get(6)?,
        ord: r.get(7)?,
        slot: r.get(8)?,
        session: r.get(9)?,
        model: r.get(10)?,
        effort: r.get(11)?,
        created: r.get(12)?,
        started: r.get(13)?,
        ended: r.get(14)?,
        updated: r.get(15)?,
        branch: r.get(16)?,
        needs: serde_json::from_str(&r.get::<_, String>(17)?).unwrap_or_default(),
        machine: r.get(18)?,
    })
}

/// Write a task as given (new or changed); `created` is kept from the first write.
pub fn put_task(conn: &Connection, t: &Task, now: i64) -> Result<Task, String> {
    check_id(&t.id)?;
    must_run(conn, &t.run_id)?;
    one_of("task state", &t.state, TASK_STATES)?;
    one_of("task source", &t.source, TASK_SOURCES)?;
    if t.title.trim().is_empty() {
        return Err("a task needs a title".into());
    }
    text_ok("task", &t.body)?;
    if t.needs.len() > 20 || t.needs.iter().any(|n| n.trim().is_empty() || n.len() > 100) {
        return Err("a task's needs are up to 20 resource names".into());
    }
    let needs = serde_json::to_string(&t.needs).map_err(|e| e.to_string())?;
    let machine = t.machine.as_deref().map(str::trim).filter(|m| !m.is_empty());
    if machine.is_some_and(|m| m.len() > 100 || m.chars().any(char::is_control)) {
        return Err("a task's machine is a fleet id".into());
    }
    let created = if t.created > 0 { t.created } else { now };
    conn.execute(
        &format!(
            "INSERT INTO auto_tasks ({TASK_COLS}) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18, ?19)
             ON CONFLICT(id) DO UPDATE SET title = excluded.title, body = excluded.body, source = excluded.source,
                 plan_path = excluded.plan_path, state = excluded.state, ord = excluded.ord, slot = excluded.slot,
                 session = excluded.session, model = excluded.model, effort = excluded.effort,
                 started = excluded.started, ended = excluded.ended, updated = excluded.updated,
                 branch = excluded.branch, needs = excluded.needs, machine = excluded.machine
             WHERE auto_tasks.run_id = excluded.run_id"
        ),
        params![
            t.id, t.run_id, t.title, t.body, t.source, t.plan_path, t.state, t.ord, t.slot, t.session, t.model,
            t.effort, created, t.started, t.ended, now, t.branch, needs, machine
        ],
    )
    .map_err(err)?;
    conn.query_row(&format!("SELECT {TASK_COLS} FROM auto_tasks WHERE id = ?1 AND run_id = ?2"), [&t.id, &t.run_id], task_row)
        .optional()
        .map_err(err)?
        .ok_or_else(|| format!("task {} belongs to another run", t.id))
}

/// A run's board, in its order.
pub fn tasks(conn: &Connection, run_id: &str) -> Result<Vec<Task>, String> {
    let mut stmt = conn
        .prepare(&format!("SELECT {TASK_COLS} FROM auto_tasks WHERE run_id = ?1 ORDER BY ord, created, id"))
        .map_err(err)?;
    let rows = stmt.query_map([run_id], task_row).map_err(err)?;
    rows.collect::<rusqlite::Result<_>>().map_err(err)
}

// ── decisions ──

const DECISION_COLS: &str = "id, run_id, task_id, kind, question, context, options, default_option, media, origin, state, answer, answered_by, created, due, answered, updated";

fn decision_row(r: &Row) -> rusqlite::Result<Decision> {
    Ok(Decision {
        id: r.get(0)?,
        run_id: r.get(1)?,
        task_id: r.get(2)?,
        kind: r.get(3)?,
        question: r.get(4)?,
        context: r.get(5)?,
        options: json(r.get(6)?),
        default_option: r.get(7)?,
        media: json(r.get(8)?),
        origin: json(r.get(9)?),
        state: r.get(10)?,
        answer: r.get(11)?,
        answered_by: r.get(12)?,
        created: r.get(13)?,
        due: r.get(14)?,
        answered: r.get(15)?,
        updated: r.get(16)?,
    })
}

pub fn decision(conn: &Connection, id: &str) -> Result<Option<Decision>, String> {
    conn.query_row(&format!("SELECT {DECISION_COLS} FROM auto_decisions WHERE id = ?1"), [id], decision_row)
        .optional()
        .map_err(err)
}

/// Put a new decision to you; it starts open.
pub fn add_decision(conn: &Connection, d: &Decision, now: i64) -> Result<Decision, String> {
    check_id(&d.id)?;
    must_run(conn, &d.run_id)?;
    one_of("decision kind", &d.kind, DECISION_KINDS)?;
    if d.question.trim().is_empty() {
        return Err("a decision needs a question".into());
    }
    text_ok("question", &d.question)?;
    text_ok("context", &d.context)?;
    if !d.options.is_array() || !d.media.is_array() {
        return Err("a decision's options and media are lists".into());
    }
    conn.execute(
        &format!(
            "INSERT INTO auto_decisions ({DECISION_COLS}) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, 'open', NULL, NULL, ?11, ?12, NULL, ?11)"
        ),
        params![
            d.id,
            d.run_id,
            d.task_id,
            d.kind,
            d.question,
            d.context,
            json_text("options", &d.options)?,
            d.default_option,
            json_text("media", &d.media)?,
            json_text("origin", &d.origin)?,
            now,
            d.due
        ],
    )
    .map_err(err)?;
    decision(conn, &d.id)?.ok_or_else(|| "the new decision vanished".into())
}

/// Close an open decision: `answered` (by you or the orchestrator), `defaulted`
/// (its timer ran out) or `withdrawn`. Only the first close counts: an answer
/// from a second surface after it is refused.
pub fn close_decision(
    conn: &Connection,
    id: &str,
    state: &str,
    answer: Option<&str>,
    by: Option<&str>,
    now: i64,
) -> Result<Decision, String> {
    one_of("decision state", state, DECISION_STATES)?;
    if state == "open" {
        return Err("a decision is closed as answered, defaulted or withdrawn".into());
    }
    if let Some(a) = answer {
        text_ok("answer", a)?;
    }
    let n = conn
        .execute(
            "UPDATE auto_decisions SET state = ?2, answer = ?3, answered_by = ?4, answered = ?5, updated = ?5
             WHERE id = ?1 AND state = 'open'",
            params![id, state, answer, by, now],
        )
        .map_err(err)?;
    let d = decision(conn, id)?.ok_or_else(|| format!("there is no decision {id}"))?;
    if n == 0 {
        return Err(format!("that decision was already {}", d.state));
    }
    Ok(d)
}

/// Attach media to a decision (a worker shared a picture after it asked).
pub fn set_decision_media(conn: &Connection, id: &str, media: &Value, now: i64) -> Result<Decision, String> {
    if !media.is_array() {
        return Err("media is a list".into());
    }
    conn.execute(
        "UPDATE auto_decisions SET media = ?2, updated = ?3 WHERE id = ?1",
        params![id, json_text("media", media)?, now],
    )
    .map_err(err)?;
    decision(conn, id)?.ok_or_else(|| format!("there is no decision {id}"))
}

/// Move an open decision's due time (its timer froze while the run was stopped);
/// None: it waits for you. Refused once it's closed.
pub fn set_decision_due(conn: &Connection, id: &str, due: Option<i64>, now: i64) -> Result<Decision, String> {
    let n = conn
        .execute(
            "UPDATE auto_decisions SET due = ?2, updated = ?3 WHERE id = ?1 AND state = 'open'",
            params![id, due, now],
        )
        .map_err(err)?;
    let d = decision(conn, id)?.ok_or_else(|| format!("there is no decision {id}"))?;
    if n == 0 {
        return Err(format!("that decision was already {}", d.state));
    }
    Ok(d)
}

/// A run's decisions, oldest first; only the open ones when `open_only`.
pub fn decisions(conn: &Connection, run_id: &str, open_only: bool) -> Result<Vec<Decision>, String> {
    let mut stmt = conn
        .prepare(&format!(
            "SELECT {DECISION_COLS} FROM auto_decisions WHERE run_id = ?1 AND (NOT ?2 OR state = 'open') ORDER BY created, id"
        ))
        .map_err(err)?;
    let rows = stmt.query_map(params![run_id, open_only], decision_row).map_err(err)?;
    rows.collect::<rusqlite::Result<_>>().map_err(err)
}

// ── posts ──

const POST_COLS: &str = "id, run_id, task_id, kind, body, media, reply_to, author, at";

fn post_row(r: &Row) -> rusqlite::Result<Post> {
    Ok(Post {
        id: r.get(0)?,
        run_id: r.get(1)?,
        task_id: r.get(2)?,
        kind: r.get(3)?,
        body: r.get(4)?,
        media: json(r.get(5)?),
        reply_to: r.get(6)?,
        author: r.get(7)?,
        at: r.get(8)?,
    })
}

/// Add a post to the feed; returns it with its number.
pub fn add_post(conn: &Connection, p: &Post, now: i64) -> Result<Post, String> {
    must_run(conn, &p.run_id)?;
    one_of("post author", &p.author, AUTHORS)?;
    if p.kind.is_empty() || p.kind.len() > 40 {
        return Err("a post needs a kind".into());
    }
    if p.body.trim().is_empty() && p.media.as_array().is_none_or(|m| m.is_empty()) {
        return Err("a post needs words or media".into());
    }
    text_ok("post", &p.body)?;
    if !p.media.is_array() {
        return Err("a post's media is a list".into());
    }
    if let Some(to) = p.reply_to {
        let same: Option<String> = conn
            .query_row("SELECT run_id FROM auto_posts WHERE id = ?1", [to], |r| r.get(0))
            .optional()
            .map_err(err)?;
        if same.as_deref() != Some(p.run_id.as_str()) {
            return Err(format!("there is no post {to} in this run to reply to"));
        }
    }
    let at = if p.at > 0 { p.at } else { now };
    conn.execute(
        "INSERT INTO auto_posts (run_id, task_id, kind, body, media, reply_to, author, at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
        params![p.run_id, p.task_id, p.kind, p.body, json_text("media", &p.media)?, p.reply_to, p.author, at],
    )
    .map_err(err)?;
    let id = conn.last_insert_rowid();
    conn.query_row(&format!("SELECT {POST_COLS} FROM auto_posts WHERE id = ?1"), [id], post_row)
        .map_err(err)
}

/// Up to `limit` posts before post `before` (all the newest without it), oldest
/// first.
pub fn posts(conn: &Connection, run_id: &str, before: Option<i64>, limit: i64) -> Result<Vec<Post>, String> {
    let mut stmt = conn
        .prepare(&format!(
            "SELECT {POST_COLS} FROM (SELECT * FROM auto_posts WHERE run_id = ?1 AND (?2 IS NULL OR id < ?2)
             ORDER BY id DESC LIMIT ?3) ORDER BY id"
        ))
        .map_err(err)?;
    let rows = stmt.query_map(params![run_id, before, limit.clamp(1, 1000)], post_row).map_err(err)?;
    rows.collect::<rusqlite::Result<_>>().map_err(err)
}

// ── events: the orchestrator's inbox and outbox ──

fn event_row(r: &Row) -> rusqlite::Result<Event> {
    Ok(Event {
        id: r.get(0)?,
        run_id: r.get(1)?,
        dir: r.get(2)?,
        kind: r.get(3)?,
        data: json(r.get(4)?),
        at: r.get(5)?,
        handled: r.get(6)?,
    })
}

const EVENT_COLS: &str = "id, run_id, dir, kind, data, at, handled";

pub fn add_event(conn: &Connection, run_id: &str, dir: &str, kind: &str, data: &Value, now: i64) -> Result<Event, String> {
    must_run(conn, run_id)?;
    one_of("event direction", dir, EVENT_DIRS)?;
    if kind.is_empty() || kind.len() > 40 {
        return Err("an event needs a kind".into());
    }
    conn.execute(
        "INSERT INTO auto_events (run_id, dir, kind, data, at) VALUES (?1, ?2, ?3, ?4, ?5)",
        params![run_id, dir, kind, json_text("event", data)?, now],
    )
    .map_err(err)?;
    let id = conn.last_insert_rowid();
    conn.query_row(&format!("SELECT {EVENT_COLS} FROM auto_events WHERE id = ?1"), [id], event_row)
        .map_err(err)
}

/// The inbox's events the orchestrator hasn't taken, oldest first.
pub fn inbox(conn: &Connection, run_id: &str) -> Result<Vec<Event>, String> {
    let mut stmt = conn
        .prepare(&format!(
            "SELECT {EVENT_COLS} FROM auto_events WHERE run_id = ?1 AND dir = 'in' AND handled IS NULL ORDER BY id"
        ))
        .map_err(err)?;
    let rows = stmt.query_map([run_id], event_row).map_err(err)?;
    rows.collect::<rusqlite::Result<_>>().map_err(err)
}

/// Every event after `after`, both ways, oldest first: for replay and debugging.
pub fn events(conn: &Connection, run_id: &str, after: i64, limit: i64) -> Result<Vec<Event>, String> {
    let mut stmt = conn
        .prepare(&format!("SELECT {EVENT_COLS} FROM auto_events WHERE run_id = ?1 AND id > ?2 ORDER BY id LIMIT ?3"))
        .map_err(err)?;
    let rows = stmt.query_map(params![run_id, after, limit.clamp(1, 5000)], event_row).map_err(err)?;
    rows.collect::<rusqlite::Result<_>>().map_err(err)
}

/// The orchestrator took these inbox events.
pub fn mark_handled(conn: &Connection, run_id: &str, ids: &[i64], now: i64) -> Result<usize, String> {
    let mut n = 0;
    for id in ids {
        n += conn
            .execute(
                "UPDATE auto_events SET handled = ?3 WHERE id = ?1 AND run_id = ?2 AND handled IS NULL",
                params![id, run_id, now],
            )
            .map_err(err)?;
    }
    Ok(n)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::assistant::db::DuckDb;
    use serde_json::json;

    fn db() -> DuckDb {
        DuckDb::open_in_memory().unwrap()
    }

    fn task(run: &str, id: &str, state: &str) -> Task {
        Task {
            id: id.into(),
            run_id: run.into(),
            title: format!("task {id}"),
            body: String::new(),
            source: "brief".into(),
            plan_path: None,
            state: state.into(),
            ord: 1.0,
            slot: None,
            session: None,
            model: None,
            effort: None,
            branch: None,
            needs: Vec::new(),
            machine: None,
            created: 0,
            started: None,
            ended: None,
            updated: 0,
        }
    }

    fn question(run: &str, id: &str) -> Decision {
        Decision {
            id: id.into(),
            run_id: run.into(),
            task_id: None,
            kind: "ask".into(),
            question: "Tabs or spaces?".into(),
            context: String::new(),
            options: json!([{"label": "tabs"}, {"label": "spaces"}]),
            default_option: Some("spaces".into()),
            media: json!([]),
            origin: Value::Null,
            state: "open".into(),
            answer: None,
            answered_by: None,
            created: 0,
            due: None,
            answered: None,
            updated: 0,
        }
    }

    fn post(run: &str, body: &str, author: &str) -> Post {
        Post {
            id: 0,
            run_id: run.into(),
            task_id: None,
            kind: "news".into(),
            body: body.into(),
            media: json!([]),
            reply_to: None,
            author: author.into(),
            at: 0,
        }
    }

    #[test]
    fn a_run_moves_through_its_states() {
        let db = db();
        let c = db.conn.lock().unwrap();
        let r = create_run(&c, "r1", "p1", "Build the thing", true, &json!({"workers": 3}), 10).unwrap();
        assert_eq!((r.state.as_str(), r.stop_when_done, r.started), ("running", true, 10));
        assert_eq!(r.settings, json!({"workers": 3}));

        let r = transition(&c, "r1", Action::Stop, None, 11).unwrap();
        assert_eq!((r.state.as_str(), r.resume_to.as_deref()), ("paused", Some("running")));
        // Stop twice (two surfaces): nothing more changes.
        let again = transition(&c, "r1", Action::Stop, None, 12).unwrap();
        assert_eq!(again, r);
        let r = transition(&c, "r1", Action::Continue, None, 13).unwrap();
        assert_eq!((r.state.as_str(), r.resume_to), ("running", None));

        // Turn Off, letting the steps finish; a Stop meanwhile continues as finishing.
        let r = transition(&c, "r1", Action::Finish, None, 14).unwrap();
        assert_eq!(r.state, "finishing");
        transition(&c, "r1", Action::Stop, None, 15).unwrap();
        let r = transition(&c, "r1", Action::Continue, None, 16).unwrap();
        assert_eq!(r.state, "finishing");

        let r = transition(&c, "r1", Action::Off, Some("done"), 17).unwrap();
        assert_eq!((r.state.as_str(), r.ended, r.end_reason.as_deref()), ("off", Some(17), Some("done")));
        assert!(transition(&c, "r1", Action::Continue, None, 18).is_err());
    }

    #[test]
    fn one_live_run_per_project_any_number_of_projects() {
        let db = db();
        let c = db.conn.lock().unwrap();
        create_run(&c, "a", "p1", "one", false, &json!({}), 1).unwrap();
        assert!(create_run(&c, "b", "p1", "two", false, &json!({}), 2).is_err());
        create_run(&c, "c", "p2", "elsewhere", false, &json!({}), 3).unwrap();
        transition(&c, "a", Action::Off, None, 4).unwrap();
        create_run(&c, "d", "p1", "again", false, &json!({}), 5).unwrap();
        assert_eq!(live_run(&c, "p1").unwrap().unwrap().id, "d");
        let all: Vec<String> = runs(&c, Some("p1")).unwrap().into_iter().map(|r| r.id).collect();
        assert_eq!(all, ["d", "a"]);
        assert_eq!(runs(&c, None).unwrap().len(), 3);
        assert!(create_run(&c, "e", "p3", "  ", false, &json!({}), 6).is_err());
        assert!(create_run(&c, "../x", "p3", "brief", false, &json!({}), 6).is_err());
    }

    #[test]
    fn a_live_run_comes_back_paused_after_a_restart() {
        let dir = std::env::temp_dir().join(format!("wb-auto-{}", new_id()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("duck.db");
        {
            let db = DuckDb::open(&path).unwrap();
            let c = db.conn.lock().unwrap();
            create_run(&c, "run", "p1", "keep going", false, &json!({}), 1).unwrap();
            create_run(&c, "fin", "p2", "wind down", false, &json!({}), 1).unwrap();
            transition(&c, "fin", Action::Finish, None, 2).unwrap();
            create_run(&c, "stopped", "p3", "already paused", false, &json!({}), 1).unwrap();
            transition(&c, "stopped", Action::Stop, None, 2).unwrap();
            put_task(&c, &task("run", "t1", "running"), 3).unwrap();
            add_post(&c, &post("run", "started", "system"), 3).unwrap();
        }
        let db = DuckDb::open(&path).unwrap();
        let c = db.conn.lock().unwrap();
        let paused: Vec<String> = pause_live(&c, 9).unwrap().into_iter().map(|r| r.id).collect();
        assert_eq!(paused.len(), 2);
        let r = run(&c, "run").unwrap().unwrap();
        assert_eq!((r.state.as_str(), r.resume_to.as_deref()), ("paused", Some("running")));
        let f = run(&c, "fin").unwrap().unwrap();
        assert_eq!((f.state.as_str(), f.resume_to.as_deref()), ("paused", Some("finishing")));
        assert_eq!(run(&c, "stopped").unwrap().unwrap().updated, 2);
        assert_eq!(transition(&c, "fin", Action::Continue, None, 10).unwrap().state, "finishing");
        // The ledger came back with it.
        assert_eq!(tasks(&c, "run").unwrap()[0].state, "running");
        assert_eq!(posts(&c, "run", None, 10).unwrap()[0].body, "started");
    }

    #[test]
    fn the_orchestrators_threads_and_spend_are_kept() {
        let db = db();
        let c = db.conn.lock().unwrap();
        create_run(&c, "r", "p", "brief", false, &json!({}), 1).unwrap();
        set_thread(&c, "r", "t1", 2).unwrap();
        set_thread(&c, "r", "t1", 3).unwrap();
        let r = set_thread(&c, "r", "t2", 4).unwrap();
        assert_eq!((r.thread_id.as_deref(), r.past_threads), (Some("t2"), vec!["t1".to_string()]));
        add_spend(&c, "r", 0.25, 5).unwrap();
        assert!((add_spend(&c, "r", 0.5, 6).unwrap().spent_usd - 0.75).abs() < 1e-9);
        assert!(add_spend(&c, "r", -1.0, 7).is_err());
        let r = set_settings(&c, "r", &json!({"workers": 5}), 8).unwrap();
        assert_eq!(r.settings["workers"], 5);
    }

    #[test]
    fn tasks_are_written_whole_and_checked() {
        let db = db();
        let c = db.conn.lock().unwrap();
        create_run(&c, "r", "p", "brief", false, &json!({}), 1).unwrap();
        create_run(&c, "other", "q", "brief", false, &json!({}), 1).unwrap();
        let t = put_task(&c, &task("r", "t1", "queued"), 2).unwrap();
        assert_eq!((t.created, t.updated), (2, 2));
        let mut b = task("r", "t2", "queued");
        b.ord = 0.5;
        put_task(&c, &b, 3).unwrap();
        let mut t1 = t.clone();
        t1.state = "running".into();
        t1.session = Some("inst".into());
        t1.branch = Some("agent/r-t1".into());
        t1.needs = vec!["dev server".into()];
        let t1 = put_task(&c, &t1, 4).unwrap();
        assert_eq!((t1.created, t1.updated, t1.state.as_str()), (2, 4, "running"));
        assert_eq!((t1.branch.as_deref(), t1.needs.clone()), (Some("agent/r-t1"), vec!["dev server".to_string()]));
        let mut bad = t1.clone();
        bad.needs = vec![" ".into()];
        assert!(put_task(&c, &bad, 5).is_err());
        // A task's machine (AM6.4): kept by its fleet id; blank is home.
        let mut away = t1.clone();
        away.machine = Some("laptop-id".into());
        assert_eq!(put_task(&c, &away, 5).unwrap().machine.as_deref(), Some("laptop-id"));
        away.machine = Some("  ".into());
        assert_eq!(put_task(&c, &away, 5).unwrap().machine, None);
        away.machine = Some("x".repeat(101));
        assert!(put_task(&c, &away, 5).is_err());
        let order: Vec<String> = tasks(&c, "r").unwrap().into_iter().map(|t| t.id).collect();
        assert_eq!(order, ["t2", "t1"]);
        assert!(put_task(&c, &task("r", "t3", "sleeping"), 5).is_err());
        // A task id from another run isn't taken over.
        assert!(put_task(&c, &task("other", "t1", "queued"), 5).is_err());
        assert_eq!(tasks(&c, "r").unwrap().len(), 2);
    }

    #[test]
    fn a_decision_is_closed_once() {
        let db = db();
        let c = db.conn.lock().unwrap();
        create_run(&c, "r", "p", "brief", false, &json!({}), 1).unwrap();
        add_decision(&c, &question("r", "d1"), 2).unwrap();
        add_decision(&c, &question("r", "d2"), 3).unwrap();
        assert_eq!(decisions(&c, "r", true).unwrap().len(), 2);
        let d = close_decision(&c, "d1", "answered", Some("tabs"), Some("you"), 4).unwrap();
        assert_eq!((d.state.as_str(), d.answer.as_deref(), d.answered), ("answered", Some("tabs"), Some(4)));
        // The phone answered too, a moment later: refused, the first answer stands.
        assert!(close_decision(&c, "d1", "answered", Some("spaces"), Some("you"), 5).is_err());
        assert_eq!(decision(&c, "d1").unwrap().unwrap().answer.as_deref(), Some("tabs"));
        close_decision(&c, "d2", "defaulted", Some("spaces"), Some("timer"), 6).unwrap();
        assert!(decisions(&c, "r", true).unwrap().is_empty());
        assert_eq!(decisions(&c, "r", false).unwrap().len(), 2);
        let d = set_decision_media(&c, "d2", &json!([{"path": "a.png"}]), 7).unwrap();
        assert_eq!(d.media[0]["path"], "a.png");
        // A closed decision's timer doesn't move; an open one's does.
        assert!(set_decision_due(&c, "d2", Some(99), 7).is_err());
        let mut d4 = question("r", "d4");
        d4.due = Some(50);
        add_decision(&c, &d4, 7).unwrap();
        assert_eq!(set_decision_due(&c, "d4", Some(80), 7).unwrap().due, Some(80));
        let mut bad = question("r", "d3");
        bad.kind = "whim".into();
        assert!(add_decision(&c, &bad, 8).is_err());
    }

    #[test]
    fn posts_page_oldest_first_and_replies_stay_in_their_run() {
        let db = db();
        let c = db.conn.lock().unwrap();
        create_run(&c, "r", "p", "brief", false, &json!({}), 1).unwrap();
        create_run(&c, "s", "q", "brief", false, &json!({}), 1).unwrap();
        let ids: Vec<i64> = (0..5).map(|i| add_post(&c, &post("r", &format!("p{i}"), "orchestrator"), 10 + i).unwrap().id).collect();
        let page = posts(&c, "r", None, 2).unwrap();
        assert_eq!(page.iter().map(|p| p.body.as_str()).collect::<Vec<_>>(), ["p3", "p4"]);
        let older = posts(&c, "r", Some(page[0].id), 10).unwrap();
        assert_eq!(older.len(), 3);
        let mut reply = post("r", "do it the other way", "you");
        reply.reply_to = Some(ids[1]);
        assert_eq!(add_post(&c, &reply, 20).unwrap().reply_to, Some(ids[1]));
        let mut stray = post("s", "wrong run", "you");
        stray.reply_to = Some(ids[1]);
        assert!(add_post(&c, &stray, 21).is_err());
        assert!(add_post(&c, &post("r", " ", "you"), 22).is_err());
        assert!(add_post(&c, &post("r", "hi", "duck"), 22).is_err());
    }

    #[test]
    fn the_inbox_holds_events_until_taken() {
        let db = db();
        let c = db.conn.lock().unwrap();
        create_run(&c, "r", "p", "brief", false, &json!({}), 1).unwrap();
        let a = add_event(&c, "r", "in", "message", &json!({"text": "hi"}), 2).unwrap();
        let b = add_event(&c, "r", "in", "message", &json!({"text": "again"}), 3).unwrap();
        add_event(&c, "r", "out", "post", &json!({}), 4).unwrap();
        assert_eq!(inbox(&c, "r").unwrap().len(), 2);
        assert_eq!(mark_handled(&c, "r", &[a.id], 5).unwrap(), 1);
        assert_eq!(mark_handled(&c, "r", &[a.id], 6).unwrap(), 0);
        let left = inbox(&c, "r").unwrap();
        assert_eq!((left.len(), left[0].id), (1, b.id));
        assert_eq!(events(&c, "r", 0, 100).unwrap().len(), 3);
        assert!(add_event(&c, "r", "sideways", "x", &json!({}), 7).is_err());
    }
}
