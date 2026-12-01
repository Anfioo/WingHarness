//! SQLite snapshots.
//!
//! A live database is copied with `VACUUM INTO` through a read-only
//! connection, so the source is never modified and the destination is a
//! consistent single file with no `-wal`/`-shm` sidecars. The moin snapshot is
//! scrubbed before it enters the pack and rewritten after a restore.

use std::path::Path;
use std::time::Duration;

use sqlx::sqlite::{SqliteConnectOptions, SqliteConnection};
use sqlx::{Connection, Row};

use crate::error::{BackupError, BackupErrorCode, BackupResult};
use crate::models::RestorePaths;

const BUSY_TIMEOUT: Duration = Duration::from_secs(10);

/// Copy a live database into a consistent single-file snapshot. The source
/// database is never modified.
pub async fn vacuum_into(source: &Path, dest: &Path) -> BackupResult<()> {
    if !source.is_file() {
        return Err(BackupError::new(
            BackupErrorCode::NotFound,
            format!(
                "Cannot snapshot {}: the file does not exist.",
                source.display()
            ),
        ));
    }
    if let Some(parent) = dest.parent() {
        std::fs::create_dir_all(parent).map_err(|error| {
            BackupError::io(format!("Failed to create {}: {error}", parent.display()))
        })?;
    }
    if dest.exists() {
        std::fs::remove_file(dest).map_err(|error| {
            BackupError::io(format!("Failed to replace {}: {error}", dest.display()))
        })?;
    }

    let options = SqliteConnectOptions::new()
        .filename(source)
        .read_only(true)
        .create_if_missing(false)
        .busy_timeout(BUSY_TIMEOUT);
    let mut connection = SqliteConnection::connect_with(&options)
        .await
        .map_err(|error| map_sql_error(&format!("Cannot open {}", source.display()), error))?;

    let result = sqlx::query("VACUUM INTO ?1")
        .bind(dest.to_string_lossy().into_owned())
        .execute(&mut connection)
        .await;
    if let Err(error) = result {
        let _ = connection.close().await;
        let _ = std::fs::remove_file(dest);
        return Err(map_sql_error("Failed to snapshot the database", error));
    }
    connection
        .close()
        .await
        .map_err(|error| map_sql_error("Failed to close the snapshot connection", error))?;

    let metadata = std::fs::metadata(dest).map_err(|error| {
        BackupError::io(format!(
            "The database snapshot {} is missing: {error}",
            dest.display()
        ))
    })?;
    if !metadata.is_file() || metadata.len() == 0 {
        return Err(BackupError::new(
            BackupErrorCode::Internal,
            "The database snapshot is empty.",
        ));
    }
    Ok(())
}

/// Scrub a moin snapshot before it enters the pack: with `keep_headers=false`
/// the task header JSON is cleared (standard tier).
pub async fn sanitize_moin_snapshot(path: &Path, keep_headers: bool) -> BackupResult<()> {
    if keep_headers {
        return Ok(());
    }
    let mut connection = open_read_write(path).await?;
    let result = sqlx::query("UPDATE tasks SET headers = NULL")
        .execute(&mut connection)
        .await;
    let close = connection.close().await;
    if let Err(error) = result {
        return Err(map_sql_error("Failed to clear the download headers", error));
    }
    close.map_err(|error| map_sql_error("Failed to close the snapshot connection", error))?;
    Ok(())
}

/// Rewrite a restored moin snapshot: download directories move to the new
/// home, unfinished tasks are paused and their errors cleared.
pub async fn rewrite_moin_snapshot(
    path: &Path,
    paths: &RestorePaths,
    old_home: &str,
) -> BackupResult<()> {
    let mut connection = open_read_write(path).await?;
    let new_home = paths.home.to_string_lossy().into_owned();

    let rows = sqlx::query("SELECT id, dest, final_dir FROM tasks")
        .fetch_all(&mut connection)
        .await
        .map_err(|error| map_sql_error("Failed to read the download tasks", error))?;

    let mut transaction = connection
        .begin()
        .await
        .map_err(|error| map_sql_error("Failed to start the rewrite transaction", error))?;

    for row in rows {
        let id: String = row
            .try_get("id")
            .map_err(|error| BackupError::internal(format!("Missing task id: {error}")))?;
        let dest: String = row
            .try_get("dest")
            .map_err(|error| BackupError::internal(format!("Missing task destination: {error}")))?;
        let final_dir: Option<String> = row
            .try_get("final_dir")
            .map_err(|error| BackupError::internal(format!("Missing task final_dir: {error}")))?;

        // Only the old home prefix is replaced. A download directory may have
        // been moved elsewhere by the user, so no path is invented.
        let rewritten_dest = rewrite_path(&dest, old_home, &new_home);
        let rewritten_final = final_dir.and_then(|value| {
            let rewritten = rewrite_path(&value, old_home, &new_home);
            if rewritten.is_empty() || !Path::new(&rewritten).is_dir() {
                None
            } else {
                Some(rewritten)
            }
        });

        sqlx::query("UPDATE tasks SET dest = ?1, final_dir = ?2 WHERE id = ?3")
            .bind(&rewritten_dest)
            .bind(rewritten_final.as_deref())
            .bind(&id)
            .execute(&mut *transaction)
            .await
            .map_err(|error| map_sql_error("Failed to rewrite a download task", error))?;
    }

    sqlx::query(
        "UPDATE tasks SET status = 'paused', error = NULL \
         WHERE status IN ('queued', 'connecting', 'downloading', 'moving')",
    )
    .execute(&mut *transaction)
    .await
    .map_err(|error| map_sql_error("Failed to pause unfinished downloads", error))?;

    transaction
        .commit()
        .await
        .map_err(|error| map_sql_error("Failed to commit the rewrite", error))?;
    connection
        .close()
        .await
        .map_err(|error| map_sql_error("Failed to close the snapshot connection", error))?;
    Ok(())
}

async fn open_read_write(path: &Path) -> BackupResult<SqliteConnection> {
    if !path.is_file() {
        return Err(BackupError::new(
            BackupErrorCode::NotFound,
            format!("Cannot open {}: the file does not exist.", path.display()),
        ));
    }
    let options = SqliteConnectOptions::new()
        .filename(path)
        .read_only(false)
        .create_if_missing(false)
        .busy_timeout(BUSY_TIMEOUT);
    SqliteConnection::connect_with(&options)
        .await
        .map_err(|error| map_sql_error(&format!("Cannot open {}", path.display()), error))
}

/// Replace the old home prefix of `value` with `new_home`. The comparison is
/// case-insensitive and accepts either separator; the rest of the path is kept
/// verbatim. A value outside the old home is returned unchanged.
fn rewrite_path(value: &str, old_home: &str, new_home: &str) -> String {
    if value.is_empty() || old_home.is_empty() {
        return value.to_string();
    }
    let end = match matched_prefix_len(value, old_home) {
        Some(end) => end,
        None => return value.to_string(),
    };
    let mut rewritten = new_home.trim_end_matches(['/', '\\']).to_string();
    rewritten.push_str(&value[end..]);
    rewritten
}

/// The byte offset just past `prefix` in `value`, when `prefix` is a
/// case-insensitive, separator-agnostic prefix followed by a separator or the
/// end of the string.
fn matched_prefix_len(value: &str, prefix: &str) -> Option<usize> {
    let mut characters = value.char_indices();
    for expected in prefix.chars() {
        let (_, actual) = characters.next()?;
        if normalize_separator(actual) != normalize_separator(expected) {
            return None;
        }
    }
    let end = characters
        .next()
        .map(|(index, _)| index)
        .unwrap_or(value.len());
    if end == value.len() {
        return Some(end);
    }
    match value[end..].chars().next() {
        Some('/') | Some('\\') => Some(end),
        _ => None,
    }
}

fn normalize_separator(value: char) -> char {
    if value == '\\' {
        '/'
    } else {
        value.to_ascii_lowercase()
    }
}

fn map_sql_error(context: &str, error: sqlx::Error) -> BackupError {
    if let sqlx::Error::Database(database) = &error {
        let code = database
            .code()
            .map(|code| code.to_string())
            .unwrap_or_default();
        let message = database.message().to_lowercase();
        if code.eq_ignore_ascii_case("SQLITE_BUSY")
            || code.eq_ignore_ascii_case("SQLITE_LOCKED")
            || message.contains("locked")
            || message.contains("busy")
        {
            return BackupError::new(
                BackupErrorCode::Busy,
                format!("{context}: the database is busy."),
            )
            .with_detail(error.to_string());
        }
    }
    BackupError::io(format!("{context}: {error}"))
}

#[cfg(test)]
mod tests {
    use std::path::Path;

    use super::*;

    async fn open(path: &Path) -> SqliteConnection {
        let options = SqliteConnectOptions::new()
            .filename(path)
            .create_if_missing(true);
        SqliteConnection::connect_with(&options).await.unwrap()
    }

    async fn create_wal_task_table(path: &Path) {
        let mut connection = open(path).await;
        sqlx::query("PRAGMA journal_mode = WAL")
            .execute(&mut connection)
            .await
            .unwrap();
        sqlx::query(
            "CREATE TABLE tasks (
                id TEXT PRIMARY KEY,
                dest TEXT NOT NULL,
                final_dir TEXT,
                status TEXT NOT NULL,
                error TEXT,
                headers TEXT
            )",
        )
        .execute(&mut connection)
        .await
        .unwrap();
        for index in 0..3 {
            sqlx::query(
                "INSERT INTO tasks (id, dest, final_dir, status, headers) \
                 VALUES (?1, ?2, NULL, 'queued', ?3)",
            )
            .bind(format!("task-{index}"))
            .bind(format!("C:\\old\\Downloads\\file-{index}.zip"))
            .bind(Some("{\"Authorization\":\"Bearer secret\"}"))
            .execute(&mut connection)
            .await
            .unwrap();
        }
        connection.close().await.unwrap();
    }

    async fn row_count(path: &Path) -> i64 {
        let mut connection = open(path).await;
        let count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM tasks")
            .fetch_one(&mut connection)
            .await
            .unwrap();
        connection.close().await.unwrap();
        count
    }

    fn restore_paths(root: &Path) -> RestorePaths {
        RestorePaths {
            data_dir: root.join("data"),
            default_dir: root.join("default"),
            backup_dir: root.join("backup"),
            home: root.join("new-home"),
            scoop_root: None,
            scoop_global_root: None,
            project_root: None,
        }
    }

    #[tokio::test]
    async fn vacuum_into_copies_rows_without_touching_the_source() {
        let dir = tempfile::tempdir().unwrap();
        let source = dir.path().join("downloads.db");
        let dest = dir.path().join("snapshot").join("downloads.db");
        create_wal_task_table(&source).await;
        let before = std::fs::read(&source).unwrap();

        vacuum_into(&source, &dest).await.unwrap();

        assert_eq!(row_count(&dest).await, 3);
        assert_eq!(std::fs::read(&source).unwrap(), before);
        assert!(!Path::new(&format!("{}-wal", dest.display())).exists());
        assert!(!Path::new(&format!("{}-shm", dest.display())).exists());
    }

    #[tokio::test]
    async fn sanitize_clears_headers_only_when_requested() {
        let dir = tempfile::tempdir().unwrap();
        let scrubbed = dir.path().join("scrubbed.db");
        let kept = dir.path().join("kept.db");
        create_wal_task_table(&scrubbed).await;
        create_wal_task_table(&kept).await;

        sanitize_moin_snapshot(&scrubbed, false).await.unwrap();
        sanitize_moin_snapshot(&kept, true).await.unwrap();

        let mut connection = open(&scrubbed).await;
        let remaining: i64 =
            sqlx::query_scalar("SELECT COUNT(*) FROM tasks WHERE headers IS NOT NULL")
                .fetch_one(&mut connection)
                .await
                .unwrap();
        connection.close().await.unwrap();
        assert_eq!(remaining, 0);

        let mut connection = open(&kept).await;
        let retained: i64 =
            sqlx::query_scalar("SELECT COUNT(*) FROM tasks WHERE headers IS NOT NULL")
                .fetch_one(&mut connection)
                .await
                .unwrap();
        connection.close().await.unwrap();
        assert_eq!(retained, 3);
    }

    #[tokio::test]
    async fn rewrite_moves_paths_and_pauses_unfinished_tasks() {
        let dir = tempfile::tempdir().unwrap();
        let database = dir.path().join("downloads.db");
        create_wal_task_table(&database).await;

        let paths = restore_paths(dir.path());
        let existing = paths.home.join("Downloads");
        std::fs::create_dir_all(&existing).unwrap();

        let mut connection = open(&database).await;
        sqlx::query("UPDATE tasks SET final_dir = ?1 WHERE id = 'task-0'")
            .bind(existing.to_string_lossy().into_owned())
            .execute(&mut connection)
            .await
            .unwrap();
        sqlx::query(
            "UPDATE tasks SET final_dir = 'C:\\old\\Downloads\\missing', status = 'failed', error = 'boom' \
             WHERE id = 'task-1'",
        )
        .execute(&mut connection)
        .await
        .unwrap();
        connection.close().await.unwrap();

        rewrite_moin_snapshot(&database, &paths, "C:\\old")
            .await
            .unwrap();

        let mut connection = open(&database).await;
        let rows = sqlx::query("SELECT id, dest, final_dir, status, error FROM tasks ORDER BY id")
            .fetch_all(&mut connection)
            .await
            .unwrap();
        connection.close().await.unwrap();

        assert_eq!(rows.len(), 3);
        let dest: String = rows[0].try_get("dest").unwrap();
        assert_eq!(
            dest,
            paths
                .home
                .join("Downloads")
                .join("file-0.zip")
                .to_string_lossy()
        );
        assert_eq!(rows[0].try_get::<String, _>("status").unwrap(), "paused");
        assert_eq!(rows[0].try_get::<Option<String>, _>("error").unwrap(), None);
        let final_dir: Option<String> = rows[0].try_get("final_dir").unwrap();
        assert!(final_dir.is_some());

        // A directory that does not exist is cleared; a failed task keeps its
        // status and its error.
        assert_eq!(
            rows[1].try_get::<Option<String>, _>("final_dir").unwrap(),
            None
        );
        assert_eq!(rows[1].try_get::<String, _>("status").unwrap(), "failed");
        assert_eq!(
            rows[1].try_get::<Option<String>, _>("error").unwrap(),
            Some("boom".to_string())
        );

        let dest: String = rows[2].try_get("dest").unwrap();
        assert_eq!(
            dest,
            paths
                .home
                .join("Downloads")
                .join("file-2.zip")
                .to_string_lossy()
        );
    }

    #[tokio::test]
    async fn rewrite_leaves_paths_outside_the_old_home_alone() {
        assert_eq!(
            rewrite_path("D:\\elsewhere\\a.zip", "C:\\old", "C:\\new"),
            "D:\\elsewhere\\a.zip"
        );
        assert_eq!(rewrite_path("C:\\old", "C:\\old", "C:\\new"), "C:\\new");
        assert_eq!(
            rewrite_path("c:/OLD/Downloads/a.zip", "C:\\old", "C:\\new"),
            "C:\\new/Downloads/a.zip"
        );
        assert_eq!(
            rewrite_path("C:\\older\\a.zip", "C:\\old", "C:\\new"),
            "C:\\older\\a.zip"
        );
    }
}
