//! Read and write the startup section's intent, and run its actions.
//!
//! A0 implements this layer fully over the module stubs: the command handlers
//! only call through here, so B1 and B2 can replace a module without touching
//! the command surface.

use std::collections::HashSet;

use tauri::AppHandle;

use crate::autostart::orchestrator::{self, RunTrigger};
use crate::autostart::{
    availability, dev_build, mail, models, registration, store, windows,
};
use crate::config::{self, autostart::AutostartConfig};

/// The saved startup configuration.
pub fn get() -> AutostartConfig {
    config::load().autostart
}

/// Everything the settings section renders. Read-only: never writes state.
pub async fn status(app: &AppHandle) -> models::AutostartStatus {
    let config = get();
    let probe = availability::probe(app).await;

    models::AutostartStatus {
        is_admin: windows::is_admin(),
        dev_build: dev_build(app),
        running: orchestrator::is_running(),
        system: registration::read_system(app, &config),
        availability: probe.availability,
        plugins: probe.plugins,
        last_run: store::load().last_run,
    }
}

/// Saves the intent and reconciles the system entries when the two app-level
/// switches changed.
///
/// A failed reconcile is not a failed save: the intent is kept, the pending
/// flag and the mismatch banner report the rest on the next status call.
pub async fn set(
    app: &AppHandle,
    mut next: AutostartConfig,
) -> Result<models::AutostartView, models::AutostartError> {
    // Only plugins that are installed and enabled can start with the app. The
    // filter runs on every save so an uninstalled plugin cannot linger in the
    // list, and the orchestrator takes the same intersection again at startup.
    let enabled: HashSet<String> = crate::plugins::registry::enabled()
        .into_iter()
        .map(|plugin| plugin.manifest.id)
        .collect();
    next.modules.plugins = prune_plugins(next.modules.plugins, &enabled);

    let previous = config::load();
    let registration_changed = previous.autostart.launch_at_login != next.launch_at_login
        || previous.autostart.run_as_admin != next.run_as_admin;

    let mut saved = previous;
    saved.autostart = next.clone();
    config::save(&saved).map_err(|message| models::AutostartError {
        code: models::AutostartErrorCode::Config,
        message,
    })?;

    if registration_changed {
        if let Err(error) = registration::reconcile(app, &next) {
            eprintln!(
                "autostart_reconcile_failed code={:?} message={}",
                error.code, error.message
            );
        }
    }

    mail::reconcile(app);

    Ok(models::AutostartView {
        config: next,
        status: status(app).await,
    })
}

/// Re-applies the saved intent to the system entries unconditionally.
pub async fn repair(
    app: &AppHandle,
) -> Result<models::AutostartView, models::AutostartError> {
    let config = get();
    registration::reconcile(app, &config).map_err(|error| models::AutostartError {
        code: models::AutostartErrorCode::Internal,
        message: error.message,
    })?;

    Ok(models::AutostartView {
        config,
        status: status(app).await,
    })
}

/// Runs the module startup once, for the settings section's test button.
pub async fn run_now(
    app: &AppHandle,
) -> Result<models::AutostartView, models::AutostartError> {
    let config = get();
    if !any_module_enabled(&config) {
        return Err(models::AutostartError {
            code: models::AutostartErrorCode::InvalidInput,
            message: "No module is enabled.".to_string(),
        });
    }

    if !orchestrator::begin() {
        return Err(models::AutostartError {
            code: models::AutostartErrorCode::Busy,
            message: "A startup run is already in progress.".to_string(),
        });
    }

    {
        // The guard releases the slot before the status is read, so the
        // returned view does not still report `running`.
        let _guard = RunGuard;
        orchestrator::run_once(app, RunTrigger::Manual).await;
    }

    Ok(models::AutostartView {
        config,
        status: status(app).await,
    })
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

/// Keeps only the plugins that are still installed and enabled, in the order
/// the user picked them.
fn prune_plugins(plugins: Vec<String>, enabled: &HashSet<String>) -> Vec<String> {
    plugins
        .into_iter()
        .filter(|id| enabled.contains(id))
        .collect()
}

/// Releases the orchestration slot even if the run panics.
struct RunGuard;

impl Drop for RunGuard {
    fn drop(&mut self) {
        orchestrator::end();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn all_module_switches_off_is_empty() {
        assert!(!any_module_enabled(&AutostartConfig::default()));
    }

    #[test]
    fn any_module_switch_or_plugin_counts() {
        let mut config = AutostartConfig::default();
        config.modules.mail = true;
        assert!(any_module_enabled(&config));

        let mut config = AutostartConfig::default();
        config.modules.plugins.push("notes".to_string());
        assert!(any_module_enabled(&config));
    }

    #[test]
    fn pruning_keeps_enabled_ids_in_the_saved_order() {
        let enabled: HashSet<String> = ["alpha", "beta"].iter().map(|id| id.to_string()).collect();

        let pruned = prune_plugins(
            vec!["beta".to_string(), "gone".to_string(), "alpha".to_string()],
            &enabled,
        );

        assert_eq!(pruned, vec!["beta".to_string(), "alpha".to_string()]);
    }

    #[test]
    fn pruning_an_empty_selection_or_no_match_leaves_nothing() {
        let enabled: HashSet<String> = ["alpha".to_string()].into_iter().collect();

        assert!(prune_plugins(Vec::new(), &enabled).is_empty());
        assert!(prune_plugins(vec!["gone".to_string()], &enabled).is_empty());
    }
}
