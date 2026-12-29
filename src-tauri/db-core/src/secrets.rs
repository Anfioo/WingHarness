//! Saved passwords.
//!
//! The reference project kept these in the OS keychain through `ide-ssh`. This
//! port keeps them in the credential vault, under the `database` module keyed
//! by the data source id. The plaintext `secrets.json` that earlier builds
//! wrote is only read by [`crate::migrate`] and deleted once its entries are in
//! the vault; nothing writes it any more.
//!
//! [`SecretStore`] keeps the legacy file path so the migration can find the
//! file a given data directory used. Passwords are never logged and never part
//! of an error string.

use std::collections::HashMap;
use std::path::{Path, PathBuf};

use serde_json::{Map, Value};
use zeroize::Zeroizing;

use vault_core::engine;
use vault_core::models::{VaultKind, VaultModule, VaultSetInput};

use crate::error::{DbError, DbResult};

/// The vault field holding a data source's password. `secrets.json` entries and
/// the userinfo of a URL-only data source share it.
pub(crate) const PASSWORD_FIELD: &str = "password";

/// Saved passwords, as a view over the credential vault for one data directory.
pub struct SecretStore {
    /// The pre-vault `secrets.json`. Not read or written in production: only
    /// the migration reads it, and only to move its entries into the vault.
    path: PathBuf,
}

impl SecretStore {
    pub fn new(path: PathBuf) -> Self {
        Self { path }
    }

    /// The saved password of the data source `id`.
    pub fn get(&self, id: &str) -> DbResult<Option<Zeroizing<String>>> {
        engine::secret(VaultModule::Database, id, PASSWORD_FIELD).map_err(DbError::from)
    }

    /// Saves the password of the data source `id`, replacing the previous one.
    /// `label` and `username` only describe the entry on the vault page.
    pub fn set(&self, id: &str, password: &str, label: &str, username: &str) -> DbResult<()> {
        let username = username.trim();
        let input = VaultSetInput {
            id: None,
            module: VaultModule::Database,
            owner_id: id.to_owned(),
            field: PASSWORD_FIELD.to_string(),
            kind: VaultKind::Password,
            label: label.to_string(),
            username: (!username.is_empty()).then(|| username.to_string()),
            value: Zeroizing::new(password.to_string()),
        };
        engine::set_secret(input).map_err(DbError::from)
    }

    /// Forgets the password of the data source `id`.
    pub fn remove(&self, id: &str) -> DbResult<()> {
        engine::remove_owner(VaultModule::Database, id).map_err(DbError::from)
    }

    /// The entries the legacy file still holds, by id, in a deterministic
    /// order. A missing file is an empty list.
    pub fn legacy_entries(&self) -> DbResult<Vec<(String, Zeroizing<String>)>> {
        let mut entries: Vec<(String, Zeroizing<String>)> = read(&self.path)?.into_iter().collect();
        entries.sort_by(|left, right| left.0.cmp(&right.0));
        Ok(entries)
    }

    /// Delete the legacy file. A file that is already gone is success.
    pub fn discard_legacy(&self) -> DbResult<()> {
        match std::fs::remove_file(&self.path) {
            Ok(()) => Ok(()),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(()),
            Err(error) => Err(error.into()),
        }
    }

    /// The legacy file's location, for the migration and its tests.
    pub fn legacy_path(&self) -> &Path {
        &self.path
    }
}

/// Read a legacy `id -> password` JSON object.
pub fn read(path: &Path) -> DbResult<HashMap<String, Zeroizing<String>>> {
    let text = match std::fs::read_to_string(path) {
        Ok(text) => text,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(HashMap::new()),
        Err(error) => return Err(error.into()),
    };
    if text.trim().is_empty() {
        return Ok(HashMap::new());
    }
    let value: Value = serde_json::from_str(&text)
        .map_err(|error| DbError::invalid(format!("{}: {error}", path.display())))?;
    let Value::Object(object) = value else {
        return Err(DbError::invalid(format!(
            "{}: expected an object",
            path.display()
        )));
    };
    Ok(object
        .into_iter()
        .filter_map(|(id, value)| match value {
            Value::String(password) => Some((id, Zeroizing::new(password))),
            _ => None,
        })
        .collect())
}

/// Write a legacy `id -> password` JSON object.
///
/// Kept beside [`read`] so a tool or a test can reproduce an older data
/// directory; the application itself never writes this file any more.
pub fn write(path: &Path, values: &HashMap<String, Zeroizing<String>>) -> DbResult<()> {
    let mut object = Map::new();
    for (id, password) in values {
        object.insert(id.clone(), Value::String(password.to_string()));
    }
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir)?;
    }
    let text = serde_json::to_string_pretty(&Value::Object(object))
        .map_err(|error| DbError::internal(error.to_string()))?;
    // Write next to the target and rename, so a crash cannot leave half a file.
    let temporary = path.with_extension("json.tmp");
    std::fs::write(&temporary, text)?;
    restrict(&temporary)?;
    std::fs::rename(&temporary, path)?;
    Ok(())
}

/// Owner-only permissions where the platform has them.
#[cfg(unix)]
fn restrict(path: &Path) -> DbResult<()> {
    use std::os::unix::fs::PermissionsExt;
    std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o600))?;
    Ok(())
}

#[cfg(not(unix))]
fn restrict(_path: &Path) -> DbResult<()> {
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn with_vault<R>(label: &str, run: impl FnOnce() -> R) -> R {
        let directory = std::env::temp_dir().join(format!(
            "db-core-secrets-vault-{label}-{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&directory);
        std::fs::create_dir_all(&directory).expect("vault directory");
        let outcome = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            vault_core::engine::test_support::with_engine(directory.clone(), "test-password", run)
        }));
        let _ = std::fs::remove_dir_all(&directory);
        match outcome {
            Ok(value) => value,
            Err(payload) => std::panic::resume_unwind(payload),
        }
    }

    #[test]
    fn saves_reads_and_forgets_passwords() {
        with_vault("round-trip", || {
            let tmp = tempfile::tempdir().unwrap();
            let path = tmp.path().join("secrets.json");
            let store = SecretStore::new(path);
            assert_eq!(store.get("a").unwrap(), None);
            store.set("a", "one", "A", "ann").unwrap();
            store.set("b", "two", "B", "").unwrap();
            assert_eq!(
                store.get("a").unwrap().as_deref().map(String::as_str),
                Some("one")
            );
            // A fresh store sees what the previous one wrote.
            let reopened = SecretStore::new(tmp.path().join("secrets.json"));
            assert_eq!(
                reopened.get("b").unwrap().as_deref().map(String::as_str),
                Some("two")
            );
            reopened.remove("a").unwrap();
            assert_eq!(reopened.get("a").unwrap(), None);
            assert_eq!(
                store.get("a").unwrap(),
                None,
                "the removed password must not come back"
            );
        });
    }

    /// Without a vault engine the store reports the module's `vault-locked`
    /// instead of falling back to the plaintext file.
    #[test]
    fn a_locked_vault_reads_as_vault_locked() {
        let tmp = tempfile::tempdir().unwrap();
        let store = SecretStore::new(tmp.path().join("secrets.json"));
        assert_eq!(
            store.get("a").unwrap_err().code,
            crate::error::DbErrorCode::VaultLocked
        );
    }

    #[test]
    fn ignores_a_missing_or_empty_legacy_file() {
        let tmp = tempfile::tempdir().unwrap();
        let path = tmp.path().join("secrets.json");
        assert!(read(&path).unwrap().is_empty());
        std::fs::write(&path, "  \n").unwrap();
        assert!(read(&path).unwrap().is_empty());
        std::fs::write(&path, "[]").unwrap();
        assert!(read(&path).is_err());
    }

    #[test]
    fn keeps_only_string_values() {
        let tmp = tempfile::tempdir().unwrap();
        let path = tmp.path().join("secrets.json");
        std::fs::write(&path, r#"{"a":"x","b":1}"#).unwrap();
        let entries = read(&path).unwrap();
        assert_eq!(entries.get("a").map(|value| value.as_str()), Some("x"));
        assert!(!entries.contains_key("b"));
    }

    #[test]
    fn writes_and_discards_the_legacy_file() {
        let tmp = tempfile::tempdir().unwrap();
        let path = tmp.path().join("secrets.json");
        let mut values = HashMap::new();
        values.insert("a".to_string(), Zeroizing::new("x".to_string()));
        write(&path, &values).unwrap();
        assert_eq!(
            read(&path).unwrap().get("a").map(|value| value.as_str()),
            Some("x")
        );
        let store = SecretStore::new(path.clone());
        assert_eq!(store.legacy_entries().unwrap().len(), 1);
        store.discard_legacy().unwrap();
        assert!(!path.exists());
        store.discard_legacy().unwrap();
        assert_eq!(
            std::fs::read_dir(tmp.path()).unwrap().count(),
            0,
            "no temporary file is left behind"
        );
    }
}
