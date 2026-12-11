//! Claude Desktop direct-connection profile projector.
//!
//! Claude Desktop reads third-party gateway profiles from
//! `<configLibrary>/<PROFILE_ID>.json`. This module only implements the direct
//! connection mode: the provider's Anthropic base URL and bearer token are written
//! into that profile, with an optional model list. Gateway routing, model
//! remapping and accounts are out of scope.
//!
//! The switch engine removes the previous provider's floor paths
//! ([`is_floor_path`]) before applying the new projection, so settings the user
//! changed in the profile itself survive a provider switch.

use std::path::{Path, PathBuf};

use serde_json::{json, Map, Value};

use crate::ccs::app_type::AppType;
use crate::ccs::patch::PatchOp;
use crate::ccs::paths;
use crate::ccs::provider::Provider;

/// Profile id shared with the official cc-switch, so Claude Desktop recognizes
/// the profile.
pub const PROFILE_ID: &str = paths::CLAUDE_DESKTOP_PROFILE_ID;
/// Display name registered in `configLibrary/_meta.json`.
pub const PROFILE_NAME: &str = "CC Switch";

/// Profile keys owned by the provider. They are cleared on every switch and
/// rewritten from the selected provider; anything else in the profile is the
/// user's.
const FLOOR_KEYS: &[&str] = &[
    "coworkEgressAllowedHosts",
    "disableDeploymentModeChooser",
    "inferenceGatewayApiKey",
    "inferenceGatewayAuthScheme",
    "inferenceGatewayBaseUrl",
    "inferenceProvider",
    "inferenceModels",
];

/// Whether a key path in the profile belongs to the provider.
pub fn is_floor_path(path: &[String]) -> bool {
    matches!(path, [key] if FLOOR_KEYS.contains(&key.as_str()))
}

/// Projects a provider row into profile operations.
pub fn project(provider: &Provider) -> Result<Vec<PatchOp>, String> {
    let profile = direct_profile(provider)?;
    let mut ops = Vec::new();
    if let Some(fields) = profile.as_object() {
        for (key, value) in fields {
            ops.push(PatchOp::set(&[key.as_str()], value.clone()));
        }
    }
    Ok(ops)
}

/// Switch-style app: there is no per-provider node to clean up.
pub fn remove_provider(_provider_id: &str) -> Result<(), String> {
    Ok(())
}

/// Registers the profile in `configLibrary/_meta.json` after the switch engine
/// wrote the target files.
pub fn post_apply(_provider: &Provider) -> Result<(), String> {
    update_meta_file(&meta_file())
}

/// `configLibrary/_meta.json`, next to the profile file.
fn meta_file() -> PathBuf {
    paths::target_file(AppType::ClaudeDesktop, "profile").with_file_name("_meta.json")
}

/// Builds the direct gateway profile from the provider's `env`.
fn direct_profile(provider: &Provider) -> Result<Value, String> {
    let env = provider
        .settings_config
        .get("env")
        .and_then(Value::as_object)
        .ok_or_else(|| "Claude Desktop direct provider is missing env configuration".to_string())?;

    let base_url = required_env(env, "ANTHROPIC_BASE_URL")?;
    let api_key = required_env(env, "ANTHROPIC_AUTH_TOKEN")?;

    let mut profile = json!({
        "coworkEgressAllowedHosts": ["*"],
        "disableDeploymentModeChooser": true,
        "inferenceGatewayApiKey": api_key,
        "inferenceGatewayAuthScheme": "bearer",
        "inferenceGatewayBaseUrl": base_url,
        "inferenceProvider": "gateway",
    });

    if let Some(model) = direct_model(env) {
        profile["inferenceModels"] = json!([{ "name": model }]);
    }

    Ok(profile)
}

/// Reads a required, non-empty string from `env`.
fn required_env<'a>(env: &'a Map<String, Value>, key: &str) -> Result<&'a str, String> {
    env.get(key)
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .ok_or_else(|| format!("Claude Desktop direct provider is missing {key}"))
}

/// `ANTHROPIC_MODEL` is only written when Desktop accepts the name; otherwise
/// Desktop discovers models on its own.
fn direct_model(env: &Map<String, Value>) -> Option<&str> {
    let model = env
        .get("ANTHROPIC_MODEL")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|value| !value.is_empty())?;
    let normalized = model.to_ascii_lowercase();
    (normalized.starts_with("claude-") || normalized.starts_with("anthropic/claude-"))
        .then_some(model)
}

/// Updates `entries` in place and points `appliedId` at the profile. Other
/// entries, their order and their extra fields are left alone. A malformed file
/// is an error and is never overwritten.
fn update_meta_file(path: &Path) -> Result<(), String> {
    let mut doc = match std::fs::read_to_string(path) {
        Ok(text) => serde_json::from_str::<Value>(&text)
            .map_err(|e| format!("Invalid JSON in {}: {e}", path.display()))?,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => json!({}),
        Err(e) => return Err(format!("Failed to read {}: {e}", path.display())),
    };

    let obj = doc
        .as_object_mut()
        .ok_or_else(|| format!("{} must contain a JSON object", path.display()))?;

    let entries = obj
        .entry("entries")
        .or_insert_with(|| Value::Array(Vec::new()))
        .as_array_mut()
        .ok_or_else(|| format!("`entries` in {} must be an array", path.display()))?;

    let ours = entries
        .iter()
        .position(|entry| entry.get("id").and_then(Value::as_str) == Some(PROFILE_ID));
    match ours {
        Some(index) => match entries[index].as_object_mut() {
            Some(entry) => {
                entry.insert("name".to_string(), json!(PROFILE_NAME));
            }
            None => entries[index] = json!({ "id": PROFILE_ID, "name": PROFILE_NAME }),
        },
        None => entries.push(json!({ "id": PROFILE_ID, "name": PROFILE_NAME })),
    }

    obj.insert("appliedId".to_string(), json!(PROFILE_ID));

    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent)
            .map_err(|e| format!("Failed to create {}: {e}", parent.display()))?;
    }
    let content =
        serde_json::to_string_pretty(&doc).map_err(|e| format!("Failed to serialize JSON: {e}"))?;
    crate::ccs::switch::atomic_write(path, &content)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn provider(settings: Value) -> Provider {
        Provider::new("p1".into(), "T".into(), settings)
    }

    fn temp_file(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "ccs-claude-desktop-project-{}-{name}",
            std::process::id()
        ));
        std::fs::create_dir_all(&dir).unwrap();
        dir.join("_meta.json")
    }

    #[test]
    fn projects_direct_gateway_profile() {
        let ops = project(&provider(json!({
            "env": {
                "ANTHROPIC_BASE_URL": "https://gateway.example.com",
                "ANTHROPIC_AUTH_TOKEN": "tok",
                "ANTHROPIC_MODEL": "not-a-claude-model"
            }
        })))
        .unwrap();

        let mut values = std::collections::HashMap::new();
        for op in &ops {
            if let PatchOp::Set { path, value } = op {
                assert_eq!(path.len(), 1);
                values.insert(path[0].clone(), value.clone());
            }
        }

        assert_eq!(values["coworkEgressAllowedHosts"], json!(["*"]));
        assert_eq!(values["disableDeploymentModeChooser"], json!(true));
        assert_eq!(values["inferenceGatewayApiKey"], json!("tok"));
        assert_eq!(values["inferenceGatewayAuthScheme"], json!("bearer"));
        assert_eq!(
            values["inferenceGatewayBaseUrl"],
            json!("https://gateway.example.com")
        );
        assert_eq!(values["inferenceProvider"], json!("gateway"));
        // A model Desktop does not accept is omitted; Desktop discovers its own.
        assert!(!values.contains_key("inferenceModels"));
        assert_eq!(ops.len(), 6);
    }

    #[test]
    fn writes_claude_models_only() {
        for model in ["claude-sonnet-4-5", "anthropic/claude-opus-4-5"] {
            let profile = direct_profile(&provider(json!({
                "env": {
                    "ANTHROPIC_BASE_URL": "https://x",
                    "ANTHROPIC_AUTH_TOKEN": "tok",
                    "ANTHROPIC_MODEL": model
                }
            })))
            .unwrap();
            assert_eq!(
                profile["inferenceModels"],
                json!([{ "name": model }]),
                "{model}"
            );
        }
    }

    #[test]
    fn empty_model_is_omitted() {
        let profile = direct_profile(&provider(json!({
            "env": {
                "ANTHROPIC_BASE_URL": "https://x",
                "ANTHROPIC_AUTH_TOKEN": "tok",
                "ANTHROPIC_MODEL": "  "
            }
        })))
        .unwrap();
        assert!(profile.get("inferenceModels").is_none());
    }

    #[test]
    fn missing_credentials_are_english_errors() {
        for settings in [
            json!({}),
            json!({ "env": {} }),
            json!({ "env": { "ANTHROPIC_AUTH_TOKEN": "tok" } }),
            json!({ "env": { "ANTHROPIC_BASE_URL": "https://x" } }),
            json!({ "env": { "ANTHROPIC_BASE_URL": " ", "ANTHROPIC_AUTH_TOKEN": "tok" } }),
        ] {
            let err = project(&provider(settings)).unwrap_err();
            assert!(err.is_ascii(), "non-English error: {err}");
        }
    }

    #[test]
    fn floor_covers_provider_keys_only() {
        for key in FLOOR_KEYS {
            assert!(is_floor_path(&[key.to_string()]), "{key}");
        }
        assert!(!is_floor_path(&["autoMode".to_string()]));
        assert!(!is_floor_path(&[
            "inferenceModels".to_string(),
            "name".to_string()
        ]));
        assert!(!is_floor_path(&[]));
    }

    #[test]
    fn meta_file_is_created_when_missing() {
        let file = temp_file("create");
        let _ = std::fs::remove_file(&file);

        update_meta_file(&file).unwrap();

        let meta: Value = serde_json::from_str(&std::fs::read_to_string(&file).unwrap()).unwrap();
        assert_eq!(meta["appliedId"], json!(PROFILE_ID));
        assert_eq!(
            meta["entries"],
            json!([{ "id": PROFILE_ID, "name": PROFILE_NAME }])
        );
        std::fs::remove_file(&file).unwrap();
    }

    #[test]
    fn meta_file_updates_in_place_and_keeps_other_entries() {
        let file = temp_file("merge");
        let existing = json!({
            "entries": [
                { "id": "other", "name": "Other", "extra": true },
                { "id": PROFILE_ID, "name": "Old name", "extra": 1 },
                { "id": "third", "name": "Third" }
            ],
            "appliedId": "other"
        });
        std::fs::write(&file, serde_json::to_string_pretty(&existing).unwrap()).unwrap();

        update_meta_file(&file).unwrap();

        let meta: Value = serde_json::from_str(&std::fs::read_to_string(&file).unwrap()).unwrap();
        let entries = meta["entries"].as_array().unwrap();
        assert_eq!(entries.len(), 3, "entries must not be duplicated");
        assert_eq!(entries[0]["id"], json!("other"));
        assert_eq!(entries[0]["extra"], json!(true));
        assert_eq!(entries[1]["id"], json!(PROFILE_ID));
        assert_eq!(entries[1]["name"], json!(PROFILE_NAME));
        assert_eq!(entries[1]["extra"], json!(1));
        assert_eq!(entries[2]["id"], json!("third"));
        assert_eq!(meta["appliedId"], json!(PROFILE_ID));
        std::fs::remove_file(&file).unwrap();
    }

    #[test]
    fn malformed_meta_file_is_not_overwritten() {
        let file = temp_file("malformed");
        std::fs::write(&file, "{not json").unwrap();

        let err = update_meta_file(&file).unwrap_err();
        assert!(err.contains("Invalid JSON"), "{err}");
        assert_eq!(std::fs::read_to_string(&file).unwrap(), "{not json");
        std::fs::remove_file(&file).unwrap();
    }

    #[test]
    fn non_array_entries_are_an_error() {
        let file = temp_file("entries");
        std::fs::write(&file, r#"{"entries": {}}"#).unwrap();

        let err = update_meta_file(&file).unwrap_err();
        assert!(err.contains("must be an array"), "{err}");
        std::fs::remove_file(&file).unwrap();
    }

    #[test]
    fn remove_provider_is_a_no_op() {
        assert!(remove_provider("p1").is_ok());
    }
}
