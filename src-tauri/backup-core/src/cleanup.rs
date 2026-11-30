//! Cleanup of `.whbak` copies, stale scratch directories and history entries.
//!
//! A0 ships the surface; B6 implements the sweep. The startup hook runs before
//! restore mode is decided, so it must stay cheap and never fail the boot.

use std::path::Path;

use crate::error::BackupResult;
use crate::models::{BackupCleanupResult, CleanupWhat};

/// Remove scratch files older than 24 hours and any stale `.part` files.
pub fn on_startup(_dir: &Path) -> BackupResult<()> {
    Ok(())
}

/// Remove what the user asked for. `report` is the restore report the
/// pre-restore cleanup reads to find the `.whbak-*` paths.
pub fn cleanup(
    _what: CleanupWhat,
    _dir: &Path,
    _report: &Path,
) -> BackupResult<BackupCleanupResult> {
    Ok(BackupCleanupResult::default())
}
