//! ZCode projection (B4).
//!
//! ZCode stores personal providers as rules in `~/.zcode/v2/provider_config.json`:
//! `config.providerConfigRules.providerRules[]`, each with a `providerId` and a
//! native `config` node. A provider row keeps the CC Switch shape
//! (`name`, `kind`, `options.baseURL/apiKey`, `models`), and projection maps it
//! onto a rule — using a known built-in template when the endpoint matches, and
//! an explicit `api` override otherwise.
//!
//! Rules ZCode owns (builtin/account/template-created) and the user's other
//! rules, model rules, ordering and any unknown top-level keys are left alone.

use std::fs;
use std::path::{Path, PathBuf};

use serde_json::{json, Map, Value};

use crate::ccs::app_type::AppType;
use crate::ccs::patch::PatchOp;
use crate::ccs::paths;
use crate::ccs::provider::Provider;
use crate::ccs::switch::atomic_write;

/// A ZCode built-in provider template (`zcode-builtin.json`).
pub(crate) struct Template {
    pub(crate) id: &'static str,
    pub(crate) base_url: &'static str,
    pub(crate) access_type: &'static str,
    pub(crate) api_type: &'static str,
}

const TEMPLATES: &[Template] = &[
    Template {
        id: "zai-api",
        base_url: "https://api.z.ai/api/anthropic",
        access_type: "zhipu-coding-plan-api-key",
        api_type: "anthropic-messages",
    },
    Template {
        id: "zai-standard-api",
        base_url: "https://api.z.ai/api/paas/v4",
        access_type: "api-key",
        api_type: "openai-chat-completions",
    },
    Template {
        id: "bigmodel-api",
        base_url: "https://open.bigmodel.cn/api/anthropic",
        access_type: "zhipu-coding-plan-api-key",
        api_type: "anthropic-messages",
    },
    Template {
        id: "bigmodel-standard-api",
        base_url: "https://open.bigmodel.cn/api/paas/v4",
        access_type: "api-key",
        api_type: "openai-chat-completions",
    },
    Template {
        id: "moonshot-kimi",
        base_url: "https://api.moonshot.cn/anthropic",
        access_type: "api-key",
        api_type: "anthropic-messages",
    },
    Template {
        id: "minimax",
        base_url: "https://api.minimaxi.com/anthropic",
        access_type: "api-key",
        api_type: "anthropic-messages",
    },
    Template {
        id: "deepseek",
        base_url: "https://api.deepseek.com/anthropic",
        access_type: "api-key",
        api_type: "anthropic-messages",
    },
    Template {
        id: "qwen-alibaba-model-studio-cn",
        base_url: "https://dashscope.aliyuncs.com/apps/anthropic",
        access_type: "api-key",
        api_type: "anthropic-messages",
    },
    Template {
        id: "qwen-alibaba-model-studio-intl",
        base_url: "https://dashscope-intl.aliyuncs.com/compatible-mode/v1",
        access_type: "api-key",
        api_type: "openai-chat-completions",
    },
    Template {
        id: "xiaomi-mimo",
        base_url: "https://api.xiaomimimo.com/anthropic",
        access_type: "api-key",
        api_type: "anthropic-messages",
    },
    Template {
        id: "openai",
        base_url: "https://api.openai.com/v1",
        access_type: "api-key",
        api_type: "openai-responses",
    },
    Template {
        id: "anthropic",
        base_url: "https://api.anthropic.com/v1",
        access_type: "api-key",
        api_type: "anthropic-messages",
    },
    Template {
        id: "xai",
        base_url: "https://api.x.ai/v1",
        access_type: "api-key",
        api_type: "openai-responses",
    },
    Template {
        id: "openrouter",
        base_url: "https://openrouter.ai/api",
        access_type: "api-key",
        api_type: "anthropic-messages",
    },
];

const PROVIDER_MODEL_RULES: &str = "providerModelRules";
const MANUAL_PROVIDER_MODEL_RULES: &str = "manualProviderModelRules";

/// Additive app: no global key belongs to a single provider.
pub fn is_floor_path(_path: &[String]) -> bool {
    false
}

fn config_file() -> PathBuf {
    paths::target_file(AppType::ZCode, "main")
}

/// CC Switch provider kind → ZCode api type.
fn api_type_for_kind(kind: &str) -> &'static str {
    match kind {
        "openai-compatible" => "openai-chat-completions",
        "openai" => "openai-responses",
        _ => "anthropic-messages",
    }
}

/// ZCode api type → CC Switch provider kind.
pub(crate) fn kind_for_api_type(api_type: &str) -> &'static str {
    match api_type {
        "openai-chat-completions" => "openai-compatible",
        "openai-responses" => "openai",
        _ => "anthropic",
    }
}

fn find_template(base_url: &str, kind: &str) -> Option<&'static Template> {
    let normalized = base_url.trim().trim_end_matches('/');
    let want = api_type_for_kind(kind);
    TEMPLATES
        .iter()
        .find(|template| template.api_type == want && template.base_url == normalized)
}

pub(crate) fn template_by_id(id: &str) -> Option<&'static Template> {
    TEMPLATES.iter().find(|template| template.id == id)
}

/// Projects the provider into the merged `provider_config.json` document.
pub fn project(provider: &Provider) -> Result<Vec<PatchOp>, String> {
    if !is_projectable(&provider.settings_config) {
        return Ok(Vec::new());
    }
    let document = project_at(&config_file(), provider)?;
    Ok(vec![PatchOp::set(&[], document)])
}

/// A row with neither a kind nor credentials nor models has nothing to write;
/// the A0 form skeleton lands here instead of producing a bogus rule.
fn is_projectable(config: &Value) -> bool {
    let has = |field: &str| config.get(field).is_some();
    has("kind")
        || has("name")
        || has("options")
        || config
            .get("models")
            .and_then(Value::as_object)
            .is_some_and(|models| !models.is_empty())
}

pub(crate) fn project_at(file: &Path, provider: &Provider) -> Result<Value, String> {
    let mut document = Value::Object(read_document(file)?);
    let root = document
        .as_object_mut()
        .expect("read_document returns an object");
    // Only schema v1 is understood; a newer file is left for ZCode to manage.
    match root.get("schemaVersion") {
        None => {
            root.insert("schemaVersion".into(), json!(1));
        }
        Some(value) if value.as_i64() == Some(1) => {}
        Some(_) => return Err(
            "ZCode provider_config.json has an unsupported schemaVersion; refusing to rewrite it"
                .into(),
        ),
    }
    let config = root
        .entry("config")
        .or_insert_with(|| json!({}))
        .as_object_mut()
        .ok_or_else(|| "ZCode provider_config.json \"config\" must be an object".to_string())?;
    // ZCode cannot read the personal layer unless both model rule arrays exist.
    config.entry("modelConfigRules").or_insert_with(|| {
        json!({
            (PROVIDER_MODEL_RULES): [],
            (MANUAL_PROVIDER_MODEL_RULES): []
        })
    });
    if !config.get("modelConfigRules").is_some_and(Value::is_object) {
        return Err(
            "ZCode provider_config.json \"modelConfigRules\" must be an object".to_string(),
        );
    }
    let rules = config
        .entry("providerConfigRules")
        .or_insert_with(|| json!({}))
        .as_object_mut()
        .ok_or_else(|| {
            "ZCode provider_config.json \"providerConfigRules\" must be an object".to_string()
        })?
        .entry("providerRules")
        .or_insert_with(|| json!([]))
        .as_array_mut()
        .ok_or_else(|| {
            "ZCode provider_config.json \"providerRules\" must be an array".to_string()
        })?;

    let rule = build_rule(provider)?;
    match rules
        .iter_mut()
        .find(|rule| rule.get("providerId").and_then(Value::as_str) == Some(provider.id.as_str()))
    {
        Some(slot) => *slot = rule,
        None => rules.push(rule),
    }
    Ok(document)
}

fn build_rule(provider: &Provider) -> Result<Value, String> {
    let config = provider
        .settings_config
        .as_object()
        .ok_or_else(|| "ZCode provider config must be a JSON object".to_string())?;
    let kind = config
        .get("kind")
        .and_then(Value::as_str)
        .unwrap_or("anthropic");
    let options = config.get("options").and_then(Value::as_object);
    let base_url = options
        .and_then(|options| options.get("baseURL"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|url| !url.is_empty());
    let api_key = options
        .and_then(|options| options.get("apiKey"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|key| !key.is_empty());
    let template = base_url.and_then(|url| find_template(url, kind));

    let mut access = json!({ "type": template.map_or("api-key", |t| t.access_type) });
    if let Some(key) = api_key {
        access["apiKey"] = json!(key);
    }

    let model_ids: Vec<Value> = config
        .get("models")
        .and_then(Value::as_object)
        .map(|models| {
            models
                .keys()
                .filter(|id| !id.is_empty())
                .map(|id| json!(id))
                .collect()
        })
        .unwrap_or_default();

    let mut rule_config = json!({
        "group": "standard-personal",
        "access": access,
        "personalModelIds": model_ids.clone(),
        "modelOrder": model_ids,
    });
    if template.is_none() {
        let mut api = json!({ "type": api_type_for_kind(kind) });
        if let Some(url) = base_url {
            api["baseUrl"] = json!(url);
        }
        rule_config["api"] = api;
    }

    let mut rule = json!({ "providerId": provider.id, "config": rule_config });
    if let Some(name) = config
        .get("name")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|name| !name.is_empty())
    {
        rule["providerName"] = json!(name);
    }
    if let Some(enabled) = config.get("enabled").and_then(Value::as_bool) {
        rule["enabled"] = json!(enabled);
    }
    if let Some(template) = template {
        rule["templateId"] = json!(template.id);
    }
    Ok(rule)
}

/// Removes the provider's rule and everything ZCode deletes with it.
pub fn remove_provider(provider_id: &str) -> Result<(), String> {
    remove_provider_at(&config_file(), provider_id)
}

fn remove_provider_at(file: &Path, provider_id: &str) -> Result<(), String> {
    if !file.exists() {
        return Ok(());
    }
    let mut document = Value::Object(read_document(file)?);
    if !remove_rule(&mut document, provider_id) {
        return Ok(());
    }
    write_document(file, &document)
}

/// A missing file is an empty document.
pub(crate) fn read_document(file: &Path) -> Result<Map<String, Value>, String> {
    let text = match fs::read_to_string(file) {
        Ok(text) => text,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(Map::new()),
        Err(error) => return Err(format!("Failed to read {}: {error}", file.display())),
    };
    let text = text.trim_start_matches('\u{feff}').trim();
    if text.is_empty() {
        return Ok(Map::new());
    }
    match serde_json::from_str::<Value>(text)
        .map_err(|error| format!("Failed to parse ZCode provider_config.json: {error}"))?
    {
        Value::Object(map) => Ok(map),
        _ => Err("ZCode provider_config.json must be a JSON object".into()),
    }
}

fn write_document(file: &Path, document: &Value) -> Result<(), String> {
    if let Some(parent) = file.parent() {
        fs::create_dir_all(parent)
            .map_err(|error| format!("Failed to create {}: {error}", parent.display()))?;
    }
    let json = serde_json::to_string_pretty(document)
        .map_err(|error| format!("Failed to serialize ZCode provider_config.json: {error}"))?;
    atomic_write(file, &format!("{json}\n"))
}

/// Deletes the rule, its order entry, its model rules and its default
/// selection. Returns whether anything changed.
fn remove_rule(document: &mut Value, provider_id: &str) -> bool {
    let Some(config) = document.get_mut("config").and_then(Value::as_object_mut) else {
        return false;
    };
    let mut changed = false;
    if let Some(order) = config
        .get_mut("providerOrder")
        .and_then(Value::as_array_mut)
    {
        let before = order.len();
        order.retain(|value| value.as_str() != Some(provider_id));
        changed |= order.len() != before;
    }
    if let Some(rules) = config
        .get_mut("providerConfigRules")
        .and_then(|rules| rules.get_mut("providerRules"))
        .and_then(Value::as_array_mut)
    {
        let before = rules.len();
        rules.retain(|rule| rule.get("providerId").and_then(Value::as_str) != Some(provider_id));
        changed |= rules.len() != before;
    }
    if let Some(model_rules) = config
        .get_mut("modelConfigRules")
        .and_then(Value::as_object_mut)
    {
        for key in [PROVIDER_MODEL_RULES, MANUAL_PROVIDER_MODEL_RULES] {
            if let Some(rules) = model_rules.get_mut(key).and_then(Value::as_array_mut) {
                let before = rules.len();
                rules.retain(|rule| {
                    rule.get("providerId").and_then(Value::as_str) != Some(provider_id)
                });
                changed |= rules.len() != before;
            }
        }
    }
    if config
        .get("defaultModelSelection")
        .and_then(|selection| selection.get("providerId"))
        .and_then(Value::as_str)
        == Some(provider_id)
    {
        config.remove("defaultModelSelection");
        changed = true;
    }
    changed
}

/// Model ids of a rule (`personalModelIds` + `modelOrder`, de-duplicated).
pub(crate) fn rule_model_ids(rule_config: &Value) -> Vec<String> {
    let mut ids: Vec<String> = Vec::new();
    for key in ["modelOrder", "personalModelIds"] {
        for id in rule_config
            .get(key)
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
            .filter_map(Value::as_str)
        {
            if !id.is_empty() && !ids.iter().any(|known| known == id) {
                ids.push(id.to_string());
            }
        }
    }
    ids
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_file(name: &str, contents: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("ccs-zc-{}-{name}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let file = dir.join("provider_config.json");
        fs::write(&file, contents).unwrap();
        file
    }

    fn provider(config: Value) -> Provider {
        Provider::new("deepseek".into(), "DeepSeek".into(), config)
    }

    #[test]
    fn first_write_has_the_shape_zcode_requires() {
        let dir = std::env::temp_dir().join(format!("ccs-zc-new-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let file = dir.join("v2").join("provider_config.json");

        let merged = project_at(
            &file,
            &provider(json!({
                "name": "DeepSeek",
                "kind": "anthropic",
                "options": { "baseURL": "https://api.deepseek.com/anthropic", "apiKey": "sk-x" },
                "models": { "deepseek-chat": {}, "deepseek-reasoner": {} }
            })),
        )
        .unwrap();

        assert_eq!(merged["schemaVersion"], 1);
        assert!(merged["config"]["modelConfigRules"].is_object());
        let rule = &merged["config"]["providerConfigRules"]["providerRules"][0];
        assert_eq!(rule["providerId"], "deepseek");
        assert_eq!(rule["providerName"], "DeepSeek");
        assert_eq!(rule["templateId"], "deepseek");
        assert_eq!(rule["config"]["group"], "standard-personal");
        assert_eq!(rule["config"]["access"]["apiKey"], "sk-x");
        assert_eq!(
            rule["config"]["personalModelIds"],
            json!(["deepseek-chat", "deepseek-reasoner"])
        );
        // A template keeps ZCode's own api definition: no override is written.
        assert!(rule["config"].get("api").is_none());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn unknown_endpoint_writes_an_api_override_and_preserves_user_rules() {
        let file = temp_file(
            "preserve",
            r#"{"schemaVersion":1,"config":{
                "providerOrder":["mine"],
                "providerConfigRules":{"providerRules":[
                    {"providerId":"mine","config":{"access":{"type":"api-key","apiKey":"u"}}}
                ]},
                "modelConfigRules":{"providerModelRules":[],"manualProviderModelRules":[]}
            },"unknown":{"keep":true}}"#,
        );
        let merged = project_at(
            &file,
            &provider(json!({
                "kind": "openai-compatible",
                "options": { "baseURL": "https://llm.example/v1", "apiKey": "sk-y" },
                "models": { "m1": {} }
            })),
        )
        .unwrap();
        let rules = merged["config"]["providerConfigRules"]["providerRules"]
            .as_array()
            .unwrap();
        assert_eq!(rules.len(), 2);
        assert_eq!(rules[0]["providerId"], "mine");
        assert_eq!(rules[1]["providerId"], "deepseek");
        assert_eq!(rules[1]["config"]["api"]["type"], "openai-chat-completions");
        assert_eq!(
            rules[1]["config"]["api"]["baseUrl"],
            "https://llm.example/v1"
        );
        assert_eq!(rules[1]["config"]["access"]["type"], "api-key");
        assert_eq!(merged["config"]["providerOrder"], json!(["mine"]));
        assert_eq!(merged["unknown"], json!({"keep": true}));
        let _ = fs::remove_dir_all(file.parent().unwrap());
    }

    #[test]
    fn removing_a_rule_cleans_order_model_rules_and_default_selection() {
        let file = temp_file(
            "remove",
            r#"{"schemaVersion":1,"config":{
                "providerOrder":["mine","deepseek"],
                "providerConfigRules":{"providerRules":[
                    {"providerId":"mine","config":{}},
                    {"providerId":"deepseek","config":{}}
                ]},
                "modelConfigRules":{
                    "providerModelRules":[{"providerId":"deepseek"}],
                    "manualProviderModelRules":[{"providerId":"deepseek"},{"providerId":"mine"}]
                },
                "defaultModelSelection":{"providerId":"deepseek","modelId":"m1"}
            }}"#,
        );
        remove_provider_at(&file, "deepseek").unwrap();
        let value: Value = serde_json::from_str(&fs::read_to_string(&file).unwrap()).unwrap();
        assert_eq!(value["config"]["providerOrder"], json!(["mine"]));
        assert_eq!(
            value["config"]["providerConfigRules"]["providerRules"]
                .as_array()
                .unwrap()
                .len(),
            1
        );
        assert_eq!(
            value["config"]["modelConfigRules"]["providerModelRules"],
            json!([])
        );
        assert_eq!(
            value["config"]["modelConfigRules"]["manualProviderModelRules"],
            json!([{"providerId": "mine"}])
        );
        assert!(value["config"].get("defaultModelSelection").is_none());
        let _ = fs::remove_dir_all(file.parent().unwrap());
    }

    #[test]
    fn refuses_a_newer_schema_version() {
        let file = temp_file("schema", r#"{"schemaVersion":2,"config":{}}"#);
        let error = project_at(&file, &provider(json!({"kind": "anthropic"}))).unwrap_err();
        assert!(error.contains("unsupported schemaVersion"));
        let _ = fs::remove_dir_all(file.parent().unwrap());
    }

    #[test]
    fn corrupt_file_is_an_english_error() {
        let file = temp_file("corrupt", "{nope");
        let error = project_at(&file, &provider(json!({"kind": "anthropic"}))).unwrap_err();
        assert!(error.contains("Failed to parse ZCode provider_config.json"));
        let _ = fs::remove_dir_all(file.parent().unwrap());
    }

    #[test]
    fn empty_placeholder_row_projects_nothing() {
        assert!(project(&Provider::new("p".into(), "P".into(), json!({})))
            .unwrap()
            .is_empty());
    }
}
