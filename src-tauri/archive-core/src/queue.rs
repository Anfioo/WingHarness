//! The task table, the concurrency limit, the event emission and the log ring.
//!
//! Every task is an in-memory record plus the private metadata the worker needs
//! (where it came from, how it collides, whether the destination existed before
//! the run). The queue never persists tasks: closing the app drops the queue.
//!
//! Lock discipline: the task table is only held for reading or updating memory.
//! Filesystem work, child processes and event emission all happen after the
//! guard is dropped. Task events coalesce per task on a 50 ms window; a start,
//! a terminal state or a destination change is always emitted immediately.

use std::collections::{HashMap, HashSet, VecDeque};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Condvar, Mutex, MutexGuard};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use serde::Serialize;
use tauri::AppHandle;
#[cfg(not(test))]
use tauri::Emitter;
use uuid::Uuid;

use crate::compress;
use crate::detect;
use crate::error::{ArchiveError, ArchiveErrorCode, ArchiveResult};
use crate::extract::{self, ArchiveExtractOptions};
use crate::models::{
    ArchiveCollision, ArchiveCompressRequest, ArchiveExtractRequest, ArchiveExtractTarget,
    ArchiveLogLevel, ArchiveLogLine, ArchiveTaskKind, ArchiveTaskStatus, ArchiveTaskView,
    TaskRuntime, TaskSink,
};
use crate::proc;
use crate::store;
use crate::targets;
use crate::trash;

const EVENT_TASK: &str = "archive:task";
const EVENT_LOG: &str = "archive:log";
const LOG_LIMIT: usize = 500;
const TASK_EVENT_WINDOW: Duration = Duration::from_millis(50);
const DEFAULT_CONCURRENCY: usize = 2;

// ---------------------------------------------------------------------------
// Event emission
// ---------------------------------------------------------------------------

enum EventEmitter {
    #[cfg(not(test))]
    App(AppHandle),
    #[cfg(test)]
    Discard,
}

impl EventEmitter {
    fn emit<S>(&self, event: &str, payload: S)
    where
        S: Serialize + Clone,
    {
        #[cfg(not(test))]
        match self {
            Self::App(app) => {
                if let Err(error) = app.emit(event, payload) {
                    log::warn!("archive_event_emit_failed event={event} error={error}");
                }
            }
        }
        #[cfg(test)]
        {
            // Unit tests run without a Tauri runtime; the task/event state
            // machine is what they exercise.
            let _ = (event, payload);
        }
    }
}

// ---------------------------------------------------------------------------
// Concurrency slots
// ---------------------------------------------------------------------------

struct SchedulerState {
    limit: usize,
    running: usize,
}

/// Caps how many task threads may run at once. The limit is re-read from the
/// settings on every `start`, so a changed setting applies to tasks that are
/// already waiting for a slot.
struct Scheduler {
    state: Mutex<SchedulerState>,
    changed: Condvar,
}

impl Scheduler {
    fn new(limit: usize) -> Self {
        Self {
            state: Mutex::new(SchedulerState {
                limit: limit.max(1),
                running: 0,
            }),
            changed: Condvar::new(),
        }
    }

    fn set_limit(&self, limit: usize) {
        let mut state = lock(&self.state);
        state.limit = limit.max(1);
        drop(state);
        self.changed.notify_all();
    }

    fn acquire(self: &Arc<Self>) -> SlotGuard {
        let mut state = lock(&self.state);
        while state.running >= state.limit {
            state = self
                .changed
                .wait(state)
                .unwrap_or_else(|poisoned| poisoned.into_inner());
        }
        state.running += 1;
        drop(state);
        SlotGuard {
            scheduler: Arc::clone(self),
        }
    }

    fn release(&self) {
        let mut state = lock(&self.state);
        state.running = state.running.saturating_sub(1);
        drop(state);
        self.changed.notify_all();
    }
}

struct SlotGuard {
    scheduler: Arc<Scheduler>,
}

impl Drop for SlotGuard {
    fn drop(&mut self) {
        self.scheduler.release();
    }
}

// ---------------------------------------------------------------------------
// Task metadata
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum TargetKind {
    Sibling,
    InPlace,
    Custom,
}

#[derive(Debug, Clone)]
struct TaskMeta {
    target: TargetKind,
    in_place: bool,
    in_place_overwrite: bool,
    nested: bool,
    flatten: bool,
    /// The task failed for a missing or wrong password and is being retried
    /// with `-aos`.
    retry: bool,
    /// A worker has been spawned and has not taken the task yet.
    queued: bool,
    /// Whether the destination existed before this attempt created it. Read
    /// again at the start of every attempt, never at enqueue time.
    destination_existed: bool,
    /// Start the 7-Zip children at a below-normal priority.
    low_priority: bool,
    /// Recycle the top-level source archive after a successful extraction.
    delete_source: bool,
    compress: Option<ArchiveCompressRequest>,
}

struct TaskTable {
    tasks: Vec<TaskRuntime>,
    index: HashMap<String, usize>,
    meta: HashMap<String, TaskMeta>,
}

impl Default for TaskTable {
    fn default() -> Self {
        Self {
            tasks: Vec::new(),
            index: HashMap::new(),
            meta: HashMap::new(),
        }
    }
}

impl TaskTable {
    fn insert(&mut self, task: TaskRuntime, meta: TaskMeta) {
        let id = task.id.clone();
        let index = self.tasks.len();
        self.tasks.push(task);
        self.index.insert(id.clone(), index);
        self.meta.insert(id, meta);
    }

    fn rebuild_index(&mut self) {
        self.index = self
            .tasks
            .iter()
            .enumerate()
            .map(|(index, task)| (task.id.clone(), index))
            .collect();
    }
}

// ---------------------------------------------------------------------------
// The queue
// ---------------------------------------------------------------------------

#[cfg(test)]
type TestExecutor = Arc<dyn Fn(&mut TaskRuntime) -> ArchiveResult<()> + Send + Sync>;

struct QueueInner {
    emitter: EventEmitter,
    tasks: Mutex<TaskTable>,
    scheduler: Arc<Scheduler>,
    last_task_emit: Mutex<HashMap<String, Instant>>,
    #[cfg(test)]
    test_executor: Mutex<Option<TestExecutor>>,
}

pub struct ArchiveQueue {
    inner: Arc<QueueInner>,
}

impl ArchiveQueue {
    pub fn new(app: AppHandle) -> Self {
        Self {
            inner: Arc::new(QueueInner {
                emitter: event_emitter(app),
                tasks: Mutex::new(TaskTable::default()),
                // The settings are read again on every start; this value only
                // seeds the first scheduler.
                scheduler: Arc::new(Scheduler::new(concurrency_from_settings())),
                last_task_emit: Mutex::new(HashMap::new()),
                #[cfg(test)]
                test_executor: Mutex::new(None),
            }),
        }
    }

    /// The whole task list, oldest first.
    pub fn snapshot(&self) -> Vec<ArchiveTaskView> {
        let table = lock(&self.inner.tasks);
        let mut views: Vec<ArchiveTaskView> =
            table.tasks.iter().map(TaskRuntime::to_view).collect();
        views.sort_by_key(|view| view.created_at_ms);
        views
    }

    pub fn logs(&self, task_id: &str) -> ArchiveResult<Vec<ArchiveLogLine>> {
        let table = lock(&self.inner.tasks);
        let index = table.index.get(task_id).copied().ok_or_else(|| {
            ArchiveError::not_found(format!("No archive task with id {task_id}."))
        })?;
        Ok(table.tasks[index].logs.iter().cloned().collect())
    }

    pub fn enqueue_extract(
        &self,
        paths: Vec<String>,
        request: ArchiveExtractRequest,
    ) -> ArchiveResult<Vec<ArchiveTaskView>> {
        if paths.is_empty() {
            return Err(ArchiveError::invalid_input(
                "paths",
                "At least one archive path is required.",
            ));
        }

        let custom_destination = match &request.target {
            ArchiveExtractTarget::Custom { path } => {
                if paths.len() != 1 {
                    return Err(ArchiveError::invalid_input(
                        "paths",
                        "A custom destination accepts exactly one archive.",
                    ));
                }
                Some(validate_destination(path)?)
            }
            _ => None,
        };

        let settings = store::load().unwrap_or_else(|_| store::defaults());
        let nested = request.nested.unwrap_or(settings.nested_extraction);
        let flatten = request.flatten.unwrap_or(settings.flatten_single_subdir);

        let mut planned: Vec<(TaskRuntime, TaskMeta)> = Vec::with_capacity(paths.len());
        for raw in &paths {
            let input = validate_source(raw)?;
            let (destination, target, in_place, overwrite) = match &request.target {
                ArchiveExtractTarget::Sibling => (
                    targets::with_collision_suffix(&targets::extract_sibling_target(&input)),
                    TargetKind::Sibling,
                    false,
                    false,
                ),
                ArchiveExtractTarget::InPlace { overwrite } => (
                    targets::extract_in_place_target(&input),
                    TargetKind::InPlace,
                    true,
                    *overwrite,
                ),
                ArchiveExtractTarget::Custom { .. } => (
                    custom_destination
                        .clone()
                        .expect("a custom target was validated above"),
                    TargetKind::Custom,
                    false,
                    false,
                ),
            };

            let label = input
                .file_name()
                .map(|name| name.to_string_lossy().into_owned())
                .unwrap_or_else(|| input.display().to_string());
            let task = new_task(
                ArchiveTaskKind::Extract,
                label,
                vec![input.to_string_lossy().into_owned()],
                destination.to_string_lossy().into_owned(),
                None,
                None,
                None,
            );
            let meta = TaskMeta {
                target,
                in_place,
                in_place_overwrite: overwrite,
                nested,
                flatten,
                retry: false,
                queued: false,
                destination_existed: false,
                low_priority: settings.low_priority,
                delete_source: settings.delete_after_extract,
                compress: None,
            };
            planned.push((task, meta));
        }

        let mut views = Vec::with_capacity(planned.len());
        {
            let mut table = lock(&self.inner.tasks);
            for (task, meta) in planned {
                views.push(task.to_view());
                table.insert(task, meta);
            }
        }
        Ok(views)
    }

    pub fn enqueue_compress(
        &self,
        paths: Vec<String>,
        request: ArchiveCompressRequest,
    ) -> ArchiveResult<ArchiveTaskView> {
        if paths.is_empty() {
            return Err(ArchiveError::invalid_input(
                "paths",
                "At least one input path is required.",
            ));
        }

        let mut inputs = Vec::with_capacity(paths.len());
        for raw in &paths {
            inputs.push(validate_source(raw)?);
        }
        compress::validate(&request, &inputs)?;
        let output = compress::resolve_output(&request, &inputs)?;

        let label = output
            .file_name()
            .map(|name| name.to_string_lossy().into_owned())
            .or_else(|| {
                inputs
                    .first()
                    .and_then(|input| input.file_name())
                    .map(|name| name.to_string_lossy().into_owned())
            })
            .unwrap_or_else(|| "archive".to_string());
        let destination = output
            .parent()
            .map(|parent| parent.to_string_lossy().into_owned())
            .unwrap_or_default();
        let output_string = output.to_string_lossy().into_owned();
        let settings = store::load().unwrap_or_else(|_| store::defaults());

        let task = new_task(
            ArchiveTaskKind::Compress,
            label,
            paths,
            destination,
            Some(output_string),
            Some(request.format.clone()),
            request.password.clone(),
        );
        let meta = TaskMeta {
            target: TargetKind::Custom,
            in_place: false,
            in_place_overwrite: false,
            nested: false,
            flatten: false,
            retry: false,
            queued: false,
            destination_existed: false,
            low_priority: settings.low_priority,
            delete_source: false,
            compress: Some(request),
        };
        let view = task.to_view();
        lock(&self.inner.tasks).insert(task, meta);
        Ok(view)
    }

    pub fn set_destination(
        &self,
        task_id: &str,
        destination: String,
    ) -> ArchiveResult<ArchiveTaskView> {
        let destination = validate_destination(&destination)?;
        let view = {
            let mut table = lock(&self.inner.tasks);
            let index = table.index.get(task_id).copied().ok_or_else(|| {
                ArchiveError::not_found(format!("No archive task with id {task_id}."))
            })?;
            let task = &mut table.tasks[index];
            if task.kind != ArchiveTaskKind::Extract {
                return Err(ArchiveError::invalid_input(
                    "taskId",
                    "Only extraction tasks have a destination.",
                ));
            }
            if task.status == ArchiveTaskStatus::Running {
                return Err(ArchiveError::new(
                    ArchiveErrorCode::Busy,
                    "A running task's destination cannot be changed.",
                ));
            }
            task.destination = destination.to_string_lossy().into_owned();
            let view = task.to_view();
            if let Some(meta) = table.meta.get_mut(task_id) {
                // An explicit destination is no longer a sibling folder: its
                // collision policy now depends on whether it already exists.
                meta.target = TargetKind::Custom;
                meta.in_place = false;
                meta.destination_existed = false;
            }
            view
        };
        self.inner.emit_task(view.clone(), true);
        Ok(view)
    }

    pub fn set_password(&self, task_id: &str, password: String) -> ArchiveResult<()> {
        let view = {
            let mut table = lock(&self.inner.tasks);
            let index = table.index.get(task_id).copied().ok_or_else(|| {
                ArchiveError::not_found(format!("No archive task with id {task_id}."))
            })?;
            let task = &mut table.tasks[index];
            match task.status {
                ArchiveTaskStatus::Pending | ArchiveTaskStatus::Failed => {}
                ArchiveTaskStatus::Running => {
                    return Err(ArchiveError::new(
                        ArchiveErrorCode::Busy,
                        "A running task's password cannot be changed.",
                    ));
                }
                ArchiveTaskStatus::Succeeded | ArchiveTaskStatus::Cancelled => {
                    return Err(ArchiveError::invalid_input(
                        "status",
                        "Only a pending or failed task can take a new password.",
                    ));
                }
            }
            task.password = Some(password.clone());
            task.status = ArchiveTaskStatus::Pending;
            task.progress = 0.0;
            task.current_progress = 0.0;
            task.current_file = None;
            task.depth = 0;
            task.error_code = None;
            task.error_message = None;
            task.started_at_ms = None;
            task.finished_at_ms = None;
            let view = task.to_view();
            if let Some(meta) = table.meta.get_mut(task_id) {
                meta.retry = true;
                if let Some(request) = meta.compress.as_mut() {
                    request.password = Some(password);
                }
            }
            view
        };
        self.inner.emit_task(view, true);
        Ok(())
    }

    pub fn start(&self, task_ids: Vec<String>) -> ArchiveResult<()> {
        if task_ids.is_empty() {
            return Ok(());
        }

        let launches = {
            let mut table = lock(&self.inner.tasks);
            let mut accepted: Vec<(String, bool)> = Vec::with_capacity(task_ids.len());
            for task_id in &task_ids {
                let index = table.index.get(task_id).copied().ok_or_else(|| {
                    ArchiveError::not_found(format!("No archive task with id {task_id}."))
                })?;
                let task = &table.tasks[index];
                let password_retry = task.status == ArchiveTaskStatus::Failed
                    && task.error_code == Some(ArchiveErrorCode::PasswordRequired);
                if task.status != ArchiveTaskStatus::Pending && !password_retry {
                    return Err(ArchiveError::invalid_input(
                        "status",
                        "Only pending tasks or a password retry can start.",
                    ));
                }
                accepted.push((task_id.clone(), password_retry));
            }

            let mut launches = Vec::with_capacity(accepted.len());
            for (task_id, password_retry) in accepted {
                let Some(meta) = table.meta.get_mut(&task_id) else {
                    continue;
                };
                if meta.queued {
                    continue;
                }
                meta.queued = true;
                if password_retry {
                    meta.retry = true;
                }
                launches.push(task_id);
            }
            launches
        };

        self.inner.scheduler.set_limit(concurrency_from_settings());

        for task_id in launches {
            let inner = Arc::clone(&self.inner);
            let label_id = task_id.clone();
            let spawned = std::thread::Builder::new()
                .name(format!("archive-task-{task_id}"))
                .spawn(move || run_worker(inner, task_id));
            if let Err(error) = spawned {
                log::warn!("archive_task_thread_spawn_failed task_id={label_id} error={error}");
                self.inner.fail_before_start(&label_id, error);
            }
        }
        Ok(())
    }

    pub fn cancel(&self, task_id: &str) -> ArchiveResult<()> {
        enum Outcome {
            Running,
            Cancelled(ArchiveTaskView),
        }
        let outcome = {
            let mut table = lock(&self.inner.tasks);
            let index = table.index.get(task_id).copied().ok_or_else(|| {
                ArchiveError::not_found(format!("No archive task with id {task_id}."))
            })?;
            let task = &mut table.tasks[index];
            match task.status {
                ArchiveTaskStatus::Running => {
                    task.cancel.store(true, Ordering::SeqCst);
                    Outcome::Running
                }
                ArchiveTaskStatus::Pending => {
                    task.cancel.store(true, Ordering::SeqCst);
                    task.status = ArchiveTaskStatus::Cancelled;
                    task.finished_at_ms = Some(now_ms());
                    Outcome::Cancelled(task.to_view())
                }
                _ => {
                    return Err(ArchiveError::invalid_input(
                        "status",
                        "Only a pending or running task can be cancelled.",
                    ));
                }
            }
        };

        match outcome {
            Outcome::Running => {
                self.inner
                    .append_log(task_id, ArchiveLogLevel::Info, "Cancellation requested.");
            }
            Outcome::Cancelled(view) => {
                self.inner.emit_task(view, true);
            }
        }
        Ok(())
    }

    pub fn remove(&self, task_id: &str) -> ArchiveResult<()> {
        {
            let mut table = lock(&self.inner.tasks);
            let index = table.index.get(task_id).copied().ok_or_else(|| {
                ArchiveError::not_found(format!("No archive task with id {task_id}."))
            })?;
            if table.tasks[index].status == ArchiveTaskStatus::Running {
                return Err(ArchiveError::new(
                    ArchiveErrorCode::Busy,
                    "A running task cannot be removed.",
                ));
            }
            let removed = table.tasks.remove(index);
            table.meta.remove(&removed.id);
            table.rebuild_index();
        }
        lock(&self.inner.last_task_emit).remove(task_id);
        Ok(())
    }

    pub fn clear(&self, finished_only: bool) -> ArchiveResult<()> {
        let keep: HashSet<String> = {
            let mut table = lock(&self.inner.tasks);
            if finished_only {
                table.tasks.retain(|task| {
                    !matches!(
                        task.status,
                        ArchiveTaskStatus::Succeeded
                            | ArchiveTaskStatus::Failed
                            | ArchiveTaskStatus::Cancelled
                    )
                });
            } else {
                // A running task owns a live child process; it stays until it
                // ends.
                table
                    .tasks
                    .retain(|task| task.status == ArchiveTaskStatus::Running);
            }
            table.rebuild_index();
            let remaining: HashSet<String> =
                table.tasks.iter().map(|task| task.id.clone()).collect();
            table.meta.retain(|id, _| remaining.contains(id));
            remaining
        };
        lock(&self.inner.last_task_emit).retain(|id, _| keep.contains(id));
        Ok(())
    }

    /// Best-effort stop of every running child, used on app exit.
    pub fn cancel_all(&self) {
        let table = lock(&self.inner.tasks);
        for task in &table.tasks {
            let queued = table
                .meta
                .get(&task.id)
                .map(|meta| meta.queued)
                .unwrap_or(false);
            if task.status == ArchiveTaskStatus::Running
                || (task.status == ArchiveTaskStatus::Pending && queued)
            {
                task.cancel.store(true, Ordering::SeqCst);
            }
        }
    }

    #[cfg(test)]
    fn for_test() -> Self {
        Self {
            inner: Arc::new(QueueInner {
                emitter: EventEmitter::Discard,
                tasks: Mutex::new(TaskTable::default()),
                scheduler: Arc::new(Scheduler::new(DEFAULT_CONCURRENCY)),
                last_task_emit: Mutex::new(HashMap::new()),
                test_executor: Mutex::new(None),
            }),
        }
    }

    #[cfg(test)]
    fn set_test_executor(&self, executor: Option<TestExecutor>) {
        *lock(&self.inner.test_executor) = executor;
    }
}

// ---------------------------------------------------------------------------
// QueueInner: events, logs and the worker body
// ---------------------------------------------------------------------------

impl QueueInner {
    /// Emit a whole task snapshot. Non-forced calls are dropped when the same
    /// task emitted within the batching window; terminal states are forced so
    /// the page cannot miss the end of a run.
    fn emit_task(&self, view: ArchiveTaskView, force: bool) {
        let now = Instant::now();
        {
            let mut last = lock(&self.last_task_emit);
            if !force {
                if let Some(previous) = last.get(&view.id) {
                    if now.saturating_duration_since(*previous) < TASK_EVENT_WINDOW {
                        return;
                    }
                }
            }
            last.insert(view.id.clone(), now);
        }
        self.emitter.emit(EVENT_TASK, view);
    }

    fn append_log(&self, task_id: &str, level: ArchiveLogLevel, message: impl Into<String>) {
        let line = {
            let mut table = lock(&self.tasks);
            let Some(index) = table.index.get(task_id).copied() else {
                return;
            };
            let task = &mut table.tasks[index];
            task.seq += 1;
            let line = ArchiveLogLine {
                task_id: task_id.to_string(),
                seq: task.seq,
                level,
                message: message.into(),
                at_ms: now_ms(),
            };
            task.logs.push_back(line.clone());
            while task.logs.len() > LOG_LIMIT {
                task.logs.pop_front();
            }
            line
        };
        self.emitter.emit(EVENT_LOG, line);
    }

    /// Copy the progress and depth an extraction reported back into the shared
    /// record, then emit the coalesced task event.
    fn update_from_view(&self, view: &ArchiveTaskView) {
        let current = {
            let mut table = lock(&self.tasks);
            let Some(index) = table.index.get(&view.id).copied() else {
                return;
            };
            let task = &mut table.tasks[index];
            task.progress = view.progress;
            task.current_progress = view.current_progress;
            task.current_file = view.current_file.clone();
            task.depth = view.depth;
            task.to_view()
        };
        self.emit_task(current, false);
    }

    fn fail_before_start(&self, task_id: &str, error: std::io::Error) {
        let view = {
            let mut table = lock(&self.tasks);
            let Some(index) = table.index.get(task_id).copied() else {
                return;
            };
            let task = &mut table.tasks[index];
            task.status = ArchiveTaskStatus::Failed;
            task.error_code = Some(ArchiveErrorCode::Internal);
            task.error_message = Some(format!("The task thread could not be started: {error}"));
            task.finished_at_ms = Some(now_ms());
            let view = task.to_view();
            if let Some(meta) = table.meta.get_mut(task_id) {
                meta.queued = false;
            }
            view
        };
        self.emit_task(view, true);
    }

    fn execute(self: &Arc<Self>, task: &mut TaskRuntime, meta: &TaskMeta) -> ArchiveResult<()> {
        #[cfg(test)]
        if let Some(executor) = lock(&self.test_executor).as_ref().cloned() {
            return executor(task);
        }

        let exe = resolve_7zip()?;
        match task.kind {
            ArchiveTaskKind::Extract => {
                let options = ArchiveExtractOptions {
                    nested: meta.nested,
                    flatten: meta.flatten,
                    in_place: meta.in_place,
                    collision: collision_for(meta),
                    low_priority: meta.low_priority,
                };
                let task_view = Arc::clone(self);
                let task_sink = move |view: &ArchiveTaskView| task_view.update_from_view(view);
                let log_sink = |line: &ArchiveLogLine| {
                    self.append_log(&line.task_id, line.level, &line.message);
                };
                let sink = TaskSink {
                    task: &task_sink,
                    log: &log_sink,
                };
                extract::run(&exe, task, &options, sink)
            }
            ArchiveTaskKind::Compress => {
                let request = meta
                    .compress
                    .as_ref()
                    .ok_or_else(|| ArchiveError::internal("The compression request is missing."))?;
                let output =
                    task.output.as_ref().map(PathBuf::from).ok_or_else(|| {
                        ArchiveError::internal("The compression output is missing.")
                    })?;
                let inputs: Vec<PathBuf> = task.inputs.iter().map(PathBuf::from).collect();
                let args = compress::build_args(request, &output, &inputs)?;
                let cwd = compress::workdir(&inputs);

                let cancel = Arc::clone(&task.cancel);
                let sink = Arc::clone(self);
                let mut on_update = |update: proc::ProcUpdate<'_>| match update {
                    proc::ProcUpdate::Progress(percent) => {
                        let clamped = percent.clamp(0.0, 100.0);
                        task.progress = clamped;
                        task.current_progress = clamped;
                        sink.update_from_view(&task.to_view());
                    }
                    proc::ProcUpdate::Stdout(line) => {
                        let line = line.trim();
                        if line.is_empty()
                            || line.starts_with("ERROR")
                            || line.starts_with("WARNING")
                        {
                            return;
                        }
                        task.current_file = Some(line.to_string());
                        sink.update_from_view(&task.to_view());
                    }
                    proc::ProcUpdate::Stderr(_) => {}
                };

                let outcome = proc::run(
                    &exe,
                    &args,
                    Some(&cwd),
                    cancel.as_ref(),
                    meta.low_priority,
                    &mut on_update,
                )?;
                if cancel.load(Ordering::SeqCst) {
                    return Err(cancelled_error());
                }
                match extract::classify_failure(&outcome, task.password.as_deref()) {
                    Some(error) => Err(error),
                    None => Ok(()),
                }
            }
        }
    }

    fn finish(
        &self,
        task_id: &str,
        task: &TaskRuntime,
        meta: &TaskMeta,
        result: ArchiveResult<()>,
    ) {
        let mut rollback: Option<PathBuf> = None;
        let mut delete_output: Option<PathBuf> = None;
        let mut recycle_source: Option<PathBuf> = None;
        let (view, level, message) = {
            let mut table = lock(&self.tasks);
            let Some(index) = table.index.get(task_id).copied() else {
                return;
            };
            let record = &mut table.tasks[index];
            record.progress = task.progress;
            record.current_progress = task.current_progress;
            record.current_file = task.current_file.clone();
            record.depth = task.depth;

            match result {
                Ok(()) if !record.cancel.load(Ordering::SeqCst) => {
                    record.status = ArchiveTaskStatus::Succeeded;
                    record.progress = 100.0;
                    record.current_progress = 100.0;
                    record.current_file = None;
                    record.finished_at_ms = Some(now_ms());
                    if record.kind == ArchiveTaskKind::Extract && meta.delete_source {
                        recycle_source = record.inputs.first().map(PathBuf::from);
                    }
                    record.password = None;
                    record.needs_password = false;
                    record.error_code = None;
                    record.error_message = None;
                    (
                        record.to_view(),
                        ArchiveLogLevel::Success,
                        "The task finished successfully.".to_string(),
                    )
                }
                Ok(()) => {
                    record.status = ArchiveTaskStatus::Cancelled;
                    record.finished_at_ms = Some(now_ms());
                    record.error_code = None;
                    record.error_message = None;
                    if record.kind == ArchiveTaskKind::Compress {
                        delete_output = record.output.clone().map(PathBuf::from);
                    }
                    if rollback_allowed(record.kind, meta, record.depth, false) {
                        rollback = Some(PathBuf::from(&record.destination));
                    }
                    (
                        record.to_view(),
                        ArchiveLogLevel::Error,
                        "The task was cancelled.".to_string(),
                    )
                }
                Err(error) => {
                    let cancelled = error.code == ArchiveErrorCode::Cancelled
                        || record.cancel.load(Ordering::SeqCst);
                    record.finished_at_ms = Some(now_ms());
                    if cancelled {
                        record.status = ArchiveTaskStatus::Cancelled;
                        record.error_code = None;
                        record.error_message = None;
                        if record.kind == ArchiveTaskKind::Compress {
                            delete_output = record.output.clone().map(PathBuf::from);
                        }
                        if rollback_allowed(record.kind, meta, record.depth, false) {
                            rollback = Some(PathBuf::from(&record.destination));
                        }
                        (
                            record.to_view(),
                            ArchiveLogLevel::Error,
                            "The task was cancelled.".to_string(),
                        )
                    } else {
                        let password_failure = matches!(
                            error.code,
                            ArchiveErrorCode::PasswordRequired | ArchiveErrorCode::WrongPassword
                        );
                        record.status = ArchiveTaskStatus::Failed;
                        record.error_code = Some(error.code);
                        record.error_message = Some(error_summary(&error));
                        if password_failure {
                            record.needs_password = true;
                        }
                        if rollback_allowed(record.kind, meta, record.depth, password_failure) {
                            rollback = Some(PathBuf::from(&record.destination));
                        }
                        let message = error_summary(&error);
                        (record.to_view(), ArchiveLogLevel::Error, message)
                    }
                }
            }
        };

        self.append_log(task_id, level, message);
        self.emit_task(view, true);

        if let Some(destination) = rollback {
            match trash::move_to_trash(&destination) {
                Ok(()) => self.append_log(
                    task_id,
                    ArchiveLogLevel::Info,
                    format!(
                        "Rolled the new destination back to the recycle bin: {}.",
                        destination.display()
                    ),
                ),
                Err(error) => self.append_log(
                    task_id,
                    ArchiveLogLevel::Error,
                    format!("The destination could not be rolled back: {error}"),
                ),
            }
        }
        if let Some(output) = delete_output {
            match trash::move_to_trash(&output) {
                Ok(()) => self.append_log(
                    task_id,
                    ArchiveLogLevel::Info,
                    format!(
                        "Moved the unfinished archive to the recycle bin: {}.",
                        output.display()
                    ),
                ),
                Err(error) => self.append_log(
                    task_id,
                    ArchiveLogLevel::Error,
                    format!("The unfinished archive could not be removed: {error}"),
                ),
            }
        }
        if let Some(source) = recycle_source {
            match trash::move_to_trash(&source) {
                Ok(()) => self.append_log(
                    task_id,
                    ArchiveLogLevel::Info,
                    format!(
                        "Moved the source archive to the recycle bin: {}.",
                        source.display()
                    ),
                ),
                Err(error) => self.append_log(
                    task_id,
                    ArchiveLogLevel::Error,
                    format!("The source archive could not be removed: {error}"),
                ),
            }
        }
    }
}

fn run_worker(inner: Arc<QueueInner>, task_id: String) {
    let _slot = inner.scheduler.acquire();

    let prepared = {
        let mut table = lock(&inner.tasks);
        let Some(index) = table.index.get(&task_id).copied() else {
            return;
        };
        let password_retry = table.tasks[index].status == ArchiveTaskStatus::Failed
            && table.tasks[index].error_code == Some(ArchiveErrorCode::PasswordRequired);
        let ready = table.tasks[index].status == ArchiveTaskStatus::Pending || password_retry;
        if !ready {
            if let Some(meta) = table.meta.get_mut(&task_id) {
                meta.queued = false;
            }
            return;
        }

        let cancelled = table.tasks[index].cancel.load(Ordering::SeqCst);
        let task = &mut table.tasks[index];
        if cancelled {
            task.status = ArchiveTaskStatus::Cancelled;
            task.finished_at_ms = Some(now_ms());
        } else {
            task.status = ArchiveTaskStatus::Running;
            task.started_at_ms = Some(now_ms());
            task.finished_at_ms = None;
            task.progress = 0.0;
            task.current_progress = 0.0;
            task.current_file = None;
            task.depth = 0;
            task.needs_password = false;
            task.error_code = None;
            task.error_message = None;
        }
        let view = task.to_view();
        if let Some(meta) = table.meta.get_mut(&task_id) {
            meta.queued = false;
        }
        (view, cancelled)
    };

    let (view, was_cancelled) = prepared;
    inner.emit_task(view, true);
    if was_cancelled {
        return;
    }

    let (mut task, meta) = {
        let table = lock(&inner.tasks);
        let Some(index) = table.index.get(&task_id).copied() else {
            return;
        };
        (
            table.tasks[index].clone(),
            table.meta.get(&task_id).cloned(),
        )
    };
    let Some(mut meta) = meta else {
        return;
    };
    inner.append_log(&task_id, ArchiveLogLevel::Info, "Task started.");

    if task.kind == ArchiveTaskKind::Extract {
        let destination = PathBuf::from(&task.destination);
        let existed = destination.exists();
        meta.destination_existed = existed;
        {
            let mut table = lock(&inner.tasks);
            if let Some(record_meta) = table.meta.get_mut(&task_id) {
                record_meta.destination_existed = existed;
            }
        }
        if !existed {
            if let Err(error) = std::fs::create_dir_all(&destination) {
                log::warn!(
                    "archive_task_destination_create_failed path={} error={error}",
                    destination.display()
                );
                let failure = ArchiveError::io(format!(
                    "The destination folder could not be created: {error}"
                ));
                inner.finish(&task_id, &task, &meta, Err(failure));
                return;
            }
        }
    }

    if task.cancel.load(Ordering::SeqCst) {
        inner.finish(&task_id, &task, &meta, Err(cancelled_error()));
        return;
    }

    let result = inner.execute(&mut task, &meta);
    inner.finish(&task_id, &task, &meta, result);
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

#[cfg(not(test))]
fn event_emitter(app: AppHandle) -> EventEmitter {
    EventEmitter::App(app)
}

#[cfg(test)]
fn event_emitter(app: AppHandle) -> EventEmitter {
    // A unit-test binary has no Tauri runtime to emit to.
    let _ = app;
    EventEmitter::Discard
}

fn new_task(
    kind: ArchiveTaskKind,
    label: String,
    inputs: Vec<String>,
    destination: String,
    output: Option<String>,
    format: Option<String>,
    password: Option<String>,
) -> TaskRuntime {
    TaskRuntime {
        id: Uuid::new_v4().to_string(),
        kind,
        status: ArchiveTaskStatus::Pending,
        label,
        inputs,
        destination,
        output,
        format,
        progress: 0.0,
        current_progress: 0.0,
        current_file: None,
        depth: 0,
        needs_password: false,
        error_code: None,
        error_message: None,
        created_at_ms: now_ms(),
        started_at_ms: None,
        finished_at_ms: None,
        password,
        cancel: Arc::new(AtomicBool::new(false)),
        logs: VecDeque::new(),
        seq: 0,
    }
}

fn collision_for(meta: &TaskMeta) -> ArchiveCollision {
    if meta.retry {
        return ArchiveCollision::Skip;
    }
    match meta.target {
        TargetKind::Sibling => ArchiveCollision::Overwrite,
        TargetKind::InPlace => {
            if meta.in_place_overwrite {
                ArchiveCollision::Overwrite
            } else {
                ArchiveCollision::Rename
            }
        }
        TargetKind::Custom => {
            if meta.destination_existed {
                ArchiveCollision::Rename
            } else {
                ArchiveCollision::Overwrite
            }
        }
    }
}

/// Whether a finished attempt may delete its destination.
///
/// Only a destination this attempt created is removable; an in-place target, an
/// existing custom target and a failure during the nested stage keep their
/// half-written output so no user file can be mistaken for this run's product.
fn rollback_allowed(
    kind: ArchiveTaskKind,
    meta: &TaskMeta,
    depth: u32,
    password_failure: bool,
) -> bool {
    kind == ArchiveTaskKind::Extract
        && !password_failure
        && !meta.in_place
        && !meta.destination_existed
        && depth <= 1
}

fn error_summary(error: &ArchiveError) -> String {
    if let Some(detail) = &error.detail {
        if let Some(stderr) = detail.get("stderr").and_then(|value| value.as_str()) {
            let trimmed = stderr.trim();
            if !trimmed.is_empty() {
                return trimmed.to_string();
            }
        }
        if let Some(text) = detail.as_str() {
            let trimmed = text.trim();
            if !trimmed.is_empty() {
                return trimmed.to_string();
            }
        }
    }
    error.message.clone()
}

fn resolve_7zip() -> ArchiveResult<PathBuf> {
    let settings = store::load().unwrap_or_else(|_| store::defaults());
    let status = detect::detect(settings.tool_path.as_deref())?;
    match status.path {
        Some(path) if status.minimum_ok => Ok(PathBuf::from(path)),
        Some(path) => Err(ArchiveError::new(
            ArchiveErrorCode::ToolUnavailable,
            format!("The 7-Zip at {path} is older than the minimum version."),
        )),
        None => Err(ArchiveError::new(
            ArchiveErrorCode::ToolMissing,
            "7-Zip was not found. Install it or set its path in the archive settings.",
        )),
    }
}

fn concurrency_from_settings() -> usize {
    store::load()
        .map(|settings| settings.concurrency as usize)
        .unwrap_or(DEFAULT_CONCURRENCY)
        .clamp(1, 4)
}

fn validate_source(raw: &str) -> ArchiveResult<PathBuf> {
    if raw.trim().is_empty() {
        return Err(ArchiveError::invalid_input("path", "The path is empty."));
    }
    let path = PathBuf::from(raw);
    if !path.is_absolute() {
        return Err(ArchiveError::invalid_input(
            "path",
            format!("The path must be absolute: {raw}"),
        ));
    }
    if !path.exists() {
        return Err(ArchiveError::not_found(format!(
            "The path does not exist: {raw}"
        )));
    }
    Ok(path)
}

fn validate_destination(raw: &str) -> ArchiveResult<PathBuf> {
    if raw.trim().is_empty() {
        return Err(ArchiveError::invalid_input(
            "destination",
            "The destination is empty.",
        ));
    }
    let path = PathBuf::from(raw);
    if !path.is_absolute() {
        return Err(ArchiveError::invalid_input(
            "destination",
            "The destination must be absolute.",
        ));
    }
    if path.exists() && !path.is_dir() {
        return Err(ArchiveError::invalid_input(
            "destination",
            "The destination is not a folder.",
        ));
    }
    Ok(path)
}

fn cancelled_error() -> ArchiveError {
    ArchiveError::new(ArchiveErrorCode::Cancelled, "The task was cancelled.")
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|elapsed| elapsed.as_millis() as u64)
        .unwrap_or_default()
}

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use std::path::Path;
    use std::sync::atomic::AtomicUsize;

    struct TempDir(PathBuf);

    impl TempDir {
        fn new() -> Self {
            let path = std::env::temp_dir().join(format!("wh-archive-queue-{}", Uuid::new_v4()));
            fs::create_dir_all(&path).expect("create temp dir");
            Self(path)
        }

        fn path(&self) -> &Path {
            &self.0
        }

        fn file(&self, name: &str) -> PathBuf {
            let path = self.path().join(name);
            fs::write(&path, b"x").expect("write temp file");
            path
        }
    }

    impl Drop for TempDir {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    fn extract_request(target: ArchiveExtractTarget) -> ArchiveExtractRequest {
        ArchiveExtractRequest {
            target,
            nested: None,
            flatten: None,
        }
    }

    fn wait_for_status(queue: &ArchiveQueue, task_id: &str, status: ArchiveTaskStatus) {
        let deadline = Instant::now() + Duration::from_secs(5);
        loop {
            let snapshot = queue.snapshot();
            let task = snapshot.iter().find(|task| task.id == task_id);
            match task {
                Some(task) if task.status == status => return,
                Some(task) if Instant::now() > deadline => {
                    panic!(
                        "task {task_id} did not reach {status:?}; last was {:?}",
                        task.status
                    )
                }
                None if Instant::now() > deadline => panic!("task {task_id} disappeared"),
                _ => std::thread::sleep(Duration::from_millis(10)),
            }
        }
    }

    #[test]
    fn sibling_tasks_use_a_free_sibling_folder() {
        let temp = TempDir::new();
        let archive = temp.file("a.zip");
        fs::create_dir_all(temp.path().join("a")).unwrap();
        let queue = ArchiveQueue::for_test();

        let views = queue
            .enqueue_extract(
                vec![archive.to_string_lossy().into_owned()],
                extract_request(ArchiveExtractTarget::Sibling),
            )
            .unwrap();

        assert_eq!(views.len(), 1);
        assert_eq!(views[0].status, ArchiveTaskStatus::Pending);
        assert_eq!(views[0].depth, 0);
        assert!(views[0].destination.ends_with("a (1)"));
        assert_eq!(queue.snapshot().len(), 1);
    }

    #[test]
    fn in_place_tasks_target_the_archive_folder() {
        let temp = TempDir::new();
        let archive = temp.file("a.zip");
        let queue = ArchiveQueue::for_test();

        let views = queue
            .enqueue_extract(
                vec![archive.to_string_lossy().into_owned()],
                extract_request(ArchiveExtractTarget::InPlace { overwrite: false }),
            )
            .unwrap();

        assert_eq!(
            PathBuf::from(&views[0].destination),
            temp.path().to_path_buf()
        );
    }

    #[test]
    fn a_custom_target_accepts_exactly_one_archive() {
        let temp = TempDir::new();
        let first = temp.file("a.zip");
        let second = temp.file("b.zip");
        let queue = ArchiveQueue::for_test();

        let error = queue
            .enqueue_extract(
                vec![
                    first.to_string_lossy().into_owned(),
                    second.to_string_lossy().into_owned(),
                ],
                extract_request(ArchiveExtractTarget::Custom {
                    path: temp.path().join("out").to_string_lossy().into_owned(),
                }),
            )
            .unwrap_err();

        assert_eq!(error.code, ArchiveErrorCode::InvalidInput);
        assert!(queue.snapshot().is_empty());
    }

    #[test]
    fn relative_and_missing_paths_are_rejected() {
        let queue = ArchiveQueue::for_test();
        let relative = queue
            .enqueue_extract(
                vec!["relative.zip".to_string()],
                extract_request(ArchiveExtractTarget::Sibling),
            )
            .unwrap_err();
        assert_eq!(relative.code, ArchiveErrorCode::InvalidInput);

        let missing = queue
            .enqueue_extract(
                vec![std::env::temp_dir()
                    .join(format!("wh-archive-missing-{}.zip", Uuid::new_v4()))
                    .to_string_lossy()
                    .into_owned()],
                extract_request(ArchiveExtractTarget::Sibling),
            )
            .unwrap_err();
        assert_eq!(missing.code, ArchiveErrorCode::NotFound);
        assert!(queue.snapshot().is_empty());
    }

    #[test]
    fn set_destination_turns_a_task_into_a_custom_target() {
        let temp = TempDir::new();
        let archive = temp.file("a.zip");
        let queue = ArchiveQueue::for_test();
        let view = queue
            .enqueue_extract(
                vec![archive.to_string_lossy().into_owned()],
                extract_request(ArchiveExtractTarget::Sibling),
            )
            .unwrap()
            .remove(0);
        let chosen = temp.path().join("chosen");

        let updated = queue
            .set_destination(&view.id, chosen.to_string_lossy().into_owned())
            .unwrap();

        assert_eq!(PathBuf::from(&updated.destination), chosen);
        let table = lock(&queue.inner.tasks);
        assert_eq!(table.meta[&view.id].target, TargetKind::Custom);
        assert!(!table.meta[&view.id].in_place);
    }

    #[test]
    fn set_destination_rejects_relative_paths() {
        let temp = TempDir::new();
        let archive = temp.file("a.zip");
        let queue = ArchiveQueue::for_test();
        let view = queue
            .enqueue_extract(
                vec![archive.to_string_lossy().into_owned()],
                extract_request(ArchiveExtractTarget::Sibling),
            )
            .unwrap()
            .remove(0);

        let error = queue
            .set_destination(&view.id, "relative".to_string())
            .unwrap_err();
        assert_eq!(error.code, ArchiveErrorCode::InvalidInput);
    }

    #[test]
    fn a_password_failure_can_be_retried() {
        let temp = TempDir::new();
        let archive = temp.file("a.zip");
        let queue = ArchiveQueue::for_test();
        queue.set_test_executor(Some(Arc::new(|_task: &mut TaskRuntime| {
            Err(ArchiveError::new(
                ArchiveErrorCode::PasswordRequired,
                "The archive is encrypted.",
            ))
        })));
        let view = queue
            .enqueue_extract(
                vec![archive.to_string_lossy().into_owned()],
                extract_request(ArchiveExtractTarget::Sibling),
            )
            .unwrap()
            .remove(0);

        queue.start(vec![view.id.clone()]).unwrap();
        wait_for_status(&queue, &view.id, ArchiveTaskStatus::Failed);

        let failed = queue.snapshot().into_iter().next().unwrap();
        assert_eq!(failed.error_code, Some(ArchiveErrorCode::PasswordRequired));
        assert!(failed.needs_password);
        assert!(!lock(&queue.inner.tasks).meta[&view.id].retry);

        queue.set_test_executor(Some(Arc::new(|_task: &mut TaskRuntime| Ok(()))));
        queue.set_password(&view.id, "secret".to_string()).unwrap();
        assert!(lock(&queue.inner.tasks).meta[&view.id].retry);
        assert_eq!(
            queue.snapshot().into_iter().next().unwrap().status,
            ArchiveTaskStatus::Pending
        );

        queue.start(vec![view.id.clone()]).unwrap();
        wait_for_status(&queue, &view.id, ArchiveTaskStatus::Succeeded);

        let table = lock(&queue.inner.tasks);
        let record = &table.tasks[table.index[&view.id]];
        assert!(record.password.is_none());
        assert_eq!(record.progress, 100.0);
    }

    #[test]
    fn the_scheduler_runs_at_most_two_tasks_at_once() {
        let temp = TempDir::new();
        let queue = ArchiveQueue::for_test();
        let active = Arc::new(AtomicUsize::new(0));
        let max_active = Arc::new(AtomicUsize::new(0));
        let (active_ref, max_ref) = (Arc::clone(&active), Arc::clone(&max_active));
        queue.set_test_executor(Some(Arc::new(move |_task: &mut TaskRuntime| {
            let current = active_ref.fetch_add(1, Ordering::SeqCst) + 1;
            max_ref.fetch_max(current, Ordering::SeqCst);
            std::thread::sleep(Duration::from_millis(60));
            active_ref.fetch_sub(1, Ordering::SeqCst);
            Ok(())
        })));

        let mut ids = Vec::new();
        for index in 0..4 {
            let archive = temp.file(&format!("{index}.zip"));
            ids.extend(
                queue
                    .enqueue_extract(
                        vec![archive.to_string_lossy().into_owned()],
                        extract_request(ArchiveExtractTarget::Sibling),
                    )
                    .unwrap()
                    .into_iter()
                    .map(|view| view.id),
            );
        }

        queue.start(ids.clone()).unwrap();
        for id in &ids {
            wait_for_status(&queue, id, ArchiveTaskStatus::Succeeded);
        }
        assert!(
            max_active.load(Ordering::SeqCst) <= 2,
            "ran {} tasks at once",
            max_active.load(Ordering::SeqCst)
        );
    }

    #[test]
    fn a_queued_task_can_be_cancelled_before_it_starts() {
        let temp = TempDir::new();
        let queue = ArchiveQueue::for_test();
        queue.set_test_executor(Some(Arc::new(|_task: &mut TaskRuntime| {
            // Hold the slot long enough for the test to observe a saturated
            // scheduler before it cancels the remaining queued task.
            std::thread::sleep(Duration::from_millis(1000));
            Ok(())
        })));

        let mut ids = Vec::new();
        for index in 0..3 {
            let archive = temp.file(&format!("{index}.zip"));
            ids.extend(
                queue
                    .enqueue_extract(
                        vec![archive.to_string_lossy().into_owned()],
                        extract_request(ArchiveExtractTarget::Sibling),
                    )
                    .unwrap()
                    .into_iter()
                    .map(|view| view.id),
            );
        }

        queue.start(ids.clone()).unwrap();

        // Wait until both concurrency slots are taken. A task still pending at
        // that point cannot be picked up until a running task finishes, so the
        // snapshot-to-cancel window no longer races with the worker.
        let deadline = Instant::now() + Duration::from_secs(5);
        loop {
            let running = queue
                .snapshot()
                .iter()
                .filter(|task| task.status == ArchiveTaskStatus::Running)
                .count();
            if running >= 2 {
                break;
            }
            assert!(
                Instant::now() < deadline,
                "the concurrency limit was not reached"
            );
            std::thread::sleep(Duration::from_millis(10));
        }

        let pending = queue
            .snapshot()
            .into_iter()
            .find(|task| task.status == ArchiveTaskStatus::Pending)
            .expect("one task should still be queued")
            .id;

        queue.cancel(&pending).unwrap();
        let cancelled = queue
            .snapshot()
            .into_iter()
            .find(|task| task.id == pending)
            .unwrap();
        assert_eq!(cancelled.status, ArchiveTaskStatus::Cancelled);

        for id in ids.iter().filter(|id| **id != pending) {
            wait_for_status(&queue, id, ArchiveTaskStatus::Succeeded);
        }
    }

    #[test]
    fn remove_and_clear_drop_finished_tasks() {
        let temp = TempDir::new();
        let queue = ArchiveQueue::for_test();
        let first = temp.file("a.zip");
        let second = temp.file("b.zip");
        let views = queue
            .enqueue_extract(
                vec![
                    first.to_string_lossy().into_owned(),
                    second.to_string_lossy().into_owned(),
                ],
                extract_request(ArchiveExtractTarget::Sibling),
            )
            .unwrap();
        assert_eq!(views.len(), 2);

        queue.remove(&views[0].id).unwrap();
        assert_eq!(queue.snapshot().len(), 1);

        queue.clear(false).unwrap();
        assert!(queue.snapshot().is_empty());
    }

    #[test]
    fn clearing_finished_tasks_keeps_pending_ones() {
        let temp = TempDir::new();
        let first = temp.file("a.zip");
        let second = temp.file("b.zip");
        let queue = ArchiveQueue::for_test();
        queue.set_test_executor(Some(Arc::new(|_task: &mut TaskRuntime| Ok(()))));
        let views = queue
            .enqueue_extract(
                vec![
                    first.to_string_lossy().into_owned(),
                    second.to_string_lossy().into_owned(),
                ],
                extract_request(ArchiveExtractTarget::Sibling),
            )
            .unwrap();

        queue.start(vec![views[0].id.clone()]).unwrap();
        wait_for_status(&queue, &views[0].id, ArchiveTaskStatus::Succeeded);

        queue.clear(true).unwrap();
        let snapshot = queue.snapshot();
        assert_eq!(snapshot.len(), 1);
        assert_eq!(snapshot[0].id, views[1].id);
        assert_eq!(snapshot[0].status, ArchiveTaskStatus::Pending);
    }

    #[test]
    fn the_log_ring_keeps_the_last_five_hundred_lines() {
        let temp = TempDir::new();
        let archive = temp.file("a.zip");
        let queue = ArchiveQueue::for_test();
        let view = queue
            .enqueue_extract(
                vec![archive.to_string_lossy().into_owned()],
                extract_request(ArchiveExtractTarget::Sibling),
            )
            .unwrap()
            .remove(0);

        for index in 0..510 {
            queue
                .inner
                .append_log(&view.id, ArchiveLogLevel::Info, format!("line {index}"));
        }
        let lines = queue.logs(&view.id).unwrap();
        assert_eq!(lines.len(), LOG_LIMIT);
        assert_eq!(lines.first().unwrap().seq, 11);
        assert_eq!(lines.last().unwrap().seq, 510);
    }

    #[test]
    fn collision_policy_follows_the_target_and_retry() {
        let mut meta = TaskMeta {
            target: TargetKind::Sibling,
            in_place: false,
            in_place_overwrite: false,
            nested: false,
            flatten: false,
            retry: false,
            queued: false,
            destination_existed: false,
            low_priority: false,
            delete_source: false,
            compress: None,
        };
        assert_eq!(collision_for(&meta), ArchiveCollision::Overwrite);

        meta.target = TargetKind::InPlace;
        meta.in_place = true;
        assert_eq!(collision_for(&meta), ArchiveCollision::Rename);
        meta.in_place_overwrite = true;
        assert_eq!(collision_for(&meta), ArchiveCollision::Overwrite);

        meta.target = TargetKind::Custom;
        meta.destination_existed = false;
        assert_eq!(collision_for(&meta), ArchiveCollision::Overwrite);
        meta.destination_existed = true;
        assert_eq!(collision_for(&meta), ArchiveCollision::Rename);

        meta.retry = true;
        assert_eq!(collision_for(&meta), ArchiveCollision::Skip);
    }

    #[test]
    fn rollback_only_applies_to_a_folder_this_run_created() {
        let mut meta = TaskMeta {
            target: TargetKind::Sibling,
            in_place: false,
            in_place_overwrite: false,
            nested: false,
            flatten: false,
            retry: false,
            queued: false,
            destination_existed: false,
            low_priority: false,
            delete_source: false,
            compress: None,
        };
        assert!(rollback_allowed(ArchiveTaskKind::Extract, &meta, 1, false));

        assert!(!rollback_allowed(ArchiveTaskKind::Extract, &meta, 2, false));
        assert!(!rollback_allowed(ArchiveTaskKind::Extract, &meta, 1, true));
        meta.destination_existed = true;
        assert!(!rollback_allowed(ArchiveTaskKind::Extract, &meta, 1, false));
        meta.destination_existed = false;
        meta.in_place = true;
        assert!(!rollback_allowed(ArchiveTaskKind::Extract, &meta, 1, false));
        assert!(!rollback_allowed(
            ArchiveTaskKind::Compress,
            &meta,
            1,
            false
        ));
    }
}
