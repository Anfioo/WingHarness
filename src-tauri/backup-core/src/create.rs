//! The create pipeline: collect every selected item, snapshot SQLite, sanitize,
//! prepare the container, write the archive and append history.
//!
//! A0 ships the surface; B3 implements the pipeline. The one hook the core
//! cannot perform itself is stopping Codeg's server before its database is
//! snapshotted — the root command layer supplies it through [`CreateHooks`].

use std::collections::BTreeMap;

use crate::error::{BackupError, BackupResult};
use crate::models::{
    AppInfo, BackupHistoryEntry, BackupPaths, BackupTier, CancelToken, Progress, ScoopInventory,
};

/// Everything `backup_create` hands to the pipeline.
#[derive(Debug, Clone)]
pub struct CreateInput {
    pub path: std::path::PathBuf,
    pub tier: BackupTier,
    pub selected_ids: Vec<String>,
    pub password: String,
    pub confirm_secrets: bool,
    pub project_root: Option<String>,
    pub ui_settings: Option<BTreeMap<String, String>>,
    pub scoop_inventory: Option<ScoopInventory>,
}

/// Side effects the root crate must perform on the pipeline's behalf.
pub trait CreateHooks {
    /// Called before an item's SQLite database is snapshotted. The root layer
    /// stops Codeg's server for `platform.codeg`.
    fn before_sqlite(&mut self, item_id: &str);
}

/// Run a full create. Emits progress through `progress` and returns the history
/// entry that was appended.
pub async fn run(
    _input: CreateInput,
    _paths: &BackupPaths,
    _app: &AppInfo,
    _hooks: &mut dyn CreateHooks,
    _cancel: &CancelToken,
    _progress: &mut dyn FnMut(Progress),
) -> BackupResult<BackupHistoryEntry> {
    Err(BackupError::not_implemented())
}
