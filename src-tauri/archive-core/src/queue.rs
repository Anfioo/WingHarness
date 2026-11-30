//! The task table, the concurrency limit, the event emission and the log ring.
//!
//! A0 freezes the surface; B2 implements the state machine. Until then the
//! queue only answers the snapshot (empty) and refuses every mutation with an
//! `internal` error, so the page loads without a working queue.

use tauri::AppHandle;

use crate::error::{ArchiveError, ArchiveResult};
use crate::models::{
    ArchiveCompressRequest, ArchiveExtractRequest, ArchiveLogLine, ArchiveTaskView,
};

pub struct ArchiveQueue {
    app: AppHandle,
}

impl ArchiveQueue {
    pub fn new(app: AppHandle) -> Self {
        Self { app }
    }

    /// The whole task list, oldest first.
    pub fn snapshot(&self) -> Vec<ArchiveTaskView> {
        let _ = &self.app;
        Vec::new()
    }

    pub fn logs(&self, _task_id: &str) -> ArchiveResult<Vec<ArchiveLogLine>> {
        Err(ArchiveError::not_implemented())
    }

    pub fn enqueue_extract(
        &self,
        _paths: Vec<String>,
        _request: ArchiveExtractRequest,
    ) -> ArchiveResult<Vec<ArchiveTaskView>> {
        Err(ArchiveError::not_implemented())
    }

    pub fn enqueue_compress(
        &self,
        _paths: Vec<String>,
        _request: ArchiveCompressRequest,
    ) -> ArchiveResult<ArchiveTaskView> {
        Err(ArchiveError::not_implemented())
    }

    pub fn set_destination(
        &self,
        _task_id: &str,
        _destination: String,
    ) -> ArchiveResult<ArchiveTaskView> {
        Err(ArchiveError::not_implemented())
    }

    pub fn set_password(&self, _task_id: &str, _password: String) -> ArchiveResult<()> {
        Err(ArchiveError::not_implemented())
    }

    pub fn start(&self, _task_ids: Vec<String>) -> ArchiveResult<()> {
        Err(ArchiveError::not_implemented())
    }

    pub fn cancel(&self, _task_id: &str) -> ArchiveResult<()> {
        Err(ArchiveError::not_implemented())
    }

    pub fn remove(&self, _task_id: &str) -> ArchiveResult<()> {
        Err(ArchiveError::not_implemented())
    }

    pub fn clear(&self, _finished_only: bool) -> ArchiveResult<()> {
        Err(ArchiveError::not_implemented())
    }

    /// Best-effort stop of every running child, used on app exit.
    pub fn cancel_all(&self) {
        let _ = &self.app;
    }
}
