//! Asset metadata: reading, writing, listing and derived state.
//!
//! Metadata is one JSON file per asset under `meta/<type>/<id>.json`. The
//! derived state (`ready` / `pending` / `local_changes`) is never persisted:
//! it is recomputed from the metadata digest and the working tree, so a
//! finished publication does not need a third commit and the working tree
//! stays clean. A corrupt file is never silently replaced.

use std::fs;
use std::io::Write as _;
use std::path::{Path, PathBuf};

use crate::assets::{
    AgentSyncError, AgentSyncErrorCode, AssetDetail, AssetKind, AssetMeta, AssetState,
    AssetSummary, CommitSummary, Result,
};
use crate::error::Error as StoreError;
use crate::store::git;

use super::tree;

/// The metadata schema this build writes and understands. Anything else is
/// rejected: there is no older-format fallback.
pub const META_SCHEMA: u32 = 2;

/// The wire/directory name of an asset kind (`skill` / `mcp` / `agent`).
pub fn kind_key(kind: AssetKind) -> &'static str {
    match kind {
        AssetKind::Skill => "skill",
        AssetKind::Mcp => "mcp",
        AssetKind::Agent => "agent",
    }
}

/// Stable order for listings: skills, then MCP, then agents.
fn kind_rank(kind: AssetKind) -> u8 {
    match kind {
        AssetKind::Skill => 0,
        AssetKind::Mcp => 1,
        AssetKind::Agent => 2,
    }
}

fn internal(message: impl Into<String>) -> AgentSyncError {
    AgentSyncError::new(AgentSyncErrorCode::Internal, message)
}

fn invalid(message: impl Into<String>) -> AgentSyncError {
    AgentSyncError::new(AgentSyncErrorCode::InvalidInput, message)
}

fn map_git_error(context: &str, error: StoreError) -> AgentSyncError {
    let code = match error {
        StoreError::PathEscape { .. } | StoreError::SymlinkEscape(_) => {
            AgentSyncErrorCode::PathEscape
        }
        StoreError::InvalidRemote(_) => AgentSyncErrorCode::InvalidInput,
        _ => AgentSyncErrorCode::Internal,
    };
    AgentSyncError::new(code, format!("{context}: {error}"))
}

/// `[a-z0-9][a-z0-9-]{1,63}` — one plain path component, immutable.
pub fn validate_id(id: &str) -> Result<()> {
    let bytes = id.as_bytes();
    let valid = (2..=64).contains(&bytes.len())
        && bytes[0].is_ascii_alphanumeric()
        && bytes
            .iter()
            .all(|byte| byte.is_ascii_lowercase() || byte.is_ascii_digit() || *byte == b'-');
    if !valid {
        return Err(invalid(format!(
            "invalid asset id {id:?}: ids must match [a-z0-9][a-z0-9-]{{1,63}}"
        )));
    }
    Ok(())
}

/// The repo-relative metadata path of `kind/id`.
pub fn meta_rel_path(kind: AssetKind, id: &str) -> String {
    format!("meta/{}/{id}.json", kind_key(kind))
}

/// The absolute metadata path of `kind/id`.
pub fn meta_path(root: &Path, kind: AssetKind, id: &str) -> PathBuf {
    root.join("meta")
        .join(kind_key(kind))
        .join(format!("{id}.json"))
}

/// Read one metadata file. A missing file is `Ok(None)`; a file that cannot be
/// parsed, declares another schema, or lacks the current file index is a clear
/// error. Nothing is guessed or silently upgraded.
pub fn read(root: &Path, kind: AssetKind, id: &str) -> Result<Option<AssetMeta>> {
    validate_id(id)?;
    let path = meta_path(root, kind, id);
    let raw = match fs::read_to_string(&path) {
        Ok(raw) => raw,
        Err(source) if source.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(source) => {
            return Err(internal(format!(
                "cannot read the asset metadata {}: {source}",
                path.display()
            )));
        }
    };
    let meta: AssetMeta = serde_json::from_str(&raw).map_err(|error| {
        AgentSyncError::new(
            AgentSyncErrorCode::RepoSchemaUnsupported,
            format!(
                "cannot parse the asset metadata {}: {error}; this build only reads schema {META_SCHEMA} metadata with a files[] index",
                path.display()
            ),
        )
    })?;
    if meta.schema != META_SCHEMA {
        return Err(AgentSyncError::new(
            AgentSyncErrorCode::RepoSchemaUnsupported,
            format!(
                "{} declares metadata schema {}; this build only reads schema {META_SCHEMA}",
                path.display(),
                meta.schema
            ),
        ));
    }
    if !meta.deleted {
        if meta.files.is_empty() {
            return Err(AgentSyncError::new(
                AgentSyncErrorCode::RepoSchemaUnsupported,
                format!(
                    "{} has no files[] index; this build only reads schema {META_SCHEMA} metadata",
                    path.display()
                ),
            ));
        }
        if meta.kind == AssetKind::Mcp {
            let expected = format!("{id}.toml");
            if meta.files.len() != 1 || meta.files[0].relative_path != expected {
                return Err(AgentSyncError::new(
                    AgentSyncErrorCode::RepoSchemaUnsupported,
                    format!(
                        "{} must contain exactly one files[] entry named {expected:?}",
                        path.display()
                    ),
                ));
            }
        }
    }
    if meta.kind != kind || meta.id != id {
        return Err(invalid(format!(
            "{} declares {}/{} but is stored at {}/{}; refusing to trust it",
            path.display(),
            kind_key(meta.kind),
            meta.id,
            kind_key(kind),
            id
        )));
    }
    Ok(Some(meta))
}

/// Write one metadata file atomically (`.tmp` → fsync → rename). A file that
/// exists but cannot be parsed is never overwritten: losing a hand-edited or
/// newer metadata file to an unrelated publish would be worse than failing.
pub fn write(root: &Path, meta: &AssetMeta) -> Result<()> {
    validate_id(&meta.id)?;
    if meta.schema != META_SCHEMA {
        return Err(invalid(format!(
            "refusing to write asset metadata with schema {}",
            meta.schema
        )));
    }
    let path = meta_path(root, meta.kind, &meta.id);
    if path.exists() {
        match read(root, meta.kind, &meta.id) {
            Ok(Some(_)) => {}
            Ok(None) | Err(_) => {
                return Err(internal(format!(
                    "the asset metadata {} is unreadable; refusing to overwrite it",
                    path.display()
                )));
            }
        }
    }
    if !meta.deleted {
        if meta.files.is_empty() {
            return Err(invalid(format!(
                "the {}/{} metadata has no files[] index; a non-deleted asset needs its file list",
                kind_key(meta.kind),
                meta.id
            )));
        }
        if meta.kind == AssetKind::Mcp {
            let expected = format!("{}.toml", meta.id);
            if meta.files.len() != 1 || meta.files[0].relative_path != expected {
                return Err(invalid(format!(
                    "the MCP metadata {}/{} must contain exactly one files[] entry named {expected:?}",
                    kind_key(meta.kind),
                    meta.id
                )));
            }
        }
    }
    // `contentDigest` is a cache of `files[]`, never a second source of truth.
    if let Some(expected) = meta.content_digest.as_deref() {
        if meta.files.is_empty() {
            return Err(invalid(format!(
                "the {}/{} metadata has a contentDigest but no files[] index",
                kind_key(meta.kind),
                meta.id
            )));
        }
        let derived = tree::digest_from_files(meta.kind, &meta.files);
        if expected != derived {
            return Err(invalid(format!(
                "the contentDigest of {}/{} does not match its files[] index",
                kind_key(meta.kind),
                meta.id
            )));
        }
    }

    let mut bytes = serde_json::to_vec_pretty(meta)
        .map_err(|error| internal(format!("cannot serialize the asset metadata: {error}")))?;
    bytes.push(b'\n');

    let parent = path
        .parent()
        .ok_or_else(|| internal(format!("{} has no parent directory", path.display())))?;
    fs::create_dir_all(parent).map_err(|source| {
        internal(format!(
            "cannot create the metadata directory {}: {source}",
            parent.display()
        ))
    })?;
    let mut temp = tempfile::NamedTempFile::new_in(parent)
        .map_err(|source| internal(format!("cannot create a temporary metadata file: {source}")))?;
    temp.write_all(&bytes).map_err(|source| {
        internal(format!(
            "cannot write the temporary metadata file: {source}"
        ))
    })?;
    temp.as_file()
        .sync_all()
        .map_err(|source| internal(format!("cannot sync the metadata file: {source}")))?;
    temp.persist(&path).map_err(|error| {
        internal(format!(
            "cannot replace the asset metadata {}: {}",
            path.display(),
            error.error
        ))
    })?;
    Ok(())
}

/// Every readable metadata file, sorted by kind then id. Unreadable files are
/// logged and skipped so one damaged asset cannot hide the whole library.
pub fn list(root: &Path) -> Result<Vec<AssetMeta>> {
    let mut metas = Vec::new();
    for kind in [AssetKind::Skill, AssetKind::Mcp, AssetKind::Agent] {
        let dir = root.join("meta").join(kind_key(kind));
        let entries = match fs::read_dir(&dir) {
            Ok(entries) => entries,
            Err(source) if source.kind() == std::io::ErrorKind::NotFound => continue,
            Err(source) => {
                return Err(internal(format!(
                    "cannot read the metadata directory {}: {source}",
                    dir.display()
                )));
            }
        };
        for entry in entries.flatten() {
            let path = entry.path();
            if !path.is_file() {
                continue;
            }
            let Some(id) = path
                .file_name()
                .and_then(|name| name.to_str())
                .and_then(|name| name.strip_suffix(".json"))
            else {
                continue;
            };
            if validate_id(id).is_err() {
                continue;
            }
            match read(root, kind, id) {
                Ok(Some(meta)) => metas.push(meta),
                // `read` already logged why the file was unusable.
                Ok(None) => {}
                Err(error) => eprintln!(
                    "agent-sync: skipping asset metadata {}: {error}",
                    path.display()
                ),
            }
        }
    }
    metas.sort_by(|a, b| {
        kind_rank(a.kind)
            .cmp(&kind_rank(b.kind))
            .then_with(|| a.id.cmp(&b.id))
    });
    Ok(metas)
}

/// The list rows of the asset table, with each derived state resolved.
pub fn list_summaries(root: &Path) -> Result<Vec<AssetSummary>> {
    let mut summaries = Vec::new();
    for meta in list(root)? {
        let state = state(root, &meta).unwrap_or(AssetState::Pending);
        summaries.push(AssetSummary {
            kind: meta.kind,
            id: meta.id,
            name: meta.name,
            version: meta.version,
            state,
            description: meta.description,
            updated_at: meta.updated_at,
        });
    }
    Ok(summaries)
}

/// One asset's detail: metadata, current tree and the recent commits touching
/// either the asset or its metadata. A deleted asset has no tree to show, so
/// its file list is empty instead of failing the whole detail view.
pub fn detail(root: &Path, kind: AssetKind, id: &str) -> Result<AssetDetail> {
    let meta = read(root, kind, id)?.ok_or_else(|| {
        AgentSyncError::new(
            AgentSyncErrorCode::AssetNotFound,
            format!("the {} asset {id} does not exist", kind_key(kind)),
        )
    })?;
    // The metadata file index is authoritative. A deleted asset has no tree to
    // show, so its empty file list is returned as-is instead of rescanning.
    let files = meta.files.clone();

    let paths = vec![meta_rel_path(kind, id), tree::asset_prefix(kind, id)];
    let recent_commits = git::log_paths(root, &paths, 10)
        .map(|commits| {
            commits
                .into_iter()
                .map(|(hash, message, at)| CommitSummary { hash, message, at })
                .collect()
        })
        .unwrap_or_default();

    Ok(AssetDetail {
        meta,
        files,
        recent_commits,
    })
}

/// The derived state, recomputed from the metadata digest and the working tree.
///
/// - `deleted` wins: the tombstone is the state.
/// - working tree matches the metadata and the paths are clean → `ready`;
///   they still have uncommitted changes → `pending` (the asset commit of a
///   metadata commit is missing, the retry case).
/// - working tree differs from the metadata: clean paths mean HEAD is behind
///   the metadata (`pending`), dirty paths mean local edits (`local_changes`).
pub fn state(root: &Path, meta: &AssetMeta) -> Result<AssetState> {
    if meta.deleted {
        return Ok(AssetState::Deleted);
    }
    // `0.0.0` is the scan's unpublished base: such an asset has never been
    // committed, so it is a local change, not a pending publication.
    if meta.version == "0.0.0" {
        return Ok(AssetState::LocalChanges);
    }
    let Some(expected) = meta.content_digest.as_deref() else {
        return Ok(AssetState::Pending);
    };
    // A metadata file whose cached digest disagrees with its own file index is
    // damaged or half-written; nothing derived from it can be trusted.
    if tree::digest_from_files(meta.kind, &meta.files) != expected {
        return Ok(AssetState::Pending);
    }

    let set = match tree::publish_set(root, meta.kind, &meta.id) {
        Ok(set) => set,
        Err(_) => return Ok(AssetState::Pending),
    };
    // Only the paths the publish set owns matter: an ignored file stays
    // untracked in the working tree, shows up in `git status`, and must not
    // make a cleanly published asset look dirty.
    let clean = set.removed.is_empty() && paths_are_clean(root, &set.files)?;

    Ok(match (set.digest == expected, clean) {
        (true, true) => AssetState::Ready,
        (true, false) => AssetState::Pending,
        (false, true) => AssetState::Pending,
        (false, false) => AssetState::LocalChanges,
    })
}

/// Whether every path in the publish set matches the index.
fn paths_are_clean(root: &Path, paths: &[String]) -> Result<bool> {
    let status = git::status_paths(root, paths)
        .map_err(|error| map_git_error("reading the asset status", error))?;
    Ok(status.trim().is_empty())
}
