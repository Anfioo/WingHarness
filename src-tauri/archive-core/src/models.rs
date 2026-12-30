use std::collections::VecDeque;
use std::sync::atomic::AtomicBool;
use std::sync::Arc;

use serde::{Deserialize, Serialize};

use crate::error::ArchiveErrorCode;

/// The two task families the queue runs.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum ArchiveTaskKind {
    Extract,
    Compress,
}

/// The task state machine: `pending -> running -> succeeded | failed | cancelled`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum ArchiveTaskStatus {
    Pending,
    Running,
    Succeeded,
    Failed,
    Cancelled,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum ArchiveLogLevel {
    Info,
    Success,
    Error,
}

/// What a file association's double click does.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum ArchiveDoubleClickMode {
    /// Extract into a sibling folder named after the archive.
    #[default]
    ExtractSibling,
    /// Extract into `extract_to_directory`, prompting for a folder each time.
    ExtractTo,
    /// Only add the archive to the queue.
    Enqueue,
}

/// Where the detected `7z.exe` came from.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum ArchiveToolSource {
    Configured,
    Path,
    Registry,
    Common,
}

/// The action a command-line or shell launch asks for.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum ArchiveLaunchAction {
    /// A plain file path, routed by the double-click mode.
    Open,
    CompressZip,
    Compress7z,
    ExtractHere,
    EnqueueCompress,
    EnqueueExtract,
}

/// One row of the task list, sent whole on every change and on the snapshot.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ArchiveTaskView {
    pub id: String,
    pub kind: ArchiveTaskKind,
    pub status: ArchiveTaskStatus,
    /// The file name only; never localized.
    pub label: String,
    pub inputs: Vec<String>,
    pub destination: String,
    pub output: Option<String>,
    pub format: Option<String>,
    /// 0..=100.
    pub progress: f32,
    /// 0..=100 progress inside the current extraction layer.
    pub current_progress: f32,
    /// The file the child is writing right now, when known.
    pub current_file: Option<String>,
    /// The nested layer reached.
    pub depth: u32,
    pub needs_password: bool,
    pub error_code: Option<ArchiveErrorCode>,
    pub error_message: Option<String>,
    pub created_at_ms: u64,
    pub started_at_ms: Option<u64>,
    pub finished_at_ms: Option<u64>,
}

/// One line of a task's console. The queue keeps at most 500 per task.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ArchiveLogLine {
    pub task_id: String,
    pub seq: u64,
    pub level: ArchiveLogLevel,
    pub message: String,
    pub at_ms: u64,
}

/// The persisted settings document (`<data dir>/archive/settings.json`).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct ArchiveSettings {
    pub version: u32,
    /// `None` means "detect the local 7-Zip automatically".
    pub tool_path: Option<String>,
    pub double_click_mode: ArchiveDoubleClickMode,
    /// The prefilled destination for `extract-to`; `None` starts at the
    /// archive's own folder the first time.
    pub extract_to_directory: Option<String>,
    pub nested_extraction: bool,
    pub flatten_single_subdir: bool,
    /// Clamped to 1..=4.
    pub concurrency: u8,
    /// Clamped to 1..=9.
    pub compression_level: u8,
    /// `None` means one thread per CPU core.
    pub threads: Option<u16>,
    /// The desired state of the Explorer integration.
    pub integration_enabled: bool,
    /// Open the destination folder once the task succeeds.
    pub open_after_extract: bool,
    /// Keep the progress window open after the task finishes.
    pub keep_window_open: bool,
    /// Hide the progress window to the tray instead of minimizing it.
    pub minimize_to_tray: bool,
    /// Start the 7-Zip child at a below-normal priority (Windows).
    pub low_priority: bool,
    /// Move the source archive to the recycle bin after a successful extraction.
    pub delete_after_extract: bool,
}

impl Default for ArchiveSettings {
    fn default() -> Self {
        Self {
            version: 1,
            tool_path: None,
            double_click_mode: ArchiveDoubleClickMode::ExtractSibling,
            extract_to_directory: None,
            nested_extraction: true,
            flatten_single_subdir: false,
            concurrency: 2,
            compression_level: 5,
            threads: None,
            integration_enabled: false,
            open_after_extract: false,
            keep_window_open: false,
            minimize_to_tray: false,
            low_priority: false,
            delete_after_extract: false,
        }
    }
}

/// The tool probe result. A missing or outdated 7-Zip is still `Ok` with
/// `minimum_ok == false`, so the page can explain the problem.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ArchiveToolStatus {
    pub path: Option<String>,
    pub version: Option<String>,
    pub source: Option<ArchiveToolSource>,
    pub minimum_ok: bool,
}

/// The Explorer integration's state.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ArchiveIntegrationStatus {
    pub supported: bool,
    pub enabled: bool,
    pub error: Option<String>,
}

/// The compression parameters one dialog submits.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ArchiveCompressRequest {
    /// One of `7z`, `zip`, `tar`, `gz`, `bz2`, `xz`.
    pub format: String,
    pub output: Option<String>,
    /// Only `7z` and `zip` accept a password; never persisted.
    pub password: Option<String>,
    pub level: Option<u8>,
    pub threads: Option<u16>,
}

/// Where an extraction task writes.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "kebab-case")]
pub enum ArchiveExtractTarget {
    /// A sibling folder named after the archive.
    Sibling,
    /// Straight into the archive's own folder.
    InPlace { overwrite: bool },
    /// One explicit destination for the whole batch.
    Custom { path: String },
}

/// How an existing file is treated during extraction.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum ArchiveCollision {
    Overwrite,
    Rename,
    Skip,
}

/// The extraction parameters one dialog or launch submits.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ArchiveExtractRequest {
    pub target: ArchiveExtractTarget,
    /// Overrides the settings for this task.
    pub nested: Option<bool>,
    pub flatten: Option<bool>,
}

/// A launch the page has not confirmed yet. The page drains these on first
/// subscribe so an event that fired before it mounted is not lost.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ArchiveLaunchRequest {
    pub request_id: String,
    pub action: ArchiveLaunchAction,
    pub paths: Vec<String>,
    pub task_ids: Vec<String>,
    pub prompt_destination: bool,
    /// True when the backend opened a progress window for this launch.
    pub windowed: bool,
}

/// The queue's in-memory task record. Never serialized; `to_view` produces the
/// wire shape.
#[derive(Debug, Clone)]
pub struct TaskRuntime {
    pub id: String,
    pub kind: ArchiveTaskKind,
    pub status: ArchiveTaskStatus,
    pub label: String,
    pub inputs: Vec<String>,
    pub destination: String,
    pub output: Option<String>,
    pub format: Option<String>,
    pub progress: f32,
    pub current_progress: f32,
    pub current_file: Option<String>,
    pub depth: u32,
    pub needs_password: bool,
    pub error_code: Option<ArchiveErrorCode>,
    pub error_message: Option<String>,
    pub created_at_ms: u64,
    pub started_at_ms: Option<u64>,
    pub finished_at_ms: Option<u64>,
    /// Only ever kept in memory for the current task; cleared when it ends.
    pub password: Option<String>,
    pub cancel: Arc<AtomicBool>,
    pub logs: VecDeque<ArchiveLogLine>,
    pub seq: u64,
}

impl TaskRuntime {
    pub fn to_view(&self) -> ArchiveTaskView {
        ArchiveTaskView {
            id: self.id.clone(),
            kind: self.kind,
            status: self.status,
            label: self.label.clone(),
            inputs: self.inputs.clone(),
            destination: self.destination.clone(),
            output: self.output.clone(),
            format: self.format.clone(),
            progress: self.progress,
            current_progress: self.current_progress,
            current_file: self.current_file.clone(),
            depth: self.depth,
            needs_password: self.needs_password,
            error_code: self.error_code,
            error_message: self.error_message.clone(),
            created_at_ms: self.created_at_ms,
            started_at_ms: self.started_at_ms,
            finished_at_ms: self.finished_at_ms,
        }
    }
}

/// The callbacks an extraction run reports through. Both are called outside
/// the queue's lock.
pub struct TaskSink<'a> {
    pub task: &'a dyn Fn(&ArchiveTaskView),
    pub log: &'a dyn Fn(&ArchiveLogLine),
}

/// What a finished 7-Zip child reports back.
#[derive(Debug, Clone)]
pub struct ProcOutcome {
    pub code: Option<i32>,
    pub stderr_tail: String,
}
