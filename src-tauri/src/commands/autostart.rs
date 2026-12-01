//! The startup section's commands.
//!
//! Each one is a thin pass-through to [`crate::autostart::service`]; the
//! orchestration, registration and probing live behind those stubs.

use tauri::AppHandle;

use crate::autostart::models::{AutostartStatus, AutostartView};
use crate::autostart::{service, windows};
use crate::config::autostart::AutostartConfig;

#[tauri::command]
pub fn autostart_get() -> AutostartConfig {
    service::get()
}

#[tauri::command]
pub async fn autostart_status(app: AppHandle) -> AutostartStatus {
    service::status(&app).await
}

#[tauri::command]
pub async fn autostart_set(
    app: AppHandle,
    config: AutostartConfig,
) -> Result<AutostartView, crate::autostart::models::AutostartError> {
    service::set(&app, config).await
}

#[tauri::command]
pub async fn autostart_repair(
    app: AppHandle,
) -> Result<AutostartView, crate::autostart::models::AutostartError> {
    service::repair(&app).await
}

#[tauri::command]
pub async fn autostart_run_now(
    app: AppHandle,
) -> Result<AutostartView, crate::autostart::models::AutostartError> {
    service::run_now(&app).await
}

/// Relaunches elevated. `ShellExecuteExW` with `runas` blocks until the user
/// answers the UAC prompt, so it runs off the main thread.
#[tauri::command]
pub async fn autostart_restart_as_admin(
    app: AppHandle,
) -> Result<(), crate::autostart::models::AutostartError> {
    tauri::async_runtime::spawn_blocking(move || windows::restart_as_admin(&app))
        .await
        .map_err(|error| crate::autostart::models::AutostartError {
            code: crate::autostart::models::AutostartErrorCode::Internal,
            message: error.to_string(),
        })?
}

#[tauri::command]
pub fn autostart_is_admin() -> bool {
    windows::is_admin()
}
