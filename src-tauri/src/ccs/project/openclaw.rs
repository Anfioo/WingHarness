//! OpenClaw project (B2).
//!
//! Additive: each provider is a node under `models.providers.<id>`. The native
//! fields are `baseUrl`, `apiKey`, `api`, `models` (camelCase, lowercase `url`).

use std::fs;
use std::path::Path;

use serde_json::Value;

use crate::ccs::app_type::AppType;
use crate::ccs::patch::{jsonc_patch, PatchOp};
use crate::ccs::paths;
use crate::ccs::provider::Provider;

/// Additive apps have no global key: operations target the provider id exactly.
pub fn is_floor_path(_path: &[String]) -> bool {
    false
}

/// Projects the provider into `models.providers.<id>`, keeping unknown fields
/// and healing the older `baseURL` spelling.
pub fn project(provider: &Provider) -> Result<Vec<PatchOp>, String> {
    let mut node = provider
        .settings_config
        .as_object()
        .ok_or_else(|| "OpenClaw provider config must be a JSON object".to_string())?
        .clone();
    node.remove("providerId");
    if !node.contains_key("baseUrl") {
        if let Some(base_url) = node.remove("baseURL") {
            node.insert("baseUrl".to_string(), base_url);
        }
    } else {
        node.remove("baseURL");
    }
    Ok(vec![PatchOp::set(
        &["models", "providers", provider.id.as_str()],
        Value::Object(node),
    )])
}

/// Removes the provider node from `models.providers`.
pub fn remove_provider(provider_id: &str) -> Result<(), String> {
    let file = paths::target_file(AppType::OpenClaw, "main");
    remove_provider_at(&file, provider_id)
}

fn remove_provider_at(file: &Path, provider_id: &str) -> Result<(), String> {
    let existing = match fs::read_to_string(file) {
        Ok(text) => text,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(()),
        Err(error) => return Err(format!("Failed to read {}: {error}", file.display())),
    };
    let ops = vec![PatchOp::remove(&["models", "providers", provider_id])];
    let content = jsonc_patch::apply(&existing, &ops)?;
    crate::ccs::switch::atomic_write(file, &content)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn temp_file(name: &str, contents: &str) -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!("ccs-ocl-{}-{}", std::process::id(), name));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let file = dir.join("openclaw.json");
        fs::write(&file, contents).unwrap();
        file
    }

    #[test]
    fn projects_models_providers_node() {
        let provider = Provider::new(
            "demo".into(),
            "Demo".into(),
            json!({
                "baseUrl": "https://x",
                "apiKey": "k",
                "api": "openai-completions",
                "models": [{ "id": "m1", "name": "M1" }]
            }),
        );
        let ops = project(&provider).unwrap();
        assert_eq!(
            ops[0].path(),
            &[
                "models".to_string(),
                "providers".to_string(),
                "demo".to_string()
            ]
        );
        if let PatchOp::Set { value, .. } = &ops[0] {
            assert_eq!(value["baseUrl"], "https://x");
            assert_eq!(value["models"][0]["id"], "m1");
        }
    }

    #[test]
    fn heals_base_url_spelling_and_keeps_unknown_fields() {
        let provider = Provider::new(
            "demo".into(),
            "Demo".into(),
            json!({ "baseURL": "https://x", "apiKey": "k", "extra": 1 }),
        );
        let ops = project(&provider).unwrap();
        if let PatchOp::Set { value, .. } = &ops[0] {
            assert_eq!(value["baseUrl"], "https://x");
            assert!(value.get("baseURL").is_none());
            assert_eq!(value["extra"], 1);
        }
    }

    #[test]
    fn removes_only_the_named_node() {
        let file = temp_file(
            "remove",
            "{\n  \"models\": {\n    \"providers\": {\n      \"a\": { \"api\": \"x\" },\n      \"b\": { \"api\": \"y\" }\n    }\n  }\n}\n",
        );
        remove_provider_at(&file, "a").unwrap();
        let parsed: Value = serde_json::from_str(&fs::read_to_string(&file).unwrap()).unwrap();
        assert!(parsed.pointer("/models/providers/a").is_none());
        assert_eq!(parsed.pointer("/models/providers/b/api").unwrap(), "y");
        let _ = fs::remove_dir_all(file.parent().unwrap());
    }
}
