//! Profiles, credentials, host keys and preferences.
//!
//! Persistence lives in `store` (profiles plus the `has_*` flags) and
//! `host_keys`; credentials live in the vault behind `vault_secrets`. These
//! functions only validate arguments and forward.

use crate::error::{ServerError, ServerResult};
use crate::models::{
    AuthKind, HostKeyRecord, SecretKind, ServerPrefs, ServerProfile, ServerProfileInput,
    ServerProfilesView,
};
use crate::ssh::auth::PRIVATE_KEY_MAX_BYTES;
use crate::store::Store;
use crate::{host_keys, legacy_secrets, vault_secrets, ServerState};

/// Boundary violations, tagged so the UI can distinguish them from real
/// internal failures. There is no dedicated error code for them yet.
fn invalid(message: &'static str) -> ServerError {
    ServerError::internal(message).with_detail(serde_json::json!({ "code": "invalid-input" }))
}

fn require_id(id: &str) -> ServerResult<&str> {
    let trimmed = id.trim();
    if trimmed.is_empty() {
        return Err(invalid("The profile id is required."));
    }
    Ok(trimmed)
}

fn validate_input(input: &ServerProfileInput) -> ServerResult<()> {
    if input.name.trim().is_empty() {
        return Err(invalid("The profile name is required."));
    }
    if input.host.trim().is_empty() {
        return Err(invalid("The host is required."));
    }
    if input.username.trim().is_empty() {
        return Err(invalid("The user name is required."));
    }
    if input.port == 0 {
        return Err(invalid("The port must be between 1 and 65535."));
    }
    if input.auth_kind == AuthKind::PrivateKey {
        // An update may leave the key out and keep the one already in the
        // vault; only a key that is being written is size-checked here.
        if let Some(key) = input.private_key.as_deref().filter(|key| !key.is_empty()) {
            if key.len() as u64 > PRIVATE_KEY_MAX_BYTES {
                return Err(invalid("The private key is too large."));
            }
        }
    }
    Ok(())
}

/// One-shot migration of a v1 data directory into the vault: the plaintext
/// fields and key files of `servers.json` first, then the keychain entries.
///
/// Runs only while `servers.json` carries an old version. A profile whose read
/// fails keeps the file unversioned, so the next `server_profiles_list` retries;
/// the profile list itself still loads. No secret is ever logged.
async fn migrate_legacy(store: &Store) -> ServerResult<()> {
    let report = match crate::migrate::migrate_in(store) {
        Ok(report) => report,
        Err(error) => {
            // A locked vault retries on the next list; the list itself must
            // still load, because the unlock dialog is a child of it.
            log::warn!("server_plaintext_migration_failed error={error}");
            return Ok(());
        }
    };
    if !report.errors.is_empty() {
        for error in &report.errors {
            log::warn!("server_plaintext_migration_incomplete error={error}");
        }
        return Ok(());
    }
    migrate_legacy_keychain(store).await
}

/// Move the v1 keychain entries into the vault, then drop them.
///
/// An entry that already exists in the vault (for example one the plaintext
/// pass just wrote) is left alone.
async fn migrate_legacy_keychain(store: &Store) -> ServerResult<()> {
    let mut failed = false;

    for profile in store.profiles()? {
        let mut profile_failed = false;

        for kind in [SecretKind::Password, SecretKind::Passphrase] {
            let field = vault_secrets::field(kind);
            match vault_secrets::read(&profile.id, field) {
                Ok(Some(_)) => continue,
                Ok(None) => {}
                Err(error) => {
                    log::error!(
                        "server_legacy_secret_vault_read_failed profile={} kind={field} error={error}",
                        profile.id
                    );
                    profile_failed = true;
                    continue;
                }
            }

            match legacy_secrets::get(&profile.id, kind).await {
                Ok(Some(value)) => {
                    if let Err(error) = store.set_secret(&profile.id, kind, &value) {
                        log::error!(
                            "server_legacy_secret_save_failed profile={} kind={field} error={error}",
                            profile.id
                        );
                        profile_failed = true;
                    }
                }
                Ok(None) => {}
                Err(error) => {
                    log::error!(
                        "server_legacy_secret_read_failed profile={} kind={field} error={error}",
                        profile.id
                    );
                    profile_failed = true;
                }
            }
        }

        if profile_failed {
            failed = true;
        } else if let Err(error) = legacy_secrets::clear_profile(&profile.id).await {
            // The values are in the vault now; a stale entry only wastes a slot.
            log::warn!(
                "server_legacy_secret_clear_failed profile={} error={error}",
                profile.id
            );
        }
    }

    if failed {
        return Ok(());
    }
    store.mark_migrated()
}

pub(crate) async fn list(_state: &ServerState) -> ServerResult<ServerProfilesView> {
    let store = Store::open()?;
    if store.needs_secret_migration() {
        if let Err(error) = migrate_legacy(&store).await {
            log::warn!("server_legacy_secret_migration_failed error={error}");
        }
    }
    store.snapshot()
}

pub(crate) async fn create(
    _state: &ServerState,
    input: ServerProfileInput,
) -> ServerResult<ServerProfile> {
    validate_input(&input)?;
    Store::open()?.create(&input)
}

pub(crate) async fn update(
    _state: &ServerState,
    id: &str,
    input: ServerProfileInput,
) -> ServerResult<ServerProfile> {
    let id = require_id(id)?;
    validate_input(&input)?;
    Store::open()?.update(id, &input)
}

/// Delete a profile and everything attached to it: the vault entries (cleared
/// by the store), the host key record and any keychain entry left over from the
/// v1 format.
pub(crate) async fn delete(state: &ServerState, id: &str) -> ServerResult<()> {
    let id = require_id(id)?;

    state.connections.close_profile(id).await?;
    if let Err(error) = state.connections.forwards().remove_for_profile(id).await {
        log::warn!(
            "server_profile_forwards_cleanup_failed profile={id} error={}",
            error.message
        );
    }
    if !Store::open()?.delete(id)? {
        return Err(ServerError::not_found(id));
    }

    // The profile is already gone; cleanup failures must not resurrect it.
    if let Err(error) = legacy_secrets::clear_profile(id).await {
        log::warn!("server_profile_legacy_secrets_clear_failed profile={id} error={error}");
    }
    if let Err(error) = host_keys::forget(id) {
        log::warn!("server_profile_host_key_forget_failed profile={id} error={error}");
    }
    log::info!("server_profile_deleted profile={id}");
    Ok(())
}

pub(crate) async fn reorder(_state: &ServerState, ids: Vec<String>) -> ServerResult<()> {
    Store::open()?.reorder(&ids)
}

pub(crate) async fn secret_set(
    _state: &ServerState,
    profile_id: &str,
    kind: SecretKind,
    value: &str,
) -> ServerResult<()> {
    let profile_id = require_id(profile_id)?;
    Store::open()?.set_secret(profile_id, kind, value)
}

pub(crate) async fn secret_clear(
    _state: &ServerState,
    profile_id: &str,
    kind: SecretKind,
) -> ServerResult<()> {
    let profile_id = require_id(profile_id)?;
    Store::open()?.clear_secret(profile_id, kind)
}

pub(crate) async fn host_key_get(
    _state: &ServerState,
    profile_id: &str,
) -> ServerResult<Option<HostKeyRecord>> {
    let profile_id = require_id(profile_id)?;
    host_keys::get(profile_id)
}

pub(crate) async fn host_key_forget(_state: &ServerState, profile_id: &str) -> ServerResult<()> {
    let profile_id = require_id(profile_id)?;
    host_keys::forget(profile_id)
}

pub(crate) async fn host_key_trust_pending(
    _state: &ServerState,
    profile_id: &str,
    fingerprint: &str,
) -> ServerResult<()> {
    let profile_id = require_id(profile_id)?;
    let fingerprint = fingerprint.trim();
    if fingerprint.is_empty() {
        return Err(invalid("The fingerprint is required."));
    }
    host_keys::trust_pending(profile_id, fingerprint)
}

pub(crate) async fn prefs_get(_state: &ServerState) -> ServerResult<ServerPrefs> {
    Store::open()?.prefs()
}

pub(crate) async fn prefs_set(
    _state: &ServerState,
    prefs: ServerPrefs,
) -> ServerResult<ServerPrefs> {
    Store::open()?.set_prefs(&prefs)
}
