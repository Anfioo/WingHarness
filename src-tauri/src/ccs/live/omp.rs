//! Oh My Pi live reader (B3).
//!
//! Reads every node under `providers` in `~/.omp/agent/models.yml`.

use std::fs;
use std::path::Path;

use serde_json::Value;

use crate::ccs::app_type::AppType;
use crate::ccs::paths;
use crate::ccs::project::LiveProvider;
use crate::ccs::provider::Provider;

pub fn read_live() -> Result<Vec<LiveProvider>, String> {
    read_live_at(&paths::target_file(AppType::Omp, "models"))
}

fn read_live_at(file: &Path) -> Result<Vec<LiveProvider>, String> {
    let contents = match fs::read_to_string(file) {
        Ok(contents) => contents,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(error) => return Err(format!("Failed to read {}: {error}", file.display())),
    };
    if contents.trim().is_empty() {
        return Ok(Vec::new());
    }
    let value: Value = serde_yml::from_str(&contents)
        .map_err(|error| format!("Failed to parse Oh My Pi models config: {error}"))?;
    if value.is_null() {
        return Ok(Vec::new());
    }
    let root = value
        .as_object()
        .ok_or_else(|| "Oh My Pi models config root must be a mapping".to_string())?;
    let nodes = match root.get("providers") {
        None | Some(Value::Null) => return Ok(Vec::new()),
        Some(Value::Object(nodes)) => nodes,
        Some(_) => return Err("Oh My Pi 'providers' must be a mapping".to_string()),
    };

    Ok(nodes
        .iter()
        .filter(|(_, node)| node.is_object())
        .map(|(id, node)| {
            let name = node
                .get("name")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|name| !name.is_empty())
                .unwrap_or(id.as_str())
                .to_string();
            LiveProvider {
                id: id.clone(),
                name,
                settings_config: node.clone(),
                meta: None,
            }
        })
        .collect())
}

pub fn read_live_default() -> Result<Option<Provider>, String> {
    Ok(None)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_file(name: &str, contents: &str) -> std::path::PathBuf {
        let dir =
            std::env::temp_dir().join(format!("ccs-omp-live-{}-{}", std::process::id(), name));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let file = dir.join("models.yml");
        fs::write(&file, contents).unwrap();
        file
    }

    #[test]
    fn reads_each_provider_node() {
        let file = temp_file(
            "read",
            "providers:\n  a:\n    name: Alpha\n    baseUrl: https://a\n  b:\n    api: anthropic-messages\n",
        );
        let providers = read_live_at(&file).unwrap();
        assert_eq!(providers.len(), 2);
        assert_eq!(providers[0].id, "a");
        assert_eq!(providers[0].name, "Alpha");
        assert_eq!(providers[1].name, "b");
        assert_eq!(providers[1].settings_config["api"], "anthropic-messages");
        let _ = fs::remove_dir_all(file.parent().unwrap());
    }

    #[test]
    fn rejects_a_non_mapping_providers_section() {
        let file = temp_file("bad", "providers: []\n");
        assert!(read_live_at(&file).unwrap_err().contains("providers"));
        let _ = fs::remove_dir_all(file.parent().unwrap());
    }

    #[test]
    fn a_broken_file_is_an_error_not_a_panic() {
        let file = temp_file("broken", "providers: [\n");
        assert!(read_live_at(&file).is_err());
        let _ = fs::remove_dir_all(file.parent().unwrap());
    }
}
