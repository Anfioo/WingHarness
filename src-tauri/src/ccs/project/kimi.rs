//! Kimi Code projection (B3).
//!
//! Additive: a stored provider is `{ provider: {...}, models: { <key>: {...} } }`.
//! `config.toml` keeps every provider under `providers.<id>` and every model under
//! `models.<key>`; a model row is owned by the provider named in its `provider`
//! field. Projecting writes the provider node and the rows that belong to it,
//! leaving other providers and models untouched.

use std::fs;
use std::path::Path;

use serde_json::Value;

use crate::ccs::app_type::AppType;
use crate::ccs::patch::{toml_patch, PatchOp};
use crate::ccs::paths;
use crate::ccs::provider::Provider;

/// Additive apps have no global key: operations target the provider id exactly.
pub fn is_floor_path(_path: &[String]) -> bool {
    false
}

/// Projects the provider into `providers.<id>` and its models into `models.<key>`.
pub fn project(provider: &Provider) -> Result<Vec<PatchOp>, String> {
    let config = provider
        .settings_config
        .as_object()
        .ok_or_else(|| "Kimi Code provider config must be a JSON object".to_string())?;

    let node = config
        .get("provider")
        .cloned()
        .unwrap_or_else(|| Value::Object(Default::default()));
    if !node.is_object() {
        return Err("Kimi Code 'provider' must be a JSON object".to_string());
    }

    let mut ops = vec![PatchOp::set(&["providers", provider.id.as_str()], node)];

    if let Some(models) = config.get("models").and_then(Value::as_object) {
        for (key, model) in models {
            if key.trim().is_empty() || !model.is_object() {
                continue;
            }
            let mut model = model.clone();
            if let Value::Object(map) = &mut model {
                map.insert("provider".to_string(), Value::String(provider.id.clone()));
            }
            ops.push(PatchOp::set(&["models", key.as_str()], model));
        }
    }

    Ok(ops)
}

/// Removes `providers.<id>` and every model row owned by it.
pub fn remove_provider(provider_id: &str) -> Result<(), String> {
    let file = paths::target_file(AppType::Kimi, "main");
    remove_provider_at(&file, provider_id)
}

fn remove_provider_at(file: &Path, provider_id: &str) -> Result<(), String> {
    let existing = match fs::read_to_string(file) {
        Ok(text) => text,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(()),
        Err(error) => return Err(format!("Failed to read {}: {error}", file.display())),
    };
    let document: Value = if existing.trim().is_empty() {
        Value::Object(Default::default())
    } else {
        toml::from_str(&existing).map_err(|_| "Invalid Kimi Code TOML configuration".to_string())?
    };

    let mut ops = vec![PatchOp::remove(&["providers", provider_id])];
    if let Some(models) = document.get("models").and_then(Value::as_object) {
        for (key, model) in models {
            if model.get("provider").and_then(Value::as_str) == Some(provider_id) {
                ops.push(PatchOp::remove(&["models", key.as_str()]));
            }
        }
    }

    let content = toml_patch::apply(&existing, &ops)?;
    crate::ccs::switch::atomic_write(file, &content)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn temp_file(name: &str, contents: &str) -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!("ccs-kimi-{}-{}", std::process::id(), name));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let file = dir.join("config.toml");
        fs::write(&file, contents).unwrap();
        file
    }

    #[test]
    fn projects_the_provider_and_its_models() {
        let provider = Provider::new(
            "demo".into(),
            "Demo".into(),
            json!({
                "provider": { "type": "openai", "base_url": "https://x", "api_key": "k" },
                "models": {
                    "demo-model": { "model": "m1", "max_context_size": 128000 }
                }
            }),
        );
        let ops = project(&provider).unwrap();
        assert_eq!(
            ops[0].path(),
            &["providers".to_string(), "demo".to_string()]
        );
        assert_eq!(
            ops[1].path(),
            &["models".to_string(), "demo-model".to_string()]
        );
        if let PatchOp::Set { value, .. } = &ops[1] {
            assert_eq!(value["provider"], "demo");
            assert_eq!(value["model"], "m1");
        }
    }

    #[test]
    fn empty_settings_still_project_and_keep_other_nodes() {
        let file = temp_file(
            "roundtrip",
            "[providers.other]\ntype = \"openai\"\n\n[models.other-model]\nprovider = \"other\"\nmodel = \"m\"\n",
        );
        let ops = project(&Provider::new("demo".into(), "Demo".into(), json!({}))).unwrap();
        let out = toml_patch::apply(&fs::read_to_string(&file).unwrap(), &ops).unwrap();
        let parsed: Value = toml::from_str(&out).unwrap();
        assert!(parsed.pointer("/providers/demo").is_some());
        assert_eq!(parsed.pointer("/providers/other/type").unwrap(), "openai");
        assert_eq!(
            parsed.pointer("/models/other-model/provider").unwrap(),
            "other"
        );
        let _ = fs::remove_dir_all(file.parent().unwrap());
    }

    #[test]
    fn removes_only_the_named_provider_and_its_models() {
        let file = temp_file(
            "remove",
            "[providers.a]\ntype = \"openai\"\n\n[providers.b]\ntype = \"anthropic\"\n\n[models.ma]\nprovider = \"a\"\nmodel = \"m1\"\n\n[models.mb]\nprovider = \"b\"\nmodel = \"m2\"\n",
        );
        remove_provider_at(&file, "a").unwrap();
        let parsed: Value = toml::from_str(&fs::read_to_string(&file).unwrap()).unwrap();
        assert!(parsed.pointer("/providers/a").is_none());
        assert!(parsed.pointer("/models/ma").is_none());
        assert_eq!(parsed.pointer("/providers/b/type").unwrap(), "anthropic");
        assert_eq!(parsed.pointer("/models/mb/model").unwrap(), "m2");
        let _ = fs::remove_dir_all(file.parent().unwrap());
    }
}
