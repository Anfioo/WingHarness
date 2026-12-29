//! Gemini CLI live reader (`~/.gemini/.env` + `~/.gemini/settings.json`).
//!
//! Gemini is a switch-style app: [`read_live`] is empty and [`read_live_default`]
//! merges the two live files into one `{ env, config }` provider row. A missing file
//! is treated as empty; malformed JSON is an error.

use std::collections::BTreeMap;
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
        &paths::target_file(AppType::Gemini, "env"),
        &paths::target_file(AppType::Gemini, "settings"),
    )
}

fn read_default_at(env_file: &Path, settings_file: &Path) -> Result<Option<Provider>, String> {
    let env_text = read_optional(env_file)?;
    let settings_text = read_optional(settings_file)?;
    if env_text.is_none() && settings_text.is_none() {
        return Ok(None);
    }

    let env = env_text.map(|text| parse_env(&text)).unwrap_or_default();
    let config: Value = match settings_text {
        Some(text) if !text.trim().is_empty() => serde_json::from_str(&text)
            .map_err(|e| format!("Invalid JSON in {}: {e}", settings_file.display()))?,
        _ => json!({}),
    };
    if !config.is_object() {
        return Err(format!(
            "{} must contain a JSON object",
            settings_file.display()
        ));
    }

    // A live configuration without an API key is the Google login, not a
    // third-party provider; the projector then writes `oauth-personal`.
    let official = !env.contains_key("GEMINI_API_KEY") && !env.contains_key("GOOGLE_API_KEY");
    let env_value = Value::Object(
        env.into_iter()
            .map(|(key, value)| (key, Value::String(value)))
            .collect(),
    );
    let mut provider = Provider::new(
        "default".into(),
        "default".into(),
        json!({ "env": env_value, "config": config }),
    );
    provider.category = Some(if official { "official" } else { "custom" }.to_string());
    Ok(Some(provider))
}

fn read_optional(file: &Path) -> Result<Option<String>, String> {
    match std::fs::read_to_string(file) {
        Ok(text) => Ok(Some(text)),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(format!("Failed to read {}: {e}", file.display())),
    }
}

/// Parses a dotenv file leniently: invalid lines are skipped, `export KEY=VALUE` is
/// read as `KEY=VALUE`, and quotes are stripped the way dotenv reads them.
fn parse_env(text: &str) -> BTreeMap<String, String> {
    let mut map = BTreeMap::new();
    for raw in text.lines() {
        let line = raw.trim();
        if line.is_empty() || line.starts_with('#') {
            continue;
        }
        let line = line.strip_prefix("export ").unwrap_or(line).trim();
        let Some((key, value)) = line.split_once('=') else {
            continue;
        };
        let key = key.trim();
        if key.is_empty() || !key.chars().all(|c| c.is_alphanumeric() || c == '_') {
            continue;
        }
        map.insert(key.to_string(), env_value(value));
    }
    map
}

/// Returns the value dotenv reads from the text after `=`.
fn env_value(raw: &str) -> String {
    let value = raw.trim();
    for quote in ['"', '\'', '`'] {
        if let Some(rest) = value.strip_prefix(quote) {
            return match rest.find(quote) {
                Some(end) => rest[..end].to_string(),
                None => rest.to_string(),
            };
        }
    }
    value
        .split('#')
        .next()
        .unwrap_or_default()
        .trim()
        .to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_dir() -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!("ccs-live-gemini-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn missing_files_read_as_none() {
        let dir = temp_dir();
        let env = dir.join("none.env");
        let settings = dir.join("none-settings.json");
        let _ = std::fs::remove_file(&env);
        let _ = std::fs::remove_file(&settings);
        assert!(read_default_at(&env, &settings).unwrap().is_none());
    }

    #[test]
    fn merges_env_and_settings() {
        let dir = temp_dir();
        let env = dir.join(".env");
        let settings = dir.join("settings.json");
        std::fs::write(
            &env,
            "# comment\nexport GOOGLE_GEMINI_BASE_URL=\"https://x\"\nGEMINI_API_KEY=key\nGEMINI_SANDBOX=docker\n",
        )
        .unwrap();
        std::fs::write(
            &settings,
            r#"{"model":{"name":"gemini-2"},"mcpServers":{}}"#,
        )
        .unwrap();
        let provider = read_default_at(&env, &settings).unwrap().unwrap();
        assert_eq!(provider.id, "default");
        assert_eq!(
            provider.settings_config["env"]["GOOGLE_GEMINI_BASE_URL"],
            "https://x"
        );
        assert_eq!(provider.settings_config["env"]["GEMINI_SANDBOX"], "docker");
        assert_eq!(
            provider.settings_config["config"]["model"]["name"],
            "gemini-2"
        );
        assert_eq!(provider.category.as_deref(), Some("custom"));
        std::fs::remove_file(&env).unwrap();
        std::fs::remove_file(&settings).unwrap();
    }

    #[test]
    fn missing_api_key_is_official() {
        let dir = temp_dir();
        let env = dir.join("official.env");
        let settings = dir.join("official-settings.json");
        std::fs::write(&env, "GOOGLE_CLOUD_PROJECT=p\n").unwrap();
        let _ = std::fs::remove_file(&settings);
        let provider = read_default_at(&env, &settings).unwrap().unwrap();
        assert_eq!(provider.category.as_deref(), Some("official"));
        std::fs::remove_file(&env).unwrap();
    }

    #[test]
    fn invalid_settings_json_is_an_error() {
        let dir = temp_dir();
        let env = dir.join("bad.env");
        let settings = dir.join("bad-settings.json");
        let _ = std::fs::remove_file(&env);
        std::fs::write(&settings, "{not json").unwrap();
        assert!(read_default_at(&env, &settings).is_err());
        std::fs::remove_file(&settings).unwrap();
    }

    #[test]
    fn parses_quotes_and_inline_comments() {
        let map = parse_env("A=\"a b\"\nB='c#d'\nC=plain # trailing\nD=1\n");
        assert_eq!(map["A"], "a b");
        assert_eq!(map["B"], "c#d");
        assert_eq!(map["C"], "plain");
        assert_eq!(map["D"], "1");
    }

    #[test]
    fn read_live_is_empty_for_switch_style_apps() {
        assert!(read_live().unwrap().is_empty());
    }
}
