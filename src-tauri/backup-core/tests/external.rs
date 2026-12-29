//! Coverage for the generated restore output: the one-shot UI settings file and
//! the Scoop checklist. Every test uses a throw-away directory.

use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};

use backup_core::external::{restore_generated, take_ui_settings};
use backup_core::models::RestoreAction;
use backup_core::{BackupErrorCode, ScoopInventory};
use tempfile::TempDir;

fn write(dir: &Path, name: &str, bytes: &[u8]) -> PathBuf {
    let path = dir.join(name);
    fs::write(&path, bytes).unwrap();
    path
}

fn inventory() -> ScoopInventory {
    serde_json::from_value(serde_json::json!({
        "scoopRoot": "C:/Users/test/scoop",
        "scoopGlobalRoot": "C:/ProgramData/scoop",
        "buckets": [
            {
                "name": "main",
                "remote": "https://github.com/ScoopInstaller/Main",
                "branch": "master"
            },
            { "name": "extras", "remote": null, "branch": null }
        ],
        "apps": [
            {
                "name": "7zip",
                "version": "24.09",
                "bucket": "main",
                "global": false,
                "hold": false,
                "plugin": false
            },
            {
                "name": "git",
                "version": "2.47.0",
                "bucket": "main",
                "global": true,
                "hold": true,
                "plugin": false
            }
        ]
    }))
    .unwrap()
}

#[test]
fn take_ui_settings_returns_strings_once_and_deletes_the_file() {
    let directory = TempDir::new().unwrap();
    let path = write(
        directory.path(),
        "restored-ui-settings.json",
        br#"{"version":1,"settings":{"i18nextLng":"en","theme":"dark","count":3,"nested":{"a":1}}}"#,
    );

    let settings = take_ui_settings(directory.path())
        .expect("take ui settings")
        .expect("restored settings");
    let expected = BTreeMap::from([
        ("i18nextLng".to_string(), "en".to_string()),
        ("theme".to_string(), "dark".to_string()),
    ]);
    assert_eq!(settings, expected);
    assert!(!path.exists());
    assert_eq!(
        take_ui_settings(directory.path()).expect("second take"),
        None
    );
}

#[test]
fn corrupted_ui_settings_are_deleted_and_reported_as_none() {
    let directory = TempDir::new().unwrap();
    let path = write(
        directory.path(),
        "restored-ui-settings.json",
        b"this is not json",
    );

    assert_eq!(take_ui_settings(directory.path()).expect("corrupt"), None);
    assert!(!path.exists());
}

#[test]
fn ui_settings_with_an_unknown_version_are_ignored() {
    let directory = TempDir::new().unwrap();
    write(
        directory.path(),
        "restored-ui-settings.json",
        br#"{"version":2,"settings":{"i18nextLng":"en"}}"#,
    );

    assert_eq!(take_ui_settings(directory.path()).expect("version"), None);
    assert!(!directory.path().join("restored-ui-settings.json").exists());
}

#[test]
fn scoop_inventory_becomes_one_rebuild_action_with_commands() {
    let directory = TempDir::new().unwrap();
    let bytes = serde_json::to_vec(&inventory()).unwrap();

    let actions = restore_generated("dev.scoopInventory", &bytes, directory.path())
        .expect("restore generated");
    assert_eq!(actions.len(), 1);
    let action = &actions[0];
    assert_eq!(action.id, "dev.scoopInventory");
    assert_eq!(action.restore_action, RestoreAction::Rebuild);
    assert_eq!(action.status, "todo");
    assert!(action.note.contains("Scoop"));
    assert_eq!(
        action.commands,
        vec![
            "scoop bucket add main https://github.com/ScoopInstaller/Main".to_string(),
            "scoop install 7zip".to_string(),
            "scoop install -g git".to_string(),
            "scoop hold -g git".to_string(),
        ]
    );
}

#[test]
fn scoop_inventory_commands_quote_names_with_spaces() {
    let directory = TempDir::new().unwrap();
    let value = serde_json::json!({
        "scoopRoot": null,
        "scoopGlobalRoot": null,
        "buckets": [],
        "apps": [
            {
                "name": "my tool",
                "version": "1",
                "bucket": "main",
                "global": false,
                "hold": false,
                "plugin": false
            }
        ]
    });
    let bytes = serde_json::to_vec(&value).unwrap();

    let actions = restore_generated("dev.scoopInventory", &bytes, directory.path())
        .expect("restore generated");
    assert_eq!(actions[0].commands, vec!["scoop install \"my tool\""]);
}

#[test]
fn ui_settings_generated_item_needs_no_action() {
    let directory = TempDir::new().unwrap();
    let actions = restore_generated("core.uiSettings", br#"{"version":1}"#, directory.path())
        .expect("restore generated");
    assert!(actions.is_empty());
}

#[test]
fn another_generated_item_needs_no_action() {
    let directory = TempDir::new().unwrap();
    let actions =
        restore_generated("core.somethingElse", b"{}", directory.path()).expect("restore");
    assert!(actions.is_empty());
}

#[test]
fn a_broken_scoop_inventory_is_corrupt() {
    let directory = TempDir::new().unwrap();
    let error = restore_generated("dev.scoopInventory", b"{not json", directory.path())
        .expect_err("corrupt inventory");
    assert_eq!(error.code, BackupErrorCode::Corrupt);
}
