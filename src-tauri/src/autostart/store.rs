//! Runtime state: the pending-registration flag and the last run's outcome.
//!
//! This is deliberately not part of `config.json`: it is what the app observed,
//! not what the user asked for. A corrupt file is moved aside rather than
//! deleted, so a failed write can be inspected.

use std::fs;
use std::io::Write;
use std::path::PathBuf;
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
    crate::config::dir().join(DIR_NAME).join(FILE_NAME)
}

/// Reads the state, falling back to defaults for anything unreadable.
///
/// Never fails: a startup feature must not keep the app from starting.
pub fn load() -> AutostartState {
    let bytes = match fs::read(path()) {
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
            backup_corrupt();
            default_state()
        }
    }
}

/// Persists the state atomically: `.tmp`, flush, then rename over the target.
pub fn save(state: &AutostartState) -> Result<(), String> {
    let _guard = SAVE_LOCK
        .lock()
        .map_err(|_| "Autostart state lock poisoned.".to_string())?;

    let mut normalized = state.clone();
    if normalized.version == 0 {
        normalized.version = VERSION;
    }

    let target = path();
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

    fs::rename(&temp, &target)
        .map_err(|error| format!("Failed to replace {}: {error}", target.display()))
}

/// Records that a saved change is waiting for administrator rights.
pub fn set_pending(pending: bool) {
    let mut state = load();
    state.registration_pending = pending;
    if let Err(error) = save(&state) {
        eprintln!("autostart_state_write_failed error={error}");
    }
}

/// Keeps the outcome of the latest orchestrated run.
pub fn set_last_run(record: AutostartRunRecord) {
    let mut state = load();
    state.last_run = Some(record);
    if let Err(error) = save(&state) {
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
fn backup_corrupt() {
    let target = path();
    let stamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|elapsed| elapsed.as_secs())
        .unwrap_or(0);
    let backup = target.with_file_name(format!("{FILE_NAME}.bak-{stamp}"));
    if let Err(error) = fs::rename(&target, &backup) {
        eprintln!(
            "autostart_state_backup_failed path={} error={error}",
            target.display()
        );
    }
}
