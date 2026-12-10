//! The AI config sync command layer.
//!
//! Every command is a thin forwarder: it acquires the one engine lock and calls
//! `agent_sync_core::assets` on the blocking pool.
//!
//! The state owns `<data dir>/agent-sync`, which is where the engine keeps its
//! repository clone (`repo/`), the per-machine manifest (`state/`), the last
//! check report (`reports/`), the scan index (`scan/index.json`) and
//! `global.local.json`. Nothing here writes outside that directory.

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::Mutex as StdMutex;
use std::time::{SystemTime, UNIX_EPOCH};

use agent_sync_core::assets::{
    self, AgentSyncError, AgentSyncErrorCode, AgentSyncStatus, AssetDetail, AssetKind,
    AssetSummary, CheckReport, ForkOutcome, GlobalLocal, GlobalSourceMapEntry, InitOutcome,
    InstallMapEntry, InstallOutcome, InstallPlan, InstallRequest, InstallSourceRequest,
    InstallTargetRequest, InstalledSelection, MergeOutcome, ProjectAssetSummary, ProjectRecord,
    ProjectStoreStatus, PublishOutcome, PublishRequest, PushOutcome, ScanDecision,
    ScanImportOutcome, ScanIndex, ScheduleSettings, SupportedAgentsOutcome, SyncOutcome,
    UninstallOutcome, UninstallRequest,
};
use agent_sync_core::model::{AgentId, Scope};
use agent_sync_core::store::git::GraphCommit;
use serde::Serialize;
use tauri::{Emitter, State};

/// The one shared state of the feature: the directory everything is persisted
/// under, the lock that serializes sync actions, and the schedule task handle.
pub struct AgentSyncState {
    pub dir: PathBuf,
    pub lock: Arc<tokio::sync::Mutex<()>>,
    schedule_task: StdMutex<Option<tauri::async_runtime::JoinHandle<()>>>,
}

impl AgentSyncState {
    pub fn new(dir: PathBuf) -> Self {
        Self {
            dir,
            lock: Arc::new(tokio::sync::Mutex::new(())),
            schedule_task: StdMutex::new(None),
        }
    }

    pub fn set_schedule_task(&self, task: tauri::async_runtime::JoinHandle<()>) {
        let mut slot = self
            .schedule_task
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        *slot = Some(task);
    }

    /// Stops the in-app schedule loop when the app exits.
    pub fn abort_schedule_task(&self) {
        let mut slot = self
            .schedule_task
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        if let Some(task) = slot.take() {
            task.abort();
        }
    }
}

/// Starts the one-minute schedule loop. It reads `global.local.json` on every
/// tick and asks the engine whether a sync is due; the engine stub answers
/// `NotImplemented` until B4 lands, which the loop treats as a quiet skip.
pub fn spawn_schedule_loop(
    dir: PathBuf,
    lock: Arc<tokio::sync::Mutex<()>>,
) -> tauri::async_runtime::JoinHandle<()> {
    tauri::async_runtime::spawn(async move {
        loop {
            tokio::time::sleep(std::time::Duration::from_secs(60)).await;

            let local_path = dir.join("global.local.json");
            let local = match assets::local::read_global(&local_path) {
                Ok(local) => local,
                Err(error) => {
                    log_engine_error("agent_sync_schedule_read_local_failed", &error);
                    continue;
                }
            };

            let tick = match assets::sync::schedule_tick(&local, unix_now()) {
                Ok(tick) => tick,
                Err(error) => {
                    log_engine_error("agent_sync_schedule_tick_failed", &error);
                    continue;
                }
            };
            if !tick.due {
                continue;
            }

            // The lock is held across the blocking call on purpose: the engine
            // runs one sync action at a time, and the blocking pool keeps the
            // network wait off the async runtime.
            let _guard = lock.lock().await;
            let store_root = dir.join("repo");
            let state_root = dir.join("state");
            let selection = local.installed.clone();
            let targets = local.install_targets.clone();
            let mut local = local;
            let result = tauri::async_runtime::spawn_blocking(move || {
                assets::sync::pull_and_follow(
                    &store_root,
                    &state_root,
                    &mut local,
                    &selection,
                    &targets,
                )
            })
            .await;

            match result {
                Ok(Ok(_)) => {}
                Ok(Err(error)) => {
                    log_engine_error("agent_sync_schedule_sync_failed", &error);
                }
                Err(error) => eprintln!("agent_sync_schedule_task_failed: {error}"),
            }
        }
    })
}

fn log_engine_error(scope: &str, error: &AgentSyncError) {
    if error.code != AgentSyncErrorCode::NotImplemented {
        eprintln!("{scope}: {} ({:?})", error.message, error.code);
    }
}

fn unix_now() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|elapsed| elapsed.as_secs() as i64)
        .unwrap_or(0)
}

/// The repository clone inside the feature directory.
fn store_root(dir: &Path) -> PathBuf {
    dir.join("repo")
}

/// The per-agent materialization manifests and the staging snapshots.
fn state_root(dir: &Path) -> PathBuf {
    dir.join("state")
}

/// The machine-local ledger shared by every operation.
fn local_path(dir: &Path) -> PathBuf {
    dir.join("global.local.json")
}

/// The last checker report, kept so the check tab survives a page reload.
fn last_check_path(dir: &Path) -> PathBuf {
    dir.join("reports").join("last-check.json")
}

/// The machine-local scan index; the decision tab reads it after a restart.
fn scan_index_path(dir: &Path) -> PathBuf {
    dir.join("scan").join("index.json")
}

/// A project scan's index, isolated from the global one:
/// `<data dir>/agent-sync/scan/<projectId>/index.json`.
fn project_scan_index_path(dir: &Path, project_id: &str) -> PathBuf {
    dir.join("scan").join(project_id).join("index.json")
}

/// The project store worktree: `repo-<projectId>` next to the main `repo`.
fn project_store_root(dir: &Path, project_id: &str) -> PathBuf {
    assets::project::store_path(dir, project_id)
}

/// The project store, rejecting a project that has none yet.
fn require_project_store(dir: &Path, project_id: &str) -> Result<PathBuf, AgentSyncError> {
    let store = project_store_root(dir, project_id);
    if !store.join(".git").exists() {
        return Err(AgentSyncError::new(
            AgentSyncErrorCode::RepoNotInitialized,
            format!(
                "the project store for {project_id:?} does not exist yet; save the project again in the projects tab to create it"
            ),
        ));
    }
    Ok(store)
}

fn load_global(dir: &Path) -> Result<GlobalLocal, AgentSyncError> {
    assets::local::read_global(&local_path(dir))
}

fn save_global(dir: &Path, local: &GlobalLocal) -> Result<(), AgentSyncError> {
    assets::local::write_global_atomic(&local_path(dir), local)
}

fn read_last_check(dir: &Path) -> Option<CheckReport> {
    let bytes = fs::read(last_check_path(dir)).ok()?;
    match serde_json::from_slice(&bytes) {
        Ok(report) => Some(report),
        Err(error) => {
            eprintln!("agent_sync_last_check_unreadable: {error}");
            None
        }
    }
}

fn write_last_check(dir: &Path, report: &CheckReport) -> Result<(), AgentSyncError> {
    let path = last_check_path(dir);
    let parent = path.parent().ok_or_else(|| {
        AgentSyncError::new(
            AgentSyncErrorCode::Internal,
            "the checker report path has no parent directory",
        )
    })?;
    fs::create_dir_all(parent).map_err(|error| {
        AgentSyncError::new(
            AgentSyncErrorCode::Internal,
            format!("cannot create the checker report directory: {error}"),
        )
    })?;
    let bytes = serde_json::to_vec_pretty(report).map_err(|error| {
        AgentSyncError::new(
            AgentSyncErrorCode::Internal,
            format!("cannot serialize the checker report: {error}"),
        )
    })?;
    let temp = parent.join(format!("last-check.json.{}.tmp", std::process::id()));
    fs::write(&temp, bytes).map_err(|error| {
        AgentSyncError::new(
            AgentSyncErrorCode::Internal,
            format!("cannot write the checker report: {error}"),
        )
    })?;
    fs::rename(&temp, &path).map_err(|error| {
        let _ = fs::remove_file(&temp);
        AgentSyncError::new(
            AgentSyncErrorCode::Internal,
            format!("cannot replace the checker report: {error}"),
        )
    })
}

fn join_error(error: impl std::fmt::Display) -> AgentSyncError {
    AgentSyncError::new(
        AgentSyncErrorCode::Internal,
        format!("the background sync task failed: {error}"),
    )
}

/// Run one engine call on the blocking pool while holding the single lock.
///
/// The lock serializes engine actions; the blocking pool keeps the git and
/// filesystem work off the async runtime.
async fn run_blocking<T, F>(state: &AgentSyncState, action: F) -> Result<T, AgentSyncError>
where
    T: Send + 'static,
    F: FnOnce(&Path) -> Result<T, AgentSyncError> + Send + 'static,
{
    let _guard = state.lock.lock().await;
    let dir = state.dir.clone();
    tauri::async_runtime::spawn_blocking(move || action(&dir))
        .await
        .map_err(join_error)?
}

fn status_impl(dir: &Path) -> Result<AgentSyncStatus, AgentSyncError> {
    let store = store_root(dir);
    let repo = assets::repo::status(&store)?;
    let mut global = load_global(dir)?;
    if repo.initialized && global.repo_path.is_empty() {
        global.repo_path = repo.path.clone();
    }
    if repo.initialized && global.remote.is_none() {
        global.remote = repo.remote.clone();
    }

    let assets = if repo.initialized {
        assets::meta::list_summaries(&store)?.len()
    } else {
        0
    };
    let install_states = assets::install::verify_installed(&global)?;
    Ok(AgentSyncStatus {
        repo,
        global,
        assets,
        last_check: read_last_check(dir),
        install_states,
    })
}

fn init_impl(dir: &Path, remote: Option<&str>) -> Result<InitOutcome, AgentSyncError> {
    let store = store_root(dir);
    let status = assets::repo::init(&store, remote)?;
    let mut global = load_global(dir)?;
    global.repo_path = status.path.clone();
    if status.remote.is_some() {
        global.remote = status.remote.clone();
    }

    // A normal clone brings every project branch along as `origin/<id>`, but
    // checks out only the default branch. Take the project branches over into
    // local worktrees so the projects tab lists them without an extra step. A
    // local repository has no remote and therefore nothing to adopt.
    let projects = if status.initialized && status.remote.is_some() {
        assets::project::adopt_project_branches(&store, dir)?
    } else {
        Vec::new()
    };
    for adoption in &projects {
        if adoption.action == "skipped" {
            continue;
        }
        let worktree = assets::project::store_path(dir, &adoption.id);
        let now = unix_now();
        let root = match global
            .projects
            .iter_mut()
            .find(|project| project.id == adoption.id)
        {
            Some(existing) => {
                // An already-bound project keeps its root and name; adoption
                // only refreshes where its store lives.
                existing.branch = adoption.id.clone();
                existing.worktree_path = worktree.display().to_string();
                existing.updated_at = now;
                existing.root.clone()
            }
            None => {
                global.projects.push(ProjectRecord {
                    id: adoption.id.clone(),
                    name: adoption.id.clone(),
                    // Empty root means "not bound": the user picks the real
                    // project folder later; the store already exists.
                    root: String::new(),
                    branch: adoption.id.clone(),
                    worktree_path: worktree.display().to_string(),
                    updated_at: now,
                });
                String::new()
            }
        };
        let project_local = dir
            .join("projects")
            .join(format!("{}.local.json", adoption.id));
        let mut project_state = assets::local::read_project(&project_local)?;
        project_state.project_id = adoption.id.clone();
        project_state.project_root = root;
        assets::local::write_project_record_atomic(&project_local, &project_state)?;
    }

    save_global(dir, &global)?;
    Ok(InitOutcome {
        repo: status,
        projects,
    })
}

fn assets_impl(dir: &Path) -> Result<Vec<AssetSummary>, AgentSyncError> {
    // An import writes working-tree metadata at `0.0.0`, so the list derives
    // the unpublished state from the metadata itself instead of counting drafts.
    assets::meta::list_summaries(&store_root(dir))
}

/// The global store's commit graph, newest first by commit date. Read-only.
fn history_impl(dir: &Path, limit: usize) -> Result<Vec<GraphCommit>, AgentSyncError> {
    let store = store_root(dir);
    if !store.join(".git").exists() {
        return Err(AgentSyncError::new(
            AgentSyncErrorCode::RepoNotInitialized,
            "the repository has not been initialized yet",
        ));
    }
    agent_sync_core::store::git::log_graph(&store, limit).map_err(|error| {
        AgentSyncError::new(
            AgentSyncErrorCode::Internal,
            format!("cannot read the repository history: {error}"),
        )
    })
}

/// Run the scan and record where each asset was found in the machine-local
/// source ledger. The scan itself only writes the index; `sourceMap` never
/// reaches the store repository.
fn scan_impl(dir: &Path) -> Result<ScanIndex, AgentSyncError> {
    let index = assets::scan::scan_global(&store_root(dir), &scan_index_path(dir))?;
    let mut global = load_global(dir)?;
    let discovered: Vec<GlobalSourceMapEntry> = index
        .assets
        .iter()
        .filter(|asset| !asset.sources.is_empty())
        .map(|asset| GlobalSourceMapEntry {
            asset_type: asset.kind,
            asset_id: asset.id.clone(),
            sources: asset.sources.clone(),
        })
        .collect();
    merge_source_map(&mut global.source_map, &discovered);
    save_global(dir, &global)?;
    Ok(index)
}

fn scan_index_impl(dir: &Path) -> Result<Option<ScanIndex>, AgentSyncError> {
    assets::scan_index::read_index(&scan_index_path(dir))
}

fn scan_import_impl(
    dir: &Path,
    kind: AssetKind,
    id: &str,
) -> Result<ScanImportOutcome, AgentSyncError> {
    assets::scan_import::import_candidate(&store_root(dir), &scan_index_path(dir), kind, id)
}

fn scan_ignore_impl(dir: &Path, kind: AssetKind, id: &str) -> Result<ScanIndex, AgentSyncError> {
    assets::scan_index::mark_decision(&scan_index_path(dir), kind, id, ScanDecision::Ignore)
}

fn merge_source_map(existing: &mut Vec<GlobalSourceMapEntry>, incoming: &[GlobalSourceMapEntry]) {
    for entry in incoming {
        match existing
            .iter_mut()
            .find(|old| old.asset_type == entry.asset_type && old.asset_id == entry.asset_id)
        {
            Some(slot) => *slot = entry.clone(),
            None => existing.push(entry.clone()),
        }
    }
}

fn detail_impl(dir: &Path, kind: AssetKind, id: &str) -> Result<AssetDetail, AgentSyncError> {
    assets::meta::detail(&store_root(dir), kind, id)
}

fn check_impl(dir: &Path, request: &PublishRequest) -> Result<CheckReport, AgentSyncError> {
    let report = assets::check::check_tree(&store_root(dir), request.kind, &request.id)?;
    write_last_check(dir, &report)?;
    Ok(report)
}

fn publish_impl(dir: &Path, request: &PublishRequest) -> Result<PublishOutcome, AgentSyncError> {
    assets::publish::publish(&store_root(dir), &state_root(dir), request)
}

fn pull_impl(dir: &Path) -> Result<SyncOutcome, AgentSyncError> {
    let store = store_root(dir);
    let status = assets::repo::open(&store)?;
    let mut local = load_global(dir)?;
    // A local-only repository has nothing to fetch; `Store::pull` treats a
    // missing remote as a configuration error, which is not what the page's
    // Pull button means before a remote is set.
    if status.remote.is_none() {
        return Ok(SyncOutcome {
            pulled: false,
            head: status.head,
            needs_confirm: false,
            changed: Vec::new(),
            materialized: 0,
            warnings: Vec::new(),
        });
    }
    let selection = local.installed.clone();
    let targets = local.install_targets.clone();
    assets::sync::pull_and_follow(&store, &state_root(dir), &mut local, &selection, &targets)
}

/// Resolve the install target from the machine-local project registry.
///
/// `None` (or a `global` scope) means the global agent directories. A project
/// target must name a registered id; the command layer, not the engine, owns
/// path resolution, so the engine only ever receives a concrete root.
fn resolve_install_target(
    local: &GlobalLocal,
    target: Option<&InstallTargetRequest>,
) -> Result<(Option<PathBuf>, Option<String>), AgentSyncError> {
    let Some(target) = target else {
        return Ok((None, None));
    };
    match target.scope.as_str() {
        "global" => Ok((None, None)),
        "project" => {
            let id = target
                .project_id
                .as_deref()
                .filter(|id| !id.trim().is_empty())
                .ok_or_else(|| {
                    AgentSyncError::new(
                        AgentSyncErrorCode::InvalidInput,
                        "a project install needs a projectId",
                    )
                })?;
            let project = local
                .projects
                .iter()
                .find(|project| project.id == id)
                .ok_or_else(|| {
                    AgentSyncError::new(
                        AgentSyncErrorCode::InvalidInput,
                        format!("unknown project {id:?}; add it in the project tab first"),
                    )
                })?;
            let root = bound_project_root(project)?;
            Ok((Some(root), Some(project.id.clone())))
        }
        other => Err(AgentSyncError::new(
            AgentSyncErrorCode::InvalidInput,
            format!("unknown install scope {other:?}"),
        )),
    }
}

/// Resolve a registered project by id. The id must be a valid project store
/// branch name.
fn project_record<'a>(
    local: &'a GlobalLocal,
    project_id: &str,
) -> Result<&'a ProjectRecord, AgentSyncError> {
    assets::project::validate_project_id(project_id)?;
    local
        .projects
        .iter()
        .find(|project| project.id == project_id)
        .ok_or_else(|| {
            AgentSyncError::new(
                AgentSyncErrorCode::InvalidInput,
                format!("unknown project {project_id:?}; add it in the project tab first"),
            )
        })
}

/// The root of a bound project. An unbound project (empty root) has a store
/// but no project folder, so anything that reads project-level directories is
/// refused with a clear message.
fn bound_project_root(project: &ProjectRecord) -> Result<PathBuf, AgentSyncError> {
    let trimmed = project.root.trim();
    if trimmed.is_empty() {
        return Err(AgentSyncError::new(
            AgentSyncErrorCode::InvalidInput,
            format!(
                "the project {:?} is not bound yet; bind a project folder in the projects tab first",
                project.id
            ),
        ));
    }
    let root = PathBuf::from(trimmed);
    if !root.is_dir() {
        return Err(AgentSyncError::new(
            AgentSyncErrorCode::InvalidInput,
            format!("the project root {} does not exist", root.display()),
        ));
    }
    Ok(root)
}

/// Resolve a registered, bound project by id.
fn resolve_project<'a>(
    local: &'a GlobalLocal,
    project_id: &str,
) -> Result<(&'a ProjectRecord, PathBuf), AgentSyncError> {
    let project = project_record(local, project_id)?;
    let root = bound_project_root(project)?;
    Ok((project, root))
}

/// The store an install reads from: the main store for `global`, or the
/// project store for `project`. A project without a store is an explicit
/// error — saving the project again creates it.
struct ResolvedSource {
    store: PathBuf,
    scope: String,
    project_id: String,
}

fn resolve_install_source(
    dir: &Path,
    local: &GlobalLocal,
    source: Option<&InstallSourceRequest>,
) -> Result<ResolvedSource, AgentSyncError> {
    let Some(source) = source else {
        return Ok(ResolvedSource {
            store: store_root(dir),
            scope: "global".to_string(),
            project_id: String::new(),
        });
    };
    match source.scope.as_str() {
        "global" => Ok(ResolvedSource {
            store: store_root(dir),
            scope: "global".to_string(),
            project_id: String::new(),
        }),
        "project" => {
            let id = source
                .project_id
                .as_deref()
                .filter(|id| !id.trim().is_empty())
                .ok_or_else(|| {
                    AgentSyncError::new(
                        AgentSyncErrorCode::InvalidInput,
                        "a project source needs a projectId",
                    )
                })?;
            // A source is read from its store; an unbound project still has
            // one, so browsing/forking does not require a bound root.
            project_record(local, id)?;
            Ok(ResolvedSource {
                store: require_project_store(dir, id)?,
                scope: "project".to_string(),
                project_id: id.to_string(),
            })
        }
        other => Err(AgentSyncError::new(
            AgentSyncErrorCode::InvalidInput,
            format!("unknown install source scope {other:?}"),
        )),
    }
}

/// Validate the single agent of an install request.
fn normalize_install_agent(agent: &str) -> Result<String, AgentSyncError> {
    AgentId::ALL
        .iter()
        .find(|candidate| candidate.as_str() == agent)
        .map(|candidate| candidate.as_str().to_string())
        .ok_or_else(|| {
            AgentSyncError::new(
                AgentSyncErrorCode::InvalidInput,
                format!("unknown install agent {agent:?}"),
            )
        })
}

/// Any skipped fork/merge is a hard failure: the asset would otherwise be
/// missing from the target store and the install silently materialize nothing.
fn require_cross_store(outcomes: Vec<ForkOutcome>) -> Result<(), AgentSyncError> {
    for outcome in outcomes {
        if outcome.action == "skipped" {
            return Err(AgentSyncError::new(
                AgentSyncErrorCode::InvalidInput,
                outcome.message,
            ));
        }
    }
    Ok(())
}

/// The merge counterpart of [`require_cross_store`].
fn require_cross_store_merge(outcomes: &[MergeOutcome]) -> Result<(), AgentSyncError> {
    for outcome in outcomes {
        if outcome.action == "skipped" {
            return Err(AgentSyncError::new(
                AgentSyncErrorCode::InvalidInput,
                outcome.message.clone(),
            ));
        }
    }
    Ok(())
}

fn plan_impl(dir: &Path, request: &InstallRequest) -> Result<InstallPlan, AgentSyncError> {
    let local = load_global(dir)?;
    let source = resolve_install_source(dir, &local, request.source.as_ref())?;
    let (project_root, project_id) = resolve_install_target(&local, request.target.as_ref())?;
    let agent = normalize_install_agent(&request.agent)?;
    // The preflight reads the asset from its source store, not the target
    // store: a global asset that has not been forked into the project yet
    // would otherwise look missing.
    let mut plan = assets::install::plan_install_with_ledger(
        &source.store,
        &state_root(dir),
        &request.selection,
        std::slice::from_ref(&agent),
        project_root.as_deref(),
        &local.install_map,
        project_id.as_deref(),
    )?;
    // A project -> global install first merges the project copies into the main
    // store; the preflight reports the same action and versions the install
    // will produce.
    let main = store_root(dir);
    if project_id.is_none() && source.store != main {
        plan.merge = assets::project::preview_merges(&source.store, &main, &request.selection)?;
    }
    Ok(plan)
}

fn install_impl(dir: &Path, request: &InstallRequest) -> Result<InstallOutcome, AgentSyncError> {
    let mut local = load_global(dir)?;
    let source = resolve_install_source(dir, &local, request.source.as_ref())?;
    let (project_root, project_id) = resolve_install_target(&local, request.target.as_ref())?;
    let agent = normalize_install_agent(&request.agent)?;

    // The target store: the main store for a global target, or the project
    // store (created on first use) for a project target.
    let main = store_root(dir);
    let target_store = match project_id.as_deref() {
        Some(id) => {
            let store = project_store_root(dir, id);
            assets::project::ensure_project_store(&main, &store, id)?;
            if let Some(record) = local.projects.iter_mut().find(|project| project.id == id) {
                record.branch = id.to_string();
                record.worktree_path = store.display().to_string();
            }
            store
        }
        None => main.clone(),
    };

    // Copy across stores first: project -> global merges into the main store,
    // anything -> project forks into the target project store. A same-store
    // install writes no commit.
    let mut merges = Vec::new();
    if source.store != target_store {
        if project_id.is_none() {
            merges = assets::project::merge_assets(
                &source.store,
                &main,
                &request.selection,
                &source.project_id,
            )?;
            require_cross_store_merge(&merges)?;
        } else {
            let label = if source.scope == "global" {
                "main".to_string()
            } else {
                source.project_id.clone()
            };
            let outcomes = assets::project::fork_assets(
                &source.store,
                &target_store,
                &request.selection,
                &label,
            )?;
            require_cross_store(outcomes)?;
        }
    }
    if project_id.is_some() {
        save_global(dir, &local)?;
    }

    let scoped_state = match project_id.as_deref() {
        Some(id) => assets::project::project_state_path(&state_root(dir), id),
        None => state_root(dir),
    };

    // Materialize from the target store, with the request's source recorded in
    // the ledger.
    let plan = assets::install::plan_install_with_ledger(
        &target_store,
        &state_root(dir),
        &request.selection,
        std::slice::from_ref(&agent),
        project_root.as_deref(),
        &local.install_map,
        project_id.as_deref(),
    )?;
    let mut outcome = assets::install::apply_install_in(
        &target_store,
        &state_root(dir),
        &scoped_state,
        &plan,
        &mut local,
        &source.scope,
        &source.project_id,
        request.trust.as_ref(),
    )?;
    // The merge commits happened before the trust gate; report them so the
    // install page can show the action and the version both stores now carry.
    outcome.merge = merges;

    // `apply_install` maintains `install_map` but not `installed`; the ledger
    // is a union so an asset installed earlier and not selected this time is
    // not dropped from later pulls. A pending confirmation wrote nothing.
    if !outcome.needs_confirm && !outcome.installed.is_empty() {
        merge_installed(&mut local.installed, &outcome.installed);
        // The agent joins the pull-follow set; the install tab no longer
        // edits that set directly.
        if !local.install_targets.contains(&agent) {
            local.install_targets.push(agent);
        }
        save_global(dir, &local)?;
    }
    Ok(outcome)
}

fn merge_installed(installed: &mut InstalledSelection, entries: &[InstallMapEntry]) {
    for entry in entries {
        let target = match entry.asset_type {
            AssetKind::Skill => &mut installed.skills,
            AssetKind::Mcp => &mut installed.mcp,
            AssetKind::Agent => &mut installed.agents,
        };
        if !target.contains(&entry.asset_id) {
            target.push(entry.asset_id.clone());
        }
    }
}

fn uninstall_impl(
    dir: &Path,
    request: &UninstallRequest,
) -> Result<UninstallOutcome, AgentSyncError> {
    let mut local = load_global(dir)?;
    assets::uninstall::uninstall(&store_root(dir), &state_root(dir), request, &mut local)
}

fn normalize_targets(targets: &[String]) -> Result<Vec<String>, AgentSyncError> {
    let mut normalized = Vec::new();
    for target in targets {
        let Some(agent) = AgentId::ALL.iter().find(|agent| agent.as_str() == target) else {
            return Err(AgentSyncError::new(
                AgentSyncErrorCode::InvalidInput,
                format!("unknown install target {target:?}"),
            ));
        };
        let name = agent.as_str().to_string();
        if !normalized.contains(&name) {
            normalized.push(name);
        }
    }
    Ok(normalized)
}

fn schedule_impl(
    dir: &Path,
    settings: &ScheduleSettings,
) -> Result<ScheduleSettings, AgentSyncError> {
    if settings.enabled && settings.interval_minutes == 0 {
        return Err(AgentSyncError::new(
            AgentSyncErrorCode::InvalidInput,
            "a schedule that is enabled needs a positive interval",
        ));
    }
    let mut global = load_global(dir)?;
    global.schedule = settings.clone();
    save_global(dir, &global)?;
    Ok(global.schedule)
}

/// Upsert one project in the machine-local registry.
///
/// The registry is display/target-resolution data only; this round does not
/// scan the project, create a branch or write a worktree. The project's own
/// `.agent-sync.local.json` is updated when it can be, so the project knows its
/// immutable id; a write failure does not lose the registry entry.
/// Turn a user-typed project id or a folder name into the immutable registry
/// slug. Uppercase, spaces, dots and path separators become `-` instead of
/// making the whole save fail; an empty id is derived from the root's folder
/// name (`D:\Demo` -> `demo`).
fn project_id_slug(raw: &str) -> String {
    let mut out = String::new();
    for ch in raw.chars() {
        let ch = ch.to_ascii_lowercase();
        if ch.is_ascii_alphanumeric() {
            out.push(ch);
        } else if !out.is_empty() && !out.ends_with('-') {
            out.push('-');
        }
    }
    while out.ends_with('-') {
        out.pop();
    }
    if out.len() > 64 {
        out.truncate(64);
        while out.ends_with('-') {
            out.pop();
        }
    }
    out
}

fn project_save_impl(dir: &Path, project: &ProjectRecord) -> Result<ProjectRecord, AgentSyncError> {
    let root = project.root.trim();
    if root.is_empty() {
        return Err(AgentSyncError::new(
            AgentSyncErrorCode::InvalidInput,
            "a project needs a root directory",
        ));
    }

    let typed_id = project.id.trim();
    let source = if typed_id.is_empty() {
        Path::new(root)
            .file_name()
            .and_then(|name| name.to_str())
            .unwrap_or_default()
    } else {
        typed_id
    };
    let id = project_id_slug(source);
    if id.is_empty() {
        return Err(AgentSyncError::new(
            AgentSyncErrorCode::InvalidInput,
            "cannot derive a project id; enter one explicitly",
        ));
    }

    // The project store is created before the registry entry is saved: a
    // project whose store cannot be created must not appear in the registry.
    // An uninitialized main store is a deliberate `RepoNotInitialized`, never
    // an implicit `git init`.
    let store = assets::project::store_path(dir, &id);
    assets::project::ensure_project_store(&store_root(dir), &store, &id)?;

    let record = ProjectRecord {
        branch: id.clone(),
        worktree_path: store.display().to_string(),
        id: id.clone(),
        name: if project.name.trim().is_empty() {
            id
        } else {
            project.name.trim().to_string()
        },
        root: root.to_string(),
        updated_at: unix_now(),
    };
    let mut local = load_global(dir)?;
    match local
        .projects
        .iter_mut()
        .find(|existing| existing.id == record.id)
    {
        Some(existing) => *existing = record.clone(),
        None => local.projects.push(record.clone()),
    }
    save_global(dir, &local)?;

    // The project record lives with the rest of the machine-local state, not
    // in the project root. Writing into the project used to add an
    // `.agent-sync.local.json` the user did not ask for.
    let projects_dir = dir.join("projects");
    let project_local = projects_dir.join(format!("{}.local.json", record.id));
    let mut project_state = assets::local::read_project(&project_local)?;
    project_state.project_id = record.id.clone();
    project_state.project_root = record.root.clone();
    assets::local::write_project_record_atomic(&project_local, &project_state)?;

    Ok(record)
}

fn project_remove_impl(dir: &Path, id: &str) -> Result<(), AgentSyncError> {
    let mut local = load_global(dir)?;
    local.projects.retain(|project| project.id != id);
    save_global(dir, &local)?;

    let project_local = dir.join("projects").join(format!("{id}.local.json"));
    match fs::remove_file(&project_local) {
        Ok(()) => {}
        Err(source) if source.kind() == std::io::ErrorKind::NotFound => {}
        Err(source) => eprintln!(
            "agent_sync_project_record_remove_failed: {}: {source}",
            project_local.display()
        ),
    }
    // TODO: the project worktree and its branch are intentionally left in
    // place; removing them is a later, explicit operation.
    Ok(())
}

/// Bind a project folder to a registered project.
///
/// Binding only records the root. The project store already exists — it was
/// adopted from a remote branch at initialization, or created when the project
/// was saved — so nothing is created, rebuilt or moved here.
fn project_bind_impl(dir: &Path, id: &str, root: &str) -> Result<ProjectRecord, AgentSyncError> {
    assets::project::validate_project_id(id)?;
    let root = root.trim();
    if root.is_empty() {
        return Err(AgentSyncError::new(
            AgentSyncErrorCode::InvalidInput,
            "a project needs a root directory",
        ));
    }
    let path = Path::new(root);
    if !path.is_dir() {
        return Err(AgentSyncError::new(
            AgentSyncErrorCode::InvalidInput,
            format!("the project root {root} does not exist"),
        ));
    }

    let mut local = load_global(dir)?;
    let record = local
        .projects
        .iter_mut()
        .find(|project| project.id == id)
        .ok_or_else(|| {
            AgentSyncError::new(
                AgentSyncErrorCode::InvalidInput,
                format!("unknown project {id:?}; add it in the project tab first"),
            )
        })?;
    record.root = root.to_string();
    record.updated_at = unix_now();
    let record = record.clone();
    save_global(dir, &local)?;

    let project_local = dir.join("projects").join(format!("{id}.local.json"));
    let mut project_state = assets::local::read_project(&project_local)?;
    project_state.project_id = record.id.clone();
    project_state.project_root = record.root.clone();
    assets::local::write_project_record_atomic(&project_local, &project_state)?;

    Ok(record)
}

/// The project store status card of the project assets section.
fn project_store_status_impl(
    dir: &Path,
    project_id: &str,
) -> Result<ProjectStoreStatus, AgentSyncError> {
    let local = load_global(dir)?;
    project_record(&local, project_id)?;
    assets::project::project_status(&project_store_root(dir, project_id), project_id)
}

/// The project store's asset list.
fn project_assets_impl(
    dir: &Path,
    project_id: &str,
) -> Result<Vec<ProjectAssetSummary>, AgentSyncError> {
    let local = load_global(dir)?;
    project_record(&local, project_id)?;
    let store = require_project_store(dir, project_id)?;
    assets::project::project_assets(&store)
}

/// Re-fork one asset from the main store into the project store.
fn project_fork_impl(
    dir: &Path,
    project_id: &str,
    kind: AssetKind,
    id: &str,
) -> Result<ForkOutcome, AgentSyncError> {
    let local = load_global(dir)?;
    project_record(&local, project_id)?;
    let store = project_store_root(dir, project_id);
    if !store.join(".git").exists() {
        return Err(AgentSyncError::new(
            AgentSyncErrorCode::RepoNotInitialized,
            format!(
                "the project store for {project_id:?} does not exist yet; install into the project first"
            ),
        ));
    }
    assets::project::fork_asset(&store_root(dir), &store, kind, id, "main")
}

/// Publish one asset from the project store to the project branch. Staging
/// snapshots live under `state/projects/<projectId>/` so a project publish
/// can never collide with a global publish of the same asset and version.
fn project_publish_impl(
    dir: &Path,
    project_id: &str,
    request: &PublishRequest,
) -> Result<PublishOutcome, AgentSyncError> {
    let local = load_global(dir)?;
    project_record(&local, project_id)?;
    let store = project_store_root(dir, project_id);
    if !store.join(".git").exists() {
        return Err(AgentSyncError::new(
            AgentSyncErrorCode::RepoNotInitialized,
            format!(
                "the project store for {project_id:?} does not exist yet; install into the project first"
            ),
        ));
    }
    let project_state = assets::project::project_state_path(&state_root(dir), project_id);
    assets::publish::publish(&store, &project_state, request)
}

/// Scan one project's project-level agent directories into the project's own
/// index, diffed against the project store.
fn project_scan_impl(dir: &Path, project_id: &str) -> Result<ScanIndex, AgentSyncError> {
    let local = load_global(dir)?;
    let (_, root) = resolve_project(&local, project_id)?;
    let store = project_store_root(dir, project_id);
    if !store.join(".git").exists() {
        return Err(AgentSyncError::new(
            AgentSyncErrorCode::RepoNotInitialized,
            format!(
                "the project store for {project_id:?} does not exist yet; install into the project first"
            ),
        ));
    }
    assets::scan::scan_project(&store, &root, &project_scan_index_path(dir, project_id))
}

/// Read the project scan index the last project scan wrote.
fn project_scan_index_impl(
    dir: &Path,
    project_id: &str,
) -> Result<Option<ScanIndex>, AgentSyncError> {
    let local = load_global(dir)?;
    project_record(&local, project_id)?;
    assets::scan_index::read_index(&project_scan_index_path(dir, project_id))
}

/// Mark one project candidate's decision (pending / imported / ignore).
fn project_scan_decision_impl(
    dir: &Path,
    project_id: &str,
    kind: AssetKind,
    id: &str,
    decision: ScanDecision,
) -> Result<ScanIndex, AgentSyncError> {
    let local = load_global(dir)?;
    project_record(&local, project_id)?;
    assets::scan_index::mark_decision(
        &project_scan_index_path(dir, project_id),
        kind,
        id,
        decision,
    )
}

/// Import one project candidate into the project store working tree.
fn project_scan_import_impl(
    dir: &Path,
    project_id: &str,
    kind: AssetKind,
    id: &str,
) -> Result<ScanImportOutcome, AgentSyncError> {
    let local = load_global(dir)?;
    let (_, root) = resolve_project(&local, project_id)?;
    let store = project_store_root(dir, project_id);
    if !store.join(".git").exists() {
        return Err(AgentSyncError::new(
            AgentSyncErrorCode::RepoNotInitialized,
            format!(
                "the project store for {project_id:?} does not exist yet; install into the project first"
            ),
        ));
    }
    assets::scan_import::import_project_candidate(
        &store,
        &root,
        &project_scan_index_path(dir, project_id),
        kind,
        id,
    )
}

/// One asset's detail view from the project store.
fn project_asset_detail_impl(
    dir: &Path,
    project_id: &str,
    kind: AssetKind,
    id: &str,
) -> Result<AssetDetail, AgentSyncError> {
    let local = load_global(dir)?;
    project_record(&local, project_id)?;
    let store = require_project_store(dir, project_id)?;
    assets::meta::detail(&store, kind, id)
}

/// Run the pre-commit checker against the project store without recording a
/// report.
fn project_check_impl(
    dir: &Path,
    project_id: &str,
    request: &PublishRequest,
) -> Result<CheckReport, AgentSyncError> {
    let local = load_global(dir)?;
    project_record(&local, project_id)?;
    let store = require_project_store(dir, project_id)?;
    assets::check::check_tree(&store, request.kind, &request.id)
}

/// Abort an unpushed project metadata commit.
fn project_abort_impl(
    dir: &Path,
    project_id: &str,
    kind: AssetKind,
    id: &str,
) -> Result<(), AgentSyncError> {
    let local = load_global(dir)?;
    project_record(&local, project_id)?;
    let store = require_project_store(dir, project_id)?;
    let project_state = assets::project::project_state_path(&state_root(dir), project_id);
    assets::publish::abort(&store, &project_state, kind, id)
}

fn project_supported_agents_impl(
    dir: &Path,
    project_id: &str,
    kind: AssetKind,
    id: &str,
    agents: &[String],
) -> Result<SupportedAgentsOutcome, AgentSyncError> {
    let local = load_global(dir)?;
    project_record(&local, project_id)?;
    let store = require_project_store(dir, project_id)?;
    assets::publish::set_supported_agents(&store, kind, id, agents)
}

/// Push the project branch only; no fetch-and-merge and no rebase.
fn project_push_impl(dir: &Path, project_id: &str) -> Result<PushOutcome, AgentSyncError> {
    let local = load_global(dir)?;
    project_record(&local, project_id)?;
    let store = require_project_store(dir, project_id)?;
    assets::publish::push_only(&store)
}

/// Read one file of a global scan candidate as UTF-8 text.
fn scan_candidate_content_impl(
    _dir: &Path,
    kind: AssetKind,
    id: &str,
    relative_path: &str,
) -> Result<String, AgentSyncError> {
    let home = agent_sync_core::platform::home_dir().ok_or_else(|| {
        AgentSyncError::new(
            AgentSyncErrorCode::InvalidInput,
            "no home directory on this machine — the global sources cannot be read",
        )
    })?;
    assets::scan::candidate_file_content(Scope::Global, &home, kind, id, relative_path)
}

/// Read one file of a project scan candidate as UTF-8 text.
fn project_scan_candidate_content_impl(
    dir: &Path,
    project_id: &str,
    kind: AssetKind,
    id: &str,
    relative_path: &str,
) -> Result<String, AgentSyncError> {
    let local = load_global(dir)?;
    let (_, root) = resolve_project(&local, project_id)?;
    assets::scan::candidate_file_content(Scope::Project, &root, kind, id, relative_path)
}

/// The unified diff of one global candidate file against the main store.
fn scan_candidate_diff_impl(
    dir: &Path,
    kind: AssetKind,
    id: &str,
    relative_path: &str,
) -> Result<String, AgentSyncError> {
    let home = agent_sync_core::platform::home_dir().ok_or_else(|| {
        AgentSyncError::new(
            AgentSyncErrorCode::InvalidInput,
            "no home directory on this machine — the global sources cannot be read",
        )
    })?;
    assets::scan::candidate_file_diff(
        &store_root(dir),
        Scope::Global,
        &home,
        kind,
        id,
        relative_path,
    )
}

/// The unified diff of one project candidate file against the project store.
fn project_scan_candidate_diff_impl(
    dir: &Path,
    project_id: &str,
    kind: AssetKind,
    id: &str,
    relative_path: &str,
) -> Result<String, AgentSyncError> {
    let local = load_global(dir)?;
    let (_, root) = resolve_project(&local, project_id)?;
    let store = project_store_root(dir, project_id);
    if !store.join(".git").exists() {
        return Err(AgentSyncError::new(
            AgentSyncErrorCode::RepoNotInitialized,
            format!(
                "the project store for {project_id:?} does not exist yet; install into the project first"
            ),
        ));
    }
    assets::scan::candidate_file_diff(
        &store,
        Scope::Project,
        &root,
        kind,
        id,
        relative_path,
    )
}

fn supported_agents_impl(
    dir: &Path,
    kind: AssetKind,
    id: &str,
    agents: &[String],
) -> Result<SupportedAgentsOutcome, AgentSyncError> {
    assets::publish::set_supported_agents(&store_root(dir), kind, id, agents)
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct PublishEvent<'a> {
    kind: AssetKind,
    id: &'a str,
    step: &'a str,
    version: Option<&'a str>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct SyncEvent<'a> {
    step: &'a str,
    pulled: bool,
    materialized: usize,
}

fn emit_publish(app: &tauri::AppHandle, request: &PublishRequest, version: &str) {
    let event = PublishEvent {
        kind: request.kind,
        id: &request.id,
        step: "published",
        version: Some(version),
    };
    if let Err(error) = app.emit("agent-sync:publish", event) {
        eprintln!("agent_sync_publish_event_failed: {error}");
    }
}

fn emit_sync(app: &tauri::AppHandle, outcome: &SyncOutcome) {
    let step = if outcome.needs_confirm {
        "needs-confirm"
    } else if outcome.pulled {
        "pulled"
    } else {
        "up-to-date"
    };
    let event = SyncEvent {
        step,
        pulled: outcome.pulled,
        materialized: outcome.materialized,
    };
    if let Err(error) = app.emit("agent-sync:sync", event) {
        eprintln!("agent_sync_sync_event_failed: {error}");
    }
}

#[tauri::command]
pub async fn agent_sync_status(
    state: State<'_, AgentSyncState>,
) -> Result<AgentSyncStatus, AgentSyncError> {
    run_blocking(&state, status_impl).await
}

/// Reads the store repository's commit graph for the History tab.
#[tauri::command]
pub async fn agent_sync_history(
    limit: Option<u32>,
    state: State<'_, AgentSyncState>,
) -> Result<Vec<GraphCommit>, AgentSyncError> {
    let limit = limit.unwrap_or(200).clamp(1, 1000) as usize;
    run_blocking(&state, move |dir| history_impl(dir, limit)).await
}

#[tauri::command]
pub async fn agent_sync_init(
    remote: Option<String>,
    state: State<'_, AgentSyncState>,
) -> Result<InitOutcome, AgentSyncError> {
    run_blocking(&state, move |dir| init_impl(dir, remote.as_deref())).await
}

#[tauri::command]
pub async fn agent_sync_scan(
    state: State<'_, AgentSyncState>,
) -> Result<ScanIndex, AgentSyncError> {
    run_blocking(&state, scan_impl).await
}

/// Read the index the last scan wrote; `null` means this machine has not
/// scanned yet.
#[tauri::command]
pub async fn agent_sync_scan_index(
    state: State<'_, AgentSyncState>,
) -> Result<Option<ScanIndex>, AgentSyncError> {
    run_blocking(&state, scan_index_impl).await
}

/// Write one scanned candidate into the repository working tree.
#[tauri::command]
pub async fn agent_sync_scan_import(
    kind: AssetKind,
    id: String,
    state: State<'_, AgentSyncState>,
) -> Result<ScanImportOutcome, AgentSyncError> {
    run_blocking(&state, move |dir| scan_import_impl(dir, kind, &id)).await
}

/// Mark one indexed candidate as ignored. Writes only the index.
#[tauri::command]
pub async fn agent_sync_scan_ignore(
    kind: AssetKind,
    id: String,
    state: State<'_, AgentSyncState>,
) -> Result<ScanIndex, AgentSyncError> {
    run_blocking(&state, move |dir| scan_ignore_impl(dir, kind, &id)).await
}

#[tauri::command]
pub async fn agent_sync_assets(
    state: State<'_, AgentSyncState>,
) -> Result<Vec<AssetSummary>, AgentSyncError> {
    run_blocking(&state, assets_impl).await
}

#[tauri::command]
pub async fn agent_sync_asset_detail(
    kind: AssetKind,
    id: String,
    state: State<'_, AgentSyncState>,
) -> Result<AssetDetail, AgentSyncError> {
    run_blocking(&state, move |dir| detail_impl(dir, kind, &id)).await
}

#[tauri::command]
pub async fn agent_sync_check(
    request: PublishRequest,
    state: State<'_, AgentSyncState>,
) -> Result<CheckReport, AgentSyncError> {
    run_blocking(&state, move |dir| check_impl(dir, &request)).await
}

#[tauri::command]
pub async fn agent_sync_publish(
    app: tauri::AppHandle,
    request: PublishRequest,
    state: State<'_, AgentSyncState>,
) -> Result<PublishOutcome, AgentSyncError> {
    let work = request.clone();
    let outcome = run_blocking(&state, move |dir| publish_impl(dir, &work)).await?;
    emit_publish(&app, &request, &outcome.version);
    Ok(outcome)
}

#[tauri::command]
pub async fn agent_sync_abort(
    kind: AssetKind,
    id: String,
    state: State<'_, AgentSyncState>,
) -> Result<(), AgentSyncError> {
    run_blocking(&state, move |dir| {
        assets::publish::abort(&store_root(dir), &state_root(dir), kind, &id)
    })
    .await
}

#[tauri::command]
pub async fn agent_sync_push(
    state: State<'_, AgentSyncState>,
) -> Result<PushOutcome, AgentSyncError> {
    run_blocking(&state, |dir| assets::publish::push_only(&store_root(dir))).await
}

#[tauri::command]
pub async fn agent_sync_pull(
    app: tauri::AppHandle,
    state: State<'_, AgentSyncState>,
) -> Result<SyncOutcome, AgentSyncError> {
    let outcome = run_blocking(&state, pull_impl).await?;
    emit_sync(&app, &outcome);
    Ok(outcome)
}

#[tauri::command]
pub async fn agent_sync_targets_set(
    targets: Vec<String>,
    state: State<'_, AgentSyncState>,
) -> Result<Vec<String>, AgentSyncError> {
    let normalized = normalize_targets(&targets)?;
    run_blocking(&state, move |dir| {
        let mut global = load_global(dir)?;
        global.install_targets = normalized.clone();
        save_global(dir, &global)?;
        Ok(normalized)
    })
    .await
}

#[tauri::command]
pub async fn agent_sync_install(
    request: InstallRequest,
    state: State<'_, AgentSyncState>,
) -> Result<InstallOutcome, AgentSyncError> {
    run_blocking(&state, move |dir| install_impl(dir, &request)).await
}

/// Side-effect-free install preflight for the page: writes, skipped targets,
/// MCP objects and per-agent availability.
#[tauri::command]
pub async fn agent_sync_install_plan(
    request: InstallRequest,
    state: State<'_, AgentSyncState>,
) -> Result<InstallPlan, AgentSyncError> {
    run_blocking(&state, move |dir| plan_impl(dir, &request)).await
}

#[tauri::command]
pub async fn agent_sync_project_save(
    project: ProjectRecord,
    state: State<'_, AgentSyncState>,
) -> Result<ProjectRecord, AgentSyncError> {
    run_blocking(&state, move |dir| project_save_impl(dir, &project)).await
}

#[tauri::command]
pub async fn agent_sync_project_remove(
    id: String,
    state: State<'_, AgentSyncState>,
) -> Result<(), AgentSyncError> {
    run_blocking(&state, move |dir| project_remove_impl(dir, &id)).await
}

/// Binds a registered project to a folder without touching its store.
#[tauri::command]
pub async fn agent_sync_project_bind(
    id: String,
    root: String,
    state: State<'_, AgentSyncState>,
) -> Result<ProjectRecord, AgentSyncError> {
    run_blocking(&state, move |dir| project_bind_impl(dir, &id, &root)).await
}

/// The project store's status card: worktree path, branch, HEAD, cleanliness
/// and the unpushed commit count.
#[tauri::command]
pub async fn agent_sync_project_store_status(
    project_id: String,
    state: State<'_, AgentSyncState>,
) -> Result<ProjectStoreStatus, AgentSyncError> {
    run_blocking(&state, move |dir| {
        project_store_status_impl(dir, &project_id)
    })
    .await
}

/// The project store's asset list.
#[tauri::command]
pub async fn agent_sync_project_assets(
    project_id: String,
    state: State<'_, AgentSyncState>,
) -> Result<Vec<ProjectAssetSummary>, AgentSyncError> {
    run_blocking(&state, move |dir| project_assets_impl(dir, &project_id)).await
}

/// Re-forks one asset from the main store into the project store.
#[tauri::command]
pub async fn agent_sync_project_fork(
    project_id: String,
    kind: AssetKind,
    id: String,
    state: State<'_, AgentSyncState>,
) -> Result<ForkOutcome, AgentSyncError> {
    run_blocking(&state, move |dir| {
        project_fork_impl(dir, &project_id, kind, &id)
    })
    .await
}

/// Publishes one asset from the project store to the project branch.
#[tauri::command]
pub async fn agent_sync_project_publish(
    project_id: String,
    request: PublishRequest,
    state: State<'_, AgentSyncState>,
) -> Result<PublishOutcome, AgentSyncError> {
    run_blocking(&state, move |dir| {
        project_publish_impl(dir, &project_id, &request)
    })
    .await
}

/// One asset's detail view from the project store.
#[tauri::command]
pub async fn agent_sync_project_asset_detail(
    project_id: String,
    kind: AssetKind,
    id: String,
    state: State<'_, AgentSyncState>,
) -> Result<AssetDetail, AgentSyncError> {
    run_blocking(&state, move |dir| {
        project_asset_detail_impl(dir, &project_id, kind, &id)
    })
    .await
}

/// The pre-commit checker against the project store; writes no report.
#[tauri::command]
pub async fn agent_sync_project_check(
    project_id: String,
    request: PublishRequest,
    state: State<'_, AgentSyncState>,
) -> Result<CheckReport, AgentSyncError> {
    run_blocking(&state, move |dir| {
        project_check_impl(dir, &project_id, &request)
    })
    .await
}

/// Abort an unpushed project metadata commit.
#[tauri::command]
pub async fn agent_sync_project_abort(
    project_id: String,
    kind: AssetKind,
    id: String,
    state: State<'_, AgentSyncState>,
) -> Result<(), AgentSyncError> {
    run_blocking(&state, move |dir| {
        project_abort_impl(dir, &project_id, kind, &id)
    })
    .await
}

/// Edit one project asset's `supportedAgents`; only the metadata is committed.
#[tauri::command]
pub async fn agent_sync_project_supported_agents_set(
    project_id: String,
    kind: AssetKind,
    id: String,
    agents: Vec<String>,
    state: State<'_, AgentSyncState>,
) -> Result<SupportedAgentsOutcome, AgentSyncError> {
    run_blocking(&state, move |dir| {
        project_supported_agents_impl(dir, &project_id, kind, &id, &agents)
    })
    .await
}

/// Push the project branch only.
#[tauri::command]
pub async fn agent_sync_project_push(
    project_id: String,
    state: State<'_, AgentSyncState>,
) -> Result<PushOutcome, AgentSyncError> {
    run_blocking(&state, move |dir| project_push_impl(dir, &project_id)).await
}

/// Scans one project's project-level directories into the project's own index.
#[tauri::command]
pub async fn agent_sync_project_scan(
    project_id: String,
    state: State<'_, AgentSyncState>,
) -> Result<ScanIndex, AgentSyncError> {
    run_blocking(&state, move |dir| project_scan_impl(dir, &project_id)).await
}

/// Reads the project scan index; `null` when this project has not scanned yet.
#[tauri::command]
pub async fn agent_sync_project_scan_index(
    project_id: String,
    state: State<'_, AgentSyncState>,
) -> Result<Option<ScanIndex>, AgentSyncError> {
    run_blocking(&state, move |dir| {
        project_scan_index_impl(dir, &project_id)
    })
    .await
}

/// Marks one project candidate's decision (pending / imported / ignore).
#[tauri::command]
pub async fn agent_sync_project_scan_decision(
    project_id: String,
    kind: AssetKind,
    id: String,
    decision: ScanDecision,
    state: State<'_, AgentSyncState>,
) -> Result<ScanIndex, AgentSyncError> {
    run_blocking(&state, move |dir| {
        project_scan_decision_impl(dir, &project_id, kind, &id, decision)
    })
    .await
}

/// Imports one project candidate into the project store working tree.
#[tauri::command]
pub async fn agent_sync_project_scan_import(
    project_id: String,
    kind: AssetKind,
    id: String,
    state: State<'_, AgentSyncState>,
) -> Result<ScanImportOutcome, AgentSyncError> {
    run_blocking(&state, move |dir| {
        project_scan_import_impl(dir, &project_id, kind, &id)
    })
    .await
}

/// Read one file of a global scan candidate as UTF-8 text.
#[tauri::command]
pub async fn agent_sync_scan_candidate_content(
    kind: AssetKind,
    id: String,
    relative_path: String,
    state: State<'_, AgentSyncState>,
) -> Result<String, AgentSyncError> {
    run_blocking(&state, move |dir| {
        scan_candidate_content_impl(dir, kind, &id, &relative_path)
    })
    .await
}

/// Read one file of a project scan candidate as UTF-8 text.
#[tauri::command]
pub async fn agent_sync_project_scan_candidate_content(
    project_id: String,
    kind: AssetKind,
    id: String,
    relative_path: String,
    state: State<'_, AgentSyncState>,
) -> Result<String, AgentSyncError> {
    run_blocking(&state, move |dir| {
        project_scan_candidate_content_impl(dir, &project_id, kind, &id, &relative_path)
    })
    .await
}

/// The unified diff of one global scan candidate file: the repository's
/// current copy against the candidate source.
#[tauri::command]
pub async fn agent_sync_scan_candidate_diff(
    kind: AssetKind,
    id: String,
    relative_path: String,
    state: State<'_, AgentSyncState>,
) -> Result<String, AgentSyncError> {
    run_blocking(&state, move |dir| {
        scan_candidate_diff_impl(dir, kind, &id, &relative_path)
    })
    .await
}

/// The unified diff of one project scan candidate file, compared against the
/// project store.
#[tauri::command]
pub async fn agent_sync_project_scan_candidate_diff(
    project_id: String,
    kind: AssetKind,
    id: String,
    relative_path: String,
    state: State<'_, AgentSyncState>,
) -> Result<String, AgentSyncError> {
    run_blocking(&state, move |dir| {
        project_scan_candidate_diff_impl(dir, &project_id, kind, &id, &relative_path)
    })
    .await
}

/// Edit one asset's `supportedAgents`; only the metadata is committed.
#[tauri::command]
pub async fn agent_sync_supported_agents_set(
    kind: AssetKind,
    id: String,
    agents: Vec<String>,
    state: State<'_, AgentSyncState>,
) -> Result<SupportedAgentsOutcome, AgentSyncError> {
    run_blocking(&state, move |dir| {
        supported_agents_impl(dir, kind, &id, &agents)
    })
    .await
}

#[tauri::command]
pub async fn agent_sync_uninstall(
    request: UninstallRequest,
    state: State<'_, AgentSyncState>,
) -> Result<UninstallOutcome, AgentSyncError> {
    run_blocking(&state, move |dir| uninstall_impl(dir, &request)).await
}

#[tauri::command]
pub async fn agent_sync_schedule_get(
    state: State<'_, AgentSyncState>,
) -> Result<ScheduleSettings, AgentSyncError> {
    run_blocking(&state, |dir| Ok(load_global(dir)?.schedule)).await
}

#[tauri::command]
pub async fn agent_sync_schedule_set(
    settings: ScheduleSettings,
    state: State<'_, AgentSyncState>,
) -> Result<ScheduleSettings, AgentSyncError> {
    run_blocking(&state, move |dir| schedule_impl(dir, &settings)).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{SystemTime, UNIX_EPOCH};

    fn scratch_dir() -> PathBuf {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|duration| duration.as_nanos())
            .unwrap_or(0);
        std::env::temp_dir().join(format!(
            "wingharness-agent-sync-{}-{nanos}",
            std::process::id()
        ))
    }

    fn git_run(dir: &Path, args: &[&str]) -> String {
        let output = std::process::Command::new("git")
            .arg("-C")
            .arg(dir)
            .args(args)
            .output()
            .expect("run git");
        assert!(
            output.status.success(),
            "git {args:?} failed: {}",
            String::from_utf8_lossy(&output.stderr)
        );
        String::from_utf8_lossy(&output.stdout).trim().to_string()
    }

    /// An origin with `main` plus one orphan project branch per id, each
    /// carrying the schema 2 marker and `.gitattributes`.
    fn origin_with_projects(root: &Path, projects: &[&str]) {
        const MARKER: &str =
            r#"{"schema":2,"kind":"agent-sync-store","created_at":0,"tool_version":"test"}"#;
        fs::create_dir_all(root).unwrap();
        git_run(root, &["init", "-q", "-b", "main"]);
        git_run(root, &["config", "user.name", "test"]);
        git_run(root, &["config", "user.email", "test@localhost"]);
        fs::write(root.join(".agent-sync-store.json"), MARKER).unwrap();
        fs::write(root.join(".gitattributes"), "* -text\n").unwrap();
        git_run(root, &["add", "-A"]);
        git_run(root, &["commit", "-q", "-m", "chore: initialize store"]);
        for id in projects {
            git_run(root, &["checkout", "-q", "--orphan", id]);
            git_run(root, &["rm", "-rf", "--ignore-unmatch", "."]);
            fs::write(root.join(".agent-sync-store.json"), MARKER).unwrap();
            fs::write(root.join(".gitattributes"), "* -text\n").unwrap();
            git_run(root, &["add", "-A"]);
            git_run(
                root,
                &["commit", "-q", "-m", "chore: initialize project store"],
            );
        }
        git_run(root, &["checkout", "-q", "main"]);
    }

    #[test]
    fn a_project_id_is_derived_or_normalized_instead_of_rejected() {
        assert_eq!(project_id_slug("Demo"), "demo");
        assert_eq!(project_id_slug("D:\\Demo"), "d-demo");
        assert_eq!(project_id_slug("My Project"), "my-project");
        assert_eq!(project_id_slug(""), "");

        let dir = scratch_dir();
        fs::create_dir_all(&dir).unwrap();
        assets::repo::init(&dir.join("repo"), None).unwrap();
        let project = ProjectRecord {
            id: String::new(),
            name: String::new(),
            root: dir.join("Demo").display().to_string(),
            branch: String::new(),
            worktree_path: String::new(),
            updated_at: 0,
        };
        let saved = project_save_impl(&dir, &project).unwrap();
        assert_eq!(saved.id, "demo");
        assert_eq!(saved.name, "demo");
        assert_eq!(saved.branch, "demo");
        assert_eq!(
            saved.worktree_path,
            dir.join("repo-demo").display().to_string()
        );
        assert!(dir.join("projects").join("demo.local.json").is_file());

        // Saving the project created its store immediately.
        let store = dir.join("repo-demo");
        assert!(store.is_dir(), "the project store must exist");
        assert_eq!(
            agent_sync_core::store::git::current_branch(&store).unwrap(),
            "demo"
        );

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_project_cannot_be_saved_without_an_initialized_main_store() {
        let dir = scratch_dir();
        fs::create_dir_all(&dir).unwrap();
        let project = ProjectRecord {
            id: "demo".to_string(),
            name: "Demo".to_string(),
            root: dir.join("project").display().to_string(),
            branch: String::new(),
            worktree_path: String::new(),
            updated_at: 0,
        };
        let error = project_save_impl(&dir, &project).unwrap_err();
        assert_eq!(error.code, AgentSyncErrorCode::RepoNotInitialized);
        assert!(!dir.join("repo-demo").exists());
        let local = load_global(&dir).unwrap();
        assert!(local.projects.is_empty(), "{:?}", local.projects);

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_project_survives_a_later_target_save() {
        let dir = scratch_dir();
        fs::create_dir_all(&dir).unwrap();
        assets::repo::init(&dir.join("repo"), None).unwrap();
        let project = ProjectRecord {
            id: "demo".to_string(),
            name: "Demo".to_string(),
            root: dir.join("project").display().to_string(),
            branch: "demo".to_string(),
            worktree_path: String::new(),
            updated_at: 0,
        };
        project_save_impl(&dir, &project).unwrap();
        assert!(dir.join("projects").join("demo.local.json").is_file());

        // This is the sequence the install panel uses when the user picks an
        // agent. It reloads the ledger; it must not erase the registry.
        let mut global = load_global(&dir).unwrap();
        global.install_targets = vec!["claude-code".to_string()];
        save_global(&dir, &global).unwrap();

        let reloaded = load_global(&dir).unwrap();
        assert_eq!(reloaded.projects.len(), 1, "{:?}", reloaded.projects);
        assert_eq!(reloaded.projects[0].id, "demo");
        assert_eq!(reloaded.install_targets, vec!["claude-code"]);

        project_remove_impl(&dir, "demo").unwrap();
        let after_remove = load_global(&dir).unwrap();
        assert!(after_remove.projects.is_empty());
        assert!(!dir.join("projects").join("demo.local.json").exists());

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn project_reads_reject_a_missing_project_store() {
        let dir = scratch_dir();
        fs::create_dir_all(&dir).unwrap();
        assets::repo::init(&dir.join("repo"), None).unwrap();
        let project_root = dir.join("project");
        fs::create_dir_all(&project_root).unwrap();
        let mut global = load_global(&dir).unwrap();
        global.projects.push(ProjectRecord {
            id: "demo".to_string(),
            name: "Demo".to_string(),
            root: project_root.display().to_string(),
            branch: "demo".to_string(),
            worktree_path: dir.join("repo-demo").display().to_string(),
            updated_at: 0,
        });
        save_global(&dir, &global).unwrap();

        let error = project_assets_impl(&dir, "demo").unwrap_err();
        assert_eq!(error.code, AgentSyncErrorCode::RepoNotInitialized);

        // A project selected as the source needs its store: the preflight has
        // nowhere else to read the asset from.
        let request = InstallRequest {
            selection: InstalledSelection::default(),
            source: Some(InstallSourceRequest {
                scope: "project".to_string(),
                project_id: Some("demo".to_string()),
            }),
            target: Some(InstallTargetRequest {
                scope: "project".to_string(),
                project_id: Some("demo".to_string()),
            }),
            agent: "claude-code".to_string(),
            trust: None,
        };
        let error = plan_impl(&dir, &request).unwrap_err();
        assert_eq!(error.code, AgentSyncErrorCode::RepoNotInitialized);

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn initialization_adopts_remote_project_branches_as_unbound_projects() {
        let dir = scratch_dir();
        fs::create_dir_all(&dir).unwrap();
        let origin = dir.join("origin");
        origin_with_projects(&origin, &["demo", "mabangcode"]);

        let outcome = init_impl(&dir, Some(origin.to_str().unwrap())).unwrap();
        assert!(outcome.repo.initialized);
        let mut ids: Vec<&str> = outcome
            .projects
            .iter()
            .map(|entry| entry.id.as_str())
            .collect();
        ids.sort();
        assert_eq!(ids, vec!["demo", "mabangcode"]);
        assert!(outcome
            .projects
            .iter()
            .all(|entry| entry.action == "adopted"));

        let local = load_global(&dir).unwrap();
        for id in ["demo", "mabangcode"] {
            let record = local
                .projects
                .iter()
                .find(|project| project.id == id)
                .expect("adopted project is registered");
            assert_eq!(record.name, id);
            // An adopted project has no folder yet: the user binds one.
            assert_eq!(record.root, "");
            assert_eq!(record.branch, id);
            assert!(dir.join(format!("repo-{id}")).join(".git").exists());
            assert_eq!(
                git_run(
                    &dir.join(format!("repo-{id}")),
                    &["rev-parse", "--abbrev-ref", "HEAD"]
                ),
                id
            );
            assert!(dir
                .join("projects")
                .join(format!("{id}.local.json"))
                .is_file());
        }

        // A repeated initialization is idempotent: no duplicate records, no
        // worktree errors.
        let again = init_impl(&dir, Some(origin.to_str().unwrap())).unwrap();
        assert_eq!(again.projects.len(), 2);
        assert_eq!(load_global(&dir).unwrap().projects.len(), 2);

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn binding_writes_the_root_without_rebuilding_the_store() {
        let dir = scratch_dir();
        fs::create_dir_all(&dir).unwrap();
        let origin = dir.join("origin");
        origin_with_projects(&origin, &["demo"]);
        init_impl(&dir, Some(origin.to_str().unwrap())).unwrap();

        let store = dir.join("repo-demo");
        let head_before = git_run(&store, &["rev-parse", "HEAD"]);

        // Browsing an unbound project's store works; scanning its project
        // directories needs a bound root.
        assert!(project_store_status_impl(&dir, "demo").unwrap().initialized);
        assert!(project_assets_impl(&dir, "demo").unwrap().is_empty());
        let error = project_scan_impl(&dir, "demo").unwrap_err();
        assert_eq!(error.code, AgentSyncErrorCode::InvalidInput);

        let root = dir.join("real-project");
        fs::create_dir_all(&root).unwrap();
        let record = project_bind_impl(&dir, "demo", root.to_str().unwrap()).unwrap();
        assert_eq!(record.root, root.display().to_string());
        assert_eq!(
            load_global(&dir).unwrap().projects[0].root,
            root.display().to_string()
        );
        // Binding only records the root; the store is untouched.
        assert_eq!(git_run(&store, &["rev-parse", "HEAD"]), head_before);

        // A bound project can be an install target; an unbound one is refused.
        let request = InstallRequest {
            selection: InstalledSelection::default(),
            source: None,
            target: Some(InstallTargetRequest {
                scope: "project".to_string(),
                project_id: Some("demo".to_string()),
            }),
            agent: "claude-code".to_string(),
            trust: None,
        };
        assert!(plan_impl(&dir, &request).is_ok());
        let mut local = load_global(&dir).unwrap();
        local.projects[0].root = String::new();
        save_global(&dir, &local).unwrap();
        assert_eq!(
            plan_impl(&dir, &request).unwrap_err().code,
            AgentSyncErrorCode::InvalidInput
        );

        assert!(project_bind_impl(&dir, "demo", dir.join("missing").to_str().unwrap()).is_err());

        let _ = fs::remove_dir_all(&dir);
    }

    /// Write an unpublished skill into a store's working tree.
    fn stage_skill(store: &Path, id: &str, body: &str) {
        let dir = store.join("skills").join(id);
        fs::create_dir_all(&dir).unwrap();
        fs::write(dir.join("SKILL.md"), body).unwrap();
        let mut meta = agent_sync_core::assets::AssetMeta {
            schema: agent_sync_core::assets::meta::META_SCHEMA,
            kind: AssetKind::Skill,
            id: id.to_string(),
            name: id.to_string(),
            description: String::new(),
            remark: String::new(),
            version: "0.0.0".to_string(),
            deleted: false,
            content_digest: None,
            entry: Some("SKILL.md".to_string()),
            files: Vec::new(),
            exclude: Vec::new(),
            include: Vec::new(),
            created_at: 0,
            base_global_version: None,
            supported_agents: vec!["claude-code".to_string()],
            large_files: Vec::new(),
        };
        let collected =
            agent_sync_core::assets::tree::collect_tree(store, AssetKind::Skill, id).unwrap();
        meta.files = collected.files;
        meta.content_digest = Some(collected.digest);
        agent_sync_core::assets::meta::write(store, &meta).unwrap();
    }

    fn publish_skill(store: &Path, state: &Path, id: &str) -> String {
        agent_sync_core::assets::publish::publish(
            store,
            state,
            &agent_sync_core::assets::PublishRequest {
                kind: AssetKind::Skill,
                id: id.to_string(),
                subject: Some("publish".to_string()),
                bump: agent_sync_core::assets::Bump::Patch,
                allow_secrets: false,
            },
        )
        .unwrap()
        .version
    }

    fn register_project(dir: &Path, id: &str, name: &str) -> ProjectRecord {
        let root = dir.join(format!("{id}-root"));
        fs::create_dir_all(&root).unwrap();
        project_save_impl(
            dir,
            &ProjectRecord {
                id: id.to_string(),
                name: name.to_string(),
                root: root.display().to_string(),
                branch: String::new(),
                worktree_path: String::new(),
                updated_at: 0,
            },
        )
        .unwrap()
    }

    #[test]
    fn a_first_global_to_project_install_plans_and_installs_from_the_source_store() {
        let dir = scratch_dir();
        fs::create_dir_all(&dir).unwrap();
        let main = dir.join("repo");
        assets::repo::init(&main, None).unwrap();
        stage_skill(&main, "web-search", "---\nname: web-search\n---\n\nSearch.\n");
        let state = state_root(&dir);
        let version = publish_skill(&main, &state, "web-search");

        let demo = register_project(&dir, "demo", "Demo");
        let request = InstallRequest {
            selection: InstalledSelection {
                skills: vec!["web-search".to_string()],
                ..InstalledSelection::default()
            },
            source: Some(InstallSourceRequest {
                scope: "global".to_string(),
                project_id: None,
            }),
            target: Some(InstallTargetRequest {
                scope: "project".to_string(),
                project_id: Some("demo".to_string()),
            }),
            agent: "claude-code".to_string(),
            trust: None,
        };

        // The preflight reads the main store, not the (still empty) project
        // store, so the asset is visible before the first fork.
        let plan = plan_impl(&dir, &request).unwrap();
        assert!(!plan.writes.is_empty(), "{:?}", plan.skipped);
        assert!(
            plan.skipped.iter().all(|line| !line.contains("does not exist")),
            "{:?}",
            plan.skipped
        );

        let outcome = install_impl(&dir, &request).unwrap();
        assert!(!outcome.needs_confirm);
        assert!(outcome.blocked.is_empty(), "{:?}", outcome.blocked);
        let root = PathBuf::from(&demo.root);
        assert!(root.join(".claude/skills/web-search/SKILL.md").is_file());

        let global = load_global(&dir).unwrap();
        let entry = global
            .install_map
            .iter()
            .find(|entry| entry.asset_type == AssetKind::Skill && entry.asset_id == "web-search")
            .expect("ledger entry");
        assert_eq!(entry.source_scope, "global");
        assert_eq!(entry.source_project_id, "");
        assert_eq!(global.install_targets, vec!["claude-code".to_string()]);

        let forked = assets::meta::read(&dir.join("repo-demo"), AssetKind::Skill, "web-search")
            .unwrap()
            .unwrap();
        assert_eq!(forked.version, version);
        assert_eq!(forked.base_global_version.as_deref(), Some(version.as_str()));

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_project_to_project_install_forks_with_the_source_project_label() {
        let dir = scratch_dir();
        fs::create_dir_all(&dir).unwrap();
        let main = dir.join("repo");
        assets::repo::init(&main, None).unwrap();
        let state = state_root(&dir);

        let demo = register_project(&dir, "demo", "Demo");
        let other = register_project(&dir, "other", "Other");
        let demo_store = dir.join("repo-demo");
        let demo_state = assets::project::project_state_path(&state, "demo");
        stage_skill(
            &demo_store,
            "project-skill",
            "---\nname: project-skill\n---\n\nOnly in demo.\n",
        );
        let version = publish_skill(&demo_store, &demo_state, "project-skill");

        let request = InstallRequest {
            selection: InstalledSelection {
                skills: vec!["project-skill".to_string()],
                ..InstalledSelection::default()
            },
            source: Some(InstallSourceRequest {
                scope: "project".to_string(),
                project_id: Some("demo".to_string()),
            }),
            target: Some(InstallTargetRequest {
                scope: "project".to_string(),
                project_id: Some("other".to_string()),
            }),
            agent: "claude-code".to_string(),
            trust: None,
        };

        let outcome = install_impl(&dir, &request).unwrap();
        assert!(outcome.blocked.is_empty(), "{:?}", outcome.blocked);
        let other_root = PathBuf::from(&other.root);
        assert!(other_root
            .join(".claude/skills/project-skill/SKILL.md")
            .is_file());

        let forked = assets::meta::read(&dir.join("repo-other"), AssetKind::Skill, "project-skill")
            .unwrap()
            .unwrap();
        assert_eq!(forked.version, version);
        assert_eq!(forked.base_global_version.as_deref(), Some(version.as_str()));

        let global = load_global(&dir).unwrap();
        let entry = global
            .install_map
            .iter()
            .find(|entry| entry.asset_id == "project-skill")
            .expect("ledger entry");
        assert_eq!(entry.source_scope, "project");
        assert_eq!(entry.source_project_id, "demo");

        // The target branch records the source project id in the fork message.
        let subject = String::from_utf8(
            std::process::Command::new("git")
                .args(["log", "-1", "--format=%s"])
                .current_dir(dir.join("repo-other"))
                .output()
                .unwrap()
                .stdout,
        )
        .unwrap();
        assert_eq!(
            subject.trim(),
            format!("fork[demo](skill/project-skill): v{version}")
        );

        let _ = demo;
        let _ = fs::remove_dir_all(&dir);
    }
}
