// Prevents additional console window on Windows in release, DO NOT REMOVE!!
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    // Elevated helper processes are this same executable relaunched with a
    // `--systools-*-helper*` flag. They must run and exit before Tauri
    // initialises: no window, no webview, no plugin setup. A normal launch
    // returns `None` and falls through.
    if let Some(code) = systools_core::helper::run_from_args(std::env::args_os()) {
        std::process::exit(code);
    }

    // The privileged service, its UAC install helper and the uninstaller's
    // removal entry point are also this executable relaunched with an
    // `--argus-*` flag. They must run before Tauri initialises, or the service
    // would start a GUI and the helpers would never return an exit code.
    if let Some(code) = argus_service::run_mode() {
        std::process::exit(code);
    }

    // The handle-scan helper is this same executable relaunched with a
    // `--wingharness-handle-scan` argument. It must run and exit before Tauri
    // initialises so it never opens a window or the single-instance guard.
    if let Some(code) = wingharness_lib::argus::handle_scan::run_from_args(std::env::args_os()) {
        std::process::exit(code);
    }

    // An elevated restart starts the new process before the old one is gone.
    // Waiting here keeps the new copy from finding the old copy's ports, files
    // and child processes still busy. The wait is bounded: a hung exit must not
    // leave the user with no window at all.
    if let Some(pid) = wingharness_lib::autostart::restart_wait_pid() {
        wingharness_lib::autostart::windows::wait_for_pid(pid, 10_000);
    }

    // A login launch can beat Explorer to the desktop. Waiting for it keeps the
    // tray icon and the notifications from appearing over a desktop that is
    // not there yet; a timeout still lets the app start.
    if wingharness_lib::autostart::launched_from_autostart() {
        wingharness_lib::autostart::windows::wait_for_desktop_ready(120_000);
    }

    wingharness_lib::run()
}
