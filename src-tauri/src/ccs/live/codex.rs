//! Codex live reader (`~/.codex/config.toml` + `~/.codex/auth.json`).
//!
//! Codex is a switch-style app: [`read_live`] is empty and [`read_live_default`]
//! returns the current configuration as one `{ config, auth }` provider row. Missing
//! files are treated as empty; malformed files are errors.

use std::path::Path;

use serde_json::{json, Value};

use crate::ccs::app_type::AppType;
use crate::ccs::paths;
use crate::ccs::project::LiveProvider;
use crate::ccs::provider::Provider;

/// Switch-style app: there is no per-provider list to read.
pub fn read_live() -> Result<Vec<LiveProvider>, String> {
    Ok(Vec::new())
}

/// Reads the current live configuration as one provider row.
pub fn read_live_default() -> Result<Option<Provider>, String> {
    read_default_at(
        &paths::target_file(AppType::Codex, "main"),
        &paths::target_file(AppType::Codex, "auth"),
    )
}

fn read_default_at(config_file: &Path, auth_file: &Path) -> Result<Option<Provider>, String> {
    let config_text = read_optional(config_file)?;
    let auth_text = read_optional(auth_file)?;
    if config_text.is_none() && auth_text.is_none() {
        return Ok(None);
    }

    let config = config_text.unwrap_or_default();
    if !config.trim().is_empty() {
        config
            .parse::<toml_edit::DocumentMut>()
            .map_err(|e| format!("Invalid TOML in {}: {e}", config_file.display()))?;
    }

    let auth: Value = match auth_text {
        Some(text) if !text.trim().is_empty() => serde_json::from_str(&text)
            .map_err(|e| format!("Invalid JSON in {}: {e}", auth_file.display()))?,
        _ => json!({}),
    };
    if !auth.is_object() {
        return Err(format!(
            "{} must contain a JSON object",
            auth_file.display()
        ));
    }

    // The live row is official when it carries a login but no third-party key.
    let category = if has_login_material(&auth) && !has_provider_key(&auth, &config) {
        "official"
    } else {
        "custom"
    };
    let mut provider = Provider::new(
        "default".into(),
        "default".into(),
        json!({ "config": config, "auth": auth }),
    );
    provider.category = Some(category.to_string());
    Ok(Some(provider))
}

fn read_optional(file: &Path) -> Result<Option<String>, String> {
    match std::fs::read_to_string(file) {
        Ok(text) => Ok(Some(text)),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(format!("Failed to read {}: {e}", file.display())),
    }
}

/// Whether `auth.json` holds anything other than a placeholder.
fn has_login_material(auth: &Value) -> bool {
    auth.as_object()
        .map(|object| {
            object.iter().any(|(key, value)| {
                if key == "auth_mode" {
                    return false;
                }
                match value {
                    Value::Null => false,
                    Value::String(text) => !text.trim().is_empty(),
                    Value::Array(items) => !items.is_empty(),
                    Value::Object(map) => !map.is_empty(),
                    Value::Bool(flag) => *flag,
                    Value::Number(_) => true,
                }
            })
        })
        .unwrap_or(false)
}

/// Whether the row carries a third-party API key (auth or route table).
fn has_provider_key(auth: &Value, config_text: &str) -> bool {
    let auth_key = auth
        .get("OPENAI_API_KEY")
        .and_then(Value::as_str)
        .map(str::trim)
        .is_some_and(|key| !key.is_empty());
    auth_key || config_bearer_token(config_text).is_some()
}

fn config_bearer_token(config_text: &str) -> Option<String> {
    let doc: toml_edit::DocumentMut = config_text.parse().ok()?;
    let token = doc
        .get("model_providers")?
        .as_table_like()?
        .get("custom")?
        .as_table_like()?
        .get("experimental_bearer_token")?
        .as_str()?
        .trim();
    (!token.is_empty()).then(|| token.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn temp_dir() -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!("ccs-live-codex-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn missing_files_read_as_none() {
        let dir = temp_dir();
        let config = dir.join("none-config.toml");
        let auth = dir.join("none-auth.json");
        let _ = std::fs::remove_file(&config);
        let _ = std::fs::remove_file(&auth);
        assert!(read_default_at(&config, &auth).unwrap().is_none());
    }

    #[test]
    fn reads_config_and_auth() {
        let dir = temp_dir();
        let config = dir.join("config.toml");
        let auth = dir.join("auth.json");
        std::fs::write(&config, "model = \"gpt-5\"\n").unwrap();
        std::fs::write(&auth, "{\"OPENAI_API_KEY\":\"sk-x\"}").unwrap();
        let provider = read_default_at(&config, &auth).unwrap().unwrap();
        assert_eq!(provider.id, "default");
        assert_eq!(provider.settings_config["config"], "model = \"gpt-5\"\n");
        assert_eq!(provider.settings_config["auth"]["OPENAI_API_KEY"], "sk-x");
        assert_eq!(provider.category.as_deref(), Some("custom"));
        std::fs::remove_file(&config).unwrap();
        std::fs::remove_file(&auth).unwrap();
    }

    #[test]
    fn login_without_key_is_official() {
        let dir = temp_dir();
        let config = dir.join("official-config.toml");
        let auth = dir.join("official-auth.json");
        std::fs::write(&config, "model = \"gpt-5\"\n").unwrap();
        std::fs::write(
            &auth,
            json!({ "tokens": { "access_token": "x" } }).to_string(),
        )
        .unwrap();
        let provider = read_default_at(&config, &auth).unwrap().unwrap();
        assert_eq!(provider.category.as_deref(), Some("official"));
        std::fs::remove_file(&config).unwrap();
        std::fs::remove_file(&auth).unwrap();
    }

    #[test]
    fn invalid_auth_json_is_an_error() {
        let dir = temp_dir();
        let config = dir.join("bad-config.toml");
        let auth = dir.join("bad-auth.json");
        std::fs::write(&config, "").unwrap();
        std::fs::write(&auth, "{not json").unwrap();
        assert!(read_default_at(&config, &auth).is_err());
        std::fs::remove_file(&config).unwrap();
        std::fs::remove_file(&auth).unwrap();
    }

    #[test]
    fn invalid_config_toml_is_an_error() {
        let dir = temp_dir();
        let config = dir.join("invalid-config.toml");
        let auth = dir.join("invalid-auth.json");
        std::fs::write(&config, "model = [").unwrap();
        std::fs::write(&auth, "{}").unwrap();
        assert!(read_default_at(&config, &auth).is_err());
        std::fs::remove_file(&config).unwrap();
        std::fs::remove_file(&auth).unwrap();
    }

    #[test]
    fn read_live_is_empty_for_switch_style_apps() {
        assert!(read_live().unwrap().is_empty());
    }
}
