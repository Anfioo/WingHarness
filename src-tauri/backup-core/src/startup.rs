//! The pre-init restore marker.
//!
//! Restoring replaces the data directory underneath every module, so it runs
//! before any module initializes: the normal-mode page writes
//! `pending-restore.json`, the app restarts, [`initialize`] reads it in the
//! setup hook and the restore window takes over. A corrupt marker is moved
//! aside instead of blocking the app.

use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;

use serde::{Deserialize, Serialize};

use crate::error::{BackupError, BackupErrorCode, BackupResult};
use crate::{cleanup, paths};

static RESTORE_MODE: AtomicBool = AtomicBool::new(false);
static PENDING_PATH: Mutex<Option<PathBuf>> = Mutex::new(None);

/// The contents of `pending-restore.json`. Carries no password.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PendingRestore {
    pub version: u32,
    /// The `.whz` the user picked.
    pub path: String,
    /// Unix seconds.
    pub scheduled_at: u64,
    /// The data directory the archive was scheduled from.
    pub data_dir: String,
}

/// Read the marker at startup. Returns true when the app must boot into
/// restore mode. Also runs the startup sweep for stale scratch files.
pub fn initialize(dir: &Path) -> bool {
    let _ = cleanup::on_startup(dir);

    let pending_file = dir.join(paths::PENDING_RESTORE_FILE);
    if !pending_file.is_file() {
        return false;
    }

    match read_pending_at(&pending_file) {
        Some(_) => {
            RESTORE_MODE.store(true, Ordering::SeqCst);
            if let Ok(mut cached) = PENDING_PATH.lock() {
                *cached = Some(pending_file);
            }
            true
        }
        None => {
            // A corrupt marker must not lock the app out: keep it aside and
            // start normally.
            let aside = pending_file.with_extension(format!("json.bak-{}", unix_seconds()));
            let _ = std::fs::rename(&pending_file, aside);
            false
        }
    }
}

/// Whether this process booted into restore mode.
pub fn is_restore_mode() -> bool {
    RESTORE_MODE.load(Ordering::SeqCst)
}

/// The active marker file, if one is scheduled.
pub fn pending_path() -> Option<PathBuf> {
    PENDING_PATH.lock().ok().and_then(|value| value.clone())
}

/// The parsed marker, if one is scheduled and readable.
pub fn pending() -> Option<PendingRestore> {
    pending_path()
        .and_then(|path| read_pending_at(&path))
        .or_else(|| {
            paths::pending_restore_path()
                .ok()
                .and_then(|path| read_pending_at(&path))
        })
}

/// Write the marker for a package the user picked. The archive must exist;
/// its header is verified by `backup_verify` before this is called.
pub fn schedule(path: &Path, data_dir: &Path) -> BackupResult<PathBuf> {
    if !path.is_file() {
        return Err(BackupError::new(
            BackupErrorCode::NotFound,
            format!("The archive does not exist: {}", path.display()),
        ));
    }

    let pending_path = paths::pending_restore_path()?;
    let pending = PendingRestore {
        version: 1,
        path: path.display().to_string(),
        scheduled_at: unix_seconds(),
        data_dir: data_dir.display().to_string(),
    };
    let bytes = serde_json::to_vec_pretty(&pending)?;
    write_atomic(&pending_path, &bytes)?;

    if let Ok(mut cached) = PENDING_PATH.lock() {
        *cached = Some(pending_path.clone());
    }
    Ok(pending_path)
}

/// Remove the marker: called after a successful restore and when the user
/// cancels one.
pub fn clear() -> BackupResult<()> {
    let path = pending_path().or_else(|| paths::pending_restore_path().ok());
    if let Some(path) = path {
        if path.exists() {
            std::fs::remove_file(&path)?;
        }
    }
    if let Ok(mut cached) = PENDING_PATH.lock() {
        *cached = None;
    }
    Ok(())
}

fn read_pending_at(path: &Path) -> Option<PendingRestore> {
    let bytes = std::fs::read(path).ok()?;
    let pending: PendingRestore = serde_json::from_slice(&bytes).ok()?;
    if pending.version != 1 || pending.path.trim().is_empty() {
        return None;
    }
    Some(pending)
}

fn write_atomic(path: &Path, bytes: &[u8]) -> BackupResult<()> {
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent)?;
    }
    let temporary = path.with_extension("tmp");
    {
        let mut file = std::fs::File::create(&temporary)?;
        file.write_all(bytes)?;
        file.sync_all()?;
    }
    // `std::fs::rename` replaces the destination on Unix but not on Windows.
    if path.exists() {
        let _ = std::fs::remove_file(path);
    }
    std::fs::rename(&temporary, path)?;
    Ok(())
}

fn unix_seconds() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|duration| duration.as_secs())
        .unwrap_or(0)
}
