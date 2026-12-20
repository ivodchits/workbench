//! One-shot calls on the subscription (efficiency plan S1): a summary, an autopilot
//! review, a Haiku primitive, answered by a headless `claude -p` on your
//! subscription instead of the API.
//!
//! A process per model is kept warm and reused: each call is one user message
//! (the call's instructions and input, put together by the webview: text, or
//! content blocks when there's an image), and after its
//! `result` a `/clear` starts a fresh conversation, so nothing of one call reaches
//! the next and no call waits for a start-up. Up to [`MAX_PER_MODEL`] run at once;
//! another call waits for one to be free. A process idle for [`IDLE`] is stopped.
//!
//! The process is no session of yours, as the subscription brain's isn't
//! ([`super::subscription_brain`]): no `WORKBENCH_INSTANCE_ID`, no `ANTHROPIC_*`
//! variables, no settings files, no CLAUDE.md or memory, no tools, and no session
//! kept on disk. Its `rate_limit_event`s feed the usage meter, and each answer is
//! priced as the API would have priced it into the subscription ledger, under the
//! call's purpose.

use std::collections::HashMap;
use std::io::{BufRead, BufReader};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::mpsc::{self, Receiver, RecvTimeoutError};
use std::sync::{Arc, Condvar, Mutex, OnceLock};
use std::thread;
use std::time::{Duration, Instant};

use serde::Serialize;
use serde_json::{json, Value};
use tauri::{AppHandle, Manager};

use super::headless::write_line;
use super::usage::{cost_usd, Usage};
use super::Assistant;

/// Headless, stream-json both ways, no tools, no MCP servers, no settings files,
/// nothing kept on disk.
const ARGS: [&str; 15] = [
    "-p",
    "--input-format",
    "stream-json",
    "--output-format",
    "stream-json",
    "--verbose",
    "--tools",
    "",
    "--strict-mcp-config",
    "--setting-sources",
    "",
    "--no-session-persistence",
    "--effort",
    "low",
    "--model",
];
/// Every call's instructions come in its message; this only says so.
const SYSTEM: &str = "You answer one request at a time, with no tools. Each message gives your instructions and the input they apply to. Follow the instructions exactly and reply with only what they ask for.";
/// The models a call runs on, as Claude Code's aliases.
const MODELS: [&str; 3] = ["haiku", "sonnet", "opus"];
/// Processes a model may have at once; a call past them waits for one.
pub const MAX_PER_MODEL: usize = 2;
/// A process idle this long is stopped; the next call starts one again.
pub const IDLE: Duration = Duration::from_secs(10 * 60);
/// A call that hasn't answered in this long fails (and its process goes).
const CALL_TIMEOUT: Duration = Duration::from_secs(300);
/// `/clear` answers at once; one that doesn't means the process is stuck.
const CLEAR_TIMEOUT: Duration = Duration::from_secs(30);
/// How often idle processes are looked over.
const REAP_EVERY: Duration = Duration::from_secs(60);
const STDERR_KEEP: usize = 20;
/// The folder, in the app's data folder, the processes run in.
const DIR: &str = "oneshot";

/// One process's stream-json: what's written to it and what it says.
pub trait Line: Send {
    fn send(&mut self, msg: &Value) -> Result<(), String>;
    /// The next message, waiting at most `timeout`.
    fn recv(&mut self, timeout: Duration) -> Result<Value, String>;
    fn kill(&mut self);
}

struct Proc {
    line: Box<dyn Line>,
    /// The API model id it says it runs (its `init`), for the price.
    model: String,
    idle_since: Instant,
}

#[derive(Default)]
struct State {
    idle: HashMap<String, Vec<Proc>>,
    /// Processes running per model, idle or answering.
    live: HashMap<String, usize>,
}

/// Tauri-managed (in an `Arc`): the warm processes.
#[derive(Default)]
pub struct OneShotPool {
    state: Mutex<State>,
    freed: Condvar,
}

/// A call's answer.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Answer {
    pub text: String,
    pub model: String,
    /// What the API would have charged for it.
    pub api_usd: f64,
    /// The `result`'s usage, in the API's shape.
    pub usage: Value,
}

type Spawn<'a> = &'a dyn Fn(&str) -> Result<Box<dyn Line>, String>;

impl OneShotPool {
    fn acquire(&self, alias: &str, spawn: Spawn) -> Result<Proc, String> {
        let mut s = self.state.lock().unwrap();
        loop {
            if let Some(p) = s.idle.get_mut(alias).and_then(Vec::pop) {
                return Ok(p);
            }
            let live = s.live.entry(alias.to_string()).or_default();
            if *live < MAX_PER_MODEL {
                *live += 1;
                drop(s);
                return match spawn(alias) {
                    Ok(line) => Ok(Proc { line, model: String::new(), idle_since: Instant::now() }),
                    Err(e) => {
                        self.gone(alias);
                        Err(e)
                    }
                };
            }
            s = self.freed.wait(s).unwrap();
        }
    }

    fn release(&self, alias: &str, mut p: Proc) {
        p.idle_since = Instant::now();
        self.state.lock().unwrap().idle.entry(alias.to_string()).or_default().push(p);
        self.freed.notify_one();
    }

    fn discard(&self, alias: &str, mut p: Proc) {
        p.line.kill();
        self.gone(alias);
    }

    fn gone(&self, alias: &str) {
        if let Some(n) = self.state.lock().unwrap().live.get_mut(alias) {
            *n = n.saturating_sub(1);
        }
        self.freed.notify_one();
    }

    /// One call: `content` (a user message's) to a process of model `alias`, its
    /// answer back, and the process cleared for the next. `heard` sees every message
    /// it says.
    pub fn run(&self, alias: &str, content: &Value, spawn: Spawn, heard: &dyn Fn(&Value)) -> Result<Answer, String> {
        let mut p = self.acquire(alias, spawn)?;
        let answer = match exchange(&mut p, content, CALL_TIMEOUT, heard) {
            Ok(a) => a,
            Err(e) => {
                self.discard(alias, p);
                return Err(e);
            }
        };
        let fresh = exchange(&mut p, &json!("/clear"), CLEAR_TIMEOUT, heard);
        if fresh.is_ok() {
            self.release(alias, p);
        } else {
            self.discard(alias, p);
        }
        Ok(answer)
    }

    /// Stop the processes idle for `idle` or longer.
    pub fn reap(&self, idle: Duration) {
        let old: Vec<(String, Proc)> = {
            let mut s = self.state.lock().unwrap();
            let mut out = Vec::new();
            for (alias, procs) in s.idle.iter_mut() {
                let (stale, keep): (Vec<Proc>, Vec<Proc>) = procs.drain(..).partition(|p| p.idle_since.elapsed() >= idle);
                *procs = keep;
                out.extend(stale.into_iter().map(|p| (alias.clone(), p)));
            }
            out
        };
        for (alias, p) in old {
            self.discard(&alias, p);
        }
    }

    /// Stop every idle process (the app is quitting). One answering ends with it.
    pub fn stop_all(&self) {
        self.reap(Duration::ZERO);
    }

    #[cfg(test)]
    fn live(&self, alias: &str) -> usize {
        self.state.lock().unwrap().live.get(alias).copied().unwrap_or(0)
    }
}

/// Send `content` and read until its `result`.
fn exchange(p: &mut Proc, content: &Value, timeout: Duration, heard: &dyn Fn(&Value)) -> Result<Answer, String> {
    p.line.send(&json!({ "type": "user", "message": { "role": "user", "content": content } }))?;
    let deadline = Instant::now() + timeout;
    loop {
        let left = deadline.saturating_duration_since(Instant::now());
        if left.is_zero() {
            return Err(format!("the subscription didn't answer in {} s", timeout.as_secs()));
        }
        let msg = p.line.recv(left)?;
        heard(&msg);
        match msg.get("type").and_then(Value::as_str) {
            Some("system") => {
                if let Some(m) = msg.get("model").and_then(Value::as_str) {
                    p.model = m.to_string();
                }
            }
            Some("result") => return answer_of(&p.model, &msg),
            _ => {}
        }
    }
}

/// A `result` as an answer, or the error it reports.
fn answer_of(model: &str, result: &Value) -> Result<Answer, String> {
    let text = result.get("result").and_then(Value::as_str).unwrap_or("").to_string();
    let failed = result.get("is_error").and_then(Value::as_bool).unwrap_or(false) || result.get("subtype").and_then(Value::as_str) != Some("success");
    if failed {
        let why = if text.is_empty() { result.get("subtype").and_then(Value::as_str).unwrap_or("an error").to_string() } else { text };
        return Err(format!("the subscription call failed: {why}"));
    }
    let raw = result.get("usage").cloned().unwrap_or_else(|| json!({}));
    let mut usage = Usage::default();
    usage.merge(&raw);
    Ok(Answer { text, model: model.to_string(), api_usd: cost_usd(model, &usage), usage: raw })
}

/// Claude Code's alias for an API model id (`claude-haiku-5-5` → `haiku`).
pub fn alias_of(model: &str) -> Result<&'static str, String> {
    MODELS
        .iter()
        .find(|a| model == **a || model.starts_with(&format!("claude-{a}")))
        .copied()
        .ok_or_else(|| format!("no subscription model for {model}"))
}

/// A purpose as the ledger keeps it: a short `[a-z0-9_-]` label.
fn label(purpose: &str) -> String {
    let p: String = purpose.trim().to_ascii_lowercase().chars().filter(|c| c.is_ascii_alphanumeric() || *c == '-' || *c == '_').take(40).collect();
    if p.is_empty() {
        "other".into()
    } else {
        p
    }
}

/// A real process: `claude -p` for `alias`, in `cwd`.
struct Claude {
    stdin: ChildStdin,
    child: Child,
    lines: Receiver<Value>,
    stderr: Arc<Mutex<Vec<String>>>,
}

impl Line for Claude {
    fn send(&mut self, msg: &Value) -> Result<(), String> {
        write_line(&mut self.stdin, msg)
    }

    fn recv(&mut self, timeout: Duration) -> Result<Value, String> {
        match self.lines.recv_timeout(timeout) {
            Ok(v) => Ok(v),
            Err(RecvTimeoutError::Timeout) => Err(format!("the subscription didn't answer in {} s", timeout.as_secs())),
            Err(RecvTimeoutError::Disconnected) => {
                let tail = self.stderr.lock().unwrap().join("\n");
                Err(if tail.is_empty() { "claude stopped".into() } else { format!("claude stopped: {tail}") })
            }
        }
    }

    fn kill(&mut self) {
        crate::pty::kill_tree(self.child.id());
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

fn spawn_claude(alias: &str, cwd: &Path) -> Result<Box<dyn Line>, String> {
    let launcher = crate::pty::claude_launcher()?;
    let mut cmd = Command::new(&launcher[0]);
    cmd.args(&launcher[1..])
        .args(ARGS)
        .arg(alias)
        .args(["--system-prompt", SYSTEM])
        .current_dir(cwd)
        .env_remove(crate::hooks::install::INSTANCE_ENV)
        .env("CLAUDE_CODE_DISABLE_CLAUDE_MDS", "1")
        .env("CLAUDE_CODE_DISABLE_AUTO_MEMORY", "1")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    for (k, _) in std::env::vars_os() {
        if k.to_string_lossy().to_ascii_uppercase().starts_with("ANTHROPIC_") {
            cmd.env_remove(k);
        }
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    let mut child = cmd.spawn().map_err(|e| format!("claude couldn't be started: {e}"))?;
    let stdin = child.stdin.take().ok_or("no stdin")?;
    let stdout = child.stdout.take().ok_or("no stdout")?;
    let stderr = child.stderr.take().ok_or("no stderr")?;
    let (tx, lines) = mpsc::channel();
    thread::spawn(move || {
        for line in BufReader::new(stdout).lines() {
            let Ok(line) = line else { break };
            let Ok(msg) = serde_json::from_str::<Value>(&line) else { continue };
            if tx.send(msg).is_err() {
                break;
            }
        }
    });
    let tail = Arc::new(Mutex::new(Vec::new()));
    let keep = tail.clone();
    thread::spawn(move || {
        for line in BufReader::new(stderr).lines() {
            let Ok(line) = line else { break };
            let mut t = keep.lock().unwrap();
            t.push(line);
            if t.len() > STDERR_KEEP {
                t.remove(0);
            }
        }
    });
    Ok(Box::new(Claude { stdin, child, lines, stderr: tail }))
}

/// The idle processes are looked over once a minute, from the first call on.
fn start_reaper(pool: Arc<OneShotPool>) {
    static STARTED: OnceLock<()> = OnceLock::new();
    STARTED.get_or_init(|| {
        thread::spawn(move || loop {
            thread::sleep(REAP_EVERY);
            pool.reap(IDLE);
        });
    });
}

/// One call on the subscription: `content` (instructions and input together, a
/// string or content blocks) to `model` (an API model id), for `purpose`.
#[tauri::command]
pub async fn subscription_oneshot(app: AppHandle, model: String, content: Value, purpose: String) -> Result<Answer, String> {
    let alias = alias_of(&model)?;
    if !(content.is_string() || content.is_array()) {
        return Err("a call's content is text or content blocks".into());
    }
    let pool = app.state::<Arc<OneShotPool>>().inner().clone();
    let cwd: PathBuf = app.path().app_data_dir().map_err(|e| e.to_string())?.join(DIR);
    std::fs::create_dir_all(&cwd).map_err(|e| format!("cannot create {}: {e}", cwd.display()))?;
    start_reaper(pool.clone());
    let heard_app = app.clone();
    let answer = tauri::async_runtime::spawn_blocking(move || {
        let spawn = |a: &str| spawn_claude(a, &cwd);
        let heard = |msg: &Value| {
            if msg.get("type").and_then(Value::as_str) == Some("rate_limit_event") {
                if let Some(info) = msg.get("rate_limit_info") {
                    crate::statusline::ingest_rate_limit_info(&heard_app, info);
                }
            }
        };
        pool.run(alias, &content, &spawn, &heard)
    })
    .await
    .map_err(|e| e.to_string())??;
    if let Some(ctx) = app.try_state::<Arc<Assistant>>() {
        let saved = super::budget::record_saved(&super::lock(&ctx), super::now_ms(), &answer.model, answer.api_usd, &label(&purpose));
        if let Err(e) = saved {
            eprintln!("duck: recording a subscription call failed: {e}");
        }
    }
    Ok(answer)
}

/// Stop the warm processes as the app quits.
pub fn kill_all(app: &AppHandle) {
    if let Some(pool) = app.try_state::<Arc<OneShotPool>>() {
        pool.stop_all();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::VecDeque;
    use std::sync::atomic::{AtomicUsize, Ordering};

    /// A fake process: answers each message with what `reply` makes of it, and
    /// keeps a record of what it was sent.
    struct Fake {
        out: VecDeque<Value>,
        sent: Arc<Mutex<Vec<String>>>,
        killed: Arc<AtomicUsize>,
        reply: fn(&str) -> Value,
    }

    impl Line for Fake {
        fn send(&mut self, msg: &Value) -> Result<(), String> {
            let text = msg["message"]["content"].as_str().unwrap_or("").to_string();
            self.sent.lock().unwrap().push(text.clone());
            if self.sent.lock().unwrap().len() == 1 {
                self.out.push_back(json!({ "type": "system", "subtype": "init", "model": "claude-haiku-5-5" }));
            }
            self.out.push_back(json!({ "type": "rate_limit_event", "rate_limit_info": {} }));
            self.out.push_back((self.reply)(&text));
            Ok(())
        }
        fn recv(&mut self, _: Duration) -> Result<Value, String> {
            self.out.pop_front().ok_or_else(|| "nothing more".to_string())
        }
        fn kill(&mut self) {
            self.killed.fetch_add(1, Ordering::SeqCst);
        }
    }

    fn ok(text: &str) -> Value {
        json!({ "type": "result", "subtype": "success", "is_error": false, "result": text,
                "usage": { "input_tokens": 1000, "output_tokens": 100 } })
    }

    fn echo(text: &str) -> Value {
        if text == "/clear" {
            ok("")
        } else {
            ok(&format!("answer to {text}"))
        }
    }

    struct Rig {
        sent: Arc<Mutex<Vec<String>>>,
        killed: Arc<AtomicUsize>,
        spawned: Arc<AtomicUsize>,
    }

    impl Rig {
        fn new() -> Self {
            Rig { sent: Default::default(), killed: Default::default(), spawned: Default::default() }
        }
        fn spawner(&self, reply: fn(&str) -> Value) -> impl Fn(&str) -> Result<Box<dyn Line>, String> + '_ {
            move |_| {
                self.spawned.fetch_add(1, Ordering::SeqCst);
                Ok(Box::new(Fake { out: VecDeque::new(), sent: self.sent.clone(), killed: self.killed.clone(), reply }) as Box<dyn Line>)
            }
        }
    }

    #[test]
    fn a_warm_process_is_cleared_and_reused() {
        let pool = OneShotPool::default();
        let rig = Rig::new();
        let spawn = rig.spawner(echo);
        let heard = AtomicUsize::new(0);
        let count = |m: &Value| {
            if m["type"] == "rate_limit_event" {
                heard.fetch_add(1, Ordering::SeqCst);
            }
        };
        let a = pool.run("haiku", &json!("one"), &spawn, &count).unwrap();
        let b = pool.run("haiku", &json!("two"), &spawn, &count).unwrap();
        assert_eq!(a.text, "answer to one");
        assert_eq!(b.text, "answer to two");
        assert_eq!(a.model, "claude-haiku-5-5");
        assert!(a.api_usd > 0.0);
        assert_eq!(a.usage["output_tokens"], 100);
        assert_eq!(rig.spawned.load(Ordering::SeqCst), 1);
        assert_eq!(*rig.sent.lock().unwrap(), ["one", "/clear", "two", "/clear"]);
        assert_eq!(heard.load(Ordering::SeqCst), 4);
        assert_eq!(pool.live("haiku"), 1);
    }

    #[test]
    fn a_failed_call_drops_its_process() {
        let pool = OneShotPool::default();
        let rig = Rig::new();
        let spawn = rig.spawner(|_| json!({ "type": "result", "subtype": "error_during_execution", "is_error": true, "result": "" }));
        let e = pool.run("sonnet", &json!("x"), &spawn, &|_| {}).unwrap_err();
        assert!(e.contains("error_during_execution"), "{e}");
        assert_eq!(rig.killed.load(Ordering::SeqCst), 1);
        assert_eq!(pool.live("sonnet"), 0);
    }

    #[test]
    fn idle_processes_are_reaped() {
        let pool = OneShotPool::default();
        let rig = Rig::new();
        let spawn = rig.spawner(echo);
        pool.run("haiku", &json!("one"), &spawn, &|_| {}).unwrap();
        pool.reap(Duration::from_secs(3600));
        assert_eq!(pool.live("haiku"), 1);
        pool.reap(Duration::ZERO);
        assert_eq!(pool.live("haiku"), 0);
        assert_eq!(rig.killed.load(Ordering::SeqCst), 1);
        pool.run("haiku", &json!("two"), &spawn, &|_| {}).unwrap();
        assert_eq!(rig.spawned.load(Ordering::SeqCst), 2);
    }

    #[test]
    fn calls_past_the_limit_wait_for_a_free_process() {
        let pool = Arc::new(OneShotPool::default());
        let spawned = Arc::new(AtomicUsize::new(0));
        let threads: Vec<_> = (0..5)
            .map(|i| {
                let pool = pool.clone();
                let spawned = spawned.clone();
                thread::spawn(move || {
                    let spawn = |_: &str| {
                        spawned.fetch_add(1, Ordering::SeqCst);
                        Ok(Box::new(Fake { out: VecDeque::new(), sent: Default::default(), killed: Default::default(), reply: echo }) as Box<dyn Line>)
                    };
                    pool.run("haiku", &json!(format!("{i}")), &spawn, &|_| {}).unwrap()
                })
            })
            .collect();
        for t in threads {
            assert!(t.join().unwrap().text.starts_with("answer to"));
        }
        assert!(spawned.load(Ordering::SeqCst) <= MAX_PER_MODEL);
        assert!(pool.live("haiku") <= MAX_PER_MODEL);
    }

    #[test]
    fn models_and_purposes() {
        assert_eq!(alias_of("claude-haiku-5-5").unwrap(), "haiku");
        assert_eq!(alias_of("claude-sonnet-5-5").unwrap(), "sonnet");
        assert_eq!(alias_of("claude-opus-5-5").unwrap(), "opus");
        assert!(alias_of("gpt-4").is_err());
        assert_eq!(label(" Autopilot-Review "), "autopilot-review");
        assert_eq!(label("a\"b;c"), "abc");
        assert_eq!(label(""), "other");
    }
}
