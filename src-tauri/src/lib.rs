mod input_hook;

use tauri::{
    menu::{CheckMenuItem, Menu, MenuItem, PredefinedMenuItem, Submenu},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    Emitter, Listener, Manager, PhysicalPosition,
};

const SCORES: &[(&str, &str)] = &[
    ("canon-in-d", "01 · D 大调卡农"),
    ("fur-elise", "02 · 致爱丽丝"),
    ("nocturne-op9-2", "03 · 降 E 大调夜曲"),
    ("turkish-march", "04 · 土耳其进行曲"),
    ("clair-de-lune", "05 · 月光"),
    ("moonlight", "06 · 月光奏鸣曲"),
    ("minuet-in-g", "07 · G 大调小步舞曲"),
    ("liebestraum", "08 · 爱之梦第 3 号"),
    ("pathetique", "09 · 悲怆奏鸣曲·第二乐章"),
    ("gymnopedie-1", "10 · 吉诺佩蒂第 1 号"),
];

pub fn run() {
    tauri::Builder::default()
        .setup(|app| {
            let show_item = MenuItem::with_id(app, "show", "显示钢琴小猫", true, None::<&str>)?;
            let hide_item = MenuItem::with_id(app, "hide", "隐藏钢琴小猫", true, None::<&str>)?;
            let always_on_top_item =
                CheckMenuItem::with_id(app, "always_on_top", "置顶显示", true, true, None::<&str>)?;
            let click_through_item =
                CheckMenuItem::with_id(app, "click_through", "鼠标穿透（锁定位置）", true, false, None::<&str>)?;

            let mut score_items: Vec<MenuItem<tauri::Wry>> = Vec::with_capacity(SCORES.len());
            for (id, label) in SCORES {
                score_items.push(MenuItem::with_id(
                    app,
                    format!("score:{}", id),
                    *label,
                    true,
                    None::<&str>,
                )?);
            }
            let score_refs: Vec<&dyn tauri::menu::IsMenuItem<tauri::Wry>> =
                score_items.iter().map(|item| item as &dyn tauri::menu::IsMenuItem<tauri::Wry>).collect();
            let score_submenu = Submenu::with_items(app, "切换乐谱", true, &score_refs)?;

            let reset_item = MenuItem::with_id(app, "reset", "回到乐谱开头", true, None::<&str>)?;
            let hook_status_item =
                MenuItem::with_id(app, "hook_status", "全局键盘监听：等待授权...", false, None::<&str>)?;
            let input_monitoring_item =
                MenuItem::with_id(app, "input_monitoring", "打开输入监控设置...", true, None::<&str>)?;
            let accessibility_item =
                MenuItem::with_id(app, "accessibility", "打开辅助功能设置...", true, None::<&str>)?;
            let reset_permissions_item =
                MenuItem::with_id(app, "reset_permissions", "重置并重新授权监听权限...", true, None::<&str>)?;
            let sep1 = PredefinedMenuItem::separator(app)?;
            let sep2 = PredefinedMenuItem::separator(app)?;
            let quit_item = MenuItem::with_id(app, "quit", "退出", true, None::<&str>)?;

            let menu = Menu::with_items(
                app,
                &[
                    &show_item,
                    &hide_item,
                    &sep1,
                    &always_on_top_item,
                    &click_through_item,
                    &score_submenu,
                    &reset_item,
                    &hook_status_item,
                    &input_monitoring_item,
                    &accessibility_item,
                    &reset_permissions_item,
                    &sep2,
                    &quit_item,
                ],
            )?;

            let status_handle = hook_status_item.clone();
            app.listen("piano-cat-hook-status", move |event| {
                let active = event.payload() == "true";
                let text = if active {
                    "全局键盘监听：已就绪"
                } else {
                    "全局键盘监听：未授权（需输入监控）"
                };
                let _ = status_handle.set_text(text);
            });

            let always_on_top_handle = always_on_top_item.clone();
            let click_through_handle = click_through_item.clone();

            let mut tray_builder = TrayIconBuilder::new()
                .menu(&menu)
                .tooltip("钢琴小猫 PianoCat")
                .on_menu_event(move |app, event| {
                    let id = event.id.as_ref();
                    if let Some(score_id) = id.strip_prefix("score:") {
                        let _ = app.emit("piano-cat-select-score", score_id);
                        return;
                    }
                    match id {
                        "show" => {
                            if let Some(window) = app.get_webview_window("main") {
                                let _ = window.show();
                                let _ = window.set_focus();
                            }
                        }
                        "hide" => {
                            if let Some(window) = app.get_webview_window("main") {
                                let _ = window.hide();
                            }
                        }
                        "always_on_top" => {
                            let enabled = always_on_top_handle.is_checked().unwrap_or(true);
                            if let Some(window) = app.get_webview_window("main") {
                                let _ = window.set_always_on_top(enabled);
                            }
                        }
                        "click_through" => {
                            let enabled = click_through_handle.is_checked().unwrap_or(false);
                            if let Some(window) = app.get_webview_window("main") {
                                let _ = window.set_ignore_cursor_events(enabled);
                            }
                        }
                        "reset" => {
                            let _ = app.emit("piano-cat-reset", ());
                        }
                        "input_monitoring" => {
                            input_hook::request_permissions();
                            #[cfg(target_os = "macos")]
                            {
                                let _ = std::process::Command::new("open")
                                    .arg("x-apple.systempreferences:com.apple.preference.security?Privacy_ListenEvent")
                                    .spawn();
                            }
                        }
                        "accessibility" => {
                            input_hook::request_permissions();
                            #[cfg(target_os = "macos")]
                            {
                                let _ = std::process::Command::new("open")
                                    .arg("x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility")
                                    .spawn();
                            }
                        }
                        "reset_permissions" => {
                            input_hook::reset_and_request_permissions();
                        }
                        "quit" => {
                            app.exit(0);
                        }
                        _ => {}
                    }
                })
                .on_tray_icon_event(|tray, event| {
                    if let TrayIconEvent::Click {
                        button: MouseButton::Left,
                        button_state: MouseButtonState::Up,
                        ..
                    } = event
                    {
                        let app = tray.app_handle();
                        if let Some(window) = app.get_webview_window("main") {
                            if window.is_visible().unwrap_or(true) {
                                let _ = window.set_focus();
                            } else {
                                let _ = window.show();
                                let _ = window.set_focus();
                            }
                        }
                    }
                });

            if let Some(icon) = app.default_window_icon().cloned() {
                tray_builder = tray_builder.icon(icon);
            }
            tray_builder.build(app)?;

            if let Some(window) = app.get_webview_window("main") {
                if let Ok(Some(monitor)) = window.current_monitor().or_else(|_| window.primary_monitor()) {
                    let area = monitor.work_area();
                    let scale = monitor.scale_factor();
                    let margin = (24.0 * scale).round() as i32;
                    let win_size = window.outer_size().unwrap_or(tauri::PhysicalSize::new(
                        (460.0 * scale).round() as u32,
                        (390.0 * scale).round() as u32,
                    ));
                    let x = area.position.x + area.size.width as i32 - win_size.width as i32 - margin;
                    let y = area.position.y + area.size.height as i32 - win_size.height as i32 - margin;
                    let _ = window.set_position(PhysicalPosition::new(x, y));
                }
            }

            input_hook::start(app.handle().clone());
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error while running PianoCat");
}
