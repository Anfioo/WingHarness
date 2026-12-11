//! Claude Code (`~/.claude/settings.json`) projector.
//!
//! A provider row keeps the official `{ "env": { ... } }` shape. Projection writes the
//! row's `env` entries plus the top-level connection fields; the switch engine removes
//! the previous provider's floor paths first. Everything else in `settings.json`
//! (`mcpServers`, `hooks`, `projects`, permissions, ...) belongs to the user and is
//! left untouched.

use serde_json::Value;

use crate::ccs::patch::PatchOp;
use crate::ccs::provider::Provider;

/// Protocol selectors owned by the provider.
const PROTOCOL_SELECTORS: &[&str] = &[
    "CLAUDE_CODE_USE_BEDROCK",
    "CLAUDE_CODE_USE_VERTEX",
    "CLAUDE_CODE_USE_FOUNDRY",
    "CLAUDE_CODE_USE_GATEWAY",
    "CLAUDE_CODE_USE_MANTLE",
    "CLAUDE_CODE_USE_ANTHROPIC_AWS",
    "CLAUDE_CODE_USE_ANTHROPIC_GOOGLE_CLOUD",
];

/// `env` prefixes that belong entirely to connection and authentication.
const FLOOR_ENV_PREFIXES: &[&str] = &["ANTHROPIC_", "AWS_", "VERTEX_REGION_"];

/// Individual `env` keys owned by the provider (outside the prefixes above).
const FLOOR_ENV_KEYS: &[&str] = &[
    "CLAUDE_CODE_SUBAGENT_MODEL",
    "CLOUD_ML_REGION",
    // Vertex credentials path.
    "GOOGLE_APPLICATION_CREDENTIALS",
    // Subscription account token and its companions.
    "CLAUDE_CODE_OAUTH_TOKEN",
    "CLAUDE_CODE_OAUTH_REFRESH_TOKEN",
    "CLAUDE_CODE_OAUTH_SCOPES",
    // Pairs with the top-level `apiKeyHelper`.
    "CLAUDE_CODE_API_KEY_HELPER_TTL_MS",
];

/// Top-level keys owned by the provider.
const FLOOR_TOP: &[&str] = &[
    "apiKeyHelper",
    "apiBaseUrl",
    "primaryModel",
    "smallFastModel",
    "apiKey",
    "model",
    "fallbackModel",
    "modelOverrides",
    "modelPicker",
    "advisorModel",
    "awsAuthRefresh",
    "awsCredentialExport",
    "gcpAuthRefresh",
];

/// Whether an `env` key is a floor key.
fn is_floor_env(key: &str) -> bool {
    FLOOR_ENV_PREFIXES.iter().any(|p| key.starts_with(p))
        || PROTOCOL_SELECTORS.contains(&key)
        || FLOOR_ENV_KEYS.contains(&key)
        || (key.starts_with("CLAUDE_CODE_SKIP_") && key.ends_with("_AUTH"))
}

/// Whether a top-level key is a floor key.
fn is_floor_top_key(key: &str) -> bool {
    FLOOR_TOP.contains(&key)
}

/// Whether a key path in `settings.json` is owned by the provider.
pub fn is_floor_path(path: &[String]) -> bool {
    match path {
        [key] => is_floor_top_key(key),
        [section, key] if section == "env" => is_floor_env(key),
        _ => false,
    }
}

/// Projects a provider row into `settings.json` operations.
pub fn project(provider: &Provider) -> Result<Vec<PatchOp>, String> {
    let config = &provider.settings_config;
    let mut ops = Vec::new();

    // The `env` block is the provider's own: every entry in the row is written.
    if let Some(env) = config.get("env").and_then(Value::as_object) {
        for (key, value) in env {
            ops.push(PatchOp::set(&["env", key], value.clone()));
        }
    }

    // Only the top-level connection fields are projected; user keys stay in live.
    if let Some(root) = config.as_object() {
        for (key, value) in root {
            if key == "env" {
                continue;
            }
            if is_floor_top_key(key) {
                ops.push(PatchOp::set(&[key], value.clone()));
            }
        }
    }

    Ok(ops)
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
        assert!(is_floor_path(&["env".into(), "ANTHROPIC_BASE_URL".into()]));
        assert!(is_floor_path(&[
            "env".into(),
            "ANTHROPIC_AUTH_TOKEN".into()
        ]));
        assert!(is_floor_path(&["env".into(), "AWS_REGION".into()]));
        assert!(is_floor_path(&[
            "env".into(),
            "CLAUDE_CODE_USE_BEDROCK".into()
        ]));
        assert!(is_floor_path(&[
            "env".into(),
            "CLAUDE_CODE_OAUTH_TOKEN".into()
        ]));
        assert!(is_floor_path(&[
            "env".into(),
            "GOOGLE_APPLICATION_CREDENTIALS".into()
        ]));
        assert!(is_floor_path(&[
            "env".into(),
            "CLAUDE_CODE_SKIP_BEDROCK_AUTH".into()
        ]));
        assert!(!is_floor_path(&["env".into(), "DISABLE_TELEMETRY".into()]));
        assert!(is_floor_path(&["model".into()]));
        assert!(!is_floor_path(&["hooks".into()]));
        assert!(!is_floor_path(&["env".into()]));
    }

    #[test]
    fn projects_env_and_top_fields() {
        let provider = Provider::new(
            "p1".into(),
            "T".into(),
            json!({
                "env": {
                    "ANTHROPIC_BASE_URL": "https://x",
                    "ANTHROPIC_AUTH_TOKEN": "tok"
                },
                "model": "claude-sonnet",
                "hooks": { "keep": true }
            }),
        );
        let ops = project(&provider).unwrap();
        let paths: Vec<String> = ops.iter().map(|o| o.path().join(".")).collect();
        assert!(paths.contains(&"env.ANTHROPIC_BASE_URL".to_string()));
        assert!(paths.contains(&"env.ANTHROPIC_AUTH_TOKEN".to_string()));
        assert!(paths.contains(&"model".to_string()));
        // Non-floor top-level keys are never projected.
        assert!(!paths.contains(&"hooks".to_string()));
    }

    #[test]
    fn remove_provider_is_a_no_op() {
        assert!(remove_provider("p1").is_ok());
    }
}
