//! The system's startup entries next to what the configuration expects.
//!
//! `read_system` never touches the system; `reconcile` brings the Run entry and
//! the scheduled task in line with the saved intent and records whether the
//! expectation still needs administrator rights to land. Development builds
//! expect nothing and never write either entry.

use tauri::AppHandle;

use crate::autostart::models::{AutostartError, AutostartErrorCode, SystemRegistration};
use crate::autostart::{dev_build, store, windows};
use crate::config::autostart::AutostartConfig;

/// The registration kind the configuration calls for: development builds and
/// a disabled login launch expect nothing.
fn expected_target(config: &AutostartConfig, dev_build: bool) -> &'static str {
    if dev_build || !config.launch_at_login {
        "none"
    } else if config.run_as_admin {
        "task"
    } else {
        "run"
    }
}

/// Whether the observed entries satisfy the expectation. This is the single
/// definition both the pending flag and `reconcile` use, so a stale pending
/// flag cannot outlive the system state it describes.
fn matches_expected(
    expected: &str,
    run_registered: bool,
    run_exists: bool,
    task_registered: bool,
    task_exists: bool,
) -> bool {
    match expected {
        "run" => run_registered && !task_exists,
        "task" => task_registered && !run_exists,
        _ => !run_exists && !task_exists,
    }
}

pub fn read_system(app: &AppHandle, config: &AutostartConfig) -> SystemRegistration {
    let expected = expected_target(config, dev_build(app));
    let run_exists = windows::run_value_exists(app);
    let run_registered = run_exists && windows::run_entry_registered(app);
    let task_exists = windows::task_exists();
    let task_registered = task_exists && windows::task_registered();
    let matches = matches_expected(
        expected,
        run_registered,
        run_exists,
        task_registered,
        task_exists,
    );

    SystemRegistration {
        run_registered,
        run_exists,
        task_registered,
        task_exists,
        expected: expected.to_string(),
        // The stored flag only reports a saved change that still needs
        // administrator rights; once the system already matches, it is stale
        // and is left for the next `reconcile` to clear on disk.
        pending: store::load().registration_pending && !matches,
    }
}

/// Brings the system entries in line with the configuration.
///
/// Run values need no elevation and are always safe to rewrite. The scheduled
/// task is only touched by an elevated process; a limited one leaves the intent
/// pending instead of pretending the change landed.
pub fn reconcile(
    app: &AppHandle,
    config: &AutostartConfig,
) -> Result<SystemRegistration, AutostartError> {
    if dev_build(app) {
        return Ok(read_system(app, config));
    }

    let expected = expected_target(config, false);
    let is_admin = windows::is_admin();

    match expected {
        "run" => {
            if !windows::run_entry_registered(app) {
                windows::enable_run_entry(app).map_err(|error| {
                    operation_error(format!("Could not enable the Run entry: {error}"))
                })?;
            }
            if windows::task_exists() && is_admin {
                windows::remove_task().map_err(|error| {
                    operation_error(format!("Could not remove the scheduled task: {error}"))
                })?;
            }
        }
        "task" => {
            if windows::run_value_exists(app) {
                windows::disable_run_entry(app).map_err(|error| {
                    operation_error(format!("Could not disable the Run entry: {error}"))
                })?;
            }
            if is_admin && !windows::task_registered() {
                windows::register_task().map_err(|error| {
                    operation_error(format!("Could not register the scheduled task: {error}"))
                })?;
            }
        }
        _ => {
            if windows::run_value_exists(app) {
                windows::disable_run_entry(app).map_err(|error| {
                    operation_error(format!("Could not disable the Run entry: {error}"))
                })?;
            }
            if windows::task_exists() && is_admin {
                windows::remove_task().map_err(|error| {
                    operation_error(format!("Could not remove the scheduled task: {error}"))
                })?;
            }
        }
    }

    let mut view = read_system(app, config);
    let matches = matches_expected(
        &view.expected,
        view.run_registered,
        view.run_exists,
        view.task_registered,
        view.task_exists,
    );
    store::set_pending(!matches);
    view.pending = !matches;
    Ok(view)
}

/// A write failed: record that the saved intent is not on the system, then
/// return the failure for the caller to log or surface.
fn operation_error(message: String) -> AutostartError {
    store::set_pending(true);
    AutostartError {
        code: AutostartErrorCode::Internal,
        message,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn config(launch_at_login: bool, run_as_admin: bool) -> AutostartConfig {
        AutostartConfig {
            launch_at_login,
            run_as_admin,
            ..AutostartConfig::default()
        }
    }

    #[test]
    fn development_builds_expect_no_registration() {
        assert_eq!(expected_target(&config(true, false), true), "none");
        assert_eq!(expected_target(&config(true, true), true), "none");
    }

    #[test]
    fn the_expected_target_follows_the_two_switches() {
        assert_eq!(expected_target(&config(false, false), false), "none");
        assert_eq!(expected_target(&config(false, true), false), "none");
        assert_eq!(expected_target(&config(true, false), false), "run");
        assert_eq!(expected_target(&config(true, true), false), "task");
    }

    #[test]
    fn matching_requires_the_expected_entry_and_no_other() {
        assert!(matches_expected("none", false, false, false, false));
        assert!(!matches_expected("none", false, true, false, false));

        assert!(matches_expected("run", true, true, false, false));
        assert!(!matches_expected("run", false, true, false, false));
        assert!(!matches_expected("run", true, true, false, true));

        assert!(matches_expected("task", false, false, true, true));
        assert!(!matches_expected("task", false, true, true, true));
        assert!(!matches_expected("task", false, false, false, true));
    }
}
