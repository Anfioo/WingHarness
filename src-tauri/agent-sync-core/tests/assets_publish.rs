use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;

use agent_sync_core::assets::{
    AgentSyncErrorCode, AssetKind, AssetMeta, AssetState, Bump, PublishRequest, check, meta,
    publish, repo, tree,
};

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

fn init_store(remote: Option<&str>) -> (tempfile::TempDir, PathBuf) {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().join("repo");
    repo::init(&root, remote).unwrap();
    (dir, root)
}

fn state_root(dir: &tempfile::TempDir) -> PathBuf {
    dir.path().join("state")
}

fn write(root: &Path, relative: &str, contents: &str) {
    let path = root.join(relative);
    fs::create_dir_all(path.parent().unwrap()).unwrap();
    fs::write(path, contents).unwrap();
}

/// Write a working-tree metadata file with the given patterns and refresh its
/// file index from the current tree.
fn write_meta_rules(
    root: &Path,
    kind: AssetKind,
    id: &str,
    exclude: Vec<String>,
    include: Vec<String>,
) -> AssetMeta {
    let mut value = AssetMeta {
        schema: meta::META_SCHEMA,
        kind,
        id: id.to_string(),
        name: id.to_string(),
        description: String::new(),
        remark: String::new(),
        version: "0.0.0".to_string(),
        deleted: false,
        content_digest: None,
        entry: match kind {
            AssetKind::Mcp => None,
            _ => Some(tree::entry_name(kind, id)),
        },
        files: vec![agent_sync_core::assets::AssetFile {
            relative_path: tree::entry_name(kind, id),
            digest: format!("sha256:{}", "0".repeat(64)),
            size: 0,
        }],
        exclude,
        include,
        created_at: 0,
        base_global_version: None,
        supported_agents: Vec::new(),
        large_files: Vec::new(),
    };
    meta::write(root, &value).unwrap();
    let collected = tree::collect_tree(root, kind, id).unwrap();
    value.files = collected.files;
    value.content_digest = Some(collected.digest);
    meta::write(root, &value).unwrap();
    value
}

fn request(kind: AssetKind, id: &str, subject: Option<&str>) -> PublishRequest {
    PublishRequest {
        kind,
        id: id.to_string(),
        subject: subject.map(str::to_string),
        bump: Bump::Patch,
        allow_secrets: false,
    }
}

fn commit_count(root: &Path) -> usize {
    git_ok(root, &["rev-list", "--count", "HEAD"])
        .trim()
        .parse()
        .unwrap()
}

/// The files one commit introduced, modified or removed.
fn commit_files(root: &Path) -> Vec<String> {
    git_ok(root, &["show", "--name-only", "--format=", "HEAD"])
        .lines()
        .filter(|line| !line.is_empty())
        .map(str::to_string)
        .collect()
}

/// Every file of the committed tree below `prefix`.
fn tree_files(root: &Path, prefix: &str) -> Vec<String> {
    git_ok(
        root,
        &["ls-tree", "-r", "--name-only", "HEAD", "--", prefix],
    )
    .lines()
    .filter(|line| !line.is_empty())
    .map(str::to_string)
    .collect()
}

fn log_subjects(root: &Path, count: usize) -> Vec<String> {
    let limit = format!("-n{count}");
    git_ok(root, &["log", &limit, "--format=%s"])
        .lines()
        .map(str::to_string)
        .collect()
}

fn head_blob(root: &Path, path: &str) -> String {
    git_ok(root, &["show", &format!("HEAD:{path}")])
}

/// A commit-msg hook that rejects the asset commit while the marker file is
/// present. The metadata commit has a different message and passes.
fn install_asset_commit_guard(root: &Path) {
    let hooks = root.join(".git").join("hooks");
    fs::create_dir_all(&hooks).unwrap();
    let hook = hooks.join("commit-msg");
    fs::write(
        &hook,
        "#!/bin/sh\nif [ -f block-asset-commit ] && grep -q \"publish (v\" \"$1\"; then echo 'asset commit blocked by the test hook' >&2; exit 1; fi\nexit 0\n",
    )
    .unwrap();
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = fs::set_permissions(&hook, fs::Permissions::from_mode(0o755));
    }
}

fn remote_subject(remote: &Path) -> String {
    let output = Command::new("git")
        .args([
            "--git-dir",
            &remote.to_string_lossy(),
            "log",
            "-1",
            "--format=%s",
        ])
        .output()
        .expect("run git against the bare remote");
    String::from_utf8_lossy(&output.stdout).trim().to_string()
}

#[test]
fn assets_publish_commits_metadata_then_assets_locally() {
    let remote = init_bare_remote();
    let remote_url = remote.path().to_string_lossy().into_owned();
    let (dir, root) = init_store(Some(&remote_url));
    write(
        &root,
        "skills/web-search/SKILL.md",
        "---\nname: web-search\n---\nSearch the web.\n",
    );
    write(&root, "skills/web-search/reference/api.md", "# API\n");

    let outcome = publish::publish(
        &root,
        &state_root(&dir),
        &request(AssetKind::Skill, "web-search", Some("first publish")),
    )
    .unwrap();

    assert_eq!(outcome.version, "0.0.1");
    assert!(!outcome.pending);
    assert!(!outcome.pushed, "publishing never pushes");
    assert!(outcome.asset_commit.is_some());

    let subjects = log_subjects(&root, 3);
    assert_eq!(subjects[0], "skill(web-search): first publish (v0.0.1)");
    assert_eq!(subjects[1], "meta(skill/web-search): v0.0.0 -> v0.0.1");
    // The remote still holds only the initialization commit: the explicit
    // push command is the only upload path.
    assert_eq!(
        remote_subject(remote.path()),
        "chore: initialize agent-sync store"
    );

    let mut files = tree_files(&root, "skills/web-search");
    files.sort();
    assert_eq!(
        files,
        vec![
            "skills/web-search/SKILL.md",
            "skills/web-search/reference/api.md"
        ]
    );

    let asset_meta = meta::read(&root, AssetKind::Skill, "web-search")
        .unwrap()
        .unwrap();
    assert_eq!(asset_meta.version, "0.0.1");
    assert_eq!(asset_meta.entry.as_deref(), Some("SKILL.md"));
    let set = tree::publish_set(&root, AssetKind::Skill, "web-search").unwrap();
    assert_eq!(
        asset_meta.content_digest.as_deref(),
        Some(set.digest.as_str())
    );
    assert_eq!(meta::state(&root, &asset_meta).unwrap(), AssetState::Ready);
}

#[test]
fn assets_publish_set_equals_committed_set_and_reports_excluded() {
    let (_dir, root) = init_store(None);
    write(&root, "skills/web-search/SKILL.md", "body\n");
    write(&root, "skills/web-search/.skillignore", "drafts/\n");
    write(
        &root,
        "skills/web-search/drafts/notes.md",
        "private draft\n",
    );
    write_meta_rules(
        &root,
        AssetKind::Skill,
        "web-search",
        vec!["drafts/".to_string()],
        Vec::new(),
    );

    let set = tree::publish_set(&root, AssetKind::Skill, "web-search").unwrap();
    assert!(
        set.files
            .contains(&"skills/web-search/SKILL.md".to_string())
    );
    // `.skillignore` is a legacy file and never part of the publish set.
    assert!(
        !set.files
            .contains(&"skills/web-search/.skillignore".to_string())
    );
    assert!(!set.files.iter().any(|path| path.contains("drafts/")));

    let report = check::check_tree(&root, AssetKind::Skill, "web-search").unwrap();
    assert!(
        report
            .ignored
            .contains(&"skills/web-search/drafts/notes.md".to_string())
    );
    assert!(
        report
            .ignored
            .contains(&"skills/web-search/.skillignore".to_string())
    );

    publish::publish(
        &root,
        &state_root(&_dir),
        &request(AssetKind::Skill, "web-search", None),
    )
    .unwrap();

    let mut committed = tree_files(&root, "skills/web-search");
    committed.sort();
    let mut expected = set.files.clone();
    expected.sort();
    assert_eq!(
        committed, expected,
        "the committed set is exactly the publish set"
    );

    let asset_meta = meta::read(&root, AssetKind::Skill, "web-search")
        .unwrap()
        .unwrap();
    assert_eq!(
        asset_meta.content_digest.as_deref(),
        Some(set.digest.as_str())
    );
    assert_eq!(
        meta::state(&root, &asset_meta).unwrap(),
        AssetState::Ready,
        "the ignored untracked draft does not make the asset dirty"
    );
}

#[test]
fn assets_publish_bumps_the_version_on_change() {
    let (_dir, root) = init_store(None);
    write(&root, "skills/web-search/SKILL.md", "first\n");
    publish::publish(
        &root,
        &state_root(&_dir),
        &request(AssetKind::Skill, "web-search", None),
    )
    .unwrap();

    write(&root, "skills/web-search/SKILL.md", "second\n");
    let outcome = publish::publish(
        &root,
        &state_root(&_dir),
        &request(AssetKind::Skill, "web-search", None),
    )
    .unwrap();
    assert_eq!(outcome.version, "0.0.2");
    assert!(!outcome.pending);

    let subjects = log_subjects(&root, 2);
    assert_eq!(subjects[0], "skill(web-search): publish (v0.0.2)");
    assert_eq!(subjects[1], "meta(skill/web-search): v0.0.1 -> v0.0.2");
    assert_eq!(head_blob(&root, "skills/web-search/SKILL.md"), "second\n");

    let asset_meta = meta::read(&root, AssetKind::Skill, "web-search")
        .unwrap()
        .unwrap();
    assert_eq!(meta::state(&root, &asset_meta).unwrap(), AssetState::Ready);
}

#[test]
fn assets_publish_removed_covers_rename_and_delete() {
    let (_dir, root) = init_store(None);
    write(&root, "skills/web-search/SKILL.md", "body\n");
    write(&root, "skills/web-search/reference/old.md", "old\n");
    write(&root, "skills/web-search/reference/notes.md", "gone\n");
    publish::publish(
        &root,
        &state_root(&_dir),
        &request(AssetKind::Skill, "web-search", None),
    )
    .unwrap();

    fs::remove_file(root.join("skills/web-search/reference/old.md")).unwrap();
    fs::remove_file(root.join("skills/web-search/reference/notes.md")).unwrap();
    write(&root, "skills/web-search/reference/new.md", "new\n");

    let set = tree::publish_set(&root, AssetKind::Skill, "web-search").unwrap();
    assert!(
        set.files
            .contains(&"skills/web-search/reference/new.md".to_string())
    );
    assert_eq!(
        set.removed,
        vec![
            "skills/web-search/reference/notes.md".to_string(),
            "skills/web-search/reference/old.md".to_string()
        ]
    );

    publish::publish(
        &root,
        &state_root(&_dir),
        &request(AssetKind::Skill, "web-search", None),
    )
    .unwrap();

    let mut files = tree_files(&root, "skills/web-search");
    files.sort();
    assert_eq!(
        files,
        vec![
            "skills/web-search/SKILL.md".to_string(),
            "skills/web-search/reference/new.md".to_string(),
        ]
    );
    let asset_meta = meta::read(&root, AssetKind::Skill, "web-search")
        .unwrap()
        .unwrap();
    assert_eq!(meta::state(&root, &asset_meta).unwrap(), AssetState::Ready);
}

#[test]
fn assets_publish_blocks_secrets_but_allow_secrets_overrides() {
    let (_dir, root) = init_store(None);
    write(
        &root,
        "skills/leaky/SKILL.md",
        "aws_key = AKIAABCDEFGHIJKLMNOP\n",
    );
    let before = commit_count(&root);

    let error = publish::publish(
        &root,
        &state_root(&_dir),
        &request(AssetKind::Skill, "leaky", None),
    )
    .unwrap_err();
    assert_eq!(error.code, AgentSyncErrorCode::CheckBlocked);
    assert_eq!(
        commit_count(&root),
        before,
        "a blocked publish writes no commit"
    );
    assert!(
        meta::read(&root, AssetKind::Skill, "leaky")
            .unwrap()
            .is_none()
    );

    let mut allowed = request(AssetKind::Skill, "leaky", None);
    allowed.allow_secrets = true;
    let outcome = publish::publish(&root, &state_root(&_dir), &allowed).unwrap();
    assert_eq!(outcome.version, "0.0.1");
}

#[test]
fn assets_publish_include_does_not_bypass_sensitive_files() {
    let (_dir, root) = init_store(None);
    write(&root, "skills/leaky/SKILL.md", "body\n");
    write(&root, "skills/leaky/.env", "SECRET=changeme\n");
    write(&root, "skills/leaky/cert.pem", "not a real certificate\n");
    // `include` re-admits built-in ignored files, but the sensitive-file rule
    // still blocks them until the publish explicitly allows secrets.
    write_meta_rules(
        &root,
        AssetKind::Skill,
        "leaky",
        Vec::new(),
        vec![".env".to_string(), "cert.pem".to_string()],
    );

    let set = tree::publish_set(&root, AssetKind::Skill, "leaky").unwrap();
    assert!(set.files.contains(&"skills/leaky/.env".to_string()));
    assert!(set.files.contains(&"skills/leaky/cert.pem".to_string()));

    let report = check::check_tree(&root, AssetKind::Skill, "leaky").unwrap();
    let sensitive: Vec<&str> = report
        .blocked
        .iter()
        .filter(|finding| finding.rule == "sensitive-file")
        .map(|finding| finding.path.as_str())
        .collect();
    assert!(sensitive.iter().any(|path| path.ends_with(".env")));
    assert!(sensitive.iter().any(|path| path.ends_with("cert.pem")));

    let error = publish::publish(
        &root,
        &state_root(&_dir),
        &request(AssetKind::Skill, "leaky", None),
    )
    .unwrap_err();
    assert_eq!(error.code, AgentSyncErrorCode::CheckBlocked);

    let mut allowed = request(AssetKind::Skill, "leaky", None);
    allowed.allow_secrets = true;
    let outcome = publish::publish(&root, &state_root(&_dir), &allowed).unwrap();
    assert_eq!(outcome.version, "0.0.1");
    let committed = tree_files(&root, "skills/leaky");
    assert!(committed.contains(&"skills/leaky/.env".to_string()));
}

#[test]
fn assets_publish_mcp_is_a_single_file() {
    let (_dir, root) = init_store(None);
    write(
        &root,
        "mcp/github.toml",
        "name = \"github\"\ncommand = \"npx\"\n",
    );

    let outcome = publish::publish(
        &root,
        &state_root(&_dir),
        &request(AssetKind::Mcp, "github", None),
    )
    .unwrap();
    assert_eq!(outcome.version, "0.0.1");

    let asset_meta = meta::read(&root, AssetKind::Mcp, "github")
        .unwrap()
        .unwrap();
    assert_eq!(asset_meta.entry, None);
    let tree = tree::collect_tree(&root, AssetKind::Mcp, "github").unwrap();
    assert_eq!(tree.files.len(), 1);
    assert_eq!(tree.files[0].relative_path, "github.toml");
    assert_eq!(
        asset_meta.content_digest,
        Some(tree.files[0].digest.clone())
    );

    assert_eq!(tree_files(&root, "mcp"), vec!["mcp/github.toml"]);
    assert_eq!(meta::state(&root, &asset_meta).unwrap(), AssetState::Ready);
}

#[test]
fn assets_publish_retry_completes_the_pending_version() {
    let (dir, root) = init_store(None);
    write(&root, "skills/web-search/SKILL.md", "original\n");
    install_asset_commit_guard(&root);
    fs::write(root.join("block-asset-commit"), b"").unwrap();

    let error = publish::publish(
        &root,
        &state_root(&dir),
        &request(AssetKind::Skill, "web-search", None),
    )
    .unwrap_err();
    assert_eq!(error.code, AgentSyncErrorCode::Internal);

    let asset_meta = meta::read(&root, AssetKind::Skill, "web-search")
        .unwrap()
        .expect("the metadata commit precedes the failed asset commit");
    assert_eq!(asset_meta.version, "0.0.1");
    assert_eq!(
        commit_count(&root),
        2,
        "only the store and metadata commits"
    );
    assert_eq!(
        meta::state(&root, &asset_meta).unwrap(),
        AssetState::Pending
    );

    let staging = state_root(&dir).join("staging/skill/web-search-0.0.1");
    assert!(
        staging.is_dir(),
        "the retry snapshot must survive the failure"
    );

    // The working tree still holds exactly what v0.0.1 records, so the retry
    // finishes the same version.
    fs::remove_file(root.join("block-asset-commit")).unwrap();

    let outcome = publish::publish(
        &root,
        &state_root(&dir),
        &request(AssetKind::Skill, "web-search", None),
    )
    .unwrap();
    assert_eq!(
        outcome.version, "0.0.1",
        "a retry does not bump the version"
    );
    assert_eq!(
        commit_count(&root),
        3,
        "one metadata commit, one asset commit"
    );
    assert_eq!(head_blob(&root, "skills/web-search/SKILL.md"), "original\n");
    assert!(!staging.exists(), "the consumed snapshot is removed");

    let asset_meta = meta::read(&root, AssetKind::Skill, "web-search")
        .unwrap()
        .unwrap();
    assert_eq!(meta::state(&root, &asset_meta).unwrap(), AssetState::Ready);
}

#[test]
fn assets_publish_retry_does_not_overwrite_newer_local_edits() {
    let (dir, root) = init_store(None);
    write(&root, "skills/web-search/SKILL.md", "original\n");
    install_asset_commit_guard(&root);
    fs::write(root.join("block-asset-commit"), b"").unwrap();

    publish::publish(
        &root,
        &state_root(&dir),
        &request(AssetKind::Skill, "web-search", None),
    )
    .unwrap_err();
    let staging = state_root(&dir).join("staging/skill/web-search-0.0.1");
    assert!(staging.is_dir());

    // The user edits the file before retrying. The old snapshot holds the
    // original bytes; restoring it would silently lose this edit.
    write(
        &root,
        "skills/web-search/SKILL.md",
        "edited after the failure\n",
    );
    fs::remove_file(root.join("block-asset-commit")).unwrap();

    let outcome = publish::publish(
        &root,
        &state_root(&dir),
        &request(AssetKind::Skill, "web-search", None),
    )
    .unwrap();
    assert_eq!(
        outcome.version, "0.0.2",
        "changed content gets a fresh version"
    );
    assert!(!outcome.pending);
    assert_eq!(
        head_blob(&root, "skills/web-search/SKILL.md"),
        "edited after the failure\n",
        "the newer edit wins over the stale snapshot"
    );
    assert!(!staging.exists(), "the abandoned snapshot is removed");
    assert!(
        !state_root(&dir)
            .join("staging/skill/web-search-0.0.1")
            .exists(),
        "the old version's snapshot does not survive"
    );

    let commits = commit_count(&root);
    let asset_meta = meta::read(&root, AssetKind::Skill, "web-search")
        .unwrap()
        .unwrap();
    assert_eq!(meta::state(&root, &asset_meta).unwrap(), AssetState::Ready);

    // Publishing the same content again is a no-op: no version bump, no new
    // metadata commit.
    let again = publish::publish(
        &root,
        &state_root(&dir),
        &request(AssetKind::Skill, "web-search", None),
    )
    .unwrap();
    assert_eq!(again.version, "0.0.2");
    assert!(again.asset_commit.is_none());
    assert!(!again.pending);
    assert_eq!(
        commit_count(&root),
        commits,
        "an unchanged publish is a no-op"
    );
}

#[test]
fn assets_publish_abort_undoes_unpushed_meta_commit() {
    let (dir, root) = init_store(None);
    write(&root, "skills/web-search/SKILL.md", "body\n");
    install_asset_commit_guard(&root);
    fs::write(root.join("block-asset-commit"), b"").unwrap();

    let error = publish::publish(
        &root,
        &state_root(&dir),
        &request(AssetKind::Skill, "web-search", None),
    )
    .unwrap_err();
    assert_eq!(error.code, AgentSyncErrorCode::Internal);
    assert_eq!(commit_count(&root), 2);

    publish::abort(&root, &state_root(&dir), AssetKind::Skill, "web-search").unwrap();
    assert_eq!(commit_count(&root), 1, "the metadata commit is undone");
    // The working-tree metadata returns to the unpublished 0.0.0 state the
    // scan creates, so the asset stays visible as a local change.
    let restored = meta::read(&root, AssetKind::Skill, "web-search")
        .unwrap()
        .expect("the unpublished metadata stays in the working tree");
    assert_eq!(restored.version, "0.0.0");
    assert!(
        !state_root(&dir)
            .join("staging/skill")
            .join("web-search-0.0.1")
            .exists()
    );
    assert_eq!(
        subjects_after_abort(&root),
        "chore: initialize agent-sync store"
    );

    // A second abort has nothing left to undo.
    publish::abort(&root, &state_root(&dir), AssetKind::Skill, "web-search").unwrap();

    // The guard is still installed but the marker is gone: the next publish
    // is a fresh first publication.
    fs::remove_file(root.join("block-asset-commit")).unwrap();
    let outcome = publish::publish(
        &root,
        &state_root(&dir),
        &request(AssetKind::Skill, "web-search", None),
    )
    .unwrap();
    assert_eq!(outcome.version, "0.0.1");
}

fn subjects_after_abort(root: &Path) -> String {
    log_subjects(root, 1).into_iter().next().unwrap_or_default()
}

#[test]
fn assets_publish_committed_unpushed_can_be_pushed_later() {
    let remote = init_bare_remote();
    let remote_url = remote.path().to_string_lossy().into_owned();
    let (dir, root) = init_store(Some(&remote_url));
    write(&root, "skills/web-search/SKILL.md", "body\n");
    let missing = root.join("../no-such-remote");
    let missing = missing.to_string_lossy().replace('\\', "/");
    git_ok(&root, &["remote", "set-url", "origin", &missing]);

    let outcome = publish::publish(
        &root,
        &state_root(&dir),
        &request(AssetKind::Skill, "web-search", None),
    )
    .unwrap();
    assert!(
        !outcome.pushed,
        "the unreachable remote cannot receive the push"
    );
    assert!(!outcome.pending, "the commits themselves succeeded");
    assert_eq!(commit_count(&root), 3);

    git_ok(&root, &["remote", "set-url", "origin", &remote_url]);
    let pushed = publish::push_only(&root).unwrap();
    assert!(pushed.pushed);
    assert_eq!(pushed.ahead, 2, "the metadata and asset commits");
    assert_eq!(
        remote_subject(remote.path()),
        "skill(web-search): publish (v0.0.1)"
    );

    let idle = publish::push_only(&root).unwrap();
    assert!(!idle.pushed, "nothing is left to push");
    assert_eq!(idle.ahead, 0);
}

#[test]
fn assets_publish_add_f_bypasses_inherited_excludes_and_stays_path_limited() {
    let (_dir, root) = init_store(None);
    write(&root, "skills/web-search/SKILL.md", "body\n");
    write(&root, "notes.txt", "unrelated\n");
    // An inherited exclude that would otherwise hide every asset file from
    // `git add`: the publisher's explicit `-f` path list must bypass it.
    fs::create_dir_all(root.join(".git/info")).unwrap();
    fs::write(root.join(".git/info/exclude"), "*\n").unwrap();

    publish::publish(
        &root,
        &state_root(&_dir),
        &request(AssetKind::Skill, "web-search", None),
    )
    .unwrap();

    let committed = tree_files(&root, "skills/web-search");
    assert_eq!(committed, vec!["skills/web-search/SKILL.md"]);
    let tracked = git_ok(&root, &["ls-files"]);
    assert!(
        !tracked.lines().any(|line| line == "notes.txt"),
        "an unrelated file must not be staged: {tracked}"
    );
}

#[test]
fn assets_publish_mcp_check_carries_a_credentials_warning() {
    let (_dir, root) = init_store(None);
    write(
        &root,
        "mcp/github.toml",
        "name = \"github\"\ncommand = \"npx\"\n",
    );

    let report = check::check_tree(&root, AssetKind::Mcp, "github").unwrap();
    assert!(
        report
            .warnings
            .iter()
            .any(|finding| finding.rule == "mcp-credentials"),
        "an MCP report must warn about possible credentials: {:?}",
        report.warnings
    );
}

#[test]
fn a_publish_checks_only_the_files_that_changed() {
    let (_dir, root) = init_store(None);
    write(&root, "skills/web-search/SKILL.md", "body\n");
    write(&root, "skills/web-search/reference/notes.md", "stable\n");
    publish::publish(
        &root,
        &state_root(&_dir),
        &request(AssetKind::Skill, "web-search", None),
    )
    .unwrap();

    write(&root, "skills/web-search/SKILL.md", "new body\n");
    let report = check::check_changed(&root, AssetKind::Skill, "web-search").unwrap();
    assert_eq!(
        report.scanned,
        vec!["skills/web-search/SKILL.md".to_string()],
        "an unchanged attachment is not re-checked"
    );
}

#[test]
fn blockers_come_only_from_the_changed_files() {
    let (_dir, root) = init_store(None);
    write(&root, "skills/leaky/SKILL.md", "safe body\n");
    write(
        &root,
        "skills/leaky/reference/secret.md",
        "aws_key = AKIAABCDEFGHIJKLMNOP\n",
    );

    // The first publication deliberately allows the existing secret, which
    // committed it as part of the established tree.
    let mut allowed = request(AssetKind::Skill, "leaky", None);
    allowed.allow_secrets = true;
    publish::publish(&root, &state_root(&_dir), &allowed).unwrap();

    // Changing only the entry scans only the entry: the committed secret is
    // not a blocker again.
    write(&root, "skills/leaky/SKILL.md", "changed body\n");
    let outcome = publish::publish(
        &root,
        &state_root(&_dir),
        &request(AssetKind::Skill, "leaky", None),
    )
    .unwrap();
    assert_eq!(outcome.version, "0.0.2");

    // Touching the secret file makes it a changed file, so the check blocks.
    write(
        &root,
        "skills/leaky/reference/secret.md",
        "aws_key = AKIAABCDEFGHIJKLMNOPQ\n",
    );
    let error = publish::publish(
        &root,
        &state_root(&_dir),
        &request(AssetKind::Skill, "leaky", None),
    )
    .unwrap_err();
    assert_eq!(error.code, AgentSyncErrorCode::CheckBlocked);
}

#[test]
fn assets_publish_leaves_unrelated_files_alone() {
    let (_dir, root) = init_store(None);
    write(&root, "notes.txt", "unrelated working-tree file\n");
    write(&root, "skills/web-search/SKILL.md", "body\n");

    publish::publish(
        &root,
        &state_root(&_dir),
        &request(AssetKind::Skill, "web-search", None),
    )
    .unwrap();

    assert!(
        !commit_files(&root).contains(&"notes.txt".to_string()),
        "a publish must not stage unrelated files"
    );
    let status = git_ok(&root, &["status", "--porcelain"]);
    assert!(
        status.contains("notes.txt"),
        "the file is still untracked: {status}"
    );
}
