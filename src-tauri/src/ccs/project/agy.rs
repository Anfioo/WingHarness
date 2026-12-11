//! Antigravity CLI projection (B3).
//!
//! A stored provider is `{ env: {...}, gateway: {...} }`. Projecting writes the
//! application's own Enterprise Gateway block into
//! `~/.gemini/config/config.json`: `gateway` (endpoint, key, protocol, headers),
//! `models` (the models this provider exposes) and the optional `caCertPath`.
//! No local gateway or routing is implemented.

use serde_json::{json, Map, Value};

use crate::ccs::patch::PatchOp;
use crate::ccs::provider::Provider;

/// Google's own Gemini API, used when the row has no endpoint.
const GOOGLE_GEMINI_API_URL: &str = "https://generativelanguage.googleapis.com";
const WIRE_GENAI: &str = "genai";
const WIRE_OPENAI: &str = "openai";
const GOOG_API_KEY_HEADER: &str = "x-goog-api-key";

/// The gateway fields belong to the provider; the rest of the file is the user's.
pub fn is_floor_path(path: &[String]) -> bool {
    matches!(path, [key] if key == "gateway" || key == "models" || key == "caCertPath")
}

/// Projects the provider into the gateway block.
pub fn project(provider: &Provider) -> Result<Vec<PatchOp>, String> {
    let config = provider
        .settings_config
        .as_object()
        .ok_or_else(|| "Antigravity provider config must be a JSON object".to_string())?;
    let options = config.get("gateway").and_then(Value::as_object);
    let key = env_text(config.get("env"), "GEMINI_API_KEY");

    // An official login card (or one without a key) turns the gateway off so agy
    // falls back to its own Google login.
    let Some(key) = key.filter(|_| provider.category.as_deref() != Some("official")) else {
        return Ok(vec![
            PatchOp::remove(&["gateway"]),
            PatchOp::remove(&["models"]),
        ]);
    };

    let protocol = wire_protocol(options);
    let url = gateway_url(
        env_text(config.get("env"), "GOOGLE_GEMINI_BASE_URL")
            .as_deref()
            .unwrap_or(GOOGLE_GEMINI_API_URL),
    );

    let mut gateway = Map::new();
    gateway.insert("enabled".into(), json!(true));
    gateway.insert("url".into(), json!(url));
    let api_key = if key_only_in_goog_header(protocol, &url) {
        ""
    } else {
        key.as_str()
    };
    gateway.insert("apiKey".into(), json!(api_key));
    gateway.insert("wireProtocol".into(), json!(protocol));
    let headers = custom_headers(options, protocol, &key);
    if !headers.is_empty() {
        gateway.insert("customHeaders".into(), Value::Object(headers));
    }

    let mut ops = vec![PatchOp::set(&["gateway"], Value::Object(gateway))];
    match models_block(options, protocol) {
        Some(models) => ops.push(PatchOp::set(&["models"], models)),
        None => ops.push(PatchOp::remove(&["models"])),
    }
    if let Some(path) = option_text(options, "caCertPath") {
        ops.push(PatchOp::set(&["caCertPath"], json!(path)));
    }
    Ok(ops)
}

/// Antigravity manages one live gateway; removing a stored card touches no file.
pub fn remove_provider(_provider_id: &str) -> Result<(), String> {
    Ok(())
}

fn env_text(env: Option<&Value>, key: &str) -> Option<String> {
    trimmed(env?.get(key)?)
}

fn option_text(options: Option<&Map<String, Value>>, key: &str) -> Option<String> {
    trimmed(options?.get(key)?)
}

fn trimmed(value: &Value) -> Option<String> {
    value
        .as_str()
        .map(str::trim)
        .filter(|text| !text.is_empty())
        .map(str::to_string)
}

fn wire_protocol(options: Option<&Map<String, Value>>) -> &'static str {
    match option_text(options, "wireProtocol").as_deref() {
        Some(WIRE_OPENAI) => WIRE_OPENAI,
        _ => WIRE_GENAI,
    }
}

/// agy appends `/v1/...` or `/v1beta/...`, so a versioned endpoint is trimmed.
fn gateway_url(raw: &str) -> String {
    let mut url = raw.trim().trim_end_matches('/').to_string();
    for suffix in ["/v1beta", "/v1"] {
        if let Some(stripped) = url.strip_suffix(suffix) {
            url = stripped.trim_end_matches('/').to_string();
            break;
        }
    }
    url
}

/// Google's API only accepts the key in `x-goog-api-key`, never as a bearer token.
fn key_only_in_goog_header(protocol: &str, url: &str) -> bool {
    protocol == WIRE_GENAI
        && url::Url::parse(url)
            .is_ok_and(|url| url.host_str() == Some("generativelanguage.googleapis.com"))
}

fn custom_headers(
    options: Option<&Map<String, Value>>,
    protocol: &str,
    key: &str,
) -> Map<String, Value> {
    let mut headers: Map<String, Value> = options
        .and_then(|options| options.get("customHeaders"))
        .and_then(Value::as_object)
        .into_iter()
        .flatten()
        .filter_map(|(name, value)| {
            let name = name.trim();
            let value = trimmed(value)?;
            (!name.is_empty()).then(|| (name.to_string(), json!(value)))
        })
        .collect();
    let has_goog_key = headers
        .keys()
        .any(|name| name.eq_ignore_ascii_case(GOOG_API_KEY_HEADER));
    if protocol == WIRE_GENAI && !has_goog_key {
        headers.insert(GOOG_API_KEY_HEADER.into(), json!(key));
    }
    headers
}

/// The `models` block agy reads: `defaultModelId` plus `list` entries.
fn models_block(options: Option<&Map<String, Value>>, protocol: &str) -> Option<Value> {
    let mut ids: Vec<String> = Vec::new();
    for id in options?
        .get("models")?
        .as_array()?
        .iter()
        .filter_map(trimmed)
    {
        if !ids.contains(&id) {
            ids.push(id);
        }
    }
    let first = ids.first()?.clone();
    let default = option_text(options, "defaultModel")
        .filter(|id| ids.contains(id))
        .unwrap_or(first);
    let per_model = options.and_then(|options| options.get("modelOptions"));
    let images = protocol == WIRE_GENAI;
    let list: Vec<Value> = ids
        .iter()
        .map(|id| model_entry(id, per_model.and_then(|all| all.get(id)), images))
        .collect();
    Some(json!({ "defaultModelId": default, "list": list }))
}

fn model_entry(id: &str, options: Option<&Value>, images: bool) -> Value {
    let mut entry = Map::new();
    entry.insert("modelId".into(), json!(id));
    let options = options.and_then(Value::as_object);
    if let Some(name) = option_text(options, "displayName") {
        entry.insert("displayName".into(), json!(name));
    }
    let positive = |key: &str| {
        options
            .and_then(|options| options.get(key))
            .and_then(Value::as_u64)
            .filter(|value| *value > 0)
    };
    if let Some(context) = positive("maxTokens") {
        entry.insert("maxTokens".into(), json!(context));
        if let Some(output) = positive("maxOutputTokens") {
            entry.insert("maxOutputTokens".into(), json!(output));
        }
    }
    if options
        .and_then(|options| options.get("supportsThinking"))
        .and_then(Value::as_bool)
        == Some(true)
    {
        entry.insert("supportsThinking".into(), json!(true));
    }
    if images
        && options
            .and_then(|options| options.get("supportsImages"))
            .and_then(Value::as_bool)
            == Some(true)
    {
        entry.insert("supportsImages".into(), json!(true));
    }
    Value::Object(entry)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn projects_gateway_and_models() {
        let provider = Provider::new(
            "relay".into(),
            "Relay".into(),
            json!({
                "env": {
                    "GEMINI_API_KEY": "secret",
                    "GOOGLE_GEMINI_BASE_URL": "https://relay.example/v1beta/"
                },
                "gateway": {
                    "wireProtocol": "genai",
                    "models": ["gemini-4-argon", "gemini-4-neon"],
                    "defaultModel": "gemini-4-neon",
                    "modelOptions": {
                        "gemini-4-neon": { "displayName": "Neon", "maxTokens": 1048576, "maxOutputTokens": 65536 }
                    },
                    "caCertPath": "C:/cert.pem"
                }
            }),
        );
        let ops = project(&provider).unwrap();
        let gateway = ops
            .iter()
            .find(|op| op.path() == ["gateway"])
            .and_then(|op| match op {
                PatchOp::Set { value, .. } => Some(value.clone()),
                PatchOp::Remove { .. } => None,
            })
            .unwrap();
        assert_eq!(gateway["url"], "https://relay.example");
        assert_eq!(gateway["apiKey"], "secret");
        assert_eq!(gateway["customHeaders"]["x-goog-api-key"], "secret");
        let models = ops
            .iter()
            .find(|op| op.path() == ["models"])
            .and_then(|op| match op {
                PatchOp::Set { value, .. } => Some(value.clone()),
                PatchOp::Remove { .. } => None,
            })
            .unwrap();
        assert_eq!(models["defaultModelId"], "gemini-4-neon");
        assert_eq!(models["list"][1]["displayName"], "Neon");
        assert_eq!(models["list"][1]["maxOutputTokens"], 65536);
        assert!(ops.iter().any(|op| op.path() == ["caCertPath"]));
    }

    #[test]
    fn official_login_clears_the_gateway() {
        let mut provider = Provider::new(
            "official".into(),
            "Official".into(),
            json!({ "env": { "GEMINI_API_KEY": "secret" } }),
        );
        provider.category = Some("official".into());
        let ops = project(&provider).unwrap();
        assert_eq!(ops.len(), 2);
        assert!(matches!(&ops[0], PatchOp::Remove { .. }));
        assert!(matches!(&ops[1], PatchOp::Remove { .. }));
    }

    #[test]
    fn google_endpoint_keeps_the_key_in_the_goog_header_only() {
        let provider = Provider::new(
            "google".into(),
            "Google".into(),
            json!({ "env": { "GEMINI_API_KEY": "secret" } }),
        );
        let ops = project(&provider).unwrap();
        let gateway = ops
            .iter()
            .find(|op| op.path() == ["gateway"])
            .and_then(|op| match op {
                PatchOp::Set { value, .. } => Some(value.clone()),
                PatchOp::Remove { .. } => None,
            })
            .unwrap();
        assert_eq!(gateway["apiKey"], "");
        assert_eq!(gateway["customHeaders"]["x-goog-api-key"], "secret");
        assert!(ops
            .iter()
            .any(|op| matches!(op, PatchOp::Remove { path } if path == &["models".to_string()])));
    }

    #[test]
    fn floor_paths_cover_the_managed_keys() {
        assert!(is_floor_path(&["gateway".into()]));
        assert!(is_floor_path(&["models".into()]));
        assert!(is_floor_path(&["caCertPath".into()]));
        assert!(!is_floor_path(&["theme".into()]));
    }

    #[test]
    fn remove_provider_is_a_no_op() {
        assert!(remove_provider("gateway").is_ok());
    }
}
