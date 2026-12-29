//! Project stores: worktree creation, forking, re-fork semantics, project
//! installation, project scanning/decisions/import and publishing.
//!
//! Every test works in a temp directory with a local store; the real data
//! directory and the user's projects are never touched.

use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;

use agent_sync_core::assets::{
    AssetKind, AssetMeta, Bump, InstalledSelection, PublishRequest, ScanDecision, ScanIndexStatus,
    install, local, meta, project, publish, repo, scan, scan_import, scan_index, tree,
};

fn git_output(root: &Path, args: &[&str]) -> std::process::Output {
    Command::new("git")
        .current_dir(root)
        .args(args)
        .output()
        .expect("run git")
}

fn git_ok(root: &Path, args: &[&str]) -> String {
    let output = git_output(root, args);
    assert!(
        output.status.success(),
        "git {args:?} failed in {}: {}",
        root.display(),
        String::from_utf8_lossy(&output.stderr)
    );
    String::from_utf8_lossy(&output.stdout).into_owned()
}

fn init_bare_remote() -> tempfile::TempDir {
    let dir = tempfile::tempdir().unwrap();
    let status = Command::new("git")
        .args(["init", "--bare", "-q"])
        .current_dir(dir.path())
        .status()
        .unwrap();
    assert!(status.success());
    dir
}

fn new_repo(temp: &Path) -> PathBuf {
    let root = temp.join("repo");
    repo::init(&root, None).unwrap();
    root
}

fn asset_meta(kind: AssetKind, id: &str, supported: &[&str]) -> AssetMeta {
    AssetMeta {
        schema: meta::META_SCHEMA,
        kind,
        id: id.to_string(),
        name: id.to_string(),
        description: "A test asset".to_string(),
        remark: String::new(),
        version: "0.0.0".to_string(),
        deleted: false,
        content_digest: None,
        entry: Some(tree::entry_name(kind, id)),
        files: Vec::new(),
        exclude: Vec::new(),
        include: Vec::new(),
        created_at: 0,
        base_global_version: None,
        supported_agents: supported.iter().map(|agent| (*agent).to_string()).collect(),
        large_files: Vec::new(),
    }
}

/// Stage an unpublished asset in the working tree (the scan-import shape).
fn stage_asset(root: &Path, kind: AssetKind, id: &str, files: &[(&str, &[u8])]) {
    let base = match kind {
        AssetKind::Skill => root.join("skills").join(id),
        AssetKind::Agent => root.join("agents").join(id),
        AssetKind::Mcp => root.join("mcp"),
    };
    for (relative, bytes) in files {
        let target = base.join(relative);
        if let Some(parent) = target.parent() {
            fs::create_dir_all(parent).unwrap();
        }
        fs::write(&target, bytes).unwrap();
    }
    let mut meta = asset_meta(kind, id, &["claude-code"]);
    let collected = tree::collect_tree(root, kind, id).unwrap();
    meta.files = collected.files;
    meta.content_digest = Some(collected.digest);
    meta::write(root, &meta).unwrap();
}

/// Publish one staged asset and return the version the publish recorded.
fn publish_asset(root: &Path, state: &Path, kind: AssetKind, id: &str, subject: &str) -> String {
    let outcome = publish::publish(
        root,
        state,
        &PublishRequest {
            kind,
            id: id.to_string(),
            subject: Some(subject.to_string()),
            bump: Bump::Patch,
            allow_secrets: false,
        },
    )
    .unwrap();
    outcome.version
}

fn log_subjects(root: &Path, count: usize) -> Vec<String> {
    let out = git_ok(root, &["log", "-n", &count.to_string(), "--format=%s"]);
    out.lines().map(str::to_string).collect()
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

fn state_root(temp: &Path) -> PathBuf {
    temp.join("agent-sync").join("state")
}

fn project_data_dir(temp: &Path) -> PathBuf {
    temp.join("agent-sync")
}

struct Fixture {
    temp: tempfile::TempDir,
    main: PathBuf,
    store: PathBuf,
    state: PathBuf,
    project_root: PathBuf,
}

/// A main store with one published skill at v0.0.1 and a created project
/// store, with no remote.
fn fixture() -> Fixture {
    let temp = tempfile::tempdir().unwrap();
    let main = new_repo(temp.path());
    let state = state_root(temp.path());
    stage_asset(
        &main,
        AssetKind::Skill,
        "web-search",
        &[
            (
                "SKILL.md",
                b"---\nname: web-search\ndescription: Search\n---\n\nSearch well.\n",
            ),
            ("references/notes.md", b"reference notes\n"),
        ],
    );
    publish_asset(
        &main,
        &state,
        AssetKind::Skill,
        "web-search",
        "improve search",
    );

    let store = project::store_path(&project_data_dir(temp.path()), "demo");
    project::ensure_project_store(&main, &store, "demo").unwrap();

    let project_root = temp.path().join("project");
    fs::create_dir_all(&project_root).unwrap();

    Fixture {
        temp,
        main,
        store,
        state,
        project_root,
    }
}

#[test]
fn project_store_is_an_orphan_branch_with_only_the_marker() {
    let fx = fixture();

    assert_eq!(
        git_ok(&fx.store, &["rev-parse", "--abbrev-ref", "HEAD"]).trim(),
        "demo"
    );
    let subjects = log_subjects(&fx.store, 10);
    assert_eq!(subjects, vec!["chore: initialize project store demo"]);

    let mut tracked: Vec<String> = git_ok(&fx.store, &["ls-tree", "-r", "--name-only", "HEAD"])
        .lines()
        .map(str::to_string)
        .collect();
    tracked.sort();
    assert_eq!(tracked, vec![".agent-sync-store.json", ".gitattributes"]);

    // The orphan branch has a root commit: no parent at all.
    let parents = git_ok(&fx.store, &["log", "--format=%P"]);
    assert_eq!(parents.trim(), "");

    // The main store is untouched: its HEAD still carries the published asset
    // and its working tree still holds the asset files.
    assert!(fx.main.join("skills/web-search/SKILL.md").is_file());
    assert!(!fx.store.join("skills/web-search").exists());
}

#[test]
fn fork_writes_one_commit_with_the_source_label_and_base_version() {
    let fx = fixture();

    let outcome =
        project::fork_asset(&fx.main, &fx.store, AssetKind::Skill, "web-search", "main").unwrap();
    assert_eq!(outcome.action, "created", "{}", outcome.message);
    assert_eq!(outcome.version.as_deref(), Some("0.0.1"));
    assert!(!outcome.pushed, "a local store has no remote to push to");

    // Newest first: the fork is a single commit.
    let subjects = log_subjects(&fx.store, 2);
    assert_eq!(subjects[0], "fork[main](skill/web-search): v0.0.1");
    assert_eq!(subjects[1], "chore: initialize project store demo");

    let forked = meta::read(&fx.store, AssetKind::Skill, "web-search")
        .unwrap()
        .unwrap();
    assert_eq!(forked.version, "0.0.1");
    assert_eq!(forked.base_global_version.as_deref(), Some("0.0.1"));
    assert_eq!(
        fs::read(fx.store.join("skills/web-search/references/notes.md")).unwrap(),
        b"reference notes\n"
    );
}

#[test]
fn refork_is_noop_when_unchanged_and_updates_when_the_main_store_moved() {
    let fx = fixture();
    project::fork_asset(&fx.main, &fx.store, AssetKind::Skill, "web-search", "main").unwrap();

    let noop =
        project::fork_asset(&fx.main, &fx.store, AssetKind::Skill, "web-search", "main").unwrap();
    assert_eq!(noop.action, "noop");

    // Publish v0.0.2 in the main store, then re-fork.
    fs::write(
        fx.main.join("skills/web-search/SKILL.md"),
        b"---\nname: web-search\ndescription: Search\n---\n\nSearch faster.\n",
    )
    .unwrap();
    publish_asset(
        &fx.main,
        &fx.state,
        AssetKind::Skill,
        "web-search",
        "faster search",
    );

    let updated =
        project::fork_asset(&fx.main, &fx.store, AssetKind::Skill, "web-search", "main").unwrap();
    assert_eq!(updated.action, "updated", "{}", updated.message);
    assert_eq!(updated.version.as_deref(), Some("0.0.2"));

    let subjects = log_subjects(&fx.store, 2);
    assert_eq!(subjects[0], "fork[main](skill/web-search): v0.0.2");
    assert_eq!(subjects[1], "fork[main](skill/web-search): v0.0.1");

    let forked = meta::read(&fx.store, AssetKind::Skill, "web-search")
        .unwrap()
        .unwrap();
    assert_eq!(forked.base_global_version.as_deref(), Some("0.0.2"));
    assert_eq!(
        fs::read_to_string(fx.store.join("skills/web-search/SKILL.md")).unwrap(),
        "---\nname: web-search\ndescription: Search\n---\n\nSearch faster.\n"
    );
}

#[test]
fn a_project_local_change_is_not_overwritten() {
    let fx = fixture();
    project::fork_asset(&fx.main, &fx.store, AssetKind::Skill, "web-search", "main").unwrap();

    let local_file = fx.store.join("skills/web-search/SKILL.md");
    fs::write(&local_file, b"project-local edit\n").unwrap();

    let outcome =
        project::fork_asset(&fx.main, &fx.store, AssetKind::Skill, "web-search", "main").unwrap();
    assert_eq!(outcome.action, "skipped");
    assert!(
        outcome.message.contains("local changes"),
        "unexpected message: {}",
        outcome.message
    );
    assert_eq!(fs::read(&local_file).unwrap(), b"project-local edit\n");
}

#[test]
fn fork_stays_local_even_when_the_store_has_a_remote() {
    let temp = tempfile::tempdir().unwrap();
    let bare = init_bare_remote();
    let main = temp.path().join("repo");
    let state = state_root(temp.path());
    repo::init(&main, Some(&bare.path().display().to_string())).unwrap();

    stage_asset(
        &main,
        AssetKind::Skill,
        "web-search",
        &[(
            "SKILL.md",
            b"---\nname: web-search\ndescription: Search\n---\n\nBody.\n",
        )],
    );
    publish_asset(&main, &state, AssetKind::Skill, "web-search", "publish");

    let store = project::store_path(&project_data_dir(temp.path()), "demo");
    project::ensure_project_store(&main, &store, "demo").unwrap();
    let outcome =
        project::fork_asset(&main, &store, AssetKind::Skill, "web-search", "main").unwrap();
    assert!(!outcome.pushed, "a fork never pushes: {}", outcome.message);

    // The project branch exists locally but did not reach the remote.
    assert!(git_ok(&store, &["rev-parse", "HEAD"]).trim().len() >= 7);
    let remote_branch = git_output(bare.path(), &["rev-parse", "--verify", "refs/heads/demo"]);
    assert!(
        !remote_branch.status.success(),
        "the project branch was pushed without the explicit push"
    );
}

#[test]
fn install_into_a_project_writes_the_project_root_and_scopes_the_manifest() {
    let fx = fixture();
    project::fork_asset(&fx.main, &fx.store, AssetKind::Skill, "web-search", "main").unwrap();

    let selection = selection_skills(&["web-search"]);
    let plan = install::plan_install_with_ledger(
        &fx.store,
        &fx.state,
        &selection,
        &targets(&["claude-code"]),
        Some(&fx.project_root),
        &[],
        Some("demo"),
    )
    .unwrap();
    assert!(!plan.writes.is_empty(), "{:?}", plan.skipped);

    let mut ledger = local::default_global();
    let manifest_root = project::project_state_path(&fx.state, "demo");
    let outcome = install::apply_install_in(
        &fx.store,
        &fx.state,
        &manifest_root,
        &plan,
        &mut ledger,
        "global",
        "",
        None,
    )
    .unwrap();
    assert!(outcome.blocked.is_empty(), "{:?}", outcome.blocked);

    let installed = fx.project_root.join(".claude/skills/web-search/SKILL.md");
    assert!(installed.is_file());
    assert_eq!(
        fs::read_to_string(&installed).unwrap(),
        "---\nname: web-search\ndescription: Search\n---\n\nSearch well.\n"
    );

    let entry = ledger
        .install_map
        .iter()
        .find(|entry| entry.asset_type == AssetKind::Skill && entry.asset_id == "web-search")
        .expect("install map entry");
    let target = entry
        .targets
        .iter()
        .find(|target| target.agent == "claude-code")
        .expect("target");
    assert_eq!(target.scope, "project");
    assert_eq!(target.project_id, "demo");

    // The project manifest lives under state/projects/demo; the global one
    // was never created.
    assert!(manifest_root.join("claude-code.toml").is_file());
    assert!(!fx.state.join("claude-code.toml").exists());
}

#[test]
fn project_scan_is_isolated_and_decisions_imports_and_publishes_stay_project_local() {
    let fx = fixture();
    project::fork_asset(&fx.main, &fx.store, AssetKind::Skill, "web-search", "main").unwrap();

    let skill_dir = fx.project_root.join(".claude/skills/proj-skill");
    fs::create_dir_all(&skill_dir).unwrap();
    fs::write(
        skill_dir.join("SKILL.md"),
        "---\nname: proj-skill\ndescription: Project skill\n---\n\nProject body.\n",
    )
    .unwrap();

    let project_index = fx.temp.path().join("agent-sync/scan/demo/index.json");
    let index = scan::scan_project(&fx.store, &fx.project_root, &project_index).unwrap();
    let candidate = index
        .assets
        .iter()
        .find(|asset| asset.kind == AssetKind::Skill && asset.id == "proj-skill")
        .expect("project candidate");
    assert_eq!(candidate.status, ScanIndexStatus::New);
    assert!(
        candidate
            .sources
            .iter()
            .all(|source| source.scope == "project"),
        "{:?}",
        candidate.sources
    );

    // The global index is a different file and stays absent.
    assert!(!fx.temp.path().join("agent-sync/scan/index.json").exists());

    // Decision: ignore, on the project index only.
    let after = scan_index::mark_decision(
        &project_index,
        AssetKind::Skill,
        "proj-skill",
        ScanDecision::Ignore,
    )
    .unwrap();
    assert_eq!(
        after
            .assets
            .iter()
            .find(|asset| asset.id == "proj-skill")
            .unwrap()
            .decision,
        ScanDecision::Ignore
    );

    // Import the candidate into the project store's working tree.
    let imported = scan_import::import_project_candidate(
        &fx.store,
        &fx.project_root,
        &project_index,
        AssetKind::Skill,
        "proj-skill",
    )
    .unwrap();
    assert_eq!(imported.version, "0.0.0");
    let imported_meta = meta::read(&fx.store, AssetKind::Skill, "proj-skill")
        .unwrap()
        .unwrap();
    assert_eq!(imported_meta.version, "0.0.0");

    // Publish from the project store to the project branch.
    let project_state = project::project_state_path(&fx.state, "demo");
    let published = publish::publish(
        &fx.store,
        &project_state,
        &PublishRequest {
            kind: AssetKind::Skill,
            id: "proj-skill".to_string(),
            subject: Some("project publish".to_string()),
            bump: Bump::Patch,
            allow_secrets: false,
        },
    )
    .unwrap();
    assert_eq!(published.version, "0.0.1");
    assert!(!published.pending);
    assert!(!published.pushed);
    let subjects = log_subjects(&fx.store, 2);
    assert_eq!(subjects[0], "skill(proj-skill): project publish (v0.0.1)");
    assert_eq!(subjects[1], "meta(skill/proj-skill): v0.0.0 -> v0.0.1");
    // The publish staged the snapshot under the project state directory.
    assert!(
        !project_state
            .join("staging/skill/proj-skill-0.0.1")
            .is_dir()
    );
    assert_eq!(
        scan_index::read_index(&project_index)
            .unwrap()
            .unwrap()
            .assets
            .iter()
            .find(|asset| asset.id == "proj-skill")
            .unwrap()
            .decision,
        ScanDecision::Imported
    );

    // The project publish ends at `ready`, and the next project scan judges
    // the imported content as unchanged while keeping the imported decision.
    let stored = meta::read(&fx.store, AssetKind::Skill, "proj-skill")
        .unwrap()
        .unwrap();
    assert_eq!(
        meta::state(&fx.store, &stored).unwrap(),
        agent_sync_core::assets::AssetState::Ready
    );
    let rescanned = scan::scan_project(&fx.store, &fx.project_root, &project_index).unwrap();
    let candidate = rescanned
        .assets
        .iter()
        .find(|asset| asset.kind == AssetKind::Skill && asset.id == "proj-skill")
        .expect("project candidate after the publish");
    assert_eq!(candidate.status, ScanIndexStatus::Unchanged);
    assert_eq!(candidate.decision, ScanDecision::Imported);
}

#[test]
fn the_install_plan_classifies_creates_updates_and_noops() {
    let fx = fixture();
    project::fork_asset(&fx.main, &fx.store, AssetKind::Skill, "web-search", "main").unwrap();

    let selection = selection_skills(&["web-search"]);
    let mut ledger = local::default_global();
    let plan = install::plan_install_with_ledger(
        &fx.store,
        &fx.state,
        &selection,
        &targets(&["claude-code"]),
        Some(&fx.project_root),
        &ledger.install_map,
        Some("demo"),
    )
    .unwrap();
    let writes: Vec<&agent_sync_core::assets::InstallWrite> = plan
        .writes
        .iter()
        .filter(|write| write.asset_id == "web-search")
        .collect();
    assert_eq!(writes.len(), 2, "the entry and the attachment");
    assert!(
        writes.iter().all(|write| write.action == "create"),
        "{:?}",
        writes.iter().map(|write| &write.action).collect::<Vec<_>>()
    );

    let manifest_root = project::project_state_path(&fx.state, "demo");
    install::apply_install_in(
        &fx.store,
        &fx.state,
        &manifest_root,
        &plan,
        &mut ledger,
        "global",
        "",
        None,
    )
    .unwrap();

    // The same plan against the files that are now on disk is all no-op.
    let repeated = install::plan_install_with_ledger(
        &fx.store,
        &fx.state,
        &selection,
        &targets(&["claude-code"]),
        Some(&fx.project_root),
        &ledger.install_map,
        Some("demo"),
    )
    .unwrap();
    assert!(
        repeated.writes.iter().all(|write| write.action == "noop"),
        "{:?}",
        repeated
            .writes
            .iter()
            .map(|write| (&write.path, &write.action))
            .collect::<Vec<_>>()
    );

    // A new published version updates exactly the changed file.
    fs::write(
        fx.store.join("skills/web-search/SKILL.md"),
        b"---\nname: web-search\ndescription: Search\n---\n\nUpdated body.\n",
    )
    .unwrap();
    let project_state = project::project_state_path(&fx.state, "demo");
    publish::publish(
        &fx.store,
        &project_state,
        &PublishRequest {
            kind: AssetKind::Skill,
            id: "web-search".to_string(),
            subject: Some("update body".to_string()),
            bump: Bump::Patch,
            allow_secrets: false,
        },
    )
    .unwrap();

    let updated = install::plan_install_with_ledger(
        &fx.store,
        &fx.state,
        &selection,
        &targets(&["claude-code"]),
        Some(&fx.project_root),
        &ledger.install_map,
        Some("demo"),
    )
    .unwrap();
    let actions: Vec<(&str, &str)> = updated
        .writes
        .iter()
        .filter(|write| write.asset_id == "web-search")
        .map(|write| (write.manifest_key.as_str(), write.action.as_str()))
        .collect();
    assert!(
        actions
            .iter()
            .any(|(path, action)| path.ends_with("SKILL.md") && *action == "update"),
        "{actions:?}"
    );
    assert!(
        actions
            .iter()
            .any(|(path, action)| path.ends_with("notes.md") && *action == "noop"),
        "{actions:?}"
    );
}

#[test]
fn invalid_ids_and_occupied_branches_are_explicit_errors() {
    let temp = tempfile::tempdir().unwrap();
    let main = new_repo(temp.path());

    for id in ["A", "Demo", "-demo", "demo_x", "a"] {
        let error = project::validate_project_id(id).unwrap_err();
        assert_eq!(
            error.code,
            agent_sync_core::assets::AgentSyncErrorCode::InvalidInput
        );
    }
    assert!(project::validate_project_id("demo").is_ok());
    assert!(project::validate_project_id("demo-2").is_ok());

    // A branch checked out in another worktree blocks creation.
    let other = temp.path().join("other-worktree");
    git_ok(
        &main,
        &[
            "worktree",
            "add",
            "-b",
            "taken",
            "--",
            &other.display().to_string(),
        ],
    );
    let store = project::store_path(&project_data_dir(temp.path()), "taken");
    let error = project::ensure_project_store(&main, &store, "taken").unwrap_err();
    assert!(
        error.message.contains("already checked out"),
        "unexpected message: {}",
        error.message
    );

    // A branch without a worktree blocks creation too.
    git_ok(&main, &["branch", "orphan-branch"]);
    let store = project::store_path(&project_data_dir(temp.path()), "orphan-branch");
    let error = project::ensure_project_store(&main, &store, "orphan-branch").unwrap_err();
    assert!(
        error.message.contains("without a worktree"),
        "unexpected message: {}",
        error.message
    );
}

#[test]
fn a_repo_directory_that_is_not_a_store_is_refused() {
    let temp = tempfile::tempdir().unwrap();
    let main = new_repo(temp.path());

    // A plain directory in the store's place.
    let store = project::store_path(&project_data_dir(temp.path()), "demo");
    fs::create_dir_all(&store).unwrap();
    fs::write(store.join("notes.txt"), "not a store\n").unwrap();
    let error = project::ensure_project_store(&main, &store, "demo").unwrap_err();
    assert_eq!(
        error.code,
        agent_sync_core::assets::AgentSyncErrorCode::RepoSchemaUnsupported
    );

    // A git repository without the agent-sync marker.
    let other = project::store_path(&project_data_dir(temp.path()), "other");
    fs::create_dir_all(&other).unwrap();
    git_ok(&other, &["init", "-q"]);
    let error = project::ensure_project_store(&main, &other, "other").unwrap_err();
    assert_eq!(
        error.code,
        agent_sync_core::assets::AgentSyncErrorCode::RepoSchemaUnsupported
    );
}

#[test]
fn uninstall_from_a_project_reads_the_project_manifest() {
    let fx = fixture();
    project::fork_asset(&fx.main, &fx.store, AssetKind::Skill, "web-search", "main").unwrap();

    let selection = selection_skills(&["web-search"]);
    let plan = install::plan_install_with_ledger(
        &fx.store,
        &fx.state,
        &selection,
        &targets(&["claude-code"]),
        Some(&fx.project_root),
        &[],
        Some("demo"),
    )
    .unwrap();
    let mut ledger = local::default_global();
    let manifest_root = project::project_state_path(&fx.state, "demo");
    install::apply_install_in(
        &fx.store,
        &fx.state,
        &manifest_root,
        &plan,
        &mut ledger,
        "global",
        "",
        None,
    )
    .unwrap();

    let installed = fx.project_root.join(".claude/skills/web-search");
    assert!(installed.join("SKILL.md").is_file());

    let outcome = agent_sync_core::assets::uninstall::uninstall(
        &fx.store,
        &fx.state,
        &agent_sync_core::assets::UninstallRequest {
            selection,
            mode: agent_sync_core::assets::UninstallMode::Normal,
            source: None,
        },
        &mut ledger,
    )
    .unwrap();
    assert!(outcome.blocked.is_empty(), "{:?}", outcome.blocked);
    assert!(
        outcome
            .removed
            .iter()
            .any(|path| path.contains("web-search")),
        "{:?}",
        outcome.removed
    );
    assert!(!installed.join("SKILL.md").exists());
    let manifest = fs::read_to_string(manifest_root.join("claude-code.toml")).unwrap();
    assert!(!manifest.contains("web-search"), "{manifest}");
}

#[test]
fn fork_metadata_matches_the_main_head_except_the_three_fork_fields() {
    let fx = fixture();
    let outcome =
        project::fork_asset(&fx.main, &fx.store, AssetKind::Skill, "web-search", "main").unwrap();
    assert_eq!(outcome.action, "created", "{}", outcome.message);

    let main_raw = git_ok(&fx.main, &["show", "HEAD:meta/skill/web-search.json"]);
    let project_raw = git_ok(&fx.store, &["show", "HEAD:meta/skill/web-search.json"]);
    let main_json: serde_json::Value = serde_json::from_str(&main_raw).unwrap();
    let project_json: serde_json::Value = serde_json::from_str(&project_raw).unwrap();
    assert!(
        main_json.get("updatedAt").is_none(),
        "the store metadata must not carry an updatedAt: {main_raw}"
    );
    assert!(
        project_json.get("updatedAt").is_none(),
        "the forked metadata must not carry an updatedAt: {project_raw}"
    );

    // Only these three fields may differ from the main store's HEAD.
    let strip = |mut value: serde_json::Value| {
        let object = value.as_object_mut().unwrap();
        for key in ["files", "contentDigest", "baseGlobalVersion"] {
            object.remove(key);
        }
        value
    };
    assert_eq!(strip(project_json), strip(main_json));

    // A second fork of the same main-store version is a noop: no commit.
    let head_before = git_ok(&fx.store, &["rev-parse", "HEAD"]).trim().to_string();
    let again =
        project::fork_asset(&fx.main, &fx.store, AssetKind::Skill, "web-search", "main").unwrap();
    assert_eq!(again.action, "noop", "{}", again.message);
    let head_after = git_ok(&fx.store, &["rev-parse", "HEAD"]).trim().to_string();
    assert_eq!(head_after, head_before);
}
