//! Two-phase publishing: metadata commit and asset commit, both local.
//!
//! A publish runs the checker, keeps a snapshot of the exact bytes it is about
//! to commit under `state/staging/<type>/<id>-<version>/`, commits the metadata
//! (`meta(<type>/<id>): v<old> -> v<new>`) and then the asset
//! (`<type>(<id>): <subject> (v<new>)`). The two commits are never combined.
//! Publishing never pushes: `agent_sync_push` / `agent_sync_project_push` are
//! the only paths that upload commits, so the remote is an explicit backup.
//!
//! When the asset commit fails, the metadata is already committed; the next
//! publish sees `pending` and reuses the same version only while the working
//! tree still matches the version it records. A working tree that changed in
//! between becomes a fresh version, and the stale snapshot is discarded, so a
//! retry never overwrites newer local edits. [`abort`] undoes an unpushed
//! metadata commit.
//!
//! The v2 publisher never calls the legacy whole-store `Store::push`: that
//! method stages everything with `add -A` and can publish a metadata-only
//! commit. Only the explicit path sets in this module reach git.

use std::collections::HashSet;
use std::fs;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use walkdir::WalkDir;

use crate::assets::{
    AgentSyncError, AgentSyncErrorCode, AssetKind, AssetMeta, AssetState, Bump, PublishOutcome,
    PublishRequest, PublishSet, PushOutcome, Result, SupportedAgentsOutcome,
};
use crate::error::Error as StoreError;
use crate::model::AgentId;
use crate::security::secret_scan;
use crate::store::git;

use super::{check, meta, repo, tree};

const STAGING_DIR: &str = "staging";

fn internal(message: impl Into<String>) -> AgentSyncError {
    AgentSyncError::new(AgentSyncErrorCode::Internal, message)
}

fn invalid(message: impl Into<String>) -> AgentSyncError {
    AgentSyncError::new(AgentSyncErrorCode::InvalidInput, message)
}

fn map_git_error(context: &str, error: StoreError) -> AgentSyncError {
    if let StoreError::Git(message) = &error
        && is_push_rejection(message)
    {
        return AgentSyncError::new(
            AgentSyncErrorCode::GitConflict,
            format!("{context}: {error}"),
        );
    }
    let code = match error {
        StoreError::PathEscape { .. } | StoreError::SymlinkEscape(_) => {
            AgentSyncErrorCode::PathEscape
        }
        StoreError::InvalidRemote(_) => AgentSyncErrorCode::InvalidInput,
        _ => AgentSyncErrorCode::Internal,
    };
    AgentSyncError::new(code, format!("{context}: {error}"))
}

fn is_push_rejection(message: &str) -> bool {
    let message = message.to_lowercase();
    message.contains("[rejected]")
        || message.contains("non-fast-forward")
        || message.contains("fetch first")
        || message.contains("failed to push some refs")
}

fn now_secs() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|elapsed| elapsed.as_secs() as i64)
        .unwrap_or(0)
}

fn parse_version(version: &str) -> (u64, u64, u64) {
    let mut parts = version.split('.');
    let mut next = || {
        parts
            .next()
            .and_then(|part| part.trim().parse::<u64>().ok())
            .unwrap_or(0)
    };
    let major = next();
    let minor = next();
    let patch = next();
    (major, minor, patch)
}

pub(crate) fn bump_version(version: &str, bump: Bump) -> String {
    let (mut major, mut minor, mut patch) = parse_version(version);
    match bump {
        Bump::Major => {
            major += 1;
            minor = 0;
            patch = 0;
        }
        Bump::Minor => {
            minor += 1;
            patch = 0;
        }
        Bump::Patch => patch += 1,
    }
    format!("{major}.{minor}.{patch}")
}

fn staging_dir(state_root: &Path, kind: AssetKind, id: &str, version: &str) -> PathBuf {
    state_root
        .join(STAGING_DIR)
        .join(meta::kind_key(kind))
        .join(format!("{id}-{version}"))
}

fn to_slash(path: &Path) -> Option<String> {
    let mut out = String::new();
    for component in path.components() {
        match component {
            std::path::Component::Normal(part) => {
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

fn write_file(path: &Path, bytes: &[u8]) -> Result<()> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|source| {
            internal(format!(
                "cannot create the staging directory {}: {source}",
                parent.display()
            ))
        })?;
    }
    fs::write(path, bytes).map_err(|source| {
        internal(format!(
            "cannot write the staging file {}: {source}",
            path.display()
        ))
    })
}

/// Copy the publish set bytes into the staging directory. The snapshot is
/// built under a temporary name and renamed, so a crash mid-copy cannot leave
/// a half-written snapshot that a retry would then trust.
fn snapshot_to_staging(
    root: &Path,
    kind: AssetKind,
    id: &str,
    set: &PublishSet,
    staging: &Path,
) -> Result<()> {
    let temporary = staging.with_file_name(format!(
        "{}.tmp",
        staging
            .file_name()
            .and_then(|name| name.to_str())
            .unwrap_or("staging")
    ));
    if temporary.exists() {
        fs::remove_dir_all(&temporary).map_err(|source| {
            internal(format!(
                "cannot clear the temporary staging directory {}: {source}",
                temporary.display()
            ))
        })?;
    }
    for repo_path in &set.files {
        let relative = tree::asset_relative(kind, id, repo_path).ok_or_else(|| {
            internal(format!(
                "the publish set path {repo_path} does not belong to {}/{}",
                meta::kind_key(kind),
                id
            ))
        })?;
        let bytes = fs::read(root.join(repo_path))
            .map_err(|source| internal(format!("cannot read {repo_path} for staging: {source}")))?;
        write_file(&temporary.join(relative), &bytes)?;
    }
    if staging.exists() {
        fs::remove_dir_all(staging).map_err(|source| {
            internal(format!(
                "cannot clear the old staging directory {}: {source}",
                staging.display()
            ))
        })?;
    }
    fs::rename(&temporary, staging).map_err(|source| {
        internal(format!(
            "cannot move the staging snapshot into {}: {source}",
            staging.display()
        ))
    })
}

fn walk_files(dir: &Path) -> Vec<(String, PathBuf)> {
    let mut files = Vec::new();
    if !dir.is_dir() {
        return files;
    }
    for entry in WalkDir::new(dir).follow_links(false).into_iter().flatten() {
        if entry.depth() == 0 || !entry.file_type().is_file() {
            continue;
        }
        let Ok(relative) = entry.path().strip_prefix(dir) else {
            continue;
        };
        if let Some(relative) = to_slash(relative) {
            files.push((relative, entry.path().to_path_buf()));
        }
    }
    files.sort_by(|a, b| a.0.cmp(&b.0));
    files
}

/// Restore the staging snapshot over the working-tree draft. A retry consumes
/// the snapshot instead of rereading the (possibly changed) source, so the
/// retry always converges on the version the metadata already records.
fn restore_staging(root: &Path, kind: AssetKind, id: &str, staging: &Path) -> Result<()> {
    let files = walk_files(staging);
    if files.is_empty() {
        return Err(internal(format!(
            "the staging snapshot {} is empty; cannot retry the publication",
            staging.display()
        )));
    }

    if kind == AssetKind::Mcp {
        let relative = tree::entry_name(kind, id);
        let Some((_, source)) = files.iter().find(|(path, _)| path == &relative) else {
            return Err(internal(format!(
                "the staging snapshot {} has no {relative}",
                staging.display()
            )));
        };
        let bytes = fs::read(source)
            .map_err(|error| internal(format!("cannot read the staged file: {error}")))?;
        return write_file(&root.join(tree::asset_prefix(kind, id)), &bytes);
    }

    let dir = root.join(tree::asset_dir_rel(kind, id));
    let keep: HashSet<String> = files.iter().map(|(path, _)| path.clone()).collect();
    for (relative, source) in &files {
        let bytes = fs::read(source).map_err(|error| {
            internal(format!("cannot read the staged file {relative}: {error}"))
        })?;
        write_file(&dir.join(relative), &bytes)?;
    }

    // A file the previous draft had but the snapshot does not must not survive
    // into the retried commit: the digest covers exactly the snapshot set.
    if dir.is_dir() {
        for (relative, path) in walk_files(&dir) {
            if !keep.contains(&relative) {
                fs::remove_file(&path).map_err(|source| {
                    internal(format!(
                        "cannot remove the stale draft {}: {source}",
                        path.display()
                    ))
                })?;
            }
        }
    }
    Ok(())
}

/// Whether the retried version's snapshot exists for this asset.
fn has_staging(state_root: &Path, kind: AssetKind, id: &str, version: &str) -> bool {
    staging_dir(state_root, kind, id, version).is_dir()
}

/// Remove every staging snapshot of this asset, whatever its version.
fn clear_staging(state_root: &Path, kind: AssetKind, id: &str) {
    let dir = state_root.join(STAGING_DIR).join(meta::kind_key(kind));
    let entries = match fs::read_dir(&dir) {
        Ok(entries) => entries,
        Err(_) => return,
    };
    let prefix = format!("{id}-");
    for entry in entries.flatten() {
        let name = entry.file_name();
        let Some(name) = name.to_str() else {
            continue;
        };
        let Some(version) = name.strip_prefix(&prefix) else {
            continue;
        };
        if version.chars().all(|ch| ch.is_ascii_digit() || ch == '.') {
            let _ = fs::remove_dir_all(entry.path());
        }
    }
}

fn supported_agents(existing: Option<&AssetMeta>) -> Vec<String> {
    existing
        .map(|meta| meta.supported_agents.clone())
        .filter(|agents| !agents.is_empty())
        .unwrap_or_else(|| {
            AgentId::ALL
                .iter()
                .map(|agent| agent.as_str().to_string())
                .collect()
        })
}

fn build_meta(
    request: &PublishRequest,
    existing: Option<&AssetMeta>,
    version: &str,
    set: &PublishSet,
    files: &[crate::assets::AssetFile],
) -> AssetMeta {
    let now = now_secs();
    let kind = request.kind;
    AssetMeta {
        schema: meta::META_SCHEMA,
        kind,
        id: request.id.clone(),
        name: existing
            .map(|meta| meta.name.clone())
            .filter(|name| !name.is_empty())
            .unwrap_or_else(|| request.id.clone()),
        description: existing
            .map(|meta| meta.description.clone())
            .unwrap_or_default(),
        remark: existing.map(|meta| meta.remark.clone()).unwrap_or_default(),
        version: version.to_string(),
        deleted: false,
        content_digest: Some(set.digest.clone()),
        entry: match kind {
            AssetKind::Mcp => None,
            _ => Some(tree::entry_name(kind, &request.id)),
        },
        // The file index is rebuilt from the working tree, never copied from
        // the source or an older metadata file.
        files: files.to_vec(),
        exclude: existing
            .map(|meta| meta.exclude.clone())
            .unwrap_or_default(),
        include: existing
            .map(|meta| meta.include.clone())
            .unwrap_or_default(),
        created_at: existing.map(|meta| meta.created_at).unwrap_or(now),
        base_global_version: existing.and_then(|meta| meta.base_global_version.clone()),
        supported_agents: supported_agents(existing),
        large_files: existing
            .map(|meta| meta.large_files.clone())
            .unwrap_or_default(),
    }
}

/// Commit the metadata of one asset. Writing is part of the step: callers hand
/// over the finalized metadata and this function makes it the committed
/// `meta/<type>/<id>.json`.
pub fn commit_meta(root: &Path, meta: &AssetMeta) -> Result<String> {
    meta::validate_id(&meta.id)?;
    let previous = meta::read(root, meta.kind, &meta.id)?
        .map(|existing| existing.version)
        .filter(|version| !version.is_empty())
        .unwrap_or_else(|| "0.0.0".to_string());
    meta::write(root, meta)?;

    let path = meta::meta_rel_path(meta.kind, &meta.id);
    git::add_paths(root, std::slice::from_ref(&path))
        .map_err(|error| map_git_error("staging the asset metadata", error))?;
    let message = format!(
        "meta({}/{}): v{} -> v{}",
        meta::kind_key(meta.kind),
        meta.id,
        previous,
        meta.version
    );
    git::commit_paths(root, std::slice::from_ref(&path), &message)
        .map_err(|error| map_git_error("committing the asset metadata", error))
}

/// Commit the asset tree exactly as the publish set describes it.
pub fn commit_asset(root: &Path, kind: AssetKind, id: &str) -> Result<String> {
    commit_asset_with_subject(root, kind, id, None)
}

fn commit_asset_with_subject(
    root: &Path,
    kind: AssetKind,
    id: &str,
    subject: Option<&str>,
) -> Result<String> {
    let meta = meta::read(root, kind, id)?.ok_or_else(|| {
        AgentSyncError::new(
            AgentSyncErrorCode::AssetNotFound,
            format!(
                "the {} asset {id} has no metadata to commit",
                meta::kind_key(kind)
            ),
        )
    })?;

    let set = tree::publish_set(root, kind, id)?;
    if !set.files.is_empty() {
        git::add_paths(root, &set.files)
            .map_err(|error| map_git_error("staging the asset files", error))?;
    }
    if !set.removed.is_empty() {
        git::rm_paths(root, &set.removed)
            .map_err(|error| map_git_error("staging the removed asset files", error))?;
    }

    let mut paths = set.files.clone();
    paths.extend(set.removed.iter().cloned());
    paths.sort();
    paths.dedup();
    if paths.is_empty() {
        return git::rev_parse(root, "HEAD")
            .map_err(|error| map_git_error("reading the asset commit", error));
    }

    let default_subject = if meta.deleted { "remove" } else { "publish" };
    let subject = subject
        .map(str::trim)
        .filter(|subject| !subject.is_empty())
        .unwrap_or(default_subject);
    let message = format!(
        "{}({}): {} (v{})",
        meta::kind_key(kind),
        id,
        subject,
        meta.version
    );
    git::commit_paths(root, &paths, &message)
        .map_err(|error| map_git_error("committing the asset files", error))
}

/// Whether the committed asset tree matches the metadata digest. `false` is
/// the `pending_failed` state: the commits exist but the tree disagrees.
fn head_matches_metadata(root: &Path, meta: &AssetMeta) -> Result<bool> {
    let Some(expected) = meta.content_digest.as_deref() else {
        return Ok(false);
    };
    let set = tree::publish_set(root, meta.kind, &meta.id)?;
    if !set.removed.is_empty() {
        return Ok(false);
    }
    let status = git::status_paths(root, &set.files)
        .map_err(|error| map_git_error("reading the asset status after the commit", error))?;
    if !status.trim().is_empty() {
        return Ok(false);
    }
    if set.digest != expected {
        return Ok(false);
    }

    // The committed asset tree must be exactly the file index the metadata
    // records. A mismatch is a half-finished publication (`pending`), not a
    // ready asset.
    let mut expected_paths: Vec<String> = meta
        .files
        .iter()
        .map(|file| tree::repo_relative(meta.kind, &meta.id, &file.relative_path))
        .collect();
    expected_paths.sort();
    if expected_paths.is_empty() {
        return Ok(false);
    }
    let mut head_paths = git::ls_tree(root, "HEAD", &tree::asset_prefix(meta.kind, &meta.id))
        .map_err(|error| map_git_error("reading the committed asset tree", error))?;
    head_paths.sort();
    Ok(head_paths == expected_paths)
}

/// Scan what a push would publish, then push. Only local commits on the
/// current branch move; no fetch-and-merge, no rebase.
fn push_only_with(root: &Path, allow_secrets: bool) -> Result<PushOutcome> {
    let branch = git::current_branch(root)
        .map_err(|error| map_git_error("reading the store branch", error))?;
    if branch.is_empty() || branch == "HEAD" {
        return Err(internal(
            "the store has no branch to push — create a commit first",
        ));
    }
    if !git::has_remote(root) {
        return Ok(PushOutcome {
            pushed: false,
            ahead: 0,
            message: "no remote configured".to_string(),
        });
    }

    if git::fetch(root).is_err() {
        return Ok(PushOutcome {
            pushed: false,
            ahead: 0,
            message: "cannot reach the remote".to_string(),
        });
    }
    let remote_exists = git::remote_branch_exists(root, &branch)
        .map_err(|error| map_git_error("reading the remote branch", error))?;
    let ahead = if remote_exists {
        git::commits_ahead(root, &branch)
            .map_err(|error| map_git_error("counting the unpushed commits", error))?
    } else {
        git::commit_count_head(root)
            .map_err(|error| map_git_error("counting the local commits", error))?
    };
    if ahead == 0 {
        return Ok(PushOutcome {
            pushed: false,
            ahead: 0,
            message: "nothing to push".to_string(),
        });
    }

    if !allow_secrets {
        let base = git::outgoing_base(&branch, remote_exists);
        let outgoing = git::diff_range(root, &base, "HEAD")
            .map_err(|error| map_git_error("scanning the outgoing commits", error))?;
        secret_scan::scan_or_reject(&outgoing, false).map_err(|error| {
            AgentSyncError::new(
                AgentSyncErrorCode::SecretDetected,
                format!("the outgoing commits were rejected: {error}"),
            )
        })?;
    }

    git::push_only(root).map_err(|error| map_git_error("pushing the store", error))?;
    Ok(PushOutcome {
        pushed: true,
        ahead,
        message: format!("pushed {ahead} commit(s)"),
    })
}

/// Retry the push of commits that are already local (`committed_unpushed`).
pub fn push_only(root: &Path) -> Result<PushOutcome> {
    push_only_with(root, false)
}

/// Read the metadata committed at `HEAD`, if any. The scan writes metadata in
/// the working tree, so the version being bumped must come from HEAD — not
/// from the scanned working copy — or a normal edit would republish under the
/// old version.
pub(crate) fn read_head_meta(
    root: &Path,
    kind: AssetKind,
    id: &str,
) -> Result<Option<AssetMeta>> {
    if git::rev_parse(root, "HEAD").is_err() {
        return Ok(None);
    }
    let path = meta::meta_rel_path(kind, id);
    if !git::ls_tree(root, "HEAD", &path)
        .map_err(|error| map_git_error("reading the committed asset metadata", error))?
        .iter()
        .any(|candidate| candidate == &path)
    {
        return Ok(None);
    }
    let raw = git::show_file(root, "HEAD", &path)
        .map_err(|error| map_git_error("reading the committed asset metadata", error))?;
    serde_json::from_str(&raw).map(Some).map_err(|error| {
        internal(format!(
            "cannot parse the committed metadata {path}: {error}"
        ))
    })
}

/// Publish one asset: check, snapshot, metadata commit, asset commit. Every
/// commit stays local; `push_only` is the only path that uploads.
pub fn publish(root: &Path, state_root: &Path, request: &PublishRequest) -> Result<PublishOutcome> {
    repo::ensure_openable(root)?;
    meta::validate_id(&request.id)?;

    let existing = meta::read(root, request.kind, &request.id)?;
    let head_meta = read_head_meta(root, request.kind, &request.id)?;
    let previous_version = head_meta
        .as_ref()
        .map(|meta| meta.version.clone())
        .filter(|version| !version.is_empty())
        .unwrap_or_else(|| "0.0.0".to_string());
    let previous_staging = staging_dir(state_root, request.kind, &request.id, &previous_version);
    let current_set = tree::publish_set(root, request.kind, &request.id)?;

    // Publishing an unchanged, ready asset is a no-op: no version bump and no
    // empty metadata commit. A pending HEAD is handled by the retry path below.
    if let Some(head) = head_meta.as_ref()
        && head.content_digest.as_deref() == Some(current_set.digest.as_str())
        && !head.deleted
        && head.version != "0.0.0"
        && current_set.removed.is_empty()
        && matches!(meta::state(root, head)?, AssetState::Ready)
    {
        clear_staging(state_root, request.kind, &request.id);
        let head_commit = git::rev_parse(root, "HEAD")
            .map_err(|error| map_git_error("reading the asset commit", error))?;
        return Ok(PublishOutcome {
            meta_commit: head_commit,
            asset_commit: None,
            version: head.version.clone(),
            pushed: false,
            pending: false,
        });
    }

    let head_pending = match head_meta.as_ref() {
        Some(head) if !head.deleted && head.version != "0.0.0" => {
            matches!(meta::state(root, head)?, AssetState::Pending)
        }
        _ => false,
    };
    // A retry may reuse the committed version only while the working tree still
    // holds what that version records, either directly or through the staging
    // snapshot. Once the editable files moved on, the retry must publish a new
    // version instead of restoring the old snapshot over the newer edits.
    let workspace_matches_head = head_meta.as_ref().is_some_and(|head| {
        head.content_digest.as_deref() == Some(current_set.digest.as_str())
            && current_set.removed.is_empty()
    });
    let snapshot_present = previous_staging.is_dir();
    let snapshot_matches_workspace =
        snapshot_present && staging_matches_workspace(root, request.kind, &request.id, &previous_staging)?;
    let retry = head_pending && (workspace_matches_head || snapshot_matches_workspace);
    let version = if retry {
        previous_version.clone()
    } else {
        bump_version(&previous_version, request.bump)
    };
    let staging = staging_dir(state_root, request.kind, &request.id, &version);

    if retry {
        // A snapshot that already equals the working tree needs no restore; a
        // working tree that still matches HEAD does not need one either.
        if snapshot_matches_workspace && !workspace_matches_head {
            restore_staging(root, request.kind, &request.id, &previous_staging)?;
        }
    } else if snapshot_present {
        // The abandoned pending version's snapshot must not leak into the new
        // version.
        clear_staging(state_root, request.kind, &request.id);
    }

    let report = check::check_changed(root, request.kind, &request.id)?;
    if !report.blocked.is_empty() && !request.allow_secrets {
        let first = &report.blocked[0];
        return Err(AgentSyncError::new(
            AgentSyncErrorCode::CheckBlocked,
            format!(
                "the publication of {}/{} is blocked by {} finding(s); the first is {}: {}",
                meta::kind_key(request.kind),
                request.id,
                report.blocked.len(),
                first.path,
                first.message
            ),
        )
        .with_detail(
            report
                .blocked
                .iter()
                .map(|finding| format!("{}: {}", finding.path, finding.rule))
                .collect::<Vec<_>>()
                .join("; "),
        ));
    }

    let set = tree::publish_set(root, request.kind, &request.id)?;
    let files = tree::collect(root, request.kind, &request.id)?.files;
    if tree::digest_from_files(request.kind, &files) != set.digest {
        return Err(internal(format!(
            "the asset tree of {}/{} disagrees with its file index",
            meta::kind_key(request.kind),
            request.id
        )));
    }
    if !has_staging(state_root, request.kind, &request.id, &version) {
        snapshot_to_staging(root, request.kind, &request.id, &set, &staging)?;
    }

    let new_meta = build_meta(request, existing.as_ref(), &version, &set, &files);
    let meta_commit = commit_meta(root, &new_meta)?;
    let asset_commit =
        commit_asset_with_subject(root, request.kind, &request.id, request.subject.as_deref())?;

    let pending = !head_matches_metadata(root, &new_meta)?;
    if !pending {
        let _ = fs::remove_dir_all(&staging);
    }

    Ok(PublishOutcome {
        meta_commit,
        asset_commit: Some(asset_commit),
        version,
        pushed: false,
        pending,
    })
}

/// Whether the staging snapshot holds exactly the publishable working-tree
/// bytes. A retry may restore it only when it is byte-identical to what the
/// user has now; anything else would overwrite newer edits.
fn staging_matches_workspace(
    root: &Path,
    kind: AssetKind,
    id: &str,
    staging: &Path,
) -> Result<bool> {
    let staged = walk_files(staging);
    if staged.is_empty() {
        return Ok(false);
    }
    let set = tree::publish_set(root, kind, id)?;
    if set.files.len() != staged.len() {
        return Ok(false);
    }
    let working_base = if kind == AssetKind::Mcp {
        root.join(tree::asset_prefix(kind, id))
    } else {
        root.join(tree::asset_dir_rel(kind, id))
    };
    for (relative, staged_path) in &staged {
        let working_path = if kind == AssetKind::Mcp {
            working_base.clone()
        } else {
            working_base.join(relative)
        };
        let staged_bytes = fs::read(staged_path)
            .map_err(|error| internal(format!("cannot read the staged file: {error}")))?;
        let Ok(working_bytes) = fs::read(&working_path) else {
            return Ok(false);
        };
        if staged_bytes != working_bytes {
            return Ok(false);
        }
    }
    Ok(true)
}

/// Validate a caller-supplied supported-agent list and normalize it.
///
/// An empty list means "all agents" and is kept empty; duplicates and unknown
/// ids are rejected so a typo never silently narrows an asset to nothing.
fn normalize_supported_agents(agents: &[String]) -> Result<Vec<String>> {
    let mut out = Vec::new();
    for agent in agents {
        let known = AgentId::ALL.iter().find(|known| known.as_str() == agent);
        let Some(known) = known else {
            return Err(invalid(format!("unknown agent id {agent:?}")));
        };
        let name = known.as_str().to_string();
        if !out.contains(&name) {
            out.push(name);
        }
    }
    out.sort();
    Ok(out)
}

/// Edit `meta.supportedAgents` only.
///
/// This is a metadata-only commit: the asset files are not staged, rewritten
/// or versioned as content. A published asset gets a patch bump (the same
/// convention as other metadata edits) and the documented
/// `meta(<type>/<id>): supported agents: …` subject. An unpublished
/// working-tree asset is updated in place without creating a commit — there
/// is no published version to attach it to yet.
pub fn set_supported_agents(
    root: &Path,
    kind: AssetKind,
    id: &str,
    agents: &[String],
) -> Result<SupportedAgentsOutcome> {
    meta::validate_id(id)?;
    let agents = normalize_supported_agents(agents)?;
    let existing = meta::read(root, kind, id)?.ok_or_else(|| {
        AgentSyncError::new(
            AgentSyncErrorCode::AssetNotFound,
            format!("the {} asset {id} does not exist", meta::kind_key(kind)),
        )
    })?;
    if existing.deleted {
        return Err(invalid(format!(
            "{}/{} is marked deleted; its supported agents cannot be edited",
            meta::kind_key(kind),
            id
        )));
    }

    let head_meta = read_head_meta(root, kind, id)?;
    let published = head_meta
        .as_ref()
        .is_some_and(|meta| !meta.deleted && meta.version != "0.0.0");
    let version = if published {
        let previous = head_meta
            .as_ref()
            .map(|meta| meta.version.clone())
            .unwrap_or_else(|| "0.0.0".to_string());
        bump_version(&previous, Bump::Patch)
    } else {
        existing.version.clone()
    };

    let mut updated = existing;
    updated.supported_agents = agents.clone();
    updated.version = version.clone();
    meta::write(root, &updated)?;

    if !published {
        return Ok(SupportedAgentsOutcome {
            agents,
            version,
            committed: false,
            meta_commit: None,
            pushed: false,
        });
    }

    let path = meta::meta_rel_path(kind, id);
    git::add_paths(root, std::slice::from_ref(&path))
        .map_err(|error| map_git_error("staging the supported agents", error))?;
    let list = if agents.is_empty() {
        "all".to_string()
    } else {
        agents.join(", ")
    };
    let message = format!(
        "meta({}/{id}): supported agents: {list}",
        meta::kind_key(kind)
    );
    let commit = git::commit_paths(root, std::slice::from_ref(&path), &message)
        .map_err(|error| map_git_error("committing the supported agents", error))?;

    Ok(SupportedAgentsOutcome {
        agents,
        version,
        committed: true,
        meta_commit: Some(commit),
        pushed: false,
    })
}

/// Undo an unpushed metadata commit and discard its staging snapshot.
///
/// The latest commit must be this asset's metadata commit; an asset commit on
/// top, or a commit that already reached the remote, is not abortable. The
/// working-tree draft itself stays in place, so the asset returns to the
/// pre-publish draft state.
pub fn abort(root: &Path, state_root: &Path, kind: AssetKind, id: &str) -> Result<()> {
    meta::validate_id(id)?;
    let Some(existing) = meta::read(root, kind, id)? else {
        clear_staging(state_root, kind, id);
        return Ok(());
    };
    let meta_path = meta::meta_rel_path(kind, id);
    // An unpublished scan metadata file (0.0.0) is not a commit to undo.
    let meta_in_head = git::rev_parse(root, "HEAD").is_ok()
        && git::ls_tree(root, "HEAD", &meta_path)
            .map(|paths| paths.iter().any(|path| path == &meta_path))
            .unwrap_or(false);
    if !meta_in_head {
        clear_staging(state_root, kind, id);
        return Ok(());
    }

    let branch = git::current_branch(root)
        .map_err(|error| map_git_error("reading the store branch", error))?;
    let remote_exists = !branch.is_empty()
        && branch != "HEAD"
        && git::remote_branch_exists(root, &branch).unwrap_or(false);
    let ahead = if remote_exists {
        git::commits_ahead(root, &branch)
            .map_err(|error| map_git_error("counting the unpushed commits", error))?
    } else {
        git::commit_count_head(root)
            .map_err(|error| map_git_error("counting the local commits", error))?
    };
    if ahead == 0 {
        return Err(invalid(format!(
            "{}/{} has no unpushed commit to abort",
            meta::kind_key(kind),
            id
        )));
    }

    let head =
        git::rev_parse(root, "HEAD").map_err(|error| map_git_error("reading HEAD", error))?;
    let last_meta_commit = git::log_paths(root, std::slice::from_ref(&meta_path), 1)
        .map_err(|error| map_git_error("reading the metadata commit", error))?;
    if last_meta_commit.first().map(|(hash, _, _)| hash.as_str()) != Some(head.as_str()) {
        return Err(invalid(format!(
            "the latest commit is not the metadata commit of {}/{}; only an unpublished metadata commit can be aborted",
            meta::kind_key(kind),
            id
        )));
    }

    git::reset_mixed_to(root, "HEAD~1")
        .map_err(|error| map_git_error("undoing the metadata commit", error))?;

    // Put the previous metadata back so the next publish starts from the
    // state HEAD actually records.
    let previous_exists = git::ls_tree(root, "HEAD", &meta_path)
        .map(|paths| paths.iter().any(|path| path == &meta_path))
        .unwrap_or(false);
    if previous_exists {
        git::checkout_paths(root, std::slice::from_ref(&meta_path))
            .map_err(|error| map_git_error("restoring the previous metadata", error))?;
    } else if let Ok(collected) = tree::collect(root, kind, id) {
        // The scan created the working-tree metadata at `0.0.0` before the
        // first publish. Restore that unpublished state instead of making the
        // asset disappear from the list.
        let files = collected.files;
        let unpublished = AssetMeta {
            schema: meta::META_SCHEMA,
            kind,
            id: id.to_string(),
            name: existing.name,
            description: existing.description,
            remark: existing.remark,
            version: "0.0.0".to_string(),
            deleted: false,
            content_digest: Some(tree::digest_from_files(kind, &files)),
            entry: match kind {
                AssetKind::Mcp => None,
                _ => Some(tree::entry_name(kind, id)),
            },
            files,
            exclude: existing.exclude,
            include: existing.include,
            created_at: existing.created_at,
            base_global_version: existing.base_global_version,
            supported_agents: existing.supported_agents,
            large_files: existing.large_files,
        };
        meta::write(root, &unpublished)?;
    } else {
        let path = root.join(&meta_path);
        if path.exists() {
            fs::remove_file(&path).map_err(|source| {
                internal(format!(
                    "cannot remove the aborted metadata {}: {source}",
                    path.display()
                ))
            })?;
        }
    }

    clear_staging(state_root, kind, id);
    Ok(())
}
