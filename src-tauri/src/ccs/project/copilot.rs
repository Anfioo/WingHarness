//! GitHub Copilot CLI projection (B3).
//!
//! Additive: a stored provider is `{ provider: {...}, models: [...] }` (a
//! bring-your-own-model card). `~/.copilot/providers.json` keeps two arrays,
//! `providers` and `models`, and Copilot validates them strictly. Projecting
//! merges the card into both arrays; the shared JSON patch cannot append to an
//! array, so the merged arrays are read here and written whole, keeping every
//! other card. Official login cards are not touched.

use std::fs;
use std::path::Path;

use serde_json::{json, Map, Value};

use crate::ccs::app_type::AppType;
use crate::ccs::patch::{json_patch, PatchOp};
use crate::ccs::paths;
use crate::ccs::provider::Provider;

/// Additive apps have no global key: operations target the provider id exactly.
pub fn is_floor_path(_path: &[String]) -> bool {
    false
}

/// Projects the card into the `providers` / `models` arrays.
pub fn project(provider: &Provider) -> Result<Vec<PatchOp>, String> {
    let Some(config) = provider.settings_config.as_object() else {
        return Err("GitHub Copilot CLI provider config must be a JSON object".to_string());
    };
    if config.is_empty() {
        return Ok(Vec::new());
    }
    let file = paths::target_file(AppType::Copilot, "main");
    project_ops(&file, &provider.id, &provider.settings_config)
}

fn project_ops(file: &Path, id: &str, settings: &Value) -> Result<Vec<PatchOp>, String> {
    let document = read_document(file)?;
    let entry = provider_entry(id, settings)?;
    let new_models = model_entries(id, settings)?;

    let mut providers = document
        .get("providers")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    match providers
        .iter()
        .position(|entry| entry.get("name").and_then(Value::as_str) == Some(id))
    {
        Some(position) => providers[position] = entry,
        None => providers.push(entry),
    }

    let belongs = |model: &Value| model.get("provider").and_then(Value::as_str) == Some(id);
    let mut models = document
        .get("models")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    let first = models.iter().position(belongs).unwrap_or(models.len());
    models.retain(|model| !belongs(model));
    let first = first.min(models.len());
    models.splice(first..first, new_models);

    Ok(vec![
        PatchOp::set(&["providers"], Value::Array(providers)),
        PatchOp::set(&["models"], Value::Array(models)),
    ])
}

/// Removes the card's provider entry and every model that belongs to it.
pub fn remove_provider(provider_id: &str) -> Result<(), String> {
    let file = paths::target_file(AppType::Copilot, "main");
    remove_provider_at(&file, provider_id)
}

fn remove_provider_at(file: &Path, provider_id: &str) -> Result<(), String> {
    let existing = match fs::read_to_string(file) {
        Ok(text) => text,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(()),
        Err(error) => return Err(format!("Failed to read {}: {error}", file.display())),
    };
    if existing.trim().is_empty() {
        return Ok(());
    }
    let document = read_document(file)?;

    let mut providers = document
        .get("providers")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    providers.retain(|entry| entry.get("name").and_then(Value::as_str) != Some(provider_id));
    let mut models = document
        .get("models")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    models.retain(|model| model.get("provider").and_then(Value::as_str) != Some(provider_id));

    let ops = vec![
        PatchOp::set(&["providers"], Value::Array(providers)),
        PatchOp::set(&["models"], Value::Array(models)),
    ];
    let content = json_patch::apply(&existing, &ops)?;
    crate::ccs::switch::atomic_write(file, &content)
}

/// Reads `providers.json`; a missing or empty file is an empty document.
fn read_document(file: &Path) -> Result<Value, String> {
    let contents = match fs::read_to_string(file) {
        Ok(contents) => contents,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(json!({})),
        Err(error) => return Err(format!("Failed to read {}: {error}", file.display())),
    };
    if contents.trim().is_empty() {
        return Ok(json!({}));
    }
    let document: Value = serde_json::from_str(&contents)
        .map_err(|error| format!("Invalid GitHub Copilot CLI providers.json: {error}"))?;
    if !document.is_object() {
        return Err("GitHub Copilot CLI providers.json must be a JSON object".to_string());
    }
    for key in ["providers", "models"] {
        if document.get(key).is_some_and(|value| !value.is_array()) {
            return Err(format!(
                "GitHub Copilot CLI providers.json '{key}' must be an array"
            ));
        }
    }
    Ok(document)
}

fn provider_entry(id: &str, settings: &Value) -> Result<Value, String> {
    let provider = settings
        .get("provider")
        .and_then(Value::as_object)
        .ok_or_else(|| "GitHub Copilot CLI provider must be an object".to_string())?;
    let mut entry = Map::new();
    entry.insert("name".into(), json!(id));
    for (key, value) in provider {
        if key != "name" {
            entry.insert(key.clone(), value.clone());
        }
    }
    Ok(Value::Object(entry))
}

fn model_entries(id: &str, settings: &Value) -> Result<Vec<Value>, String> {
    let Some(models) = settings.get("models") else {
        return Ok(Vec::new());
    };
    let models = models
        .as_array()
        .ok_or_else(|| "GitHub Copilot CLI models must be an array".to_string())?;
    let mut entries = Vec::with_capacity(models.len());
    for model in models {
        let model = model
            .as_object()
            .ok_or_else(|| "GitHub Copilot CLI models must be objects".to_string())?;
        let mut entry = Map::new();
        if let Some(model_id) = model.get("id") {
            entry.insert("id".into(), model_id.clone());
        }
        entry.insert("provider".into(), json!(id));
        for (key, value) in model {
            if key != "id" && key != "provider" {
                entry.insert(key.clone(), value.clone());
            }
        }
        if !entry.contains_key("maxPromptTokens") {
            if let Some(prompt) = derived_max_prompt_tokens(&entry) {
                entry.insert("maxPromptTokens".into(), json!(prompt));
            }
        }
        entries.push(Value::Object(entry));
    }
    Ok(entries)
}

/// Copilot caps input at `maxPromptTokens`; derive it from the window and output.
fn derived_max_prompt_tokens(model: &Map<String, Value>) -> Option<u64> {
    let context = model.get("maxContextWindowTokens")?.as_f64()?;
    let output = model.get("maxOutputTokens")?.as_f64()?;
    let prompt = context - output;
    (context.is_finite()
        && output.is_finite()
        && output >= 0.0
        && prompt >= 1.0
        && prompt.fract() == 0.0
        && prompt <= u32::MAX as f64)
        .then_some(prompt as u64)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_file(name: &str, contents: &str) -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!("ccs-copilot-{}-{}", std::process::id(), name));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let file = dir.join("providers.json");
        fs::write(&file, contents).unwrap();
        file
    }

    fn card() -> Value {
        json!({
            "provider": {
                "type": "openai",
                "baseUrl": "https://x",
                "apiKey": "secret"
            },
            "models": [
                {
                    "id": "m1",
                    "maxContextWindowTokens": 128000,
                    "maxOutputTokens": 8000
                }
            ]
        })
    }

    #[test]
    fn projects_the_card_and_keeps_other_cards() {
        let file = temp_file(
            "merge",
            r#"{
                "providers": [
                    { "name": "other", "type": "openai", "baseUrl": "https://o" }
                ],
                "models": [
                    { "id": "om", "provider": "other" }
                ]
            }"#,
        );
        let ops = project_ops(&file, "demo", &card()).unwrap();
        let content = json_patch::apply(&fs::read_to_string(&file).unwrap(), &ops).unwrap();
        let parsed: Value = serde_json::from_str(&content).unwrap();
        assert_eq!(parsed["providers"].as_array().unwrap().len(), 2);
        assert_eq!(parsed["providers"][1]["name"], "demo");
        assert!(parsed["providers"][1].get("apiKey").is_some());
        assert_eq!(parsed["models"][0]["provider"], "other");
        assert_eq!(parsed["models"][1]["id"], "m1");
        assert_eq!(parsed["models"][1]["provider"], "demo");
        assert_eq!(parsed["models"][1]["maxPromptTokens"], 120000);
        let _ = fs::remove_dir_all(file.parent().unwrap());
    }

    #[test]
    fn replaces_an_existing_card_in_place() {
        let file = temp_file(
            "replace",
            r#"{
                "providers": [
                    { "name": "demo", "type": "openai", "baseUrl": "https://old" }
                ],
                "models": [
                    { "id": "old", "provider": "demo" }
                ]
            }"#,
        );
        let ops = project_ops(&file, "demo", &card()).unwrap();
        let content = json_patch::apply(&fs::read_to_string(&file).unwrap(), &ops).unwrap();
        let parsed: Value = serde_json::from_str(&content).unwrap();
        assert_eq!(parsed["providers"].as_array().unwrap().len(), 1);
        assert_eq!(parsed["providers"][0]["baseUrl"], "https://x");
        assert_eq!(parsed["models"].as_array().unwrap().len(), 1);
        assert_eq!(parsed["models"][0]["id"], "m1");
        let _ = fs::remove_dir_all(file.parent().unwrap());
    }

    #[test]
    fn removes_only_the_named_card() {
        let file = temp_file(
            "remove",
            r#"{
                "providers": [
                    { "name": "demo", "type": "openai" },
                    { "name": "other", "type": "openai" }
                ],
                "models": [
                    { "id": "a", "provider": "demo" },
                    { "id": "b", "provider": "other" }
                ]
            }"#,
        );
        remove_provider_at(&file, "demo").unwrap();
        let parsed: Value = serde_json::from_str(&fs::read_to_string(&file).unwrap()).unwrap();
        assert_eq!(parsed["providers"].as_array().unwrap().len(), 1);
        assert_eq!(parsed["providers"][0]["name"], "other");
        assert_eq!(parsed["models"].as_array().unwrap().len(), 1);
        assert_eq!(parsed["models"][0]["provider"], "other");
        let _ = fs::remove_dir_all(file.parent().unwrap());
    }

    #[test]
    fn a_broken_file_is_an_error_not_a_panic() {
        let file = temp_file("broken", "{not json");
        assert!(project_ops(&file, "demo", &card()).is_err());
        assert!(remove_provider_at(&file, "demo").is_err());
        let _ = fs::remove_dir_all(file.parent().unwrap());
    }
}
