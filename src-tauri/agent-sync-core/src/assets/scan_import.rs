//! Importing one scanned candidate into the store working tree.
//!
//! A scan never writes the repository; this is where the user's explicit
//! "import" decision lands. The index stores only digests, so the winning
//! source is re-discovered and every indexed file is verified byte for byte
//! before anything is written. A source that changed after the scan is a
//! retryable error: the user scans again, then imports.
//!
//! Import writes the working tree and its metadata only. It never commits and
//! never pushes; publishing stays the separate, existing flow.

use std::fs;
use std::path::{Component, Path, PathBuf};

use sha2::{Digest, Sha256};
use walkdir::WalkDir;

use crate::assets::{
    AgentSyncError, AgentSyncErrorCode, AssetFile, AssetKind, AssetMeta, GlobalSourceRef, Result,
    ScanDecision, ScanImportOutcome, ScanIndexAsset, ScanIndexStatus, meta, repo, scan, scan_index,
    tree,
};

/// Deep enough for the discovery tree; mirrors the scan's bound.
const MAX_IMPORT_DEPTH: usize = 6;

fn internal(message: impl Into<String>) -> AgentSyncError {
    AgentSyncError::new(AgentSyncErrorCode::Internal, message)
}

fn invalid(message: impl Into<String>) -> AgentSyncError {
    AgentSyncError::new(AgentSyncErrorCode::InvalidInput, message)
}

fn not_found(message: impl Into<String>) -> AgentSyncError {
    AgentSyncError::new(AgentSyncErrorCode::AssetNotFound, message)
}

fn sha256_hex(bytes: &[u8]) -> String {
    use std::fmt::Write as _;
    let digest = Sha256::digest(bytes);
    let mut out = String::with_capacity(digest.len() * 2);
    for byte in digest {
        let _ = write!(out, "{byte:02x}");
    }
    out
}

fn now_secs() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|elapsed| elapsed.as_secs() as i64)
        .unwrap_or(0)
}

fn has_git_component(path: &Path) -> bool {
    path.components()
        .any(|component| component.as_os_str() == ".git")
}

fn relative_path(dir: &Path, path: &Path) -> Option<String> {
    let relative = path.strip_prefix(dir).ok()?;
    let mut out = String::new();
    for component in relative.components() {
        match component {
            Component::Normal(part) => {
                let part = part.to_str()?;
                if !out.is_empty() {
                    out.push('/');
                }
                out.push_str(part);
            }
            _ => return None,
        }
    }
    if out.is_empty() { None } else { Some(out) }
}

fn safe_relative_path(base: &Path, relative: &str) -> Option<PathBuf> {
    if relative.is_empty() {
        return None;
    }
    let mut path = base.to_path_buf();
    for part in relative.split('/') {
        if part.is_empty() || part == "." || part == ".." {
            return None;
        }
        path.push(part);
    }
    Some(path)
}

/// Remove files the new publishable set no longer contains, so the working
/// tree mirrors the candidate exactly.
fn remove_stale_files(dir: &Path, keep: &std::collections::BTreeSet<String>) {
    if !dir.is_dir() {
        return;
    }
    for entry in WalkDir::new(dir)
        .max_depth(MAX_IMPORT_DEPTH)
        .follow_links(false)
        .into_iter()
        .flatten()
    {
        if entry.depth() == 0 || !entry.file_type().is_file() {
            continue;
        }
        if has_git_component(entry.path()) {
            continue;
        }
        let Some(relative) = relative_path(dir, entry.path()) else {
            continue;
        };
        if !keep.contains(&relative) {
            let _ = fs::remove_file(entry.path());
        }
    }
}

fn write_candidate(
    store_root: &Path,
    kind: AssetKind,
    id: &str,
    files: &[(String, Vec<u8>)],
) -> Result<()> {
    let base = store_root.join(tree::asset_dir_rel(kind, id));
    fs::create_dir_all(&base).map_err(|source| {
        internal(format!(
            "cannot create the asset directory {}: {source}",
            base.display()
        ))
    })?;

    let keep: std::collections::BTreeSet<String> =
        files.iter().map(|(path, _)| path.clone()).collect();
    for (relative, bytes) in files {
        let target = safe_relative_path(&base, relative).ok_or_else(|| {
            internal(format!(
                "refusing to write the unexpected asset path {relative:?}"
            ))
        })?;
        if let Some(parent) = target.parent() {
            fs::create_dir_all(parent).map_err(|source| {
                internal(format!(
                    "cannot create the asset directory {}: {source}",
                    parent.display()
                ))
            })?;
        }
        fs::write(&target, bytes).map_err(|source| {
            internal(format!(
                "cannot write the asset file {}: {source}",
                target.display()
            ))
        })?;
    }

    if kind != AssetKind::Mcp {
        remove_stale_files(&base, &keep);
    }
    Ok(())
}

/// The `supportedAgents` of a brand-new asset: the deduplicated union of the
/// agents whose source produced it. An existing asset keeps its own value.
fn new_supported_agents(sources: &[GlobalSourceRef]) -> Vec<String> {
    let mut agents: Vec<String> = sources.iter().map(|source| source.agent.clone()).collect();
    agents.sort();
    agents.dedup();
    agents
}

fn build_meta(
    kind: AssetKind,
    id: &str,
    existing: Option<&AssetMeta>,
    entry: &ScanIndexAsset,
    files: &[(String, Vec<u8>)],
) -> AssetMeta {
    let now = now_secs();
    let file_index: Vec<AssetFile> = files
        .iter()
        .map(|(relative, bytes)| AssetFile {
            relative_path: relative.clone(),
            digest: format!("sha256:{}", sha256_hex(bytes)),
            size: bytes.len() as u64,
        })
        .collect();
    let digest = tree::digest_from_files(kind, &file_index);

    match existing {
        Some(existing) => AssetMeta {
            schema: meta::META_SCHEMA,
            kind,
            id: id.to_string(),
            name: existing.name.clone(),
            description: existing.description.clone(),
            remark: existing.remark.clone(),
            version: existing.version.clone(),
            deleted: false,
            content_digest: Some(digest),
            entry: match kind {
                AssetKind::Mcp => None,
                _ => Some(tree::entry_name(kind, id)),
            },
            files: file_index,
            exclude: existing.exclude.clone(),
            include: existing.include.clone(),
            created_at: existing.created_at,
            updated_at: now,
            base_global_version: existing.base_global_version.clone(),
            supported_agents: existing.supported_agents.clone(),
            large_files: existing.large_files.clone(),
        },
        None => AssetMeta {
            schema: meta::META_SCHEMA,
            kind,
            id: id.to_string(),
            name: id.to_string(),
            description: String::new(),
            remark: String::new(),
            version: "0.0.0".to_string(),
            deleted: false,
            content_digest: Some(digest),
            entry: match kind {
                AssetKind::Mcp => None,
                _ => Some(tree::entry_name(kind, id)),
            },
            files: file_index,
            exclude: Vec::new(),
            include: Vec::new(),
            created_at: now,
            updated_at: now,
            base_global_version: None,
            supported_agents: new_supported_agents(&entry.sources),
            large_files: Vec::new(),
        },
    }
}

/// Import one indexed candidate into the repository working tree.
///
/// The source is re-read and every `files[]` digest is verified first; on any
/// mismatch nothing is written and the caller is told to scan again.
pub fn import_candidate(
    store_root: &Path,
    index_path: &Path,
    kind: AssetKind,
    id: &str,
) -> Result<ScanImportOutcome> {
    let home = crate::platform::home_dir().ok_or_else(|| {
        AgentSyncError::new(
            AgentSyncErrorCode::InvalidInput,
            "no home directory on this machine — the global sources cannot be re-read",
        )
    })?;
    import_from(
        store_root,
        crate::model::Scope::Global,
        &home,
        index_path,
        kind,
        id,
    )
}

/// Import one indexed candidate of a *project* scan into the store working
/// tree. Same verification and write path as [`import_candidate`]; the source
/// is re-read from the project root instead of the home directory.
pub fn import_project_candidate(
    store_root: &Path,
    project_root: &Path,
    index_path: &Path,
    kind: AssetKind,
    id: &str,
) -> Result<ScanImportOutcome> {
    import_from(
        store_root,
        crate::model::Scope::Project,
        project_root,
        index_path,
        kind,
        id,
    )
}

fn import_from(
    store_root: &Path,
    scope: crate::model::Scope,
    base: &Path,
    index_path: &Path,
    kind: AssetKind,
    id: &str,
) -> Result<ScanImportOutcome> {
    repo::ensure_openable(store_root)?;
    let index = scan_index::read_index(index_path)?.ok_or_else(|| {
        not_found(format!(
            "there is no scan index at {}; scan this machine first",
            index_path.display()
        ))
    })?;
    let entry = index
        .assets
        .iter()
        .find(|asset| asset.kind == kind && asset.id == id)
        .ok_or_else(|| {
            not_found(format!(
                "the scan index has no {}/{} candidate; scan again",
                meta::kind_key(kind),
                id
            ))
        })?;

    if entry.status == ScanIndexStatus::Removed {
        return Err(invalid(format!(
            "{}/{} is only present in the repository and cannot be imported",
            meta::kind_key(kind),
            id
        )));
    }
    if entry.files.is_empty() {
        return Err(invalid(format!(
            "{}/{} has no publishable files to import",
            meta::kind_key(kind),
            id
        )));
    }
    if entry.candidate_digest != tree::digest_from_files(kind, &entry.files) {
        return Err(internal(format!(
            "the scan index for {}/{} is inconsistent; scan again",
            meta::kind_key(kind),
            id
        )));
    }

    let winner_source = entry
        .sources
        .iter()
        .find(|source| source.agent == entry.winner);
    let (candidates, _) = scan::discover_candidates(scope, base);
    let source = candidates
        .iter()
        .find(|candidate| {
            candidate.kind == kind
                && candidate.id == id
                && candidate.agent.as_str() == entry.winner
                && winner_source.is_none_or(|source| {
                    candidate.source_root.display().to_string() == source.root
                        && candidate.source_relative == source.relative_path
                })
        })
        .ok_or_else(|| {
            invalid(format!(
                "the {} source for {}/{} is gone; scan again",
                entry.winner,
                meta::kind_key(kind),
                id
            ))
        })?;

    let mut writable: Vec<(String, Vec<u8>)> = Vec::with_capacity(entry.files.len());
    for file in &entry.files {
        let (_, bytes) = source
            .files
            .iter()
            .find(|(relative, _)| relative == &file.relative_path)
            .ok_or_else(|| {
                invalid(format!(
                    "the {} source for {}/{} no longer contains {}; scan again",
                    entry.winner,
                    meta::kind_key(kind),
                    id,
                    file.relative_path
                ))
            })?;
        let digest = format!("sha256:{}", sha256_hex(bytes));
        if digest != file.digest || bytes.len() as u64 != file.size {
            return Err(invalid(format!(
                "the {} source for {}/{} changed since the scan; scan again",
                entry.winner,
                meta::kind_key(kind),
                id
            )));
        }
        writable.push((file.relative_path.clone(), bytes.clone()));
    }

    let existing = meta::read(store_root, kind, id)?;
    if existing.as_ref().is_some_and(|meta| meta.deleted) {
        return Err(invalid(format!(
            "{}/{} is marked deleted in the store and cannot be imported",
            meta::kind_key(kind),
            id
        )));
    }

    write_candidate(store_root, kind, id, &writable)?;
    let new_meta = build_meta(kind, id, existing.as_ref(), entry, &writable);
    meta::write(store_root, &new_meta)?;
    scan_index::mark_decision(index_path, kind, id, ScanDecision::Imported)?;

    Ok(ScanImportOutcome {
        kind,
        id: id.to_string(),
        version: new_meta.version,
        files: new_meta.files.len(),
    })
}
