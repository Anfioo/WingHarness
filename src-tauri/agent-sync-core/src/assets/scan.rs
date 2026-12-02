//! The global scan over this machine's agent directories.
//!
//! A0 freezes the signature; the implementation lands with B2.

use std::path::Path;

use crate::assets::{AgentSyncError, Result, ScanOptions, ScanReport};

pub fn scan_global(_store_root: &Path, _options: &ScanOptions) -> Result<ScanReport> {
    Err(AgentSyncError::not_implemented())
}
