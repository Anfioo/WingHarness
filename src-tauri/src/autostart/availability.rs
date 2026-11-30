//! What each module needs before its switch can be turned on.
//!
//! A0 stub: every module is reported unavailable and no plugin is listed, so
//! the settings section renders the "nothing installed yet" branch until B1
//! implements the probes.

use tauri::AppHandle;

use crate::autostart::models::{AutostartPluginView, ModuleAvailability, ModuleState};

pub struct ProbeReport {
    pub availability: ModuleAvailability,
    pub plugins: Vec<AutostartPluginView>,
}

fn unavailable(reason: &str) -> ModuleState {
    ModuleState {
        available: false,
        reason: Some(reason.to_string()),
    }
}

pub async fn probe(_app: &AppHandle) -> ProbeReport {
    ProbeReport {
        availability: ModuleAvailability {
            clash: unavailable("clash-missing"),
            frp: unavailable("frp-no-runtime"),
            mail: unavailable("mail-unavailable"),
            plugins: unavailable("plugins-none-enabled"),
            codeg: unavailable("codeg-not-installed"),
        },
        plugins: Vec::new(),
    }
}
