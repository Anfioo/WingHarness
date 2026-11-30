//! 7-Zip detection and version parsing.
//!
//! A0 stub; B1 implements the PATH -> registry -> common-path probe.

use crate::error::{ArchiveError, ArchiveResult};
use crate::models::ArchiveToolStatus;

/// Probe the local 7-Zip. `configured` is the settings override, if any.
pub fn detect(_configured: Option<&str>) -> ArchiveResult<ArchiveToolStatus> {
    Err(ArchiveError::not_implemented())
}

/// Extract the version from `7z i` output.
pub fn parse_version(_output: &str) -> Option<String> {
    None
}

/// The minimum version the engine accepts (7-Zip 18).
pub fn minimum_version_ok(_version: &str) -> bool {
    false
}
