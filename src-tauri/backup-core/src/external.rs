//! Restored UI settings and the generated external inventory.
//!
//! A restore writes the whitelisted WebView2 preferences to
//! `restored-ui-settings.json`; the frontend takes them once and deletes the
//! file. The Scoop inventory becomes a checklist of commands instead of a
//! copied install tree.

use std::collections::BTreeMap;
use std::path::Path;

use serde::Deserialize;

use crate::error::{BackupError, BackupErrorCode, BackupResult};
use crate::models::{ExternalAction, RestoreAction, ScoopInventory};
use crate::paths::RESTORED_UI_SETTINGS_FILE;

const UI_SETTINGS_VERSION: u32 = 1;

#[derive(Debug, Deserialize)]
struct UiSettingsFile {
    version: u32,
    #[serde(default)]
    settings: BTreeMap<String, serde_json::Value>,
}

/// Take the restored UI settings, deleting the file. `None` when nothing was
/// restored.
///
/// The file is removed on every path, including a read or parse failure: it is
/// one-shot output, and a corrupt copy must not block the next restore. The
/// caller holds the settings lock.
pub fn take_ui_settings(dir: &Path) -> BackupResult<Option<BTreeMap<String, String>>> {
    let path = dir.join(RESTORED_UI_SETTINGS_FILE);
    if !path.is_file() {
        return Ok(None);
    }

    let settings = match std::fs::read(&path) {
        Ok(bytes) => parse_ui_settings(&bytes),
        Err(error) => {
            log::warn!(
                "Failed to read restored UI settings at {}: {error}",
                path.display()
            );
            None
        }
    };

    if let Err(error) = std::fs::remove_file(&path) {
        // The data is still usable; a later restore overwrites the file.
        log::warn!(
            "Failed to delete restored UI settings at {}: {error}",
            path.display()
        );
    }

    Ok(settings)
}

fn parse_ui_settings(bytes: &[u8]) -> Option<BTreeMap<String, String>> {
    let document: UiSettingsFile = match serde_json::from_slice(bytes) {
        Ok(document) => document,
        Err(error) => {
            log::warn!("Ignoring an unreadable restored UI settings file: {error}");
            return None;
        }
    };
    if document.version != UI_SETTINGS_VERSION {
        log::warn!(
            "Ignoring restored UI settings with version {}.",
            document.version
        );
        return None;
    }
    Some(
        document
            .settings
            .into_iter()
            .filter_map(|(key, value)| value.as_str().map(|value| (key, value.to_string())))
            .collect(),
    )
}

/// Turn a generated item (UI settings, Scoop inventory) into external actions
/// for the restore report.
///
/// `core.uiSettings` needs no action: the restore already wrote the file the
/// frontend takes at the next start. `dev.scoopInventory` becomes one rebuild
/// entry whose commands the user runs themselves; nothing here executes Scoop.
pub fn restore_generated(
    item_id: &str,
    bytes: &[u8],
    _dir: &Path,
) -> BackupResult<Vec<ExternalAction>> {
    match item_id {
        "dev.scoopInventory" => {
            let inventory: ScoopInventory = serde_json::from_slice(bytes).map_err(|error| {
                BackupError::new(
                    BackupErrorCode::Corrupt,
                    "The Scoop inventory in the backup is invalid.",
                )
                .with_detail(error.to_string())
            })?;
            Ok(vec![ExternalAction {
                id: item_id.to_string(),
                restore_action: RestoreAction::Rebuild,
                note: "Reinstall Scoop buckets and apps from the restored list.".to_string(),
                status: "todo".to_string(),
                commands: scoop_commands(&inventory),
            }])
        }
        _ => Ok(Vec::new()),
    }
}

/// The commands that rebuild the recorded set: add the buckets that have a
/// remote, install every app, then hold the pinned ones.
fn scoop_commands(inventory: &ScoopInventory) -> Vec<String> {
    let mut commands = Vec::new();
    for bucket in &inventory.buckets {
        if let Some(remote) = bucket.remote.as_deref().filter(|remote| !remote.is_empty()) {
            commands.push(format!(
                "scoop bucket add {} {}",
                quote_argument(&bucket.name),
                quote_argument(remote)
            ));
        }
    }
    for app in &inventory.apps {
        let scope = if app.global { " -g" } else { "" };
        commands.push(format!(
            "scoop install{scope} {}",
            quote_argument(&app.name)
        ));
    }
    for app in inventory.apps.iter().filter(|app| app.hold) {
        let scope = if app.global { " -g" } else { "" };
        commands.push(format!("scoop hold{scope} {}", quote_argument(&app.name)));
    }
    commands
}

/// Keep a name with whitespace a single argument. Quotes and other shell
/// metacharacters are left alone: the command is a suggestion the user reviews,
/// not something the app runs.
fn quote_argument(value: &str) -> String {
    if value.chars().any(char::is_whitespace) {
        format!("\"{value}\"")
    } else {
        value.to_string()
    }
}
