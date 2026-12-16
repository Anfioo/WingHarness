//! Integration with the official cc-switch app.
//!
//! cc-switch keeps its provider list in `~/.cc-switch/cc-switch.db`, but the
//! device-level "current provider" pointer lives in `~/.cc-switch/settings.json`
//! (`currentProvider<App>`). Its UI reads that pointer first and only falls back
//! to the database's `is_current` column, so a switch here has to write both.
//!
//! Only the default paths are supported. Selection sync is best-effort; manual
//! provider transfers report failures and never change the selection.

use std::path::{Path, PathBuf};
use std::time::Duration;

use serde::Serialize;
use sqlx::sqlite::{SqliteConnectOptions, SqlitePoolOptions};
use sqlx::{ConnectOptions, Connection, SqliteConnection, SqlitePool};
use tokio::sync::Mutex;

use super::app_type::AppType;
use super::import;
use super::switch::atomic_write;

/// Default cc-switch database path (`~/.cc-switch/cc-switch.db`).
pub fn default_db_path() -> PathBuf {
    import::default_cc_switch_db()
}

#[derive(Debug, Serialize)]
pub struct ImportResult {
    pub added: u64,
    pub updated: u64,
    pub skipped: u64,
}

#[derive(Debug, Serialize)]
pub struct ExportResult {
    pub added: u64,
    pub updated: u64,
}

// Also guard against a second command after the settings section is remounted.
static TRANSFER: Mutex<()> = Mutex::const_new(());

pub async fn import_providers() -> Result<ImportResult, String> {
    let _guard = TRANSFER
        .try_lock()
        .map_err(|_| "A provider transfer is already in progress")?;
    import_from(&default_db_path(), &super::paths::store_db()).await
}

/// Export all stored apps, regardless of visibility or the selection sync switches.
pub async fn export_providers() -> Result<ExportResult, String> {
    let _guard = TRANSFER
        .try_lock()
        .map_err(|_| "A provider transfer is already in progress")?;
    let target = default_db_path();
    if !target.is_file() {
        return Err(format!(
            "CC Switch database not found: {}",
            target.display()
        ));
    }
    export_to(&super::paths::store_db(), &target).await
}

/// Keep the read-only attachment off the pool and the credentials inside SQLite.
async fn transfer_connection(source: &Path, target: &Path) -> Result<SqliteConnection, String> {
    let mut source_uri = url::Url::from_file_path(source)
        .map_err(|_| "Invalid provider database path".to_string())?;
    source_uri.set_query(Some("mode=ro"));
    let mut conn = SqliteConnectOptions::new()
        .filename(target)
        .create_if_missing(false)
        .busy_timeout(Duration::from_secs(2))
        .connect()
        .await
        .map_err(|e| format!("Failed to open the destination provider database: {e}"))?;
    sqlx::query("ATTACH DATABASE ? AS incoming")
        .bind(source_uri.as_str())
        .execute(&mut conn)
        .await
        .map_err(|e| format!("Failed to open the source provider database: {e}"))?;
    Ok(conn)
}

async fn import_from(source: &Path, target: &Path) -> Result<ImportResult, String> {
    if !source.is_file() {
        return Err(format!(
            "CC Switch database not found: {}",
            source.display()
        ));
    }
    let mut conn = transfer_connection(source, target).await?;
    let apps = serde_json::to_string(&AppType::ALL).map_err(|e| e.to_string())?;
    let mut tx = conn.begin().await.map_err(|e| e.to_string())?;
    let total: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM incoming.providers
         WHERE app_type IN (SELECT value FROM json_each(?1))",
    )
    .bind(&apps)
    .fetch_one(&mut *tx)
    .await
    .map_err(|e| format!("Failed to read CC Switch providers: {e}"))?;

    // Copy the entire metadata document, including fields unknown to ProviderMeta.
    // Keep the local selection, failover state and both ordering keys intact.
    let updated = sqlx::query(
        "UPDATE main.providers AS dst SET
            name = src.name, settings_config = src.settings_config,
            website_url = src.website_url, category = src.category, notes = src.notes,
            icon = src.icon, icon_color = src.icon_color, meta = src.meta
         FROM incoming.providers AS src
         WHERE src.app_type IN (SELECT value FROM json_each(?1))
           AND dst.app_type = src.app_type AND dst.id = src.id
           AND (dst.name, dst.settings_config, dst.website_url, dst.category,
                dst.notes, dst.icon, dst.icon_color, dst.meta)
           IS NOT (src.name, src.settings_config, src.website_url, src.category,
                   src.notes, src.icon, src.icon_color, src.meta)",
    )
    .bind(&apps)
    .execute(&mut *tx)
    .await
    .map_err(|_| "Failed to update local providers. The import was rolled back.")?
    .rows_affected();
    let added = append_missing(&mut tx, Some(&apps))
        .await
        .map_err(|_| "Failed to add local providers. The import was rolled back.")?;
    tx.commit()
        .await
        .map_err(|e| format!("Failed to commit the provider import: {e}"))?;
    Ok(ImportResult {
        added,
        updated,
        skipped: total as u64 - added - updated,
    })
}

async fn export_to(source: &Path, target: &Path) -> Result<ExportResult, String> {
    let mut conn = transfer_connection(source, target).await?;
    let mut tx = conn.begin().await.map_err(|e| e.to_string())?;
    // Update in place to keep related rows, ordering, selection and failover state.
    // Merge metadata because CC Switch knows fields our provider editor does not.
    let updated = sqlx::query(
        "UPDATE main.providers AS dst SET
            name = src.name, settings_config = src.settings_config,
            website_url = src.website_url, category = src.category, notes = src.notes,
            icon = src.icon, icon_color = src.icon_color, meta = json_patch(dst.meta, src.meta)
         FROM incoming.providers AS src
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
    let added = append_missing(&mut tx, None)
        .await
        .map_err(|e| format!("Failed to add CC Switch providers: {e}"))?;
    tx.commit().await.map_err(|e| e.to_string())?;
    Ok(ExportResult { added, updated })
}

/// Append per app in list_providers order, even after rows with a NULL sort index.
/// Imports filter on AppType::ALL; exports include every stored app.
async fn append_missing(
    conn: &mut SqliteConnection,
    apps: Option<&str>,
) -> Result<u64, sqlx::Error> {
    let result = sqlx::query(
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
           FROM incoming.providers AS src
           LEFT JOIN (SELECT app_type, MAX(COALESCE(sort_index, 999999)) AS last_index
                      FROM main.providers GROUP BY app_type) AS existing USING (app_type)
           WHERE (?1 IS NULL OR src.app_type IN (SELECT value FROM json_each(?1)))
             AND NOT EXISTS (SELECT 1 FROM main.providers AS dst
                             WHERE dst.app_type = src.app_type AND dst.id = src.id)",
    )
    .bind(apps)
    .execute(conn)
    .await?;
    Ok(result.rows_affected())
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
    async fn imports_all_supported_apps_and_preserves_local_state() {
        let target = temp_db("import").await;
        let source = target.with_file_name("official #1.db");
        let official = Database::open_local(&source).await.unwrap();
        for app in AppType::ALL {
            sqlx::query(
                "INSERT INTO providers (app_type, id, name, settings_config, is_current,
                                        in_failover_queue, sort_index)
                 VALUES (?, 'shared', 'Shared', '{}', 1, 1, 2)",
            )
            .bind(app.as_str())
            .execute(&official.pool)
            .await
            .unwrap();
        }
        sqlx::query(
            r##"INSERT INTO providers (app_type, id, name, settings_config, website_url,
                                      category, notes, icon, icon_color, meta, sort_index, created_at)
                VALUES ('claude', 'a', 'Updated',
                        '{"env":{"ANTHROPIC_API_KEY":"fixture","ANTHROPIC_BASE_URL":"https://example.test","ANTHROPIC_MODEL":"test-model"}}',
                        'https://example.test', 'custom', 'A note', 'star', '#123456',
                        '{"providerType":"custom","extra":{"nested":true}}', 99, 123),
                       ('claude', 'last', 'Last', '{}', NULL, NULL, NULL, NULL, NULL, '{}', NULL, 1),
                       ('claude', 'first', 'First', '{}', NULL, NULL, NULL, NULL, NULL, '{}', 1, 42),
                       ('unsupported', 'x', 'X', '{}', NULL, NULL, NULL, NULL, NULL, '{}', 0, 0)"##,
        )
        .execute(&official.pool)
        .await
        .unwrap();
        official.pool.close().await;
        write_settings(&source, r#"{"currentProviderClaude":"shared"}"#);
        let before = std::fs::read(&source).unwrap();

        let result = import_from(&source, &target).await.unwrap();
        let added = AppType::ALL.len() as u64 + 2;
        assert_eq!(
            (result.added, result.updated, result.skipped),
            (added, 1, 0)
        );
        assert_eq!(std::fs::read(&source).unwrap(), before);
        assert_eq!(read_settings(&source)["currentProviderClaude"], "shared");
        let local = Database::open_local(&target).await.unwrap();
        for app in AppType::ALL {
            assert!(local
                .get_provider(app.as_str(), "shared")
                .await
                .unwrap()
                .is_some());
        }
        assert!(local
            .list_providers("unsupported")
            .await
            .unwrap()
            .is_empty());
        assert_eq!(current_ids(&target).await, ["a"]);
        assert_eq!(local.get_current_provider("codex").await.unwrap(), None);
        let list = local.list_providers("claude").await.unwrap();
        assert_eq!(
            list.iter().map(|p| p.id.as_str()).collect::<Vec<_>>(),
            ["a", "b", "first", "shared", "last"]
        );
        assert_eq!((list[1].name.as_str(), list[1].sort_index), ("B", Some(5)));
        assert_eq!(list[2].created_at, Some(42));
        let a = &list[0];
        assert_eq!((a.name.as_str(), a.sort_index), ("Updated", Some(4)));
        assert_eq!(a.settings_config["env"]["ANTHROPIC_API_KEY"], "fixture");
        assert_eq!(a.claude_base_url().as_deref(), Some("https://example.test"));
        assert_eq!(a.settings_config["env"]["ANTHROPIC_MODEL"], "test-model");
        assert_eq!(a.website_url.as_deref(), Some("https://example.test"));
        assert_eq!(a.category.as_deref(), Some("custom"));
        assert_eq!(a.notes.as_deref(), Some("A note"));
        assert_eq!(a.icon.as_deref(), Some("star"));
        assert_eq!(a.icon_color.as_deref(), Some("#123456"));
        let (meta, queued): (String, bool) = sqlx::query_as(
            "SELECT meta, in_failover_queue FROM providers WHERE app_type = 'claude' AND id = 'a'",
        )
        .fetch_one(&local.pool)
        .await
        .unwrap();
        assert_eq!(meta, r#"{"providerType":"custom","extra":{"nested":true}}"#);
        assert!(queued);

        // Counts alone would not catch an unnecessary write of identical values.
        sqlx::query(
            "CREATE TRIGGER reject_update BEFORE UPDATE ON providers
             BEGIN SELECT RAISE(ABORT, 'Unexpected update'); END",
        )
        .execute(&local.pool)
        .await
        .unwrap();
        let again = import_from(&source, &target).await.unwrap();
        assert_eq!(
            (again.added, again.updated, again.skipped),
            (0, 0, added + 1)
        );
        local.pool.close().await;
        let _ = std::fs::remove_dir_all(target.parent().unwrap());
    }

    #[tokio::test]
    async fn import_counts_only_config_changes_and_appends_after_null_indices() {
        let source = temp_db("import-order").await;
        let target = source.with_file_name("local.db");
        let local = Database::open_local(&target).await.unwrap();
        sqlx::query(
            r#"INSERT INTO providers (app_type, id, name, settings_config, meta, sort_index) VALUES
               ('claude', 'a', 'A', '{}', '{"other":true}', NULL),
               ('claude', 'b', 'B', '{}', '{"obsolete":true}', 1)"#,
        )
        .execute(&local.pool)
        .await
        .unwrap();
        let official = Database::open_local(&source).await.unwrap();
        sqlx::query(
            "INSERT INTO providers (app_type, id, name, settings_config, sort_index, created_at) VALUES
             ('claude', 'c', 'C', '{}', 0, 2), ('claude', 'd', 'D', '{}', 0, 1)",
        )
        .execute(&official.pool)
        .await
        .unwrap();
        official.pool.close().await;
        let result = import_from(&source, &target).await.unwrap();
        assert_eq!((result.added, result.updated, result.skipped), (2, 1, 1));
        let list = local.list_providers("claude").await.unwrap();
        assert_eq!(
            list.iter().map(|p| p.id.as_str()).collect::<Vec<_>>(),
            ["b", "a", "d", "c"]
        );
        assert_eq!(list[1].sort_index, None);
        assert_eq!(local.get_current_provider("claude").await.unwrap(), None);
        local.pool.close().await;
        let _ = std::fs::remove_dir_all(source.parent().unwrap());
    }

    #[tokio::test]
    async fn import_rolls_back_the_batch_if_an_insert_fails() {
        let target = temp_db("import-rollback").await;
        let source = target.with_file_name("official.db");
        let official = Database::open_local(&source).await.unwrap();
        sqlx::query(
            "INSERT INTO providers (id, app_type, name, settings_config) VALUES
             ('a', 'claude', 'Changed', '{}'), ('c', 'claude', 'C', '{}')",
        )
        .execute(&official.pool)
        .await
        .unwrap();
        official.pool.close().await;
        let local = Database::open_local(&target).await.unwrap();
        sqlx::query(
            "CREATE TRIGGER reject_insert BEFORE INSERT ON providers
             WHEN NEW.id = 'c' AND (SELECT name FROM providers WHERE id = 'a') = 'Changed'
             BEGIN SELECT RAISE(ABORT, 'Private row detail'); END",
        )
        .execute(&local.pool)
        .await
        .unwrap();
        let error = import_from(&source, &target).await.unwrap_err();
        assert!(error.contains("rolled back"));
        assert!(!error.contains("Private row detail"));
        let list = local.list_providers("claude").await.unwrap();
        assert_eq!(
            list.iter().map(|p| p.name.as_str()).collect::<Vec<_>>(),
            ["A", "B"]
        );
        local.pool.close().await;
        let _ = std::fs::remove_dir_all(target.parent().unwrap());
    }

    #[tokio::test]
    async fn import_never_creates_a_missing_database_and_attaches_read_only() {
        let target = temp_db("import-missing").await;
        let source = target.with_file_name("official.db");
        let error = import_from(&source, &target).await.unwrap_err();
        assert!(error.contains("not found"));
        assert!(!source.exists());
        let official = Database::open_local(&source).await.unwrap();
        official.pool.close().await;
        let mut conn = transfer_connection(&source, &target).await.unwrap();
        let error = sqlx::query(
            "INSERT INTO incoming.providers (app_type, id, name, settings_config)
                                 VALUES ('claude', 'x', 'X', '{}')",
        )
        .execute(&mut conn)
        .await
        .unwrap_err();
        assert_eq!(
            error.as_database_error().unwrap().code().as_deref(),
            Some("8")
        );
        conn.close().await.unwrap();
        let empty = import_from(&source, &target).await.unwrap();
        assert_eq!((empty.added, empty.updated, empty.skipped), (0, 0, 0));
        let _ = std::fs::remove_dir_all(target.parent().unwrap());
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
