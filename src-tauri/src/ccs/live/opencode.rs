//! OpenCode live reader (B2).
//!
//! Reads both declaration maps. V2 (`providers`) wins over V1 (`provider`) when
//! the same id appears in both, matching the OpenCode runtime.

use std::fs;
use std::path::Path;

use serde_json::Value;

use crate::ccs::app_type::AppType;
use crate::ccs::patch::jsonc_patch;
use crate::ccs::paths;
use crate::ccs::project::LiveProvider;
use crate::ccs::provider::{Provider, ProviderMeta};

pub fn read_live() -> Result<Vec<LiveProvider>, String> {
    read_live_at(&paths::config_file(AppType::OpenCode))
}

fn read_live_at(file: &Path) -> Result<Vec<LiveProvider>, String> {
    let contents = match fs::read_to_string(file) {
        Ok(contents) => contents,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(error) => return Err(format!("Failed to read {}: {error}", file.display())),
    };
    let value = jsonc_patch::parse_value(&contents)
        .map_err(|error| format!("Failed to parse OpenCode config: {error}"))?;

    let mut providers: Vec<LiveProvider> = Vec::new();
    for map_key in ["provider", "providers"] {
        let Some(nodes) = value.get(map_key).and_then(Value::as_object) else {
            continue;
        };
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
            // Remember which declaration map the row came from: a V2 built-in
            // override may only carry `models`, which the projector cannot tell
            // apart from a V1 node by shape alone.
            let format = if map_key == "provider" { "v1" } else { "v2" };
            let provider = LiveProvider {
                id: id.clone(),
                name,
                settings_config: node.clone(),
                meta: Some(ProviderMeta {
                    opencode_config_format: Some(format.to_string()),
                    ..Default::default()
                }),
            };
            match providers.iter().position(|entry| entry.id == *id) {
                // V2 is read second and replaces the V1 declaration.
                Some(index) => providers[index] = provider,
                None => providers.push(provider),
            }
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
        let dir = std::env::temp_dir().join(format!("ccs-oc-live-{}-{}", std::process::id(), name));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let file = dir.join("opencode.jsonc");
        fs::write(&file, contents).unwrap();
        file
    }

    #[test]
    fn reads_v1_and_v2_and_prefers_v2_for_the_same_id() {
        let file = temp_file(
            "both",
            "{\n  // legacy\n  \"provider\": {\n    \"v1\": { \"npm\": \"x\", \"name\": \"One\" },\n    \"shared\": { \"npm\": \"old\", \"name\": \"Old\" }\n  },\n  \"providers\": {\n    \"shared\": { \"package\": \"y\", \"name\": \"New\" },\n    \"v2\": { \"package\": \"z\" }\n  }\n}\n",
        );
        let providers = read_live_at(&file).unwrap();
        assert_eq!(providers.len(), 3);
        assert_eq!(providers[0].id, "v1");
        assert_eq!(providers[0].name, "One");
        assert_eq!(
            providers[0]
                .meta
                .as_ref()
                .and_then(|meta| meta.opencode_config_format.as_deref()),
            Some("v1")
        );
        let shared = providers.iter().find(|p| p.id == "shared").unwrap();
        assert_eq!(shared.name, "New");
        assert_eq!(shared.settings_config["package"], "y");
        assert_eq!(
            shared
                .meta
                .as_ref()
                .and_then(|meta| meta.opencode_config_format.as_deref()),
            Some("v2")
        );
        let v2 = providers.iter().find(|p| p.id == "v2").unwrap();
        assert_eq!(
            v2.meta
                .as_ref()
                .and_then(|meta| meta.opencode_config_format.as_deref()),
            Some("v2")
        );
        let _ = fs::remove_dir_all(file.parent().unwrap());
    }

    #[test]
    fn missing_file_is_empty() {
        let file = std::env::temp_dir()
            .join("ccs-oc-live-missing")
            .join("opencode.jsonc");
        assert!(read_live_at(&file).unwrap().is_empty());
    }

    #[test]
    fn invalid_file_is_an_english_error() {
        let file = temp_file("invalid", "{broken");
        let error = read_live_at(&file).unwrap_err();
        assert!(error.contains("Failed to parse OpenCode config"));
        let _ = fs::remove_dir_all(file.parent().unwrap());
    }
}
