//! Autonomous mode's backend (`documentation/autonomous-plan.md`). Step AM1.1: the
//! run ledger in `duck.db` ([`store`]: runs and their state machine, tasks,
//! decisions, posts, the orchestrator's inbox and outbox) and each run's folder
//! ([`folder`]). The engine that drives a run lives in the webview
//! (`src/autonomous/`); these commands only keep what it produces, and refuse what
//! the state machine doesn't allow.

pub mod folder;
pub mod store;

use std::path::PathBuf;

use serde_json::Value;
use tauri::{AppHandle, Manager};

use super::{lock, now_ms, Db};
use store::{Action, Decision, Event, Post, Run, Task};

fn runs_root(app: &AppHandle) -> Result<PathBuf, String> {
    Ok(folder::root(&app.path().app_data_dir().map_err(|e| e.to_string())?))
}

/// Start a run on a project: its record and its folder. Refused while the project
/// has a run that isn't off.
#[tauri::command]
pub fn assistant_auto_run_create(
    app: AppHandle,
    ctx: Db<'_>,
    project_id: String,
    brief: String,
    stop_when_done: bool,
    settings: Value,
) -> Result<Run, String> {
    let id = store::new_id();
    let run = store::create_run(&lock(&ctx), &id, &project_id, &brief, stop_when_done, &settings, now_ms())?;
    if let Err(e) = folder::create(&runs_root(&app)?, &id) {
        // A run without its folder can't keep its notebook: undo it.
        let _ = lock(&ctx).execute("DELETE FROM auto_runs WHERE id = ?1", [&id]);
        return Err(format!("making the run's folder: {e}"));
    }
    Ok(run)
}

#[tauri::command]
pub fn assistant_auto_run_get(ctx: Db<'_>, run_id: String) -> Result<Option<Run>, String> {
    store::run(&lock(&ctx), &run_id)
}

/// Runs newest first: a project's, or all.
#[tauri::command]
pub fn assistant_auto_run_list(ctx: Db<'_>, project_id: Option<String>) -> Result<Vec<Run>, String> {
    store::runs(&lock(&ctx), project_id.as_deref())
}

/// Stop, Continue, Finish (Turn Off letting the steps finish) or Off.
#[tauri::command]
pub fn assistant_auto_run_act(ctx: Db<'_>, run_id: String, action: Action, reason: Option<String>) -> Result<Run, String> {
    store::transition(&lock(&ctx), &run_id, action, reason.as_deref(), now_ms())
}

/// At start: the runs that were live when the app quit, now paused. When Duck's
/// lease just moved here (AM6.7) they go on instead, and none is paused.
#[tauri::command]
pub fn assistant_auto_boot(app: AppHandle, ctx: Db<'_>) -> Result<Vec<Run>, String> {
    if let Some(machine) = folder::take_lease_moved(&runs_root(&app)?) {
        store::carry_on_here(&lock(&ctx), &machine, now_ms())?;
        return Ok(Vec::new());
    }
    store::pause_live(&lock(&ctx), now_ms())
}

#[tauri::command]
pub fn assistant_auto_run_settings(ctx: Db<'_>, run_id: String, settings: Value) -> Result<Run, String> {
    store::set_settings(&lock(&ctx), &run_id, &settings, now_ms())
}

#[tauri::command]
pub fn assistant_auto_run_thread(ctx: Db<'_>, run_id: String, thread_id: String) -> Result<Run, String> {
    store::set_thread(&lock(&ctx), &run_id, &thread_id, now_ms())
}

#[tauri::command]
pub fn assistant_auto_run_spend(ctx: Db<'_>, run_id: String, usd: f64) -> Result<Run, String> {
    store::add_spend(&lock(&ctx), &run_id, usd, now_ms())
}

#[tauri::command]
pub fn assistant_auto_task_put(ctx: Db<'_>, task: Task) -> Result<Task, String> {
    store::put_task(&lock(&ctx), &task, now_ms())
}

#[tauri::command]
pub fn assistant_auto_task_list(ctx: Db<'_>, run_id: String) -> Result<Vec<Task>, String> {
    store::tasks(&lock(&ctx), &run_id)
}

/// Put a decision to you; an empty id gets a new one.
#[tauri::command]
pub fn assistant_auto_decision_add(ctx: Db<'_>, mut decision: Decision) -> Result<Decision, String> {
    if decision.id.is_empty() {
        decision.id = store::new_id();
    }
    store::add_decision(&lock(&ctx), &decision, now_ms())
}

/// Close an open decision; refused when it was closed already.
#[tauri::command]
pub fn assistant_auto_decision_close(
    ctx: Db<'_>,
    decision_id: String,
    state: String,
    answer: Option<String>,
    by: Option<String>,
) -> Result<Decision, String> {
    store::close_decision(&lock(&ctx), &decision_id, &state, answer.as_deref(), by.as_deref(), now_ms())
}

#[tauri::command]
pub fn assistant_auto_decision_media(ctx: Db<'_>, decision_id: String, media: Value) -> Result<Decision, String> {
    store::set_decision_media(&lock(&ctx), &decision_id, &media, now_ms())
}

#[tauri::command]
pub fn assistant_auto_decision_due(ctx: Db<'_>, decision_id: String, due: Option<i64>) -> Result<Decision, String> {
    store::set_decision_due(&lock(&ctx), &decision_id, due, now_ms())
}

#[tauri::command]
pub fn assistant_auto_decision_list(ctx: Db<'_>, run_id: String, open_only: bool) -> Result<Vec<Decision>, String> {
    store::decisions(&lock(&ctx), &run_id, open_only)
}

#[tauri::command]
pub fn assistant_auto_post_add(ctx: Db<'_>, post: Post) -> Result<Post, String> {
    store::add_post(&lock(&ctx), &post, now_ms())
}

#[tauri::command]
pub fn assistant_auto_post_list(ctx: Db<'_>, run_id: String, before: Option<i64>, limit: i64) -> Result<Vec<Post>, String> {
    store::posts(&lock(&ctx), &run_id, before, limit)
}

#[tauri::command]
pub fn assistant_auto_event_add(ctx: Db<'_>, run_id: String, dir: String, kind: String, data: Value) -> Result<Event, String> {
    store::add_event(&lock(&ctx), &run_id, &dir, &kind, &data, now_ms())
}

/// The inbox events the orchestrator hasn't taken.
#[tauri::command]
pub fn assistant_auto_event_inbox(ctx: Db<'_>, run_id: String) -> Result<Vec<Event>, String> {
    store::inbox(&lock(&ctx), &run_id)
}

#[tauri::command]
pub fn assistant_auto_event_list(ctx: Db<'_>, run_id: String, after: i64, limit: i64) -> Result<Vec<Event>, String> {
    store::events(&lock(&ctx), &run_id, after, limit)
}

#[tauri::command]
pub fn assistant_auto_event_handled(ctx: Db<'_>, run_id: String, ids: Vec<i64>) -> Result<usize, String> {
    store::mark_handled(&lock(&ctx), &run_id, &ids, now_ms())
}

/// The run's folder (made if it's missing), with every file Duck's database keeps
/// for it (AM6.7: a run that came with Duck's lease from another machine).
#[tauri::command]
pub fn assistant_auto_folder(app: AppHandle, ctx: Db<'_>, run_id: String) -> Result<String, String> {
    let root = runs_root(&app)?;
    let dir = folder::create(&root, &run_id)?;
    folder::restore(&lock(&ctx), &root, &run_id)?;
    Ok(dir.to_string_lossy().into_owned())
}

/// Write a file in the run's folder whole (and in Duck's database, AM6.7);
/// returns its path.
#[tauri::command]
pub fn assistant_auto_file_write(app: AppHandle, ctx: Db<'_>, run_id: String, name: String, text: String) -> Result<String, String> {
    Ok(folder::write_kept(&lock(&ctx), &runs_root(&app)?, &run_id, &name, &text)?.to_string_lossy().into_owned())
}

#[tauri::command]
pub fn assistant_auto_file_append(app: AppHandle, ctx: Db<'_>, run_id: String, name: String, text: String) -> Result<String, String> {
    Ok(folder::append_kept(&lock(&ctx), &runs_root(&app)?, &run_id, &name, &text)?.to_string_lossy().into_owned())
}

/// The names of the run's files (its history, AM6.1).
#[tauri::command]
pub fn assistant_auto_file_list(app: AppHandle, ctx: Db<'_>, run_id: String) -> Result<Vec<String>, String> {
    folder::list_kept(&lock(&ctx), &runs_root(&app)?, &run_id)
}

#[tauri::command]
pub fn assistant_auto_file_read(app: AppHandle, ctx: Db<'_>, run_id: String, name: String) -> Result<Option<String>, String> {
    folder::read_kept(&lock(&ctx), &runs_root(&app)?, &run_id, &name)
}
