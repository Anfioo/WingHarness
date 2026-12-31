//! Bounded scan-time process evidence for installed applications.
//!
//! Only an application identifier, an executable or package path, and a
//! timestamp are stored. Loading is tolerant: an unreadable or unknown-schema
//! document is preserved rather than overwritten.

use std::collections::HashMap;
use std::fs;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};

use super::catalog::Catalog;
use crate::paths;
use crate::platform::contracts::{ApplicationDate, ApplicationDateSource};

const SCHEMA_VERSION: u32 = 1;
const MAX_ENTRIES: usize = 1024;
const MAX_BYTES: u64 = 1024 * 1024;
const RETENTION_MS: u64 = 365 * 24 * 60 * 60 * 1000;
const FILE_NAME: &str = "application-usage.json";

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Observation {
    identifier: String,
    path: PathBuf,
    timestamp_ms: u64,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct UsageDocument {
    schema_version: u32,
    observations: Vec<Observation>,
}

#[derive(Default)]
struct UsageState {
    observations: HashMap<(String, PathBuf), Observation>,
}

fn load(path: &Path, now: u64) -> Result<UsageState, String> {
    let mut state = UsageState::default();
    if !matches!(fs::symlink_metadata(path), Err(error) if error.kind() == std::io::ErrorKind::NotFound)
    {
        for item in read_document(path, now)? {
            insert(&mut state, item);
        }
    }
    Ok(state)
}

// Continue displaying prior observations after opt-out without updating them.
pub(crate) fn dates() -> HashMap<(String, PathBuf), u64> {
    path()
        .and_then(|path| load(&path, now_millis()).ok())
        .unwrap_or_default()
        .observations
        .into_iter()
        .map(|(key, item)| (key, item.timestamp_ms))
        .collect()
}

// Only explicit application scans reach here, never uninstall preflight or refreshes.
pub(crate) fn record_scan(catalog: &mut Catalog) {
    let Some(path) = path() else { return };
    let now = catalog.scan.scanned_at_ms;
    let running = catalog
        .scan
        .candidates
        .iter()
        .filter_map(|candidate| {
            let application = catalog.application(&candidate.application_id)?;
            observation(
                &application.primary_identifier,
                application.bundle_path.as_deref(),
                &application.executable_paths,
                &candidate.running_processes,
                now,
            )
            .map(|item| (candidate.application_id.clone(), item))
        })
        .collect::<HashMap<_, _>>();
    if running.is_empty() {
        return;
    }
    if let Err(error) = persist(&path, running.values().cloned(), now) {
        log::warn!("application_usage_persistence_failed error={error}");
        return;
    }
    for candidate in &mut catalog.scan.candidates {
        if running.contains_key(&candidate.application_id) {
            candidate.dates.last_used =
                ApplicationDate::new(now, ApplicationDateSource::PlatformReported, now);
        }
    }
}

fn observation(
    identifier: &str,
    bundle: Option<&Path>,
    executables: &[PathBuf],
    running: &[String],
    now: u64,
) -> Option<Observation> {
    if running.is_empty() {
        return None;
    }
    let path = bundle
        .filter(|path| path.is_absolute())
        .or_else(|| executables.first().map(PathBuf::as_path))?;
    valid(identifier, path, now, now).then(|| Observation {
        identifier: identifier.to_owned(),
        path: path.to_owned(),
        timestamp_ms: now,
    })
}

fn persist(path: &Path, items: impl Iterator<Item = Observation>, now: u64) -> Result<(), String> {
    let mut state = load(path, now)?;
    let mut changed = false;
    for item in items {
        changed |= insert(&mut state, item);
    }
    if changed {
        prune(&mut state, now);
        write_document(path, state.observations.into_values().collect())?;
    }
    Ok(())
}

fn now_millis() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|value| u64::try_from(value.as_millis()).unwrap_or(u64::MAX))
        .unwrap_or_default()
}

fn path() -> Option<PathBuf> {
    paths::dir().ok().map(|directory| directory.join(FILE_NAME))
}

fn valid(identifier: &str, path: &Path, timestamp: u64, now: u64) -> bool {
    !identifier.is_empty()
        && identifier.len() <= 255
        && !identifier.chars().any(char::is_control)
        && path.is_absolute()
        && timestamp > 0
        && timestamp <= now
        && timestamp >= now.saturating_sub(RETENTION_MS)
}

fn insert(state: &mut UsageState, observation: Observation) -> bool {
    let key = (observation.identifier.clone(), observation.path.clone());
    if state
        .observations
        .get(&key)
        .is_some_and(|existing| existing.timestamp_ms >= observation.timestamp_ms)
    {
        return false;
    }
    state.observations.insert(key, observation);
    true
}

fn prune(state: &mut UsageState, now: u64) {
    state
        .observations
        .retain(|_, value| valid(&value.identifier, &value.path, value.timestamp_ms, now));
    while state.observations.len() > MAX_ENTRIES {
        let Some(key) = state
            .observations
            .iter()
            .min_by_key(|(_, value)| value.timestamp_ms)
            .map(|(key, _)| key.clone())
        else {
            break;
        };
        state.observations.remove(&key);
    }
}

fn read_document(path: &Path, now: u64) -> Result<Vec<Observation>, String> {
    let metadata = fs::symlink_metadata(path).map_err(|error| error.to_string())?;
    if !metadata.is_file() || metadata.file_type().is_symlink() || metadata.len() > MAX_BYTES {
        return Err("unsupported file type or size".into());
    }
    let mut bytes = Vec::new();
    fs::File::open(path)
        .and_then(|file| file.take(MAX_BYTES + 1).read_to_end(&mut bytes))
        .map_err(|error| error.to_string())?;
    if bytes.len() as u64 > MAX_BYTES {
        return Err("document exceeds read limit".into());
    }
    let document: UsageDocument =
        serde_json::from_slice(&bytes).map_err(|error| error.to_string())?;
    if document.schema_version != SCHEMA_VERSION || document.observations.len() > MAX_ENTRIES {
        return Err("unsupported application usage schema or entry count".into());
    }
    Ok(document
        .observations
        .into_iter()
        .filter(|value| valid(&value.identifier, &value.path, value.timestamp_ms, now))
        .collect())
}

fn write_document(path: &Path, observations: Vec<Observation>) -> Result<(), String> {
    let parent = path.parent().ok_or("missing parent")?;
    fs::create_dir_all(parent).map_err(|error| error.to_string())?;
    let bytes = serde_json::to_vec(&UsageDocument {
        schema_version: SCHEMA_VERSION,
        observations,
    })
    .map_err(|error| error.to_string())?;
    if bytes.len() as u64 > MAX_BYTES {
        return Err("application usage document exceeds write limit".into());
    }
    let temporary = parent.join(format!(
        ".{FILE_NAME}.{}-{}.tmp",
        std::process::id(),
        now_millis()
    ));
    let written = fs::File::create(&temporary)
        .and_then(|mut file| {
            file.write_all(&bytes)?;
            file.sync_all()
        })
        .and_then(|_| fs::rename(&temporary, path));
    if let Err(error) = written {
        let _ = fs::remove_file(&temporary);
        return Err(error.to_string());
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_root(name: &str) -> PathBuf {
        let root = std::env::temp_dir().join(format!(
            "systools-usage-{name}-{}-{}",
            std::process::id(),
            now_millis()
        ));
        fs::create_dir_all(&root).expect("the usage fixture should be created");
        root
    }

    #[test]
    fn newer_observations_replace_older_ones_and_paths_stay_separate() {
        let root = temp_root("insert");
        let mut state = UsageState::default();
        let mut item = Observation {
            identifier: "Example.Application".into(),
            path: root.join("first/example.exe"),
            timestamp_ms: 20,
        };
        assert!(insert(&mut state, item.clone()));
        item.timestamp_ms = 10;
        assert!(!insert(&mut state, item.clone()));
        item.path = root.join("second/example.exe");
        assert!(insert(&mut state, item));
        assert_eq!(state.observations.len(), 2);
        fs::remove_dir_all(root).expect("the usage fixture should be removed");
    }

    #[test]
    fn usage_documents_round_trip_and_unknown_schemas_are_rejected() {
        let root = temp_root("document");
        let path = root.join(FILE_NAME);
        let now = now_millis();
        write_document(
            &path,
            vec![Observation {
                identifier: "Example.Application".into(),
                path: root.join(r"Example\example.exe"),
                timestamp_ms: now,
            }],
        )
        .expect("the usage document should be written");
        assert_eq!(
            read_document(&path, now)
                .expect("the document should load")
                .len(),
            1
        );
        let bytes = br#"{"schemaVersion":99,"observations":[]}"#;
        fs::write(&path, bytes).expect("the fixture should be written");
        assert!(read_document(&path, now).is_err());
        assert_eq!(
            fs::read(&path).expect("the fixture should be readable"),
            bytes
        );
        fs::remove_dir_all(root).expect("the usage fixture should be removed");
    }

    #[test]
    fn only_running_apps_update_and_unknown_files_survive() {
        let root = temp_root("scan");
        let file = root.join(FILE_NAME);
        let now = now_millis();
        let executables = [root.join("example.exe")];
        let running = ["example.exe".to_owned()];
        let idle = observation("Idle", None, &executables, &[], now);
        persist(&file, idle.into_iter(), now).unwrap();
        assert!(!file.exists());
        let item = observation("Example", None, &executables, &running, now).unwrap();
        persist(&file, std::iter::once(item.clone()), now).unwrap();
        persist(&file, std::iter::empty(), now + 1).unwrap();
        let saved = read_document(&file, now + 1).unwrap();
        assert_eq!(saved.len(), 1);
        assert_eq!(saved[0].timestamp_ms, now);
        assert_eq!(saved[0].path, executables[0]);
        fs::write(&file, b"unknown").unwrap();
        assert!(persist(&file, std::iter::once(item), now).is_err());
        assert_eq!(fs::read(&file).unwrap(), b"unknown");
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn observations_require_absolute_paths_and_bounded_timestamps() {
        let root = temp_root("validation");
        let now = now_millis();
        assert!(valid("Example", &root.join("example.exe"), now, now));
        assert!(!valid("", &root.join("example.exe"), now, now));
        assert!(!valid("Example", Path::new("example.exe"), now, now));
        assert!(!valid("Example", &root.join("example.exe"), 0, now));
        assert!(!valid(
            "Example",
            &root.join("example.exe"),
            now.saturating_add(1),
            now
        ));
        fs::remove_dir_all(root).expect("the usage fixture should be removed");
    }
}
