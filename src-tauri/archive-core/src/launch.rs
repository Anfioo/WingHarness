//! Command-line parsing, the single-instance merge window and the drain queue.
//!
//! A0 stub; B4 implements it.

use tauri::AppHandle;

use crate::models::ArchiveLaunchRequest;

/// Accept argv from the cold start or a forwarded single-instance launch.
pub fn accept_args(_app: AppHandle, _args: Vec<String>) {
}

/// Parse the five shell flags and plain file paths.
pub fn parse_args(_args: &[String]) -> Vec<ArchiveLaunchRequest> {
    Vec::new()
}

/// The requests the page has not confirmed yet.
pub fn drain() -> Vec<ArchiveLaunchRequest> {
    Vec::new()
}
