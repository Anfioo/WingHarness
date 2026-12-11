//! Grok Build (`~/.grok/config.toml`) projector.
//!
//! The provider row uses the official shape `{ "config": "<config.toml text>" }`.
//! Projection writes `models.default` and the whole `[model.<name>]` table chosen by
//! the row. The table is written as a whole because replacing only a few keys would
//! leave the previous provider's `env_key`, model name or credentials behind.
//!
//! An official row (xAI login) has no model table: switching to it clears
//! `models.default` so Grok falls back to its built-in model.
//!
//! Legacy rows whose `settings_config` is already the config.toml structure are
//! still accepted.

use serde_json::{json, Map, Value};

use crate::ccs::patch::PatchOp;
use crate::ccs::project::flatten_config;
use crate::ccs::provider::Provider;

/// Whether a key path in `config.toml` is owned by the provider.
///
/// `models.default` and every table under `model.*` belong to the provider; all
/// other sections stay with the user.
pub fn is_floor_path(path: &[String]) -> bool {
    matches!(path, [models, default] if models == "models" && default == "default")
        || matches!(path, [model, ..] if model == "model")
}

/// Projects a provider into `config.toml` operations.
pub fn project(provider: &Provider) -> Result<Vec<PatchOp>, String> {
    let config = &provider.settings_config;

    // Official row: no custom model table. Keep one operation so the switch engine
    // runs the floor sweep and removes the previous provider's tables.
    if provider.category.as_deref() == Some("official") {
        return Ok(vec![PatchOp::remove(&["models", "default"])]);
    }

    let Some(text) = config.get("config").and_then(Value::as_str) else {
        // Legacy shape: settings_config is the config.toml structure itself.
        let mut ops = flatten_config(config);
        ops.retain(|op| is_floor_path(op.path()));
        return Ok(ops);
    };

    let doc: toml::Value = if text.trim().is_empty() {
        toml::Value::Table(Default::default())
    } else {
        text.parse::<toml::Value>()
            .map_err(|e| format!("Invalid Grok Build config.toml: {e}"))?
    };
    let json_doc = serde_json::to_value(doc)
        .map_err(|e| format!("Invalid Grok Build config.toml: {e}"))?;

    let Some(name) = resolve_table_name(&json_doc)? else {
        // Empty configuration: nothing to project.
        return Ok(Vec::new());
    };
    let table = json_doc
        .get("model")
        .and_then(|models| models.get(&name))
        .and_then(Value::as_object)
        .cloned()
        .expect("resolve_table_name only returns existing tables");

    // Reuse the generic flattener: build the exact subtree the provider owns and
    // turn its leaves into set operations.
    let mut owned = Map::new();
    owned.insert("models".to_string(), json!({ "default": name }));
    owned.insert("model".to_string(), json!({ name: table }));
    let mut ops = flatten_config(&Value::Object(owned));
    ops.retain(|op| is_floor_path(op.path()));
    Ok(ops)
}

/// Resolves the model table named by the row.
///
/// `models.default` wins when it names an existing table; otherwise a single table is
/// used. Several tables without a usable default is ambiguous and reported as an
/// error. An empty configuration returns `None`.
fn resolve_table_name(doc: &Value) -> Result<Option<String>, String> {
    let tables: Vec<String> = doc
        .get("model")
        .and_then(Value::as_object)
        .map(|models| {
            models
                .iter()
                .filter(|(_, value)| value.is_object())
                .map(|(name, _)| name.clone())
                .collect()
        })
        .unwrap_or_default();
    let default = doc
        .pointer("/models/default")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|name| !name.is_empty());

    if let Some(default) = default {
        if tables.iter().any(|name| name == default) {
            return Ok(Some(default.to_string()));
        }
    }
    match tables.as_slice() {
        [only] => Ok(Some(only.clone())),
        [] => Ok(None),
        _ => Err(format!(
            "Grok Build models.default does not name a model table and the configuration has several ({}); set models.default to the one to use",
            tables.join(", ")
        )),
    }
}

/// Switch-style apps have no per-provider node to clean up.
pub fn remove_provider(_provider_id: &str) -> Result<(), String> {
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn provider(config: &str) -> Provider {
        Provider::new("p1".into(), "T".into(), json!({ "config": config }))
    }

    #[test]
    fn floor_detection() {
        assert!(is_floor_path(&["models".into(), "default".into()]));
        assert!(is_floor_path(&[
            "model".into(),
            "my-model".into(),
            "base_url".into()
        ]));
        assert!(!is_floor_path(&["other".into()]));
        assert!(!is_floor_path(&["models".into(), "other".into()]));
    }

    #[test]
    fn projects_default_and_whole_table() {
        let provider = provider(
            r#"[models]
default = "m1"

[model."m1"]
model = "grok-4.5"
base_url = "https://x"
api_key = "k"

[user]
keep = true
"#,
        );
        let ops = project(&provider).unwrap();
        let paths: Vec<String> = ops.iter().map(|o| o.path().join(".")).collect();
        assert!(paths.contains(&"models.default".to_string()));
        assert!(paths.contains(&"model.m1.base_url".to_string()));
        assert!(paths.contains(&"model.m1.api_key".to_string()));
        assert!(!paths.iter().any(|p| p.starts_with("user")));
    }

    #[test]
    fn falls_back_to_the_only_table() {
        let provider = provider(
            r#"[models]
default = "built-in-model"

[model."custom"]
base_url = "https://x"
"#,
        );
        let ops = project(&provider).unwrap();
        let paths: Vec<String> = ops.iter().map(|o| o.path().join(".")).collect();
        assert!(paths.contains(&"models.default".to_string()));
        assert!(paths.contains(&"model.custom.base_url".to_string()));
    }

    #[test]
    fn ambiguous_tables_are_an_error() {
        let provider = provider(
            r#"[models]
default = "missing"

[model."a"]
base_url = "https://a"

[model."b"]
base_url = "https://b"
"#,
        );
        assert!(project(&provider).is_err());
    }

    #[test]
    fn official_provider_clears_the_route() {
        let mut provider = provider("[models]\ndefault = \"m1\"\n");
        provider.category = Some("official".into());
        let ops = project(&provider).unwrap();
        assert_eq!(ops.len(), 1);
        assert!(matches!(&ops[0], PatchOp::Remove { .. }));
    }

    #[test]
    fn legacy_structure_is_still_projected() {
        let provider = Provider::new(
            "p1".into(),
            "T".into(),
            json!({
                "models": { "default": "m1" },
                "model": { "m1": { "base_url": "https://x" } }
            }),
        );
        let ops = project(&provider).unwrap();
        let paths: Vec<String> = ops.iter().map(|o| o.path().join(".")).collect();
        assert!(paths.contains(&"model.m1.base_url".to_string()));
    }

    #[test]
    fn empty_settings_project_nothing() {
        let provider = Provider::new("p1".into(), "T".into(), json!({}));
        assert!(project(&provider).unwrap().is_empty());
    }

    #[test]
    fn remove_provider_is_a_no_op() {
        assert!(remove_provider("p1").is_ok());
    }
}
