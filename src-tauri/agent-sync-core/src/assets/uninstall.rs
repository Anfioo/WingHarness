//! Safe uninstallation with digest matching and region re-rendering.
//!
//! A0 freezes the signature; the implementation lands with B4.

use std::path::Path;

use crate::assets::{AgentSyncError, GlobalLocal, Result, UninstallOutcome, UninstallRequest};

pub fn uninstall(
    _store_root: &Path,
    _state_root: &Path,
    _request: &UninstallRequest,
    _local: &mut GlobalLocal,
) -> Result<UninstallOutcome> {
    Err(AgentSyncError::not_implemented())
}
