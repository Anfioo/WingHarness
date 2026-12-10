//! Source/target install model: fork and merge commits, the ledger's source
//! fields, same-store installs, per-source uninstall and the schema 3 refusal.
//!
//! Every test works in a temp directory; the global agent directories are
//! redirected with a fake `HOME` and the tests that touch it hold a lock so
//! they never race on the process environment.

use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::{Mutex, MutexGuard, OnceLock};

use agent_sync_core::assets::{
    AgentSyncErrorCode, AssetKind, AssetMeta, AssetState, Bump, InstalledSelection, PublishRequest,
    UninstallMode, UninstallRequest, install, local, meta, project, publish, repo, tree,
};

fn lock_env() -> MutexGuard<'static, ()> {
    static LOCK: OnceLock<Mutex<()>> = OnceLock::new();
    LOCK.get_or_init(|| Mutex::new(()))
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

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

fn head(root: &Path) -> String {
    git_ok(root, &["rev-parse", "HEAD"]).trim().to_string()
}

fn subject(root: &Path) -> String {
    git_ok(root, &["log", "-1", "--format=%s"])
        .trim()
        .to_string()
}

/// The last `count` commit subjects, newest first.
fn subjects(root: &Path, count: usize) -> Vec<String> {
    git_ok(root, &["log", &format!("-{count}"), "--format=%s"])
        .lines()
        .map(|line| line.trim().to_string())
        .collect()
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

/// Stage an unpublished asset in a store's working tree.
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

fn publish_asset(root: &Path, state: &Path, kind: AssetKind, id: &str, subject: &str) -> String {
    publish::publish(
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
    .unwrap()
    .version
}

fn stage_and_publish(
    root: &Path,
    state: &Path,
    kind: AssetKind,
    id: &str,
    files: &[(&str, &[u8])],
    subject: &str,
) -> String {
    stage_asset(root, kind, id, files);
    publish_asset(root, state, kind, id, subject)
}

fn selection_skills(ids: &[&str]) -> InstalledSelection {
    InstalledSelection {
        skills: ids.iter().map(|id| (*id).to_string()).collect(),
        ..InstalledSelection::default()
    }
}

fn state_root(temp: &Path) -> PathBuf {
    temp.join("agent-sync").join("state")
}

fn global_local_path(temp: &Path) -> PathBuf {
    temp.join("agent-sync").join("global.local.json")
}

fn project_store(temp: &Path, id: &str) -> PathBuf {
    project::store_path(&temp.join("agent-sync"), id)
}

/// Publish one skill in the main store and create `demo`'s project store.
fn fixture() -> (tempfile::TempDir, PathBuf, PathBuf, PathBuf, PathBuf) {
    let temp = tempfile::tempdir().unwrap();
    let main = new_repo(temp.path());
    let state = state_root(temp.path());
    stage_and_publish(
        &main,
        &state,
        AssetKind::Skill,
        "web-search",
        &[(
            "SKILL.md",
            b"---\nname: web-search\ndescription: Search\n---\n\nSearch well.\n",
        )],
        "improve search",
    );
    let store = project_store(temp.path(), "demo");
    project::ensure_project_store(&main, &store, "demo").unwrap();
    let project_root = temp.path().join("project");
    fs::create_dir_all(&project_root).unwrap();
    (temp, main, store, state, project_root)
}

#[test]
fn fork_is_one_commit_with_the_source_label() {
    let (temp, main, store, _state, _project_root) = fixture();
    let before = head(&store);

    let fork = project::fork_asset(&main, &store, AssetKind::Skill, "web-search", "main").unwrap();
    assert_eq!(fork.action, "created", "{}", fork.message);
    assert_eq!(subject(&store), "fork[main](skill/web-search): v0.0.1");
    assert_ne!(
        head(&store),
        before,
        "the fork must create exactly one commit"
    );

    // A second project forked from the first carries the project label.
    let other = project::store_path(&temp.path().join("agent-sync"), "other");
    project::ensure_project_store(&main, &other, "other").unwrap();
    let from_project =
        project::fork_asset(&store, &other, AssetKind::Skill, "web-search", "demo").unwrap();
    assert_eq!(from_project.action, "created", "{}", from_project.message);
    assert_eq!(subject(&other), "fork[demo](skill/web-search): v0.0.1");
}

#[test]
fn merge_creates_a_missing_asset_noops_on_equal_content_and_overwrites_the_base() {
    let (_temp, main, store, state, _project_root) = fixture();

    // The project copy is the same content, so merging it back is a noop.
    project::fork_asset(&main, &store, AssetKind::Skill, "web-search", "main").unwrap();
    let noop = project::merge_asset(&store, &main, AssetKind::Skill, "web-search", "demo").unwrap();
    assert_eq!(noop.action, "noop", "{}", noop.message);
    assert_eq!(noop.target_version.as_deref(), Some("0.0.1"));

    // A project-local publish at the same base version may overwrite main.
    // Edit the working tree; publishing keeps the forked metadata's base.
    fs::write(
        store.join("skills/web-search/SKILL.md"),
        b"---\nname: web-search\ndescription: Search\n---\n\nSearch faster.\n",
    )
    .unwrap();
    let project_state = project::project_state_path(&state, "demo");
    let project_version = publish_asset(
        &store,
        &project_state,
        AssetKind::Skill,
        "web-search",
        "faster",
    );
    assert_eq!(project_version, "0.0.2");
    let merged =
        project::merge_asset(&store, &main, AssetKind::Skill, "web-search", "demo").unwrap();
    assert_eq!(merged.action, "updated", "{}", merged.message);
    // The merge is a release: both stores move to the next patch.
    assert_eq!(merged.source_version.as_deref(), Some("0.0.2"));
    assert_eq!(merged.target_version.as_deref(), Some("0.0.3"));
    assert_eq!(subject(&main), "merge[demo](skill/web-search): v0.0.3");
    let main_meta = meta::read(&main, AssetKind::Skill, "web-search")
        .unwrap()
        .unwrap();
    assert_eq!(main_meta.version, "0.0.3");
    assert_eq!(main_meta.base_global_version, None);

    // A missing main asset is created at the source version, without a bump.
    let fresh_version = stage_and_publish(
        &store,
        &project_state,
        AssetKind::Skill,
        "project-only",
        &[(
            "SKILL.md",
            b"---\nname: project-only\ndescription: P\n---\n\nOnly in the project.\n",
        )],
        "project only",
    );
    let created =
        project::merge_asset(&store, &main, AssetKind::Skill, "project-only", "demo").unwrap();
    assert_eq!(created.action, "created", "{}", created.message);
    assert_eq!(
        created.source_version.as_deref(),
        Some(fresh_version.as_str())
    );
    assert_eq!(
        created.target_version.as_deref(),
        Some(fresh_version.as_str())
    );
    assert_eq!(
        subject(&main),
        format!("merge[demo](skill/project-only): v{fresh_version}")
    );
}

#[test]
fn a_merge_bumps_the_project_and_the_main_store_to_the_same_patch() {
    let (_temp, main, store, state, _project_root) = fixture();
    project::fork_asset(&main, &store, AssetKind::Skill, "web-search", "main").unwrap();

    let project_state = project::project_state_path(&state, "demo");
    let skill = store.join("skills/web-search/SKILL.md");
    for (body, expected) in [("Project v2.", "0.0.2"), ("Project v3.", "0.0.3")] {
        fs::write(
            &skill,
            format!("---\nname: web-search\ndescription: Search\n---\n\n{body}\n"),
        )
        .unwrap();
        assert_eq!(
            publish_asset(&store, &project_state, AssetKind::Skill, "web-search", body),
            expected
        );
    }

    let merged =
        project::merge_asset(&store, &main, AssetKind::Skill, "web-search", "demo").unwrap();
    assert_eq!(merged.action, "updated", "{}", merged.message);
    assert_eq!(merged.source_version.as_deref(), Some("0.0.3"));
    assert_eq!(merged.target_version.as_deref(), Some("0.0.4"));

    // Both stores carry v0.0.4.
    let main_meta = meta::read(&main, AssetKind::Skill, "web-search")
        .unwrap()
        .unwrap();
    let project_meta = meta::read(&store, AssetKind::Skill, "web-search")
        .unwrap()
        .unwrap();
    assert_eq!(main_meta.version, "0.0.4");
    assert_eq!(project_meta.version, "0.0.4");
    assert_eq!(main_meta.base_global_version, None);
    assert_eq!(project_meta.base_global_version.as_deref(), Some("0.0.4"));
    assert_eq!(
        main_meta.content_digest, project_meta.content_digest,
        "both sides must carry the same content"
    );

    // The main store takes the release through one merge commit; the project
    // records the bump and then the new base.
    assert_eq!(subject(&main), "merge[demo](skill/web-search): v0.0.4");
    assert_eq!(
        subjects(&store, 2),
        vec![
            "meta(skill/web-search): base v0.0.4".to_string(),
            "meta(skill/web-search): v0.0.3 -> v0.0.4".to_string(),
        ]
    );
}

#[test]
fn a_noop_merge_bumps_nothing() {
    let (_temp, main, store, _state, _project_root) = fixture();
    project::fork_asset(&main, &store, AssetKind::Skill, "web-search", "main").unwrap();

    let main_head = head(&main);
    let project_head = head(&store);
    let noop = project::merge_asset(&store, &main, AssetKind::Skill, "web-search", "demo").unwrap();
    assert_eq!(noop.action, "noop", "{}", noop.message);
    assert_eq!(noop.source_version.as_deref(), Some("0.0.1"));
    assert_eq!(noop.target_version.as_deref(), Some("0.0.1"));

    assert_eq!(head(&main), main_head, "a noop merge must not commit");
    assert_eq!(head(&store), project_head, "a noop merge must not commit");
    let project_meta = meta::read(&store, AssetKind::Skill, "web-search")
        .unwrap()
        .unwrap();
    assert_eq!(project_meta.version, "0.0.1");
    assert_eq!(project_meta.base_global_version.as_deref(), Some("0.0.1"));
}

#[test]
fn a_merge_is_refused_when_the_main_store_moved_on() {
    let (_temp, main, store, state, _project_root) = fixture();
    project::fork_asset(&main, &store, AssetKind::Skill, "web-search", "main").unwrap();

    // The main store publishes a new version while the project copy stays on
    // the version it was forked from.
    stage_and_publish(
        &main,
        &state,
        AssetKind::Skill,
        "web-search",
        &[(
            "SKILL.md",
            b"---\nname: web-search\ndescription: Search\n---\n\nMain moved.\n",
        )],
        "main moved",
    );
    fs::write(
        store.join("skills/web-search/SKILL.md"),
        b"---\nname: web-search\ndescription: Search\n---\n\nProject moved.\n",
    )
    .unwrap();
    let project_state = project::project_state_path(&state, "demo");
    publish_asset(
        &store,
        &project_state,
        AssetKind::Skill,
        "web-search",
        "project moved",
    );

    let main_head = head(&main);
    let project_head = head(&store);
    let skipped =
        project::merge_asset(&store, &main, AssetKind::Skill, "web-search", "demo").unwrap();
    assert_eq!(skipped.action, "skipped");
    assert!(
        skipped.message.contains("main store moved"),
        "{}",
        skipped.message
    );
    assert_eq!(head(&main), main_head, "a refused merge must not commit");
    assert_eq!(
        head(&store),
        project_head,
        "a refused merge must not commit"
    );
    let project_meta = meta::read(&store, AssetKind::Skill, "web-search")
        .unwrap()
        .unwrap();
    assert_eq!(
        project_meta.version, "0.0.2",
        "a refused merge must not bump the project version"
    );
}

#[test]
fn the_preflight_previews_the_merge_action_and_versions_without_writing() {
    let (_temp, main, store, state, _project_root) = fixture();
    project::fork_asset(&main, &store, AssetKind::Skill, "web-search", "main").unwrap();
    let project_state = project::project_state_path(&state, "demo");
    fs::write(
        store.join("skills/web-search/SKILL.md"),
        b"---\nname: web-search\ndescription: Search\n---\n\nProject v2.\n",
    )
    .unwrap();
    assert_eq!(
        publish_asset(
            &store,
            &project_state,
            AssetKind::Skill,
            "web-search",
            "project v2"
        ),
        "0.0.2"
    );

    let main_head = head(&main);
    let project_head = head(&store);
    let preview =
        project::preview_merges(&store, &main, &selection_skills(&["web-search"])).unwrap();
    assert_eq!(preview.len(), 1);
    assert_eq!(preview[0].action, "updated", "{}", preview[0].message);
    assert_eq!(preview[0].source_version.as_deref(), Some("0.0.2"));
    assert_eq!(preview[0].target_version.as_deref(), Some("0.0.3"));
    assert_eq!(head(&main), main_head, "a preview must not write");
    assert_eq!(head(&store), project_head, "a preview must not write");
}

#[test]
fn a_missing_main_asset_is_created_at_the_source_version_without_a_bump() {
    let (_temp, main, store, state, _project_root) = fixture();
    let project_state = project::project_state_path(&state, "demo");
    let version = stage_and_publish(
        &store,
        &project_state,
        AssetKind::Skill,
        "project-only",
        &[(
            "SKILL.md",
            b"---\nname: project-only\ndescription: P\n---\n\nProject body.\n",
        )],
        "project only",
    );
    assert_eq!(version, "0.0.1");

    let created =
        project::merge_asset(&store, &main, AssetKind::Skill, "project-only", "demo").unwrap();
    assert_eq!(created.action, "created", "{}", created.message);
    assert_eq!(created.source_version.as_deref(), Some("0.0.1"));
    assert_eq!(created.target_version.as_deref(), Some("0.0.1"));

    let main_meta = meta::read(&main, AssetKind::Skill, "project-only")
        .unwrap()
        .unwrap();
    assert_eq!(main_meta.version, "0.0.1");
    let project_meta = meta::read(&store, AssetKind::Skill, "project-only")
        .unwrap()
        .unwrap();
    assert_eq!(
        project_meta.version, "0.0.1",
        "creating a missing main asset must not bump the project version"
    );
    assert_eq!(project_meta.base_global_version.as_deref(), Some("0.0.1"));
    assert_eq!(subject(&main), "merge[demo](skill/project-only): v0.0.1");
    assert_eq!(
        subject(&store),
        "meta(skill/project-only): base v0.0.1",
        "only the base commit follows a create"
    );
}

#[test]
fn merge_refuses_an_advanced_or_locally_modified_main() {
    let (_temp, main, store, _state, _project_root) = fixture();
    project::fork_asset(&main, &store, AssetKind::Skill, "web-search", "main").unwrap();

    // A main-store local edit is not overwritten.
    let main_file = main.join("skills/web-search/SKILL.md");
    fs::write(&main_file, b"main-local edit\n").unwrap();
    let skipped =
        project::merge_asset(&store, &main, AssetKind::Skill, "web-search", "demo").unwrap();
    assert_eq!(skipped.action, "skipped");
    assert!(
        skipped.message.contains("local changes"),
        "{}",
        skipped.message
    );
    assert_eq!(fs::read(&main_file).unwrap(), b"main-local edit\n");

    // Restore the working tree; advance main past the project's base, then
    // change and publish the project copy: the main store moved on.
    git_ok(&main, &["checkout", "--", "skills/web-search/SKILL.md"]);
    stage_and_publish(
        &main,
        &_state,
        AssetKind::Skill,
        "web-search",
        &[(
            "SKILL.md",
            b"---\nname: web-search\ndescription: Search\n---\n\nMain moved.\n",
        )],
        "main moved",
    );
    fs::write(
        store.join("skills/web-search/SKILL.md"),
        b"---\nname: web-search\ndescription: Search\n---\n\nProject moved.\n",
    )
    .unwrap();
    let project_state = project::project_state_path(&_state, "demo");
    publish_asset(
        &store,
        &project_state,
        AssetKind::Skill,
        "web-search",
        "project moved",
    );
    let skipped =
        project::merge_asset(&store, &main, AssetKind::Skill, "web-search", "demo").unwrap();
    assert_eq!(skipped.action, "skipped");
    assert!(
        skipped.message.contains("main store moved"),
        "{}",
        skipped.message
    );
}

#[test]
fn a_first_global_to_project_install_plans_from_the_source_and_records_the_source() {
    let _env = lock_env();
    let home = tempfile::tempdir().unwrap();
    unsafe {
        std::env::set_var("HOME", home.path());
        std::env::set_var("USERPROFILE", home.path());
    }

    let (temp, main, store, state, project_root) = fixture();

    // This is what the command layer's preflight does: plan from the source
    // store while targeting the project. Before the fork the project store
    // does not carry the asset, and this must still see it.
    let plan = install::plan_install_with_ledger(
        &main,
        &state,
        &selection_skills(&["web-search"]),
        &["claude-code".to_string()],
        Some(&project_root),
        &[],
        Some("demo"),
    )
    .unwrap();
    assert!(!plan.writes.is_empty(), "{:?}", plan.skipped);

    let fork = project::fork_asset(&main, &store, AssetKind::Skill, "web-search", "main").unwrap();
    assert_eq!(fork.action, "created", "{}", fork.message);

    // Materialize from the target store and record the global source.
    let plan = install::plan_install_with_ledger(
        &store,
        &state,
        &selection_skills(&["web-search"]),
        &["claude-code".to_string()],
        Some(&project_root),
        &[],
        Some("demo"),
    )
    .unwrap();
    let mut ledger = local::default_global();
    let manifest_root = project::project_state_path(&state, "demo");
    let outcome = install::apply_install_in(
        &store,
        &state,
        &manifest_root,
        &plan,
        &mut ledger,
        "global",
        "",
        None,
    )
    .unwrap();
    assert!(outcome.blocked.is_empty(), "{:?}", outcome.blocked);
    assert_eq!(
        fs::read_to_string(project_root.join(".claude/skills/web-search/SKILL.md")).unwrap(),
        "---\nname: web-search\ndescription: Search\n---\n\nSearch well.\n"
    );

    let entry = ledger
        .install_map
        .iter()
        .find(|entry| entry.asset_type == AssetKind::Skill && entry.asset_id == "web-search")
        .expect("ledger entry");
    assert_eq!(entry.source_scope, "global");
    assert_eq!(entry.source_project_id, "");

    let forked = meta::read(&store, AssetKind::Skill, "web-search")
        .unwrap()
        .unwrap();
    assert_eq!(forked.base_global_version.as_deref(), Some("0.0.1"));

    let _ = temp;
}

#[test]
fn a_project_to_global_install_merges_into_main_and_writes_the_global_root() {
    let _env = lock_env();
    let home = tempfile::tempdir().unwrap();
    unsafe {
        std::env::set_var("HOME", home.path());
        std::env::set_var("USERPROFILE", home.path());
    }

    let (temp, main, store, state, _project_root) = fixture();

    // A project-only asset, published on the project branch.
    let manifest_root = project::project_state_path(&state, "demo");
    stage_and_publish(
        &store,
        &manifest_root,
        AssetKind::Skill,
        "project-skill",
        &[(
            "SKILL.md",
            b"---\nname: project-skill\ndescription: P\n---\n\nProject body.\n",
        )],
        "project publish",
    );

    let main_head_before = head(&main);
    let merge =
        project::merge_asset(&store, &main, AssetKind::Skill, "project-skill", "demo").unwrap();
    assert_eq!(merge.action, "created", "{}", merge.message);
    assert_ne!(head(&main), main_head_before);
    assert_eq!(subject(&main), "merge[demo](skill/project-skill): v0.0.1");
    let main_meta = meta::read(&main, AssetKind::Skill, "project-skill")
        .unwrap()
        .unwrap();
    assert_eq!(main_meta.version, "0.0.1");
    assert_eq!(main_meta.base_global_version, None);

    let plan = install::plan_install_with_ledger(
        &main,
        &state,
        &selection_skills(&["project-skill"]),
        &["claude-code".to_string()],
        None,
        &[],
        None,
    )
    .unwrap();
    let mut ledger = local::default_global();
    let outcome = install::apply_install_in(
        &main,
        &state,
        &state,
        &plan,
        &mut ledger,
        "project",
        "demo",
        None,
    )
    .unwrap();
    assert!(outcome.blocked.is_empty(), "{:?}", outcome.blocked);
    assert!(
        home.path()
            .join(".claude/skills/project-skill/SKILL.md")
            .is_file()
    );

    let entry = ledger
        .install_map
        .iter()
        .find(|entry| entry.asset_id == "project-skill")
        .expect("ledger entry");
    assert_eq!(entry.source_scope, "project");
    assert_eq!(entry.source_project_id, "demo");

    let _ = temp;
}

#[test]
fn a_same_store_install_creates_no_commit() {
    let _env = lock_env();
    let home = tempfile::tempdir().unwrap();
    unsafe {
        std::env::set_var("HOME", home.path());
        std::env::set_var("USERPROFILE", home.path());
    }

    let (_temp, main, store, state, project_root) = fixture();

    let before = head(&main);
    let plan = install::plan_install_with_ledger(
        &main,
        &state,
        &selection_skills(&["web-search"]),
        &["claude-code".to_string()],
        None,
        &[],
        None,
    )
    .unwrap();
    let mut ledger = local::default_global();
    install::apply_install(&main, &state, &plan, &mut ledger, None).unwrap();
    assert_eq!(head(&main), before, "a same-store install must not commit");

    project::fork_asset(&main, &store, AssetKind::Skill, "web-search", "main").unwrap();
    let project_before = head(&store);
    let plan = install::plan_install_with_ledger(
        &store,
        &state,
        &selection_skills(&["web-search"]),
        &["claude-code".to_string()],
        Some(&project_root),
        &ledger.install_map,
        Some("demo"),
    )
    .unwrap();
    let manifest_root = project::project_state_path(&state, "demo");
    install::apply_install_in(
        &store,
        &state,
        &manifest_root,
        &plan,
        &mut ledger,
        "project",
        "demo",
        None,
    )
    .unwrap();
    assert_eq!(
        head(&store),
        project_before,
        "a same-store project install must not commit"
    );
}

#[test]
fn the_same_asset_from_two_sources_is_ledgered_separately_and_uninstalled_by_source() {
    let _env = lock_env();
    let home = tempfile::tempdir().unwrap();
    unsafe {
        std::env::set_var("HOME", home.path());
        std::env::set_var("USERPROFILE", home.path());
    }

    let (_temp, main, store, state, project_root) = fixture();
    let manifest_root = project::project_state_path(&state, "demo");

    // A project copy of the same id with different content.
    stage_and_publish(
        &store,
        &manifest_root,
        AssetKind::Skill,
        "web-search",
        &[(
            "SKILL.md",
            b"---\nname: web-search\ndescription: Search\n---\n\nProject copy.\n",
        )],
        "project copy",
    );

    let mut ledger = local::default_global();

    // Global source -> global target.
    let plan = install::plan_install_with_ledger(
        &main,
        &state,
        &selection_skills(&["web-search"]),
        &["claude-code".to_string()],
        None,
        &[],
        None,
    )
    .unwrap();
    install::apply_install(&main, &state, &plan, &mut ledger, None).unwrap();

    // Project source -> project target.
    let plan = install::plan_install_with_ledger(
        &store,
        &state,
        &selection_skills(&["web-search"]),
        &["claude-code".to_string()],
        Some(&project_root),
        &ledger.install_map,
        Some("demo"),
    )
    .unwrap();
    install::apply_install_in(
        &store,
        &state,
        &manifest_root,
        &plan,
        &mut ledger,
        "project",
        "demo",
        None,
    )
    .unwrap();

    let entries: Vec<_> = ledger
        .install_map
        .iter()
        .filter(|entry| entry.asset_type == AssetKind::Skill && entry.asset_id == "web-search")
        .collect();
    assert_eq!(entries.len(), 2, "{:?}", ledger.install_map);
    assert!(
        entries
            .iter()
            .any(|entry| entry.source_scope == "global" && entry.source_project_id.is_empty())
    );
    assert!(
        entries
            .iter()
            .any(|entry| entry.source_scope == "project" && entry.source_project_id == "demo")
    );

    let global_file = home.path().join(".claude/skills/web-search/SKILL.md");
    let project_file = project_root.join(".claude/skills/web-search/SKILL.md");
    assert!(global_file.is_file());
    assert!(project_file.is_file());

    // Uninstalling the global source removes only the global target.
    let outcome = agent_sync_core::assets::uninstall::uninstall(
        &main,
        &state,
        &UninstallRequest {
            selection: selection_skills(&["web-search"]),
            mode: UninstallMode::Normal,
            source: Some(agent_sync_core::assets::InstallSourceRequest {
                scope: "global".to_string(),
                project_id: None,
            }),
        },
        &mut ledger,
    )
    .unwrap();
    assert!(outcome.blocked.is_empty(), "{:?}", outcome.blocked);
    assert!(!global_file.exists(), "the global target must be removed");
    assert!(project_file.is_file(), "the project target must survive");
    let remaining: Vec<_> = ledger
        .install_map
        .iter()
        .filter(|entry| entry.asset_id == "web-search")
        .collect();
    assert_eq!(remaining.len(), 1, "{:?}", ledger.install_map);
    assert_eq!(remaining[0].source_scope, "project");

    // Without a source the remaining target goes too.
    let outcome = agent_sync_core::assets::uninstall::uninstall(
        &main,
        &state,
        &UninstallRequest {
            selection: selection_skills(&["web-search"]),
            mode: UninstallMode::Normal,
            source: None,
        },
        &mut ledger,
    )
    .unwrap();
    assert!(outcome.blocked.is_empty(), "{:?}", outcome.blocked);
    assert!(!project_file.exists());
    assert!(
        ledger
            .install_map
            .iter()
            .all(|entry| entry.asset_id != "web-search")
    );
}

#[test]
fn a_schema_2_global_local_file_is_refused() {
    let temp = tempfile::tempdir().unwrap();
    let path = global_local_path(temp.path());
    fs::create_dir_all(path.parent().unwrap()).unwrap();

    let mut value = serde_json::to_value(local::default_global()).unwrap();
    value["schema"] = serde_json::json!(2);
    fs::write(&path, serde_json::to_vec(&value).unwrap()).unwrap();

    let error = local::read_global(&path).unwrap_err();
    assert_eq!(error.code, AgentSyncErrorCode::RepoSchemaUnsupported);
    assert!(error.message.contains("schema 3"), "{}", error.message);
    assert!(path.is_file(), "the old file must be left in place");
}

/// A quick sanity check that the fixture's published asset is ready.
#[test]
fn fixture_publishes_a_ready_asset() {
    let (_temp, main, _store, _state, _project_root) = fixture();
    let meta = meta::read(&main, AssetKind::Skill, "web-search")
        .unwrap()
        .unwrap();
    assert_eq!(meta.version, "0.0.1");
    assert_eq!(
        meta::state(&main, &meta).unwrap(),
        AssetState::Ready,
        "{:?}",
        meta
    );
}

#[test]
fn a_pull_rewrite_keeps_the_recorded_source_instead_of_duplicating_the_entry() {
    let _env = lock_env();
    let home = tempfile::tempdir().unwrap();
    unsafe {
        std::env::set_var("HOME", home.path());
        std::env::set_var("USERPROFILE", home.path());
    }

    let (temp, main, store, state, _project_root) = fixture();
    let manifest_root = project::project_state_path(&state, "demo");
    stage_and_publish(
        &store,
        &manifest_root,
        AssetKind::Skill,
        "project-skill",
        &[(
            "SKILL.md",
            b"---\nname: project-skill\ndescription: P\n---\n\nProject body.\n",
        )],
        "project publish",
    );
    project::merge_asset(&store, &main, AssetKind::Skill, "project-skill", "demo").unwrap();

    let selection = selection_skills(&["project-skill"]);
    let plan = install::plan_install_with_ledger(
        &main,
        &state,
        &selection,
        &["claude-code".to_string()],
        None,
        &[],
        None,
    )
    .unwrap();
    let mut ledger = local::default_global();
    install::apply_install_in(
        &main,
        &state,
        &state,
        &plan,
        &mut ledger,
        "project",
        "demo",
        None,
    )
    .unwrap();
    assert_eq!(
        ledger
            .install_map
            .iter()
            .filter(|entry| entry.asset_id == "project-skill")
            .count(),
        1
    );

    // The pull path re-plans from the main store and applies without an
    // explicit source; it must update the existing project-sourced entry.
    let pull_plan = install::plan_install_with_ledger(
        &main,
        &state,
        &selection,
        &["claude-code".to_string()],
        None,
        &ledger.install_map,
        None,
    )
    .unwrap();
    install::apply_install(&main, &state, &pull_plan, &mut ledger, None).unwrap();

    let matching: Vec<_> = ledger
        .install_map
        .iter()
        .filter(|entry| entry.asset_id == "project-skill")
        .collect();
    assert_eq!(matching.len(), 1, "{matching:?}");
    assert_eq!(matching[0].source_scope, "project");
    assert_eq!(matching[0].source_project_id, "demo");

    let _ = temp;
}

#[test]
fn a_project_can_merge_again_after_its_next_publish() {
    let (temp, main, store, state, _project_root) = fixture();
    project::fork_asset(&main, &store, AssetKind::Skill, "web-search", "main").unwrap();

    let project_state = project::project_state_path(&state, "demo");
    let skill = store.join("skills/web-search/SKILL.md");
    fs::write(
        &skill,
        b"---\nname: web-search\ndescription: Search\n---\n\nProject v2.\n",
    )
    .unwrap();
    let v2 = publish_asset(
        &store,
        &project_state,
        AssetKind::Skill,
        "web-search",
        "project v2",
    );
    assert_eq!(v2, "0.0.2");
    let first =
        project::merge_asset(&store, &main, AssetKind::Skill, "web-search", "demo").unwrap();
    assert_eq!(first.action, "updated", "{}", first.message);
    assert_eq!(first.target_version.as_deref(), Some("0.0.3"));
    assert_eq!(subject(&main), "merge[demo](skill/web-search): v0.0.3");

    // The merge records the merged version as the project's new base, so the
    // next publish can merge again instead of hitting the "main moved on" rule.
    let project_meta = meta::read(&store, AssetKind::Skill, "web-search")
        .unwrap()
        .unwrap();
    assert_eq!(project_meta.version, "0.0.3");
    assert_eq!(project_meta.base_global_version.as_deref(), Some("0.0.3"));
    assert_eq!(subject(&store), "meta(skill/web-search): base v0.0.3");

    fs::write(
        &skill,
        b"---\nname: web-search\ndescription: Search\n---\n\nProject v3.\n",
    )
    .unwrap();
    let v4 = publish_asset(
        &store,
        &project_state,
        AssetKind::Skill,
        "web-search",
        "project v3",
    );
    assert_eq!(v4, "0.0.4");
    let second =
        project::merge_asset(&store, &main, AssetKind::Skill, "web-search", "demo").unwrap();
    assert_eq!(second.action, "updated", "{}", second.message);
    assert_eq!(second.target_version.as_deref(), Some("0.0.5"));
    assert_eq!(subject(&main), "merge[demo](skill/web-search): v0.0.5");

    let _ = temp;
}
