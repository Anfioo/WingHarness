//! B2: repository initialization, the global scan and the local state files.
//!
//! The scan cases share one process environment (`HOME` and
//! `XDG_CONFIG_HOME` isolate them from the real agent directories), so they
//! serialize on `SCAN_ENV_LOCK`: integration-test functions in one binary run
//! concurrently by default, and setting the process environment from two of
//! them at once would point the scanner at the other test's temporary home.

use std::fs;
use std::path::Path;
use std::process::Command;
use std::sync::{Mutex, MutexGuard};

/// Serializes every test that rewrites the process environment.
static SCAN_ENV_LOCK: Mutex<()> = Mutex::new(());

fn lock_scan_env() -> MutexGuard<'static, ()> {
    SCAN_ENV_LOCK
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

use agent_sync_core::assets::{
    AgentSyncErrorCode, AssetFile, AssetKind, AssetMeta, Bump, GlobalLocal, GlobalSourceMapEntry,
    GlobalSourceRef, InstalledSelection, ProjectLocal, PublishRequest, ScanOptions, ScanStatus,
    ScheduleSettings, local, meta, publish, repo, scan,
};

fn init_git(dir: &Path) {
    let status = Command::new("git")
        .args(["init", "-q"])
        .current_dir(dir)
        .status()
        .unwrap();
    assert!(status.success(), "git init failed in {}", dir.display());
}

fn git(dir: &Path, args: &[&str]) -> bool {
    Command::new("git")
        .args(args)
        .current_dir(dir)
        .status()
        .unwrap()
        .success()
}

#[test]
fn assets_scan_repo_init_writes_the_marker_and_an_initial_commit() {
    let temp = tempfile::tempdir().unwrap();
    let root = temp.path().join("store");

    let status = repo::init(&root, None).unwrap();
    assert!(status.initialized);
    assert!(status.head.is_some(), "expected the initial commit");
    assert!(status.clean, "the fresh store must be clean");

    let marker: serde_json::Value =
        serde_json::from_str(&fs::read_to_string(root.join(".agent-sync-store.json")).unwrap())
            .unwrap();
    assert_eq!(marker["schema"].as_u64(), Some(2));
    assert_eq!(marker["kind"].as_str(), Some("agent-sync-store"));

    // Byte fidelity is a store invariant: no generated `.gitignore`, and a
    // `.gitattributes` that tells git not to convert line endings.
    assert!(
        !root.join(".gitignore").exists(),
        "a new store must not generate a .gitignore"
    );
    let attributes = fs::read_to_string(root.join(".gitattributes")).unwrap();
    assert_eq!(attributes, "* -text\n");
    let autocrlf = Command::new("git")
        .args(["config", "--get", "core.autocrlf"])
        .current_dir(&root)
        .output()
        .unwrap();
    assert_eq!(
        String::from_utf8_lossy(&autocrlf.stdout).trim(),
        "false",
        "the store must disable core.autocrlf locally"
    );

    // A second init reuses the store instead of adding another commit.
    let reused = repo::init(&root, None).unwrap();
    assert_eq!(status.head, reused.head);
    assert_eq!(repo::open(&root).unwrap().head, status.head);
}

#[test]
fn assets_scan_repo_removes_a_generated_gitignore_but_keeps_custom_content() {
    let temp = tempfile::tempdir().unwrap();
    let root = temp.path().join("store");
    repo::init(&root, None).unwrap();

    // A file matching exactly the old generated set is removed on open.
    let generated: String = agent_sync_core::assets::tree::DEFAULT_STORE_IGNORES
        .iter()
        .map(|line| format!("{line}\n"))
        .collect();
    fs::write(root.join(".gitignore"), &generated).unwrap();
    assert!(git(&root, &["add", "-f", ".gitignore"]));
    assert!(git(&root, &["commit", "-qm", "old generated ignore"]));
    repo::open(&root).unwrap();
    assert!(
        !root.join(".gitignore").exists(),
        "a generated .gitignore must be removed"
    );
    assert!(root.join(".gitattributes").is_file());

    // User content is never removed.
    fs::write(root.join(".gitignore"), "my-custom-dir/\n").unwrap();
    assert!(git(&root, &["add", "-f", ".gitignore"]));
    assert!(git(&root, &["commit", "-qm", "custom ignore"]));
    repo::open(&root).unwrap();
    assert_eq!(
        fs::read_to_string(root.join(".gitignore")).unwrap(),
        "my-custom-dir/\n"
    );
}

#[test]
fn assets_scan_repo_rejects_a_v1_store() {
    let temp = tempfile::tempdir().unwrap();
    let root = temp.path().join("legacy");
    fs::create_dir_all(&root).unwrap();
    init_git(&root);
    fs::write(root.join(".shaic-store.toml"), "schema = 1\n").unwrap();

    let error = repo::open(&root).unwrap_err();
    assert_eq!(error.code, AgentSyncErrorCode::RepoSchemaUnsupported);
    let error = repo::init(&root, None).unwrap_err();
    assert_eq!(error.code, AgentSyncErrorCode::RepoSchemaUnsupported);
}

#[test]
fn assets_scan_repo_status_reports_an_uninitialized_directory() {
    let temp = tempfile::tempdir().unwrap();
    let status = repo::status(temp.path()).unwrap();
    assert!(!status.initialized);
    assert!(status.head.is_none());
    assert!(status.remote.is_none());

    let error = repo::open(temp.path()).unwrap_err();
    assert_eq!(error.code, AgentSyncErrorCode::RepoNotInitialized);
}

#[test]
fn assets_scan_repo_init_clones_and_pushes_the_initial_commit() {
    let temp = tempfile::tempdir().unwrap();
    let bare = temp.path().join("bare");
    fs::create_dir_all(&bare).unwrap();
    assert!(git(&bare, &["init", "--bare", "-q"]));

    let remote = bare.to_string_lossy().into_owned();
    let root = temp.path().join("store");
    let status = repo::init(&root, Some(&remote)).unwrap();
    assert!(status.initialized);
    assert!(status.remote.is_some());

    let output = Command::new("git")
        .args(["rev-list", "--count", "--all"])
        .current_dir(&bare)
        .output()
        .unwrap();
    let count: usize = String::from_utf8_lossy(&output.stdout)
        .trim()
        .parse()
        .unwrap_or(0);
    assert!(count >= 1, "the initial commit was not pushed");
}

fn sample_global() -> GlobalLocal {
    GlobalLocal {
        schema: 1,
        remote: Some("git@example.com:me/assets.git".to_string()),
        repo_path: "/data/agent-sync/repo".to_string(),
        installed: InstalledSelection {
            skills: vec!["web-search".to_string()],
            mcp: vec!["github".to_string()],
            agents: Vec::new(),
        },
        install_targets: vec!["claude-code".to_string()],
        install_map: Vec::new(),
        source_map: vec![GlobalSourceMapEntry {
            asset_type: AssetKind::Skill,
            asset_id: "web-search".to_string(),
            sources: vec![GlobalSourceRef {
                agent: "claude-code".to_string(),
                scope: "global".to_string(),
                root: "/home/me/.claude".to_string(),
                relative_path: "skills/web-search".to_string(),
                priority: 0,
            }],
        }],
        projects: Vec::new(),
        trust: Vec::new(),
        schedule: ScheduleSettings {
            enabled: true,
            interval_minutes: 360,
        },
        last_sync: None,
    }
}

#[test]
fn assets_scan_local_global_round_trips_and_recovers_from_corruption() {
    let temp = tempfile::tempdir().unwrap();
    let path = temp.path().join("agent-sync").join("global.local.json");

    let defaults = local::read_global(&path).unwrap();
    assert_eq!(defaults, local::default_global());
    assert_eq!(defaults.schema, 1);
    assert!(!defaults.schedule.enabled);

    let value = sample_global();
    local::write_global_atomic(&path, &value).unwrap();
    assert_eq!(local::read_global(&path).unwrap(), value);

    let raw: serde_json::Value = serde_json::from_str(&fs::read_to_string(&path).unwrap()).unwrap();
    assert!(raw.get("installTargets").is_some());
    assert!(raw.get("repoPath").is_some());
    assert!(raw.get("lastSync").is_some());
    assert_eq!(raw["sourceMap"][0]["assetId"], "web-search");
    assert_eq!(
        raw["sourceMap"][0]["sources"][0]["relativePath"],
        "skills/web-search"
    );

    fs::write(&path, "{ this is not json").unwrap();
    let recovered = local::read_global(&path).unwrap();
    assert_eq!(recovered, local::default_global());

    let backups: Vec<String> = fs::read_dir(path.parent().unwrap())
        .unwrap()
        .filter_map(|entry| entry.ok())
        .map(|entry| entry.file_name().to_string_lossy().into_owned())
        .filter(|name| name.starts_with("global.local.json.bak-"))
        .collect();
    assert_eq!(backups.len(), 1, "expected one .bak file: {backups:?}");
}

fn sample_project(root: &Path) -> ProjectLocal {
    ProjectLocal {
        schema: 1,
        project_id: "demo".to_string(),
        project_root: root.display().to_string(),
        remote: None,
        branch: "project/demo".to_string(),
        worktree_path: String::new(),
        included: InstalledSelection::default(),
        source_map: Vec::new(),
        schedule: ScheduleSettings {
            enabled: false,
            interval_minutes: 0,
        },
        promoted_to_global: Vec::new(),
        last_sync: None,
    }
}

#[test]
fn assets_scan_project_local_round_trips_and_checks_git_tracking() {
    let temp = tempfile::tempdir().unwrap();

    // A git repository: an untracked `.local` is written and ignored.
    let project = temp.path().join("project");
    fs::create_dir_all(&project).unwrap();
    init_git(&project);
    let path = project.join(".agent-sync.local.json");
    let value = sample_project(&project);
    local::write_project_atomic(&path, &value).unwrap();
    assert_eq!(local::read_project(&path).unwrap(), value);
    let ignore = fs::read_to_string(project.join(".gitignore")).unwrap();
    assert!(
        ignore
            .lines()
            .any(|line| line.trim() == ".agent-sync.local.json")
    );

    // A directory that is not a git repository: no `.gitignore` is created.
    let plain = temp.path().join("plain");
    fs::create_dir_all(&plain).unwrap();
    let plain_path = plain.join(".agent-sync.local.json");
    local::write_project_atomic(&plain_path, &sample_project(&plain)).unwrap();
    assert!(plain_path.is_file());
    assert!(!plain.join(".gitignore").exists());

    // Once git tracks the file, writing it again is refused with the hint.
    // `-f` is needed because the previous write added the ignore entry.
    assert!(git(&project, &["add", "-f", ".agent-sync.local.json"]));
    let error = local::write_project_atomic(&path, &value).unwrap_err();
    assert_eq!(error.code, AgentSyncErrorCode::InvalidInput);
    assert!(
        error.message.contains("git rm --cached"),
        "unexpected message: {}",
        error.message
    );
}

#[test]
fn assets_scan_scan_imports_global_assets_byte_for_byte_and_reports_conflicts() {
    let _env = lock_scan_env();
    let home = tempfile::tempdir().unwrap();
    unsafe {
        std::env::set_var("HOME", home.path());
        // OpenCode's global root prefers XDG_CONFIG_HOME; keep it inside the
        // fake home so the real machine's config is never read.
        std::env::set_var("XDG_CONFIG_HOME", home.path().join(".config"));
    }

    // --- a skill with an attachment, a nested .git and an oversized file ---
    let claude_skill = home.path().join(".claude/skills/demo-skill");
    fs::create_dir_all(claude_skill.join("reference")).unwrap();
    fs::create_dir_all(claude_skill.join(".git")).unwrap();
    let entry_a = b"---\nname: demo-skill\ndescription: from claude\n---\n\nBody A.\n";
    let attachment = [0u8, 0xFF, b'\r', b'\n', b'x'];
    fs::write(claude_skill.join("SKILL.md"), entry_a).unwrap();
    fs::write(claude_skill.join("reference/api.md"), attachment).unwrap();
    fs::write(claude_skill.join(".env"), "SECRET=changeme\n").unwrap();
    fs::write(claude_skill.join(".git/config"), "[core]\n").unwrap();
    fs::write(
        claude_skill.join("large.bin"),
        vec![0u8; (5 * 1024 * 1024) + 1],
    )
    .unwrap();

    // A non-ID directory name is normalized, not rejected.
    let spaced_skill = home.path().join(".claude/skills/My Skill");
    fs::create_dir_all(&spaced_skill).unwrap();
    fs::write(spaced_skill.join("SKILL.md"), "---\nname: mine\n---\n").unwrap();

    // A flat skill file is not a directory asset.
    fs::write(home.path().join(".claude/skills/loose.md"), "loose\n").unwrap();

    // The same ID from another agent with different bytes: reported, not
    // silently overwritten.
    let codex_skill = home.path().join(".codex/skills/demo-skill");
    fs::create_dir_all(&codex_skill).unwrap();
    fs::write(
        codex_skill.join("SKILL.md"),
        "---\nname: demo-skill\n---\n\nBody B from codex.\n",
    )
    .unwrap();

    // --- an agent single file ---
    let agents_dir = home.path().join(".claude/agents");
    fs::create_dir_all(&agents_dir).unwrap();
    let agent_source = b"---\nname: reviewer\n---\n\nReviews things.\n";
    fs::write(agents_dir.join("reviewer.md"), agent_source).unwrap();

    // --- an MCP server in Claude's shared config ---
    let claude_json = serde_json::json!({
        "mcpServers": {
            "github": {
                "command": "npx",
                "args": ["-y", "server-github"],
                "env": { "TOKEN": "literal-not-a-real-token" }
            }
        }
    });
    fs::write(
        home.path().join(".claude.json"),
        serde_json::to_string_pretty(&claude_json).unwrap(),
    )
    .unwrap();

    let store_home = tempfile::tempdir().unwrap();
    let store = store_home.path().join("store");
    repo::init(&store, None).unwrap();

    let report = scan::scan_global(&store, &ScanOptions { overwrite: false }).unwrap();

    let skill = report
        .assets
        .iter()
        .find(|asset| asset.kind == AssetKind::Skill && asset.id == "demo-skill")
        .expect("demo-skill should be reported");
    assert_eq!(skill.status, ScanStatus::New);
    assert_eq!(skill.source, "claude-code");
    let skill_paths: Vec<&str> = skill
        .files
        .iter()
        .map(|file| file.relative_path.as_str())
        .collect();
    let mut sorted_paths = skill_paths.clone();
    sorted_paths.sort();
    assert_eq!(sorted_paths, vec!["SKILL.md", "reference/api.md"]);
    assert!(
        !skill.conflicts.is_empty(),
        "the codex source differs and must be reported"
    );
    assert!(
        report
            .conflicts
            .iter()
            .any(|conflict| conflict.contains("codex") && conflict.contains("claude-code")),
        "conflict list did not name both sources: {:?}",
        report.conflicts
    );

    assert!(report.assets.iter().any(|asset| {
        asset.kind == AssetKind::Skill && asset.id == "my-skill" && asset.status == ScanStatus::New
    }));
    let agent = report
        .assets
        .iter()
        .find(|asset| asset.kind == AssetKind::Agent && asset.id == "reviewer")
        .expect("reviewer should be reported");
    assert_eq!(agent.status, ScanStatus::New);
    assert_eq!(agent.files[0].relative_path, "AGENT.md");
    let mcp = report
        .assets
        .iter()
        .find(|asset| asset.kind == AssetKind::Mcp && asset.id == "github")
        .expect("github should be reported");
    assert_eq!(mcp.status, ScanStatus::New);
    assert_eq!(mcp.files[0].relative_path, "github.toml");

    // Bytes are preserved exactly, and the skipped files never land.
    assert_eq!(
        fs::read(store.join("skills/demo-skill/SKILL.md")).unwrap(),
        entry_a.to_vec()
    );
    assert_eq!(
        fs::read(store.join("skills/demo-skill/reference/api.md")).unwrap(),
        attachment.to_vec()
    );
    assert!(!store.join("skills/demo-skill/.git").exists());
    assert!(!store.join("skills/demo-skill/large.bin").exists());
    // Built-in ignored files are never copied into the store working tree and
    // are reported as excluded instead.
    assert!(
        !store.join("skills/demo-skill/.env").exists(),
        "the .env must not be copied into the repository"
    );
    assert!(
        skill
            .excluded
            .iter()
            .any(|file| file.path == ".env" && file.layer == "builtin"),
        "the report should list the excluded .env: {:?}",
        skill.excluded
    );
    assert_eq!(
        fs::read(store.join("agents/reviewer/AGENT.md")).unwrap(),
        agent_source.to_vec()
    );

    // The source directories are untouched.
    assert_eq!(
        fs::read(claude_skill.join("SKILL.md")).unwrap(),
        entry_a.to_vec()
    );

    let toml = fs::read_to_string(store.join("mcp/github.toml")).unwrap();
    let server = agent_sync_core::mcp::parse_mcp_toml(&toml).unwrap();
    assert_eq!(server.name, "github");
    assert_eq!(server.command, "npx");
    assert_eq!(server.args, vec!["-y", "server-github"]);

    // The scan writes working-tree metadata at 0.0.0 for every asset, so the
    // list can show it as an unpublished local change. The working tree is
    // dirty until a publish commits it.
    let stored = meta::read(&store, AssetKind::Skill, "demo-skill")
        .unwrap()
        .expect("the scan creates the metadata");
    assert_eq!(stored.version, "0.0.0");
    assert_eq!(stored.schema, meta::META_SCHEMA);
    assert_eq!(
        stored.content_digest.as_deref(),
        Some(
            agent_sync_core::assets::tree::digest_from_files(AssetKind::Skill, &stored.files)
                .as_str()
        )
    );
    let stored_paths: Vec<&str> = stored
        .files
        .iter()
        .map(|file| file.relative_path.as_str())
        .collect();
    assert_eq!(stored_paths, vec!["SKILL.md", "reference/api.md"]);
    assert!(!repo::status(&store).unwrap().clean);

    // The source ledger records the root plus the real relative path.
    let source_map = report
        .source_map
        .iter()
        .find(|entry| entry.asset_type == AssetKind::Skill && entry.asset_id == "demo-skill")
        .expect("demo-skill should be in the source map");
    let claude_source = source_map
        .sources
        .iter()
        .find(|source| source.agent == "claude-code")
        .unwrap();
    assert_eq!(
        Path::new(&claude_source.root).join(&claude_source.relative_path),
        claude_skill
    );
    assert_eq!(claude_source.relative_path, "skills/demo-skill");

    let skipped = report.skipped.join("\n");
    assert!(skipped.contains("nested .git"), "{skipped}");
    assert!(skipped.contains("oversized"), "{skipped}");
    assert!(skipped.contains("flat skill file"), "{skipped}");
}

/// A re-scan compares against the working-tree metadata and reports a changed
/// asset, then a second scan with identical content reports it unchanged.
#[test]
fn assets_scan_scan_reports_changed_and_then_unchanged() {
    let _env = lock_scan_env();
    let home = tempfile::tempdir().unwrap();
    unsafe {
        std::env::set_var("HOME", home.path());
        std::env::set_var("XDG_CONFIG_HOME", home.path().join(".config"));
    }
    let skill = home.path().join(".claude/skills/demo-skill");
    fs::create_dir_all(&skill).unwrap();
    fs::write(skill.join("SKILL.md"), "from the machine\n").unwrap();

    let store_home = tempfile::tempdir().unwrap();
    let store = store_home.path().join("store");
    repo::init(&store, None).unwrap();

    // An existing (scan-created) metadata file that records older content.
    let old_files = vec![AssetFile {
        relative_path: "SKILL.md".to_string(),
        digest: format!("sha256:{}", "ab".repeat(32)),
        size: 15,
    }];
    meta::write(
        &store,
        &AssetMeta {
            schema: meta::META_SCHEMA,
            kind: AssetKind::Skill,
            id: "demo-skill".to_string(),
            name: "Demo".to_string(),
            description: String::new(),
            remark: "keep me".to_string(),
            version: "0.0.0".to_string(),
            deleted: false,
            content_digest: Some(agent_sync_core::assets::tree::digest_from_files(
                AssetKind::Skill,
                &old_files,
            )),
            entry: Some("SKILL.md".to_string()),
            files: old_files,
            exclude: Vec::new(),
            include: Vec::new(),
            created_at: 1,
            updated_at: 1,
            base_global_version: None,
            supported_agents: Vec::new(),
            large_files: Vec::new(),
        },
    )
    .unwrap();

    let report = scan::scan_global(&store, &ScanOptions { overwrite: false }).unwrap();
    let asset = report
        .assets
        .iter()
        .find(|asset| asset.id == "demo-skill")
        .unwrap();
    assert_eq!(asset.status, ScanStatus::Changed);
    assert!(asset.changes.iter().any(|change| {
        change.path == "SKILL.md"
            && change.status == agent_sync_core::assets::ScanFileStatus::Modified
    }));
    assert_eq!(
        fs::read_to_string(store.join("skills/demo-skill/SKILL.md")).unwrap(),
        "from the machine\n"
    );
    // The user's remark survives the refresh.
    let stored = meta::read(&store, AssetKind::Skill, "demo-skill")
        .unwrap()
        .unwrap();
    assert_eq!(stored.remark, "keep me");
    assert_eq!(stored.version, "0.0.0");

    let report = scan::scan_global(&store, &ScanOptions { overwrite: false }).unwrap();
    let asset = report
        .assets
        .iter()
        .find(|asset| asset.id == "demo-skill")
        .unwrap();
    assert_eq!(asset.status, ScanStatus::Unchanged);
}

/// An ignored `.env` is not copied and never makes the next scan look
/// conflicted: the scan digest covers the same publishable set the publisher
/// records.
#[test]
fn assets_scan_env_is_not_copied_and_does_not_create_a_false_conflict() {
    let _env = lock_scan_env();
    let home = tempfile::tempdir().unwrap();
    unsafe {
        std::env::set_var("HOME", home.path());
        std::env::set_var("XDG_CONFIG_HOME", home.path().join(".config"));
    }
    let skill = home.path().join(".claude/skills/demo-skill");
    fs::create_dir_all(&skill).unwrap();
    fs::write(skill.join("SKILL.md"), "body\n").unwrap();
    fs::write(skill.join(".env"), "SECRET=changeme\n").unwrap();

    let store_home = tempfile::tempdir().unwrap();
    let store = store_home.path().join("store");
    repo::init(&store, None).unwrap();

    let first = scan::scan_global(&store, &ScanOptions { overwrite: false }).unwrap();
    let asset = first
        .assets
        .iter()
        .find(|asset| asset.id == "demo-skill")
        .unwrap();
    assert_eq!(asset.status, ScanStatus::New);
    assert!(!store.join("skills/demo-skill/.env").exists());
    assert_eq!(asset.files.len(), 1);
    assert_eq!(asset.files[0].relative_path, "SKILL.md");

    let second = scan::scan_global(&store, &ScanOptions { overwrite: false }).unwrap();
    let asset = second
        .assets
        .iter()
        .find(|asset| asset.id == "demo-skill")
        .unwrap();
    assert_eq!(
        asset.status,
        ScanStatus::Unchanged,
        "the .env must not take part in the scan digest"
    );
    assert!(second.conflicts.is_empty());

    // The scan-created metadata is unpublished at 0.0.0; the first publish
    // bumps it to 0.0.1.
    let outcome = publish::publish(
        &store,
        &store_home.path().join("state"),
        &PublishRequest {
            kind: AssetKind::Skill,
            id: "demo-skill".to_string(),
            subject: None,
            bump: Bump::Patch,
            allow_secrets: false,
        },
    )
    .unwrap();
    assert_eq!(outcome.version, "0.0.1");

    // A normal scan of an already-published asset must publish the next
    // version. The scan writes the new digest into the working-tree metadata;
    // the bump must still come from the metadata committed at HEAD.
    fs::write(skill.join("SKILL.md"), "body changed\n").unwrap();
    let third = scan::scan_global(&store, &ScanOptions { overwrite: false }).unwrap();
    let asset = third
        .assets
        .iter()
        .find(|asset| asset.id == "demo-skill")
        .unwrap();
    assert_eq!(asset.status, ScanStatus::Changed);

    let outcome = publish::publish(
        &store,
        &store_home.path().join("state"),
        &PublishRequest {
            kind: AssetKind::Skill,
            id: "demo-skill".to_string(),
            subject: None,
            bump: Bump::Patch,
            allow_secrets: false,
        },
    )
    .unwrap();
    assert_eq!(outcome.version, "0.0.2");
}

/// Needs B1's `meta::read`.
#[test]
fn assets_scan_scan_skips_a_tombstoned_asset() {
    let _env = lock_scan_env();
    let home = tempfile::tempdir().unwrap();
    unsafe {
        std::env::set_var("HOME", home.path());
        std::env::set_var("XDG_CONFIG_HOME", home.path().join(".config"));
    }
    let skill = home.path().join(".claude/skills/demo-skill");
    fs::create_dir_all(&skill).unwrap();
    fs::write(skill.join("SKILL.md"), "still on disk\n").unwrap();

    let store_home = tempfile::tempdir().unwrap();
    let store = store_home.path().join("store");
    repo::init(&store, None).unwrap();
    fs::create_dir_all(store.join("meta/skill")).unwrap();
    let meta = serde_json::json!({
        "schema": 1,
        "type": "skill",
        "id": "demo-skill",
        "name": "Demo",
        "description": "",
        "remark": "",
        "version": "0.0.1",
        "deleted": true,
        "contentDigest": null,
        "entry": "SKILL.md",
        "createdAt": 0,
        "updatedAt": 0,
        "baseGlobalVersion": null,
        "supportedAgents": [],
        "largeFiles": []
    });
    fs::write(
        store.join("meta/skill/demo-skill.json"),
        serde_json::to_string_pretty(&meta).unwrap(),
    )
    .unwrap();

    let report = scan::scan_global(&store, &ScanOptions { overwrite: false }).unwrap();
    assert!(!report.assets.iter().any(|asset| asset.id == "demo-skill"));
    assert!(
        report
            .skipped
            .iter()
            .any(|entry| entry.contains("marked deleted"))
    );
}

/// The same MCP server wired differently per agent (extra env, different command
/// shape) is one normalized definition, not a conflict. Skills with identical
/// publishable bytes follow the same rule.
#[test]
fn assets_scan_identical_normalized_sources_do_not_conflict() {
    let _env = lock_scan_env();
    let home = tempfile::tempdir().unwrap();
    unsafe {
        std::env::set_var("HOME", home.path());
        std::env::set_var("XDG_CONFIG_HOME", home.path().join(".config"));
    }

    let claude = serde_json::json!({
        "mcpServers": {
            "agentmemory": {
                "command": "cmd",
                "args": ["/c", "npx", "-y", "@agentmemory/mcp"],
                "env": {
                    "AGENTMEMORY_URL": "http://localhost:3111",
                    "AGENTMEMORY_SECRET": "${AGENTMEMORY_SECRET:-}",
                    "AGENTMEMORY_TOOLS": "${AGENTMEMORY_TOOLS:-all}"
                }
            }
        }
    });
    fs::write(
        home.path().join(".claude.json"),
        serde_json::to_string_pretty(&claude).unwrap(),
    )
    .unwrap();

    let codex = home.path().join(".codex");
    fs::create_dir_all(&codex).unwrap();
    fs::write(
        codex.join("config.toml"),
        r#"
[mcp_servers.agentmemory]
command = "cmd"
args = ["/c", "npx", "-y", "@agentmemory/mcp"]

[mcp_servers.agentmemory.env]
AGENTMEMORY_URL = "http://localhost:3111"
"#,
    )
    .unwrap();

    let opencode = home.path().join(".config/opencode");
    fs::create_dir_all(&opencode).unwrap();
    fs::write(
        opencode.join("opencode.json"),
        serde_json::to_string_pretty(&serde_json::json!({
            "mcp": {
                "agentmemory": {
                    "type": "local",
                    "command": ["cmd", "/c", "npx", "-y", "@agentmemory/mcp"],
                    "enabled": true
                }
            }
        }))
        .unwrap(),
    )
    .unwrap();

    // Identical skill bytes from two agents are also not a conflict.
    for root in [home.path().join(".claude"), home.path().join(".codex")] {
        let skill = root.join("skills/shared");
        fs::create_dir_all(&skill).unwrap();
        fs::write(skill.join("SKILL.md"), "same bytes\n").unwrap();
    }

    let store_home = tempfile::tempdir().unwrap();
    let store = store_home.path().join("store");
    repo::init(&store, None).unwrap();

    let report = scan::scan_global(&store, &ScanOptions { overwrite: false }).unwrap();
    assert!(
        report.conflicts.is_empty(),
        "identical normalized sources must not conflict: {:?}",
        report.conflicts
    );

    let mcp = report
        .assets
        .iter()
        .find(|asset| asset.kind == AssetKind::Mcp && asset.id == "agentmemory")
        .expect("agentmemory should be reported");
    assert_eq!(mcp.source, "claude-code");
    assert!(mcp.conflicts.is_empty());
    let published = fs::read_to_string(store.join("mcp/agentmemory.toml")).unwrap();
    assert!(
        published.contains("AGENTMEMORY_SECRET"),
        "the winning source's env is kept: {published}"
    );

    let skill = report
        .assets
        .iter()
        .find(|asset| asset.kind == AssetKind::Skill && asset.id == "shared")
        .expect("shared should be reported");
    assert!(skill.conflicts.is_empty());
}
