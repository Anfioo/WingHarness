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
    AgentSyncErrorCode, AssetKind, GlobalLocal, InstalledSelection, ProjectLocal, ScanOptions,
    ScanStatus, ScheduleSettings, local, repo, scan,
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

    let ignore = fs::read_to_string(root.join(".gitignore")).unwrap();
    for line in [
        ".env",
        ".env.*",
        "*.pem",
        "*.key",
        "id_rsa*",
        ".DS_Store",
        "node_modules/",
    ] {
        assert!(
            ignore.lines().any(|existing| existing.trim() == line),
            "the generated .gitignore is missing {line:?}:\n{ignore}"
        );
    }

    // A second init reuses the store instead of adding another commit.
    let reused = repo::init(&root, None).unwrap();
    assert_eq!(status.head, reused.head);
    assert_eq!(repo::open(&root).unwrap().head, status.head);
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
        trust: Vec::new(),
        schedule: ScheduleSettings {
            enabled: true,
            interval_minutes: 360,
        },
        ignore_overrides: Vec::new(),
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

    // Scan writes drafts only: no metadata, and the working tree is dirty.
    assert!(!store.join("meta").exists());
    assert!(!repo::status(&store).unwrap().clean);

    let skipped = report.skipped.join("\n");
    assert!(skipped.contains("nested .git"), "{skipped}");
    assert!(skipped.contains("oversized"), "{skipped}");
    assert!(skipped.contains("flat skill file"), "{skipped}");
}

/// Needs B1's `tree::collect_tree` and `meta::read`.
#[test]
fn assets_scan_scan_reports_a_conflict_against_the_repository_draft() {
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
    fs::create_dir_all(store.join("skills/demo-skill")).unwrap();
    fs::write(
        store.join("skills/demo-skill/SKILL.md"),
        "drafted earlier\n",
    )
    .unwrap();

    let report = scan::scan_global(&store, &ScanOptions { overwrite: false }).unwrap();
    let asset = report
        .assets
        .iter()
        .find(|asset| asset.id == "demo-skill")
        .unwrap();
    assert_eq!(asset.status, ScanStatus::Conflict);
    assert_eq!(
        fs::read_to_string(store.join("skills/demo-skill/SKILL.md")).unwrap(),
        "drafted earlier\n",
        "a conflict must not overwrite the draft"
    );

    let report = scan::scan_global(&store, &ScanOptions { overwrite: true }).unwrap();
    let asset = report
        .assets
        .iter()
        .find(|asset| asset.id == "demo-skill")
        .unwrap();
    assert_eq!(asset.status, ScanStatus::Changed);
    assert_eq!(
        fs::read_to_string(store.join("skills/demo-skill/SKILL.md")).unwrap(),
        "from the machine\n"
    );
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
