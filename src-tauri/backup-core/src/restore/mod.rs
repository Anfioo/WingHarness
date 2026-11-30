//! The restore engine: preflight (dry-run) and apply (replace, back up, roll
//! back).
//!
//! A0 ships the signatures; B4 implements preflight, replacement, `.whbak`
//! rotation, rollback and the report.

use std::path::Path;

use crate::error::{BackupError, BackupResult};
use crate::models::{
    AppInfo, BackupPreflightReport, BackupRestoreReport, CancelToken, Progress, RestorePaths,
};

/// Dry run: open the archive, validate it, and report every item, conflict,
/// space requirement and external action without writing anything.
pub async fn preflight(
    _path: &Path,
    _password: &str,
    _paths: &RestorePaths,
    _app: &AppInfo,
) -> BackupResult<BackupPreflightReport> {
    Err(BackupError::not_implemented())
}

/// Replace the selected items. Every old target becomes `.whbak-<timestamp>`;
/// a failure rolls back in reverse order.
pub async fn apply(
    _path: &Path,
    _password: &str,
    _selected: &[String],
    _paths: &RestorePaths,
    _app: &AppInfo,
    _cancel: &CancelToken,
    _progress: &mut dyn FnMut(Progress),
) -> BackupResult<BackupRestoreReport> {
    Err(BackupError::not_implemented())
}
