// Part of the one-mail module, adapted from OneMail
// (https://github.com/zhihui-hu/one-mail), AGPL-3.0-only.
// See `UPSTREAM.md` in this crate for the porting record.

//! Account passwords stored in the credential vault.
//!
//! `accounts.password` is kept in the schema but always holds the empty string:
//! the value lives under the `mail` module of the vault, keyed by the account
//! id and the `password` field. Every function returns the vault's `locked` as
//! the module's `vault-locked`, which the frontend answers with the unlock
//! dialog.
//!
//! No function here logs or formats a value, and the vault's own errors never
//! carry one.

use zeroize::Zeroizing;

use vault_core::engine;
use vault_core::models::{VaultKind, VaultModule, VaultSetInput};

use crate::error::{OneMailError, OneMailResult};

/// The vault field holding the account's password or authorization code.
pub(crate) const PASSWORD: &str = "password";

/// The owner of an account's entries: the account id as a string.
pub(crate) fn owner_id(account_id: i64) -> String {
    account_id.to_string()
}

/// Read the account's password. A missing entry is `Ok(None)`.
pub(crate) fn read(account_id: i64) -> OneMailResult<Option<Zeroizing<String>>> {
    engine::secret(VaultModule::Mail, &owner_id(account_id), PASSWORD).map_err(OneMailError::from)
}

/// Upsert the account's password. `label` and `username` only describe the
/// entry on the vault page; they are not secret.
pub(crate) fn write(
    account_id: i64,
    label: &str,
    username: &str,
    password: &str,
) -> OneMailResult<()> {
    let username = username.trim();
    let input = VaultSetInput {
        id: None,
        module: VaultModule::Mail,
        owner_id: owner_id(account_id),
        field: PASSWORD.to_string(),
        kind: VaultKind::Password,
        label: label.to_string(),
        username: (!username.is_empty()).then(|| username.to_string()),
        value: Zeroizing::new(password.to_string()),
    };
    engine::set_secret(input).map_err(OneMailError::from)
}

/// Remove every entry of the account, so a deleted account leaves nothing in
/// the vault.
pub(crate) fn clear(account_id: i64) -> OneMailResult<()> {
    engine::remove_owner(VaultModule::Mail, &owner_id(account_id)).map_err(OneMailError::from)
}
