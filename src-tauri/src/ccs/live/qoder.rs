//! Qoder CLI live reader (B4).
//!
//! Reads the selected edition's `settings.json.providers` map. Qoder's official
//! account is not a provider node and is never returned here; only the local
//! provider entries are.

use std::path::Path;

use serde_json::Value;

use crate::ccs::app_type::AppType;
use crate::ccs::paths;
use crate::ccs::project::qoder::read_document;
use crate::ccs::project::LiveProvider;
use crate::ccs::provider::Provider;

pub fn read_live() -> Result<Vec<LiveProvider>, String> {
    read_live_at(&paths::target_file(AppType::Qoder, "main"))
}

fn read_live_at(file: &Path) -> Result<Vec<LiveProvider>, String> {
    if !file.exists() {
        return Ok(Vec::new());
    }
    let document = read_document(file)?;
    let Some(providers) = document.get("providers").and_then(Value::as_object) else {
        return Ok(Vec::new());
    };

    let mut live = Vec::new();
    for (id, node) in providers {
        if !node.is_object() {
            continue;
        }
        let name = node
            .get("displayName")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|name| !name.is_empty())
            .unwrap_or(id)
            .to_string();
        live.push(LiveProvider {
            id: id.clone(),
            name,
            settings_config: node.clone(),
            meta: None,
        });
    }
    Ok(live)
}

pub fn read_live_default() -> Result<Option<Provider>, String> {
    Ok(None)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_file(name: &str, contents: &str) -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!("ccs-qd-live-{}-{name}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let file = dir.join("settings.json");
        std::fs::write(&file, contents).unwrap();
        file
    }

    #[test]
    fn reads_provider_nodes_in_order() {
        let file = temp_file(
            "providers",
            r#"{
                // qoder keeps comments here
                "providers": {
                    "example": {"displayName": "Example", "baseUrl": "https://e", "apiKey": "k"},
                    "plain": {"baseUrl": "https://p"},
                    "broken": 42
                },
                "model": {"name": "example/vendor/one"}
            }"#,
        );
        let providers = read_live_at(&file).unwrap();
        assert_eq!(providers.len(), 2);
        assert_eq!(providers[0].id, "example");
        assert_eq!(providers[0].name, "Example");
        assert_eq!(providers[0].settings_config["apiKey"], "k");
        assert_eq!(providers[1].id, "plain");
        // No displayName: the provider id is the name.
        assert_eq!(providers[1].name, "plain");
        let _ = std::fs::remove_dir_all(file.parent().unwrap());
    }

    #[test]
    fn missing_providers_map_is_empty() {
        let file = temp_file("none", r#"{"model": {"name": "auto"}}"#);
        assert!(read_live_at(&file).unwrap().is_empty());
        let _ = std::fs::remove_dir_all(file.parent().unwrap());
    }

    #[test]
    fn missing_file_is_empty() {
        let file = std::env::temp_dir()
            .join("ccs-qd-live-missing")
            .join("settings.json");
        assert!(read_live_at(&file).unwrap().is_empty());
    }

    #[test]
    fn invalid_file_is_an_english_error() {
        let file = temp_file("invalid", "{broken");
        let error = read_live_at(&file).unwrap_err();
        assert!(error.contains("Failed to parse Qoder settings.json"));
        let _ = std::fs::remove_dir_all(file.parent().unwrap());
    }
}
