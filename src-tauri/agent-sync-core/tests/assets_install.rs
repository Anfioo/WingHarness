//! B3: selection-driven installation, directory materialization and the
//! install map.
//!
//! Every test works in a temp project root, so the real agent directories are
//! never touched and no `HOME` manipulation is needed.

use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;

use agent_sync_core::adapters;
use agent_sync_core::assets::{
    install, local, meta, repo, tree, AssetKind, AssetMeta, InstalledSelection,
};
use agent_sync_core::materialize::plan::{plan_materialize, plan_materialize_selected};
use agent_sync_core::materialize::writer::{self, Manifest, TrackedContent};
use agent_sync_core::model::{AgentId, Frontmatter, Item, ItemKind, Scope};
use agent_sync_core::store::Store;

fn git(dir: &Path, args: &[&str]) {
    let status = Command::new("git")
        .args(args)
        .current_dir(dir)
        .status()
        .unwrap();
    assert!(status.success(), "git {args:?} failed in {}", dir.display());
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
        updated_at: 0,
        base_global_version: None,
        supported_agents: supported.iter().map(|agent| (*agent).to_string()).collect(),
        large_files: Vec::new(),
    }
}

/// Write an asset into the repository and commit it, returning its metadata
/// with the digest the tree actually has.
fn write_asset(
    root: &Path,
    kind: AssetKind,
    id: &str,
    files: &[(&str, &[u8])],
    supported: &[&str],
) -> AssetMeta {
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

    let mut meta = asset_meta(kind, id, match kind {
        AssetKind::Agent => "AGENT.md",
        _ => "SKILL.md",
    }, supported);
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

fn selection_agents(ids: &[&str]) -> InstalledSelection {
    InstalledSelection {
        agents: ids.iter().map(|id| (*id).to_string()).collect(),
        ..InstalledSelection::default()
    }
}

fn targets(ids: &[&str]) -> Vec<String> {
    ids.iter().map(|id| (*id).to_string()).collect()
}

fn state_root(temp: &Path) -> PathBuf {
    temp.join("agent-sync").join("state")
}

#[test]
fn empty_selection_is_a_hard_noop_even_without_a_repository() {
    let temp = tempfile::tempdir().unwrap();
    let project = temp.path().join("project");
    fs::create_dir_all(project.join(".claude/skills/existing")).unwrap();
    let sentinel = project.join(".claude/skills/existing/SKILL.md");
    fs::write(&sentinel, "hand-written\n").unwrap();

    // No repository at all: an empty selection must not even try to open one.
    let plan = install::plan_install(
        &temp.path().join("missing-repo"),
        &state_root(temp.path()),
        &InstalledSelection::default(),
        &targets(&["claude-code"]),
        Some(&project),
    )
    .unwrap();
    assert!(plan.writes.is_empty());
    assert!(plan.deletes.is_empty());
    assert!(plan.skipped.is_empty());

    // The selection plan has the same hard stop and never emits deletes.
    let store = Store::init(temp.path().join("store"), None).unwrap();
    let plan = plan_materialize_selected(
        adapters::by_id(AgentId::ClaudeCode),
        &store,
        Scope::Project,
        &project,
        &InstalledSelection::default(),
    )
    .unwrap();
    assert!(plan.is_empty());
    assert!(plan.deletes.is_empty());

    assert_eq!(fs::read_to_string(&sentinel).unwrap(), "hand-written\n");
}

#[test]
fn directory_skill_is_copied_file_by_file_and_recorded() {
    let temp = tempfile::tempdir().unwrap();
    let root = new_repo(temp.path());
    write_asset(
        &root,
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
    let plan = install::plan_install(
        &root,
        &state,
        &selection_skills(&["web-search"]),
        &targets(&["claude-code"]),
        Some(&project),
    )
    .unwrap();

    assert_eq!(plan.writes.len(), 2, "{:?}", plan.writes);
    assert!(plan.deletes.is_empty());
    assert!(plan
        .writes
        .iter()
        .all(|write| write.form == "directory" && write.tracked == "whole"));

    let mut ledger = local::default_global();
    let outcome = install::apply_install(&root, &state, &plan, &mut ledger, None).unwrap();
    assert!(!outcome.needs_confirm);
    assert!(outcome.blocked.is_empty(), "{:?}", outcome.blocked);
    assert_eq!(outcome.installed.len(), 1);

    let skill_dir = project.join(".claude/skills/web-search");
    assert_eq!(
        fs::read(skill_dir.join("references/notes.md")).unwrap(),
        b"reference notes\n"
    );
    assert!(fs::read_to_string(skill_dir.join("SKILL.md"))
        .unwrap()
        .contains("Search well."));

    let manifest = Manifest::load(&Manifest::path_for_root(
        &state,
        AgentId::ClaudeCode,
        Scope::Project,
    ));
    assert!(manifest.owns(
        "skills/web-search/references/notes.md",
        TrackedContent::Whole,
        "reference notes\n"
    ));

    let entry = &outcome.installed[0];
    assert_eq!(entry.asset_type, AssetKind::Skill);
    assert_eq!(entry.asset_id, "web-search");
    assert_eq!(entry.version, "0.0.1");
    assert!(entry.content_digest.starts_with("sha256:"));
    assert_eq!(entry.targets.len(), 1);
    let target = &entry.targets[0];
    assert_eq!(target.agent, "claude-code");
    assert_eq!(target.scope, "project");
    assert_eq!(target.form, "directory");
    assert_eq!(target.entry.as_deref(), Some("SKILL.md"));
    assert_eq!(target.files.len(), 2);
    let notes = target
        .files
        .iter()
        .find(|file| file.path == "references/notes.md")
        .unwrap();
    assert_eq!(notes.tracked, "whole");
    assert_eq!(notes.manifest_key, "skills/web-search/references/notes.md");
    assert!(notes.digest.starts_with("sha256:"));

    // The ledger was written next to `state/`, not inside it.
    let persisted = local::read_global(&state.parent().unwrap().join("global.local.json")).unwrap();
    assert_eq!(persisted.install_map.len(), 1);
    assert_eq!(persisted.install_map[0].asset_id, "web-search");
}

#[test]
fn single_file_agent_gets_only_the_entry_and_a_warning() {
    let temp = tempfile::tempdir().unwrap();
    let root = new_repo(temp.path());
    write_asset(
        &root,
        AssetKind::Skill,
        "cursor-helper",
        &[
            ("SKILL.md", b"Cursor helper body.\n"),
            ("references/deep.md", b"not shipped\n"),
        ],
        &["cursor"],
    );

    let project = temp.path().join("project");
    fs::create_dir_all(&project).unwrap();
    fs::write(project.join(".cursorrules"), "My own notes.\n").unwrap();
    let state = state_root(temp.path());

    let plan = install::plan_install(
        &root,
        &state,
        &selection_skills(&["cursor-helper"]),
        &targets(&["cursor"]),
        Some(&project),
    )
    .unwrap();
    assert_eq!(plan.writes.len(), 1, "{:?}", plan.writes);
    assert_eq!(plan.writes[0].form, "single-file");
    assert_eq!(plan.writes[0].tracked, "region");
    assert!(
        plan.warnings
            .iter()
            .any(|warning| warning.contains("attachment")),
        "{:?}",
        plan.warnings
    );

    let mut ledger = local::default_global();
    let outcome = install::apply_install(&root, &state, &plan, &mut ledger, None).unwrap();
    assert!(outcome.blocked.is_empty(), "{:?}", outcome.blocked);

    let rules = fs::read_to_string(project.join(".cursorrules")).unwrap();
    assert!(rules.contains("My own notes."), "{rules}");
    assert!(rules.contains("Cursor helper body."), "{rules}");
    assert!(!rules.contains("not shipped"), "{rules}");

    let target = &outcome.installed[0].targets[0];
    assert_eq!(target.form, "single-file");
    assert_eq!(target.files.len(), 1);
    assert_eq!(target.files[0].tracked, "region");
    assert_eq!(target.files[0].manifest_key, ".cursorrules");

    // A later edit outside the managed region must survive a re-install.
    fs::write(
        project.join(".cursorrules"),
        "Edited by hand.\n\nMy own notes.\n",
    )
    .unwrap();
    let plan = install::plan_install(
        &root,
        &state,
        &selection_skills(&["cursor-helper"]),
        &targets(&["cursor"]),
        Some(&project),
    )
    .unwrap();
    install::apply_install(&root, &state, &plan, &mut ledger, None).unwrap();
    let rules = fs::read_to_string(project.join(".cursorrules")).unwrap();
    assert!(rules.starts_with("Edited by hand."), "{rules}");
    assert!(rules.contains("Cursor helper body."), "{rules}");
}

#[test]
fn agent_asset_materializes_as_id_md_without_a_directory() {
    let temp = tempfile::tempdir().unwrap();
    let root = new_repo(temp.path());
    let entry = "---\nname: reviewer\ndescription: Reviews code\n---\n\nReview carefully.\n";
    write_asset(
        &root,
        AssetKind::Agent,
        "reviewer",
        &[("AGENT.md", entry.as_bytes()), ("notes.md", b"extra\n")],
        &["claude-code"],
    );

    let project = temp.path().join("project");
    fs::create_dir_all(&project).unwrap();
    let state = state_root(temp.path());
    let plan = install::plan_install(
        &root,
        &state,
        &selection_agents(&["reviewer"]),
        &targets(&["claude-code"]),
        Some(&project),
    )
    .unwrap();
    assert_eq!(plan.writes.len(), 1, "{:?}", plan.writes);
    assert_eq!(plan.writes[0].form, "whole-file");
    assert!(
        plan.warnings
            .iter()
            .any(|warning| warning.contains("attachment")),
        "{:?}",
        plan.warnings
    );

    let mut ledger = local::default_global();
    let outcome = install::apply_install(&root, &state, &plan, &mut ledger, None).unwrap();
    assert!(outcome.blocked.is_empty(), "{:?}", outcome.blocked);

    let materialized = project.join(".claude/agents/reviewer.md");
    assert_eq!(fs::read_to_string(&materialized).unwrap(), entry);
    assert!(
        !project.join(".claude/agents/reviewer").exists(),
        "agent assets must not be materialized as a directory"
    );
    assert!(!project.join(".claude/agents/notes.md").exists());

    let target = &outcome.installed[0].targets[0];
    assert_eq!(target.form, "whole-file");
    assert_eq!(target.entry.as_deref(), Some("AGENT.md"));
    assert_eq!(target.files[0].tracked, "whole");
    assert_eq!(target.files[0].manifest_key, "agents/reviewer.md");
}

#[test]
fn two_single_file_skills_share_one_managed_region() {
    let temp = tempfile::tempdir().unwrap();
    let root = new_repo(temp.path());
    for name in ["alpha", "beta"] {
        write_asset(
            &root,
            AssetKind::Skill,
            name,
            &[("SKILL.md", format!("{name} body.\n").as_bytes())],
            &["cursor"],
        );
    }

    let project = temp.path().join("project");
    fs::create_dir_all(&project).unwrap();
    fs::write(project.join(".cursorrules"), "Preamble.\n").unwrap();
    let state = state_root(temp.path());

    let plan = install::plan_install(
        &root,
        &state,
        &selection_skills(&["alpha", "beta"]),
        &targets(&["cursor"]),
        Some(&project),
    )
    .unwrap();
    assert_eq!(plan.writes.len(), 2, "{:?}", plan.writes);
    assert!(plan.writes.iter().all(|write| write.form == "single-file"));
    assert_eq!(
        plan.writes[0].contents, plan.writes[1].contents,
        "every contributor must carry the same combined region"
    );

    let mut ledger = local::default_global();
    let outcome = install::apply_install(&root, &state, &plan, &mut ledger, None).unwrap();
    assert!(outcome.blocked.is_empty(), "{:?}", outcome.blocked);
    assert_eq!(outcome.installed.len(), 2);

    let rules = fs::read_to_string(project.join(".cursorrules")).unwrap();
    assert!(rules.contains("Preamble."), "{rules}");
    assert!(rules.contains("alpha body."), "{rules}");
    assert!(rules.contains("beta body."), "{rules}");

    for entry in &outcome.installed {
        assert_eq!(entry.targets.len(), 1);
        assert_eq!(entry.targets[0].form, "single-file");
        assert_eq!(entry.targets[0].files.len(), 1);
        assert_eq!(entry.targets[0].files[0].tracked, "region");
        assert_eq!(entry.targets[0].files[0].manifest_key, ".cursorrules");
    }
}

#[test]
fn a_hand_edited_installed_file_is_blocked_and_left_alone() {
    let temp = tempfile::tempdir().unwrap();
    let root = new_repo(temp.path());
    write_asset(
        &root,
        AssetKind::Skill,
        "web-search",
        &[
            ("SKILL.md", b"original body\n"),
            ("notes.md", b"original notes\n"),
        ],
        &["claude-code"],
    );

    let project = temp.path().join("project");
    fs::create_dir_all(&project).unwrap();
    let state = state_root(temp.path());
    let mut ledger = local::default_global();

    let plan = install::plan_install(
        &root,
        &state,
        &selection_skills(&["web-search"]),
        &targets(&["claude-code"]),
        Some(&project),
    )
    .unwrap();
    install::apply_install(&root, &state, &plan, &mut ledger, None).unwrap();

    let edited = project.join(".claude/skills/web-search/SKILL.md");
    fs::write(&edited, "user changed this\n").unwrap();

    let plan = install::plan_install(
        &root,
        &state,
        &selection_skills(&["web-search"]),
        &targets(&["claude-code"]),
        Some(&project),
    )
    .unwrap();
    let outcome = install::apply_install(&root, &state, &plan, &mut ledger, None).unwrap();
    assert_eq!(outcome.blocked.len(), 1, "{:?}", outcome.blocked);
    assert!(outcome.blocked[0].path.ends_with("SKILL.md"));
    assert_eq!(
        fs::read_to_string(&edited).unwrap(),
        "user changed this\n",
        "a blocked file must never be overwritten"
    );
    // The untouched sibling is still updated and recorded.
    assert_eq!(
        fs::read_to_string(project.join(".claude/skills/web-search/notes.md")).unwrap(),
        "original notes\n"
    );
}

#[test]
fn trust_is_required_for_a_remote_store_and_then_recorded() {
    let temp = tempfile::tempdir().unwrap();
    let bare = temp.path().join("bare");
    fs::create_dir_all(&bare).unwrap();
    git(&bare, &["init", "--bare", "-q"]);
    let root = temp.path().join("repo");
    let remote = bare.to_string_lossy().into_owned();
    repo::init(&root, Some(&remote)).unwrap();

    write_asset(
        &root,
        AssetKind::Skill,
        "web-search",
        &[("SKILL.md", b"body\n")],
        &["claude-code"],
    );

    let project = temp.path().join("project");
    fs::create_dir_all(&project).unwrap();
    let state = state_root(temp.path());
    let plan = install::plan_install(
        &root,
        &state,
        &selection_skills(&["web-search"]),
        &targets(&["claude-code"]),
        Some(&project),
    )
    .unwrap();

    let mut ledger = local::default_global();
    let unconfirmed = install::apply_install(&root, &state, &plan, &mut ledger, None).unwrap();
    assert!(unconfirmed.needs_confirm);
    let candidate = unconfirmed.trust.clone().expect("a candidate trust entry");
    assert_eq!(candidate.remote, remote);
    assert!(!candidate.commit.is_empty());
    assert!(candidate.digest.starts_with("sha256:"));
    assert!(
        !project.join(".claude/skills/web-search/SKILL.md").exists(),
        "nothing may be written before confirmation"
    );

    let wrong = agent_sync_core::assets::TrustEntry {
        digest: "sha256:not-the-plan".to_string(),
        ..candidate.clone()
    };
    let rejected = install::apply_install(&root, &state, &plan, &mut ledger, Some(&wrong)).unwrap();
    assert!(rejected.needs_confirm);

    let confirmed =
        install::apply_install(&root, &state, &plan, &mut ledger, Some(&candidate)).unwrap();
    assert!(!confirmed.needs_confirm);
    assert!(confirmed.blocked.is_empty(), "{:?}", confirmed.blocked);
    assert!(project.join(".claude/skills/web-search/SKILL.md").is_file());
    assert!(confirmed
        .installed
        .iter()
        .any(|entry| entry.asset_id == "web-search"));
    assert!(ledger
        .trust
        .iter()
        .any(|entry| entry.remote == remote && entry.digest == candidate.digest));
}

#[test]
fn plan_materialize_selected_filters_the_selection_and_never_deletes() {
    let temp = tempfile::tempdir().unwrap();
    let store = Store::init(temp.path().join("store"), None).unwrap();
    let project = temp.path().join("project");
    fs::create_dir_all(&project).unwrap();
    fs::write(project.join(".cursorrules"), "preamble\n").unwrap();

    for name in ["alpha", "beta"] {
        let item = Item::new(
            ItemKind::Skill,
            Frontmatter {
                name: name.to_string(),
                description: format!("{name} skill"),
                applies_to: Vec::new(),
                tags: Vec::new(),
                scope: vec![Scope::Global, Scope::Project],
                agents: AgentId::ALL.to_vec(),
                tools: Vec::new(),
                native: Default::default(),
            },
            format!("{name} body."),
        )
        .unwrap();
        store.save_item(&item).unwrap();
    }

    let cursor = adapters::by_id(AgentId::Cursor);
    let plan = plan_materialize_selected(
        cursor,
        &store,
        Scope::Project,
        &project,
        &selection_skills(&["alpha"]),
    )
    .unwrap();
    assert_eq!(plan.writes.len(), 1, "{:?}", plan.writes);
    assert_eq!(plan.writes[0].relative_path, Path::new(".cursorrules"));
    let contents = &plan.writes[0].contents;
    assert!(contents.contains("alpha body."), "{contents}");
    assert!(!contents.contains("beta body."), "{contents}");
    assert!(plan.deletes.is_empty());

    // An agent asset stored as `agents/<id>/AGENT.md` is readable even though
    // the v1 Store layout does not know that path.
    fs::create_dir_all(store.root().join("agents/reviewer")).unwrap();
    fs::write(
        store.root().join("agents/reviewer/AGENT.md"),
        "---\nname: reviewer\ndescription: Reviews code\n---\n\nReview carefully.\n",
    )
    .unwrap();
    let mut meta = asset_meta(AssetKind::Agent, "reviewer", "AGENT.md", &["claude-code"]);
    meta.content_digest = None;
    meta::write(store.root(), &meta).unwrap();

    let claude = adapters::by_id(AgentId::ClaudeCode);
    let plan = plan_materialize_selected(
        claude,
        &store,
        Scope::Project,
        &project,
        &selection_agents(&["reviewer"]),
    )
    .unwrap();
    assert_eq!(plan.writes.len(), 1, "{:?}", plan.writes);
    assert_eq!(
        plan.writes[0].relative_path,
        Path::new("agents/reviewer.md")
    );
    assert!(plan.deletes.is_empty());
}

#[test]
fn write_and_delete_asset_tree_only_touch_what_the_manifest_owns() {
    let temp = tempfile::tempdir().unwrap();
    let root = temp.path().join("agent-root");
    let state = temp.path().join("state");
    let relative_dir = Path::new("skills/demo");
    let files = vec![
        ("SKILL.md".to_string(), b"entry\n".to_vec()),
        ("refs/notes.md".to_string(), b"notes\n".to_vec()),
    ];

    let written = writer::write_asset_tree(
        &root,
        &state,
        AgentId::ClaudeCode,
        Scope::Project,
        relative_dir,
        &files,
    )
    .unwrap();
    assert_eq!(written.len(), 2);
    assert!(written
        .iter()
        .all(|file| file.tracked == "whole" && file.digest.starts_with("sha256:")));
    assert_eq!(
        fs::read(root.join("skills/demo/refs/notes.md")).unwrap(),
        b"notes\n"
    );

    // A file the user added and a file the user edited must both survive.
    fs::write(root.join("skills/demo/user.md"), "mine\n").unwrap();
    fs::write(root.join("skills/demo/refs/notes.md"), "edited\n").unwrap();

    let manifest = Manifest::load(&Manifest::path_for_root(
        &state,
        AgentId::ClaudeCode,
        Scope::Project,
    ));
    let removed = writer::delete_asset_tree(&root, &state, relative_dir, &manifest).unwrap();
    assert_eq!(removed, vec!["skills/demo/SKILL.md".to_string()]);
    assert!(!root.join("skills/demo/SKILL.md").exists());
    assert!(
        root.join("skills/demo").exists(),
        "a directory that still holds user files must not be pruned"
    );
    assert!(root.join("skills/demo/user.md").exists());
}

#[test]
fn the_unfiltered_plan_still_folds_skills_into_a_single_file_agent() {
    let temp = tempfile::tempdir().unwrap();
    let store = Store::init(temp.path().join("store"), None).unwrap();
    let project = temp.path().join("project");
    fs::create_dir_all(&project).unwrap();
    fs::write(project.join(".cursorrules"), "Preamble.\n").unwrap();

    let item = Item::new(
        ItemKind::Skill,
        Frontmatter {
            name: "alpha".to_string(),
            description: "alpha skill".to_string(),
            applies_to: Vec::new(),
            tags: Vec::new(),
            scope: vec![Scope::Global, Scope::Project],
            agents: AgentId::ALL.to_vec(),
            tools: Vec::new(),
            native: Default::default(),
        },
        "Alpha body.".to_string(),
    )
    .unwrap();
    store.save_item(&item).unwrap();

    let plan = plan_materialize(
        adapters::by_id(AgentId::Cursor),
        &store,
        Scope::Project,
        &project,
    )
    .unwrap();
    assert_eq!(plan.writes.len(), 1, "{:?}", plan.writes);
    assert_eq!(plan.writes[0].relative_path, Path::new(".cursorrules"));
    assert!(plan.writes[0].contents.contains("Alpha body."));
}

#[test]
fn install_rejects_a_v1_store_before_planning() {
    let temp = tempfile::tempdir().unwrap();
    let root = temp.path().join("legacy");
    fs::create_dir_all(&root).unwrap();
    git(&root, &["init", "-q"]);
    fs::write(root.join(".shaic-store.toml"), "schema = 1\n").unwrap();

    let error = install::plan_install(
        &root,
        &state_root(temp.path()),
        &selection_skills(&["anything"]),
        &targets(&["claude-code"]),
        Some(temp.path()),
    )
    .unwrap_err();
    assert_eq!(
        error.code,
        agent_sync_core::assets::AgentSyncErrorCode::RepoSchemaUnsupported
    );
}
