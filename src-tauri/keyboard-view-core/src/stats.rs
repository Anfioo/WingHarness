//! Daily statistics engine: persistence, cross-day rollover, background flush
//! and four-period aggregation.
//!
//! Lock discipline: the background hook never takes an engine lock. Flush and
//! clear operations always acquire `flush_lock` before `state` and never write
//! to disk while holding `state`.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Mutex, MutexGuard, OnceLock};
use std::time::Duration;

use chrono::{Datelike, Duration as ChronoDuration, Local, NaiveDate};
use serde::{Deserialize, Serialize};

use crate::error::KeyboardViewResult;
use crate::models::{DailyStats, RawDelta, StatsQuery, StatsRange, TrendPoint};
use crate::{paths, store};

const STATS_VERSION: u32 = 1;
const FLUSH_INTERVAL_SECS: u64 = 2;

/// The on-disk document: `{ version: 1, days: { "YYYY-MM-DD": DailyStats } }`.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
struct StatsFile {
    version: u32,
    days: BTreeMap<String, DailyStats>,
}

impl Default for StatsFile {
    fn default() -> Self {
        Self {
            version: STATS_VERSION,
            days: BTreeMap::new(),
        }
    }
}

#[derive(Debug)]
struct EngineState {
    days: BTreeMap<String, DailyStats>,
    current_date: String,
    dirty: bool,
}

impl EngineState {
    fn new(days: BTreeMap<String, DailyStats>, current_date: String) -> Self {
        Self {
            days,
            current_date,
            dirty: false,
        }
    }
}

/// Process-wide statistics engine backed by `stats.json`.
pub struct StatsEngine {
    state: Mutex<EngineState>,
    flush_lock: Mutex<()>,
    /// Explicit stats file for isolated engines; the singleton resolves
    /// `paths::stats_path()` on every persist instead.
    path_override: Option<PathBuf>,
}

static ENGINE: OnceLock<StatsEngine> = OnceLock::new();
static FLUSHER_STARTED: AtomicBool = AtomicBool::new(false);
/// While set, `stats.json` flushes are skipped so a backup can copy the file
/// without a concurrent write; pending hook counters stay in their atomics.
static FLUSH_PAUSED: AtomicBool = AtomicBool::new(false);

/// Pause or resume `stats.json` flushes for the backup create pipeline.
pub fn set_flush_paused(paused: bool) {
    FLUSH_PAUSED.store(paused, Ordering::SeqCst);
}

/// Whether flushes are currently paused.
pub fn flush_paused() -> bool {
    FLUSH_PAUSED.load(Ordering::SeqCst)
}

/// Lazily initializes the singleton from `<data dir>/keyboard-view/stats.json`.
pub fn engine() -> &'static StatsEngine {
    ENGINE.get_or_init(|| {
        let days = load_initial_days();
        StatsEngine::with_days(days, local_today(), None)
    })
}

fn load_initial_days() -> BTreeMap<String, DailyStats> {
    let path = match paths::stats_path() {
        Ok(path) => path,
        Err(error) => {
            log::warn!("keyboard_view_stats_path_unavailable error={error}");
            return BTreeMap::new();
        }
    };
    match read_days(&path) {
        Ok(days) => days,
        Err(error) => {
            log::warn!("keyboard_view_stats_load_failed error={error}");
            BTreeMap::new()
        }
    }
}

fn read_days(path: &Path) -> KeyboardViewResult<BTreeMap<String, DailyStats>> {
    let Some(file) = store::read_json_or_backup::<StatsFile>(path)? else {
        return Ok(BTreeMap::new());
    };
    let mut days = file.days;
    for (key, day) in &mut days {
        if day.date.is_empty() {
            day.date = key.clone();
        }
    }
    Ok(days)
}

impl StatsEngine {
    fn with_days(
        days: BTreeMap<String, DailyStats>,
        today: String,
        path_override: Option<PathBuf>,
    ) -> Self {
        Self {
            state: Mutex::new(EngineState::new(days, today)),
            flush_lock: Mutex::new(()),
            path_override,
        }
    }

    #[cfg(test)]
    fn from_dir(directory: &Path) -> KeyboardViewResult<Self> {
        let path = directory.join("stats.json");
        let days = read_days(&path)?;
        Ok(Self::with_days(days, local_today(), Some(path)))
    }

    fn lock_flush(&self) -> MutexGuard<'_, ()> {
        self.flush_lock
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    fn lock_state(&self) -> MutexGuard<'_, EngineState> {
        self.state
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    /// Drain pending hook counters, roll the date forward and persist if dirty.
    pub fn flush_now(&self) -> KeyboardViewResult<()> {
        if flush_paused() {
            return Ok(());
        }
        let _guard = self.lock_flush();
        if flush_paused() {
            return Ok(());
        }
        let delta = crate::hook::drain_pending();
        self.flush_locked_unchecked(&local_today(), &delta)
    }

    #[cfg(test)]
    fn flush_at(&self, today: &str, delta: &RawDelta) -> KeyboardViewResult<()> {
        let _guard = self.lock_flush();
        self.flush_locked(today, delta)
    }

    /// Merge `delta` into `today`'s record and write the file when needed.
    /// Skipped while flushes are paused. The caller must hold `flush_lock`.
    #[cfg(test)]
    fn flush_locked(&self, today: &str, delta: &RawDelta) -> KeyboardViewResult<()> {
        if flush_paused() {
            return Ok(());
        }
        self.flush_locked_unchecked(today, delta)
    }

    /// The unchecked flush body; the caller has already verified the pause
    /// switch and holds `flush_lock`.
    fn flush_locked_unchecked(&self, today: &str, delta: &RawDelta) -> KeyboardViewResult<()> {
        let has_delta = delta != &RawDelta::default();
        let snapshot = {
            let mut state = self.lock_state();
            if state.current_date != today {
                state.current_date = today.to_string();
                state.dirty = true;
            }
            if has_delta {
                let day = state.days.entry(today.to_string()).or_default();
                day.date = today.to_string();
                merge_delta(day, delta);
                state.dirty = true;
            }
            if state.dirty {
                state.dirty = false;
                Some(state.days.clone())
            } else {
                None
            }
        };
        if let Some(days) = snapshot {
            self.persist(days)?;
        }
        Ok(())
    }

    /// Flush pending counters, then aggregate the requested range.
    pub fn query(&self, range: StatsRange) -> KeyboardViewResult<StatsQuery> {
        let _guard = self.lock_flush();
        let today = local_today();
        if !flush_paused() {
            let delta = crate::hook::drain_pending();
            self.flush_locked_unchecked(&today, &delta)?;
        }
        self.aggregate_locked(&today, range)
    }

    fn aggregate_locked(&self, today: &str, range: StatsRange) -> KeyboardViewResult<StatsQuery> {
        let state = self.lock_state();
        let (period, trend, total_keys) = aggregate_range(&state.days, today, range);
        let mut today_stats = state
            .days
            .get(today)
            .cloned()
            .unwrap_or_else(|| zero_day(today));
        today_stats.date = today.to_string();
        Ok(StatsQuery {
            today: today_stats,
            period,
            trend,
            total_keys,
        })
    }

    #[cfg(test)]
    fn query_at(
        &self,
        today: &str,
        delta: &RawDelta,
        range: StatsRange,
    ) -> KeyboardViewResult<StatsQuery> {
        let _guard = self.lock_flush();
        self.flush_locked(today, delta)?;
        self.aggregate_locked(today, range)
    }

    /// Discard pending increments and clear today's record only.
    pub fn clear_today(&self) -> KeyboardViewResult<()> {
        let _guard = self.lock_flush();
        let _ = crate::hook::drain_pending();
        self.clear_today_locked(&local_today())
    }

    #[cfg(test)]
    fn clear_today_at(&self, today: &str) -> KeyboardViewResult<()> {
        let _guard = self.lock_flush();
        self.clear_today_locked(today)
    }

    fn clear_today_locked(&self, today: &str) -> KeyboardViewResult<()> {
        let snapshot = {
            let mut state = self.lock_state();
            state.current_date = today.to_string();
            state.days.remove(today);
            state.dirty = false;
            state.days.clone()
        };
        self.persist(snapshot)
    }

    /// Discard pending increments and clear the entire history.
    pub fn clear_all(&self) -> KeyboardViewResult<()> {
        let _guard = self.lock_flush();
        let _ = crate::hook::drain_pending();
        self.clear_all_locked()
    }

    #[cfg(test)]
    fn clear_all_for_test(&self) -> KeyboardViewResult<()> {
        let _guard = self.lock_flush();
        self.clear_all_locked()
    }

    fn clear_all_locked(&self) -> KeyboardViewResult<()> {
        let snapshot = {
            let mut state = self.lock_state();
            state.days.clear();
            state.current_date = local_today();
            state.dirty = false;
            state.days.clone()
        };
        self.persist(snapshot)
    }

    /// Start the once-only background thread that flushes every two seconds.
    pub fn spawn_flusher(&'static self) {
        if FLUSHER_STARTED.swap(true, Ordering::AcqRel) {
            return;
        }
        let started = std::thread::Builder::new()
            .name("keyboard-view-flush".to_string())
            .spawn(move || loop {
                std::thread::sleep(Duration::from_secs(FLUSH_INTERVAL_SECS));
                if let Err(error) = self.flush_now() {
                    log::warn!("keyboard_view_flusher_flush_failed error={error}");
                }
            });
        if let Err(error) = started {
            FLUSHER_STARTED.store(false, Ordering::Release);
            log::warn!("keyboard_view_flusher_spawn_failed error={error}");
        }
    }

    /// Write the full days map; on failure keep the state dirty for a retry.
    fn persist(&self, days: BTreeMap<String, DailyStats>) -> KeyboardViewResult<()> {
        let file = StatsFile {
            version: STATS_VERSION,
            days,
        };
        let result = match &self.path_override {
            Some(path) => store::write_json_atomic(path, &file),
            None => match resolve_stats_path() {
                Ok(path) => store::write_json_atomic(&path, &file),
                Err(error) => Err(error),
            },
        };
        if let Err(error) = result {
            self.lock_state().dirty = true;
            return Err(error);
        }
        Ok(())
    }
}

fn resolve_stats_path() -> KeyboardViewResult<PathBuf> {
    paths::ensure_dir()?;
    paths::stats_path()
}

/// Local calendar date in `YYYY-MM-DD` form.
pub(crate) fn local_today() -> String {
    Local::now().format("%Y-%m-%d").to_string()
}

fn zero_day(date: &str) -> DailyStats {
    DailyStats {
        date: date.to_string(),
        ..DailyStats::default()
    }
}

fn parse_date(key: &str) -> Option<NaiveDate> {
    NaiveDate::parse_from_str(key, "%Y-%m-%d").ok()
}

/// Merge one pending atomic delta into a day's totals.
pub(crate) fn merge_delta(day: &mut DailyStats, delta: &RawDelta) {
    day.total_keys = day.total_keys.saturating_add(delta.total_keys);
    day.left_clicks = day.left_clicks.saturating_add(delta.left_clicks);
    day.right_clicks = day.right_clicks.saturating_add(delta.right_clicks);
    day.scrolls = day.scrolls.saturating_add(delta.scrolls);
    if delta.mouse_distance.is_finite() && delta.mouse_distance > 0.0 {
        day.mouse_distance += delta.mouse_distance;
    }
    for &(vk, count) in &delta.key_counts {
        let slot = day.key_map.entry(vk).or_insert(0);
        *slot = slot.saturating_add(count);
    }
}

/// Add one day's counters into an aggregation target; the target's `date` is
/// owned by the caller.
pub(crate) fn add_day(target: &mut DailyStats, source: &DailyStats) {
    target.total_keys = target.total_keys.saturating_add(source.total_keys);
    target.left_clicks = target.left_clicks.saturating_add(source.left_clicks);
    target.right_clicks = target.right_clicks.saturating_add(source.right_clicks);
    target.scrolls = target.scrolls.saturating_add(source.scrolls);
    if source.mouse_distance.is_finite() && source.mouse_distance > 0.0 {
        target.mouse_distance += source.mouse_distance;
    }
    for (&vk, &count) in &source.key_map {
        let slot = target.key_map.entry(vk).or_insert(0);
        *slot = slot.saturating_add(count);
    }
}

fn day_lookup(days: &BTreeMap<String, DailyStats>, date: NaiveDate) -> Option<&DailyStats> {
    days.get(&date.format("%Y-%m-%d").to_string())
}

fn trend_from_days(
    series: &[NaiveDate],
    by_date: &BTreeMap<String, DailyStats>,
) -> Vec<TrendPoint> {
    series
        .iter()
        .map(|date| {
            let key = date.format("%Y-%m-%d").to_string();
            let day = by_date.get(&key);
            let keys = day.map(|day| day.total_keys).unwrap_or(0);
            let clicks = day
                .map(|day| day.left_clicks.saturating_add(day.right_clicks))
                .unwrap_or(0);
            TrendPoint { key, keys, clicks }
        })
        .collect()
}

/// Pure aggregation for the four periods.
///
/// Returns `(period, trend, total_keys)` where `total_keys` sums every valid
/// date entry, `period.date` is `today`, and `trend` is calendar-filled from
/// oldest to newest (12 `YYYY-MM` buckets for `Year`).
pub(crate) fn aggregate_range(
    days: &BTreeMap<String, DailyStats>,
    today: &str,
    range: StatsRange,
) -> (DailyStats, Vec<TrendPoint>, u64) {
    let valid_days: BTreeMap<String, DailyStats> = days
        .iter()
        .filter(|(key, _)| parse_date(key).is_some())
        .map(|(key, day)| (key.clone(), day.clone()))
        .collect();
    let total_keys = valid_days
        .values()
        .fold(0u64, |sum, day| sum.saturating_add(day.total_keys));
    let mut today_stats = valid_days
        .get(today)
        .cloned()
        .unwrap_or_else(|| zero_day(today));
    today_stats.date = today.to_string();

    let Some(anchor) = parse_date(today) else {
        return (
            zero_day(today),
            vec![TrendPoint {
                key: today.to_string(),
                keys: 0,
                clicks: 0,
            }],
            total_keys,
        );
    };

    match range {
        StatsRange::Today => {
            let series = seven_day_series(anchor);
            (
                today_stats,
                trend_from_days(&series, &valid_days),
                total_keys,
            )
        }
        StatsRange::SevenDays => {
            let series = seven_day_series(anchor);
            let mut period = zero_day(today);
            for date in &series {
                if let Some(day) = day_lookup(&valid_days, *date) {
                    add_day(&mut period, day);
                }
            }
            (period, trend_from_days(&series, &valid_days), total_keys)
        }
        StatsRange::Month => {
            let first = NaiveDate::from_ymd_opt(anchor.year(), anchor.month(), 1).unwrap_or(anchor);
            let mut period = zero_day(today);
            let mut series = Vec::new();
            let mut cursor = first;
            while cursor <= anchor {
                if let Some(day) = day_lookup(&valid_days, cursor) {
                    add_day(&mut period, day);
                }
                series.push(cursor);
                cursor += ChronoDuration::days(1);
            }
            (period, trend_from_days(&series, &valid_days), total_keys)
        }
        StatsRange::Year => {
            let first = NaiveDate::from_ymd_opt(anchor.year(), 1, 1).unwrap_or(anchor);
            let mut period = zero_day(today);
            let mut monthly_keys = [0u64; 12];
            let mut monthly_clicks = [0u64; 12];
            let mut cursor = first;
            while cursor <= anchor {
                if let Some(day) = day_lookup(&valid_days, cursor) {
                    add_day(&mut period, day);
                    let slot = (cursor.month0() as usize).min(11);
                    monthly_keys[slot] = monthly_keys[slot].saturating_add(day.total_keys);
                    monthly_clicks[slot] = monthly_clicks[slot]
                        .saturating_add(day.left_clicks.saturating_add(day.right_clicks));
                }
                cursor += ChronoDuration::days(1);
            }
            let trend = (1..=12u32)
                .map(|month| TrendPoint {
                    key: format!("{:04}-{:02}", anchor.year(), month),
                    keys: monthly_keys[(month - 1) as usize],
                    clicks: monthly_clicks[(month - 1) as usize],
                })
                .collect();
            (period, trend, total_keys)
        }
    }
}

fn seven_day_series(anchor: NaiveDate) -> Vec<NaiveDate> {
    let start = anchor
        .checked_sub_signed(ChronoDuration::days(6))
        .unwrap_or(anchor);
    (0..=6)
        .map(|offset| start + ChronoDuration::days(offset))
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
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
                "wh-keyboard-view-stats-{label}-{}-{seq}-{nanos}",
                std::process::id()
            ));
            std::fs::create_dir_all(&dir).expect("create temp dir");
            Self(dir)
        }

        fn file(&self) -> PathBuf {
            self.0.join("stats.json")
        }
    }

    impl Drop for TempDir {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    /// Serializes tests that call flush methods, because the pause switch is
    /// process-wide.
    fn flush_test_lock() -> std::sync::MutexGuard<'static, ()> {
        static LOCK: Mutex<()> = Mutex::new(());
        LOCK.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    fn day(date: &str, keys: u64, left: u64, right: u64) -> DailyStats {
        DailyStats {
            date: date.to_string(),
            total_keys: keys,
            left_clicks: left,
            right_clicks: right,
            mouse_distance: 100.0,
            scrolls: 2,
            key_map: BTreeMap::from([(65, keys / 2)]),
        }
    }

    fn sample_days() -> BTreeMap<String, DailyStats> {
        BTreeMap::from([
            ("2025-12-31".to_string(), day("2025-12-31", 10, 2, 1)),
            ("2026-01-01".to_string(), day("2026-01-01", 20, 3, 0)),
            ("2026-01-15".to_string(), day("2026-01-15", 30, 4, 2)),
            ("2026-12-26".to_string(), day("2026-12-26", 40, 1, 1)),
            ("2026-12-27".to_string(), day("2026-12-27", 50, 6, 4)),
            ("bad-key".to_string(), day("bad-key", 999, 0, 0)),
        ])
    }

    #[test]
    fn merge_delta_accumulates_every_field() {
        let mut stats = day("2026-12-27", 10, 1, 2);
        stats.scrolls = 3;
        stats.mouse_distance = 12.5;
        stats.key_map.insert(65, 5);
        let delta = RawDelta {
            total_keys: 7,
            left_clicks: 4,
            right_clicks: 1,
            scrolls: 2,
            mouse_distance: 3.25,
            key_counts: vec![(65, 4), (269, 2)],
        };
        merge_delta(&mut stats, &delta);
        assert_eq!(stats.total_keys, 17);
        assert_eq!(stats.left_clicks, 5);
        assert_eq!(stats.right_clicks, 3);
        assert_eq!(stats.scrolls, 5);
        assert!((stats.mouse_distance - 15.75).abs() < 1e-9);
        assert_eq!(stats.key_map.get(&65), Some(&9));
        assert_eq!(stats.key_map.get(&269), Some(&2));
    }

    #[test]
    fn add_day_merges_key_map_and_counters() {
        let mut target = zero_day("2026-12-27");
        let source = day("2026-12-26", 21, 3, 2);
        add_day(&mut target, &source);
        assert_eq!(target.date, "2026-12-27");
        assert_eq!(target.total_keys, 21);
        assert_eq!(target.left_clicks, 3);
        assert_eq!(target.right_clicks, 2);
        assert_eq!(target.scrolls, 2);
        assert_eq!(target.key_map.get(&65), Some(&10));
    }

    #[test]
    fn aggregate_today_uses_today_period_and_seven_day_trend() {
        let days = sample_days();
        let (period, trend, total) = aggregate_range(&days, "2026-12-27", StatsRange::Today);
        assert_eq!(period.date, "2026-12-27");
        assert_eq!(period.total_keys, 50);
        assert_eq!(period.left_clicks, 6);
        assert_eq!(period.key_map.get(&65), Some(&25));
        assert_eq!(total, 150);
        assert_eq!(trend.len(), 7);
        assert_eq!(trend.first().unwrap().key, "2026-12-21");
        assert_eq!(trend.last().unwrap().key, "2026-12-27");
        assert_eq!(trend.last().unwrap().keys, 50);
        assert_eq!(trend.last().unwrap().clicks, 10);
        assert_eq!(trend[0].keys, 0);
        assert_eq!(trend[5].keys, 40);
        assert_eq!(trend[5].clicks, 2);
    }

    #[test]
    fn aggregate_seven_days_sums_calendar_window() {
        let days = sample_days();
        let (period, trend, total) = aggregate_range(&days, "2026-12-27", StatsRange::SevenDays);
        assert_eq!(period.date, "2026-12-27");
        assert_eq!(period.total_keys, 90);
        assert_eq!(period.left_clicks, 7);
        assert_eq!(period.right_clicks, 5);
        assert_eq!(trend.len(), 7);
        assert_eq!(trend[5].keys, 40);
        assert_eq!(trend[6].clicks, 10);
        assert_eq!(total, 150);
    }

    #[test]
    fn aggregate_month_fills_every_day_of_the_month() {
        let days = sample_days();
        let (period, trend, _) = aggregate_range(&days, "2026-12-27", StatsRange::Month);
        assert_eq!(period.date, "2026-12-27");
        assert_eq!(period.total_keys, 90);
        assert_eq!(trend.len(), 27);
        assert_eq!(trend.first().unwrap().key, "2026-12-01");
        assert_eq!(trend.last().unwrap().key, "2026-12-27");
        assert_eq!(trend[25].keys, 40);
        assert_eq!(trend[26].keys, 50);
        assert_eq!(trend[26].clicks, 10);
        assert_eq!(trend[0].keys, 0);
    }

    #[test]
    fn aggregate_year_emits_twelve_monthly_buckets() {
        let days = sample_days();
        let (period, trend, _) = aggregate_range(&days, "2026-12-27", StatsRange::Year);
        assert_eq!(period.date, "2026-12-27");
        assert_eq!(period.total_keys, 140);
        assert_eq!(period.left_clicks, 14);
        assert_eq!(period.right_clicks, 7);
        assert_eq!(trend.len(), 12);
        assert_eq!(trend.first().unwrap().key, "2026-01");
        assert_eq!(trend.last().unwrap().key, "2026-12");
        assert_eq!(trend[0].keys, 50);
        assert_eq!(trend[0].clicks, 9);
        assert_eq!(trend[11].keys, 90);
        assert_eq!(trend[11].clicks, 12);
        for point in &trend[1..11] {
            assert_eq!(point.keys, 0);
            assert_eq!(point.clicks, 0);
        }
    }

    #[test]
    fn aggregate_empty_history_returns_zeroed_shape() {
        let days = BTreeMap::new();
        for range in [
            StatsRange::Today,
            StatsRange::SevenDays,
            StatsRange::Month,
            StatsRange::Year,
        ] {
            let (period, trend, total) = aggregate_range(&days, "2026-12-27", range);
            assert_eq!(period.date, "2026-12-27");
            assert_eq!(period.total_keys, 0);
            assert_eq!(total, 0);
            assert!(trend
                .iter()
                .all(|point| point.keys == 0 && point.clicks == 0));
            let expected_len = match range {
                StatsRange::Year => 12,
                StatsRange::Month => 27,
                _ => 7,
            };
            assert_eq!(trend.len(), expected_len);
        }
    }

    #[test]
    fn stats_file_json_round_trips_integer_key_map() {
        let dir = TempDir::new("json-round-trip");
        let path = dir.file();
        let file = StatsFile {
            version: STATS_VERSION,
            days: BTreeMap::from([("2026-12-27".to_string(), day("2026-12-27", 50, 6, 4))]),
        };
        store::write_json_atomic(&path, &file).unwrap();
        let loaded = store::read_json_or_backup::<StatsFile>(&path)
            .unwrap()
            .unwrap();
        assert_eq!(loaded.version, STATS_VERSION);
        assert_eq!(loaded.days.get("2026-12-27"), file.days.get("2026-12-27"));
        assert_eq!(loaded.days["2026-12-27"].key_map.get(&65), Some(&25));
    }

    #[test]
    fn engine_flush_persist_reload_and_clear_round_trip() {
        let _guard = flush_test_lock();
        let dir = TempDir::new("engine");
        let engine = StatsEngine::from_dir(&dir.0).unwrap();

        // First launch: empty history aggregates to zeros.
        let q = engine
            .query_at("2026-12-27", &RawDelta::default(), StatsRange::Today)
            .unwrap();
        assert_eq!(q.today.date, "2026-12-27");
        assert_eq!(q.total_keys, 0);

        // First flush with a delta persists the day and leaves no temp file.
        let delta = RawDelta {
            total_keys: 12,
            left_clicks: 2,
            right_clicks: 1,
            scrolls: 3,
            mouse_distance: 25.5,
            key_counts: vec![(65, 7), (269, 5)],
        };
        engine.flush_at("2026-12-27", &delta).unwrap();
        assert!(dir.file().exists());
        assert!(!dir.0.join("stats.json.tmp").exists());

        // Reloading from disk yields identical data.
        let reloaded = StatsEngine::from_dir(&dir.0).unwrap();
        let q = reloaded
            .query_at("2026-12-27", &RawDelta::default(), StatsRange::Today)
            .unwrap();
        assert_eq!(q.today.total_keys, 12);
        assert_eq!(q.today.left_clicks, 2);
        assert_eq!(q.today.right_clicks, 1);
        assert_eq!(q.today.scrolls, 3);
        assert!((q.today.mouse_distance - 25.5).abs() < 1e-9);
        assert_eq!(q.today.key_map.get(&65), Some(&7));
        assert_eq!(q.period.total_keys, 12);
        assert_eq!(q.total_keys, 12);

        // Keep a previous day, then clear only today.
        let seeded = StatsFile {
            version: STATS_VERSION,
            days: BTreeMap::from([("2026-12-26".to_string(), day("2026-12-26", 40, 1, 1))]),
        };
        store::write_json_atomic(&dir.file(), &seeded).unwrap();
        let with_history = StatsEngine::from_dir(&dir.0).unwrap();
        let today_delta = RawDelta {
            total_keys: 5,
            ..RawDelta::default()
        };
        with_history.flush_at("2026-12-27", &today_delta).unwrap();
        let q = with_history
            .query_at("2026-12-27", &RawDelta::default(), StatsRange::SevenDays)
            .unwrap();
        assert_eq!(q.period.total_keys, 45);

        with_history.clear_today_at("2026-12-27").unwrap();
        let q = with_history
            .query_at("2026-12-27", &RawDelta::default(), StatsRange::SevenDays)
            .unwrap();
        assert_eq!(q.today.total_keys, 0);
        assert_eq!(q.period.total_keys, 40);
        assert_eq!(q.total_keys, 40);

        with_history.clear_all_for_test().unwrap();
        let reloaded = StatsEngine::from_dir(&dir.0).unwrap();
        let q = reloaded
            .query_at("2026-12-27", &RawDelta::default(), StatsRange::Year)
            .unwrap();
        assert_eq!(q.total_keys, 0);
        assert_eq!(q.trend.len(), 12);
    }

    #[test]
    fn engine_rolls_date_forward_and_keeps_previous_day() {
        let _guard = flush_test_lock();
        let dir = TempDir::new("rollover");
        let engine = StatsEngine::from_dir(&dir.0).unwrap();

        engine
            .flush_at(
                "2026-12-27",
                &RawDelta {
                    total_keys: 10,
                    left_clicks: 1,
                    ..RawDelta::default()
                },
            )
            .unwrap();
        engine
            .flush_at(
                "2026-12-28",
                &RawDelta {
                    total_keys: 4,
                    right_clicks: 2,
                    ..RawDelta::default()
                },
            )
            .unwrap();

        let saved = store::read_json_or_backup::<StatsFile>(&dir.file())
            .unwrap()
            .unwrap();
        assert_eq!(saved.days["2026-12-27"].date, "2026-12-27");
        assert_eq!(saved.days["2026-12-27"].total_keys, 10);
        assert_eq!(saved.days["2026-12-28"].date, "2026-12-28");
        assert_eq!(saved.days["2026-12-28"].total_keys, 4);
        assert_eq!(saved.days["2026-12-28"].right_clicks, 2);
        assert_eq!(engine.lock_state().current_date, "2026-12-28");

        // A fresh day with no delta still advances the date and persists.
        engine.flush_at("2026-12-29", &RawDelta::default()).unwrap();
        let state = engine.lock_state();
        assert_eq!(state.current_date, "2026-12-29");
        assert!(!state.dirty);
        assert_eq!(state.days["2026-12-27"].total_keys, 10);
    }

    #[test]
    fn query_at_rolls_today_entry_into_period_and_total() {
        let _guard = flush_test_lock();
        let dir = TempDir::new("query-today");
        let engine = StatsEngine::from_dir(&dir.0).unwrap();
        let delta = RawDelta {
            total_keys: 8,
            left_clicks: 1,
            right_clicks: 1,
            key_counts: vec![(65, 8)],
            ..RawDelta::default()
        };
        let q = engine
            .query_at("2026-12-27", &delta, StatsRange::Today)
            .unwrap();
        assert_eq!(q.today.total_keys, 8);
        assert_eq!(q.period.total_keys, 8);
        assert_eq!(q.total_keys, 8);
        assert_eq!(q.trend.last().unwrap().keys, 8);
        assert_eq!(q.trend.last().unwrap().clicks, 2);
        assert_eq!(q.period.key_map.get(&65), Some(&8));
    }

    #[test]
    fn seven_day_window_crosses_month_boundary() {
        let days = BTreeMap::from([
            ("2026-02-23".to_string(), day("2026-02-23", 99, 0, 0)),
            ("2026-02-24".to_string(), day("2026-02-24", 1, 1, 0)),
            ("2026-03-01".to_string(), day("2026-03-01", 2, 0, 1)),
            ("2026-03-02".to_string(), day("2026-03-02", 3, 1, 1)),
        ]);

        let (period, trend, total) = aggregate_range(&days, "2026-03-02", StatsRange::SevenDays);

        assert_eq!(trend.len(), 7);
        assert_eq!(trend.first().unwrap().key, "2026-02-24");
        assert_eq!(trend.last().unwrap().key, "2026-03-02");
        assert_eq!(trend[0].keys, 1);
        assert_eq!(trend[5].keys, 2);
        assert_eq!(trend[6].keys, 3);
        assert_eq!(trend[6].clicks, 2);
        assert_eq!(period.total_keys, 6);
        // Out-of-window days still count toward the all-time total.
        assert_eq!(total, 105);
    }

    #[test]
    fn merge_delta_ignores_non_finite_and_negative_distance() {
        let mut stats = day("2026-12-27", 1, 0, 0);
        stats.mouse_distance = 10.0;

        for distance in [f64::NAN, f64::INFINITY, f64::NEG_INFINITY, -4.0] {
            merge_delta(
                &mut stats,
                &RawDelta {
                    total_keys: 2,
                    mouse_distance: distance,
                    ..RawDelta::default()
                },
            );
        }

        assert_eq!(stats.total_keys, 9);
        assert_eq!(stats.mouse_distance, 10.0);
    }

    #[test]
    fn invalid_today_falls_back_to_single_zero_point() {
        let days = sample_days();
        let (period, trend, total) = aggregate_range(&days, "not-a-date", StatsRange::Today);

        assert_eq!(period.date, "not-a-date");
        assert_eq!(period.total_keys, 0);
        assert_eq!(trend.len(), 1);
        assert_eq!(trend[0].key, "not-a-date");
        assert_eq!(trend[0].keys, 0);
        assert_eq!(trend[0].clicks, 0);
        assert_eq!(total, 150);
    }
    #[test]
    fn paused_flush_writes_nothing_and_resume_flushes_normally() {
        let _guard = flush_test_lock();
        let dir = TempDir::new("pause");
        let engine = StatsEngine::from_dir(&dir.0).unwrap();
        let delta = RawDelta {
            total_keys: 5,
            left_clicks: 1,
            ..RawDelta::default()
        };

        set_flush_paused(true);
        engine.flush_now().unwrap();
        engine.flush_at("2026-12-27", &delta).unwrap();
        let wrote_while_paused = dir.file().exists();
        set_flush_paused(false);
        assert!(
            !wrote_while_paused,
            "paused flushes must not write stats.json"
        );

        engine.flush_at("2026-12-27", &delta).unwrap();
        assert!(dir.file().exists(), "resumed flushes must write stats.json");
        let saved = store::read_json_or_backup::<StatsFile>(&dir.file())
            .unwrap()
            .unwrap();
        assert_eq!(saved.days["2026-12-27"].total_keys, 5);
    }
}
