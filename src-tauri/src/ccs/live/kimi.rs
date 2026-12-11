//! Kimi Code live reader (B3).
//!
//! Reads every provider under `providers` in `~/.kimi-code/config.toml` and
//! attaches the `models` rows whose `provider` field names it.

use std::fs;
use std::path::Path;

use serde_json::{json, Value};

use crate::ccs::app_type::AppType;
use crate::ccs::paths;
use crate::ccs::project::LiveProvider;
use crate::ccs::provider::Provider;

pub fn read_live() -> Result<Vec<LiveProvider>, String> {
    read_live_at(&paths::target_file(AppType::Kimi, "main"))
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
    let document: Value = toml::from_str(&contents)
        .map_err(|_| "Invalid Kimi Code TOML configuration".to_string())?;

    let providers = match document.get("providers") {
        None | Some(Value::Null) => return Ok(Vec::new()),
        Some(Value::Object(providers)) => providers,
        Some(_) => return Err("Kimi Code providers must be an object".to_string()),
    };
    let models = document
        .get("models")
        .and_then(Value::as_object)
        .cloned()
        .unwrap_or_default();

    let mut live = Vec::with_capacity(providers.len());
    for (id, provider) in providers {
        if !provider.is_object() {
            continue;
        }
        let owned: serde_json::Map<String, Value> = models
            .iter()
            .filter(|(_, model)| model.get("provider").and_then(Value::as_str) == Some(id))
            .map(|(key, model)| (key.clone(), model.clone()))
            .collect();
        live.push(LiveProvider {
            id: id.clone(),
            name: id.clone(),
            settings_config: json!({ "provider": provider, "models": owned }),
            meta: None,
        });
    }
    Ok(live)
}

pub fn read_live_default() -> Result<Option<Provider>, String> {
    Ok(None)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_file(name: &str, contents: &str) -> std::path::PathBuf {
        let dir =
            std::env::temp_dir().join(format!("ccs-kimi-live-{}-{}", std::process::id(), name));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let file = dir.join("config.toml");
        fs::write(&file, contents).unwrap();
        file
    }

    #[test]
    fn reads_providers_with_their_models() {
        let file = temp_file(
            "read",
            "[providers.a]\ntype = \"openai\"\nbase_url = \"https://a\"\n\n[providers.b]\ntype = \"anthropic\"\n\n[models.ma]\nprovider = \"a\"\nmodel = \"m1\"\n\n[models.mb]\nprovider = \"b\"\nmodel = \"m2\"\n",
        );
        let providers = read_live_at(&file).unwrap();
        assert_eq!(providers.len(), 2);
        assert_eq!(providers[0].id, "a");
        assert_eq!(providers[0].settings_config["provider"]["type"], "openai");
        assert_eq!(providers[0].settings_config["models"]["ma"]["model"], "m1");
        assert!(providers[0].settings_config.pointer("/models/mb").is_none());
        assert_eq!(providers[1].settings_config["models"]["mb"]["model"], "m2");
        let _ = fs::remove_dir_all(file.parent().unwrap());
    }

    #[test]
    fn rejects_a_non_object_providers_section() {
        let file = temp_file("bad", "providers = []\n");
        assert!(read_live_at(&file).unwrap_err().contains("providers"));
        let _ = fs::remove_dir_all(file.parent().unwrap());
    }

    #[test]
    fn a_broken_file_is_an_error_not_a_panic() {
        let file = temp_file("broken", "this is not toml = =");
        assert!(read_live_at(&file).is_err());
        let _ = fs::remove_dir_all(file.parent().unwrap());
    }
}
