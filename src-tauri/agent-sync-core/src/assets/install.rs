//! Selection-driven installation and materialization.
//!
//! A0 freezes the signatures; the implementation lands with B3.

use std::path::Path;

use crate::assets::{
    AgentSyncError, GlobalLocal, InstallOutcome, InstallPlan, InstalledSelection, Result, TrustEntry,
};

pub fn plan_install(
    _store_root: &Path,
    _state_root: &Path,
    _selection: &InstalledSelection,
    _targets: &[String],
    _project_root: Option<&Path>,
) -> Result<InstallPlan> {
    Err(AgentSyncError::not_implemented())
}

pub fn apply_install(
    _store_root: &Path,
    _state_root: &Path,
    _plan: &InstallPlan,
    _local: &mut GlobalLocal,
    _trust: Option<&TrustEntry>,
) -> Result<InstallOutcome> {
    Err(AgentSyncError::not_implemented())
}
