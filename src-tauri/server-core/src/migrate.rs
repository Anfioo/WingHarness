//! One-shot migration of the plaintext credentials of older `servers.json`
//! files into the credential vault.
//!
//! A file written before the vault existed carries `password`, `passphrase`,
//! `privateKey` and (in v1) `privateKeyPath` on its profile rows. The current
//! schema ignores those fields, so they are read from the raw JSON here, moved
//! into the vault, read back, and only then does a rewrite drop them. The
//! keychain entries of the v1 format are migrated by `commands::profiles` on
//! the same pass.
//!
//! The migration is idempotent: an entry that already exists in the vault is
//! counted as skipped, so a retry after a partial run only moves what is left.
//! When anything fails the file is left untouched and the caller retries.

use serde_json::Value;
use zeroize::Zeroizing;

use vault_core::models::{ModuleMigration, ModuleScan, VaultModule};

use crate::error::{ServerError, ServerResult};
use crate::store::Store;
use crate::vault_secrets::{self, Owner};

/// Largest legacy key file the migration will read.
const LEGACY_KEY_MAX_BYTES: u64 = 1024 * 1024;

/// Count the plaintext credentials `servers.json` still holds.
pub fn scan() -> ServerResult<ModuleScan> {
    scan_in(&Store::open()?)
}

/// Move every plaintext credential of `servers.json` into the vault.
pub fn migrate_to_vault() -> ServerResult<ModuleMigration> {
    migrate_in(&Store::open()?)
}

/// The same scan on a caller-provided store; the tests and the v1 path of
/// `server_profiles_list` use it.
pub(crate) fn scan_in(store: &Store) -> ServerResult<ModuleScan> {
    let count = match store.raw() {
        Some(raw) => legacy_rows(&raw).into_iter().map(legacy_count).sum(),
        None => 0,
    };
    Ok(ModuleScan {
        module: VaultModule::Servers,
        count,
    })
}

/// The same migration on a caller-provided store.
pub(crate) fn migrate_in(store: &Store) -> ServerResult<ModuleMigration> {
    let mut report = ModuleMigration {
        module: VaultModule::Servers,
        found: 0,
        migrated: 0,
        skipped: 0,
        errors: Vec::new(),
    };
    let Some(raw) = store.raw() else {
        return Ok(report);
    };

    for row in legacy_rows(&raw) {
        report.found += legacy_count(&row);
        let Some(id) = row_id(&row) else {
            report
                .errors
                .push("A profile with legacy credentials has no id.".to_string());
            continue;
        };
        let name = plain(&row, "name");
        let username = plain(&row, "username");
        let owner = Owner {
            id,
            label: &name,
            username: &username,
        };
        migrate_private_key(&row, &owner, &mut report)?;
        if let Some(password) = secret(&row, "password") {
            move_secret(&owner, vault_secrets::PASSWORD, password, &mut report)?;
        }
        if let Some(passphrase) = secret(&row, "passphrase") {
            move_secret(&owner, vault_secrets::PASSPHRASE, passphrase, &mut report)?;
        }
    }

    // The rewrite drops the plaintext fields and refreshes the flags. It only
    // happens once every credential made it into the vault, so a failure keeps
    // the file readable for the next attempt.
    if report.found > 0 && report.errors.is_empty() {
        store.sync_secret_flags()?;
    }
    Ok(report)
}

/// Write one credential unless the vault already holds it. Vault failures
/// propagate: a locked vault has to reach the caller as `vault-locked` so the
/// frontend can ask for the password instead of reporting a migration error.
fn move_secret(
    owner: &Owner<'_>,
    field: &str,
    value: Zeroizing<String>,
    report: &mut ModuleMigration,
) -> ServerResult<()> {
    if vault_secrets::read(owner.id, field)?.is_some() {
        report.skipped += 1;
        return Ok(());
    }
    vault_secrets::write(owner, field, &value)?;
    match vault_secrets::read(owner.id, field)? {
        Some(stored) if stored == value => {
            report.migrated += 1;
            Ok(())
        }
        _ => {
            log::warn!("server_migrate_read_back_failed profile={}", owner.id);
            Err(ServerError::internal(
                "The migrated credential could not be read back.",
            ))
        }
    }
}

/// The v1 key was a path to a file; v0 and v2 files carry the text inline.
fn migrate_private_key(
    row: &Value,
    owner: &Owner<'_>,
    report: &mut ModuleMigration,
) -> ServerResult<()> {
    if let Some(value) = secret(row, "privateKey") {
        move_secret(owner, vault_secrets::PRIVATE_KEY, value, report)?;
        return Ok(());
    }
    let Some(path) = row
        .get("privateKeyPath")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|path| !path.is_empty())
    else {
        return Ok(());
    };
    match read_legacy_key(path) {
        Ok(value) => move_secret(owner, vault_secrets::PRIVATE_KEY, value, report),
        Err(message) => {
            report
                .errors
                .push(format!("Profile {}: {message}.", owner.id));
            Ok(())
        }
    }
}

/// Read a v1 key file, bounded by [`LEGACY_KEY_MAX_BYTES`]. The error text
/// never contains the file's content.
fn read_legacy_key(path: &str) -> Result<Zeroizing<String>, &'static str> {
    let metadata = std::fs::metadata(path).map_err(|error| {
        log::warn!("server_migrate_key_stat_failed error={error}");
        "the legacy key file could not be read"
    })?;
    if !metadata.is_file() {
        log::warn!("server_migrate_key_not_a_file");
        return Err("the legacy key path is not a file");
    }
    if metadata.len() > LEGACY_KEY_MAX_BYTES {
        log::warn!("server_migrate_key_too_large size={}", metadata.len());
        return Err("the legacy key file is too large");
    }
    let text = std::fs::read_to_string(path).map_err(|error| {
        log::warn!("server_migrate_key_read_failed error={error}");
        "the legacy key file could not be read"
    })?;
    if text.is_empty() {
        return Err("the legacy key file is empty");
    }
    Ok(Zeroizing::new(text))
}

fn legacy_rows(raw: &Value) -> Vec<&Value> {
    raw.get("profiles")
        .and_then(Value::as_array)
        .map(|rows| rows.iter().filter(|row| legacy_count(row) > 0).collect())
        .unwrap_or_default()
}

/// How many plaintext credentials one row carries. The two key forms count as
/// one credential.
fn legacy_count(row: &Value) -> u32 {
    let mut count = 0;
    if secret(row, "privateKey").is_some() || has_path(row) {
        count += 1;
    }
    if secret(row, "password").is_some() {
        count += 1;
    }
    if secret(row, "passphrase").is_some() {
        count += 1;
    }
    count
}

fn has_path(row: &Value) -> bool {
    row.get("privateKeyPath")
        .and_then(Value::as_str)
        .map(str::trim)
        .is_some_and(|path| !path.is_empty())
}

fn row_id(row: &Value) -> Option<&str> {
    row.get("id")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|id| !id.is_empty())
}

/// A non-empty secret field. Credentials are never trimmed: whitespace is part
/// of the value.
fn secret(row: &Value, key: &str) -> Option<Zeroizing<String>> {
    row.get(key)
        .and_then(Value::as_str)
        .filter(|value| !value.is_empty())
        .map(|value| Zeroizing::new(value.to_string()))
}

/// A non-empty descriptive field, as a plain string.
fn plain(row: &Value, key: &str) -> String {
    row.get(key)
        .and_then(Value::as_str)
        .unwrap_or_default()
        .to_string()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::AuthKind;
    use crate::models::ServerProfileInput;
    use crate::store::Store;
    use std::path::PathBuf;

    struct Scratch(PathBuf);

    impl Scratch {
        fn new(label: &str) -> Self {
            let root = std::env::temp_dir().join(format!(
                "server-core-migrate-{label}-{}",
                uuid::Uuid::new_v4()
            ));
            std::fs::create_dir_all(&root).expect("scratch directory");
            Self(root)
        }

        fn store(&self) -> Store {
            Store::at(self.0.clone())
        }

        fn write(&self, value: &serde_json::Value) {
            std::fs::write(
                self.0.join("servers.json"),
                serde_json::to_vec(value).expect("encode"),
            )
            .expect("write");
        }
    }

    impl Drop for Scratch {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    fn vault(label: &str, run: impl FnOnce()) {
        let dir = Scratch::new(label);
        vault_core::engine::test_support::with_engine(dir.0.clone(), "secret", run);
    }

    fn legacy_row(id: &str) -> serde_json::Value {
        serde_json::json!({
            "id": id, "name": "old", "host": "h", "port": 22, "username": "u",
            "authKind": "password", "terminalType": "xterm-256color",
            "note": "", "color": "#fff", "createdAt": 1, "updatedAt": 1,
            "lastConnectedAt": null
        })
    }

    #[test]
    fn scan_counts_every_plaintext_field() {
        vault("scan", || {
            let scratch = Scratch::new("scan-data");
            let mut row = legacy_row("one");
            row["password"] = serde_json::json!("pw");
            row["passphrase"] = serde_json::json!("pp");
            let mut key_row = legacy_row("two");
            key_row["privateKey"] = serde_json::json!("-----BEGIN KEY-----");
            scratch.write(&serde_json::json!({ "version": 2, "profiles": [row, key_row] }));

            let scan = scan_in(&scratch.store()).expect("scan");
            assert_eq!(scan.module, VaultModule::Servers);
            assert_eq!(scan.count, 3);
        });
    }

    #[test]
    fn migrate_writes_the_vault_and_drops_the_plaintext() {
        vault("migrate", || {
            let scratch = Scratch::new("migrate-data");
            let mut row = legacy_row("profile-1");
            row["password"] = serde_json::json!("  spaced  ");
            row["passphrase"] = serde_json::json!("phrase");
            scratch.write(&serde_json::json!({ "version": 2, "profiles": [row] }));

            let report = migrate_in(&scratch.store()).expect("migrate");
            assert_eq!(report.found, 2);
            assert_eq!(report.migrated, 2);
            assert_eq!(report.skipped, 0);
            assert!(report.errors.is_empty());

            let password =
                vault_secrets::read("profile-1", vault_secrets::PASSWORD).expect("read");
            assert_eq!(password.as_deref().map(String::as_str), Some("  spaced  "));

            let text = std::fs::read_to_string(scratch.0.join("servers.json")).expect("read");
            assert!(!text.contains("spaced"));
            // `hasPassphrase` contains the substring "phrase"; match the JSON
            // value instead of the bare word.
            assert!(!text.contains("\"phrase\""));

            let profile = scratch
                .store()
                .profile("profile-1")
                .expect("profile")
                .expect("present");
            assert!(profile.has_password);
            assert!(profile.has_passphrase);
            assert!(!profile.has_private_key);
        });
    }

    #[test]
    fn second_run_skips_existing_entries() {
        vault("idempotent", || {
            let scratch = Scratch::new("idempotent-data");
            let mut row = legacy_row("profile-1");
            row["password"] = serde_json::json!("pw");
            scratch.write(&serde_json::json!({ "version": 2, "profiles": [row.clone()] }));
            migrate_in(&scratch.store()).expect("first");

            scratch.write(&serde_json::json!({ "version": 2, "profiles": [row] }));
            let report = migrate_in(&scratch.store()).expect("second");
            assert_eq!(report.found, 1);
            assert_eq!(report.migrated, 0);
            assert_eq!(report.skipped, 1);
        });
    }

    #[test]
    fn v1_key_path_is_read_into_the_vault() {
        vault("key-path", || {
            let scratch = Scratch::new("key-path-data");
            let key_path = scratch.0.join("id_ed25519");
            let key_text = "-----BEGIN OPENSSH PRIVATE KEY-----\nlegacy\n-----END-----\n";
            std::fs::write(&key_path, key_text).expect("write key");
            let mut row = legacy_row("profile-1");
            row["authKind"] = serde_json::json!("privateKey");
            row["privateKeyPath"] = serde_json::json!(key_path.to_string_lossy());
            scratch.write(&serde_json::json!({ "version": 1, "profiles": [row] }));

            let report = migrate_in(&scratch.store()).expect("migrate");
            assert_eq!(report.found, 1);
            assert_eq!(report.migrated, 1);
            let stored =
                vault_secrets::read("profile-1", vault_secrets::PRIVATE_KEY).expect("read");
            assert_eq!(stored.as_deref().map(String::as_str), Some(key_text));

            let text = std::fs::read_to_string(scratch.0.join("servers.json")).expect("read");
            assert!(!text.contains("privateKeyPath"));
            assert!(!text.contains("legacy"));
        });
    }

    #[test]
    fn missing_key_file_keeps_the_plaintext_and_reports_it() {
        vault("missing-key", || {
            let scratch = Scratch::new("missing-key-data");
            let mut row = legacy_row("profile-1");
            row["authKind"] = serde_json::json!("privateKey");
            row["privateKeyPath"] = serde_json::json!("does-not-exist.key");
            row["password"] = serde_json::json!("pw");
            scratch.write(&serde_json::json!({ "version": 1, "profiles": [row] }));

            let report = migrate_in(&scratch.store()).expect("migrate");
            assert_eq!(report.found, 2);
            assert_eq!(report.migrated, 1);
            assert_eq!(report.errors.len(), 1);
            // The file is untouched, so the credential is not lost.
            let text = std::fs::read_to_string(scratch.0.join("servers.json")).expect("read");
            assert!(text.contains("privateKeyPath"));
            assert!(text.contains("\"password\":\"pw\""));
        });
    }

    #[test]
    fn a_locked_vault_fails_the_migration_and_keeps_the_file() {
        let scratch = Scratch::new("locked");
        let mut row = legacy_row("profile-1");
        row["password"] = serde_json::json!("pw");
        scratch.write(&serde_json::json!({ "version": 2, "profiles": [row] }));

        let error = migrate_in(&scratch.store()).expect_err("locked vault");
        assert_eq!(error.code, crate::error::ServerErrorCode::VaultLocked);
        // The file is untouched, so no credential is lost.
        let text = std::fs::read_to_string(scratch.0.join("servers.json")).expect("read");
        assert!(text.contains("\"password\":\"pw\""));
    }

    #[test]
    fn create_through_the_store_keeps_flags_in_step() {
        vault("store", || {
            let scratch = Scratch::new("store-data");
            let store = scratch.store();
            let created = store
                .create(&ServerProfileInput {
                    name: "box".to_string(),
                    host: "h".to_string(),
                    port: 22,
                    username: "u".to_string(),
                    auth_kind: AuthKind::Password,
                    private_key: None,
                    password: Some("pw".to_string()),
                    passphrase: None,
                    copy_secrets_from: None,
                    terminal_type: None,
                    note: None,
                    color: None,
                })
                .expect("create");
            assert!(created.has_password);
            let text = std::fs::read_to_string(scratch.0.join("servers.json")).expect("read");
            assert!(!text.contains("pw"));
        });
    }
}
