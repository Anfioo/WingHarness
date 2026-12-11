//! Pi live reader (B2).
//!
//! Reads every node under `providers` in `~/.pi/agent/models.json`.

use std::fs;
use std::path::Path;

use serde_json::Value;

use crate::ccs::app_type::AppType;
use crate::ccs::patch::jsonc_patch;
use crate::ccs::paths;
use crate::ccs::project::LiveProvider;
use crate::ccs::provider::Provider;

pub fn read_live() -> Result<Vec<LiveProvider>, String> {
    read_live_at(&paths::target_file(AppType::Pi, "models"))
}

fn read_live_at(file: &Path) -> Result<Vec<LiveProvider>, String> {
    let contents = match fs::read_to_string(file) {
        Ok(contents) => contents,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(error) => return Err(format!("Failed to read {}: {error}", file.display())),
    };
    let value = jsonc_patch::parse_value(&contents)
        .map_err(|error| format!("Failed to parse Pi models config: {error}"))?;
    let nodes = match value.get("providers") {
        None => return Ok(Vec::new()),
        Some(Value::Object(nodes)) => nodes,
        Some(_) => {
            return Err("Pi models 'providers' must be a JSON object".to_string());
        }
    };

    let mut providers = Vec::with_capacity(nodes.len());
    for (id, node) in nodes {
        if !node.is_object() {
            continue;
        }
        let name = node
            .get("name")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|name| !name.is_empty())
            .unwrap_or(id.as_str())
            .to_string();
        providers.push(LiveProvider {
            id: id.clone(),
            name,
            settings_config: node.clone(),
            meta: None,
        });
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
        let dir = std::env::temp_dir().join(format!("ccs-pi-live-{}-{}", std::process::id(), name));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let file = dir.join("models.json");
        fs::write(&file, contents).unwrap();
        file
    }

    #[test]
    fn reads_each_native_provider() {
        let file = temp_file(
            "read",
            "{\n  // comment\n  \"providers\": {\n    \"a\": { \"name\": \"Alpha\", \"baseUrl\": \"https://a\", \"models\": [{ \"id\": \"m1\" }] },\n    \"b\": { \"baseUrl\": \"https://b\", }\n  },\n}\n",
        );
        let providers = read_live_at(&file).unwrap();
        assert_eq!(providers.len(), 2);
        assert_eq!(providers[0].id, "a");
        assert_eq!(providers[0].name, "Alpha");
        assert_eq!(providers[1].name, "b");
        assert_eq!(providers[1].settings_config["baseUrl"], "https://b");
        let _ = fs::remove_dir_all(file.parent().unwrap());
    }

    #[test]
    fn rejects_a_non_object_providers_section() {
        let file = temp_file("bad", "{ \"providers\": [] }");
        assert!(read_live_at(&file).unwrap_err().contains("providers"));
        let _ = fs::remove_dir_all(file.parent().unwrap());
    }

    #[test]
    fn a_broken_file_is_an_english_error() {
        let file = temp_file("broken", "{ \"providers\": ");
        let error = read_live_at(&file).unwrap_err();
        assert!(error.is_ascii(), "non-English error: {error}");
        let _ = fs::remove_dir_all(file.parent().unwrap());
    }
}
