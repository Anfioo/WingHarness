//! Profile credentials stored in the credential vault.
//!
//! `servers.json` keeps only the `has_*` flags; the values live under the
//! `servers` module of the vault, keyed by the profile id and one of the three
//! field names below. Every function returns the vault's `locked` as the
//! module's `vault-locked`, which the frontend answers with the unlock dialog.
//!
//! No function here logs or formats a value, and the vault's own errors never
//! carry one either.

use zeroize::Zeroizing;

use vault_core::models::{VaultKind, VaultModule, VaultSetInput};

use crate::error::{ServerError, ServerResult};
use crate::models::SecretKind;

/// Vault field holding the login password.
pub(crate) const PASSWORD: &str = "password";
/// Vault field holding the private key's passphrase.
pub(crate) const PASSPHRASE: &str = "passphrase";
/// Vault field holding the private key text.
pub(crate) const PRIVATE_KEY: &str = "privateKey";

/// Every field one profile can own, in display order.
pub(crate) const FIELDS: [&str; 3] = [PRIVATE_KEY, PASSWORD, PASSPHRASE];

/// What the vault needs to describe the owner of an entry.
pub(crate) struct Owner<'a> {
    pub id: &'a str,
    /// Profile name, shown in the vault page.
    pub label: &'a str,
    /// Login user, shown next to the profile name.
    pub username: &'a str,
}

impl Owner<'_> {
    fn username(&self) -> Option<String> {
        let trimmed = self.username.trim();
        (!trimmed.is_empty()).then(|| trimmed.to_string())
    }
}

/// The vault field of one form-level secret kind.
pub(crate) fn field(kind: SecretKind) -> &'static str {
    kind.entry_suffix()
}

/// The value kind of a vault field.
pub(crate) fn kind(field: &str) -> VaultKind {
    match field {
        PRIVATE_KEY => VaultKind::PrivateKey,
        PASSPHRASE => VaultKind::Passphrase,
        _ => VaultKind::Password,
    }
}

/// Read one credential. A missing entry is `Ok(None)`.
pub(crate) fn read(profile_id: &str, field: &str) -> ServerResult<Option<Zeroizing<String>>> {
    vault_core::engine::secret(VaultModule::Servers, profile_id, field).map_err(ServerError::from)
}

/// Upsert one credential.
pub(crate) fn write(owner: &Owner<'_>, field: &str, value: &str) -> ServerResult<()> {
    let input = VaultSetInput {
        id: None,
        module: VaultModule::Servers,
        owner_id: owner.id.to_string(),
        field: field.to_string(),
        kind: kind(field),
        label: owner.label.to_string(),
        username: owner.username(),
        value: Zeroizing::new(value.to_string()),
    };
    vault_core::engine::set_secret(input).map_err(ServerError::from)
}

/// Remove one credential, keeping the owner's other entries.
///
/// The frozen module API deletes whole owners only, so the two surviving
/// entries are read first and written back after the owner is cleared.
pub(crate) fn clear(owner: &Owner<'_>, field: &str) -> ServerResult<()> {
    let mut kept = Vec::new();
    for other in FIELDS {
        if other == field {
            continue;
        }
        if let Some(value) = read(owner.id, other)? {
            kept.push((other, value));
        }
    }

    vault_core::engine::remove_owner(VaultModule::Servers, owner.id).map_err(ServerError::from)?;
    for (other, value) in kept {
        write(owner, other, &value)?;
    }
    Ok(())
}

/// Remove every credential of a profile.
pub(crate) fn clear_owner(profile_id: &str) -> ServerResult<()> {
    vault_core::engine::remove_owner(VaultModule::Servers, profile_id).map_err(ServerError::from)
}
