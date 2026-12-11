//! Startup seeding and the manual "import the local configuration" action.
//!
//! Mirrors cc-switch's first-run behaviour: on a fresh install the user's
//! **existing** CLI configuration is read into a `default` provider and made
//! current, so the relay or official login already in use does not vanish, and
//! an official preset row is added as a way back to the official endpoint.
//!
//! Startup seeding only covers Claude Code (it reads `~/.claude/settings.json`);
//! the manual import command reaches every app through [`super::import`].

use serde_json::json;

use super::app_type::AppType;
use super::paths;
use super::provider::Provider;
use super::store;

/// Stable id of the official preset row (used for de-duplication only, not by
/// the projector).
pub fn official_id(app: AppType) -> Option<&'static str> {
    match app {
        AppType::Claude => Some("claude-official"),
        _ => None,
    }
}

/// Builds an app's official preset provider (empty config = official endpoint).
pub fn official_provider(app: AppType) -> Option<Provider> {
    match app {
        AppType::Claude => Some(Provider {
            id: official_id(app).unwrap().to_string(),
            name: "Claude Official".to_string(),
            settings_config: json!({ "env": {} }),
            website_url: Some("https://www.anthropic.com/claude-code".to_string()),
            category: Some("official".to_string()),
            created_at: Some(now_ms()),
            sort_index: None,
            notes: None,
            meta: None,
            icon: Some("anthropic".to_string()),
            icon_color: Some("#D4915D".to_string()),
        }),
        _ => None,
    }
}

/// Reads the local live configuration as one provider (id = `default`).
///
/// Returns `Ok(None)` when the file is missing or unreadable; startup must never
/// fail because a CLI has no configuration yet.
///
/// Only Claude is handled here: this function is the startup path, and first run
/// deliberately seeds just a Claude row. The manual import command uses
/// [`import_and_activate`], which covers all 19 apps.
pub fn import_live_config(app: AppType) -> Result<Option<Provider>, String> {
    match app {
        AppType::Claude => {
            let file = paths::config_file(app);
            if !file.exists() {
                return Ok(None);
            }
            let text = std::fs::read_to_string(&file)
                .map_err(|e| format!("Failed to read {}: {e}", file.display()))?;
            let settings: serde_json::Value =
                serde_json::from_str(&text).unwrap_or_else(|_| json!({}));
            Ok(Some(Provider {
                id: "default".to_string(),
                name: "default".to_string(),
                settings_config: settings,
                website_url: None,
                category: Some("custom".to_string()),
                created_at: Some(now_ms()),
                sort_index: None,
                notes: None,
                meta: None,
                icon: None,
                icon_color: None,
            }))
        }
        // Codex and the other apps are handled by the manual import path.
        _ => Ok(None),
    }
}

/// Startup hook: imports the local configuration for each app and adds the
/// official row.
///
/// - A live import only happens when the app's store is empty;
/// - the official row is seeded once per install (marker file), so deleting it
///   does not resurrect it on the next launch.
pub async fn init() {
    for app in AppType::ALL {
        import_live_if_empty(app).await;

        if !seeded_already() {
            seed_official(app).await;
        }
    }
    mark_seeded();
}

/// Imports the local live configuration and activates it (manual import).
///
/// Switch-style apps import a single `default` provider and switch to it.
/// Additive apps import every provider found in the live file and leave the
/// current pointer alone; the user picks a provider on the page.
///
/// Returns `Ok(false)` when the app already has a user provider (an official
/// seed row does not count) or when the live configuration is empty.
pub async fn import_and_activate(app: AppType) -> Result<bool, String> {
    let official = official_id(app);
    let has_user_provider = store::list(app)
        .await
        .iter()
        .any(|provider| Some(provider.id.as_str()) != official);
    if has_user_provider {
        return Ok(false);
    }

    let previews = super::import::preview_live(app).await?;
    if previews.is_empty() {
        return Ok(false);
    }
    let first_id = previews.first().map(|provider| provider.id.clone());
    super::import::save_imported(app, previews).await?;

    if !app.is_additive() {
        if let Some(id) = first_id {
            store::set_current(app, Some(&id)).await?;
            super::switch::switch(app, &id).await?;
        }
    }
    Ok(true)
}

/// Imports live into an app with no providers and makes it current.
async fn import_live_if_empty(app: AppType) {
    if !store::list(app).await.is_empty() {
        return;
    }
    if let Ok(Some(provider)) = import_live_config(app) {
        if let Ok(id) = store::add(app, provider).await {
            let _ = store::set_current(app, Some(&id)).await;
        }
    }
}

/// Adds the official row (skipped when the same id already exists).
async fn seed_official(app: AppType) {
    let Some(provider) = official_provider(app) else {
        return;
    };
    let id = provider.id.clone();
    if store::get(app, &id).await.is_some() {
        return;
    }
    let _ = store::add(app, provider).await;
}

/// Whether the official row has been seeded (the marker file answers that).
fn seeded_already() -> bool {
    paths::seed_marker_file().exists()
}

/// Writes the marker; failures are silent because the next launch retries and
/// the cost is negligible.
fn mark_seeded() {
    let file = paths::seed_marker_file();
    if let Some(parent) = file.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    let _ = std::fs::write(&file, b"");
}

fn now_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn official_provider_only_for_claude() {
        let p = official_provider(AppType::Claude).unwrap();
        assert_eq!(p.id, "claude-official");
        assert_eq!(p.category.as_deref(), Some("official"));
        assert_eq!(p.settings_config, json!({ "env": {} }));
        assert!(official_provider(AppType::Codex).is_none());
    }

    #[test]
    fn startup_import_only_reads_claude() {
        assert!(import_live_config(AppType::Codex).unwrap().is_none());
        assert!(import_live_config(AppType::OpenCode).unwrap().is_none());
    }
}
