use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};

/// The four periods the statistics page can display.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum StatsRange {
    #[serde(rename = "today")]
    Today,
    #[serde(rename = "7d")]
    SevenDays,
    #[serde(rename = "month")]
    Month,
    #[serde(rename = "year")]
    Year,
}

/// The physical keyboard layout used by the heatmap.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
pub enum KeyboardLayout {
    #[default]
    #[serde(rename = "104")]
    Full,
    #[serde(rename = "87")]
    Tkl,
    #[serde(rename = "60")]
    Compact,
}

/// The heatmap color scale.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
pub enum HeatmapPalette {
    #[default]
    #[serde(rename = "theme")]
    Theme,
    #[serde(rename = "nebula")]
    Nebula,
    #[serde(rename = "thermal")]
    Thermal,
}

/// One natural day's aggregated key and mouse counters.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct DailyStats {
    pub date: String,
    pub total_keys: u64,
    pub left_clicks: u64,
    pub right_clicks: u64,
    pub mouse_distance: f64,
    pub scrolls: u64,
    pub key_map: BTreeMap<u32, u64>,
}

/// The collection switches and view preferences persisted in `settings.json`.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct StatsSettings {
    pub enabled: bool,
    pub count_key_repeat: bool,
    pub keyboard_layout: KeyboardLayout,
    pub heatmap_palette: HeatmapPalette,
}

impl Default for StatsSettings {
    fn default() -> Self {
        Self {
            enabled: false,
            count_key_repeat: false,
            keyboard_layout: KeyboardLayout::Full,
            heatmap_palette: HeatmapPalette::Theme,
        }
    }
}

/// One point in the calendar-filled trend series.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct TrendPoint {
    pub key: String,
    pub keys: u64,
    pub clicks: u64,
}

/// Whether the global hook is installed and whether this platform supports it.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct CollectionStatus {
    pub hook_running: bool,
    pub platform_supported: bool,
}

/// The current state of the three keyboard lock indicators.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq, Default)]
#[serde(rename_all = "camelCase")]
pub struct KeyboardLockStates {
    pub caps_lock: bool,
    pub num_lock: bool,
    pub scroll_lock: bool,
}

/// The complete payload returned by `keyboard_view_snapshot`.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct StatsSnapshot {
    pub range: StatsRange,
    pub today: DailyStats,
    pub period: DailyStats,
    pub trend: Vec<TrendPoint>,
    pub total_keys: u64,
    pub settings: StatsSettings,
    pub collection: CollectionStatus,
    pub lock_states: KeyboardLockStates,
}

/// Pending deltas drained from the hook's lock-free atomics (not serialized).
#[derive(Debug, Clone, Default, PartialEq)]
pub struct RawDelta {
    pub total_keys: u64,
    pub left_clicks: u64,
    pub right_clicks: u64,
    pub scrolls: u64,
    pub mouse_distance: f64,
    pub key_counts: Vec<(u32, u64)>,
}

/// Result of one range query (backend-internal; commands.rs wraps it into StatsSnapshot).
#[derive(Debug, Clone, Default, PartialEq)]
pub struct StatsQuery {
    pub today: DailyStats,
    pub period: DailyStats,
    pub trend: Vec<TrendPoint>,
    pub total_keys: u64,
}
