//! The frozen data transfer objects of the backup feature.
//!
//! These types are the contract between `backup-core`, the root command layer
//! and the frontend wrappers. Every struct serializes camelCase and every enum
//! serializes lowercase or kebab-case, as documented per type.

use std::collections::BTreeMap;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;

use serde::{Deserialize, Serialize};

use crate::error::BackupError;

// ---------------------------------------------------------------------------
// Cancellation
// ---------------------------------------------------------------------------

/// A cooperative stop signal shared by the command layer and a running task.
/// The counter is checked at item and chunk boundaries.
#[derive(Debug, Clone, Default)]
pub struct CancelToken(Arc<AtomicBool>);

impl CancelToken {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn cancel(&self) {
        self.0.store(true, Ordering::SeqCst);
    }

    pub fn is_cancelled(&self) -> bool {
        self.0.load(Ordering::SeqCst)
    }
}

// ---------------------------------------------------------------------------
// Enums
// ---------------------------------------------------------------------------

/// The three preset tiers: settings, user data, credentials.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum BackupTier {
    Light,
    Standard,
    Full,
}

/// Where an item's target lives. Serializes kebab-case.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum BackupScope {
    DataDir,
    DefaultDir,
    Home,
    Project,
    Scoop,
    ScoopGlobal,
    Generated,
    System,
}

/// Whether an archive covers the app's data directory or one project's
/// database workspace. Serializes `app` / `project`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ArchiveScope {
    App,
    Project,
}

/// What the restore does with an item. `merge` is reserved and unused this
/// cycle: restore always replaces.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum RestoreAction {
    Copy,
    Merge,
    Rebuild,
    Reinstall,
    Relogin,
    Skip,
}

/// How sensitive an item is. `secret` items only appear in the full tier.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Sensitivity {
    Public,
    Normal,
    Private,
    Secret,
}

/// How an item's files are collected and replaced.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ItemMode {
    /// One file; the whole file is replaced.
    Single,
    /// One directory; the whole directory is replaced.
    Directory,
    /// A whitelist inside a directory; unlisted files stay in place.
    Files,
    /// A database copied through `VACUUM INTO`.
    Sqlite,
}

/// Per-file compression recorded in the manifest.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Compression {
    None,
    Deflate,
}

/// A field-level scrub applied to a SQLite snapshot before it enters the pack.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum SqliteSanitize {
    None,
    MoinHeaders,
}

/// Which task produced a progress or status update.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum BackupTaskKind {
    Create,
    Restore,
}

/// The lifecycle state of the one running backup task.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum BackupTaskState {
    Idle,
    Running,
    Done,
    Failed,
    Cancelled,
}

/// The current step inside a create or restore task.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum BackupPhase {
    Idle,
    Plan,
    Prepare,
    Collect,
    Write,
    Finalize,
    Read,
    Preflight,
    Apply,
    Rewrite,
    Report,
    Cleanup,
}

/// Which class of leftovers `backup_cleanup` removes.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum CleanupWhat {
    /// `.whbak-*` copies next to the targets a restore replaced.
    PreRestore,
    /// Stale scratch directories under `<backup>/tmp`.
    Tmp,
    /// Forget every history entry.
    History,
    /// All of the above.
    All,
}

// ---------------------------------------------------------------------------
// Source context
// ---------------------------------------------------------------------------

/// The running application, as recorded in a manifest.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AppInfo {
    pub version: String,
    pub identifier: String,
    pub build: String,
}

/// Every directory the catalog, create and restore engines need. The root
/// command layer assembles it once; the core never reads the app config itself.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BackupPaths {
    pub data_dir: PathBuf,
    pub default_dir: PathBuf,
    pub backup_dir: PathBuf,
    pub home: PathBuf,
    pub downloads_dir: PathBuf,
    pub scoop_root: Option<PathBuf>,
    pub scoop_global_root: Option<PathBuf>,
    pub codeg_data_dir: PathBuf,
    pub ccs_dir: PathBuf,
    pub mise_config: PathBuf,
    pub scoop_config: PathBuf,
}

/// What a create-side entry point reads.
#[derive(Debug, Clone)]
pub struct PlanInput {
    pub tier: BackupTier,
    pub project_root: Option<String>,
    pub paths: BackupPaths,
    pub scoop_inventory: Option<ScoopInventory>,
}

/// What a restore-side entry point reads.
#[derive(Debug, Clone)]
pub struct RestorePaths {
    pub data_dir: PathBuf,
    pub default_dir: PathBuf,
    pub backup_dir: PathBuf,
    pub home: PathBuf,
    pub scoop_root: Option<PathBuf>,
    pub scoop_global_root: Option<PathBuf>,
    pub project_root: Option<String>,
}

// ---------------------------------------------------------------------------
// Plan
// ---------------------------------------------------------------------------

/// The whitelist patterns of a `files` item, relative to the item source.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ItemFilters {
    pub include: Vec<String>,
    pub exclude: Vec<String>,
}

/// One SQLite database inside a `sqlite` item.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SqliteFile {
    pub relative_path: String,
    pub sanitize: SqliteSanitize,
}

/// One selectable item the plan offers.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PlanItem {
    pub id: String,
    pub group: String,
    pub scope: BackupScope,
    pub source: Option<String>,
    pub target: Option<String>,
    pub action: RestoreAction,
    pub sensitivity: Sensitivity,
    pub required: bool,
    pub default_selected: bool,
    pub selectable: bool,
    pub size: u64,
    pub file_count: u64,
    pub mode: ItemMode,
    /// English fallback shown when the frontend has no i18n key for the id.
    pub note: String,
    pub warning: Option<String>,
    pub filters: Option<ItemFilters>,
    pub sqlite_files: Vec<SqliteFile>,
}

/// A non-fatal finding the plan or preflight wants to surface.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BackupWarning {
    pub code: String,
    pub item_id: Option<String>,
    pub detail: Option<String>,
}

/// The result of `backup_plan`.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BackupPlan {
    pub tier: BackupTier,
    pub scope: ArchiveScope,
    pub project_root: Option<String>,
    pub items: Vec<PlanItem>,
    pub total_bytes: u64,
    pub file_count: u64,
    pub warnings: Vec<BackupWarning>,
}

// ---------------------------------------------------------------------------
// Container
// ---------------------------------------------------------------------------

/// Where one package file's bytes come from.
#[derive(Debug, Clone)]
pub enum Source {
    Path(PathBuf),
    Bytes(Vec<u8>),
}

/// One file to put into the archive. `package_path` is relative to the item
/// source and uses `/` separators.
#[derive(Debug, Clone)]
pub struct SourceFile {
    pub item_id: String,
    pub package_path: String,
    pub source: Source,
}

/// One file after the pre-scan: its hash, compression and chunk layout.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PreparedFile {
    pub item_id: String,
    pub package_path: String,
    pub size: u64,
    pub sha256: String,
    pub compression: Compression,
    pub compressed_size: u64,
    pub chunks: u64,
    pub nonce_prefix: String,
}

/// The plaintext header fields `backup_verify` can read without a password.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HeaderInfo {
    pub format_version: u16,
    pub kdf_id: u8,
    pub m_cost_kib: u32,
    pub t_cost: u32,
    pub p_cost: u32,
    pub archive_size: u64,
}

/// The result of `backup_verify`. `manifest` is present only when a password
/// was supplied and the manifest decrypted.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BackupVerifyResult {
    pub header: HeaderInfo,
    pub encrypted: bool,
    pub manifest: Option<BackupManifest>,
}

// ---------------------------------------------------------------------------
// Manifest
// ---------------------------------------------------------------------------

/// Where the archive was made. Absolute paths are metadata only; restore never
/// trusts them as targets.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ManifestSource {
    pub data_dir: String,
    pub default_dir: String,
    pub home: String,
    pub downloads_dir: String,
    pub scoop_root: Option<String>,
    pub scoop_global_root: Option<String>,
    pub codeg_data_dir: String,
    pub project_root: Option<String>,
}

/// Aggregate counts at the top of the manifest.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ManifestTotals {
    pub items: u64,
    pub files: u64,
    pub bytes: u64,
}

/// One physical file in the payload, in payload order.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ManifestFile {
    /// Package-relative path, always prefixed by the item's `source`.
    pub path: String,
    pub size: u64,
    pub sha256: String,
    pub compression: Compression,
    pub compressed_size: u64,
    pub chunks: u64,
    /// Base64 of the 16-byte per-file nonce prefix.
    pub nonce_prefix: String,
}

/// One logical item in the manifest. External and system items have no files.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ManifestItem {
    pub id: String,
    pub group: String,
    pub scope: BackupScope,
    pub source: Option<String>,
    pub target: Option<String>,
    pub restore_action: RestoreAction,
    pub sensitivity: Sensitivity,
    pub required: bool,
    /// `directory` or `files` for copied directories.
    pub replace: Option<String>,
    pub sha256: Option<String>,
    pub size: u64,
    /// English fallback; the UI looks the id up in i18n first.
    pub note: String,
    pub files: Vec<ManifestFile>,
}

/// The encrypted manifest.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BackupManifest {
    pub format: u16,
    pub app: AppInfo,
    pub created_at: String,
    pub tier: BackupTier,
    pub scope: ArchiveScope,
    pub source: ManifestSource,
    pub totals: ManifestTotals,
    pub items: Vec<ManifestItem>,
}

// ---------------------------------------------------------------------------
// Progress and status
// ---------------------------------------------------------------------------

/// One progress update. The root layer throttles them to four per second.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Progress {
    pub task: BackupTaskKind,
    pub phase: BackupPhase,
    pub item_id: Option<String>,
    pub current: u64,
    pub total: u64,
    pub bytes_done: u64,
    pub bytes_total: u64,
}

impl Progress {
    /// An idle snapshot for the given task.
    pub fn idle(task: BackupTaskKind) -> Self {
        Self {
            task,
            phase: BackupPhase::Idle,
            item_id: None,
            current: 0,
            total: 0,
            bytes_done: 0,
            bytes_total: 0,
        }
    }
}

/// The snapshot `backup_status` returns, kept in `BackupState` between calls.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BackupTaskStatus {
    pub state: BackupTaskState,
    pub task: Option<BackupTaskKind>,
    pub phase: BackupPhase,
    pub item_id: Option<String>,
    pub current: u64,
    pub total: u64,
    pub bytes_done: u64,
    pub bytes_total: u64,
    /// Unix seconds; `None` while idle.
    pub started_at: Option<u64>,
    pub error: Option<BackupError>,
}

impl Default for BackupTaskStatus {
    fn default() -> Self {
        Self {
            state: BackupTaskState::Idle,
            task: None,
            phase: BackupPhase::Idle,
            item_id: None,
            current: 0,
            total: 0,
            bytes_done: 0,
            bytes_total: 0,
            started_at: None,
            error: None,
        }
    }
}

// ---------------------------------------------------------------------------
// History
// ---------------------------------------------------------------------------

/// One row of `history.json`. Carries no password and no secret.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BackupHistoryEntry {
    pub id: String,
    pub path: String,
    pub created_at: String,
    pub tier: BackupTier,
    pub scope: ArchiveScope,
    pub project_root: Option<String>,
    pub app_version: String,
    pub item_count: u64,
    pub file_count: u64,
    pub bytes: u64,
    /// `completed` once the archive is written. Kept as a string so entries
    /// from earlier builds stay readable.
    pub status: String,
}

// ---------------------------------------------------------------------------
// Restore
// ---------------------------------------------------------------------------

/// The result of `backup_schedule_restore`.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BackupScheduleResult {
    pub pending_path: String,
    pub restart_required: bool,
}

/// What the restore page finds when it mounts. In normal mode `restoreMode` is
/// false and there is no pending archive.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BackupRestoreStatus {
    pub restore_mode: bool,
    pub pending_path: Option<String>,
    pub package_path: Option<String>,
    pub can_cancel: bool,
}

impl Default for BackupRestoreStatus {
    fn default() -> Self {
        Self {
            restore_mode: false,
            pending_path: None,
            package_path: None,
            can_cancel: false,
        }
    }
}

/// One dry-run row.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BackupPreflightItem {
    pub id: String,
    pub action: RestoreAction,
    /// English reason for the action, shown when i18n has no key.
    pub reason: String,
    pub size: u64,
    /// Existing target paths that would be moved to `.whbak`.
    pub conflicts: Vec<String>,
    pub required: bool,
    pub selected_by_default: bool,
}

/// The dry-run report `backup_preflight` returns.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BackupPreflightReport {
    pub format: u16,
    pub app: AppInfo,
    pub created_at: String,
    pub tier: BackupTier,
    pub scope: ArchiveScope,
    pub items: Vec<BackupPreflightItem>,
    pub required_bytes: u64,
    pub free_bytes: u64,
    pub warnings: Vec<BackupWarning>,
    pub external: Vec<ExternalAction>,
}

/// One applied row of the restore report.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RestoreReportItem {
    pub id: String,
    pub action: RestoreAction,
    pub target: Option<String>,
    pub files: u64,
    pub bytes: u64,
    /// The `.whbak-<timestamp>` copy this item's old target was moved to.
    pub backup: Option<String>,
}

/// One external or system step the user has to redo after a restore.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExternalAction {
    pub id: String,
    pub restore_action: RestoreAction,
    pub note: String,
    /// The UI-only state; not persisted (plan Q21).
    pub status: String,
    /// Copyable commands (`scoop bucket add …`), when the step has any.
    pub commands: Vec<String>,
}

/// The result of `backup_apply`, also written to `restore-report.json`.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BackupRestoreReport {
    pub applied: Vec<RestoreReportItem>,
    pub skipped: Vec<String>,
    /// `.whbak-<timestamp>` paths created by this restore.
    pub backups: Vec<String>,
    pub external: Vec<ExternalAction>,
    pub report_path: String,
    pub ui_settings_restored: bool,
    pub notes: Vec<String>,
}

/// The result of `backup_cleanup`.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BackupCleanupResult {
    pub deleted: Vec<String>,
    pub failed: Vec<String>,
}

// ---------------------------------------------------------------------------
// Scoop inventory (generated in the root command layer)
// ---------------------------------------------------------------------------

/// One Scoop bucket: its name and, when it has one, its git remote.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ScoopBucket {
    pub name: String,
    pub remote: Option<String>,
    pub branch: Option<String>,
}

/// One installed Scoop app.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ScoopApp {
    pub name: String,
    pub version: String,
    pub bucket: String,
    pub global: bool,
    pub hold: bool,
    pub plugin: bool,
}

/// The `dev.scoopInventory` payload. Replaces a recursive `persist/` copy.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ScoopInventory {
    pub scoop_root: Option<String>,
    pub scoop_global_root: Option<String>,
    pub buckets: Vec<ScoopBucket>,
    pub apps: Vec<ScoopApp>,
}

// ---------------------------------------------------------------------------
// Old project list (read by the post-restore rewrite)
// ---------------------------------------------------------------------------

/// One `projects.json` entry.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectEntry {
    pub path: String,
    pub name: String,
    pub opened_at: u64,
}

/// The old `projects.json` shape, read from the archive for the rewrite.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Projects {
    pub active: String,
    pub recent: Vec<ProjectEntry>,
}

// ---------------------------------------------------------------------------
// Command inputs
// ---------------------------------------------------------------------------
// These are what the frontend sends. The core's `PlanInput` / `CreateInput`
// additionally carry the Scoop inventory, which only the root layer can build.

/// `backup_plan` input.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BackupPlanInput {
    pub tier: BackupTier,
    pub project_root: Option<String>,
}

/// `backup_create` input.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BackupCreateInput {
    pub path: String,
    pub tier: BackupTier,
    pub selected_ids: Vec<String>,
    pub password: String,
    pub confirm_secrets: bool,
    pub project_root: Option<String>,
    pub ui_settings: Option<BTreeMap<String, String>>,
}

/// `backup_verify` input. The password is optional: without it only the header
/// is read.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BackupVerifyInput {
    pub path: String,
    pub password: Option<String>,
}

/// `backup_preflight` input.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BackupPreflightInput {
    pub path: String,
    pub password: String,
}

/// `backup_apply` input.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BackupApplyInput {
    pub path: String,
    pub password: String,
    pub selected_ids: Vec<String>,
}

/// `backup_cleanup` input.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BackupCleanupInput {
    pub what: CleanupWhat,
    pub history_id: Option<String>,
}
