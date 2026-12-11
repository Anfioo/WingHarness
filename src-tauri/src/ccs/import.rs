//! Provider import: preview -> select -> save.
//!
//! Three sources:
//! - The app's own live configuration (all 19 apps, read through [`super::live`])
//! - The official cc-switch SQLite database
//! - A JSON file in this app's export format
//!
//! A preview marks every entry `new` or `update` relative to the selected app;
//! saving overwrites an existing id or appends a new row. Importing a live
//! configuration is additive for apps that keep several providers side by side
//! and a single `default` row for switch-style apps. It never changes the
//! current provider and never writes the app's CLI configuration.

use std::path::Path;

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use super::app_type::AppType;
use super::live;
use super::paths;
use super::project::LiveProvider;
use super::provider::{Provider, ProviderMeta};
use super::store;

/// One preview/import row, with its status relative to the app's store.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportedProvider {
    pub id: String,
    pub name: String,
    #[serde(rename = "settingsConfig")]
    pub settings_config: Value,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub website_url: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub category: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub created_at: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub notes: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub meta: Option<ProviderMeta>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub icon: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub icon_color: Option<String>,
    /// `new` (the app has no row with this id yet) or `update` (saving replaces it).
    pub status: String,
}

impl ImportedProvider {
    async fn from_provider(app: AppType, p: Provider) -> Self {
        let status = status_label(store::get(app, &p.id).await.is_some());
        ImportedProvider {
            id: p.id,
            name: p.name,
            settings_config: p.settings_config,
            website_url: p.website_url,
            category: p.category,
            created_at: p.created_at,
            notes: p.notes,
            meta: p.meta,
            icon: p.icon,
            icon_color: p.icon_color,
            status,
        }
    }

    fn into_provider(self) -> Provider {
        Provider {
            id: self.id,
            name: self.name,
            settings_config: self.settings_config,
            website_url: self.website_url,
            category: self.category,
            created_at: self.created_at,
            sort_index: None,
            notes: self.notes,
            meta: self.meta,
            icon: self.icon,
            icon_color: self.icon_color,
        }
    }
}

// ============================================================================
// Source one: the app's own live configuration
// ============================================================================

/// Previews the app's live configuration.
///
/// The additive reader runs first: every provider it finds becomes one row. When
/// it finds nothing, the app is either switch-style or its live configuration is
/// empty, so the default reader runs and yields a single `default` row. Both
/// readers returning nothing is an empty preview, not an error; a malformed file
/// is an error from the reader.
pub async fn preview_live(app: AppType) -> Result<Vec<ImportedProvider>, String> {
    let live_providers = live::read_live(app)?;
    if !live_providers.is_empty() {
        let mut existing = Vec::with_capacity(live_providers.len());
        for provider in &live_providers {
            existing.push(store::get(app, &provider.id).await.is_some());
        }
        return Ok(build_live_entries(live_providers, &existing));
    }

    let Some(provider) = live::read_live_default(app)? else {
        return Ok(Vec::new());
    };
    let exists = store::get(app, "default").await.is_some();
    Ok(vec![default_entry(provider, exists)])
}

/// `new` or `update` for a row that may already exist in the app's store.
fn status_label(exists: bool) -> String {
    if exists { "update" } else { "new" }.to_string()
}

/// Maps one live provider to an import row.
fn live_entry(live: LiveProvider, exists: bool) -> ImportedProvider {
    ImportedProvider {
        id: live.id,
        name: live.name,
        settings_config: live.settings_config,
        website_url: None,
        category: None,
        created_at: None,
        notes: None,
        meta: live.meta,
        icon: None,
        icon_color: None,
        status: status_label(exists),
    }
}

/// Maps every live provider, pairing each with whether its id already exists.
fn build_live_entries(live: Vec<LiveProvider>, existing: &[bool]) -> Vec<ImportedProvider> {
    debug_assert_eq!(live.len(), existing.len());
    live.into_iter()
        .zip(existing.iter().copied())
        .map(|(provider, exists)| live_entry(provider, exists))
        .collect()
}

/// Builds the single `default` row a switch-style app imports.
fn default_entry(provider: Provider, exists: bool) -> ImportedProvider {
    ImportedProvider {
        id: "default".to_string(),
        name: "默认（本机配置）".to_string(),
        settings_config: provider.settings_config,
        website_url: None,
        category: Some("custom".to_string()),
        created_at: None,
        notes: None,
        meta: provider.meta,
        icon: None,
        icon_color: None,
        status: status_label(exists),
    }
}

// ============================================================================
// Source two: the official cc-switch database
// ============================================================================

/// Default cc-switch database path (`~/.cc-switch/cc-switch.db`).
pub fn default_cc_switch_db() -> std::path::PathBuf {
    paths::home_dir().join(".cc-switch").join("cc-switch.db")
}

/// Previews the providers in a cc-switch database. An empty `db_path` uses the default.
pub async fn preview_cc_switch_db(
    app: AppType,
    db_path: Option<String>,
) -> Result<Vec<ImportedProvider>, String> {
    let path = db_path
        .map(std::path::PathBuf::from)
        .unwrap_or_else(default_cc_switch_db);
    if !path.exists() {
        return Err(format!("cc-switch database not found: {}", path.display()));
    }
    read_cc_switch_db(app, &path).await
}

async fn read_cc_switch_db(app: AppType, path: &Path) -> Result<Vec<ImportedProvider>, String> {
    // Read the official database directly: its providers table matches ours, so
    // the same DAO works unchanged for every app.
    let db = super::db::Database::open_readonly(path).await?;
    read_providers_from(app, &db).await
}

/// Reads the providers table of an already opened database.
async fn read_providers_from(
    app: AppType,
    db: &super::db::Database,
) -> Result<Vec<ImportedProvider>, String> {
    let providers = db
        .list_providers(app.as_str())
        .await
        .map_err(|e| format!("Failed to read the providers table: {e}"))?;

    let mut out = Vec::with_capacity(providers.len());
    for provider in providers {
        out.push(ImportedProvider::from_provider(app, provider).await);
    }
    Ok(out)
}

// ============================================================================
// Source three: a JSON file (this app's export format)
// ============================================================================

/// Previews the providers in a JSON file. Accepts `{data:{app:{list:[...]}}}`,
/// an array, or a single provider object.
pub async fn preview_json_file(app: AppType, path: &str) -> Result<Vec<ImportedProvider>, String> {
    let text = std::fs::read_to_string(path).map_err(|e| format!("Failed to read {path}: {e}"))?;
    let value: Value = serde_json::from_str(&text).map_err(|e| format!("Invalid JSON: {e}"))?;

    let raw: Vec<Value> = match value {
        Value::Array(items) => items,
        Value::Object(ref map) => {
            // This app's export format: { data: { <app>: { list: [...] } } }
            if let Some(list) = map
                .get("data")
                .and_then(|d| d.get(app.as_str()))
                .and_then(|a| a.get("list"))
                .and_then(Value::as_array)
            {
                list.clone()
            } else {
                vec![value.clone()]
            }
        }
        _ => return Err("The file is not a valid provider JSON.".to_string()),
    };

    let mut out = Vec::new();
    for item in raw {
        let Some(provider) = parse_provider_value(app, item).await else {
            continue;
        };
        out.push(provider);
    }
    Ok(out)
}

async fn parse_provider_value(app: AppType, value: Value) -> Option<ImportedProvider> {
    let obj = value.as_object()?;
    let id = obj
        .get("id")
        .and_then(Value::as_str)
        .unwrap_or("imported")
        .to_string();
    let name = obj
        .get("name")
        .and_then(Value::as_str)
        .unwrap_or(&id)
        .to_string();
    let settings_config = obj
        .get("settingsConfig")
        .cloned()
        .unwrap_or_else(|| json!({}));
    let meta = obj
        .get("meta")
        .and_then(|m| serde_json::from_value::<ProviderMeta>(m.clone()).ok());
    Some(ImportedProvider {
        status: status_label(store::get(app, &id).await.is_some()),
        id,
        name,
        settings_config,
        website_url: obj
            .get("websiteUrl")
            .and_then(Value::as_str)
            .map(String::from),
        category: obj
            .get("category")
            .and_then(Value::as_str)
            .map(String::from),
        created_at: obj.get("createdAt").and_then(Value::as_i64),
        notes: obj.get("notes").and_then(Value::as_str).map(String::from),
        meta,
        icon: obj.get("icon").and_then(Value::as_str).map(String::from),
        icon_color: obj
            .get("iconColor")
            .and_then(Value::as_str)
            .map(String::from),
    })
}

// ============================================================================
// Saving
// ============================================================================

/// Saves the selected import rows: overwrites an existing id, appends otherwise.
/// Returns the number of rows handled.
pub async fn save_imported(
    app: AppType,
    providers: Vec<ImportedProvider>,
) -> Result<usize, String> {
    let mut count = 0;
    for imp in providers {
        let provider = imp.into_provider();
        let id = provider.id.clone();
        if store::get(app, &id).await.is_some() {
            store::update(app, &id, provider).await?;
        } else {
            store::add(app, provider).await?;
        }
        count += 1;
    }
    Ok(count)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn live_row(id: &str, name: &str) -> LiveProvider {
        LiveProvider {
            id: id.to_string(),
            name: name.to_string(),
            settings_config: json!({ "provider": { "type": "openai", "baseUrl": "https://x" } }),
            meta: None,
        }
    }

    fn temp_file(name: &str, body: &str) -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!("ccs-import-{}-{name}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("providers.json");
        std::fs::write(&path, body).unwrap();
        path
    }

    #[test]
    fn additive_live_rows_become_one_entry_each() {
        let out = build_live_entries(
            vec![live_row("a", "A"), live_row("b", "B")],
            &[false, false],
        );
        assert_eq!(out.len(), 2);
        assert_eq!(out[0].id, "a");
        assert_eq!(out[0].name, "A");
        assert_eq!(out[1].id, "b");
        assert_eq!(out[0].status, "new");
        assert_eq!(out[1].status, "new");
        assert_eq!(out[0].settings_config, live_row("a", "A").settings_config);
    }

    #[test]
    fn existing_live_id_is_an_update() {
        let out = build_live_entries(vec![live_row("a", "A")], &[true]);
        assert_eq!(out.len(), 1);
        assert_eq!(out[0].status, "update");
    }

    #[test]
    fn live_entry_keeps_provider_meta() {
        let mut row = live_row("oc", "OpenCode");
        row.meta = Some(ProviderMeta {
            opencode_config_format: Some("v2".to_string()),
            ..Default::default()
        });
        let entry = live_entry(row, false);
        assert_eq!(
            entry
                .meta
                .as_ref()
                .and_then(|meta| meta.opencode_config_format.as_deref()),
            Some("v2")
        );
    }

    #[test]
    fn switch_style_default_is_one_custom_default_row() {
        let provider = Provider::new(
            "default".into(),
            "live".into(),
            json!({ "env": { "ANTHROPIC_BASE_URL": "https://x" } }),
        );
        let entry = default_entry(provider, false);
        assert_eq!(entry.id, "default");
        assert_eq!(entry.name, "默认（本机配置）");
        assert_eq!(entry.category.as_deref(), Some("custom"));
        assert_eq!(entry.status, "new");
        assert_eq!(
            entry.settings_config["env"]["ANTHROPIC_BASE_URL"],
            "https://x"
        );

        assert_eq!(
            default_entry(Provider::new("default".into(), "x".into(), json!({})), true).status,
            "update"
        );
    }

    #[tokio::test]
    async fn official_database_rows_are_readable() {
        let db = super::super::db::Database::memory().await.unwrap();
        db.save_provider(
            "kimi",
            &Provider::new(
                "p1".into(),
                "Kimi Provider".into(),
                json!({ "provider": { "type": "openai" } }),
            ),
        )
        .await
        .unwrap();

        let out = read_providers_from(AppType::Kimi, &db).await.unwrap();
        assert_eq!(out.len(), 1);
        assert_eq!(out[0].id, "p1");
        assert_eq!(out[0].name, "Kimi Provider");
        assert_eq!(out[0].settings_config["provider"]["type"], "openai");
    }

    #[tokio::test]
    async fn parses_json_array_of_providers() {
        let path = temp_file(
            "array",
            r#"[{"id":"x","name":"X","settingsConfig":{"env":{"ANTHROPIC_BASE_URL":"https://x"}}}]"#,
        );
        let out = preview_json_file(AppType::Claude, path.to_str().unwrap())
            .await
            .unwrap();
        assert_eq!(out.len(), 1);
        assert_eq!(out[0].id, "x");
        std::fs::remove_file(&path).unwrap();
    }

    #[tokio::test]
    async fn parses_store_file_shape() {
        let path = temp_file(
            "store",
            r#"{"version":1,"data":{"claude":{"current":null,"list":[{"id":"a","name":"A","settingsConfig":{}}]}}}"#,
        );
        let out = preview_json_file(AppType::Claude, path.to_str().unwrap())
            .await
            .unwrap();
        assert_eq!(out.len(), 1);
        assert_eq!(out[0].id, "a");
        std::fs::remove_file(&path).unwrap();
    }

    #[tokio::test]
    async fn parses_single_provider_object() {
        let path = temp_file(
            "object",
            r#"{"id":"one","name":"One","settingsConfig":{"url":"https://x"}}"#,
        );
        let out = preview_json_file(AppType::Kimi, path.to_str().unwrap())
            .await
            .unwrap();
        assert_eq!(out.len(), 1);
        assert_eq!(out[0].id, "one");
        assert_eq!(out[0].settings_config["url"], "https://x");
        std::fs::remove_file(&path).unwrap();
    }
}
