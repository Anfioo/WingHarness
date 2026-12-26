use std::path::{Path, PathBuf};
use std::sync::OnceLock;

use crate::error::{KeyboardViewError, KeyboardViewResult};

/// The keyboard statistics data directory (`<data dir>/keyboard-view`),
/// resolved once at startup by the root crate.
pub static CONFIG_DIR: OnceLock<PathBuf> = OnceLock::new();

/// Resolve the data directory.
pub fn dir() -> KeyboardViewResult<&'static PathBuf> {
    CONFIG_DIR.get().ok_or_else(|| {
        KeyboardViewError::internal("The keyboard statistics data directory is unavailable.")
    })
}

/// The data directory itself, created on first use.
pub fn ensure_dir() -> KeyboardViewResult<PathBuf> {
    let directory = dir()?.clone();
    create(&directory)?;
    Ok(directory)
}

/// `<dir>/stats.json` — the daily key and mouse counters.
pub fn stats_path() -> KeyboardViewResult<PathBuf> {
    Ok(dir()?.join("stats.json"))
}

/// `<dir>/settings.json` — the collection policy and view preferences.
pub fn settings_path() -> KeyboardViewResult<PathBuf> {
    Ok(dir()?.join("settings.json"))
}

fn create(directory: &Path) -> KeyboardViewResult<()> {
    std::fs::create_dir_all(directory).map_err(|error| {
        log::warn!(
            "keyboard_view_config_dir_create_failed path={} error={error}",
            directory.display()
        );
        KeyboardViewError::io("The keyboard statistics data directory could not be created.")
    })
}
