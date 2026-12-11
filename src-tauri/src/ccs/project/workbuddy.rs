//! WorkBuddy projection (B4).
//!
//! WorkBuddy keeps every custom model in one shared array in
//! `<config dir>/models.json`. A provider projects to one entry per model, and
//! each entry carries its owner id in `ccSwitchProviderId` (WorkBuddy leaves
//! unknown fields untouched). Projection is additive: entries owned by other
//! providers, user-added models, the top-level keys and the array order are
//! preserved.
//!
//! The two editions (`.workbuddy` for the CN build, `.workbuddy-ai` for the
//! global one) share the same provider cards, so removal cleans both files.

use std::collections::HashSet;
use std::fs;
use std::path::{Path, PathBuf};

use serde_json::{json, Map, Value};

use crate::ccs::app_type::AppType;
use crate::ccs::patch::PatchOp;
use crate::ccs::paths;
use crate::ccs::provider::Provider;
use crate::ccs::settings;
use crate::ccs::switch::atomic_write;

/// Owner marker written into every managed entry. WorkBuddy preserves unknown
/// fields, so it survives a round trip through the app.
pub(crate) const OWNER_FIELD: &str = "ccSwitchProviderId";

/// Provider-level fields copied down into each model entry unless the model
/// declares its own value.
pub(crate) const SHARED_FIELDS: [&str; 4] = ["vendor", "url", "apiKey", "api"];

const CN_DIR: &str = ".workbuddy";
const GLOBAL_DIR: &str = ".workbuddy-ai";

/// Additive app: no global key belongs to a single provider.
pub fn is_floor_path(_path: &[String]) -> bool {
    false
}

/// Path of the current edition's `models.json`.
fn config_file() -> PathBuf {
    paths::target_file(AppType::WorkBuddy, "main")
}

/// Projects the provider into the merged `models.json` document.
pub fn project(provider: &Provider) -> Result<Vec<PatchOp>, String> {
    if !is_projectable(&provider.settings_config) {
        return Ok(Vec::new());
    }
    let document = project_at(&config_file(), provider)?;
    Ok(vec![PatchOp::set(&[], document)])
}

/// A row with no model entries has nothing to write. Placeholder rows (the A0
/// form skeleton) land here instead of producing an empty or invalid file.
fn is_projectable(config: &Value) -> bool {
    config
        .get("models")
        .and_then(Value::as_array)
        .is_some_and(|models| !models.is_empty())
}

/// Merges the provider's entries into the document read from `file`.
pub(crate) fn project_at(file: &Path, provider: &Provider) -> Result<Value, String> {
    let mut document = read_document(file)?;
    let existing = models_of(&document)?;
    let entries = expand_entries(provider)?;

    let removed_ids: Vec<String> = existing
        .iter()
        .filter(|model| owner_of(model) == Some(provider.id.as_str()))
        .filter_map(|model| model_id(model).map(str::to_string))
        .collect();
    let added_ids: Vec<String> = entries
        .iter()
        .filter_map(|model| model_id(model).map(str::to_string))
        .collect();

    let mut kept: Vec<Value> = existing
        .into_iter()
        .filter(|model| owner_of(model) != Some(provider.id.as_str()))
        .collect();

    // WorkBuddy keys models by id; two cards may not declare the same model.
    if let Some(conflict) = kept
        .iter()
        .filter_map(model_id)
        .find(|id| added_ids.iter().any(|added| added == id))
    {
        return Err(format!(
            "WorkBuddy model '{conflict}' is already used by another provider"
        ));
    }

    kept.extend(entries);
    document.insert("models".into(), Value::Array(kept));
    sync_available_models(&mut document, &removed_ids, &added_ids);
    Ok(Value::Object(document))
}

/// Expands `{ vendor, url, apiKey, api, models: [...] }` into native entries.
fn expand_entries(provider: &Provider) -> Result<Vec<Value>, String> {
    let config = provider
        .settings_config
        .as_object()
        .ok_or_else(|| "WorkBuddy provider config must be a JSON object".to_string())?;
    let models = config
        .get("models")
        .and_then(Value::as_array)
        .ok_or_else(|| "Add at least one WorkBuddy model".to_string())?;

    let mut seen = HashSet::new();
    let mut entries = Vec::new();
    for model in models {
        let object = model
            .as_object()
            .ok_or_else(|| "Each WorkBuddy model must be a JSON object".to_string())?;
        let id = object
            .get("id")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|id| !id.is_empty())
            .ok_or_else(|| "Every WorkBuddy model needs a model ID".to_string())?;
        if !seen.insert(id.to_string()) {
            return Err(format!("Duplicate WorkBuddy model ID '{id}'"));
        }

        let mut entry = Map::new();
        // Keep the id first so the file stays readable by hand.
        entry.insert("id".into(), json!(id));
        for (key, value) in object {
            if key != "id" && key != OWNER_FIELD {
                entry.insert(key.clone(), value.clone());
            }
        }
        for field in SHARED_FIELDS {
            if entry.contains_key(field) {
                continue;
            }
            if let Some(value) = config.get(field).filter(|value| !is_blank(value)) {
                entry.insert(field.into(), value.clone());
            }
        }
        if entry.get("url").is_none_or(is_blank) {
            return Err(format!("WorkBuddy model '{id}' needs an endpoint URL"));
        }
        // Unnamed models fall back to the vendor label, which is what the
        // WorkBuddy menu renders as "vendor: model".
        if entry.get("name").is_none_or(is_blank) {
            match entry.get("vendor").filter(|value| !is_blank(value)) {
                Some(vendor) => {
                    entry.insert("name".into(), vendor.clone());
                }
                None => {
                    entry.remove("name");
                }
            }
        }
        entry.insert(OWNER_FIELD.into(), Value::String(provider.id.clone()));
        entries.push(Value::Object(entry));
    }
    Ok(entries)
}

/// Keeps a non-empty `availableModels` allow list in sync with the change: an
/// empty or absent list means "show everything", which must stay that way.
fn sync_available_models(document: &mut Map<String, Value>, removed: &[String], added: &[String]) {
    let Some(Value::Array(available)) = document.get_mut("availableModels") else {
        return;
    };
    if available.is_empty() {
        return;
    }
    available.retain(|value| {
        value.as_str().is_none_or(|model| {
            !removed.iter().any(|id| id == model) || added.iter().any(|id| id == model)
        })
    });
    for model in added {
        if !available.iter().any(|value| value.as_str() == Some(model)) {
            available.push(Value::String(model.clone()));
        }
    }
}

/// Removes the provider's entries from both edition files.
///
/// Every existing file is parsed before the first write, so a corrupt file in
/// the other edition cannot leave a half removal behind.
pub fn remove_provider(provider_id: &str) -> Result<(), String> {
    let mut documents = Vec::new();
    for file in config_files() {
        if !file.exists() {
            continue;
        }
        let document = read_document(&file)?;
        documents.push((file, document));
    }

    for (file, document) in documents {
        remove_provider_at(&file, provider_id, document)?;
    }
    Ok(())
}

/// Removes one provider's entries from an already parsed document.
fn remove_provider_at(
    file: &Path,
    provider_id: &str,
    mut document: Map<String, Value>,
) -> Result<(), String> {
    let models = models_of(&document)?;
    let removed_ids: Vec<String> = models
        .iter()
        .filter(|model| owner_of(model) == Some(provider_id))
        .filter_map(|model| model_id(model).map(str::to_string))
        .collect();
    if removed_ids.is_empty() {
        return Ok(());
    }
    let kept: Vec<Value> = models
        .into_iter()
        .filter(|model| owner_of(model) != Some(provider_id))
        .collect();
    document.insert("models".into(), Value::Array(kept));
    sync_available_models(&mut document, &removed_ids, &[]);
    write_document(file, &document)
}

/// The current edition's file (honoring a directory override) plus the other
/// edition's default file.
fn config_files() -> Vec<PathBuf> {
    let current = config_file();
    let edition = settings::load().workbuddy_edition().to_string();
    config_files_for(&paths::home_dir(), current, &edition)
}

fn config_files_for(home: &Path, current: PathBuf, edition: &str) -> Vec<PathBuf> {
    let other = if edition == "cn" { GLOBAL_DIR } else { CN_DIR };
    let other = home.join(other).join("models.json");
    if other == current {
        vec![current]
    } else {
        vec![current, other]
    }
}

/// Reads `models.json`: missing, empty and top-level-array files are accepted.
pub(crate) fn read_document(path: &Path) -> Result<Map<String, Value>, String> {
    let text = match fs::read_to_string(path) {
        Ok(text) => text,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(Map::new()),
        Err(error) => return Err(format!("Failed to read {}: {error}", path.display())),
    };
    let text = text.trim_start_matches('\u{feff}').trim();
    if text.is_empty() {
        return Ok(Map::new());
    }
    match serde_json::from_str::<Value>(text)
        .map_err(|error| format!("Failed to parse WorkBuddy models.json: {error}"))?
    {
        Value::Object(map) => Ok(map),
        Value::Array(models) => {
            let mut map = Map::new();
            map.insert("models".into(), Value::Array(models));
            Ok(map)
        }
        Value::Null => Ok(Map::new()),
        _ => Err("WorkBuddy models.json must be a JSON object".into()),
    }
}

pub(crate) fn models_of(document: &Map<String, Value>) -> Result<Vec<Value>, String> {
    match document.get("models") {
        None | Some(Value::Null) => Ok(Vec::new()),
        Some(Value::Array(models)) => Ok(models.clone()),
        Some(_) => Err("WorkBuddy models.json \"models\" must be an array".into()),
    }
}

fn write_document(path: &Path, document: &Map<String, Value>) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)
            .map_err(|error| format!("Failed to create {}: {error}", parent.display()))?;
    }
    let json = serde_json::to_string_pretty(&Value::Object(document.clone()))
        .map_err(|error| format!("Failed to serialize WorkBuddy models.json: {error}"))?;
    atomic_write(path, &format!("{json}\n"))
}

pub(crate) fn owner_of(model: &Value) -> Option<&str> {
    model.get(OWNER_FIELD).and_then(Value::as_str)
}

pub(crate) fn model_id(model: &Value) -> Option<&str> {
    model
        .get("id")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|id| !id.is_empty())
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
        let dir = std::env::temp_dir().join(format!("ccs-wb-{}-{name}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let file = dir.join("models.json");
        fs::write(&file, contents).unwrap();
        file
    }

    fn provider(config: Value) -> Provider {
        Provider::new("card-1".into(), "Card".into(), config)
    }

    #[test]
    fn projects_entries_with_owner_and_preserves_user_models() {
        let file = temp_file(
            "project",
            r#"{"models":[{"id":"user-model","name":"User"}],"availableModels":["user-model"]}"#,
        );
        let merged = project_at(
            &file,
            &provider(json!({
                "vendor": "Vendor",
                "url": "https://api.example.com/v1/chat/completions",
                "apiKey": "sk-x",
                "models": [{"id": "m1"}, {"id": "m2", "name": "Two"}]
            })),
        )
        .unwrap();

        assert_eq!(merged["models"][0]["id"], "user-model");
        assert_eq!(merged["models"][1]["id"], "m1");
        assert_eq!(merged["models"][1]["name"], "Vendor");
        assert_eq!(
            merged["models"][1]["url"],
            "https://api.example.com/v1/chat/completions"
        );
        assert_eq!(merged["models"][1][OWNER_FIELD], "card-1");
        assert_eq!(merged["models"][2]["name"], "Two");
        assert_eq!(merged["availableModels"], json!(["user-model", "m1", "m2"]));
        let _ = fs::remove_dir_all(file.parent().unwrap());
    }

    #[test]
    fn reprojecting_replaces_only_its_own_entries() {
        let file = temp_file(
            "replace",
            r#"{"models":[
                {"id":"user","name":"User"},
                {"id":"old","name":"Vendor","ccSwitchProviderId":"card-1"}
            ]}"#,
        );
        let merged = project_at(
            &file,
            &provider(json!({
                "url": "https://e.example",
                "models": [{"id": "new", "apiKey": "k"}]
            })),
        )
        .unwrap();
        let ids: Vec<&str> = merged["models"]
            .as_array()
            .unwrap()
            .iter()
            .map(|model| model["id"].as_str().unwrap())
            .collect();
        assert_eq!(ids, ["user", "new"]);
        assert_eq!(merged["models"][1]["apiKey"], "k");
        let _ = fs::remove_dir_all(file.parent().unwrap());
    }

    #[test]
    fn refuses_to_steal_another_providers_model_id() {
        let file = temp_file(
            "conflict",
            r#"{"models":[{"id":"taken","ccSwitchProviderId":"other"}]}"#,
        );
        let error = project_at(
            &file,
            &provider(json!({
                "url": "https://e.example",
                "models": [{"id": "taken"}]
            })),
        )
        .unwrap_err();
        assert!(error.contains("already used by another provider"));
        let _ = fs::remove_dir_all(file.parent().unwrap());
    }

    #[test]
    fn removes_entries_of_one_provider_and_keeps_the_rest() {
        let file = temp_file(
            "remove",
            r#"{"models":[
                {"id":"user"},
                {"id":"mine","ccSwitchProviderId":"card-1"}
            ],"availableModels":["user","mine"]}"#,
        );
        let document = read_document(&file).unwrap();
        remove_provider_at(&file, "card-1", document).unwrap();
        let document: Value = serde_json::from_str(&fs::read_to_string(&file).unwrap()).unwrap();
        assert_eq!(document["models"], json!([{"id": "user"}]));
        assert_eq!(document["availableModels"], json!(["user"]));
        let _ = fs::remove_dir_all(file.parent().unwrap());
    }

    #[test]
    fn empty_and_missing_files_project_cleanly() {
        let dir = std::env::temp_dir().join(format!("ccs-wb-empty-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let file = dir.join("models.json");
        fs::write(&file, "").unwrap();
        let merged = project_at(
            &file,
            &provider(json!({"url": "https://e.example", "models": [{"id": "m"}]})),
        )
        .unwrap();
        assert_eq!(merged["models"][0]["id"], "m");
        let _ = fs::remove_dir_all(&dir);

        // A row with no models has nothing to project.
        assert!(project(&Provider::new("p".into(), "P".into(), json!({})))
            .unwrap()
            .is_empty());
    }

    #[test]
    fn corrupt_file_is_an_english_error() {
        let file = temp_file("corrupt", "{not json");
        let error = project_at(
            &file,
            &provider(json!({"url": "https://e.example", "models": [{"id": "m"}]})),
        )
        .unwrap_err();
        assert!(error.contains("Failed to parse WorkBuddy models.json"));
        let _ = fs::remove_dir_all(file.parent().unwrap());
    }

    #[test]
    fn both_edition_files_are_cleaned() {
        let home = Path::new("C:/Users/test");
        let cn = config_files_for(home, home.join(CN_DIR).join("models.json"), "cn");
        assert_eq!(
            cn,
            vec![
                home.join(CN_DIR).join("models.json"),
                home.join(GLOBAL_DIR).join("models.json")
            ]
        );
        let global = config_files_for(home, home.join(GLOBAL_DIR).join("models.json"), "global");
        assert_eq!(
            global,
            vec![
                home.join(GLOBAL_DIR).join("models.json"),
                home.join(CN_DIR).join("models.json")
            ]
        );
    }
}
