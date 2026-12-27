//! Collection policy and view preferences persisted in `settings.json`.
//!
//! The file carries a schema version alongside the flattened [`StatsSettings`]
//! fields. A missing or unreadable file falls back to defaults so collection
//! stays off rather than blocking app startup.

use std::path::Path;

use serde::{Deserialize, Serialize};

use crate::error::KeyboardViewResult;
use crate::models::StatsSettings;

const SETTINGS_VERSION: u32 = 1;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
struct SettingsFile {
    version: u32,
    #[serde(flatten)]
    settings: StatsSettings,
}

impl Default for SettingsFile {
    fn default() -> Self {
        Self {
            version: SETTINGS_VERSION,
            settings: StatsSettings::default(),
        }
    }
}

/// Load the persisted settings, falling back to defaults on any read failure.
pub fn load() -> StatsSettings {
    match crate::paths::settings_path() {
        Ok(path) => load_from_path(&path),
        Err(error) => {
            log::warn!("keyboard_view_settings_path_failed error={error}");
            StatsSettings::default()
        }
    }
}

/// Persist `settings` and return the saved snapshot.
pub fn save(settings: &StatsSettings) -> KeyboardViewResult<StatsSettings> {
    let path = crate::paths::settings_path()?;
    save_to_path(&path, settings)
}

fn load_from_path(path: &Path) -> StatsSettings {
    match crate::store::read_json_or_backup::<SettingsFile>(path) {
        Ok(Some(file)) if file.version == SETTINGS_VERSION => file.settings,
        Ok(Some(_)) => {
            log::warn!(
                "keyboard_view_settings_unknown_version path={}",
                path.display()
            );
            StatsSettings::default()
        }
        Ok(None) => StatsSettings::default(),
        Err(error) => {
            log::warn!(
                "keyboard_view_settings_load_failed path={} error={error}",
                path.display()
            );
            StatsSettings::default()
        }
    }
}

fn save_to_path(path: &Path, settings: &StatsSettings) -> KeyboardViewResult<StatsSettings> {
    let file = SettingsFile {
        version: SETTINGS_VERSION,
        settings: settings.clone(),
    };
    crate::store::write_json_atomic(path, &file)?;
    Ok(settings.clone())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::error::KeyboardViewErrorCode;
    use crate::models::{HeatmapPalette, KeyboardLayout};
    use std::path::PathBuf;
    use std::sync::atomic::{AtomicU64, Ordering};
    use std::time::{SystemTime, UNIX_EPOCH};

    struct TempDir(PathBuf);

    impl TempDir {
        fn new(label: &str) -> Self {
            static SEQ: AtomicU64 = AtomicU64::new(0);
            let seq = SEQ.fetch_add(1, Ordering::Relaxed);
            let nanos = SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos();
            let dir = std::env::temp_dir().join(format!(
                "wh-keyboard-view-settings-{label}-{}-{seq}-{nanos}",
                std::process::id()
            ));
            std::fs::create_dir_all(&dir).expect("create temp dir");
            Self(dir)
        }

        fn path(&self, name: &str) -> PathBuf {
            self.0.join(name)
        }

        fn backups(&self, file_name: &str) -> Vec<String> {
            std::fs::read_dir(&self.0)
                .unwrap()
                .map(|entry| entry.unwrap().file_name().to_string_lossy().into_owned())
                .filter(|name| name.starts_with(&format!("{file_name}.bak-")))
                .collect()
        }
    }

    impl Drop for TempDir {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn default_settings_are_disabled_with_104_and_theme() {
        let settings = StatsSettings::default();
        assert!(!settings.enabled);
        assert!(!settings.count_key_repeat);
        assert_eq!(settings.keyboard_layout, KeyboardLayout::Full);
        assert_eq!(settings.heatmap_palette, HeatmapPalette::Theme);
    }

    #[test]
    fn save_and_load_round_trip_preserves_all_fields() {
        let dir = TempDir::new("round-trip");
        let path = dir.path("settings.json");
        let expected = StatsSettings {
            enabled: true,
            count_key_repeat: true,
            keyboard_layout: KeyboardLayout::Compact,
            heatmap_palette: HeatmapPalette::Nebula,
        };

        assert_eq!(save_to_path(&path, &expected).unwrap(), expected);
        assert_eq!(load_from_path(&path), expected);
        assert!(!dir.path("settings.json.tmp").exists());

        let raw: serde_json::Value =
            serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
        assert_eq!(raw["version"], 1);
        assert_eq!(raw["keyboardLayout"], "60");
        assert_eq!(raw["heatmapPalette"], "nebula");
    }

    #[test]
    fn missing_file_returns_defaults() {
        let dir = TempDir::new("missing");
        assert_eq!(
            load_from_path(&dir.path("settings.json")),
            StatsSettings::default()
        );
    }

    #[test]
    fn corrupt_json_is_backed_up_and_returns_defaults() {
        let dir = TempDir::new("corrupt");
        let path = dir.path("settings.json");
        std::fs::write(&path, b"{ not valid json").unwrap();

        assert_eq!(load_from_path(&path), StatsSettings::default());
        assert!(!path.exists());
        let backups = dir.backups("settings.json");
        assert_eq!(backups.len(), 1);
        assert_eq!(
            std::fs::read(dir.path(&backups[0])).unwrap(),
            b"{ not valid json"
        );
    }

    #[test]
    fn unknown_enum_value_is_backed_up_and_returns_defaults() {
        let dir = TempDir::new("unknown-enum");
        let path = dir.path("settings.json");
        let raw = br#"{"version":1,"enabled":true,"countKeyRepeat":true,"keyboardLayout":"999","heatmapPalette":"thermal"}"#;
        std::fs::write(&path, raw).unwrap();

        assert_eq!(load_from_path(&path), StatsSettings::default());
        assert!(!path.exists());
        let backups = dir.backups("settings.json");
        assert_eq!(backups.len(), 1);
        assert_eq!(std::fs::read(dir.path(&backups[0])).unwrap(), raw);
    }

    #[test]
    fn missing_fields_are_filled_from_defaults() {
        let dir = TempDir::new("partial");
        let path = dir.path("settings.json");
        std::fs::write(&path, br#"{"enabled":true}"#).unwrap();

        assert_eq!(
            load_from_path(&path),
            StatsSettings {
                enabled: true,
                ..StatsSettings::default()
            }
        );
        assert!(dir.backups("settings.json").is_empty());
    }

    #[test]
    fn io_error_falls_back_to_defaults() {
        let dir = TempDir::new("io-error");
        let path = dir.path("settings.json");
        std::fs::create_dir(&path).unwrap();

        assert_eq!(load_from_path(&path), StatsSettings::default());
        let error = save_to_path(&path, &StatsSettings::default()).unwrap_err();
        assert_eq!(error.code, KeyboardViewErrorCode::Io);
    }

    #[test]
    fn unknown_version_falls_back_to_defaults_without_backup() {
        let dir = TempDir::new("unknown-version");
        let path = dir.path("settings.json");
        let raw = br#"{"version":2,"enabled":true,"countKeyRepeat":true,"keyboardLayout":"87","heatmapPalette":"thermal"}"#;
        std::fs::write(&path, raw).unwrap();

        assert_eq!(load_from_path(&path), StatsSettings::default());
        assert!(path.exists());
        assert!(dir.backups("settings.json").is_empty());
    }
}
