//! Tauri command surface for the local loopback Mock server.
//!
//! `lib.rs` currently re-exports this module as `api_core::mock`, so the engine
//! in `src/mock.rs` is attached here as `engine` without touching A0's `lib.rs`.

#[path = "../mock.rs"]
pub mod engine;

use crate::error::AppResult;
use crate::models::{MockConfig, MockStatus, WorkspaceTree};

/// Start the Mock server with the given configuration.
#[tauri::command]
pub async fn api_mock_start(config: MockConfig) -> AppResult<MockStatus> {
    engine::start(config).await
}

/// Stop the Mock server.
#[tauri::command]
pub async fn api_mock_stop() -> AppResult<MockStatus> {
    engine::stop().await
}

/// Query the current Mock server status.
#[tauri::command]
pub async fn api_mock_status() -> AppResult<MockStatus> {
    engine::status()
}

/// Push the current workspace snapshot into the Mock server.
#[tauri::command]
pub async fn api_mock_configure(tree: WorkspaceTree) -> AppResult<MockStatus> {
    engine::configure(tree)
}
