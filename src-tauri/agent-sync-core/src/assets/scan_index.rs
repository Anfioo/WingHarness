//! The machine-local scan index: `<data dir>/agent-sync/scan/index.json`.
//!
//! The index is the only thing a scan writes. It is machine-local, is never
//! committed and is not part of a backup; a lost index is rebuilt by the next
//! scan. Only the current schema is accepted: a missing file is "no index yet",
//! while an unreadable, unparsable or differently versioned file is a clear
//! error and is left in place.

use std::fs;
use std::io::Write as _;
use std::path::Path;

use crate::assets::{
    AgentSyncError, AgentSyncErrorCode, AssetKind, Result, ScanDecision, ScanFileStatus, ScanIndex,
    ScanIndexStatus, meta,
};

/// The only index schema this build reads and writes.
pub const SCAN_INDEX_SCHEMA: u32 = 1;

fn internal(message: impl Into<String>) -> AgentSyncError {
    AgentSyncError::new(AgentSyncErrorCode::Internal, message)
}

fn unsupported(message: impl Into<String>) -> AgentSyncError {
    AgentSyncError::new(AgentSyncErrorCode::RepoSchemaUnsupported, message)
}

fn not_found(message: impl Into<String>) -> AgentSyncError {
    AgentSyncError::new(AgentSyncErrorCode::AssetNotFound, message)
}

/// Read the index. A missing file is `Ok(None)`; every other failure is an
/// error, never a fresh empty index that would silently discard decisions.
pub fn read_index(path: &Path) -> Result<Option<ScanIndex>> {
    let raw = match fs::read(path) {
        Ok(raw) => raw,
        Err(source) if source.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(source) => {
            return Err(internal(format!(
                "cannot read the scan index {}: {source}",
                path.display()
            )));
        }
    };
    let index: ScanIndex = serde_json::from_slice(&raw).map_err(|error| {
        unsupported(format!(
            "cannot parse the scan index {}: {error}; this build only reads schema {SCAN_INDEX_SCHEMA}",
            path.display()
        ))
    })?;
    if index.schema != SCAN_INDEX_SCHEMA {
        return Err(unsupported(format!(
            "{} declares scan index schema {}; this build only reads schema {SCAN_INDEX_SCHEMA}",
            path.display(),
            index.schema
        )));
    }
    Ok(Some(index))
}

/// Write the index atomically (same-directory temp file, fsync, rename).
pub fn write_index_atomic(path: &Path, index: &ScanIndex) -> Result<()> {
    if index.schema != SCAN_INDEX_SCHEMA {
        return Err(internal(format!(
            "refusing to write a scan index with schema {}",
            index.schema
        )));
    }
    let parent = path.parent().ok_or_else(|| {
        internal(format!(
            "the scan index path {} has no parent directory",
            path.display()
        ))
    })?;
    fs::create_dir_all(parent).map_err(|source| {
        internal(format!(
            "cannot create the scan index directory {}: {source}",
            parent.display()
        ))
    })?;

    let mut bytes = serde_json::to_vec_pretty(index)
        .map_err(|error| internal(format!("cannot serialize the scan index: {error}")))?;
    bytes.push(b'\n');

    let mut temp = tempfile::NamedTempFile::new_in(parent)
        .map_err(|source| internal(format!("cannot create a temporary scan index: {source}")))?;
    temp.write_all(&bytes)
        .map_err(|source| internal(format!("cannot write the temporary scan index: {source}")))?;
    temp.as_file()
        .sync_all()
        .map_err(|source| internal(format!("cannot sync the scan index: {source}")))?;
    temp.persist(path).map_err(|error| {
        internal(format!(
            "cannot replace the scan index {}: {}",
            path.display(),
            error.error
        ))
    })?;
    Ok(())
}

/// Change one candidate's decision and rewrite the index. Missing index or
/// candidate is an error: there is nothing to mark.
pub fn mark_decision(
    path: &Path,
    kind: AssetKind,
    id: &str,
    decision: ScanDecision,
) -> Result<ScanIndex> {
    let mut index = read_index(path)?.ok_or_else(|| {
        not_found(format!(
            "there is no scan index at {}; scan this machine first",
            path.display()
        ))
    })?;
    let asset = index
        .assets
        .iter_mut()
        .find(|asset| asset.kind == kind && asset.id == id)
        .ok_or_else(|| {
            not_found(format!(
                "the scan index has no {}/{} candidate; scan again",
                meta::kind_key(kind),
                id
            ))
        })?;
    asset.decision = decision;
    write_index_atomic(path, &index)?;
    Ok(index)
}

/// Record a completed import: the candidate now matches the repository, so it
/// moves to the history as `imported`/`unchanged` in the same write. Without
/// this, the index would keep showing the pre-import `changed` status until a
/// re-scan.
pub fn mark_imported(path: &Path, kind: AssetKind, id: &str) -> Result<ScanIndex> {
    let mut index = read_index(path)?.ok_or_else(|| {
        not_found(format!(
            "there is no scan index at {}; scan this machine first",
            path.display()
        ))
    })?;
    let asset = index
        .assets
        .iter_mut()
        .find(|asset| asset.kind == kind && asset.id == id)
        .ok_or_else(|| {
            not_found(format!(
                "the scan index has no {}/{} candidate; scan again",
                meta::kind_key(kind),
                id
            ))
        })?;
    asset.decision = ScanDecision::Imported;
    asset.status = ScanIndexStatus::Unchanged;
    for change in &mut asset.changes {
        if change.status != ScanFileStatus::Removed {
            change.status = ScanFileStatus::Unchanged;
        }
    }
    write_index_atomic(path, &index)?;
    Ok(index)
}
