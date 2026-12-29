//! Persistence for `<data dir>/archive/settings.json`.
//!
//! Every write stages the document as `settings.json.tmp`, flushes it, and then
//! renames it over the target, so a crash cannot leave a half-written settings
//! file behind. A file that cannot be read or parsed is moved aside as
//! `settings.json.bak-<unix seconds>` and the caller gets the defaults, so the
//! page starts clean instead of overwriting whatever the user had.

use std::io::Write as _;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};

use crate::error::{ArchiveError, ArchiveErrorCode, ArchiveResult};
use crate::models::ArchiveSettings;
use crate::paths;

const SETTINGS_FILE: &str = "settings.json";
const SETTINGS_VERSION: u32 = 1;

/// Serialises the staged write, so two saves cannot interleave in the same
/// `settings.json.tmp`.
static WRITE_LOCK: Mutex<()> = Mutex::new(());

/// The settings a fresh install starts with.
pub fn defaults() -> ArchiveSettings {
    ArchiveSettings::default()
}

/// Read the settings, falling back to the defaults when the file is missing or
/// unusable. A missing file is never written back.
pub fn load() -> ArchiveResult<ArchiveSettings> {
    load_at(paths::dir()?)
}

/// Validate and persist the whole settings document, returning the normalized
/// copy that was written.
pub fn save(settings: ArchiveSettings) -> ArchiveResult<ArchiveSettings> {
    let directory = paths::ensure_dir()?;
    save_at(&directory, settings)
}

/// Clamp the ranges and clear paths that are only whitespace. A settings file
/// written by a hand edit still loads; the values are normalized on read.
pub fn normalize(mut settings: ArchiveSettings) -> ArchiveSettings {
    settings.version = SETTINGS_VERSION;
    settings.concurrency = settings.concurrency.clamp(1, 4);
    settings.compression_level = settings.compression_level.clamp(1, 9);
    if settings.threads == Some(0) {
        settings.threads = None;
    }
    settings.tool_path = normalize_path(settings.tool_path);
    settings.extract_to_directory = normalize_path(settings.extract_to_directory);
    settings
}

fn normalize_path(path: Option<String>) -> Option<String> {
    path.map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty())
}

fn settings_file(directory: &Path) -> PathBuf {
    directory.join(SETTINGS_FILE)
}

fn temp_file(directory: &Path) -> PathBuf {
    directory.join(format!("{SETTINGS_FILE}.tmp"))
}

fn load_at(directory: &Path) -> ArchiveResult<ArchiveSettings> {
    let path = settings_file(directory);
    let bytes = match std::fs::read(&path) {
        Ok(bytes) => bytes,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(defaults()),
        Err(error) => {
            log::warn!(
                "archive_store_read_failed path={} error={error}",
                path.display()
            );
            backup(&path);
            return Ok(defaults());
        }
    };

    match serde_json::from_slice::<ArchiveSettings>(&bytes) {
        Ok(settings) => Ok(normalize(settings)),
        Err(error) => {
            log::warn!(
                "archive_store_parse_failed path={} error={error}",
                path.display()
            );
            backup(&path);
            Ok(defaults())
        }
    }
}

fn save_at(directory: &Path, settings: ArchiveSettings) -> ArchiveResult<ArchiveSettings> {
    // A document from a newer build is read-only: leave it untouched rather
    // than silently downgrading fields this build does not know about.
    if let Some(version) = existing_version(directory) {
        if version > SETTINGS_VERSION {
            log::warn!("archive_store_newer_version version={version}");
            return Err(ArchiveError::new(
                ArchiveErrorCode::InvalidInput,
                format!(
                    "The archive settings were written by a newer version ({version}); they are read-only."
                ),
            ));
        }
    }

    let normalized = normalize(settings);
    let bytes = serde_json::to_vec_pretty(&normalized).map_err(|error| {
        log::warn!("archive_store_encode_failed error={error}");
        ArchiveError::internal("The archive settings could not be written.")
    })?;

    write_at(directory, &bytes)?;
    Ok(normalized)
}

fn existing_version(directory: &Path) -> Option<u32> {
    let bytes = std::fs::read(settings_file(directory)).ok()?;
    let value: serde_json::Value = serde_json::from_slice(&bytes).ok()?;
    value
        .get("version")
        .and_then(serde_json::Value::as_u64)
        .map(|version| version as u32)
}

fn write_at(directory: &Path, bytes: &[u8]) -> ArchiveResult<()> {
    if let Err(error) = std::fs::create_dir_all(directory) {
        log::warn!(
            "archive_store_dir_create_failed path={} error={error}",
            directory.display()
        );
        return Err(ArchiveError::io(
            "The archive data directory could not be created.",
        ));
    }

    let _guard = WRITE_LOCK
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());

    let temp = temp_file(directory);
    let written = (|| -> std::io::Result<()> {
        let mut handle = std::fs::File::create(&temp)?;
        handle.write_all(bytes)?;
        handle.sync_all()
    })();
    if let Err(error) = written {
        log::warn!(
            "archive_store_write_failed path={} error={error}",
            temp.display()
        );
        let _ = std::fs::remove_file(&temp);
        return Err(ArchiveError::io(
            "The archive settings could not be written.",
        ));
    }

    if let Err(error) = std::fs::rename(&temp, settings_file(directory)) {
        // Windows refuses the rename while the target is open; the staging copy
        // must not survive the failure.
        log::warn!("archive_store_rename_failed error={error}");
        let _ = std::fs::remove_file(&temp);
        return Err(ArchiveError::io(
            "The archive settings could not be written.",
        ));
    }

    Ok(())
}

/// Move a file that cannot be used out of the way, keeping its bytes for
/// support instead of deleting the user's data.
fn backup(path: &Path) {
    let stamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|elapsed| elapsed.as_secs())
        .unwrap_or_default();
    let target = path.with_file_name(format!("{SETTINGS_FILE}.bak-{stamp}"));
    if let Err(error) = std::fs::rename(path, &target) {
        log::warn!(
            "archive_store_backup_failed from={} to={} error={error}",
            path.display(),
            target.display()
        );
    }
}
