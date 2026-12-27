//! Generic atomic JSON persistence for the keyboard-view data files.
//!
//! Writes stage the document in a sibling `.tmp` file, flush it to disk and
//! rename it over the target so a crash cannot leave a half-written file.
//! A document that cannot be parsed is moved aside as `<file>.bak-<unix secs>`
//! so callers can start from a clean state without destroying the old bytes.

use std::io::Write as _;
use std::path::Path;
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};

use crate::error::{KeyboardViewError, KeyboardViewResult};

/// Serialises staged writes so two saves cannot interleave in the same `.tmp`.
static WRITE_LOCK: Mutex<()> = Mutex::new(());

/// Write `value` as pretty JSON to `path`, replacing any existing file.
pub fn write_json_atomic<T: serde::Serialize>(path: &Path, value: &T) -> KeyboardViewResult<()> {
    let bytes = serde_json::to_vec_pretty(value).map_err(|error| {
        log::warn!("keyboard_view_store_encode_failed error={error}");
        KeyboardViewError::internal("The document could not be encoded as JSON.")
    })?;

    let Some(file_name) = path.file_name().and_then(|name| name.to_str()) else {
        return Err(KeyboardViewError::io("The target file name is invalid."));
    };
    let parent = match path.parent() {
        Some(parent) if !parent.as_os_str().is_empty() => parent,
        _ => Path::new("."),
    };
    if let Err(error) = std::fs::create_dir_all(parent) {
        log::warn!(
            "keyboard_view_store_dir_create_failed path={} error={error}",
            parent.display()
        );
        return Err(KeyboardViewError::io(
            "The statistics data directory could not be created.",
        ));
    }

    let temp = path.with_file_name(format!("{file_name}.tmp"));
    let staged = (|| -> std::io::Result<()> {
        let mut handle = std::fs::File::create(&temp)?;
        handle.write_all(&bytes)?;
        handle.flush()?;
        handle.sync_all()
    })();
    if let Err(error) = staged {
        log::warn!(
            "keyboard_view_store_write_failed path={} error={error}",
            temp.display()
        );
        let _ = std::fs::remove_file(&temp);
        return Err(KeyboardViewError::io("The document could not be written."));
    }

    let _guard = WRITE_LOCK
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    if let Err(error) = std::fs::rename(&temp, path) {
        log::warn!(
            "keyboard_view_store_rename_failed path={} error={error}",
            path.display()
        );
        let _ = std::fs::remove_file(&temp);
        return Err(KeyboardViewError::io("The document could not be replaced."));
    }

    Ok(())
}

/// Read `path` into `T`, returning `Ok(None)` when it is missing or corrupt.
///
/// A parse failure moves the file to `<path>.bak-<unix secs>` first. Other I/O
/// errors are propagated as `io`.
pub fn read_json_or_backup<T: serde::de::DeserializeOwned>(
    path: &Path,
) -> KeyboardViewResult<Option<T>> {
    let bytes = match std::fs::read(path) {
        Ok(bytes) => bytes,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(error) => {
            log::warn!(
                "keyboard_view_store_read_failed path={} error={error}",
                path.display()
            );
            return Err(KeyboardViewError::io("The document could not be read."));
        }
    };

    match serde_json::from_slice::<T>(&bytes) {
        Ok(value) => Ok(Some(value)),
        Err(error) => {
            log::warn!(
                "keyboard_view_store_parse_failed path={} error={error}",
                path.display()
            );
            backup_corrupt(path);
            Ok(None)
        }
    }
}

/// Move a corrupt file out of the way, keeping its bytes for inspection.
fn backup_corrupt(path: &Path) {
    let Some(file_name) = path.file_name().and_then(|name| name.to_str()) else {
        return;
    };
    let stamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|elapsed| elapsed.as_secs())
        .unwrap_or_default();

    for attempt in 0..64 {
        let suffix = if attempt == 0 {
            String::new()
        } else {
            format!("-{attempt}")
        };
        let target = path.with_file_name(format!("{file_name}.bak-{stamp}{suffix}"));
        if target.exists() {
            continue;
        }
        if let Err(error) = std::fs::rename(path, &target) {
            log::warn!(
                "keyboard_view_store_backup_failed from={} to={} error={error}",
                path.display(),
                target.display()
            );
        }
        return;
    }
    log::warn!(
        "keyboard_view_store_backup_exhausted path={}",
        path.display()
    );
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde::{Deserialize, Serialize};
    use std::collections::BTreeMap;
    use std::path::PathBuf;
    use std::sync::atomic::{AtomicU64, Ordering};

    #[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct Sample {
        version: u32,
        counts: BTreeMap<u32, u64>,
    }

    struct TempDir(PathBuf);

    impl TempDir {
        fn new(label: &str) -> Self {
            static SEQ: AtomicU64 = AtomicU64::new(0);
            let seq = SEQ.fetch_add(1, Ordering::Relaxed);
            let nanos = SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos();
            let dir = std::env::temp_dir().join(format!(
                "wh-keyboard-view-store-{label}-{}-{seq}-{nanos}",
                std::process::id()
            ));
            std::fs::create_dir_all(&dir).expect("create temp dir");
            Self(dir)
        }

        fn path(&self, name: &str) -> PathBuf {
            self.0.join(name)
        }
    }

    impl Drop for TempDir {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn round_trip_and_no_temp_file_left() {
        let dir = TempDir::new("round-trip");
        let path = dir.path("nested/stats.json");
        let value = Sample {
            version: 1,
            counts: BTreeMap::from([(65, 12), (269, 3)]),
        };

        assert_eq!(read_json_or_backup::<Sample>(&path).unwrap(), None);
        write_json_atomic(&path, &value).unwrap();

        assert_eq!(read_json_or_backup::<Sample>(&path).unwrap(), Some(value));
        assert!(!dir.path("nested/stats.json.tmp").exists());
    }

    #[test]
    fn overwrite_replaces_existing_document() {
        let dir = TempDir::new("overwrite");
        let path = dir.path("stats.json");
        let first = Sample {
            version: 1,
            counts: BTreeMap::from([(65, 1)]),
        };
        let second = Sample {
            version: 2,
            counts: BTreeMap::from([(66, 9)]),
        };

        write_json_atomic(&path, &first).unwrap();
        write_json_atomic(&path, &second).unwrap();

        assert_eq!(read_json_or_backup::<Sample>(&path).unwrap(), Some(second));
        assert!(!dir.path("stats.json.tmp").exists());
    }

    #[test]
    fn corrupt_json_is_backed_up_and_returns_none() {
        let dir = TempDir::new("corrupt");
        let path = dir.path("stats.json");
        std::fs::write(&path, b"{ not valid json").unwrap();

        assert_eq!(read_json_or_backup::<Sample>(&path).unwrap(), None);
        assert!(!path.exists());
        let backups: Vec<_> = std::fs::read_dir(&dir.0)
            .unwrap()
            .map(|entry| entry.unwrap().file_name().to_string_lossy().into_owned())
            .filter(|name| name.starts_with("stats.json.bak-"))
            .collect();
        assert_eq!(backups.len(), 1);
        assert_eq!(
            std::fs::read(dir.path(&backups[0])).unwrap(),
            b"{ not valid json"
        );
    }

    #[test]
    fn io_error_is_propagated() {
        let dir = TempDir::new("io-error");
        let path = dir.path("directory-instead-of-file");
        std::fs::create_dir(&path).unwrap();

        let error = read_json_or_backup::<Sample>(&path).unwrap_err();
        assert_eq!(error.code, crate::error::KeyboardViewErrorCode::Io);
    }

    #[test]
    fn repeated_corrupt_reads_keep_distinct_backups() {
        let dir = TempDir::new("repeat-corrupt");
        let path = dir.path("stats.json");

        for payload in [b"{ first".as_slice(), b"{ second".as_slice()] {
            std::fs::write(&path, payload).unwrap();
            assert_eq!(read_json_or_backup::<Sample>(&path).unwrap(), None);
        }

        let mut backups: Vec<_> = std::fs::read_dir(&dir.0)
            .unwrap()
            .map(|entry| entry.unwrap().file_name().to_string_lossy().into_owned())
            .filter(|name| name.starts_with("stats.json.bak-"))
            .collect();
        backups.sort();
        assert_eq!(backups.len(), 2);
        assert!(!path.exists());
    }
}
