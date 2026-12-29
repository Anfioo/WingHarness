//! Pull-and-follow and the in-app schedule tick.
//!
//! A pull is deliberately conservative: the repository is fast-forwarded and
//! every changed installed asset is scanned file by file, but nothing is
//! written into an agent directory until the install trust gate accepts the
//! new `remote + commit + plan digest` triplet. An unconfirmed pull therefore
//! only updates the repository and reports what changed; the page confirms by
//! running the normal install path with the trust entry the install command
//! returned.
//!
//! The schedule is not a second scheduler: the command layer's one-minute
//! loop asks [`schedule_tick`] whether the last sync is far enough in the
//! past. This function performs no locking.

use std::fs;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use crate::assets::{
    AgentSyncError, AgentSyncErrorCode, AssetChange, AssetKind, BranchPullOutcome, GlobalLocal,
    InstalledSelection, ProjectRecord, Result, ScheduleTick, SyncOutcome, SyncRecord, install,
    local, meta, project, repo, tree,
};
use crate::error::Error as StoreError;
use crate::security::secret_scan;
use crate::store::{Store, git};

/// Incoming files above this are reported instead of scanned — the same bound
/// the scanner uses when it collects assets for publishing.
const MAX_SCAN_BYTES: u64 = 5 * 1024 * 1024;

fn now_secs() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_secs() as i64)
        .unwrap_or(0)
}

fn map_store_error(context: &str, error: StoreError) -> AgentSyncError {
    let code = match error {
        StoreError::SecretDetected(_) => AgentSyncErrorCode::SecretDetected,
        StoreError::StoreNotInitialized => AgentSyncErrorCode::RepoNotInitialized,
        StoreError::Diverged { .. } | StoreError::UncommittedChanges { .. } => {
            AgentSyncErrorCode::GitConflict
        }
        StoreError::InvalidRemote(_) => AgentSyncErrorCode::InvalidInput,
        StoreError::SchemaTooNew { .. } => AgentSyncErrorCode::RepoSchemaUnsupported,
        StoreError::PathEscape { .. } | StoreError::SymlinkEscape(_) => {
            AgentSyncErrorCode::PathEscape
        }
        _ => AgentSyncErrorCode::Internal,
    };
    AgentSyncError::new(code, format!("{context}: {error}"))
}

/// `<data dir>/agent-sync/global.local.json`, the same location the install
/// path writes. `state_root` is `<data dir>/agent-sync/state`.
fn global_local_path(state_root: &Path) -> PathBuf {
    match state_root.parent() {
        Some(parent) if !parent.as_os_str().is_empty() => parent.join("global.local.json"),
        _ => state_root.join("global.local.json"),
    }
}

fn record_last_sync(
    state_root: &Path,
    local: &mut GlobalLocal,
    head: &str,
    result: &str,
    message: Option<&str>,
) -> Result<()> {
    local.last_sync = Some(SyncRecord {
        head: if head.is_empty() {
            None
        } else {
            Some(head.to_string())
        },
        at: now_secs(),
        result: result.to_string(),
        message: message.map(str::to_string),
    });
    local::write_global_atomic(&global_local_path(state_root), local)
}

/// Installed assets whose version or content digest no longer matches the
/// install-map entry.
fn changed_assets(store_root: &Path, local: &GlobalLocal) -> Result<Vec<AssetChange>> {
    let mut changed = Vec::new();
    for entry in &local.install_map {
        let change = match meta::read(store_root, entry.asset_type, &entry.asset_id)? {
            None => Some(("deleted", entry.version.clone())),
            Some(meta) if meta.deleted => Some(("deleted", meta.version)),
            Some(meta) => {
                let digest = meta.content_digest.clone().unwrap_or_default();
                if meta.version != entry.version || digest != entry.content_digest {
                    Some(("updated", meta.version))
                } else {
                    None
                }
            }
        };
        if let Some((change, version)) = change {
            changed.push(AssetChange {
                kind: entry.asset_type,
                id: entry.asset_id.clone(),
                version,
                change: change.to_string(),
            });
        }
    }
    Ok(changed)
}

fn asset_file_path(store_root: &Path, kind: AssetKind, id: &str, relative: &str) -> PathBuf {
    store_root
        .join(tree::asset_dir_rel(kind, id))
        .join(relative)
}

/// Read and scan every file of every changed asset.
///
/// `Store::pull` already scans the incoming patch before merging, so this is
/// the per-file pass on the material the user's own agent directories would
/// receive. A binary or oversized file cannot be scanned, so it sets
/// `unscannable` and the caller asks for an explicit confirmation instead of
/// materializing on trust alone.
fn scan_changed_assets(
    store_root: &Path,
    changed: &[AssetChange],
    warnings: &mut Vec<String>,
    unscannable: &mut bool,
) -> Result<()> {
    for change in changed {
        if change.change == "deleted" {
            continue;
        }
        let collected = match tree::collect_tree(store_root, change.kind, &change.id) {
            Ok(collected) => collected,
            Err(error) => {
                warnings.push(format!(
                    "could not scan {}/{}: {}",
                    meta::kind_key(change.kind),
                    change.id,
                    error.message
                ));
                *unscannable = true;
                continue;
            }
        };
        for file in &collected.files {
            let path = asset_file_path(store_root, change.kind, &change.id, &file.relative_path);
            let bytes = match fs::read(&path) {
                Ok(bytes) => bytes,
                Err(source) => {
                    warnings.push(format!(
                        "could not read {} for scanning: {source}",
                        path.display()
                    ));
                    *unscannable = true;
                    continue;
                }
            };
            if bytes.len() as u64 > MAX_SCAN_BYTES {
                warnings.push(format!(
                    "{} is larger than {} bytes and could not be scanned",
                    path.display(),
                    MAX_SCAN_BYTES
                ));
                *unscannable = true;
                continue;
            }
            let text = match String::from_utf8(bytes) {
                Ok(text) => text,
                Err(_) => {
                    warnings.push(format!(
                        "{} is not UTF-8 text and could not be scanned",
                        path.display()
                    ));
                    *unscannable = true;
                    continue;
                }
            };
            let hits = secret_scan::scan(&text);
            if !hits.is_empty() {
                let summary = hits
                    .iter()
                    .map(|hit| format!("line {}: {}", hit.line, hit.pattern))
                    .collect::<Vec<_>>()
                    .join("; ");
                return Err(AgentSyncError::new(
                    AgentSyncErrorCode::SecretDetected,
                    format!(
                        "the incoming file {} contains a potential secret: {summary}",
                        path.display()
                    ),
                ));
            }
        }
    }
    Ok(())
}

fn branch_result(
    branch: &str,
    scope: &str,
    status: &str,
    head: Option<String>,
    message: Option<String>,
) -> BranchPullOutcome {
    BranchPullOutcome {
        branch: branch.to_string(),
        scope: scope.to_string(),
        status: status.to_string(),
        head,
        message,
    }
}

/// Fast-forward one project store's branch to the fetched `origin/<branch>`.
///
/// A project store is a worktree of the main repository on an orphan branch,
/// so the fetch the main store already ran also refreshed `origin/<branch>`.
/// Only a clean worktree whose branch tracks the remote is touched; a dirty or
/// diverged branch is reported as `skipped` with its reason and never reset,
/// rebased or force-merged.
fn pull_project_branch(project_id: &str, store_root: &Path) -> BranchPullOutcome {
    let skipped =
        |message: String| branch_result(project_id, "project", "skipped", None, Some(message));

    if !store_root.join(".git").exists() {
        return skipped("the project store does not exist yet".to_string());
    }
    let branch = match git::current_branch(store_root) {
        Ok(branch) if !branch.is_empty() && branch != "HEAD" => branch,
        Ok(_) => return skipped("the project store is not on a branch".to_string()),
        Err(error) => return skipped(format!("cannot read the project branch: {error}")),
    };
    if branch != project_id {
        return skipped(format!(
            "the project store is on branch {branch:?}, not {project_id:?}"
        ));
    }
    let head_before = git::rev_parse(store_root, "HEAD").ok();
    match git::status_porcelain(store_root) {
        Ok(status) if !status.trim().is_empty() => {
            return skipped("the project worktree has uncommitted changes".to_string());
        }
        Ok(_) => {}
        Err(error) => {
            return skipped(format!("cannot read the project worktree status: {error}"));
        }
    }

    let upstream = format!("origin/{branch}");
    match git::branch_tracks(store_root, &branch, &upstream) {
        Ok(true) => {}
        Ok(false) => return skipped(format!("the branch {branch} has no upstream")),
        Err(error) => return skipped(format!("cannot read the branch upstream: {error}")),
    }
    match git::remote_branch_exists(store_root, &branch) {
        Ok(true) => {}
        Ok(false) => return skipped(format!("{upstream} does not exist")),
        Err(error) => return skipped(format!("cannot read {upstream}: {error}")),
    }

    match git::merge_ff_only(store_root, &branch) {
        Ok(()) => {
            let head_after = git::rev_parse(store_root, "HEAD").ok();
            let updated = head_after != head_before;
            branch_result(
                &branch,
                "project",
                if updated { "updated" } else { "up-to-date" },
                head_after,
                None,
            )
        }
        Err(StoreError::Diverged { .. }) => skipped(format!(
            "the branch {branch} diverged from {upstream}; merge it by hand"
        )),
        Err(error) => skipped(format!("cannot fast-forward {branch}: {error}")),
    }
}

/// Pull every registered project store, including an unbound one: the registry
/// record, not a bound root, is what decides whether a store is examined. The
/// store lives at `repo-<id>` next to the main store, the same path the command
/// layer resolves.
fn pull_project_branches(state_root: &Path, projects: &[ProjectRecord]) -> Vec<BranchPullOutcome> {
    let data_dir = state_root.parent().unwrap_or(state_root);
    projects
        .iter()
        .map(|project| {
            let store = project::store_path(data_dir, &project.id);
            pull_project_branch(&project.id, &store)
        })
        .collect()
}

pub fn pull_and_follow(
    store_root: &Path,
    state_root: &Path,
    local: &mut GlobalLocal,
    selection: &InstalledSelection,
    targets: &[String],
) -> Result<SyncOutcome> {
    let status = repo::open(store_root)?;
    if !status.initialized {
        return Err(AgentSyncError::new(
            AgentSyncErrorCode::RepoNotInitialized,
            format!(
                "{} is not an agent-sync repository; initialize or clone it first",
                store_root.display()
            ),
        ));
    }

    let store = Store::open(store_root)
        .map_err(|error| map_store_error("opening the repository", error))?;
    // A local-only repository has nothing to fetch. Recording the tick keeps
    // the schedule from retrying every minute; the page's Pull button is
    // disabled in this state, and the scheduled pull takes the same path.
    if status.remote.is_none() {
        record_last_sync(
            state_root,
            local,
            status.head.as_deref().unwrap_or_default(),
            "ok",
            None,
        )?;
        return Ok(SyncOutcome {
            pulled: false,
            head: status.head,
            needs_confirm: false,
            changed: Vec::new(),
            materialized: 0,
            warnings: Vec::new(),
            branches: Vec::new(),
        });
    }

    let pulled = store
        .pull(false)
        .map_err(|error| map_store_error("pulling the remote", error))?;
    let after = git::rev_parse(store_root, "HEAD").unwrap_or_default();
    let head = if after.is_empty() {
        None
    } else {
        Some(after.clone())
    };

    let main_branch = if status.branch.is_empty() {
        git::current_branch(store_root).unwrap_or_default()
    } else {
        status.branch.clone()
    };
    let mut branches = vec![branch_result(
        &main_branch,
        "main",
        if pulled.updated {
            "updated"
        } else {
            "up-to-date"
        },
        head.clone(),
        None,
    )];
    let project_branches = pull_project_branches(state_root, &local.projects);
    let project_updated = project_branches
        .iter()
        .any(|branch| branch.status == "updated");
    branches.extend(project_branches);

    let mut outcome = SyncOutcome {
        pulled: pulled.updated || project_updated,
        head,
        needs_confirm: false,
        changed: Vec::new(),
        materialized: 0,
        warnings: Vec::new(),
        branches,
    };

    // The follow path below is about the main store's installed assets; a
    // project branch that fast-forwarded needs no follow of its own.
    if !pulled.updated {
        record_last_sync(state_root, local, &after, "ok", None)?;
        return Ok(outcome);
    }

    outcome.changed = changed_assets(store_root, local)?;

    let mut unscannable = false;
    scan_changed_assets(
        store_root,
        &outcome.changed,
        &mut outcome.warnings,
        &mut unscannable,
    )?;
    if unscannable {
        outcome.needs_confirm = true;
        record_last_sync(
            state_root,
            local,
            &after,
            "needs-confirm",
            Some("an incoming file could not be scanned"),
        )?;
        return Ok(outcome);
    }

    // Nothing installed changed: the commit may only touch unpublished or
    // unrelated files, so there is nothing to follow.
    if outcome.changed.is_empty() {
        record_last_sync(state_root, local, &after, "ok", None)?;
        return Ok(outcome);
    }

    let plan = install::plan_install_with_ledger(
        store_root,
        state_root,
        selection,
        targets,
        None,
        &local.install_map,
        None,
    )?;
    outcome.warnings.extend(plan.warnings.iter().cloned());
    outcome.warnings.extend(
        plan.skipped
            .iter()
            .map(|line| format!("not materialized: {line}")),
    );

    let trust = local
        .trust
        .iter()
        .find(|entry| Some(entry.remote.as_str()) == status.remote.as_deref())
        .cloned();
    let before_map = local.install_map.clone();
    let applied = install::apply_install(store_root, state_root, &plan, local, trust.as_ref())?;
    outcome.warnings.extend(applied.warnings);
    outcome.warnings.extend(
        applied
            .blocked
            .iter()
            .map(|file| format!("{}: {}", file.path, file.reason)),
    );
    outcome.needs_confirm = applied.needs_confirm;

    if !applied.needs_confirm {
        // Only a version/digest change counts as materialized; the planner
        // re-renders the whole selection, and the no-op writes are not work.
        outcome.materialized = applied
            .installed
            .iter()
            .filter(|entry| {
                match before_map.iter().find(|old| {
                    old.asset_type == entry.asset_type && old.asset_id == entry.asset_id
                }) {
                    Some(old) => {
                        old.version != entry.version || old.content_digest != entry.content_digest
                    }
                    None => true,
                }
            })
            .count();
    }

    let (result, message) = if outcome.needs_confirm {
        (
            "needs-confirm",
            Some("remote changes need confirmation before they are materialized"),
        )
    } else {
        ("ok", None)
    };
    record_last_sync(state_root, local, &after, result, message)?;
    Ok(outcome)
}

pub fn schedule_tick(local: &GlobalLocal, now: i64) -> Result<ScheduleTick> {
    if !local.schedule.enabled {
        return Ok(ScheduleTick {
            due: false,
            skipped_reason: Some("schedule-disabled".to_string()),
        });
    }
    if local.schedule.interval_minutes == 0 {
        return Ok(ScheduleTick {
            due: false,
            skipped_reason: Some("interval-not-set".to_string()),
        });
    }

    let interval = (local.schedule.interval_minutes as i64).saturating_mul(60);
    match &local.last_sync {
        None => Ok(ScheduleTick {
            due: true,
            skipped_reason: None,
        }),
        Some(record) => {
            let next = record.at.saturating_add(interval);
            if next > now {
                Ok(ScheduleTick {
                    due: false,
                    skipped_reason: Some("not-due".to_string()),
                })
            } else {
                Ok(ScheduleTick {
                    due: true,
                    skipped_reason: None,
                })
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::assets::{ProjectRecord, ScheduleSettings, SyncRecord};
    use std::process::Command;

    fn local_with(schedule: ScheduleSettings, last_sync: Option<SyncRecord>) -> GlobalLocal {
        let mut local = local::default_global();
        local.schedule = schedule;
        local.last_sync = last_sync;
        local
    }

    #[test]
    fn disabled_schedule_never_runs() {
        let tick = schedule_tick(
            &local_with(
                ScheduleSettings {
                    enabled: false,
                    interval_minutes: 60,
                },
                None,
            ),
            1_000,
        )
        .unwrap();
        assert!(!tick.due);
        assert_eq!(tick.skipped_reason.as_deref(), Some("schedule-disabled"));
    }

    #[test]
    fn zero_interval_is_not_due() {
        let tick = schedule_tick(
            &local_with(
                ScheduleSettings {
                    enabled: true,
                    interval_minutes: 0,
                },
                None,
            ),
            1_000,
        )
        .unwrap();
        assert!(!tick.due);
        assert_eq!(tick.skipped_reason.as_deref(), Some("interval-not-set"));
    }

    #[test]
    fn never_synced_is_due() {
        let tick = schedule_tick(
            &local_with(
                ScheduleSettings {
                    enabled: true,
                    interval_minutes: 60,
                },
                None,
            ),
            1_000,
        )
        .unwrap();
        assert!(tick.due);
        assert!(tick.skipped_reason.is_none());
    }

    #[test]
    fn schedule_waits_for_the_interval_and_then_fires() {
        let schedule = ScheduleSettings {
            enabled: true,
            interval_minutes: 10,
        };
        let last_sync = Some(SyncRecord {
            head: Some("abc".to_string()),
            at: 1_000,
            result: "ok".to_string(),
            message: None,
        });
        let not_due = schedule_tick(&local_with(schedule, last_sync.clone()), 1_599).unwrap();
        assert!(!not_due.due);
        assert_eq!(not_due.skipped_reason.as_deref(), Some("not-due"));

        let due = schedule_tick(&local_with(schedule, last_sync), 1_600).unwrap();
        assert!(due.due);
        assert!(due.skipped_reason.is_none());
    }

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

    fn commit_files(dir: &Path, files: &[(&str, &str)], message: &str) {
        for (path, content) in files {
            let target = dir.join(path);
            if let Some(parent) = target.parent() {
                fs::create_dir_all(parent).unwrap();
            }
            fs::write(target, content).unwrap();
        }
        git(dir, &["add", "-A"]);
        git(dir, &["commit", "-q", "-m", message]);
    }

    fn store_files() -> [(&'static str, &'static str); 2] {
        [
            (
                repo::MARKER_FILE,
                r#"{"schema":2,"kind":"agent-sync-store","created_at":0,"tool_version":"test"}"#,
            ),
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

    fn register_project(local: &mut GlobalLocal, id: &str, worktree: &Path) {
        local.projects.push(ProjectRecord {
            id: id.to_string(),
            name: id.to_string(),
            root: String::new(),
            branch: id.to_string(),
            worktree_path: worktree.display().to_string(),
            updated_at: 0,
        });
    }

    #[test]
    fn a_pull_without_a_remote_is_a_no_op() {
        let temp = tempfile::tempdir().unwrap();
        let data = temp.path().join("agent-sync");
        let store = data.join("repo");
        repo::init(&store, None).unwrap();
        let state = data.join("state");

        let mut local = local::default_global();
        let outcome = pull_and_follow(
            &store,
            &state,
            &mut local,
            &InstalledSelection::default(),
            &[],
        )
        .unwrap();

        assert!(!outcome.pulled);
        assert!(outcome.branches.is_empty());
        assert!(outcome.changed.is_empty());
        assert!(outcome.warnings.is_empty());
        // The tick is recorded so the schedule does not retry every minute.
        assert_eq!(
            local
                .last_sync
                .as_ref()
                .map(|record| record.result.as_str()),
            Some("ok")
        );
    }

    #[test]
    fn a_pull_fast_forwards_the_main_store_and_every_project_branch() {
        let temp = tempfile::tempdir().unwrap();
        let origin = temp.path().join("origin");
        origin_with_projects(&origin, &["demo"]);
        let (data, clone) = clone_store(temp.path(), &origin);
        let worktree = project::store_path(&data, "demo");
        let adoptions = project::adopt_project_branches(&clone, &data).unwrap();
        assert_eq!(adoptions.len(), 1);

        let main_before = git(&clone, &["rev-parse", "HEAD"]);
        let demo_before = git(&worktree, &["rev-parse", "HEAD"]);

        // Advance both branches on the origin.
        commit_files(
            &origin,
            &[("notes/main.txt", "main\n")],
            "feat: main update",
        );
        git(&origin, &["checkout", "-q", "demo"]);
        commit_files(
            &origin,
            &[("notes/demo.txt", "demo\n")],
            "feat: demo update",
        );
        git(&origin, &["checkout", "-q", "main"]);

        let mut local = local::default_global();
        register_project(&mut local, "demo", &worktree);
        let state = data.join("state");
        let outcome = pull_and_follow(
            &clone,
            &state,
            &mut local,
            &InstalledSelection::default(),
            &[],
        )
        .unwrap();

        assert!(outcome.pulled, "{:?}", outcome.branches);
        let main = outcome.branches.iter().find(|b| b.scope == "main").unwrap();
        assert_eq!(main.status, "updated", "{main:?}");
        let demo = outcome
            .branches
            .iter()
            .find(|b| b.branch == "demo")
            .unwrap();
        assert_eq!(demo.status, "updated", "{demo:?}");

        assert_ne!(git(&clone, &["rev-parse", "HEAD"]), main_before);
        assert_eq!(
            git(&clone, &["rev-parse", "HEAD"]),
            git(&origin, &["rev-parse", "main"])
        );
        assert_ne!(git(&worktree, &["rev-parse", "HEAD"]), demo_before);
        assert_eq!(
            git(&worktree, &["rev-parse", "HEAD"]),
            git(&origin, &["rev-parse", "demo"])
        );
    }

    #[test]
    fn a_dirty_or_diverged_project_branch_is_skipped_with_a_reason() {
        let temp = tempfile::tempdir().unwrap();
        let origin = temp.path().join("origin");
        origin_with_projects(&origin, &["demo"]);
        let (data, clone) = clone_store(temp.path(), &origin);
        let worktree = project::store_path(&data, "demo");
        project::adopt_project_branches(&clone, &data).unwrap();

        // A dirty project worktree is never touched.
        fs::write(worktree.join("dirty.txt"), "local\n").unwrap();
        // Advance origin/demo so there would be something to fast-forward.
        git(&origin, &["checkout", "-q", "demo"]);
        commit_files(&origin, &[("notes/one.txt", "one\n")], "feat: one");
        git(&origin, &["checkout", "-q", "main"]);

        let mut local = local::default_global();
        register_project(&mut local, "demo", &worktree);
        let state = data.join("state");
        let outcome = pull_and_follow(
            &clone,
            &state,
            &mut local,
            &InstalledSelection::default(),
            &[],
        )
        .unwrap();
        let demo = outcome
            .branches
            .iter()
            .find(|b| b.branch == "demo")
            .unwrap();
        assert_eq!(demo.status, "skipped", "{demo:?}");
        assert!(
            demo.message
                .as_deref()
                .unwrap_or_default()
                .contains("uncommitted changes"),
            "{demo:?}"
        );
        // The dirty worktree keeps its state; the pull does not reset it.
        assert!(worktree.join("dirty.txt").is_file());

        // Clean the worktree and give the local branch its own commit while
        // the origin moved on: the branches now diverge, so the merge is
        // refused and the local commit stays where it is.
        fs::remove_file(worktree.join("dirty.txt")).unwrap();
        commit_files(&worktree, &[("notes/local.txt", "local\n")], "feat: local");
        let local_head = git(&worktree, &["rev-parse", "HEAD"]);
        git(&origin, &["checkout", "-q", "demo"]);
        commit_files(&origin, &[("notes/two.txt", "two\n")], "feat: two");
        git(&origin, &["checkout", "-q", "main"]);

        let outcome = pull_and_follow(
            &clone,
            &state,
            &mut local,
            &InstalledSelection::default(),
            &[],
        )
        .unwrap();
        let demo = outcome
            .branches
            .iter()
            .find(|b| b.branch == "demo")
            .unwrap();
        assert_eq!(demo.status, "skipped", "{demo:?}");
        assert!(
            demo.message
                .as_deref()
                .unwrap_or_default()
                .contains("diverged"),
            "{demo:?}"
        );
        assert_eq!(git(&worktree, &["rev-parse", "HEAD"]), local_head);
    }
}
