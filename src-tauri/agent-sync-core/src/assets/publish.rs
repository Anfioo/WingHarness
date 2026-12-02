//! Two-phase publishing: metadata commit, asset commit and push.
//!
//! A0 freezes the signatures; the implementation lands with B1.

use std::path::Path;

use crate::assets::{
    AgentSyncError, AssetKind, AssetMeta, PublishOutcome, PublishRequest, PushOutcome, Result,
};

pub fn publish(
    _root: &Path,
    _state_root: &Path,
    _request: &PublishRequest,
) -> Result<PublishOutcome> {
    Err(AgentSyncError::not_implemented())
}

pub fn commit_meta(_root: &Path, _meta: &AssetMeta) -> Result<String> {
    Err(AgentSyncError::not_implemented())
}

pub fn commit_asset(_root: &Path, _kind: AssetKind, _id: &str) -> Result<String> {
    Err(AgentSyncError::not_implemented())
}

pub fn push_only(_root: &Path) -> Result<PushOutcome> {
    Err(AgentSyncError::not_implemented())
}

pub fn abort(_root: &Path, _state_root: &Path, _kind: AssetKind, _id: &str) -> Result<()> {
    Err(AgentSyncError::not_implemented())
}
