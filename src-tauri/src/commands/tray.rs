/// Brings the main window forward, rebuilding it when it was destroyed.
///
/// The tray popup lives in its own window and reaches Rust through the command
/// layer, so its "show" row needs this rather than a frontend lookup: a lookup
/// only finds a window that still exists.
#[tauri::command]
pub fn show_main_window(app: tauri::AppHandle) -> Result<(), String> {
    crate::show_or_create_main_window(&app).map_err(|error| error.to_string())
}

#[tauri::command]
pub fn update_tray_menu(
    app: tauri::AppHandle,
    show_text: String,
    quit_text: String,
) -> Result<(), String> {
    crate::plugins::system_tray::update_tray_menu(&app, &show_text, &quit_text)
}

/// Grows or shrinks the tray popup for the Clash flyout, repositioning it so the
/// menu column stays under the pointer. Returns which side the flyout took.
#[tauri::command]
pub fn tray_menu_set_expanded(
    app: tauri::AppHandle,
    expanded: bool,
) -> Result<crate::plugins::tray_popup::TrayMenuLayout, String> {
    crate::plugins::tray_popup::set_expanded(&app, expanded)
}

/// Quits the app from the tray menu, the way the native menu's "Quit" did.
///
/// `update_tray_menu` cannot do this: the popup window has no menu items the
/// Rust side can listen for, so the tray menu's own actions live in the
/// frontend and reach Rust through the command layer.
#[tauri::command]
pub fn quit_app(app: tauri::AppHandle) {
    app.exit(0);
}
