//! Local-sync coverage for the round that adds project targets,
//! `supportedAgents` provenance, the skill single-file translation, region
//! unioning, target-level ledger updates and the v2 MCP install path.

use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::{Mutex, MutexGuard, OnceLock};

use agent_sync_core::assets::{
    AssetKind, AssetMeta, GlobalLocal, InstallMapEntry, InstalledSelection, UninstallMode,
    UninstallRequest, install, local, meta, publish, repo, scan, scan_import, sync, tree,
};
use agent_sync_core::materialize::writer;

fn lock_env() -> MutexGuard<'static, ()> {
    static LOCK: OnceLock<Mutex<()>> = OnceLock::new();
    LOCK.get_or_init(|| Mutex::new(()))
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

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

fn asset_meta(kind: AssetKind, id: &str, entry: Option<&str>, supported: &[&str]) -> AssetMeta {
    AssetMeta {
        schema: meta::META_SCHEMA,
        kind,
        id: id.to_string(),
        name: id.to_string(),
        description: String::new(),
        remark: String::new(),
        version: "0.0.1".to_string(),
        deleted: false,
        content_digest: None,
        entry: entry.map(String::from),
        files: Vec::new(),
        exclude: Vec::new(),
        include: Vec::new(),
        created_at: 0,
        base_global_version: None,
        supported_agents: supported.iter().map(|agent| (*agent).to_string()).collect(),
        large_files: Vec::new(),
    }
}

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

    let entry = match kind {
        AssetKind::Skill => Some("SKILL.md"),
        AssetKind::Agent => Some("AGENT.md"),
        AssetKind::Mcp => None,
    };
    let mut meta = asset_meta(kind, id, entry, supported);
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

fn selection_mcp(ids: &[&str]) -> InstalledSelection {
    InstalledSelection {
        mcp: ids.iter().map(|id| (*id).to_string()).collect(),
        ..InstalledSelection::default()
    }
}

fn targets(ids: &[&str]) -> Vec<String> {
    ids.iter().map(|id| (*id).to_string()).collect()
}

fn state_root(temp: &Path) -> PathBuf {
    temp.join("agent-sync").join("state")
}

fn git_output(dir: &Path, args: &[&str]) -> String {
    let output = Command::new("git")
        .args(args)
        .current_dir(dir)
        .output()
        .unwrap();
    assert!(
        output.status.success(),
        "git {args:?} failed in {}: {}",
        dir.display(),
        String::from_utf8_lossy(&output.stderr)
    );
    String::from_utf8(output.stdout).unwrap().trim().to_string()
}

fn push_to_remote(repo_root: &Path, remote: &Path) -> String {
    fs::create_dir_all(remote).unwrap();
    git(remote, &["init", "--bare", "-q"]);
    git(
        repo_root,
        &["remote", "add", "origin", &remote.display().to_string()],
    );
    let branch = git_output(repo_root, &["rev-parse", "--abbrev-ref", "HEAD"]);
    git(repo_root, &["push", "-q", "-u", "origin", &branch]);
    branch
}

fn clone_remote(remote: &Path, branch: &str, destination: &Path) {
    let output = Command::new("git")
        .args([
            "clone",
            "-q",
            "-b",
            branch,
            &remote.display().to_string(),
            &destination.display().to_string(),
        ])
        .output()
        .unwrap();
    assert!(
        output.status.success(),
        "git clone failed: {}",
        String::from_utf8_lossy(&output.stderr)
    );
    // The test environment has no global git identity.
    git(destination, &["config", "user.email", "test@example.com"]);
    git(destination, &["config", "user.name", "Test"]);
}

fn find_entry<'a>(ledger: &'a GlobalLocal, kind: AssetKind, id: &str) -> &'a InstallMapEntry {
    ledger
        .install_map
        .iter()
        .find(|entry| entry.asset_type == kind && entry.asset_id == id)
        .unwrap_or_else(|| panic!("missing {kind:?}/{id} in {:?}", ledger.install_map))
}

// ---------------------------------------------------------------------------
// supportedAgents: scan union, preservation, metadata-only edit
// ---------------------------------------------------------------------------

#[test]
fn scan_writes_the_union_of_source_agents_and_preserves_a_user_edit() {
    let _env = lock_env();
    let home = tempfile::tempdir().unwrap();
    unsafe {
        std::env::set_var("HOME", home.path());
        std::env::set_var("XDG_CONFIG_HOME", home.path().join(".config"));
    }
    let temp = tempfile::tempdir().unwrap();
    let root = new_repo(temp.path());

    for (agent_dir, body) in [
        (".claude/skills/shared", "first body\n"),
        (".codex/skills/shared", "first body\n"),
    ] {
        let dir = home.path().join(agent_dir);
        fs::create_dir_all(&dir).unwrap();
        fs::write(
            dir.join("SKILL.md"),
            format!("---\nname: shared\ndescription: x\n---\n\n{body}"),
        )
        .unwrap();
    }

    let index_path = temp.path().join("scan/index.json");
    scan::scan_global(&root, &index_path).unwrap();
    scan_import::import_candidate(&root, &index_path, AssetKind::Skill, "shared").unwrap();
    let scanned = meta::read(&root, AssetKind::Skill, "shared")
        .unwrap()
        .expect("metadata");
    assert_eq!(
        scanned.supported_agents,
        vec!["claude-code".to_string(), "codex".to_string()],
        "a new asset records every source agent, not only the winner"
    );

    // The user narrows the set; a later import must not overwrite it, even
    // when the content changes.
    let mut edited = scanned;
    edited.supported_agents = vec!["cursor".to_string()];
    meta::write(&root, &edited).unwrap();
    for agent_dir in [".claude/skills/shared", ".codex/skills/shared"] {
        fs::write(
            home.path().join(agent_dir).join("SKILL.md"),
            "---\nname: shared\ndescription: x\n---\n\nsecond body\n",
        )
        .unwrap();
    }
    scan::scan_global(&root, &index_path).unwrap();
    scan_import::import_candidate(&root, &index_path, AssetKind::Skill, "shared").unwrap();
    let rescanned = meta::read(&root, AssetKind::Skill, "shared")
        .unwrap()
        .expect("metadata");
    assert_eq!(
        rescanned.supported_agents,
        vec!["cursor".to_string()],
        "a non-empty supportedAgents is user-owned"
    );
}

#[test]
fn supported_agents_is_a_metadata_only_commit() {
    let temp = tempfile::tempdir().unwrap();
    let root = new_repo(temp.path());
    write_asset(
        &root,
        AssetKind::Skill,
        "shared",
        &[("SKILL.md", b"---\nname: shared\n---\n\nbody\n")],
        &["claude-code"],
    );

    let outcome = publish::set_supported_agents(
        &root,
        AssetKind::Skill,
        "shared",
        &["claude-code".to_string(), "codex".to_string()],
    )
    .unwrap();
    assert!(outcome.committed);
    assert_eq!(outcome.version, "0.0.2");

    let subject = String::from_utf8(
        Command::new("git")
            .args(["log", "-1", "--format=%s"])
            .current_dir(&root)
            .output()
            .unwrap()
            .stdout,
    )
    .unwrap();
    assert_eq!(
        subject.trim(),
        "meta(skill/shared): supported agents: claude-code, codex"
    );

    let changed = String::from_utf8(
        Command::new("git")
            .args(["log", "-1", "--name-only", "--format="])
            .current_dir(&root)
            .output()
            .unwrap()
            .stdout,
    )
    .unwrap();
    let changed: Vec<&str> = changed.lines().filter(|line| !line.is_empty()).collect();
    assert_eq!(
        changed,
        vec!["meta/skill/shared.json"],
        "the commit must not touch asset files"
    );
}

// ---------------------------------------------------------------------------
// Project targets and target-level ledger retention
// ---------------------------------------------------------------------------

#[test]
fn project_target_records_scope_and_project_id_and_retains_old_targets() {
    let temp = tempfile::tempdir().unwrap();
    let root = new_repo(temp.path());
    write_asset(
        &root,
        AssetKind::Skill,
        "shared",
        &[("SKILL.md", b"---\nname: shared\n---\n\nbody\n")],
        &[],
    );
    let project = temp.path().join("project");
    fs::create_dir_all(&project).unwrap();
    let state = state_root(temp.path());

    let plan = install::plan_install_with_ledger(
        &root,
        &state,
        &selection_skills(&["shared"]),
        &targets(&["claude-code", "cursor"]),
        Some(&project),
        &[],
        Some("proj-1"),
    )
    .unwrap();
    let mut ledger = local::default_global();
    install::apply_install(&root, &state, &plan, &mut ledger, None).unwrap();

    let entry = find_entry(&ledger, AssetKind::Skill, "shared");
    assert_eq!(entry.targets.len(), 2, "{:?}", entry.targets);
    assert!(
        entry
            .targets
            .iter()
            .all(|target| target.scope == "project" && target.project_id == "proj-1")
    );

    // Project ownership is grouped by project id in the state file instead of
    // being mixed into the global entries.
    let manifest = fs::read_to_string(state.join("cursor.toml")).unwrap();
    assert!(manifest.contains("version = 4"), "{manifest}");
    assert!(manifest.contains("[projects.proj-1.skills]"), "{manifest}");
    assert!(manifest.contains(".cursor/rules/shared.mdc"), "{manifest}");

    // Install again with only one target selected. The untouched target stays
    // in the ledger; target removal is an explicit uninstall.
    let plan = install::plan_install_with_ledger(
        &root,
        &state,
        &selection_skills(&["shared"]),
        &targets(&["claude-code"]),
        Some(&project),
        &ledger.install_map,
        Some("proj-1"),
    )
    .unwrap();
    install::apply_install(&root, &state, &plan, &mut ledger, None).unwrap();
    let entry = find_entry(&ledger, AssetKind::Skill, "shared");
    assert_eq!(
        entry.targets.len(),
        2,
        "a rerun must not forget the target it did not touch: {:?}",
        entry.targets
    );
    assert!(entry.targets.iter().any(|target| target.agent == "cursor"));
}

// ---------------------------------------------------------------------------
// Q2 B and the single-file translation
// ---------------------------------------------------------------------------

#[test]
fn entry_only_skill_installs_and_a_skill_with_attachments_is_skipped() {
    let temp = tempfile::tempdir().unwrap();
    let root = new_repo(temp.path());
    write_asset(
        &root,
        AssetKind::Skill,
        "entry-only",
        &[(
            "SKILL.md",
            b"---\nname: entry-only\ndescription: d\n---\n\nOnly body.\n",
        )],
        &["cursor"],
    );
    write_asset(
        &root,
        AssetKind::Skill,
        "with-files",
        &[
            ("SKILL.md", b"---\nname: with-files\n---\n\nBody.\n"),
            ("notes.md", b"attachment\n"),
        ],
        &["cursor"],
    );
    let project = temp.path().join("project");
    fs::create_dir_all(&project).unwrap();
    let state = state_root(temp.path());

    let plan = install::plan_install(
        &root,
        &state,
        &selection_skills(&["entry-only", "with-files"]),
        &targets(&["cursor"]),
        Some(&project),
    )
    .unwrap();
    assert_eq!(plan.writes.len(), 1, "{:?}", plan.writes);
    assert_eq!(plan.writes[0].asset_id, "entry-only");
    assert!(
        plan.skipped
            .iter()
            .any(|reason| reason.contains("with-files") && reason.contains("attachment")),
        "{:?}",
        plan.skipped
    );

    let mut ledger = local::default_global();
    install::apply_install(&root, &state, &plan, &mut ledger, None).unwrap();
    assert!(
        ledger
            .install_map
            .iter()
            .find(|entry| entry.asset_id == "with-files")
            .is_none(),
        "a skipped target must not get a ledger entry"
    );
    assert!(project.join(".cursor/rules/entry-only.mdc").is_file());
}

#[test]
fn single_file_translation_splits_frontmatter_and_keeps_known_fields() {
    let temp = tempfile::tempdir().unwrap();
    let root = new_repo(temp.path());
    write_asset(
        &root,
        AssetKind::Skill,
        "translated",
        &[(
            "SKILL.md",
            b"---\nname: translated\ndescription: From source\napplies_to: src/**\ntags:\n  - one\n---\n\nTranslated body.\n",
        )],
        &["cursor"],
    );
    let project = temp.path().join("project");
    fs::create_dir_all(&project).unwrap();
    let state = state_root(temp.path());

    let plan = install::plan_install(
        &root,
        &state,
        &selection_skills(&["translated"]),
        &targets(&["cursor"]),
        Some(&project),
    )
    .unwrap();
    let mut ledger = local::default_global();
    install::apply_install(&root, &state, &plan, &mut ledger, None).unwrap();

    let rendered = fs::read_to_string(project.join(".cursor/rules/translated.mdc")).unwrap();
    assert_eq!(
        rendered.matches("---").count(),
        2,
        "exactly one frontmatter block: {rendered}"
    );
    assert!(rendered.contains("globs: src/**"), "{rendered}");
    assert!(rendered.contains("description: From source"), "{rendered}");
    assert!(rendered.contains("Translated body."), "{rendered}");
    assert!(!rendered.contains("applies_to"), "{rendered}");
    assert!(!rendered.contains("name: translated"), "{rendered}");
}

// ---------------------------------------------------------------------------
// Region union
// ---------------------------------------------------------------------------

#[test]
fn the_first_installed_form_is_kept_on_later_installs() {
    let temp = tempfile::tempdir().unwrap();
    let root = new_repo(temp.path());
    for id in ["alpha", "beta"] {
        write_asset(
            &root,
            AssetKind::Skill,
            id,
            &[(
                "SKILL.md",
                format!("---\nname: {id}\n---\n\n{id} body\n").as_bytes(),
            )],
            &["cursor"],
        );
    }
    let project = temp.path().join("project");
    fs::create_dir_all(&project).unwrap();
    let state = state_root(temp.path());
    let mut ledger = local::default_global();

    let plan = install::plan_install(
        &root,
        &state,
        &selection_skills(&["alpha"]),
        &targets(&["cursor"]),
        Some(&project),
    )
    .unwrap();
    install::apply_install(&root, &state, &plan, &mut ledger, None).unwrap();
    assert!(project.join(".cursor/rules/alpha.mdc").is_file());

    // A legacy file appears afterwards; the installed form must not flip.
    fs::write(project.join(".cursorrules"), "hand notes\n").unwrap();
    let plan = install::plan_install_with_ledger(
        &root,
        &state,
        &selection_skills(&["beta"]),
        &targets(&["cursor"]),
        Some(&project),
        &ledger.install_map,
        None,
    )
    .unwrap();
    install::apply_install(&root, &state, &plan, &mut ledger, None).unwrap();
    assert!(project.join(".cursor/rules/beta.mdc").is_file());
    assert_eq!(
        fs::read_to_string(project.join(".cursorrules")).unwrap(),
        "hand notes\n"
    );
}

#[test]
fn installing_c_keeps_the_a_and_b_already_in_the_shared_region() {
    let temp = tempfile::tempdir().unwrap();
    let root = new_repo(temp.path());
    for (id, body) in [
        ("alpha", "Alpha body."),
        ("beta", "Beta body."),
        ("gamma", "Gamma body."),
    ] {
        write_asset(
            &root,
            AssetKind::Skill,
            id,
            &[(
                "SKILL.md",
                format!("---\nname: {id}\n---\n\n{body}\n").as_bytes(),
            )],
            &["cursor"],
        );
    }
    let project = temp.path().join("project");
    fs::create_dir_all(&project).unwrap();
    fs::write(project.join(".cursorrules"), "Hand-written preamble.\n").unwrap();
    let state = state_root(temp.path());
    let mut ledger = local::default_global();

    let plan = install::plan_install(
        &root,
        &state,
        &selection_skills(&["alpha", "beta"]),
        &targets(&["cursor"]),
        Some(&project),
    )
    .unwrap();
    install::apply_install(&root, &state, &plan, &mut ledger, None).unwrap();
    let first = fs::read_to_string(project.join(".cursorrules")).unwrap();
    assert!(first.contains("Alpha body.") && first.contains("Beta body."));

    let plan = install::plan_install_with_ledger(
        &root,
        &state,
        &selection_skills(&["gamma"]),
        &targets(&["cursor"]),
        Some(&project),
        &ledger.install_map,
        None,
    )
    .unwrap();
    install::apply_install(&root, &state, &plan, &mut ledger, None).unwrap();

    let rules = fs::read_to_string(project.join(".cursorrules")).unwrap();
    assert!(rules.contains("Hand-written preamble."), "{rules}");
    assert!(rules.contains("Alpha body."), "{rules}");
    assert!(rules.contains("Beta body."), "{rules}");
    assert!(rules.contains("Gamma body."), "{rules}");

    // Every contributor's ledger digest follows the merged region and agrees
    // across contributors.
    let mut digests = Vec::new();
    for id in ["alpha", "beta", "gamma"] {
        let entry = find_entry(&ledger, AssetKind::Skill, id);
        for digest in entry
            .targets
            .iter()
            .filter(|target| target.form == "single-file")
            .flat_map(|target| target.files.iter())
            .map(|file| file.digest.clone())
        {
            digests.push(digest);
        }
    }
    assert!(!digests.is_empty());
    assert!(digests.iter().all(|digest| *digest == digests[0]));
    assert_eq!(
        digests[0],
        writer::content_digest(
            b"# alpha\n\nAlpha body.\n\n# beta\n\nBeta body.\n\n# gamma\n\nGamma body."
        )
    );
}

// ---------------------------------------------------------------------------
// MCP v2 install
// ---------------------------------------------------------------------------

#[test]
fn mcp_json_install_merges_managed_keys_and_preserves_unknown_ones() {
    let temp = tempfile::tempdir().unwrap();
    let root = new_repo(temp.path());
    write_asset(
        &root,
        AssetKind::Mcp,
        "github",
        &[(
            "github.toml",
            b"name = \"github\"\ncommand = \"npx\"\nargs = [\"-y\", \"server-github\"]\n[env]\n",
        )],
        &["claude-code"],
    );
    let project = temp.path().join("project");
    fs::create_dir_all(&project).unwrap();
    fs::write(
        project.join(".mcp.json"),
        r#"{"unrelated": true, "mcpServers": {"github": {"command": "old", "enabled": false, "timeout": 30}}}"#,
    )
    .unwrap();
    let state = state_root(temp.path());

    let plan = install::plan_install_with_ledger(
        &root,
        &state,
        &selection_mcp(&["github"]),
        &targets(&["claude-code"]),
        Some(&project),
        &[],
        Some("proj-1"),
    )
    .unwrap();
    assert_eq!(plan.mcp_writes.len(), 1, "{:?}", plan.mcp_writes);
    assert_eq!(plan.mcp_writes[0].form, "mcp-object");
    assert_eq!(plan.mcp_writes[0].action, "update");

    let mut ledger = local::default_global();
    let outcome = install::apply_install(&root, &state, &plan, &mut ledger, None).unwrap();
    assert!(outcome.blocked.is_empty(), "{:?}", outcome.blocked);

    let config: serde_json::Value =
        serde_json::from_str(&fs::read_to_string(project.join(".mcp.json")).unwrap()).unwrap();
    assert_eq!(config["unrelated"], true);
    assert_eq!(config["mcpServers"]["github"]["command"], "npx");
    assert_eq!(config["mcpServers"]["github"]["enabled"], false);
    assert_eq!(config["mcpServers"]["github"]["timeout"], 30);
    assert!(
        project.join(".mcp.json.bak").is_file(),
        "a shared config must be backed up before a rewrite"
    );

    let entry = find_entry(&ledger, AssetKind::Mcp, "github");
    assert_eq!(entry.targets[0].form, "mcp-object");
    assert_eq!(entry.targets[0].project_id, "proj-1");
    assert_eq!(entry.targets[0].entry.as_deref(), Some("github"));
}

#[test]
fn mcp_opencode_jsonc_install_uses_dot_opencode_and_preserves_comments() {
    let temp = tempfile::tempdir().unwrap();
    let root = new_repo(temp.path());
    write_asset(
        &root,
        AssetKind::Mcp,
        "github",
        &[(
            "github.toml",
            b"name = \"github\"\ncommand = \"npx\"\nargs = [\"-y\", \"server-github\"]\n[env]\n",
        )],
        &["opencode"],
    );
    let project = temp.path().join("project");
    let config = project.join(".opencode/opencode.jsonc");
    fs::create_dir_all(config.parent().unwrap()).unwrap();
    fs::write(
        &config,
        "{\n  // keep this comment\n  \"model\": \"anthropic/claude-sonnet-4-5\",\n  \"mcp\": {\n    \"timeout\": { \"startup\": 45000 },\n    \"servers\": {\n      // keep this one too\n      \"hand\": {\n        \"type\": \"local\",\n        \"command\": [\"bun\", \"x\", \"hand\"],\n      },\n    },\n  },\n}\n",
    )
    .unwrap();
    let state = state_root(temp.path());

    let plan = install::plan_install_with_ledger(
        &root,
        &state,
        &selection_mcp(&["github"]),
        &targets(&["opencode"]),
        Some(&project),
        &[],
        Some("proj-1"),
    )
    .unwrap();
    assert_eq!(plan.mcp_writes.len(), 1, "{:?}", plan.mcp_writes);
    assert_eq!(Path::new(&plan.mcp_writes[0].path), config.as_path());

    let mut ledger = local::default_global();
    let manifest_root = state.join("projects").join("proj-1");
    let outcome = install::apply_install_in(
        &root,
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
    assert!(outcome.warnings.is_empty(), "{:?}", outcome.warnings);

    let written = fs::read_to_string(&config).unwrap();
    assert!(written.contains("// keep this comment"), "{written}");
    assert!(written.contains("// keep this one too"), "{written}");
    assert!(written.contains("\"model\""), "{written}");
    assert!(written.contains("\"hand\""), "{written}");
    assert!(written.contains("\"github\""), "{written}");
    assert!(written.contains("server-github"), "{written}");
    assert!(written.contains("\"timeout\""), "{written}");
    assert!(written.contains("45000"), "{written}");
    // The command array is emitted multi-line, matching `opencode mcp add`.
    assert!(
        written.contains(
            "      \"github\": {\n        \"type\": \"local\",\n        \"command\": [\n          \"npx\",\n"
        ),
        "{written}"
    );
    assert!(!written.contains("[\"npx\""), "{written}");
    assert!(
        config.with_extension("jsonc.bak").is_file(),
        "a shared config must be backed up before a rewrite"
    );

    let outcome = agent_sync_core::assets::uninstall::uninstall(
        &root,
        &state,
        &UninstallRequest {
            selection: selection_mcp(&["github"]),
            mode: UninstallMode::Normal,
            source: None,
        },
        &mut ledger,
    )
    .unwrap();
    assert!(outcome.blocked.is_empty(), "{:?}", outcome.blocked);
    let after = fs::read_to_string(&config).unwrap();
    assert!(after.contains("// keep this comment"), "{after}");
    assert!(after.contains("// keep this one too"), "{after}");
    assert!(after.contains("\"model\""), "{after}");
    assert!(after.contains("\"hand\""), "{after}");
    assert!(after.contains("\"timeout\""), "{after}");
    assert!(after.contains("45000"), "{after}");
    assert!(!after.contains("\"github\""), "{after}");
}

#[test]
fn mcp_toml_install_preserves_unknown_tables_and_keys() {
    let temp = tempfile::tempdir().unwrap();
    let root = new_repo(temp.path());
    write_asset(
        &root,
        AssetKind::Mcp,
        "github",
        &[(
            "github.toml",
            b"name = \"github\"\ncommand = \"npx\"\nargs = []\n[env]\n",
        )],
        &["codex"],
    );
    let project = temp.path().join("project");
    fs::create_dir_all(project.join(".codex")).unwrap();
    fs::write(
        project.join(".codex/config.toml"),
        "model = \"gpt-5\"\n\n[mcp_servers.github]\ncommand = \"old\"\nauth = \"oauth\"\n\n[mcp_servers.hand-written]\ncommand = \"manual\"\n",
    )
    .unwrap();
    let state = state_root(temp.path());

    let plan = install::plan_install_with_ledger(
        &root,
        &state,
        &selection_mcp(&["github"]),
        &targets(&["codex"]),
        Some(&project),
        &[],
        None,
    )
    .unwrap();
    let mut ledger = local::default_global();
    install::apply_install(&root, &state, &plan, &mut ledger, None).unwrap();

    let config = fs::read_to_string(project.join(".codex/config.toml")).unwrap();
    assert!(config.contains("model = \"gpt-5\""), "{config}");
    assert!(config.contains("[mcp_servers.hand-written]"), "{config}");
    assert!(config.contains("auth = \"oauth\""), "{config}");
    assert!(config.contains("npx"), "{config}");
    assert!(project.join(".codex/config.toml.bak").is_file());
}

#[test]
fn mcp_is_part_of_the_trust_digest_and_uninstall_removes_only_its_object() {
    let temp = tempfile::tempdir().unwrap();
    let bare = temp.path().join("bare");
    fs::create_dir_all(&bare).unwrap();
    git(&bare, &["init", "--bare", "-q"]);
    let root = temp.path().join("repo");
    let remote = bare.to_string_lossy().into_owned();
    repo::init(&root, Some(&remote)).unwrap();
    write_asset(
        &root,
        AssetKind::Mcp,
        "github",
        &[(
            "github.toml",
            b"name = \"github\"\ncommand = \"npx\"\nargs = []\n[env]\n",
        )],
        &["claude-code"],
    );
    let project = temp.path().join("project");
    fs::create_dir_all(&project).unwrap();
    fs::write(
        project.join(".mcp.json"),
        r#"{"keep": 1, "mcpServers": {"other": {"command": "other"}}}"#,
    )
    .unwrap();
    let state = state_root(temp.path());

    let plan = install::plan_install_with_ledger(
        &root,
        &state,
        &selection_mcp(&["github"]),
        &targets(&["claude-code"]),
        Some(&project),
        &[],
        None,
    )
    .unwrap();
    let mut ledger = local::default_global();
    let unconfirmed = install::apply_install(&root, &state, &plan, &mut ledger, None).unwrap();
    assert!(
        unconfirmed.needs_confirm,
        "MCP must be behind the trust gate"
    );
    assert!(!project.join(".mcp.json.bak").exists());

    let trust = unconfirmed.trust.clone().expect("trust candidate");
    let confirmed =
        install::apply_install(&root, &state, &plan, &mut ledger, Some(&trust)).unwrap();
    assert!(!confirmed.needs_confirm);
    assert!(
        confirmed
            .installed
            .iter()
            .any(|entry| entry.asset_id == "github")
    );

    let outcome = agent_sync_core::assets::uninstall::uninstall(
        &root,
        &state,
        &UninstallRequest {
            selection: selection_mcp(&["github"]),
            mode: UninstallMode::Normal,
            source: None,
        },
        &mut ledger,
    )
    .unwrap();
    assert!(outcome.blocked.is_empty(), "{:?}", outcome.blocked);

    let config: serde_json::Value =
        serde_json::from_str(&fs::read_to_string(project.join(".mcp.json")).unwrap()).unwrap();
    assert_eq!(config["keep"], 1);
    assert_eq!(config["mcpServers"]["other"]["command"], "other");
    assert!(config["mcpServers"].get("github").is_none());
    assert!(
        ledger
            .install_map
            .iter()
            .all(|entry| entry.asset_id != "github")
    );
}

#[test]
fn pull_updates_an_installed_mcp_server_after_confirmation() {
    let _env = lock_env();
    let home = tempfile::tempdir().unwrap();
    unsafe {
        std::env::set_var("HOME", home.path());
        std::env::set_var("XDG_CONFIG_HOME", home.path().join(".config"));
    }
    let temp = tempfile::tempdir().unwrap();
    let root = new_repo(temp.path());
    write_asset(
        &root,
        AssetKind::Mcp,
        "github",
        &[(
            "github.toml",
            b"name = \"github\"\ncommand = \"npx\"\nargs = []\n[env]\n",
        )],
        &["claude-code"],
    );
    let remote = temp.path().join("remote.git");
    let branch = push_to_remote(&root, &remote);
    let state = state_root(temp.path());
    let selection = selection_mcp(&["github"]);
    let target_agents = targets(&["claude-code"]);

    let mut ledger = local::default_global();
    let plan = install::plan_install_with_ledger(
        &root,
        &state,
        &selection,
        &target_agents,
        None,
        &ledger.install_map,
        None,
    )
    .unwrap();
    let unconfirmed = install::apply_install(&root, &state, &plan, &mut ledger, None).unwrap();
    let trust = unconfirmed.trust.expect("a trust candidate");
    install::apply_install(&root, &state, &plan, &mut ledger, Some(&trust)).unwrap();
    assert!(home.path().join(".claude.json").is_file());

    // Another writer advances the remote.
    let other = temp.path().join("other");
    clone_remote(&remote, &branch, &other);
    fs::write(
        other.join("mcp/github.toml"),
        "name = \"github\"\ncommand = \"npx-v2\"\nargs = []\n[env]\n",
    )
    .unwrap();
    let mut updated_meta = meta::read(&other, AssetKind::Mcp, "github")
        .unwrap()
        .unwrap();
    updated_meta.version = "0.0.2".to_string();
    let collected = tree::collect_tree(&other, AssetKind::Mcp, "github").unwrap();
    updated_meta.files = collected.files;
    updated_meta.content_digest = Some(collected.digest);
    meta::write(&other, &updated_meta).unwrap();
    commit_all(&other, "update github");
    git(&other, &["push", "-q"]);

    let outcome =
        sync::pull_and_follow(&root, &state, &mut ledger, &selection, &target_agents).unwrap();
    assert!(outcome.needs_confirm, "the new commit invalidates trust");
    assert!(
        !fs::read_to_string(home.path().join(".claude.json"))
            .unwrap()
            .contains("npx-v2")
    );

    let plan = install::plan_install_with_ledger(
        &root,
        &state,
        &selection,
        &target_agents,
        None,
        &ledger.install_map,
        None,
    )
    .unwrap();
    let unconfirmed = install::apply_install(&root, &state, &plan, &mut ledger, None).unwrap();
    let trust = unconfirmed.trust.expect("a trust candidate");
    install::apply_install(&root, &state, &plan, &mut ledger, Some(&trust)).unwrap();

    let config = fs::read_to_string(home.path().join(".claude.json")).unwrap();
    assert!(config.contains("npx-v2"), "{config}");
}

#[test]
fn a_deleted_remote_mcp_is_reported_but_never_removed() {
    let temp = tempfile::tempdir().unwrap();
    let root = new_repo(temp.path());
    write_asset(
        &root,
        AssetKind::Mcp,
        "github",
        &[(
            "github.toml",
            b"name = \"github\"\ncommand = \"npx\"\nargs = []\n[env]\n",
        )],
        &["claude-code"],
    );
    let project = temp.path().join("project");
    fs::create_dir_all(&project).unwrap();
    let state = state_root(temp.path());

    let plan = install::plan_install(
        &root,
        &state,
        &selection_mcp(&["github"]),
        &targets(&["claude-code"]),
        Some(&project),
    )
    .unwrap();
    let mut ledger = local::default_global();
    install::apply_install(&root, &state, &plan, &mut ledger, None).unwrap();
    assert!(
        fs::read_to_string(project.join(".mcp.json"))
            .unwrap()
            .contains("github")
    );

    // The remote deletes the asset: the metadata is a tombstone and the file
    // is gone. A pull plan must not write a deletion.
    fs::remove_file(root.join("mcp/github.toml")).unwrap();
    let mut tombstone = meta::read(&root, AssetKind::Mcp, "github")
        .unwrap()
        .unwrap();
    tombstone.deleted = true;
    meta::write(&root, &tombstone).unwrap();
    commit_all(&root, "delete github");

    let plan = install::plan_install_with_ledger(
        &root,
        &state,
        &selection_mcp(&["github"]),
        &targets(&["claude-code"]),
        Some(&project),
        &ledger.install_map,
        None,
    )
    .unwrap();
    assert!(plan.mcp_writes.is_empty());
    assert!(plan.skipped.iter().any(|reason| reason.contains("deleted")));
    let outcome = install::apply_install(&root, &state, &plan, &mut ledger, None).unwrap();
    assert!(outcome.installed.is_empty());

    let config = fs::read_to_string(project.join(".mcp.json")).unwrap();
    assert!(config.contains("github"), "{config}");
}

#[test]
fn a_plan_without_targets_still_reports_which_agents_are_available() {
    let temp = tempfile::tempdir().unwrap();
    let root = new_repo(temp.path());
    write_asset(
        &root,
        AssetKind::Mcp,
        "github",
        &[(
            "github.toml",
            b"name = \"github\"\ncommand = \"npx\"\nargs = []\n[env]\n",
        )],
        &["claude-code"],
    );
    let project = temp.path().join("project");
    fs::create_dir_all(&project).unwrap();
    let state = state_root(temp.path());

    let plan = install::plan_install(
        &root,
        &state,
        &selection_mcp(&["github"]),
        &[],
        Some(&project),
    )
    .unwrap();

    assert!(
        plan.mcp_writes.is_empty(),
        "nothing is selected to write yet"
    );
    assert!(
        plan.targets
            .iter()
            .any(|target| target.agent == "claude-code" && target.available),
        "the preflight must still tell the UI that claude-code can receive it: targets={:?} skipped={:?} warnings={:?}",
        plan.targets,
        plan.skipped,
        plan.warnings
    );
    assert!(
        plan.targets
            .iter()
            .any(|target| { target.agent == "cursor" && !target.available })
    );
    assert!(
        plan.warnings
            .iter()
            .any(|warning| warning.contains("no install targets")),
        "{:?}",
        plan.warnings
    );
}

#[test]
fn supported_agents_filters_mcp_and_reports_the_editable_reason() {
    let temp = tempfile::tempdir().unwrap();
    let root = new_repo(temp.path());
    write_asset(
        &root,
        AssetKind::Mcp,
        "github",
        &[(
            "github.toml",
            b"name = \"github\"\ncommand = \"npx\"\nargs = []\n[env]\n",
        )],
        &["claude-code"],
    );
    let project = temp.path().join("project");
    fs::create_dir_all(&project).unwrap();
    let state = state_root(temp.path());

    let plan = install::plan_install(
        &root,
        &state,
        &selection_mcp(&["github"]),
        &targets(&["claude-code", "cursor"]),
        Some(&project),
    )
    .unwrap();
    assert_eq!(plan.mcp_writes.len(), 1);
    assert_eq!(plan.mcp_writes[0].agent, "claude-code");
    assert!(
        plan.skipped
            .iter()
            .any(|reason| { reason.contains("cursor") && reason.contains("supportedAgents") }),
        "{:?}",
        plan.skipped
    );
    assert!(plan.targets.iter().any(|target| {
        target.agent == "cursor" && !target.in_supported_agents && !target.available
    }));
    assert!(plan.targets.iter().any(|target| {
        target.agent == "claude-code" && target.in_supported_agents && target.available
    }));
}

#[test]
fn an_attachment_skip_stays_in_supported_agents_and_is_only_greyed_out() {
    let temp = tempfile::tempdir().unwrap();
    let root = new_repo(temp.path());
    write_asset(
        &root,
        AssetKind::Skill,
        "with-files",
        &[
            ("SKILL.md", b"---\nname: with-files\n---\n\nBody.\n"),
            ("notes.md", b"attachment\n"),
        ],
        &["claude-code", "cursor"],
    );
    let project = temp.path().join("project");
    fs::create_dir_all(&project).unwrap();
    let state = state_root(temp.path());

    let plan = install::plan_install(
        &root,
        &state,
        &selection_skills(&["with-files"]),
        &targets(&["claude-code", "cursor"]),
        Some(&project),
    )
    .unwrap();

    assert!(plan.targets.iter().any(|target| {
        target.agent == "cursor" && target.in_supported_agents && !target.available
    }));
    assert!(plan.targets.iter().any(|target| {
        target.agent == "claude-code" && target.in_supported_agents && target.available
    }));
}
