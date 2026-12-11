//! DeepSeek Harness live reader (B3).
//!
//! Merges the `llm-pi-ai` providers of the home patch and every initialized
//! profile (`profiles/<name>/cordis.patch.yml`); the first occurrence of an id
//! wins. A profile that cannot be parsed is skipped, but a broken home patch is
//! an error.

use std::collections::HashSet;
use std::fs;
use std::path::{Path, PathBuf};

use serde_json::{json, Map, Value};

use crate::ccs::app_type::AppType;
use crate::ccs::paths;
use crate::ccs::project::LiveProvider;
use crate::ccs::provider::Provider;

const ENTRY_ID: &str = "llm-pi-ai";
const KNOWN_PROFILES: [&str; 4] = ["web", "desktop", "headless", "acp"];

pub fn read_live() -> Result<Vec<LiveProvider>, String> {
    let home = paths::target_file(AppType::Dsh, "main");
    let mut files = vec![(home, true)];
    files.extend(profile_files(&paths::config_dir(AppType::Dsh)));

    let mut providers: Vec<LiveProvider> = Vec::new();
    let mut seen: HashSet<String> = HashSet::new();
    for (file, authoritative) in files {
        let entries = match read_providers(&file) {
            Ok(entries) => entries,
            Err(error) if !authoritative => {
                eprintln!(
                    "Skipping unreadable DeepSeek Harness profile {}: {error}",
                    file.display()
                );
                continue;
            }
            Err(error) => return Err(error),
        };
        for (id, config) in entries {
            if seen.insert(id.clone()) {
                let name = config
                    .get("name")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|name| !name.is_empty())
                    .unwrap_or(id.as_str())
                    .to_string();
                providers.push(LiveProvider {
                    id,
                    name,
                    settings_config: config,
                    meta: None,
                });
            }
        }
    }
    Ok(providers)
}

pub fn read_live_default() -> Result<Option<Provider>, String> {
    Ok(None)
}

/// Profile patch files in display order, followed by any custom profile folders.
fn profile_files(config_dir: &Path) -> Vec<(PathBuf, bool)> {
    let root = config_dir.join("profiles");
    let mut names: Vec<String> = KNOWN_PROFILES.iter().map(|name| name.to_string()).collect();
    if let Ok(entries) = fs::read_dir(&root) {
        let mut extra: Vec<String> = entries
            .filter_map(Result::ok)
            .filter(|entry| entry.path().is_dir())
            .filter_map(|entry| entry.file_name().to_str().map(str::to_string))
            .filter(|name| !names.contains(name))
            .collect();
        extra.sort();
        names.extend(extra);
    }
    names
        .into_iter()
        .map(|name| (root.join(name).join("cordis.patch.yml"), false))
        .filter(|(file, _)| file.exists())
        .collect()
}

/// Parses one patch file into `(id, editor config)` pairs.
fn read_providers(file: &Path) -> Result<Vec<(String, Value)>, String> {
    let contents = match fs::read_to_string(file) {
        Ok(contents) => contents,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(error) => return Err(format!("Failed to read {}: {error}", file.display())),
    };
    if contents.trim().is_empty() {
        return Ok(Vec::new());
    }
    let value: Value = serde_yml::from_str(&contents)
        .map_err(|_| "Invalid DeepSeek Harness profile YAML".to_string())?;
    let entries = match value {
        Value::Null => return Ok(Vec::new()),
        Value::Array(entries) => entries,
        _ => return Err("Invalid DeepSeek Harness profile YAML".to_string()),
    };

    let mut found: Option<&Value> = None;
    for entry in &entries {
        if entry.get("id").and_then(Value::as_str) == Some(ENTRY_ID) {
            if found.is_some() {
                return Err("Duplicate llm-pi-ai overrides".to_string());
            }
            found = Some(entry);
        }
    }
    let Some(nodes) = found
        .and_then(|entry| entry.pointer("/config/providers"))
        .and_then(Value::as_object)
    else {
        return Ok(Vec::new());
    };

    Ok(nodes
        .iter()
        .filter_map(|(id, native)| editor_config(id, native).map(|config| (id.clone(), config)))
        .collect())
}

/// Converts one native `llm-pi-ai` node back into the stored editor shape.
fn editor_config(id: &str, native: &Value) -> Option<Value> {
    let mut config = native.as_object()?.clone();
    let name = config
        .get("displayName")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|name| !name.is_empty())
        .unwrap_or(id)
        .to_string();
    config.insert("name".into(), json!(name));

    let base_url = config.get("baseURL").cloned().unwrap_or(Value::Null);
    let api_key = config
        .get("apiKey")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    let headers = config.get("headers").cloned().unwrap_or_else(|| json!({}));
    config.insert(
        "options".into(),
        json!({ "baseURL": base_url, "apiKey": api_key, "headers": headers }),
    );

    let mut models = Map::new();
    for model in config
        .get("models")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default()
    {
        let Some(mut model) = model.as_object().cloned() else {
            continue;
        };
        let Some(model_id) = model.get("id").and_then(Value::as_str).map(str::to_string) else {
            continue;
        };
        let mut limit = Map::new();
        for (from, to) in [("contextWindow", "context"), ("maxTokens", "output")] {
            if let Some(value) = model.remove(from) {
                limit.insert(to.into(), value);
            }
        }
        if !limit.is_empty() {
            model.insert("limit".into(), Value::Object(limit));
        }
        if let Some(input) = model.remove("input") {
            model.insert(
                "modalities".into(),
                json!({ "input": input, "output": ["text"] }),
            );
        }
        model.remove("id");
        models.insert(model_id, Value::Object(model));
    }
    config.insert("models".into(), Value::Object(models));

    Some(Value::Object(config))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_dir(name: &str) -> PathBuf {
        let dir =
            std::env::temp_dir().join(format!("ccs-dsh-live-{}-{}", std::process::id(), name));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn reads_the_home_patch_first_and_skips_broken_profiles() {
        let dir = temp_dir("merge");
        let home = dir.join("cordis.patch.yml");
        fs::write(
            &home,
            "- id: llm-pi-ai\n  config:\n    providers:\n      a: {displayName: Alpha, api: openai-completions, baseURL: https://a, models: [{id: m1, contextWindow: 1000, maxTokens: 100}]}\n",
        )
        .unwrap();
        fs::create_dir_all(dir.join("profiles/web")).unwrap();
        fs::write(
            dir.join("profiles/web/cordis.patch.yml"),
            "- id: llm-pi-ai\n  config:\n    providers:\n      a: {displayName: Shadowed}\n      b: {displayName: Beta, baseURL: https://b}\n",
        )
        .unwrap();
        fs::create_dir_all(dir.join("profiles/desktop")).unwrap();
        fs::write(dir.join("profiles/desktop/cordis.patch.yml"), "not: [valid").unwrap();

        let mut files = vec![(home, true)];
        files.extend(profile_files(&dir));
        let mut merged: Vec<LiveProvider> = Vec::new();
        let mut seen = HashSet::new();
        for (file, authoritative) in files {
            let Ok(entries) = read_providers(&file) else {
                continue;
            };
            for (id, config) in entries {
                if seen.insert(id.clone()) {
                    merged.push(LiveProvider {
                        id,
                        name: config["name"].as_str().unwrap_or_default().to_string(),
                        settings_config: config,
                        meta: None,
                    });
                }
            }
        }

        assert_eq!(merged.len(), 2);
        assert_eq!(merged[0].name, "Alpha");
        assert_eq!(
            merged[0].settings_config["models"]["m1"]["limit"]["context"],
            1000
        );
        assert_eq!(merged[1].name, "Beta");
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_broken_home_patch_is_an_error_not_a_panic() {
        let dir = temp_dir("broken");
        let home = dir.join("cordis.patch.yml");
        fs::write(&home, "providers: 42\n").unwrap();
        assert!(read_providers(&home).is_err());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn empty_files_are_empty() {
        let dir = temp_dir("empty");
        let home = dir.join("cordis.patch.yml");
        fs::write(&home, "").unwrap();
        assert!(read_providers(&home).unwrap().is_empty());
        assert!(read_providers(&dir.join("missing.yml")).unwrap().is_empty());
        let _ = fs::remove_dir_all(&dir);
    }
}
