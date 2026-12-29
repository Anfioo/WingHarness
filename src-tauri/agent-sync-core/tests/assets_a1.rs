//! A1 integration cases that the per-lane suites do not cover:
//!
//! - a scan draft has no metadata yet; the first publish must start at
//!   `0.0.1` and produce both segments;
//! - attachment bytes, including non-UTF-8 payloads, survive the publish;
//! - the committed tree digest matches the metadata digest;
//! - an empty selection set is a hard no-op even on an initialized store.

use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;

use agent_sync_core::assets::{
    AssetKind, Bump, InstalledSelection, PublishRequest, install, meta, publish, repo, tree,
};

fn init_store() -> (tempfile::TempDir, PathBuf) {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().join("repo");
    repo::init(&root, None).unwrap();
    (dir, root)
}

fn state_root(dir: &tempfile::TempDir) -> PathBuf {
    dir.path().join("state")
}

fn write_bytes(root: &Path, relative: &str, contents: &[u8]) {
    let path = root.join(relative);
    fs::create_dir_all(path.parent().unwrap()).unwrap();
    fs::write(path, contents).unwrap();
}

fn request(kind: AssetKind, id: &str) -> PublishRequest {
    PublishRequest {
        kind,
        id: id.to_string(),
        subject: Some("a1 test".to_string()),
        bump: Bump::Patch,
        allow_secrets: false,
    }
}

fn git_ok(root: &Path, args: &[&str]) -> String {
    let output = Command::new("git")
        .current_dir(root)
        .args(args)
        .output()
        .expect("run git");
    assert!(
        output.status.success(),
        "git {args:?} failed: {}",
        String::from_utf8_lossy(&output.stderr)
    );
    String::from_utf8_lossy(&output.stdout).into_owned()
}

fn head_bytes(root: &Path, path: &str) -> Vec<u8> {
    let output = Command::new("git")
        .current_dir(root)
        .args(["show", &format!("HEAD:{path}")])
        .output()
        .expect("run git");
    assert!(
        output.status.success(),
        "git show HEAD:{path} failed: {}",
        String::from_utf8_lossy(&output.stderr)
    );
    output.stdout
}

/// A scan draft lands in the working tree without metadata. Publishing it
/// must create the metadata, start at `0.0.1`, commit the metadata and the
/// asset separately, keep the binary attachment byte-for-byte and record a
/// digest that matches the committed tree.
#[test]
fn assets_a1_scanned_draft_publishes_at_0_0_1_with_byte_fidelity() {
    let (dir, root) = init_store();

    let entry = b"---\nname: demo\ndescription: demo skill\n---\nbody\n".to_vec();
    // Invalid UTF-8 on purpose: the publisher must not decode or re-encode it.
    let attachment = vec![0x00, 0xff, 0xfe, 0x80, 0x41, 0x42, 0x00, 0x7f];
    write_bytes(&root, "skills/demo/SKILL.md", &entry);
    write_bytes(&root, "skills/demo/reference/blob.bin", &attachment);

    assert!(meta::list(&root).unwrap().is_empty());

    let outcome =
        publish::publish(&root, &state_root(&dir), &request(AssetKind::Skill, "demo")).unwrap();
    assert_eq!(outcome.version, "0.0.1");
    assert!(outcome.asset_commit.is_some());

    let stored = meta::read(&root, AssetKind::Skill, "demo")
        .unwrap()
        .expect("the first publish writes the metadata");
    assert_eq!(stored.version, "0.0.1");
    assert!(!stored.deleted);

    let tree = tree::collect_tree(&root, AssetKind::Skill, "demo").unwrap();
    assert_eq!(stored.content_digest.as_deref(), Some(tree.digest.as_str()));
    assert_eq!(
        head_bytes(&root, "skills/demo/reference/blob.bin"),
        attachment
    );
    assert_eq!(head_bytes(&root, "skills/demo/SKILL.md"), entry);

    let head_paths = git_ok(&root, &["show", "--name-only", "--format=", "HEAD"]);
    assert_eq!(
        head_paths.trim(),
        "skills/demo/SKILL.md\nskills/demo/reference/blob.bin"
    );
    let meta_paths = git_ok(&root, &["show", "--name-only", "--format=", "HEAD~1"]);
    assert_eq!(meta_paths.trim(), "meta/skill/demo.json");
}

/// The second publish bumps the patch version and again commits metadata
/// before assets.
#[test]
fn assets_a1_second_publish_bumps_and_keeps_the_two_segments() {
    let (dir, root) = init_store();
    write_bytes(&root, "skills/demo/SKILL.md", b"first");

    let first =
        publish::publish(&root, &state_root(&dir), &request(AssetKind::Skill, "demo")).unwrap();
    assert_eq!(first.version, "0.0.1");

    write_bytes(&root, "skills/demo/SKILL.md", b"second");
    let second =
        publish::publish(&root, &state_root(&dir), &request(AssetKind::Skill, "demo")).unwrap();
    assert_eq!(second.version, "0.0.2");

    let stored = meta::read(&root, AssetKind::Skill, "demo")
        .unwrap()
        .expect("the second publish updates the metadata");
    let tree = tree::collect_tree(&root, AssetKind::Skill, "demo").unwrap();
    assert_eq!(stored.content_digest.as_deref(), Some(tree.digest.as_str()));

    let head_paths = git_ok(&root, &["show", "--name-only", "--format=", "HEAD"]);
    assert_eq!(head_paths.trim(), "skills/demo/SKILL.md");
    let meta_paths = git_ok(&root, &["show", "--name-only", "--format=", "HEAD~1"]);
    assert_eq!(meta_paths.trim(), "meta/skill/demo.json");
}

/// An empty selection set must not plan any write or delete, even when the
/// store exists and the target agents are selected.
#[test]
fn assets_a1_empty_selection_is_a_noop_on_an_initialized_store() {
    let (dir, root) = init_store();
    let selection = InstalledSelection::default();
    let plan = install::plan_install(
        &root,
        &state_root(&dir),
        &selection,
        &["claude-code".to_string()],
        None,
    )
    .unwrap();
    assert!(plan.writes.is_empty());
    assert!(plan.deletes.is_empty());
    assert!(plan.warnings.is_empty());
    assert!(plan.skipped.is_empty());
}
