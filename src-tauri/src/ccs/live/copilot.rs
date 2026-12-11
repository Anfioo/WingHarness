//! GitHub Copilot CLI live reader (B3).
//!
//! Groups the `providers` and `models` arrays of `~/.copilot/providers.json`
//! back into bring-your-own-model cards (`{ provider, models }`). A derived
//! `maxPromptTokens` is dropped so the card reflects what the user entered.

use std::collections::HashSet;
use std::fs;
use std::path::Path;

use serde_json::{json, Map, Value};

use crate::ccs::app_type::AppType;
use crate::ccs::paths;
use crate::ccs::project::LiveProvider;
use crate::ccs::provider::Provider;

pub fn read_live() -> Result<Vec<LiveProvider>, String> {
    read_live_at(&paths::target_file(AppType::Copilot, "main"))
}

fn read_live_at(file: &Path) -> Result<Vec<LiveProvider>, String> {
    let contents = match fs::read_to_string(file) {
        Ok(contents) => contents,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(error) => return Err(format!("Failed to read {}: {error}", file.display())),
    };
    if contents.trim().is_empty() {
        return Ok(Vec::new());
    }
    let document: Value = serde_json::from_str(&contents)
        .map_err(|error| format!("Invalid GitHub Copilot CLI providers.json: {error}"))?;
    if !document.is_object() {
        return Err("GitHub Copilot CLI providers.json must be a JSON object".to_string());
    }
    let providers = document
        .get("providers")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    let models = document
        .get("models")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();

    let mut seen = HashSet::new();
    let mut live = Vec::new();
    for entry in providers {
        let Some(name) = entry
            .get("name")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|name| !name.is_empty())
        else {
            continue;
        };
        if !entry.is_object() || !seen.insert(name.to_string()) {
            continue;
        }
        let mut provider = entry.as_object().cloned().unwrap_or_default();
        provider.remove("name");
        let owned: Vec<Value> = models
            .iter()
            .filter(|model| model.get("provider").and_then(Value::as_str) == Some(name))
            .filter_map(|model| {
                let mut model = model.as_object()?.clone();
                model.remove("provider");
                if let Some(prompt) = model.get("maxPromptTokens").and_then(Value::as_f64) {
                    if derived_max_prompt_tokens(&model)
                        .is_some_and(|derived| derived as f64 == prompt)
                    {
                        model.remove("maxPromptTokens");
                    }
                }
                Some(Value::Object(model))
            })
            .collect();
        live.push(LiveProvider {
            id: name.to_string(),
            name: name.to_string(),
            settings_config: json!({ "provider": provider, "models": owned }),
            meta: None,
        });
    }
    Ok(live)
}

pub fn read_live_default() -> Result<Option<Provider>, String> {
    Ok(None)
}

/// Mirrors the projection's derived default (window minus output).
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
        let dir =
            std::env::temp_dir().join(format!("ccs-copilot-live-{}-{}", std::process::id(), name));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let file = dir.join("providers.json");
        fs::write(&file, contents).unwrap();
        file
    }

    #[test]
    fn groups_arrays_into_cards() {
        let file = temp_file(
            "read",
            r#"{
                "providers": [
                    { "name": "a", "type": "openai", "baseUrl": "https://a", "apiKey": "k" },
                    { "name": "b", "type": "openai", "baseUrl": "https://b" }
                ],
                "models": [
                    { "id": "m1", "provider": "a", "maxContextWindowTokens": 128000, "maxOutputTokens": 8000, "maxPromptTokens": 120000 },
                    { "id": "m2", "provider": "b" }
                ]
            }"#,
        );
        let providers = read_live_at(&file).unwrap();
        assert_eq!(providers.len(), 2);
        assert_eq!(providers[0].id, "a");
        assert!(providers[0].settings_config["provider"]
            .get("name")
            .is_none());
        assert_eq!(
            providers[0].settings_config["provider"]["baseUrl"],
            "https://a"
        );
        assert_eq!(providers[0].settings_config["models"][0]["id"], "m1");
        assert!(providers[0].settings_config["models"][0]
            .get("provider")
            .is_none());
        // The derived prompt limit is not part of the user's card.
        assert!(providers[0].settings_config["models"][0]
            .get("maxPromptTokens")
            .is_none());
        assert_eq!(providers[1].settings_config["models"][0]["id"], "m2");
        let _ = fs::remove_dir_all(file.parent().unwrap());
    }

    #[test]
    fn a_broken_file_is_an_error_not_a_panic() {
        let file = temp_file("broken", "{not json");
        assert!(read_live_at(&file).is_err());
        let _ = fs::remove_dir_all(file.parent().unwrap());
    }
}
