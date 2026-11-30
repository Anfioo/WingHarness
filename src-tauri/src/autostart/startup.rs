//! The background startup run.
//!
//! `spawn` is called at the end of `setup()` and returns immediately; the run
//! itself happens on the async runtime after a short delay, so login does not
//! wait for Clash, FRP, mail or Codeg before the window can appear.
//!
//! A0 stub: nothing is scheduled yet.

use tauri::AppHandle;

pub fn spawn(_app: AppHandle) {}
