//! The AI config sync command layer.
//!
//! Every command is a thin forwarder: it acquires the one engine lock and calls
//! `agent_sync_core::assets` on the blocking pool.
//!
//! The state owns `<data dir>/agent-sync`, which is where the engine keeps its
//! repository clone (`repo/`), the per-machine manifest (`state/`), the last
//! check report (`reports/`) and `global.local.json`. Nothing here writes
//! outside that directory.

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::Mutex as StdMutex;
use std::time::{SystemTime, UNIX_EPOCH};

use agent_sync_core::assets::{
    self, AgentSyncError, AgentSyncErrorCode, AgentSyncStatus, AssetDetail, AssetKind,
    AssetState, AssetSummary, CheckReport, GlobalLocal, InstallMapEntry, InstallOutcome,
    InstallRequest, InstalledSelection, PublishOutcome, PublishRequest, PushOutcome, RepoStatus,
    ScanOptions, ScanReport, ScheduleSettings, SyncOutcome, UninstallOutcome, UninstallRequest,
};
use agent_sync_core::model::AgentId;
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
    Ok(AgentSyncStatus {
        repo,
        global,
        assets,
        last_check: read_last_check(dir),
    })
}

fn init_impl(dir: &Path, remote: Option<&str>) -> Result<RepoStatus, AgentSyncError> {
    let store = store_root(dir);
    let status = assets::repo::init(&store, remote)?;
    let mut global = load_global(dir)?;
    global.repo_path = status.path.clone();
    if status.remote.is_some() {
        global.remote = status.remote.clone();
    }
    save_global(dir, &global)?;
    Ok(status)
}

fn assets_impl(dir: &Path) -> Result<Vec<AssetSummary>, AgentSyncError> {
    let store = store_root(dir);
    let mut summaries = assets::meta::list_summaries(&store)?;
    summaries.extend(draft_summaries(&store, &summaries));
    Ok(summaries)
}

/// The scan writes its results into the repository working tree without
/// metadata; the first publish creates the metadata. Until then the asset
/// would be invisible to the list (and so unpublishable), so expose every
/// working-tree draft that has no metadata yet as `local_changes`. The version
/// is the `0.0.0` base the first publish bumps to `0.0.1`.
fn draft_summaries(store: &Path, published: &[AssetSummary]) -> Vec<AssetSummary> {
    let published: std::collections::HashSet<(AssetKind, String)> = published
        .iter()
        .map(|summary| (summary.kind, summary.id.clone()))
        .collect();

    let mut drafts: Vec<(AssetKind, String, i64)> = Vec::new();
    for (kind, directory, entry) in [
        (AssetKind::Skill, "skills", "SKILL.md"),
        (AssetKind::Agent, "agents", "AGENT.md"),
    ] {
        let Ok(entries) = fs::read_dir(store.join(directory)) else {
            continue;
        };
        for item in entries.flatten() {
            let path = item.path();
            if !path.is_dir() {
                continue;
            }
            let Some(id) = path.file_name().and_then(|name| name.to_str()) else {
                continue;
            };
            if !path.join(entry).is_file() || assets::meta::validate_id(id).is_err() {
                continue;
            }
            if !published.contains(&(kind, id.to_string())) {
                drafts.push((kind, id.to_string(), modified_secs(&path.join(entry))));
            }
        }
    }

    let Ok(entries) = fs::read_dir(store.join("mcp")) else {
        return drafts
            .into_iter()
            .map(|(kind, id, updated_at)| draft_summary(kind, id, updated_at))
            .collect();
    };
    for item in entries.flatten() {
        let path = item.path();
        if !path.is_file() || path.extension().and_then(|ext| ext.to_str()) != Some("toml") {
            continue;
        }
        let Some(id) = path.file_stem().and_then(|name| name.to_str()) else {
            continue;
        };
        if assets::meta::validate_id(id).is_err()
            || published.contains(&(AssetKind::Mcp, id.to_string()))
        {
            continue;
        }
        drafts.push((AssetKind::Mcp, id.to_string(), modified_secs(&path)));
    }

    drafts.sort_by(|a, b| {
        kind_rank(a.0)
            .cmp(&kind_rank(b.0))
            .then_with(|| a.1.cmp(&b.1))
    });
    drafts
        .into_iter()
        .map(|(kind, id, updated_at)| draft_summary(kind, id, updated_at))
        .collect()
}

fn draft_summary(kind: AssetKind, id: String, updated_at: i64) -> AssetSummary {
    AssetSummary {
        kind,
        name: id.clone(),
        id,
        version: "0.0.0".to_string(),
        state: AssetState::LocalChanges,
        description: String::new(),
        updated_at,
    }
}

fn kind_rank(kind: AssetKind) -> u8 {
    match kind {
        AssetKind::Skill => 0,
        AssetKind::Mcp => 1,
        AssetKind::Agent => 2,
    }
}

fn modified_secs(path: &Path) -> i64 {
    fs::metadata(path)
        .and_then(|metadata| metadata.modified())
        .ok()
        .and_then(|time| time.duration_since(UNIX_EPOCH).ok())
        .map(|elapsed| elapsed.as_secs() as i64)
        .unwrap_or(0)
}

fn detail_impl(dir: &Path, kind: AssetKind, id: &str) -> Result<AssetDetail, AgentSyncError> {
    assets::meta::detail(&store_root(dir), kind, id)
}

fn check_impl(
    dir: &Path,
    request: &PublishRequest,
) -> Result<CheckReport, AgentSyncError> {
    let report = assets::check::check_tree(&store_root(dir), request.kind, &request.id)?;
    write_last_check(dir, &report)?;
    Ok(report)
}

fn publish_impl(
    dir: &Path,
    request: &PublishRequest,
) -> Result<PublishOutcome, AgentSyncError> {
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
    assets::sync::pull_and_follow(
        &store,
        &state_root(dir),
        &mut local,
        &selection,
        &targets,
    )
}

fn install_impl(
    dir: &Path,
    request: &InstallRequest,
) -> Result<InstallOutcome, AgentSyncError> {
    let mut local = load_global(dir)?;
    let plan = assets::install::plan_install(
        &store_root(dir),
        &state_root(dir),
        &request.selection,
        &local.install_targets,
        None,
    )?;
    let outcome = assets::install::apply_install(
        &store_root(dir),
        &state_root(dir),
        &plan,
        &mut local,
        request.trust.as_ref(),
    )?;

    // `apply_install` maintains `install_map` but not `installed`; the ledger
    // is a union so an asset installed earlier and not selected this time is
    // not dropped from later pulls. A pending confirmation wrote nothing.
    if !outcome.needs_confirm && !outcome.installed.is_empty() {
        merge_installed(&mut local.installed, &outcome.installed);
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
    assets::uninstall::uninstall(
        &store_root(dir),
        &state_root(dir),
        request,
        &mut local,
    )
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

fn schedule_impl(dir: &Path, settings: &ScheduleSettings) -> Result<ScheduleSettings, AgentSyncError> {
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

#[tauri::command]
pub async fn agent_sync_init(
    remote: Option<String>,
    state: State<'_, AgentSyncState>,
) -> Result<RepoStatus, AgentSyncError> {
    run_blocking(&state, move |dir| init_impl(dir, remote.as_deref())).await
}

#[tauri::command]
pub async fn agent_sync_scan(
    options: ScanOptions,
    state: State<'_, AgentSyncState>,
) -> Result<ScanReport, AgentSyncError> {
    run_blocking(&state, move |dir| {
        assets::scan::scan_global(&store_root(dir), &options)
    })
    .await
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
