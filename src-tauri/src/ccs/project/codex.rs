//! Codex projector (`~/.codex/config.toml` + `~/.codex/auth.json`).
//!
//! Aligned with cc-switch: a Codex provider row is
//! `{ "config": "<config.toml text>", "auth": { ... } }`. Projection:
//! - parses the `config` text and keeps only the provider-owned fields (routing,
//!   endpoint, model, wire API);
//! - injects `auth.OPENAI_API_KEY` into the route table's
//!   `experimental_bearer_token` (Codex 0.149+ no longer reads the key from
//!   `auth.json` for custom providers, so `auth.json` is reserved for the official
//!   login);
//! - writes `auth.json` as a whole file only when it carries login material other
//!   than a third-party API key.
//!
//! Legacy rows whose `settings_config` is the config.toml structure itself are
//! still accepted.

use serde_json::{json, Value};

use crate::ccs::patch::PatchOp;
use crate::ccs::project::FileTarget;
use crate::ccs::provider::Provider;

/// Route table id written by cc-switch.
const ROUTE_ID: &str = "custom";

/// Top-level floor keys.
const FLOOR_TOP: &[&str] = &[
    "model_provider",
    "openai_base_url",
    "model",
    "review_model",
    "model_reasoning_effort",
    "plan_mode_reasoning_effort",
    "disable_response_storage",
    "model_catalog_json",
    "experimental_bearer_token",
    "base_url",
    "wire_api",
];

/// Model names nested inside user-owned tables: only these keys are cleared.
const FLOOR_NESTED: &[&[&str]] = &[
    &["agents", "default_subagent_model"],
    &["agents", "default_subagent_reasoning_effort"],
    &["memories", "extract_model"],
    &["memories", "consolidation_model"],
];

/// Whether a key path in `config.toml` is owned by the provider.
pub fn is_floor_path(path: &[String]) -> bool {
    match path {
        [key] => FLOOR_TOP.contains(&key.as_str()),
        [section, id, ..] if section == "model_providers" && id == ROUTE_ID => true,
        _ => FLOOR_NESTED.iter().any(|segments| {
            segments.len() == path.len()
                && segments
                    .iter()
                    .zip(path)
                    .all(|(expected, actual)| *expected == actual.as_str())
        }),
    }
}

/// Reads the `model_provider` id currently selected in a config.toml text (non-empty).
///
/// The live route table may use another id (for example one written by an older
/// cc-switch); it is a floor path too, so switching away clears the stale
/// `[model_providers.<id>]` table.
pub fn selected_provider_id(existing: &str) -> Option<String> {
    let doc: toml_edit::DocumentMut = existing.parse().ok()?;
    let id = doc.get("model_provider")?.as_str()?.trim();
    if id.is_empty() || id == ROUTE_ID {
        None
    } else {
        Some(id.to_string())
    }
}

/// Projects a provider into target file operations (config.toml + optional auth.json).
pub fn project(provider: &Provider) -> Result<Vec<FileTarget>, String> {
    let config = &provider.settings_config;

    // Official shape: `config` is TOML text and `auth` is a separate object.
    if let Some(text) = config.get("config").and_then(Value::as_str) {
        let mut targets = Vec::new();
        let mut toml_json = if text.trim().is_empty() {
            json!({})
        } else {
            toml::from_str::<toml::Value>(text)
                .map_err(|e| format!("Invalid Codex config.toml: {e}"))
                .and_then(|t| {
                    serde_json::to_value(t).map_err(|e| format!("Invalid Codex config.toml: {e}"))
                })?
        };

        // The row's API key goes into the route table's bearer token.
        if let Some(key) = config
            .get("auth")
            .and_then(|a| a.get("OPENAI_API_KEY"))
            .and_then(Value::as_str)
            .filter(|k| !k.trim().is_empty())
        {
            inject_bearer_token(&mut toml_json, key);
        }

        let mut ops = Vec::new();
        flatten(&[], &toml_json, &mut ops);
        // Only floor fields are projected; projects / windows / mcp_servers and any
        // other user content stay in live untouched.
        ops.retain(|op| is_floor_path(op.path()));
        targets.push(FileTarget::main_target(ops));

        // auth.json carries the official login only. A third-party row's auth holds
        // just OPENAI_API_KEY (already injected into config.toml), so it is not
        // written to auth.json and cannot overwrite the user's ChatGPT login.
        if let Some(auth) = config.get("auth").and_then(Value::as_object) {
            if !auth.is_empty() && !auth.contains_key("OPENAI_API_KEY") {
                let content = serde_json::to_string_pretty(&Value::Object(auth.clone()))
                    .map_err(|e| format!("Failed to serialize Codex auth: {e}"))?;
                targets.push(FileTarget::raw("auth", content));
            }
        }
        return Ok(targets);
    }

    // Legacy shape: settings_config is the config.toml structure itself.
    let mut ops = Vec::new();
    flatten(&[], config, &mut ops);
    ops.retain(|op| is_floor_path(op.path()));
    Ok(vec![FileTarget::main_target(ops)])
}

/// Writes the API key into `[model_providers.custom].experimental_bearer_token` and
/// makes sure the selected route points at `custom` (Codex reads the key from there).
fn inject_bearer_token(toml_json: &mut Value, key: &str) {
    let Some(root) = toml_json.as_object_mut() else {
        return;
    };
    if root.get("model_provider").is_none() {
        root.insert("model_provider".to_string(), json!(ROUTE_ID));
    }
    let section = root.entry("model_providers").or_insert_with(|| json!({}));
    let Some(providers) = section.as_object_mut() else {
        return;
    };
    let route = providers.entry(ROUTE_ID).or_insert_with(|| json!({}));
    if let Some(route) = route.as_object_mut() {
        route.insert("experimental_bearer_token".to_string(), json!(key.trim()));
    }
}

/// Recursively flattens a JSON object into leaf `set` operations.
fn flatten(prefix: &[String], value: &Value, ops: &mut Vec<PatchOp>) {
    match value {
        Value::Object(map) => {
            for (k, v) in map {
                let mut path = prefix.to_vec();
                path.push(k.clone());
                flatten(&path, v, ops);
            }
        }
        other => {
            let path_ref: Vec<&str> = prefix.iter().map(|s| s.as_str()).collect();
            ops.push(PatchOp::set(&path_ref, other.clone()));
        }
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

    #[test]
    fn floor_detection() {
        assert!(is_floor_path(&["model".into()]));
        assert!(is_floor_path(&["model_provider".into()]));
        assert!(is_floor_path(&[
            "model_providers".into(),
            "custom".into(),
            "base_url".into()
        ]));
        assert!(is_floor_path(&[
            "agents".into(),
            "default_subagent_model".into()
        ]));
        assert!(is_floor_path(&["memories".into(), "extract_model".into()]));
        assert!(!is_floor_path(&[
            "model_providers".into(),
            "other".into(),
            "x".into()
        ]));
        assert!(!is_floor_path(&["agents".into(), "other".into()]));
    }

    #[test]
    fn new_format_injects_key_into_config_and_writes_auth() {
        let provider = Provider::new(
            "p1".into(),
            "T".into(),
            json!({
                "config": "model_provider = \"custom\"\nmodel = \"gpt-5\"\n[model_providers.custom]\nbase_url = \"https://x\"\nwire_api = \"responses\"\n",
                "auth": { "OPENAI_API_KEY": "sk-x" }
            }),
        );
        let targets = project(&provider).unwrap();
        assert_eq!(targets.len(), 1);
        let main = &targets[0];
        assert_eq!(main.key, "main");
        let paths: Vec<String> = main.ops.iter().map(|o| o.path().join(".")).collect();
        assert!(paths.contains(&"model_provider".to_string()));
        assert!(paths.contains(&"model_providers.custom.base_url".to_string()));
        // The key is injected into the route table (Codex reads it from there).
        assert!(paths.contains(&"model_providers.custom.experimental_bearer_token".to_string()));
        // auth only holds OPENAI_API_KEY: auth.json is not written.
        assert_eq!(targets.len(), 1);
    }

    #[test]
    fn injects_key_when_config_lacks_custom_table() {
        let provider = Provider::new(
            "p1".into(),
            "T".into(),
            json!({ "config": "model = \"gpt-5\"\n", "auth": { "OPENAI_API_KEY": "sk-y" } }),
        );
        let targets = project(&provider).unwrap();
        let paths: Vec<String> = targets[0].ops.iter().map(|o| o.path().join(".")).collect();
        assert!(paths.contains(&"model_provider".to_string()));
        assert!(paths.contains(&"model_providers.custom.experimental_bearer_token".to_string()));
    }

    #[test]
    fn auth_without_key_still_writes_auth_file() {
        let provider = Provider::new(
            "p1".into(),
            "T".into(),
            json!({
                "config": "model = \"gpt-5\"\n",
                "auth": { "tokens": { "access_token": "x" } }
            }),
        );
        let targets = project(&provider).unwrap();
        assert_eq!(targets.len(), 2);
        assert_eq!(targets[1].key, "auth");
    }

    #[test]
    fn empty_auth_is_not_written() {
        let provider = Provider::new(
            "p1".into(),
            "T".into(),
            json!({ "config": "model = \"gpt-5\"\n", "auth": {} }),
        );
        let targets = project(&provider).unwrap();
        assert_eq!(targets.len(), 1);
        assert_eq!(targets[0].key, "main");
    }

    #[test]
    fn invalid_config_toml_is_an_error() {
        let provider = Provider::new(
            "p1".into(),
            "T".into(),
            json!({ "config": "model = [", "auth": {} }),
        );
        assert!(project(&provider).is_err());
    }

    #[test]
    fn legacy_format_projects_directly() {
        let provider = Provider::new(
            "p1".into(),
            "T".into(),
            json!({
                "model_provider": "custom",
                "model": "gpt-5",
                "model_providers": { "custom": { "base_url": "https://x" } }
            }),
        );
        let targets = project(&provider).unwrap();
        assert_eq!(targets.len(), 1);
        assert!(targets[0].raw.is_none());
    }

    #[test]
    fn remove_provider_is_a_no_op() {
        assert!(remove_provider("p1").is_ok());
    }
}
