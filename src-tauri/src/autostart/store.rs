//! Runtime state: the pending-registration flag and the last run's outcome.
//!
//! This is deliberately not part of `config.json`: it is what the app observed,
//! not what the user asked for. A corrupt file is moved aside rather than
//! deleted, so a failed write can be inspected.

use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};

use crate::autostart::models::AutostartRunRecord;

const VERSION: u32 = 1;
const DIR_NAME: &str = "autostart";
const FILE_NAME: &str = "state.json";

/// Serializes the read-modify-write pairs (`set_pending` / `set_last_run`) so
/// two background tasks cannot lose each other's change.
static SAVE_LOCK: Mutex<()> = Mutex::new(());

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(default, rename_all = "camelCase")]
pub struct AutostartState {
    /// Always 1 once written; 0 is how the default value reads back.
    pub version: u32,
    /// The saved intent still needs administrator rights to reach the system.
    pub registration_pending: bool,
    pub last_run: Option<AutostartRunRecord>,
}

fn path() -> PathBuf {
    state_path(&crate::config::dir())
}

/// `<root>/autostart/state.json`; split out so the tests can use a temp root.
fn state_path(root: &Path) -> PathBuf {
    root.join(DIR_NAME).join(FILE_NAME)
}

/// Reads the state, falling back to defaults for anything unreadable.
///
/// Never fails: a startup feature must not keep the app from starting.
pub fn load() -> AutostartState {
    load_at(&path())
}

fn load_at(target: &Path) -> AutostartState {
    let bytes = match fs::read(target) {
        Ok(bytes) => bytes,
        Err(_) => return default_state(),
    };

    match serde_json::from_slice::<AutostartState>(crate::config::strip_bom(&bytes)) {
        Ok(mut state) => {
            if state.version == 0 {
                state.version = VERSION;
            }
            state
        }
        Err(error) => {
            eprintln!("autostart_state_unreadable error={error}");
            backup_corrupt(target);
            default_state()
        }
    }
}

/// Persists the state atomically: `.tmp`, flush, then rename over the target.
pub fn save(state: &AutostartState) -> Result<(), String> {
    let _guard = SAVE_LOCK
        .lock()
        .map_err(|_| "Autostart state lock poisoned.".to_string())?;

    save_at(&path(), state)
}

fn save_at(target: &Path, state: &AutostartState) -> Result<(), String> {
    let mut normalized = state.clone();
    if normalized.version == 0 {
        normalized.version = VERSION;
    }

    if let Some(parent) = target.parent() {
        fs::create_dir_all(parent)
            .map_err(|error| format!("Failed to create {}: {error}", parent.display()))?;
    }

    let json = serde_json::to_vec_pretty(&normalized)
        .map_err(|error| format!("Failed to serialize autostart state: {error}"))?;
    let temp = target.with_extension("json.tmp");

    {
        let mut file = fs::File::create(&temp)
            .map_err(|error| format!("Failed to write {}: {error}", temp.display()))?;
        file.write_all(&json)
            .map_err(|error| format!("Failed to write {}: {error}", temp.display()))?;
        file.sync_all()
            .map_err(|error| format!("Failed to flush {}: {error}", temp.display()))?;
    }

    fs::rename(&temp, target)
        .map_err(|error| format!("Failed to replace {}: {error}", target.display()))
}

/// Records that a saved change is waiting for administrator rights.
pub fn set_pending(pending: bool) {
    update(|state| state.registration_pending = pending);
}

/// Keeps the outcome of the latest orchestrated run.
pub fn set_last_run(record: AutostartRunRecord) {
    update(|state| state.last_run = Some(record));
}

/// Reads, changes and writes the state under one lock, so a `set_pending` and a
/// `set_last_run` that land together cannot lose each other's change. The lock
/// covers the read as well as the write: two writers that both read the old
/// file before either writes would otherwise overwrite each other.
fn update(mutate: impl FnOnce(&mut AutostartState)) {
    let _guard = match SAVE_LOCK.lock() {
        Ok(guard) => guard,
        Err(poisoned) => poisoned.into_inner(),
    };

    let mut state = load();
    mutate(&mut state);
    if let Err(error) = save_at(&path(), &state) {
        eprintln!("autostart_state_write_failed error={error}");
    }
}

fn default_state() -> AutostartState {
    AutostartState {
        version: VERSION,
        ..AutostartState::default()
    }
}

/// Moves a file that no longer parses next to the original instead of dropping
/// it, so the reason it was rejected is still there to look at.
fn backup_corrupt(target: &Path) {
    let stamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|elapsed| elapsed.as_secs())
        .unwrap_or(0);
    let backup = target.with_file_name(format!("{FILE_NAME}.bak-{stamp}"));
    if let Err(error) = fs::rename(target, &backup) {
        eprintln!(
            "autostart_state_backup_failed path={} error={error}",
            target.display()
        );
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::autostart::models::AutostartEntry;

    fn temp_root(tag: &str) -> PathBuf {
        let root = std::env::temp_dir().join(format!(
            "wingharness-autostart-{tag}-{}",
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(&root).expect("the temp root is creatable");
        root
    }

    fn sample_record() -> AutostartRunRecord {
        AutostartRunRecord {
            started_at: "2026-12-01T08:00:04Z".to_string(),
            finished_at: "2026-12-01T08:00:19Z".to_string(),
            trigger: "startup".to_string(),
            entries: vec![
                AutostartEntry {
                    module: "clash".to_string(),
                    status: "started".to_string(),
                    detail: None,
                },
                AutostartEntry {
                    module: "codeg".to_string(),
                    status: "failed".to_string(),
                    detail: Some("The server did not start.".to_string()),
                },
            ],
        }
    }

    #[test]
    fn a_missing_file_reads_the_first_launch_defaults() {
        let root = temp_root("missing");
        let state = load_at(&state_path(&root));

        assert_eq!(state.version, VERSION);
        assert!(!state.registration_pending);
        assert!(state.last_run.is_none());

        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn a_saved_state_round_trips_and_leaves_no_temp_file() {
        let root = temp_root("round-trip");
        let target = state_path(&root);
        let state = AutostartState {
            version: VERSION,
            registration_pending: true,
            last_run: Some(sample_record()),
        };

        save_at(&target, &state).expect("the state saves");
        let back = load_at(&target);

        assert_eq!(back.version, VERSION);
        assert!(back.registration_pending);
        let record = back.last_run.expect("the last run survives");
        assert_eq!(record.trigger, "startup");
        assert_eq!(record.entries.len(), 2);
        assert_eq!(record.entries[1].status, "failed");
        assert!(!target.with_extension("json.tmp").exists());

        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn saving_normalizes_a_zero_version() {
        let root = temp_root("zero-version");
        let target = state_path(&root);

        save_at(&target, &AutostartState::default()).expect("the state saves");
        let raw: serde_json::Value =
            serde_json::from_slice(&fs::read(&target).expect("the state is readable"))
                .expect("the state is JSON");

        assert_eq!(raw["version"], VERSION);
        assert_eq!(load_at(&target).version, VERSION);

        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn an_unreadable_file_is_moved_aside_and_defaults_are_used() {
        let root = temp_root("corrupt");
        let target = state_path(&root);
        fs::create_dir_all(target.parent().expect("the state has a directory")).expect("creatable");
        fs::write(&target, b"{not json").expect("the corrupt state is written");

        let state = load_at(&target);

        assert_eq!(state.version, VERSION);
        assert!(state.last_run.is_none());
        assert!(!target.exists(), "the corrupt file is moved, not deleted");

        let backups: Vec<PathBuf> =
            fs::read_dir(target.parent().expect("the state has a directory"))
                .expect("the directory is readable")
                .filter_map(|entry| entry.ok())
                .map(|entry| entry.path())
                .filter(|path| {
                    path.file_name()
                        .and_then(|name| name.to_str())
                        .is_some_and(|name| name.starts_with("state.json.bak-"))
                })
                .collect();
        assert_eq!(backups.len(), 1, "exactly one backup is kept");
        assert_eq!(
            fs::read(&backups[0]).expect("the backup is readable"),
            b"{not json"
        );

        let _ = fs::remove_dir_all(root);
    }
}
