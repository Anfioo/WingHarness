//! The mail engine's background sync loop.
//!
//! A0 stub: the loop is never started and never reported as running.

use tauri::AppHandle;

/// Starts the loop when mail startup is on, stops it when it is off, and
/// leaves a running loop alone otherwise.
pub fn reconcile(_app: &AppHandle) {}

pub fn is_running() -> bool {
    false
}
