//! The catalog's plan and collection rules: tiers, defaults, the whitelist,
//! the global exclusions and the generated Scoop inventory.

use std::fs;
use std::path::{Path, PathBuf};

use backup_core::models::{
    ArchiveScope, BackupPaths, BackupTier, BackupWarning, CancelToken, ItemMode, PlanInput,
    PlanItem, Sensitivity, Source, SourceFile,
};
use backup_core::{ScoopApp, ScoopBucket, ScoopInventory};

fn paths(root: &Path) -> BackupPaths {
    BackupPaths {
        data_dir: root.join("data"),
        default_dir: root.join("default"),
        backup_dir: root.join("backup"),
        home: root.join("home"),
        downloads_dir: root.join("home").join("Downloads"),
        scoop_root: Some(root.join("scoop")),
        scoop_global_root: Some(root.join("scoop-global")),
        codeg_data_dir: root.join("data").join("codeg"),
        ccs_dir: root.join("data").join("ccs"),
        mise_config: root
            .join("home")
            .join(".config")
            .join("mise")
            .join("config.toml"),
        scoop_config: root
            .join("home")
            .join(".config")
            .join("scoop")
            .join("config.json"),
    }
}

fn input(root: &Path, tier: BackupTier) -> PlanInput {
    PlanInput {
        tier,
        project_root: None,
        paths: paths(root),
        scoop_inventory: None,
    }
}

fn project_input(root: &Path, project: &Path) -> PlanInput {
    PlanInput {
        tier: BackupTier::Standard,
        project_root: Some(project.to_string_lossy().into_owned()),
        paths: paths(root),
        scoop_inventory: None,
    }
}

fn inventory() -> ScoopInventory {
    ScoopInventory {
        scoop_root: Some("C:\\scoop".into()),
        scoop_global_root: Some("C:\\scoop-global".into()),
        buckets: vec![ScoopBucket {
            name: "main".into(),
            remote: Some("https://github.com/ScoopInstaller/Main".into()),
            branch: Some("master".into()),
        }],
        apps: vec![ScoopApp {
            name: "git".into(),
            version: "2.47.0".into(),
            bucket: "main".into(),
            global: false,
            hold: true,
            plugin: false,
        }],
    }
}

fn write(root: &Path, relative: &str, bytes: &[u8]) -> PathBuf {
    let path = root.join(relative);
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).unwrap();
    }
    fs::write(&path, bytes).unwrap();
    path
}

fn find<'a>(items: &'a [PlanItem], id: &str) -> &'a PlanItem {
    items
        .iter()
        .find(|item| item.id == id)
        .unwrap_or_else(|| panic!("missing plan item {id}"))
}

fn file_items(items: &[PlanItem]) -> Vec<&PlanItem> {
    items
        .iter()
        .filter(|item| item.scope != backup_core::BackupScope::System)
        .collect()
}

fn warnings_for<'a>(warnings: &'a [BackupWarning], item_id: &str) -> Vec<&'a BackupWarning> {
    warnings
        .iter()
        .filter(|warning| warning.item_id.as_deref() == Some(item_id))
        .collect()
}

fn package_paths(files: &[SourceFile]) -> Vec<String> {
    let mut paths: Vec<String> = files.iter().map(|file| file.package_path.clone()).collect();
    paths.sort();
    paths
}

#[test]
fn tiers_offer_the_expected_item_counts_and_defaults() {
    let dir = tempfile::tempdir().unwrap();
    let light = backup_core::catalog::plan(&input(dir.path(), BackupTier::Light)).unwrap();
    let standard = backup_core::catalog::plan(&input(dir.path(), BackupTier::Standard)).unwrap();
    let full = backup_core::catalog::plan(&input(dir.path(), BackupTier::Full)).unwrap();
    let full_with_inventory = {
        let mut plan_input = input(dir.path(), BackupTier::Full);
        plan_input.scoop_inventory = Some(inventory());
        backup_core::catalog::plan(&plan_input).unwrap()
    };

    assert_eq!(light.scope, ArchiveScope::App);
    assert_eq!(file_items(&light.items).len(), 17);
    assert_eq!(file_items(&standard.items).len(), 38);
    assert_eq!(file_items(&full.items).len(), 49);
    assert_eq!(full_with_inventory.items.len(), full.items.len());

    // Skip records are present in every tier and never selectable.
    for plan in [&light, &standard, &full] {
        let skip_records: Vec<&PlanItem> = plan
            .items
            .iter()
            .filter(|item| item.scope == backup_core::BackupScope::System)
            .collect();
        assert_eq!(skip_records.len(), 25);
        for record in skip_records {
            assert!(!record.selectable);
            assert!(!record.default_selected);
            assert!(record.source.is_none());
            assert!(record.target.is_none());
            assert_eq!(record.file_count, 0);
            assert_eq!(record.size, 0);
            assert_eq!(record.mode, ItemMode::Files);
        }
    }

    // A standard or light archive never offers a secret copy item.
    for plan in [&light, &standard] {
        assert!(plan
            .items
            .iter()
            .filter(|item| item.scope != backup_core::BackupScope::System)
            .all(|item| item.sensitivity != Sensitivity::Secret));
    }
    assert_eq!(
        full.items
            .iter()
            .filter(|item| {
                item.scope != backup_core::BackupScope::System
                    && item.sensitivity == Sensitivity::Secret
            })
            .count(),
        12
    );

    // Light and standard select everything they offer; the full tier follows
    // the table's defaults for the heavyweight secrets.
    for item in file_items(&light.items)
        .iter()
        .chain(file_items(&standard.items).iter())
    {
        if item.selectable {
            assert!(item.default_selected, "{} should default on", item.id);
        }
    }
    let no_default = [
        "dev.scoopPersist",
        "dev.scoopPersistGlobal",
        "dev.scoopConfig",
    ];
    for item in file_items(&full.items) {
        let expected = item.selectable && !no_default.contains(&item.id.as_str());
        assert_eq!(item.default_selected, expected, "{} default", item.id);
    }
}

#[test]
fn missing_sources_are_unavailable_and_warn() {
    let dir = tempfile::tempdir().unwrap();
    let plan = backup_core::catalog::plan(&input(dir.path(), BackupTier::Standard)).unwrap();
    let config = find(&plan.items, "core.config");
    assert!(!config.selectable);
    assert!(!config.default_selected);
    assert!(!warnings_for(&plan.warnings, "core.config").is_empty());
}

#[test]
fn a_database_created_after_planning_cannot_be_collected_as_an_ordinary_file() {
    let dir = tempfile::tempdir().unwrap();
    let input = input(dir.path(), BackupTier::Full);
    write(&input.paths.ccs_dir, "official-seeded", b"done");
    let plan = backup_core::catalog::plan(&input).unwrap();
    let item = find(&plan.items, "ai.ccs");
    assert!(item.sqlite_files.is_empty());
    write(&input.paths.ccs_dir, "ccs.db", b"db");
    assert!(backup_core::catalog::collect(item, &input, &CancelToken::new()).is_err());
}

#[test]
fn project_mode_returns_only_the_project_database() {
    let dir = tempfile::tempdir().unwrap();
    let project = dir.path().join("project");
    write(&project, ".wh/db/data-sources.toml", b"[[sources]]\n");
    write(&project, ".wh/db/query/report.sql", b"select 1;");
    write(&project, ".wh/db/scratch.tmp", b"ignored");

    let plan = backup_core::catalog::plan(&project_input(dir.path(), &project)).unwrap();
    assert_eq!(plan.scope, ArchiveScope::Project);
    assert_eq!(plan.items.len(), 1);
    let item = &plan.items[0];
    assert_eq!(item.id, "project.db");
    assert_eq!(item.scope, backup_core::BackupScope::Project);
    assert_eq!(item.mode, ItemMode::Directory);
    assert!(item.required);
    assert!(item.default_selected);
    assert_eq!(item.file_count, 2);
    assert_eq!(item.size, 12 + 9);

    let collected = backup_core::catalog::collect(
        item,
        &project_input(dir.path(), &project),
        &CancelToken::new(),
    )
    .unwrap();
    assert_eq!(
        package_paths(&collected),
        vec![".wh/db/data-sources.toml", ".wh/db/query/report.sql"]
    );

    // A project without the workspace returns the item as unavailable.
    let empty_project = dir.path().join("empty-project");
    fs::create_dir_all(&empty_project).unwrap();
    let plan = backup_core::catalog::plan(&project_input(dir.path(), &empty_project)).unwrap();
    assert!(!plan.items[0].selectable);
    assert!(!plan.warnings.is_empty());
}

#[test]
fn collect_applies_whitelists_and_global_exclusions() {
    let dir = tempfile::tempdir().unwrap();
    let data = dir.path().join("data");
    write(&data, "db/data-sources.toml", b"a");
    write(&data, "db/history.json", b"b");
    write(&data, "db/query/report.sql", b"c");
    write(&data, "db/secrets.json", b"secret");
    write(&data, "db/scratch.tmp", b"tmp");
    write(&data, "db/history.json.bak-1700000000", b"old");
    write(&data, "db/cache.db-wal", b"wal");
    write(&data, "db/cache.db-shm", b"shm");

    let plan = backup_core::catalog::plan(&input(dir.path(), BackupTier::Standard)).unwrap();
    let item = find(&plan.items, "workspace.db");
    assert!(item.selectable);
    assert_eq!(item.file_count, 3);
    assert_eq!(item.size, 3);
    let filters = item.filters.as_ref().unwrap();
    assert!(filters
        .exclude
        .iter()
        .any(|pattern| pattern == "secrets.json"));

    let collected = backup_core::catalog::collect(
        item,
        &input(dir.path(), BackupTier::Standard),
        &CancelToken::new(),
    )
    .unwrap();
    assert_eq!(
        package_paths(&collected),
        vec![
            "db/data-sources.toml",
            "db/history.json",
            "db/query/report.sql"
        ]
    );
    assert!(matches!(collected[0].source, Source::Path(_)));
}

#[test]
fn git_workspace_only_collects_the_whitelisted_files() {
    let dir = tempfile::tempdir().unwrap();
    let data = dir.path().join("data");
    let names = [
        "git-settings.json",
        "git-repo-tabs.json",
        "git-repo-shortcuts.json",
        "git-repository-prefs.json",
        "git-identity.json",
        "git-commit-drafts.json",
        "git-ai.json",
        "git-ui.json",
        "git-commit-history.json",
        "recent-repositories.json",
        "project-icons.json",
        "accounts.json",
    ];
    for name in names {
        write(&data, &format!(".git-repo/{name}"), b"{}");
    }
    write(&data, ".git-repo/cache.json", b"{}");

    let plan = backup_core::catalog::plan(&input(dir.path(), BackupTier::Standard)).unwrap();
    let item = find(&plan.items, "workspace.git");
    assert_eq!(item.file_count, names.len() as u64);

    let collected = backup_core::catalog::collect(
        item,
        &input(dir.path(), BackupTier::Standard),
        &CancelToken::new(),
    )
    .unwrap();
    let mut expected: Vec<String> = names
        .iter()
        .map(|name| format!(".git-repo/{name}"))
        .collect();
    expected.sort();
    assert_eq!(package_paths(&collected), expected);
}

#[test]
fn scoop_items_use_their_own_roots_and_exclusions() {
    let dir = tempfile::tempdir().unwrap();
    write(
        &dir.path().join("scoop"),
        "persist/wingharness-notes/data.json",
        b"plugin",
    );
    write(&dir.path().join("scoop"), "persist/other/app.dat", b"app");
    write(
        &dir.path().join("scoop-global"),
        "persist/wingharness-mail/data.json",
        b"global-plugin",
    );
    write(
        &dir.path().join("scoop-global"),
        "persist/other/app.dat",
        b"global-app",
    );

    let mut plan_input = input(dir.path(), BackupTier::Full);
    plan_input.scoop_inventory = Some(inventory());
    let plan = backup_core::catalog::plan(&plan_input).unwrap();

    let persist = find(&plan.items, "dev.scoopPersist");
    assert!(persist.selectable);
    assert!(persist.default_selected == false);
    let collected =
        backup_core::catalog::collect(persist, &plan_input, &CancelToken::new()).unwrap();
    assert_eq!(
        package_paths(&collected),
        vec!["scoop/persist/other/app.dat"]
    );

    let plugins = find(&plan.items, "dev.pluginsPersist");
    let collected =
        backup_core::catalog::collect(plugins, &plan_input, &CancelToken::new()).unwrap();
    assert_eq!(
        package_paths(&collected),
        vec!["scoop/persist/wingharness-notes/data.json"]
    );

    let global = find(&plan.items, "dev.scoopPersistGlobal");
    let collected =
        backup_core::catalog::collect(global, &plan_input, &CancelToken::new()).unwrap();
    assert_eq!(
        package_paths(&collected),
        vec!["scoop-global/persist/other/app.dat"]
    );
}

#[test]
fn codeg_uses_the_resolved_data_directory_and_its_whitelist() {
    let dir = tempfile::tempdir().unwrap();
    let codeg = dir.path().join("data").join("codeg");
    write(&codeg, "codeg.db", b"db");
    write(&codeg, "tokens.json", b"{}");
    write(&codeg, "personal-agent/agent.json", b"{}");
    write(&codeg, "backgrounds/one.png", b"png");
    write(&codeg, "chat-sessions/session.json", b"{}");
    write(&codeg, "cache/blob.bin", b"cache");
    write(&codeg, "logs/server.log", b"log");
    write(&codeg, "browser-profiles/cookie", b"cookie");
    write(&codeg, "git-credential-a.bat", b"credential");
    write(&codeg, "unknown.txt", b"unknown");

    let plan = backup_core::catalog::plan(&input(dir.path(), BackupTier::Full)).unwrap();
    let item = find(&plan.items, "platform.codeg");
    assert!(item.selectable);
    assert_eq!(item.file_count, 5);

    let collected = backup_core::catalog::collect(
        item,
        &input(dir.path(), BackupTier::Full),
        &CancelToken::new(),
    )
    .unwrap();
    assert_eq!(
        package_paths(&collected),
        vec![
            "codeg/backgrounds/one.png",
            "codeg/chat-sessions/session.json",
            "codeg/codeg.db",
            "codeg/personal-agent/agent.json",
            "codeg/tokens.json",
        ]
    );
}

#[test]
fn scoop_inventory_is_generated_only_when_scoop_is_installed() {
    let dir = tempfile::tempdir().unwrap();
    let plan = backup_core::catalog::plan(&input(dir.path(), BackupTier::Standard)).unwrap();
    let item = find(&plan.items, "dev.scoopInventory");
    assert!(!item.selectable);
    assert!(!item.default_selected);
    assert!(warnings_for(&plan.warnings, "dev.scoopInventory")
        .iter()
        .any(|warning| warning.code == "scoop-not-installed"));

    let mut plan_input = input(dir.path(), BackupTier::Standard);
    plan_input.scoop_inventory = Some(inventory());
    let plan = backup_core::catalog::plan(&plan_input).unwrap();
    let item = find(&plan.items, "dev.scoopInventory");
    assert!(item.selectable);
    assert!(item.default_selected);
    assert!(item.size > 0);
    assert_eq!(item.file_count, 1);
    assert!(
        backup_core::catalog::collect(item, &plan_input, &CancelToken::new())
            .unwrap()
            .is_empty()
    );
}

#[test]
fn scoop_inventory_round_trips_with_camel_case_fields() {
    let value = serde_json::to_value(inventory()).unwrap();
    assert!(value.get("scoopRoot").is_some());
    assert!(value.get("scoopGlobalRoot").is_some());
    assert_eq!(value["buckets"][0]["name"], "main");
    assert_eq!(
        value["buckets"][0]["remote"],
        "https://github.com/ScoopInstaller/Main"
    );
    assert_eq!(value["apps"][0]["version"], "2.47.0");
    assert_eq!(value["apps"][0]["hold"], true);

    let decoded: ScoopInventory = serde_json::from_value(value.clone()).unwrap();
    assert_eq!(serde_json::to_value(decoded).unwrap(), value);
}

#[test]
fn sizes_and_counts_come_from_the_walk() {
    let dir = tempfile::tempdir().unwrap();
    write(&dir.path().join("data"), "icons/a.svg", b"<svg></svg>");
    write(&dir.path().join("data"), "icons/b.svg", b"<svg/>");

    let plan = backup_core::catalog::plan(&input(dir.path(), BackupTier::Light)).unwrap();
    let icons = find(&plan.items, "core.icons");
    assert_eq!(icons.size, 17);
    assert_eq!(icons.file_count, 2);
    assert_eq!(plan.total_bytes, 17);
    // The two icons plus the generated UI-preferences document.
    assert_eq!(plan.file_count, 3);
    assert!(icons.default_selected);
}

#[test]
fn empty_directories_stay_available_with_an_explaining_note() {
    let dir = tempfile::tempdir().unwrap();
    fs::create_dir_all(dir.path().join("data").join("notes")).unwrap();

    let plan = backup_core::catalog::plan(&input(dir.path(), BackupTier::Standard)).unwrap();
    let notes = find(&plan.items, "content.notes");
    assert!(notes.selectable);
    assert_eq!(notes.size, 0);
    assert_eq!(notes.file_count, 0);
    assert!(notes.note.contains("Empty directories are not stored"));
}

#[test]
fn new_items_have_the_expected_tiers_defaults_and_filters() {
    let dir = tempfile::tempdir().unwrap();
    let data = dir.path().join("data");
    write(&data, "archive/settings.json", b"{}");
    write(&data, "terminal/terminal.json", b"{}");
    write(&data, "file-association.json", b"{}");
    write(&data, "keyboard-view/settings.json", b"{}");
    write(&data, "keyboard-view/stats.json", b"{}");
    write(&data, "server/forwards.json", b"{}");
    write(&data, "server/agent.json", b"{}");
    write(&data, "agent-sync/global.local.json", b"{}");
    write(&data, "agent-sync/scan/index.json", b"{}");
    write(&data, "agent-sync/reports/last-check.json", b"{}");

    let light = backup_core::catalog::plan(&input(dir.path(), BackupTier::Light)).unwrap();
    let standard = backup_core::catalog::plan(&input(dir.path(), BackupTier::Standard)).unwrap();
    let full = backup_core::catalog::plan(&input(dir.path(), BackupTier::Full)).unwrap();

    let light_ids: Vec<&str> = file_items(&light.items)
        .iter()
        .map(|item| item.id.as_str())
        .collect();
    for plan in [&light, &standard, &full] {
        for id in ["core.terminal", "core.fileAssociation"] {
            let item = find(&plan.items, id);
            assert!(item.default_selected && item.selectable);
            assert_eq!(item.file_count, 1);
        }
    }
    assert_eq!(
        find(&full.items, "core.terminal").sensitivity,
        Sensitivity::Secret
    );
    assert!(light_ids.contains(&"core.archive"));
    assert!(light_ids.contains(&"core.keyboardSettings"));
    assert!(!light_ids.contains(&"content.keyboardStats"));
    assert!(!light_ids.contains(&"conn.forwards"));
    assert!(!light_ids.contains(&"conn.agentRules"));
    assert!(!light_ids.contains(&"ai.agentSync"));

    let standard_ids: Vec<&str> = file_items(&standard.items)
        .iter()
        .map(|item| item.id.as_str())
        .collect();
    for id in [
        "core.archive",
        "core.keyboardSettings",
        "content.keyboardStats",
        "conn.forwards",
        "conn.agentRules",
    ] {
        let item = find(&standard.items, id);
        assert!(item.selectable, "{id} should be selectable");
        assert!(item.default_selected, "{id} should default on");
    }
    assert!(!standard_ids.contains(&"ai.agentSync"));

    let agent_sync = find(&full.items, "ai.agentSync");
    assert_eq!(agent_sync.group, "ai");
    assert_eq!(agent_sync.mode, ItemMode::Directory);
    assert_eq!(agent_sync.sensitivity, Sensitivity::Secret);
    assert!(agent_sync.selectable);
    assert!(agent_sync.default_selected);
    let filters = agent_sync.filters.as_ref().expect("agent-sync filters");
    assert!(filters.include.is_empty());
    assert!(filters.exclude.iter().any(|pattern| pattern == "scan/**"));
    assert!(filters
        .exclude
        .iter()
        .any(|pattern| pattern == "reports/**"));
    let files = backup_core::catalog::collect(
        agent_sync,
        &input(dir.path(), BackupTier::Full),
        &CancelToken::new(),
    )
    .unwrap();
    let paths = package_paths(&files);
    assert!(paths.contains(&"agent-sync/global.local.json".to_string()));
    assert!(!paths.iter().any(|path| path.contains("/scan/")));
    assert!(!paths.iter().any(|path| path.contains("/reports/")));

    let clash = find(&standard.items, "platform.clash");
    assert!(clash
        .filters
        .as_ref()
        .unwrap()
        .include
        .iter()
        .any(|pattern| pattern == "prism/**"));
    let codeg = find(&full.items, "platform.codeg");
    assert!(codeg
        .filters
        .as_ref()
        .unwrap()
        .include
        .iter()
        .any(|pattern| pattern == "personal-agent-bots/**"));
    let ccs = find(&full.items, "ai.ccs");
    assert!(ccs
        .filters
        .as_ref()
        .unwrap()
        .include
        .iter()
        .any(|pattern| pattern == "config-shape-v2"));

    let skip_ids: Vec<&str> = full
        .items
        .iter()
        .filter(|item| item.scope == backup_core::BackupScope::System)
        .map(|item| item.id.as_str())
        .collect();
    for id in [
        "system.autostart",
        "system.argusHistory",
        "system.browserProfile",
    ] {
        assert!(skip_ids.contains(&id));
    }
}

#[cfg(windows)]
#[test]
fn walk_does_not_follow_junctions() {
    use std::process::Command;

    let dir = tempfile::tempdir().unwrap();
    let notes = dir.path().join("data").join("notes");
    fs::create_dir_all(&notes).unwrap();
    write(&notes, "real.md", b"real");
    let outside = dir.path().join("outside");
    write(&outside, "hidden.md", b"hidden");

    let link = notes.join("linked");
    let status = Command::new("cmd")
        .arg("/C")
        .arg("mklink")
        .arg("/J")
        .arg(&link)
        .arg(&outside)
        .status();
    match status {
        Ok(status) if status.success() => {}
        _ => {
            eprintln!("skipping: creating a junction needs the mklink privilege here");
            return;
        }
    }

    let plan = backup_core::catalog::plan(&input(dir.path(), BackupTier::Standard)).unwrap();
    let item = find(&plan.items, "content.notes");
    let collected = backup_core::catalog::collect(
        item,
        &input(dir.path(), BackupTier::Standard),
        &CancelToken::new(),
    )
    .unwrap();
    assert_eq!(package_paths(&collected), vec!["notes/real.md"]);
}
