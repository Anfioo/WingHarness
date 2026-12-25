//! Kivo import / export integration.
//!
//! `models`, `import` and `export` are MIT-licensed verbatim imports from Kivo;
//! `bridge` adapts them to this crate's first-party workspace model.

pub mod bridge;
pub mod export;
pub mod import;
pub mod models;

use crate::error::AppResult;
use crate::models::{
    ExportBuildResult, ExportOptions, ExportSource, ImportParseResult, KivoImportTarget,
    WorkspaceTree,
};

/// Parse collection/cURL content with the copied Kivo importer and map to the
/// first-party workspace model. Implemented by B1 in `bridge.rs`.
pub fn parse_import_content(
    content: &str,
    target: &KivoImportTarget,
) -> AppResult<ImportParseResult> {
    let _ = (content, target);
    Err(crate::AppError::other("not implemented"))
}

/// Build an export document from the workspace selection. Implemented by B1.
pub fn build_export_document(
    tree: &WorkspaceTree,
    source: &ExportSource,
    options: &ExportOptions,
) -> AppResult<ExportBuildResult> {
    let _ = (tree, source, options);
    Err(crate::AppError::other("not implemented"))
}
