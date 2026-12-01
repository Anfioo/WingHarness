//! One ordered pass over the modules enabled in the configuration.
//!
//! The startup run and the settings section's test button both go through
//! [`run_once`], and [`begin`] keeps them from overlapping. The startup task
//! claims the slot before its delay, so a test click during that delay reports
//! `busy` instead of running the modules twice.
//!
//! Every module is checked for idempotence first: a core, a batch of FRP
//! profiles, the mail loop, plugin processes and the Codeg server are all left
//! alone when they are already up. A failing module is recorded and the next one
//! still runs; the outcome of the whole pass is kept by [`store::set_last_run`].

use std::collections::HashSet;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

use tauri::{AppHandle, Manager};

use crate::autostart::models::{
    AutostartEntry, AutostartPluginView, AutostartRunRecord, ModuleAvailability, ModuleState,
};
use crate::autostart::{availability, mail, store};
use crate::config::autostart::AutostartConfig;

/// How long the startup run waits between modules; a manual test is quicker so
/// the settings section does not make the user wait.
const STARTUP_STEP_DELAY: Duration = Duration::from_millis(1500);
const MANUAL_STEP_DELAY: Duration = Duration::from_millis(300);

/// A detail longer than this is a log line, not something to show in a row.
const MAX_DETAIL_CHARS: usize = 300;

const STATUS_STARTED: &str = "started";
const STATUS_SKIPPED: &str = "skipped";
const STATUS_FAILED: &str = "failed";

/// True from the moment a startup run is scheduled (before its delay) or a
/// manual run starts until it ends.
static RUNNING: AtomicBool = AtomicBool::new(false);

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum RunTrigger {
    Startup,
    Manual,
}

impl RunTrigger {
    pub fn as_str(self) -> &'static str {
        match self {
            RunTrigger::Startup => "startup",
            RunTrigger::Manual => "manual",
        }
    }

    fn step_delay(self) -> Duration {
        match self {
            RunTrigger::Startup => STARTUP_STEP_DELAY,
            RunTrigger::Manual => MANUAL_STEP_DELAY,
        }
    }
}

/// Claims the orchestration slot. False when a startup run is already waiting
/// out its delay or another run is in progress.
pub fn begin() -> bool {
    RUNNING
        .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
        .is_ok()
}

pub fn end() {
    RUNNING.store(false, Ordering::SeqCst);
}

pub fn is_running() -> bool {
    RUNNING.load(Ordering::SeqCst)
}

/// One module in the order `run_once` visits it.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum PlannedModule {
    Clash,
    Frp,
    Mail,
    Plugins,
    Codeg,
}

impl PlannedModule {
    fn as_str(self) -> &'static str {
        match self {
            PlannedModule::Clash => "clash",
            PlannedModule::Frp => "frp",
            PlannedModule::Mail => "mail",
            PlannedModule::Plugins => "plugins",
            PlannedModule::Codeg => "codeg",
        }
    }
}

/// A module switch that is on, with what the probe said about it.
#[derive(Clone, Debug)]
pub(crate) struct PlannedStep {
    pub module: PlannedModule,
    pub available: bool,
    pub reason: Option<String>,
    /// The plugin ids to start, already intersected with the enabled plugins.
    pub plugin_ids: Vec<String>,
}

/// The fixed order, filtered to the modules whose switch is on.
///
/// Kept separate from the run itself so the order and the plugin intersection
/// can be tested without starting anything.
pub(crate) fn build_plan(
    config: &AutostartConfig,
    availability: &ModuleAvailability,
    enabled_plugins: &[AutostartPluginView],
) -> Vec<PlannedStep> {
    let mut steps = Vec::new();

    if config.modules.clash {
        steps.push(module_step(PlannedModule::Clash, &availability.clash));
    }
    if config.modules.frp {
        steps.push(module_step(PlannedModule::Frp, &availability.frp));
    }
    if config.modules.mail {
        steps.push(module_step(PlannedModule::Mail, &availability.mail));
    }
    if !config.modules.plugins.is_empty() {
        // A plugin that has been uninstalled or turned off since the last save
        // must not be started, and `enabled()` is what the probe already read.
        let enabled: HashSet<&str> = enabled_plugins
            .iter()
            .map(|plugin| plugin.id.as_str())
            .collect();
        let plugin_ids = config
            .modules
            .plugins
            .iter()
            .filter(|id| enabled.contains(id.as_str()))
            .cloned()
            .collect();
        steps.push(PlannedStep {
            module: PlannedModule::Plugins,
            available: availability.plugins.available,
            reason: availability.plugins.reason.clone(),
            plugin_ids,
        });
    }
    if config.modules.codeg {
        steps.push(module_step(PlannedModule::Codeg, &availability.codeg));
    }

    steps
}

fn module_step(module: PlannedModule, state: &ModuleState) -> PlannedStep {
    PlannedStep {
        module,
        available: state.available,
        reason: state.reason.clone(),
        plugin_ids: Vec::new(),
    }
}

/// Runs every enabled module once, in order. The caller must have claimed the
/// slot through [`begin`].
pub async fn run_once(app: &AppHandle, trigger: RunTrigger) -> AutostartRunRecord {
    let started_at = chrono::Utc::now().to_rfc3339();
    let config = crate::config::load().autostart;
    let report = availability::probe(app).await;
    let plan = build_plan(&config, &report.availability, &report.plugins);

    let delay = trigger.step_delay();
    let mut entries = Vec::with_capacity(plan.len());

    for (index, step) in plan.iter().enumerate() {
        // The delay sits between modules: the first one starts right away.
        if index > 0 {
            tokio::time::sleep(delay).await;
        }
        entries.push(run_step(app, step).await);
    }

    let record = AutostartRunRecord {
        started_at,
        finished_at: chrono::Utc::now().to_rfc3339(),
        trigger: trigger.as_str().to_string(),
        entries,
    };
    store::set_last_run(record.clone());
    record
}

async fn run_step(app: &AppHandle, step: &PlannedStep) -> AutostartEntry {
    if !step.available {
        return entry(step.module, STATUS_SKIPPED, step.reason.clone());
    }

    match step.module {
        PlannedModule::Clash => run_clash(app).await,
        PlannedModule::Frp => run_frp(app).await,
        PlannedModule::Mail => run_mail(app),
        PlannedModule::Plugins => run_plugins(step),
        PlannedModule::Codeg => run_codeg(app).await,
    }
}

async fn run_clash(app: &AppHandle) -> AutostartEntry {
    let state = app.state::<prism_core::ClashState>();
    match prism_core::commands::autostart_start(state.inner()).await {
        Ok(true) => entry(PlannedModule::Clash, STATUS_STARTED, None),
        Ok(false) => entry(
            PlannedModule::Clash,
            STATUS_SKIPPED,
            Some("Already running.".to_string()),
        ),
        Err(error) => entry(PlannedModule::Clash, STATUS_FAILED, Some(error)),
    }
}

async fn run_frp(app: &AppHandle) -> AutostartEntry {
    let state = app.state::<frp_core::FrpState>();
    // `frp_start_all` is the crate's public forwarder; it and the startup path
    // share `process::start_all_state`.
    match frp_core::commands::frp_start_all(state).await {
        Ok(result) if result.succeeded.is_empty() && result.failed.is_empty() => entry(
            PlannedModule::Frp,
            STATUS_SKIPPED,
            Some("No profiles.".to_string()),
        ),
        Ok(result) if !result.failed.is_empty() => {
            let shown = result
                .failed
                .iter()
                .take(2)
                .map(|failure| format!("{}: {}", failure.profile_id, failure.error.message))
                .collect::<Vec<_>>()
                .join("; ");
            let more = result.failed.len().saturating_sub(2);
            let detail = if more > 0 {
                format!("{shown} (+{more} more)")
            } else {
                shown
            };
            entry(PlannedModule::Frp, STATUS_FAILED, Some(detail))
        }
        Ok(result) => entry(
            PlannedModule::Frp,
            STATUS_STARTED,
            Some(format!("{} started.", result.succeeded.len())),
        ),
        Err(error) => entry(PlannedModule::Frp, STATUS_FAILED, Some(error.message)),
    }
}

fn run_mail(app: &AppHandle) -> AutostartEntry {
    mail::reconcile(app);
    if mail::is_running() {
        entry(
            PlannedModule::Mail,
            STATUS_STARTED,
            Some("Background sync active.".to_string()),
        )
    } else {
        entry(
            PlannedModule::Mail,
            STATUS_SKIPPED,
            Some("Background sync did not start.".to_string()),
        )
    }
}

fn run_plugins(step: &PlannedStep) -> AutostartEntry {
    if step.plugin_ids.is_empty() {
        return entry(
            PlannedModule::Plugins,
            STATUS_SKIPPED,
            Some("No enabled plugins selected.".to_string()),
        );
    }

    let mut succeeded = 0usize;
    let mut failed = 0usize;
    let mut first_error: Option<String> = None;

    for id in &step.plugin_ids {
        // `Ok(false)` means the plugin was already running, which is success.
        match crate::commands::plugins::plugins_start(id.clone()) {
            Ok(_) => succeeded += 1,
            Err(error) => {
                failed += 1;
                if first_error.is_none() {
                    first_error = Some(error);
                }
            }
        }
    }

    if succeeded == 0 && failed > 0 {
        return entry(PlannedModule::Plugins, STATUS_FAILED, first_error);
    }

    let detail = if failed == 0 {
        format!("{succeeded} started.")
    } else {
        format!("{succeeded} started, {failed} failed.")
    };
    entry(PlannedModule::Plugins, STATUS_STARTED, Some(detail))
}

async fn run_codeg(app: &AppHandle) -> AutostartEntry {
    use crate::codeg::server::{Mode, Status};

    if crate::codeg::server::view(app).running.is_some() {
        return entry(
            PlannedModule::Codeg,
            STATUS_SKIPPED,
            Some("Already running.".to_string()),
        );
    }

    match crate::codeg::server::start(app.clone(), Mode::Installed).await {
        Ok(Status::Ready { .. }) => entry(PlannedModule::Codeg, STATUS_STARTED, None),
        Ok(other) => entry(
            PlannedModule::Codeg,
            STATUS_FAILED,
            Some(format!("The server ended in state {other:?}.")),
        ),
        Err(error) => entry(PlannedModule::Codeg, STATUS_FAILED, Some(error)),
    }
}

fn entry(module: PlannedModule, status: &str, detail: Option<String>) -> AutostartEntry {
    AutostartEntry {
        module: module.as_str().to_string(),
        status: status.to_string(),
        detail: detail.and_then(clamp_detail),
    }
}

/// Keeps a detail to a row-sized length; an empty one becomes `None`.
fn clamp_detail(value: String) -> Option<String> {
    let trimmed = value.trim();
    if trimmed.is_empty() {
        return None;
    }
    Some(trimmed.chars().take(MAX_DETAIL_CHARS).collect())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::config::autostart::AutostartModules;

    fn available() -> ModuleState {
        ModuleState {
            available: true,
            reason: None,
        }
    }

    fn unavailable(reason: &str) -> ModuleState {
        ModuleState {
            available: false,
            reason: Some(reason.to_string()),
        }
    }

    fn all_available() -> ModuleAvailability {
        ModuleAvailability {
            clash: available(),
            frp: available(),
            mail: available(),
            plugins: available(),
            codeg: available(),
        }
    }

    fn all_modules_on() -> AutostartConfig {
        AutostartConfig {
            launch_at_login: false,
            run_as_admin: false,
            modules: AutostartModules {
                clash: true,
                frp: true,
                mail: true,
                codeg: true,
                plugins: vec!["alpha".to_string(), "beta".to_string()],
            },
        }
    }

    fn plugin(id: &str) -> AutostartPluginView {
        AutostartPluginView {
            id: id.to_string(),
            name: id.to_string(),
            version: "1.0.0".to_string(),
        }
    }

    #[test]
    fn a_default_configuration_plans_nothing() {
        let plan = build_plan(&AutostartConfig::default(), &all_available(), &[]);
        assert!(plan.is_empty());
    }

    #[test]
    fn modules_keep_the_fixed_order() {
        let plan = build_plan(&all_modules_on(), &all_available(), &[]);
        let modules: Vec<_> = plan.iter().map(|step| step.module).collect();
        assert_eq!(
            modules,
            vec![
                PlannedModule::Clash,
                PlannedModule::Frp,
                PlannedModule::Mail,
                PlannedModule::Plugins,
                PlannedModule::Codeg,
            ]
        );
    }

    #[test]
    fn switches_that_are_off_are_left_out() {
        let mut config = AutostartConfig::default();
        config.modules.codeg = true;
        config.modules.clash = true;

        let plan = build_plan(&config, &all_available(), &[]);
        let modules: Vec<_> = plan.iter().map(|step| step.module).collect();
        assert_eq!(modules, vec![PlannedModule::Clash, PlannedModule::Codeg]);
    }

    #[test]
    fn plugin_ids_are_intersected_with_the_enabled_plugins_in_save_order() {
        let config = all_modules_on();
        let enabled = vec![plugin("beta"), plugin("gamma")];

        let plan = build_plan(&config, &all_available(), &enabled);
        let plugins = plan
            .iter()
            .find(|step| step.module == PlannedModule::Plugins)
            .expect("the plugins step is planned");
        assert_eq!(plugins.plugin_ids, vec!["beta".to_string()]);
    }

    #[test]
    fn an_unavailable_module_still_occupies_its_slot_with_a_reason() {
        let mut availability = all_available();
        availability.frp = unavailable("frp-no-runtime");

        let plan = build_plan(&all_modules_on(), &availability, &[]);
        let frp = plan
            .iter()
            .find(|step| step.module == PlannedModule::Frp)
            .expect("the frp step is planned");
        assert!(!frp.available);
        assert_eq!(frp.reason.as_deref(), Some("frp-no-runtime"));
    }
}
