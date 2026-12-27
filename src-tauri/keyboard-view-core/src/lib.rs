//! The keyboard statistics engine behind the `/keyboard-view` page.
//!
//! A0 freezes the module surface and the command payloads; the individual
//! engine modules are compileable stubs that later lanes fill in.

pub mod commands;
pub mod error;
pub mod hook;
pub mod locks;
pub mod models;
pub mod paths;
pub mod repeat_filter;
pub mod settings;
pub mod stats;
pub mod store;
pub mod vk;

use std::sync::Mutex;

use tauri::{AppHandle, Manager};

pub use error::{KeyboardViewError, KeyboardViewErrorCode, KeyboardViewResult};
pub use models::*;

/// Shared state for the collection switches and view preferences.
pub struct KeyboardViewState {
    settings: Mutex<StatsSettings>,
}

impl KeyboardViewState {
    /// Loads `settings::load()` (which never fails; defaults when absent/corrupt).
    pub fn new() -> Self {
        Self {
            settings: Mutex::new(settings::load()),
        }
    }

    /// Clone the current settings snapshot under the lock.
    pub fn settings(&self) -> StatsSettings {
        self.settings
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .clone()
    }

    /// Apply a settings update, coordinating the global hook with persistence.
    ///
    /// A hook start failure leaves both the persisted settings and the in-memory
    /// snapshot untouched, so the page never believes collection is enabled. A
    /// save failure after the hook started also stops the hook again.
    pub fn update_settings(&self, next: StatsSettings) -> KeyboardViewResult<StatsSettings> {
        let started_hook = next.enabled && !hook::is_running();
        if started_hook {
            hook::start(next.count_key_repeat)?;
        }
        let saved = match settings::save(&next) {
            Ok(saved) => saved,
            Err(error) => {
                if started_hook {
                    hook::stop();
                }
                return Err(error);
            }
        };
        hook::set_count_key_repeat(saved.count_key_repeat);
        if !saved.enabled {
            hook::stop();
        }
        *self
            .settings
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner()) = saved.clone();
        Ok(saved)
    }
}

impl Default for KeyboardViewState {
    fn default() -> Self {
        Self::new()
    }
}

/// Start the background flusher and, if previously enabled, the global hook.
pub fn start_background(app: &AppHandle) {
    stats::engine().spawn_flusher();
    let state = app.state::<KeyboardViewState>();
    let settings = state.settings();
    if settings.enabled {
        if let Err(error) = hook::start(settings.count_key_repeat) {
            log::warn!("keyboard_view_hook_start_failed error={error}");
        }
    }
}

/// Stop the global hook and flush pending counters before the process exits.
pub fn shutdown(_app: &AppHandle) {
    hook::stop();
    if let Err(error) = stats::engine().flush_now() {
        log::warn!("keyboard_view_flush_failed error={error}");
    }
}
