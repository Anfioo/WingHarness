use crate::error::{SystoolsError, SystoolsResult};
use crate::models::SystoolsPrefs;
use crate::paths;
use std::sync::Mutex;

// Invalidate in-flight scans even when recording is switched off and back on.
static GENERATION: Mutex<u64> = Mutex::new(0);

pub(crate) fn usage_generation() -> Option<u64> {
    let generation = GENERATION.lock().ok()?;
    get().ok()?.record_application_usage.then_some(*generation)
}

pub(crate) fn with_usage_consent(generation: u64, record: impl FnOnce()) {
    let Ok(current) = GENERATION.lock() else {
        return;
    };
    if consent_still_valid(generation, *current, get()) {
        record();
    }
}

fn consent_still_valid(start: u64, current: u64, prefs: SystoolsResult<SystoolsPrefs>) -> bool {
    start == current && prefs.is_ok_and(|prefs| prefs.record_application_usage)
}

/// Load the persisted preferences.
///
/// A missing file is not an error: it means the user has not customized
/// anything yet, so the defaults apply.
pub fn get() -> SystoolsResult<SystoolsPrefs> {
    let path = paths::prefs_path()?;
    if !path.exists() {
        return Ok(SystoolsPrefs::default());
    }
    let raw = std::fs::read_to_string(&path).map_err(|error| {
        log::warn!(
            "systools_prefs_read_failed path={} error={error}",
            path.display()
        );
        SystoolsError::persistence("prefs")
    })?;
    let prefs = serde_json::from_str(&raw).map_err(|error| {
        log::warn!(
            "systools_prefs_parse_failed path={} error={error}",
            path.display()
        );
        SystoolsError::persistence("prefs")
    })?;
    log::info!("systools_prefs_loaded path={}", path.display());
    Ok(prefs)
}

/// Persist preferences atomically.
///
/// The document is staged to a sibling `.tmp` file and renamed over the
/// destination, so an interrupted write never leaves a partially written
/// preferences file behind.
pub fn set(prefs: SystoolsPrefs) -> SystoolsResult<()> {
    let mut generation = GENERATION
        .lock()
        .map_err(|_| SystoolsError::persistence("prefs"))?;
    let path = paths::prefs_path()?;
    let directory = path
        .parent()
        .ok_or_else(|| SystoolsError::persistence("prefs"))?;
    std::fs::create_dir_all(directory).map_err(|error| {
        log::warn!(
            "systools_prefs_directory_create_failed path={} error={error}",
            directory.display()
        );
        SystoolsError::persistence("prefs")
    })?;

    let bytes = serde_json::to_vec_pretty(&prefs).map_err(|error| {
        log::warn!("systools_prefs_serialize_failed error={error}");
        SystoolsError::persistence("prefs")
    })?;
    let staging = path.with_extension("json.tmp");
    std::fs::write(&staging, &bytes).map_err(|error| {
        log::warn!(
            "systools_prefs_stage_failed path={} error={error}",
            staging.display()
        );
        SystoolsError::persistence("prefs")
    })?;
    if let Err(error) = std::fs::rename(&staging, &path) {
        let _ = std::fs::remove_file(&staging);
        log::warn!(
            "systools_prefs_commit_failed path={} error={error}",
            path.display()
        );
        return Err(SystoolsError::persistence("prefs"));
    }
    *generation = generation.wrapping_add(1);
    log::info!("systools_prefs_saved path={}", path.display());
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn in_flight_scans_require_uninterrupted_consent() {
        let enabled = SystoolsPrefs {
            record_application_usage: true,
            ..Default::default()
        };
        assert!(consent_still_valid(1, 1, Ok(enabled.clone())));
        assert!(!consent_still_valid(1, 1, Ok(SystoolsPrefs::default())));
        assert!(!consent_still_valid(1, 3, Ok(enabled)));
        assert!(!consent_still_valid(
            1,
            1,
            Err(SystoolsError::persistence("prefs"))
        ));
    }

    #[test]
    fn legacy_preferences_require_explicit_usage_consent() {
        let mut prefs: SystoolsPrefs =
            serde_json::from_str(r#"{"excludedPaths":["example"]}"#).unwrap();
        assert!(!prefs.record_application_usage);
        prefs.record_application_usage = true;
        let json = serde_json::to_value(&prefs).unwrap();
        assert_eq!(json["recordApplicationUsage"], true);
        assert_eq!(
            serde_json::from_value::<SystoolsPrefs>(json).unwrap(),
            prefs
        );
    }
}
