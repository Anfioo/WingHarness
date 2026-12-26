use crate::error::{KeyboardViewError, KeyboardViewResult};
use crate::models::StatsSettings;

/// A0 stub. B3 implements `settings.json` persistence and normalization.
pub fn load() -> StatsSettings {
    StatsSettings::default()
}

pub fn save(_settings: &StatsSettings) -> KeyboardViewResult<StatsSettings> {
    Err(KeyboardViewError::not_implemented())
}
