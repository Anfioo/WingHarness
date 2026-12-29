//! Coverage for the cleanup sweep: the pre-restore `.whbak` copies listed in
//! the report, the scratch directory, the history list and the 24-hour startup
//! sweep. Nothing here touches the real data directory.

use std::fs;
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime};

use backup_core::models::{ArchiveScope, BackupHistoryEntry, BackupTier, CleanupWhat};
use backup_core::{cleanup, history};
use tempfile::TempDir;

const OLD_SUFFIX: &str = "20261201-000000";

fn write(path: &Path, bytes: &[u8]) {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).unwrap();
    }
    fs::write(path, bytes).unwrap();
}

fn write_report(backup: &Path, backups: &[PathBuf]) -> PathBuf {
    let report = backup.join("restore-report.json");
    let value = serde_json::json!({ "backups": backups });
    fs::write(&report, serde_json::to_vec_pretty(&value).unwrap()).unwrap();
    report
}

fn as_text(path: &Path) -> String {
    path.display().to_string()
}

fn history_entry(id: &str) -> BackupHistoryEntry {
    BackupHistoryEntry {
        id: id.to_string(),
        path: format!("C:/backups/{id}.whz"),
        created_at: "2026-12-01T00:00:00Z".to_string(),
        tier: BackupTier::Standard,
        scope: ArchiveScope::App,
        project_root: None,
        app_version: "0.0.1".to_string(),
        item_count: 1,
        file_count: 1,
        bytes: 1,
        status: "completed".to_string(),
    }
}

#[test]
fn pre_restore_removes_only_the_reported_whbak_copies() {
    let root = TempDir::new().unwrap();
    let backup = root.path().join("backup");
    let data = root.path().join("data");
    fs::create_dir_all(&backup).unwrap();

    let file_copy = data.join(format!("config.json.whbak-{OLD_SUFFIX}"));
    write(&file_copy, b"old config");
    let directory_copy = data.join(format!("notes.whbak-{OLD_SUFFIX}"));
    write(&directory_copy.join("child/page.md"), b"old note");
    let missing = data.join(format!("gone.whbak-{OLD_SUFFIX}"));
    let unrelated = data.join("important.txt");
    write(&unrelated, b"keep me");

    let report = write_report(
        &backup,
        &[
            file_copy.clone(),
            directory_copy.clone(),
            missing,
            unrelated.clone(),
        ],
    );

    let result = cleanup::cleanup(CleanupWhat::PreRestore, &backup, &report).expect("pre-restore");

    assert!(result.deleted.contains(&as_text(&file_copy)));
    assert!(result.deleted.contains(&as_text(&directory_copy)));
    assert!(!file_copy.exists());
    assert!(!directory_copy.exists());
    // A path the restore could not have produced is reported, never deleted.
    assert_eq!(result.failed, vec![as_text(&unrelated)]);
    assert!(unrelated.exists());
    // The report stays for the restore guide.
    assert!(report.exists());
}

#[test]
fn a_missing_or_corrupt_report_is_an_empty_pre_restore() {
    let root = TempDir::new().unwrap();
    let backup = root.path().join("backup");
    fs::create_dir_all(&backup).unwrap();

    let missing = backup.join("restore-report.json");
    let result =
        cleanup::cleanup(CleanupWhat::PreRestore, &backup, &missing).expect("missing report");
    assert!(result.deleted.is_empty());
    assert!(result.failed.is_empty());

    let corrupt = backup.join("restore-report.json");
    fs::write(&corrupt, b"not json").unwrap();
    let result =
        cleanup::cleanup(CleanupWhat::PreRestore, &backup, &corrupt).expect("corrupt report");
    assert!(result.deleted.is_empty());
    assert!(result.failed.is_empty());
}

#[test]
fn tmp_removes_every_entry_and_keeps_the_directory() {
    let root = TempDir::new().unwrap();
    let backup = root.path().join("backup");
    let first = backup.join("tmp/scratch-a");
    let nested = backup.join("tmp/nested/scratch-b");
    write(&first, b"a");
    write(&nested, b"b");

    let result = cleanup::cleanup(
        CleanupWhat::Tmp,
        &backup,
        &backup.join("restore-report.json"),
    )
    .expect("tmp");
    assert_eq!(result.deleted.len(), 2);
    assert!(result.failed.is_empty());
    assert!(!first.exists());
    assert!(!nested.exists());
    assert!(backup.join("tmp").is_dir());

    let again = cleanup::cleanup(
        CleanupWhat::Tmp,
        &backup,
        &backup.join("restore-report.json"),
    )
    .expect("empty tmp");
    assert!(again.deleted.is_empty());
}

#[test]
fn history_removes_every_entry_and_keeps_the_store() {
    let root = TempDir::new().unwrap();
    let backup = root.path().join("backup");
    fs::create_dir_all(&backup).unwrap();
    history::append(&backup, &history_entry("first")).unwrap();
    history::append(&backup, &history_entry("second")).unwrap();

    let result = cleanup::cleanup(
        CleanupWhat::History,
        &backup,
        &backup.join("restore-report.json"),
    )
    .expect("history");
    assert_eq!(
        result.deleted,
        vec!["history:second".to_string(), "history:first".to_string()]
    );
    assert!(result.failed.is_empty());
    assert!(history::list(&backup).unwrap().is_empty());
    // The store document itself stays, so the next append starts from a file.
    assert!(backup.join("history.json").exists());
}

#[test]
fn all_sweeps_copies_scratch_and_history_together() {
    let root = TempDir::new().unwrap();
    let backup = root.path().join("backup");
    fs::create_dir_all(&backup).unwrap();
    let copy = root
        .path()
        .join("data")
        .join(format!("config.json.whbak-{OLD_SUFFIX}"));
    write(&copy, b"old");
    let scratch = backup.join("tmp").join("task");
    write(&scratch.join("snapshot.db"), b"sqlite");
    history::append(&backup, &history_entry("one")).unwrap();
    let report = write_report(&backup, &[copy.clone()]);

    let result = cleanup::cleanup(CleanupWhat::All, &backup, &report).expect("cleanup all");

    assert!(result.deleted.contains(&as_text(&copy)));
    assert!(result.deleted.contains(&as_text(&scratch)));
    assert!(result.deleted.contains(&"history:one".to_string()));
    assert!(!copy.exists());
    assert!(!scratch.exists());
    assert!(history::list(&backup).unwrap().is_empty());
    assert!(result.failed.is_empty());
}

#[test]
fn startup_sweeps_only_scratch_older_than_a_day() {
    let root = TempDir::new().unwrap();
    let backup = root.path().join("backup");
    let old = backup.join("tmp").join("old-task");
    let fresh = backup.join("tmp").join("fresh-task");
    write(&old, b"old");
    write(&fresh, b"fresh");

    let stale = SystemTime::now() - Duration::from_secs(25 * 60 * 60);
    let file = fs::File::options().write(true).open(&old).unwrap();
    file.set_modified(stale).unwrap();
    drop(file);

    cleanup::on_startup(&backup).expect("startup sweep");

    assert!(!old.exists());
    assert!(fresh.exists());
}

#[test]
fn startup_without_a_tmp_directory_is_a_no_op() {
    let root = TempDir::new().unwrap();
    cleanup::on_startup(&root.path().join("backup")).expect("startup");
}
