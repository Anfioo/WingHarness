//! One-shot migration of the plaintext database passwords into the credential
//! vault.
//!
//! Two places held a password before the vault existed:
//!
//! * `secrets.json`, one `id -> password` JSON object for every saved password;
//! * the URL of a URL-only data source, whose `user:password@` part ended up in
//!   `data-sources.toml` verbatim.
//!
//! Both are moved into the vault under `database:<id>:password` and read back
//! before anything is dropped: `secrets.json` is deleted and the URLs are
//! rewritten without the password. The migration is idempotent — an id whose
//! entry already exists in the vault counts as skipped — and a failure leaves
//! every file untouched, so the next attempt finds the same values.
//!
//! The project workspace under `<project root>/.wh/db` is outside the data
//! directory and cannot be walked from here: [`crate::manager::DbManager`]
//! sanitizes its files when they are saved, and the data sources of a project
//! share the app-wide saved passwords by id.

use std::collections::HashMap;
use std::path::{Path, PathBuf};

use zeroize::Zeroizing;

use vault_core::models::{ModuleMigration, VaultModule};

use crate::error::{DbError, DbResult};
use crate::paths;
use crate::secrets::SecretStore;
use crate::source::{self, DataSource};

/// Count the plaintext passwords `data_dir` still holds: the entries of
/// `secrets.json` plus the URL userinfo of every URL-only data source.
pub fn scan(data_dir: &Path) -> DbResult<u32> {
    let store = SecretStore::new(paths::secrets(data_dir));
    let mut count = u32::try_from(store.legacy_entries()?.len()).unwrap_or(u32::MAX);
    for file in source_files(data_dir) {
        for source in source::load(&file)? {
            if source.url_only && source.url_password().is_some() {
                count = count.saturating_add(1);
            }
        }
    }
    Ok(count)
}

/// Move every plaintext password under `data_dir` into the vault.
pub fn migrate_to_vault(data_dir: &Path) -> DbResult<ModuleMigration> {
    let store = SecretStore::new(paths::secrets(data_dir));
    let entries = store.legacy_entries()?;

    // Every data-sources file, with the URL-only sources whose password still
    // needs moving. The sanitized URL is kept for the rewrite at the end.
    struct UrlFile {
        path: PathBuf,
        sources: Vec<DataSource>,
        sanitized: Vec<(usize, String)>,
    }
    let mut files = Vec::new();
    let mut owners: HashMap<String, (String, String)> = HashMap::new();
    let mut url_passwords = Vec::new();
    for file in source_files(data_dir) {
        let sources = source::load(&file)?;
        let mut sanitized = Vec::new();
        for (index, source) in sources.iter().enumerate() {
            owners
                .entry(source.id.clone())
                .or_insert_with(|| (source.name.clone(), source.user.clone()));
            if !source.url_only {
                continue;
            }
            let (url, password) = source::sanitize_url(&source.url)?;
            if let Some(password) = password {
                url_passwords.push((source.id.clone(), password));
                sanitized.push((index, url));
            }
        }
        files.push(UrlFile {
            path: file,
            sources,
            sanitized,
        });
    }

    let found = u32::try_from(entries.len() + url_passwords.len()).unwrap_or(u32::MAX);
    let mut report = ModuleMigration {
        module: VaultModule::Database,
        found,
        migrated: 0,
        skipped: 0,
        errors: Vec::new(),
    };

    for (id, password) in &entries {
        let (label, username) = owners
            .get(id)
            .cloned()
            .unwrap_or_else(|| (id.clone(), String::new()));
        move_password(&store, id, password, &label, &username, &mut report)?;
    }
    for (id, password) in &url_passwords {
        let (label, username) = owners
            .get(id)
            .cloned()
            .unwrap_or_else(|| (id.clone(), String::new()));
        move_password(&store, id, password, &label, &username, &mut report)?;
    }

    // Only now, with every value safely in the vault, are the sources dropped.
    for mut file in files {
        if file.sanitized.is_empty() {
            continue;
        }
        for (index, url) in file.sanitized {
            file.sources[index].url = url;
        }
        source::save(&file.path, &file.sources)?;
    }
    store.discard_legacy()?;

    Ok(report)
}

/// Write one password unless the vault already holds an entry, then read it
/// back. Vault failures propagate: a locked vault has to reach the caller as
/// `vault-locked` so the frontend can ask for the password instead of
/// reporting a migration error.
fn move_password(
    store: &SecretStore,
    id: &str,
    password: &Zeroizing<String>,
    label: &str,
    username: &str,
    report: &mut ModuleMigration,
) -> DbResult<()> {
    if store.get(id)?.is_some() {
        report.skipped += 1;
        return Ok(());
    }
    store.set(id, password, label, username)?;
    match store.get(id)? {
        Some(stored) if *stored == **password => {
            report.migrated += 1;
            Ok(())
        }
        _ => {
            log::warn!("db_migrate_read_back_failed source={id}");
            Err(DbError::internal(
                "The migrated password could not be read back.",
            ))
        }
    }
}

/// The data-sources files the migration can reach: the app-wide one and every
/// project folder below `<data dir>/db/projects`.
fn source_files(data_dir: &Path) -> Vec<PathBuf> {
    let mut files = vec![paths::global_sources(data_dir)];
    let projects = data_dir.join("projects");
    if let Ok(entries) = std::fs::read_dir(&projects) {
        for entry in entries.flatten() {
            let candidate = entry.path().join("data-sources.toml");
            if candidate.is_file() {
                files.push(candidate);
            }
        }
    }
    files
}

#[cfg(test)]
mod tests {
    use super::{migrate_to_vault, scan, source_files};
    use crate::error::DbErrorCode;
    use crate::secrets::{read, write};
    use crate::source::{self, DataSource, DbDriver};
    use crate::paths;
    use std::collections::HashMap;
    use zeroize::Zeroizing;

    fn with_vault<R>(label: &str, run: impl FnOnce() -> R) -> R {
        let directory = std::env::temp_dir().join(format!(
            "db-core-migrate-vault-{label}-{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&directory);
        std::fs::create_dir_all(&directory).expect("vault directory");
        let outcome = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            vault_core::engine::test_support::with_engine(
                directory.clone(),
                "test-password",
                run,
            )
        }));
        let _ = std::fs::remove_dir_all(&directory);
        match outcome {
            Ok(value) => value,
            Err(payload) => std::panic::resume_unwind(payload),
        }
    }

    fn url_source(id: &str, url: &str) -> DataSource {
        DataSource {
            id: id.into(),
            name: id.into(),
            driver: DbDriver::Postgres,
            url_only: true,
            url: url.into(),
            ..Default::default()
        }
    }

    /// A data directory with one entry in `secrets.json` and one URL-only
    /// source carrying a password of its own.
    fn scratch() -> (tempfile::TempDir, std::path::PathBuf) {
        let directory = tempfile::tempdir().unwrap();
        let data_dir = directory.path().join("db");
        let mut values = HashMap::new();
        values.insert("saved".to_string(), Zeroizing::new("from-json".to_string()));
        write(&paths::secrets(&data_dir), &values).unwrap();
        source::save(
            &paths::global_sources(&data_dir),
            &[url_source("url", "postgres://ann:url-secret@db.local/app")],
        )
        .unwrap();
        (directory, data_dir)
    }

    #[test]
    fn scan_counts_both_places_a_password_can_hide() {
        with_vault("scan", || {
            let (_directory, data_dir) = scratch();
            assert_eq!(scan(&data_dir).unwrap(), 2);
            assert_eq!(source_files(&data_dir).len(), 1);
        });
    }

    #[test]
    fn migrate_moves_json_entries_and_url_userinfo() {
        with_vault("migrate", || {
            let (_directory, data_dir) = scratch();
            let report = migrate_to_vault(&data_dir).unwrap();
            assert_eq!(report.found, 2);
            assert_eq!(report.migrated, 2);
            assert_eq!(report.skipped, 0);
            assert!(report.errors.is_empty());

            let store = crate::secrets::SecretStore::new(paths::secrets(&data_dir));
            assert_eq!(
                store.get("saved").unwrap().as_deref().map(String::as_str),
                Some("from-json")
            );
            assert_eq!(
                store.get("url").unwrap().as_deref().map(String::as_str),
                Some("url-secret")
            );
            // The plaintext file is gone and the URL carries no password.
            assert!(!paths::secrets(&data_dir).exists());
            let text =
                std::fs::read_to_string(paths::global_sources(&data_dir)).unwrap();
            assert!(!text.contains("url-secret"), "{text}");
            assert!(text.contains("postgres://ann@db.local/app"), "{text}");
            assert_eq!(read(&paths::secrets(&data_dir)).unwrap().len(), 0);
        });
    }

    #[test]
    fn a_second_run_finds_nothing_to_move() {
        with_vault("idempotent", || {
            let (_directory, data_dir) = scratch();
            migrate_to_vault(&data_dir).unwrap();
            assert_eq!(scan(&data_dir).unwrap(), 0);
            let report = migrate_to_vault(&data_dir).unwrap();
            assert_eq!(report.found, 0);
            assert_eq!(report.migrated, 0);
        });
    }

    #[test]
    fn a_locked_vault_keeps_both_sources_intact() {
        let (_directory, data_dir) = scratch();
        let error = migrate_to_vault(&data_dir).unwrap_err();
        assert_eq!(error.code, DbErrorCode::VaultLocked);
        assert!(paths::secrets(&data_dir).exists());
        let text = std::fs::read_to_string(paths::global_sources(&data_dir)).unwrap();
        assert!(text.contains("url-secret"), "the URL must be left untouched");
    }
}
