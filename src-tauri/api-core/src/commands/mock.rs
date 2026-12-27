//! Tauri command surface for the local loopback Mock server.
//!
//! A0 freezes the signatures; B2 replaces the bodies with the real server.

use crate::error::{AppError, AppResult};
use crate::models::{MockConfig, MockStatus, WorkspaceTree};

/// Start the Mock server with the given configuration.
#[tauri::command]
pub async fn api_mock_start(_config: MockConfig) -> AppResult<MockStatus> {
    Err(AppError::other("not implemented"))
}

/// Stop the Mock server.
#[tauri::command]
pub async fn api_mock_stop() -> AppResult<MockStatus> {
    Err(AppError::other("not implemented"))
}

/// Query the current Mock server status.
#[tauri::command]
pub async fn api_mock_status() -> AppResult<MockStatus> {
    Err(AppError::other("not implemented"))
}

/// Push the current workspace snapshot into the Mock server.
#[tauri::command]
pub async fn api_mock_configure(_tree: WorkspaceTree) -> AppResult<MockStatus> {
    Err(AppError::other("not implemented"))
}
