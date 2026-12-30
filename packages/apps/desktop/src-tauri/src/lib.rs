//! SBot Desktop：自动拉起/复用本地 sbot 后端，原生 Codex 风格 UI + 原生菜单（设置为主窗口内 modal）

mod backend;

use std::sync::Mutex;

use tauri::{
    menu::{Menu, MenuItem, PredefinedMenuItem, Submenu},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    Emitter, Manager, WindowEvent,
};
use tauri_plugin_opener::OpenerExt;

// ── 设置：主窗口内 modal 呈现，菜单只负责广播打开事件（page 可选定位到某分类） ──

fn open_settings(app: &tauri::AppHandle, page: Option<&str>, check_update: bool) {
    show_main_window(app);
    let _ = app.emit(
        "sbot://open-settings",
        serde_json::json!({ "page": page, "checkUpdate": check_update }),
    );
}

#[tauri::command]
fn get_backend_info(app: tauri::AppHandle) -> backend::BackendState {
    backend::get_backend_info(&app)
}

// ── 缩放（Tauri 无 predefined zoom 菜单项，自定义实现；单全局档位近似即可） ──

static ZOOM: Mutex<f64> = Mutex::new(1.0);

fn change_zoom(win: Option<&tauri::WebviewWindow>, delta: Option<f64>) {
    let Some(win) = win else { return };
    let mut zoom = ZOOM.lock().unwrap();
    *zoom = match delta {
        Some(d) => (*zoom + d).clamp(0.5, 2.0),
        None => 1.0,
    };
    let _ = win.set_zoom(*zoom);
}

// ── 帮助菜单动作 ──

/// 菜单动作失败时写入桌面日志，并通知前端显示 Toast。
fn notify_error(app: &tauri::AppHandle, message: &str) {
    tauri_plugin_log::log::error!("{message}");
    let _ = app.emit(
        "sbot://toast",
        serde_json::json!({ "message": message, "type": "error" }),
    );
}

fn open_log_dir_impl(app: &tauri::AppHandle) -> Result<(), String> {
    let dir = crate::backend::sbot_config_dir()
        .ok_or("无法定位用户主目录")?
        .join("logs");
    open_directory(app, dir)
}

fn open_desktop_log_dir_impl(app: &tauri::AppHandle) -> Result<(), String> {
    let dir = app.path().app_log_dir().map_err(|e| e.to_string())?;
    open_directory(app, dir)
}

fn open_directory(app: &tauri::AppHandle, dir: std::path::PathBuf) -> Result<(), String> {
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    app.opener()
        .open_path(dir.to_string_lossy(), None::<&str>)
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn ensure_backend(app: tauri::AppHandle) -> Result<u16, String> {
    tauri::async_runtime::spawn_blocking(move || backend::ensure_ready(&app))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn open_admin_ui(app: tauri::AppHandle) -> Result<(), String> {
    let port = ensure_backend(app.clone()).await?;
    let url = format!("http://127.0.0.1:{port}/webui/");
    app.opener()
        .open_url(url, None::<&str>)
        .map_err(|e| e.to_string())
}

#[tauri::command]
fn open_log_dir(app: tauri::AppHandle) -> Result<(), String> {
    open_log_dir_impl(&app)
}

#[tauri::command]
fn open_desktop_log_dir(app: tauri::AppHandle) -> Result<(), String> {
    open_desktop_log_dir_impl(&app)
}

#[tauri::command]
fn desktop_update_enabled(app: tauri::AppHandle) -> bool {
    #[cfg(target_os = "linux")]
    if app.env().appimage.is_none() {
        return false;
    }

    !cfg!(debug_assertions)
        && app
            .config()
            .plugins
            .0
            .get("updater")
            .and_then(|config| config.get("pubkey"))
            .and_then(serde_json::Value::as_str)
            .is_some_and(|key| !key.trim().is_empty())
}

// ── 原生菜单 ──

fn focused_window(app: &tauri::AppHandle) -> Option<tauri::WebviewWindow> {
    app.webview_windows()
        .into_values()
        .find(|w| w.is_focused().unwrap_or(false))
}

fn show_main_window(app: &tauri::AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.show();
        let _ = window.unminimize();
        let _ = window.set_focus();
    }
}

fn setup_tray(app: &tauri::AppHandle) -> Result<(), Box<dyn std::error::Error>> {
    let show = MenuItem::with_id(app, "tray.show", "显示主界面", true, None::<&str>)?;
    let quit = MenuItem::with_id(app, "tray.quit", "退出", true, None::<&str>)?;
    let menu = Menu::with_items(app, &[&show, &quit])?;
    let icon = app.default_window_icon().cloned().ok_or("SBot icon is unavailable")?;

    TrayIconBuilder::with_id("main")
        .icon(icon)
        .tooltip("SBot")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id().as_ref() {
            "tray.show" => show_main_window(app),
            "tray.quit" => app.exit(0),
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if matches!(
                event,
                TrayIconEvent::Click {
                    button: MouseButton::Left,
                    button_state: MouseButtonState::Up,
                    ..
                }
            ) {
                show_main_window(tray.app_handle());
            }
        })
        .build(app)?;
    Ok(())
}

#[cfg(debug_assertions)]
fn toggle_devtools(win: &tauri::WebviewWindow) {
    if win.is_devtools_open() {
        let _ = win.close_devtools();
    } else {
        let _ = win.open_devtools();
    }
}

fn build_menu(app: &tauri::AppHandle) -> tauri::Result<Menu<tauri::Wry>> {
    // 文件
    let settings = MenuItem::with_id(app, "menu.settings", "设置…", true, Some("CmdOrCtrl+Comma"))?;
    let quit = PredefinedMenuItem::quit(app, Some("退出"))?;
    let file = Submenu::with_items(
        app,
        "文件",
        true,
        &[&settings, &PredefinedMenuItem::separator(app)?, &quit],
    )?;

    // 编辑
    // Windows 的预置菜单会拦截 Ctrl+C 并再次模拟该按键。让 WebView 直接接收快捷键。
    #[cfg(target_os = "windows")]
    let copy = MenuItem::with_id(app, "menu.copy", "复制", true, None::<&str>)?;
    #[cfg(not(target_os = "windows"))]
    let copy = PredefinedMenuItem::copy(app, Some("复制"))?;
    let edit = Submenu::with_items(
        app,
        "编辑",
        true,
        &[
            &PredefinedMenuItem::undo(app, Some("撤销"))?,
            &PredefinedMenuItem::redo(app, Some("重做"))?,
            &PredefinedMenuItem::separator(app)?,
            &PredefinedMenuItem::cut(app, Some("剪切"))?,
            &copy,
            &PredefinedMenuItem::paste(app, Some("粘贴"))?,
            &PredefinedMenuItem::select_all(app, Some("全选"))?,
        ],
    )?;

    // 视图
    let reload = MenuItem::with_id(app, "menu.reload", "重新加载", true, Some("CmdOrCtrl+R"))?;
    let zoom_in = MenuItem::with_id(app, "menu.zoom_in", "放大", true, Some("CmdOrCtrl+Equal"))?;
    let zoom_out = MenuItem::with_id(app, "menu.zoom_out", "缩小", true, Some("CmdOrCtrl+Minus"))?;
    let zoom_reset = MenuItem::with_id(app, "menu.zoom_reset", "重置缩放", true, Some("CmdOrCtrl+0"))?;
    let theme = MenuItem::with_id(app, "menu.theme", "切换主题", true, None::<&str>)?;

    // 开发者工具仅 debug 构建进入菜单（release 无 devtools feature）
    #[cfg(debug_assertions)]
    let devtools = MenuItem::with_id(app, "menu.devtools", "开发者工具", true, Some("CmdOrCtrl+Shift+I"))?;

    let view = {
        #[cfg(debug_assertions)]
        {
            Submenu::with_items(
                app,
                "视图",
                true,
                &[
                    &reload,
                    &PredefinedMenuItem::separator(app)?,
                    &zoom_in,
                    &zoom_out,
                    &zoom_reset,
                    &PredefinedMenuItem::separator(app)?,
                    &theme,
                    &PredefinedMenuItem::separator(app)?,
                    &devtools,
                ],
            )?
        }
        #[cfg(not(debug_assertions))]
        {
            Submenu::with_items(
                app,
                "视图",
                true,
                &[
                    &reload,
                    &PredefinedMenuItem::separator(app)?,
                    &zoom_in,
                    &zoom_out,
                    &zoom_reset,
                    &PredefinedMenuItem::separator(app)?,
                    &theme,
                ],
            )?
        }
    };

    // 帮助
    let about = MenuItem::with_id(app, "menu.about", "关于 SBot", true, None::<&str>)?;
    let updates = MenuItem::with_id(app, "menu.updates", "检查更新…", true, None::<&str>)?;
    let logs = MenuItem::with_id(app, "menu.logs", "打开桌面日志目录", true, None::<&str>)?;
    let backend_logs = MenuItem::with_id(app, "menu.backend_logs", "打开后端日志目录", true, None::<&str>)?;
    let admin = MenuItem::with_id(app, "menu.admin", "打开 Admin Web UI", true, None::<&str>)?;
    let help = Submenu::with_items(app, "帮助", true, &[&about, &updates, &logs, &backend_logs, &admin])?;

    Menu::with_items(app, &[&file, &edit, &view, &help])
}

// ── 菜单事件路由：聚焦窗口优先，main 兜底；缩放/重载/日志/admin 在 Rust 侧直接完成 ──

fn handle_menu_event(app: &tauri::AppHandle, event: tauri::menu::MenuEvent) {
    let win = focused_window(app).or_else(|| app.get_webview_window("main"));
    match event.id().as_ref() {
        "menu.settings" => open_settings(app, None, false),
        #[cfg(target_os = "windows")]
        "menu.copy" => {
            if let Some(win) = win {
                let _ = win.eval("document.execCommand('copy')");
            }
        }
        "menu.reload" => {
            if let Some(win) = win {
                let _ = win.reload();
            }
        }
        "menu.zoom_in" => change_zoom(win.as_ref(), Some(0.1)),
        "menu.zoom_out" => change_zoom(win.as_ref(), Some(-0.1)),
        "menu.zoom_reset" => change_zoom(win.as_ref(), None),
        "menu.theme" => {
            let _ = app.emit("sbot://menu", serde_json::json!({ "action": "toggle-theme" }));
        }
        "menu.about" => open_settings(app, Some("about"), false),
        "menu.updates" => open_settings(app, Some("about"), true),
        "menu.logs" => {
            if let Err(e) = open_desktop_log_dir_impl(app) {
                notify_error(app, &e);
            }
        }
        "menu.backend_logs" => {
            if let Err(e) = open_log_dir_impl(app) {
                notify_error(app, &e);
            }
        }
        "menu.admin" => {
            let app = app.clone();
            tauri::async_runtime::spawn(async move {
                if let Err(e) = open_admin_ui(app.clone()).await {
                    notify_error(&app, &e);
                }
            });
        }
        #[cfg(debug_assertions)]
        "menu.devtools" => {
            if let Some(win) = win {
                toggle_devtools(&win);
            }
        }
        _ => {}
    }
}

fn logging_plugin() -> tauri::plugin::TauriPlugin<tauri::Wry> {
    use tauri_plugin_log::{
        log::LevelFilter, RotationStrategy, Target, TargetKind, TimezoneStrategy,
    };

    let level = if cfg!(debug_assertions) {
        LevelFilter::Debug
    } else {
        LevelFilter::Info
    };
    tauri_plugin_log::Builder::new()
        .level(level)
        .level_for("tao", LevelFilter::Warn)
        .level_for("reqwest", LevelFilter::Warn)
        .targets([
            Target::new(TargetKind::Stdout),
            Target::new(TargetKind::LogDir { file_name: None }),
        ])
        .timezone_strategy(TimezoneStrategy::UseLocal)
        .max_file_size(10_000_000)
        .rotation_strategy(RotationStrategy::KeepSome(3))
        .build()
}

pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            // 二次启动：聚焦已有窗口，后端由首实例管理
            show_main_window(app);
        }))
        .plugin(tauri_plugin_opener::init())
        .plugin(logging_plugin())
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_autostart::Builder::new().build())
        .setup(|app| {
            app.manage(Mutex::new(backend::BackendState::starting()));
            let menu = build_menu(app.handle())?;
            app.set_menu(menu)?;
            setup_tray(app.handle())?;
            backend::start_async(app.handle().clone());
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            get_backend_info,
            open_log_dir,
            open_desktop_log_dir,
            ensure_backend,
            open_admin_ui,
            desktop_update_enabled,
        ])
        .on_menu_event(handle_menu_event)
        .on_window_event(|window, event| {
            if window.label() == "main" {
                if let WindowEvent::CloseRequested { api, .. } = event {
                    api.prevent_close();
                    let _ = window.hide();
                }
            }
        })
        .build(tauri::generate_context!())
        .expect("error while building tauri application")
        .run(|_app, event| match event {
            tauri::RunEvent::Exit => backend::shutdown_all(),
            #[cfg(target_os = "macos")]
            tauri::RunEvent::Reopen { .. } => show_main_window(_app),
            _ => {}
        });
}
