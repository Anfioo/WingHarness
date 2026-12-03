//! B3: the selection entry point and the directory-asset write primitives.
//!
//! Every test works in a temp project root, so the real agent directories are
//! never touched and no `HOME` manipulation is needed. The installation and
//! install-map cases live in the same file once `apply_install` lands.

use std::fs;
use std::path::Path;

use agent_sync_core::adapters;
use agent_sync_core::assets::{meta, AssetKind, AssetMeta, InstalledSelection};
use agent_sync_core::materialize::plan::{plan_materialize, plan_materialize_selected};
use agent_sync_core::materialize::writer::{self, Manifest};
use agent_sync_core::model::{AgentId, Frontmatter, Item, ItemKind, Scope};
use agent_sync_core::store::Store;

fn asset_meta(kind: AssetKind, id: &str, entry: &str, supported: &[&str]) -> AssetMeta {
    AssetMeta {
        schema: 1,
        kind,
        id: id.to_string(),
        name: id.to_string(),
        description: "A test asset".to_string(),
        remark: String::new(),
        version: "0.0.1".to_string(),
        deleted: false,
        content_digest: None,
        entry: Some(entry.to_string()),
        created_at: 0,
        updated_at: 0,
        base_global_version: None,
        supported_agents: supported.iter().map(|agent| (*agent).to_string()).collect(),
        large_files: Vec::new(),
    }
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

#[test]
fn empty_selection_is_a_hard_noop_for_the_plan() {
    let temp = tempfile::tempdir().unwrap();
    let store = Store::init(temp.path().join("store"), None).unwrap();
    let project = temp.path().join("project");
    fs::create_dir_all(project.join(".claude/skills/existing")).unwrap();
    let sentinel = project.join(".claude/skills/existing/SKILL.md");
    fs::write(&sentinel, "hand-written\n").unwrap();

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
