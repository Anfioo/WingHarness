//! Terminal settings commands backed by `config::dir()/terminal/terminal.json`.

use tauri::{AppHandle, Emitter};

use crate::config::terminal::{TerminalProfile, TerminalSettings};

pub const TERMINAL_SETTINGS_CHANGED_EVENT: &str = "terminal-settings-changed";

#[tauri::command]
pub fn terminal_get_settings() -> TerminalSettings {
    TerminalSettings::load()
}

#[tauri::command]
pub fn terminal_save_settings(
    app: AppHandle,
    settings: TerminalSettings,
) -> Result<TerminalSettings, String> {
    let saved = settings.save()?;
    let _ = app.emit(TERMINAL_SETTINGS_CHANGED_EVENT, ());
    Ok(saved)
}

/// Replaces one stored profile; the profile editor window's save path.
#[tauri::command]
pub fn terminal_save_profile(
    app: AppHandle,
    profile: TerminalProfile,
) -> Result<TerminalSettings, String> {
    let saved = TerminalSettings::save_profile(profile)?;
    let _ = app.emit(TERMINAL_SETTINGS_CHANGED_EVENT, ());
    Ok(saved)
}
