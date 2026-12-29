//! Gemini CLI projector (writes `settings.json` and `.env`).
//!
//! The provider row uses the official shape:
//! ```json
//! {
//!   "env": {
//!     "GOOGLE_GEMINI_BASE_URL": "...",
//!     "GEMINI_API_KEY": "...",
//!     "GEMINI_MODEL": "..."
//!   },
//!   "config": { "model": { "name": "..." } }
//! }
//! ```
//!
//! Only floor environment variables are written to `.env`; the rest of the file
//! (comments, blank lines, user variables) is preserved. In `settings.json` only
//! `model.name` and `security.auth.selectedType` are touched. The selected auth type
//! comes from the provider category, never from the row: an official row uses Google
//! login, every other row uses an API key.

use serde_json::{json, Value};

use crate::ccs::patch::PatchOp;
use crate::ccs::project::FileTarget;
use crate::ccs::provider::Provider;

/// Fixed floor keys in `.env` (on top of the `GOOGLE_` prefix).
const FLOOR_ENV_KEYS: &[&str] = &[
    "GEMINI_API_KEY",
    "GEMINI_MODEL",
    "GEMINI_API_KEY_AUTH_MECHANISM",
    "GEMINI_CLI_CUSTOM_HEADERS",
    "GEMINI_DEFAULT_AUTH_TYPE",
    "GEMINI_CLI_USE_COMPUTE_ADC",
    "CODE_ASSIST_ENDPOINT",
    "CODE_ASSIST_API_VERSION",
];

/// Google login selected type.
const SELECTED_TYPE_OAUTH: &str = "oauth-personal";
/// API key selected type.
const SELECTED_TYPE_API_KEY: &str = "gemini-api-key";

/// Whether an `.env` key is a floor key.
///
/// `GEMINI_*` is deliberately not matched by prefix: the same prefix holds
/// provider-independent settings such as `GEMINI_SANDBOX` and `GEMINI_CLI_HOME`.
fn is_floor_env(key: &str) -> bool {
    key.starts_with("GOOGLE_") || FLOOR_ENV_KEYS.contains(&key)
}

/// Whether a key path in `settings.json` is a floor path.
fn is_floor_settings(path: &[String]) -> bool {
    matches!(path, [model, name] if model == "model" && name == "name")
        || matches!(path, [security, auth, selected] if
            security == "security" && auth == "auth" && selected == "selectedType")
}

/// Whether a key path in a target file is owned by the provider.
pub fn is_floor_path(target_key: &str, path: &[String]) -> bool {
    match target_key {
        "env" => path.len() == 1 && is_floor_env(&path[0]),
        "settings" => is_floor_settings(path),
        _ => false,
    }
}

/// Projects a provider into the two target files.
pub fn project(provider: &Provider) -> Result<Vec<FileTarget>, String> {
    let config = &provider.settings_config;
    let mut env_ops = Vec::new();
    let mut settings_ops = Vec::new();

    // Only floor variables go to `.env`; the row may also carry user variables
    // imported from live, and those belong to the user.
    if let Some(env) = config.get("env").and_then(Value::as_object) {
        for (key, value) in env {
            if is_floor_env(key) {
                env_ops.push(PatchOp::set(&[key], value.clone()));
            }
        }
    }

    // `model.name` comes from the settings fragment. Legacy rows kept it at the
    // top level, so fall back to that shape.
    if let Some(name) = config
        .pointer("/config/model/name")
        .or_else(|| config.pointer("/model/name"))
    {
        settings_ops.push(PatchOp::set(&["model", "name"], name.clone()));
    }

    // The auth type follows the provider category, not the row.
    let selected = if provider.category.as_deref() == Some("official") {
        SELECTED_TYPE_OAUTH
    } else {
        SELECTED_TYPE_API_KEY
    };
    settings_ops.push(PatchOp::set(
        &["security", "auth", "selectedType"],
        json!(selected),
    ));

    Ok(vec![
        FileTarget::new("env", env_ops),
        FileTarget::new("settings", settings_ops),
    ])
}

/// Switch-style apps have no per-provider node to clean up.
pub fn remove_provider(_provider_id: &str) -> Result<(), String> {
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn floor_detection() {
        assert!(is_floor_path("env", &["GEMINI_API_KEY".into()]));
        assert!(is_floor_path("env", &["GOOGLE_GEMINI_BASE_URL".into()]));
        assert!(!is_floor_path("env", &["GEMINI_SANDBOX".into()]));
        assert!(is_floor_path("settings", &["model".into(), "name".into()]));
        assert!(is_floor_path(
            "settings",
            &["security".into(), "auth".into(), "selectedType".into()]
        ));
        // Only `security.auth.selectedType` is floor, not the whole `security` block.
        assert!(!is_floor_path(
            "settings",
            &["security".into(), "auth".into(), "useExternal".into()]
        ));
        assert!(!is_floor_path(
            "settings",
            &["security".into(), "other".into()]
        ));
        assert!(!is_floor_path("settings", &["theme".into(), "dark".into()]));
    }

    #[test]
    fn projects_both_targets() {
        let provider = Provider::new(
            "p1".into(),
            "T".into(),
            json!({
                "env": {
                    "GOOGLE_GEMINI_BASE_URL": "https://x",
                    "GEMINI_API_KEY": "k",
                    "GEMINI_MODEL": "gemini-2",
                    "GEMINI_SANDBOX": "docker"
                },
                "config": { "model": { "name": "gemini-2" } }
            }),
        );
        let targets = project(&provider).unwrap();
        assert_eq!(targets.len(), 2);
        let env = &targets[0];
        assert_eq!(env.key, "env");
        let env_paths: Vec<String> = env.ops.iter().map(|o| o.path().join(".")).collect();
        assert_eq!(env.ops.len(), 3);
        assert!(!env_paths.contains(&"GEMINI_SANDBOX".to_string()));
        let settings = &targets[1];
        assert_eq!(settings.key, "settings");
        let paths: Vec<String> = settings.ops.iter().map(|o| o.path().join(".")).collect();
        assert!(paths.contains(&"model.name".to_string()));
        assert!(paths.contains(&"security.auth.selectedType".to_string()));
    }

    #[test]
    fn official_provider_uses_google_login() {
        let mut provider = Provider::new("p1".into(), "T".into(), json!({ "env": {} }));
        provider.category = Some("official".into());
        let targets = project(&provider).unwrap();
        let settings = &targets[1];
        let selected = settings
            .ops
            .iter()
            .find(|op| op.path() == ["security", "auth", "selectedType"])
            .expect("selected type");
        match selected {
            PatchOp::Set { value, .. } => assert_eq!(value, &json!("oauth-personal")),
            PatchOp::Remove { .. } => panic!("expected a set operation"),
        }
    }

    #[test]
    fn legacy_model_shape_is_still_read() {
        let provider = Provider::new(
            "p1".into(),
            "T".into(),
            json!({ "env": {}, "model": { "name": "gemini-2" }, "authType": "gemini-api-key" }),
        );
        let targets = project(&provider).unwrap();
        let paths: Vec<String> = targets[1].ops.iter().map(|o| o.path().join(".")).collect();
        assert!(paths.contains(&"model.name".to_string()));
    }

    #[test]
    fn remove_provider_is_a_no_op() {
        assert!(remove_provider("p1").is_ok());
    }
}
