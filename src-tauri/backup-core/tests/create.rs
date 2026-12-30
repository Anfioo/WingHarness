//! Integration tests for the create pipeline.
//!
//! Each test builds a throw-away data directory and lets the real catalog,
//! container, SQLite snapshot and history modules drive a complete create. No
//! test touches the user's real data directory.

use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};

use backup_core::create::{self, CreateHooks, CreateInput};
use backup_core::models::{
    AppInfo, BackupManifest, BackupPaths, BackupPlan, BackupTier, CancelToken, ManifestItem,
    PlanInput, Progress, ScoopInventory,
};
use backup_core::{catalog, container, history, BackupErrorCode};
use sqlx::sqlite::{SqliteConnectOptions, SqliteConnection};
use sqlx::{Connection, Executor};
use tempfile::TempDir;

const PASSWORD: &str = "correct horse battery";

fn app_info() -> AppInfo {
    AppInfo {
        version: "0.0.30".into(),
        identifier: "com.anfioo.wingharness".into(),
        build: "debug".into(),
    }
}

fn build_paths(root: &Path) -> BackupPaths {
    let data = root.join("data");
    let home = root.join("home");
    BackupPaths {
        data_dir: data.clone(),
        default_dir: root.join("default"),
        backup_dir: root.join("backup"),
        home: home.clone(),
        downloads_dir: home.join("Downloads"),
        scoop_root: None,
        scoop_global_root: None,
        codeg_data_dir: data.join("codeg"),
        ccs_dir: data.join("ccs"),
        mise_config: home.join(".config/mise/config.toml"),
        scoop_config: home.join(".config/scoop/config.json"),
    }
}

async fn create_sqlite(path: &Path, statements: &[&'static str]) {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).unwrap();
    }
    let options = SqliteConnectOptions::new()
        .filename(path)
        .create_if_missing(true);
    let mut connection = SqliteConnection::connect_with(&options).await.unwrap();
    for statement in statements {
        connection.execute(*statement).await.unwrap();
    }
    connection.close().await.unwrap();
}

async fn count_rows(path: &Path, table: &str) -> i64 {
    let options = SqliteConnectOptions::new().filename(path).read_only(true);
    let mut connection = SqliteConnection::connect_with(&options).await.unwrap();
    let query = format!("SELECT COUNT(*) FROM {table}");
    let count: i64 = sqlx::query_scalar(sqlx::AssertSqlSafe(query))
        .fetch_one(&mut connection)
        .await
        .unwrap();
    connection.close().await.unwrap();
    count
}

async fn setup() -> (TempDir, BackupPaths) {
    let root = tempfile::tempdir().unwrap();
    let paths = build_paths(root.path());

    write(
        &paths.data_dir.join("config.json"),
        br#"{"proxy":{"mode":"custom","url":"http://user:pass@127.0.0.1:7890"},"codeg":{"dataDir":""}}"#,
    );
    write(
        &paths.data_dir.join(".api-client/a.json"),
        br#"{"auth":{"kind":"bearer","token":"secret-token","username":"u","password":"p"},"url":"http://user:pass@example.test/x?token=qsecret&page=2","headers":[{"key":"Authorization","value":"Bearer h","enabled":true},{"key":"X-Trace","value":"keep","enabled":true}],"environments":[{"id":"e1","variables":[{"key":"TOKEN","value":"env-secret","enabled":true}]}]}"#,
    );
    write(
        &paths.data_dir.join("moin/settings.json"),
        br#"{"rpc_token":"rpc-secret","sort":"name"}"#,
    );
    write(&paths.data_dir.join("notes/a.md"), b"# note\n");
    write(
        &paths.data_dir.join("file-association.json"),
        br#"{"md":true}"#,
    );
    write(
        &paths.data_dir.join("terminal/terminal.json"),
        br#"{"appearance":{"fontSize":16},"profiles":[{"id":"p1","commandLine":"\"C:\\Program Files\\demo.exe\" --token example"}],"defaultProfileId":"p1"}"#,
    );
    write(
        &paths.data_dir.join("projects.json"),
        br#"{"active":"","recent":[]}"#,
    );
    create_sqlite(
        &paths.data_dir.join("one-mail/onemail.db"),
        &[
            "CREATE TABLE messages (id INTEGER PRIMARY KEY, subject TEXT)",
            "INSERT INTO messages (subject) VALUES ('one'), ('two'), ('three')",
        ],
    )
    .await;
    create_sqlite(
        &paths.data_dir.join("moin/downloads.db"),
        &[
            "CREATE TABLE tasks (id INTEGER PRIMARY KEY, headers TEXT)",
            "INSERT INTO tasks (headers) VALUES ('{\"a\":1}'), (NULL)",
        ],
    )
    .await;
    create_sqlite(
        &paths.data_dir.join("codeg/codeg.db"),
        &[
            "CREATE TABLE sessions (id INTEGER PRIMARY KEY, title TEXT)",
            "INSERT INTO sessions (title) VALUES ('a'), ('b'), ('c')",
        ],
    )
    .await;
    write(&paths.data_dir.join("vault/vault.whv"), b"vault-bytes");
    write(&paths.data_dir.join("vault/migration.json"), b"{}");

    (root, paths)
}

fn write(path: &Path, bytes: &[u8]) {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).unwrap();
    }
    fs::write(path, bytes).unwrap();
}

fn plan_input(paths: &BackupPaths, tier: BackupTier) -> PlanInput {
    PlanInput {
        tier,
        project_root: None,
        paths: paths.clone(),
        scoop_inventory: Some(ScoopInventory {
            scoop_root: None,
            scoop_global_root: None,
            buckets: Vec::new(),
            apps: Vec::new(),
        }),
    }
}

fn selectable_ids(plan: &BackupPlan) -> Vec<String> {
    plan.items
        .iter()
        .filter(|item| item.selectable)
        .map(|item| item.id.clone())
        .collect()
}

fn create_input(
    output: PathBuf,
    tier: BackupTier,
    selected_ids: Vec<String>,
    confirm_secrets: bool,
) -> CreateInput {
    CreateInput {
        path: output,
        tier,
        selected_ids,
        password: PASSWORD.to_string(),
        confirm_secrets,
        project_root: None,
        ui_settings: Some(BTreeMap::from([(
            "i18nextLng".to_string(),
            "en".to_string(),
        )])),
        scoop_inventory: Some(ScoopInventory {
            scoop_root: None,
            scoop_global_root: None,
            buckets: Vec::new(),
            apps: Vec::new(),
        }),
    }
}

struct NoopHooks;

impl CreateHooks for NoopHooks {
    fn before_sqlite(&mut self, _item_id: &str) {}
}

#[derive(Default)]
struct CountingHooks {
    calls: Vec<String>,
}

impl CreateHooks for CountingHooks {
    fn before_sqlite(&mut self, item_id: &str) {
        self.calls.push(item_id.to_string());
    }
}

fn archive_file(archive: &mut container::Archive, path: &str) -> Vec<u8> {
    let mut bytes = Vec::new();
    if let Err(error) = archive.read_file(path, &mut bytes) {
        panic!("reading {path} from the archive failed: {error:?}");
    }
    bytes
}

fn item<'a>(manifest: &'a BackupManifest, id: &str) -> &'a ManifestItem {
    manifest
        .items
        .iter()
        .find(|item| item.id == id)
        .unwrap_or_else(|| panic!("manifest has no item {id}"))
}

fn single_file_path(item: &ManifestItem) -> String {
    assert!(!item.files.is_empty(), "item {} has no files", item.id);
    item.files[0].path.clone()
}

#[tokio::test(flavor = "multi_thread")]
async fn standard_create_sanitizes_credentials_and_keeps_content() {
    let (root, paths) = setup().await;
    let input = plan_input(&paths, BackupTier::Standard);
    let plan = catalog::plan(&input).unwrap();
    let selected = selectable_ids(&plan);
    assert!(selected.contains(&"core.config".to_string()));
    assert!(selected.contains(&"content.mailDb".to_string()));

    let output = root.path().join("standard.whz");
    let mut hooks = NoopHooks;
    let cancel = CancelToken::new();
    let mut progress = |_update: Progress| {};
    let entry = create::run(
        create_input(output.clone(), BackupTier::Standard, selected, false),
        &paths,
        &app_info(),
        &mut hooks,
        &cancel,
        &mut progress,
    )
    .await
    .unwrap();
    assert_eq!(entry.status, "completed");
    assert!(output.is_file());

    let mut archive = container::Archive::open(&output, PASSWORD).unwrap();

    let config_path = single_file_path(item(archive.manifest(), "core.config"));
    let config: serde_json::Value =
        serde_json::from_slice(&archive_file(&mut archive, &config_path)).unwrap();
    assert_eq!(
        config["proxy"]["url"].as_str().unwrap(),
        "http://127.0.0.1:7890"
    );

    let api_item = item(archive.manifest(), "workspace.api");
    let api_path = api_item
        .files
        .iter()
        .find(|file| file.path.ends_with("a.json"))
        .map(|file| file.path.clone())
        .expect("the API document is packed");
    let api: serde_json::Value =
        serde_json::from_slice(&archive_file(&mut archive, &api_path)).unwrap();
    assert_eq!(api["auth"]["kind"].as_str().unwrap(), "none");
    assert_eq!(api["auth"]["token"].as_str().unwrap(), "");
    assert_eq!(
        api["url"].as_str().unwrap(),
        "http://example.test/x?token=&page=2"
    );
    assert_eq!(api["headers"][0]["value"].as_str().unwrap(), "");
    assert_eq!(api["headers"][1]["value"].as_str().unwrap(), "keep");
    assert_eq!(
        api["environments"][0]["variables"][0]["value"]
            .as_str()
            .unwrap(),
        ""
    );

    let moin_settings_path = single_file_path(item(archive.manifest(), "content.moinSettings"));
    let moin: serde_json::Value =
        serde_json::from_slice(&archive_file(&mut archive, &moin_settings_path)).unwrap();
    assert_eq!(moin["rpc_token"].as_str().unwrap(), "");

    let notes_path = single_file_path(item(archive.manifest(), "content.notes"));
    assert_eq!(notes_path, "notes/a.md");
    assert_eq!(
        archive_file(&mut archive, &notes_path),
        b"# note\n".to_vec()
    );

    let mail_path = single_file_path(item(archive.manifest(), "content.mailDb"));
    let mail_snapshot = root.path().join("mail-snapshot.db");
    fs::write(&mail_snapshot, archive_file(&mut archive, &mail_path)).unwrap();
    assert_eq!(count_rows(&mail_snapshot, "messages").await, 3);

    let moin_db_path = single_file_path(item(archive.manifest(), "content.moinDb"));
    let moin_snapshot = root.path().join("moin-snapshot.db");
    fs::write(&moin_snapshot, archive_file(&mut archive, &moin_db_path)).unwrap();
    assert_eq!(count_rows(&moin_snapshot, "tasks").await, 2);
    let options = SqliteConnectOptions::new()
        .filename(&moin_snapshot)
        .read_only(true);
    let mut connection = SqliteConnection::connect_with(&options).await.unwrap();
    let with_headers: i64 =
        sqlx::query_scalar("SELECT COUNT(*) FROM tasks WHERE headers IS NOT NULL")
            .fetch_one(&mut connection)
            .await
            .unwrap();
    connection.close().await.unwrap();
    assert_eq!(with_headers, 0, "the standard tier clears moin headers");

    let entries = history::list(&paths.backup_dir).unwrap();
    assert_eq!(entries.len(), 1);
    assert_eq!(entries[0].status, "completed");
}

#[tokio::test(flavor = "multi_thread")]
async fn full_create_keeps_every_credential() {
    let (root, paths) = setup().await;
    let input = plan_input(&paths, BackupTier::Full);
    let plan = catalog::plan(&input).unwrap();
    let selected = selectable_ids(&plan);
    assert!(selected.contains(&"platform.codeg".to_string()));

    let output = root.path().join("full.whz");
    let mut hooks = NoopHooks;
    let cancel = CancelToken::new();
    let mut progress = |_update: Progress| {};
    create::run(
        create_input(output.clone(), BackupTier::Full, selected, true),
        &paths,
        &app_info(),
        &mut hooks,
        &cancel,
        &mut progress,
    )
    .await
    .unwrap();

    let mut archive = container::Archive::open(&output, PASSWORD).unwrap();

    let config_path = single_file_path(item(archive.manifest(), "core.config"));
    let config: serde_json::Value =
        serde_json::from_slice(&archive_file(&mut archive, &config_path)).unwrap();
    assert_eq!(
        config["proxy"]["url"].as_str().unwrap(),
        "http://user:pass@127.0.0.1:7890"
    );

    let api_item = item(archive.manifest(), "workspace.api");
    let api_path = api_item
        .files
        .iter()
        .find(|file| file.path.ends_with("a.json"))
        .map(|file| file.path.clone())
        .expect("the API document is packed");
    let api: serde_json::Value =
        serde_json::from_slice(&archive_file(&mut archive, &api_path)).unwrap();
    assert_eq!(api["auth"]["token"].as_str().unwrap(), "secret-token");
    assert_eq!(
        api["url"].as_str().unwrap(),
        "http://user:pass@example.test/x?token=qsecret&page=2"
    );
    assert_eq!(api["headers"][0]["value"].as_str().unwrap(), "Bearer h");
    assert_eq!(
        api["environments"][0]["variables"][0]["value"]
            .as_str()
            .unwrap(),
        "env-secret"
    );

    let moin_settings_path = single_file_path(item(archive.manifest(), "content.moinSettings"));
    let moin: serde_json::Value =
        serde_json::from_slice(&archive_file(&mut archive, &moin_settings_path)).unwrap();
    assert_eq!(moin["rpc_token"].as_str().unwrap(), "rpc-secret");

    let moin_db_path = single_file_path(item(archive.manifest(), "content.moinDb"));
    let moin_snapshot = root.path().join("full-moin.db");
    fs::write(&moin_snapshot, archive_file(&mut archive, &moin_db_path)).unwrap();
    let options = SqliteConnectOptions::new()
        .filename(&moin_snapshot)
        .read_only(true);
    let mut connection = SqliteConnection::connect_with(&options).await.unwrap();
    let with_headers: i64 =
        sqlx::query_scalar("SELECT COUNT(*) FROM tasks WHERE headers IS NOT NULL")
            .fetch_one(&mut connection)
            .await
            .unwrap();
    connection.close().await.unwrap();
    assert_eq!(with_headers, 1, "the full tier keeps moin headers");
    assert_eq!(
        archive_file(&mut archive, "terminal/terminal.json"),
        fs::read(paths.data_dir.join("terminal/terminal.json")).unwrap()
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn light_create_packs_settings_and_standard_carries_no_secrets() {
    let (root, paths) = setup().await;

    // Standard: every copy item is at most private; no secret may appear.
    let standard_plan = catalog::plan(&plan_input(&paths, BackupTier::Standard)).unwrap();
    let standard_output = root.path().join("standard-check.whz");
    let mut hooks = NoopHooks;
    let cancel = CancelToken::new();
    let mut progress = |_update: Progress| {};
    create::run(
        create_input(
            standard_output.clone(),
            BackupTier::Standard,
            selectable_ids(&standard_plan),
            false,
        ),
        &paths,
        &app_info(),
        &mut hooks,
        &cancel,
        &mut progress,
    )
    .await
    .unwrap();
    let mut standard = container::Archive::open(&standard_output, PASSWORD).unwrap();
    let terminal: serde_json::Value =
        serde_json::from_slice(&archive_file(&mut standard, "terminal/terminal.json")).unwrap();
    assert_eq!(terminal["appearance"]["fontSize"], 16);
    assert_eq!(terminal["defaultProfileId"], "p1");
    assert_eq!(
        terminal["profiles"][0]["commandLine"],
        r#""C:\Program Files\demo.exe""#
    );
    assert!(
        standard.manifest().items.iter().all(|item| {
            item.restore_action != backup_core::models::RestoreAction::Copy
                || item.sensitivity != backup_core::models::Sensitivity::Secret
        }),
        "a standard archive must not carry a secret copy item"
    );

    // Light: settings and the generated UI preferences only.
    let light_plan = catalog::plan(&plan_input(&paths, BackupTier::Light)).unwrap();
    let selected = selectable_ids(&light_plan);
    assert!(selected.contains(&"core.config".to_string()));
    assert!(!selected.contains(&"content.notes".to_string()));
    assert!(!selected.contains(&"vault.file".to_string()));

    let light_output = root.path().join("light.whz");
    let mut hooks = NoopHooks;
    let cancel = CancelToken::new();
    let mut progress = |_update: Progress| {};
    create::run(
        create_input(light_output.clone(), BackupTier::Light, selected, false),
        &paths,
        &app_info(),
        &mut hooks,
        &cancel,
        &mut progress,
    )
    .await
    .unwrap();

    let mut light = container::Archive::open(&light_output, PASSWORD).unwrap();
    assert_eq!(
        archive_file(&mut light, "file-association.json"),
        br#"{"md":true}"#
    );
    let terminal: serde_json::Value =
        serde_json::from_slice(&archive_file(&mut light, "terminal/terminal.json")).unwrap();
    assert_eq!(
        terminal["profiles"][0]["commandLine"],
        r#""C:\Program Files\demo.exe""#
    );
    let ids: Vec<&str> = light
        .manifest()
        .items
        .iter()
        .map(|item| item.id.as_str())
        .collect();
    assert!(ids.contains(&"core.config"));
    assert!(ids.contains(&"core.uiSettings"));
    assert!(!ids.contains(&"content.notes"));
    assert!(!ids.contains(&"content.mailDb"));
    assert!(!ids.contains(&"vault.file"));
}

#[tokio::test]
async fn desktop_settings_round_trip_into_another_data_directory() {
    let root = tempfile::tempdir().unwrap();
    let paths = build_paths(root.path());
    let files = [
        ("file-association.json", r#"{"md":true}"#),
        (
            "md-editor/settings.json",
            r#"{"view":{"defaultMode":"read","reuseFileWindow":true}}"#,
        ),
        (
            "terminal/terminal.json",
            r#"{"profiles":[{"id":"p1","commandLine":"pwsh.exe -NoLogo"}],"defaultProfileId":"p1"}"#,
        ),
        (
            ".git-repo/project-icons.json",
            r#"{"version":1,"entries":{},"suppressed":["D:/repo"]}"#,
        ),
        ("browser/links.json", r#"{"links":[]}"#),
    ];
    for (name, data) in files {
        write(&paths.data_dir.join(name), data.as_bytes());
    }
    let selected: Vec<String> = [
        "core.fileAssociation",
        "core.mdSettings",
        "core.terminal",
        "workspace.git",
        "core.browser",
    ]
    .into_iter()
    .map(String::from)
    .collect();
    let output = root.path().join("desktop.whz");
    let input = create_input(output.clone(), BackupTier::Full, selected.clone(), true);
    create::run(
        input,
        &paths,
        &app_info(),
        &mut NoopHooks,
        &CancelToken::new(),
        &mut |_| {},
    )
    .await
    .unwrap();

    let target = backup_core::RestorePaths {
        data_dir: root.path().join("restored"),
        default_dir: paths.default_dir,
        backup_dir: paths.backup_dir,
        home: paths.home,
        scoop_root: None,
        scoop_global_root: None,
        project_root: None,
    };
    fs::create_dir_all(&target.data_dir).unwrap();
    let report = backup_core::restore::apply(
        &output,
        PASSWORD,
        &selected,
        &target,
        &app_info(),
        &CancelToken::new(),
        &mut |_| {},
    )
    .await
    .unwrap();
    assert_eq!(report.applied.len(), selected.len());
    for (name, data) in files {
        assert_eq!(
            fs::read_to_string(target.data_dir.join(name)).unwrap(),
            data
        );
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn settings_only_modules_do_not_require_database_snapshots() {
    let root = tempfile::tempdir().unwrap();
    let paths = build_paths(root.path());
    write(&paths.data_dir.join("one-mail/settings.json"), b"{}");
    write(&paths.data_dir.join("moin/settings.json"), b"{}");
    write(&paths.codeg_data_dir.join("tokens.json"), b"{}");
    write(&paths.ccs_dir.join("official-seeded"), b"done");
    let plan = catalog::plan(&plan_input(&paths, BackupTier::Full)).unwrap();
    let selected = selectable_ids(&plan);
    assert!(!selected
        .iter()
        .any(|id| id == "content.mailDb" || id == "content.moinDb"));
    let mut hooks = CountingHooks::default();
    let output = root.path().join("settings-only.whz");
    create::run(
        create_input(output.clone(), BackupTier::Full, selected, true),
        &paths,
        &app_info(),
        &mut hooks,
        &CancelToken::new(),
        &mut |_| {},
    )
    .await
    .unwrap();
    assert!(hooks.calls.is_empty());
    let mut archive = container::Archive::open(&output, PASSWORD).unwrap();
    assert_eq!(archive_file(&mut archive, "codeg/tokens.json"), b"{}");
    assert_eq!(archive_file(&mut archive, "ccs/official-seeded"), b"done");
    assert_eq!(archive_file(&mut archive, "one-mail/settings.json"), b"{}");
    assert_eq!(archive_file(&mut archive, "moin/settings.json"), b"{}");
}

#[tokio::test(flavor = "multi_thread")]
async fn codeg_sqlite_hook_runs_once() {
    let (root, paths) = setup().await;
    let input = plan_input(&paths, BackupTier::Full);
    let plan = catalog::plan(&input).unwrap();
    let selected = selectable_ids(&plan);

    let output = root.path().join("hook.whz");
    let mut hooks = CountingHooks::default();
    let cancel = CancelToken::new();
    let mut progress = |_update: Progress| {};
    create::run(
        create_input(output, BackupTier::Full, selected, true),
        &paths,
        &app_info(),
        &mut hooks,
        &cancel,
        &mut progress,
    )
    .await
    .unwrap();

    assert_eq!(
        hooks
            .calls
            .iter()
            .filter(|id| id.as_str() == "platform.codeg")
            .count(),
        1,
        "the Codeg stop hook runs once before its database snapshot"
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn secrets_without_confirmation_are_refused() {
    let (_root, paths) = setup().await;
    let input = plan_input(&paths, BackupTier::Full);
    let plan = catalog::plan(&input).unwrap();
    let selected = selectable_ids(&plan);
    assert!(selected.contains(&"vault.file".to_string()));

    let mut hooks = NoopHooks;
    let cancel = CancelToken::new();
    let mut progress = |_update: Progress| {};
    let error = create::run(
        create_input(
            _root.path().join("refused.whz"),
            BackupTier::Full,
            selected,
            false,
        ),
        &paths,
        &app_info(),
        &mut hooks,
        &cancel,
        &mut progress,
    )
    .await
    .unwrap_err();
    assert_eq!(error.code, BackupErrorCode::ConfirmationRequired);
}

#[tokio::test(flavor = "multi_thread")]
async fn short_password_is_refused_before_planning() {
    let (_root, paths) = setup().await;
    let mut hooks = NoopHooks;
    let cancel = CancelToken::new();
    let mut progress = |_update: Progress| {};
    let mut input = create_input(
        _root.path().join("short.whz"),
        BackupTier::Standard,
        vec!["core.config".into()],
        false,
    );
    input.password = "12345678901".into();
    let error = create::run(
        input,
        &paths,
        &app_info(),
        &mut hooks,
        &cancel,
        &mut progress,
    )
    .await
    .unwrap_err();
    assert_eq!(error.code, BackupErrorCode::WeakPassword);
}

#[tokio::test(flavor = "multi_thread")]
async fn cancel_removes_part_and_scratch_directory() {
    let (root, paths) = setup().await;
    let input = plan_input(&paths, BackupTier::Standard);
    let plan = catalog::plan(&input).unwrap();
    let selected = selectable_ids(&plan);

    let output = root.path().join("cancelled.whz");
    let token = CancelToken::new();
    let signal = token.clone();
    let mut calls = 0u32;
    let mut progress = move |_update: Progress| {
        calls += 1;
        if calls == 1 {
            signal.cancel();
        }
    };
    let mut hooks = NoopHooks;
    let error = create::run(
        create_input(output.clone(), BackupTier::Standard, selected, false),
        &paths,
        &app_info(),
        &mut hooks,
        &token,
        &mut progress,
    )
    .await
    .unwrap_err();
    assert_eq!(error.code, BackupErrorCode::Cancelled);

    assert!(!output.exists(), "no archive is left behind");
    let mut part = output.as_os_str().to_os_string();
    part.push(".part");
    assert!(
        !PathBuf::from(part).exists(),
        "no partial archive is left behind"
    );

    let scratch = paths.backup_dir.join("tmp");
    if scratch.is_dir() {
        let leftovers = fs::read_dir(&scratch).unwrap().count();
        assert_eq!(leftovers, 0, "the scratch directory is cleaned up");
    }
}
