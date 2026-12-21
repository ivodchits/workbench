// Workbench backend entry point. The hook server and transcript modules (see the
// directory skeleton) get wired in here in later steps. Phase 0 wired the PTY
// bridge (step 0.2); step 1.2 added the SQLite registry (db + registry) and the
// prefs store; step 1.3 adds git inspection for project registration.

mod accel;
mod assistant;
mod filedrop;
mod fleet;
mod attention;
mod badge;
mod daylog;
mod db;
mod fs;
mod git;
mod gitqueue;
mod hooks;
mod layout;
mod mcp;
mod media;
mod notes;
mod plugins;
mod profiles;
mod pty;
mod registry;
mod remote;
mod applog;
mod renderer_watchdog;
mod shutdown;
mod skills;
mod statusline;
mod sys;
mod transcript;
mod voice;
mod window;

use tauri::Manager;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    shutdown::keep_stdio_to_self();
    let mut builder = tauri::Builder::default();
    // One release instance (2026-10-29): a second launch only shows the first one's
    // window. Two had split the sessions' hooks between them and left the phone on
    // the one with no window. First plugin, so the second launch stops before any
    // setup. Not in a debug build: it shares the identifier and runs beside a release.
    if !cfg!(debug_assertions) {
        builder = builder.plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            window::show_main(app);
        }));
    }
    builder
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_store::Builder::default().build())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_notification::init())
        // Step V1: the push-to-talk key, registered from Rust (`voice`).
        .plugin(tauri_plugin_global_shortcut::Builder::new().build())
        // "Start Workbench at login, minimized to tray" (step A3): the login entry
        // passes the flag `window::build_main` hides the main window for.
        .plugin(
            tauri_plugin_autostart::Builder::new()
                .args([window::MINIMIZED_ARG])
                .build(),
        )
        // Paths of files dropped in from the OS (step D2).
        .plugin(filedrop::plugin())
        // Files a session showed with `show_media` (improvement plan S2), by id only.
        .register_asynchronous_uri_scheme_protocol(media::serve::SCHEME, |ctx, request, responder| {
            let app = ctx.app_handle().clone();
            tauri::async_runtime::spawn(async move { responder.respond(media::serve::serve(app, request).await) });
        })
        .setup(|app| {
            // Open the registry database under the OS app-data dir so it
            // survives restarts (design §4.6). Created on first launch.
            let dir = app.path().app_data_dir()?;
            std::fs::create_dir_all(&dir)?;
            // The app's log file (AM7.7), first, so a failure below is kept.
            applog::install(&dir);
            // A debug build (`tauri dev`) uses a separate database file so it can
            // run alongside an installed release without sharing the registry,
            // layouts, or persisted hook port. The frontend isolates `prefs.json`
            // the same way via `import.meta.env.DEV`; the hook bridge isolates its
            // settings.json entry + port range via `cfg!(debug_assertions)`.
            let db_name = if cfg!(debug_assertions) {
                "workbench.dev.db"
            } else {
                "workbench.db"
            };
            let db = db::Db::open(&dir.join(db_name))?;
            // Which notes folder each project uses (step N3), before anything
            // reads a note.
            if let Ok(conn) = db.conn.lock() {
                notes::refresh_keys(&conn);
            }
            app.manage(db);
            // Duck's own database and API proxy state (step A1). Before the hook
            // server, which mounts the proxy; a failure only leaves Duck without the
            // API.
            if let Err(e) = assistant::init(app.handle(), &dir) {
                eprintln!("[assistant] init failed: {e}");
            }
            // Voice (step V1): nothing loads until it's used.
            app.manage(voice::VoiceState::new(voice::models_root(app.handle())));
            app.manage(voice::tts::TtsState::new(
                app.handle(),
                voice::tts::runtime_dir(app.handle()),
                voice::models_root(app.handle()),
            ));
            app.manage(voice::screen::ScreenState::default());

            // Seed the account-wide usage meter from the last persisted snapshot so it
            // shows the most recent figures at launch instead of staying blank until a
            // session's statusline fires (step 3.2; the only source of fresh limits).
            statusline::restore(app.handle());

            // Start the Phase-2 hook bridge: a local endpoint that receives Claude
            // Code's hooks and filters them by session id (design §4.4, decision
            // 10). A failure here must not stop the app — it only degrades the
            // status engine — so we log and continue.
            if let Err(e) = hooks::init(app.handle()) {
                eprintln!("[hooks] init failed: {e}");
            }
            // Start the remote access subsystem (step 4.3, design §11): an
            // authenticated API + WebSocket server on the tailnet, off by default and
            // auto-started only if previously enabled. Never fails the app — a bind
            // failure just leaves remote access off until re-enabled.
            remote::init(app.handle());
            // The fleet (fleet plan F1.1): this machine's identity and its links to
            // the other Workbench machines on the tailnet. Listens only once there's
            // a member or a join code.
            fleet::init(app.handle());
            // Set up the system tray icon (step 2.3). Failures are logged;
            // the tray badge commands degrade gracefully when unavailable.
            attention::setup_tray(app.handle());
            // Start the transcript tailer (step 3.1): follow each live session's
            // JSONL and surface cumulative tokens on its card/console header. A
            // background thread; failures only degrade the token readout.
            transcript::init(app.handle());
            // Watch the notes folders for plugin files changing (step K1), so the
            // project toolbar redraws however the file was saved.
            plugins::init_watcher(app.handle());
            if let Err(e) = plugins::draft::ensure_skill(app.handle()) {
                eprintln!("[plugins] drafting skill not written: {e}");
            }
            // Notes sync (step N3): pull now and commit after changes, when it's
            // set up; otherwise just link the projects whose notes are obvious.
            notes::sync::init(app.handle());
            // Install the WebView2 accelerator handler on the main window: suppress
            // the built-in reload chords (F5 / Ctrl+R / Ctrl+Shift+R) so a stray
            // keypress can't reload the renderer and drop every live console, and
            // route Ctrl+Shift+R to the resume-last-session event (the engine eats
            // that chord before the DOM, so the keymap binding can't see it).
            // DevTools keys stay enabled.
            // The main window is built here, not from the config (`create: false`),
            // so it gets the shared WebView2 profile (step A2, `window.rs`). Last, so
            // everything its page calls into is already managed.
            window::build_main(app.handle())?;
            // The listening sign (made hidden now: later, from the push-to-talk
            // key's handler, building a window could deadlock).
            if let Err(e) = voice::overlay::build(app.handle()) {
                eprintln!("[voice] the listening sign wasn't made: {e}");
            }
            // A dev build can show it for a few seconds at start, to see how it
            // looks and that it goes.
            #[cfg(debug_assertions)]
            if std::env::var_os("WB_SHOW_VOICE_OVERLAY").is_some() {
                let app = app.handle().clone();
                std::thread::spawn(move || {
                    std::thread::sleep(std::time::Duration::from_secs(3));
                    voice::overlay::set(&app, true);
                    std::thread::sleep(std::time::Duration::from_secs(4));
                    voice::overlay::set(&app, false);
                });
            }
            if let Some(win) = app.get_webview_window("main") {
                accel::install_accelerator_handler(&win);
                // Reload the page if its renderer dies or wedges.
                renderer_watchdog::install(&win);
            }
            Ok(())
        })
        .manage(pty::PtyManager::default())
        // The secret `show_media`'s per-session tokens come from (S2).
        .manage(media::MediaState::default())
        .manage(plugins::card::CardState::default())
        // Duck's headless workers (step D4).
        .manage(assistant::headless::HeadlessManager::default())
        // Duck's subscription brains (step M3).
        .manage(assistant::subscription_brain::BrainManager::default())
        .manage(std::sync::Arc::new(assistant::oneshot::OneShotPool::default()))
        // Account-wide usage-limit snapshot, fed by the managed statusline (step 3.2).
        // Managed up front so the ingest route can write it before setup completes.
        .manage(statusline::LimitsState::default())
        .manage(statusline::ContextState::default())
        // Per-instance transcript follows (step T1); empty until a view asks for one.
        .manage(transcript::stream::Streams::default())
        .invoke_handler(tauri::generate_handler![
            pty::pty_spawn,
            pty::claude_permission_modes,
            pty::pty_subscribe,
            pty::pty_unsubscribe,
            pty::pty_write,
            pty::pty_resize,
            pty::pty_kill,
            pty::session_instance,
            pty::pty_session_live,
            pty::pty_live_list,
            renderer_watchdog::ui_heartbeat,
            applog::app_log_write,
            applog::app_log_tail,
            pty::default_working_dir,
            pty::remote_cmd_spawn,
            hooks::hook_server_status,
            hooks::hook_permission_hold,
            hooks::hook_permission_answer,
            assistant::assistant_proxy_info,
            assistant::assistant_key_status,
            assistant::assistant_key_set,
            assistant::assistant_key_clear,
            assistant::assistant_spend,
            assistant::assistant_spend_today,
            assistant::assistant_budget_set,
            assistant::assistant_thread_create,
            assistant::assistant_thread_list,
            assistant::assistant_thread_messages,
            assistant::assistant_thread_title,
            assistant::assistant_thread_delete,
            assistant::assistant_message_append,
            assistant::assistant_pending_put,
            assistant::assistant_pending_list,
            assistant::assistant_pending_clear,
            assistant::assistant_trust_load,
            assistant::assistant_trust_seed,
            assistant::assistant_trust_pause,
            assistant::assistant_rule_add,
            assistant::assistant_rule_remove,
            assistant::assistant_trust_mode_set,
            assistant::assistant_floor_set,
            assistant::assistant_decision_add,
            assistant::assistant_decisions,
            assistant::assistant_mandate_set,
            assistant::assistant_mandate_get,
            assistant::assistant_summary_set,
            assistant::assistant_summary_get,
            assistant::assistant_replay_calls,
            assistant::assistant_workspace_prepare,
            assistant::assistant_task_folder,
            assistant::assistant_task_result,
            assistant::assistant_task_write_result,
            assistant::assistant_attach_paths,
            assistant::assistant_attach_bytes,
            assistant::assistant_attach_prepare,
            assistant::assistant_attach_data,
            assistant::assistant_attach_present,
            assistant::assistant_attach_inputs,
            assistant::assistant_attach_to_session,
            assistant::assistant_worktree_check,
            assistant::assistant_worktree_dispose,
            assistant::assistant_attach_outputs,
            assistant::assistant_attach_prune,
            assistant::assistant_decisions_log_append,
            assistant::assistant_decisions_log_read,
            assistant::assistant_decisions_log_prune,
            assistant::assistant_autopilot_plan_write,
            assistant::assistant_autopilot_plan_prune,
            assistant::assistant_attach_drag,
            assistant::assistant_attach_save,
            assistant::assistant_core_read,
            assistant::assistant_core_write,
            assistant::assistant_memory_search,
            assistant::assistant_memory_write,
            assistant::assistant_memory_matching,
            assistant::assistant_memory_forget,
            assistant::assistant_memory_restore,
            assistant::assistant_memory_list,
            assistant::assistant_memory_apply,
            assistant::assistant_memory_state_get,
            assistant::assistant_memory_state_set,
            assistant::assistant_recall_log,
            assistant::assistant_recall_stats,
            assistant::assistant_config_read,
            assistant::assistant_config_write,
            assistant::assistant_skills_list,
            assistant::assistant_skill_write,
            assistant::assistant_config_pin,
            assistant::assistant_backup_status,
            assistant::assistant_backup_push,
            assistant::assistant_backup_create,
            assistant::assistant_branch_review,
            assistant::assistant_housekeep,
            assistant::assistant_routine_put,
            assistant::assistant_routine_list,
            assistant::assistant_routine_delete,
            assistant::assistant_timing_add,
            assistant::assistant_timings,
            assistant::assistant_thread_keep,
            assistant::assistant_thread_seen,
            assistant::assistant_config_pinned,
            assistant::assistant_worker_register,
            assistant::assistant_task_put,
            assistant::assistant_task_list,
            assistant::assistant_drawing_source,
            assistant::assistant_image_key,
            assistant::assistant_image_generate,
            assistant::assistant_drawing_write,
            assistant::assistant_drawing_put,
            assistant::assistant_drawing_list,
            assistant::assistant_waiting_put,
            assistant::assistant_waiting_list,
            assistant::assistant_waiting_delete,
            assistant::autonomous::assistant_auto_run_create,
            assistant::autonomous::assistant_auto_run_get,
            assistant::autonomous::assistant_auto_run_list,
            assistant::autonomous::assistant_auto_run_act,
            assistant::autonomous::assistant_auto_boot,
            assistant::autonomous::assistant_auto_run_settings,
            assistant::autonomous::assistant_auto_run_thread,
            assistant::autonomous::assistant_auto_run_spend,
            assistant::autonomous::assistant_auto_task_put,
            assistant::autonomous::assistant_auto_task_list,
            assistant::autonomous::assistant_auto_decision_add,
            assistant::autonomous::assistant_auto_decision_close,
            assistant::autonomous::assistant_auto_decision_media,
            assistant::autonomous::assistant_auto_decision_due,
            assistant::autonomous::assistant_auto_decision_list,
            assistant::autonomous::assistant_auto_post_add,
            assistant::autonomous::assistant_auto_post_list,
            assistant::autonomous::assistant_auto_event_add,
            assistant::autonomous::assistant_auto_event_inbox,
            assistant::autonomous::assistant_auto_event_list,
            assistant::autonomous::assistant_auto_event_handled,
            assistant::autonomous::assistant_auto_folder,
            assistant::autonomous::assistant_auto_file_write,
            assistant::autonomous::assistant_auto_file_append,
            assistant::autonomous::assistant_auto_file_read,
            assistant::autonomous::assistant_auto_file_list,
            assistant::assistant_autopilot_put,
            assistant::assistant_autopilot_list,
            assistant::assistant_autopilot_delete,
            assistant::mcp_client::assistant_mcp_request,
            assistant::mcp_host::mcp_host_tools,
            assistant::mcp_host::mcp_host_call,
            assistant::mcp_host::mcp_host_servers,
            assistant::mcp_host::mcp_host_running,
            assistant::mcp_host::mcp_host_stop,
            assistant::mcp_host::firefox_start_profile,
            assistant::google::assistant_google_status,
            assistant::google::assistant_google_connect,
            assistant::google::assistant_google_disconnect,
            assistant::sheets::assistant_sheet_cells,
            assistant::sheets::assistant_sheet_export,
            assistant::sheets::assistant_sheet_draft,
            assistant::sheets::assistant_sheet_drafts,
            assistant::sheets::assistant_sheet_search,
            assistant::sheets::assistant_sheet_read,
            assistant::drive::assistant_drive_search,
            assistant::drive::assistant_drive_file,
            assistant::drive::assistant_drive_copy,
            assistant::drive::assistant_drive_rename,
            assistant::drive::assistant_drive_move,
            assistant::drive::assistant_drive_create_folder,
            assistant::drive::assistant_drive_trash,
            assistant::drive::assistant_drive_download,
            assistant::drive::assistant_drive_upload,
            assistant::steam::assistant_steam_library,
            assistant::steam::assistant_steam_store_search,
            assistant::steam::assistant_steam_activity,
            assistant::steam::assistant_pc_open,
            assistant::media::assistant_media_now_playing,
            assistant::media::assistant_media_control,
            assistant::youtube::assistant_youtube_search,
            assistant::reminders::assistant_reminders_read,
            assistant::reminders::assistant_reminders_put,
            assistant::reminders::assistant_reminders_watch,
            assistant::reminders::assistant_reminders_seen,
            assistant::reminders::assistant_reminder_seen_set,
            assistant::reminders::assistant_timers,
            assistant::reminders::assistant_timer_set,
            assistant::reminders::assistant_reminder_push,
            statusline::session_context,
            voice::voice_status,
            voice::voice_prepare,
            voice::voice_preload,
            voice::voice_transcribe_wav,
            voice::voice_keep_warm,
            voice::voice_unload,
            voice::voice_configure,
            voice::voice_ptt,
            voice::voice_toggle,
            voice::voice_note_start,
            voice::voice_note_stop,
            voice::voice_note_cancel,
            voice::voice_devices,
            voice::voice_wake_state,
            voice::voice_conversation,
            voice::voice_conversation_on,
            voice::voice_conversation_patience,
            voice::tts::tts_configure,
            voice::tts::tts_say,
            voice::tts::tts_end,
            voice::tts::tts_stop,
            voice::tts::tts_warm,
            voice::tts::tts_status,
            voice::tts::tts_prepare,
            voice::tts::tts_render,
            voice::screen::assistant_screenshot,
            voice::screen::assistant_monitors,
            voice::screen::assistant_screenshot_save,
            voice::presence::assistant_presence,
            assistant::headless::headless_spawn,
            assistant::headless::headless_send,
            assistant::headless::headless_interrupt,
            assistant::headless::headless_answer,
            assistant::headless::headless_kill,
            assistant::subscription_brain::brain_spawn,
            assistant::subscription_brain::brain_send,
            assistant::subscription_brain::brain_interrupt,
            assistant::subscription_brain::brain_kill,
            assistant::subscription_brain::brain_tool_result,
            assistant::oneshot::subscription_oneshot,
            window::window_open_torn,
            fleet::fleet_status,
            fleet::fleet_view_list,
            fleet::fleet_view_action,
            fleet::fleet_view_upload,
            fleet::fleet_upload_path,
            fleet::fleet_view_sessions,
            fleet::fleet_socket_open,
            fleet::fleet_socket_send,
            fleet::fleet_socket_close,
            media::media_info,
            media::media_list,
            media::media_refuse_get,
            media::media_refuse_set,
            media::fleet::fleet_media_info,
            media::fleet::fleet_media_fetch,
            fleet::fleet_host_send,
            fleet::fleet_set_workspace,
            fleet::fleet_drained,
            fleet::fleet_leave_retry,
            fleet::fleet_leave_cancel,
            fleet::fleet_quit_now,
            fleet::fleet_set_offline,
            fleet::fleet_new_code,
            fleet::fleet_join,
            fleet::fleet_rename,
            fleet::fleet_set_kind,
            fleet::fleet_set_order,
            fleet::fleet_set_pin,
            fleet::fleet_set_can_be_main,
            fleet::fleet_wake,
            fleet::fleet_set_wakeable,
            fleet::fleet_remove,
            fleet::fleet_reset_identity,
            fleet::fleet_clear_log,
            remote::remote_start,
            remote::remote_stop,
            remote::remote_status,
            remote::remote_new_pairing_code,
            remote::remote_push_snapshot,
            remote::office::office_open,
            remote::office::office_commits,
            remote::office::office_chatter_reply,
            remote::office::office_pictionary_reply,
            remote::office::office_standup_reply,
            remote::office::office_spanish_reply,
            remote::remote_devices_list,
            remote::remote_approve_device,
            remote::remote_revoke_device,
            remote::remote_auth_log,
            remote::remote_clear_auth_log,
            remote::remote_set_public,
            remote::remote_qr_svg,
            remote::push::remote_push_send,
            remote::push::remote_push_run,
            remote::push::remote_push_count,
            remote::assistant::assistant_remote_emit,
            remote::assistant::assistant_remote_conns,
            remote::assistant::assistant_remote_push,
            statusline::usage_limits,
            statusline::usage_limits_profiles,
            git::detect_repo,
            git::provision_worktree,
            git::prepare_slot,
            git::land_branch,
            git::git_unfinished,
            git::land_fetched,
            git::clear_slot,
            git::git_ref_heads,
            git::git_branch_bundle,
            git::git_fetch_bundle,
            git::git_grep,
            git::git_files,
            git::run_worktree_setup,
            git::worktree_teardown_info,
            git::integrate_worktree,
            git::remove_worktree,
            git::cleanup_worktree,
            git::cleanup::git_cleanup_scan,
            git::cleanup::git_cleanup_apply,
            git::cleanup::git_cleanup_restore,
            git::noise::git_noise_scan,
            git::noise::git_noise_restore,
            git::noise::git_noise_saved,
            git::noise::git_noise_bring_back,
            git::noise::git_noise_stashes,
            git::noise::git_noise_setup,
            git::list_worktrees,
            git::resolve_worktree,
            git::instance_diff,
            git::instance_file_diff,
            git::instance_file_versions,
            notes::notes_list,
            notes::notes_read,
            notes::notes_write,
            notes::notes_create,
            notes::notes_create_with,
            notes::notes_rename,
            notes::notes_delete,
            notes::link::notes_link_status,
            notes::link::notes_link,
            notes::link::notes_start_new,
            notes::sync::notes_sync_status,
            notes::sync::notes_sync_create,
            notes::sync::notes_sync_join,
            notes::sync::notes_sync_disable,
            notes::sync::notes_sync_now,
            notes::sync::notes_sync_focus,
            plugins::plugins_read,
            plugins::plugins_write,
            plugins::plugins_init,
            plugins::plugins_text,
            plugins::plugins_check,
            plugins::plugins_remove,
            plugins::plugins_preview,
            plugins::plugins_script_read,
            plugins::plugins_script_write,
            plugins::card::card_status,
            plugins::card::card_preview,
            plugins::card::card_confirm,
            plugins::card::card_cancel,
            plugins::card::card_asked,
            plugins::draft::plugins_draft_start,
            plugins::draft::plugins_draft_read,
            plugins::draft::plugins_draft_clear,
            git::git_log,
            git::git_branches,
            git::git_status_entries,
            git::git_stash_list,
            git::git_commit_files,
            git::git_commit_file_diff,
            git::git_checkout,
            git::git_create_branch,
            git::git_rename_branch,
            git::git_delete_branch,
            git::git_stage,
            git::git_unstage,
            git::git_discard,
            git::git_clean,
            git::git_stash_push,
            git::git_stash_pop,
            git::git_stash_drop,
            git::git_stash_apply,
            git::git_stash_show,
            git::git_stash_branch,
            git::git_ignore_add,
            git::git_fetch,
            git::git_origin_url,
            git::git_pull,
            git::git_push,
            git::git_commit,
            git::git_head_commit,
            git::git_merge,
            git::git_merge_abort,
            git::git_rebase,
            git::git_rebase_control,
            git::git_set_upstream,
            git::git_delete_remote_branch,
            git::git_repo_state,
            git::git_file_diff,
            git::git_apply_patch,
            git::git_resolve,
            git::git_commit_detail,
            git::git_file_history,
            git::git_range_files,
            git::git_range_file_diff,
            git::git_tags,
            git::git_tag_create,
            git::git_tag_delete,
            git::git_revert,
            git::git_cherry_pick,
            git::git_sequencer_control,
            git::git_reset,
            git::git_watch_start,
            git::git_watch_stop,
            git::git_cancel,
            git::git_command_log,
            profiles::profiles_personal,
            profiles::profiles_list,
            profiles::profiles_add,
            profiles::profiles_rename,
            profiles::profiles_remove,
            registry::create_group,
            registry::get_groups,
            registry::edit_group,
            registry::remove_group,
            registry::create_project,
            registry::get_projects,
            registry::edit_project,
            registry::remove_project,
            registry::create_instance,
            registry::get_instances,
            registry::get_instance_cmd,
            registry::edit_instance,
            registry::mirror_instance_task_note,
            registry::remove_instance,
            transcript::list_project_sessions,
            transcript::stream::transcript_follow,
            transcript::stream::transcript_unfollow,
            transcript::stream::transcript_read,
            transcript::stream::transcript_read_back,
            transcript::stream::transcript_read_session_back,
            transcript::stream::transcript_read_session,
            daylog::daylog_git,
            daylog::daylog_load,
            daylog::daylog_save,
            daylog::daylog_own_notes,
            daylog::daylog_days,
            daylog::daylog_day,
            window::window_open_daylog,
            daylog::daylog_flush,
            daylog::daylog_read_at,
            daylog::daylog_sync_mirror,
            shutdown::daylog_quit_ack,
            shutdown::daylog_quit_finished,
            shutdown::daylog_quit_cancel,
            shutdown::daylog_quit_show,
            layout::get_layout,
            layout::set_layout,
            mcp::mcp_list,
            mcp::mcp_add,
            mcp::mcp_remove,
            mcp::mcp_project_file,
            mcp::mcp_save_project_file,
            skills::skill_list,
            skills::skill_create,
            skills::skill_remove,
            fs::read_dir,
            fs::read_file,
            fs::write_file,
            fs::ensure_claude_md,
            fs::claude_local_settings_read,
            fs::claude_local_settings_write,
            sys::open_path,
            sys::reveal_path,
            sys::open_scratchpad,
            sys::open_url,
            sys::pasted::pasted_image_dir,
            sys::pasted::save_pasted_image,
            sys::pasted::save_shown_picture,
            sys::pasted::delete_pasted_images,
            sys::pasted::prune_pasted_images,
            attention::notify_needs_you,
            attention::notify_alert,
            attention::update_tray_badge,
            attention::update_tray_usage,
            badge::set_tray_dot,
        ])
        // Closing the main window quits, the tray's Exit way. Left to Tauri, the
        // hidden voice overlay kept the event loop alive: a windowless Workbench
        // still serving the hooks and the phone, and the next launch a second one.
        .on_window_event(|win, event| {
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                if win.label() == "main" {
                    api.prevent_close();
                    shutdown::request_exit(win.app_handle());
                }
            }
        })
        .build(tauri::generate_context!())
        .expect("error while building tauri application")
        .run(|app, event| {
            if let tauri::RunEvent::Exit = event {
                shutdown::on_exit(app);
            }
        });
}
