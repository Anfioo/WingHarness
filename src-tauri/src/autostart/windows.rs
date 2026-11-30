//! The Windows calls behind registration, elevation and the startup waits.
//!
//! A0 stub: nothing touches the registry, COM or the shell. Every probe reports
//! "absent", every wait reports "ready" and a restart request reports
//! `not-supported`, so the rest of the feature compiles and runs unchanged.
//! B2 implements this module.

use tauri::AppHandle;

use crate::autostart::models::{AutostartError, AutostartErrorCode};

/// Whether this process runs elevated.
pub fn is_admin() -> bool {
    false
}

/// Whether the Run value exists at all.
pub fn run_value_exists(_app: &AppHandle) -> bool {
    false
}

/// Whether the Run value exists, points at this executable and is not disabled
/// in StartupApproved.
pub fn run_entry_registered(_app: &AppHandle) -> bool {
    false
}

pub fn enable_run_entry(_app: &AppHandle) -> Result<(), String> {
    Ok(())
}

pub fn disable_run_entry(_app: &AppHandle) -> Result<(), String> {
    Ok(())
}

/// Whether the fixed scheduled task name exists.
pub fn task_exists() -> bool {
    false
}

/// Whether the task exists, is enabled and starts this executable with
/// `--autostart`.
pub fn task_registered() -> bool {
    false
}

pub fn register_task() -> Result<(), String> {
    Ok(())
}

pub fn remove_task() -> Result<(), String> {
    Ok(())
}

/// Relaunches the app elevated and exits the current process.
pub fn restart_as_admin(_app: &AppHandle) -> Result<(), AutostartError> {
    Err(AutostartError {
        code: AutostartErrorCode::NotSupported,
        message: "Restarting as administrator is not implemented yet.".to_string(),
    })
}

/// Waits until Explorer has drawn the desktop, so a login launch does not race
/// it. Returns true when ready or timed out.
pub fn wait_for_desktop_ready(_max_ms: u64) -> bool {
    true
}

/// Waits for a previous process to exit after an elevated restart. Returns true
/// when it is gone or the wait timed out.
pub fn wait_for_pid(_pid: u32, _max_ms: u64) -> bool {
    true
}
