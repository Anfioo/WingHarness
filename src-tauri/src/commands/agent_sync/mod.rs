//! The AI config sync command layer.
//!
//! Every command is a thin forwarder: it acquires the one engine lock and calls
//! `agent_sync_core::assets`. A0 registers the full command surface and the
//! state; until the owning track implements an operation, the command returns
//! `AgentSyncErrorCode::NotImplemented`.
//!
//! The state owns `<data dir>/agent-sync`, which is where the engine keeps its
//! repository clone (`repo/`), the per-machine manifest (`state/`), the last
//! check report (`reports/`) and `global.local.json`. Nothing here writes
//! outside that directory.

use std::path::PathBuf;
use std::sync::Arc;
use std::sync::Mutex as StdMutex;
use std::time::{SystemTime, UNIX_EPOCH};

use agent_sync_core::assets::{
    self, AgentSyncError, AgentSyncErrorCode, AgentSyncStatus, AssetDetail, AssetKind,
    AssetSummary, CheckReport, InstallOutcome, InstallRequest, PublishOutcome, PublishRequest,
    PushOutcome, RepoStatus, ScanOptions, ScanReport, ScheduleSettings, SyncOutcome,
    UninstallOutcome, UninstallRequest,
};
use tauri::State;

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

#[tauri::command]
pub async fn agent_sync_status(
    state: State<'_, AgentSyncState>,
) -> Result<AgentSyncStatus, AgentSyncError> {
    let _guard = state.lock.lock().await;
    Err(AgentSyncError::not_implemented())
}

#[tauri::command]
pub async fn agent_sync_init(
    remote: Option<String>,
    state: State<'_, AgentSyncState>,
) -> Result<RepoStatus, AgentSyncError> {
    let _ = remote;
    let _guard = state.lock.lock().await;
    Err(AgentSyncError::not_implemented())
}

#[tauri::command]
pub async fn agent_sync_scan(
    options: ScanOptions,
    state: State<'_, AgentSyncState>,
) -> Result<ScanReport, AgentSyncError> {
    let _ = options;
    let _guard = state.lock.lock().await;
    Err(AgentSyncError::not_implemented())
}

#[tauri::command]
pub async fn agent_sync_assets(
    state: State<'_, AgentSyncState>,
) -> Result<Vec<AssetSummary>, AgentSyncError> {
    let _guard = state.lock.lock().await;
    Err(AgentSyncError::not_implemented())
}

#[tauri::command]
pub async fn agent_sync_asset_detail(
    kind: AssetKind,
    id: String,
    state: State<'_, AgentSyncState>,
) -> Result<AssetDetail, AgentSyncError> {
    let _ = (kind, id);
    let _guard = state.lock.lock().await;
    Err(AgentSyncError::not_implemented())
}

#[tauri::command]
pub async fn agent_sync_check(
    request: PublishRequest,
    state: State<'_, AgentSyncState>,
) -> Result<CheckReport, AgentSyncError> {
    let _ = request;
    let _guard = state.lock.lock().await;
    Err(AgentSyncError::not_implemented())
}

#[tauri::command]
pub async fn agent_sync_publish(
    request: PublishRequest,
    state: State<'_, AgentSyncState>,
) -> Result<PublishOutcome, AgentSyncError> {
    let _ = request;
    let _guard = state.lock.lock().await;
    Err(AgentSyncError::not_implemented())
}

#[tauri::command]
pub async fn agent_sync_abort(
    kind: AssetKind,
    id: String,
    state: State<'_, AgentSyncState>,
) -> Result<(), AgentSyncError> {
    let _ = (kind, id);
    let _guard = state.lock.lock().await;
    Err(AgentSyncError::not_implemented())
}

#[tauri::command]
pub async fn agent_sync_push(
    state: State<'_, AgentSyncState>,
) -> Result<PushOutcome, AgentSyncError> {
    let _guard = state.lock.lock().await;
    Err(AgentSyncError::not_implemented())
}

#[tauri::command]
pub async fn agent_sync_pull(
    state: State<'_, AgentSyncState>,
) -> Result<SyncOutcome, AgentSyncError> {
    let _guard = state.lock.lock().await;
    Err(AgentSyncError::not_implemented())
}

#[tauri::command]
pub async fn agent_sync_targets_set(
    targets: Vec<String>,
    state: State<'_, AgentSyncState>,
) -> Result<Vec<String>, AgentSyncError> {
    let _ = targets;
    let _guard = state.lock.lock().await;
    Err(AgentSyncError::not_implemented())
}

#[tauri::command]
pub async fn agent_sync_install(
    request: InstallRequest,
    state: State<'_, AgentSyncState>,
) -> Result<InstallOutcome, AgentSyncError> {
    let _ = request;
    let _guard = state.lock.lock().await;
    Err(AgentSyncError::not_implemented())
}

#[tauri::command]
pub async fn agent_sync_uninstall(
    request: UninstallRequest,
    state: State<'_, AgentSyncState>,
) -> Result<UninstallOutcome, AgentSyncError> {
    let _ = request;
    let _guard = state.lock.lock().await;
    Err(AgentSyncError::not_implemented())
}

#[tauri::command]
pub async fn agent_sync_schedule_get(
    state: State<'_, AgentSyncState>,
) -> Result<ScheduleSettings, AgentSyncError> {
    let _guard = state.lock.lock().await;
    Err(AgentSyncError::not_implemented())
}

#[tauri::command]
pub async fn agent_sync_schedule_set(
    settings: ScheduleSettings,
    state: State<'_, AgentSyncState>,
) -> Result<ScheduleSettings, AgentSyncError> {
    let _ = settings;
    let _guard = state.lock.lock().await;
    Err(AgentSyncError::not_implemented())
}
