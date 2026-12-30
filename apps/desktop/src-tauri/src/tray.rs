use crate::{
    ipc::{execute_desktop_list_workspaces, AppRuntime, WorkspaceListPayload},
    sidecar::SidecarSummaryDto,
};
use std::{sync::atomic::Ordering, time::Duration};
#[cfg(not(target_os = "macos"))]
use tauri::tray::{MouseButton, MouseButtonState, TrayIconEvent};
use tauri::{
    menu::{Menu, MenuItem, PredefinedMenuItem, Submenu},
    tray::TrayIconBuilder,
    AppHandle, Emitter, Manager,
};
const TRAY_ID: &str = "zen-workbench";
pub fn hide_on_close(preference: bool, quitting: bool) -> bool {
    preference && !quitting
}
fn recent_id(id: &str) -> Option<&str> {
    id.strip_prefix("recent:").filter(|s| !s.is_empty())
}
fn status_text(s: &SidecarSummaryDto) -> String {
    format!(
        "托管引擎：{}/{} · 外部接入：{}",
        s.managed_count, s.max_managed, s.external_count
    )
}
pub fn restore_main_window(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
    }
}
pub fn trigger_graceful_quit(app: AppHandle) {
    if app
        .state::<AppRuntime>()
        .is_quitting
        .swap(true, Ordering::SeqCst)
    {
        return;
    }
    tauri::async_runtime::spawn(async move {
        if let Err(e) = app.state::<AppRuntime>().shutdown().await {
            tracing::error!("Shutdown state flush failed: {e}");
        }
        app.exit(0);
    });
}

fn menu(app: &AppHandle, list: &WorkspaceListPayload) -> tauri::Result<Menu<tauri::Wry>> {
    let item =
        |id: &str, title: &str, enabled| MenuItem::with_id(app, id, title, enabled, None::<&str>);
    let show = item("show", "打开 Zen Workbench", true)?;
    let open = item("open_folder", "打开文件夹...", true)?;
    let recent = Submenu::with_id(
        app,
        "recent",
        "最近工作区",
        !list.recent_workspaces.is_empty(),
    )?;
    for ws in &list.recent_workspaces {
        let label = if list.active_instance_id.as_ref() == Some(&ws.instance_id) {
            format!("✓ {}", ws.label)
        } else {
            ws.label.clone()
        };
        recent.append(&item(
            &format!("recent:{}", ws.instance_id),
            &label.replace('&', "&&"),
            true,
        )?)?;
    }
    let status = item("status", &status_text(&list.sidecar_summary), false)?;
    let sep = PredefinedMenuItem::separator(app)?;
    let quit = item("quit", "彻底退出 Zen Workbench", true)?;
    Menu::with_items(app, &[&show, &open, &recent, &status, &sep, &quit])
}

fn action(app: &AppHandle, id: &str) {
    match id {
        "quit" => trigger_graceful_quit(app.clone()),
        "show" => restore_main_window(app),
        "open_folder" => {
            restore_main_window(app);
            let _ = app.emit_to("main", "desktop://request-open-folder", ());
        }
        _ => {
            if let Some(instance_id) = recent_id(id) {
                restore_main_window(app);
                // M3 owns the UI switch epoch and must retire the old transport first.
                let _ = app.emit_to(
                    "main",
                    "desktop://request-switch-workspace",
                    serde_json::json!({"instance_id":instance_id}),
                );
            }
        }
    }
}
pub fn install(app: &AppHandle) -> Result<(), Box<dyn std::error::Error>> {
    let rt = app.state::<AppRuntime>();
    let initial = tauri::async_runtime::block_on(execute_desktop_list_workspaces(&rt))?;
    let mut builder = TrayIconBuilder::with_id(TRAY_ID)
        .menu(&menu(app, &initial)?)
        .tooltip("Zen Workbench")
        .show_menu_on_left_click(cfg!(target_os = "macos"));
    if let Some(icon) = app.default_window_icon() {
        builder = builder.icon(icon.clone());
    }
    builder
        .on_menu_event(|app, event| action(app, event.id().as_ref()))
        .on_tray_icon_event(|tray, event| {
            #[cfg(not(target_os = "macos"))]
            if matches!(
                event,
                TrayIconEvent::Click {
                    button: MouseButton::Left,
                    button_state: MouseButtonState::Up,
                    ..
                } | TrayIconEvent::DoubleClick {
                    button: MouseButton::Left,
                    ..
                }
            ) {
                restore_main_window(tray.app_handle());
            }
            #[cfg(target_os = "macos")]
            let _ = (tray, event);
        })
        .build(app)?;
    let mut events = rt.pool.subscribe();
    let mut changes = rt.changes();
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let rt = app.state::<AppRuntime>();
        loop {
            tokio::select! {
                result = events.recv() => match result {
                    Ok(event) => {
                        let _ = app.emit_to("main", "desktop://sidecar-status", event);
                    }
                    Err(tokio::sync::broadcast::error::RecvError::Closed) => break,
                    Err(tokio::sync::broadcast::error::RecvError::Lagged(_)) => {}
                },
                result = changes.changed() => {
                    if result.is_err() {
                        break;
                    }
                }
            }
            if rt.is_quitting.load(Ordering::Acquire) {
                break;
            }
            if let Ok(list) = execute_desktop_list_workspaces(&rt).await {
                if let Some(tray) = app.tray_by_id(TRAY_ID) {
                    if let Err(e) = menu(&app, &list).and_then(|menu| tray.set_menu(Some(menu))) {
                        tracing::warn!("Tray update failed: {e}");
                    }
                }
            }
        }
    });
    Ok(())
}
pub fn start_reaper(app: AppHandle) {
    tauri::async_runtime::spawn(async move {
        let rt = app.state::<AppRuntime>();
        let mut idle = tokio::time::interval(Duration::from_secs(30));
        let mut health = tokio::time::interval(Duration::from_secs(2));
        loop {
            tokio::select! {
                _ = idle.tick() => rt.pool.reap_idle().await,
                _ = health.tick() => rt.pool.reap_crashed().await,
            }
            if rt.is_quitting.load(Ordering::Acquire) {
                break;
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn status_and_actions() {
        let s = SidecarSummaryDto {
            managed_count: 1,
            external_count: 3,
            max_managed: 2,
        };
        assert_eq!(status_text(&s), "托管引擎：1/2 · 外部接入：3");
        assert_eq!(recent_id("recent:ws_42"), Some("ws_42"));
        assert_eq!(recent_id("quit"), None);
        assert_eq!(recent_id("recent:"), None);
    }
    #[test]
    fn close_policy() {
        assert!(hide_on_close(true, false));
        assert!(!hide_on_close(true, true));
        assert!(!hide_on_close(false, false));
    }
}
