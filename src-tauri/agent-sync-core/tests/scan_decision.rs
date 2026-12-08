//! Scan decisions: the scan writes only the machine-local index, and import /
//! ignore are the only actions that touch the repository or the index.
//!
//! Every case rewrites `HOME` (and `XDG_CONFIG_HOME` so OpenCode stays inside
//! the fake home), so the cases serialize on one lock inside this binary.

use std::fs;
use std::path::Path;
use std::sync::{Mutex, MutexGuard};

use agent_sync_core::assets::{
    AgentSyncErrorCode, AssetKind, AssetMeta, ScanDecision, ScanIndexStatus, meta, repo, scan,
    scan_import, scan_index, tree,
};

static SCAN_ENV_LOCK: Mutex<()> = Mutex::new(());

fn lock_scan_env() -> MutexGuard<'static, ()> {
    SCAN_ENV_LOCK
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

fn fake_home() -> tempfile::TempDir {
    let home = tempfile::tempdir().unwrap();
    unsafe {
        std::env::set_var("HOME", home.path());
        std::env::set_var("XDG_CONFIG_HOME", home.path().join(".config"));
    }
    home
}

fn write_source(root: &Path, relative: &str, contents: &[u8]) {
    let path = root.join(relative);
    fs::create_dir_all(path.parent().unwrap()).unwrap();
    fs::write(path, contents).unwrap();
}

fn write_repo_asset(
    store: &Path,
    kind: AssetKind,
    id: &str,
    version: &str,
    name: &str,
    remark: &str,
    exclude: Vec<String>,
    files: &[(&str, &str)],
) {
    for (relative, contents) in files {
        let path = store.join(tree::asset_dir_rel(kind, id)).join(relative);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, contents).unwrap();
    }
    let collected = tree::collect_tree(store, kind, id).unwrap();
    let value = AssetMeta {
        schema: meta::META_SCHEMA,
        kind,
        id: id.to_string(),
        name: name.to_string(),
        description: String::new(),
        remark: remark.to_string(),
        version: version.to_string(),
        deleted: false,
        content_digest: Some(collected.digest),
        entry: match kind {
            AssetKind::Mcp => None,
            _ => Some(tree::entry_name(kind, id)),
        },
        files: collected.files,
        exclude,
        include: Vec::new(),
        created_at: 1,
        base_global_version: None,
        supported_agents: Vec::new(),
        large_files: Vec::new(),
    };
    meta::write(store, &value).unwrap();
}

fn init_store() -> (tempfile::TempDir, std::path::PathBuf) {
    let home = tempfile::tempdir().unwrap();
    let root = home.path().join("repo");
    repo::init(&root, None).unwrap();
    (home, root)
}

fn find<'a>(
    index: &'a agent_sync_core::assets::ScanIndex,
    kind: AssetKind,
    id: &str,
) -> &'a agent_sync_core::assets::ScanIndexAsset {
    index
        .assets
        .iter()
        .find(|asset| asset.kind == kind && asset.id == id)
        .unwrap_or_else(|| panic!("{kind:?}/{id} should be indexed"))
}

#[test]
fn scan_writes_only_the_index_and_leaves_the_repository_untouched() {
    let _env = lock_scan_env();
    let home = fake_home();
    write_source(home.path(), ".claude/skills/demo/SKILL.md", b"body\n");

    let (store_home, store) = init_store();
    let index_path = store_home.path().join("scan/index.json");
    let before = repo::status(&store).unwrap();

    let index = scan::scan_global(&store, &index_path).unwrap();

    let after = repo::status(&store).unwrap();
    assert_eq!(after.head, before.head, "the scan must not commit anything");
    assert!(after.clean, "the scan must leave the working tree clean");
    assert!(
        meta::list(&store).unwrap().is_empty(),
        "the scan must not write metadata"
    );
    assert!(!store.join("skills/demo/SKILL.md").exists());
    assert!(index_path.is_file(), "the scan writes the local index");

    let asset = find(&index, AssetKind::Skill, "demo");
    assert_eq!(asset.status, ScanIndexStatus::New);
    assert_eq!(asset.decision, ScanDecision::Pending);
    assert_eq!(asset.winner, "claude-code");
    assert_eq!(asset.existing_version, None);
    assert_eq!(asset.files.len(), 1);
    assert_eq!(asset.files[0].relative_path, "SKILL.md");
    assert!(
        asset.changes.iter().any(|change| change.path == "SKILL.md"
            && change.status == agent_sync_core::assets::ScanFileStatus::Added),
        "a first discovery is a new file, not a local change"
    );
}

#[test]
fn index_covers_new_changed_unchanged_conflict_and_removed() {
    let _env = lock_scan_env();
    let home = fake_home();

    // new: a source-only asset with an excluded file.
    write_source(home.path(), ".claude/skills/brand-new/SKILL.md", b"new\n");
    write_source(home.path(), ".claude/skills/brand-new/.env", b"SECRET=1\n");

    // unchanged: the repository already holds the same bytes.
    write_source(home.path(), ".claude/skills/stable/SKILL.md", b"stable\n");

    // changed: the repository holds an older body.
    write_source(home.path(), ".claude/skills/drift/SKILL.md", b"new body\n");

    // conflict: two sources disagree; Claude Code wins by priority.
    write_source(home.path(), ".claude/skills/clash/SKILL.md", b"claude\n");
    write_source(home.path(), ".codex/skills/clash/SKILL.md", b"codex\n");

    let (store_home, store) = init_store();
    write_repo_asset(
        &store,
        AssetKind::Skill,
        "stable",
        "0.0.1",
        "Stable",
        "",
        Vec::new(),
        &[("SKILL.md", "stable\n")],
    );
    write_repo_asset(
        &store,
        AssetKind::Skill,
        "drift",
        "1.2.3",
        "Drift",
        "",
        Vec::new(),
        &[("SKILL.md", "old body\n")],
    );
    // removed: the repository has it, this machine does not.
    write_repo_asset(
        &store,
        AssetKind::Skill,
        "gone",
        "4.5.6",
        "Gone",
        "",
        Vec::new(),
        &[("SKILL.md", "gone\n")],
    );

    let index_path = store_home.path().join("scan/index.json");
    let index = scan::scan_global(&store, &index_path).unwrap();

    let brand_new = find(&index, AssetKind::Skill, "brand-new");
    assert_eq!(brand_new.status, ScanIndexStatus::New);
    assert_eq!(brand_new.files.len(), 1);
    assert!(
        brand_new
            .excluded
            .iter()
            .any(|file| file.path == ".env" && file.layer == "builtin")
    );

    let stable = find(&index, AssetKind::Skill, "stable");
    assert_eq!(stable.status, ScanIndexStatus::Unchanged);
    assert_eq!(stable.existing_version.as_deref(), Some("0.0.1"));

    let drift = find(&index, AssetKind::Skill, "drift");
    assert_eq!(drift.status, ScanIndexStatus::Changed);
    assert_eq!(drift.existing_version.as_deref(), Some("1.2.3"));
    assert!(drift.changes.iter().any(|change| {
        change.path == "SKILL.md"
            && change.status == agent_sync_core::assets::ScanFileStatus::Modified
    }));

    let clash = find(&index, AssetKind::Skill, "clash");
    assert_eq!(clash.status, ScanIndexStatus::Conflict);
    assert_eq!(clash.winner, "claude-code");
    assert_eq!(clash.sources.len(), 2);
    assert!(clash.sources.iter().any(|source| source.agent == "codex"));
    assert_eq!(clash.conflicts.len(), 1);

    let gone = find(&index, AssetKind::Skill, "gone");
    assert_eq!(gone.status, ScanIndexStatus::Removed);
    assert_eq!(gone.existing_version.as_deref(), Some("4.5.6"));
    assert!(gone.sources.is_empty());
    assert!(
        gone.changes
            .iter()
            .all(|change| change.status == agent_sync_core::assets::ScanFileStatus::Removed)
    );
    assert!(
        store.join("skills/gone/SKILL.md").is_file(),
        "the scan must not delete a removed asset's files"
    );

    assert!(
        index
            .conflicts
            .iter()
            .any(|conflict| conflict.contains("codex") && conflict.contains("claude-code"))
    );
}

#[test]
fn import_writes_the_working_tree_and_marks_the_index() {
    let _env = lock_scan_env();
    let home = fake_home();
    write_source(home.path(), ".claude/skills/demo/SKILL.md", b"body\n");

    let (store_home, store) = init_store();
    let index_path = store_home.path().join("scan/index.json");
    let head = repo::status(&store).unwrap().head;

    scan::scan_global(&store, &index_path).unwrap();
    let outcome =
        scan_import::import_candidate(&store, &index_path, AssetKind::Skill, "demo").unwrap();

    assert_eq!(outcome.version, "0.0.0");
    assert_eq!(outcome.files, 1);
    assert_eq!(
        fs::read_to_string(store.join("skills/demo/SKILL.md")).unwrap(),
        "body\n"
    );
    let stored = meta::read(&store, AssetKind::Skill, "demo")
        .unwrap()
        .expect("import writes the metadata");
    assert_eq!(stored.version, "0.0.0");
    assert_eq!(
        stored.content_digest.as_deref(),
        Some(tree::digest_from_files(AssetKind::Skill, &stored.files).as_str())
    );
    assert_eq!(
        repo::status(&store).unwrap().head,
        head,
        "import never commits"
    );
    assert!(!repo::status(&store).unwrap().clean);

    let index = scan_index::read_index(&index_path).unwrap().unwrap();
    assert_eq!(
        find(&index, AssetKind::Skill, "demo").decision,
        ScanDecision::Imported
    );
    assert_eq!(
        find(&index, AssetKind::Skill, "demo").status,
        ScanIndexStatus::Unchanged,
        "a completed import records the new status in the index"
    );

    // The next scan judges the imported content from the repository and keeps
    // the imported decision while the content is unchanged.
    let index = scan::scan_global(&store, &index_path).unwrap();
    let asset = find(&index, AssetKind::Skill, "demo");
    assert_eq!(asset.status, ScanIndexStatus::Unchanged);
    assert_eq!(asset.decision, ScanDecision::Imported);

    // Changing the source after the import returns the candidate to pending.
    write_source(home.path(), ".claude/skills/demo/SKILL.md", b"new body\n");
    let index = scan::scan_global(&store, &index_path).unwrap();
    let asset = find(&index, AssetKind::Skill, "demo");
    assert_eq!(asset.status, ScanIndexStatus::Changed);
    assert_eq!(asset.decision, ScanDecision::Pending);
}

#[test]
fn ignore_writes_only_the_index_and_resets_when_the_candidate_changes() {
    let _env = lock_scan_env();
    let home = fake_home();
    write_source(home.path(), ".claude/skills/demo/SKILL.md", b"body\n");

    let (store_home, store) = init_store();
    let index_path = store_home.path().join("scan/index.json");

    scan::scan_global(&store, &index_path).unwrap();
    let index =
        scan_index::mark_decision(&index_path, AssetKind::Skill, "demo", ScanDecision::Ignore)
            .unwrap();
    assert_eq!(
        find(&index, AssetKind::Skill, "demo").decision,
        ScanDecision::Ignore
    );
    assert!(
        repo::status(&store).unwrap().clean,
        "ignore must not write the repository"
    );
    assert!(
        meta::read(&store, AssetKind::Skill, "demo")
            .unwrap()
            .is_none()
    );

    // The same digest keeps the ignore.
    let index = scan::scan_global(&store, &index_path).unwrap();
    assert_eq!(
        find(&index, AssetKind::Skill, "demo").decision,
        ScanDecision::Ignore
    );

    // A changed candidate needs a fresh decision.
    write_source(home.path(), ".claude/skills/demo/SKILL.md", b"changed\n");
    let index = scan::scan_global(&store, &index_path).unwrap();
    assert_eq!(
        find(&index, AssetKind::Skill, "demo").decision,
        ScanDecision::Pending
    );
}

#[test]
fn import_preserves_existing_metadata_and_updates_only_the_files() {
    let _env = lock_scan_env();
    let home = fake_home();
    write_source(
        home.path(),
        ".claude/skills/web-search/SKILL.md",
        b"new body\n",
    );
    write_source(
        home.path(),
        ".claude/skills/web-search/reference/new.md",
        b"new\n",
    );

    let (store_home, store) = init_store();
    write_repo_asset(
        &store,
        AssetKind::Skill,
        "web-search",
        "1.2.3",
        "Web Search",
        "keep me",
        vec!["drafts/".to_string()],
        &[("SKILL.md", "old body\n")],
    );

    let index_path = store_home.path().join("scan/index.json");
    let index = scan::scan_global(&store, &index_path).unwrap();
    assert_eq!(
        find(&index, AssetKind::Skill, "web-search").status,
        ScanIndexStatus::Changed
    );

    scan_import::import_candidate(&store, &index_path, AssetKind::Skill, "web-search").unwrap();

    let stored = meta::read(&store, AssetKind::Skill, "web-search")
        .unwrap()
        .unwrap();
    assert_eq!(stored.version, "1.2.3");
    assert_eq!(stored.name, "Web Search");
    assert_eq!(stored.remark, "keep me");
    assert_eq!(stored.exclude, vec!["drafts/".to_string()]);
    let paths: Vec<&str> = stored
        .files
        .iter()
        .map(|file| file.relative_path.as_str())
        .collect();
    // Existing metadata keeps its exclude patterns, so the sample keeps the
    // new attachment; the point is that the file index and digest are refreshed.
    assert!(paths.contains(&"SKILL.md"));
    assert!(paths.contains(&"reference/new.md"));
    assert_eq!(
        stored.content_digest.as_deref(),
        Some(tree::digest_from_files(AssetKind::Skill, &stored.files).as_str())
    );
    assert_eq!(
        fs::read_to_string(store.join("skills/web-search/SKILL.md")).unwrap(),
        "new body\n"
    );
}

#[test]
fn import_fails_without_writing_when_the_source_changed_after_the_scan() {
    let _env = lock_scan_env();
    let home = fake_home();
    let source = home.path().join(".claude/skills/demo/SKILL.md");
    write_source(
        home.path(),
        ".claude/skills/demo/SKILL.md",
        b"at scan time\n",
    );

    let (store_home, store) = init_store();
    let index_path = store_home.path().join("scan/index.json");
    scan::scan_global(&store, &index_path).unwrap();

    fs::write(&source, b"changed later\n").unwrap();
    let error =
        scan_import::import_candidate(&store, &index_path, AssetKind::Skill, "demo").unwrap_err();
    assert_eq!(error.code, AgentSyncErrorCode::InvalidInput);
    assert!(
        error.message.contains("scan again"),
        "unexpected message: {}",
        error.message
    );

    assert!(!store.join("skills/demo/SKILL.md").exists());
    assert!(
        meta::read(&store, AssetKind::Skill, "demo")
            .unwrap()
            .is_none()
    );
    assert!(
        repo::status(&store).unwrap().clean,
        "a failed import writes nothing"
    );
    let index = scan_index::read_index(&index_path).unwrap().unwrap();
    assert_eq!(
        find(&index, AssetKind::Skill, "demo").decision,
        ScanDecision::Pending
    );
}

#[test]
fn candidate_file_diff_shows_the_repository_and_source_sides() {
    let _env = lock_scan_env();
    let home = fake_home();
    write_source(home.path(), ".claude/skills/demo/SKILL.md", b"old body\n");

    let (store_home, store) = init_store();
    let index_path = store_home.path().join("scan/index.json");
    scan::scan_global(&store, &index_path).unwrap();
    scan_import::import_candidate(&store, &index_path, AssetKind::Skill, "demo").unwrap();

    let unchanged = scan::candidate_file_diff(
        &store,
        agent_sync_core::model::Scope::Global,
        home.path(),
        AssetKind::Skill,
        "demo",
        "SKILL.md",
    )
    .unwrap();
    assert!(
        unchanged.is_empty(),
        "identical sides have no diff: {unchanged}"
    );

    write_source(home.path(), ".claude/skills/demo/SKILL.md", b"new body\n");
    let diff = scan::candidate_file_diff(
        &store,
        agent_sync_core::model::Scope::Global,
        home.path(),
        AssetKind::Skill,
        "demo",
        "SKILL.md",
    )
    .unwrap();
    assert!(diff.contains("-old body"), "{diff}");
    assert!(diff.contains("+new body"), "{diff}");
    assert!(diff.contains("a/SKILL.md"), "{diff}");
    assert!(diff.contains("b/SKILL.md"), "{diff}");
}

#[test]
fn excluded_files_never_enter_the_index_or_the_import() {
    let _env = lock_scan_env();
    let home = fake_home();
    write_source(home.path(), ".claude/skills/demo/SKILL.md", b"body\n");
    write_source(
        home.path(),
        ".claude/skills/demo/.env",
        b"SECRET=changeme\n",
    );

    let (store_home, store) = init_store();
    let index_path = store_home.path().join("scan/index.json");
    let index = scan::scan_global(&store, &index_path).unwrap();
    let asset = find(&index, AssetKind::Skill, "demo");
    assert_eq!(asset.files.len(), 1);
    assert_eq!(asset.files[0].relative_path, "SKILL.md");

    scan_import::import_candidate(&store, &index_path, AssetKind::Skill, "demo").unwrap();
    assert!(store.join("skills/demo/SKILL.md").is_file());
    assert!(!store.join("skills/demo/.env").exists());
}

#[test]
fn mcp_scan_and_import_use_one_toml_file() {
    let _env = lock_scan_env();
    let home = fake_home();
    let config = serde_json::json!({
        "mcpServers": {
            "github": {
                "command": "npx",
                "args": ["-y", "server-github"]
            }
        }
    });
    fs::write(
        home.path().join(".claude.json"),
        serde_json::to_string_pretty(&config).unwrap(),
    )
    .unwrap();

    let (store_home, store) = init_store();
    let index_path = store_home.path().join("scan/index.json");
    let index = scan::scan_global(&store, &index_path).unwrap();
    let asset = find(&index, AssetKind::Mcp, "github");
    assert_eq!(asset.status, ScanIndexStatus::New);
    assert_eq!(asset.files.len(), 1);
    assert_eq!(asset.files[0].relative_path, "github.toml");

    scan_import::import_candidate(&store, &index_path, AssetKind::Mcp, "github").unwrap();
    let toml = fs::read_to_string(store.join("mcp/github.toml")).unwrap();
    let server = agent_sync_core::mcp::parse_mcp_toml(&toml).unwrap();
    assert_eq!(server.name, "github");
    assert_eq!(server.command, "npx");
    let stored = meta::read(&store, AssetKind::Mcp, "github")
        .unwrap()
        .expect("the import writes MCP metadata");
    assert_eq!(stored.version, "0.0.0");
    assert_eq!(stored.files.len(), 1);
}

#[test]
fn removed_assets_are_display_only() {
    let _env = lock_scan_env();
    let _home = fake_home();

    let (store_home, store) = init_store();
    write_repo_asset(
        &store,
        AssetKind::Skill,
        "gone",
        "2.0.0",
        "Gone",
        "",
        Vec::new(),
        &[("SKILL.md", "gone\n")],
    );

    let index_path = store_home.path().join("scan/index.json");
    let index = scan::scan_global(&store, &index_path).unwrap();
    assert_eq!(
        find(&index, AssetKind::Skill, "gone").status,
        ScanIndexStatus::Removed
    );

    let error =
        scan_import::import_candidate(&store, &index_path, AssetKind::Skill, "gone").unwrap_err();
    assert_eq!(error.code, AgentSyncErrorCode::InvalidInput);

    assert!(store.join("skills/gone/SKILL.md").is_file());
    assert_eq!(
        meta::read(&store, AssetKind::Skill, "gone")
            .unwrap()
            .unwrap()
            .version,
        "2.0.0"
    );
}
