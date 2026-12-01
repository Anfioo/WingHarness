use std::path::{Path, PathBuf};
use std::sync::OnceLock;

use crate::error::{ArchiveError, ArchiveResult};

/// The archive data directory (`<data dir>/archive`), resolved once at startup
/// by the root crate.
pub static CONFIG_DIR: OnceLock<PathBuf> = OnceLock::new();

/// Resolve the data directory.
pub fn dir() -> ArchiveResult<&'static PathBuf> {
    CONFIG_DIR
        .get()
        .ok_or_else(|| ArchiveError::internal("The archive data directory is unavailable."))
}

/// The data directory itself, created on first use.
pub fn ensure_dir() -> ArchiveResult<PathBuf> {
    let directory = dir()?.clone();
    create(&directory)?;
    Ok(directory)
}

/// `<dir>/settings.json` — the tool path, the double-click mode and the
/// integration switch.
pub fn settings_path() -> ArchiveResult<PathBuf> {
    Ok(dir()?.join("settings.json"))
}

fn create(directory: &Path) -> ArchiveResult<()> {
    std::fs::create_dir_all(directory).map_err(|error| {
        log::warn!(
            "archive_config_dir_create_failed path={} error={error}",
            directory.display()
        );
        ArchiveError::io("The archive data directory could not be created.")
    })
}
