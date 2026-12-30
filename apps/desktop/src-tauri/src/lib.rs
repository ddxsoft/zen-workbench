pub mod discovery;
pub mod error;
pub mod ipc;
mod managed;
pub mod profile;
pub mod sidecar;
pub mod sse;
pub mod state;
mod tray;

use ipc::AppRuntime;
use std::sync::atomic::Ordering;
use tauri::{Manager, RunEvent, WindowEvent};

pub fn run() {
    let _ = tracing_subscriber::fmt()
        .with_env_filter(tracing_subscriber::EnvFilter::from_default_env())
        .try_init();
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _, _| {
            tray::restore_main_window(app)
        }))
        .plugin(tauri_plugin_dialog::init())
        .setup(|app| {
            let bin = std::env::current_exe()?
                .with_file_name(format!("zen-personal{}", std::env::consts::EXE_SUFFIX));
            let store = state::DesktopStateStore::new(
                app.path().app_data_dir()?.join("desktop-state.json"),
            );
            app.manage(AppRuntime::new(bin, store)?);
            tray::install(app.handle())?;
            tray::start_reaper(app.handle().clone());
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            ipc::workbench_fetch,
            ipc::workbench_abort_fetch,
            ipc::workbench_open_sse,
            ipc::workbench_close_sse,
            ipc::desktop_bootstrap,
            ipc::desktop_open_workspace,
            ipc::desktop_switch_workspace,
            ipc::desktop_list_workspaces,
            ipc::desktop_remove_recent_workspace,
            ipc::desktop_restart_workspace
        ])
        .on_page_load(|webview, payload| {
            if matches!(payload.event(), tauri::webview::PageLoadEvent::Started) {
                if let Some(rt) = webview.try_state::<AppRuntime>() {
                    rt.sse_registry.cancel_all();
                    rt.fetch_registry.cancel_all();
                }
            }
        })
        .on_window_event(|window, event| {
            let Some(rt) = window.try_state::<AppRuntime>() else {
                return;
            };
            match event {
                WindowEvent::CloseRequested { api, .. }
                    if tray::hide_on_close(
                        rt.close_to_tray,
                        rt.is_quitting.load(Ordering::SeqCst),
                    ) =>
                {
                    api.prevent_close();
                    let _ = window.hide();
                }
                WindowEvent::Destroyed => {
                    rt.sse_registry.cancel_all();
                    rt.fetch_registry.cancel_all();
                }
                _ => {}
            }
        })
        .build(tauri::generate_context!())
        .expect("Cannot initialize Zen Workbench");
    app.run(|app, event| match event {
        RunEvent::ExitRequested { api, .. } => {
            // Repeated OS quit requests cannot bypass a shutdown already in progress.
            if !app
                .state::<AppRuntime>()
                .shutdown_complete
                .load(Ordering::SeqCst)
            {
                api.prevent_exit();
                tray::trigger_graceful_quit(app.clone());
            }
        }
        #[cfg(target_os = "macos")]
        RunEvent::Reopen {
            has_visible_windows: false,
            ..
        } => tray::restore_main_window(app),
        _ => {}
    });
}
