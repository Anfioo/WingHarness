//! The background startup run.
//!
//! `spawn` is called at the end of `setup()` and returns immediately; the run
//! itself happens on the async runtime after a short delay, so login does not
//! wait for Clash, FRP, mail or Codeg before the window can appear.
//!
//! The slot is claimed *before* the delay, which makes the settings section's
//! test button answer `busy` for that window instead of starting the modules a
//! second time. The configuration is read again after the delay, so a switch the
//! user flips while waiting is honoured by this launch.

use std::time::Duration;

use tauri::AppHandle;

use crate::autostart::orchestrator::{self, RunTrigger};
use crate::autostart::{dev_build, registration, store, windows};
use crate::config;
use crate::config::autostart::AutostartConfig;

const STARTUP_DELAY: Duration = Duration::from_secs(4);

pub fn spawn(app: AppHandle) {
    tauri::async_runtime::spawn(async move {
        if !orchestrator::begin() {
            return;
        }
        // Releases the slot on every path, including the early returns below.
        let _slot = SlotGuard;

        // A saved change that needed administrator rights is retried here, when
        // the app may finally be elevated. A failure must not stop the modules.
        let saved = store::load();
        if saved.registration_pending && !dev_build(&app) && windows::is_admin() {
            let config = config::load().autostart;
            if let Err(error) = registration::reconcile(&app, &config) {
                eprintln!(
                    "autostart_registration_repair_failed code={:?} message={}",
                    error.code, error.message
                );
            }
        }

        tokio::time::sleep(STARTUP_DELAY).await;

        let config = config::load().autostart;
        if !any_module_enabled(&config) {
            // Nothing to run: leave the last run untouched.
            return;
        }

        let record = orchestrator::run_once(&app, RunTrigger::Startup).await;

        let failed: Vec<&str> = record
            .entries
            .iter()
            .filter(|entry| entry.status == "failed")
            .map(|entry| entry.module.as_str())
            .collect();
        if !failed.is_empty() {
            notify_failure(&app, &failed);
        }
    });
}

/// The five module switches count as off when all four booleans are false and
/// no plugin was picked.
fn any_module_enabled(config: &AutostartConfig) -> bool {
    config.modules.clash
        || config.modules.frp
        || config.modules.mail
        || config.modules.codeg
        || !config.modules.plugins.is_empty()
}

/// The startup run reports its failures once, so a login launch does not fail
/// silently.
fn notify_failure(app: &AppHandle, modules: &[&str]) {
    let title = app.package_info().name.clone();
    let body = format!("Startup modules failed: {}", modules.join(", "));
    if let Err(error) = tauri_plugin_notification::NotificationExt::notification(app)
        .builder()
        .title(title)
        .body(body)
        // Clicking the toast opens the settings window on the startup section.
        .extra("route", "/settings?section=autostart")
        .show()
    {
        eprintln!("autostart_failure_notification_failed error={error}");
    }
}

/// Releases the orchestration slot even if the startup task panics.
struct SlotGuard;

impl Drop for SlotGuard {
    fn drop(&mut self) {
        orchestrator::end();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_default_configuration_has_nothing_to_start() {
        assert!(!any_module_enabled(&AutostartConfig::default()));
    }

    #[test]
    fn any_switch_or_selected_plugin_counts() {
        let mut config = AutostartConfig::default();
        config.modules.codeg = true;
        assert!(any_module_enabled(&config));

        let mut config = AutostartConfig::default();
        config.modules.plugins.push("notes".to_string());
        assert!(any_module_enabled(&config));
    }
}
