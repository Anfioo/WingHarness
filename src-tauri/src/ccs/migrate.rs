//! One-shot migration of legacy `settings_config` shapes (A0 stub).
//!
//! B6 implements the six legacy shape conversions, the marker file and the
//! idempotency tests. This stub keeps startup working until then.

/// Runs the one-shot migration. Safe to call on every startup.
pub fn run_once() -> Result<(), String> {
    Ok(())
}
