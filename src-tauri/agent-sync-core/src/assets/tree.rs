//! Asset trees: entry discovery, file collection, publish sets and digests.
//!
//! A0 freezes the signatures; the implementation lands with B1.

use std::path::Path;

use crate::assets::{AgentSyncError, AssetKind, AssetTree, PublishSet, Result};

pub fn collect_tree(_root: &Path, _kind: AssetKind, _id: &str) -> Result<AssetTree> {
    Err(AgentSyncError::not_implemented())
}

pub fn publish_set(_root: &Path, _kind: AssetKind, _id: &str) -> Result<PublishSet> {
    Err(AgentSyncError::not_implemented())
}

pub fn digest_tree(_root: &Path, _kind: AssetKind, _id: &str) -> Result<String> {
    Err(AgentSyncError::not_implemented())
}
