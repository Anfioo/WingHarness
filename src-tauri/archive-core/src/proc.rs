//! The 7-Zip child process: hidden window, progress parsing and cancellation.
//!
//! A0 stub; B1 implements it.

use std::path::Path;
use std::sync::atomic::AtomicBool;

use crate::error::{ArchiveError, ArchiveResult};
use crate::models::ProcOutcome;

/// Run `exe` with `args`, framing stderr into progress and log callbacks.
pub fn run(
    _exe: &Path,
    _args: &[String],
    _cwd: Option<&Path>,
    _cancel: &AtomicBool,
    _on_progress: &mut dyn FnMut(f32, &str),
    _on_line: &mut dyn FnMut(&str),
) -> ArchiveResult<ProcOutcome> {
    Err(ArchiveError::not_implemented())
}

/// The percentage on a `-bsp2` progress line, when there is one.
pub fn parse_percent(_line: &str) -> Option<f32> {
    None
}
