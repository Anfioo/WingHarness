//! Local state files: `global.local.json` and the project `.local` file.
//!
//! A0 freezes the signatures; the implementation lands with B2.

use std::path::Path;

use crate::assets::{AgentSyncError, GlobalLocal, ProjectLocal, Result};

pub fn read_global(_path: &Path) -> Result<GlobalLocal> {
    Err(AgentSyncError::not_implemented())
}

pub fn write_global_atomic(_path: &Path, _value: &GlobalLocal) -> Result<()> {
    Err(AgentSyncError::not_implemented())
}

pub fn read_project(_path: &Path) -> Result<ProjectLocal> {
    Err(AgentSyncError::not_implemented())
}

pub fn write_project_atomic(_path: &Path, _value: &ProjectLocal) -> Result<()> {
    Err(AgentSyncError::not_implemented())
}
