use tauri::State;

use crate::error::KeyboardViewResult;
use crate::models::{
    CollectionStatus, KeyboardLockStates, StatsRange, StatsSettings, StatsSnapshot,
};
use crate::{hook, locks, stats, KeyboardViewState};

/// Return the snapshot for one range, wrapping the engine's internal query.
#[tauri::command]
pub fn keyboard_view_snapshot(
    range: StatsRange,
    state: State<'_, KeyboardViewState>,
) -> KeyboardViewResult<StatsSnapshot> {
    let query = stats::engine().query(range)?;
    Ok(StatsSnapshot {
        range,
        today: query.today,
        period: query.period,
        trend: query.trend,
        total_keys: query.total_keys,
        settings: state.settings(),
        collection: CollectionStatus {
            hook_running: hook::is_running(),
            platform_supported: hook::platform_supported(),
        },
        lock_states: locks::read(),
    })
}

#[tauri::command]
pub fn keyboard_view_settings_update(
    settings: StatsSettings,
    state: State<'_, KeyboardViewState>,
) -> KeyboardViewResult<StatsSettings> {
    state.update_settings(settings)
}

#[tauri::command]
pub fn keyboard_view_clear_today() -> KeyboardViewResult<()> {
    stats::engine().clear_today()
}

#[tauri::command]
pub fn keyboard_view_clear_all() -> KeyboardViewResult<()> {
    stats::engine().clear_all()
}

#[tauri::command]
pub fn keyboard_view_lock_states() -> KeyboardViewResult<KeyboardLockStates> {
    Ok(locks::read())
}

/// Return the statistics VKs of the keys currently held down (empty while paused).
#[tauri::command]
pub fn keyboard_view_pressed_keys() -> KeyboardViewResult<Vec<u32>> {
    Ok(hook::pressed_vks())
}
