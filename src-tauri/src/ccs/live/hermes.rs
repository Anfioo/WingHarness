//! Hermes live reader (B2).
//!
//! Unions `custom_providers` (list) and `providers` (dict), keyed by provider
//! name. List entries win on a name collision, matching Hermes' own resolution.

use std::collections::HashSet;
use std::fs;
use std::path::Path;

use serde_json::Value;

use crate::ccs::app_type::AppType;
use crate::ccs::paths;
use crate::ccs::project::hermes::parse_yaml_object;
use crate::ccs::project::LiveProvider;
use crate::ccs::provider::Provider;

pub fn read_live() -> Result<Vec<LiveProvider>, String> {
    read_live_at(&paths::target_file(AppType::Hermes, "main"))
}

fn read_live_at(file: &Path) -> Result<Vec<LiveProvider>, String> {
    let contents = match fs::read_to_string(file) {
        Ok(contents) => contents,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(error) => return Err(format!("Failed to read {}: {error}", file.display())),
    };
    let value = parse_yaml_object(&contents, "Hermes config")?;

    let mut providers: Vec<LiveProvider> = Vec::new();
    let mut seen: HashSet<String> = HashSet::new();

    if let Some(list) = value.get("custom_providers").and_then(Value::as_array) {
        for entry in list {
            let Some(name) = entry
                .get("name")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|name| !name.is_empty())
            else {
                continue;
            };
            if seen.insert(name.to_string()) {
                providers.push(LiveProvider {
                    id: name.to_string(),
                    name: name.to_string(),
                    settings_config: entry.clone(),
                    meta: None,
                });
            }
        }
    }

    if let Some(dict) = value.get("providers").and_then(Value::as_object) {
        for (key, entry) in dict {
            if !entry.is_object() {
                continue;
            }
            let name = entry
                .get("name")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|name| !name.is_empty())
                .unwrap_or_else(|| key.trim());
            if name.is_empty() || !seen.insert(name.to_string()) {
                continue;
            }
            let mut node = entry.clone();
            if let Value::Object(map) = &mut node {
                map.insert("name".to_string(), Value::String(name.to_string()));
            }
            providers.push(LiveProvider {
                id: name.to_string(),
                name: name.to_string(),
                settings_config: node,
                meta: None,
            });
        }
    }

    Ok(providers)
}

pub fn read_live_default() -> Result<Option<Provider>, String> {
    Ok(None)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_file(name: &str, contents: &str) -> std::path::PathBuf {
        let dir =
            std::env::temp_dir().join(format!("ccs-hermes-live-{}-{}", std::process::id(), name));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let file = dir.join("config.yaml");
        fs::write(&file, contents).unwrap();
        file
    }

    #[test]
    fn list_wins_over_dict_on_a_name_collision() {
        let file = temp_file(
            "both",
            "custom_providers:\n  - name: shared\n    base_url: https://list\n  - name: only_list\nproviders:\n  shared:\n    name: shared\n    base_url: https://dict\n  dict_key:\n    base_url: https://dict2\n",
        );
        let providers = read_live_at(&file).unwrap();
        assert_eq!(providers.len(), 3);
        let shared = providers.iter().find(|p| p.id == "shared").unwrap();
        assert_eq!(shared.settings_config["base_url"], "https://list");
        let dict = providers.iter().find(|p| p.id == "dict_key").unwrap();
        assert_eq!(dict.name, "dict_key");
        assert_eq!(dict.settings_config["name"], "dict_key");
        let _ = fs::remove_dir_all(file.parent().unwrap());
    }

    #[test]
    fn missing_file_is_empty() {
        let file = std::env::temp_dir()
            .join("ccs-hermes-live-missing")
            .join("config.yaml");
        assert!(read_live_at(&file).unwrap().is_empty());
    }

    #[test]
    fn a_broken_file_is_an_english_error() {
        let file = temp_file("broken", "custom_providers: [\n");
        let error = read_live_at(&file).unwrap_err();
        assert!(error.is_ascii(), "non-English error: {error}");
        let _ = fs::remove_dir_all(file.parent().unwrap());
    }
}
