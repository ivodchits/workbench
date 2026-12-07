//! Tutors' declared commands (tutors plan T1.3): `POST /office/api/tutor/run`
//! `{ tutor, command, args }` runs one of the commands a tutor's manifest
//! (`.workbench/tutor.json` in a registered local project) declares, **by id only**:
//! the page never sends a command line. The argv comes from the manifest; its
//! `{placeholders}` are filled from a fixed set ([`PLACEHOLDERS`]), each value checked
//! by [`value_ok`]. It runs in the project's root with no shell, a time limit
//! ([`RUN_SECS`], [`TEST_SECS`] for `test`) and its output capped ([`OUTPUT_MAX`]);
//! what it prints must be JSON.
//!
//! One run per tutor and command at a time: the same request while one runs gets that
//! run's answer, and one with other arguments waits for it to finish, then runs.
//! `grade` and `test` runs come back with a line for the office's log.
//!
//! The answer is `{status: "ok", result, log?: {text, key?}}` or
//! `{status: "error", message}`.
//!
//! `POST /office/api/tutor/deck` `{ tutor, game }` reads one of the drill decks the
//! manifest's `games` names (tutors plan T3.2), also by id only: the path is the
//! manifest's, checked by [`deck_path_ok`] and read only from inside the project, at
//! most [`DECK_MAX`]. The answer is `{status: "ok", deck}` (the deck's JSON, for the
//! page to check) or `{status: "error", message}`.
//!
//! `POST /office/api/tutor/file` `{ tutor, path }` reads a text file from the tutor's
//! project for the classroom window (tutors plan T1.4, T2.1, T3.1): a Markdown file (a
//! recent lesson, an exercise's README) or the lesson's answer sheet ([`SHEET`]). The
//! path is checked by [`file_path_ok`] and read only from inside the project, at most
//! [`FILE_MAX`]. The answer is `{status: "ok", text}`, `{status: "none"}` when there's
//! no such file, or `{status: "error", message}`.

use std::collections::{BTreeMap, HashMap};
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use axum::body::Bytes;
use axum::extract::State;
use axum::http::{header, HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::Json;
use serde::Deserialize;
use serde_json::{json, Map, Value};
use tauri::Manager;
use tokio::io::{AsyncRead, AsyncReadExt};
use tokio::sync::watch;

use super::super::server::bearer;
use super::super::RemoteState;

/// The manifest, from a project's root.
const MANIFEST: &str = ".workbench/tutor.json";
/// The largest manifest read.
const MANIFEST_MAX: u64 = 256 * 1024;
const REQUEST_MAX: usize = 4096;
/// The placeholders a command may have, and so the arguments a request may give.
const PLACEHOLDERS: [&str; 3] = ["id", "grade", "exercise"];
/// How long a command may run, seconds; a `test` builds and runs code, so longer.
const RUN_SECS: u64 = 30;
const TEST_SECS: u64 = 120;
/// The most a command may print.
const OUTPUT_MAX: usize = 1024 * 1024;
/// How much of a failed command's stderr goes into its error.
const STDERR_KEPT: u64 = 2048;
/// The largest drill deck read.
const DECK_MAX: u64 = 256 * 1024;
/// The largest file read for the classroom window.
const FILE_MAX: u64 = 512 * 1024;
/// The answer sheet a lesson hands out (tutors plan T3.1).
const SHEET: &str = ".workbench/sheet.json";
/// Grades this far apart are separate sittings, each with its own log line.
const SITTING_GAP: Duration = Duration::from_secs(30 * 60);

/// A tutor as far as its commands go.
#[derive(Debug, Clone)]
struct Tutor {
    id: String,
    name: String,
    root: PathBuf,
    commands: HashMap<String, Vec<String>>,
    /// Drill games' decks by the game's id: a path in the project.
    games: HashMap<String, String>,
}

/// The tutor in `root`'s manifest, when it has a readable one with an id. Only what
/// running commands needs is read; a command that isn't a list of strings is left out.
fn read_manifest(root: &Path) -> Option<Tutor> {
    let file = std::fs::File::open(root.join(MANIFEST)).ok()?;
    let mut text = String::new();
    std::io::Read::read_to_string(&mut std::io::Read::take(file, MANIFEST_MAX + 1), &mut text).ok()?;
    if text.len() as u64 > MANIFEST_MAX {
        return None;
    }
    let v: Value = serde_json::from_str(&text).ok()?;
    let id = v.get("id")?.as_str().filter(|s| !s.is_empty())?.to_string();
    let name = v.get("name").and_then(Value::as_str).filter(|s| !s.is_empty()).unwrap_or(&id).to_string();
    let commands = v
        .get("commands")
        .and_then(Value::as_object)
        .map(|c| {
            c.iter()
                .filter_map(|(k, argv)| {
                    let argv: Vec<String> = argv.as_array()?.iter().map(|a| a.as_str().map(str::to_string)).collect::<Option<_>>()?;
                    (!argv.is_empty() && !argv[0].is_empty()).then(|| (k.clone(), argv))
                })
                .collect()
        })
        .unwrap_or_default();
    let games = v
        .get("games")
        .and_then(Value::as_array)
        .map(|gs| {
            gs.iter()
                .filter_map(|g| Some((g.get("id")?.as_str()?.to_string(), g.get("deck")?.as_str()?.to_string())))
                .fold(HashMap::new(), |mut m, (id, deck)| {
                    // The first game with an id is the one the page lists.
                    m.entry(id).or_insert(deck);
                    m
                })
        })
        .unwrap_or_default();
    Some(Tutor { id, name, root: root.to_path_buf(), commands, games })
}

/// A deck path a manifest may give: relative, `/` between parts of
/// `[A-Za-z0-9_.-]`, none of them `.` or `..`, ending `.json`; at most 200 long.
fn deck_path_ok(p: &str) -> bool {
    p.len() <= 200
        && p.ends_with(".json")
        && p.split('/').all(|part| {
            !part.is_empty() && part != "." && part != ".." && part.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'.' | b'-'))
        })
}

/// A file the classroom window may read: a Markdown file anywhere in the project but
/// `.git` (same parts as a deck's path, at most 200 long), or the answer sheet.
fn file_path_ok(p: &str) -> bool {
    if p == SHEET {
        return true;
    }
    (4..=200).contains(&p.len())
        && p.ends_with(".md")
        && p.split('/').all(|part| {
            !part.is_empty()
                && part != "."
                && part != ".."
                && !part.eq_ignore_ascii_case(".git")
                && part.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'.' | b'-'))
        })
}

/// Why a file in a tutor's project couldn't be read.
#[derive(Debug, PartialEq)]
enum ReadError {
    /// There's no such file.
    None,
    Other(String),
}

/// The bytes of `path` in `tutor`'s project, at most `max`. A link out of the project
/// isn't followed.
fn read_in_project(tutor: &Tutor, path: &str, max: u64) -> Result<Vec<u8>, ReadError> {
    let root = std::fs::canonicalize(&tutor.root).map_err(|e| ReadError::Other(format!("can't find {}'s project: {e}", tutor.name)))?;
    let file = std::fs::canonicalize(root.join(path)).map_err(|_| ReadError::None)?;
    if !file.starts_with(&root) {
        return Err(ReadError::Other(format!("{path} isn't in {}'s project", tutor.name)));
    }
    let f = std::fs::File::open(&file).map_err(|e| ReadError::Other(format!("can't open {path}: {e}")))?;
    let mut bytes = Vec::new();
    std::io::Read::read_to_end(&mut std::io::Read::take(f, max + 1), &mut bytes).map_err(|e| ReadError::Other(format!("can't read {path}: {e}")))?;
    if bytes.len() as u64 > max {
        return Err(ReadError::Other(format!("{path} is over {} KiB", max / 1024)));
    }
    Ok(bytes)
}

/// Game `game`'s deck from `tutor`'s project: its JSON, or why not.
fn read_deck(tutor: &Tutor, game: &str) -> Result<Value, String> {
    let path = tutor.games.get(game).ok_or_else(|| format!("{} has no game {game:?}", tutor.name))?;
    if !deck_path_ok(path) {
        return Err(format!("the deck path {path:?} isn't one the office reads"));
    }
    let bytes = read_in_project(tutor, path, DECK_MAX).map_err(|e| match e {
        ReadError::None => format!("there's no deck at {path}"),
        ReadError::Other(m) => m,
    })?;
    serde_json::from_slice(&bytes).map_err(|e| format!("{path} isn't JSON ({e})"))
}

#[derive(Deserialize)]
struct FileRequest {
    tutor: String,
    path: String,
}

/// The answer to a file request's `body`, the projects being at `roots`.
fn file_answer(roots: &[PathBuf], body: &[u8]) -> Result<Value, StatusCode> {
    if body.len() > REQUEST_MAX {
        return Err(StatusCode::PAYLOAD_TOO_LARGE);
    }
    let req = serde_json::from_slice::<FileRequest>(body).map_err(|_| StatusCode::BAD_REQUEST)?;
    let Some(tutor) = find_tutor(roots, &req.tutor) else {
        return Ok(error(format!("no tutor {:?}", req.tutor)));
    };
    if !file_path_ok(&req.path) {
        return Ok(error(format!("{:?} isn't a file the office reads", req.path)));
    }
    Ok(match read_in_project(&tutor, &req.path, FILE_MAX) {
        Ok(bytes) => json!({ "status": "ok", "text": String::from_utf8_lossy(&bytes) }),
        Err(ReadError::None) => json!({ "status": "none" }),
        Err(ReadError::Other(message)) => error(message),
    })
}

#[derive(Deserialize)]
struct DeckRequest {
    tutor: String,
    game: String,
}

/// The answer to a deck request's `body`, the projects being at `roots`.
fn deck_answer(roots: &[PathBuf], body: &[u8]) -> Result<Value, StatusCode> {
    if body.len() > REQUEST_MAX {
        return Err(StatusCode::PAYLOAD_TOO_LARGE);
    }
    let req = serde_json::from_slice::<DeckRequest>(body).map_err(|_| StatusCode::BAD_REQUEST)?;
    let Some(tutor) = find_tutor(roots, &req.tutor) else {
        return Ok(error(format!("no tutor {:?}", req.tutor)));
    };
    Ok(match read_deck(&tutor, &req.game) {
        Ok(deck) => json!({ "status": "ok", "deck": deck }),
        Err(message) => error(message),
    })
}

/// The tutor with `id` among the projects' roots, in the order they were registered:
/// the first registered wins a duplicate id.
fn find_tutor(roots: &[PathBuf], id: &str) -> Option<Tutor> {
    roots.iter().filter_map(|r| read_manifest(r)).find(|t| t.id == id)
}

/// A value a placeholder may take: `^[A-Za-z0-9_.\-/]{1,64}$`.
fn value_ok(v: &str) -> bool {
    (1..=64).contains(&v.len()) && v.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'.' | b'-' | b'/'))
}

/// A request's arguments, checked: only the known placeholders, each a good value.
fn checked_args(args: &Map<String, Value>) -> Result<BTreeMap<String, String>, String> {
    args.iter()
        .map(|(k, v)| {
            if !PLACEHOLDERS.contains(&k.as_str()) {
                return Err(format!("no such argument: {k}"));
            }
            let v = match v {
                Value::String(s) => s.clone(),
                Value::Number(n) => n.to_string(),
                _ => return Err(format!("{k} must be text")),
            };
            if !value_ok(&v) {
                return Err(format!("{k} can't be {v:?}"));
            }
            Ok((k.clone(), v))
        })
        .collect()
}

/// `argv` with its `{placeholders}` filled from `args`.
fn fill(argv: &[String], args: &BTreeMap<String, String>) -> Result<Vec<String>, String> {
    argv.iter()
        .map(|a| {
            let mut out = String::new();
            let mut rest = a.as_str();
            while let Some(open) = rest.find('{') {
                out.push_str(&rest[..open]);
                let Some(close) = rest[open..].find('}') else {
                    return Err(format!("an unclosed placeholder in {a:?}"));
                };
                let name = &rest[open + 1..open + close];
                if !PLACEHOLDERS.contains(&name) {
                    return Err(format!("no such placeholder: {{{name}}}"));
                }
                out.push_str(args.get(name).ok_or_else(|| format!("{name} wasn't given"))?);
                rest = &rest[open + close + 1..];
            }
            out.push_str(rest);
            Ok(out)
        })
        .collect()
}

/// The program to start: a path is the project's (relative to its root), a bare name
/// is looked up on `PATH`.
fn program(arg0: &str, root: &Path) -> PathBuf {
    let p = Path::new(arg0);
    if p.is_relative() && (arg0.contains('/') || arg0.contains('\\')) {
        root.join(p)
    } else {
        p.to_path_buf()
    }
}

/// Run `argv` in `root`, no shell: its output as JSON, or what went wrong.
async fn execute(argv: &[String], root: &Path, limit: Duration, cap: usize) -> Result<Value, String> {
    let what = argv[0].as_str();
    let mut cmd = tokio::process::Command::new(program(what, root));
    cmd.args(&argv[1..])
        .current_dir(root)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    #[cfg(windows)]
    {
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    let mut child = cmd.spawn().map_err(|e| format!("{what} couldn't be started: {e}"))?;
    let (Some(mut stdout), Some(stderr)) = (child.stdout.take(), child.stderr.take()) else {
        return Err(format!("{what} has no output"));
    };
    // stderr is read beside stdout, so a chatty one never blocks the command.
    let errs = tokio::spawn(kept(stderr));
    let work = async {
        let mut out = Vec::new();
        (&mut stdout).take(cap as u64 + 1).read_to_end(&mut out).await.map_err(|e| e.to_string())?;
        if out.len() > cap {
            return Err(format!("{what} printed more than {} KiB", cap / 1024));
        }
        let status = child.wait().await.map_err(|e| e.to_string())?;
        Ok((out, status))
    };
    let done = tokio::time::timeout(limit, work).await;
    let (out, status) = match done {
        Ok(Ok(done)) => done,
        Ok(Err(e)) => {
            let _ = child.start_kill();
            errs.abort();
            return Err(e);
        }
        Err(_) => {
            let _ = child.start_kill();
            errs.abort();
            return Err(format!("{what} took longer than {} s", limit.as_secs()));
        }
    };
    if !status.success() {
        // A grandchild may still hold stderr open: don't wait on it for long.
        let err = tokio::time::timeout(Duration::from_secs(1), errs).await.ok().and_then(Result::ok).unwrap_or_default();
        let code = status.code().map_or_else(|| "killed".into(), |c| format!("exit {c}"));
        let err = err.trim();
        return Err(if err.is_empty() { format!("{what} failed ({code})") } else { format!("{what} failed ({code}): {err}") });
    }
    errs.abort();
    serde_json::from_slice(&out).map_err(|e| format!("{what} didn't print JSON: {e}"))
}

/// The start of what `r` gives, as text; the rest is read and dropped.
async fn kept(mut r: impl AsyncRead + Unpin) -> String {
    let mut buf = Vec::new();
    let _ = (&mut r).take(STDERR_KEPT).read_to_end(&mut buf).await;
    let _ = tokio::io::copy(&mut r, &mut tokio::io::sink()).await;
    String::from_utf8_lossy(&buf).into_owned()
}

/// What a request comes to: the page's answer.
type Answer = Arc<Value>;

/// A run going on: its arguments, and where its answer comes.
struct Running {
    args: BTreeMap<String, String>,
    answer: watch::Receiver<Option<Answer>>,
}

/// A tutor's current sitting of card reviews, for the log.
struct Sitting {
    /// Which sitting, for its log line's key.
    n: u64,
    last: Instant,
    graded: u32,
}

#[derive(Default)]
pub(super) struct Tutors {
    /// The runs going on, by tutor and command.
    running: Mutex<HashMap<(String, String), Running>>,
    sittings: Mutex<HashMap<String, Sitting>>,
    next_sitting: Mutex<u64>,
}

#[derive(Deserialize)]
struct RunRequest {
    tutor: String,
    command: String,
    #[serde(default)]
    args: Map<String, Value>,
}

fn error(message: impl Into<String>) -> Value {
    json!({ "status": "error", "message": message.into() })
}

impl Tutors {
    /// Run `req`'s command, the projects being at `roots` (in registration order),
    /// with these limits.
    async fn answer(self: &Arc<Self>, roots: &[PathBuf], req: RunRequest, cap: usize, secs: Option<u64>) -> Value {
        let Some(tutor) = find_tutor(roots, &req.tutor) else {
            return error(format!("no tutor {:?}", req.tutor));
        };
        let Some(argv) = tutor.commands.get(&req.command) else {
            return error(format!("{} has no command {:?}", tutor.name, req.command));
        };
        let args = match checked_args(&req.args) {
            Ok(a) => a,
            Err(e) => return error(e),
        };
        let argv = match fill(argv, &args) {
            Ok(a) => a,
            Err(e) => return error(e),
        };
        let limit = Duration::from_secs(secs.unwrap_or(if req.command == "test" { TEST_SECS } else { RUN_SECS }));
        let key = (tutor.id.clone(), req.command.clone());
        loop {
            let mut wait = {
                let mut running = self.running.lock().unwrap();
                match running.get(&key) {
                    Some(r) => (r.answer.clone(), r.args == args),
                    None => {
                        let (tx, rx) = watch::channel(None);
                        running.insert(key.clone(), Running { args: args.clone(), answer: rx.clone() });
                        let me = self.clone();
                        let (tutor, command, args, argv, key) = (tutor.clone(), req.command.clone(), args.clone(), argv.clone(), key.clone());
                        // Its own task: the run finishes, and is counted, even when the
                        // page stops waiting.
                        tokio::spawn(async move {
                            let out = execute(&argv, &tutor.root, limit, cap).await;
                            let answer = Arc::new(me.finish(&tutor, &command, &args, out));
                            me.running.lock().unwrap().remove(&key);
                            let _ = tx.send(Some(answer));
                        });
                        (rx, true)
                    }
                }
            };
            let (rx, same) = &mut wait;
            let got = rx.wait_for(Option::is_some).await.ok().and_then(|a| a.clone());
            match got {
                Some(answer) if *same => return (*answer).clone(),
                Some(_) => continue,
                None if *same => return error("the run stopped"),
                None => continue,
            }
        }
    }

    /// The page's answer to a finished run, with its line for the log.
    fn finish(&self, tutor: &Tutor, command: &str, args: &BTreeMap<String, String>, out: Result<Value, String>) -> Value {
        let result = match out {
            Ok(r) => r,
            Err(e) => return error(e),
        };
        let log = match command {
            "grade" => Some(self.graded(tutor)),
            "test" => Some(json!({ "text": test_line(&tutor.name, args.get("exercise").map(String::as_str), &result) })),
            _ => None,
        };
        let mut answer = json!({ "status": "ok", "result": result });
        if let Some(log) = log {
            answer["log"] = log;
        }
        answer
    }

    /// One more card reviewed with `tutor`: the sitting's log line, under the
    /// sitting's key so it's one line that counts up.
    fn graded(&self, tutor: &Tutor) -> Value {
        let mut sittings = self.sittings.lock().unwrap();
        let now = Instant::now();
        let fresh = sittings.get(&tutor.id).is_none_or(|s| now.duration_since(s.last) > SITTING_GAP);
        if fresh {
            let mut next = self.next_sitting.lock().unwrap();
            *next += 1;
            sittings.insert(tutor.id.clone(), Sitting { n: *next, last: now, graded: 0 });
        }
        let s = sittings.get_mut(&tutor.id).expect("just put there");
        s.last = now;
        s.graded += 1;
        let cards = if s.graded == 1 { "card" } else { "cards" };
        json!({ "text": format!("{}: {} {cards} reviewed", tutor.name, s.graded), "key": format!("tutor.{}.review.{}", tutor.id, s.n) })
    }
}

/// A `test` run in a line: built or not, and how many tests passed.
fn test_line(name: &str, exercise: Option<&str>, result: &Value) -> String {
    let what = exercise.or_else(|| result.get("exercise").and_then(Value::as_str)).unwrap_or("the exercise");
    if result.get("build").and_then(Value::as_str) == Some("error") {
        return format!("{name}: {what} didn't build");
    }
    let tests = result.get("tests").and_then(Value::as_array).map(Vec::as_slice).unwrap_or_default();
    let ok = tests.iter().filter(|t| t.get("ok").and_then(Value::as_bool) == Some(true)).count();
    format!("{name}: {what}, {ok}/{} tests pass", tests.len())
}

/// The registered local projects' roots, in the order they were registered.
fn local_roots(state: &RemoteState) -> Vec<PathBuf> {
    let db = state.app.state::<crate::db::Db>();
    let conn = db.conn.lock().expect("db lock poisoned");
    let mut projects = crate::registry::list_projects(&conn).unwrap_or_default();
    projects.retain(|p| p.remote_ssh_dest.is_none());
    projects.sort_by_key(|p| p.created_at);
    projects.into_iter().map(|p| PathBuf::from(p.root_path)).collect()
}

/// `POST /office/api/tutor/run`.
pub(super) async fn run(State(state): State<Arc<RemoteState>>, headers: HeaderMap, body: Bytes) -> Response {
    if !state.office.valid(bearer(&headers).as_deref()) {
        return StatusCode::UNAUTHORIZED.into_response();
    }
    let roots = local_roots(&state);
    respond(&state.office.tutors, &roots, &body).await
}

/// `POST /office/api/tutor/deck`.
pub(super) async fn deck(State(state): State<Arc<RemoteState>>, headers: HeaderMap, body: Bytes) -> Response {
    if !state.office.valid(bearer(&headers).as_deref()) {
        return StatusCode::UNAUTHORIZED.into_response();
    }
    let roots = local_roots(&state);
    match tokio::task::spawn_blocking(move || deck_answer(&roots, &body)).await {
        Ok(Ok(answer)) => ([(header::CACHE_CONTROL, "no-store")], Json(answer)).into_response(),
        Ok(Err(status)) => status.into_response(),
        Err(_) => StatusCode::INTERNAL_SERVER_ERROR.into_response(),
    }
}

/// `POST /office/api/tutor/file`.
pub(super) async fn file(State(state): State<Arc<RemoteState>>, headers: HeaderMap, body: Bytes) -> Response {
    if !state.office.valid(bearer(&headers).as_deref()) {
        return StatusCode::UNAUTHORIZED.into_response();
    }
    let roots = local_roots(&state);
    match tokio::task::spawn_blocking(move || file_answer(&roots, &body)).await {
        Ok(Ok(answer)) => ([(header::CACHE_CONTROL, "no-store")], Json(answer)).into_response(),
        Ok(Err(status)) => status.into_response(),
        Err(_) => StatusCode::INTERNAL_SERVER_ERROR.into_response(),
    }
}

/// The answer to a request's `body`, the projects being at `roots`.
async fn respond(tutors: &Arc<Tutors>, roots: &[PathBuf], body: &[u8]) -> Response {
    if body.len() > REQUEST_MAX {
        return StatusCode::PAYLOAD_TOO_LARGE.into_response();
    }
    let Ok(req) = serde_json::from_slice::<RunRequest>(body) else {
        return StatusCode::BAD_REQUEST.into_response();
    };
    let answer = tutors.answer(roots, req, OUTPUT_MAX, None).await;
    ([(header::CACHE_CONTROL, "no-store")], Json(answer)).into_response()
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A project folder with a tutor manifest whose commands run fixture scripts.
    struct Project {
        root: PathBuf,
    }

    impl Drop for Project {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.root);
        }
    }

    /// A script in the project, run as the platform's shell runs one, and the argv
    /// that runs it with `extra` after it. `win` is cmd's, `sh` is sh's.
    fn script(root: &Path, name: &str, win: &str, sh: &str, extra: &[&str]) -> Value {
        let mut argv: Vec<String> = if cfg!(windows) {
            std::fs::write(root.join(format!("{name}.cmd")), format!("@echo off\r\n{win}\r\n")).unwrap();
            // `.\` because cmd may be told not to look in its own folder.
            vec!["cmd".into(), "/C".into(), format!(".\\{name}.cmd")]
        } else {
            std::fs::write(root.join(format!("{name}.sh")), sh).unwrap();
            vec!["sh".into(), format!("{name}.sh")]
        };
        argv.extend(extra.iter().map(|s| s.to_string()));
        json!(argv)
    }

    fn project(id: &str, name: &str) -> Project {
        let root = std::env::temp_dir().join(format!("wb-tutor-{}", uuid::Uuid::new_v4().simple()));
        std::fs::create_dir_all(root.join(".workbench")).unwrap();
        let commands = json!({
            "dashboard": script(&root, "dash", r#"echo {"today":{"title":"Topic 0005"},"counters":[{"label":"cards due","value":48}]}"#,
                r#"echo '{"today":{"title":"Topic 0005"},"counters":[{"label":"cards due","value":48}]}'"#, &[]),
            "grade": script(&root, "grade", r#"echo {"id":"%1","grade":"%2"}"#, r#"echo "{\"id\":\"$1\",\"grade\":\"$2\"}""#, &["{id}", "{grade}"]),
            "prose": script(&root, "prose", "echo not json", "echo not json", &[]),
            "slow": script(&root, "slow", "ping -n 6 127.0.0.1 >nul\r\necho {}", "sleep 5; echo {}", &[]),
            "big": script(&root, "big", &format!("echo {{\"x\":\"{}\"}}", "a".repeat(300)), &format!("echo '{{\"x\":\"{}\"}}'", "a".repeat(300)), &[]),
            "fails": script(&root, "fails", "echo broken 1>&2\r\nexit /b 3", "echo broken >&2; exit 3", &[]),
            "once": script(&root, "once", "echo x>>runs.txt\r\nping -n 2 127.0.0.1 >nul\r\necho {\"ran\":true}",
                "echo x >> runs.txt; sleep 1; echo '{\"ran\":true}'", &[]),
            "test": script(&root, "test", r#"echo {"build":"ok","tests":[{"name":"a","ok":true},{"name":"b","ok":false}]}"#,
                r#"echo '{"build":"ok","tests":[{"name":"a","ok":true},{"name":"b","ok":false}]}'"#, &["{exercise}"]),
            "sneaky": ["cmd", "{shell}"],
        });
        let manifest = json!({ "schema": 1, "id": id, "name": name, "commands": commands });
        std::fs::write(root.join(MANIFEST), manifest.to_string()).unwrap();
        Project { root }
    }

    fn req(tutor: &str, command: &str, args: Value) -> RunRequest {
        RunRequest { tutor: tutor.into(), command: command.into(), args: args.as_object().cloned().unwrap_or_default() }
    }

    async fn ask(tutors: &Arc<Tutors>, roots: &[PathBuf], tutor: &str, command: &str, args: Value) -> Value {
        tutors.answer(roots, req(tutor, command, args), 64 * 1024, Some(2)).await
    }

    #[test]
    fn placeholder_values_are_checked() {
        assert!(value_ok("card-0042"));
        assert!(value_ok("units/0005_a.b"));
        assert!(value_ok(&"a".repeat(64)));
        assert!(!value_ok(""));
        assert!(!value_ok(&"a".repeat(65)));
        for bad in ["a b", "a;b", "a&b", "$(x)", "a\"b", "a\\b", "ñ", "%PATH%", "a|b", "-x\n"] {
            assert!(!value_ok(bad), "{bad:?}");
        }
    }

    #[test]
    fn only_known_placeholders_are_filled() {
        let args = checked_args(json!({ "id": "c1", "grade": 3 }).as_object().unwrap()).unwrap();
        let argv: Vec<String> = ["python", "srs.py", "--id", "{id}", "--grade={grade}"].map(String::from).into();
        assert_eq!(fill(&argv, &args).unwrap(), ["python", "srs.py", "--id", "c1", "--grade=3"]);
        assert!(fill(&["{exercise}".into()], &args).unwrap_err().contains("wasn't given"));
        assert!(fill(&["{shell}".into()], &args).unwrap_err().contains("no such placeholder"));
        assert!(fill(&["{id".into()], &args).is_err());
        assert!(checked_args(json!({ "cmd": "x" }).as_object().unwrap()).unwrap_err().contains("no such argument"));
        assert!(checked_args(json!({ "id": "x y" }).as_object().unwrap()).is_err());
        assert!(checked_args(json!({ "id": ["x"] }).as_object().unwrap()).is_err());
    }

    #[test]
    fn the_first_registered_tutor_wins_an_id() {
        let a = project("fernando", "Fernando");
        let b = project("fernando", "Imposter");
        let none = std::env::temp_dir();
        let roots = [none, a.root.clone(), b.root.clone()];
        let t = find_tutor(&roots, "fernando").unwrap();
        assert_eq!(t.name, "Fernando");
        assert_eq!(t.root, a.root);
        assert!(find_tutor(&roots, "otto").is_none());
    }

    #[test]
    fn a_test_run_says_how_it_went() {
        let r = json!({ "build": "ok", "tests": [{ "ok": true }, { "ok": false }, { "ok": true }] });
        assert_eq!(test_line("Otto", Some("ex01"), &r), "Otto: ex01, 2/3 tests pass");
        assert_eq!(test_line("Otto", None, &json!({ "exercise": "ex02", "build": "error" })), "Otto: ex02 didn't build");
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 4)]
    async fn a_dashboard_comes_back_as_json() {
        let p = project("fernando", "Fernando");
        let tutors = Arc::new(Tutors::default());
        let out = ask(&tutors, std::slice::from_ref(&p.root), "fernando", "dashboard", json!({})).await;
        assert_eq!(out["status"], "ok", "{out}");
        assert_eq!(out["result"]["today"]["title"], "Topic 0005");
        assert_eq!(out["result"]["counters"][0]["value"], 48);
        assert!(out.get("log").is_none());
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 4)]
    async fn unknown_tutors_commands_and_arguments_are_refused() {
        let p = project("fernando", "Fernando");
        let tutors = Arc::new(Tutors::default());
        let roots = [p.root.clone()];
        let out = ask(&tutors, &roots, "otto", "dashboard", json!({})).await;
        assert_eq!(out["status"], "error");
        assert!(out["message"].as_str().unwrap().contains("no tutor"));
        let out = ask(&tutors, &roots, "fernando", "rm", json!({})).await;
        assert!(out["message"].as_str().unwrap().contains("no command"), "{out}");
        let out = ask(&tutors, &roots, "fernando", "grade", json!({ "id": "c1 & del *", "grade": "good" })).await;
        assert_eq!(out["status"], "error");
        let out = ask(&tutors, &roots, "fernando", "grade", json!({ "id": "c1" })).await;
        assert!(out["message"].as_str().unwrap().contains("grade wasn't given"), "{out}");
        let out = ask(&tutors, &roots, "fernando", "sneaky", json!({})).await;
        assert!(out["message"].as_str().unwrap().contains("no such placeholder"), "{out}");
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 4)]
    async fn bad_runs_are_errors() {
        let p = project("fernando", "Fernando");
        let tutors = Arc::new(Tutors::default());
        let roots = [p.root.clone()];
        let out = ask(&tutors, &roots, "fernando", "prose", json!({})).await;
        assert!(out["message"].as_str().unwrap().contains("didn't print JSON"), "{out}");
        let started = Instant::now();
        let out = ask(&tutors, &roots, "fernando", "slow", json!({})).await;
        assert!(out["message"].as_str().unwrap().contains("took longer than 2 s"), "{out}");
        assert!(started.elapsed() < Duration::from_secs(4));
        let out = tutors.answer(&roots, req("fernando", "big", json!({})), 100, Some(5)).await;
        assert!(out["message"].as_str().unwrap().contains("printed more than"), "{out}");
        let out = ask(&tutors, &roots, "fernando", "fails", json!({})).await;
        let m = out["message"].as_str().unwrap();
        assert!(m.contains("exit 3") && m.contains("broken"), "{out}");
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 4)]
    async fn grades_count_up_in_one_log_line() {
        let p = project("fernando", "Fernando");
        let tutors = Arc::new(Tutors::default());
        let roots = [p.root.clone()];
        let one = ask(&tutors, &roots, "fernando", "grade", json!({ "id": "card-1", "grade": "good" })).await;
        assert_eq!(one["status"], "ok", "{one}");
        assert_eq!(one["result"], json!({ "id": "card-1", "grade": "good" }));
        assert_eq!(one["log"]["text"], "Fernando: 1 card reviewed");
        let two = ask(&tutors, &roots, "fernando", "grade", json!({ "id": "card-2", "grade": "again" })).await;
        assert_eq!(two["log"]["text"], "Fernando: 2 cards reviewed");
        assert_eq!(one["log"]["key"], two["log"]["key"]);
        let test = ask(&tutors, &roots, "fernando", "test", json!({ "exercise": "ex01" })).await;
        assert_eq!(test["log"]["text"], "Fernando: ex01, 1/2 tests pass");
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 4)]
    async fn the_same_request_at_once_runs_once() {
        let p = project("fernando", "Fernando");
        let tutors = Arc::new(Tutors::default());
        let roots = [p.root.clone()];
        let (a, b) = tokio::join!(
            tutors.answer(&roots, req("fernando", "once", json!({})), 1024, Some(10)),
            tutors.answer(&roots, req("fernando", "once", json!({})), 1024, Some(10)),
        );
        assert_eq!(a["result"]["ran"], true, "{a}");
        assert_eq!(a, b);
        let runs = std::fs::read_to_string(p.root.join("runs.txt")).unwrap();
        assert_eq!(runs.lines().count(), 1, "{runs:?}");
        assert!(tutors.running.lock().unwrap().is_empty());
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 4)]
    async fn other_arguments_wait_their_turn() {
        let p = project("fernando", "Fernando");
        let tutors = Arc::new(Tutors::default());
        let roots = [p.root.clone()];
        let (a, b) = tokio::join!(
            ask(&tutors, &roots, "fernando", "grade", json!({ "id": "card-1", "grade": "good" })),
            ask(&tutors, &roots, "fernando", "grade", json!({ "id": "card-2", "grade": "easy" })),
        );
        assert_eq!(a["result"]["id"], "card-1");
        assert_eq!(b["result"]["id"], "card-2");
        assert_ne!(a["log"]["text"], b["log"]["text"], "each counted once");
    }

    #[test]
    fn deck_paths_stay_in_the_repo() {
        for ok in ["games/decks/gender.json", "gender.json", "a-b_c.d/x.json"] {
            assert!(deck_path_ok(ok), "{ok}");
        }
        for bad in ["../x.json", "games/../../x.json", "/etc/x.json", "C:/x.json", "games\\x.json", "games/x.txt", "games/./x.json", "games//x.json", ""] {
            assert!(!deck_path_ok(bad), "{bad}");
        }
    }

    #[test]
    fn decks_are_read_by_game_id_from_the_project_only() {
        let p = project("fernando", "Fernando");
        let outside = project("otto", "Otto");
        std::fs::write(outside.root.join("secret.json"), r#"{"secret":true}"#).unwrap();
        std::fs::create_dir_all(p.root.join("games/decks")).unwrap();
        std::fs::write(p.root.join("games/decks/gender.json"), r#"{"title":"El / la","type":"sort"}"#).unwrap();
        std::fs::write(p.root.join("games/decks/broken.json"), "not json").unwrap();
        std::fs::write(p.root.join("games/decks/big.json"), format!("\"{}\"", "a".repeat(DECK_MAX as usize))).unwrap();
        let escape = format!("../{}/secret.json", outside.root.file_name().unwrap().to_str().unwrap());
        let mut manifest: Value = serde_json::from_str(&std::fs::read_to_string(p.root.join(MANIFEST)).unwrap()).unwrap();
        manifest["games"] = json!([
            { "id": "gender", "title": "El / la", "type": "sort", "deck": "games/decks/gender.json" },
            { "id": "gender", "title": "Again", "type": "sort", "deck": "games/decks/broken.json" },
            { "id": "broken", "title": "x", "type": "type", "deck": "games/decks/broken.json" },
            { "id": "big", "title": "x", "type": "type", "deck": "games/decks/big.json" },
            { "id": "gone", "title": "x", "type": "type", "deck": "games/decks/gone.json" },
            { "id": "escape", "title": "x", "type": "type", "deck": escape },
        ]);
        std::fs::write(p.root.join(MANIFEST), manifest.to_string()).unwrap();
        let roots = vec![p.root.clone()];
        let ask = |tutor: &str, game: &str| deck_answer(&roots, json!({ "tutor": tutor, "game": game }).to_string().as_bytes()).unwrap();

        let ok = ask("fernando", "gender");
        assert_eq!(ok["status"], "ok", "{ok}");
        assert_eq!(ok["deck"]["title"], "El / la", "the first game with an id wins");
        let why = |tutor: &str, game: &str| {
            let a = ask(tutor, game);
            assert_eq!(a["status"], "error", "{a}");
            a["message"].as_str().unwrap().to_string()
        };
        assert!(why("fernando", "broken").contains("isn't JSON"));
        assert!(why("fernando", "big").contains("KiB"));
        assert!(why("fernando", "gone").contains("no deck"));
        assert!(why("fernando", "escape").contains("isn't one the office reads"));
        assert!(why("fernando", "nope").contains("no game"));
        assert!(why("otto", "gender").contains("no tutor"));
        assert_eq!(deck_answer(&roots, b"not json"), Err(StatusCode::BAD_REQUEST));
        assert_eq!(deck_answer(&roots, "x".repeat(REQUEST_MAX + 1).as_bytes()), Err(StatusCode::PAYLOAD_TOO_LARGE));
    }

    #[test]
    fn file_paths_are_markdown_or_the_sheet() {
        for ok in ["lessons/2026/07-27.md", "exercises/0001-x/README.md", "notes.md", ".workbench/sheet.json"] {
            assert!(file_path_ok(ok), "{ok}");
        }
        for bad in ["../x.md", "lessons/../../x.md", "/etc/x.md", "C:/x.md", "a\\x.md", "x.txt", "state/srs.json", ".git/x.md", "a/.GIT/x.md", "", ".md", ".workbench/other.json"] {
            assert!(!file_path_ok(bad), "{bad}");
        }
    }

    #[test]
    fn files_are_read_from_the_project_only() {
        let p = project("fernando", "Fernando");
        let outside = project("otto", "Otto");
        std::fs::write(outside.root.join("secret.md"), "secret").unwrap();
        std::fs::create_dir_all(p.root.join("lessons")).unwrap();
        std::fs::write(p.root.join("lessons/a.md"), "# Lección ñ").unwrap();
        std::fs::write(p.root.join("lessons/big.md"), "a".repeat(FILE_MAX as usize + 1)).unwrap();
        std::fs::write(p.root.join(SHEET), r#"{"id":"s1"}"#).unwrap();
        let roots = vec![p.root.clone()];
        let ask = |tutor: &str, path: &str| file_answer(&roots, json!({ "tutor": tutor, "path": path }).to_string().as_bytes()).unwrap();
        let ok = ask("fernando", "lessons/a.md");
        assert_eq!(ok, json!({ "status": "ok", "text": "# Lección ñ" }));
        assert_eq!(ask("fernando", SHEET)["text"], r#"{"id":"s1"}"#);
        assert_eq!(ask("fernando", "lessons/gone.md"), json!({ "status": "none" }));
        assert!(ask("fernando", "lessons/big.md")["message"].as_str().unwrap().contains("KiB"));
        let escape = format!("../{}/secret.md", outside.root.file_name().unwrap().to_str().unwrap());
        assert!(ask("fernando", &escape)["message"].as_str().unwrap().contains("isn't a file the office reads"));
        assert!(ask("fernando", ".workbench/tutor.json")["message"].as_str().unwrap().contains("isn't a file"));
        assert!(ask("nope", "lessons/a.md")["message"].as_str().unwrap().contains("no tutor"));
        assert_eq!(file_answer(&roots, b"{}"), Err(StatusCode::BAD_REQUEST));
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 4)]
    async fn a_dashboard_comes_back_over_http() {
        let p = project("fernando", "Fernando");
        let tutors = Arc::new(Tutors::default());
        let roots = vec![p.root.clone()];
        let app = axum::Router::new().route(
            "/office/api/tutor/run",
            axum::routing::post(move |body: Bytes| async move { respond(&tutors, &roots, &body).await }),
        );
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("http://{}/office/api/tutor/run", listener.local_addr().unwrap());
        tokio::spawn(async move { axum::serve(listener, app).await });
        let client = reqwest::Client::new();
        let post = |body: String| client.post(&url).header("Content-Type", "application/json").body(body).send();

        let res = post(json!({ "tutor": "fernando", "command": "dashboard", "args": {} }).to_string()).await.unwrap();
        assert_eq!(res.status(), 200);
        assert_eq!(res.headers()["cache-control"], "no-store");
        let out: Value = serde_json::from_str(&res.text().await.unwrap()).unwrap();
        assert_eq!(out["status"], "ok", "{out}");
        assert_eq!(out["result"]["counters"][0]["label"], "cards due");

        assert_eq!(post("not json".into()).await.unwrap().status(), 400);
        assert_eq!(post("x".repeat(REQUEST_MAX + 1)).await.unwrap().status(), 413);
    }
}
