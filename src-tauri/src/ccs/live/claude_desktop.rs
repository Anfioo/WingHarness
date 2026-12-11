//! Claude Desktop live reader (direct-connection profile).
//!
//! The fixed CC Switch profile in `configLibrary` is the primary source: its
//! gateway base URL, key and first model become a `{ "env": { ... } }` provider
//! row. When that profile has no gateway credentials, the reader falls back to
//! Claude Code's `settings.json`, keeping only the Anthropic connection fields.
//!
//! Claude Desktop is a switch-style app: [`read_live`] is empty and
//! [`read_live_default`] returns at most one provider.

use std::path::Path;

use serde_json::{json, Map, Value};

use crate::ccs::app_type::AppType;
use crate::ccs::paths;
use crate::ccs::project::LiveProvider;
use crate::ccs::provider::Provider;

/// Switch-style app: there is no per-provider list to read.
pub fn read_live() -> Result<Vec<LiveProvider>, String> {
    Ok(Vec::new())
}

/// Reads the live direct-connection configuration as one provider row.
pub fn read_live_default() -> Result<Option<Provider>, String> {
    read_default_at(
        &paths::target_file(AppType::ClaudeDesktop, "profile"),
        &paths::target_file(AppType::Claude, "main"),
    )
}

fn read_default_at(
    profile_file: &Path,
    claude_code_file: &Path,
) -> Result<Option<Provider>, String> {
    if let Some(provider) = read_profile(profile_file)? {
        return Ok(Some(provider));
    }
    read_claude_code_default(claude_code_file)
}

/// Turns the gateway profile into a provider row. A missing profile, or one
/// without gateway credentials, yields `None` so the caller can fall back.
fn read_profile(file: &Path) -> Result<Option<Provider>, String> {
    let text = match std::fs::read_to_string(file) {
        Ok(text) => text,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(e) => return Err(format!("Failed to read {}: {e}", file.display())),
    };
    let value: Value = serde_json::from_str(&text)
        .map_err(|e| format!("Invalid JSON in {}: {e}", file.display()))?;
    if !value.is_object() {
        return Err(format!("{} must contain a JSON object", file.display()));
    }

    let Some(base_url) = non_empty_str(&value, "inferenceGatewayBaseUrl") else {
        return Ok(None);
    };
    let Some(api_key) = non_empty_str(&value, "inferenceGatewayApiKey") else {
        return Ok(None);
    };

    let mut env = Map::new();
    env.insert("ANTHROPIC_BASE_URL".to_string(), json!(base_url));
    env.insert("ANTHROPIC_AUTH_TOKEN".to_string(), json!(api_key));
    if let Some(model) = first_inference_model(&value) {
        env.insert("ANTHROPIC_MODEL".to_string(), json!(model));
    }

    Ok(Some(provider(json!({ "env": Value::Object(env) }))))
}

/// Falls back to Claude Code's current settings, keeping only the Anthropic
/// connection fields. A missing file, or one without such fields, yields `None`.
fn read_claude_code_default(file: &Path) -> Result<Option<Provider>, String> {
    let text = match std::fs::read_to_string(file) {
        Ok(text) => text,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(e) => return Err(format!("Failed to read {}: {e}", file.display())),
    };
    let value: Value = serde_json::from_str(&text)
        .map_err(|e| format!("Invalid JSON in {}: {e}", file.display()))?;

    let mut env = Map::new();
    if let Some(live_env) = value.get("env").and_then(Value::as_object) {
        for (key, entry) in live_env {
            if key.starts_with("ANTHROPIC_") {
                env.insert(key.clone(), entry.clone());
            }
        }
    }
    if env.is_empty() {
        return Ok(None);
    }

    Ok(Some(provider(json!({ "env": Value::Object(env) }))))
}

/// First `inferenceModels` entry, which may be a plain string or an object with
/// a `name`.
fn first_inference_model(profile: &Value) -> Option<&str> {
    profile
        .get("inferenceModels")
        .and_then(Value::as_array)?
        .iter()
        .find_map(|item| {
            item.as_str()
                .or_else(|| item.get("name").and_then(Value::as_str))
        })
        .map(str::trim)
        .filter(|value| !value.is_empty())
}

fn non_empty_str<'a>(value: &'a Value, key: &str) -> Option<&'a str> {
    value
        .get(key)
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|value| !value.is_empty())
}

fn provider(settings_config: Value) -> Provider {
    let mut provider = Provider::new("default".into(), "default".into(), settings_config);
    provider.category = Some("custom".into());
    provider
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn temp_file(name: &str) -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "ccs-claude-desktop-live-{}-{name}",
            std::process::id()
        ));
        std::fs::create_dir_all(&dir).unwrap();
        dir.join("source.json")
    }

    fn write(file: &Path, value: &Value) {
        std::fs::write(file, serde_json::to_string_pretty(value).unwrap()).unwrap();
    }

    #[test]
    fn reads_gateway_profile_as_env() {
        let profile = temp_file("profile");
        let claude = temp_file("claude-missing");
        let _ = std::fs::remove_file(&claude);
        write(
            &profile,
            &json!({
                "inferenceGatewayBaseUrl": "https://gateway.example.com",
                "inferenceGatewayApiKey": "tok",
                "inferenceModels": [
                    { "name": "claude-sonnet-4-5" },
                    { "name": "claude-haiku-4-5" }
                ],
                "keep": true
            }),
        );

        let provider = read_default_at(&profile, &claude).unwrap().unwrap();
        assert_eq!(
            provider.settings_config,
            json!({
                "env": {
                    "ANTHROPIC_BASE_URL": "https://gateway.example.com",
                    "ANTHROPIC_AUTH_TOKEN": "tok",
                    "ANTHROPIC_MODEL": "claude-sonnet-4-5"
                }
            })
        );
        std::fs::remove_file(&profile).unwrap();
    }

    #[test]
    fn reads_plain_string_model_and_omits_missing_model() {
        let profile = temp_file("models");
        let claude = temp_file("claude-missing-2");
        let _ = std::fs::remove_file(&claude);

        write(
            &profile,
            &json!({
                "inferenceGatewayBaseUrl": "https://x",
                "inferenceGatewayApiKey": "tok",
                "inferenceModels": ["claude-opus-4-5"]
            }),
        );
        let provider = read_default_at(&profile, &claude).unwrap().unwrap();
        assert_eq!(
            provider.settings_config["env"]["ANTHROPIC_MODEL"],
            json!("claude-opus-4-5")
        );

        write(
            &profile,
            &json!({
                "inferenceGatewayBaseUrl": "https://x",
                "inferenceGatewayApiKey": "tok"
            }),
        );
        let provider = read_default_at(&profile, &claude).unwrap().unwrap();
        assert!(provider.settings_config["env"]
            .get("ANTHROPIC_MODEL")
            .is_none());
        std::fs::remove_file(&profile).unwrap();
    }

    #[test]
    fn profile_without_credentials_falls_back_to_claude_code() {
        let profile = temp_file("profile-empty");
        let claude = temp_file("claude");
        write(&profile, &json!({ "autoMode": true }));
        write(
            &claude,
            &json!({
                "env": {
                    "ANTHROPIC_BASE_URL": "https://claude-code.example.com",
                    "ANTHROPIC_AUTH_TOKEN": "cc-token",
                    "DISABLE_TELEMETRY": "1",
                    "AWS_REGION": "us-east-1"
                },
                "hooks": { "keep": true }
            }),
        );

        let provider = read_default_at(&profile, &claude).unwrap().unwrap();
        assert_eq!(
            provider.settings_config,
            json!({
                "env": {
                    "ANTHROPIC_BASE_URL": "https://claude-code.example.com",
                    "ANTHROPIC_AUTH_TOKEN": "cc-token"
                }
            })
        );
        std::fs::remove_file(&profile).unwrap();
        std::fs::remove_file(&claude).unwrap();
    }

    #[test]
    fn no_profile_and_no_claude_code_reads_as_none() {
        let profile = temp_file("missing-profile");
        let claude = temp_file("missing-claude");
        let _ = std::fs::remove_file(&profile);
        let _ = std::fs::remove_file(&claude);
        assert!(read_default_at(&profile, &claude).unwrap().is_none());
    }

    #[test]
    fn claude_code_without_anthropic_fields_reads_as_none() {
        let profile = temp_file("missing-profile-2");
        let claude = temp_file("claude-no-anthropic");
        let _ = std::fs::remove_file(&profile);
        write(
            &claude,
            &json!({ "env": { "DISABLE_TELEMETRY": "1" }, "hooks": {} }),
        );
        assert!(read_default_at(&profile, &claude).unwrap().is_none());
        std::fs::remove_file(&claude).unwrap();
    }

    #[test]
    fn malformed_profile_is_an_error() {
        let profile = temp_file("malformed");
        let claude = temp_file("claude-missing-3");
        let _ = std::fs::remove_file(&claude);
        std::fs::write(&profile, "{not json").unwrap();
        assert!(read_default_at(&profile, &claude).is_err());
        std::fs::remove_file(&profile).unwrap();
    }

    #[test]
    fn malformed_claude_code_file_is_an_error() {
        let profile = temp_file("missing-profile-3");
        let claude = temp_file("claude-malformed");
        let _ = std::fs::remove_file(&profile);
        std::fs::write(&claude, "{not json").unwrap();
        assert!(read_default_at(&profile, &claude).is_err());
        std::fs::remove_file(&claude).unwrap();
    }

    #[test]
    fn read_live_is_empty_for_switch_style_apps() {
        assert!(read_live().unwrap().is_empty());
    }
}
