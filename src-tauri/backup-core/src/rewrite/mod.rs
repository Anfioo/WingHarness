//! Post-restore path rewriting and machine-bound flag cleanup.
//!
//! A restored file still points at the old machine: `home` paths, project
//! roots, database folders, download directories and service flags (mail auth,
//! server `has*`, frp runtime paths) all have to be rewritten or cleared. The
//! plan is computed from the manifest and applied item by item.
//!
//! B5 implements the rules; A0 fixes the two-stage surface.

use crate::error::{BackupError, BackupResult};
use crate::models::{BackupManifest, Projects, RestorePaths};

/// One file-level rewrite: the target path and the changes to make there.
#[derive(Debug, Clone, Default)]
pub struct RewriteAction {
    pub kind: String,
    pub target: String,
    pub detail: String,
}

/// Everything a restore should rewrite after the files are in place.
#[derive(Debug, Clone, Default)]
pub struct RewritePlan {
    pub actions: Vec<RewriteAction>,
}

/// Build the rewrite plan for the items that were applied.
pub fn plan(
    _manifest: &BackupManifest,
    _paths: &RestorePaths,
    _applied: &[String],
    _old_projects: Option<&Projects>,
) -> RewritePlan {
    RewritePlan::default()
}

/// Apply a plan. A failure here is reported but does not roll the restore
/// back: the files themselves are already correct.
pub fn apply(_plan: &RewritePlan) -> BackupResult<()> {
    Err(BackupError::not_implemented())
}
