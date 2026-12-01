//! Cleanup of `.whbak` copies, stale scratch directories and history entries.
//!
//! The startup hook runs before restore mode is decided, so it stays cheap and
//! never fails the boot. The user-driven sweep only deletes paths it can name:
//! the `.whbak-*` copies the restore report lists and the scratch directory.

use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime};

use serde::Deserialize;

use crate::error::BackupResult;
use crate::history;
use crate::models::{BackupCleanupResult, CleanupWhat};
use crate::paths::TMP_DIR;

/// Scratch directories older than this are swept at startup. A running task
/// never survives a restart, so nothing legitimate stays that long.
const TMP_MAX_AGE: Duration = Duration::from_secs(24 * 60 * 60);

/// The `.whbak-<timestamp>` marker every restorable copy carries.
const WHBAK_MARKER: &str = ".whbak-";

/// The part of `restore-report.json` cleanup needs. Parsing only `backups`
/// keeps the sweep working when the report grew extra fields or lost the ones
/// it does not use.
#[derive(Debug, Deserialize)]
struct ReportBackups {
    #[serde(default)]
    backups: Vec<String>,
}

/// Remove scratch files older than 24 hours. A `tmp` directory that does not
/// exist is a normal first run; every failure is logged and skipped.
pub fn on_startup(dir: &Path) -> BackupResult<()> {
    sweep_tmp(dir, SystemTime::now());
    Ok(())
}

/// Remove what the user asked for. `report` is the restore report the
/// pre-restore cleanup reads to find the `.whbak-*` paths.
///
/// Deleting is best effort and per path: one locked file lands in `failed`
/// without stopping the rest of the sweep.
pub fn cleanup(
    what: CleanupWhat,
    dir: &Path,
    report: &Path,
) -> BackupResult<BackupCleanupResult> {
    let mut result = BackupCleanupResult::default();
    match what {
        CleanupWhat::PreRestore => remove_pre_restore(report, &mut result),
        CleanupWhat::Tmp => remove_tmp(dir, &mut result),
        CleanupWhat::History => remove_history(dir, &mut result),
        CleanupWhat::All => {
            remove_pre_restore(report, &mut result);
            remove_tmp(dir, &mut result);
            remove_history(dir, &mut result);
        }
    }
    Ok(result)
}

/// Delete every `.whbak-*` path the report names that still exists. A missing
/// or corrupt report means there is nothing this sweep knows about; the report
/// itself stays so the restore guide can still show it.
fn remove_pre_restore(report: &Path, result: &mut BackupCleanupResult) {
    let backups = match read_report_backups(report) {
        Some(backups) => backups,
        None => return,
    };

    for raw in backups {
        let path = PathBuf::from(&raw);
        // The report is a plain JSON file; only a name the restore engine could
        // have produced is deleted. Anything else is reported, not removed.
        if !is_whbak_path(&path) {
            result.failed.push(raw);
            continue;
        }
        if !path.exists() {
            continue;
        }
        remove_path(&path, result);
    }
}

fn read_report_backups(report: &Path) -> Option<Vec<String>> {
    let bytes = match std::fs::read(report) {
        Ok(bytes) => bytes,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return None,
        Err(error) => {
            log::warn!("Failed to read {}: {error}", report.display());
            return None;
        }
    };
    match serde_json::from_slice::<ReportBackups>(&bytes) {
        Ok(document) => Some(document.backups),
        Err(error) => {
            log::warn!("Ignoring an unreadable restore report: {error}");
            None
        }
    }
}

/// Whether the path's file name carries the `.whbak-` marker. The report only
/// lists absolute paths, but the marker is the part this module can verify and
/// the only naming the restore engine produces.
fn is_whbak_path(path: &Path) -> bool {
    path.file_name()
        .map(|name| name.to_string_lossy().contains(WHBAK_MARKER))
        .unwrap_or(false)
}

/// Delete everything under `<dir>/tmp`, whatever its age. The directory itself
/// stays so the next create can use it.
fn remove_tmp(dir: &Path, result: &mut BackupCleanupResult) {
    let tmp = dir.join(TMP_DIR);
    let entries = match std::fs::read_dir(&tmp) {
        Ok(entries) => entries,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return,
        Err(error) => {
            log::warn!("Failed to read {}: {error}", tmp.display());
            result.failed.push(tmp.display().to_string());
            return;
        }
    };

    for entry in entries.flatten() {
        remove_path(&entry.path(), result);
    }
}

/// Remove the old scratch entries, leaving anything younger than
/// `TMP_MAX_AGE`. An entry whose age cannot be read is removed: a scratch
/// directory nobody can date is a leftover.
fn sweep_tmp(dir: &Path, now: SystemTime) {
    let tmp = dir.join(TMP_DIR);
    let entries = match std::fs::read_dir(&tmp) {
        Ok(entries) => entries,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return,
        Err(error) => {
            log::warn!("Failed to read {}: {error}", tmp.display());
            return;
        }
    };

    let cutoff = now.checked_sub(TMP_MAX_AGE);
    for entry in entries.flatten() {
        let path = entry.path();
        let stale = match (entry.metadata().and_then(|meta| meta.modified()), cutoff) {
            (Ok(modified), Some(cutoff)) => modified < cutoff,
            // A clock that cannot express "24 hours ago" is no reason to keep
            // scratch files forever; an unreadable age is a leftover too.
            _ => true,
        };
        if !stale {
            continue;
        }
        if let Err(error) = remove_tree(&path) {
            log::warn!("Failed to remove stale scratch {}: {error}", path.display());
        }
    }
}

/// Forget one entry, or all of them when the call has no id. The frozen
/// contract carries no id, so the user-driven sweep always clears the list.
fn remove_history(dir: &Path, result: &mut BackupCleanupResult) {
    match history::remove(dir, None) {
        Ok(ids) => {
            for id in ids {
                result.deleted.push(format!("history:{id}"));
            }
        }
        Err(error) => {
            log::warn!("Failed to clear the backup history: {error}");
            result.failed.push("history:all".to_string());
        }
    }
}

fn remove_path(path: &Path, result: &mut BackupCleanupResult) {
    match remove_tree(path) {
        Ok(()) => result.deleted.push(path.display().to_string()),
        Err(error) => {
            log::warn!("Failed to remove {}: {error}", path.display());
            result.failed.push(path.display().to_string());
        }
    }
}

/// Delete a file or a whole directory. A missing path is success: the sweep's
/// goal is that it is gone.
fn remove_tree(path: &Path) -> std::io::Result<()> {
    let metadata = match std::fs::symlink_metadata(path) {
        Ok(metadata) => metadata,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(()),
        Err(error) => return Err(error),
    };
    if metadata.is_dir() {
        std::fs::remove_dir_all(path)
    } else {
        std::fs::remove_file(path)
    }
}
