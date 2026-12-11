//! CodeBuddy projection (B4).
//!
//! CodeBuddy keeps user-level custom models in `<config dir>/models.json`. One
//! provider row is one model entry: the provider id is the entry id, and the
//! stored `settings_config` is the entry body (name, vendor, full
//! `chat/completions` url, apiKey and capability flags). Rows created from the
//! documented `{ url, apiKey, models: [...] }` shape expand to one entry per
//! model instead, tagged with `ccSwitchProviderId`.
//!
//! Everything else in the file — other entries, `availableModels`, unknown
//! top-level keys and the entry order — is preserved. The file must stay strict
//! JSON: CodeBuddy ignores it entirely when it contains comments.

use std::collections::HashSet;
use std::fs;
use std::path::{Path, PathBuf};

use serde_json::{json, Map, Value};

use crate::ccs::app_type::AppType;
use crate::ccs::patch::{jsonc_patch, PatchOp};
use crate::ccs::paths;
use crate::ccs::provider::Provider;
use crate::ccs::switch::atomic_write;

/// Owner marker used by the expanded multi-model shape. A single-model row
/// needs no marker because its id is the entry id.
const OWNER_FIELD: &str = "ccSwitchProviderId";

/// Provider-level fields copied into each expanded entry unless the model
/// declares its own value.
const SHARED_FIELDS: [&str; 4] = ["vendor", "url", "apiKey", "api"];

/// CodeBuddy lists custom models as `custom-local:<id>` and accepts either form.
const CUSTOM_MODEL_PREFIX: &str = "custom-local:";

/// Additive app: no global key belongs to a single provider.
pub fn is_floor_path(_path: &[String]) -> bool {
    false
}

fn config_file() -> PathBuf {
    paths::target_file(AppType::Codebuddy, "main")
}

fn settings_file() -> PathBuf {
    paths::config_dir(AppType::Codebuddy).join("settings.json")
}

/// Projects the provider into the merged `models.json` document.
pub fn project(provider: &Provider) -> Result<Vec<PatchOp>, String> {
    if !is_projectable(&provider.settings_config) {
        return Ok(Vec::new());
    }
    let document = project_at(&config_file(), provider)?;
    Ok(vec![PatchOp::set(&[], document)])
}

/// A row without a url and without a model list has nothing to write; the A0
/// form skeleton lands here instead of producing an invalid entry.
fn is_projectable(config: &Value) -> bool {
    config
        .get("url")
        .and_then(Value::as_str)
        .is_some_and(|url| !url.trim().is_empty())
        || config
            .get("models")
            .and_then(Value::as_array)
            .is_some_and(|models| !models.is_empty())
}

fn project_at(file: &Path, provider: &Provider) -> Result<Value, String> {
    let mut document = read_document(file)?;
    let existing = models_of(&document)?;
    let entries = expand_entries(provider)?;

    let added_ids: Vec<String> = entries
        .iter()
        .filter_map(|entry| entry_id(entry).map(str::to_string))
        .collect();
    let owned: HashSet<String> = added_ids.iter().cloned().collect();

    // Replace this provider's entries, keep every other entry (including a
    // user's own models and models from other providers) untouched.
    let mut kept: Vec<Value> = existing
        .into_iter()
        .filter(|entry| {
            let id = entry_id(entry);
            !(id.is_some_and(|id| owned.contains(id))
                || owner_of(entry) == Some(provider.id.as_str()))
        })
        .collect();
    kept.extend(entries);

    document.insert("models".into(), Value::Array(kept));
    // A non-empty availableModels hides every model it does not list, so a
    // newly managed model has to be added to the picker.
    if let Some(Value::Array(available)) = document.get_mut("availableModels") {
        if !available.is_empty() {
            for id in &added_ids {
                if !available.iter().any(|value| value.as_str() == Some(id)) {
                    available.push(json!(id));
                }
            }
        }
    }
    Ok(Value::Object(document))
}

/// A single row is stored as one entry whose id is the provider id. The
/// documented list shape expands to one entry per model.
fn expand_entries(provider: &Provider) -> Result<Vec<Value>, String> {
    let config = provider
        .settings_config
        .as_object()
        .ok_or_else(|| "CodeBuddy provider config must be a JSON object".to_string())?;

    if let Some(models) = config.get("models") {
        let models = models
            .as_array()
            .ok_or_else(|| "CodeBuddy provider \"models\" must be an array".to_string())?;
        if models.is_empty() {
            return Err("Add at least one CodeBuddy model".to_string());
        }
        let single = models.len() == 1;
        let mut seen = HashSet::new();
        let mut entries = Vec::new();
        for model in models {
            let mut entry = model
                .as_object()
                .cloned()
                .ok_or_else(|| "Each CodeBuddy model must be a JSON object".to_string())?;
            let id = entry
                .get("id")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|id| !id.is_empty())
                .map(str::to_string)
                .or_else(|| single.then(|| provider.id.clone()))
                .ok_or_else(|| "Every CodeBuddy model needs a model ID".to_string())?;
            if !seen.insert(id.clone()) {
                return Err(format!("Duplicate CodeBuddy model ID '{id}'"));
            }
            for field in SHARED_FIELDS {
                if entry.contains_key(field) {
                    continue;
                }
                if let Some(value) = config.get(field).filter(|value| !is_blank(value)) {
                    entry.insert(field.into(), value.clone());
                }
            }
            validate_entry(&id, &entry)?;
            entry.insert("id".into(), json!(id));
            entry.insert(OWNER_FIELD.into(), json!(provider.id));
            entries.push(Value::Object(entry));
        }
        return Ok(entries);
    }

    let mut entry = config.clone();
    validate_entry(&provider.id, &entry)?;
    entry.insert("id".into(), json!(provider.id));
    Ok(vec![Value::Object(entry)])
}

fn validate_entry(id: &str, entry: &Map<String, Value>) -> Result<(), String> {
    let url = entry
        .get("url")
        .and_then(Value::as_str)
        .map(str::trim)
        .unwrap_or_default();
    if url.is_empty() {
        return Err(format!("CodeBuddy model '{id}' needs an endpoint URL"));
    }
    Ok(())
}

/// Removes the provider's entry (and any expanded entries it owns).
pub fn remove_provider(provider_id: &str) -> Result<(), String> {
    let file = config_file();
    if !file.exists() {
        return Ok(());
    }
    let document = read_document(&file)?;
    remove_provider_at(&file, &settings_file(), provider_id, document)
}

fn remove_provider_at(
    file: &Path,
    settings: &Path,
    provider_id: &str,
    mut document: Map<String, Value>,
) -> Result<(), String> {
    // CodeBuddy rejects removing the model its `settings.json` selects.
    if selected_model(settings).as_deref() == Some(provider_id) {
        return Err(
            "Select another default model in CodeBuddy before removing this model".to_string(),
        );
    }
    let models = models_of(&document)?;
    let before = models.len();
    let kept: Vec<Value> = models
        .into_iter()
        .filter(|entry| {
            entry_id(entry) != Some(provider_id) && owner_of(entry) != Some(provider_id)
        })
        .collect();
    if kept.len() == before {
        return Ok(());
    }
    document.insert("models".into(), Value::Array(kept));
    write_document(file, &document)
}

/// The default model in `settings.json` → `model`, with the custom prefix
/// stripped.
fn selected_model(settings: &Path) -> Option<String> {
    let text = fs::read_to_string(settings).ok()?;
    let value = jsonc_patch::parse_value(text.trim_start_matches('\u{feff}')).ok()?;
    value.get("model").and_then(Value::as_str).map(|model| {
        model
            .strip_prefix(CUSTOM_MODEL_PREFIX)
            .unwrap_or(model)
            .to_string()
    })
}

/// Reads `models.json`. It must be strict JSON (CodeBuddy ignores comments);
/// a missing or empty file is an empty document.
pub(crate) fn read_document(path: &Path) -> Result<Map<String, Value>, String> {
    let text = match fs::read_to_string(path) {
        Ok(text) => text,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(Map::new()),
        Err(error) => return Err(format!("Failed to read {}: {error}", path.display())),
    };
    let text = text.trim_start_matches('\u{feff}');
    if text.trim().is_empty() {
        return Ok(Map::new());
    }
    serde_json::from_str::<Value>(text)
        .map_err(|_| {
            "CodeBuddy models.json is not valid JSON (comments and trailing commas are not supported)"
                .to_string()
        })
        .and_then(|value| match value {
            Value::Object(map) => Ok(map),
            _ => Err("CodeBuddy models.json must be a JSON object".to_string()),
        })
}

pub(crate) fn models_of(document: &Map<String, Value>) -> Result<Vec<Value>, String> {
    match document.get("models") {
        None | Some(Value::Null) => Ok(Vec::new()),
        Some(Value::Array(models)) => Ok(models.clone()),
        Some(_) => Err("CodeBuddy models.json \"models\" must be an array".into()),
    }
}

fn write_document(path: &Path, document: &Map<String, Value>) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)
            .map_err(|error| format!("Failed to create {}: {error}", parent.display()))?;
    }
    let json = serde_json::to_string_pretty(&Value::Object(document.clone()))
        .map_err(|error| format!("Failed to serialize CodeBuddy models.json: {error}"))?;
    atomic_write(path, &format!("{json}\n"))
}

fn entry_id(entry: &Value) -> Option<&str> {
    entry
        .get("id")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|id| !id.is_empty())
}

fn owner_of(entry: &Value) -> Option<&str> {
    entry.get(OWNER_FIELD).and_then(Value::as_str)
}

fn is_blank(value: &Value) -> bool {
    match value {
        Value::Null => true,
        Value::String(text) => text.trim().is_empty(),
        _ => false,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_file(name: &str, contents: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("ccs-cb-{}-{name}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let file = dir.join("models.json");
        fs::write(&file, contents).unwrap();
        file
    }

    fn provider(config: Value) -> Provider {
        Provider::new("deepseek-chat".into(), "DeepSeek".into(), config)
    }

    #[test]
    fn writes_one_native_entry_per_provider() {
        let file = temp_file("single", r#"{"models":[],"extra":[1,2]}"#);
        let merged = project_at(
            &file,
            &provider(json!({
                "name": "DeepSeek V3",
                "vendor": "DeepSeek",
                "url": "https://api.deepseek.com/v1/chat/completions",
                "apiKey": "sk-x",
                "supportsToolCall": true
            })),
        )
        .unwrap();
        assert_eq!(merged["models"][0]["id"], "deepseek-chat");
        assert_eq!(
            merged["models"][0]["url"],
            "https://api.deepseek.com/v1/chat/completions"
        );
        assert_eq!(merged["models"][0]["apiKey"], "sk-x");
        assert_eq!(merged["extra"], json!([1, 2]));
        let _ = fs::remove_dir_all(file.parent().unwrap());
    }

    #[test]
    fn documented_model_list_expands_and_replaces_only_what_it_owns() {
        let file = temp_file("list", r#"{"models":[{"id":"user","name":"User"}]}"#);
        let merged = project_at(
            &file,
            &provider(json!({
                "url": "https://e.example/v1/chat/completions",
                "apiKey": "k",
                "models": [{"id": "m1"}, {"id": "m2"}]
            })),
        )
        .unwrap();
        let ids: Vec<&str> = merged["models"]
            .as_array()
            .unwrap()
            .iter()
            .map(|entry| entry["id"].as_str().unwrap())
            .collect();
        assert_eq!(ids, ["user", "m1", "m2"]);
        assert_eq!(merged["models"][1][OWNER_FIELD], "deepseek-chat");
        assert_eq!(
            merged["models"][1]["url"],
            "https://e.example/v1/chat/completions"
        );

        // Reprojecting with a smaller list drops the entries this provider owned.
        let merged = project_at(
            &file,
            &provider(json!({
                "url": "https://e.example/v1/chat/completions",
                "apiKey": "k",
                "models": [{"id": "m1"}]
            })),
        )
        .unwrap();
        let ids: Vec<&str> = merged["models"]
            .as_array()
            .unwrap()
            .iter()
            .map(|entry| entry["id"].as_str().unwrap())
            .collect();
        assert_eq!(ids, ["user", "m1"]);
        let _ = fs::remove_dir_all(file.parent().unwrap());
    }

    #[test]
    fn empty_placeholder_row_projects_nothing() {
        assert!(project(&Provider::new("p".into(), "P".into(), json!({})))
            .unwrap()
            .is_empty());
    }

    #[test]
    fn removes_the_entry_and_refuses_the_default_model() {
        let dir = std::env::temp_dir().join(format!("ccs-cb-remove-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let file = dir.join("models.json");
        let settings = dir.join("settings.json");
        fs::write(&file, r#"{"models":[{"id":"mine"},{"id":"keep"}]}"#).unwrap();
        fs::write(&settings, r#"{"model":"keep"}"#).unwrap();

        let document = read_document(&file).unwrap();
        remove_provider_at(&file, &settings, "mine", document).unwrap();
        let value: Value = serde_json::from_str(&fs::read_to_string(&file).unwrap()).unwrap();
        assert_eq!(value["models"], json!([{"id": "keep"}]));

        fs::write(&settings, r#"{"model":"custom-local:keep"}"#).unwrap();
        let document = read_document(&file).unwrap();
        let error = remove_provider_at(&file, &settings, "keep", document).unwrap_err();
        assert!(error.contains("Select another default model"));
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn corrupt_config_is_an_english_error() {
        let file = temp_file("corrupt", "{\n  // comment\n  \"models\": []\n}\n");
        let error = project_at(&file, &provider(json!({"url": "https://e.example"}))).unwrap_err();
        assert!(error.contains("not valid JSON"));
        let _ = fs::remove_dir_all(file.parent().unwrap());
    }

    #[test]
    fn empty_file_is_an_empty_document() {
        let file = temp_file("empty", "");
        let merged = project_at(&file, &provider(json!({"url": "https://e.example"}))).unwrap();
        assert_eq!(merged["models"].as_array().unwrap().len(), 1);
        let _ = fs::remove_dir_all(file.parent().unwrap());
    }
}
