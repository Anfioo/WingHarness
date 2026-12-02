//! Pull-and-follow and the in-app schedule tick.
//!
//! A0 freezes the signatures; the implementation lands with B4.

use std::path::Path;

use crate::assets::{
    AgentSyncError, GlobalLocal, InstalledSelection, Result, ScheduleTick, SyncOutcome,
};

pub fn pull_and_follow(
    _store_root: &Path,
    _state_root: &Path,
    _local: &mut GlobalLocal,
    _selection: &InstalledSelection,
    _targets: &[String],
) -> Result<SyncOutcome> {
    Err(AgentSyncError::not_implemented())
}

pub fn schedule_tick(_local: &GlobalLocal, _now: i64) -> Result<ScheduleTick> {
    Err(AgentSyncError::not_implemented())
}
