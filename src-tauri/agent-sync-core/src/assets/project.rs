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
//! Merging a project asset back into the main store is a release, not a copy:
//! the project publishes a patch bump of its version, the main store takes that
//! same version through one merge commit, and the project records it as its new
//! base. Both stores end on the same version, so the next project publish can
//! merge again. The main store is only overwritten while it still sits on the
//! project copy's base version; a merge never forces.
//!
//! There is deliberately no delete path here yet: removing a worktree or a
//! branch is a TODO, and every failure mode below is an explicit error.

use std::collections::BTreeSet;
use std::fs;
use std::path::{Component, Path, PathBuf};

use sha2::{Digest, Sha256};
use walkdir::WalkDir;

use crate::assets::{
    AgentSyncError, AgentSyncErrorCode, AssetKind, AssetState, Bump, ForkOutcome,
    InstalledSelection, MergeOutcome, ProjectAdoption, ProjectAssetSummary, ProjectStoreStatus,
    Result,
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

/// Whether `origin/<branch>` is an agent-sync project store: its tip carries
/// the schema 2 marker and the byte-fidelity `.gitattributes`.
fn remote_tip_is_store(main_root: &Path, branch: &str) -> Result<bool> {
    let rev = format!("origin/{branch}");
    let marker = match git::show_file(main_root, &rev, repo::MARKER_FILE) {
        Ok(text) => text,
        Err(_) => return Ok(false),
    };
    let Ok(value) = serde_json::from_str::<serde_json::Value>(&marker) else {
        return Ok(false);
    };
    let schema = value.get("schema").and_then(|value| value.as_u64());
    let kind = value.get("kind").and_then(|value| value.as_str());
    if schema != Some(2) || kind != Some("agent-sync-store") {
        return Ok(false);
    }
    Ok(git::show_file(main_root, &rev, repo::GITATTRIBUTES_FILE).is_ok())
}

/// Take over every project branch a clone brought in.
///
/// A normal clone checks out only the default branch, so the project branches
/// exist as `origin/<id>` but have no local branch and no worktree. Each branch
/// whose tip is a schema 2 store (and whose name is a valid project id) gets a
/// local tracking branch `<id>` and a worktree at `<data dir>/agent-sync/repo-<id>`.
/// An existing valid store is reused, which makes a repeated call idempotent.
///
/// Branches that are not project stores are not reported at all; a project
/// branch that cannot be adopted is reported as `skipped` with a reason.
pub fn adopt_project_branches(main_root: &Path, data_dir: &Path) -> Result<Vec<ProjectAdoption>> {
    repo::open(main_root)?;
    if !git::has_remote(main_root) {
        return Ok(Vec::new());
    }

    let default = git::default_remote_branch(main_root).or_else(|| {
        git::current_branch(main_root)
            .ok()
            .filter(|branch| !branch.is_empty() && branch != "HEAD")
    });

    let mut branches = git::remote_branches(main_root)
        .map_err(|error| map_git_error("listing the remote branches", error))?;
    branches.sort();
    let mut taken = git::worktree_branches(main_root)
        .map_err(|error| map_git_error("listing the main store worktrees", error))?;

    let mut adoptions = Vec::new();
    for branch in branches {
        // The default branch is the main store itself, never a project.
        if default.as_deref() == Some(branch.as_str()) {
            continue;
        }
        if !remote_tip_is_store(main_root, &branch)? {
            continue;
        }

        let skipped = |message: String| ProjectAdoption {
            id: branch.clone(),
            action: "skipped".to_string(),
            message,
        };
        if let Err(error) = validate_project_id(&branch) {
            adoptions.push(skipped(error.message));
            continue;
        }

        let store = store_path(data_dir, &branch);
        if store.exists() {
            if !is_valid_store(&store) {
                adoptions.push(skipped(format!(
                    "{} exists but is not a valid agent-sync store; remove or repair it by hand",
                    store.display()
                )));
                continue;
            }
            let current = git::current_branch(&store)
                .map_err(|error| map_git_error("reading the project store branch", error))?;
            if current != branch {
                adoptions.push(skipped(format!(
                    "the project store at {} is on branch {current:?}, not {branch:?}; repair it by hand",
                    store.display()
                )));
                continue;
            }
            adoptions.push(ProjectAdoption {
                id: branch,
                action: "adopted".to_string(),
                message: "the project store already exists".to_string(),
            });
            continue;
        }

        if taken.iter().any(|taken| taken == &branch) {
            adoptions.push(skipped(format!(
                "the branch {branch} is already checked out in another worktree of the main store"
            )));
            continue;
        }

        let creation = (|| -> Result<&'static str> {
            let local = git::local_branch_exists(main_root, &branch)
                .map_err(|error| map_git_error("checking the project branch", error))?;
            if !local {
                git::create_tracking_branch(main_root, &branch)
                    .map_err(|error| map_git_error("creating the project branch", error))?;
            }
            // A branch that existed without a worktree may not track the
            // remote yet; the project branch always follows `origin/<id>`.
            let upstream = format!("origin/{branch}");
            if !git::branch_tracks(main_root, &branch, &upstream)
                .map_err(|error| map_git_error("reading the project branch upstream", error))?
            {
                git::set_upstream(main_root, &branch)
                    .map_err(|error| map_git_error("setting the project branch upstream", error))?;
            }
            git::worktree_add_branch(main_root, &store, &branch)
                .map_err(|error| map_git_error("adding the project worktree", error))?;
            // A local branch that already existed only needed its worktree.
            Ok(if local { "created" } else { "adopted" })
        })();
        match creation {
            Ok(action) => {
                taken.push(branch.clone());
                adoptions.push(ProjectAdoption {
                    id: branch,
                    action: action.to_string(),
                    message: format!("worktree at {}", store.display()),
                });
            }
            Err(error) => adoptions.push(skipped(error.message)),
        }
    }
    Ok(adoptions)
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
/// target project store. Each asset produces at most one local commit.
/// `source_label` names the source in the commit message: `main` for the main
/// store, or the source project id.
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
/// target project store and commit metadata and content as one local commit
/// (`fork[<source>](<type>/<id>): v<version>`).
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

    Ok(ForkOutcome {
        kind,
        id: id.to_string(),
        action: action.to_string(),
        version: Some(version),
        pushed: false,
        message: format!("{label}: forked locally"),
    })
}

/// Merge every asset of the selection from the source project store into the
/// main store. Each asset produces at most two local commits on the project
/// branch and one on the main branch.
pub fn merge_assets(
    source_root: &Path,
    main_root: &Path,
    selection: &InstalledSelection,
    source_label: &str,
) -> Result<Vec<MergeOutcome>> {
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

/// Preview the merge of every asset of the selection without writing anything.
///
/// The preflight uses this to show the action and the version both stores end
/// on before the user presses the button. The decision is the same one
/// [`merge_asset`] takes, so the preview cannot promise a different outcome.
pub fn preview_merges(
    source_root: &Path,
    main_root: &Path,
    selection: &InstalledSelection,
) -> Result<Vec<MergeOutcome>> {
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
            outcomes.push(plan_merge(source_root, main_root, kind, id)?);
        }
    }
    Ok(outcomes)
}

/// Decide what a merge of one asset would do, without writing anything.
pub fn plan_merge(
    source_root: &Path,
    main_root: &Path,
    kind: AssetKind,
    id: &str,
) -> Result<MergeOutcome> {
    let label = format!("{}/{}", meta::kind_key(kind), id);
    Ok(merge_plan(source_root, main_root, kind, id, &label)?.outcome())
}

/// The decision behind a merge: what the source carries, what the main store
/// commits, and the versions on both sides.
struct MergePlan {
    kind: AssetKind,
    id: String,
    source: Option<SourceAsset>,
    action: String,
    source_version: Option<String>,
    target_version: Option<String>,
    message: String,
}

impl MergePlan {
    fn outcome(&self) -> MergeOutcome {
        MergeOutcome {
            kind: self.kind,
            id: self.id.clone(),
            action: self.action.clone(),
            source_version: self.source_version.clone(),
            target_version: self.target_version.clone(),
            message: self.message.clone(),
        }
    }
}

fn skipped_merge(kind: AssetKind, id: &str, message: String) -> MergePlan {
    MergePlan {
        kind,
        id: id.to_string(),
        source: None,
        action: "skipped".to_string(),
        source_version: None,
        target_version: None,
        message,
    }
}

/// Read both sides and decide the merge action.
///
/// The main store's committed metadata (`HEAD`) is the merge target, not its
/// working tree: a half-written, uncommitted asset must never look like a
/// completed merge or hide the version the guard compares against.
fn merge_plan(
    source_root: &Path,
    main_root: &Path,
    kind: AssetKind,
    id: &str,
    label: &str,
) -> Result<MergePlan> {
    meta::validate_id(id)?;
    repo::ensure_openable(source_root)?;
    repo::ensure_openable(main_root)?;

    let source = match read_source_asset(source_root, kind, id, label)? {
        Ok(source) => source,
        Err(reason) => return Ok(skipped_merge(kind, id, reason)),
    };
    let source_version = source.version.clone();
    let source_base = source.head_meta.base_global_version.clone();

    let Some(existing) = publish::read_head_meta(main_root, kind, id)? else {
        // Nothing committed in the main store yet: an ordinary create at the
        // source's current version. Only a merge into an existing asset is a
        // release that bumps the version.
        return Ok(MergePlan {
            kind,
            id: id.to_string(),
            source: Some(source),
            action: "created".to_string(),
            source_version: Some(source_version.clone()),
            target_version: Some(source_version),
            message: format!("{label}: new in the main store"),
        });
    };
    if existing.deleted {
        return Ok(skipped_merge(
            kind,
            id,
            format!("{label}: the asset is marked deleted in the main store"),
        ));
    }
    if let Some(worktree) = meta::read(main_root, kind, id)?
        && meta::state(main_root, &worktree)? == AssetState::LocalChanges
    {
        return Ok(skipped_merge(
            kind,
            id,
            format!("{label}: the main store copy has local changes; not overwritten"),
        ));
    }
    if existing.content_digest.as_deref() == Some(source.digest.as_str()) {
        let version = existing.version.clone();
        return Ok(MergePlan {
            kind,
            id: id.to_string(),
            source: Some(source),
            action: "noop".to_string(),
            source_version: Some(source_version),
            target_version: Some(version.clone()),
            message: format!("{label}: the main store already carries this content at v{version}"),
        });
    }

    // The main store may be overwritten only while it still sits on the
    // version the project copy was forked from. A main store that moved on is
    // never force-merged.
    let Some(source_base) = source_base.as_deref() else {
        return Ok(skipped_merge(
            kind,
            id,
            format!(
                "{label}: the source has no base version for the main store; refusing to overwrite"
            ),
        ));
    };
    if existing.version != source_base {
        return Ok(skipped_merge(
            kind,
            id,
            format!(
                "{label}: the main store moved to v{} since the fork from v{source_base}; not overwritten",
                existing.version
            ),
        ));
    }

    let target_version = publish::bump_version(&source_version, Bump::Patch);
    Ok(MergePlan {
        kind,
        id: id.to_string(),
        source: Some(source),
        action: "updated".to_string(),
        source_version: Some(source_version),
        target_version: Some(target_version),
        message: format!("{label}: merged into the main store"),
    })
}

/// Merge one project-store asset into the main store as a release.
///
/// The merge is three commits:
///
/// 1. the project bumps the asset one patch version without touching its
///    content — `meta(<type>/<id>): v<old> -> v<new>`;
/// 2. the main store receives that version and its files through one merge
///    commit — `merge[<sourceProjectId>](<type>/<id>): v<new>`, with
///    `baseGlobalVersion` cleared;
/// 3. the project records the merged version as its new base —
///    `meta(<type>/<id>): base v<new>`.
///
/// Both stores therefore end on the same version and the next project publish
/// can merge again. The metadata is written before the content is copied, and
/// a failure while updating the main store restores the paths it touched, so a
/// retry never starts from a half-applied asset.
///
/// A project asset the main store does not have is an ordinary create at the
/// source version: nothing is bumped. Equal content is a `noop` and writes
/// nothing at all.
pub fn merge_asset(
    source_root: &Path,
    main_root: &Path,
    kind: AssetKind,
    id: &str,
    source_label: &str,
) -> Result<MergeOutcome> {
    let label = format!("{}/{}", meta::kind_key(kind), id);
    let plan = merge_plan(source_root, main_root, kind, id, &label)?;
    if plan.action != "created" && plan.action != "updated" {
        return Ok(plan.outcome());
    }
    let source = plan
        .source
        .as_ref()
        .expect("a writable merge always carries its source");
    let source_version = plan
        .source_version
        .clone()
        .expect("a writable merge always carries a source version");
    let target_version = plan
        .target_version
        .clone()
        .expect("a writable merge always carries a target version");
    let meta_path = meta::meta_rel_path(kind, id);

    // 1. The project publishes the release: a patch bump with unchanged
    // content. An asset the main store did not have yet is copied as-is.
    let mut project_meta = source.head_meta.clone();
    project_meta.files = source.file_index.clone();
    project_meta.content_digest = Some(source.digest.clone());
    project_meta.version = target_version.clone();
    meta::write(source_root, &project_meta)?;
    if plan.action == "updated" {
        git::add_paths(source_root, std::slice::from_ref(&meta_path))
            .map_err(|error| map_git_error("staging the project version bump", error))?;
        git::commit_paths(
            source_root,
            std::slice::from_ref(&meta_path),
            &format!("meta({label}): v{source_version} -> v{target_version}"),
        )
        .map_err(|error| map_git_error("committing the project version bump", error))?;
    }

    // 2. The main store takes the release through one merge commit.
    let stale = stale_tracked_paths(main_root, kind, id, &source.files)?;
    let mut affected = vec![meta_path.clone()];
    affected.extend(
        source
            .files
            .iter()
            .map(|(relative, _)| tree::repo_relative(kind, id, relative)),
    );
    affected.extend(stale.iter().cloned());
    affected.sort();
    affected.dedup();

    let write_main = (|| -> Result<()> {
        write_fork_files(main_root, kind, id, &source.files)?;
        let mut new_meta = source.head_meta.clone();
        new_meta.files = source.file_index.clone();
        new_meta.content_digest = Some(source.digest.clone());
        new_meta.base_global_version = None;
        new_meta.version = target_version.clone();
        meta::write(main_root, &new_meta)?;

        let fresh: Vec<String> = source
            .files
            .iter()
            .map(|(relative, _)| tree::repo_relative(kind, id, relative))
            .collect();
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
            &affected,
            &format!("merge[{source_label}]({label}): v{target_version}"),
        )
        .map_err(|error| map_git_error("committing the merge", error))?;
        Ok(())
    })();
    if let Err(error) = write_main {
        restore_paths_from_head(main_root, &affected);
        return Err(error);
    }

    // 3. The project copy now corresponds to the merged main version: record
    // it as the new base so the next project publish can merge again.
    project_meta.base_global_version = Some(target_version.clone());
    meta::write(source_root, &project_meta)?;
    git::add_paths(source_root, std::slice::from_ref(&meta_path))
        .map_err(|error| map_git_error("staging the project base version", error))?;
    git::commit_paths(
        source_root,
        std::slice::from_ref(&meta_path),
        &format!("meta({label}): base v{target_version}"),
    )
    .map_err(|error| map_git_error("committing the project base version", error))?;

    Ok(plan.outcome())
}

/// Put the main store back on its committed state for the paths a failed merge
/// touched. Without this, a merge that fails after writing its files would
/// leave an uncommitted asset behind that the next attempt could mistake for a
/// completed merge.
fn restore_paths_from_head(root: &Path, paths: &[String]) {
    if git::rev_parse(root, "HEAD").is_err() || git::reset_mixed_to(root, "HEAD").is_err() {
        return;
    }
    let mut tracked = Vec::new();
    let mut untracked = Vec::new();
    for path in paths {
        match git::ls_tree(root, "HEAD", path) {
            Ok(entries) if entries.iter().any(|entry| entry == path) => tracked.push(path.clone()),
            _ => untracked.push(path.clone()),
        }
    }
    if !tracked.is_empty() {
        let _ = git::checkout_paths(root, &tracked);
    }
    for path in untracked {
        let _ = fs::remove_file(root.join(&path));
    }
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

#[cfg(test)]
mod tests {
    use super::*;
    use std::process::Command;

    const MARKER: &str =
        r#"{"schema":2,"kind":"agent-sync-store","created_at":0,"tool_version":"test"}"#;

    fn git(dir: &Path, args: &[&str]) -> String {
        let output = Command::new("git")
            .arg("-C")
            .arg(dir)
            .args(args)
            .output()
            .expect("run git");
        assert!(
            output.status.success(),
            "git {args:?} failed: {}",
            String::from_utf8_lossy(&output.stderr)
        );
        String::from_utf8_lossy(&output.stdout).trim().to_string()
    }

    fn init_repo(dir: &Path) {
        fs::create_dir_all(dir).unwrap();
        git(dir, &["init", "-q", "-b", "main"]);
        git(dir, &["config", "user.name", "test"]);
        git(dir, &["config", "user.email", "test@localhost"]);
        git(dir, &["config", "commit.gpgsign", "false"]);
    }

    fn write_files(dir: &Path, files: &[(&str, &str)]) {
        for (path, content) in files {
            let target = dir.join(path);
            if let Some(parent) = target.parent() {
                fs::create_dir_all(parent).unwrap();
            }
            fs::write(target, content).unwrap();
        }
    }

    fn commit_files(dir: &Path, files: &[(&str, &str)], message: &str) {
        write_files(dir, files);
        git(dir, &["add", "-A"]);
        git(dir, &["commit", "-q", "-m", message]);
    }

    fn store_files() -> [(&'static str, &'static str); 2] {
        [
            (repo::MARKER_FILE, MARKER),
            (repo::GITATTRIBUTES_FILE, "* -text\n"),
        ]
    }

    /// An origin with `main` plus one orphan project branch per id.
    fn origin_with_projects(root: &Path, projects: &[&str]) {
        init_repo(root);
        let store = store_files();
        commit_files(root, &store, "chore: initialize store");
        for id in projects {
            git(root, &["checkout", "-q", "--orphan", id]);
            git(root, &["rm", "-rf", "--ignore-unmatch", "."]);
            commit_files(root, &store, "chore: initialize project store");
        }
        git(root, &["checkout", "-q", "main"]);
    }

    fn clone_store(temp: &Path, origin: &Path) -> (PathBuf, PathBuf) {
        let data_dir = temp.join("agent-sync");
        let clone = data_dir.join("repo");
        repo::init(&clone, Some(origin.to_str().unwrap())).unwrap();
        (data_dir, clone)
    }

    #[test]
    fn adopts_every_remote_project_branch_and_is_idempotent() {
        let temp = tempfile::tempdir().unwrap();
        let origin = temp.path().join("origin");
        origin_with_projects(&origin, &["demo", "mabangcode"]);
        let (data_dir, clone) = clone_store(temp.path(), &origin);

        let adoptions = adopt_project_branches(&clone, &data_dir).unwrap();
        let mut ids: Vec<&str> = adoptions.iter().map(|a| a.id.as_str()).collect();
        ids.sort();
        assert_eq!(ids, vec!["demo", "mabangcode"]);
        for adoption in &adoptions {
            assert_eq!(adoption.action, "adopted", "{adoption:?}");
        }

        for id in ["demo", "mabangcode"] {
            let worktree = store_path(&data_dir, id);
            assert!(worktree.join(".git").exists(), "{id} worktree missing");
            assert_eq!(git::current_branch(&worktree).unwrap(), id);
            assert!(worktree.join(repo::MARKER_FILE).is_file());
            assert!(worktree.join(repo::GITATTRIBUTES_FILE).is_file());
            assert_eq!(
                git(
                    &clone,
                    &["rev-parse", "--abbrev-ref", &format!("{id}@{{upstream}}")]
                ),
                format!("origin/{id}")
            );
        }
        // The main store is not itself a project.
        assert!(!store_path(&data_dir, "main").exists());

        // A second initialization reuses every store instead of failing.
        let again = adopt_project_branches(&clone, &data_dir).unwrap();
        assert_eq!(again.len(), 2);
        for adoption in &again {
            assert_eq!(adoption.action, "adopted", "{adoption:?}");
            assert!(adoption.message.contains("already exists"), "{adoption:?}");
        }
    }

    #[test]
    fn only_project_store_branches_are_discovered() {
        let temp = tempfile::tempdir().unwrap();
        let origin = temp.path().join("origin");
        origin_with_projects(&origin, &["demo"]);

        // A branch that is not a project store: an orphan with no marker.
        git(&origin, &["checkout", "-q", "--orphan", "feature"]);
        git(&origin, &["rm", "-rf", "--ignore-unmatch", "."]);
        commit_files(&origin, &[("README.md", "plain branch\n")], "feat: readme");

        // A branch that carries the marker but whose name is not a valid id.
        git(&origin, &["checkout", "-q", "--orphan", "Bad_Name"]);
        git(&origin, &["rm", "-rf", "--ignore-unmatch", "."]);
        let store = store_files();
        commit_files(&origin, &store, "chore: initialize project store");
        git(&origin, &["checkout", "-q", "main"]);

        let (data_dir, clone) = clone_store(temp.path(), &origin);
        let adoptions = adopt_project_branches(&clone, &data_dir).unwrap();

        let demo = adoptions.iter().find(|a| a.id == "demo").unwrap();
        assert_eq!(demo.action, "adopted");
        let bad = adoptions.iter().find(|a| a.id == "Bad_Name").unwrap();
        assert_eq!(bad.action, "skipped", "{bad:?}");
        assert!(bad.message.contains("invalid project id"), "{bad:?}");
        assert!(!adoptions.iter().any(|a| a.id == "feature"));
        assert!(!adoptions.iter().any(|a| a.id == "main"));
    }

    #[test]
    fn adopts_a_local_branch_that_has_no_worktree() {
        let temp = tempfile::tempdir().unwrap();
        let origin = temp.path().join("origin");
        origin_with_projects(&origin, &["demo"]);
        let (data_dir, clone) = clone_store(temp.path(), &origin);

        // The branch exists locally but is checked out nowhere; the plain
        // ensure path treats this as an error, adoption creates the worktree.
        git(&clone, &["branch", "demo", "origin/demo"]);

        let adoptions = adopt_project_branches(&clone, &data_dir).unwrap();
        let demo = adoptions.iter().find(|a| a.id == "demo").unwrap();
        assert_eq!(demo.action, "created", "{demo:?}");

        let worktree = store_path(&data_dir, "demo");
        assert_eq!(git::current_branch(&worktree).unwrap(), "demo");
        assert_eq!(
            git(&clone, &["rev-parse", "--abbrev-ref", "demo@{upstream}"]),
            "origin/demo"
        );
        // The adopted store is then reused by the normal ensure path.
        ensure_project_store(&clone, &worktree, "demo").unwrap();
    }

    #[test]
    fn an_adopted_store_reports_its_unbound_status() {
        let temp = tempfile::tempdir().unwrap();
        let origin = temp.path().join("origin");
        origin_with_projects(&origin, &["demo"]);
        let (data_dir, clone) = clone_store(temp.path(), &origin);

        adopt_project_branches(&clone, &data_dir).unwrap();
        let worktree = store_path(&data_dir, "demo");
        let status = project_status(&worktree, "demo").unwrap();
        assert!(status.initialized);
        assert_eq!(status.branch, "demo");
        assert_eq!(status.path, worktree.display().to_string());
        // Browsing the store does not need a project root.
        assert!(project_assets(&worktree).unwrap().is_empty());
    }
}
