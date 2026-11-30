//! SQLite snapshots.
//!
//! A0 ships the signatures; B2 implements `VACUUM INTO`, the moin snapshot
//! scrub and the post-restore path rewrite.

use std::path::Path;

use crate::error::{BackupError, BackupResult};
use crate::models::RestorePaths;

/// Copy a live database into a consistent single-file snapshot. The source
/// database is never modified.
pub async fn vacuum_into(_source: &Path, _dest: &Path) -> BackupResult<()> {
    Err(BackupError::not_implemented())
}

/// Scrub a moin snapshot before it enters the pack: with `keep_headers=false`
/// the task header JSON is cleared (standard tier).
pub async fn sanitize_moin_snapshot(_path: &Path, _keep_headers: bool) -> BackupResult<()> {
    Err(BackupError::not_implemented())
}

/// Rewrite a restored moin snapshot: download directories move to the new
/// home and queued tasks become paused.
pub async fn rewrite_moin_snapshot(
    _path: &Path,
    _paths: &RestorePaths,
    _old_home: &str,
) -> BackupResult<()> {
    Err(BackupError::not_implemented())
}
