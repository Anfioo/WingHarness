//! The vault's public data shapes.
//!
//! Every wire-facing struct is camelCase, matching the frontend DTOs in
//! `src/commands/services/vault/types.ts`. [`VaultEntry`] is the plaintext
//! record the store encrypts; its value is a [`Zeroizing`] string so locking or
//! replacing the engine state wipes it.

use std::fmt;

use serde::{Deserialize, Serialize};
use zeroize::Zeroizing;

/// The five modules whose credentials live in the vault.
///
/// The serialized value doubles as the first segment of an entry id, e.g.
/// `servers:<profile-id>:password`.
#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq, Hash)]
#[serde(rename_all = "kebab-case")]
pub enum VaultModule {
    Servers,
    Mail,
    Database,
    Frp,
    Browser,
}

impl VaultModule {
    pub fn as_str(&self) -> &'static str {
        match self {
            VaultModule::Servers => "servers",
            VaultModule::Mail => "mail",
            VaultModule::Database => "database",
            VaultModule::Frp => "frp",
            VaultModule::Browser => "browser",
        }
    }
}

impl fmt::Display for VaultModule {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str(self.as_str())
    }
}

/// What kind of secret an entry holds. Purely descriptive: the module and field
/// decide how the value is used.
#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq, Hash)]
#[serde(rename_all = "camelCase")]
pub enum VaultKind {
    Password,
    PrivateKey,
    Passphrase,
    Token,
    SecretKey,
}

/// The placeholder a [`VaultEntryView`] carries instead of the secret value.
pub const MASKED_VALUE: &str = "••••••";

/// Build the deterministic entry id used for upserts.
pub fn entry_id(module: VaultModule, owner_id: &str, field: &str) -> String {
    format!("{}:{owner_id}:{field}", module.as_str())
}

/// One decrypted entry, as the store serializes it before encryption.
///
/// `Debug` is redacted: it never prints the value.
#[derive(Serialize, Deserialize, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct VaultEntry {
    pub id: String,
    pub module: VaultModule,
    pub owner_id: String,
    pub field: String,
    pub kind: VaultKind,
    pub label: String,
    pub username: Option<String>,
    pub value: Zeroizing<String>,
    /// Unix milliseconds.
    pub created_at: i64,
    /// Unix milliseconds.
    pub updated_at: i64,
}

impl VaultEntry {
    /// The metadata-only shape the commands and the page receive.
    pub fn to_view(&self) -> VaultEntryView {
        VaultEntryView {
            id: self.id.clone(),
            module: self.module,
            owner_id: self.owner_id.clone(),
            field: self.field.clone(),
            kind: self.kind,
            label: self.label.clone(),
            username: self.username.clone(),
            masked_value: MASKED_VALUE.to_string(),
            updated_at: self.updated_at,
        }
    }
}

impl fmt::Debug for VaultEntry {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter
            .debug_struct("VaultEntry")
            .field("id", &self.id)
            .field("module", &self.module)
            .field("owner_id", &self.owner_id)
            .field("field", &self.field)
            .field("kind", &self.kind)
            .field("label", &self.label)
            .field("username", &self.username)
            .field("value", &"<redacted>")
            .field("created_at", &self.created_at)
            .field("updated_at", &self.updated_at)
            .finish()
    }
}

/// An entry without its secret value, as `vault_list` returns it.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct VaultEntryView {
    pub id: String,
    pub module: VaultModule,
    pub owner_id: String,
    pub field: String,
    pub kind: VaultKind,
    pub label: String,
    pub username: Option<String>,
    pub masked_value: String,
    /// Unix milliseconds.
    pub updated_at: i64,
}

/// The vault's status, as `vault_status` / `vault_lock` / `vault_unlock` return it.
#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq, Eq)]
#[serde(default, rename_all = "camelCase")]
pub struct VaultStatus {
    pub initialized: bool,
    pub unlocked: bool,
    /// The vault window that unlocked the vault for viewing still has its
    /// session. Revealing and editing entries requires it; closing the window
    /// clears it without locking the vault for the modules.
    pub session: bool,
    /// A derived key is stored in the OS keychain for this device.
    pub remembered: bool,
    /// Idle timeout in minutes; `0` means never lock automatically.
    pub auto_lock_minutes: u64,
    /// Unix milliseconds of the idle deadline, or `None` when locked/never.
    pub idle_deadline: Option<i64>,
}

/// The payload of `vault_set`: an upsert keyed by the deterministic id.
///
/// `Debug` is redacted: it never prints the value.
#[derive(Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct VaultSetInput {
    /// Present when editing an existing entry; absent for an upsert by module,
    /// owner and field.
    pub id: Option<String>,
    pub module: VaultModule,
    pub owner_id: String,
    pub field: String,
    pub kind: VaultKind,
    pub label: String,
    pub username: Option<String>,
    pub value: Zeroizing<String>,
}

impl fmt::Debug for VaultSetInput {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter
            .debug_struct("VaultSetInput")
            .field("id", &self.id)
            .field("module", &self.module)
            .field("owner_id", &self.owner_id)
            .field("field", &self.field)
            .field("kind", &self.kind)
            .field("label", &self.label)
            .field("username", &self.username)
            .field("value", &"<redacted>")
            .finish()
    }
}

/// What `vault_reveal` returns.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct VaultReveal {
    pub value: String,
}

/// One module's plaintext count in a migration scan.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ModuleScan {
    pub module: VaultModule,
    pub count: u32,
}

/// What `vault_migration_status` reports.
#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq, Eq)]
#[serde(default, rename_all = "camelCase")]
pub struct VaultMigrationStatus {
    pub initialized: bool,
    /// Plaintext credentials were found and the vault needs a migration run.
    pub needed: bool,
    pub modules: Vec<ModuleScan>,
}

/// One module's migration result.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ModuleMigration {
    pub module: VaultModule,
    pub found: u32,
    pub migrated: u32,
    pub skipped: u32,
    pub errors: Vec<String>,
}

/// What `vault_migrate` returns.
#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq, Eq)]
#[serde(default, rename_all = "camelCase")]
pub struct VaultMigrationReport {
    pub modules: Vec<ModuleMigration>,
}
