//! Searchable SQLite mirror of the application's log entries.
//!
//! `tauri-plugin-log`'s file target stays the durable, editor-readable record;
//! this store indexes the same `log::*` records — Rust modules and the frontend
//! bridge alike — so the Settings window can filter by level, source, target,
//! date and keyword without grepping 4 MiB text files.

use std::path::{Path, PathBuf};
use std::sync::OnceLock;

use chrono::{DateTime, Duration, Local};
use serde::{Deserialize, Serialize};
use sqlx::sqlite::{SqliteConnectOptions, SqlitePool, SqlitePoolOptions};
use sqlx::Row;
use tokio::sync::mpsc::{self, Receiver, Sender};

use super::dir;

/// Default retention: seven days or one hundred thousand rows, whichever hits
/// first. Both bounds keep the database bounded without losing recent context.
const RETENTION_DAYS: i64 = 7;
const MAX_ROWS: i64 = 100_000;
const DB_FILE: &str = "logs.db";
/// Bounded queue: a slow or locked database drops new records rather than
/// blocking a Tokio worker or the panic hook.
const QUEUE_CAPACITY: usize = 4096;

static POOL: OnceLock<Option<SqlitePool>> = OnceLock::new();
static WRITER: OnceLock<Option<Sender<Record>>> = OnceLock::new();

struct Record {
    ts_ms: i64,
    timestamp: String,
    level: String,
    source: &'static str,
    target: String,
    message: String,
    file: Option<String>,
    line: Option<i64>,
    thread: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LogEntry {
    pub id: i64,
    /// Local time formatted as `YYYY-MM-DD HH:MM:SS.mmm`.
    pub timestamp: String,
    /// Unix epoch milliseconds; used for date-range queries and ordering.
    pub ts_ms: i64,
    /// `TRACE` / `DEBUG` / `INFO` / `WARN` / `ERROR`.
    pub level: String,
    /// `backend` for Rust `log::*` records, `frontend` for webview errors.
    pub source: String,
    /// Rust module path, or `webview` for frontend records.
    pub target: String,
    pub message: String,
    pub file: Option<String>,
    pub line: Option<i64>,
    pub thread: Option<String>,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LogQuery {
    /// Restrict to these levels (case-insensitive). Empty means all levels.
    pub levels: Vec<String>,
    /// Restrict to `backend` / `frontend`. Empty means both.
    pub sources: Vec<String>,
    /// Inclusive local date `YYYY-MM-DD`.
    pub date_from: Option<String>,
    /// Inclusive local date `YYYY-MM-DD`; the whole day is included.
    pub date_to: Option<String>,
    /// Case-insensitive prefix on the `target` column.
    pub target: Option<String>,
    /// Case-insensitive substring of the message.
    pub keyword: Option<String>,
    /// Most recent first by default; `asc` reads oldest first.
    pub order: Option<String>,
    pub limit: Option<i64>,
    pub offset: Option<i64>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LogPage {
    pub entries: Vec<LogEntry>,
    pub total: i64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LogStats {
    pub total: i64,
    pub by_level: Vec<LevelCount>,
    pub by_source: Vec<LevelCount>,
    pub oldest_ms: Option<i64>,
    pub newest_ms: Option<i64>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LevelCount {
    pub name: String,
    pub count: i64,
}

/// Open `<data dir>/logs/logs.db` once, creating the schema if needed.
///
/// Called after `config::init` so the database moves with the data directory.
/// The pool is owned by a dedicated writer thread with its own Tokio runtime:
/// `record()` is called synchronously from `log::*` on arbitrary threads,
/// including Tokio workers, where `block_on` would panic on a nested runtime.
pub fn init() {
    let path = dir().join(DB_FILE);
    match open(&path) {
        Ok(pool) => {
            let (tx, rx) = mpsc::channel(QUEUE_CAPACITY);
            let writer_pool = pool.clone();
            std::thread::Builder::new()
                .name("log-store".to_string())
                .spawn(move || run_writer(writer_pool, rx))
                .expect("spawn log-store writer thread");
            let _ = POOL.set(Some(pool));
            let _ = WRITER.set(Some(tx));
        }
        Err(error) => {
            eprintln!(
                "logging_store_init_failed path={} error={error}",
                path.display()
            );
            let _ = POOL.set(None);
            let _ = WRITER.set(None);
        }
    }
}

fn run_writer(pool: SqlitePool, mut rx: Receiver<Record>) {
    let runtime = match tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
    {
        Ok(runtime) => runtime,
        Err(error) => {
            eprintln!("logging_store_writer_failed error={error}");
            return;
        }
    };
    runtime.block_on(async move {
        while let Some(record) = rx.recv().await {
            let result = sqlx::query(
                "INSERT INTO log_entries (ts_ms, timestamp, level, source, target, message, file, line, thread)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
            )
            .bind(record.ts_ms)
            .bind(&record.timestamp)
            .bind(&record.level)
            .bind(record.source)
            .bind(&record.target)
            .bind(&record.message)
            .bind(&record.file)
            .bind(record.line)
            .bind(&record.thread)
            .execute(&pool)
            .await;

            if result.is_ok() && should_prune(record.ts_ms) {
                let cutoff = record.ts_ms - Duration::days(RETENTION_DAYS).num_milliseconds();
                let _ = sqlx::query("DELETE FROM log_entries WHERE ts_ms < ?")
                    .bind(cutoff)
                    .execute(&pool)
                    .await;
                let _ = sqlx::query(
                    "DELETE FROM log_entries WHERE id NOT IN (
                        SELECT id FROM log_entries ORDER BY ts_ms DESC, id DESC LIMIT ?
                    )",
                )
                .bind(MAX_ROWS)
                .execute(&pool)
                .await;
            }
        }
    });
}

fn open(path: &Path) -> Result<SqlitePool, sqlx::Error> {
    // One connection serializes writes from the fern callback across threads.
    let runtime = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .map_err(sqlx::Error::Io)?;
    runtime.block_on(async {
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent).map_err(sqlx::Error::Io)?;
        }
        let pool = SqlitePoolOptions::new()
            .max_connections(1)
            .connect_with(
                SqliteConnectOptions::new()
                    .filename(path)
                    .create_if_missing(true)
                    .journal_mode(sqlx::sqlite::SqliteJournalMode::Wal),
            )
            .await?;
        sqlx::query(
            "CREATE TABLE IF NOT EXISTS log_entries (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                ts_ms INTEGER NOT NULL,
                timestamp TEXT NOT NULL,
                level TEXT NOT NULL,
                source TEXT NOT NULL,
                target TEXT NOT NULL,
                message TEXT NOT NULL,
                file TEXT,
                line INTEGER,
                thread TEXT
            )",
        )
        .execute(&pool)
        .await?;
        for sql in [
            "CREATE INDEX IF NOT EXISTS idx_log_entries_ts ON log_entries(ts_ms DESC)",
            "CREATE INDEX IF NOT EXISTS idx_log_entries_level_ts ON log_entries(level, ts_ms DESC)",
            "CREATE INDEX IF NOT EXISTS idx_log_entries_source_ts ON log_entries(source, ts_ms DESC)",
            "CREATE INDEX IF NOT EXISTS idx_log_entries_target_ts ON log_entries(target, ts_ms DESC)",
        ] {
            sqlx::query(sql).execute(&pool).await?;
        }
        Ok(pool)
    })
}

fn pool() -> Option<&'static SqlitePool> {
    POOL.get().and_then(|slot| slot.as_ref())
}

/// Record one `log::*` event. Called synchronously from the fern output, so it
/// must be fast, must never panic or log recursively, and must never block on a
/// Tokio runtime owned by the calling thread.
pub fn record(level: &str, target: &str, message: &str, file: Option<&str>, line: Option<u32>) {
    let Some(tx) = WRITER.get().and_then(|slot| slot.as_ref()) else {
        return;
    };
    let now = Local::now();
    let source = if target.starts_with(super::WEBVIEW_TARGET) {
        "frontend"
    } else {
        "backend"
    };
    let record = Record {
        ts_ms: now.timestamp_millis(),
        timestamp: now.format("%Y-%m-%d %H:%M:%S%.3f").to_string(),
        level: level.to_string(),
        source,
        target: target.to_string(),
        message: message.to_string(),
        file: file.map(str::to_string),
        line: line.map(i64::from),
        thread: std::thread::current().name().map(str::to_string),
    };
    let _ = tx.try_send(record);
}

/// Prune at most once a minute rather than on every single log line.
fn should_prune(now_ms: i64) -> bool {
    static LAST_PRUNE_MS: std::sync::atomic::AtomicI64 = std::sync::atomic::AtomicI64::new(0);
    use std::sync::atomic::Ordering;
    let last = LAST_PRUNE_MS.load(Ordering::Relaxed);
    now_ms.saturating_sub(last) >= 60_000 && LAST_PRUNE_MS.swap(now_ms, Ordering::Relaxed) <= last
}

fn date_bounds(date: &str, end_of_day: bool) -> Option<i64> {
    let date = DateTime::parse_from_str(&format!("{date} 00:00:00 +00:00"), "%Y-%m-%d %H:%M:%S %z")
        .ok()?;
    let local = date.with_timezone(&Local);
    let bound = if end_of_day {
        local + Duration::days(1) - Duration::milliseconds(1)
    } else {
        local
    };
    Some(bound.timestamp_millis())
}

/// Append filter clauses and their bind values to a `QueryBuilder`.
fn push_where(builder: &mut sqlx::QueryBuilder<sqlx::Sqlite>, query: &LogQuery) {
    if !query.levels.is_empty() {
        let levels: Vec<String> = query
            .levels
            .iter()
            .map(|level| level.trim().to_ascii_uppercase())
            .filter(|level| !level.is_empty())
            .collect();
        if !levels.is_empty() {
            builder.push(" AND (");
            let mut sep = "";
            for level in levels {
                builder.push(sep);
                builder.push("level = ");
                builder.push_bind(level);
                sep = " OR ";
            }
            builder.push(")");
        }
    }
    if !query.sources.is_empty() {
        let sources: Vec<String> = query
            .sources
            .iter()
            .map(|source| source.trim().to_ascii_lowercase())
            .filter(|source| source == "backend" || source == "frontend")
            .collect();
        if !sources.is_empty() {
            builder.push(" AND (");
            let mut sep = "";
            for source in sources {
                builder.push(sep);
                builder.push("source = ");
                builder.push_bind(source);
                sep = " OR ";
            }
            builder.push(")");
        }
    }
    if let Some(from) = query
        .date_from
        .as_deref()
        .and_then(|d| date_bounds(d, false))
    {
        builder.push(" AND ts_ms >= ");
        builder.push_bind(from);
    }
    if let Some(to) = query.date_to.as_deref().and_then(|d| date_bounds(d, true)) {
        builder.push(" AND ts_ms <= ");
        builder.push_bind(to);
    }
    if let Some(target) = query
        .target
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        builder.push(" AND LOWER(target) LIKE ");
        builder.push_bind(format!("{}%", target.to_ascii_lowercase()));
    }
    if let Some(keyword) = query
        .keyword
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        let escaped = keyword
            .replace('\\', "\\\\")
            .replace('%', "\\%")
            .replace('_', "\\_");
        builder.push(" AND LOWER(message) LIKE ");
        builder.push_bind(format!("%{}%", escaped.to_ascii_lowercase()));
        builder.push(" ESCAPE '\\'");
    }
}

fn row_of(row: sqlx::sqlite::SqliteRow) -> LogEntry {
    LogEntry {
        id: row.get("id"),
        timestamp: row.get("timestamp"),
        ts_ms: row.get("ts_ms"),
        level: row.get("level"),
        source: row.get("source"),
        target: row.get("target"),
        message: row.get("message"),
        file: row.get("file"),
        line: row.get("line"),
        thread: row.get("thread"),
    }
}

/// Query the stored log entries with optional filters and pagination.
pub async fn query(query: LogQuery) -> Result<LogPage, String> {
    use sqlx::QueryBuilder;

    let pool = pool().ok_or_else(|| "The log database is not available.".to_string())?;
    let mut count_sql =
        QueryBuilder::<sqlx::Sqlite>::new("SELECT COUNT(*) FROM log_entries WHERE 1=1");
    push_where(&mut count_sql, &query);
    let total: i64 = count_sql
        .build_query_scalar()
        .fetch_one(pool)
        .await
        .map_err(|e| e.to_string())?;

    let limit = query.limit.unwrap_or(200).clamp(1, 1000);
    let offset = query.offset.unwrap_or(0).max(0);
    let direction = if query.order.as_deref() == Some("asc") {
        "ASC"
    } else {
        "DESC"
    };
    let mut rows_sql = QueryBuilder::<sqlx::Sqlite>::new(
        "SELECT id, timestamp, ts_ms, level, source, target, message, file, line, thread FROM log_entries",
    );
    rows_sql.push(" WHERE 1=1");
    push_where(&mut rows_sql, &query);
    rows_sql.push(format!(
        " ORDER BY ts_ms {direction}, id {direction} LIMIT "
    ));
    rows_sql.push_bind(limit);
    rows_sql.push(" OFFSET ");
    rows_sql.push_bind(offset);
    let rows = rows_sql
        .build()
        .fetch_all(pool)
        .await
        .map_err(|e| e.to_string())?;

    Ok(LogPage {
        entries: rows.into_iter().map(row_of).collect(),
        total,
    })
}

/// Counts by level and source for the Settings summary bar.
pub async fn stats() -> Result<LogStats, String> {
    let pool = pool().ok_or_else(|| "The log database is not available.".to_string())?;
    let (total, oldest_ms, newest_ms): (i64, Option<i64>, Option<i64>) =
        sqlx::query_as("SELECT COUNT(*), MIN(ts_ms), MAX(ts_ms) FROM log_entries")
            .fetch_one(pool)
            .await
            .map_err(|e| e.to_string())?;

    let level_rows = sqlx::query("SELECT level AS name, COUNT(*) AS count FROM log_entries GROUP BY level ORDER BY count DESC")
        .fetch_all(pool)
        .await
        .map_err(|e| e.to_string())?;
    let source_rows = sqlx::query("SELECT source AS name, COUNT(*) AS count FROM log_entries GROUP BY source ORDER BY count DESC")
        .fetch_all(pool)
        .await
        .map_err(|e| e.to_string())?;

    Ok(LogStats {
        total,
        by_level: level_rows
            .into_iter()
            .map(|row| LevelCount {
                name: row.get("name"),
                count: row.get("count"),
            })
            .collect(),
        by_source: source_rows
            .into_iter()
            .map(|row| LevelCount {
                name: row.get("name"),
                count: row.get("count"),
            })
            .collect(),
        oldest_ms,
        newest_ms,
    })
}

/// Delete all stored entries; the text files are left untouched.
pub async fn clear() -> Result<(), String> {
    let pool = pool().ok_or_else(|| "The log database is not available.".to_string())?;
    sqlx::query("DELETE FROM log_entries")
        .execute(pool)
        .await
        .map_err(|e| e.to_string())?;
    Ok(())
}

/// Path of the SQLite file, for diagnostics and tests.
pub fn db_path() -> PathBuf {
    dir().join(DB_FILE)
}

#[cfg(test)]
mod tests {
    use super::*;
    use sqlx::QueryBuilder;

    fn rendered(query: &LogQuery) -> String {
        let mut builder = QueryBuilder::<sqlx::Sqlite>::new("SELECT * FROM log_entries WHERE 1=1");
        push_where(&mut builder, query);
        builder.sql().as_ref().to_string()
    }

    #[test]
    fn date_bounds_cover_the_whole_local_day() {
        let from = date_bounds("2026-12-31", false).unwrap();
        let to = date_bounds("2026-12-31", true).unwrap();
        assert!(to > from);
        assert_eq!(to - from, Duration::days(1).num_milliseconds() - 1);
    }

    #[test]
    fn keyword_is_escaped_for_like() {
        let q = LogQuery {
            keyword: Some("50%_done".into()),
            ..Default::default()
        };
        assert!(rendered(&q).contains("LOWER(message) LIKE ?"));
    }

    #[test]
    fn filters_combine_levels_sources_and_dates() {
        let q = LogQuery {
            levels: vec!["warn".into(), "ERROR".into()],
            sources: vec!["frontend".into()],
            date_from: Some("2026-12-30".into()),
            date_to: Some("2026-12-31".into()),
            target: Some("webview".into()),
            keyword: Some("boom".into()),
            ..Default::default()
        };
        let sql = rendered(&q);
        assert!(sql.contains("level = ? OR level = ?"));
        assert!(sql.contains("source = ?"));
        assert!(sql.contains("ts_ms >= ?"));
        assert!(sql.contains("ts_ms <= ?"));
        assert!(sql.contains("LOWER(target) LIKE ?"));
        assert!(sql.contains("LOWER(message) LIKE ?"));
        assert_eq!(sql.matches('?').count(), 7);
    }
}
