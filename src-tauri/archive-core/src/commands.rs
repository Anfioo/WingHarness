use tauri::{AppHandle, State};

use crate::error::ArchiveResult;
use crate::models::{
    ArchiveCompressRequest, ArchiveExtractRequest, ArchiveIntegrationStatus, ArchiveLaunchRequest,
    ArchiveLogLine, ArchiveSettings, ArchiveTaskView, ArchiveToolStatus,
};
use crate::{detect, integration, launch, store, ArchiveState};

fn settings_snapshot(state: &ArchiveState) -> ArchiveSettings {
    state
        .settings
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
        .clone()
}

#[tauri::command]
pub fn archive_tool_status(state: State<'_, ArchiveState>) -> ArchiveResult<ArchiveToolStatus> {
    let configured = settings_snapshot(&state).tool_path;
    detect::detect(configured.as_deref())
}

#[tauri::command]
pub fn archive_settings_get(state: State<'_, ArchiveState>) -> ArchiveResult<ArchiveSettings> {
    Ok(settings_snapshot(&state))
}

#[tauri::command]
pub fn archive_settings_set(
    state: State<'_, ArchiveState>,
    settings: ArchiveSettings,
) -> ArchiveResult<ArchiveSettings> {
    let normalized = store::normalize(settings);
    let saved = store::save(normalized)?;
    *state
        .settings
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner()) = saved.clone();
    Ok(saved)
}

#[tauri::command]
pub fn archive_tasks_snapshot(state: State<'_, ArchiveState>) -> ArchiveResult<Vec<ArchiveTaskView>> {
    Ok(state.queue.snapshot())
}

#[tauri::command]
pub fn archive_task_logs(
    state: State<'_, ArchiveState>,
    task_id: String,
) -> ArchiveResult<Vec<ArchiveLogLine>> {
    state.queue.logs(&task_id)
}

#[tauri::command]
pub fn archive_enqueue_extract(
    state: State<'_, ArchiveState>,
    _app: AppHandle,
    paths: Vec<String>,
    request: ArchiveExtractRequest,
) -> ArchiveResult<Vec<ArchiveTaskView>> {
    state.queue.enqueue_extract(paths, request)
}

#[tauri::command]
pub fn archive_enqueue_compress(
    state: State<'_, ArchiveState>,
    _app: AppHandle,
    paths: Vec<String>,
    request: ArchiveCompressRequest,
) -> ArchiveResult<ArchiveTaskView> {
    state.queue.enqueue_compress(paths, request)
}

#[tauri::command]
pub fn archive_task_set_destination(
    state: State<'_, ArchiveState>,
    task_id: String,
    destination: String,
) -> ArchiveResult<ArchiveTaskView> {
    state.queue.set_destination(&task_id, destination)
}

#[tauri::command]
pub fn archive_task_set_password(
    state: State<'_, ArchiveState>,
    _app: AppHandle,
    task_id: String,
    password: String,
) -> ArchiveResult<()> {
    state.queue.set_password(&task_id, password)
}

#[tauri::command]
pub fn archive_task_start(
    state: State<'_, ArchiveState>,
    _app: AppHandle,
    task_ids: Vec<String>,
) -> ArchiveResult<()> {
    state.queue.start(task_ids)
}

#[tauri::command]
pub fn archive_task_cancel(
    state: State<'_, ArchiveState>,
    task_id: String,
) -> ArchiveResult<()> {
    state.queue.cancel(&task_id)
}

#[tauri::command]
pub fn archive_task_remove(
    state: State<'_, ArchiveState>,
    task_id: String,
) -> ArchiveResult<()> {
    state.queue.remove(&task_id)
}

#[tauri::command]
pub fn archive_tasks_clear(
    state: State<'_, ArchiveState>,
    finished_only: bool,
) -> ArchiveResult<()> {
    state.queue.clear(finished_only)
}

#[tauri::command]
pub fn archive_integration_status(
    _state: State<'_, ArchiveState>,
) -> ArchiveResult<ArchiveIntegrationStatus> {
    Ok(integration::status())
}

#[tauri::command]
pub fn archive_integration_set(
    state: State<'_, ArchiveState>,
    enabled: bool,
) -> ArchiveResult<ArchiveIntegrationStatus> {
    let status = integration::set_enabled(enabled)?;
    // `set_enabled` persists the desired state itself and has no state handle,
    // so mirror the saved document into the snapshot the other commands read;
    // otherwise `archive_settings_get` keeps returning the previous value and
    // the page would store it back over the registry's actual state.
    if let Ok(settings) = store::load() {
        *state
            .settings
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner()) = settings;
    }
    Ok(status)
}

#[tauri::command]
pub fn archive_integration_associate(
    state: State<'_, ArchiveState>,
) -> ArchiveResult<ArchiveIntegrationStatus> {
    let status = integration::associate()?;
    // `associate` turns the integration on and persists that state itself;
    // mirror the saved document into the snapshot the other commands read for
    // the same reason as `archive_integration_set`.
    if let Ok(settings) = store::load() {
        *state
            .settings
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner()) = settings;
    }
    Ok(status)
}

#[tauri::command]
pub fn archive_launch_drain() -> ArchiveResult<Vec<ArchiveLaunchRequest>> {
    Ok(launch::drain())
}
