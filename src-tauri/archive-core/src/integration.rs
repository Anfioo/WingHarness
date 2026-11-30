//! The classic Explorer context menu and the file association, written to
//! `HKCU` only.
//!
//! A0 stub; B4 implements the registry writes.

use crate::error::{ArchiveError, ArchiveResult};
use crate::models::ArchiveIntegrationStatus;

/// Whether the integration is on. Non-Windows answers `supported: false`.
pub fn status() -> ArchiveIntegrationStatus {
    ArchiveIntegrationStatus {
        supported: cfg!(windows),
        enabled: false,
        error: None,
    }
}

/// Turn the integration on or off, writing the keys and persisting the desired
/// state.
pub fn set_enabled(_enabled: bool) -> ArchiveResult<ArchiveIntegrationStatus> {
    Err(ArchiveError::not_implemented())
}
