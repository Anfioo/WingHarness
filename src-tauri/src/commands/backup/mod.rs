//! The backup window's commands: the create/restore lifecycle, the event
//! stream and the restore-mode window.
//!
//! This module is the only place where the engine meets Tauri. `backup-core`
//! never reads the app config or emits events: every path set, the app
//! identity, the Scoop inventory and the Codeg stop hook are assembled here and
//! handed down. Restore runs before any module initializes, so the restore
//! window is created from `lib.rs`'s setup hook through
//! [`open_restore_window`].

use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use backup_core::create::{CreateHooks, CreateInput};
use backup_core::{
    AppInfo, BackupApplyInput, BackupCleanupInput, BackupCleanupResult, BackupCreateInput,
    BackupError, BackupErrorCode, BackupHistoryEntry, BackupPaths, BackupPlan, BackupPlanInput,
    BackupPreflightInput, BackupPreflightReport, BackupRestoreReport, BackupRestoreStatus,
    BackupScheduleResult, BackupTaskKind, BackupTaskState, BackupTaskStatus, BackupVerifyInput,
    BackupVerifyResult, CancelToken, CleanupWhat, PlanInput, Progress, RestorePaths,
};
use tauri::{AppHandle, Emitter, Manager, WebviewUrl, WebviewWindowBuilder};

pub mod inventory;
use crate::commands::scoop::{scoop_status, ScoopStatusView};

/// The single task slot. The frontend reads a snapshot through
/// `backup_status` when it remounts; the running task owns the cancel token.
#[derive(Default)]
pub struct BackupState {
    status: Mutex<BackupTaskStatus>,
    cancel: Mutex<Option<CancelToken>>,
    /// Serializes `backup_take_ui_settings` so two windows cannot take the
    /// same restored settings twice.
    ui_settings_lock: Mutex<()>,
}

impl BackupState {
    /// The current task snapshot.
    pub fn snapshot(&self) -> BackupTaskStatus {
        lock(&self.status).clone()
    }

    /// Reserve the task slot. Returns the token for the new task, or `None`
    /// when one is already running.
    fn begin(&self, task: BackupTaskKind) -> Option<CancelToken> {
        let mut status = lock(&self.status);
        if status.state == BackupTaskState::Running {
            return None;
        }
        let token = CancelToken::new();
        *status = BackupTaskStatus {
            state: BackupTaskState::Running,
            task: Some(task),
            started_at: Some(unix_seconds()),
            ..BackupTaskStatus::default()
        };
        *lock(&self.cancel) = Some(token.clone());
        Some(token)
    }

    /// Fold one progress update into the snapshot.
    fn record(&self, update: &Progress) {
        let mut status = lock(&self.status);
        status.task = Some(update.task);
        status.phase = update.phase;
        status.item_id = update.item_id.clone();
        status.current = update.current;
        status.total = update.total;
        status.bytes_done = update.bytes_done;
        status.bytes_total = update.bytes_total;
    }

    fn finish_ok(&self) {
        let mut status = lock(&self.status);
        status.state = BackupTaskState::Done;
        status.phase = backup_core::BackupPhase::Idle;
        status.error = None;
    }

    fn finish_error(&self, error: &BackupError) {
        let mut status = lock(&self.status);
        status.state = if error.code == BackupErrorCode::Cancelled {
            BackupTaskState::Cancelled
        } else {
            BackupTaskState::Failed
        };
        status.phase = backup_core::BackupPhase::Idle;
        status.error = Some(error.clone());
    }

    fn clear_cancel(&self) {
        *lock(&self.cancel) = None;
    }

    /// Ask the running task to stop. Reports whether a task was running.
    pub fn cancel_running(&self) -> bool {
        match lock(&self.cancel).as_ref() {
            Some(token) => {
                token.cancel();
                true
            }
            None => false,
        }
    }
}

/// A poisoned lock only means another task panicked; the snapshot is still
/// readable and the app should not crash a second time because of it.
fn lock<T>(mutex: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    mutex
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

// ---------------------------------------------------------------------------
// Context assembly
// ---------------------------------------------------------------------------

fn app_info(app: &AppHandle) -> AppInfo {
    AppInfo {
        version: app.package_info().version.to_string(),
        // The real identifier, not `config::IDENTIFIER`: dev builds override it,
        // so a dev archive must not restore into a release install.
        identifier: app.config().identifier.clone(),
        build: if cfg!(debug_assertions) {
            "debug".into()
        } else {
            "release".into()
        },
    }
}

/// Prefer the real folder behind the fixed link, falling back to the link
/// itself, and `None` when neither exists.
fn scoop_root(target: &str, root: &str) -> Option<PathBuf> {
    let target = PathBuf::from(target);
    if target.is_dir() {
        return Some(target);
    }
    let root = PathBuf::from(root);
    if root.is_dir() {
        return Some(root);
    }
    None
}

/// The backup store directory. Cheap: unlike [`backup_paths`] it does not read
/// the Scoop roots, so commands that only touch stored files avoid paying for a
/// Scoop status read (a PowerShell launch plus one git summary per bucket).
fn backup_dir() -> Result<PathBuf, BackupError> {
    if backup_core::paths::CONFIG_DIR.get().is_none() {
        return Err(BackupError::internal(
            "The backup data directory is unavailable.",
        ));
    }
    Ok(crate::config::dir().join("backup"))
}

fn backup_paths_with(status: &ScoopStatusView) -> Result<BackupPaths, BackupError> {
    let home = backup_core::paths::home_dir();
    Ok(BackupPaths {
        data_dir: crate::config::dir(),
        default_dir: crate::config::default_dir(),
        backup_dir: backup_dir()?,
        home: home.clone(),
        downloads_dir: backup_core::paths::downloads_dir(),
        scoop_root: scoop_root(&status.target, &status.root),
        scoop_global_root: scoop_root(&status.global_target, &status.global_root),
        codeg_data_dir: crate::config::load().codeg.resolved_data_dir(),
        ccs_dir: crate::ccs::paths::store_dir(),
        mise_config: home.join(".config").join("mise").join("config.toml"),
        scoop_config: home.join(".config").join("scoop").join("config.json"),
    })
}

fn backup_paths() -> Result<BackupPaths, BackupError> {
    backup_paths_with(&scoop_status())
}

fn restore_paths(project_root: Option<String>) -> Result<RestorePaths, BackupError> {
    let paths = backup_paths()?;
    Ok(RestorePaths {
        data_dir: paths.data_dir,
        default_dir: paths.default_dir,
        backup_dir: paths.backup_dir,
        home: paths.home,
        scoop_root: paths.scoop_root,
        scoop_global_root: paths.scoop_global_root,
        project_root,
    })
}

fn unix_seconds() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_secs())
        .unwrap_or(0)
}

/// Stops Codeg's server before its database is snapshotted. The engine cannot
/// reach the root crate's Codeg module, so it is injected here.
struct CodegHooks {
    app: AppHandle,
}

impl CreateHooks for CodegHooks {
    fn before_sqlite(&mut self, item_id: &str) {
        if item_id == "platform.codeg" {
            crate::codeg::server::shutdown(&self.app);
        }
    }
}

/// Keeps the keyboard statistics flusher from writing `stats.json` while a
/// backup copies it. Pending hook counters stay in their atomics and the next
/// flush after resume writes them.
struct KeyboardFlushPause;

impl KeyboardFlushPause {
    fn pause() -> Self {
        keyboard_view_core::stats::set_flush_paused(true);
        Self
    }
}

impl Drop for KeyboardFlushPause {
    fn drop(&mut self) {
        keyboard_view_core::stats::set_flush_paused(false);
    }
}

// ---------------------------------------------------------------------------
// Create side
// ---------------------------------------------------------------------------

/// Build the catalog plan for a tier. Reads sizes; never asks for a password.
///
/// The scan walks every source directory and asks the Scoop CLI for its
/// inventory, so it runs on a blocking worker: a synchronous command would
/// hold the main thread and freeze the window while the plan loads.
#[tauri::command]
pub async fn backup_plan(input: BackupPlanInput) -> Result<BackupPlan, BackupError> {
    tauri::async_runtime::spawn_blocking(move || {
        let status = scoop_status();
        let paths = backup_paths_with(&status)?;
        let plan_input = PlanInput {
            tier: input.tier,
            project_root: input.project_root,
            paths,
            scoop_inventory: inventory::scoop_inventory(&status),
        };
        backup_core::catalog::plan(&plan_input)
    })
    .await
    .unwrap_or_else(|error| {
        Err(BackupError::internal(format!(
            "The backup plan task stopped unexpectedly: {error}"
        )))
    })
}

/// Run a create to completion. Progress, completion and failure travel as
/// events; the return value mirrors the history entry for the caller.
#[tauri::command]
pub async fn backup_create(
    app: AppHandle,
    input: BackupCreateInput,
) -> Result<BackupHistoryEntry, BackupError> {
    let info = app_info(&app);
    let cancel = {
        let state = app.state::<BackupState>();
        state
            .begin(BackupTaskKind::Create)
            .ok_or_else(BackupError::already_running)?
    };

    // Pause the keyboard statistics flusher and hold the agent-sync engine
    // lock for the whole create, so neither writes into the directories being
    // copied. Both guards release on every exit path.
    let _keyboard_pause = KeyboardFlushPause::pause();
    let agent_sync_lock = app
        .try_state::<crate::agent_sync::AgentSyncState>()
        .map(|state| state.lock.clone());
    let _agent_sync_guard = match agent_sync_lock {
        Some(lock) => Some(lock.lock_owned().await),
        None => None,
    };

    // Notes flush and pause their reconciliation while their directory is
    // copied; every exit path below resumes them.
    let _ = app.emit("backup:quiesce", serde_json::json!({ "reason": "create" }));
    tokio::time::sleep(Duration::from_secs(1)).await;

    // The engine's progress callback and hook trait carry no `Send` bound,
    // so the run happens on a blocking worker and the command only awaits it.
    // The path and Scoop reads happen there too: the status read launches
    // PowerShell and git, which must not hold up the caller's thread.
    let worker_app = app.clone();
    let result = tauri::async_runtime::spawn_blocking(move || {
        let status = scoop_status();
        let paths = backup_paths_with(&status)?;
        let create_input = CreateInput {
            path: PathBuf::from(&input.path),
            tier: input.tier,
            selected_ids: input.selected_ids,
            password: input.password,
            confirm_secrets: input.confirm_secrets,
            project_root: input.project_root,
            ui_settings: input.ui_settings,
            scoop_inventory: inventory::scoop_inventory(&status),
        };
        let mut hooks = CodegHooks {
            app: worker_app.clone(),
        };
        let mut progress = progress_emitter(worker_app, 250);
        tauri::async_runtime::block_on(backup_core::create::run(
            create_input,
            &paths,
            &info,
            &mut hooks,
            &cancel,
            &mut progress,
        ))
    })
    .await
    .unwrap_or_else(|error| {
        Err(BackupError::internal(format!(
            "The backup task stopped unexpectedly: {error}"
        )))
    });

    let _ = app.emit("backup:resume", serde_json::json!({}));
    let state = app.state::<BackupState>();
    match &result {
        Ok(entry) => {
            state.finish_ok();
            let _ = app.emit(
                "backup:done",
                serde_json::json!({ "task": BackupTaskKind::Create, "entry": entry }),
            );
        }
        Err(error) => {
            state.finish_error(error);
            let _ = app.emit(
                "backup:failed",
                failure_payload(BackupTaskKind::Create, error),
            );
        }
    }
    state.clear_cancel();
    result
}

/// Ask the running task to stop. The task reports `cancelled` when it reaches
/// the next boundary.
#[tauri::command]
pub fn backup_cancel(app: AppHandle) -> BackupTaskStatus {
    let state = app.state::<BackupState>();
    state.cancel_running();
    state.snapshot()
}

/// The current task snapshot, for a page that remounted mid-task.
#[tauri::command]
pub fn backup_status(app: AppHandle) -> BackupTaskStatus {
    app.state::<BackupState>().snapshot()
}

/// The recent backups, newest first.
#[tauri::command]
pub fn backup_history() -> Result<Vec<BackupHistoryEntry>, BackupError> {
    backup_core::history::list(&backup_dir()?)
}

/// Read the header (no password) or decrypt the manifest too (password).
#[tauri::command]
pub fn backup_verify(input: BackupVerifyInput) -> Result<BackupVerifyResult, BackupError> {
    let path = PathBuf::from(&input.path);
    let header = backup_core::container::verify_header(&path)?;
    match input
        .password
        .as_deref()
        .filter(|password| !password.is_empty())
    {
        Some(password) => {
            let archive = backup_core::container::Archive::open(&path, password)?;
            Ok(BackupVerifyResult {
                header,
                encrypted: true,
                manifest: Some(archive.manifest().clone()),
            })
        }
        None => Ok(BackupVerifyResult {
            header,
            encrypted: true,
            manifest: None,
        }),
    }
}

/// Write the pending-restore marker. The caller restarts the app afterwards.
#[tauri::command]
pub fn backup_schedule_restore(path: String) -> Result<BackupScheduleResult, BackupError> {
    let data_dir = crate::config::dir();
    let pending = backup_core::startup::schedule(Path::new(&path), &data_dir)?;
    Ok(BackupScheduleResult {
        pending_path: pending.display().to_string(),
        restart_required: true,
    })
}

// ---------------------------------------------------------------------------
// Restore side
// ---------------------------------------------------------------------------

fn current_restore_status() -> BackupRestoreStatus {
    let marker = backup_core::startup::pending();
    let pending_path = backup_core::paths::pending_restore_path()
        .ok()
        .filter(|path| path.is_file())
        .map(|path| path.display().to_string());
    let restore_mode = backup_core::startup::is_restore_mode();
    BackupRestoreStatus {
        restore_mode,
        pending_path,
        package_path: marker.map(|pending| pending.path),
        can_cancel: restore_mode,
    }
}

/// Whether this process is in restore mode and which archive is pending. The
/// backup window calls this on mount instead of listening for an event, which
/// could fire before the page exists.
#[tauri::command]
pub fn backup_restore_status() -> BackupRestoreStatus {
    current_restore_status()
}

/// Dry run: open the archive and list every item, conflict, space check and
/// external action without writing anything.
#[tauri::command]
pub async fn backup_preflight(
    app: AppHandle,
    input: BackupPreflightInput,
) -> Result<BackupPreflightReport, BackupError> {
    let paths = restore_paths(None)?;
    let info = app_info(&app);
    backup_core::restore::preflight(Path::new(&input.path), &input.password, &paths, &info).await
}

/// Replace the selected items. Success removes the pending marker; a failure
/// keeps it so the user can retry.
#[tauri::command]
pub async fn backup_apply(
    app: AppHandle,
    input: BackupApplyInput,
) -> Result<BackupRestoreReport, BackupError> {
    let paths = restore_paths(None)?;
    let info = app_info(&app);
    let cancel = {
        let state = app.state::<BackupState>();
        state
            .begin(BackupTaskKind::Restore)
            .ok_or_else(BackupError::already_running)?
    };
    let package_path = PathBuf::from(&input.path);
    let password = input.password;
    let selected = input.selected_ids;
    let worker_app = app.clone();
    let result = tauri::async_runtime::spawn_blocking(move || {
        let mut progress = progress_emitter(worker_app, 250);
        tauri::async_runtime::block_on(backup_core::restore::apply(
            &package_path,
            &password,
            &selected,
            &paths,
            &info,
            &cancel,
            &mut progress,
        ))
    })
    .await
    .unwrap_or_else(|error| {
        Err(BackupError::internal(format!(
            "The restore task stopped unexpectedly: {error}"
        )))
    });

    let state = app.state::<BackupState>();
    match &result {
        Ok(report) => {
            let _ = backup_core::startup::clear();
            state.finish_ok();
            let _ = app.emit(
                "backup:done",
                serde_json::json!({ "task": BackupTaskKind::Restore, "report": report }),
            );
        }
        Err(error) => {
            state.finish_error(error);
            let _ = app.emit(
                "backup:failed",
                failure_payload(BackupTaskKind::Restore, error),
            );
        }
    }
    state.clear_cancel();
    result
}

/// Cancel the restore and return to normal mode. The page restarts the app
/// after this resolves.
#[tauri::command]
pub fn backup_cancel_restore(app: AppHandle) -> BackupRestoreStatus {
    let state = app.state::<BackupState>();
    let running = state.cancel_running();
    // Cancelling before the apply leaves nothing to finish, so the scheduled
    // marker goes away with it; a cancelled apply keeps the marker so the user
    // can retry after the rollback.
    if !running {
        let _ = backup_core::startup::clear();
    }
    current_restore_status()
}

/// Remove `.whbak` copies, stale scratch directories or history entries.
///
/// Deleting a restore's leftovers can touch many files, so the sweep runs on a
/// blocking worker instead of holding the main thread.
#[tauri::command]
pub async fn backup_cleanup(
    app: AppHandle,
    input: BackupCleanupInput,
) -> Result<BackupCleanupResult, BackupError> {
    let state = app.state::<BackupState>();
    // The page disables the button while a task runs; the sweep must not trust
    // that, because the scratch directory and the `.whbak` copies are the
    // running task's working files.
    if state.snapshot().state == BackupTaskState::Running {
        return Err(BackupError::already_running());
    }
    tauri::async_runtime::spawn_blocking(move || {
        let dir = backup_dir()?;
        let report = backup_core::paths::report_path()?;
        // The engine's frozen sweep clears the whole history. A single-entry forget
        // is the one case it cannot express, so it goes to the store directly
        // instead of falling through to the full clear.
        if input.what == CleanupWhat::History {
            if let Some(id) = input.history_id.as_deref() {
                let removed = backup_core::history::remove(&dir, Some(id))?;
                return Ok(BackupCleanupResult {
                    deleted: removed
                        .into_iter()
                        .map(|entry_id| format!("history:{entry_id}"))
                        .collect(),
                    failed: Vec::new(),
                });
            }
        }
        backup_core::cleanup::cleanup(input.what, &dir, &report)
    })
    .await
    .unwrap_or_else(|error| {
        Err(BackupError::internal(format!(
            "The cleanup task stopped unexpectedly: {error}"
        )))
    })
}

/// Take the UI settings a restore restored. The frontend applies them to
/// `localStorage` and never sees the file again.
#[tauri::command]
pub fn backup_take_ui_settings(
    app: AppHandle,
) -> Result<Option<std::collections::BTreeMap<String, String>>, BackupError> {
    let dir = backup_dir()?;
    let state = app.state::<BackupState>();
    let _guard = lock(&state.ui_settings_lock);
    backup_core::external::take_ui_settings(&dir)
}

// ---------------------------------------------------------------------------
// Restore-mode window
// ---------------------------------------------------------------------------

/// Open the backup window in restore mode. Called from the setup hook before
/// any module initializes, so the page can only talk to the backup commands.
pub fn open_restore_window(app: &AppHandle) -> tauri::Result<()> {
    WebviewWindowBuilder::new(
        app,
        "backup",
        WebviewUrl::App("/backup-window?mode=restore".into()),
    )
    .title("Backup")
    .inner_size(980.0, 720.0)
    .min_inner_size(760.0, 560.0)
    .decorations(false)
    .transparent(true)
    .shadow(false)
    .center()
    .build()?;
    Ok(())
}

// ---------------------------------------------------------------------------
// Progress plumbing
// ---------------------------------------------------------------------------

/// Wrap the engine's synchronous progress callback: fold the update into the
/// status snapshot every time, but emit at most once per `interval_ms`.
fn progress_emitter(app: AppHandle, interval_ms: u64) -> impl FnMut(Progress) {
    let mut last_emit = Instant::now() - Duration::from_millis(interval_ms + 1);
    move |update: Progress| {
        if let Some(state) = app.try_state::<BackupState>() {
            state.record(&update);
        }
        if last_emit.elapsed() >= Duration::from_millis(interval_ms) {
            last_emit = Instant::now();
            let _ = app.emit("backup:progress", &update);
        }
    }
}

fn failure_payload(task: BackupTaskKind, error: &BackupError) -> serde_json::Value {
    serde_json::json!({
        "task": task,
        "code": error.code,
        "message": error.message,
        "detail": error.detail,
    })
}
