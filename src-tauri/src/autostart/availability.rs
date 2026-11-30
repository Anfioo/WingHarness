//! What each module needs before its switch can be turned on.
//!
//! A probe never returns an error: a module that cannot be checked is reported
//! as unavailable with a reason code (plan §6.4), and the settings section shows
//! that code next to the switch. The reason code is also what the orchestrator
//! writes into a skipped entry.
//!
//! Only Clash is checked without spawning anything. `core::probe()` would run
//! `mihomo -v`, so the binary and the compiled configuration are checked as
//! files instead.

use std::path::Path;

use tauri::{AppHandle, Manager};

use crate::autostart::models::{AutostartPluginView, ModuleAvailability, ModuleState};

pub struct ProbeReport {
    pub availability: ModuleAvailability,
    pub plugins: Vec<AutostartPluginView>,
}

/// What one mail account contributes to the availability decision.
pub(crate) struct MailCandidate {
    pub sync_enabled: bool,
    pub disabled: bool,
}

pub async fn probe(app: &AppHandle) -> ProbeReport {
    let (plugins_state, plugins) = installed_plugins();

    ProbeReport {
        availability: ModuleAvailability {
            clash: probe_clash(),
            frp: probe_frp(),
            mail: probe_mail(app).await,
            plugins: plugins_state,
            codeg: probe_codeg(),
        },
        plugins,
    }
}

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

pub(crate) fn clash_state(binary_present: bool, config_present: bool) -> ModuleState {
    if !binary_present {
        return unavailable("clash-missing");
    }
    if !config_present {
        return unavailable("clash-no-config");
    }
    available()
}

pub(crate) fn frp_state(readable: bool, has_runtime_file: bool) -> ModuleState {
    if !readable {
        return unavailable("frp-unreadable");
    }
    if !has_runtime_file {
        return unavailable("frp-no-runtime");
    }
    available()
}

/// `None` means the mail engine or its database could not be reached.
pub(crate) fn mail_state(accounts: Option<&[MailCandidate]>) -> ModuleState {
    let Some(accounts) = accounts else {
        return unavailable("mail-unavailable");
    };
    let has_account = accounts
        .iter()
        .any(|account| account.sync_enabled && !account.disabled);
    if has_account {
        available()
    } else {
        unavailable("mail-no-accounts")
    }
}

pub(crate) fn plugins_state(plugins: &[AutostartPluginView]) -> ModuleState {
    if plugins.is_empty() {
        unavailable("plugins-none-enabled")
    } else {
        available()
    }
}

pub(crate) fn codeg_state(installed: bool) -> ModuleState {
    if installed {
        available()
    } else {
        unavailable("codeg-not-installed")
    }
}

fn probe_clash() -> ModuleState {
    let binary_present = prism_core::store::core_binary()
        .map(|path| path.is_file())
        .unwrap_or(false);
    let config_present = prism_core::store::run_config_path()
        .map(|path| path.is_file())
        .unwrap_or(false);
    clash_state(binary_present, config_present)
}

fn probe_frp() -> ModuleState {
    match frp_core::store::load() {
        Ok(workspace) => {
            let has_runtime_file = workspace
                .runtimes
                .iter()
                .any(|runtime| Path::new(&runtime.path).is_file());
            frp_state(true, has_runtime_file)
        }
        Err(_) => frp_state(false, false),
    }
}

async fn probe_mail(app: &AppHandle) -> ModuleState {
    let Some(state) = app.try_state::<one_mail_core::OneMailState>() else {
        return mail_state(None);
    };
    let pool = match state.pool().await {
        Ok(pool) => pool,
        Err(_) => return mail_state(None),
    };
    match one_mail_core::account::list(&pool).await {
        Ok(accounts) => {
            let candidates: Vec<MailCandidate> = accounts
                .iter()
                .map(|account| MailCandidate {
                    sync_enabled: account.sync_enabled,
                    disabled: account.status == one_mail_core::models::AccountStatus::Disabled,
                })
                .collect();
            mail_state(Some(&candidates))
        }
        Err(_) => mail_state(None),
    }
}

fn probe_codeg() -> ModuleState {
    codeg_state(crate::codeg::install::view().installed)
}

fn installed_plugins() -> (ModuleState, Vec<AutostartPluginView>) {
    let mut plugins: Vec<AutostartPluginView> = crate::plugins::registry::enabled()
        .into_iter()
        .map(|plugin| AutostartPluginView {
            id: plugin.manifest.id.clone(),
            name: plugin.manifest.display_name(),
            version: plugin.manifest.version.clone(),
        })
        .collect();
    // `enabled()` already sorts by id; sorting again keeps the wire order
    // explicit for the frontend and the plan test.
    plugins.sort_by(|left, right| left.id.cmp(&right.id));
    let state = plugins_state(&plugins);
    (state, plugins)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn reason(state: &ModuleState) -> Option<&str> {
        state.reason.as_deref()
    }

    #[test]
    fn clash_reports_the_first_missing_piece() {
        assert_eq!(reason(&clash_state(false, false)), Some("clash-missing"));
        assert_eq!(reason(&clash_state(false, true)), Some("clash-missing"));
        assert_eq!(reason(&clash_state(true, false)), Some("clash-no-config"));
        assert!(clash_state(true, true).available);
    }

    #[test]
    fn frp_distinguishes_unreadable_workspace_from_missing_binary() {
        assert_eq!(reason(&frp_state(false, false)), Some("frp-unreadable"));
        assert_eq!(reason(&frp_state(true, false)), Some("frp-no-runtime"));
        assert!(frp_state(true, true).available);
    }

    #[test]
    fn mail_needs_one_enabled_account_that_is_not_disabled() {
        assert_eq!(reason(&mail_state(None)), Some("mail-unavailable"));
        assert_eq!(reason(&mail_state(Some(&[]))), Some("mail-no-accounts"));

        let disabled = [MailCandidate {
            sync_enabled: true,
            disabled: true,
        }];
        assert_eq!(
            reason(&mail_state(Some(&disabled))),
            Some("mail-no-accounts")
        );

        let not_syncing = [MailCandidate {
            sync_enabled: false,
            disabled: false,
        }];
        assert_eq!(
            reason(&mail_state(Some(&not_syncing))),
            Some("mail-no-accounts")
        );

        let usable = [MailCandidate {
            sync_enabled: true,
            disabled: false,
        }];
        assert!(mail_state(Some(&usable)).available);
    }

    #[test]
    fn plugins_need_at_least_one_enabled_plugin() {
        assert_eq!(reason(&plugins_state(&[])), Some("plugins-none-enabled"));
        let plugins = [AutostartPluginView {
            id: "notes".to_string(),
            name: "Notes".to_string(),
            version: "1.0.0".to_string(),
        }];
        assert!(plugins_state(&plugins).available);
    }

    #[test]
    fn codeg_needs_a_complete_install() {
        assert_eq!(reason(&codeg_state(false)), Some("codeg-not-installed"));
        assert!(codeg_state(true).available);
    }
}
