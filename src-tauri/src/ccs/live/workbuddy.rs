//! WorkBuddy live reader (B4).
//!
//! `models.json` stores every custom model as one flat array entry. Entries
//! written by CC Switch carry the provider id in `ccSwitchProviderId`; the
//! reader groups them back into provider rows, shared fields first and each
//! entry reduced to its own overrides — the same shape projection accepts.
//!
//! Entries without an owner are the user's own models and are not imported.

use std::path::Path;

use serde_json::{Map, Value};

use crate::ccs::app_type::AppType;
use crate::ccs::paths;
use crate::ccs::project::workbuddy::{
    models_of, owner_of, read_document, OWNER_FIELD, SHARED_FIELDS,
};
use crate::ccs::project::LiveProvider;
use crate::ccs::provider::Provider;

pub fn read_live() -> Result<Vec<LiveProvider>, String> {
    read_live_at(&paths::target_file(AppType::WorkBuddy, "main"))
}

fn read_live_at(file: &Path) -> Result<Vec<LiveProvider>, String> {
    if !file.exists() {
        return Ok(Vec::new());
    }
    let document = read_document(file)?;

    let mut grouped: Vec<(String, Vec<Value>)> = Vec::new();
    for model in models_of(&document)? {
        let Some(owner) = owner_of(&model) else {
            continue;
        };
        if !model.is_object() {
            continue;
        }
        match grouped.iter_mut().find(|(id, _)| id == owner) {
            Some((_, entries)) => entries.push(model),
            None => grouped.push((owner.to_string(), vec![model])),
        }
    }

    let mut providers = Vec::new();
    for (id, entries) in grouped {
        let mut config = Map::new();
        for field in SHARED_FIELDS {
            if let Some(value) = entries.iter().find_map(|entry| entry.get(field)).cloned() {
                config.insert(field.to_string(), value);
            }
        }
        let models: Vec<Value> = entries
            .into_iter()
            .map(|entry| {
                let mut entry = entry.as_object().cloned().unwrap_or_default();
                entry.remove(OWNER_FIELD);
                // The name projection fills in equals the vendor label; drop it
                // so renaming the vendor changes the displayed name again.
                if entry.get("name") == entry.get("vendor") {
                    entry.remove("name");
                }
                for field in SHARED_FIELDS {
                    if entry.get(field) == config.get(field) {
                        entry.remove(field);
                    }
                }
                Value::Object(entry)
            })
            .collect();
        config.insert("models".into(), Value::Array(models));

        let name = config
            .get("vendor")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|vendor| !vendor.is_empty())
            .unwrap_or(&id)
            .to_string();
        providers.push(LiveProvider {
            id,
            name,
            settings_config: Value::Object(config),
            meta: None,
        });
    }
    Ok(providers)
}

pub fn read_live_default() -> Result<Option<Provider>, String> {
    Ok(None)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::ccs::project::workbuddy::project_at;

    fn temp_file(name: &str, contents: &str) -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!("ccs-wb-live-{}-{name}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let file = dir.join("models.json");
        std::fs::write(&file, contents).unwrap();
        file
    }

    #[test]
    fn groups_entries_by_owner_and_skips_user_models() {
        let file = temp_file(
            "group",
            r#"{"models":[
                {"id":"user-model","name":"User"},
                {"id":"m1","name":"Vendor","vendor":"Vendor","url":"https://e","apiKey":"k","ccSwitchProviderId":"card-1"},
                {"id":"m2","vendor":"Vendor","url":"https://e","apiKey":"k","ccSwitchProviderId":"card-1"}
            ]}"#,
        );
        let providers = read_live_at(&file).unwrap();
        assert_eq!(providers.len(), 1);
        let provider = &providers[0];
        assert_eq!(provider.id, "card-1");
        assert_eq!(provider.name, "Vendor");
        assert_eq!(provider.settings_config["url"], "https://e");
        assert_eq!(provider.settings_config["apiKey"], "k");
        let models = provider.settings_config["models"].as_array().unwrap();
        assert_eq!(models.len(), 2);
        assert_eq!(models[0]["id"], "m1");
        // The generated name and the shared fields are not repeated per entry.
        assert!(models[0].get("name").is_none());
        assert!(models[0].get("url").is_none());
        assert_eq!(models[1]["id"], "m2");
        let _ = std::fs::remove_dir_all(file.parent().unwrap());
    }

    #[test]
    fn live_rows_round_trip_through_projection() {
        let file = temp_file(
            "roundtrip",
            r#"{"models":[{"id":"m1","vendor":"Vendor","url":"https://e","apiKey":"k","ccSwitchProviderId":"card-1"}]}"#,
        );
        let live = read_live_at(&file).unwrap().remove(0);
        let provider = Provider::new(live.id, live.name, live.settings_config);
        let projected = project_at(&file, &provider).unwrap();
        assert_eq!(projected["models"][0]["id"], "m1");
        assert_eq!(projected["models"][0]["ccSwitchProviderId"], "card-1");
        assert_eq!(projected["models"][0]["url"], "https://e");
        let _ = std::fs::remove_dir_all(file.parent().unwrap());
    }

    #[test]
    fn missing_file_is_empty() {
        let file = std::env::temp_dir()
            .join("ccs-wb-live-missing")
            .join("models.json");
        assert!(read_live_at(&file).unwrap().is_empty());
    }

    #[test]
    fn invalid_file_is_an_english_error() {
        let file = temp_file("invalid", "{broken");
        let error = read_live_at(&file).unwrap_err();
        assert!(error.contains("Failed to parse WorkBuddy models.json"));
        let _ = std::fs::remove_dir_all(file.parent().unwrap());
    }
}
