//! The command surface's data transfer objects.
//!
//! Everything here crosses the IPC boundary, so it is camelCase on the wire and
//! uses plain strings for the state constants (see `plan` §6.4) instead of
//! enums: the frontend compares and translates them, and a value this build
//! does not know can still be displayed.

use serde::{Deserialize, Serialize};

/// The modules the startup section can start, in orchestration order.
pub const MODULES: [&str; 5] = ["clash", "frp", "mail", "plugins", "codeg"];

use crate::config::autostart::AutostartConfig;

/// The configuration and the system state the settings section renders.
#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct AutostartView {
    pub config: AutostartConfig,
    pub status: AutostartStatus,
}

/// What is true right now: the session, the system entries and the last run.
#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct AutostartStatus {
    pub is_admin: bool,
    pub dev_build: bool,
    /// True while a startup run is scheduled (including its 4 s delay) or any
    /// orchestration is in progress.
    pub running: bool,
    pub system: SystemRegistration,
    pub availability: ModuleAvailability,
    pub plugins: Vec<AutostartPluginView>,
    pub last_run: Option<AutostartRunRecord>,
}

/// What the OS has, next to what the configuration expects.
#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct SystemRegistration {
    /// The Run value exists, points at this executable and is not disabled.
    pub run_registered: bool,
    /// The Run value exists, but may point at an old path or be disabled.
    pub run_exists: bool,
    pub task_registered: bool,
    /// The fixed task name exists, but may be disabled or point elsewhere.
    pub task_exists: bool,
    /// "none" | "run" | "task"
    pub expected: String,
    /// A saved change still needs administrator rights to reach the system.
    pub pending: bool,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct ModuleAvailability {
    pub clash: ModuleState,
    pub frp: ModuleState,
    pub mail: ModuleState,
    pub plugins: ModuleState,
    pub codeg: ModuleState,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct ModuleState {
    pub available: bool,
    /// A reason code from plan §6.4, set when `available` is false.
    pub reason: Option<String>,
}

/// A plugin that can be started with the app.
#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct AutostartPluginView {
    pub id: String,
    pub name: String,
    pub version: String,
}

/// The outcome of one orchestrated run, kept until the next one.
#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(default, rename_all = "camelCase")]
pub struct AutostartRunRecord {
    pub started_at: String,
    pub finished_at: String,
    /// "startup" | "manual"
    pub trigger: String,
    pub entries: Vec<AutostartEntry>,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct AutostartEntry {
    /// "clash" | "frp" | "mail" | "plugins" | "codeg"
    pub module: String,
    /// "started" | "skipped" | "failed"
    pub status: String,
    /// English technical detail, shown as-is by the settings section.
    pub detail: Option<String>,
}

/// A command failure, serialized as `{ code, message }`.
#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct AutostartError {
    pub code: AutostartErrorCode,
    pub message: String,
}

#[derive(Serialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "kebab-case")]
pub enum AutostartErrorCode {
    InvalidInput,
    Config,
    Busy,
    Cancelled,
    NotSupported,
    Internal,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_module_list_is_the_orchestration_order() {
        assert_eq!(MODULES, ["clash", "frp", "mail", "plugins", "codeg"]);
    }

    #[test]
    fn the_system_state_serializes_camel_case() {
        let system = SystemRegistration {
            run_registered: false,
            run_exists: true,
            task_registered: false,
            task_exists: false,
            expected: "none".to_string(),
            pending: true,
        };

        let json = serde_json::to_value(&system).unwrap();
        assert_eq!(json["runRegistered"], false);
        assert_eq!(json["runExists"], true);
        assert_eq!(json["taskRegistered"], false);
        assert_eq!(json["taskExists"], false);
        assert_eq!(json["expected"], "none");
        assert_eq!(json["pending"], true);
    }

    #[test]
    fn a_module_reason_is_null_when_the_module_is_available() {
        let available = ModuleState {
            available: true,
            reason: None,
        };
        let unavailable = ModuleState {
            available: false,
            reason: Some("codeg-not-installed".to_string()),
        };

        assert!(serde_json::to_value(&available).unwrap()["reason"].is_null());
        assert_eq!(
            serde_json::to_value(&unavailable).unwrap()["reason"],
            "codeg-not-installed"
        );
    }

    #[test]
    fn error_serializes_with_a_kebab_case_code() {
        let error = AutostartError {
            code: AutostartErrorCode::NotSupported,
            message: "Not available on this platform.".to_string(),
        };
        let json = serde_json::to_value(&error).unwrap();
        assert_eq!(json["code"], "not-supported");
        assert_eq!(json["message"], "Not available on this platform.");
    }

    #[test]
    fn run_records_round_trip_through_camel_case_json() {
        let record = AutostartRunRecord {
            started_at: "2026-11-30T08:00:04Z".to_string(),
            finished_at: "2026-11-30T08:00:19Z".to_string(),
            trigger: "startup".to_string(),
            entries: vec![AutostartEntry {
                module: "clash".to_string(),
                status: "started".to_string(),
                detail: None,
            }],
        };

        let json = serde_json::to_value(&record).unwrap();
        assert_eq!(json["startedAt"], "2026-11-30T08:00:04Z");
        assert_eq!(json["entries"][0]["module"], "clash");

        let back: AutostartRunRecord = serde_json::from_value(json).unwrap();
        assert_eq!(back.entries.len(), 1);
        assert_eq!(back.trigger, "startup");
    }
}
