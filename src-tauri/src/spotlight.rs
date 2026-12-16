//! 全域搜尋小視窗（類似 macOS Spotlight）、系統匣與關閉縮到系統匣。
//! 熱鍵由主視窗啟動時依設定呼叫 set_spotlight_shortcut 註冊；按下後在游標所在螢幕叫出 spotlight 視窗。

use std::str::FromStr;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;

use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Emitter, Manager, PhysicalPosition, Runtime, Window, WindowEvent};
use tauri_plugin_global_shortcut::{GlobalShortcutExt, Shortcut, ShortcutState};

const SPOTLIGHT: &str = "spotlight";
const MAIN: &str = "main";

/// 關閉主視窗時縮到系統匣（預設開啟；前端設定頁可關）
static CLOSE_TO_TRAY: AtomicBool = AtomicBool::new(true);

/// 目前註冊的熱鍵，換熱鍵時先取消舊的
#[derive(Default)]
pub struct SpotlightKey(Mutex<Option<Shortcut>>);

pub fn shortcut_plugin<R: Runtime>() -> tauri::plugin::TauriPlugin<R> {
    tauri_plugin_global_shortcut::Builder::new()
        .with_handler(|app, _shortcut, event| {
            if event.state() == ShortcutState::Pressed {
                toggle_spotlight(app);
            }
        })
        .build()
}

/// 叫出或收起搜尋視窗：已在最前面就收起，否則移到游標所在螢幕上方三分之一處並取得焦點
pub fn toggle_spotlight<R: Runtime>(app: &AppHandle<R>) {
    let Some(w) = app.get_webview_window(SPOTLIGHT) else { return };
    if w.is_visible().unwrap_or(false) && w.is_focused().unwrap_or(false) {
        let _ = w.hide();
        return;
    }
    if let Ok(cursor) = app.cursor_position() {
        if let (Ok(Some(m)), Ok(size)) = (w.monitor_from_point(cursor.x, cursor.y), w.outer_size()) {
            let (mp, ms) = (m.position(), m.size());
            let x = mp.x + (ms.width as i32 - size.width as i32) / 2;
            let y = mp.y + (ms.height as i32 - size.height as i32) / 4;
            let _ = w.set_position(PhysicalPosition::new(x, y.max(mp.y)));
        }
    }
    let _ = w.show();
    let _ = w.set_focus();
    let _ = app.emit_to(SPOTLIGHT, "spotlight-open", ());
}

pub fn show_main<R: Runtime>(app: &AppHandle<R>) {
    if let Some(w) = app.get_webview_window(MAIN) {
        let _ = w.unminimize();
        let _ = w.show();
        let _ = w.set_focus();
    }
}

/// 註冊（或更換）全域熱鍵；空字串＝停用。新熱鍵註冊失敗時恢復舊熱鍵並回報錯誤（多半是被其他程式占用）
#[tauri::command]
pub fn set_spotlight_shortcut(
    app: AppHandle,
    state: tauri::State<'_, SpotlightKey>,
    shortcut: String,
) -> Result<(), String> {
    let gs = app.global_shortcut();
    let mut current = state.0.lock().map_err(|e| e.to_string())?;
    let next = match shortcut.trim() {
        "" => None,
        s => Some(Shortcut::from_str(s).map_err(|e| format!("無法辨識的快捷鍵「{s}」：{e}"))?),
    };
    if next == *current {
        return Ok(());
    }
    if let Some(old) = *current {
        let _ = gs.unregister(old);
    }
    if let Some(new) = next {
        if let Err(e) = gs.register(new) {
            if let Some(old) = *current {
                let _ = gs.register(old);
            }
            return Err(format!("快捷鍵「{}」無法註冊（可能已被其他程式使用）：{e}", shortcut.trim()));
        }
    }
    *current = next;
    Ok(())
}

#[tauri::command]
pub fn set_close_to_tray(enabled: bool) {
    CLOSE_TO_TRAY.store(enabled, Ordering::Relaxed);
}

#[tauri::command]
pub fn hide_spotlight(app: AppHandle) {
    if let Some(w) = app.get_webview_window(SPOTLIGHT) {
        let _ = w.hide();
    }
}

/// 搜尋視窗按 Ctrl+Enter：收起搜尋、叫出主視窗並前往該筆
#[tauri::command]
pub fn spotlight_open_main(app: AppHandle, route: String) {
    hide_spotlight(app.clone());
    show_main(&app);
    let _ = app.emit_to(MAIN, "spotlight-navigate", route);
}

/// 系統匣：左鍵開主視窗；右鍵選單可搜尋、開啟、結束
pub fn setup_tray<R: Runtime>(app: &AppHandle<R>) -> tauri::Result<()> {
    let search = MenuItem::with_id(app, "search", "搜尋…", true, None::<&str>)?;
    let open = MenuItem::with_id(app, "open", "開啟 MedBase", true, None::<&str>)?;
    let quit = MenuItem::with_id(app, "quit", "結束 MedBase", true, None::<&str>)?;
    let menu = Menu::with_items(app, &[&search, &open, &PredefinedMenuItem::separator(app)?, &quit])?;
    let mut tray = TrayIconBuilder::with_id("main")
        .tooltip("MedBase")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id().as_ref() {
            "search" => toggle_spotlight(app),
            "open" => show_main(app),
            "quit" => app.exit(0),
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. } = event {
                show_main(tray.app_handle());
            }
        });
    if let Some(icon) = app.default_window_icon() {
        tray = tray.icon(icon.clone());
    }
    tray.build(app)?;
    Ok(())
}

/// 主視窗按 X：設定為縮到系統匣時改成隱藏，否則結束整個程式（搜尋視窗是隱藏的，不結束的話程式會留在背景）。
/// 搜尋視窗本身被關閉（Alt+F4）時一律只隱藏，下次熱鍵還叫得出來。
pub fn on_window_event<R: Runtime>(window: &Window<R>, event: &WindowEvent) {
    match event {
        WindowEvent::CloseRequested { api, .. } if window.label() == SPOTLIGHT => {
            api.prevent_close();
            let _ = window.hide();
        }
        WindowEvent::CloseRequested { api, .. } if window.label() == MAIN => {
            if CLOSE_TO_TRAY.load(Ordering::Relaxed) {
                api.prevent_close();
                let _ = window.hide();
            } else {
                window.app_handle().exit(0);
            }
        }
        _ => {}
    }
}
