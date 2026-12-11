//! One-shot migration of the legacy `settings_config` shapes (B6).
//!
//! Rows written before the 19-app alignment kept the shape of their target file
//! instead of the official `settings_config` shape. The six affected apps are
//! converted once, guarded by `<data dir>/ccs/config-shape-v2`:
//!
//! - Grok Build: the TOML structure becomes a `config` document.
//! - OpenCode / OpenClaw: top-level credentials move into the official node.
//! - Hermes: a nested `model` section becomes the flat provider node.
//! - Pi / MiniMax Code: kept verbatim; their stored node already has no
//!   deterministic legacy shape to map.
//!
//! A row that is already in the new shape, or that cannot be identified with
//! confidence, is left untouched (and stays editable in the raw JSON editor).
//! Migration only reads and writes `ccs.db`; it never touches the CLI configs.

use std::fs;
use std::path::{Path, PathBuf};

use serde_json::{json, Map, Value};
use sqlx::sqlite::{SqliteConnectOptions, SqlitePoolOptions};
use sqlx::Row;

use crate::ccs::app_type::AppType;
use crate::ccs::db::Database;
use crate::ccs::paths;
use crate::ccs::provider::ProviderMeta;

/// Apps whose stored rows may predate the official shape.
const LEGACY_APPS: [AppType; 6] = [
    AppType::GrokBuild,
    AppType::OpenCode,
    AppType::OpenClaw,
    AppType::Hermes,
    AppType::Pi,
    AppType::Mcode,
];

/// Marker file that makes the migration one-shot.
const MARKER_NAME: &str = "config-shape-v2";

fn marker_path() -> PathBuf {
    paths::store_dir().join(MARKER_NAME)
}

/// Result of converting one legacy row.
struct Conversion {
    settings_config: Value,
    /// OpenCode legacy rows are V1 (`provider` map) declarations.
    opencode_v1: bool,
}

/// Converts one row when its shape is recognized, otherwise `None`.
///
/// Already-converted rows also return `None`, which keeps a second run a no-op.
fn convert(app: AppType, settings: &Value) -> Option<Conversion> {
    let settings_config = match app {
        AppType::GrokBuild => convert_grok(settings),
        AppType::OpenCode => convert_opencode(settings),
        AppType::OpenClaw => convert_openclaw(settings),
        AppType::Hermes => convert_hermes(settings),
        // Pi and MiniMax Code rows are the native provider node already; there is
        // no deterministic legacy shape, so nothing is guessed.
        AppType::Pi | AppType::Mcode => None,
        _ => None,
    }?;
    Some(Conversion {
        settings_config,
        opencode_v1: matches!(app, AppType::OpenCode),
    })
}

/// Grok Build: `{ models, model }` (the config.toml structure) becomes
/// `{ config: "<TOML text>", auth: {} }`.
fn convert_grok(settings: &Value) -> Option<Value> {
    let object = settings.as_object()?;
    // The official shape already carries the TOML document as text.
    if object.get("config").is_some() {
        return None;
    }

    let mut document = toml::Table::new();
    let mut recognized = false;
    for section in ["models", "model"] {
        let Some(value) = object.get(section) else {
            continue;
        };
        if !value.is_object() {
            return None;
        }
        let table = toml::Value::try_from(value.clone()).ok()?;
        document.insert(section.to_string(), table);
        recognized = true;
    }
    if !recognized {
        return None;
    }

    let text = toml::to_string(&toml::Value::Table(document)).ok()?;
    Some(json!({ "config": text, "auth": {} }))
}

/// OpenCode: top-level `providerId` / `baseURL` / `apiKey` / `model` become the
/// V1 node `{ npm, name?, options: { baseURL, apiKey }, models }`.
fn convert_opencode(settings: &Value) -> Option<Value> {
    let object = settings.as_object()?;
    let legacy = object.contains_key("providerId")
        || object.contains_key("baseURL")
        || object.contains_key("apiKey")
        || object.contains_key("modelName")
        || object.get("model").is_some_and(Value::is_string);
    if !legacy {
        return None;
    }

    let mut node = Map::new();
    node.insert(
        "npm".to_string(),
        object
            .get("npm")
            .cloned()
            .unwrap_or_else(|| json!("@ai-sdk/openai-compatible")),
    );
    if let Some(name) = object.get("name") {
        node.insert("name".to_string(), name.clone());
    }

    let mut options = object
        .get("options")
        .and_then(Value::as_object)
        .cloned()
        .unwrap_or_default();
    for key in ["baseURL", "apiKey"] {
        if let Some(value) = object.get(key) {
            options
                .entry(key.to_string())
                .or_insert_with(|| value.clone());
        }
    }
    if !options.is_empty() {
        node.insert("options".to_string(), Value::Object(options));
    }

    if let Some(models) = object.get("models") {
        node.insert("models".to_string(), models.clone());
    } else if let Some(model) = object.get("model").and_then(Value::as_str) {
        let name = object
            .get("modelName")
            .cloned()
            .unwrap_or_else(|| json!(model));
        node.insert("models".to_string(), json!({ model: { "name": name } }));
    }

    // Keep unknown fields so nothing the user wrote is lost.
    for (key, value) in object {
        if !matches!(
            key.as_str(),
            "providerId"
                | "npm"
                | "name"
                | "options"
                | "baseURL"
                | "apiKey"
                | "model"
                | "modelName"
                | "models"
        ) {
            node.insert(key.clone(), value.clone());
        }
    }

    Some(Value::Object(node))
}

/// OpenClaw: drops `providerId`, heals `baseURL` to `baseUrl`, and turns a
/// single `model` string into the `models` array the native node expects.
fn convert_openclaw(settings: &Value) -> Option<Value> {
    let object = settings.as_object()?;
    let legacy = object.contains_key("providerId")
        || object.contains_key("baseURL")
        || object.get("model").is_some_and(Value::is_string);
    if !legacy {
        return None;
    }

    let mut node = object.clone();
    node.remove("providerId");
    if let Some(base_url) = node.remove("baseURL") {
        node.entry("baseUrl".to_string()).or_insert(base_url);
    }
    if node.get("model").is_some_and(Value::is_string) {
        let model = node
            .remove("model")
            .and_then(|value| value.as_str().map(str::to_string))
            .expect("the model value was checked as a string");
        if !node.contains_key("models") {
            node.insert(
                "models".to_string(),
                json!([{ "id": model, "name": model }]),
            );
        }
    }

    Some(Value::Object(node))
}

/// Hermes: the legacy nested `model: { provider, base_url, default }` becomes
/// the flat `{ base_url, api_key?, model }` node. The flat shape already is the
/// source shape and returns `None`. Anything ambiguous is kept verbatim.
fn convert_hermes(settings: &Value) -> Option<Value> {
    let object = settings.as_object()?;
    let model = object.get("model")?.as_object()?;

    let default = model
        .get("default")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|value| !value.is_empty())?;
    let model_base_url = model
        .get("base_url")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|value| !value.is_empty());
    let flat_base_url = object
        .get("base_url")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|value| !value.is_empty());
    let base_url = model_base_url.or(flat_base_url)?;

    let mut node = object.clone();
    node.remove("model");
    node.insert("base_url".to_string(), json!(base_url));
    node.insert("model".to_string(), json!(default));
    if !node.contains_key("api_key") {
        if let Some(api_key) = model
            .get("api_key")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|value| !value.is_empty())
        {
            node.insert("api_key".to_string(), json!(api_key));
        }
    }

    Some(Value::Object(node))
}

/// Rows converted during one pass.
#[derive(Debug, Default, PartialEq, Eq)]
struct Stats {
    converted: usize,
    failed: usize,
}

async fn migrate_database(db: &Database, marker: &Path) -> Result<Stats, String> {
    if marker.exists() {
        return Ok(Stats::default());
    }

    let mut stats = Stats::default();
    for app in LEGACY_APPS {
        let rows =
            sqlx::query("SELECT id, settings_config, meta FROM providers WHERE app_type = ?1")
                .bind(app.as_str())
                .fetch_all(&db.pool)
                .await
                .map_err(|error| format!("Failed to read cc-switch providers: {error}"))?;

        for row in rows {
            let id: String = row.try_get("id").map_err(|error| error.to_string())?;
            let settings_text: String = row
                .try_get("settings_config")
                .map_err(|error| error.to_string())?;
            let meta_text: String = row.try_get("meta").map_err(|error| error.to_string())?;

            let settings: Value = match serde_json::from_str(&settings_text) {
                Ok(settings) => settings,
                Err(_) => {
                    stats.failed += 1;
                    eprintln!(
                        "cc-switch migration: unreadable provider {id} ({})",
                        app.as_str()
                    );
                    continue;
                }
            };
            let Some(conversion) = convert(app, &settings) else {
                continue;
            };

            let Ok(settings_json) = serde_json::to_string(&conversion.settings_config) else {
                stats.failed += 1;
                eprintln!(
                    "cc-switch migration: cannot serialize provider {id} ({})",
                    app.as_str()
                );
                continue;
            };
            let updated = if conversion.opencode_v1 {
                // Only OpenCode needs a meta marker; every other app keeps its
                // stored meta untouched so unknown fields are never dropped.
                let mut meta: ProviderMeta = serde_json::from_str(&meta_text).unwrap_or_default();
                meta.opencode_config_format = Some("v1".to_string());
                let Ok(meta_json) = serde_json::to_string(&meta) else {
                    stats.failed += 1;
                    eprintln!(
                        "cc-switch migration: cannot serialize meta of provider {id} ({})",
                        app.as_str()
                    );
                    continue;
                };
                sqlx::query(
                    "UPDATE providers SET settings_config = ?1, meta = ?2
                     WHERE id = ?3 AND app_type = ?4",
                )
                .bind(settings_json)
                .bind(meta_json)
                .bind(id.as_str())
                .bind(app.as_str())
                .execute(&db.pool)
                .await
            } else {
                sqlx::query(
                    "UPDATE providers SET settings_config = ?1
                     WHERE id = ?2 AND app_type = ?3",
                )
                .bind(settings_json)
                .bind(id.as_str())
                .bind(app.as_str())
                .execute(&db.pool)
                .await
            }
            .map_err(|error| format!("Failed to update cc-switch providers: {error}"))?;

            if updated.rows_affected() == 1 {
                stats.converted += 1;
            } else {
                stats.failed += 1;
                eprintln!(
                    "cc-switch migration: provider {id} ({}) disappeared",
                    app.as_str()
                );
            }
        }
    }

    write_marker(marker)?;
    eprintln!(
        "cc-switch migration: converted {} legacy provider rows ({} failed)",
        stats.converted, stats.failed
    );
    Ok(stats)
}

/// Writes the marker atomically: a temp file first, then a rename.
fn write_marker(marker: &Path) -> Result<(), String> {
    if let Some(parent) = marker.parent() {
        fs::create_dir_all(parent)
            .map_err(|error| format!("Failed to create {}: {error}", parent.display()))?;
    }
    let temp = marker.with_extension("tmp");
    fs::write(&temp, "v2\n")
        .map_err(|error| format!("Failed to write {}: {error}", temp.display()))?;
    fs::rename(&temp, marker).map_err(|error| {
        format!(
            "Failed to rename {} to {}: {error}",
            temp.display(),
            marker.display()
        )
    })
}

/// Runs the one-shot migration. Safe to call on every startup.
///
/// The migration work runs on its own thread and runtime because this function
/// is called synchronously from the async database initialization, where
/// opening a second pool on the same thread would need a nested runtime. Any
/// failure is logged (app and provider id only) and swallowed: a failed
/// migration must never block startup, and the marker stays absent so the next
/// launch retries.
pub fn run_once() -> Result<(), String> {
    let marker = marker_path();
    if marker.exists() {
        return Ok(());
    }
    let db_path = paths::store_db();

    let outcome = std::thread::spawn(move || {
        let runtime = match tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
        {
            Ok(runtime) => runtime,
            Err(error) => {
                return Err(format!("Failed to start the migration runtime: {error}"));
            }
        };
        runtime.block_on(async move {
            let pool = SqlitePoolOptions::new()
                .max_connections(1)
                .connect_with(
                    SqliteConnectOptions::new()
                        .filename(&db_path)
                        .create_if_missing(true)
                        .foreign_keys(true),
                )
                .await
                .map_err(|error| format!("Failed to open {}: {error}", db_path.display()))?;
            let db = Database { pool };
            let result = migrate_database(&db, &marker).await;
            db.pool.close().await;
            result
        })
    })
    .join();

    match outcome {
        Ok(Ok(_)) => Ok(()),
        Ok(Err(error)) => {
            eprintln!("cc-switch migration skipped: {error}");
            Ok(())
        }
        Err(_) => {
            eprintln!("cc-switch migration stopped unexpectedly; the next launch retries");
            Ok(())
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn convert_settings(app: AppType, settings: Value) -> Option<Value> {
        convert(app, &settings).map(|conversion| conversion.settings_config)
    }

    #[test]
    fn grok_legacy_structure_becomes_a_toml_document() {
        let legacy = json!({
            "models": { "default": "m1" },
            "model": { "m1": { "base_url": "https://x", "api_key": "k", "context_window": 500000 } }
        });
        let conversion = convert(AppType::GrokBuild, &legacy).unwrap();
        assert_eq!(conversion.settings_config["auth"], json!({}));
        assert!(conversion.settings_config.get("models").is_none());

        let text = conversion.settings_config["config"].as_str().unwrap();
        let parsed: toml::Value = text.parse().unwrap();
        assert_eq!(parsed["models"]["default"].as_str(), Some("m1"));
        assert_eq!(
            parsed["model"]["m1"]["base_url"].as_str(),
            Some("https://x")
        );
        assert_eq!(
            parsed["model"]["m1"]["context_window"].as_integer(),
            Some(500000)
        );
    }

    #[test]
    fn grok_conversion_is_deterministic() {
        let legacy = json!({
            "models": { "default": "m1" },
            "model": { "m1": { "base_url": "https://x" } }
        });
        let first = convert_settings(AppType::GrokBuild, legacy.clone()).unwrap();
        let second = convert_settings(AppType::GrokBuild, legacy).unwrap();
        assert_eq!(first, second);
    }

    #[test]
    fn grok_new_shape_is_untouched() {
        let new = json!({ "config": "[models]\ndefault = \"m1\"\n" });
        assert!(convert(AppType::GrokBuild, &new).is_none());
    }

    #[test]
    fn grok_unrecognized_shape_is_untouched() {
        assert!(convert(AppType::GrokBuild, &json!({})).is_none());
        assert!(convert(AppType::GrokBuild, &json!({ "models": "nope" })).is_none());
        assert!(convert(AppType::GrokBuild, &json!({ "config": 1 })).is_none());
    }

    #[test]
    fn opencode_legacy_row_becomes_a_v1_node() {
        let legacy = json!({
            "providerId": "my-prov",
            "npm": "@ai-sdk/openai-compatible",
            "name": "My Provider",
            "baseURL": "https://x",
            "apiKey": "sk-x",
            "model": "m1",
            "modelName": "Model One"
        });
        let conversion = convert(AppType::OpenCode, &legacy).unwrap();
        assert!(conversion.opencode_v1);
        assert_eq!(
            conversion.settings_config,
            json!({
                "npm": "@ai-sdk/openai-compatible",
                "name": "My Provider",
                "options": { "baseURL": "https://x", "apiKey": "sk-x" },
                "models": { "m1": { "name": "Model One" } }
            })
        );
    }

    #[test]
    fn opencode_keeps_models_and_unknown_fields() {
        let legacy = json!({
            "providerId": "my-prov",
            "baseURL": "https://x",
            "models": { "m1": { "name": "M1" } },
            "timeout": 30
        });
        let new = convert_settings(AppType::OpenCode, legacy).unwrap();
        assert_eq!(new["options"]["baseURL"], "https://x");
        assert_eq!(new["models"]["m1"]["name"], "M1");
        assert_eq!(new["timeout"], 30);
        assert_eq!(new["npm"], "@ai-sdk/openai-compatible");
        assert!(new.get("providerId").is_none());
    }

    #[test]
    fn opencode_v1_node_and_v2_node_are_untouched() {
        let v1 = json!({
            "npm": "@ai-sdk/openai",
            "options": { "baseURL": "https://x", "apiKey": "k" },
            "models": { "m1": {} }
        });
        assert!(convert(AppType::OpenCode, &v1).is_none());

        let v2 = json!({ "package": "@ai-sdk/openai", "settings": { "timeout": 30 } });
        assert!(convert(AppType::OpenCode, &v2).is_none());
    }

    #[test]
    fn openclaw_legacy_row_uses_the_native_field_names() {
        let legacy = json!({
            "providerId": "x",
            "baseURL": "https://x",
            "apiKey": "k",
            "api": "openai-completions",
            "models": [{ "id": "m1", "name": "Model 1" }]
        });
        assert_eq!(
            convert_settings(AppType::OpenClaw, legacy).unwrap(),
            json!({
                "baseUrl": "https://x",
                "apiKey": "k",
                "api": "openai-completions",
                "models": [{ "id": "m1", "name": "Model 1" }]
            })
        );
    }

    #[test]
    fn openclaw_single_model_string_becomes_a_model_list() {
        let legacy = json!({ "providerId": "x", "baseURL": "https://x", "model": "m1" });
        let new = convert_settings(AppType::OpenClaw, legacy).unwrap();
        assert_eq!(new["baseUrl"], "https://x");
        assert_eq!(new["models"], json!([{ "id": "m1", "name": "m1" }]));
        assert!(new.get("providerId").is_none());
        assert!(new.get("model").is_none());
    }

    #[test]
    fn openclaw_new_shape_is_untouched() {
        let new = json!({
            "baseUrl": "https://x",
            "apiKey": "k",
            "api": "openai-completions",
            "models": [{ "id": "m1" }]
        });
        assert!(convert(AppType::OpenClaw, &new).is_none());
    }

    #[test]
    fn hermes_nested_model_section_becomes_the_flat_node() {
        let legacy = json!({
            "model": {
                "provider": "openrouter",
                "base_url": "https://openrouter.ai/api/v1",
                "default": "m1",
                "api_key": "sk-or"
            }
        });
        assert_eq!(
            convert_settings(AppType::Hermes, legacy).unwrap(),
            json!({
                "base_url": "https://openrouter.ai/api/v1",
                "api_key": "sk-or",
                "model": "m1"
            })
        );
    }

    #[test]
    fn hermes_flat_shape_is_untouched() {
        let flat = json!({
            "base_url": "https://x",
            "api_key": "k",
            "model": "m1",
            "models": { "m1": {} }
        });
        assert!(convert(AppType::Hermes, &flat).is_none());
    }

    #[test]
    fn hermes_ambiguous_section_is_untouched() {
        assert!(convert(
            AppType::Hermes,
            &json!({ "model": { "provider": "openrouter" } })
        )
        .is_none());
        assert!(convert(
            AppType::Hermes,
            &json!({ "model": { "base_url": "https://x" } })
        )
        .is_none());
    }

    #[test]
    fn pi_and_mcode_are_kept_verbatim() {
        let pi = json!({ "baseUrl": "https://x", "apiKey": "k", "models": [] });
        assert!(convert(AppType::Pi, &pi).is_none());
        assert!(convert(AppType::Mcode, &pi).is_none());
        let unknown = json!({ "model": "m1", "providerId": "x" });
        assert!(convert(AppType::Pi, &unknown).is_none());
        assert!(convert(AppType::Mcode, &unknown).is_none());
    }

    /// A migration that runs on a marker-free DB converts the recognized rows,
    /// leaves every other column alone, and is a no-op on the next pass.
    #[tokio::test]
    async fn migration_converts_rows_once_and_keeps_other_columns() {
        let dir = std::env::temp_dir().join(format!("ccs-migrate-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let marker = dir.join(MARKER_NAME);

        let db = Database::memory().await.unwrap();
        insert_provider(
            &db,
            AppType::GrokBuild,
            "g1",
            json!({
                "models": { "default": "m1" },
                "model": { "m1": { "base_url": "https://x", "api_key": "k" } }
            }),
            "{}",
            true,
            0,
        )
        .await;
        insert_provider(
            &db,
            AppType::OpenCode,
            "o1",
            json!({ "providerId": "p", "baseURL": "https://o", "apiKey": "sk" }),
            r#"{"apiKeyField":"ANTHROPIC_API_KEY"}"#,
            false,
            3,
        )
        .await;
        insert_provider(
            &db,
            AppType::Pi,
            "p1",
            json!({ "baseUrl": "https://pi", "apiKey": "k" }),
            "{}",
            false,
            1,
        )
        .await;

        let stats = migrate_database(&db, &marker).await.unwrap();
        assert_eq!(
            stats,
            Stats {
                converted: 2,
                failed: 0
            }
        );
        assert!(marker.exists());

        let (grok_settings, grok_meta, grok_name, grok_sort, grok_current) =
            fetch_provider(&db, AppType::GrokBuild, "g1").await;
        let converted_grok: Value = serde_json::from_str(&grok_settings).unwrap();
        assert!(converted_grok["config"].is_string());
        assert_eq!(converted_grok["auth"], json!({}));
        assert_eq!(grok_meta, "{}");
        assert_eq!(grok_name, "g1");
        assert_eq!(grok_sort, 0);
        assert!(grok_current);

        let (opencode_settings, opencode_meta, opencode_name, opencode_sort, opencode_current) =
            fetch_provider(&db, AppType::OpenCode, "o1").await;
        let converted_opencode: Value = serde_json::from_str(&opencode_settings).unwrap();
        assert_eq!(converted_opencode["options"]["baseURL"], "https://o");
        assert!(converted_opencode.get("providerId").is_none());
        let meta: ProviderMeta = serde_json::from_str(&opencode_meta).unwrap();
        assert_eq!(meta.opencode_config_format.as_deref(), Some("v1"));
        assert_eq!(meta.api_key_field.as_deref(), Some("ANTHROPIC_API_KEY"));
        assert_eq!(opencode_name, "o1");
        assert_eq!(opencode_sort, 3);
        assert!(!opencode_current);

        let (pi_settings, _, _, _, _) = fetch_provider(&db, AppType::Pi, "p1").await;
        assert_eq!(
            serde_json::from_str::<Value>(&pi_settings).unwrap(),
            json!({ "baseUrl": "https://pi", "apiKey": "k" })
        );

        // The marker makes the next pass a no-op even if a legacy-shaped row is
        // inserted afterwards.
        insert_provider(
            &db,
            AppType::OpenClaw,
            "c1",
            json!({ "providerId": "x", "baseURL": "https://c" }),
            "{}",
            false,
            2,
        )
        .await;
        let second = migrate_database(&db, &marker).await.unwrap();
        assert_eq!(second, Stats::default());
        let (openclaw_settings, _, _, _, _) = fetch_provider(&db, AppType::OpenClaw, "c1").await;
        assert_eq!(
            serde_json::from_str::<Value>(&openclaw_settings).unwrap(),
            json!({ "providerId": "x", "baseURL": "https://c" })
        );

        let _ = fs::remove_dir_all(&dir);
    }

    /// Converting twice without the marker is also a no-op: the new shape is
    /// not recognized as legacy.
    #[test]
    fn conversions_are_idempotent() {
        let cases = [
            (
                AppType::GrokBuild,
                json!({ "models": { "default": "m1" }, "model": { "m1": {} } }),
            ),
            (
                AppType::OpenCode,
                json!({ "providerId": "p", "baseURL": "https://x", "apiKey": "k" }),
            ),
            (
                AppType::OpenClaw,
                json!({ "providerId": "p", "baseURL": "https://x", "apiKey": "k" }),
            ),
            (
                AppType::Hermes,
                json!({ "model": { "base_url": "https://x", "default": "m1" } }),
            ),
        ];
        for (app, legacy) in cases {
            let converted = convert_settings(app, legacy);
            let Some(converted) = converted else {
                panic!("{}: the legacy shape was not recognized", app.as_str());
            };
            assert!(
                convert(app, &converted).is_none(),
                "{}: converting twice changed the row again",
                app.as_str()
            );
        }
    }

    async fn insert_provider(
        db: &Database,
        app: AppType,
        id: &str,
        settings: Value,
        meta: &str,
        is_current: bool,
        sort_index: i64,
    ) {
        sqlx::query(
            "INSERT INTO providers (
                id, app_type, name, settings_config, meta, is_current, sort_index
             ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
        )
        .bind(id)
        .bind(app.as_str())
        .bind(id)
        .bind(serde_json::to_string(&settings).unwrap())
        .bind(meta)
        .bind(is_current)
        .bind(sort_index)
        .execute(&db.pool)
        .await
        .unwrap();
    }

    async fn fetch_provider(
        db: &Database,
        app: AppType,
        id: &str,
    ) -> (String, String, String, i64, bool) {
        let row = sqlx::query(
            "SELECT name, settings_config, meta, sort_index, is_current
             FROM providers WHERE id = ?1 AND app_type = ?2",
        )
        .bind(id)
        .bind(app.as_str())
        .fetch_one(&db.pool)
        .await
        .unwrap();
        (
            row.try_get("settings_config").unwrap(),
            row.try_get("meta").unwrap(),
            row.try_get("name").unwrap(),
            row.try_get("sort_index").unwrap(),
            row.try_get("is_current").unwrap(),
        )
    }
}
