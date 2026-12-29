//! Startup behaviour: login registration, elevation and the modules that start
//! with the app.
//!
//! The user's intent lives in `config.json` (see [`crate::config::autostart`]);
//! the system's actual state and the last run's outcome live in
//! `<data dir>/autostart/state.json` (see [`store`]). The feature is wired into
//! the app from four places: `lib.rs` (setup and the single-instance callback),
//! `main.rs` (the two startup flags), `plugins/system_tray.rs` (whether a login
//! launch shows the main window) and the command surface.

pub mod availability;
pub mod mail;
pub mod models;
pub mod orchestrator;
pub mod registration;
pub mod service;
pub mod startup;
pub mod store;
pub mod windows;

/// Flag the Run entry and the admin Task Scheduler job both start the app with.
const AUTOSTART_FLAG: &str = "--autostart";
/// Flag a restart-as-admin passes the old PID through, so the new process can
/// wait for the old one to release its files, ports and children.
const RESTART_WAIT_PID_PREFIX: &str = "--restart-wait-pid=";

/// Whether this process was started by login registration.
pub fn launched_from_autostart() -> bool {
    args_request_autostart(&std::env::args().collect::<Vec<_>>())
}

/// Whether a set of command-line arguments asks for a login launch.
///
/// Shared with the single-instance callback: a second copy started by the Run
/// entry must not pull the hidden window in front of the user.
pub fn args_request_autostart(args: &[String]) -> bool {
    args.iter().any(|arg| arg == AUTOSTART_FLAG)
}

/// The PID `--restart-wait-pid=` names, if the flag is present and well formed.
pub fn restart_wait_pid() -> Option<u32> {
    parse_restart_wait_pid(&std::env::args().collect::<Vec<_>>())
}

fn parse_restart_wait_pid(args: &[String]) -> Option<u32> {
    args.iter().find_map(|arg| {
        arg.strip_prefix(RESTART_WAIT_PID_PREFIX)?
            .trim()
            .parse::<u32>()
            .ok()
    })
}

/// Whether this is a development build, which never registers a system
/// startup entry: a login launch would point at a debug executable that may not
/// exist after the next rebuild.
pub fn dev_build(app: &tauri::AppHandle) -> bool {
    cfg!(debug_assertions) || app.config().identifier.ends_with(".dev")
}

#[cfg(test)]
mod tests {
    use super::*;

    fn args(values: &[&str]) -> Vec<String> {
        values.iter().map(|value| value.to_string()).collect()
    }

    #[test]
    fn autostart_flag_is_recognized_anywhere_on_the_command_line() {
        assert!(args_request_autostart(&args(&["app.exe", "--autostart"])));
        assert!(args_request_autostart(&args(&["--autostart"])));
        assert!(!args_request_autostart(&args(&["app.exe"])));
        assert!(!args_request_autostart(&args(&["--autostart=1"])));
    }

    #[test]
    fn restart_wait_pid_is_parsed_from_the_prefix() {
        assert_eq!(
            parse_restart_wait_pid(&args(&["app.exe", "--restart-wait-pid=4242"])),
            Some(4242)
        );
        assert_eq!(
            parse_restart_wait_pid(&args(&["--restart-wait-pid="])),
            None
        );
        assert_eq!(
            parse_restart_wait_pid(&args(&["--restart-wait-pid=abc"])),
            None
        );
        assert_eq!(parse_restart_wait_pid(&args(&["--autostart"])), None);
    }

    #[test]
    fn both_startup_flags_can_appear_together() {
        let argv = args(&["app.exe", "--autostart", "--restart-wait-pid=777"]);

        assert!(args_request_autostart(&argv));
        assert_eq!(parse_restart_wait_pid(&argv), Some(777));

        let invalid_pid = args(&["--autostart", "--restart-wait-pid=abc"]);
        assert!(args_request_autostart(&invalid_pid));
        assert_eq!(parse_restart_wait_pid(&invalid_pid), None);
    }
}
