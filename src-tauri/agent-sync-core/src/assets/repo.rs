//! The v2 repository marker: initialization, opening and status.
//!
//! A0 freezes the signatures; the implementation lands with B2.

use std::path::Path;

use crate::assets::{AgentSyncError, RepoStatus, Result};

pub fn init(_root: &Path, _remote: Option<&str>) -> Result<RepoStatus> {
    Err(AgentSyncError::not_implemented())
}

pub fn open(_root: &Path) -> Result<RepoStatus> {
    Err(AgentSyncError::not_implemented())
}

pub fn status(_root: &Path) -> Result<RepoStatus> {
    Err(AgentSyncError::not_implemented())
}
