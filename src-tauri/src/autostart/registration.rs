//! The system's startup entries next to what the configuration expects.
//!
//! A0 stub: the probes come from the [`crate::autostart::windows`] placeholders,
//! so nothing is registered and the pending flag is only read back. B2
//! implements the Run entry and the elevated scheduled task.

use tauri::AppHandle;

use crate::autostart::models::{AutostartError, SystemRegistration};
use crate::autostart::{dev_build, store, windows};
use crate::config::autostart::AutostartConfig;

/// The registration kind the configuration calls for: development builds and
/// a disabled login launch expect nothing.
fn expected(app: &AppHandle, config: &AutostartConfig) -> &'static str {
    if dev_build(app) || !config.launch_at_login {
        "none"
    } else if config.run_as_admin {
        "task"
    } else {
        "run"
    }
}

pub fn read_system(app: &AppHandle, config: &AutostartConfig) -> SystemRegistration {
    SystemRegistration {
        run_registered: windows::run_entry_registered(app),
        run_exists: windows::run_value_exists(app),
        task_registered: windows::task_registered(),
        task_exists: windows::task_exists(),
        expected: expected(app, config).to_string(),
        pending: store::load().registration_pending,
    }
}

/// Brings the system entries in line with the configuration.
pub fn reconcile(app: &AppHandle, config: &AutostartConfig) -> Result<SystemRegistration, AutostartError> {
    Ok(read_system(app, config))
}
