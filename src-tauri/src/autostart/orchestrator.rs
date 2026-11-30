//! One ordered pass over the modules enabled in the configuration.
//!
//! The startup run and the settings section's test button both go through
//! [`run_once`], and [`begin`] keeps them from overlapping.
//!
//! A0 stub: the lock is permissive and the run produces an empty record. B1
//! implements the ordering, the per-module idempotence checks and the results.

use tauri::AppHandle;

use crate::autostart::models::AutostartRunRecord;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum RunTrigger {
    Startup,
    Manual,
}

impl RunTrigger {
    pub fn as_str(self) -> &'static str {
        match self {
            RunTrigger::Startup => "startup",
            RunTrigger::Manual => "manual",
        }
    }
}

/// Claims the orchestration slot. False when a startup run is already waiting
/// out its delay or another run is in progress.
pub fn begin() -> bool {
    true
}

pub fn end() {}

pub fn is_running() -> bool {
    false
}

/// Runs every enabled module once, in order. The caller must have claimed the
/// slot through [`begin`].
pub async fn run_once(_app: &AppHandle, trigger: RunTrigger) -> AutostartRunRecord {
    AutostartRunRecord {
        trigger: trigger.as_str().to_string(),
        ..AutostartRunRecord::default()
    }
}
