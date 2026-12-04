//! Project stores: one git worktree and one orphan branch per registered
//! project, forked from the main store.
//!
//! Installing into a project first makes sure a project store exists at
//! `<data dir>/agent-sync/repo-<projectId>` — a worktree of the main
//! repository on an orphan branch named after the project id. The branch's
//! first commit holds only the store marker and `.gitattributes`, exactly
//! like a freshly initialized main store, so the project's history carries
//! only the assets that were forked into it.
//!
//! Forking copies the publishable bytes of a main-store asset into the
//! project store and records, for the first time, `meta.baseGlobalVersion`:
//! the main-store version the fork was taken from. A later install re-forks
//! when the main store has moved on, but never overwrites a project copy that
//! carries local changes at the same base version.
//!
//! There is deliberately no delete path here yet: removing a worktree or a
//! branch is a TODO, and every failure mode below is an explicit error.

use std::collections::BTreeSet;
use std::fs;
use std::path::{Component, Path, PathBuf};

use sha2::{Digest, Sha256};
use walkdir::WalkDir;

use crate::assets::{
    AgentSyncError, AgentSyncErrorCode, AssetKind, AssetState, ForkOutcome, InstalledSelection,
    ProjectAssetSummary, ProjectStoreStatus, Result,
};
use crate::error::Error as StoreError;
use crate::store::git;

use super::{meta, publish, repo, tree};

/// Branch names git treats as pseudo-refs; a lowercase id must not collide
/// with them on case-insensitive filesystems.
const RESERVED_BRANCH_NAMES: &[&str] = &["head", "heads"];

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
        _ => AgentSyncErrorCode::Internal,
    };
    AgentSyncError::new(code, format!("{context}: {error}"))
}

/// `[a-z0-9][a-z0-9-]{1,63}`, and a name git accepts as a branch. The id is
/// both the registry key and the project branch name, so it is validated when
/// the project is saved and again before the store is created.
pub fn validate_project_id(id: &str) -> Result<()> {
    let bytes = id.as_bytes();
    let valid = bytes.len() >= 2
        && bytes.len() <= 64
        && bytes
            .iter()
            .all(|byte| byte.is_ascii_lowercase() || byte.is_ascii_digit() || *byte == b'-')
        && (bytes[0].is_ascii_lowercase() || bytes[0].is_ascii_digit());
    if !valid {
        return Err(invalid(format!(
            "invalid project id {id:?}: ids must match [a-z0-9][a-z0-9-]{{1,63}}"
        )));
    }
    if RESERVED_BRANCH_NAMES.contains(&id) {
        return Err(invalid(format!(
            "invalid project id {id:?}: the name is reserved by git as a branch"
        )));
    }
    Ok(())
}

/// The project store directory inside the agent-sync data directory: the main
/// store is `repo`, a project store is `repo-<projectId>`.
pub fn store_path(data_dir: &Path, project_id: &str) -> PathBuf {
    data_dir.join(format!("repo-{project_id}"))
}

/// The per-project slice of the state directory, used for the staging
/// snapshots of publishes into a project store:
/// `<data dir>/agent-sync/state/projects/<projectId>`.
pub fn project_state_path(state_root: &Path, project_id: &str) -> PathBuf {
    state_root.join("projects").join(project_id)
}

/// Whether `root` is a valid, initialized agent-sync store (marker, layout and
/// a git repository). Used to refuse touching a `repo-<id>` directory that
/// holds something else.
fn is_valid_store(root: &Path) -> bool {
    repo::open(root).is_ok()
}

/// Make sure the project store exists, creating it on first use.
///
/// Creation is a detached worktree of the main store plus an orphan branch
/// named after the project id, cleared and re-committed so the branch's first
/// commit holds only the marker and `.gitattributes`. Every obstacle — a
/// branch taken by another worktree, a leftover branch without a worktree, a
/// directory that is not a valid store — is an explicit error.
pub fn ensure_project_store(main_root: &Path, store_root: &Path, project_id: &str) -> Result<()> {
    validate_project_id(project_id)?;
    repo::open(main_root)?;

    if store_root.exists() {
        if !is_valid_store(store_root) {
            return Err(AgentSyncError::new(
                AgentSyncErrorCode::RepoSchemaUnsupported,
                format!(
                    "{} exists but is not a valid agent-sync store (marker missing or wrong schema); remove or repair it by hand before installing into this project",
                    store_root.display()
                ),
            ));
        }
        let branch = git::current_branch(store_root)
            .map_err(|error| map_git_error("reading the project store branch", error))?;
        if branch != project_id {
            return Err(invalid(format!(
                "the project store at {} is on branch {branch:?}, not {project_id:?}; repair it by hand before installing",
                store_root.display()
            )));
        }
        return Ok(());
    }

    let taken = git::worktree_branches(main_root)
        .map_err(|error| map_git_error("listing the main store worktrees", error))?;
    if taken.iter().any(|branch| branch == project_id) {
        return Err(invalid(format!(
            "the branch {project_id} is already checked out in another worktree of the main store; remove that worktree by hand first"
        )));
    }
    if git::local_branch_exists(main_root, project_id)
        .map_err(|error| map_git_error("checking the project branch", error))?
    {
        return Err(invalid(format!(
            "the branch {project_id} already exists in the main store without a worktree; remove it by hand first"
        )));
    }

    git::worktree_add_detached(main_root, store_root)
        .map_err(|error| map_git_error("adding the project worktree", error))?;

    // The worktree starts as a checkout of the main store's HEAD. Rebuild it
    // as an empty orphan branch so the project history carries only project
    // assets. Everything removed here is the worktree's own copy; the main
    // store is untouched.
    let creation = (|| -> Result<()> {
        git::checkout_orphan(store_root, project_id)
            .map_err(|error| map_git_error("starting the orphan project branch", error))?;
        git::rm_all(store_root)
            .map_err(|error| map_git_error("clearing the project worktree", error))?;
        repo::write_fresh_layout(store_root)?;
        let marker = repo::MARKER_FILE;
        let attributes = repo::GITATTRIBUTES_FILE;
        git::add_paths(store_root, &[marker.to_string(), attributes.to_string()])
            .map_err(|error| map_git_error("staging the project store marker", error))?;
        git::commit_paths(
            store_root,
            &[marker.to_string(), attributes.to_string()],
            &format!("chore: initialize project store {project_id}"),
        )
        .map_err(|error| map_git_error("committing the project store marker", error))?;
        Ok(())
    })();
    if let Err(error) = creation {
        // A half-created worktree is worse than none: drop the worktree
        // registration and the directory so the next attempt starts clean.
        let target = store_root.to_string_lossy().into_owned();
        let _ = git_run_quiet(main_root, &["worktree", "remove", "--force", "--", &target]);
        let _ = fs::remove_dir_all(store_root);
        return Err(error);
    }
    Ok(())
}

fn git_run_quiet(root: &Path, args: &[&str]) -> std::io::Result<std::process::Output> {
    crate::proc::hidden("git")
        .arg("-C")
        .arg(root)
        .args(args)
        .output()
}

/// The status card of the project assets tab: worktree path, branch, HEAD,
/// cleanliness and how many commits have not reached `origin/<branch>` yet.
///
/// A directory that does not exist reports `initialized: false`; a directory
/// that exists but is not a valid store is an error the page renders.
pub fn project_status(store_root: &Path, project_id: &str) -> Result<ProjectStoreStatus> {
    if !store_root.join(".git").exists() {
        return Ok(ProjectStoreStatus {
            project_id: project_id.to_string(),
            path: store_root.display().to_string(),
            initialized: false,
            branch: String::new(),
            head: None,
            clean: true,
            commits_ahead: 0,
            remote: None,
        });
    }
    let status = repo::status(store_root)?;
    let branch = status.branch.clone();
    let commits_ahead = if branch.is_empty() {
        0
    } else if git::remote_branch_exists(store_root, &branch)
        .map_err(|error| map_git_error("checking the remote branch", error))?
    {
        git::commits_ahead(store_root, &branch)
            .map_err(|error| map_git_error("counting the unpushed commits", error))?
    } else {
        // The branch has never been pushed: every local commit is unpushed.
        git::commit_count_head(store_root)
            .map_err(|error| map_git_error("counting the local commits", error))?
    };
    Ok(ProjectStoreStatus {
        project_id: project_id.to_string(),
        path: status.path,
        initialized: status.initialized,
        branch,
        head: status.head,
        clean: status.clean,
        commits_ahead,
        remote: status.remote,
    })
}

/// The project store's asset list: version, fork source version, derived
/// state and supported agents.
pub fn project_assets(store_root: &Path) -> Result<Vec<ProjectAssetSummary>> {
    repo::ensure_openable(store_root)?;
    let mut summaries = Vec::new();
    for asset in meta::list(store_root)? {
        let state = meta::state(store_root, &asset).unwrap_or(AssetState::Pending);
        summaries.push(ProjectAssetSummary {
            kind: asset.kind,
            id: asset.id,
            name: asset.name,
            version: asset.version,
            base_global_version: asset.base_global_version,
            state,
            supported_agents: asset.supported_agents,
        });
    }
    Ok(summaries)
}

/// Fork or refresh every asset of the selection from the source store into the
/// target project store. Each asset produces at most one commit and the target
/// branch is pushed best-effort. `source_label` names the source in the commit
/// message: `main` for the main store, or the source project id.
pub fn fork_assets(
    source_root: &Path,
    target_root: &Path,
    selection: &InstalledSelection,
    source_label: &str,
) -> Result<Vec<ForkOutcome>> {
    let mut outcomes = Vec::new();
    for (kind, ids) in [
        (AssetKind::Skill, &selection.skills),
        (AssetKind::Mcp, &selection.mcp),
        (AssetKind::Agent, &selection.agents),
    ] {
        let mut ids: Vec<&String> = ids.iter().collect();
        ids.sort();
        ids.dedup();
        for id in ids {
            outcomes.push(fork_asset(
                source_root,
                target_root,
                kind,
                id,
                source_label,
            )?);
        }
    }
    Ok(outcomes)
}

/// The publishable bytes of a ready, published asset, read from the source
/// store's working tree and hashed as they are copied.
struct SourceAsset {
    head_meta: crate::assets::AssetMeta,
    version: String,
    files: Vec<(String, Vec<u8>)>,
    file_index: Vec<crate::assets::AssetFile>,
    digest: String,
}

/// Read a source asset after requiring it to be ready and published.
///
/// `Ok(Err(reason))` is a skip with a human-readable reason: the asset is
/// missing, deleted, not ready, or never published. Only a ready, published
/// asset may be forked or merged.
fn read_source_asset(
    source_root: &Path,
    kind: AssetKind,
    id: &str,
    label: &str,
) -> Result<std::result::Result<SourceAsset, String>> {
    let Some(source_meta) = meta::read(source_root, kind, id)? else {
        return Ok(Err(format!(
            "{label}: the asset does not exist in the source store"
        )));
    };
    if source_meta.deleted {
        return Ok(Err(format!(
            "{label}: the asset is marked deleted in the source store"
        )));
    }
    match meta::state(source_root, &source_meta)? {
        AssetState::Ready => {}
        state => {
            return Ok(Err(format!(
                "{label}: the source asset is {state:?}, not ready"
            )));
        }
    }

    // The copy version is what the source store's HEAD commits, not what the
    // working-tree metadata says: an unpublished metadata edit must not leak
    // into the fork or merge.
    let head_meta = publish::read_head_meta(source_root, kind, id)?.ok_or_else(|| {
        internal(format!(
            "{label}: the source store has no committed metadata at HEAD"
        ))
    })?;
    let version = head_meta.version.clone();
    if version == "0.0.0" {
        return Ok(Err(format!(
            "{label}: the source asset has never been published"
        )));
    }

    let mut files: Vec<(String, Vec<u8>)> = Vec::with_capacity(source_meta.files.len());
    for file in &source_meta.files {
        let repo_path = tree::repo_relative(kind, id, &file.relative_path);
        let bytes = fs::read(source_root.join(&repo_path)).map_err(|source| {
            internal(format!(
                "cannot read the source store file {repo_path}: {source}"
            ))
        })?;
        files.push((file.relative_path.clone(), bytes));
    }
    let file_index = file_index_of(&files);
    let digest = tree::digest_from_files(kind, &file_index);
    Ok(Ok(SourceAsset {
        head_meta,
        version,
        files,
        file_index,
        digest,
    }))
}

/// Fork one asset: copy the publishable bytes from the source store into the
/// target project store, commit metadata and content as one commit
/// (`fork[<source>](<type>/<id>): v<version>`) and push the target branch
/// best-effort.
///
/// - `noop` when the target copy already carries the same content;
/// - `skipped` with a reason when the source asset is not ready/published, the
///   target copy advanced past the version it was forked from, or it has local
///   changes;
/// - `created` / `updated` otherwise, overwriting the target copy.
pub fn fork_asset(
    source_root: &Path,
    target_root: &Path,
    kind: AssetKind,
    id: &str,
    source_label: &str,
) -> Result<ForkOutcome> {
    meta::validate_id(id)?;
    repo::ensure_openable(source_root)?;
    repo::ensure_openable(target_root)?;

    let label = format!("{}/{}", meta::kind_key(kind), id);
    let skipped = |message: String| ForkOutcome {
        kind,
        id: id.to_string(),
        action: "skipped".to_string(),
        version: None,
        pushed: false,
        message,
    };
    let source = match read_source_asset(source_root, kind, id, &label)? {
        Ok(source) => source,
        Err(reason) => return Ok(skipped(reason)),
    };
    let version = source.version.clone();

    let existing = meta::read(target_root, kind, id)?;
    let mut action = "created";
    if let Some(existing) = existing.as_ref() {
        action = "updated";
        if existing.deleted {
            return Ok(skipped(format!(
                "{label}: the asset is marked deleted in the target store"
            )));
        }
        // A dirty worktree is never overwritten, even when the metadata still
        // records the source digest.
        if meta::state(target_root, existing)? == AssetState::LocalChanges {
            return Ok(skipped(format!(
                "{label}: the target copy has local changes at v{}; not overwritten",
                existing.version
            )));
        }
        if existing.content_digest.as_deref() == Some(source.digest.as_str()) {
            return Ok(ForkOutcome {
                kind,
                id: id.to_string(),
                action: "noop".to_string(),
                version: Some(version),
                pushed: false,
                message: format!("{label}: already at v{}", existing.version),
            });
        }
        // The target may be overwritten only while it still sits on the
        // version it was forked from. A target that advanced on its own (a
        // local project publish) is never silently overwritten.
        if existing.base_global_version.as_deref() != Some(existing.version.as_str()) {
            return Ok(skipped(format!(
                "{label}: the target copy advanced to v{} since it was forked; not overwritten",
                existing.version
            )));
        }
    }

    // Files the target branch tracks today but the new copy does not carry are
    // removed, so the target mirrors the source exactly.
    let stale = stale_tracked_paths(target_root, kind, id, &source.files)?;
    write_fork_files(target_root, kind, id, &source.files)?;

    let mut new_meta = source.head_meta.clone();
    new_meta.files = source.file_index;
    new_meta.content_digest = Some(source.digest);
    new_meta.base_global_version = Some(version.clone());
    meta::write(target_root, &new_meta)?;

    let meta_path = meta::meta_rel_path(kind, id);
    let mut fresh: Vec<String> = source
        .files
        .iter()
        .map(|(relative, _)| tree::repo_relative(kind, id, relative))
        .collect();
    fresh.sort();
    let mut paths = std::slice::from_ref(&meta_path).to_vec();
    paths.extend(fresh.iter().cloned());
    paths.extend(stale.iter().cloned());
    paths.sort();
    paths.dedup();

    git::add_paths(target_root, std::slice::from_ref(&meta_path))
        .map_err(|error| map_git_error("staging the forked metadata", error))?;
    if !stale.is_empty() {
        let stale: Vec<String> = stale.iter().cloned().collect();
        git::rm_paths(target_root, &stale)
            .map_err(|error| map_git_error("staging the removed fork files", error))?;
    }
    git::add_paths(target_root, &fresh)
        .map_err(|error| map_git_error("staging the forked files", error))?;
    git::commit_paths(
        target_root,
        &paths,
        &format!("fork[{source_label}]({label}): v{version}"),
    )
    .map_err(|error| map_git_error("committing the fork", error))?;

    let (pushed, message) = push_project_store(target_root);
    Ok(ForkOutcome {
        kind,
        id: id.to_string(),
        action: action.to_string(),
        version: Some(version),
        pushed,
        message: if pushed {
            format!("{label}: forked and pushed")
        } else {
            format!("{label}: forked locally ({message})")
        },
    })
}

/// Merge every asset of the selection from the source project store into the
/// main store. Each asset produces at most one commit and the main branch is
/// pushed best-effort.
pub fn merge_assets(
    source_root: &Path,
    main_root: &Path,
    selection: &InstalledSelection,
    source_label: &str,
) -> Result<Vec<ForkOutcome>> {
    let mut outcomes = Vec::new();
    for (kind, ids) in [
        (AssetKind::Skill, &selection.skills),
        (AssetKind::Mcp, &selection.mcp),
        (AssetKind::Agent, &selection.agents),
    ] {
        let mut ids: Vec<&String> = ids.iter().collect();
        ids.sort();
        ids.dedup();
        for id in ids {
            outcomes.push(merge_asset(source_root, main_root, kind, id, source_label)?);
        }
    }
    Ok(outcomes)
}

/// Merge one project-store asset into the main store: copy the publishable
/// bytes from `source_root` into `main_root`, commit metadata and content as
/// one commit (`merge[<sourceProjectId>](<type>/<id>): v<version>`) and push
/// the main branch best-effort.
///
/// - `noop` when the main store already carries the same content;
/// - `skipped` with a reason when the source asset is not ready/published, the
///   main store does not sit on the source's `baseGlobalVersion` any more, or
///   it has local changes;
/// - `created` / `updated` otherwise. The merged metadata has
///   `baseGlobalVersion = None` and keeps the source version.
pub fn merge_asset(
    source_root: &Path,
    main_root: &Path,
    kind: AssetKind,
    id: &str,
    source_label: &str,
) -> Result<ForkOutcome> {
    meta::validate_id(id)?;
    repo::ensure_openable(source_root)?;
    repo::ensure_openable(main_root)?;

    let label = format!("{}/{}", meta::kind_key(kind), id);
    let skipped = |message: String| ForkOutcome {
        kind,
        id: id.to_string(),
        action: "skipped".to_string(),
        version: None,
        pushed: false,
        message,
    };
    let source = match read_source_asset(source_root, kind, id, &label)? {
        Ok(source) => source,
        Err(reason) => return Ok(skipped(reason)),
    };
    let version = source.version.clone();
    let source_base = source.head_meta.base_global_version.clone();

    let existing = meta::read(main_root, kind, id)?;
    let mut action = "created";
    if let Some(existing) = existing.as_ref() {
        action = "updated";
        if existing.deleted {
            return Ok(skipped(format!(
                "{label}: the asset is marked deleted in the main store"
            )));
        }
        if meta::state(main_root, existing)? == AssetState::LocalChanges {
            return Ok(skipped(format!(
                "{label}: the main store copy has local changes; not overwritten"
            )));
        }
        if existing.content_digest.as_deref() == Some(source.digest.as_str()) {
            return Ok(ForkOutcome {
                kind,
                id: id.to_string(),
                action: "noop".to_string(),
                version: Some(version),
                pushed: false,
                message: format!("{label}: the main store already carries this content"),
            });
        }
        // The main store may be overwritten only while it still sits on the
        // version the project copy was forked from.
        let Some(source_base) = source_base.as_deref() else {
            return Ok(skipped(format!(
                "{label}: the source has no base version for the main store; refusing to overwrite"
            )));
        };
        if existing.version != source_base {
            return Ok(skipped(format!(
                "{label}: the main store moved to v{} since the fork from v{source_base}; not overwritten",
                existing.version
            )));
        }
    }

    let stale = stale_tracked_paths(main_root, kind, id, &source.files)?;
    write_fork_files(main_root, kind, id, &source.files)?;

    let mut new_meta = source.head_meta.clone();
    new_meta.files = source.file_index;
    new_meta.content_digest = Some(source.digest);
    new_meta.base_global_version = None;
    new_meta.version = version.clone();
    meta::write(main_root, &new_meta)?;

    let meta_path = meta::meta_rel_path(kind, id);
    let mut fresh: Vec<String> = source
        .files
        .iter()
        .map(|(relative, _)| tree::repo_relative(kind, id, relative))
        .collect();
    fresh.sort();
    let mut paths = std::slice::from_ref(&meta_path).to_vec();
    paths.extend(fresh.iter().cloned());
    paths.extend(stale.iter().cloned());
    paths.sort();
    paths.dedup();

    git::add_paths(main_root, std::slice::from_ref(&meta_path))
        .map_err(|error| map_git_error("staging the merged metadata", error))?;
    if !stale.is_empty() {
        let stale: Vec<String> = stale.iter().cloned().collect();
        git::rm_paths(main_root, &stale)
            .map_err(|error| map_git_error("staging the removed merge files", error))?;
    }
    git::add_paths(main_root, &fresh)
        .map_err(|error| map_git_error("staging the merged files", error))?;
    git::commit_paths(
        main_root,
        &paths,
        &format!("merge[{source_label}]({label}): v{version}"),
    )
    .map_err(|error| map_git_error("committing the merge", error))?;

    // The project copy now corresponds to the merged main version: record it
    // as the new base so the next project publish can merge again instead of
    // tripping the "main moved on" rule.
    if source.head_meta.base_global_version.as_deref() != Some(version.as_str()) {
        let mut project_meta = source.head_meta.clone();
        project_meta.base_global_version = Some(version.clone());
        meta::write(source_root, &project_meta)?;
        let project_meta_path = meta::meta_rel_path(kind, id);
        git::add_paths(source_root, std::slice::from_ref(&project_meta_path))
            .map_err(|error| map_git_error("staging the project base version", error))?;
        git::commit_paths(
            source_root,
            std::slice::from_ref(&project_meta_path),
            &format!("meta({label}): base v{version}"),
        )
        .map_err(|error| map_git_error("committing the project base version", error))?;
        if git::has_remote(source_root) {
            let _ = publish::push_only(source_root);
        }
    }

    let (pushed, message) = push_main_store(main_root);
    Ok(ForkOutcome {
        kind,
        id: id.to_string(),
        action: action.to_string(),
        version: Some(version),
        pushed,
        message: if pushed {
            format!("{label}: merged and pushed")
        } else {
            format!("{label}: merged locally ({message})")
        },
    })
}

fn file_index_of(files: &[(String, Vec<u8>)]) -> Vec<crate::assets::AssetFile> {
    files
        .iter()
        .map(|(relative, bytes)| crate::assets::AssetFile {
            relative_path: relative.clone(),
            digest: format!("sha256:{}", sha256_hex(bytes)),
            size: bytes.len() as u64,
        })
        .collect()
}

fn sha256_hex(bytes: &[u8]) -> String {
    let digest = Sha256::digest(bytes);
    let mut out = String::with_capacity(digest.len() * 2);
    for byte in digest {
        use std::fmt::Write as _;
        let _ = write!(out, "{byte:02x}");
    }
    out
}

/// The tracked paths under the asset prefix that the new fork set does not
/// carry. A brand-new project branch has no HEAD yet, so nothing can be stale.
fn stale_tracked_paths(
    project_root: &Path,
    kind: AssetKind,
    id: &str,
    copied: &[(String, Vec<u8>)],
) -> Result<BTreeSet<String>> {
    let keep: BTreeSet<String> = copied
        .iter()
        .map(|(relative, _)| tree::repo_relative(kind, id, relative))
        .collect();
    let tracked = if git::rev_parse(project_root, "HEAD").is_ok() {
        git::ls_tree(project_root, "HEAD", &tree::asset_prefix(kind, id))
            .map_err(|error| map_git_error("reading the project asset tree", error))?
    } else {
        Vec::new()
    };
    Ok(tracked
        .into_iter()
        .filter(|path| !keep.contains(path))
        .collect())
}

fn to_slash(path: &Path) -> Option<String> {
    let mut out = String::new();
    for component in path.components() {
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

/// Write the fork's files into the project store working tree and remove
/// anything else below the asset directory, so the tree mirrors the fork set.
fn write_fork_files(
    project_root: &Path,
    kind: AssetKind,
    id: &str,
    files: &[(String, Vec<u8>)],
) -> Result<()> {
    let base = project_root.join(tree::asset_dir_rel(kind, id));
    fs::create_dir_all(&base).map_err(|source| {
        internal(format!(
            "cannot create the project asset directory {}: {source}",
            base.display()
        ))
    })?;

    let keep: BTreeSet<String> = files.iter().map(|(relative, _)| relative.clone()).collect();
    for (relative, bytes) in files {
        let target = safe_relative_path(&base, relative).ok_or_else(|| {
            internal(format!(
                "refusing to write the unexpected asset path {relative:?}"
            ))
        })?;
        if let Some(parent) = target.parent() {
            fs::create_dir_all(parent).map_err(|source| {
                internal(format!(
                    "cannot create the project asset directory {}: {source}",
                    parent.display()
                ))
            })?;
        }
        fs::write(&target, bytes).map_err(|source| {
            internal(format!(
                "cannot write the project asset file {}: {source}",
                target.display()
            ))
        })?;
    }

    if kind != AssetKind::Mcp {
        remove_stale_files(&base, &keep);
    }
    Ok(())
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

fn remove_stale_files(dir: &Path, keep: &BTreeSet<String>) {
    if !dir.is_dir() {
        return;
    }
    for entry in WalkDir::new(dir).follow_links(false).into_iter().flatten() {
        if entry.depth() == 0 || !entry.file_type().is_file() {
            continue;
        }
        let Some(relative) = entry.path().strip_prefix(dir).ok().and_then(to_slash) else {
            continue;
        };
        if !keep.contains(&relative) {
            let _ = fs::remove_file(entry.path());
        }
    }
}

/// Push the project branch best-effort. A missing remote or a failed push
/// keeps the local commit and is reported, never fatal: the fork commit stays
/// on disk either way.
fn push_project_store(project_root: &Path) -> (bool, String) {
    push_store(project_root)
}

/// Push the main branch best-effort after a merge; same semantics as the
/// fork's push.
fn push_main_store(main_root: &Path) -> (bool, String) {
    push_store(main_root)
}

fn push_store(root: &Path) -> (bool, String) {
    if !git::has_remote(root) {
        return (false, "no remote configured".to_string());
    }
    match publish::push_only(root) {
        Ok(outcome) if outcome.pushed => (true, outcome.message),
        Ok(outcome) => (false, outcome.message),
        Err(error) => (false, error.message),
    }
}
