//! B4: safe uninstallation, region re-rendering and pull-following.
//!
//! Every test works in a temp project root, so the real agent directories are
//! never touched. The pull tests use a local bare repository as the remote.

use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;

use agent_sync_core::assets::{AgentSyncErrorCode, BlockedFile};
use agent_sync_core::assets::{
    AssetKind, AssetMeta, InstalledSelection, ScheduleSettings, SyncRecord, UninstallMode,
    UninstallRequest, install, local, meta, repo, sync, tree,
};

fn git(dir: &Path, args: &[&str]) {
    let status = Command::new("git")
        .args(args)
        .current_dir(dir)
        .status()
        .unwrap();
    assert!(status.success(), "git {args:?} failed in {}", dir.display());
}

fn git_output(dir: &Path, args: &[&str]) -> String {
    let output = Command::new("git")
        .args(args)
        .current_dir(dir)
        .output()
        .unwrap();
    assert!(
        output.status.success(),
        "git {args:?} failed in {}: {}",
        dir.display(),
        String::from_utf8_lossy(&output.stderr)
    );
    String::from_utf8(output.stdout).unwrap().trim().to_string()
}

fn commit_all(root: &Path, message: &str) {
    git(root, &["add", "-A"]);
    git(root, &["commit", "-qm", message]);
}

fn new_repo(temp: &Path) -> PathBuf {
    let root = temp.join("repo");
    repo::init(&root, None).unwrap();
    root
}

fn state_root(temp: &Path) -> PathBuf {
    temp.join("agent-sync").join("state")
}

fn asset_meta(kind: AssetKind, id: &str, entry: &str, supported: &[&str]) -> AssetMeta {
    AssetMeta {
        schema: meta::META_SCHEMA,
        kind,
        id: id.to_string(),
        name: id.to_string(),
        description: "A test asset".to_string(),
        remark: String::new(),
        version: "0.0.1".to_string(),
        deleted: false,
        content_digest: None,
        entry: Some(entry.to_string()),
        files: Vec::new(),
        exclude: Vec::new(),
        include: Vec::new(),
        created_at: 0,
        base_global_version: None,
        supported_agents: supported.iter().map(|agent| (*agent).to_string()).collect(),
        large_files: Vec::new(),
    }
}

fn asset_base(root: &Path, kind: AssetKind, id: &str) -> PathBuf {
    match kind {
        AssetKind::Skill => root.join("skills").join(id),
        AssetKind::Agent => root.join("agents").join(id),
        AssetKind::Mcp => root.join("mcp"),
    }
}

fn write_asset(
    root: &Path,
    kind: AssetKind,
    id: &str,
    files: &[(&str, &[u8])],
    supported: &[&str],
) -> AssetMeta {
    let base = asset_base(root, kind, id);
    for (relative, bytes) in files {
        let target = base.join(relative);
        if let Some(parent) = target.parent() {
            fs::create_dir_all(parent).unwrap();
        }
        fs::write(&target, bytes).unwrap();
    }

    let mut meta = asset_meta(kind, id, "SKILL.md", supported);
    let collected = tree::collect_tree(root, kind, id).unwrap();
    meta.files = collected.files;
    meta.content_digest = Some(collected.digest);
    meta::write(root, &meta).unwrap();
    commit_all(root, &format!("add {}/{}", meta::kind_key(kind), id));
    meta
}

fn selection_skills(ids: &[&str]) -> InstalledSelection {
    InstalledSelection {
        skills: ids.iter().map(|id| (*id).to_string()).collect(),
        ..InstalledSelection::default()
    }
}

fn targets(ids: &[&str]) -> Vec<String> {
    ids.iter().map(|id| (*id).to_string()).collect()
}

/// Install a selection into a temp project and mirror the user's checkboxes
/// into the ledger the way the command layer will.
fn install_into_project(
    repo_root: &Path,
    state: &Path,
    project: &Path,
    selection: &InstalledSelection,
    targets: &[String],
) -> agent_sync_core::assets::GlobalLocal {
    let plan = install::plan_install(repo_root, state, selection, targets, Some(project)).unwrap();
    let mut ledger = local::default_global();
    let outcome = install::apply_install(repo_root, state, &plan, &mut ledger, None).unwrap();
    assert!(!outcome.needs_confirm, "{:?}", outcome);
    assert!(outcome.blocked.is_empty(), "{:?}", outcome.blocked);
    ledger.installed = selection.clone();
    ledger
}

fn uninstall(
    repo_root: &Path,
    state: &Path,
    ledger: &mut agent_sync_core::assets::GlobalLocal,
    selection: InstalledSelection,
    mode: UninstallMode,
) -> agent_sync_core::assets::UninstallOutcome {
    agent_sync_core::assets::uninstall::uninstall(
        repo_root,
        state,
        &UninstallRequest {
            selection,
            mode,
            source: None,
        },
        ledger,
    )
    .unwrap()
}

fn blocked_paths(blocked: &[BlockedFile]) -> Vec<String> {
    blocked.iter().map(|file| file.path.clone()).collect()
}

#[test]
fn assets_uninstall_directory_skill_removes_only_matching_files() {
    let temp = tempfile::tempdir().unwrap();
    let repo_root = new_repo(temp.path());
    write_asset(
        &repo_root,
        AssetKind::Skill,
        "web-search",
        &[
            (
                "SKILL.md",
                b"---\nname: web-search\ndescription: Search the web\n---\n\nSearch well.\n",
            ),
            ("references/notes.md", b"reference notes\n"),
        ],
        &["claude-code"],
    );

    let project = temp.path().join("project");
    fs::create_dir_all(&project).unwrap();
    let state = state_root(temp.path());
    let mut ledger = install_into_project(
        &repo_root,
        &state,
        &project,
        &selection_skills(&["web-search"]),
        &targets(&["claude-code"]),
    );

    let skill_dir = project.join(".claude/skills/web-search");
    assert!(skill_dir.join("SKILL.md").is_file());

    let outcome = uninstall(
        &repo_root,
        &state,
        &mut ledger,
        selection_skills(&["web-search"]),
        UninstallMode::Normal,
    );

    assert!(outcome.blocked.is_empty(), "{:?}", outcome.blocked);
    assert_eq!(outcome.removed.len(), 2, "{:?}", outcome.removed);
    assert!(!skill_dir.join("SKILL.md").exists());
    assert!(!skill_dir.join("references/notes.md").exists());
    assert!(!skill_dir.exists(), "the emptied asset directory is pruned");
    assert!(ledger.install_map.is_empty());
    assert!(ledger.installed.skills.is_empty());
}

#[test]
fn assets_uninstall_modified_file_blocks_then_keep_leaves_it_alone() {
    let temp = tempfile::tempdir().unwrap();
    let repo_root = new_repo(temp.path());
    write_asset(
        &repo_root,
        AssetKind::Skill,
        "web-search",
        &[
            (
                "SKILL.md",
                b"---\nname: web-search\ndescription: Search the web\n---\n\nSearch well.\n",
            ),
            ("references/notes.md", b"reference notes\n"),
        ],
        &["claude-code"],
    );

    let project = temp.path().join("project");
    fs::create_dir_all(&project).unwrap();
    let state = state_root(temp.path());
    let mut ledger = install_into_project(
        &repo_root,
        &state,
        &project,
        &selection_skills(&["web-search"]),
        &targets(&["claude-code"]),
    );

    let edited = project.join(".claude/skills/web-search/references/notes.md");
    fs::write(&edited, "my own notes\n").unwrap();

    let blocked = uninstall(
        &repo_root,
        &state,
        &mut ledger,
        selection_skills(&["web-search"]),
        UninstallMode::Normal,
    );
    assert!(blocked.removed.is_empty());
    assert_eq!(blocked.blocked.len(), 1, "{:?}", blocked.blocked);
    assert!(blocked_paths(&blocked.blocked)[0].ends_with("references/notes.md"));
    assert!(edited.is_file());
    assert_eq!(ledger.install_map.len(), 1, "the asset stays in the ledger");

    let kept = uninstall(
        &repo_root,
        &state,
        &mut ledger,
        selection_skills(&["web-search"]),
        UninstallMode::Keep,
    );
    assert!(kept.blocked.is_empty());
    assert_eq!(kept.kept.len(), 2, "{:?}", kept.kept);
    assert!(edited.is_file());
    assert_eq!(fs::read_to_string(&edited).unwrap(), "my own notes\n");
    assert!(ledger.install_map.is_empty());
    assert!(ledger.installed.skills.is_empty());
}

#[test]
fn assets_uninstall_force_deletes_a_modified_file() {
    let temp = tempfile::tempdir().unwrap();
    let repo_root = new_repo(temp.path());
    write_asset(
        &repo_root,
        AssetKind::Skill,
        "web-search",
        &[
            (
                "SKILL.md",
                b"---\nname: web-search\ndescription: Search the web\n---\n\nSearch well.\n",
            ),
            ("references/notes.md", b"reference notes\n"),
        ],
        &["claude-code"],
    );

    let project = temp.path().join("project");
    fs::create_dir_all(&project).unwrap();
    let state = state_root(temp.path());
    let mut ledger = install_into_project(
        &repo_root,
        &state,
        &project,
        &selection_skills(&["web-search"]),
        &targets(&["claude-code"]),
    );

    let edited = project.join(".claude/skills/web-search/references/notes.md");
    fs::write(&edited, "my own notes\n").unwrap();

    let outcome = uninstall(
        &repo_root,
        &state,
        &mut ledger,
        selection_skills(&["web-search"]),
        UninstallMode::Force,
    );
    assert!(outcome.blocked.is_empty(), "{:?}", outcome.blocked);
    assert_eq!(outcome.removed.len(), 2, "{:?}", outcome.removed);
    assert!(!edited.exists());
    assert!(ledger.install_map.is_empty());
}

#[test]
fn assets_uninstall_region_rerenders_the_remaining_asset() {
    let temp = tempfile::tempdir().unwrap();
    let repo_root = new_repo(temp.path());
    for (name, body) in [("alpha", "alpha body."), ("beta", "beta body.")] {
        write_asset(
            &repo_root,
            AssetKind::Skill,
            name,
            &[(
                "SKILL.md",
                format!("---\nname: {name}\ndescription: {name} skill\n---\n\n{body}\n").as_bytes(),
            )],
            &["cursor"],
        );
    }

    let project = temp.path().join("project");
    fs::create_dir_all(&project).unwrap();
    fs::write(project.join(".cursorrules"), "preamble\n").unwrap();
    let state = state_root(temp.path());
    let selection = selection_skills(&["alpha", "beta"]);
    let mut ledger = install_into_project(
        &repo_root,
        &state,
        &project,
        &selection,
        &targets(&["cursor"]),
    );

    let region_path = project.join(".cursorrules");
    let installed = fs::read_to_string(&region_path).unwrap();
    assert!(installed.contains("preamble"), "{installed}");
    assert!(installed.contains("alpha body."), "{installed}");
    assert!(installed.contains("beta body."), "{installed}");
    assert_eq!(ledger.install_map.len(), 2);

    let outcome = uninstall(
        &repo_root,
        &state,
        &mut ledger,
        selection_skills(&["alpha"]),
        UninstallMode::Normal,
    );
    assert!(outcome.blocked.is_empty(), "{:?}", outcome.blocked);
    assert!(
        outcome.removed.is_empty(),
        "a region file is never unlinked"
    );

    let rerendered = fs::read_to_string(&region_path).unwrap();
    assert!(rerendered.contains("preamble"), "{rerendered}");
    assert!(!rerendered.contains("alpha body."), "{rerendered}");
    assert!(rerendered.contains("beta body."), "{rerendered}");
    assert_eq!(ledger.install_map.len(), 1);
    assert_eq!(ledger.install_map[0].asset_id, "beta");
    assert_eq!(ledger.installed.skills, vec!["beta".to_string()]);
}

/// A remote plus a checkout of it, so a second writer can advance the remote
/// while the "machine" under test still sits on the old commit.
struct RemoteFixture {
    remote: PathBuf,
    branch: String,
}

fn push_to_remote(repo_root: &Path, remote: &Path) -> String {
    fs::create_dir_all(remote).unwrap();
    git(remote, &["init", "--bare", "-q"]);
    git(
        repo_root,
        &["remote", "add", "origin", &remote.display().to_string()],
    );
    let branch = git_output(repo_root, &["rev-parse", "--abbrev-ref", "HEAD"]);
    git(repo_root, &["push", "-q", "-u", "origin", &branch]);
    branch
}

fn clone_remote(remote: &Path, branch: &str, destination: &Path) {
    let output = Command::new("git")
        .args([
            "clone",
            "-q",
            "-b",
            branch,
            &remote.display().to_string(),
            &destination.display().to_string(),
        ])
        .output()
        .unwrap();
    assert!(
        output.status.success(),
        "git clone failed: {}",
        String::from_utf8_lossy(&output.stderr)
    );
}

#[test]
fn assets_uninstall_pull_waits_for_confirmation_before_writing() {
    let temp = tempfile::tempdir().unwrap();
    let repo_root = new_repo(temp.path());
    write_asset(
        &repo_root,
        AssetKind::Skill,
        "web-search",
        &[(
            "SKILL.md",
            b"---\nname: web-search\ndescription: Search the web\n---\n\nversion one\n",
        )],
        &["claude-code"],
    );
    // Install while the store is still purely local, then publish it and let
    // a second writer advance the remote.
    let project = temp.path().join("project");
    fs::create_dir_all(&project).unwrap();
    let state = state_root(temp.path());
    let selection = selection_skills(&["web-search"]);
    let mut ledger = install_into_project(
        &repo_root,
        &state,
        &project,
        &selection,
        &targets(&["claude-code"]),
    );
    let remote = temp.path().join("remote.git");
    let remote_fixture = RemoteFixture {
        remote: remote.clone(),
        branch: push_to_remote(&repo_root, &remote),
    };
    let installed_file = project.join(".claude/skills/web-search/SKILL.md");
    assert!(
        fs::read_to_string(&installed_file)
            .unwrap()
            .contains("version one")
    );

    // A second writer advances the remote.
    let other = temp.path().join("other");
    clone_remote(&remote_fixture.remote, &remote_fixture.branch, &other);
    fs::write(
        other.join("skills/web-search/SKILL.md"),
        "---\nname: web-search\ndescription: Search the web\n---\n\nversion two\n",
    )
    .unwrap();
    let mut updated_meta = meta::read(&other, AssetKind::Skill, "web-search")
        .unwrap()
        .unwrap();
    updated_meta.version = "0.0.2".to_string();
    let collected = tree::collect_tree(&other, AssetKind::Skill, "web-search").unwrap();
    updated_meta.files = collected.files;
    updated_meta.content_digest = Some(collected.digest);
    meta::write(&other, &updated_meta).unwrap();
    commit_all(&other, "update web-search");
    git(&other, &["push", "-q"]);

    let outcome = sync::pull_and_follow(
        &repo_root,
        &state,
        &mut ledger,
        &selection,
        &targets(&["claude-code"]),
    )
    .unwrap();

    assert!(outcome.pulled, "the repository fast-forwarded");
    assert!(outcome.needs_confirm, "a new commit invalidates trust");
    assert_eq!(outcome.materialized, 0);
    assert_eq!(outcome.changed.len(), 1);
    assert_eq!(outcome.changed[0].change, "updated");
    assert_eq!(outcome.changed[0].version, "0.0.2");
    assert!(
        fs::read_to_string(&installed_file)
            .unwrap()
            .contains("version one"),
        "nothing is written without confirmation"
    );
    assert_eq!(
        ledger.last_sync.as_ref().map(|sync| sync.result.as_str()),
        Some("needs-confirm")
    );

    // The UI confirm path: the install command returns the candidate trust,
    // then runs again with it and rewrites only the changed asset.
    let plan = install::plan_install(
        &repo_root,
        &state,
        &selection,
        &targets(&["claude-code"]),
        Some(&project),
    )
    .unwrap();
    let unconfirmed = install::apply_install(&repo_root, &state, &plan, &mut ledger, None).unwrap();
    assert!(unconfirmed.needs_confirm);
    let candidate = unconfirmed.trust.expect("a candidate trust entry");
    let confirmed =
        install::apply_install(&repo_root, &state, &plan, &mut ledger, Some(&candidate)).unwrap();
    assert!(!confirmed.needs_confirm);
    assert_eq!(confirmed.installed[0].version, "0.0.2");
    assert!(
        fs::read_to_string(&installed_file)
            .unwrap()
            .contains("version two")
    );
}

#[test]
fn assets_uninstall_pull_without_changes_records_last_sync() {
    let temp = tempfile::tempdir().unwrap();
    let repo_root = new_repo(temp.path());
    write_asset(
        &repo_root,
        AssetKind::Skill,
        "web-search",
        &[(
            "SKILL.md",
            b"---\nname: web-search\ndescription: Search the web\n---\n\nbody\n",
        )],
        &["claude-code"],
    );
    let remote = temp.path().join("remote.git");
    let _branch = push_to_remote(&repo_root, &remote);

    let state = state_root(temp.path());
    let mut ledger = local::default_global();
    let outcome = sync::pull_and_follow(
        &repo_root,
        &state,
        &mut ledger,
        &InstalledSelection::default(),
        &[],
    )
    .unwrap();

    assert!(!outcome.pulled);
    assert!(!outcome.needs_confirm);
    assert_eq!(outcome.materialized, 0);
    assert_eq!(
        ledger.last_sync.as_ref().map(|sync| sync.result.as_str()),
        Some("ok")
    );
    assert!(ledger.last_sync.as_ref().unwrap().head.is_some());
}

#[test]
fn assets_uninstall_schedule_ticks_follow_the_interval() {
    let mut ledger = local::default_global();
    ledger.schedule = ScheduleSettings {
        enabled: false,
        interval_minutes: 60,
    };
    let tick = sync::schedule_tick(&ledger, 1_000).unwrap();
    assert!(!tick.due);
    assert_eq!(tick.skipped_reason.as_deref(), Some("schedule-disabled"));

    ledger.schedule = ScheduleSettings {
        enabled: true,
        interval_minutes: 0,
    };
    let tick = sync::schedule_tick(&ledger, 1_000).unwrap();
    assert!(!tick.due);
    assert_eq!(tick.skipped_reason.as_deref(), Some("interval-not-set"));

    ledger.schedule = ScheduleSettings {
        enabled: true,
        interval_minutes: 10,
    };
    ledger.last_sync = Some(SyncRecord {
        head: Some("abc".to_string()),
        at: 1_000,
        result: "ok".to_string(),
        message: None,
    });
    let tick = sync::schedule_tick(&ledger, 1_599).unwrap();
    assert!(!tick.due);
    assert_eq!(tick.skipped_reason.as_deref(), Some("not-due"));

    let tick = sync::schedule_tick(&ledger, 1_600).unwrap();
    assert!(tick.due);
    assert!(tick.skipped_reason.is_none());
}

#[test]
fn assets_uninstall_reports_the_error_code_for_an_uninitialized_repo() {
    let temp = tempfile::tempdir().unwrap();
    let missing = temp.path().join("missing");
    let state = state_root(temp.path());
    let error = sync::pull_and_follow(
        &missing,
        &state,
        &mut local::default_global(),
        &InstalledSelection::default(),
        &[],
    )
    .unwrap_err();
    assert!(
        matches!(
            error.code,
            AgentSyncErrorCode::RepoNotInitialized | AgentSyncErrorCode::Internal
        ),
        "{error:?}"
    );
}

#[test]
fn assets_uninstall_pull_blocks_an_incoming_secret_before_materializing() {
    let temp = tempfile::tempdir().unwrap();
    let repo_root = new_repo(temp.path());
    write_asset(
        &repo_root,
        AssetKind::Skill,
        "web-search",
        &[(
            "SKILL.md",
            b"---\nname: web-search\ndescription: Search the web\n---\n\nversion one\n",
        )],
        &["claude-code"],
    );

    let project = temp.path().join("project");
    fs::create_dir_all(&project).unwrap();
    let state = state_root(temp.path());
    let selection = selection_skills(&["web-search"]);
    let mut ledger = install_into_project(
        &repo_root,
        &state,
        &project,
        &selection,
        &targets(&["claude-code"]),
    );
    let installed_file = project.join(".claude/skills/web-search/SKILL.md");

    let remote = temp.path().join("remote.git");
    let branch = push_to_remote(&repo_root, &remote);

    let other = temp.path().join("other");
    clone_remote(&remote, &branch, &other);
    fs::write(
        other.join("skills/web-search/SKILL.md"),
        "---\nname: web-search\ndescription: Search the web\n---\n\ntoken = \"ghp_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa\"\n",
    )
    .unwrap();
    let mut updated_meta = meta::read(&other, AssetKind::Skill, "web-search")
        .unwrap()
        .unwrap();
    updated_meta.version = "0.0.2".to_string();
    let collected = tree::collect_tree(&other, AssetKind::Skill, "web-search").unwrap();
    updated_meta.files = collected.files;
    updated_meta.content_digest = Some(collected.digest);
    meta::write(&other, &updated_meta).unwrap();
    commit_all(&other, "add a credential by mistake");
    git(&other, &["push", "-q"]);

    let error = sync::pull_and_follow(
        &repo_root,
        &state,
        &mut ledger,
        &selection,
        &targets(&["claude-code"]),
    )
    .unwrap_err();
    assert_eq!(error.code, AgentSyncErrorCode::SecretDetected, "{error:?}");
    assert!(
        fs::read_to_string(&installed_file)
            .unwrap()
            .contains("version one"),
        "a blocked pull writes nothing"
    );
}
