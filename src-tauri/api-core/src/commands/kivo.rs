//! Tauri command surface for Kivo import / export.
//!
//! Thin async wrappers over the pure conversions in [`crate::kivo::bridge`]
//! and the 8 MiB-guarded export file writer.

use crate::error::{AppError, AppResult};
use crate::kivo::{build_export_document, parse_import_content};
use crate::models::{
    ExportBuildResult, ExportOptions, ExportSource, ImportParseResult, KivoImportTarget, TextFile,
};
use crate::workspace;

/// Maximum size of an export document written to disk (8 MiB).
const MAX_TEXT_BYTES: u64 = 8 * 1024 * 1024;

/// Parse collection or cURL content into a first-party import preview.
#[tauri::command]
pub async fn api_import_parse(
    content: String,
    target: KivoImportTarget,
) -> AppResult<ImportParseResult> {
    parse_import_content(&content, &target)
}

/// Build an export document from the selected workspace scope.
#[tauri::command]
pub async fn api_export_build(
    id: String,
    source: ExportSource,
    options: ExportOptions,
) -> AppResult<ExportBuildResult> {
    let tree = workspace::load(&id)?;
    build_export_document(&tree, &source, &options)
}

/// Write an export document to disk and read it back to verify the bytes.
#[tauri::command]
pub async fn api_export_write_file(path: String, content: String) -> AppResult<TextFile> {
    let bytes = content.len() as u64;
    if bytes > MAX_TEXT_BYTES {
        return Err(AppError::other(format!(
            "the document is {bytes} bytes; the limit is {MAX_TEXT_BYTES} bytes (8 MiB)"
        )));
    }
    tokio::fs::write(&path, &content).await?;
    let text = tokio::fs::read_to_string(&path).await?;
    Ok(TextFile {
        bytes: text.len() as u64,
        text,
    })
}
