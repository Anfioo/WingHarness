//! The module catalog: the whitelist of everything an archive may contain,
//! the three tier presets, directory scanning and the generated Sweep
//! inventory.
//!
//! A0 returns an empty plan; B2 fills in the authority table.

use crate::error::BackupResult;
use crate::models::{ArchiveScope, BackupPlan, CancelToken, PlanInput, PlanItem, SourceFile};

/// Build the plan for a tier. The stub returns an empty plan with the right
/// archive scope so the window renders before B2 lands.
pub fn plan(input: &PlanInput) -> BackupResult<BackupPlan> {
    Ok(BackupPlan {
        tier: input.tier,
        scope: if input.project_root.is_some() {
            ArchiveScope::Project
        } else {
            ArchiveScope::App
        },
        project_root: input.project_root.clone(),
        items: Vec::new(),
        total_bytes: 0,
        file_count: 0,
        warnings: Vec::new(),
    })
}

/// Collect one item's source files. The stub collects nothing.
pub fn collect(
    _item: &PlanItem,
    _input: &PlanInput,
    _cancel: &CancelToken,
) -> BackupResult<Vec<SourceFile>> {
    Ok(Vec::new())
}
