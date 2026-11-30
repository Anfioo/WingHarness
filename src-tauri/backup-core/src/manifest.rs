//! Manifest validation and digests.
//!
//! A0 ships the signatures; B1 implements schema checks, aggregate hashes and
//! the path guards.

use crate::error::BackupResult;
use crate::models::BackupManifest;

/// Check an outgoing manifest: every `files[].path` starts with its item's
/// source, sizes agree, no path escapes its scope.
pub fn validate_for_write(_manifest: &BackupManifest) -> BackupResult<()> {
    Ok(())
}

/// Check an incoming manifest before any file is written.
pub fn validate_for_restore(_manifest: &BackupManifest) -> BackupResult<()> {
    Ok(())
}

/// Aggregate digest of a directory: `sha256` over sorted
/// `"path\0sha256\0size\n"` lines.
pub fn dir_digest(_files: &[(String, String, u64)]) -> BackupResult<String> {
    Ok(String::new())
}
