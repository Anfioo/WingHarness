//! Querying the structured log store from the Settings window.

use crate::logging::store::{self, LogPage, LogQuery, LogStats};

#[tauri::command]
pub async fn log_query(query: LogQuery) -> Result<LogPage, String> {
    store::query(query).await
}

#[tauri::command]
pub async fn log_stats() -> Result<LogStats, String> {
    store::stats().await
}

#[tauri::command]
pub async fn log_clear() -> Result<(), String> {
    store::clear().await
}
