//! The startup section's persisted intent.
//!
//! `config.json` holds what the user asked for — launch at login, run elevated,
//! and which modules start with the app. What the system currently has is
//! runtime state and lives in `<data dir>/autostart/state.json` instead, so the
//! two can be compared and shown apart.

use serde::{Deserialize, Serialize};

/// The `autostart` block of `config.json`.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq, Default)]
#[serde(default, rename_all = "camelCase")]
pub struct AutostartConfig {
    /// Register the app to start when the user signs in.
    pub launch_at_login: bool,
    /// The app's target identity, not the current session's.
    pub run_as_admin: bool,
    pub modules: AutostartModules,
}

/// Which modules start with the app.
///
/// Plugin startup is opt-in per plugin: `plugins` holds the ids the user picked
/// and is intersected with the enabled plugins on every save and at startup.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq, Default)]
#[serde(default, rename_all = "camelCase")]
pub struct AutostartModules {
    pub clash: bool,
    pub frp: bool,
    pub mail: bool,
    pub codeg: bool,
    pub plugins: Vec<String>,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn missing_fields_read_as_off() {
        let config: AutostartConfig = serde_json::from_str("{}").unwrap();
        assert_eq!(config, AutostartConfig::default());
        assert!(!config.launch_at_login);
        assert!(!config.run_as_admin);
        assert!(config.modules.plugins.is_empty());
    }

    /// A `config.json` written before this feature has no `autostart` block, and
    /// `Config`'s `#[serde(default)]` has to read it as everything off.
    #[test]
    fn an_old_config_without_the_block_reads_as_off() {
        let config: crate::config::Config = serde_json::from_str(r#"{"networked":true}"#).unwrap();
        assert_eq!(config.autostart, AutostartConfig::default());
    }

    #[test]
    fn field_names_are_camel_case_on_the_wire() {
        let json = serde_json::to_value(AutostartConfig::default()).unwrap();

        assert!(json.get("launchAtLogin").is_some());
        assert!(json.get("runAsAdmin").is_some());
        assert!(json.get("launch_at_login").is_none());
        assert!(json["modules"].get("plugins").is_some());
    }

    #[test]
    fn round_trips_through_camel_case_json() {
        let config = AutostartConfig {
            launch_at_login: true,
            run_as_admin: false,
            modules: AutostartModules {
                clash: true,
                frp: false,
                mail: true,
                codeg: false,
                plugins: vec!["notes".to_string()],
            },
        };

        let json = serde_json::to_value(&config).unwrap();
        assert_eq!(json["launchAtLogin"], true);
        assert_eq!(json["modules"]["clash"], true);
        assert_eq!(json["modules"]["plugins"][0], "notes");

        let back: AutostartConfig = serde_json::from_value(json).unwrap();
        assert_eq!(back, config);
    }
}
