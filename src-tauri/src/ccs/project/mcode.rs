//! MiniMax Code project (B2).
//!
//! Additive: each provider is a node under `custom_provider` in
//! `~/.minimax/config.yaml`; the node keeps `options.baseURL/apiKey`, `api` and
//! `models`.
//!
//! YAML is written through the shared `yaml_patch`, which reserializes the
//! document: YAML comments are not preserved.

use std::fs;
use std::path::Path;

use serde_json::Value;

use crate::ccs::app_type::AppType;
use crate::ccs::patch::{yaml_patch, PatchOp};
use crate::ccs::paths;
use crate::ccs::provider::Provider;

/// Additive apps have no global key: operations target the provider id exactly.
pub fn is_floor_path(_path: &[String]) -> bool {
    false
}

/// Projects the provider into `custom_provider.<id>`.
pub fn project(provider: &Provider) -> Result<Vec<PatchOp>, String> {
    let node = provider
        .settings_config
        .as_object()
        .ok_or_else(|| "MiniMax Code provider config must be a JSON object".to_string())?
        .clone();
    Ok(vec![PatchOp::set(
        &["custom_provider", provider.id.as_str()],
        Value::Object(node),
    )])
}

/// Removes the provider node from `custom_provider`.
pub fn remove_provider(provider_id: &str) -> Result<(), String> {
    let file = paths::target_file(AppType::Mcode, "main");
    remove_provider_at(&file, provider_id)
}

fn remove_provider_at(file: &Path, provider_id: &str) -> Result<(), String> {
    let existing = match fs::read_to_string(file) {
        Ok(text) => text,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(()),
        Err(error) => return Err(format!("Failed to read {}: {error}", file.display())),
    };
    let ops = vec![PatchOp::remove(&["custom_provider", provider_id])];
    let content = yaml_patch::apply(&existing, &ops)?;
    crate::ccs::switch::atomic_write(file, &content)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn temp_file(name: &str, contents: &str) -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!("ccs-mcode-{}-{}", std::process::id(), name));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let file = dir.join("config.yaml");
        fs::write(&file, contents).unwrap();
        file
    }

    #[test]
    fn projects_custom_provider_node() {
        let provider = Provider::new(
            "demo".into(),
            "Demo".into(),
            json!({
                "api": "anthropic-messages",
                "options": { "baseURL": "https://x", "apiKey": "k" },
                "models": { "m1": { "name": "M1" } }
            }),
        );
        let ops = project(&provider).unwrap();
        assert_eq!(
            ops[0].path(),
            &["custom_provider".to_string(), "demo".to_string()]
        );
        if let PatchOp::Set { value, .. } = &ops[0] {
            assert_eq!(value["options"]["baseURL"], "https://x");
            assert_eq!(value["models"]["m1"]["name"], "M1");
        }
    }

    #[test]
    fn removes_only_the_named_node_and_keeps_settings() {
        let file = temp_file(
            "remove",
            "custom_provider:\n  a:\n    api: x\n  b:\n    api: y\ndefaultModel: custom_provider:b/m1\n",
        );
        remove_provider_at(&file, "a").unwrap();
        let value: Value = serde_yml::from_str(&fs::read_to_string(&file).unwrap()).unwrap();
        assert!(value.pointer("/custom_provider/a").is_none());
        assert_eq!(value.pointer("/custom_provider/b/api").unwrap(), "y");
        assert_eq!(value["defaultModel"], "custom_provider:b/m1");
        let _ = fs::remove_dir_all(file.parent().unwrap());
    }
}
