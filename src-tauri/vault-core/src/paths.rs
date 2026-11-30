use std::path::PathBuf;
use std::sync::OnceLock;

use crate::error::{VaultError, VaultResult};

/// The vault data directory (`<data dir>/vault`), resolved once at startup by
/// the root crate through [`crate::engine::init`].
pub static CONFIG_DIR: OnceLock<PathBuf> = OnceLock::new();

/// The encrypted vault file itself.
pub const VAULT_FILE: &str = "vault.whv";
/// Suffix of the previous ciphertext kept next to the vault file.
pub const BACKUP_SUFFIX: &str = ".bak";
/// The non-secret migration marker (version, timestamps, per-module counts).
pub const MIGRATION_FILE: &str = "migration.json";

/// Resolve the vault data directory.
pub fn dir() -> VaultResult<&'static PathBuf> {
    CONFIG_DIR.get().ok_or_else(|| {
        VaultError::internal("The vault data directory is unavailable.")
    })
}

/// The vault directory itself, created on first use.
pub fn ensure_dir() -> VaultResult<PathBuf> {
    let directory = dir()?.clone();
    std::fs::create_dir_all(&directory).map_err(|error| {
        VaultError::io(format!(
            "Failed to create {}: {error}",
            directory.display()
        ))
    })?;
    Ok(directory)
}

/// `<dir>/vault.whv`.
pub fn vault_path() -> VaultResult<PathBuf> {
    Ok(dir()?.join(VAULT_FILE))
}

/// `<dir>/vault.whv.bak` — the previous ciphertext, rotated on every save.
pub fn backup_path() -> VaultResult<PathBuf> {
    Ok(dir()?.join(format!("{VAULT_FILE}{BACKUP_SUFFIX}")))
}

/// `<dir>/migration.json` — the non-secret migration marker.
pub fn migration_path() -> VaultResult<PathBuf> {
    Ok(dir()?.join(MIGRATION_FILE))
}
