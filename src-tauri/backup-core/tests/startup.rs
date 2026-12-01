//! The scheduled-restore marker: what normal mode writes, what the setup hook
//! reads on the next boot, and how a corrupt marker is kept from locking the
//! app out.
//!
//! The module keeps process-global state (the resolved backup directory and
//! whether this boot is restore mode), so the whole lifecycle runs in one test.

use std::fs;
use std::path::Path;

use backup_core::error::BackupErrorCode;
use backup_core::{paths, startup};

fn marker_names(dir: &Path) -> Vec<String> {
    fs::read_dir(dir)
        .unwrap()
        .flatten()
        .map(|entry| entry.file_name().to_string_lossy().into_owned())
        .filter(|name| name.starts_with(paths::PENDING_RESTORE_FILE))
        .collect()
}

#[test]
fn schedule_prepare_boot_and_discard_corrupt_markers() {
    let temp = tempfile::tempdir().unwrap();
    let backup_dir = temp.path().join("backup");
    fs::create_dir_all(&backup_dir).unwrap();
    paths::CONFIG_DIR.set(backup_dir.clone()).ok();

    let archive = temp.path().join("package.whz");
    fs::write(&archive, b"header placeholder").unwrap();

    // A missing archive is refused instead of leaving a dangling marker.
    let error = startup::schedule(&temp.path().join("missing.whz"), temp.path()).unwrap_err();
    assert_eq!(error.code, BackupErrorCode::NotFound);

    // Scheduling writes the marker atomically and never stores the password.
    let marker = startup::schedule(&archive, temp.path()).unwrap();
    assert!(marker.is_file());
    assert!(
        !marker_names(&backup_dir)
            .iter()
            .any(|name| name.ends_with(".tmp"))
    );
    let raw = fs::read_to_string(&marker).unwrap();
    assert!(!raw.to_ascii_lowercase().contains("password"));
    assert!(raw.contains("package.whz"));

    // The next boot enters restore mode and exposes the scheduled archive.
    assert!(startup::initialize(&backup_dir));
    assert!(startup::is_restore_mode());
    let pending = startup::pending().expect("a pending restore");
    assert_eq!(pending.path, archive.display().to_string());
    assert_eq!(pending.version, 1);

    // A successful restore or a cancel removes the marker.
    startup::clear().unwrap();
    assert!(!marker.exists());
    assert!(startup::pending().is_none());

    // A corrupt marker is moved aside and the boot continues normally.
    fs::write(&marker, b"{ not json").unwrap();
    assert!(!startup::initialize(&backup_dir));
    assert!(!marker.exists());
    let aside = marker_names(&backup_dir);
    assert_eq!(aside.len(), 1, "exactly one moved-aside marker: {aside:?}");
    assert!(aside[0].contains(".bak-"), "the marker is kept aside: {aside:?}");
}
