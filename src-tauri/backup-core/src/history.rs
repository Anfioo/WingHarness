//! The recent-backup list, `history.json` under the backup data directory.
//!
//! A0 ships the signatures; B2 implements the atomic store, the 50-entry cap
//! and the corrupt-file fallback.

use std::path::Path;

use crate::error::{BackupError, BackupResult};
use crate::models::BackupHistoryEntry;

/// Append an entry, trimming the list to 50.
pub fn append(_dir: &Path, _entry: &BackupHistoryEntry) -> BackupResult<()> {
    Err(BackupError::not_implemented())
}

/// Read the list, newest first. An empty list on a first run.
pub fn list(_dir: &Path) -> BackupResult<Vec<BackupHistoryEntry>> {
    Ok(Vec::new())
}

/// Forget one entry (or all, when `id` is `None`). Returns the removed ids.
pub fn remove(_dir: &Path, _id: Option<&str>) -> BackupResult<Vec<String>> {
    Ok(Vec::new())
}
