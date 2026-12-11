//! Hermes project (B2).
//!
//! Additive: `custom_providers` is a YAML sequence and the newer `providers` is
//! a mapping. A stored provider is the flat native node (`base_url`, `api_key`,
//! `model`, `models`, …). Because a sequence cannot be patched per element, the
//! projection reads the live file, merges the provider into the sequence while
//! keeping every other entry and unknown field, and sets the whole sequence.
//!
//! YAML is written through the shared `yaml_patch`, which reserializes the
//! document: YAML comments are not preserved.

use std::fs;
use std::path::Path;

use serde_json::{Map, Value};

use crate::ccs::app_type::AppType;
use crate::ccs::patch::{yaml_patch, PatchOp};
use crate::ccs::paths;
use crate::ccs::provider::Provider;

/// Additive apps have no global key: operations target the provider id exactly.
pub fn is_floor_path(_path: &[String]) -> bool {
    false
}

/// Parses a YAML config document into JSON. An empty file is an empty mapping.
pub(crate) fn parse_yaml_object(contents: &str, label: &str) -> Result<Value, String> {
    if contents.trim().is_empty() {
        return Ok(Value::Object(Map::new()));
    }
    let value: Value = serde_yml::from_str(contents)
        .map_err(|e| format!("Failed to parse {label} as YAML: {e}"))?;
    match value {
        Value::Null => Ok(Value::Object(Map::new())),
        Value::Object(_) => Ok(value),
        _ => Err(format!("{label} root must be a mapping")),
    }
}

/// Reads the live config, treating a missing file as an empty mapping.
pub(crate) fn read_config_value(file: &Path, label: &str) -> Result<Value, String> {
    let contents = match fs::read_to_string(file) {
        Ok(contents) => contents,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => String::new(),
        Err(error) => return Err(format!("Failed to read {}: {error}", file.display())),
    };
    parse_yaml_object(&contents, label)
}

/// Merges the provider into `custom_providers` (matched by `name`), preserving
/// unknown fields already on disk (plan D13).
fn merge_entry(existing: Option<&Value>, config: &Map<String, Value>, id: &str) -> Value {
    let mut merged = config.clone();
    merged.insert("name".to_string(), Value::String(id.to_string()));
    if let Some(Value::Object(existing)) = existing {
        for (key, value) in existing {
            merged.entry(key.clone()).or_insert_with(|| value.clone());
        }
    }

    // Hermes reads the singular `model` for its runtime and `/model` picker.
    let first_model = match merged.get("models") {
        Some(Value::Object(models)) => models.keys().next().cloned(),
        Some(Value::Array(models)) => models
            .first()
            .and_then(|model| model.get("id"))
            .and_then(Value::as_str)
            .map(str::to_string),
        _ => None,
    };
    if let Some(model) = first_model {
        merged.insert("model".to_string(), Value::String(model));
    }
    Value::Object(merged)
}

fn project_into(existing: &Value, provider: &Provider) -> Result<Vec<PatchOp>, String> {
    let config = provider
        .settings_config
        .as_object()
        .ok_or_else(|| "Hermes provider config must be a JSON object".to_string())?;

    let mut providers: Vec<Value> = existing
        .get("custom_providers")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();

    let position = providers
        .iter()
        .position(|entry| entry.get("name").and_then(Value::as_str) == Some(provider.id.as_str()));
    let merged = merge_entry(
        position.map(|index| &providers[index]),
        config,
        &provider.id,
    );
    match position {
        Some(index) => providers[index] = merged,
        None => providers.push(merged),
    }

    Ok(vec![PatchOp::set(
        &["custom_providers"],
        Value::Array(providers),
    )])
}

/// Writes the provider back into the live `custom_providers` sequence.
pub fn project(provider: &Provider) -> Result<Vec<PatchOp>, String> {
    let file = paths::target_file(AppType::Hermes, "main");
    let existing = read_config_value(&file, "Hermes config")?;
    project_into(&existing, provider)
}

/// Removes the provider from both the list (by name) and the dict (by id).
pub fn remove_provider(provider_id: &str) -> Result<(), String> {
    let file = paths::target_file(AppType::Hermes, "main");
    remove_provider_at(&file, provider_id)
}

fn remove_provider_at(file: &Path, provider_id: &str) -> Result<(), String> {
    let existing = match fs::read_to_string(file) {
        Ok(contents) => contents,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(()),
        Err(error) => return Err(format!("Failed to read {}: {error}", file.display())),
    };
    let mut value = parse_yaml_object(&existing, "Hermes config")?;

    let mut changed = false;
    if let Some(list) = value
        .get_mut("custom_providers")
        .and_then(Value::as_array_mut)
    {
        let before = list.len();
        list.retain(|entry| entry.get("name").and_then(Value::as_str) != Some(provider_id));
        changed |= list.len() != before;
    }
    if let Some(dict) = value.get_mut("providers").and_then(Value::as_object_mut) {
        let before = dict.len();
        dict.retain(|key, entry| {
            key != provider_id && entry.get("name").and_then(Value::as_str) != Some(provider_id)
        });
        changed |= dict.len() != before;
    }
    if !changed {
        return Ok(());
    }

    let mut ops = Vec::new();
    if let Some(list) = value.get("custom_providers") {
        ops.push(PatchOp::set(&["custom_providers"], list.clone()));
    }
    if let Some(dict) = value.get("providers") {
        ops.push(PatchOp::set(&["providers"], dict.clone()));
    }
    let content = yaml_patch::apply(&existing, &ops)?;
    crate::ccs::switch::atomic_write(file, &content)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn temp_file(name: &str, contents: &str) -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!("ccs-hermes-{}-{}", std::process::id(), name));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let file = dir.join("config.yaml");
        fs::write(&file, contents).unwrap();
        file
    }

    #[test]
    fn merges_into_existing_entry_and_keeps_neighbours() {
        let existing = json!({
            "custom_providers": [
                { "name": "keep", "base_url": "https://keep", "custom": 1 },
                { "name": "demo", "base_url": "https://old", "timeout": 9 }
            ],
            "model": { "provider": "keep" }
        });
        let provider = Provider::new(
            "demo".into(),
            "Demo".into(),
            json!({
                "base_url": "https://new",
                "api_key": "k",
                "models": { "m1": { "name": "M1" } }
            }),
        );
        let ops = project_into(&existing, &provider).unwrap();
        assert_eq!(ops[0].path(), &["custom_providers".to_string()]);
        let PatchOp::Set { value, .. } = &ops[0] else {
            panic!("expected set op");
        };
        let list = value.as_array().unwrap();
        assert_eq!(list.len(), 2);
        assert_eq!(list[0]["name"], "keep");
        assert_eq!(list[1]["name"], "demo");
        assert_eq!(list[1]["base_url"], "https://new");
        assert_eq!(list[1]["model"], "m1");
        // Unknown fields on disk survive the merge.
        assert_eq!(list[1]["timeout"], 9);
        assert_eq!(list[0]["custom"], 1);
    }

    #[test]
    fn appends_a_new_provider() {
        let existing = json!({ "custom_providers": [{ "name": "keep" }] });
        let provider = Provider::new(
            "new".into(),
            "New".into(),
            json!({ "base_url": "https://x" }),
        );
        let ops = project_into(&existing, &provider).unwrap();
        let PatchOp::Set { value, .. } = &ops[0] else {
            panic!("expected set op");
        };
        assert_eq!(value.as_array().unwrap().len(), 2);
        assert_eq!(value[1]["name"], "new");
    }

    #[test]
    fn removes_from_list_and_dict() {
        let file = temp_file(
            "remove",
            "custom_providers:\n  - name: demo\n    base_url: https://x\n  - name: keep\nproviders:\n  demo:\n    name: demo\n  other:\n    name: other\nmodel:\n  provider: keep\n",
        );
        remove_provider_at(&file, "demo").unwrap();
        let value = parse_yaml_object(&fs::read_to_string(&file).unwrap(), "test").unwrap();
        let list = value["custom_providers"].as_array().unwrap();
        assert_eq!(list.len(), 1);
        assert_eq!(list[0]["name"], "keep");
        assert!(value["providers"].get("demo").is_none());
        assert!(value["providers"].get("other").is_some());
        assert_eq!(value["model"]["provider"], "keep");
        let _ = fs::remove_dir_all(file.parent().unwrap());
    }
}
