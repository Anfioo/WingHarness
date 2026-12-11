//! Qoder CLI projection (B4).
//!
//! Qoder keeps custom providers in the selected edition's `settings.json`
//! (`~/.qoder` for the global build, `~/.qoder-cn` for the CN one):
//! `providers.<id>` holds the native provider node, and `model.name` selects
//! the default model as `<provider id>/<model id>` (`auto` is Qoder's own
//! automatic picker). Switching a provider writes the node and points the
//! default model at it; removal drops the node and falls back to `auto` when it
//! owned the default.
//!
//! Only local configuration is touched — Qoder's sign-in state and every other
//! provider, skill, MCP and privacy setting stay as they are.

use std::fs;
use std::path::{Path, PathBuf};

use serde_json::{json, Value};

use crate::ccs::app_type::AppType;
use crate::ccs::patch::{jsonc_patch, PatchOp};
use crate::ccs::paths;
use crate::ccs::provider::Provider;
use crate::ccs::switch::atomic_write;

/// Qoder's own automatic model picker.
const AUTO_MODEL: &str = "auto";

/// Additive app: no global key belongs to a single provider.
pub fn is_floor_path(_path: &[String]) -> bool {
    false
}

fn config_file() -> PathBuf {
    paths::target_file(AppType::Qoder, "main")
}

/// Projects the provider into the merged `settings.json` document.
pub fn project(provider: &Provider) -> Result<Vec<PatchOp>, String> {
    if !is_projectable(&provider.settings_config) {
        return Ok(Vec::new());
    }
    let document = project_at(&config_file(), provider)?;
    Ok(vec![PatchOp::set(&[], document)])
}

/// A row with no endpoint and no models has nothing to write; the A0 form
/// skeleton lands here instead of producing an unusable provider node.
fn is_projectable(config: &Value) -> bool {
    config
        .get("baseUrl")
        .and_then(Value::as_str)
        .is_some_and(|url| !url.trim().is_empty())
        || config
            .get("models")
            .and_then(Value::as_array)
            .is_some_and(|models| !models.is_empty())
}

fn project_at(file: &Path, provider: &Provider) -> Result<Value, String> {
    let mut document = read_document(file)?;
    let root = document
        .as_object_mut()
        .expect("read_document returns an object");

    match root.get("providers") {
        None => {
            root.insert("providers".into(), json!({}));
        }
        Some(value) if value.is_object() => {}
        Some(_) => return Err("Qoder settings.json \"providers\" must be an object".into()),
    }
    let mut node = provider
        .settings_config
        .as_object()
        .cloned()
        .ok_or_else(|| "Qoder provider config must be a JSON object".to_string())?;
    // The card name is what Qoder shows as `displayName`; imported cards keep
    // their file untouched unless they already carry the field.
    let name = provider.name.trim();
    if !name.is_empty() && (name != provider.id || node.contains_key("displayName")) {
        node.insert("displayName".into(), json!(name));
    }
    root.get_mut("providers")
        .and_then(Value::as_object_mut)
        .expect("providers is an object")
        .insert(provider.id.clone(), Value::Object(node.clone()));

    // Switching a Qoder provider means making one of its models the default.
    if let Some(model) = default_model(&Value::Object(node)) {
        let selection = root.entry("model").or_insert_with(|| json!({}));
        let selection = selection
            .as_object_mut()
            .ok_or_else(|| "Qoder settings.json \"model\" must be an object".to_string())?;
        selection.insert("name".into(), json!(format!("{}/{}", provider.id, model)));
    }
    Ok(document)
}

/// The provider's default model: `model`, else the first entry of `models`.
fn default_model(provider: &Value) -> Option<&str> {
    provider
        .get("model")
        .and_then(Value::as_str)
        .filter(|model| !model.trim().is_empty())
        .or_else(|| {
            provider
                .get("models")?
                .as_array()?
                .first()?
                .get("model")?
                .as_str()
        })
}

/// Provider id of a `<provider>/<model>` default selection. Provider ids never
/// contain `/`, so the first separator is the boundary.
fn model_owner(model: &str) -> Option<&str> {
    model
        .split_once('/')
        .map(|(id, _)| id)
        .filter(|id| !id.is_empty())
}

/// Removes the provider node. If it owned the default model, `model.name`
/// falls back to `auto` so Qoder never starts with a dangling selection.
pub fn remove_provider(provider_id: &str) -> Result<(), String> {
    remove_provider_at(&config_file(), provider_id)
}

fn remove_provider_at(file: &Path, provider_id: &str) -> Result<(), String> {
    let existing = match fs::read_to_string(file) {
        Ok(text) => text,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(()),
        Err(error) => return Err(format!("Failed to read {}: {error}", file.display())),
    };
    let value = parse(&existing, file)?;
    let owns_default = value
        .pointer("/model/name")
        .and_then(Value::as_str)
        .and_then(model_owner)
        == Some(provider_id);

    let mut ops = vec![PatchOp::remove(&["providers", provider_id])];
    if owns_default {
        ops.push(PatchOp::set(&["model", "name"], json!(AUTO_MODEL)));
    }
    let content = jsonc_patch::apply(&existing, &ops)?;
    atomic_write(file, &content)
}

/// Reads `settings.json` as JSONC: Qoder tolerates comments and trailing
/// commas in it, so the reader must too.
pub(crate) fn read_document(file: &Path) -> Result<Value, String> {
    let text = match fs::read_to_string(file) {
        Ok(text) => text,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
            return Ok(json!({}));
        }
        Err(error) => return Err(format!("Failed to read {}: {error}", file.display())),
    };
    parse(&text, file)
}

fn parse(text: &str, file: &Path) -> Result<Value, String> {
    let value = jsonc_patch::parse_value(text.trim_start_matches('\u{feff}'))
        .map_err(|error| format!("Failed to parse Qoder settings.json: {error}"))?;
    match value {
        Value::Object(map) => Ok(Value::Object(map)),
        _ => Err(format!(
            "Qoder settings.json must be a JSON object: {}",
            file.display()
        )),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_file(name: &str, contents: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("ccs-qd-{}-{name}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let file = dir.join("settings.json");
        fs::write(&file, contents).unwrap();
        file
    }

    fn provider(config: Value) -> Provider {
        Provider::new("example".into(), "Example".into(), config)
    }

    fn native_provider() -> Value {
        json!({
            "protocol": "openai-responses",
            "baseUrl": "https://example.test/v1",
            "apiKey": "sk-x",
            "model": "vendor/one",
            "models": [{"model": "vendor/one"}, {"model": "vendor/two"}]
        })
    }

    #[test]
    fn writes_the_provider_and_selects_its_default_model() {
        let file = temp_file(
            "project",
            "{\n  // user comment\n  \"model\": {\"name\": \"auto\", \"reasoningEffort\": \"high\"},\n  \"mcpServers\": {\"local\": {\"command\": \"node\"}},\n}\n",
        );
        let merged = project_at(&file, &provider(native_provider())).unwrap();
        assert_eq!(
            merged["providers"]["example"]["baseUrl"],
            "https://example.test/v1"
        );
        assert_eq!(merged["providers"]["example"]["displayName"], "Example");
        assert_eq!(merged["model"]["name"], "example/vendor/one");
        assert_eq!(merged["model"]["reasoningEffort"], "high");
        assert_eq!(merged["mcpServers"]["local"]["command"], "node");
        let _ = fs::remove_dir_all(file.parent().unwrap());
    }

    #[test]
    fn keeps_other_providers_and_user_fields() {
        let file = temp_file(
            "keep",
            r#"{"providers":{"other":{"baseUrl":"https://other","apiKey":"u"}},"skills":{"custom":true}}"#,
        );
        let merged = project_at(&file, &provider(native_provider())).unwrap();
        assert_eq!(merged["providers"]["other"]["apiKey"], "u");
        assert_eq!(merged["providers"]["example"]["apiKey"], "sk-x");
        assert_eq!(merged["skills"], json!({"custom": true}));
        let _ = fs::remove_dir_all(file.parent().unwrap());
    }

    #[test]
    fn removing_the_default_provider_falls_back_to_auto() {
        let file = temp_file(
            "remove",
            r#"{"providers":{"example":{"baseUrl":"https://e"},"other":{"baseUrl":"https://o"}},
                "model":{"name":"example/vendor/one","reasoningEffort":"high"}}"#,
        );
        remove_provider_at(&file, "example").unwrap();
        let value: Value = serde_json::from_str(&fs::read_to_string(&file).unwrap()).unwrap();
        assert!(value["providers"].get("example").is_none());
        assert!(value["providers"].get("other").is_some());
        assert_eq!(value["model"]["name"], "auto");
        assert_eq!(value["model"]["reasoningEffort"], "high");
        let _ = fs::remove_dir_all(file.parent().unwrap());
    }

    #[test]
    fn removing_a_non_default_provider_leaves_the_selection_alone() {
        let file = temp_file(
            "remove-other",
            r#"{"providers":{"example":{}},"model":{"name":"other/vendor/one"}}"#,
        );
        remove_provider_at(&file, "example").unwrap();
        let value: Value = serde_json::from_str(&fs::read_to_string(&file).unwrap()).unwrap();
        assert_eq!(value["model"]["name"], "other/vendor/one");
        let _ = fs::remove_dir_all(file.parent().unwrap());
    }

    #[test]
    fn both_editions_use_their_own_file() {
        let root = std::env::temp_dir().join(format!("ccs-qd-editions-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        let global = root.join(".qoder").join("settings.json");
        let cn = root.join(".qoder-cn").join("settings.json");
        for file in [&global, &cn] {
            fs::create_dir_all(file.parent().unwrap()).unwrap();
            fs::write(file, "{}").unwrap();
        }
        project_at(&global, &provider(native_provider())).unwrap();
        let cn_value: Value = serde_json::from_str(&fs::read_to_string(&cn).unwrap()).unwrap();
        assert!(cn_value.get("providers").is_none());
        remove_provider_at(&global, "example").unwrap();
        let global_value: Value =
            serde_json::from_str(&fs::read_to_string(&global).unwrap()).unwrap();
        assert!(global_value["providers"].get("example").is_none());
        assert!(!cn.exists() || cn_value.get("providers").is_none());
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn empty_placeholder_row_projects_nothing() {
        assert!(project(&Provider::new("p".into(), "P".into(), json!({})))
            .unwrap()
            .is_empty());
    }

    #[test]
    fn corrupt_file_is_an_english_error() {
        let file = temp_file("corrupt", "{broken");
        let error = project_at(&file, &provider(native_provider())).unwrap_err();
        assert!(error.contains("Failed to parse Qoder settings.json"));
        let _ = fs::remove_dir_all(file.parent().unwrap());
    }
}
