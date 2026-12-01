//! Path-guard, digest, limit and version coverage for the backup manifest.

use backup_core::manifest::{
    dir_digest, validate_for_restore, validate_for_write, validate_relative, Limits,
};
use backup_core::models::{
    AppInfo, ArchiveScope, BackupManifest, BackupScope, BackupTier, Compression, ManifestFile,
    ManifestItem, ManifestSource, ManifestTotals, PreparedFile, RestoreAction, Sensitivity,
};
use backup_core::BackupErrorCode;

const MIB: u64 = 1024 * 1024;
const SHA_A: &str = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";

fn app_info(version: &str, identifier: &str) -> AppInfo {
    AppInfo {
        version: version.to_string(),
        identifier: identifier.to_string(),
        build: "release".to_string(),
    }
}

fn current_app() -> AppInfo {
    app_info("0.0.30", "com.anfioo.wingharness")
}

/// Base64 of sixteen zero bytes.
fn nonce_prefix() -> String {
    format!("{}AA==", "A".repeat(20))
}

fn chunks(size: u64) -> u64 {
    if size == 0 {
        0
    } else {
        (size + MIB - 1) / MIB
    }
}

fn manifest_file(path: &str, size: u64) -> ManifestFile {
    ManifestFile {
        path: path.to_string(),
        size,
        sha256: SHA_A.to_string(),
        compression: Compression::None,
        compressed_size: size,
        chunks: chunks(size),
        nonce_prefix: nonce_prefix(),
    }
}

fn dir_item(
    id: &str,
    source: &str,
    sensitivity: Sensitivity,
    files: Vec<ManifestFile>,
) -> ManifestItem {
    let size = files.iter().map(|file| file.size).sum();
    ManifestItem {
        id: id.to_string(),
        group: "test".to_string(),
        scope: BackupScope::DataDir,
        source: Some(source.to_string()),
        target: Some(source.to_string()),
        restore_action: RestoreAction::Copy,
        sensitivity,
        required: true,
        replace: Some("directory".to_string()),
        sha256: None,
        size,
        note: "Test item.".to_string(),
        files,
    }
}

fn single_item(id: &str, source: &str) -> ManifestItem {
    ManifestItem {
        id: id.to_string(),
        group: "test".to_string(),
        scope: BackupScope::DataDir,
        source: Some(source.to_string()),
        target: Some(source.to_string()),
        restore_action: RestoreAction::Copy,
        sensitivity: Sensitivity::Normal,
        required: true,
        replace: None,
        sha256: Some(SHA_A.to_string()),
        size: 10,
        note: "Test file.".to_string(),
        files: vec![manifest_file(source, 10)],
    }
}

fn manifest_with(items: Vec<ManifestItem>, tier: BackupTier) -> BackupManifest {
    let files = items.iter().map(|item| item.files.len() as u64).sum();
    let bytes = items.iter().map(|item| item.size).sum();
    BackupManifest {
        format: 1,
        app: current_app(),
        created_at: "2026-11-30T00:00:00Z".to_string(),
        tier,
        scope: ArchiveScope::App,
        source: ManifestSource {
            data_dir: "D:/data".to_string(),
            default_dir: "D:/data".to_string(),
            home: "C:/Users/test".to_string(),
            downloads_dir: "C:/Users/test/Downloads".to_string(),
            scoop_root: None,
            scoop_global_root: None,
            codeg_data_dir: "D:/data/codeg".to_string(),
            project_root: None,
        },
        totals: ManifestTotals {
            items: items.len() as u64,
            files,
            bytes,
        },
        items,
    }
}

fn valid_manifest() -> BackupManifest {
    manifest_with(
        vec![dir_item(
            "content.notes",
            "notes",
            Sensitivity::Normal,
            vec![manifest_file("notes/index.md", 10)],
        )],
        BackupTier::Standard,
    )
}

fn prepared_file(path: &str, sha256: &str, size: u64) -> PreparedFile {
    PreparedFile {
        item_id: "test.item".to_string(),
        package_path: path.to_string(),
        size,
        sha256: sha256.to_string(),
        compression: Compression::None,
        compressed_size: size,
        chunks: chunks(size),
        nonce_prefix: nonce_prefix(),
    }
}

#[test]
fn validate_relative_rejects_every_escape_shape() {
    let rejected = [
        "",
        "/etc/passwd",
        "//server/share",
        "\\\\server\\share",
        "C:/Windows",
        "C:relative",
        "c:relative",
        "../outside",
        "a/../b",
        "a/..",
        "a//b",
        "a/",
        "CON",
        "con.txt",
        "a/NUL.md",
        "a/COM3.log",
        "a/LPT9",
        "a/b.",
        "a/b ",
        "a\0b",
        "file:stream",
        "a:b",
    ];
    for path in rejected {
        assert!(
            validate_relative(path).is_err(),
            "'{path}' must be rejected"
        );
    }

    let long = "a".repeat(1025);
    assert!(
        validate_relative(&long).is_err(),
        "an overlong path must be rejected"
    );

    for path in ["a/b.txt", "notes/index.md", "a/COM10.txt", "a/LPT0.md"] {
        validate_relative(path).expect("a safe relative path");
    }
}

#[test]
fn a_valid_manifest_passes_both_validators() {
    let manifest = valid_manifest();
    validate_for_write(&manifest).expect("write validation");
    validate_for_restore(&manifest, &current_app(), &Limits::default())
        .expect("restore validation");
}

#[test]
fn dir_digest_is_order_independent() {
    let first = prepared_file(
        "notes/a.md",
        "1111111111111111111111111111111111111111111111111111111111111111",
        10,
    );
    let second = prepared_file(
        "notes/b.md",
        "2222222222222222222222222222222222222222222222222222222222222222",
        20,
    );

    let (left, left_total) = dir_digest(&[first.clone(), second.clone()]);
    let (right, right_total) = dir_digest(&[second, first]);

    assert_eq!(left, right);
    assert_eq!(left_total, 30);
    assert_eq!(right_total, 30);
    assert_eq!(left.len(), 64);
}

#[test]
fn a_standard_tier_archive_may_not_carry_credentials() {
    let manifest = manifest_with(
        vec![dir_item(
            "vault.file",
            "vault",
            Sensitivity::Secret,
            vec![manifest_file("vault/vault.whv", 10)],
        )],
        BackupTier::Standard,
    );
    let error = validate_for_restore(&manifest, &current_app(), &Limits::default())
        .expect_err("a secret item in a standard archive");
    assert_eq!(error.code, BackupErrorCode::CredentialInStandard);

    // The same item is accepted in a full archive.
    let manifest = manifest_with(manifest.items, BackupTier::Full);
    validate_for_restore(&manifest, &current_app(), &Limits::default()).expect("full archive");
}

#[test]
fn identifier_and_version_matrix_is_enforced() {
    let mut manifest = valid_manifest();
    validate_for_restore(&manifest, &current_app(), &Limits::default()).expect("equal versions");

    manifest.app.version = "0.0.29".to_string();
    validate_for_restore(&manifest, &current_app(), &Limits::default()).expect("older version");

    manifest.app.version = "0.0.31".to_string();
    let error = validate_for_restore(&manifest, &current_app(), &Limits::default())
        .expect_err("a newer archive");
    assert_eq!(error.code, BackupErrorCode::AppTooNew);

    manifest.app.version = "0.0.30".to_string();
    manifest.app.identifier = "com.example.other".to_string();
    let error = validate_for_restore(&manifest, &current_app(), &Limits::default())
        .expect_err("a different application");
    assert_eq!(error.code, BackupErrorCode::IdentifierMismatch);

    let mut newer_format = valid_manifest();
    newer_format.format = 2;
    let error = validate_for_restore(&newer_format, &current_app(), &Limits::default())
        .expect_err("a newer manifest format");
    assert_eq!(error.code, BackupErrorCode::UnsupportedVersion);
}

#[test]
fn hard_limits_are_enforced() {
    let manifest = valid_manifest();

    let limited = Limits {
        max_files: 0,
        ..Limits::default()
    };
    assert_eq!(
        validate_for_restore(&manifest, &current_app(), &limited)
            .expect_err("file count limit")
            .code,
        BackupErrorCode::TooLarge
    );

    let limited = Limits {
        max_file_bytes: 5,
        ..Limits::default()
    };
    assert_eq!(
        validate_for_restore(&manifest, &current_app(), &limited)
            .expect_err("single file limit")
            .code,
        BackupErrorCode::TooLarge
    );

    let limited = Limits {
        max_total_bytes: 5,
        ..Limits::default()
    };
    assert_eq!(
        validate_for_restore(&manifest, &current_app(), &limited)
            .expect_err("total size limit")
            .code,
        BackupErrorCode::TooLarge
    );

    let limited = Limits {
        max_path_bytes: 5,
        ..Limits::default()
    };
    assert_eq!(
        validate_for_restore(&manifest, &current_app(), &limited)
            .expect_err("path limit")
            .code,
        BackupErrorCode::TooLarge
    );

    let limited = Limits {
        max_manifest_bytes: 10,
        ..Limits::default()
    };
    assert_eq!(
        validate_for_restore(&manifest, &current_app(), &limited)
            .expect_err("manifest size limit")
            .code,
        BackupErrorCode::TooLarge
    );
}

#[test]
fn forbidden_files_are_rejected() {
    for path in [
        "notes/downloads.db-wal",
        "notes/downloads.db-shm",
        "notes/data-dir.txt",
        "notes/.window-state.json",
    ] {
        let manifest = manifest_with(
            vec![dir_item(
                "content.notes",
                "notes",
                Sensitivity::Normal,
                vec![manifest_file(path, 10)],
            )],
            BackupTier::Standard,
        );
        assert!(
            validate_for_write(&manifest).is_err(),
            "'{path}' must not be allowed into an archive"
        );
    }

    let manifest = manifest_with(
        vec![dir_item(
            "content.notes",
            "notes",
            Sensitivity::Normal,
            vec![manifest_file("other/index.md", 10)],
        )],
        BackupTier::Standard,
    );
    assert_eq!(
        validate_for_write(&manifest)
            .expect_err("a file outside its source")
            .code,
        BackupErrorCode::UnsafePath
    );

    let manifest = manifest_with(
        vec![single_item("core.config", "config.json")],
        BackupTier::Standard,
    );
    validate_for_write(&manifest).expect("a valid single-file item");
}

#[test]
fn duplicate_paths_and_inconsistent_totals_are_rejected() {
    let mut manifest = manifest_with(
        vec![dir_item(
            "content.notes",
            "notes",
            Sensitivity::Normal,
            vec![
                manifest_file("notes/a.md", 10),
                manifest_file("notes/a.md", 10),
            ],
        )],
        BackupTier::Standard,
    );
    assert_eq!(
        validate_for_write(&manifest)
            .expect_err("duplicate paths")
            .code,
        BackupErrorCode::InvalidInput
    );

    manifest.items[0].files.pop();
    manifest.items[0].size = 10;
    manifest.totals.files = 5;
    assert_eq!(
        validate_for_write(&manifest).expect_err("bad totals").code,
        BackupErrorCode::InvalidInput
    );
}
