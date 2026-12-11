//! CodeBuddy live reader (B4).
//!
//! Each native `models.json` entry is one provider: the entry id is the model
//! id CodeBuddy selects with `/model`, and the entry body is exactly what a
//! provider row stores in `settings_config`. The first entry wins when the same
//! id appears twice, matching the app.

use std::path::Path;

use serde_json::Value;

use crate::ccs::app_type::AppType;
use crate::ccs::paths;
use crate::ccs::project::codebuddy::{models_of, read_document};
use crate::ccs::project::LiveProvider;
use crate::ccs::provider::Provider;

pub fn read_live() -> Result<Vec<LiveProvider>, String> {
    read_live_at(&paths::target_file(AppType::Codebuddy, "main"))
}

fn read_live_at(file: &Path) -> Result<Vec<LiveProvider>, String> {
    if !file.exists() {
        return Ok(Vec::new());
    }
    let document = read_document(file)?;

    let mut providers: Vec<LiveProvider> = Vec::new();
    for entry in models_of(&document)? {
        if !entry.is_object() {
            continue;
        }
        let Some(id) = entry
            .get("id")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|id| !id.is_empty())
        else {
            continue;
        };
        let name = entry
            .get("name")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|name| !name.is_empty())
            .unwrap_or(id)
            .to_string();
        if providers.iter().any(|provider| provider.id == id) {
            continue;
        }
        providers.push(LiveProvider {
            id: id.to_string(),
            name,
            settings_config: entry.clone(),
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

    fn temp_file(name: &str, contents: &str) -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!("ccs-cb-live-{}-{name}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let file = dir.join("models.json");
        std::fs::write(&file, contents).unwrap();
        file
    }

    #[test]
    fn reads_one_provider_per_entry() {
        let file = temp_file(
            "entries",
            r#"{"models":[
                {"id":"m1","name":"One","url":"https://e/v1/chat/completions","apiKey":"k"},
                {"id":"m2","url":"https://e/v1/chat/completions"},
                {"id":"m1","name":"Duplicate"}
            ]}"#,
        );
        let providers = read_live_at(&file).unwrap();
        assert_eq!(providers.len(), 2);
        assert_eq!(providers[0].id, "m1");
        assert_eq!(providers[0].name, "One");
        assert_eq!(providers[0].settings_config["apiKey"], "k");
        // The duplicate id keeps the first entry.
        assert_eq!(providers[0].settings_config["name"], "One");
        assert_eq!(providers[1].id, "m2");
        // No name field: the id is used.
        assert_eq!(providers[1].name, "m2");
        let _ = std::fs::remove_dir_all(file.parent().unwrap());
    }

    #[test]
    fn skips_entries_without_an_id() {
        let file = temp_file("no-id", r#"{"models":[{"name":"nameless"}]}"#);
        assert!(read_live_at(&file).unwrap().is_empty());
        let _ = std::fs::remove_dir_all(file.parent().unwrap());
    }

    #[test]
    fn missing_file_is_empty() {
        let file = std::env::temp_dir()
            .join("ccs-cb-live-missing")
            .join("models.json");
        assert!(read_live_at(&file).unwrap().is_empty());
    }

    #[test]
    fn invalid_file_is_an_english_error() {
        let file = temp_file("invalid", r#"{"models": {"a": 1}}"#);
        let error = read_live_at(&file).unwrap_err();
        assert!(error.contains("must be an array"));
        let _ = std::fs::remove_dir_all(file.parent().unwrap());
    }
}
