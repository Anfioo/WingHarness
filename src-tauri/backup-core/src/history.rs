//! The recent-backup list, `history.json` under the backup data directory.
//!
//! The store is small and append-only: newest first, at most 50 entries,
//! written atomically and recovered by moving a corrupt file aside. It never
//! carries a password, a manifest or a list of packed files.

use std::io::Write;
use std::path::Path;
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};

use crate::error::{BackupError, BackupResult};
use crate::models::BackupHistoryEntry;
use crate::paths::HISTORY_FILE;

/// The on-disk document.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct HistoryFile {
    version: u32,
    entries: Vec<BackupHistoryEntry>,
}

const VERSION: u32 = 1;
const MAX_ENTRIES: usize = 50;

/// Append an entry, moving it to the front and trimming the list to 50.
pub fn append(dir: &Path, entry: &BackupHistoryEntry) -> BackupResult<()> {
    let mut entries = load(dir)?;
    entries.retain(|existing| existing.id != entry.id);
    entries.insert(0, entry.clone());
    entries.truncate(MAX_ENTRIES);
    write(dir, &entries)
}

/// Read the list, newest first. An empty list on a first run.
pub fn list(dir: &Path) -> BackupResult<Vec<BackupHistoryEntry>> {
    load(dir)
}

/// Forget one entry (or all, when `id` is `None`). Returns the removed ids.
pub fn remove(dir: &Path, id: Option<&str>) -> BackupResult<Vec<String>> {
    let entries = load(dir)?;
    let (removed, kept): (Vec<BackupHistoryEntry>, Vec<BackupHistoryEntry>) = match id {
        Some(id) => entries.into_iter().partition(|entry| entry.id == id),
        None => (entries, Vec::new()),
    };
    if removed.is_empty() {
        return Ok(Vec::new());
    }
    let removed_ids: Vec<String> = removed.into_iter().map(|entry| entry.id).collect();
    write(dir, &kept)?;
    Ok(removed_ids)
}

fn load(dir: &Path) -> BackupResult<Vec<BackupHistoryEntry>> {
    let path = dir.join(HISTORY_FILE);
    if !path.is_file() {
        return Ok(Vec::new());
    }
    let bytes = std::fs::read(&path)
        .map_err(|error| BackupError::io(format!("Failed to read {}: {error}", path.display())))?;
    match serde_json::from_slice::<HistoryFile>(&bytes) {
        Ok(file) if file.version == VERSION => Ok(file.entries),
        Ok(_) | Err(_) => {
            // Keep the unreadable document next to the store instead of
            // deleting it, then start from an empty list.
            let backup = dir.join(format!("{HISTORY_FILE}.bak-{}", unix_now()));
            let _ = std::fs::rename(&path, &backup);
            Ok(Vec::new())
        }
    }
}

fn write(dir: &Path, entries: &[BackupHistoryEntry]) -> BackupResult<()> {
    std::fs::create_dir_all(dir)
        .map_err(|error| BackupError::io(format!("Failed to create {}: {error}", dir.display())))?;
    let path = dir.join(HISTORY_FILE);
    let document = HistoryFile {
        version: VERSION,
        entries: entries.to_vec(),
    };
    let bytes = serde_json::to_vec_pretty(&document)?;
    let temporary = dir.join(format!("{HISTORY_FILE}.tmp"));
    let mut file = std::fs::File::create(&temporary).map_err(|error| {
        BackupError::io(format!("Failed to create {}: {error}", temporary.display()))
    })?;
    file.write_all(&bytes).map_err(|error| {
        BackupError::io(format!("Failed to write {}: {error}", temporary.display()))
    })?;
    file.sync_all().map_err(|error| {
        BackupError::io(format!("Failed to flush {}: {error}", temporary.display()))
    })?;
    drop(file);
    std::fs::rename(&temporary, &path).map_err(|error| {
        BackupError::io(format!("Failed to replace {}: {error}", path.display()))
    })?;
    Ok(())
}

fn unix_now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_secs())
        .unwrap_or(0)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::{ArchiveScope, BackupTier};

    fn entry(id: &str) -> BackupHistoryEntry {
        BackupHistoryEntry {
            id: id.to_string(),
            path: format!("C:\\backup\\{id}.whz"),
            created_at: "2026-11-30T15:30:00Z".to_string(),
            tier: BackupTier::Standard,
            scope: ArchiveScope::App,
            project_root: None,
            app_version: "0.0.30".to_string(),
            item_count: 3,
            file_count: 3,
            bytes: 1024,
            status: "ok".to_string(),
        }
    }

    #[test]
    fn first_run_is_empty_and_append_creates_the_file() {
        let dir = tempfile::tempdir().unwrap();
        assert!(list(dir.path()).unwrap().is_empty());
        assert!(!dir.path().join(HISTORY_FILE).exists());

        append(dir.path(), &entry("a")).unwrap();

        let entries = list(dir.path()).unwrap();
        assert_eq!(entries.len(), 1);
        assert_eq!(entries[0].id, "a");
        assert!(!dir.path().join(format!("{HISTORY_FILE}.tmp")).exists());
    }

    #[test]
    fn newest_entry_is_first_and_duplicate_ids_move_up() {
        let dir = tempfile::tempdir().unwrap();
        append(dir.path(), &entry("a")).unwrap();
        append(dir.path(), &entry("b")).unwrap();
        append(dir.path(), &entry("a")).unwrap();

        let entries = list(dir.path()).unwrap();
        assert_eq!(
            entries
                .iter()
                .map(|entry| entry.id.as_str())
                .collect::<Vec<_>>(),
            vec!["a", "b"]
        );
    }

    #[test]
    fn the_list_is_capped_at_fifty() {
        let dir = tempfile::tempdir().unwrap();
        for index in 0..55 {
            append(dir.path(), &entry(&format!("id-{index}"))).unwrap();
        }

        let entries = list(dir.path()).unwrap();
        assert_eq!(entries.len(), MAX_ENTRIES);
        assert_eq!(entries[0].id, "id-54");
        assert_eq!(entries[MAX_ENTRIES - 1].id, "id-5");
    }

    #[test]
    fn a_corrupt_document_is_moved_aside() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join(HISTORY_FILE);
        std::fs::write(&path, b"{ this is not json").unwrap();

        assert!(list(dir.path()).unwrap().is_empty());
        assert!(!path.exists());

        let backups: Vec<_> = std::fs::read_dir(dir.path())
            .unwrap()
            .flatten()
            .filter(|entry| {
                entry
                    .file_name()
                    .to_string_lossy()
                    .starts_with(&format!("{HISTORY_FILE}.bak-"))
            })
            .collect();
        assert_eq!(backups.len(), 1);

        append(dir.path(), &entry("a")).unwrap();
        assert_eq!(list(dir.path()).unwrap().len(), 1);
    }

    #[test]
    fn remove_deletes_one_or_all_entries() {
        let dir = tempfile::tempdir().unwrap();
        append(dir.path(), &entry("a")).unwrap();
        append(dir.path(), &entry("b")).unwrap();

        assert_eq!(
            remove(dir.path(), Some("a")).unwrap(),
            vec!["a".to_string()]
        );
        assert_eq!(
            list(dir.path())
                .unwrap()
                .iter()
                .map(|e| e.id.as_str())
                .collect::<Vec<_>>(),
            vec!["b"]
        );

        assert_eq!(remove(dir.path(), None).unwrap(), vec!["b".to_string()]);
        assert!(list(dir.path()).unwrap().is_empty());
        assert!(remove(dir.path(), Some("missing")).unwrap().is_empty());
    }
}
