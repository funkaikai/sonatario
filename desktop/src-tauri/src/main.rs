// Prevents additional console window on Windows in release, DO NOT REMOVE!!
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod agents;
mod analytics;
mod cleaner;
mod cloud_asr;
mod cli;
mod cmd;
mod config;
mod config_watcher;
mod content_share;
mod diagnostics;
mod dictation_indicator;
mod error;
mod ffmpeg;
mod favorites;
mod handoff;
mod keepawake;
mod logging;
mod meeting_prompt;
mod qwen;
mod server;
mod setup;
mod transcript;
mod tray;
use tauri::Emitter;

#[cfg(target_os = "macos")]
mod dock;

#[cfg(windows)]
mod custom_protocol;

use eyre::{eyre, Result};
use tauri::Manager;
use tauri_plugin_window_state::StateFlags;

use error::LogError;

/// Guards the clean-exit event: `ExitRequested` and `Exit` both fire on a quit.
static EXIT_REPORTED: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

#[tokio::main]
async fn main() -> Result<()> {
    // Attach console in Windows:
    #[cfg(all(windows, not(debug_assertions)))]
    cli::attach_console();

    #[allow(unused_mut)]
    let mut builder = tauri::Builder::default()
        .manage(agents::AgentState::default())
        .manage(content_share::ContentShareState::default())
        .manage(tray::TrayState::default())
        .manage(keepawake::KeepAwake::new())
        .manage(tokio::sync::Mutex::<Option<handoff::HandoffState>>::new(None))
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_http::init())
        .plugin(tauri_plugin_clipboard_manager::init())
        .plugin(tauri_plugin_single_instance::init(|app, argv, cwd| {
            tracing::debug!("{}, {argv:?}, {cwd}", app.package_info().name);
            tray::show_main_window(app);
            app.emit("single-instance", argv).map_err(|e| eyre!("{:?}", e)).log_error();
        }))
        .setup(|app| {
            setup::setup(app)?;
            if cmd::media_auth::restore_saved_login(app.handle()).is_err() {
                tracing::warn!("无法恢复 B 站登录态，可在设置中重新登录或清除授权");
            }
            content_share::restore_saved_connection(app.handle().clone());
            analytics::track_event(app, analytics::events::APP_STARTED);

            Ok(())
        })
        .plugin(
            tauri_plugin_window_state::Builder::default()
                .with_state_flags(!StateFlags::VISIBLE)
                .with_denylist(&["meeting-prompt"])
                .build(),
        )
        .plugin(tauri_plugin_store::Builder::default().build())
        .plugin(tauri_plugin_deep_link::init())
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_os::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_updater::Builder::default().build())
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_global_shortcut::Builder::new().build())
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_autostart::init(
            tauri_plugin_autostart::MacosLauncher::LaunchAgent,
            Some(vec![cli::AUTOSTART_ARG]),
        ));

    #[cfg(target_os = "macos")]
    {
        builder = builder.plugin(tauri_nspanel::init());
    }

    if analytics::is_aptabase_configured() {
        let options = tauri_plugin_aptabase::InitOptions {
            host: Some(analytics::APTABASE_BASE_URL.to_string()),
            ..Default::default()
        };
        builder = builder.plugin(
            tauri_plugin_aptabase::Builder::new(analytics::APTABASE_APP_KEY)
                .with_options(options)
                .build(),
        );
    }

    let app = builder
        .invoke_handler(tauri::generate_handler![
            favorites::commands::favorites_status,
            favorites::commands::favorites_start_login,
            favorites::commands::favorites_finish_login,
            favorites::commands::favorites_import_cookies,
            favorites::commands::favorites_disconnect,
            favorites::commands::favorites_folders,
            favorites::commands::favorites_catalog,
            favorites::commands::favorites_select_sources,
            favorites::commands::favorites_sync,
            favorites::commands::favorites_set_item_state,

            content_share::share_connection_status,
            content_share::share_connection_save,
            content_share::share_csdn_auth,
            content_share::share_save_csdn_draft,
            content_share::share_platform_auth,
            content_share::share_save_drafts,
            cloud_asr::commands::cloud_asr_settings,
            cloud_asr::commands::cloud_asr_save_provider,
            cloud_asr::commands::cloud_asr_save_storage,
            cloud_asr::commands::cloud_asr_transcribe,
            cloud_asr::commands::cloud_asr_cancel,
            cloud_asr::commands::cloud_asr_resume,
            cloud_asr::commands::cloud_asr_acknowledge,
            cloud_asr::commands::cloud_asr_recoverable_tasks,
            cloud_asr::live::aliyun_realtime_start,
            cloud_asr::live::aliyun_realtime_finish,
            cloud_asr::live::aliyun_realtime_abort,
            agents::detect_agents,
            agents::execute_agent,
            agents::cancel_agent,
            agents::usage_store::read_agent_usage,
            agents::media_planning_skill::media_planning_skill_status,
            agents::media_planning_skill::media_planning_skill_snapshot,
            agents::media_planning_skill::media_planning_skill_import,
            agents::media_planning_skill::media_planning_skill_reset,
            agents::codex_auth::private_codex_api_settings,
            agents::codex_auth::save_private_codex_api_settings,
            agents::dsh_auth::get_dsh_api_settings,
            agents::dsh_auth::save_dsh_api_settings,
            agents::dsh_auth::clear_dsh_api_settings,
            agents::speaker_evidence::get_public_media_metadata,
            agents::speaker_evidence::lookup_public_speaker_evidence,
            agents::cloud_notes::cloud_notes_get_settings,
            agents::cloud_notes::cloud_notes_initialize_cli,
            agents::cloud_notes::cloud_notes_authorize,
            agents::cloud_notes::cloud_notes_execute,
            agents::cloud_notes::cloud_notes_set_space,
            agents::cloud_notes::cloud_notes_set_paused,
            agents::cloud_notes::cloud_notes_read_state,
            agents::cloud_notes::cloud_notes_write_state,
            agents::cloud_notes::cloud_notes_begin_stop,
            agents::cloud_notes::cloud_notes_clear_stop,
            cmd::download::download_file,
            cmd::handoff_cmd::handoff_status,
            cmd::handoff_cmd::handoff_set_page_url,
            cmd::handoff_cmd::handoff_start,
            cmd::handoff_cmd::handoff_stop,
            cmd::handoff_cmd::handoff_regenerate_token,
            cmd::handoff_cmd::handoff_revoke_device,
            cmd::handoff_cmd::handoff_revoke_all,
            cmd::keepawake_cmd::keepawake_start,
            cmd::keepawake_cmd::keepawake_stop,
            cmd::app::get_cargo_features,
            cmd::config::write_config_atomically,
            cmd::config::get_config_path,
            cmd::skill::install_agent_skill,
            cmd::skill::get_agent_paths,
            tray::set_tray,
            cmd::transcribe::transcribe,
            cmd::transcribe::cancel_local_transcription,
            cmd::files::glob_files,
            cmd::files::pick_media_paths,
            cmd::download::download_model,
            cmd::download::check_model_files,
            cmd::download::cleanup_partial_downloads,
            qwen::qwen_model_status,
            qwen::qwen_save_local_model,
            qwen::list_qwen_models,
            qwen::download_qwen_model,
            cmd::server_cmd::load_model,
            cmd::server_cmd::get_gpu_devices,
            cmd::server_cmd::get_model_metadata,
            cmd::server_cmd::get_api_base_url,
            cmd::server_cmd::start_api_server,
            cmd::server_cmd::stop_api_server,
            cmd::app::track_analytics_event,
            cmd::app::get_commit_hash,
            cmd::app::is_avx2_enabled,
            cmd::app::is_online,
            cmd::files::get_path_dst,
            cmd::app::get_logs,
            cmd::files::open_path,
            cmd::files::get_save_path,
            cmd::files::get_argv,
            cmd::files::get_default_projects_path,
            cmd::audio::get_audio_devices,
            cmd::audio::start_record,
            cmd::app::get_models_folder,
            cmd::app::get_logs_folder,
            cmd::app::show_log_path,
            cmd::app::show_temp_path,
            cmd::files::get_ffmpeg_path,
            cmd::ytdlp::download_audio,
            cmd::media_download::download_media,
            cmd::media_download::cancel_media_download,
            cmd::media_collection::resolve_media_collection,
            cmd::media_subtitles::read_media_subtitles,
            cmd::illustrated_note::create_illustrated_note,
            cmd::illustrated_note::save_illustrated_note,
            cmd::illustrated_note::load_illustrated_note,
            cmd::illustrated_note::read_illustrated_image,
            cmd::media_proxy::media_proxy_settings,
            cmd::media_proxy::media_proxy_save,
            cmd::media_auth::bilibili_auth_status,
            cmd::media_auth::import_bilibili_cookies,
            cmd::media_auth::clear_bilibili_auth,
            cmd::media_auth_qr::start_bilibili_qr_login,
            cmd::media_auth_qr::poll_bilibili_qr_login,
            cmd::media_auth_qr::cancel_bilibili_qr_login,
            cmd::ytdlp::get_temp_path,
            cmd::ytdlp::media_downloader_ready,
            cmd::ytdlp::get_latest_ytdlp_version,
            cmd::app::is_crashed_recently,
            cmd::app::rename_crash_file,
            cmd::app::type_text,
            cmd::permissions::request_system_audio_permission,
            cmd::permissions::open_system_audio_settings,
            cmd::permissions::get_system_audio_permission_status,
            cmd::permissions::get_microphone_permission_status,
            cmd::permissions::request_microphone_permission,
            cmd::permissions::open_microphone_settings,
            cmd::permissions::get_screen_recording_permission_status,
            cmd::permissions::request_screen_recording_permission,
            cmd::permissions::open_screen_recording_settings,
            dictation_indicator::get_dictation_indicator_enabled,
            dictation_indicator::set_dictation_indicator_enabled,
            dictation_indicator::show_dictation_indicator,
            dictation_indicator::get_dictation_indicator_state,
            dictation_indicator::dictation_indicator_ready,
            dictation_indicator::hide_dictation_indicator,
            meeting_prompt::get_meeting_detection_enabled,
            meeting_prompt::set_meeting_detection_enabled,
            meeting_prompt::get_meeting_prompt_state,
            meeting_prompt::dismiss_meeting_prompt,
            meeting_prompt::meeting_prompt_ready
        ])
        .build(tauri::generate_context!())
        .expect("error while building tauri application");

    app.run(|app, event| match event {
        // Clicking the dock icon while the window is hidden in the tray has to bring it back;
        // macOS reports the click here rather than as a window event.
        #[cfg(target_os = "macos")]
        tauri::RunEvent::Reopen { has_visible_windows, .. } => {
            if !has_visible_windows {
                tray::show_main_window(app);
            }
        }
        tauri::RunEvent::ExitRequested { .. } | tauri::RunEvent::Exit => {
            app.state::<agents::AgentState>().cancel_all();
            cloud_asr::cancel_all();
            cloud_asr::live::cancel_all();
            // Both events fire on a normal quit (and the tray's `app.exit(0)` bypasses the
            // webview entirely), so report the clean exit exactly once, from whichever
            // arrives first. Nothing here prevents the exit, so this is never a false signal.
            if !EXIT_REPORTED.swap(true, std::sync::atomic::Ordering::SeqCst) {
                analytics::track_event_handle(app, analytics::events::APP_EXITED);
                // Bounded: a slow or unreachable ingest host must not hold up quitting.
                analytics::flush_events_bounded(app, std::time::Duration::from_secs(2));
            }
            // A base URL left in the config file would point an agent at a dead port.
            cmd::config::set_api_base_url(app, None).log_error();
            let mutex = app.state::<tokio::sync::Mutex<setup::ServerState>>();
            if let Ok(mut guard) = mutex.try_lock() {
                if let Some(ref mut process) = guard.process {
                    process.kill();
                }
            };
            // Drop the handoff router so the iroh endpoint closes cleanly.
            let handoff = app.state::<tokio::sync::Mutex<Option<handoff::HandoffState>>>();
            if let Ok(mut guard) = handoff.try_lock() {
                guard.take();
            };
        }
        _ => {}
    });
    Ok(())
}
