//! ZCode live reader (B4).
//!
//! Reads the personal rules from `config.providerConfigRules.providerRules` and
//! rebuilds the CC Switch provider shape (`name`, `kind`,
//! `options.baseURL/apiKey`, `models`) so the rows can be imported and written
//! back. Rules ZCode manages (builtin/account/template-created) are read too —
//! the reader mirrors ZCode's own list of personal providers.

use std::path::Path;

use serde_json::{json, Map, Value};

use crate::ccs::app_type::AppType;
use crate::ccs::paths;
use crate::ccs::project::zcode::{
    kind_for_api_type, read_document, rule_model_ids, template_by_id,
};
use crate::ccs::project::LiveProvider;
use crate::ccs::provider::Provider;

pub fn read_live() -> Result<Vec<LiveProvider>, String> {
    read_live_at(&paths::target_file(AppType::ZCode, "main"))
}

fn read_live_at(file: &Path) -> Result<Vec<LiveProvider>, String> {
    if !file.exists() {
        return Ok(Vec::new());
    }
    let document = read_document(file)?;
    let rules = document
        .get("config")
        .and_then(|config| config.get("providerConfigRules"))
        .and_then(|rules| rules.get("providerRules"))
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();

    let mut providers = Vec::new();
    for rule in rules {
        let (Some(id), Some(rule_config)) = (
            rule.get("providerId").and_then(Value::as_str),
            rule.get("config"),
        ) else {
            continue;
        };
        let access = rule_config.get("access");
        let api = rule_config.get("api");
        let template = rule
            .get("templateId")
            .and_then(Value::as_str)
            .and_then(template_by_id);

        let api_type = api
            .and_then(|api| api.get("type"))
            .and_then(Value::as_str)
            .or_else(|| template.map(|template| template.api_type))
            .unwrap_or("anthropic-messages");

        let mut options = Map::new();
        if let Some(url) = api
            .and_then(|api| api.get("baseUrl"))
            .and_then(Value::as_str)
            .or_else(|| template.map(|template| template.base_url))
        {
            options.insert("baseURL".into(), json!(url));
        }
        if let Some(key) = access
            .and_then(|access| access.get("apiKey"))
            .and_then(Value::as_str)
        {
            options.insert("apiKey".into(), json!(key));
        }

        let models: Map<String, Value> = rule_model_ids(rule_config)
            .into_iter()
            .map(|model| (model, json!({})))
            .collect();

        let mut config = Map::new();
        if let Some(name) = rule
            .get("providerName")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|name| !name.is_empty())
        {
            config.insert("name".into(), json!(name));
        }
        config.insert("kind".into(), json!(kind_for_api_type(api_type)));
        config.insert("options".into(), Value::Object(options));
        if let Some(enabled) = rule.get("enabled").and_then(Value::as_bool) {
            config.insert("enabled".into(), json!(enabled));
        }
        config.insert("models".into(), Value::Object(models));

        let name = config
            .get("name")
            .and_then(Value::as_str)
            .unwrap_or(id)
            .to_string();
        providers.push(LiveProvider {
            id: id.to_string(),
            name,
            settings_config: Value::Object(config),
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
        let dir = std::env::temp_dir().join(format!("ccs-zc-live-{}-{name}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let file = dir.join("provider_config.json");
        std::fs::write(&file, contents).unwrap();
        file
    }

    #[test]
    fn reads_template_and_endpoint_rules() {
        let file = temp_file(
            "rules",
            r#"{"schemaVersion":1,"config":{"providerConfigRules":{"providerRules":[
                {"providerId":"deepseek","providerName":"DeepSeek","templateId":"deepseek",
                 "enabled":true,
                 "config":{"access":{"type":"api-key","apiKey":"sk-z"},
                 "personalModelIds":["m2"],"modelOrder":["m1","m2"]}},
                {"providerId":"local",
                 "config":{"access":{"type":"api-key","apiKey":"sk-l"},
                 "api":{"type":"openai-chat-completions","baseUrl":"https://local/v1"},
                 "personalModelIds":["m1"],"modelOrder":["m1"]}},
                {"providerId":"broken"}
            ]}}}"#,
        );
        let providers = read_live_at(&file).unwrap();
        assert_eq!(providers.len(), 2);
        assert_eq!(providers[0].id, "deepseek");
        assert_eq!(providers[0].name, "DeepSeek");
        assert_eq!(providers[0].settings_config["kind"], "anthropic");
        assert_eq!(
            providers[0].settings_config["options"]["baseURL"],
            "https://api.deepseek.com/anthropic"
        );
        assert_eq!(providers[0].settings_config["options"]["apiKey"], "sk-z");
        assert_eq!(providers[0].settings_config["enabled"], true);
        assert_eq!(
            providers[0].settings_config["models"],
            json!({"m1": {}, "m2": {}})
        );

        assert_eq!(providers[1].id, "local");
        assert_eq!(providers[1].name, "local");
        assert_eq!(providers[1].settings_config["kind"], "openai-compatible");
        assert_eq!(
            providers[1].settings_config["options"]["baseURL"],
            "https://local/v1"
        );
        let _ = std::fs::remove_dir_all(file.parent().unwrap());
    }

    #[test]
    fn live_row_round_trips_through_projection() {
        let file = temp_file(
            "roundtrip",
            r#"{"schemaVersion":1,"config":{"providerConfigRules":{"providerRules":[
                {"providerId":"local","config":{"api":{"type":"openai-chat-completions","baseUrl":"https://local/v1"},
                 "access":{"type":"api-key","apiKey":"k"},"personalModelIds":["m1"],"modelOrder":["m1"]}}
            ]}}}"#,
        );
        let live = read_live_at(&file).unwrap().remove(0);
        let provider = Provider::new(live.id, live.name, live.settings_config);
        let merged = crate::ccs::project::zcode::project_at(&file, &provider).unwrap();
        let rules = merged["config"]["providerConfigRules"]["providerRules"]
            .as_array()
            .unwrap();
        assert_eq!(rules.len(), 1);
        assert_eq!(rules[0]["config"]["api"]["baseUrl"], "https://local/v1");
        assert_eq!(rules[0]["config"]["personalModelIds"], json!(["m1"]));
        let _ = std::fs::remove_dir_all(file.parent().unwrap());
    }

    #[test]
    fn missing_file_is_empty() {
        let file = std::env::temp_dir()
            .join("ccs-zc-live-missing")
            .join("provider_config.json");
        assert!(read_live_at(&file).unwrap().is_empty());
    }

    #[test]
    fn invalid_file_is_an_english_error() {
        let file = temp_file("invalid", "{broken");
        let error = read_live_at(&file).unwrap_err();
        assert!(error.contains("Failed to parse ZCode provider_config.json"));
        let _ = std::fs::remove_dir_all(file.parent().unwrap());
    }
}
