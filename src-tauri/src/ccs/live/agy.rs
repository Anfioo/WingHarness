//! Antigravity CLI live reader (B3).
//!
//! Reads the enabled Enterprise Gateway from `~/.gemini/config/config.json` as a
//! single provider row (`{ env, gateway }`), the inverse of the projection.

use std::fs;
use std::path::Path;

use serde_json::{json, Map, Value};

use crate::ccs::app_type::AppType;
use crate::ccs::paths;
use crate::ccs::project::LiveProvider;
use crate::ccs::provider::Provider;

const WIRE_GENAI: &str = "genai";
const GOOG_API_KEY_HEADER: &str = "x-goog-api-key";
const DEFAULT_NAME: &str = "Antigravity Gateway";

pub fn read_live() -> Result<Vec<LiveProvider>, String> {
    let Some(settings) = read_gateway_at(&paths::target_file(AppType::Agy, "gateway"))? else {
        return Ok(Vec::new());
    };
    Ok(vec![LiveProvider {
        id: "default".to_string(),
        name: DEFAULT_NAME.to_string(),
        settings_config: settings,
        meta: None,
    }])
}

pub fn read_live_default() -> Result<Option<Provider>, String> {
    Ok(read_live()?
        .into_iter()
        .next()
        .map(|live| Provider::new(live.id, live.name, live.settings_config)))
}

fn read_gateway_at(file: &Path) -> Result<Option<Value>, String> {
    let contents = match fs::read_to_string(file) {
        Ok(contents) => contents,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(format!("Failed to read {}: {error}", file.display())),
    };
    let document: Value = serde_json::from_str(&contents)
        .map_err(|error| format!("Invalid Antigravity config.json: {error}"))?;
    let Some(gateway) = document.get("gateway").and_then(Value::as_object) else {
        return Ok(None);
    };

    let url = text(gateway.get("url"));
    let protocol = text(gateway.get("wireProtocol"));
    let custom_headers = gateway.get("customHeaders").and_then(Value::as_object);

    // Google's endpoint stores the key in the request header, not in `apiKey`.
    let key = text(gateway.get("apiKey")).or_else(|| {
        if protocol.as_deref().unwrap_or(WIRE_GENAI) != WIRE_GENAI {
            return None;
        }
        custom_headers?
            .iter()
            .find(|(name, _)| name.eq_ignore_ascii_case(GOOG_API_KEY_HEADER))
            .and_then(|(_, value)| text(Some(value)))
    });
    let Some(key) = key else {
        return Ok(None);
    };
    if gateway.get("enabled").and_then(Value::as_bool) != Some(true) {
        return Ok(None);
    }

    let mut env = Map::new();
    env.insert("GEMINI_API_KEY".into(), json!(key));
    if let Some(url) = url {
        env.insert("GOOGLE_GEMINI_BASE_URL".into(), json!(url));
    }

    let mut options = Map::new();
    let auto_goog_header = protocol
        .as_deref()
        .is_none_or(|protocol| protocol == WIRE_GENAI);
    if let Some(protocol) = protocol {
        options.insert("wireProtocol".into(), json!(protocol));
    }
    let headers: Map<String, Value> = custom_headers
        .into_iter()
        .flatten()
        .filter(|(name, value)| {
            !(auto_goog_header
                && name.eq_ignore_ascii_case(GOOG_API_KEY_HEADER)
                && value.as_str() == Some(&key))
        })
        .map(|(name, value)| (name.clone(), value.clone()))
        .collect();
    if !headers.is_empty() {
        options.insert("customHeaders".into(), Value::Object(headers));
    }

    let models = document.get("models");
    let ids: Vec<Value> = models
        .and_then(|models| models.get("list"))
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(|entry| text(entry.get("modelId")).map(Value::String))
        .collect();
    let mut model_options = Map::new();
    for entry in models
        .and_then(|models| models.get("list"))
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
    {
        let Some(id) = text(entry.get("modelId")) else {
            continue;
        };
        let mut own = Map::new();
        if let Some(name) = text(entry.get("displayName")) {
            own.insert("displayName".into(), json!(name));
        }
        for key in ["maxTokens", "maxOutputTokens"] {
            if let Some(value) = entry
                .get(key)
                .and_then(Value::as_u64)
                .filter(|value| *value > 0)
            {
                own.insert(key.into(), json!(value));
            }
        }
        for key in ["supportsThinking", "supportsImages"] {
            if entry.get(key).and_then(Value::as_bool) == Some(true) {
                own.insert(key.into(), json!(true));
            }
        }
        if !own.is_empty() {
            model_options.insert(id, Value::Object(own));
        }
    }
    if !ids.is_empty() {
        options.insert("models".into(), Value::Array(ids));
        if !model_options.is_empty() {
            options.insert("modelOptions".into(), Value::Object(model_options));
        }
        if let Some(default) = text(models.and_then(|models| models.get("defaultModelId"))) {
            options.insert("defaultModel".into(), json!(default));
        }
    }
    if let Some(ca) = text(document.get("caCertPath")) {
        options.insert("caCertPath".into(), json!(ca));
    }

    let mut settings = json!({ "env": env, "config": {} });
    if !options.is_empty() {
        settings["gateway"] = Value::Object(options);
    }
    Ok(Some(settings))
}

fn text(value: Option<&Value>) -> Option<String> {
    value
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|text| !text.is_empty())
        .map(str::to_string)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_file(name: &str, contents: &str) -> std::path::PathBuf {
        let dir =
            std::env::temp_dir().join(format!("ccs-agy-live-{}-{}", std::process::id(), name));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let file = dir.join("config.json");
        fs::write(&file, contents).unwrap();
        file
    }

    #[test]
    fn reads_an_enabled_gateway() {
        let file = temp_file(
            "read",
            r#"{
                "gateway": {
                    "enabled": true,
                    "url": "https://relay.example",
                    "apiKey": "secret",
                    "wireProtocol": "openai",
                    "customHeaders": { "X-Team": "dev", "Empty": " " }
                },
                "models": {
                    "defaultModelId": "m1",
                    "list": [
                        { "modelId": "m1", "displayName": "One", "maxTokens": 1000, "maxOutputTokens": 100 },
                        { "modelId": "m2" }
                    ]
                },
                "caCertPath": "C:/cert.pem",
                "other": { "keep": true }
            }"#,
        );
        let settings = read_gateway_at(&file).unwrap().unwrap();
        assert_eq!(settings["env"]["GEMINI_API_KEY"], "secret");
        assert_eq!(
            settings["env"]["GOOGLE_GEMINI_BASE_URL"],
            "https://relay.example"
        );
        assert_eq!(settings["gateway"]["wireProtocol"], "openai");
        assert_eq!(settings["gateway"]["customHeaders"]["X-Team"], "dev");
        // The reader keeps the file's headers verbatim; the projection trims them.
        assert_eq!(settings["gateway"]["customHeaders"]["Empty"], " ");
        assert_eq!(settings["gateway"]["models"][0], "m1");
        assert_eq!(settings["gateway"]["defaultModel"], "m1");
        assert_eq!(settings["gateway"]["modelOptions"]["m1"]["maxTokens"], 1000);
        assert_eq!(settings["gateway"]["caCertPath"], "C:/cert.pem");
        let _ = fs::remove_dir_all(file.parent().unwrap());
    }

    #[test]
    fn a_disabled_gateway_is_not_live() {
        let file = temp_file(
            "disabled",
            r#"{"gateway":{"enabled":false,"url":"https://x","apiKey":"secret"}}"#,
        );
        assert!(read_gateway_at(&file).unwrap().is_none());
        let _ = fs::remove_dir_all(file.parent().unwrap());
    }

    #[test]
    fn a_broken_file_is_an_error_not_a_panic() {
        let file = temp_file("broken", "{not json");
        assert!(read_gateway_at(&file).is_err());
        let _ = fs::remove_dir_all(file.parent().unwrap());
    }
}
