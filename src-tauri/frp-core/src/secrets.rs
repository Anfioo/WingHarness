//! FRP credentials stored in the credential vault.
//!
//! `frp.json` keeps only the `has*` flags; the values live under the `frp`
//! module of the vault, keyed by the profile id (`token`) or the tunnel id
//! (`secretKey`). Every function returns the vault's `locked` as the module's
//! `vault-locked`, which the frontend answers with the unlock dialog.
//!
//! No function here logs or formats a value, and the vault's own errors never
//! carry one either.

use zeroize::Zeroizing;

use vault_core::models::{VaultKind, VaultModule, VaultSetInput};

use crate::error::{FrpError, FrpResult};

/// Vault field holding a profile's auth token.
pub(crate) const TOKEN: &str = "token";
/// Vault field holding an STCP/XTCP tunnel's secret key.
pub(crate) const SECRET_KEY: &str = "secretKey";

/// Read a profile's token. A missing entry is `Ok(None)`.
pub(crate) fn token(profile_id: &str) -> FrpResult<Option<Zeroizing<String>>> {
    vault_core::engine::secret(VaultModule::Frp, profile_id, TOKEN).map_err(FrpError::from)
}

/// Read a tunnel's secret key. A missing entry is `Ok(None)`.
pub(crate) fn secret_key(tunnel_id: &str) -> FrpResult<Option<Zeroizing<String>>> {
    vault_core::engine::secret(VaultModule::Frp, tunnel_id, SECRET_KEY).map_err(FrpError::from)
}

/// The value a generated config needs, or a retryable "enter it again" error.
pub(crate) fn required(
    value: Option<Zeroizing<String>>,
    field: &'static str,
) -> FrpResult<Zeroizing<String>> {
    value.ok_or_else(|| {
        FrpError::invalid_input(
            field,
            "The vault does not hold this value any more; enter it again.",
        )
    })
}

/// Upsert a profile's token.
pub(crate) fn save_token(profile: &crate::models::FrpProfile, value: &str) -> FrpResult<()> {
    write(
        &profile.id,
        &profile.name,
        Some(&profile.server_addr),
        TOKEN,
        VaultKind::Token,
        value,
    )
}

/// Upsert a tunnel's secret key. The profile name is what the vault page shows.
pub(crate) fn save_secret_key(
    tunnel_id: &str,
    tunnel_name: &str,
    profile_name: &str,
    value: &str,
) -> FrpResult<()> {
    write(
        tunnel_id,
        tunnel_name,
        Some(profile_name),
        SECRET_KEY,
        VaultKind::SecretKey,
        value,
    )
}

/// Remove every entry of one owner: a profile's token or a tunnel's key.
pub(crate) fn clear_owner(owner_id: &str) -> FrpResult<()> {
    vault_core::engine::remove_owner(VaultModule::Frp, owner_id).map_err(FrpError::from)
}

fn write(
    owner_id: &str,
    label: &str,
    username: Option<&str>,
    field: &str,
    kind: VaultKind,
    value: &str,
) -> FrpResult<()> {
    let input = VaultSetInput {
        id: None,
        module: VaultModule::Frp,
        owner_id: owner_id.to_string(),
        field: field.to_string(),
        kind,
        label: label.to_string(),
        username: username
            .map(str::trim)
            .filter(|value| !value.is_empty())
            .map(str::to_string),
        value: Zeroizing::new(value.to_string()),
    };
    vault_core::engine::set_secret(input).map_err(FrpError::from)
}
