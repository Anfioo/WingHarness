//! Claude Code live reader (`~/.claude/settings.json`).
//!
//! Claude is a switch-style app: only one provider is live at a time, so
//! [`read_live`] returns an empty list and [`read_live_default`] returns the current
//! `settings.json` as a single provider row. A missing file means there is nothing
//! to import; a malformed file is an error.

use std::path::Path;

use serde_json::Value;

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
    read_default_at(&paths::target_file(AppType::Claude, "main"))
}

fn read_default_at(file: &Path) -> Result<Option<Provider>, String> {
    let text = match std::fs::read_to_string(file) {
        Ok(text) => text,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(e) => return Err(format!("Failed to read {}: {e}", file.display())),
    };
    let value: Value = serde_json::from_str(&text)
        .map_err(|e| format!("Invalid JSON in {}: {e}", file.display()))?;
    if !value.is_object() {
        return Err(format!(
            "{} must contain a JSON object",
            file.display()
        ));
    }
    Ok(Some(provider(value)))
}

/// Wraps a live settings value as the `default` provider row.
fn provider(settings: Value) -> Provider {
    let mut provider = Provider::new("default".into(), "default".into(), settings);
    provider.category = Some("custom".into());
    provider
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn temp_file(name: &str) -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!("ccs-live-claude-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        dir.join(name)
    }

    #[test]
    fn missing_file_reads_as_none() {
        let file = temp_file("missing.json");
        let _ = std::fs::remove_file(&file);
        assert!(read_default_at(&file).unwrap().is_none());
    }

    #[test]
    fn reads_settings_as_default_provider() {
        let file = temp_file("settings.json");
        let live = json!({
            "env": { "ANTHROPIC_BASE_URL": "https://x" },
            "hooks": { "keep": true }
        });
        std::fs::write(&file, serde_json::to_string(&live).unwrap()).unwrap();
        let provider = read_default_at(&file).unwrap().unwrap();
        assert_eq!(provider.id, "default");
        assert_eq!(provider.settings_config, live);
        std::fs::remove_file(&file).unwrap();
    }

    #[test]
    fn invalid_json_is_an_error() {
        let file = temp_file("invalid.json");
        std::fs::write(&file, "{not json").unwrap();
        assert!(read_default_at(&file).is_err());
        std::fs::remove_file(&file).unwrap();
    }

    #[test]
    fn non_object_json_is_an_error() {
        let file = temp_file("array.json");
        std::fs::write(&file, "[]").unwrap();
        assert!(read_default_at(&file).is_err());
        std::fs::remove_file(&file).unwrap();
    }

    #[test]
    fn read_live_is_empty_for_switch_style_apps() {
        assert!(read_live().unwrap().is_empty());
    }
}
