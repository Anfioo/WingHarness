//! The archive page's engine: 7-Zip detection, the extraction queue, the six
//! compression formats and the Windows shell integration behind `/archive`.
//!
//! A0 freezes the module surface. Every module below is a stub returning an
//! `internal` error until its lane fills it in; `store` is complete because the
//! settings file is what every lane reads.

pub mod commands;
pub mod compress;
pub mod detect;
pub mod error;
pub mod extract;
pub mod formats;
pub mod integration;
pub mod launch;
pub mod models;
pub mod paths;
pub mod proc;
pub mod queue;
pub mod store;
pub mod targets;
pub mod trash;

use std::sync::Mutex;

use tauri::{AppHandle, Manager};

pub use error::{ArchiveError, ArchiveErrorCode, ArchiveResult};
pub use models::*;
pub use queue::ArchiveQueue;

/// Everything the archive commands share: the task queue, the settings
/// snapshot the page last read or wrote, and the handle the queue emits on.
pub struct ArchiveState {
    pub queue: ArchiveQueue,
    pub settings: Mutex<ArchiveSettings>,
    pub app: AppHandle,
}

impl ArchiveState {
    /// Build the state from the persisted settings. A settings file that cannot
    /// be read falls back to the defaults instead of keeping the page from
    /// loading; `store::load` has already moved the unusable file aside.
    pub fn new(app: AppHandle) -> Self {
        let settings = match store::load() {
            Ok(settings) => settings,
            Err(error) => {
                log::warn!("archive_settings_load_failed error={error}");
                store::defaults()
            }
        };
        Self {
            queue: ArchiveQueue::new(app.clone()),
            settings: Mutex::new(settings),
            app,
        }
    }
}

/// Stop everything running before the process exits. The 7-Zip children and
/// their task threads belong to the queue, so it owns the cancellation.
pub fn shutdown(app: &AppHandle) {
    if let Some(state) = app.try_state::<ArchiveState>() {
        state.queue.cancel_all();
    }
}
