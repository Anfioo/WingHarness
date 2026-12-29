//! Grok Build live reader (`~/.grok/config.toml`).
//!
//! Grok is a switch-style app: [`read_live`] is empty and [`read_live_default`]
//! returns the current `config.toml` text as one `{ config }` provider row. A missing
//! file means there is nothing to import; invalid TOML is an error.
//!
//! A configuration without any `[model.*]` table is Grok's built-in xAI login, so the
//! imported row is marked official.

use std::path::Path;

use serde_json::json;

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
    read_default_at(&paths::target_file(AppType::GrokBuild, "main"))
}

fn read_default_at(file: &Path) -> Result<Option<Provider>, String> {
    let text = match std::fs::read_to_string(file) {
        Ok(text) => text,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(e) => return Err(format!("Failed to read {}: {e}", file.display())),
    };
    let doc = text
        .parse::<toml_edit::DocumentMut>()
        .map_err(|e| format!("Invalid TOML in {}: {e}", file.display()))?;

    let has_model_table = doc
        .get("model")
        .and_then(|item| item.as_table_like())
        .map(|tables| tables.iter().any(|(_, item)| item.is_table_like()))
        .unwrap_or(false);

    let mut provider = Provider::new(
        "default".into(),
        "default".into(),
        json!({ "config": text }),
    );
    provider.category = Some(
        if has_model_table {
            "custom"
        } else {
            "official"
        }
        .to_string(),
    );
    Ok(Some(provider))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_file(name: &str) -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!("ccs-live-grok-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        dir.join(name)
    }

    #[test]
    fn missing_file_reads_as_none() {
        let file = temp_file("missing.toml");
        let _ = std::fs::remove_file(&file);
        assert!(read_default_at(&file).unwrap().is_none());
    }

    #[test]
    fn reads_config_text_and_detects_custom() {
        let file = temp_file("config.toml");
        let text = "[models]\ndefault = \"m1\"\n\n[model.\"m1\"]\nbase_url = \"https://x\"\n";
        std::fs::write(&file, text).unwrap();
        let provider = read_default_at(&file).unwrap().unwrap();
        assert_eq!(provider.id, "default");
        assert_eq!(provider.settings_config["config"], text);
        assert_eq!(provider.category.as_deref(), Some("custom"));
        std::fs::remove_file(&file).unwrap();
    }

    #[test]
    fn config_without_model_table_is_official() {
        let file = temp_file("official.toml");
        std::fs::write(&file, "[models]\ndefault = \"grok-4.5\"\n").unwrap();
        let provider = read_default_at(&file).unwrap().unwrap();
        assert_eq!(provider.category.as_deref(), Some("official"));
        std::fs::remove_file(&file).unwrap();
    }

    #[test]
    fn invalid_toml_is_an_error() {
        let file = temp_file("invalid.toml");
        std::fs::write(&file, "model = [").unwrap();
        assert!(read_default_at(&file).is_err());
        std::fs::remove_file(&file).unwrap();
    }

    #[test]
    fn read_live_is_empty_for_switch_style_apps() {
        assert!(read_live().unwrap().is_empty());
    }
}
