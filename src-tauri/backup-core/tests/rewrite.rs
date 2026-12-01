//! Post-restore rewrite: path prefix replacement, existence filtering, the
//! database folder recompute and the machine-bound flag cleanup.

use std::fs;
use std::path::PathBuf;

use backup_core::models::{
    AppInfo, ArchiveScope, BackupManifest, BackupScope, BackupTier, ManifestItem, ManifestSource,
    ManifestTotals, ProjectEntry, Projects, RestoreAction, RestorePaths, Sensitivity,
};
use backup_core::rewrite;
use serde_json::{json, Map, Value};
use tempfile::TempDir;

/// Build a JSON object from computed keys.
fn map(entries: impl IntoIterator<Item = (String, Value)>) -> Value {
    Value::Object(entries.into_iter().collect::<Map<String, Value>>())
}

struct Fixture {
    _root: TempDir,
    old_home: String,
    new_home: String,
    data: PathBuf,
    tier: BackupTier,
    paths: RestorePaths,
}

impl Fixture {
    fn new(tier: BackupTier) -> Self {
        let root = tempfile::tempdir().expect("temp dir");
        let old_home = root.path().join("old-home");
        let new_home = root.path().join("new-home");
        let data = root.path().join("data");
        fs::create_dir_all(&old_home).expect("old home");
        fs::create_dir_all(&new_home).expect("new home");
        fs::create_dir_all(&data).expect("data dir");
        let paths = RestorePaths {
            data_dir: data.clone(),
            default_dir: root.path().join("default"),
            backup_dir: data.join("backup"),
            home: new_home.clone(),
            scoop_root: None,
            scoop_global_root: None,
            project_root: None,
        };
        Self {
            old_home: old_home.to_string_lossy().into_owned(),
            new_home: new_home.to_string_lossy().into_owned(),
            _root: root,
            data,
            tier,
            paths,
        }
    }

    fn old_path(&self, relative: &str) -> String {
        PathBuf::from(&self.old_home)
            .join(relative.replace('/', std::path::MAIN_SEPARATOR_STR))
            .to_string_lossy()
            .into_owned()
    }

    fn new_path(&self, relative: &str) -> String {
        PathBuf::from(&self.new_home)
            .join(relative.replace('/', std::path::MAIN_SEPARATOR_STR))
            .to_string_lossy()
            .into_owned()
    }

    fn write_json(&self, relative: &str, value: &Value) -> PathBuf {
        let path = self.data.join(relative);
        fs::create_dir_all(path.parent().expect("parent")).expect("parent dir");
        fs::write(&path, serde_json::to_vec_pretty(value).expect("encode")).expect("write");
        path
    }

    fn manifest(&self, ids: &[&str]) -> BackupManifest {
        BackupManifest {
            format: 1,
            app: AppInfo {
                version: "0.0.30".into(),
                identifier: "com.anfioo.wingharness".into(),
                build: "test".into(),
            },
            created_at: "2026-01-01T00:00:00Z".into(),
            tier: self.tier,
            scope: ArchiveScope::App,
            source: ManifestSource {
                data_dir: self.data.to_string_lossy().into_owned(),
                default_dir: String::new(),
                home: self.old_home.clone(),
                downloads_dir: String::new(),
                scoop_root: None,
                scoop_global_root: None,
                codeg_data_dir: String::new(),
                project_root: None,
            },
            totals: ManifestTotals::default(),
            items: ids
                .iter()
                .map(|id| ManifestItem {
                    id: (*id).to_string(),
                    group: "test".into(),
                    scope: BackupScope::DataDir,
                    source: None,
                    target: None,
                    restore_action: RestoreAction::Copy,
                    sensitivity: Sensitivity::Normal,
                    required: false,
                    replace: None,
                    sha256: None,
                    size: 0,
                    note: String::new(),
                    files: Vec::new(),
                })
                .collect(),
        }
    }

    fn plan(
        &self,
        ids: &[&str],
        old_projects: Option<&Projects>,
    ) -> rewrite::RewritePlan {
        let manifest = self.manifest(ids);
        let applied: Vec<String> = ids.iter().map(|id| (*id).to_string()).collect();
        rewrite::plan(&manifest, &self.paths, &applied, old_projects)
    }

    fn run(&self, ids: &[&str], old_projects: Option<&Projects>) -> rewrite::RewritePlan {
        let plan = self.plan(ids, old_projects);
        rewrite::apply(&plan).expect("apply");
        plan
    }

    fn read(&self, relative: &str) -> Value {
        let path = self.data.join(relative);
        serde_json::from_slice(&fs::read(&path).expect("read")).expect("parse")
    }
}

fn text(value: &Value, pointer: &str) -> String {
    value
        .pointer(pointer)
        .and_then(Value::as_str)
        .unwrap_or_else(|| panic!("missing string at {pointer}"))
        .to_string()
}

#[test]
fn config_resets_codeg_clears_ccs_and_handles_the_proxy() {
    let fixture = Fixture::new(BackupTier::Standard);
    fixture.write_json(
        "config.json",
        &json!({
            "ccs": { "configDirs": { "claude": "C:\\ccs" }, "visibleApps": { "claude": true } },
            "proxy": {
                "mode": "custom",
                "url": "http://user:secret@127.0.0.1:7890",
                "noProxy": "example.com"
            },
            "codeg": {
                "repoPath": "E:\\old\\codeg",
                "staticDir": "E:\\old\\out",
                "serverPath": "E:\\old\\server.exe",
                "port": 9999,
                "dataDir": "D:\\remote"
            },
            "networked": false
        }),
    );

    fixture.run(&["core.config"], None);
    let value = fixture.read("config.json");

    assert_eq!(text(&value, "/codeg/repoPath"), "D:\\codeg");
    assert_eq!(text(&value, "/codeg/staticDir"), "D:\\codeg\\out");
    assert_eq!(
        text(&value, "/codeg/serverPath"),
        "D:\\codeg\\src-tauri\\target\\debug\\codeg-server.exe"
    );
    assert_eq!(text(&value, "/codeg/dataDir"), "");
    assert_eq!(value.pointer("/codeg/port").and_then(Value::as_u64), Some(9999));
    assert_eq!(value.pointer("/ccs/configDirs"), Some(&json!({})));
    assert_eq!(
        value.pointer("/ccs/visibleApps"),
        Some(&json!({ "claude": true }))
    );
    assert_eq!(text(&value, "/proxy/mode"), "system");
    assert_eq!(text(&value, "/proxy/url"), "");
    assert_eq!(text(&value, "/proxy/noProxy"), "example.com");
    assert_eq!(
        value.pointer("/networked").and_then(Value::as_bool),
        Some(false)
    );

    // The full tier keeps the proxy and asks the user to verify it.
    let full = Fixture::new(BackupTier::Full);
    full.write_json(
        "config.json",
        &json!({ "proxy": { "mode": "custom", "url": "http://127.0.0.1:7890", "noProxy": "" } }),
    );
    let plan = full.run(&["core.config"], None);
    let value = full.read("config.json");
    assert_eq!(text(&value, "/proxy/url"), "http://127.0.0.1:7890");
    assert!(plan
        .notes
        .iter()
        .any(|note| note.contains("verify the proxy settings")));
}

#[test]
fn projects_drop_missing_roots_dedupe_and_fall_back() {
    let fixture = Fixture::new(BackupTier::Standard);
    fs::create_dir_all(fixture.new_path("proj-a")).expect("a");
    fs::create_dir_all(fixture.new_path("proj-b")).expect("b");
    fixture.write_json(
        "projects.json",
        &json!({
            "active": fixture.old_path("gone"),
            "recent": [
                { "path": fixture.old_path("proj-a"), "name": "A", "openedAt": 10 },
                { "path": fixture.old_path("proj-a"), "name": "A again", "openedAt": 9 },
                { "path": fixture.old_path("gone"), "name": "Gone", "openedAt": 8 },
                { "path": fixture.old_path("proj-b"), "name": "B", "openedAt": 7 }
            ]
        }),
    );

    fixture.run(&["core.projects"], None);
    let value = fixture.read("projects.json");
    let recent = value
        .pointer("/recent")
        .and_then(Value::as_array)
        .expect("recent");
    assert_eq!(recent.len(), 2);
    assert_eq!(text(&recent[0], "/path"), fixture.new_path("proj-a"));
    assert_eq!(text(&recent[0], "/name"), "A");
    assert_eq!(recent[0].pointer("/openedAt").and_then(Value::as_u64), Some(10));
    assert_eq!(text(&recent[1], "/path"), fixture.new_path("proj-b"));
    assert_eq!(text(&value, "/active"), fixture.new_path("proj-a"));
}

#[test]
fn database_project_folders_are_recomputed() {
    let fixture = Fixture::new(BackupTier::Standard);
    let old_root = fixture.old_path("work/app");
    let new_root = fixture.new_path("work/app");
    fs::create_dir_all(&new_root).expect("new root");

    let old_folder = rewrite::json::project_folder(&old_root);
    let new_folder = rewrite::json::project_folder(&new_root);
    assert_ne!(old_folder, new_folder);
    let projects_dir = fixture.data.join("db").join("projects");
    fs::create_dir_all(projects_dir.join(&old_folder)).expect("old folder");

    // A second root whose rewritten form does not exist is reported, not guessed.
    let gone_root = fixture.old_path("gone/app");
    let gone_folder = rewrite::json::project_folder(&gone_root);
    fs::create_dir_all(projects_dir.join(&gone_folder)).expect("gone folder");

    let projects = Projects {
        active: old_root.clone(),
        recent: vec![
            ProjectEntry {
                path: old_root,
                name: "app".into(),
                opened_at: 1,
            },
            ProjectEntry {
                path: gone_root,
                name: "gone".into(),
                opened_at: 2,
            },
        ],
    };

    let plan = fixture.run(&["workspace.db"], Some(&projects));

    assert!(projects_dir.join(&new_folder).is_dir());
    assert!(!projects_dir.join(&old_folder).exists());
    // The folder of a project whose root did not come along is left in place.
    assert!(projects_dir.join(&gone_folder).is_dir());
    let gone_new_folder =
        rewrite::json::project_folder(&fixture.new_path("gone/app"));
    assert!(!projects_dir.join(gone_new_folder).exists());
    assert!(plan
        .notes
        .iter()
        .any(|note| note.contains("skipped project workspace")));
}

#[test]
fn git_stores_keep_their_zustand_envelope_and_filter_paths() {
    let fixture = Fixture::new(BackupTier::Standard);
    fs::create_dir_all(fixture.new_path("repo-a")).expect("repo");
    fs::create_dir_all(fixture.new_path("worktree")).expect("worktree");
    fs::write(fixture.new_path("key"), b"key").expect("key");

    let repo = fixture.old_path("repo-a");
    let missing = fixture.old_path("missing");
    let worktree = fixture.old_path("worktree");

    fixture.write_json(
        ".git-repo/git-settings.json",
        &json!({
            "state": {
                "worktreeRoot": worktree.clone(),
                "repoGroupOf": map([
                    (repo.clone(), json!("g1")),
                    (missing.clone(), json!("g2"))
                ]),
                "autoFetchMinutes": 0
            },
            "version": 0
        }),
    );
    fixture.write_json(
        ".git-repo/git-repo-tabs.json",
        &json!({
            "state": {
                "tabs": [repo.clone(), missing.clone()],
                "worktreeTabs": [worktree.clone()],
                "worktreeMains": map([(worktree.clone(), json!(repo.clone()))]),
                "tabGroupsCollapsed": {}
            },
            "version": 0
        }),
    );
    fixture.write_json(
        ".git-repo/git-repo-shortcuts.json",
        &json!({
            "state": { "repoShortcuts": map([
                (repo.clone(), json!("Ctrl+K")),
                (missing.clone(), json!("Ctrl+J"))
            ]) },
            "version": 0
        }),
    );
    fixture.write_json(
        ".git-repo/git-repository-prefs.json",
        &json!({ "state": { "cloneRoot": repo.clone() }, "version": 0 }),
    );
    fixture.write_json(
        ".git-repo/git-identity.json",
        &json!({ "state": { "sshKeyPath": fixture.old_path("key") }, "version": 0 }),
    );
    fixture.write_json(
        ".git-repo/git-commit-drafts.json",
        &json!({
            "state": { "drafts": map([
                (repo.clone(), json!("message")),
                (missing.clone(), json!("orphan"))
            ]) },
            "version": 0
        }),
    );
    fixture.write_json(
        ".git-repo/recent-repositories.json",
        &json!([
            { "path": repo.clone(), "name": "repo", "lastOpenedAt": 1, "aiInstructions": "be terse" },
            { "path": missing.clone(), "name": "missing", "lastOpenedAt": 2, "aiInstructions": "" }
        ]),
    );
    fixture.write_json(
        ".git-repo/accounts.json",
        &json!([{ "host": "github.com", "username": "me", "provider": "github", "verified": true, "verifiedAt": 123 }]),
    );

    fixture.run(&["workspace.git"], None);

    let settings = fixture.read(".git-repo/git-settings.json");
    assert_eq!(settings.pointer("/version").and_then(Value::as_u64), Some(0));
    assert!(settings.pointer("/state").is_some());
    assert_eq!(
        text(&settings, "/state/worktreeRoot"),
        fixture.new_path("worktree")
    );
    let groups = settings
        .pointer("/state/repoGroupOf")
        .and_then(Value::as_object)
        .expect("repoGroupOf");
    assert_eq!(groups.len(), 1);
    assert_eq!(groups.get(&fixture.new_path("repo-a")), Some(&json!("g1")));

    let tabs = fixture.read(".git-repo/git-repo-tabs.json");
    assert_eq!(tabs.pointer("/version").and_then(Value::as_u64), Some(0));
    assert_eq!(
        tabs.pointer("/state/tabs"),
        Some(&json!([fixture.new_path("repo-a")]))
    );
    assert_eq!(
        tabs.pointer("/state/worktreeTabs"),
        Some(&json!([fixture.new_path("worktree")]))
    );
    let mains = tabs
        .pointer("/state/worktreeMains")
        .and_then(Value::as_object)
        .expect("worktreeMains");
    assert_eq!(
        mains.get(&fixture.new_path("worktree")),
        Some(&json!(fixture.new_path("repo-a")))
    );

    let shortcuts = fixture.read(".git-repo/git-repo-shortcuts.json");
    let shortcuts = shortcuts
        .pointer("/state/repoShortcuts")
        .and_then(Value::as_object)
        .expect("repoShortcuts");
    assert_eq!(shortcuts.len(), 1);
    assert_eq!(
        shortcuts.get(&fixture.new_path("repo-a")),
        Some(&json!("Ctrl+K"))
    );

    let prefs = fixture.read(".git-repo/git-repository-prefs.json");
    assert_eq!(text(&prefs, "/state/cloneRoot"), fixture.new_path("repo-a"));

    let identity = fixture.read(".git-repo/git-identity.json");
    assert_eq!(text(&identity, "/state/sshKeyPath"), fixture.new_path("key"));

    let drafts = fixture.read(".git-repo/git-commit-drafts.json");
    let drafts = drafts
        .pointer("/state/drafts")
        .and_then(Value::as_object)
        .expect("drafts");
    assert_eq!(drafts.get(&fixture.new_path("repo-a")), Some(&json!("message")));
    assert_eq!(drafts.get(&fixture.new_path("missing")), Some(&json!("orphan")));

    let recent = fixture.read(".git-repo/recent-repositories.json");
    let recent = recent.as_array().expect("recent list");
    assert_eq!(recent.len(), 1);
    assert_eq!(text(&recent[0], "/path"), fixture.new_path("repo-a"));
    assert_eq!(text(&recent[0], "/aiInstructions"), "be terse");

    let accounts = fixture.read(".git-repo/accounts.json");
    assert_eq!(
        accounts[0].pointer("/verified").and_then(Value::as_bool),
        Some(false)
    );
    assert_eq!(accounts[0].pointer("/verifiedAt"), Some(&Value::Null));
}

#[test]
fn svn_paths_are_cleared_or_rewritten_and_orphans_survive() {
    let fixture = Fixture::new(BackupTier::Standard);
    fs::create_dir_all(fixture.new_path("wc")).expect("working copy");

    fixture.write_json(
        ".svn-workspace/svn-settings.json",
        &json!({
            "state": { "svnPath": "C:\\svn\\svn.exe", "encoding": "utf-8", "logLimit": 50, "gitignoreEnabled": true },
            "version": 0
        }),
    );
    fixture.write_json(
        ".svn-workspace/recent-workspaces.json",
        &json!([{ "path": fixture.old_path("wc"), "revision": 5, "openedAt": 1 }]),
    );
    fixture.write_json(
        ".svn-workspace/svn-stashes.json",
        &json!({
            "state": {
                "entries": [{
                    "id": "1",
                    "name": "orphan",
                    "workspacePath": fixture.old_path("orphan-wc"),
                    "createdAt": "2026-01-01",
                    "patch": "x",
                    "files": [],
                    "hunkCount": 1
                }]
            },
            "version": 0
        }),
    );
    fixture.write_json(
        ".svn-workspace/svn-commit-draft.json",
        &json!({ "state": { "drafts": map([(fixture.old_path("wc"), json!("message"))]) }, "version": 0 }),
    );

    fixture.run(&["workspace.svn"], None);

    let settings = fixture.read(".svn-workspace/svn-settings.json");
    assert_eq!(text(&settings, "/state/svnPath"), "");
    assert_eq!(text(&settings, "/state/encoding"), "utf-8");
    assert_eq!(
        settings.pointer("/state/logLimit").and_then(Value::as_u64),
        Some(50)
    );
    assert_eq!(
        settings
            .pointer("/state/gitignoreEnabled")
            .and_then(Value::as_bool),
        Some(true)
    );

    let recent = fixture.read(".svn-workspace/recent-workspaces.json");
    assert_eq!(text(&recent[0], "/path"), fixture.new_path("wc"));
    assert_eq!(recent[0].pointer("/revision").and_then(Value::as_u64), Some(5));

    let stashes = fixture.read(".svn-workspace/svn-stashes.json");
    let entries = stashes
        .pointer("/state/entries")
        .and_then(Value::as_array)
        .expect("entries");
    assert_eq!(entries.len(), 1, "an orphan stash is kept");
    assert_eq!(
        text(&entries[0], "/workspacePath"),
        fixture.new_path("orphan-wc")
    );

    let drafts = fixture.read(".svn-workspace/svn-commit-draft.json");
    let drafts = drafts
        .pointer("/state/drafts")
        .and_then(Value::as_object)
        .expect("drafts");
    assert_eq!(drafts.get(&fixture.new_path("wc")), Some(&json!("message")));
}

#[test]
fn markdown_and_mise_drop_missing_entries() {
    let fixture = Fixture::new(BackupTier::Standard);
    fs::create_dir_all(fixture.new_path("scan")).expect("scan");
    fs::create_dir_all(fixture.new_path("docs")).expect("docs dir");
    fs::write(fixture.new_path("docs/doc.md"), b"# hi").expect("doc");

    fixture.write_json(
        "md-editor/recent.json",
        &json!({
            "entries": [
                { "path": fixture.old_path("docs/doc.md"), "name": "doc", "openedAt": 3 },
                { "path": fixture.old_path("docs/gone.md"), "name": "gone", "openedAt": 2 }
            ]
        }),
    );
    fixture.write_json(
        "md-editor/session.json",
        &json!({
            "tabs": [
                { "path": fixture.old_path("docs/doc.md"), "cursor": { "line": 2, "column": 1 } },
                { "path": fixture.old_path("docs/gone.md") }
            ],
            "activePath": fixture.old_path("docs/gone.md")
        }),
    );
    fixture.write_json(
        "mise/scan_dirs.json",
        &json!({
            "version": 1,
            "directories": [
                { "path": fixture.old_path("scan"), "enabled": true },
                { "path": fixture.old_path("gone"), "enabled": false }
            ]
        }),
    );

    fixture.run(&["content.mdRecent", "content.mdSession", "dev.mise"], None);

    let recent = fixture.read("md-editor/recent.json");
    let entries = recent
        .pointer("/entries")
        .and_then(Value::as_array)
        .expect("entries");
    assert_eq!(entries.len(), 1);
    assert_eq!(text(&entries[0], "/path"), fixture.new_path("docs/doc.md"));
    assert_eq!(text(&entries[0], "/name"), "doc");

    let session = fixture.read("md-editor/session.json");
    let tabs = session
        .pointer("/tabs")
        .and_then(Value::as_array)
        .expect("tabs");
    assert_eq!(tabs.len(), 1);
    assert_eq!(text(&tabs[0], "/path"), fixture.new_path("docs/doc.md"));
    assert_eq!(text(&session, "/activePath"), fixture.new_path("docs/doc.md"));

    let scan = fixture.read("mise/scan_dirs.json");
    let directories = scan
        .pointer("/directories")
        .and_then(Value::as_array)
        .expect("directories");
    assert_eq!(directories.len(), 1);
    assert_eq!(text(&directories[0], "/path"), fixture.new_path("scan"));
    assert_eq!(
        directories[0].pointer("/enabled").and_then(Value::as_bool),
        Some(true)
    );
    assert_eq!(scan.pointer("/version").and_then(Value::as_u64), Some(1));
}

#[test]
fn moin_resets_settings_and_rewrites_categories() {
    let fixture = Fixture::new(BackupTier::Standard);
    fs::create_dir_all(fixture.new_path("downloads")).expect("downloads");

    fixture.write_json(
        "moin/categories.json",
        &json!({
            "version": 1,
            "categories": [{
                "id": "documents",
                "name": "Documents",
                "save_dir": fixture.old_path("downloads"),
                "incomplete_dir": fixture.old_path("gone"),
                "enabled": true
            }]
        }),
    );
    fixture.write_json(
        "moin/settings.json",
        &json!({
            "max_concurrent": 4,
            "download_dir": "C:\\downloads",
            "aria2_path": "C:\\aria2.exe",
            "rpc_enabled": true,
            "rpc_port": 6801,
            "rpc_token": "secret"
        }),
    );

    fixture.run(&["content.moinCategories", "content.moinSettings"], None);

    let categories = fixture.read("moin/categories.json");
    let category = &categories.pointer("/categories/0").expect("category");
    assert_eq!(text(category, "/save_dir"), fixture.new_path("downloads"));
    assert_eq!(category.pointer("/incomplete_dir"), Some(&Value::Null));
    assert_eq!(
        category.pointer("/enabled").and_then(Value::as_bool),
        Some(true)
    );

    let settings = fixture.read("moin/settings.json");
    assert_eq!(settings.pointer("/download_dir"), Some(&Value::Null));
    assert_eq!(settings.pointer("/aria2_path"), Some(&Value::Null));
    assert_eq!(text(&settings, "/rpc_token"), "");
    assert_eq!(
        settings.pointer("/rpc_port").and_then(Value::as_u64),
        Some(6801)
    );
    assert_eq!(
        settings.pointer("/max_concurrent").and_then(Value::as_u64),
        Some(4)
    );
}

#[test]
fn credential_flags_are_cleared_without_the_vault_and_kept_with_it() {
    let fixture = Fixture::new(BackupTier::Standard);
    fixture.write_json(
        "server/servers.json",
        &json!({
            "version": 2,
            "profiles": [{
                "id": "s1",
                "name": "server",
                "hasPassword": true,
                "hasPrivateKey": true,
                "hasPassphrase": true
            }]
        }),
    );
    fixture.write_json(
        "frp/frp.json",
        &json!({
            "version": 1,
            "profiles": [{ "id": "p1", "name": "tunnel", "hasToken": true }],
            "runtimes": [{ "id": "r1", "path": "C:\\frpc.exe", "version": "0.61.0" }]
        }),
    );
    fixture.write_json(
        ".git-repo/accounts.json",
        &json!([{ "host": "github.com", "username": "me", "provider": "github", "verified": true, "verifiedAt": 123 }]),
    );

    fixture.run(&["conn.servers", "conn.frp", "workspace.git"], None);

    let servers = fixture.read("server/servers.json");
    for key in ["hasPassword", "hasPrivateKey", "hasPassphrase"] {
        assert_eq!(
            servers
                .pointer(&format!("/profiles/0/{key}"))
                .and_then(Value::as_bool),
            Some(false)
        );
    }
    let frp = fixture.read("frp/frp.json");
    assert_eq!(
        frp.pointer("/profiles/0/hasToken").and_then(Value::as_bool),
        Some(false)
    );
    assert_eq!(text(&frp, "/runtimes/0/path"), "");
    let accounts = fixture.read(".git-repo/accounts.json");
    assert_eq!(
        accounts[0].pointer("/verified").and_then(Value::as_bool),
        Some(false)
    );
    assert_eq!(accounts[0].pointer("/verifiedAt"), Some(&Value::Null));

    // A restored vault keeps the server and FRP flags, but Git accounts still
    // need to be authorized again.
    let full = Fixture::new(BackupTier::Full);
    full.write_json(
        "server/servers.json",
        &json!({
            "version": 2,
            "profiles": [{
                "id": "s1",
                "name": "server",
                "hasPassword": true,
                "hasPrivateKey": false,
                "hasPassphrase": true
            }]
        }),
    );
    full.write_json(
        "frp/frp.json",
        &json!({
            "version": 1,
            "profiles": [{ "id": "p1", "name": "tunnel", "hasToken": true }],
            "runtimes": [{ "id": "r1", "path": "C:\\frpc.exe", "version": "0.61.0" }]
        }),
    );
    full.write_json(
        ".git-repo/accounts.json",
        &json!([{ "host": "github.com", "username": "me", "provider": "github", "verified": true, "verifiedAt": 123 }]),
    );
    full.run(
        &["vault.file", "conn.servers", "conn.frp", "workspace.git"],
        None,
    );

    let servers = full.read("server/servers.json");
    assert_eq!(
        servers
            .pointer("/profiles/0/hasPassword")
            .and_then(Value::as_bool),
        Some(true)
    );
    assert_eq!(
        servers
            .pointer("/profiles/0/hasPassphrase")
            .and_then(Value::as_bool),
        Some(true)
    );
    let frp = full.read("frp/frp.json");
    assert_eq!(
        frp.pointer("/profiles/0/hasToken").and_then(Value::as_bool),
        Some(true)
    );
    assert_eq!(text(&frp, "/runtimes/0/path"), "C:\\frpc.exe");
    let accounts = full.read(".git-repo/accounts.json");
    assert_eq!(
        accounts[0].pointer("/verified").and_then(Value::as_bool),
        Some(false)
    );
}

#[test]
fn moin_database_is_queued_for_the_sqlite_rewrite() {
    let fixture = Fixture::new(BackupTier::Standard);
    let database = fixture.data.join("moin").join("downloads.db");
    fs::create_dir_all(database.parent().expect("parent")).expect("moin dir");
    fs::write(&database, b"placeholder").expect("database placeholder");

    let plan = fixture.plan(&["content.moinDb"], None);
    assert_eq!(plan.moin_databases, vec![database]);
    assert!(plan.actions.iter().any(|action| action.kind == "moin-db"));
}

#[test]
fn malformed_documents_are_noted_and_left_alone() {
    let fixture = Fixture::new(BackupTier::Standard);
    let path = fixture.data.join("config.json");
    fs::write(&path, b"{ not json").expect("broken file");

    let plan = fixture.run(&["core.config"], None);

    assert_eq!(fs::read(&path).expect("still there"), b"{ not json");
    assert!(plan
        .notes
        .iter()
        .any(|note| note.contains("not valid JSON")));
}

#[test]
fn api_auth_is_cleared_without_touching_the_rest_of_the_document() {
    let fixture = Fixture::new(BackupTier::Standard);
    fixture.write_json(
        ".api-client/workspace-1.json",
        &json!({
            "id": "workspace-1",
            "requests": [{
                "name": "list",
                "url": "{{baseUrl}}/items",
                "auth": {
                    "kind": "bearer",
                    "token": "secret",
                    "username": "u",
                    "password": "p",
                    "apiKeyName": "k",
                    "apiKeyValue": "v",
                    "extra": 1
                }
            }]
        }),
    );

    fixture.run(&["workspace.api"], None);
    let value = fixture.read(".api-client/workspace-1.json");
    assert_eq!(text(&value, "/requests/0/auth/kind"), "none");
    assert_eq!(text(&value, "/requests/0/auth/token"), "");
    assert_eq!(text(&value, "/requests/0/auth/password"), "");
    assert_eq!(
        value
            .pointer("/requests/0/auth/extra")
            .and_then(Value::as_u64),
        Some(1)
    );
    assert_eq!(text(&value, "/requests/0/url"), "{{baseUrl}}/items");
}

#[test]
fn a_missing_file_is_left_out_instead_of_failing_the_plan() {
    let fixture = Fixture::new(BackupTier::Standard);
    let plan = fixture.run(&["core.projects"], None);
    assert!(plan.writes.is_empty());
    assert!(!fixture.data.join("projects.json").exists());
}
