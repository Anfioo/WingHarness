//! Restore coverage: replacement, `.whbak` rotation, SQLite sidecars, the
//! reverse-order rollback, cancellation, the generated UI settings and the
//! preflight dry run.
//!
//! Every test builds a throw-away sandbox data/home/backup directory and a
//! real `.whz` archive through the public container API. No test touches the
//! user's real data directory.

use std::fs;
use std::path::{Path, PathBuf};

use backup_core::container::{prepare, write};
use backup_core::models::{
    AppInfo, ArchiveScope, BackupManifest, BackupRestoreReport, BackupScope, BackupTier,
    CancelToken, ManifestFile, ManifestItem, ManifestSource, ManifestTotals, RestoreAction,
    RestorePaths, Sensitivity, Source, SourceFile,
};
use backup_core::{manifest, restore, BackupErrorCode};
use tempfile::TempDir;

const PASSWORD: &str = "correct horse battery";

fn app_info() -> AppInfo {
    AppInfo {
        version: "0.0.30".to_string(),
        identifier: "com.anfioo.wingharness".to_string(),
        build: "test".to_string(),
    }
}

// ---------------------------------------------------------------------------
// Archive construction
// ---------------------------------------------------------------------------

struct TestItem {
    id: &'static str,
    scope: BackupScope,
    source: &'static str,
    target: &'static str,
    action: RestoreAction,
    sensitivity: Sensitivity,
    required: bool,
    replace: Option<&'static str>,
    files: Vec<(&'static str, Vec<u8>)>,
}

impl TestItem {
    fn file(id: &'static str, source: &'static str, bytes: &[u8]) -> Self {
        Self {
            id,
            scope: BackupScope::DataDir,
            source,
            target: source,
            action: RestoreAction::Copy,
            sensitivity: Sensitivity::Normal,
            required: false,
            replace: None,
            files: vec![(source, bytes.to_vec())],
        }
    }

    fn directory(
        id: &'static str,
        path: &'static str,
        files: Vec<(&'static str, Vec<u8>)>,
    ) -> Self {
        Self {
            id,
            scope: BackupScope::DataDir,
            source: path,
            target: path,
            action: RestoreAction::Copy,
            sensitivity: Sensitivity::Private,
            required: false,
            replace: Some("directory"),
            files,
        }
    }
}

struct PackOptions {
    tier: BackupTier,
    scope: ArchiveScope,
    project_root: Option<String>,
    app: AppInfo,
}

impl Default for PackOptions {
    fn default() -> Self {
        Self {
            tier: BackupTier::Standard,
            scope: ArchiveScope::App,
            project_root: None,
            app: app_info(),
        }
    }
}

struct Pack {
    _dir: TempDir,
    path: PathBuf,
}

fn build_pack(options: PackOptions, items: Vec<TestItem>) -> Pack {
    let directory = tempfile::tempdir().unwrap();
    let pack = build_archive(directory.path(), options, &items).expect("write archive");
    Pack {
        _dir: directory,
        path: pack,
    }
}

fn build_archive(
    directory: &Path,
    options: PackOptions,
    items: &[TestItem],
) -> backup_core::BackupResult<PathBuf> {
    let mut sources = Vec::new();
    for item in items {
        for (package_path, bytes) in &item.files {
            sources.push(SourceFile {
                item_id: item.id.to_string(),
                package_path: (*package_path).to_string(),
                source: Source::Bytes(bytes.clone()),
            });
        }
    }

    let cancel = CancelToken::new();
    let prepared = prepare(&sources, &cancel, &mut |_| {})?;

    let manifest_items: Vec<ManifestItem> = items
        .iter()
        .map(|item| {
            let files: Vec<ManifestFile> = prepared
                .iter()
                .filter(|file| file.item_id == item.id)
                .map(|file| ManifestFile {
                    path: file.package_path.clone(),
                    size: file.size,
                    sha256: file.sha256.clone(),
                    compression: file.compression,
                    compressed_size: file.compressed_size,
                    chunks: file.chunks,
                    nonce_prefix: file.nonce_prefix.clone(),
                })
                .collect();
            ManifestItem {
                id: item.id.to_string(),
                group: "test".to_string(),
                scope: item.scope,
                source: Some(item.source.to_string()),
                target: Some(item.target.to_string()),
                restore_action: item.action,
                sensitivity: item.sensitivity,
                required: item.required,
                replace: item.replace.map(str::to_string),
                sha256: None,
                size: files.iter().map(|file| file.size).sum(),
                note: "Test item.".to_string(),
                files,
            }
        })
        .collect();

    let manifest = BackupManifest {
        format: 1,
        app: options.app,
        created_at: "2026-12-01T00:00:00Z".to_string(),
        tier: options.tier,
        scope: options.scope,
        source: ManifestSource {
            data_dir: "D:/old-data".to_string(),
            default_dir: "D:/old-default".to_string(),
            home: "C:/Users/old".to_string(),
            downloads_dir: "C:/Users/old/Downloads".to_string(),
            scoop_root: None,
            scoop_global_root: None,
            codeg_data_dir: "D:/old-data/codeg".to_string(),
            project_root: options.project_root,
        },
        totals: ManifestTotals {
            items: manifest_items.len() as u64,
            files: prepared.len() as u64,
            bytes: prepared.iter().map(|file| file.size).sum(),
        },
        items: manifest_items,
    };

    let path = directory.join("archive.whz");
    write(&path, PASSWORD, &manifest, &sources, &cancel, &mut |_| {})?;
    Ok(path)
}

// ---------------------------------------------------------------------------
// Sandbox
// ---------------------------------------------------------------------------

struct Sandbox {
    _dir: TempDir,
    data: PathBuf,
    home: PathBuf,
    default: PathBuf,
    backup: PathBuf,
}

impl Sandbox {
    fn new() -> Self {
        let directory = tempfile::tempdir().unwrap();
        let data = directory.path().join("data");
        let home = directory.path().join("home");
        let default = directory.path().join("default");
        let backup = directory.path().join("backup");
        for path in [&data, &home, &default, &backup] {
            fs::create_dir_all(path).unwrap();
        }
        Self {
            _dir: directory,
            data,
            home,
            default,
            backup,
        }
    }

    fn paths(&self) -> RestorePaths {
        RestorePaths {
            data_dir: self.data.clone(),
            default_dir: self.default.clone(),
            backup_dir: self.backup.clone(),
            home: self.home.clone(),
            scoop_root: None,
            scoop_global_root: None,
            project_root: None,
        }
    }

    fn write(&self, relative: &str, bytes: &[u8]) {
        let path = self.data.join(relative);
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent).unwrap();
        }
        fs::write(path, bytes).unwrap();
    }
}

fn read(path: &Path) -> Vec<u8> {
    fs::read(path).unwrap_or_else(|error| panic!("read {}: {error}", path.display()))
}

fn whbak_siblings(directory: &Path) -> Vec<PathBuf> {
    fs::read_dir(directory)
        .unwrap()
        .flatten()
        .map(|entry| entry.path())
        .filter(|path| {
            path.file_name()
                .map(|name| name.to_string_lossy().contains(".whbak-"))
                .unwrap_or(false)
        })
        .collect()
}

fn report_file(sandbox: &Sandbox) -> BackupRestoreReport {
    let bytes = read(&sandbox.backup.join("restore-report.json"));
    serde_json::from_slice(&bytes).expect("restore report")
}

// ---------------------------------------------------------------------------
// Replacement
// ---------------------------------------------------------------------------

#[tokio::test]
async fn single_file_is_created_then_replaced() {
    let pack = build_pack(
        PackOptions::default(),
        vec![TestItem::file("core.config", "config.json", b"new-config")],
    );
    let sandbox = Sandbox::new();

    let dry_run = restore::preflight(&pack.path, PASSWORD, &sandbox.paths(), &app_info())
        .await
        .expect("preflight create");
    assert_eq!(dry_run.items.len(), 1);
    assert!(dry_run.items[0].conflicts.is_empty());
    assert!(dry_run.items[0].reason.contains("Create"));

    let report = restore::apply(
        &pack.path,
        PASSWORD,
        &["core.config".to_string()],
        &sandbox.paths(),
        &app_info(),
        &CancelToken::new(),
        &mut |_| {},
    )
    .await
    .expect("apply create");
    assert_eq!(read(&sandbox.data.join("config.json")), b"new-config");
    assert_eq!(report.applied.len(), 1);
    assert_eq!(report.applied[0].id, "core.config");
    assert_eq!(report_file(&sandbox).applied[0].id, "core.config");

    sandbox.write("config.json", b"old-config");
    let dry_run = restore::preflight(&pack.path, PASSWORD, &sandbox.paths(), &app_info())
        .await
        .expect("preflight replace");
    assert_eq!(dry_run.items[0].conflicts.len(), 1);

    let report = restore::apply(
        &pack.path,
        PASSWORD,
        &["core.config".to_string()],
        &sandbox.paths(),
        &app_info(),
        &CancelToken::new(),
        &mut |_| {},
    )
    .await
    .expect("apply replace");
    assert_eq!(read(&sandbox.data.join("config.json")), b"new-config");
    assert_eq!(report.backups.len(), 1);
    assert_eq!(read(Path::new(&report.backups[0])), b"old-config");
    assert_eq!(
        report.applied[0].backup.as_deref(),
        Some(report.backups[0].as_str())
    );
}

#[tokio::test]
async fn directory_is_replaced_whole() {
    let pack = build_pack(
        PackOptions::default(),
        vec![TestItem::directory(
            "content.notes",
            "notes",
            vec![
                ("notes/a.md", b"# a".to_vec()),
                ("notes/sub/b.md", b"# b".to_vec()),
            ],
        )],
    );
    let sandbox = Sandbox::new();
    sandbox.write("notes/old.md", b"# old");

    let report = restore::apply(
        &pack.path,
        PASSWORD,
        &["content.notes".to_string()],
        &sandbox.paths(),
        &app_info(),
        &CancelToken::new(),
        &mut |_| {},
    )
    .await
    .expect("apply directory");

    assert_eq!(read(&sandbox.data.join("notes/a.md")), b"# a");
    assert_eq!(read(&sandbox.data.join("notes/sub/b.md")), b"# b");
    assert!(!sandbox.data.join("notes/old.md").exists());

    let backup = PathBuf::from(report.backups.first().expect("directory backup"));
    assert!(backup.is_dir());
    assert_eq!(read(&backup.join("old.md")), b"# old");
}

#[tokio::test]
async fn sqlite_sidecars_move_with_the_old_database() {
    let pack = build_pack(
        PackOptions::default(),
        vec![TestItem {
            id: "content.mailDb",
            scope: BackupScope::DataDir,
            source: "one-mail/onemail.db",
            target: "one-mail/onemail.db",
            action: RestoreAction::Copy,
            sensitivity: Sensitivity::Private,
            required: false,
            replace: Some("files"),
            files: vec![("one-mail/onemail.db", b"new-db".to_vec())],
        }],
    );
    let sandbox = Sandbox::new();
    sandbox.write("one-mail/onemail.db", b"old-db");
    sandbox.write("one-mail/onemail.db-wal", b"old-wal");
    sandbox.write("one-mail/onemail.db-shm", b"old-shm");

    let dry_run = restore::preflight(&pack.path, PASSWORD, &sandbox.paths(), &app_info())
        .await
        .expect("preflight sqlite");
    assert_eq!(dry_run.items[0].conflicts.len(), 3);

    let report = restore::apply(
        &pack.path,
        PASSWORD,
        &["content.mailDb".to_string()],
        &sandbox.paths(),
        &app_info(),
        &CancelToken::new(),
        &mut |_| {},
    )
    .await
    .expect("apply sqlite");

    assert_eq!(read(&sandbox.data.join("one-mail/onemail.db")), b"new-db");
    assert!(!sandbox.data.join("one-mail/onemail.db-wal").exists());
    assert!(!sandbox.data.join("one-mail/onemail.db-shm").exists());
    assert_eq!(report.backups.len(), 3);
    for backup in &report.backups {
        let path = PathBuf::from(backup);
        assert!(path.exists(), "{}", path.display());
        assert!(path.to_string_lossy().contains(".whbak-"));
    }
    assert_eq!(whbak_siblings(&sandbox.data.join("one-mail")).len(), 3);
}

// ---------------------------------------------------------------------------
// Validation and preflight
// ---------------------------------------------------------------------------

#[tokio::test]
async fn wrong_password_writes_nothing() {
    let pack = build_pack(
        PackOptions::default(),
        vec![TestItem::file("core.config", "config.json", b"new-config")],
    );
    let sandbox = Sandbox::new();
    sandbox.write("config.json", b"old-config");

    let error = restore::preflight(&pack.path, "wrong password", &sandbox.paths(), &app_info())
        .await
        .expect_err("preflight");
    assert_eq!(error.code, BackupErrorCode::WrongPassword);

    let error = restore::apply(
        &pack.path,
        "wrong password",
        &["core.config".to_string()],
        &sandbox.paths(),
        &app_info(),
        &CancelToken::new(),
        &mut |_| {},
    )
    .await
    .expect_err("apply");
    assert_eq!(error.code, BackupErrorCode::WrongPassword);

    assert_eq!(read(&sandbox.data.join("config.json")), b"old-config");
    assert!(whbak_siblings(&sandbox.data).is_empty());
    assert!(!sandbox.backup.join("restore-report.json").exists());
}

#[tokio::test]
async fn identifier_and_app_version_are_checked() {
    let mut options = PackOptions::default();
    options.app.identifier = "com.other.app".to_string();
    let pack = build_pack(
        options,
        vec![TestItem::file("core.config", "config.json", b"x")],
    );
    let sandbox = Sandbox::new();
    let error = restore::preflight(&pack.path, PASSWORD, &sandbox.paths(), &app_info())
        .await
        .expect_err("identifier");
    assert_eq!(error.code, BackupErrorCode::IdentifierMismatch);

    let mut options = PackOptions::default();
    options.app.version = "999.0.0".to_string();
    let pack = build_pack(
        options,
        vec![TestItem::file("core.config", "config.json", b"x")],
    );
    let error = restore::preflight(&pack.path, PASSWORD, &sandbox.paths(), &app_info())
        .await
        .expect_err("app version");
    assert_eq!(error.code, BackupErrorCode::AppTooNew);
}

fn vault_item(bytes: Vec<u8>) -> TestItem {
    TestItem {
        id: "vault.file",
        scope: BackupScope::DataDir,
        source: "vault",
        target: "vault",
        action: RestoreAction::Copy,
        sensitivity: Sensitivity::Secret,
        required: true,
        replace: Some("files"),
        files: vec![("vault/vault.whv", bytes)],
    }
}

fn vault_bytes(version: u16) -> Vec<u8> {
    let mut bytes = b"WHVLT1\0".to_vec();
    bytes.extend_from_slice(&version.to_le_bytes());
    bytes.extend_from_slice(&[0u8; 128]);
    bytes
}

#[tokio::test]
async fn vault_version_is_checked() {
    let options = || PackOptions {
        tier: BackupTier::Full,
        ..PackOptions::default()
    };
    let sandbox = Sandbox::new();

    let pack = build_pack(options(), vec![vault_item(vault_bytes(2))]);
    let error = restore::preflight(&pack.path, PASSWORD, &sandbox.paths(), &app_info())
        .await
        .expect_err("vault version");
    assert_eq!(error.code, BackupErrorCode::UnsupportedVersion);

    let pack = build_pack(options(), vec![vault_item(b"NOTAVLT\0hello".to_vec())]);
    let error = restore::preflight(&pack.path, PASSWORD, &sandbox.paths(), &app_info())
        .await
        .expect_err("vault magic");
    assert_eq!(error.code, BackupErrorCode::Corrupt);

    let mut missing = vault_item(Vec::new());
    missing.files.clear();
    let pack = build_pack(options(), vec![missing]);
    let error = restore::preflight(&pack.path, PASSWORD, &sandbox.paths(), &app_info())
        .await
        .expect_err("vault missing");
    assert_eq!(error.code, BackupErrorCode::Corrupt);

    let pack = build_pack(options(), vec![vault_item(vault_bytes(1))]);
    restore::preflight(&pack.path, PASSWORD, &sandbox.paths(), &app_info())
        .await
        .expect("vault version one");
}

#[tokio::test]
async fn standard_tier_cannot_carry_secrets() {
    let pack = build_pack(
        PackOptions::default(),
        vec![TestItem {
            sensitivity: Sensitivity::Secret,
            ..TestItem::file("ai.ccs", "ccs/ccs.db", b"secret")
        }],
    );
    let sandbox = Sandbox::new();
    let error = restore::preflight(&pack.path, PASSWORD, &sandbox.paths(), &app_info())
        .await
        .expect_err("credential");
    assert_eq!(error.code, BackupErrorCode::CredentialInStandard);
}

#[tokio::test]
async fn project_scope_requires_its_root() {
    let options = PackOptions {
        scope: ArchiveScope::Project,
        project_root: Some("Z:/does/not/exist".to_string()),
        ..PackOptions::default()
    };
    let pack = build_pack(
        options,
        vec![TestItem {
            scope: BackupScope::Project,
            ..TestItem::file("project.db", ".wh/db/data.db", b"db")
        }],
    );
    let sandbox = Sandbox::new();
    let error = restore::preflight(&pack.path, PASSWORD, &sandbox.paths(), &app_info())
        .await
        .expect_err("project root");
    assert_eq!(error.code, BackupErrorCode::NotFound);
}

#[test]
fn escaping_targets_never_reach_the_archive() {
    for target in ["../escape", "C:/escape", "//server/share", "name."] {
        let directory = tempfile::tempdir().unwrap();
        let item = TestItem {
            target,
            ..TestItem::file("core.config", "config.json", b"x")
        };
        let error = build_archive(directory.path(), PackOptions::default(), &[item])
            .expect_err("escaping target");
        assert_eq!(error.code, BackupErrorCode::UnsafePath, "{target}");
    }

    for relative in ["../x", "C:/x", "//server/share", "a./b", "a /b"] {
        assert_eq!(
            manifest::validate_relative(relative)
                .expect_err(relative)
                .code,
            BackupErrorCode::UnsafePath,
            "{relative}"
        );
    }
}

#[tokio::test]
async fn preflight_reports_conflicts_and_space() {
    let pack = build_pack(
        PackOptions::default(),
        vec![TestItem::file("core.config", "config.json", &[b'x'; 100])],
    );
    let sandbox = Sandbox::new();
    sandbox.write("config.json", b"old");

    let report = restore::preflight(&pack.path, PASSWORD, &sandbox.paths(), &app_info())
        .await
        .expect("preflight");
    assert_eq!(report.items[0].conflicts.len(), 1);
    assert_eq!(report.required_bytes, 100);
    assert!(report.items[0].selected_by_default);
    #[cfg(windows)]
    assert!(report.free_bytes > 0);
    #[cfg(not(windows))]
    {
        assert_eq!(report.free_bytes, 0);
        assert!(report
            .warnings
            .iter()
            .any(|warning| warning.code == "space-unknown"));
    }
}

// ---------------------------------------------------------------------------
// Selection
// ---------------------------------------------------------------------------

#[tokio::test]
async fn selection_is_validated() {
    let pack = build_pack(
        PackOptions::default(),
        vec![TestItem::file("core.config", "config.json", b"x")],
    );
    let sandbox = Sandbox::new();

    let error = restore::apply(
        &pack.path,
        PASSWORD,
        &["nope".to_string()],
        &sandbox.paths(),
        &app_info(),
        &CancelToken::new(),
        &mut |_| {},
    )
    .await
    .expect_err("unknown id");
    assert_eq!(error.code, BackupErrorCode::InvalidInput);

    let pack = build_pack(
        PackOptions::default(),
        vec![TestItem {
            required: true,
            ..TestItem::file("core.config", "config.json", b"x")
        }],
    );
    let error = restore::apply(
        &pack.path,
        PASSWORD,
        &[],
        &sandbox.paths(),
        &app_info(),
        &CancelToken::new(),
        &mut |_| {},
    )
    .await
    .expect_err("required");
    assert_eq!(error.code, BackupErrorCode::InvalidInput);

    let pack = build_pack(
        PackOptions::default(),
        vec![TestItem {
            action: RestoreAction::Reinstall,
            files: Vec::new(),
            ..TestItem::file("system.scoopApps", "scoop", b"")
        }],
    );
    let error = restore::apply(
        &pack.path,
        PASSWORD,
        &["system.scoopApps".to_string()],
        &sandbox.paths(),
        &app_info(),
        &CancelToken::new(),
        &mut |_| {},
    )
    .await
    .expect_err("external selected");
    assert_eq!(error.code, BackupErrorCode::InvalidInput);
}

// ---------------------------------------------------------------------------
// Rollback and cancellation
// ---------------------------------------------------------------------------

#[tokio::test]
async fn a_failing_item_rolls_back_the_applied_ones() {
    let pack = build_pack(
        PackOptions::default(),
        vec![
            TestItem::file("a.file", "a.txt", b"new-a"),
            TestItem::file("b.file", "blocked/b.txt", b"new-b"),
        ],
    );
    let sandbox = Sandbox::new();
    sandbox.write("a.txt", b"old-a");
    sandbox.write("blocked", b"this is a file, not a directory");

    let error = restore::apply(
        &pack.path,
        PASSWORD,
        &["a.file".to_string(), "b.file".to_string()],
        &sandbox.paths(),
        &app_info(),
        &CancelToken::new(),
        &mut |_| {},
    )
    .await
    .expect_err("blocked parent");

    assert_eq!(error.code, BackupErrorCode::Io, "{error}");
    assert_eq!(read(&sandbox.data.join("a.txt")), b"old-a");
    assert!(whbak_siblings(&sandbox.data).is_empty());
    assert!(!sandbox.data.join("blocked/b.txt").exists());
    assert!(!sandbox.backup.join("restore-report.json").exists());
}

#[tokio::test]
async fn cancelling_rolls_everything_back() {
    let pack = build_pack(
        PackOptions::default(),
        vec![
            TestItem::file("a.file", "a.txt", b"new-a"),
            TestItem::file("b.file", "b.txt", b"new-b"),
        ],
    );
    let sandbox = Sandbox::new();
    let cancel = CancelToken::new();
    let mut calls = 0;

    let error = restore::apply(
        &pack.path,
        PASSWORD,
        &["a.file".to_string(), "b.file".to_string()],
        &sandbox.paths(),
        &app_info(),
        &cancel,
        &mut |_| {
            calls += 1;
            if calls == 2 {
                cancel.cancel();
            }
        },
    )
    .await
    .expect_err("cancelled");

    assert_eq!(error.code, BackupErrorCode::Cancelled);
    assert!(!sandbox.data.join("a.txt").exists());
    assert!(!sandbox.data.join("b.txt").exists());
    assert!(!sandbox.backup.join("restore-report.json").exists());
}

// ---------------------------------------------------------------------------
// Generated items
// ---------------------------------------------------------------------------

#[tokio::test]
async fn generated_scoop_inventory_becomes_external_commands() {
    let inventory = br#"{
        "scoopRoot": "C:/scoop",
        "scoopGlobalRoot": null,
        "buckets": [{"name": "main", "remote": "https://github.com/ScoopInstaller/Main", "branch": null}],
        "apps": [{"name": "7zip", "version": "24.09", "bucket": "main", "global": false, "hold": true, "plugin": false}]
    }"#;
    let pack = build_pack(
        PackOptions::default(),
        vec![TestItem {
            id: "dev.scoopInventory",
            scope: BackupScope::Generated,
            source: "generated/scoop-inventory.json",
            target: "restored-scoop-inventory.json",
            action: RestoreAction::Rebuild,
            sensitivity: Sensitivity::Normal,
            required: false,
            replace: None,
            files: vec![("generated/scoop-inventory.json", inventory.to_vec())],
        }],
    );
    let sandbox = Sandbox::new();

    let report = restore::apply(
        &pack.path,
        PASSWORD,
        &[],
        &sandbox.paths(),
        &app_info(),
        &CancelToken::new(),
        &mut |_| {},
    )
    .await
    .expect("apply generated inventory");

    let action = report
        .external
        .iter()
        .find(|action| action.id == "dev.scoopInventory")
        .expect("the inventory is an external step");
    assert_eq!(action.restore_action, RestoreAction::Rebuild);
    assert_eq!(
        action.commands,
        vec![
            "scoop bucket add main https://github.com/ScoopInstaller/Main".to_string(),
            "scoop install 7zip".to_string(),
            "scoop hold 7zip".to_string(),
        ]
    );
    assert!(!sandbox
        .backup
        .join("restored-scoop-inventory.json")
        .exists());
}

#[tokio::test]
async fn rewrite_notes_reach_the_restore_report() {
    let pack = build_pack(
        PackOptions::default(),
        vec![TestItem {
            id: "platform.clash",
            scope: BackupScope::DataDir,
            source: "clash/clash.json",
            target: "clash/clash.json",
            action: RestoreAction::Copy,
            sensitivity: Sensitivity::Normal,
            required: false,
            replace: None,
            files: vec![("clash/clash.json", br#"{"controller":9090}"#.to_vec())],
        }],
    );
    let sandbox = Sandbox::new();

    let report = restore::apply(
        &pack.path,
        PASSWORD,
        &["platform.clash".to_string()],
        &sandbox.paths(),
        &app_info(),
        &CancelToken::new(),
        &mut |_| {},
    )
    .await
    .expect("apply clash settings");

    assert_eq!(
        read(&sandbox.data.join("clash/clash.json")),
        br#"{"controller":9090}"#
    );
    assert!(
        report
            .notes
            .iter()
            .any(|note| note.contains("Clash controller port")),
        "rewrite notes must be merged into the report: {:?}",
        report.notes
    );
}

#[tokio::test]
async fn generated_ui_settings_land_in_the_backup_directory() {
    let pack = build_pack(
        PackOptions::default(),
        vec![TestItem {
            id: "core.uiSettings",
            scope: BackupScope::Generated,
            source: "external/ui-settings.json",
            target: "restored-ui-settings.json",
            action: RestoreAction::Copy,
            sensitivity: Sensitivity::Normal,
            required: false,
            replace: None,
            files: vec![("external/ui-settings.json", br#"{"version":1}"#.to_vec())],
        }],
    );
    let sandbox = Sandbox::new();

    let report = restore::apply(
        &pack.path,
        PASSWORD,
        &["core.uiSettings".to_string()],
        &sandbox.paths(),
        &app_info(),
        &CancelToken::new(),
        &mut |_| {},
    )
    .await
    .expect("apply generated");

    let restored = sandbox.backup.join("restored-ui-settings.json");
    assert_eq!(read(&restored), br#"{"version":1}"#);
    assert!(report.ui_settings_restored);
    assert_eq!(report.applied[0].id, "core.uiSettings");
}
