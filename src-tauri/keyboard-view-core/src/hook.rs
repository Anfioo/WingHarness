//! Lock-free global input counters shared between the low-level hook callbacks
//! and the statistics flusher.
//!
//! The hook callbacks only touch atomics and a fixed-size bitmap: no locks, no
//! heap allocation, no logging, and no panics on the input delivery path.

use std::sync::atomic::{AtomicBool, AtomicI32, AtomicU64, Ordering};

use crate::error::KeyboardViewResult;
use crate::models::RawDelta;
use crate::repeat_filter::KeyPressRepeatFilter;
use crate::vk::{self, STATS_VK_MAX};

#[cfg(windows)]
#[path = "hook_windows.rs"]
mod hook_windows;

const KEY_SLOT_COUNT: usize = STATS_VK_MAX;
const MOUSE_DISTANCE_SCALE: f64 = 1024.0;
const MAX_SINGLE_STEP_MOUSE_PX: f64 = 2000.0;

// Win32 message and hook flags, kept as plain integers so the event logic is
// testable on every platform without Win32 bindings.
const WM_KEYDOWN: u32 = 0x0100;
const WM_KEYUP: u32 = 0x0101;
const WM_SYSKEYDOWN: u32 = 0x0104;
const WM_SYSKEYUP: u32 = 0x0105;
const WM_MOUSEMOVE: u32 = 0x0200;
const WM_LBUTTONDOWN: u32 = 0x0201;
const WM_RBUTTONDOWN: u32 = 0x0204;
const WM_MOUSEWHEEL: u32 = 0x020A;
const LLKHF_EXTENDED: u32 = 0x01;
const LLKHF_INJECTED: u32 = 0x10;
const LLMHF_INJECTED: u32 = 0x01;

static KEY_SLOTS: [AtomicU64; KEY_SLOT_COUNT] = [const { AtomicU64::new(0) }; KEY_SLOT_COUNT];
static LEFT_CLICKS: AtomicU64 = AtomicU64::new(0);
static RIGHT_CLICKS: AtomicU64 = AtomicU64::new(0);
static SCROLLS: AtomicU64 = AtomicU64::new(0);
/// Mouse travel in 1/1024-pixel fixed point, to avoid float atomics.
static MOUSE_DISTANCE_FP: AtomicU64 = AtomicU64::new(0);
static COUNT_KEY_REPEAT: AtomicBool = AtomicBool::new(false);
pub(crate) static REPEAT_FILTER: KeyPressRepeatFilter = KeyPressRepeatFilter::new();

/// Last observed mouse coordinates for rejecting teleport jumps.
pub(crate) struct MouseMoveState {
    last_x: AtomicI32,
    last_y: AtomicI32,
    has_last: AtomicBool,
}

impl MouseMoveState {
    const fn new() -> Self {
        Self {
            last_x: AtomicI32::new(0),
            last_y: AtomicI32::new(0),
            has_last: AtomicBool::new(false),
        }
    }
}

pub(crate) static MOUSE_MOVE_STATE: MouseMoveState = MouseMoveState::new();

/// Whether a global low-level hook can be installed on this platform.
pub fn platform_supported() -> bool {
    cfg!(windows)
}

/// Installs the global keyboard and mouse hooks.
pub fn start(count_key_repeat: bool) -> KeyboardViewResult<()> {
    #[cfg(windows)]
    {
        hook_windows::start()?;
    }
    #[cfg(not(windows))]
    {
        return Err(crate::error::KeyboardViewError::unsupported_platform());
    }
    COUNT_KEY_REPEAT.store(count_key_repeat, Ordering::Relaxed);
    reset_filter();
    Ok(())
}

/// Uninstalls the global hooks and stops the hook thread. Safe to call twice.
pub fn stop() {
    #[cfg(windows)]
    hook_windows::stop();
    reset_filter();
}

/// Whether the global hooks are currently installed and running.
pub fn is_running() -> bool {
    #[cfg(windows)]
    {
        hook_windows::is_running()
    }
    #[cfg(not(windows))]
    {
        false
    }
}

/// Updates the auto-repeat policy seen by the hook callback.
pub fn set_count_key_repeat(enabled: bool) {
    COUNT_KEY_REPEAT.store(enabled, Ordering::Relaxed);
}

/// Clears all physical press bits (used when the hook is paused or reinstalled).
pub fn reset_filter() {
    REPEAT_FILTER.reset_all();
    MOUSE_MOVE_STATE.has_last.store(false, Ordering::Release);
}

/// Statistics VKs of the keys physically held down right now, ascending.
///
/// Returns an empty list while the hook is not installed.
pub fn pressed_vks() -> Vec<u32> {
    if !is_running() {
        return Vec::new();
    }
    REPEAT_FILTER.pressed_slots()
}

/// Atomically drains all pending counters into a `RawDelta`.
///
/// Only the statistics flusher and explicit flush calls invoke this; the
/// `StatsEngine` lock serializes concurrent callers. The total key count is
/// derived from the drained per-key counts so a key-down landing mid-drain can
/// never desynchronize `key_counts` from `total_keys`.
pub fn drain_pending() -> RawDelta {
    let mut key_counts = Vec::new();
    let mut total_keys = 0u64;
    for (vk, slot) in KEY_SLOTS.iter().enumerate() {
        let count = slot.swap(0, Ordering::AcqRel);
        if count > 0 {
            total_keys = total_keys.saturating_add(count);
            key_counts.push((vk as u32, count));
        }
    }
    let mouse_distance_fp = MOUSE_DISTANCE_FP.swap(0, Ordering::AcqRel);
    RawDelta {
        total_keys,
        left_clicks: LEFT_CLICKS.swap(0, Ordering::AcqRel),
        right_clicks: RIGHT_CLICKS.swap(0, Ordering::AcqRel),
        scrolls: SCROLLS.swap(0, Ordering::AcqRel),
        mouse_distance: mouse_distance_fp as f64 / MOUSE_DISTANCE_SCALE,
        key_counts,
    }
}

pub(crate) fn record_key_down(stats_vk: u32) {
    let slot = stats_vk as usize;
    if slot >= KEY_SLOT_COUNT {
        return;
    }
    KEY_SLOTS[slot].fetch_add(1, Ordering::Relaxed);
}

pub(crate) fn record_left_click() {
    LEFT_CLICKS.fetch_add(1, Ordering::Relaxed);
}

pub(crate) fn record_right_click() {
    RIGHT_CLICKS.fetch_add(1, Ordering::Relaxed);
}

pub(crate) fn record_scroll() {
    SCROLLS.fetch_add(1, Ordering::Relaxed);
}

pub(crate) fn record_mouse_distance(pixels: f64) {
    if !pixels.is_finite() || pixels <= 0.0 {
        return;
    }
    let units = (pixels * MOUSE_DISTANCE_SCALE).round() as u64;
    MOUSE_DISTANCE_FP.fetch_add(units, Ordering::Relaxed);
}

/// Applies one low-level keyboard message. Used by the Windows hook callback
/// and directly by unit tests; performs no locking, allocation, or I/O.
pub(crate) fn apply_key_event(
    message: u32,
    vk_code: u32,
    flags: u32,
    count_key_repeat: bool,
    filter: &KeyPressRepeatFilter,
) {
    // Injected events never touch the bitmap, so simulated input cannot clear a
    // physically held key. An injected key-up for a reserved/unassigned VK can
    // still clear its stale press bit from an earlier event.
    if (flags & LLKHF_INJECTED) != 0 {
        return;
    }
    if vk::is_reserved_or_unassigned(vk_code) {
        if matches!(message, WM_KEYUP | WM_SYSKEYUP) && vk_code < STATS_VK_MAX as u32 {
            filter.on_key_up(vk_code);
        }
        return;
    }
    let stats_vk = vk::normalize_stats_vk(vk_code, (flags & LLKHF_EXTENDED) != 0);
    match message {
        WM_KEYUP | WM_SYSKEYUP => filter.on_key_up(stats_vk),
        WM_KEYDOWN | WM_SYSKEYDOWN => {
            if filter.on_key_down(stats_vk, count_key_repeat) {
                record_key_down(stats_vk);
            }
        }
        _ => {}
    }
}

/// Applies one low-level mouse message. Used by the Windows hook callback and
/// directly by unit tests; performs no locking, allocation, or I/O.
pub(crate) fn apply_mouse_event(message: u32, x: i32, y: i32, flags: u32, state: &MouseMoveState) {
    if (flags & LLMHF_INJECTED) != 0 {
        return;
    }
    match message {
        WM_LBUTTONDOWN => record_left_click(),
        WM_RBUTTONDOWN => record_right_click(),
        WM_MOUSEWHEEL => record_scroll(),
        WM_MOUSEMOVE => {
            if state.has_last.load(Ordering::Acquire) {
                let dx = f64::from(x) - f64::from(state.last_x.load(Ordering::Acquire));
                let dy = f64::from(y) - f64::from(state.last_y.load(Ordering::Acquire));
                if dx.abs() <= MAX_SINGLE_STEP_MOUSE_PX && dy.abs() <= MAX_SINGLE_STEP_MOUSE_PX {
                    let distance = (dx * dx + dy * dy).sqrt();
                    record_mouse_distance(distance);
                }
            }
            state.last_x.store(x, Ordering::Relaxed);
            state.last_y.store(y, Ordering::Relaxed);
            state.has_last.store(true, Ordering::Release);
        }
        _ => {}
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Mutex;

    // The counters are process-wide statics; serialize tests that touch them.
    static TEST_LOCK: Mutex<()> = Mutex::new(());

    fn isolated<R>(test: impl FnOnce() -> R) -> R {
        let _guard = TEST_LOCK
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let _ = drain_pending();
        reset_filter();
        test()
    }

    #[test]
    fn record_and_drain_round_trip() {
        isolated(|| {
            record_key_down(0x41);
            record_key_down(0x41);
            record_key_down(269);
            record_left_click();
            record_right_click();
            record_scroll();
            record_mouse_distance(3.0);
            record_mouse_distance(4.0);

            let delta = drain_pending();
            assert_eq!(delta.total_keys, 3);
            assert_eq!(delta.key_counts, vec![(0x41, 2), (269, 1)]);
            assert_eq!(
                delta.total_keys,
                delta.key_counts.iter().map(|(_, count)| count).sum::<u64>()
            );
            assert_eq!(delta.left_clicks, 1);
            assert_eq!(delta.right_clicks, 1);
            assert_eq!(delta.scrolls, 1);
            assert!((delta.mouse_distance - 7.0).abs() < 0.002);

            assert_eq!(drain_pending(), RawDelta::default());
        });
    }

    #[test]
    fn drain_total_matches_key_count_sum_across_drains() {
        isolated(|| {
            for vk in [0x10, 0x57, 0x57, 0x10D, 0, 511] {
                record_key_down(vk);
            }
            let first = drain_pending();
            assert_eq!(
                first.total_keys,
                first.key_counts.iter().map(|(_, count)| count).sum::<u64>()
            );
            assert_eq!(
                first.key_counts,
                vec![(0, 1), (0x10, 1), (0x57, 2), (0x10D, 1), (511, 1)]
            );

            record_key_down(0x41);
            let second = drain_pending();
            assert_eq!(second.total_keys, 1);
            assert_eq!(second.key_counts, vec![(0x41, 1)]);
            assert_eq!(drain_pending(), RawDelta::default());
        });
    }

    #[test]
    fn pressed_vks_is_empty_while_stopped_and_stop_clears_filter() {
        isolated(|| {
            assert!(REPEAT_FILTER.on_key_down(0x10, false));
            assert!(REPEAT_FILTER.on_key_down(0x57, false));
            assert_eq!(REPEAT_FILTER.pressed_slots(), vec![0x10, 0x57]);
            // The hook is not installed in tests, so the query reports nothing.
            assert!(pressed_vks().is_empty());

            stop();
            assert!(REPEAT_FILTER.pressed_slots().is_empty());
            assert!(pressed_vks().is_empty());
        });
    }

    #[test]
    fn count_key_repeat_flag_is_stored() {
        isolated(|| {
            set_count_key_repeat(true);
            assert!(COUNT_KEY_REPEAT.load(Ordering::Relaxed));
            set_count_key_repeat(false);
            assert!(!COUNT_KEY_REPEAT.load(Ordering::Relaxed));
        });
    }

    #[test]
    fn key_event_skips_injected_reserved_and_filters_repeats() {
        isolated(|| {
            let filter = KeyPressRepeatFilter::new();
            apply_key_event(WM_KEYDOWN, 0x41, LLKHF_INJECTED, false, &filter);
            apply_key_event(WM_KEYDOWN, 0xE8, 0, false, &filter);
            apply_key_event(WM_KEYDOWN, 0x41, 0, false, &filter);
            apply_key_event(WM_KEYDOWN, 0x41, 0, false, &filter);
            apply_key_event(WM_KEYUP, 0x41, 0, false, &filter);
            apply_key_event(WM_KEYDOWN, 0x0D, LLKHF_EXTENDED, false, &filter);
            apply_key_event(WM_SYSKEYDOWN, 0x41, 0, false, &filter);
            assert_eq!(filter.pressed_slots(), vec![0x41, 269]);

            let delta = drain_pending();
            assert_eq!(delta.total_keys, 3);
            assert_eq!(delta.key_counts, vec![(0x41, 2), (269, 1)]);
        });
    }

    #[test]
    fn reserved_and_injected_key_up_clears_only_non_injected_bits() {
        isolated(|| {
            let filter = KeyPressRepeatFilter::new();
            filter.on_key_down(0xE8, false);
            filter.on_key_down(0x41, false);
            assert_eq!(filter.pressed_slots(), vec![0x41, 0xE8]);

            // An injected key-up must not clear a physically held key.
            apply_key_event(WM_KEYUP, 0x41, LLKHF_INJECTED, false, &filter);
            apply_key_event(WM_KEYUP, 0xE8, LLKHF_INJECTED, false, &filter);
            assert_eq!(filter.pressed_slots(), vec![0x41, 0xE8]);

            // A reserved key-up clears its stale bit without adding counts.
            apply_key_event(WM_SYSKEYUP, 0xE8, 0, false, &filter);
            assert_eq!(filter.pressed_slots(), vec![0x41]);
            // Out-of-range reserved VKs are ignored.
            apply_key_event(WM_KEYUP, 0x10D, 0, false, &filter);
            assert_eq!(filter.pressed_slots(), vec![0x41]);
            assert_eq!(drain_pending(), RawDelta::default());

            apply_key_event(WM_KEYUP, 0x41, 0, false, &filter);
            assert!(filter.pressed_slots().is_empty());
        });
    }

    #[test]
    fn mouse_event_counts_clicks_scrolls_and_bounded_travel() {
        isolated(|| {
            let state = MouseMoveState::new();
            apply_mouse_event(WM_MOUSEMOVE, 100, 100, 0, &state);
            apply_mouse_event(WM_MOUSEMOVE, 103, 104, 0, &state); // 5px
            apply_mouse_event(WM_MOUSEMOVE, 5000, 100, 0, &state); // teleport ignored
            apply_mouse_event(WM_MOUSEMOVE, 5003, 100, LLMHF_INJECTED, &state); // injected ignored
            apply_mouse_event(WM_LBUTTONDOWN, 0, 0, 0, &state);
            apply_mouse_event(WM_RBUTTONDOWN, 0, 0, 0, &state);
            apply_mouse_event(WM_MOUSEWHEEL, 0, 0, 0, &state);
            apply_mouse_event(WM_LBUTTONDOWN, 0, 0, LLMHF_INJECTED, &state);

            let delta = drain_pending();
            assert_eq!(delta.left_clicks, 1);
            assert_eq!(delta.right_clicks, 1);
            assert_eq!(delta.scrolls, 1);
            assert!((delta.mouse_distance - 5.0).abs() < 0.002);
            assert_eq!(delta.total_keys, 0);
        });
    }

    #[test]
    fn non_windows_start_reports_unsupported_platform() {
        #[cfg(not(windows))]
        {
            let Err(error) = start(true) else {
                panic!("start must fail on non-Windows platforms");
            };
            assert_eq!(
                error.code,
                crate::error::KeyboardViewErrorCode::UnsupportedPlatform
            );
            assert!(!platform_supported());
            assert!(!is_running());
            stop();
        }
    }
}
