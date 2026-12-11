//! MiniMax Code live reader (B2).
//!
//! Reads the `custom_provider` mapping from `~/.minimax/config.yaml`. Nodes with
//! a `kind` other than `custom` belong to MiniMax's own account providers and
//! are skipped.

use std::fs;
use std::path::Path;

use serde_json::Value;

use crate::ccs::app_type::AppType;
use crate::ccs::paths;
use crate::ccs::project::LiveProvider;
use crate::ccs::provider::Provider;

pub fn read_live() -> Result<Vec<LiveProvider>, String> {
    read_live_at(&paths::target_file(AppType::Mcode, "main"))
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
        .map_err(|error| format!("Failed to parse MiniMax Code config as YAML: {error}"))?;
    if value.is_null() {
        return Ok(Vec::new());
    }
    let Some(root) = value.as_object() else {
        return Err("MiniMax Code config root must be a mapping".to_string());
    };
    let nodes = match root.get("custom_provider") {
        None | Some(Value::Null) => return Ok(Vec::new()),
        Some(Value::Object(nodes)) => nodes,
        Some(_) => {
            return Err("MiniMax Code custom_provider must be a mapping".to_string());
        }
    };

    let mut providers = Vec::with_capacity(nodes.len());
    for (id, node) in nodes {
        if !node.is_object() {
            continue;
        }
        if node
            .get("kind")
            .and_then(Value::as_str)
            .is_some_and(|kind| kind != "custom")
        {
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
        let dir =
            std::env::temp_dir().join(format!("ccs-mcode-live-{}-{}", std::process::id(), name));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let file = dir.join("config.yaml");
        fs::write(&file, contents).unwrap();
        file
    }

    #[test]
    fn reads_custom_nodes_and_skips_owned_accounts() {
        let file = temp_file(
            "read",
            "custom_provider:\n  demo:\n    options:\n      baseURL: https://x\n    models:\n      m1:\n        name: M1\n  account:\n    kind: minimax\n    apiKey: x\nother: keep\n",
        );
        let providers = read_live_at(&file).unwrap();
        assert_eq!(providers.len(), 1);
        assert_eq!(providers[0].id, "demo");
        assert_eq!(providers[0].name, "demo");
        assert_eq!(
            providers[0].settings_config["options"]["baseURL"],
            "https://x"
        );
        let _ = fs::remove_dir_all(file.parent().unwrap());
    }

    #[test]
    fn missing_file_is_empty() {
        let file = std::env::temp_dir()
            .join("ccs-mcode-live-missing")
            .join("config.yaml");
        assert!(read_live_at(&file).unwrap().is_empty());
    }

    #[test]
    fn a_broken_file_is_an_english_error() {
        let file = temp_file("broken", "custom_provider: [\n");
        let error = read_live_at(&file).unwrap_err();
        assert!(error.is_ascii(), "non-English error: {error}");
        let _ = fs::remove_dir_all(file.parent().unwrap());
    }
}
