//! Project cards (step T2): a plugin with a `card` is drawn as a card of rows its
//! `status` command prints, refreshed on its own, with the plugin's actions as its
//! buttons. No project code lives here: the scripts are the project's own.
//!
//! - **Status** is data. The command prints JSON (rows of a label, a value and a
//!   state, the actions to offer, a note) on stdout, capped at [`MAX_OUTPUT`];
//!   strings are cut to a length and stripped of control characters, and the
//!   webview draws them as text. A slow command is stopped at the card's timeout,
//!   and that, a failed exit or output that isn't the format, shows as the card's
//!   error rather than as rows.
//! - **Preview.** An action with a `preview` never runs straight away. The preview
//!   command runs first with `WB_PREVIEW_ID` (a one-time id; the script may keep its
//!   plan under it) and prints the before/after list. Only the webview can confirm
//!   it ([`card_confirm`]), which runs the preview again with the same id and
//!   values: when the output differs (the state moved on, or the plugin file
//!   changed) the confirm is refused and a fresh preview is shown instead. A
//!   confirmed id is spent by the task spawn ([`take_confirmed`]), which runs the
//!   action with the values that were previewed and `WB_PREVIEW_ID` /
//!   `WB_PREVIEW_STATE` (the preview's `state`, such as an ETag for a conditional
//!   write).
//! - **Sessions** get the `plugin_card` tool ([`mcp_call`]): read the cards, or ask
//!   for an action. Asking opens the same preview in Workbench and waits for the
//!   user's click; a session has no way to confirm.

use std::collections::{BTreeMap, HashMap};
use std::io::Read;
use std::path::Path;
use std::sync::mpsc;
use std::sync::Mutex;
use std::time::{Duration, Instant};

use rand_core::{OsRng, RngCore};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use tauri::{AppHandle, Emitter, Manager};

use super::format::{Action, Plugin};
use super::{command_for, read, FILE};
use crate::notes::{notes_root, STALE};

/// The most a status or preview may print.
pub const MAX_OUTPUT: usize = 64 * 1024;
const MAX_ROWS: usize = 60;
const MAX_CHANGES: usize = 200;
const MAX_LABEL: usize = 80;
const MAX_VALUE: usize = 400;
const MAX_NOTE: usize = 1200;
/// How much of stderr a failure shows (its end, where the error usually is).
const STDERR_TAIL: usize = 600;
/// How long a preview may wait for its confirm.
const PREVIEW_TTL: Duration = Duration::from_secs(15 * 60);
/// How long a session's ask waits for the user.
const ASK_WAIT: Duration = Duration::from_secs(10 * 60);

/// The event a session's ask raises, with its [`Preview`].
pub const ASK_EVENT: &str = "card-ask";
/// The event an ask that ended without the webview raises (it timed out), with the id.
pub const ASK_ENDED_EVENT: &str = "card-ask-ended";

// --- what the scripts print ----------------------------------------------------------

#[derive(Serialize, Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
#[serde(rename_all = "lowercase")]
pub enum RowState {
    Info,
    Ok,
    Unknown,
    Warn,
    Bad,
}

impl RowState {
    fn parse(s: Option<&str>) -> Result<Self, String> {
        Ok(match s {
            None | Some("info") => RowState::Info,
            Some("ok") => RowState::Ok,
            Some("unknown") => RowState::Unknown,
            Some("warn") => RowState::Warn,
            Some("bad") => RowState::Bad,
            Some(other) => return Err(format!("state \"{other}\" isn't one of ok, warn, bad, unknown, info")),
        })
    }

    fn word(self) -> &'static str {
        match self {
            RowState::Info => "info",
            RowState::Ok => "ok",
            RowState::Unknown => "unknown",
            RowState::Warn => "warn",
            RowState::Bad => "bad",
        }
    }
}

#[derive(Serialize, Debug, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Row {
    pub label: String,
    pub value: String,
    pub state: RowState,
    pub hint: Option<String>,
}

/// A card's last status: its rows, or why there are none.
#[derive(Serialize, Debug, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct CardStatus {
    pub rows: Vec<Row>,
    /// The action ids to offer now; `None` offers them all.
    pub offer: Option<Vec<String>>,
    pub note: Option<String>,
    /// Slow, failed, or not the format: shown instead of the rows.
    pub error: Option<String>,
    /// When it ran (ms since the epoch) and how long it took.
    pub ran_at: i64,
    pub ms: u64,
}

#[derive(Serialize, Debug, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Change {
    pub label: String,
    pub before: String,
    pub after: String,
}

/// What a preview command printed.
#[derive(Serialize, Debug, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PreviewOut {
    pub changes: Vec<Change>,
    pub note: Option<String>,
    /// Why it can't go ahead (a name that is taken, say); confirm is off.
    pub refuse: Option<String>,
    /// Handed to the run as `WB_PREVIEW_STATE`; part of what must not change.
    pub state: Option<String>,
}

/// One line of text: control characters out, cut to `max` characters.
fn clean(s: &str, max: usize, keep_newlines: bool) -> String {
    let mut out: String = s
        .chars()
        .filter(|c| !c.is_control() || (keep_newlines && *c == '\n'))
        .take(max + 1)
        .collect();
    if out.chars().count() > max {
        out = out.chars().take(max.saturating_sub(1)).collect();
        out.push('…');
    }
    out
}

/// A JSON scalar as text (a number or a boolean is shown as written).
fn text(v: Option<&Value>) -> Option<String> {
    match v? {
        Value::String(s) => Some(s.clone()),
        Value::Number(n) => Some(n.to_string()),
        Value::Bool(b) => Some(b.to_string()),
        Value::Null => None,
        other => Some(other.to_string()),
    }
}

fn object(out: &str) -> Result<serde_json::Map<String, Value>, String> {
    match serde_json::from_str::<Value>(out.trim_start_matches('\u{feff}').trim()) {
        Ok(Value::Object(m)) => Ok(m),
        Ok(_) => Err("printed JSON, but not an object".into()),
        Err(e) => Err(format!("didn't print JSON ({e})")),
    }
}

/// What a status command printed.
#[derive(Debug, PartialEq)]
pub struct StatusOut {
    pub rows: Vec<Row>,
    pub offer: Option<Vec<String>>,
    pub note: Option<String>,
}

/// Read a status command's output: `{ "rows": [{label, value, state?, hint?}],
/// "offer"?: [action ids], "note"?: text }`.
pub fn parse_status(out: &str) -> Result<StatusOut, String> {
    let map = object(out)?;
    let items = match map.get("rows") {
        Some(Value::Array(a)) => a,
        Some(_) => return Err("\"rows\" isn't a list".into()),
        None => return Err("no \"rows\" in the output".into()),
    };
    let mut rows = Vec::new();
    for (i, item) in items.iter().take(MAX_ROWS).enumerate() {
        let Value::Object(r) = item else { return Err(format!("rows[{i}] isn't an object")) };
        let label = text(r.get("label")).ok_or(format!("rows[{i}] has no label"))?;
        let state = RowState::parse(r.get("state").and_then(Value::as_str)).map_err(|e| format!("rows[{i}]: {e}"))?;
        rows.push(Row {
            label: clean(&label, MAX_LABEL, false),
            value: clean(&text(r.get("value")).unwrap_or_default(), MAX_VALUE, false),
            state,
            hint: text(r.get("hint")).map(|h| clean(&h, MAX_VALUE, false)),
        });
    }
    let offer = match map.get("offer") {
        None | Some(Value::Null) => None,
        Some(Value::Array(a)) => Some(a.iter().filter_map(Value::as_str).map(str::to_string).collect()),
        Some(_) => return Err("\"offer\" isn't a list of action ids".into()),
    };
    let note = text(map.get("note")).map(|n| clean(&n, MAX_NOTE, true));
    Ok(StatusOut { rows, offer, note })
}

/// Read a preview command's output: `{ "changes": [{label, before, after}],
/// "note"?, "refuse"?, "state"? }`.
pub fn parse_preview(out: &str) -> Result<PreviewOut, String> {
    let map = object(out)?;
    let items = match map.get("changes") {
        Some(Value::Array(a)) => a.as_slice(),
        Some(_) => return Err("\"changes\" isn't a list".into()),
        None if map.contains_key("refuse") => &[],
        None => return Err("no \"changes\" in the output".into()),
    };
    if items.len() > MAX_CHANGES {
        return Err(format!("{} changes; a preview shows at most {MAX_CHANGES}", items.len()));
    }
    let mut changes = Vec::new();
    for (i, item) in items.iter().enumerate() {
        let Value::Object(c) = item else { return Err(format!("changes[{i}] isn't an object")) };
        let label = text(c.get("label")).ok_or(format!("changes[{i}] has no label"))?;
        changes.push(Change {
            label: clean(&label, MAX_LABEL, false),
            before: clean(&text(c.get("before")).unwrap_or_default(), MAX_VALUE, false),
            after: clean(&text(c.get("after")).unwrap_or_default(), MAX_VALUE, false),
        });
    }
    Ok(PreviewOut {
        changes,
        note: text(map.get("note")).map(|n| clean(&n, MAX_NOTE, true)),
        refuse: text(map.get("refuse")).map(|r| clean(&r, MAX_NOTE, true)),
        state: text(map.get("state")).map(|s| clean(&s, MAX_VALUE, false)),
    })
}

/// What a confirm compares: the whole parsed preview.
fn digest(out: &PreviewOut) -> String {
    let mut h = Sha256::new();
    h.update(serde_json::to_vec(out).unwrap_or_default());
    h.finalize().iter().take(16).map(|b| format!("{b:02x}")).collect()
}

// --- running a command for its output ------------------------------------------------

/// Run `argv` (already wrapped for its interpreter) and return its stdout, stopped at
/// `timeout`. A failed exit is an error with the end of stderr. The command never
/// gets a window or stdin.
pub fn run_captured(argv: &[String], cwd: &Path, env: &[(String, String)], timeout: Duration) -> Result<String, String> {
    let mut cmd = std::process::Command::new(&argv[0]);
    cmd.args(&argv[1..])
        .current_dir(cwd)
        // Our side reads UTF-8; a Windows Python would print in the console's code page.
        .env("PYTHONIOENCODING", "utf-8")
        .envs(env.iter().map(|(k, v)| (k, v)))
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::piped());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    let mut child = cmd.spawn().map_err(|e| format!("couldn't start {}: {e}", argv[0]))?;
    // Each pipe is read on its own thread, to the end (past the cap it's dropped), so
    // a chatty command never blocks on a full pipe. They answer on channels: a
    // grandchild still holding a pipe after a timeout mustn't hang us.
    let read_pipe = |mut pipe: Box<dyn Read + Send>, keep_end: bool, cap: usize| {
        let (tx, rx) = mpsc::channel::<(Vec<u8>, bool)>();
        std::thread::spawn(move || {
            let mut kept = Vec::new();
            let mut over = false;
            let mut buf = [0u8; 8192];
            while let Ok(n) = pipe.read(&mut buf) {
                if n == 0 {
                    break;
                }
                kept.extend_from_slice(&buf[..n]);
                if kept.len() > cap {
                    over = true;
                    if keep_end {
                        kept.drain(..kept.len() - cap);
                    } else {
                        kept.truncate(cap);
                    }
                }
            }
            let _ = tx.send((kept, over));
        });
        rx
    };
    let out_rx = read_pipe(Box::new(child.stdout.take().expect("piped")), false, MAX_OUTPUT);
    let err_rx = read_pipe(Box::new(child.stderr.take().expect("piped")), true, STDERR_TAIL);

    let start = Instant::now();
    let status = loop {
        if let Some(s) = child.try_wait().map_err(|e| e.to_string())? {
            break s;
        }
        if start.elapsed() >= timeout {
            let _ = child.kill();
            let _ = child.wait();
            return Err(format!("didn't answer in {} s and was stopped", timeout.as_secs()));
        }
        std::thread::sleep(Duration::from_millis(20));
    };
    let grace = Duration::from_secs(2);
    let (out, over) = out_rx.recv_timeout(grace).unwrap_or_default();
    let (err, _) = err_rx.recv_timeout(grace).unwrap_or_default();
    if !status.success() {
        let tail = String::from_utf8_lossy(&err);
        let tail = clean(tail.trim(), STDERR_TAIL, true);
        let code = status.code().map_or("was stopped".to_string(), |c| format!("exited {c}"));
        return Err(if tail.is_empty() { code } else { format!("{code}: {tail}") });
    }
    if over {
        return Err(format!("printed over {} KB", MAX_OUTPUT / 1024));
    }
    Ok(String::from_utf8_lossy(&out).into_owned())
}

fn now_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

fn new_id() -> String {
    let mut bytes = [0u8; 16];
    OsRng.fill_bytes(&mut bytes);
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

// --- previews waiting for their confirm ----------------------------------------------

/// A preview as the webview shows it.
#[derive(Serialize, Debug, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Preview {
    pub id: String,
    pub project_id: String,
    pub plugin_id: String,
    pub action_id: String,
    /// "plugin: action", for the dialog's title.
    pub title: String,
    #[serde(flatten)]
    pub out: PreviewOut,
    /// The session that asked, by its title; `None` when the user did.
    pub asked_by: Option<String>,
}

/// How a session's ask ended.
#[derive(Debug, Clone, PartialEq)]
pub enum Answer {
    /// Confirmed, and the run was handed to its task panel.
    Started,
    /// Confirmed, but the run couldn't be prepared.
    Failed(String),
    Declined,
}

pub struct Pending {
    pub preview: Preview,
    /// The plugin file's revision the preview was made from.
    revision: Option<String>,
    values: HashMap<String, String>,
    digest: String,
    made: Instant,
    confirmed: bool,
    waiter: Option<mpsc::Sender<Answer>>,
}

/// The previews waiting for a confirm, by id. Plain data, so the rules are tested
/// without a window.
#[derive(Default)]
pub struct Previews {
    by_id: HashMap<String, Pending>,
}

impl Previews {
    fn sweep(&mut self, now: Instant) {
        self.by_id.retain(|_, p| {
            let keep = now.duration_since(p.made) < PREVIEW_TTL;
            if !keep {
                if let Some(w) = p.waiter.take() {
                    let _ = w.send(Answer::Declined);
                }
            }
            keep
        });
    }

    fn insert(&mut self, pending: Pending) {
        self.sweep(Instant::now());
        self.by_id.insert(pending.preview.id.clone(), pending);
    }

    /// Spend a confirmed preview for the run it was made for.
    pub fn take_confirmed(&mut self, id: &str, project: &str, plugin: &str, action: &str) -> Result<Pending, String> {
        self.sweep(Instant::now());
        let p = self.by_id.get(id).ok_or("this preview has expired or was already used; preview it again")?;
        let pv = &p.preview;
        if pv.project_id != project || pv.plugin_id != plugin || pv.action_id != action {
            return Err("this preview was made for another action".into());
        }
        if !p.confirmed {
            return Err("this preview hasn't been confirmed in Workbench".into());
        }
        Ok(self.by_id.remove(id).expect("found above"))
    }

    /// Drop a preview (cancelled, or replaced), telling its session.
    fn cancel(&mut self, id: &str) -> Option<Pending> {
        let mut p = self.by_id.remove(id)?;
        if let Some(w) = p.waiter.take() {
            let _ = w.send(Answer::Declined);
        }
        Some(p)
    }

    /// Previews sessions asked for that nobody has answered yet.
    fn asked(&self) -> Vec<Preview> {
        let mut out: Vec<(&Instant, Preview)> = self
            .by_id
            .values()
            .filter(|p| p.waiter.is_some() && !p.confirmed)
            .map(|p| (&p.made, p.preview.clone()))
            .collect();
        out.sort_by_key(|(made, _)| **made);
        out.into_iter().map(|(_, p)| p).collect()
    }
}

/// Cards' shared state: the last status of each card, and the open previews.
#[derive(Default)]
pub struct CardState {
    last: Mutex<HashMap<(String, String), CardStatus>>,
    pub previews: Mutex<Previews>,
}

// --- the operations ------------------------------------------------------------------

/// A project's plugin, as the file says now; errors when it has no card.
fn card_plugin(app: &AppHandle, project_id: &str, plugin_id: &str) -> Result<(Plugin, Option<String>), String> {
    let view = read(&notes_root(app)?, project_id)?;
    let file = view.file.ok_or_else(|| format!("{FILE} has problems; fix them first"))?;
    let plugin = file
        .plugins
        .into_iter()
        .find(|p| p.id == plugin_id)
        .ok_or_else(|| format!("{FILE} has no plugin \"{plugin_id}\""))?;
    Ok((plugin, view.revision))
}

fn find_action<'a>(plugin: &'a Plugin, action_id: &str) -> Result<&'a Action, String> {
    plugin
        .actions
        .iter()
        .find(|a| a.id == action_id)
        .ok_or_else(|| format!("plugin \"{}\" has no action \"{action_id}\"", plugin.id))
}

fn title(plugin: &Plugin, action: &Action) -> String {
    format!("{}: {}", plugin.label.as_deref().unwrap_or(&plugin.id), action.label)
}

/// Run a card's status now and keep it as the card's last.
pub fn status(app: &AppHandle, project_id: &str, plugin_id: &str) -> Result<CardStatus, String> {
    let (plugin, _) = card_plugin(app, project_id, plugin_id)?;
    let card = plugin.card.as_ref().ok_or_else(|| format!("plugin \"{plugin_id}\" has no card"))?;
    let start = Instant::now();
    // The status is the card's own argv with the plugin's shape: no control values.
    let shell = Action {
        id: "status".into(),
        label: "status".into(),
        run: card.status.clone(),
        cwd: None,
        env: BTreeMap::new(),
        confirm: None,
        long: false,
        preview: None,
    };
    let result = command_for(app, project_id, &plugin, &shell, &HashMap::new())
        .and_then(|c| run_captured(&c.argv, &c.cwd, &c.env, Duration::from_secs(card.timeout)))
        .and_then(|out| parse_status(&out));
    let ms = start.elapsed().as_millis() as u64;
    let status = match result {
        Ok(StatusOut { rows, offer, note }) => CardStatus { rows, offer, note, error: None, ran_at: now_ms(), ms },
        Err(e) => CardStatus { rows: Vec::new(), offer: None, note: None, error: Some(e), ran_at: now_ms(), ms },
    };
    if let Some(state) = app.try_state::<CardState>() {
        state.last.lock().unwrap().insert((project_id.into(), plugin_id.into()), status.clone());
    }
    Ok(status)
}

/// Run an action's preview under `id` and parse it.
fn run_preview(
    app: &AppHandle,
    project_id: &str,
    plugin: &Plugin,
    action: &Action,
    values: &HashMap<String, String>,
    id: &str,
) -> Result<PreviewOut, String> {
    let argv = action.preview.as_ref().ok_or_else(|| format!("\"{}\" has no preview", action.label))?;
    let timeout = Duration::from_secs(plugin.card.as_ref().map_or(super::format::TIMEOUT_DEFAULT, |c| c.timeout));
    let mut cmd = command_for(app, project_id, plugin, &action.with_run(argv), values)?;
    cmd.env.push(("WB_PREVIEW_ID".into(), id.into()));
    let out = run_captured(&cmd.argv, &cmd.cwd, &cmd.env, timeout).map_err(|e| format!("the preview {e}"))?;
    parse_preview(&out).map_err(|e| format!("the preview {e}"))
}

/// Make a preview and keep it waiting for its confirm.
pub fn preview(
    app: &AppHandle,
    project_id: &str,
    plugin_id: &str,
    action_id: &str,
    values: HashMap<String, String>,
    asked_by: Option<String>,
    waiter: Option<mpsc::Sender<Answer>>,
) -> Result<Preview, String> {
    let (plugin, revision) = card_plugin(app, project_id, plugin_id)?;
    let action = find_action(&plugin, action_id)?;
    let id = new_id();
    let out = run_preview(app, project_id, &plugin, action, &values, &id)?;
    let preview = Preview {
        id: id.clone(),
        project_id: project_id.into(),
        plugin_id: plugin_id.into(),
        action_id: action_id.into(),
        title: title(&plugin, action),
        out,
        asked_by,
    };
    let state = app.state::<CardState>();
    state.previews.lock().unwrap().insert(Pending {
        digest: digest(&preview.out),
        preview: preview.clone(),
        revision,
        values,
        made: Instant::now(),
        confirmed: false,
        waiter,
    });
    Ok(preview)
}

/// What a confirm came to: `ok`, or refused with a fresh preview to show instead.
#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Confirmed {
    ok: bool,
    /// Why it was refused.
    reason: Option<String>,
    /// The preview made again, when the state had moved on.
    preview: Option<Preview>,
}

/// Confirm preview `id`: the user's click, from the webview only. The preview runs
/// again with the same id and values; the confirm stands only when it prints the
/// same and the plugin file hasn't changed.
pub fn confirm(app: &AppHandle, id: &str) -> Result<Confirmed, String> {
    let state = app.state::<CardState>();
    let (pv, values, revision, digest_then) = {
        let mut previews = state.previews.lock().unwrap();
        previews.sweep(Instant::now());
        let p = previews.by_id.get(id).ok_or("this preview has expired; preview it again")?;
        if p.preview.out.refuse.is_some() {
            return Err("this preview says it can't go ahead".into());
        }
        (p.preview.clone(), p.values.clone(), p.revision.clone(), p.digest.clone())
    };
    let again = card_plugin(app, &pv.project_id, &pv.plugin_id).and_then(|(plugin, rev)| {
        if rev != revision {
            return Err(format!("{STALE} {FILE} changed since this was shown"));
        }
        let action = find_action(&plugin, &pv.action_id)?;
        run_preview(app, &pv.project_id, &plugin, action, &values, id)
    });
    let same = matches!(&again, Ok(out) if digest(out) == digest_then);
    if same {
        let mut previews = state.previews.lock().unwrap();
        let p = previews.by_id.get_mut(id).ok_or("this preview has expired; preview it again")?;
        p.confirmed = true;
        return Ok(Confirmed { ok: true, reason: None, preview: None });
    }
    // Moved on: this one is spent, and a fresh one (with the same session waiting,
    // if one asked) is shown in its place.
    let waiter = state.previews.lock().unwrap().by_id.remove(id).and_then(|mut p| p.waiter.take());
    let reason = match &again {
        Err(e) => e.strip_prefix(STALE).map_or(e.clone(), |r| r.trim().to_string()),
        Ok(_) => "it changed since it was shown".to_string(),
    };
    match preview(app, &pv.project_id, &pv.plugin_id, &pv.action_id, values, pv.asked_by.clone(), waiter.clone()) {
        Ok(fresh) => Ok(Confirmed { ok: false, reason: Some(reason), preview: Some(fresh) }),
        Err(e) => {
            if let Some(w) = waiter {
                let _ = w.send(Answer::Failed(e.clone()));
            }
            Err(format!("{reason}, and previewing it again failed: {e}"))
        }
    }
}

/// A confirmed preview, spent on its run.
pub struct Spent {
    /// The values that were previewed.
    pub values: HashMap<String, String>,
    /// `WB_PREVIEW_ID`, and `WB_PREVIEW_STATE` when the preview gave one.
    pub env: Vec<(String, String)>,
    /// The session that asked, to hear how preparing the run went.
    pub waiter: Option<mpsc::Sender<Answer>>,
}

/// The run a confirmed preview was for: spend it.
pub fn take_confirmed(app: &AppHandle, id: &str, project: &str, plugin: &str, action: &str) -> Result<Spent, String> {
    let state = app.state::<CardState>();
    let mut p = state.previews.lock().unwrap().take_confirmed(id, project, plugin, action)?;
    let mut env = vec![("WB_PREVIEW_ID".to_string(), id.to_string())];
    if let Some(s) = &p.preview.out.state {
        env.push(("WB_PREVIEW_STATE".to_string(), s.clone()));
    }
    Ok(Spent { values: p.values, env, waiter: p.waiter.take() })
}

// --- commands ------------------------------------------------------------------------

#[tauri::command]
pub async fn card_status(app: AppHandle, project_id: String, plugin_id: String) -> Result<CardStatus, String> {
    tauri::async_runtime::spawn_blocking(move || status(&app, &project_id, &plugin_id))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn card_preview(
    app: AppHandle,
    project_id: String,
    plugin_id: String,
    action_id: String,
    values: HashMap<String, String>,
) -> Result<Preview, String> {
    tauri::async_runtime::spawn_blocking(move || preview(&app, &project_id, &plugin_id, &action_id, values, None, None))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn card_confirm(app: AppHandle, preview_id: String) -> Result<Confirmed, String> {
    tauri::async_runtime::spawn_blocking(move || confirm(&app, &preview_id))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub fn card_cancel(state: tauri::State<'_, CardState>, preview_id: String) {
    state.previews.lock().unwrap().cancel(&preview_id);
}

/// Previews sessions asked for that are still waiting (after a reload, say).
#[tauri::command]
pub fn card_asked(state: tauri::State<'_, CardState>) -> Vec<Preview> {
    state.previews.lock().unwrap().asked()
}

// --- the session tool ----------------------------------------------------------------

pub fn tool() -> Value {
    json!({
        "name": "plugin_card",
        "description": "Read this project's cards in Workbench (status rows its own scripts print, such as versions, what's uploaded, what's running), or ask for one of a card's actions. Asking shows the user the action's before/after preview in Workbench and waits for their click: you can't confirm it yourself. Read the card again after an action to see the new state.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "ask": {
                    "type": "string",
                    "description": "An action's id to ask for (as listed when reading). Leave it out to read the cards."
                },
                "card": {
                    "type": "string",
                    "description": "The card's id; needed to ask when the project has more than one."
                },
                "fresh": {
                    "type": "boolean",
                    "description": "Read the status now instead of the last one shown."
                }
            }
        }
    })
}

#[derive(Deserialize, Default)]
struct Args {
    ask: Option<String>,
    card: Option<String>,
    #[serde(default)]
    fresh: bool,
}

/// The `plugin_card` call of session `instance_id`: the result's text and whether
/// it's an error. Blocks while an ask waits for the user.
pub fn mcp_call(app: &AppHandle, instance_id: &str, args: &Value) -> (String, bool) {
    let args: Args = serde_json::from_value(args.clone()).unwrap_or_default();
    let who = {
        let db = app.state::<crate::db::Db>();
        let conn = db.conn.lock().unwrap();
        conn.query_row("SELECT project_id, title FROM instances WHERE id = ?1", [instance_id], |r| {
            Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?))
        })
    };
    let Ok((project_id, session)) = who else {
        return ("This session isn't one of Workbench's projects.".into(), true);
    };
    let cards: Vec<Plugin> = match notes_root(app).and_then(|root| read(&root, &project_id)) {
        Ok(view) => match view.file {
            Some(f) => f.plugins.into_iter().filter(|p| p.card.is_some()).collect(),
            None if view.problems.is_empty() => Vec::new(),
            None => return (format!("The project's {FILE} has problems; the user has to fix them first."), true),
        },
        Err(e) => return (e, true),
    };
    if cards.is_empty() {
        return ("This project has no card.".into(), false);
    }
    let chosen: Vec<&Plugin> = match &args.card {
        Some(id) => match cards.iter().find(|p| &p.id == id) {
            Some(p) => vec![p],
            None => {
                let ids: Vec<&str> = cards.iter().map(|p| p.id.as_str()).collect();
                return (format!("No card \"{id}\". The cards: {}.", ids.join(", ")), true);
            }
        },
        None => cards.iter().collect(),
    };
    match &args.ask {
        None => (chosen.iter().map(|p| describe(app, &project_id, p, args.fresh)).collect::<Vec<_>>().join("\n\n"), false),
        Some(action_id) => {
            let [plugin] = chosen.as_slice() else {
                return ("Say which card with \"card\": this project has more than one.".into(), true);
            };
            ask(app, &project_id, plugin, action_id, &session)
        }
    }
}

/// A card as text: its rows (the last status, or a fresh one when that's old or
/// asked for) and its actions.
fn describe(app: &AppHandle, project_id: &str, plugin: &Plugin, fresh: bool) -> String {
    let card = plugin.card.as_ref().expect("cards only");
    let key = (project_id.to_string(), plugin.id.clone());
    let cached = app.state::<CardState>().last.lock().unwrap().get(&key).cloned();
    let max_age = card.refresh.max(super::format::REFRESH_MIN) as i64 * 1000;
    let status = match cached {
        Some(s) if !fresh && now_ms() - s.ran_at <= max_age => s,
        _ => match status(app, project_id, &plugin.id) {
            Ok(s) => s,
            Err(e) => return format!("Card \"{}\": {e}", plugin.id),
        },
    };
    let name = plugin.label.as_deref().unwrap_or(&plugin.id);
    let age = (now_ms() - status.ran_at).max(0) / 1000;
    let mut out = format!("Card \"{name}\" (id {}), checked {age} s ago:", plugin.id);
    if let Some(e) = &status.error {
        out.push_str(&format!("\nThe status command failed: {e}"));
    }
    for r in &status.rows {
        out.push_str(&format!("\n- {}: {} [{}]", r.label, r.value, r.state.word()));
        if let Some(h) = &r.hint {
            out.push_str(&format!(" ({h})"));
        }
    }
    if let Some(n) = &status.note {
        out.push_str(&format!("\n{n}"));
    }
    if !plugin.actions.is_empty() {
        let list: Vec<String> = plugin
            .actions
            .iter()
            .map(|a| {
                let offered = status.offer.as_ref().is_none_or(|o| o.contains(&a.id));
                let how = match (offered, a.preview.is_some()) {
                    (false, _) => "not offered now",
                    (true, true) => "can be asked for",
                    (true, false) => "the user runs it from the card",
                };
                format!("{} \"{}\" ({how})", a.id, a.label)
            })
            .collect();
        out.push_str(&format!("\nActions: {}.", list.join(", ")));
    }
    out
}

/// Ask for an action: show its preview to the user and wait for the answer.
fn ask(app: &AppHandle, project_id: &str, plugin: &Plugin, action_id: &str, session: &str) -> (String, bool) {
    let Some(action) = plugin.actions.iter().find(|a| a.id == action_id) else {
        let ids: Vec<&str> = plugin.actions.iter().map(|a| a.id.as_str()).collect();
        return (format!("Card \"{}\" has no action \"{action_id}\". Its actions: {}.", plugin.id, ids.join(", ")), true);
    };
    if action.preview.is_none() {
        return (format!("\"{}\" has no preview, so only the user can run it, from the card.", action.label), true);
    }
    let (tx, rx) = mpsc::channel();
    let pv = match preview(app, project_id, &plugin.id, action_id, HashMap::new(), Some(session.to_string()), Some(tx)) {
        Ok(p) => p,
        Err(e) => return (format!("Couldn't preview \"{}\": {e}", action.label), true),
    };
    if let Some(r) = &pv.out.refuse {
        app.state::<CardState>().previews.lock().unwrap().cancel(&pv.id);
        return (format!("\"{}\" can't go ahead: {r}", action.label), true);
    }
    if pv.out.changes.is_empty() {
        app.state::<CardState>().previews.lock().unwrap().cancel(&pv.id);
        return (format!("\"{}\" has nothing to change.", action.label), false);
    }
    let _ = app.emit(ASK_EVENT, &pv);
    let changes: Vec<String> = pv.out.changes.iter().map(|c| format!("{}: {} → {}", c.label, c.before, c.after)).collect();
    let shown = format!("Shown to the user:\n{}", changes.join("\n"));
    match rx.recv_timeout(ASK_WAIT) {
        Ok(Answer::Started) => (
            format!("{shown}\nThe user confirmed. It's running in Workbench's task panel \"{}\"; read the card again once it's done.", pv.title),
            false,
        ),
        Ok(Answer::Failed(e)) => (format!("{shown}\nThe user confirmed, but it couldn't start: {e}"), true),
        Ok(Answer::Declined) | Err(mpsc::RecvTimeoutError::Disconnected) => (format!("{shown}\nThe user cancelled it."), false),
        Err(mpsc::RecvTimeoutError::Timeout) => {
            // Withdraw whichever preview now stands for this ask (a stale confirm
            // replaces it with a fresh id).
            let state = app.state::<CardState>();
            let mut previews = state.previews.lock().unwrap();
            let ids: Vec<String> = previews
                .by_id
                .iter()
                .filter(|(_, p)| p.preview.asked_by.as_deref() == Some(session) && p.preview.action_id == action_id)
                .map(|(id, _)| id.clone())
                .collect();
            for id in ids {
                previews.cancel(&id);
                let _ = app.emit(ASK_ENDED_EVENT, json!({ "id": id }));
            }
            (format!("{shown}\nNo answer in {} minutes; the preview was withdrawn.", ASK_WAIT.as_secs() / 60), false)
        }
    }
}

#[cfg(test)]
mod tests;
