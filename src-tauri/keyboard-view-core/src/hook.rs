use crate::error::KeyboardViewResult;
use crate::models::RawDelta;

/// A0 stub. B1 implements the global low-level hook and the atomic counters.
pub fn platform_supported() -> bool {
    cfg!(windows)
}

pub fn start(_count_key_repeat: bool) -> KeyboardViewResult<()> {
    Err(crate::error::KeyboardViewError::not_implemented())
}

pub fn stop() {}

pub fn is_running() -> bool {
    false
}

pub fn set_count_key_repeat(_enabled: bool) {}

pub fn drain_pending() -> RawDelta {
    RawDelta::default()
}

pub fn reset_filter() {}
