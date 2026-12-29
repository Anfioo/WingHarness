//! Post-restore path rewriting and machine-bound flag cleanup.
//!
//! A restored file still points at the old machine: `home` paths, project
//! roots, database folders, download directories and service flags (mail auth,
//! server `has*`, frp runtime paths) all have to be rewritten or cleared.
//!
//! [`plan`] reads the restored documents, decides every change and records both
//! a human-readable action list and the exact documents to write. [`apply`]
//! performs the folder renames, the JSON writes and the moin database rewrite.
//! Planning never writes; applying never decides anything.

mod flags;
pub mod json;
mod modules;

use std::collections::BTreeSet;
use std::path::{Path, PathBuf};

use serde_json::Value;

use crate::error::{BackupError, BackupResult};
use crate::models::{BackupManifest, Projects, RestorePaths};

/// One file-level change, for the restore report and for deciding whether
/// [`apply`] has any work to do.
#[derive(Debug, Clone, Default)]
pub struct RewriteAction {
    /// A short English label, e.g. `config` or `git-settings`.
    pub kind: String,
    /// The document or folder the change touches.
    pub target: String,
    /// A one-line English description of the change.
    pub detail: String,
}

/// One JSON document to replace.
#[derive(Debug, Clone)]
pub struct RewriteWrite {
    pub path: PathBuf,
    pub value: Value,
}

/// One raw file to replace, used by TOML documents and git pointer files.
#[derive(Debug, Clone)]
pub struct RawWrite {
    pub path: PathBuf,
    pub bytes: Vec<u8>,
}

/// One folder to rename, used by the database project workspace recompute.
#[derive(Debug, Clone)]
pub struct RewriteRename {
    pub from: PathBuf,
    pub to: PathBuf,
}

/// Everything a restore should rewrite after the files are in place.
#[derive(Debug, Clone)]
pub struct RewritePlan {
    pub manifest: BackupManifest,
    pub paths: RestorePaths,
    pub applied: BTreeSet<String>,
    pub old_projects: Option<Projects>,
    /// English notes for the restore report; never a secret.
    pub notes: Vec<String>,
    pub actions: Vec<RewriteAction>,
    pub writes: Vec<RewriteWrite>,
    pub raw_writes: Vec<RawWrite>,
    pub renames: Vec<RewriteRename>,
    /// moin SQLite snapshots that need [`crate::sqlite::rewrite_moin_snapshot`].
    pub moin_databases: Vec<PathBuf>,
}

/// Build the rewrite plan for the items that were applied.
pub fn plan(
    manifest: &BackupManifest,
    paths: &RestorePaths,
    applied: &[String],
    old_projects: Option<&Projects>,
) -> RewritePlan {
    let mut plan = RewritePlan {
        manifest: manifest.clone(),
        paths: paths.clone(),
        applied: applied.iter().cloned().collect(),
        old_projects: old_projects.cloned(),
        notes: Vec::new(),
        actions: Vec::new(),
        writes: Vec::new(),
        raw_writes: Vec::new(),
        renames: Vec::new(),
        moin_databases: Vec::new(),
    };
    modules::plan(&mut plan);
    flags::plan(&mut plan);
    plan
}

/// Apply a plan. A failure here is reported but does not roll the restore
/// back by itself: the restore engine's caller owns that decision.
pub fn apply(plan: &RewritePlan) -> BackupResult<()> {
    for rename in &plan.renames {
        std::fs::rename(&rename.from, &rename.to).map_err(|error| {
            BackupError::io(format!(
                "Failed to rename {} to {}: {error}",
                rename.from.display(),
                rename.to.display()
            ))
        })?;
    }
    for write in &plan.writes {
        json::write_json_atomic(&write.path, &write.value)?;
    }
    for write in &plan.raw_writes {
        json::write_bytes_atomic(&write.path, &write.bytes)?;
    }
    if !plan.moin_databases.is_empty() {
        let old_home = plan.manifest.source.home.clone();
        for database in &plan.moin_databases {
            // The rewrite is a SQLite transaction; run it on a dedicated thread
            // so the frozen synchronous `apply` works both inside the restore
            // task and from a plain test.
            block_on_on_its_own_thread(crate::sqlite::rewrite_moin_snapshot(
                database,
                &plan.paths,
                &old_home,
            ))?;
        }
    }
    Ok(())
}

/// Whether the manifest carries `id` and the restore applied it.
pub(crate) fn item_applied(plan: &RewritePlan, id: &str) -> bool {
    plan.applied.contains(id) && plan.manifest.items.iter().any(|item| item.id == id)
}

/// Record a changed document: its write, its action and the plan's work list.
pub(crate) fn record(
    plan: &mut RewritePlan,
    kind: &str,
    path: &Path,
    detail: impl Into<String>,
    value: Value,
) {
    plan.actions.push(RewriteAction {
        kind: kind.to_string(),
        target: path.display().to_string(),
        detail: detail.into(),
    });
    plan.writes.push(RewriteWrite {
        path: path.to_path_buf(),
        value,
    });
}

/// Record a changed raw document: its write, its action and the plan's work
/// list.
pub(crate) fn record_raw(
    plan: &mut RewritePlan,
    kind: &str,
    path: &Path,
    detail: impl Into<String>,
    bytes: Vec<u8>,
) {
    plan.actions.push(RewriteAction {
        kind: kind.to_string(),
        target: path.display().to_string(),
        detail: detail.into(),
    });
    plan.raw_writes.push(RawWrite {
        path: path.to_path_buf(),
        bytes,
    });
}

/// Run `future` to completion on a fresh thread with its own current-thread
/// runtime. `apply` is synchronous, and the backup crate may already be inside
/// the restore task's runtime, so a nested `block_on` is not an option.
fn block_on_on_its_own_thread<F, T>(future: F) -> BackupResult<T>
where
    F: std::future::Future<Output = BackupResult<T>> + Send,
    T: Send,
{
    std::thread::scope(|scope| {
        scope
            .spawn(|| {
                let runtime = tokio::runtime::Builder::new_current_thread()
                    .enable_all()
                    .build()
                    .map_err(|error| {
                        BackupError::internal(format!(
                            "Failed to start the database runtime: {error}"
                        ))
                    })?;
                runtime.block_on(future)
            })
            .join()
            .map_err(|_| BackupError::internal("The database rewrite thread panicked."))?
    })
}
