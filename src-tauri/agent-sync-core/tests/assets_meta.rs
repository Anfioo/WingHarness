use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;

use agent_sync_core::assets::{
    AgentSyncErrorCode, AssetFile, AssetKind, AssetMeta, AssetState, meta, repo, tree,
};

fn init_store() -> (tempfile::TempDir, PathBuf) {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().join("repo");
    repo::init(&root, None).unwrap();
    (dir, root)
}

fn git(root: &Path, args: &[&str]) -> std::process::Output {
    Command::new("git")
        .current_dir(root)
        .args(args)
        .output()
        .expect("run git")
}

fn git_ok(root: &Path, args: &[&str]) -> String {
    let output = git(root, args);
    assert!(
        output.status.success(),
        "git {args:?} failed: {}",
        String::from_utf8_lossy(&output.stderr)
    );
    String::from_utf8_lossy(&output.stdout).into_owned()
}

fn write(root: &Path, relative: &str, contents: &str) {
    let path = root.join(relative);
    fs::create_dir_all(path.parent().unwrap()).unwrap();
    fs::write(path, contents).unwrap();
}

fn sample(id: &str, version: &str, digest: Option<String>) -> AssetMeta {
    AssetMeta {
        schema: meta::META_SCHEMA,
        kind: AssetKind::Skill,
        id: id.to_string(),
        name: id.to_string(),
        description: String::new(),
        remark: String::new(),
        version: version.to_string(),
        deleted: false,
        content_digest: digest,
        entry: Some("SKILL.md".to_string()),
        files: Vec::new(),
        exclude: Vec::new(),
        include: Vec::new(),
        created_at: 100,
        updated_at: 100,
        base_global_version: None,
        supported_agents: vec!["claude-code".to_string()],
        large_files: Vec::new(),
    }
}

/// A placeholder file index for tests that only need metadata rules on disk
/// before a tree exists. `write` requires a non-deleted asset to carry one.
fn stub_files(kind: AssetKind, id: &str) -> Vec<AssetFile> {
    vec![AssetFile {
        relative_path: tree::entry_name(kind, id),
        digest: format!("sha256:{}", "0".repeat(64)),
        size: 0,
    }]
}

fn write_stub(root: &Path, value: &AssetMeta) {
    let mut stub = value.clone();
    stub.files = stub_files(value.kind, &value.id);
    stub.content_digest = None;
    meta::write(root, &stub).unwrap();
}

fn with_tree(mut value: AssetMeta, root: &Path) -> AssetMeta {
    let collected = tree::collect_tree(root, value.kind, &value.id).unwrap();
    value.files = collected.files;
    value.content_digest = Some(collected.digest);
    value
}

#[test]
fn assets_meta_round_trips_and_rejects_invalid_ids() {
    let (_dir, root) = init_store();
    write(&root, "skills/web-search/SKILL.md", "body\n");
    let value = with_tree(sample("web-search", "0.0.1", None), &root);
    meta::write(&root, &value).unwrap();

    let read = meta::read(&root, AssetKind::Skill, "web-search").unwrap();
    assert_eq!(read, Some(value));
    assert!(
        root.join("meta/skill/web-search.json").is_file(),
        "the file name is the id"
    );

    for bad in ["", "a", "Web-Search", "web_search", "-web", "web.search"] {
        let error = meta::read(&root, AssetKind::Skill, bad).unwrap_err();
        assert_eq!(error.code, AgentSyncErrorCode::InvalidInput, "id {bad:?}");
        let mut value = sample("web-search", "0.0.1", None);
        value.id = bad.to_string();
        let error = meta::write(&root, &value).unwrap_err();
        assert_eq!(error.code, AgentSyncErrorCode::InvalidInput, "id {bad:?}");
    }
}

#[test]
fn assets_meta_deleted_has_no_digest_and_reports_deleted() {
    let (_dir, root) = init_store();
    let mut value = sample("gone", "0.0.2", None);
    value.deleted = true;
    meta::write(&root, &value).unwrap();

    let read = meta::read(&root, AssetKind::Skill, "gone")
        .unwrap()
        .unwrap();
    assert!(read.deleted);
    assert_eq!(read.content_digest, None);
    assert_eq!(meta::state(&root, &read).unwrap(), AssetState::Deleted);
}

#[test]
fn assets_meta_rejects_an_older_schema_or_missing_file_index() {
    let (_dir, root) = init_store();
    fs::create_dir_all(root.join("meta/skill")).unwrap();

    // Schema 1 had no files[] index. It is not read and not upgraded.
    let schema_one = r#"{
        "schema": 1,
        "type": "skill",
        "id": "legacy",
        "name": "legacy",
        "description": "",
        "remark": "",
        "version": "0.0.1",
        "deleted": false,
        "contentDigest": "sha256:abc",
        "entry": "SKILL.md",
        "createdAt": 0,
        "updatedAt": 0,
        "baseGlobalVersion": null,
        "supportedAgents": [],
        "largeFiles": []
    }"#;
    fs::write(root.join("meta/skill/legacy.json"), schema_one).unwrap();
    let error = meta::read(&root, AssetKind::Skill, "legacy").unwrap_err();
    assert_eq!(error.code, AgentSyncErrorCode::RepoSchemaUnsupported);

    // Schema 2 without the required file index is rejected too.
    let no_index = schema_one.replace("\"schema\": 1", "\"schema\": 2");
    fs::write(root.join("meta/skill/no-index.json"), no_index).unwrap();
    let error = meta::read(&root, AssetKind::Skill, "no-index").unwrap_err();
    assert_eq!(error.code, AgentSyncErrorCode::RepoSchemaUnsupported);
}

#[test]
fn assets_meta_corrupt_is_an_error_and_never_overwritten() {
    let (_dir, root) = init_store();
    write(&root, "meta/skill/damaged.json", "{ this is not json");

    assert!(
        meta::read(&root, AssetKind::Skill, "damaged").is_err(),
        "unparsable metadata is a clear error, not a silent None"
    );

    let error = meta::write(&root, &sample("damaged", "0.0.1", None)).unwrap_err();
    assert_eq!(error.code, AgentSyncErrorCode::Internal);
    assert!(
        error.message.contains("refusing to overwrite"),
        "unexpected message: {}",
        error.message
    );
    let raw = fs::read_to_string(root.join("meta/skill/damaged.json")).unwrap();
    assert_eq!(
        raw, "{ this is not json",
        "the damaged file must be left alone"
    );
}

#[test]
fn assets_meta_state_is_derived_from_the_committed_tree() {
    let (_dir, root) = init_store();
    write(&root, "skills/web-search/SKILL.md", "original\n");
    let value = with_tree(sample("web-search", "0.0.1", None), &root);
    meta::write(&root, &value).unwrap();

    // Written but not committed yet: the metadata already records this
    // content, so the publication is incomplete.
    assert_eq!(meta::state(&root, &value).unwrap(), AssetState::Pending);

    git_ok(&root, &["add", "--", "skills/web-search/SKILL.md"]);
    git_ok(
        &root,
        &["commit", "-m", "asset", "--", "skills/web-search/SKILL.md"],
    );
    assert_eq!(meta::state(&root, &value).unwrap(), AssetState::Ready);

    fs::write(root.join("skills/web-search/SKILL.md"), "edited by hand\n").unwrap();
    assert_eq!(
        meta::state(&root, &value).unwrap(),
        AssetState::LocalChanges,
        "a dirty working tree after a ready publish is local changes"
    );
}

#[test]
fn assets_meta_excluded_files_do_not_make_a_published_asset_dirty() {
    let (_dir, root) = init_store();
    write(&root, "skills/web-search/SKILL.md", "body\n");
    write(&root, "skills/web-search/.skillignore", "drafts/\n");
    write(
        &root,
        "skills/web-search/drafts/notes.md",
        "not published\n",
    );

    // The rule now lives in metadata, not in the old `.skillignore` file.
    // `.skillignore` itself is never asset content.
    let mut rules = sample("web-search", "0.0.1", None);
    rules.exclude = vec!["drafts/".to_string()];
    write_stub(&root, &rules);

    let collected = tree::collect_tree(&root, AssetKind::Skill, "web-search").unwrap();
    assert!(
        !collected
            .files
            .iter()
            .any(|file| file.relative_path.contains("drafts/"))
    );
    assert!(
        !collected
            .files
            .iter()
            .any(|file| file.relative_path == ".skillignore")
    );

    let set = tree::publish_set(&root, AssetKind::Skill, "web-search").unwrap();
    assert!(!set.files.iter().any(|path| path.contains("drafts/")));
    assert!(set.removed.is_empty());

    let mut value = rules;
    value.files = collected.files;
    value.content_digest = Some(set.digest.clone());
    meta::write(&root, &value).unwrap();
    let mut add = vec!["add", "--"];
    add.extend(set.files.iter().map(String::as_str));
    git_ok(&root, &add);
    let mut commit = vec!["commit", "-m", "asset", "--"];
    commit.extend(set.files.iter().map(String::as_str));
    git_ok(&root, &commit);

    assert_eq!(
        meta::state(&root, &value).unwrap(),
        AssetState::Ready,
        "an excluded, untracked file must not count as a local change"
    );
}

#[test]
fn assets_meta_digest_must_match_the_file_index() {
    let (_dir, root) = init_store();
    write(&root, "skills/web-search/SKILL.md", "body\n");
    let collected = tree::collect_tree(&root, AssetKind::Skill, "web-search").unwrap();

    let mut value = sample("web-search", "0.0.1", Some("sha256:wrong".to_string()));
    value.files = collected.files.clone();
    let error = meta::write(&root, &value).unwrap_err();
    assert_eq!(error.code, AgentSyncErrorCode::InvalidInput);

    value.content_digest = Some(collected.digest.clone());
    meta::write(&root, &value).unwrap();
    let read = meta::read(&root, AssetKind::Skill, "web-search")
        .unwrap()
        .unwrap();
    assert_eq!(
        read.content_digest.as_deref(),
        Some(tree::digest_from_files(AssetKind::Skill, &read.files).as_str())
    );
}

#[test]
fn assets_meta_exclude_and_include_precedence() {
    let (_dir, root) = init_store();
    write(&root, "skills/web-search/SKILL.md", "body\n");
    write(&root, "skills/web-search/.env", "SECRET=1\n");
    write(&root, "skills/web-search/secrets/a.config", "token\n");
    write(&root, "skills/web-search/secrets/nested/key.json", "{}\n");
    write(&root, "skills/web-search/notes.md", "notes\n");

    // include re-admits a built-in ignored file.
    let mut value = sample("web-search", "0.0.1", None);
    value.include = vec![".env".to_string()];
    write_stub(&root, &value);
    let collected = tree::collect_tree(&root, AssetKind::Skill, "web-search").unwrap();
    assert!(
        collected
            .files
            .iter()
            .any(|file| file.relative_path == ".env"),
        "include should re-admit .env: {:?}",
        collected.files
    );

    // exclude wins over include for the same path.
    value.exclude = vec![".env".to_string()];
    write_stub(&root, &value);
    let collected = tree::collect_tree(&root, AssetKind::Skill, "web-search").unwrap();
    assert!(
        !collected
            .files
            .iter()
            .any(|file| file.relative_path == ".env"),
        "exclude must win over include"
    );

    // A simple glob excludes a nested path; the entry can never be excluded.
    value.exclude = vec!["secrets/*.json".to_string()];
    write_stub(&root, &value);
    let checked = tree::collect_tree(&root, AssetKind::Skill, "web-search").unwrap();
    assert!(
        checked
            .files
            .iter()
            .any(|file| file.relative_path == "secrets/a.config"),
        "a non-matching glob must not drop the file"
    );

    // `**` crosses directories.
    value.exclude = vec!["**/*.json".to_string()];
    write_stub(&root, &value);
    let collected = tree::collect_tree(&root, AssetKind::Skill, "web-search").unwrap();
    assert!(
        !collected
            .files
            .iter()
            .any(|file| file.relative_path.ends_with(".json")),
        "a ** glob should exclude a nested file: {:?}",
        collected.files
    );

    value.exclude = vec!["SKILL.md".to_string()];
    write_stub(&root, &value);
    // The metadata file is writable, but the evaluator refuses to collect it.
    let error = tree::collect_tree(&root, AssetKind::Skill, "web-search").unwrap_err();
    assert_eq!(error.code, AgentSyncErrorCode::InvalidInput);
}

#[test]
fn assets_meta_list_skips_corrupt_files_and_sorts_by_kind_then_id() {
    let (_dir, root) = init_store();
    write_stub(&root, &sample("zeta", "0.0.1", None));
    let mut mcp = sample("alpha", "0.0.1", None);
    mcp.kind = AssetKind::Mcp;
    mcp.entry = None;
    write_stub(&root, &mcp);
    write(&root, "meta/skill/broken.json", "not json");

    let listed = meta::list(&root).unwrap();
    assert_eq!(listed.len(), 2);
    assert_eq!(listed[0].id, "zeta");
    assert_eq!(listed[0].kind, AssetKind::Skill);
    assert_eq!(listed[1].id, "alpha");

    let summaries = meta::list_summaries(&root).unwrap();
    assert_eq!(summaries.len(), 2);
    assert_eq!(summaries[1].kind, AssetKind::Mcp);
}

#[test]
fn assets_meta_detail_returns_the_tree_and_recent_commits() {
    let (_dir, root) = init_store();
    write(&root, "skills/web-search/SKILL.md", "body\n");
    let value = with_tree(sample("web-search", "0.0.1", None), &root);
    meta::write(&root, &value).unwrap();

    git_ok(
        &root,
        &[
            "add",
            "--",
            "skills/web-search/SKILL.md",
            "meta/skill/web-search.json",
        ],
    );
    git_ok(
        &root,
        &[
            "commit",
            "-m",
            "skill(web-search): publish (v0.0.1)",
            "--",
            "skills/web-search/SKILL.md",
            "meta/skill/web-search.json",
        ],
    );

    let detail = meta::detail(&root, AssetKind::Skill, "web-search").unwrap();
    assert_eq!(detail.meta.version, "0.0.1");
    assert_eq!(detail.files.len(), 1);
    assert_eq!(detail.files[0].relative_path, "SKILL.md");
    assert!(
        detail
            .recent_commits
            .iter()
            .any(|commit| commit.message.contains("skill(web-search)")),
        "expected the asset commit in {:?}",
        detail.recent_commits
    );

    let error = meta::detail(&root, AssetKind::Skill, "nope").unwrap_err();
    assert_eq!(error.code, AgentSyncErrorCode::AssetNotFound);
}
