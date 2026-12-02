//! Asset metadata: reading, writing, listing and derived state.
//!
//! A0 freezes the signatures; the implementation lands with B1.

use std::path::Path;

use crate::assets::{
    AgentSyncError, AssetDetail, AssetKind, AssetMeta, AssetState, AssetSummary, Result,
};

pub fn read(_root: &Path, _kind: AssetKind, _id: &str) -> Result<Option<AssetMeta>> {
    Err(AgentSyncError::not_implemented())
}

pub fn write(_root: &Path, _meta: &AssetMeta) -> Result<()> {
    Err(AgentSyncError::not_implemented())
}

pub fn list(_root: &Path) -> Result<Vec<AssetMeta>> {
    Err(AgentSyncError::not_implemented())
}

pub fn list_summaries(_root: &Path) -> Result<Vec<AssetSummary>> {
    Err(AgentSyncError::not_implemented())
}

pub fn detail(_root: &Path, _kind: AssetKind, _id: &str) -> Result<AssetDetail> {
    Err(AgentSyncError::not_implemented())
}

pub fn state(_root: &Path, _meta: &AssetMeta) -> Result<AssetState> {
    Err(AgentSyncError::not_implemented())
}
