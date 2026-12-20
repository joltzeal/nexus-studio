pub mod core;

fn configure_main_window(config: &mut tauri::Config) {
    if config.identifier != "com.raccoon.desktop" {
        return;
    }
    let v2: tauri::Config = serde_json::from_str(include_str!("../tauri.v2.conf.json"))
        .expect("Raccoon v2 must embed a valid window configuration");
    let chrome = v2
        .app
        .windows
        .into_iter()
        .find(|window| window.label == "main")
        .expect("Raccoon v2 must define its main window");
    if let Some(window) = config
        .app
        .windows
        .iter_mut()
        .find(|window| window.label == "main")
    {
        window.title_bar_style = chrome.title_bar_style;
        window.hidden_title = chrome.hidden_title;
        window.traffic_light_position = chrome.traffic_light_position;
        window.drag_drop_enabled = chrome.drag_drop_enabled;
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    core::companion_bridge::maybe_run_native_messaging_host();
    use std::sync::{
        Arc,
        atomic::{AtomicU8, Ordering},
    };
    const EXIT_READY: u8 = 0;
    const EXIT_STOPPING_BROWSERS: u8 = 1;
    const EXIT_BROWSERS_HANDLED: u8 = 2;
    let exit_phase = Arc::new(AtomicU8::new(EXIT_READY));
    use tauri::Manager;
    let mut context = tauri::generate_context!();
    configure_main_window(context.config_mut());
    let builder = tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            core::workbench_settings::show_main_window(app);
        }))
        .plugin(tauri_plugin_deep_link::init())
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_dialog::init());
    #[cfg(not(debug_assertions))]
    let builder = builder.plugin(tauri_plugin_updater::Builder::new().build());
    builder
        .setup(|app| {
            #[cfg(not(target_os = "macos"))]
            if app.config().identifier == "com.raccoon.desktop"
                && let Some(window) = app.get_webview_window("main")
            {
                window.set_decorations(false)?;
            }
            core::plugin_service::initialize(app)?;
            app.manage(Arc::new(
                core::browser::lease::ProfileAutomationLeaseRegistry::new(),
            ));
            core::script_tasks::initialize(app).map_err(std::io::Error::other)?;
            core::workbench_settings::initialize(app.handle()).map_err(std::io::Error::other)?;
            core::automation::host::initialize(app).map_err(std::io::Error::other)?;
            core::automation::http::initialize(app).map_err(std::io::Error::other)?;
            core::assistant::initialize(app).map_err(std::io::Error::other)?;
            core::companion_bridge::initialize(app).map_err(std::io::Error::other)?;
            if let Some(windows) = app.try_state::<Arc<core::window_service::WindowService>>() {
                windows.set_app_handle(app.handle().clone());
            }
            #[cfg(target_os = "macos")]
            if let Some(window) = app.get_webview_window("main") {
                let ns_window = window.ns_window()?;
                unsafe {
                    let window = &*ns_window.cast::<objc2_app_kit::NSWindow>();
                    window.setMovableByWindowBackground(false);
                }
            }
            Ok(())
        })
        .on_window_event(core::workbench_settings::window_event)
        .invoke_handler(tauri::generate_handler![
            core::automation::commands::browser_automation_available,
            core::assistant::commands::assistant_provider_list,
            core::assistant::commands::assistant_provider_save,
            core::assistant::commands::assistant_provider_delete,
            core::assistant::commands::assistant_provider_test,
            core::assistant::commands::assistant_provider_models_fetch,
            core::assistant::commands::assistant_audio_transcribe,
            core::assistant::commands::assistant_settings_get,
            core::assistant::commands::assistant_settings_save,
            core::assistant::commands::assistant_storage_stats,
            core::assistant::commands::assistant_history_clear,
            core::assistant::commands::assistant_session_list,
            core::assistant::commands::assistant_session_create,
            core::assistant::commands::assistant_session_rename,
            core::assistant::commands::assistant_session_pin,
            core::assistant::commands::assistant_session_delete,
            core::assistant::commands::assistant_session_messages_get,
            core::assistant::commands::assistant_run_start,
            core::assistant::commands::assistant_run_regenerate,
            core::assistant::commands::assistant_run_cancel,
            core::assistant::commands::assistant_approval_decide,
            core::assistant::commands::assistant_mention_search,
            core::assistant::commands::assistant_attachment_save,
            core::assistant::commands::assistant_attachment_read,
            core::assistant::commands::assistant_takeover_resume,
            core::assistant::commands::assistant_mcp_list,
            core::assistant::commands::assistant_mcp_save,
            core::assistant::commands::assistant_mcp_delete,
            core::assistant::commands::assistant_mcp_toggle,
            core::assistant::commands::assistant_mcp_probe,
            core::assistant::commands::assistant_mcp_tools_list,
            core::assistant::commands::assistant_export_open,
            core::assistant::commands::assistant_export_reveal,
            core::assistant::commands::assistant_export_list,
            core::assistant::commands::assistant_export_preview,
            core::assistant::commands::assistant_export_delete,
            core::assistant::commands::assistant_export_attach_to_session,
            core::assistant::commands::assistant_session_export_markdown,
            core::assistant::commands::assistant_audit_list,
            core::assistant::commands::assistant_session_l1_allows_list,
            core::assistant::commands::assistant_session_l1_allows_revoke,
            core::assistant::commands::assistant_session_leases_list,
            core::assistant::commands::assistant_session_lease_release,
            core::assistant::commands::assistant_memory_list,
            core::assistant::commands::assistant_memory_save,
            core::assistant::commands::assistant_memory_delete,
            core::assistant::commands::assistant_webhook_list,
            core::assistant::commands::assistant_webhook_save,
            core::assistant::commands::assistant_webhook_delete,
            core::assistant::commands::assistant_webhook_test,
            core::assistant::commands::assistant_schedule_list,
            core::assistant::commands::assistant_schedule_save,
            core::assistant::commands::assistant_schedule_toggle,
            core::assistant::commands::assistant_schedule_delete,
            core::assistant::commands::assistant_schedule_run_now,
            core::assistant::commands::assistant_schedule_runs_list,
            core::automation::commands::browser_automation_capabilities,
            core::automation::commands::browser_automation_list,
            core::automation::commands::browser_automation_create,
            core::automation::commands::browser_automation_save,
            core::automation::commands::browser_automation_delete,
            core::automation::commands::browser_automation_duplicate,
            core::automation::commands::browser_automation_attach,
            core::automation::commands::browser_automation_detach,
            core::automation::commands::browser_automation_attached,
            core::automation::commands::browser_automation_screencast,
            core::automation::commands::browser_automation_call,
            core::automation::commands::browser_automation_launch,
            core::automation::commands::browser_automation_pick,
            core::automation::commands::browser_automation_run,
            core::automation::commands::browser_automation_run_stop,
            core::automation::commands::browser_automation_run_status,
            core::automation::commands::browser_automation_run_reconcile,
            core::automation::commands::browser_automation_fleet,
            core::automation::commands::browser_automation_fleet_window,
            core::automation::commands::browser_automation_tls_fingerprints,
            core::automation::commands::browser_automation_modules,
            core::automation::commands::browser_automation_module_permissions,
            core::automation::commands::browser_automation_module_grant,
            core::automation::commands::browser_automation_module_install,
            core::automation::commands::browser_automation_module_remove,
            core::automation::commands::browser_automation_modules_dir,
            core::automation::commands::browser_automation_export,
            core::automation::commands::browser_automation_import,
            core::automation::commands::browser_automation_display,
            core::automation::http::browser_automation_http_start,
            core::automation::http::browser_automation_http_status,
            core::automation::http::browser_automation_http_stop,
            core::automation::http::browser_automation_http_token,
            core::automation::http::browser_automation_http_rotate_token,
            core::automation::http::browser_automation_mcp_download,
            core::workbench_settings::workbench_settings_get,
            core::workbench_settings::workbench_settings_set,
            core::workbench_settings::workbench_info,
            core::workbench_settings::workbench_storage_reveal,
            core::data_root::data_root_get,
            core::data_root::data_root_migrate,
            core::profile_templates::browser_profile_template_list,
            core::profile_templates::browser_profile_template_save,
            core::profile_templates::browser_profile_template_delete,
            core::external_url::external_url_open,
            core::configuration_service::configuration_file_export,
            core::plugin_pdf_export::plugin_pdf_export,
            core::configuration_service::configuration_file_import,
            core::browser::proxy_library::browser_proxy_list,
            core::browser::proxy_library::browser_proxy_save,
            core::browser::proxy_library::browser_proxy_delete,
            core::browser::proxy_library::browser_proxy_usage,
            core::window_service::browser_plugin_proxy_usage,
            core::browser::proxy_library::browser_proxy_rotation_ids,
            core::browser::proxy_library::browser_proxy_rotation_get,
            core::browser::proxy_library::browser_proxy_rotation_set,
            core::browser::proxy_library::browser_proxy_change_ip,
            core::browser::proxy_library::browser_proxy_full_test,
            core::browser::proxy_library::browser_proxy_last_test,
            core::browser::proxy_library::browser_proxy_history,
            core::browser::proxy_library::browser_proxy_bulk_parse,
            core::browser::proxy_library::browser_proxy_bulk_save,
            core::browser::proxy_library::browser_proxy_bulk_import,
            core::payment_verify::browser_payment_verify_proxies,
            core::payment_verify::browser_payment_verify_profile,
            core::clipboard::browser_clipboard_read,
            core::clipboard::browser_clipboard_write,
            core::window_service::browser_window_list,
            core::window_service::browser_workspace_poll,
            core::workbench_tags::browser_tag_list,
            core::workbench_tags::browser_tag_save,
            core::workbench_tags::browser_tag_delete,
            core::workbench_tags::browser_tag_assign,
            core::workbench_trash::browser_trash_list,
            core::workbench_trash::browser_profile_trash,
            core::workbench_trash::browser_trash_restore,
            core::workbench_trash::browser_trash_purge,
            core::workbench_trash::browser_trash_empty,
            core::window_service::browser_window_create,
            core::profile_copy::browser_window_copy_prepare,
            core::profile_copy::browser_window_copy,
            core::window_service::browser_window_update,
            core::window_service::browser_window_update_note,
            core::window_service::browser_window_move_group,
            core::window_service::browser_window_delete,
            core::window_service::browser_window_start,
            core::window_service::launch_cancel,
            core::window_service::browser_window_stop,
            core::window_service::browser_profile_protect,
            core::window_service::browser_profile_unlock,
            core::window_service::browser_profile_seal,
            core::window_service::browser_profile_unprotect,
            core::window_service::browser_profile_change_password,
            core::browser::sync::browser_sync_start,
            core::browser::sync::browser_sync_status,
            core::browser::sync::browser_sync_set_paused,
            core::browser::sync::browser_sync_arrange,
            core::browser::sync::browser_sync_stop,
            core::browser::sync::browser_sync_set_excluded,
            core::browser::sync::browser_sync_close_panel,
            core::window_service::browser_cloakbrowser_cleanup,
            core::window_service::browser_cloakbrowser_sessions,
            core::window_service::browser_connection_list,
            core::window_service::browser_managed_cloakbrowser_set,
            core::window_service::browser_managed_aliasmode_set,
            core::window_service::browser_managed_shardbrowser_set,
            core::window_service::browser_managed_camoufox_set,
            core::camoufox_kernels::camoufox_kernel_status,
            core::camoufox_kernels::camoufox_kernel_check_latest,
            core::camoufox_kernels::camoufox_kernel_download,
            core::camoufox_kernels::camoufox_kernel_ensure,
            core::camoufox_kernels::camoufox_kernel_cancel,
            core::camoufox_kernels::camoufox_kernel_delete,
            core::shardbrowser_kernels::shardbrowser_kernel_status,
            core::shardbrowser_kernels::shardbrowser_kernel_check_latest,
            core::shardbrowser_kernels::shardbrowser_kernel_download,
            core::shardbrowser_kernels::shardbrowser_kernel_ensure,
            core::shardbrowser_kernels::shardbrowser_kernel_cancel,
            core::shardbrowser_kernels::shardbrowser_kernel_delete,
            core::shardbrowser_kernels::shardbrowser_kernel_repair,
            core::shardbrowser_kernels::shardbrowser_fingerprint_status,
            core::shardbrowser_kernels::shardbrowser_fingerprint_sync,
            core::shardbrowser_fingerprints::shardbrowser_fingerprint_list,
            core::shardbrowser_fingerprints::shardbrowser_fingerprint_library,
            core::shardbrowser_fingerprints::shardbrowser_fingerprint_import,
            core::shardbrowser_fingerprints::shardbrowser_fingerprint_delete,
            core::shardbrowser_fingerprints::shardbrowser_fingerprint_dir,
            core::shardbrowser_fingerprints::shardbrowser_fingerprint_reveal,
            core::shardbrowser_fingerprints::shardbrowser_fingerprint_enrich_picks,
            core::shardbrowser_fingerprints::shardbrowser_profile_config,
            core::shardbrowser_fingerprints::shardbrowser_host_hardware,
            core::shardbrowser_fingerprints::shardbrowser_host_screen,
            core::shardbrowser_bookmarks::shardbrowser_bookmark_list,
            core::shardbrowser_bookmarks::shardbrowser_bookmark_save,
            core::shardbrowser_bookmarks::shardbrowser_bookmark_delete,
            core::shardbrowser_bookmarks::shardbrowser_bookmark_delete_many,
            core::shardbrowser_extensions::shardbrowser_extension_list,
            core::shardbrowser_extensions::shardbrowser_extension_import,
            core::shardbrowser_extensions::shardbrowser_extension_import_url,
            core::shardbrowser_extensions::shardbrowser_extension_delete,
            core::shardbrowser_extensions::shardbrowser_extension_updates,
            core::shardbrowser_extensions::shardbrowser_extension_updates_check,
            core::shardbrowser_extensions::shardbrowser_extension_update,
            core::shardbrowser_extensions::shardbrowser_extension_link_source,
            core::shardbrowser_extensions::shardbrowser_extension_update_cancel,
            core::shardbrowser_extensions::shardbrowser_extension_update_skip,
            core::shardbrowser_extensions::shardbrowser_extension_set_auto_add,
            core::shardbrowser_extensions::shardbrowser_extension_set_folders,
            core::shardbrowser_gpu::shardbrowser_gpu_caps,
            core::shardbrowser_gpu::shardbrowser_gpu_compat,
            core::shardbrowser_profiles::shardbrowser_cookies_import,
            core::shardbrowser_profiles::shardbrowser_cookies_export_to_file,
            core::shardbrowser_profiles::shardbrowser_profile_clear_local_data,
            core::shardbrowser_profiles::shardbrowser_profile_cdp,
            core::shardbrowser_profiles::shardbrowser_profile_focus,
            core::shardbrowser_profiles::browser_window_set_pin,
            core::shardbrowser_profiles::browser_window_set_color,
            core::aliasmode_kernels::aliasmode_kernel_status,
            core::aliasmode_kernels::aliasmode_kernel_job,
            core::aliasmode_kernels::aliasmode_kernel_check_latest,
            core::aliasmode_kernels::aliasmode_kernel_download,
            core::aliasmode_kernels::aliasmode_kernel_ensure,
            core::aliasmode_kernels::aliasmode_kernel_cancel,
            core::aliasmode_kernels::aliasmode_kernel_delete,
            core::aliasmode_fonts::aliasmode_font_pack_status,
            core::aliasmode_fonts::aliasmode_font_pack_download,
            core::aliasmode_fonts::aliasmode_font_pack_ensure,
            core::aliasmode_fonts::aliasmode_font_pack_cancel,
            core::aliasmode_fonts::aliasmode_font_pack_delete,
            core::window_service::browser_connection_save,
            core::window_service::browser_connection_probe,
            core::window_service::browser_bitbrowser_launch,
            core::window_service::browser_bitbrowser_detect_endpoint,
            core::window_service::browser_connection_confirm,
            core::window_service::browser_connection_activate,
            core::window_service::browser_profile_discover,
            core::window_service::browser_group_list,
            core::window_service::browser_window_attach,
            core::window_service::browser_window_sync_all,
            core::window_service::browser_bitbrowser_arrange,
            core::window_service::browser_bitbrowser_reset_closing,
            core::window_service::browser_bitbrowser_clear_cache,
            core::window_service::browser_bitbrowser_clear_cookies,
            core::window_service::browser_operation_list,
            core::window_service::browser_operation_get,
            core::window_service::browser_operation_reconcile,
            core::window_service::browser_operation_resolve,
            core::transfer_service::window_transfer_pick,
            core::transfer_service::window_transfer_recovery_status,
            core::transfer_service::window_transfer_export,
            core::transfer_service::window_transfer_inspect,
            core::transfer_service::window_transfer_import,
            core::transfer_service::window_sync_offer,
            core::transfer_service::window_sync_receive,
            core::transfer_service::window_sync_status,
            core::transfer_service::window_sync_cancel,
            core::transfer_service::window_sync_import,
            core::updater_service::app_update_restore_cached,
            core::updater_service::app_update_check,
            core::updater_service::app_update_download,
            core::updater_service::app_update_install,
            core::updater_service::app_update_begin_install,
            core::kernel_service::cloakbrowser_font_diagnostics,
            core::kernel_service::kernel_status,
            core::kernel_service::kernel_check_latest,
            core::kernel_service::kernel_download,
            core::kernel_service::kernel_delete,
            core::license_service::license_status,
            core::license_service::license_seats,
            core::license_service::license_set,
            core::license_service::license_remove,
            core::license_service::license_claim_start,
            core::license_service::license_claim_poll,
            core::network_proxy::network_proxy_get,
            core::network_proxy::network_proxy_set,
            core::group_store::browser_folder_list,
            core::group_store::browser_folder_create,
            core::group_store::browser_folder_update,
            core::group_store::browser_folder_delete,
            core::plugin_service::plugin_catalog,
            core::script_tasks::script_task_catalog,
            core::script_tasks::script_task_import_dir,
            core::script_tasks::script_task_remove,
            core::script_tasks::script_task_runs,
            core::script_tasks::script_task_run,
            core::script_tasks::script_task_cancel,
            core::plugin_ui::plugin_ui_command,
            core::plugin_ui::plugin_ui_task_command,
            core::plugin_ui::plugin_ui_profiles,
            core::plugin_service::plugin_license_status,
            core::plugin_service::plugin_license_activate,
            core::plugin_service::laboratory_license_status,
            core::plugin_service::laboratory_license_activate,
            core::plugin_service::plugin_proxy_providers,
            core::plugin_service::plugin_install,
            core::plugin_service::plugin_uninstall,
            core::plugin_service::plugin_call,
            core::plugin_service::plugin_market_status,
            core::plugin_service::plugin_market_set_store,
            core::plugin_service::plugin_market_refresh,
            core::plugin_service::plugin_market_install,
            core::agent::commands::sales_agent_batch_create,
            core::agent::commands::sales_agent_batch_list,
            core::agent::commands::sales_agent_batch_get,
            core::agent::commands::sales_agent_batch_control,
            core::agent::commands::sales_agent_events,
            core::agent::commands::sales_agent_preflight,
            core::agent::commands::sales_agent_job_control,
            core::agent::commands::sales_agent_items,
            core::agent::commands::sales_agent_item_control,
            core::agent::commands::sales_agent_artifact_preview,
            core::agent::commands::sales_agent_workspace_list,
            core::agent::commands::sales_agent_workspace_get,
            core::agent::commands::sales_agent_workspace_save,
            core::agent::commands::sales_agent_workspace_delete,
            core::agent::commands::sales_agent_usage,
            core::agent::commands::sales_agent_model_requests,
            core::agent::commands::sales_agent_retention_preview,
            core::agent::commands::sales_agent_retention_clean,
            core::agent::commands::sales_agent_attention,
            core::agent::commands::sales_agent_related,
            core::agent::commands::sales_agent_schedule_list,
            core::agent::commands::sales_agent_schedule_save,
            core::agent::commands::sales_agent_schedule_delete,
            core::agent::commands::sales_agent_schedule_run_now,
            core::agent::commands::sales_agent_batch_retry_attention,
            core::agent::commands::sales_agent_store_profiles,
            core::agent::commands::sales_agent_store_listings,
            core::agent::commands::sales_agent_store_conversations,
            core::agent::commands::sales_agent_store_messages,
            core::agent::commands::sales_agent_site_catalog,
            core::agent::commands::sales_agent_accounts_list,
            core::agent::commands::sales_agent_account_get,
            core::agent::commands::sales_agent_account_save,
            core::agent::commands::sales_agent_account_delete,
            core::agent::commands::sales_agent_account_import,
            core::agent::commands::sales_agent_account_bind,
            core::agent::commands::sales_agent_account_unbind,
            core::agent::commands::sales_agent_account_bindings,
            core::agent::commands::sales_agent_account_set_mailbox,
            core::agent::commands::sales_agent_account_set_address,
            core::agent::commands::sales_agent_account_set_phone,
            core::agent::commands::sales_agent_account_delete_batch,
            core::agent::commands::sales_agent_account_bind_batch,
            core::agent::commands::sales_agent_account_fetch_otp,
            core::agent::commands::sales_agent_order_watch_get,
            core::agent::commands::sales_agent_order_watch_save,
            core::agent::commands::sales_agent_order_watch_set_enabled,
            core::agent::commands::sales_agent_order_watch_bark_test,
            core::team_sync::commands::raccoon_space_state,
            core::team_sync::commands::raccoon_space_set_device_name,
            core::team_sync::commands::raccoon_space_switch,
            core::team_sync::commands::raccoon_sync_connect,
            core::team_sync::commands::raccoon_sync_disconnect,
            core::team_sync::commands::raccoon_sync_set_kinds,
            core::team_sync::commands::raccoon_sync_now,
            core::team_sync::commands::raccoon_sync_invite,
            core::team_sync::commands::raccoon_profile_sync_states,
            core::team_sync::commands::raccoon_profile_sync_set,
            core::team_sync::commands::raccoon_profile_lease_takeover,
            core::team_sync::commands::raccoon_team_join,
            core::team_sync::commands::raccoon_team_enter_personal_server,
            core::team_sync::commands::raccoon_team_leave,
            core::team_sync::commands::raccoon_team_overview,
            core::team_sync::commands::raccoon_team_rename,
            core::team_sync::commands::raccoon_team_member_create,
            core::team_sync::commands::raccoon_team_member_set_active,
            core::team_sync::commands::raccoon_team_member_delete,
            core::team_sync::commands::raccoon_team_member_reissue,
            core::team_sync::commands::raccoon_team_member_set_grants,
            core::team_sync::commands::raccoon_team_plugin_lock,
            core::team_sync::commands::raccoon_team_trash_restore,
            core::team_sync::commands::raccoon_team_trash_purge,
            core::team_sync::commands::raccoon_team_publish_from_personal,
            core::team_sync::commands::raccoon_team_profile_membership,
            core::team_sync::commands::raccoon_team_unpublish_profiles,
            core::team_sync::commands::raccoon_team_publish_preview,
            core::team_sync::commands::raccoon_profile_sync_remove_remote,
            core::team_sync::commands::raccoon_sync_activity,
            core::team_sync::commands::raccoon_team_archive_to_personal
        ])
        .build(context)
        .expect("Raccoon could not initialize its desktop runtime")
        .run(move |app, event| {
            use tauri::Manager;
            #[cfg(target_os = "macos")]
            if matches!(event, tauri::RunEvent::Reopen { .. })
                && core::workbench_settings::is_v2_workbench(app)
                && app
                    .get_webview_window("main")
                    .is_some_and(|window| matches!(window.is_visible(), Ok(false)))
            {
                core::workbench_settings::show_main_window(app);
            }
            if let tauri::RunEvent::ExitRequested { code, api, .. } = &event
                && let Some(windows) = app.try_state::<Arc<core::window_service::WindowService>>()
            {
                if *code == Some(tauri::RESTART_EXIT_CODE) {
                    windows.shutdown_all();
                } else if exit_phase.load(Ordering::Acquire) != EXIT_BROWSERS_HANDLED {
                    api.prevent_exit();
                    if exit_phase
                        .compare_exchange(
                            EXIT_READY,
                            EXIT_STOPPING_BROWSERS,
                            Ordering::AcqRel,
                            Ordering::Acquire,
                        )
                        .is_ok()
                    {
                        let app = app.clone();
                        let windows = Arc::clone(&windows);
                        let exit_phase = exit_phase.clone();
                        let code = code.unwrap_or(0);
                        tauri::async_runtime::spawn_blocking(move || {
                            windows.shutdown_all();
                            exit_phase.store(EXIT_BROWSERS_HANDLED, Ordering::Release);
                            app.exit(code);
                        });
                    }
                    return;
                }
            }
            if matches!(
                event,
                tauri::RunEvent::ExitRequested { .. } | tauri::RunEvent::Exit
            ) {
                if let Some(automation) =
                    app.try_state::<std::sync::Arc<core::automation::AutomationService>>()
                {
                    automation.shutdown();
                }
                if let Some(assistant) =
                    app.try_state::<std::sync::Arc<core::assistant::AssistantService>>()
                {
                    assistant.shutdown();
                }
                if let Some(agent) = app.try_state::<std::sync::Arc<core::agent::AgentService>>() {
                    agent.shutdown();
                }
                if let Some(host) = app.try_state::<std::sync::Arc<core::plugin_host::PluginHost>>()
                {
                    host.shutdown();
                }
            }
        });
}

#[cfg(test)]
mod window_chrome_tests {
    use super::configure_main_window;

    fn stale_v2_config() -> tauri::Config {
        let mut config: tauri::Config =
            serde_json::from_str(include_str!("../tauri.conf.json")).unwrap();
        config.identifier = "com.raccoon.desktop".into();
        config
    }

    #[test]
    fn stale_v2_cli_config_gets_overlay_chrome() {
        let mut config = stale_v2_config();
        assert_eq!(
            config.app.windows[0].title_bar_style,
            tauri::TitleBarStyle::Visible
        );

        configure_main_window(&mut config);

        let main = &config.app.windows[0];
        assert_eq!(main.title_bar_style, tauri::TitleBarStyle::Overlay);
        assert!(main.hidden_title);
        assert!(main.decorations);
        assert!(!main.drag_drop_enabled);
        let position = main.traffic_light_position.as_ref().unwrap();
        assert_eq!((position.x, position.y), (14.0, 21.0));
    }

    #[test]
    fn v2_chrome_preserves_window_state_and_other_windows() {
        let mut config = stale_v2_config();
        config.app.windows[0].width = 1120.0;
        config.app.windows[0].height = 760.0;
        config.app.windows[0].visible = false;
        let mut fleet = config.app.windows[0].clone();
        fleet.label = "automation-fleet-test".into();
        config.app.windows.push(fleet.clone());
        let security = config.app.security.clone();

        configure_main_window(&mut config);

        let main = &config.app.windows[0];
        assert_eq!((main.width, main.height), (1120.0, 760.0));
        assert!(!main.visible);
        assert_eq!(config.app.windows[1], fleet);
        assert_eq!(config.app.security, security);
    }

    #[test]
    fn other_entries_keep_their_native_chrome() {
        for identifier in ["com.nexusstudio.desktop", "com.raccoon.preview"] {
            let mut config = stale_v2_config();
            config.identifier = identifier.into();
            let expected = config.clone();

            configure_main_window(&mut config);

            assert_eq!(config, expected);
        }
    }
}
