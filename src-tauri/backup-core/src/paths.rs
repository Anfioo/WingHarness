//! Paths the backup engine owns under `<data dir>/backup`.
//!
//! Every file written at runtime lives below [`CONFIG_DIR`], which the root
//! crate publishes once through [`crate::init`]. Archives and `.whbak` copies
//! are user-chosen and therefore not part of this module.

use std::path::{Path, PathBuf};
use std::sync::OnceLock;

use crate::error::{BackupError, BackupResult};

/// `<data dir>/backup`, resolved once at startup.
pub static CONFIG_DIR: OnceLock<PathBuf> = OnceLock::new();

/// The recent-backup list (at most 50 entries, no secrets).
pub const HISTORY_FILE: &str = "history.json";
/// The scheduled restore marker written by `backup_schedule_restore`.
pub const PENDING_RESTORE_FILE: &str = "pending-restore.json";
/// The report produced by a restore.
pub const REPORT_FILE: &str = "restore-report.json";
/// The UI settings a restore restores once, taken by the frontend and deleted.
pub const RESTORED_UI_SETTINGS_FILE: &str = "restored-ui-settings.json";
/// Scratch directory for SQLite snapshots and intermediate files.
pub const TMP_DIR: &str = "tmp";

/// The backup data directory.
pub fn dir() -> BackupResult<&'static PathBuf> {
    CONFIG_DIR
        .get()
        .ok_or_else(|| BackupError::internal("The backup data directory is unavailable."))
}

/// The backup data directory, created on first use.
pub fn ensure_dir() -> BackupResult<PathBuf> {
    let directory = dir()?.clone();
    std::fs::create_dir_all(&directory).map_err(|error| {
        BackupError::io(format!(
            "Failed to create {}: {error}",
            directory.display()
        ))
    })?;
    Ok(directory)
}

/// `<backup>/history.json`.
pub fn history_path() -> BackupResult<PathBuf> {
    Ok(dir()?.join(HISTORY_FILE))
}

/// `<backup>/pending-restore.json`.
pub fn pending_restore_path() -> BackupResult<PathBuf> {
    Ok(dir()?.join(PENDING_RESTORE_FILE))
}

/// `<backup>/restore-report.json`.
pub fn report_path() -> BackupResult<PathBuf> {
    Ok(dir()?.join(REPORT_FILE))
}

/// `<backup>/restored-ui-settings.json`.
pub fn restored_ui_settings_path() -> BackupResult<PathBuf> {
    Ok(dir()?.join(RESTORED_UI_SETTINGS_FILE))
}

/// `<backup>/tmp`.
pub fn tmp_dir() -> BackupResult<PathBuf> {
    Ok(dir()?.join(TMP_DIR))
}

/// The current user's home directory (`USERPROFILE` on Windows, `HOME`
/// elsewhere).
pub fn home_dir() -> PathBuf {
    let variable = if cfg!(windows) { "USERPROFILE" } else { "HOME" };
    std::env::var_os(variable)
        .map(PathBuf::from)
        .unwrap_or_default()
}

/// The user's downloads directory, `<home>/Downloads`.
pub fn downloads_dir() -> PathBuf {
    home_dir().join("Downloads")
}

/// `yyyyMMdd-HHmmss`, the suffix of `.whbak-<timestamp>` backups.
pub fn backup_suffix() -> String {
    chrono::Local::now().format("%Y%m%d-%H%M%S").to_string()
}

/// `path` itself when it is free, otherwise `path-1`, `path-2`, … until the
/// name is unused. The extension stays in place: `notes` → `notes-1`,
/// `notes.json` → `notes-1.json`.
pub fn unique_suffix(path: &Path) -> PathBuf {
    if !path.exists() {
        return path.to_path_buf();
    }
    let stem = path
        .file_stem()
        .map(|value| value.to_string_lossy().into_owned())
        .unwrap_or_else(|| "backup".into());
    let extension = path.extension().map(|value| value.to_os_string());
    let parent = path.parent().unwrap_or_else(|| Path::new(""));
    for index in 1..=u32::MAX {
        let candidate = match &extension {
            Some(extension) => parent.join(format!("{stem}-{index}.{}", extension.to_string_lossy())),
            None => parent.join(format!("{stem}-{index}")),
        };
        if !candidate.exists() {
            return candidate;
        }
    }
    path.to_path_buf()
}
