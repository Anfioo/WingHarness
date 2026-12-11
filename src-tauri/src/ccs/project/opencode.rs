//! OpenCode project (B2).
//!
//! Additive: every provider is one node. V1 lives under the top-level
//! `provider` map (`npm` + `options.baseURL/apiKey` + `models`); V2 declares a
//! native node under `providers`. V2 wins when both declare the same id, so
//! [`remove_provider`] clears both maps and the projection picks the map from
//! the node's shape (the stored metadata format is read by the dispatcher when
//! available).

use std::fs;
use std::path::Path;

use serde_json::{Map, Value};

use crate::ccs::app_type::AppType;
use crate::ccs::patch::{jsonc_patch, PatchOp};
use crate::ccs::paths;
use crate::ccs::provider::Provider;

/// Additive apps have no global key: operations target the provider id exactly.
pub fn is_floor_path(_path: &[String]) -> bool {
    false
}

/// Node shape inferred from the stored declaration. Keys that only a V1 node
/// carries win; a native declaration normally has none of them.
fn is_native_node(value: &Value) -> bool {
    let has_any = |keys: &[&str]| keys.iter().any(|key| value.get(*key).is_some());
    !has_any(&["npm", "options", "api"])
        && has_any(&["package", "settings", "headers", "body", "canonical"])
}

fn normalize_node(mut node: Map<String, Value>, native: bool) -> Map<String, Value> {
    node.remove("providerId");
    if native {
        return node;
    }
    // Older rows may keep credentials at the top level; OpenCode reads them
    // from the SDK options object.
    let mut options = node
        .remove("options")
        .and_then(|value| value.as_object().cloned())
        .unwrap_or_default();
    for (legacy, canonical) in [("baseURL", "baseURL"), ("apiKey", "apiKey")] {
        if !options.contains_key(canonical) {
            if let Some(value) = node.remove(legacy) {
                options.insert(canonical.to_string(), value);
            }
        }
    }
    if !options.is_empty() {
        node.insert("options".to_string(), Value::Object(options));
    }
    node
}

/// Projects the provider into the map that matches its node shape.
pub fn project(provider: &Provider) -> Result<Vec<PatchOp>, String> {
    let node = provider
        .settings_config
        .as_object()
        .ok_or_else(|| "OpenCode provider config must be a JSON object".to_string())?
        .clone();
    let native = is_native_node(&Value::Object(node.clone()));
    let node = Value::Object(normalize_node(node, native));
    let key = if native { "providers" } else { "provider" };
    Ok(vec![PatchOp::set(&[key, provider.id.as_str()], node)])
}

/// Removes the provider node from either declaration map (only one exists).
pub fn remove_provider(provider_id: &str) -> Result<(), String> {
    let file = paths::target_file(AppType::OpenCode, "main");
    remove_provider_at(&file, provider_id)
}

fn remove_provider_at(file: &Path, provider_id: &str) -> Result<(), String> {
    let existing = match fs::read_to_string(file) {
        Ok(text) => text,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(()),
        Err(error) => return Err(format!("Failed to read {}: {error}", file.display())),
    };
    let ops = vec![
        PatchOp::remove(&["provider", provider_id]),
        PatchOp::remove(&["providers", provider_id]),
    ];
    let content = jsonc_patch::apply(&existing, &ops)?;
    crate::ccs::switch::atomic_write(file, &content)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn temp_file(name: &str, contents: &str) -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!("ccs-oc-{}-{}", std::process::id(), name));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let file = dir.join("opencode.jsonc");
        fs::write(&file, contents).unwrap();
        file
    }

    #[test]
    fn projects_v1_node_under_provider() {
        let provider = Provider::new(
            "demo".into(),
            "Demo".into(),
            json!({
                "npm": "@ai-sdk/openai-compatible",
                "name": "Demo",
                "options": { "baseURL": "https://x", "apiKey": "sk-x" },
                "models": { "m1": { "name": "M1" } }
            }),
        );
        let ops = project(&provider).unwrap();
        assert_eq!(ops[0].path(), &["provider".to_string(), "demo".to_string()]);
        if let PatchOp::Set { value, .. } = &ops[0] {
            assert_eq!(value["options"]["baseURL"], "https://x");
            assert_eq!(value["models"]["m1"]["name"], "M1");
        }
    }

    #[test]
    fn projects_v2_node_under_providers_and_keeps_unknown_fields() {
        let provider = Provider::new(
            "native".into(),
            "Native".into(),
            json!({
                "package": "@ai-sdk/openai",
                "settings": { "timeout": 30 },
                "models": { "m1": { "name": "M1" } },
                "vendorExtension": { "keep": true }
            }),
        );
        let ops = project(&provider).unwrap();
        assert_eq!(
            ops[0].path(),
            &["providers".to_string(), "native".to_string()]
        );
        if let PatchOp::Set { value, .. } = &ops[0] {
            assert_eq!(value["vendorExtension"]["keep"], true);
            assert_eq!(value["package"], "@ai-sdk/openai");
        }
    }

    #[test]
    fn moves_legacy_top_level_credentials_into_options() {
        let provider = Provider::new(
            "legacy".into(),
            "Legacy".into(),
            json!({ "npm": "x", "baseURL": "https://x", "apiKey": "k" }),
        );
        let ops = project(&provider).unwrap();
        if let PatchOp::Set { value, .. } = &ops[0] {
            assert_eq!(value["options"]["baseURL"], "https://x");
            assert!(value.get("baseURL").is_none());
        }
    }

    #[test]
    fn removes_both_declaration_maps_and_preserves_comments() {
        let file = temp_file(
            "remove",
            "{\n  // v1\n  \"provider\": { \"demo\": { \"npm\": \"x\" } },\n  // v2\n  \"providers\": { \"demo\": { \"package\": \"y\" } },\n}\n",
        );
        remove_provider_at(&file, "demo").unwrap();
        let output = fs::read_to_string(&file).unwrap();
        assert!(output.contains("// v1"));
        assert!(output.contains("// v2"));
        let parsed = jsonc_patch::parse_value(&output).unwrap();
        assert!(parsed.pointer("/provider/demo").is_none());
        assert!(parsed.pointer("/providers/demo").is_none());
        let _ = fs::remove_dir_all(file.parent().unwrap());
    }

    #[test]
    fn missing_file_is_a_noop() {
        let file = std::env::temp_dir()
            .join("ccs-oc-missing")
            .join("opencode.jsonc");
        remove_provider_at(&file, "demo").unwrap();
        assert!(!file.exists());
    }
}
