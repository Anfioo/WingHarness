//! The pre-commit checker over an asset tree.
//!
//! A0 freezes the signature; the implementation lands with B1.

use std::path::Path;

use crate::assets::{AgentSyncError, AssetKind, CheckReport, Result};

pub fn check_tree(_root: &Path, _kind: AssetKind, _id: &str) -> Result<CheckReport> {
    Err(AgentSyncError::not_implemented())
}
