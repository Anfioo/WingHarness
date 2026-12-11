//! DeepSeek Harness projection (B3).
//!
//! Additive: `~/.dsh/cordis.patch.yml` is a YAML sequence of patch entries. The
//! provider lives under the `llm-pi-ai` entry's `config.providers.<id>`; every
//! other entry and field is kept.
//!
//! The profile file is a sequence at the root, which the shared [`PatchOp`]
//! model cannot reach (its YAML patch only navigates mappings). The projection
//! therefore merges the live document here and writes it whole, atomically,
//! before returning no operations. YAML comments are not preserved.

use std::fs;
use std::path::Path;

use serde_json::{json, Map, Value};

use crate::ccs::app_type::AppType;
use crate::ccs::patch::PatchOp;
use crate::ccs::paths;
use crate::ccs::provider::Provider;

const ENTRY_ID: &str = "llm-pi-ai";

/// Additive apps have no global key: operations target the provider id exactly.
pub fn is_floor_path(_path: &[String]) -> bool {
    false
}

/// Merges the provider into the `llm-pi-ai` entry and writes the profile.
///
/// Returns no operations: the whole document was already written. An empty
/// configuration (the shared smoke test uses one) touches nothing.
pub fn project(provider: &Provider) -> Result<Vec<PatchOp>, String> {
    let Some(config) = provider.settings_config.as_object() else {
        return Err("DeepSeek Harness provider config must be a JSON object".to_string());
    };
    if config.is_empty() {
        return Ok(Vec::new());
    }
    let file = paths::target_file(AppType::Dsh, "main");
    project_at(
        &file,
        &provider.id,
        &provider.name,
        &provider.settings_config,
    )?;
    Ok(Vec::new())
}

/// Removes the provider from the home patch and every readable profile.
///
/// A profile that cannot be parsed is skipped: deleting a stored row must not
/// fail because another profile is being edited by DSH.
pub fn remove_provider(provider_id: &str) -> Result<(), String> {
    remove_provider_at(&paths::target_file(AppType::Dsh, "main"), provider_id)?;

    let profiles = paths::config_dir(AppType::Dsh).join("profiles");
    let Ok(entries) = fs::read_dir(&profiles) else {
        return Ok(());
    };
    for entry in entries.filter_map(Result::ok) {
        let file = entry.path().join("cordis.patch.yml");
        if !file.is_file() {
            continue;
        }
        if let Err(error) = remove_provider_at(&file, provider_id) {
            eprintln!(
                "Skipping unreadable DeepSeek Harness profile {}: {error}",
                file.display()
            );
        }
    }
    Ok(())
}

fn remove_provider_at(file: &Path, provider_id: &str) -> Result<(), String> {
    let contents = match fs::read_to_string(file) {
        Ok(contents) => contents,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(()),
        Err(error) => return Err(format!("Failed to read {}: {error}", file.display())),
    };
    let mut entries = parse_entries(&contents)?;
    let Some(entry) = entries
        .iter_mut()
        .find(|entry| entry.get("id").and_then(Value::as_str) == Some(ENTRY_ID))
    else {
        return Ok(());
    };
    let Some(providers) = entry
        .get_mut("config")
        .and_then(|config| config.get_mut("providers"))
        .and_then(Value::as_object_mut)
    else {
        return Ok(());
    };
    if providers.remove(provider_id).is_none() {
        return Ok(());
    }

    let serialized = serde_yml::to_string(&Value::Array(entries))
        .map_err(|_| "Failed to serialize DeepSeek Harness profile".to_string())?;
    crate::ccs::switch::atomic_write(file, &serialized)
}

fn project_at(file: &Path, id: &str, display_name: &str, config: &Value) -> Result<(), String> {
    let contents = match fs::read_to_string(file) {
        Ok(contents) => contents,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => String::new(),
        Err(error) => return Err(format!("Failed to read {}: {error}", file.display())),
    };
    let mut entries = parse_entries(&contents)?;

    let positions: Vec<usize> = entries
        .iter()
        .enumerate()
        .filter(|(_, entry)| entry.get("id").and_then(Value::as_str) == Some(ENTRY_ID))
        .map(|(index, _)| index)
        .collect();
    if positions.len() > 1 {
        return Err("Duplicate llm-pi-ai overrides".to_string());
    }

    let mut entry = positions
        .first()
        .map(|index| entries[*index].clone())
        .unwrap_or_else(|| json!({ "id": ENTRY_ID, "config": { "providers": {} } }));
    let native = native_provider(display_name, config)?;

    let entry_object = entry
        .as_object_mut()
        .ok_or_else(|| "Invalid DeepSeek Harness llm-pi-ai entry".to_string())?;
    let config_value = entry_object
        .entry("config")
        .or_insert_with(|| Value::Object(Map::new()));
    if config_value.is_null() {
        *config_value = Value::Object(Map::new());
    }
    let config_object = config_value
        .as_object_mut()
        .ok_or_else(|| "Invalid DeepSeek Harness llm-pi-ai configuration".to_string())?;
    let providers = config_object
        .entry("providers")
        .or_insert_with(|| Value::Object(Map::new()));
    if providers.is_null() {
        *providers = Value::Object(Map::new());
    }
    providers
        .as_object_mut()
        .ok_or_else(|| "Invalid DeepSeek Harness providers mapping".to_string())?
        .insert(id.to_string(), native);

    match positions.first() {
        Some(index) => entries[*index] = entry,
        None => entries.push(entry),
    }

    let serialized = serde_yml::to_string(&Value::Array(entries))
        .map_err(|_| "Failed to serialize DeepSeek Harness profile".to_string())?;
    if let Some(parent) = file.parent() {
        fs::create_dir_all(parent)
            .map_err(|error| format!("Failed to create {}: {error}", parent.display()))?;
    }
    crate::ccs::switch::atomic_write(file, &serialized)
}

/// Parses the patch document, which is a YAML sequence (an empty file is empty).
fn parse_entries(contents: &str) -> Result<Vec<Value>, String> {
    if contents.trim().is_empty() {
        return Ok(Vec::new());
    }
    let value: Value = serde_yml::from_str(contents)
        .map_err(|_| "Invalid DeepSeek Harness profile YAML".to_string())?;
    match value {
        Value::Null => Ok(Vec::new()),
        Value::Array(entries) => Ok(entries),
        _ => Err("Invalid DeepSeek Harness profile YAML".to_string()),
    }
}

/// Converts the stored editor shape into the native `llm-pi-ai` provider node.
fn native_provider(display_name: &str, config: &Value) -> Result<Value, String> {
    let mut native = config
        .as_object()
        .cloned()
        .ok_or_else(|| "DeepSeek Harness provider config must be a JSON object".to_string())?;
    for key in ["name", "options", "kind", "enabled", "headers"] {
        native.remove(key);
    }
    native.insert(
        "displayName".into(),
        config
            .get("name")
            .cloned()
            .unwrap_or_else(|| json!(display_name)),
    );

    let options = config.get("options").and_then(Value::as_object);
    if let Some(url) = options
        .and_then(|options| options.get("baseURL"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|url| !url.is_empty())
    {
        native.insert("baseURL".into(), json!(url));
    }
    if let Some(headers) = options
        .and_then(|options| options.get("headers"))
        .filter(|headers| headers.is_object())
    {
        native.insert("headers".into(), headers.clone());
    }
    // Keys are written literally: this port manages no `.credentials.yaml`.
    if let Some(key) = options
        .and_then(|options| options.get("apiKey"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|key| !key.is_empty())
    {
        native.insert("apiKey".into(), json!(key));
    }

    let models = config
        .get("models")
        .and_then(Value::as_object)
        .cloned()
        .unwrap_or_default();
    let mut list = Vec::with_capacity(models.len());
    for (model_id, model) in &models {
        let mut model = model
            .as_object()
            .cloned()
            .ok_or_else(|| "DeepSeek Harness models must be objects".to_string())?;
        model.insert("id".into(), json!(model_id));
        if let Some(limit) = model.get("limit").and_then(Value::as_object).cloned() {
            for (from, to) in [("context", "contextWindow"), ("output", "maxTokens")] {
                if let Some(value) = limit.get(from).filter(|value| !value.is_null()) {
                    model.insert(to.into(), value.clone());
                }
            }
        }
        model.remove("limit");
        let input: Vec<Value> = model
            .get("modalities")
            .and_then(|modalities| modalities.get("input"))
            .or_else(|| model.get("input"))
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
            .filter(|value| matches!(value.as_str(), Some("text" | "image")))
            .cloned()
            .collect();
        model.remove("modalities");
        model.remove("input");
        if !input.is_empty() {
            model.insert("input".into(), Value::Array(input));
        }
        if model.get("reasoning") == Some(&Value::Bool(false)) {
            model.insert("reasoningEfforts".into(), Value::Bool(false));
        } else if model.get("reasoning") == Some(&Value::Bool(true))
            && !model.contains_key("reasoningEfforts")
        {
            model.insert(
                "reasoningEfforts".into(),
                json!({ "off": null, "low": "low", "medium": "medium", "high": "high" }),
            );
        }
        model.remove("reasoning");
        list.push(Value::Object(model));
    }
    native.insert("models".into(), Value::Array(list));

    Ok(Value::Object(native))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_file(name: &str, contents: &str) -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!("ccs-dsh-{}-{}", std::process::id(), name));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let file = dir.join("cordis.patch.yml");
        fs::write(&file, contents).unwrap();
        file
    }

    fn provider_config() -> Value {
        json!({
            "name": "Gateway",
            "api": "openai-responses",
            "options": {
                "baseURL": "https://gateway.example/v1",
                "apiKey": "secret-value",
                "headers": { "X-Client": "cc-switch" }
            },
            "models": {
                "m1": {
                    "name": "Model",
                    "limit": { "context": 100000, "output": 1000 },
                    "reasoning": true
                }
            }
        })
    }

    #[test]
    fn writes_the_native_provider_and_keeps_other_entries() {
        let file = temp_file(
            "merge",
            "# user comment\n- id: other\n  name: custom-plugin\n  config:\n    value: keep\n",
        );
        project_at(&file, "gateway", "Gateway", &provider_config()).unwrap();
        let parsed: Value = serde_yml::from_str(&fs::read_to_string(&file).unwrap()).unwrap();
        let entries = parsed.as_array().unwrap();
        assert_eq!(entries.len(), 2);
        assert_eq!(entries[0]["id"], "other");
        let node = &entries[1]["config"]["providers"]["gateway"];
        assert_eq!(node["baseURL"], "https://gateway.example/v1");
        assert_eq!(node["apiKey"], "secret-value");
        assert_eq!(node["displayName"], "Gateway");
        assert_eq!(node["models"][0]["id"], "m1");
        assert_eq!(node["models"][0]["contextWindow"], 100000);
        assert_eq!(node["models"][0]["maxTokens"], 1000);
        assert_eq!(node["models"][0]["reasoningEfforts"]["high"], "high");
        assert!(node.get("options").is_none());
        let _ = fs::remove_dir_all(file.parent().unwrap());
    }

    #[test]
    fn replaces_an_existing_node_without_dropping_siblings() {
        let file = temp_file(
            "replace",
            "- id: llm-pi-ai\n  config:\n    retryPolicy: {mode: normal}\n    providers:\n      existing: {apiKeyEnv: EXISTING_KEY}\n",
        );
        project_at(&file, "gateway", "Gateway", &provider_config()).unwrap();
        let parsed: Value = serde_yml::from_str(&fs::read_to_string(&file).unwrap()).unwrap();
        let entry = &parsed.as_array().unwrap()[0];
        assert_eq!(entry["config"]["retryPolicy"]["mode"], "normal");
        assert_eq!(
            entry["config"]["providers"]["existing"]["apiKeyEnv"],
            "EXISTING_KEY"
        );
        assert_eq!(
            entry["config"]["providers"]["gateway"]["displayName"],
            "Gateway"
        );
        let _ = fs::remove_dir_all(file.parent().unwrap());
    }

    #[test]
    fn a_broken_document_is_an_error_not_a_panic() {
        let file = temp_file("broken", "providers: 42\n");
        assert!(project_at(&file, "gateway", "Gateway", &provider_config()).is_err());
        let _ = fs::remove_dir_all(file.parent().unwrap());
    }

    #[test]
    fn removes_the_provider_and_keeps_other_entries() {
        let file = temp_file(
            "remove",
            "- id: llm-pi-ai\n  config:\n    providers:\n      a: {displayName: Alpha}\n      b: {displayName: Beta}\n- id: other\n  config: {}\n",
        );
        remove_provider_at(&file, "a").unwrap();
        let parsed: Value = serde_yml::from_str(&fs::read_to_string(&file).unwrap()).unwrap();
        let entries = parsed.as_array().unwrap();
        assert_eq!(entries.len(), 2);
        assert!(entries[0]["config"]["providers"].get("a").is_none());
        assert_eq!(
            entries[0]["config"]["providers"]["b"]["displayName"],
            "Beta"
        );
        assert_eq!(entries[1]["id"], "other");
        let _ = fs::remove_dir_all(file.parent().unwrap());
    }

    #[test]
    fn an_empty_config_does_not_touch_the_file() {
        let file = temp_file("empty", "- id: other\n  config: {}\n");
        let before = fs::read_to_string(&file).unwrap();
        let ops = project(&Provider::new(
            "gateway".into(),
            "Gateway".into(),
            json!({}),
        ))
        .unwrap();
        assert!(ops.is_empty());
        assert_eq!(fs::read_to_string(&file).unwrap(), before);
        let _ = fs::remove_dir_all(file.parent().unwrap());
    }
}
