//! The v2 asset engine: metadata, asset trees, checks, publishing, scanning,
//! local state, installation and synchronization.
//!
//! This module is the frozen interface for the agent-sync lanes. The DTOs,
//! the error codes and the submodule signatures are defined here in A0 and are
//! not changed by the tracks that implement the individual files. Every type
//! serializes with camelCase field names; the asset kind, the derived state and
//! the request enums use their wire spellings (skill/mcp/agent,
//! ready/pending/deleted/local_changes, normal/keep/force, major/minor/patch).

use serde::{Deserialize, Serialize};

pub mod builtin;
pub mod check;
pub mod install;
pub mod local;
pub mod mcp_install;
pub mod meta;
pub mod project;
pub mod publish;
pub mod repo;
pub mod scan;
pub mod scan_import;
pub mod scan_index;
pub mod sync;
pub mod tree;
pub mod uninstall;

/// The error every asset operation returns.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, thiserror::Error)]
#[error("{message}")]
pub struct AgentSyncError {
    pub code: AgentSyncErrorCode,
    pub message: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub detail: Option<String>,
}

impl AgentSyncError {
    pub fn new(code: AgentSyncErrorCode, message: impl Into<String>) -> Self {
        Self {
            code,
            message: message.into(),
            detail: None,
        }
    }

    pub fn with_detail(mut self, detail: impl Into<String>) -> Self {
        self.detail = Some(detail.into());
        self
    }

    /// The A0 placeholder for a command or engine function that has no
    /// implementation yet.
    pub fn not_implemented() -> Self {
        Self::new(
            AgentSyncErrorCode::NotImplemented,
            "this operation is not implemented yet",
        )
    }
}

/// The structured error codes the frontend maps to `agent-sync.error.*`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum AgentSyncErrorCode {
    RepoNotInitialized,
    RepoSchemaUnsupported,
    AssetNotFound,
    AssetPending,
    CheckBlocked,
    GitConflict,
    SecretDetected,
    PathEscape,
    InvalidInput,
    TrustRequired,
    NotImplemented,
    Internal,
}

pub type Result<T> = std::result::Result<T, AgentSyncError>;

/// The three asset kinds this release supports.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum AssetKind {
    Skill,
    Mcp,
    Agent,
}

/// The metadata file of one asset (`meta/<type>/<id>.json`).
///
/// Schema 2 is the only accepted form: it carries the persisted file index
/// (`files`), the user's asset-level `exclude` / `include` patterns, and makes
/// `contentDigest` equal to the digest derived from `files`. There is no
/// schema 1 fallback.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AssetMeta {
    pub schema: u32,
    #[serde(rename = "type")]
    pub kind: AssetKind,
    pub id: String,
    pub name: String,
    pub description: String,
    pub remark: String,
    pub version: String,
    pub deleted: bool,
    pub content_digest: Option<String>,
    pub entry: Option<String>,
    /// The exact publishable file set, sorted by asset-relative path.
    pub files: Vec<AssetFile>,
    /// Asset-relative paths or simple globs the user excluded from publishing.
    pub exclude: Vec<String>,
    /// Asset-relative paths or simple globs that re-admit built-in ignored
    /// files. They never bypass the sensitive-file rule.
    pub include: Vec<String>,
    pub created_at: i64,
    pub base_global_version: Option<String>,
    pub supported_agents: Vec<String>,
    pub large_files: Vec<LargeFile>,
}

/// One file inside an asset tree, with the digest the publisher records.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AssetFile {
    pub relative_path: String,
    pub digest: String,
    pub size: u64,
}

/// A collected directory asset (or the single file of an `mcp` asset).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AssetTree {
    pub kind: AssetKind,
    pub id: String,
    pub entry: String,
    pub files: Vec<AssetFile>,
    pub digest: String,
}

/// The exact file set a publish commits.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PublishSet {
    pub files: Vec<String>,
    pub removed: Vec<String>,
    pub digest: String,
}

/// One finding from the pre-commit checker.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CheckFinding {
    pub path: String,
    pub rule: String,
    pub message: String,
    pub blocked: bool,
}

/// The report produced before a metadata commit and again before a push.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CheckReport {
    pub blocked: Vec<CheckFinding>,
    pub warnings: Vec<CheckFinding>,
    pub ignored: Vec<String>,
    pub scanned: Vec<String>,
}

/// The state of the global repository clone.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RepoStatus {
    pub initialized: bool,
    pub path: String,
    pub remote: Option<String>,
    pub branch: String,
    pub head: Option<String>,
    pub clean: bool,
}

/// One project branch discovered by initialization.
///
/// `action` is `adopted` when a remote branch was taken over into a worktree,
/// `created` when an already-existing local branch received its worktree, and
/// `skipped` when the branch could not be adopted (`message` says why).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectAdoption {
    pub id: String,
    pub action: String,
    pub message: String,
}

/// The result of initialization: the main store's status plus every project
/// branch that was discovered and adopted.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InitOutcome {
    pub repo: RepoStatus,
    pub projects: Vec<ProjectAdoption>,
}

/// One file the ignore evaluator excluded from an asset.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExcludedFile {
    /// Asset-relative path, `/`-separated.
    pub path: String,
    /// The built-in pattern or the user's `exclude` pattern that matched.
    pub rule: String,
    /// `builtin` or `exclude`.
    pub layer: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ScanFileStatus {
    Added,
    Modified,
    Removed,
    Unchanged,
}

/// One file-level step of a scan, compared with the previous metadata.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ScanFileChange {
    pub path: String,
    pub status: ScanFileStatus,
}

/// How one candidate compares with the repository working tree.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ScanIndexStatus {
    New,
    Changed,
    Unchanged,
    Conflict,
    Removed,
}

/// What the user decided for one candidate.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ScanDecision {
    Pending,
    Imported,
    Ignore,
}

/// One candidate in the machine-local scan index.
///
/// The index stores digests, sizes and paths only — never file content. Import
/// re-reads the winning source and verifies these digests before writing.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ScanIndexAsset {
    pub kind: AssetKind,
    pub id: String,
    pub status: ScanIndexStatus,
    pub decision: ScanDecision,
    /// The normalized winning source agent.
    pub winner: String,
    pub sources: Vec<GlobalSourceRef>,
    /// The repository asset's version, when it already exists.
    pub existing_version: Option<String>,
    /// The digest of the candidate's publishable file set.
    pub candidate_digest: String,
    /// The publishable file set (already filtered by the ignore evaluator).
    pub files: Vec<AssetFile>,
    /// Per-file added / modified / removed / unchanged against the repository.
    pub changes: Vec<ScanFileChange>,
    pub excluded: Vec<ExcludedFile>,
    pub conflicts: Vec<String>,
}

/// `<data dir>/agent-sync/scan/index.json`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ScanIndex {
    pub schema: u32,
    pub scanned_at: i64,
    pub assets: Vec<ScanIndexAsset>,
    pub skipped: Vec<String>,
    pub conflicts: Vec<String>,
}

/// The result of importing one candidate into the repository working tree.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ScanImportOutcome {
    pub kind: AssetKind,
    pub id: String,
    pub version: String,
    pub files: usize,
}

/// `<data dir>/agent-sync/global.local.json`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GlobalLocal {
    pub schema: u32,
    pub remote: Option<String>,
    pub repo_path: String,
    pub installed: InstalledSelection,
    pub install_targets: Vec<String>,
    pub install_map: Vec<InstallMapEntry>,
    /// Where each asset was discovered on this machine. Paths stay local and
    /// are never written into the store repository.
    pub source_map: Vec<GlobalSourceMapEntry>,
    /// Machine-local project registry. A project target is resolved to its
    /// root through this list; project-level scanning and branches are a later
    /// phase.
    pub projects: Vec<ProjectRecord>,
    pub trust: Vec<TrustEntry>,
    pub schedule: ScheduleSettings,
    pub last_sync: Option<SyncRecord>,
}

/// One agent-side source of a global asset.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GlobalSourceRef {
    pub agent: String,
    pub scope: String,
    /// The source root; the full path is `root + relativePath`.
    pub root: String,
    /// The actual source path below the root (`skills/<id>` or a file path).
    pub relative_path: String,
    pub priority: u32,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GlobalSourceMapEntry {
    pub asset_type: AssetKind,
    pub asset_id: String,
    pub sources: Vec<GlobalSourceRef>,
}

/// One entry of the machine-local project registry (`global.local.json`).
///
/// `id` is immutable once created; it is the value `installMap.targets[]`
/// and the install request refer to. `root` is the project's absolute path.
/// `branch` is the project's fork branch (the id itself) and `worktreePath`
/// is the project store directory, filled in when the store is created.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectRecord {
    pub id: String,
    pub name: String,
    pub root: String,
    pub branch: String,
    pub worktree_path: String,
    pub updated_at: i64,
}

/// The status card of one project store (`repo-<projectId>`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectStoreStatus {
    pub project_id: String,
    pub path: String,
    /// The worktree exists and is a valid schema 2 store.
    pub initialized: bool,
    pub branch: String,
    pub head: Option<String>,
    pub clean: bool,
    /// Commits that have not reached `origin/<branch>`; all local commits
    /// while the remote branch does not exist yet.
    pub commits_ahead: usize,
    pub remote: Option<String>,
}

/// One row of the project store's asset list.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectAssetSummary {
    pub kind: AssetKind,
    pub id: String,
    pub name: String,
    pub version: String,
    /// The main-store version this fork was taken from.
    pub base_global_version: Option<String>,
    pub state: AssetState,
    pub supported_agents: Vec<String>,
}

/// The result of one fork (install-time or explicit re-fork).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ForkOutcome {
    pub kind: AssetKind,
    pub id: String,
    /// `created`, `updated`, `noop` or `skipped`.
    pub action: String,
    pub version: Option<String>,
    pub pushed: bool,
    pub message: String,
}

/// The result of one project -> global merge (install-time or previewed by the
/// preflight).
///
/// A merge is a release, not a copy: the project copy moves one patch version
/// ahead, the main store receives that same version through a merge commit, and
/// both stores end on it. `sourceVersion` is the project version before the
/// merge; `targetVersion` is the version both stores carry afterwards.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MergeOutcome {
    pub kind: AssetKind,
    pub id: String,
    /// `created`, `updated`, `noop` or `skipped`.
    pub action: String,
    /// The project version the merge started from.
    pub source_version: Option<String>,
    /// The version the main store carries after the merge (and the project
    /// records as its new base).
    pub target_version: Option<String>,
    pub message: String,
}

/// A project's `.agent-sync.local.json`; P2 only reads this structure.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectLocal {
    pub schema: u32,
    pub project_id: String,
    pub project_root: String,
    pub remote: Option<String>,
    pub branch: String,
    pub worktree_path: String,
    pub included: InstalledSelection,
    pub source_map: Vec<SourceMapEntry>,
    pub schedule: ScheduleSettings,
    pub promoted_to_global: Vec<String>,
    pub last_sync: Option<SyncRecord>,
}

/// The assets the user chose to keep installed.
#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InstalledSelection {
    pub skills: Vec<String>,
    pub mcp: Vec<String>,
    pub agents: Vec<String>,
}

/// A remembered remote/commit/digest triplet for the install trust gate.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TrustEntry {
    pub remote: String,
    pub commit: String,
    pub digest: String,
}

/// The scope an install writes to: the global agent directories, or one
/// registered project.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InstallTargetRequest {
    /// `global` or `project`.
    pub scope: String,
    /// The registry id of the project; empty or absent for `global`.
    #[serde(default)]
    pub project_id: Option<String>,
}

/// Where the installed asset comes from: the main store or one project store.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InstallSourceRequest {
    /// `global` or `project`.
    pub scope: String,
    /// The registry id of the source project; empty or absent for `global`.
    #[serde(default)]
    pub project_id: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InstallRequest {
    pub selection: InstalledSelection,
    /// Absent means the global store (the main store).
    #[serde(default)]
    pub source: Option<InstallSourceRequest>,
    /// Absent means the global scope (the pre-project default).
    #[serde(default)]
    pub target: Option<InstallTargetRequest>,
    /// The single agent this install writes to.
    pub agent: String,
    pub trust: Option<TrustEntry>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum UninstallMode {
    Normal,
    Keep,
    Force,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UninstallRequest {
    pub selection: InstalledSelection,
    pub mode: UninstallMode,
    /// When present, only targets recorded for this source are removed and the
    /// ledger entry survives while it still has targets. Absent removes every
    /// target of the asset, global and project alike.
    #[serde(default)]
    pub source: Option<InstallSourceRequest>,
}

/// The result of retrying `committed_unpushed`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PushOutcome {
    pub pushed: bool,
    pub ahead: usize,
    pub message: String,
}

/// One asset that a pull changed.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AssetChange {
    pub kind: AssetKind,
    pub id: String,
    pub version: String,
    pub change: String,
}

/// One file written during materialization.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WrittenFile {
    pub path: String,
    pub digest: String,
    pub size: u64,
    pub tracked: String,
}

/// A large file recorded in metadata; the upload path lands in P3.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LargeFile {
    pub path: String,
    pub sha256: String,
    pub size: u64,
    pub url: Option<String>,
}

/// The derived state of a published asset.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum AssetState {
    Ready,
    Pending,
    Deleted,
    LocalChanges,
}

/// The list row of the global asset table.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AssetSummary {
    pub kind: AssetKind,
    pub id: String,
    pub name: String,
    pub version: String,
    pub state: AssetState,
    pub description: String,
}

/// One asset's detail view: metadata, tree and recent commits.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AssetDetail {
    pub meta: AssetMeta,
    pub files: Vec<AssetFile>,
    pub recent_commits: Vec<CommitSummary>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CommitSummary {
    pub hash: String,
    pub message: String,
    pub at: i64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Bump {
    Major,
    Minor,
    Patch,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PublishRequest {
    pub kind: AssetKind,
    pub id: String,
    pub subject: Option<String>,
    pub bump: Bump,
    pub allow_secrets: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PublishOutcome {
    pub meta_commit: String,
    pub asset_commit: Option<String>,
    pub version: String,
    pub pushed: bool,
    pub pending: bool,
}

/// One file recorded in an install-map target.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InstallFile {
    pub path: String,
    pub tracked: String,
    pub digest: String,
    pub size: u64,
    pub manifest_key: String,
}

/// One agent destination an asset was written to.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InstalledTarget {
    pub agent: String,
    pub scope: String,
    /// Empty for a global target; the registry id for a project target.
    pub project_id: String,
    pub path: String,
    pub form: String,
    pub entry: Option<String>,
    pub files: Vec<InstallFile>,
}

/// The asset-level ledger entry of what was actually written.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InstallMapEntry {
    pub asset_type: AssetKind,
    pub asset_id: String,
    /// The store the asset was installed from: `global` (the main store) or
    /// `project`. The same asset id from two sources is ledgered separately.
    pub source_scope: String,
    /// Empty for a global source; the source project registry id otherwise.
    pub source_project_id: String,
    pub version: String,
    pub content_digest: String,
    pub targets: Vec<InstalledTarget>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ScheduleSettings {
    pub enabled: bool,
    pub interval_minutes: u64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncRecord {
    pub head: Option<String>,
    pub at: i64,
    pub result: String,
    pub message: Option<String>,
}

/// One project-side source of a normalized asset.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SourceRef {
    pub agent: String,
    pub path: String,
    pub digest: String,
    pub priority: u32,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SourceMapEntry {
    pub asset_type: AssetKind,
    pub asset_id: String,
    pub sources: Vec<SourceRef>,
    pub content_digest: String,
    pub base_global_version: Option<String>,
}

/// One planned write of a materialization plan.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InstallWrite {
    pub agent: String,
    pub scope: String,
    /// Empty for a global target; the registry id for a project target.
    pub project_id: String,
    pub path: String,
    pub form: String,
    pub tracked: String,
    /// `create`, `update` or `noop`, computed against the current file.
    pub action: String,
    /// The bytes to write. The plan preview command is the only consumer that
    /// needs them, so they stay out of the ordinary JSON plan payload.
    #[serde(skip_serializing)]
    pub contents: Vec<u8>,
    pub asset_type: AssetKind,
    pub asset_id: String,
    pub manifest_key: String,
}

/// One MCP server object an install plan would merge into an agent's config.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct McpInstallWrite {
    pub server: String,
    pub agent: String,
    pub scope: String,
    /// Empty for a global target; the registry id for a project target.
    pub project_id: String,
    /// The shared config file the object lives in.
    pub path: String,
    /// `mcp-object` for every v2 MCP target.
    pub form: String,
    /// `create`, `update` or `noop`.
    pub action: String,
    /// Command/args or URL. Never includes env values.
    pub summary: String,
    /// True when the server carries `env` values or a bearer reference, so the
    /// UI can show the credential warning (TODO: MCP credential policy).
    #[serde(default)]
    pub credential_warning: bool,
    /// The merged JSON object to write. Never serialized to the UI: it may
    /// contain literal credentials.
    #[serde(skip_serializing)]
    pub candidate: String,
}

/// One (asset, agent) capability decision the install plan made.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TargetAvailability {
    pub asset_type: AssetKind,
    pub asset_id: String,
    pub agent: String,
    /// True when the asset's `meta.supportedAgents` includes this agent
    /// (an empty list means every agent). The install list draws every
    /// agent and groups that agent's assets: outside this set is a red
    /// disabled tag, inside it but rejected by another capability is grey,
    /// and available is green. One agent can show more than one of those tags.
    #[serde(default)]
    pub in_supported_agents: bool,
    pub available: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InstallPlan {
    pub writes: Vec<InstallWrite>,
    pub deletes: Vec<String>,
    pub warnings: Vec<String>,
    pub skipped: Vec<String>,
    /// MCP objects the same plan merges into agent config files.
    #[serde(default)]
    pub mcp_writes: Vec<McpInstallWrite>,
    /// Problems found before any write. The install apply re-derives its own
    /// blocked list; this field is for the preflight preview.
    #[serde(default)]
    pub blocked: Vec<BlockedFile>,
    /// Targets that would be installed incompletely. Q2 uses `skipped` instead
    /// of a partial single-file install, so this stays empty for now and is
    /// kept for future bundle support.
    #[serde(default)]
    pub partial: Vec<String>,
    /// Per (asset, agent) capability decisions, used by the UI instead of a
    /// separate guess.
    #[serde(default)]
    pub targets: Vec<TargetAvailability>,
    /// The cross-store merge a project -> global install would run. Empty for
    /// any other source/target pair.
    #[serde(default)]
    pub merge: Vec<MergeOutcome>,
}

/// The result of editing `meta.supportedAgents` without touching asset files.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SupportedAgentsOutcome {
    pub agents: Vec<String>,
    pub version: String,
    /// False when the asset has never been published; the working-tree
    /// metadata was updated but nothing was committed.
    pub committed: bool,
    pub meta_commit: Option<String>,
    pub pushed: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InstallOutcome {
    pub installed: Vec<InstallMapEntry>,
    pub warnings: Vec<String>,
    pub blocked: Vec<BlockedFile>,
    pub needs_confirm: bool,
    pub trust: Option<TrustEntry>,
    /// The project -> global merges this install ran, one per selected asset.
    #[serde(default)]
    pub merge: Vec<MergeOutcome>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UninstallOutcome {
    pub removed: Vec<String>,
    pub kept: Vec<String>,
    pub blocked: Vec<BlockedFile>,
    pub warnings: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BlockedFile {
    pub path: String,
    pub reason: String,
}

/// One branch a pull examined: the main store or a registered project store.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BranchPullOutcome {
    /// The branch name; the project id for a project store.
    pub branch: String,
    /// `main` or `project`.
    pub scope: String,
    /// `updated`, `up-to-date` or `skipped`.
    pub status: String,
    /// The branch tip after the pull, when it could be read.
    pub head: Option<String>,
    /// Why the branch was skipped, or a note about what happened.
    pub message: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncOutcome {
    pub pulled: bool,
    pub head: Option<String>,
    pub needs_confirm: bool,
    pub changed: Vec<AssetChange>,
    pub materialized: usize,
    pub warnings: Vec<String>,
    /// Every branch the pull examined: the main store first, then each
    /// registered project store.
    #[serde(default)]
    pub branches: Vec<BranchPullOutcome>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ScheduleTick {
    pub due: bool,
    pub skipped_reason: Option<String>,
}

/// The on-disk state of one install-map target.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InstalledTargetState {
    pub asset_type: AssetKind,
    pub asset_id: String,
    pub agent: String,
    pub scope: String,
    pub project_id: String,
    pub path: String,
    pub form: String,
    /// `ok`, `modified` or `missing`.
    pub status: String,
    #[serde(default)]
    pub detail: Option<String>,
}

/// The payload of `agent_sync_status`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentSyncStatus {
    pub repo: RepoStatus,
    pub global: GlobalLocal,
    pub assets: usize,
    pub last_check: Option<CheckReport>,
    /// The ledger re-checked against this machine's files. This is a read-only
    /// verification; it never changes or deletes anything.
    #[serde(default)]
    pub install_states: Vec<InstalledTargetState>,
}
