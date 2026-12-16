//! Integration with the official cc-switch app.
//!
//! cc-switch keeps its provider list in `~/.cc-switch/cc-switch.db`, but the
//! device-level "current provider" pointer lives in `~/.cc-switch/settings.json`
//! (`currentProvider<App>`). Its UI reads that pointer first and only falls back
//! to the database's `is_current` column, so a switch here has to write both.
//!
//! Only the default paths are supported. Selection sync is best-effort; the
//! explicit provider export reports failures and never changes the selection.

use std::path::{Path, PathBuf};
use std::time::Duration;

use serde::Serialize;
use sqlx::sqlite::{SqliteConnectOptions, SqlitePoolOptions};
use sqlx::{ConnectOptions, Connection, SqlitePool};

use super::app_type::AppType;
use super::import;
use super::switch::atomic_write;

/// Default cc-switch database path (`~/.cc-switch/cc-switch.db`).
pub fn default_db_path() -> PathBuf {
    import::default_cc_switch_db()
}

#[derive(Debug, Serialize)]
pub struct ExportResult {
    pub added: u64,
    pub updated: u64,
}

/// Export all stored apps, regardless of visibility or the selection sync switches.
pub async fn export_providers() -> Result<ExportResult, String> {
    let target = default_db_path();
    if !target.is_file() {
        return Err(format!(
            "CC Switch database not found: {}",
            target.display()
        ));
    }
    export_to(&super::paths::store_db(), &target).await
}

async fn export_to(source: &Path, target: &Path) -> Result<ExportResult, String> {
    // Use a dedicated connection so the attachment never reaches a pooled query.
    // Keep settings_config in SQLite: the UI only receives the two counts.
    let mut source_uri = url::Url::from_file_path(source)
        .map_err(|_| "Invalid provider database path".to_string())?;
    source_uri.set_query(Some("mode=ro"));
    let mut conn = SqliteConnectOptions::new()
        .filename(target)
        .create_if_missing(false)
        .busy_timeout(Duration::from_secs(2))
        .connect()
        .await
        .map_err(|e| format!("Failed to open the CC Switch database: {e}"))?;
    sqlx::query("ATTACH DATABASE ? AS wing")
        .bind(source_uri.as_str())
        .execute(&mut conn)
        .await
        .map_err(|e| format!("Failed to open the provider database: {e}"))?;

    let mut tx = conn.begin().await.map_err(|e| e.to_string())?;
    // Update in place to keep related rows, ordering, selection and failover state.
    // Merge metadata because CC Switch knows fields our provider editor does not.
    let updated = sqlx::query(
        "UPDATE main.providers AS dst SET
            name = src.name, settings_config = src.settings_config,
            website_url = src.website_url, category = src.category, notes = src.notes,
            icon = src.icon, icon_color = src.icon_color, meta = json_patch(dst.meta, src.meta)
         FROM wing.providers AS src
         WHERE dst.app_type = src.app_type AND dst.id = src.id
           AND (dst.name, dst.settings_config, dst.website_url, dst.category,
                dst.notes, dst.icon, dst.icon_color, dst.meta)
           IS NOT (src.name, src.settings_config, src.website_url, src.category,
                   src.notes, src.icon, src.icon_color, json_patch(dst.meta, src.meta))",
    )
    .execute(&mut *tx)
    .await
    .map_err(|e| format!("Failed to update CC Switch providers: {e}"))?
    .rows_affected();
    // Append only missing providers, in the same order as the local list.
    let added = sqlx::query(
        "INSERT INTO main.providers (
            id, app_type, name, settings_config, website_url, category, created_at,
            sort_index, notes, icon, icon_color, meta, is_current, in_failover_queue
         ) SELECT src.id, src.app_type, src.name, src.settings_config, src.website_url,
                  src.category, src.created_at,
                  COALESCE(existing.last_index, -1) + ROW_NUMBER() OVER (
                      PARTITION BY src.app_type
                      ORDER BY COALESCE(src.sort_index, 999999), src.created_at, src.id
                  ),
                  src.notes, src.icon, src.icon_color, src.meta, 0, 0
           FROM wing.providers AS src
           LEFT JOIN (SELECT app_type, MAX(sort_index) AS last_index
                      FROM main.providers GROUP BY app_type) AS existing USING (app_type)
           WHERE NOT EXISTS (SELECT 1 FROM main.providers AS dst
                             WHERE dst.app_type = src.app_type AND dst.id = src.id)",
    )
    .execute(&mut *tx)
    .await
    .map_err(|e| format!("Failed to add CC Switch providers: {e}"))?
    .rows_affected();
    tx.commit().await.map_err(|e| e.to_string())?;
    Ok(ExportResult { added, updated })
}

/// Moves the app's "current" marker in the default database to `provider_id`.
///
/// Returns whether anything was written: `false` when the database is missing or
/// holds no provider with that id.
pub async fn sync_current(app: AppType, provider_id: &str) -> Result<bool, String> {
    let path = default_db_path();
    if !path.is_file() {
        return Ok(false);
    }
    sync_current_in(app, provider_id, &path).await
}

/// The current provider id of an app in the official database.
///
/// Returns `None` when the database is missing.
pub async fn current_provider(app: AppType) -> Result<Option<String>, String> {
    let path = default_db_path();
    if !path.is_file() {
        return Ok(None);
    }
    current_provider_in(app, &path).await
}

/// `settings.json` that lives next to the database.
fn settings_path(db_path: &Path) -> PathBuf {
    db_path.with_file_name("settings.json")
}

/// cc-switch's `currentProvider*` key for an app.
///
/// Only the apps cc-switch tracks a device-level pointer for have a key; the
/// remaining additive apps have none.
fn current_key(app: AppType) -> Option<&'static str> {
    Some(match app {
        AppType::Claude => "currentProviderClaude",
        AppType::ClaudeDesktop => "currentProviderClaudeDesktop",
        AppType::Codex => "currentProviderCodex",
        AppType::Gemini => "currentProviderGemini",
        AppType::GrokBuild => "currentProviderGrokbuild",
        AppType::OpenCode => "currentProviderOpencode",
        AppType::OpenClaw => "currentProviderOpenclaw",
        AppType::Hermes => "currentProviderHermes",
        AppType::Agy => "currentProviderAgy",
        AppType::Copilot => "currentProviderCopilot",
        AppType::ZCode => "currentProviderZcode",
        AppType::Pi
        | AppType::Mcode
        | AppType::Kimi
        | AppType::Dsh
        | AppType::Omp
        | AppType::WorkBuddy
        | AppType::Codebuddy
        | AppType::Qoder => return None,
    })
}

/// Reads the pointer from `settings.json`. A missing or unreadable file yields
/// `None`, which makes the database column authoritative.
fn read_pointer(path: &Path, app: AppType) -> Option<String> {
    let key = current_key(app)?;
    let text = std::fs::read_to_string(path).ok()?;
    let root: serde_json::Value = serde_json::from_str(&text).ok()?;
    root.get(key)?.as_str().map(str::to_owned)
}

/// Points `settings.json` at `provider_id`, leaving every other key untouched.
///
/// Returns whether the file was changed. A missing file is skipped on purpose:
/// cc-switch then falls back to the database, which is already written.
fn write_pointer(path: &Path, app: AppType, provider_id: &str) -> Result<bool, String> {
    let Some(key) = current_key(app) else {
        return Ok(false);
    };
    let text = match std::fs::read_to_string(path) {
        Ok(text) => text,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(false),
        Err(e) => return Err(format!("Failed to read {}: {e}", path.display())),
    };
    let mut root: serde_json::Value = serde_json::from_str(&text)
        .map_err(|e| format!("Failed to parse {}: {e}", path.display()))?;
    let Some(map) = root.as_object_mut() else {
        return Err(format!("{} is not a JSON object", path.display()));
    };
    if map.get(key).and_then(|v| v.as_str()) == Some(provider_id) {
        return Ok(true);
    }
    map.insert(
        key.to_owned(),
        serde_json::Value::String(provider_id.to_owned()),
    );
    let json = serde_json::to_string_pretty(&root).map_err(|e| e.to_string())?;
    atomic_write(path, &json)?;
    Ok(true)
}

async fn open_read_only(path: &Path) -> Result<SqlitePool, String> {
    SqlitePoolOptions::new()
        .max_connections(1)
        .acquire_timeout(Duration::from_secs(2))
        .connect_with(
            SqliteConnectOptions::new()
                .filename(path)
                .read_only(true)
                .busy_timeout(Duration::from_millis(800)),
        )
        .await
        .map_err(|e| format!("Failed to open {}: {e}", path.display()))
}

async fn current_provider_in(app: AppType, db_path: &Path) -> Result<Option<String>, String> {
    let pool = open_read_only(db_path).await?;

    // A pointer that no longer exists in the database is stale: cc-switch itself
    // clears it and falls back, so do the same.
    let pointer = read_pointer(&settings_path(db_path), app);
    let id = match pointer {
        Some(id) if provider_exists(&pool, app, &id).await? => Some(id),
        _ => sqlx::query_scalar(
            "SELECT id FROM providers WHERE app_type = ?1 AND is_current = 1 LIMIT 1",
        )
        .bind(app.as_str())
        .fetch_optional(&pool)
        .await
        .map_err(|e| e.to_string())?,
    };
    pool.close().await;
    Ok(id)
}

async fn provider_exists(pool: &SqlitePool, app: AppType, id: &str) -> Result<bool, String> {
    sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM providers WHERE id = ?1 AND app_type = ?2)")
        .bind(id)
        .bind(app.as_str())
        .fetch_one(pool)
        .await
        .map_err(|e| e.to_string())
}

/// Syncs to an injected path, so tests can use a temporary directory.
async fn sync_current_in(app: AppType, provider_id: &str, db_path: &Path) -> Result<bool, String> {
    // A running cc-switch may hold the write lock: wait 800 ms at most rather
    // than stalling the switch.
    let pool = SqlitePoolOptions::new()
        .max_connections(1)
        .acquire_timeout(Duration::from_secs(2))
        .connect_with(
            SqliteConnectOptions::new()
                .filename(db_path)
                .busy_timeout(Duration::from_millis(800)),
        )
        .await
        .map_err(|e| format!("Failed to open {}: {e}", db_path.display()))?;

    let written = write_current(&pool, app, provider_id).await;
    pool.close().await;
    if !written? {
        return Ok(false);
    }
    write_pointer(&settings_path(db_path), app, provider_id)?;
    Ok(true)
}

async fn write_current(pool: &SqlitePool, app: AppType, provider_id: &str) -> Result<bool, String> {
    // Do nothing when the id is unknown: flipping the flag blind would clear
    // cc-switch's current selection.
    if !provider_exists(pool, app, provider_id).await? {
        return Ok(false);
    }

    let mut tx = pool.begin().await.map_err(|e| e.to_string())?;
    sqlx::query("UPDATE providers SET is_current = 0 WHERE app_type = ?1")
        .bind(app.as_str())
        .execute(&mut *tx)
        .await
        .map_err(|e| e.to_string())?;
    sqlx::query("UPDATE providers SET is_current = 1 WHERE id = ?1 AND app_type = ?2")
        .bind(provider_id)
        .bind(app.as_str())
        .execute(&mut *tx)
        .await
        .map_err(|e| e.to_string())?;
    tx.commit().await.map_err(|e| e.to_string())?;
    Ok(true)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::ccs::db::Database;

    /// The official database starts with `a` current and `b` unselected.
    async fn temp_db(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("ccswitch-{name}-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("cc-switch.db");
        let db = Database::open_local(&path).await.unwrap();
        sqlx::query(
            r#"INSERT INTO providers (id, app_type, name, settings_config, is_current,
                                      in_failover_queue, sort_index, meta) VALUES
               ('a', 'claude', 'A', '{}', 1, 1, 4, '{"other":true}'),
               ('b', 'claude', 'B', '{}', 0, 0, 5, '{}')"#,
        )
        .execute(&db.pool)
        .await
        .unwrap();
        db.pool.close().await;
        path
    }

    fn write_settings(db_path: &Path, json: &str) {
        std::fs::write(settings_path(db_path), json).unwrap();
    }

    fn read_settings(db_path: &Path) -> serde_json::Value {
        let text = std::fs::read_to_string(settings_path(db_path)).unwrap();
        serde_json::from_str(&text).unwrap()
    }

    async fn current_ids(path: &Path) -> Vec<String> {
        let pool = SqlitePoolOptions::new()
            .max_connections(1)
            .connect_with(SqliteConnectOptions::new().filename(path).read_only(true))
            .await
            .unwrap();
        let ids = sqlx::query_scalar(
            "SELECT id FROM providers WHERE app_type = 'claude' AND is_current = 1 ORDER BY id",
        )
        .fetch_all(&pool)
        .await
        .unwrap();
        pool.close().await;
        ids
    }

    #[tokio::test]
    async fn exports_all_apps_without_changing_selection_or_cc_switch_state() {
        let target = temp_db("export").await;
        let source = target.with_file_name("local #1.db");
        let db = Database::open_local(&source).await.unwrap();
        sqlx::query(
            r#"INSERT INTO providers (id, app_type, name, settings_config, meta, is_current, sort_index) VALUES
               ('a', 'claude', 'New A', '{"env":{"model":"test"}}', '{"providerType":"custom"}', 0, 0),
               ('a', 'codex', 'Codex A', '{"config":"test"}', '{}', 1, 0),
               ('c', 'claude', 'C', '{}', '{}', 1, 2),
               ('d', 'claude', 'D', '{}', '{}', 0, 1)"#,
        )
        .execute(&db.pool)
        .await
        .unwrap();
        db.pool.close().await;
        write_settings(&target, r#"{"currentProviderClaude":"b"}"#);

        let result = export_to(&source, &target).await.unwrap();
        assert_eq!((result.added, result.updated), (3, 1));
        let again = export_to(&source, &target).await.unwrap();
        assert_eq!((again.added, again.updated), (0, 0));
        assert_eq!(current_ids(&target).await, ["a"]);
        assert_eq!(read_settings(&target)["currentProviderClaude"], "b");
        let db = Database::open_readonly(&target).await.unwrap();
        assert_eq!(db.get_current_provider("codex").await.unwrap(), None);
        let ordered = db.list_providers("claude").await.unwrap();
        assert_eq!(
            ordered.iter().map(|p| p.id.as_str()).collect::<Vec<_>>(),
            ["a", "b", "d", "c"]
        );
        let a = &ordered[0];
        assert_eq!(a.name, "New A");
        assert_eq!(a.settings_config["env"]["model"], "test");
        assert_eq!(a.sort_index, Some(4));
        assert_eq!(
            a.meta.as_ref().unwrap().provider_type.as_deref(),
            Some("custom")
        );
        let preserved: bool = sqlx::query_scalar(
            "SELECT in_failover_queue AND json_extract(meta, '$.other')
             FROM providers WHERE app_type = 'claude' AND id = 'a'",
        )
        .fetch_one(&db.pool)
        .await
        .unwrap();
        assert!(preserved);
        assert_eq!(ordered[1].name, "B");
        assert_eq!(
            db.get_provider("codex", "a").await.unwrap().unwrap().name,
            "Codex A"
        );
        db.pool.close().await;
        let _ = std::fs::remove_dir_all(target.parent().unwrap());
    }

    #[tokio::test]
    async fn export_rolls_back_updates_if_an_insert_fails() {
        let target = temp_db("export-rollback").await;
        let source = target.with_file_name("local.db");
        let db = Database::open_local(&source).await.unwrap();
        sqlx::query(
            "INSERT INTO providers (id, app_type, name, settings_config) VALUES
             ('a', 'claude', 'Changed', '{}'), ('c', 'claude', 'C', '{}')",
        )
        .execute(&db.pool)
        .await
        .unwrap();
        db.pool.close().await;
        let mut conn = SqliteConnectOptions::new()
            .filename(&target)
            .connect()
            .await
            .unwrap();
        sqlx::query(
            "CREATE TRIGGER reject_new BEFORE INSERT ON providers WHEN NEW.id = 'c'
             BEGIN SELECT RAISE(ABORT, 'Rejected provider'); END",
        )
        .execute(&mut conn)
        .await
        .unwrap();
        let err = export_to(&source, &target).await.unwrap_err();
        assert!(err.contains("Rejected provider"), "{err}");
        let name: String = sqlx::query_scalar("SELECT name FROM providers WHERE id = 'a'")
            .fetch_one(&mut conn)
            .await
            .unwrap();
        assert_eq!(name, "A");
        conn.close().await.unwrap();
        let _ = std::fs::remove_dir_all(target.parent().unwrap());
    }

    #[tokio::test]
    async fn export_never_creates_a_missing_database() {
        let existing = temp_db("export-missing").await;
        let missing = existing.with_file_name("missing.db");
        assert!(export_to(&existing, &missing).await.is_err());
        assert!(export_to(&missing, &existing).await.is_err());
        assert!(!missing.exists());
        let _ = std::fs::remove_dir_all(existing.parent().unwrap());
    }

    #[tokio::test]
    async fn switches_to_an_existing_provider() {
        let path = temp_db("switch").await;
        assert!(sync_current_in(AppType::Claude, "b", &path).await.unwrap());
        assert_eq!(current_ids(&path).await, vec!["b".to_string()]);
        let _ = std::fs::remove_dir_all(path.parent().unwrap());
    }

    #[tokio::test]
    async fn keeps_the_current_provider_when_the_id_is_unknown() {
        let path = temp_db("unknown").await;
        assert!(!sync_current_in(AppType::Claude, "missing", &path)
            .await
            .unwrap());
        assert_eq!(current_ids(&path).await, vec!["a".to_string()]);
        let _ = std::fs::remove_dir_all(path.parent().unwrap());
    }

    #[tokio::test]
    async fn updates_the_pointer_and_keeps_the_other_settings() {
        let path = temp_db("pointer").await;
        write_settings(
            &path,
            r#"{"theme":"dark","currentProviderClaude":"a","webdavSync":{"url":"x"}}"#,
        );

        assert!(sync_current_in(AppType::Claude, "b", &path).await.unwrap());

        let settings = read_settings(&path);
        assert_eq!(settings["currentProviderClaude"], "b");
        assert_eq!(settings["theme"], "dark");
        assert_eq!(settings["webdavSync"]["url"], "x");
        let _ = std::fs::remove_dir_all(path.parent().unwrap());
    }

    #[tokio::test]
    async fn reads_the_current_provider() {
        let path = temp_db("read").await;
        assert_eq!(
            current_provider_in(AppType::Claude, &path).await.unwrap(),
            Some("a".to_string())
        );
        let _ = std::fs::remove_dir_all(path.parent().unwrap());
    }

    #[tokio::test]
    async fn prefers_the_pointer_over_the_database() {
        let path = temp_db("read-pointer").await;
        write_settings(&path, r#"{"currentProviderClaude":"b"}"#);
        assert_eq!(
            current_provider_in(AppType::Claude, &path).await.unwrap(),
            Some("b".to_string())
        );
        let _ = std::fs::remove_dir_all(path.parent().unwrap());
    }

    #[tokio::test]
    async fn ignores_a_pointer_whose_provider_is_gone() {
        let path = temp_db("stale-pointer").await;
        write_settings(&path, r#"{"currentProviderClaude":"deleted"}"#);
        assert_eq!(
            current_provider_in(AppType::Claude, &path).await.unwrap(),
            Some("a".to_string())
        );
        let _ = std::fs::remove_dir_all(path.parent().unwrap());
    }

    #[tokio::test]
    async fn reads_nothing_for_an_app_without_rows() {
        let path = temp_db("other-app").await;
        assert_eq!(
            current_provider_in(AppType::Codex, &path).await.unwrap(),
            None
        );
        let _ = std::fs::remove_dir_all(path.parent().unwrap());
    }

    #[test]
    fn apps_without_a_pointer_are_skipped() {
        assert_eq!(current_key(AppType::Pi), None);
        assert_eq!(current_key(AppType::Mcode), None);
        assert_eq!(current_key(AppType::Kimi), None);
        assert_eq!(current_key(AppType::Qoder), None);
        assert_eq!(
            current_key(AppType::OpenCode),
            Some("currentProviderOpencode")
        );
        assert_eq!(
            current_key(AppType::ClaudeDesktop),
            Some("currentProviderClaudeDesktop")
        );
        assert_eq!(current_key(AppType::Agy), Some("currentProviderAgy"));
        assert_eq!(
            current_key(AppType::Copilot),
            Some("currentProviderCopilot")
        );
        assert_eq!(current_key(AppType::ZCode), Some("currentProviderZcode"));
    }
}
