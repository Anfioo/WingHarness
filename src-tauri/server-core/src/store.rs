//! Persistence for server profiles and preferences (`servers.json`).
//!
//! Every write goes through `servers.json.tmp` plus a rename, so a crash can
//! never leave a half-written profile list behind. A file that cannot be
//! parsed is moved aside as `servers.json.bak-<unix timestamp>` and the caller
//! gets the defaults, so the feature starts clean instead of writing over
//! whatever the user had.
//!
//! Credentials are not part of this file any more: they live in the credential
//! vault and the profiles carry `has_*` flags only. `version` records whether
//! the one-shot v1 keychain migration has run: a file read as version 1 still
//! has to pull its secrets out of the OS keychain.

use std::collections::HashMap;
use std::io::Write as _;
use std::path::PathBuf;
use std::sync::Mutex; // std Mutex: every operation here is synchronous file IO.

use serde::{Deserialize, Serialize};
use zeroize::Zeroizing;

use crate::error::{ServerError, ServerResult};
use crate::models::{
    AuthKind, SecretKind, ServerPrefs, ServerProfile, ServerProfileInput, ServerProfilesView,
};
use crate::paths;
use crate::vault_secrets::{self, Owner};

const VERSION: u32 = 2;
const SERVERS_FILE: &str = "servers.json";
/// Terminal type used when a profile does not name one.
pub(crate) const DEFAULT_TERMINAL_TYPE: &str = "xterm-256color";
/// Accent colour used when a profile does not name one.
pub(crate) const DEFAULT_COLOR: &str = "#4f8cff";
const DEFAULT_PORT: u16 = 22;
const MAX_CONCURRENT_TRANSFERS: u32 = 10;

/// Serialises the read-modify-write cycle of every JSON file in the data
/// directory, so two commands cannot lose each other's write.
static WRITE_LOCK: Mutex<()> = Mutex::new(());

/// Seconds since the Unix epoch; every timestamp in this feature uses it.
pub(crate) fn unix_now() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|elapsed| elapsed.as_secs() as i64)
        .unwrap_or(0)
}

/// The on-disk shape of `servers.json` (§5.1 of the plan).
///
/// Parsed tolerantly: a profile row that no longer matches the schema is
/// dropped with a warning instead of taking the whole file down.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ServersFile {
    version: u32,
    #[serde(default)]
    profiles: Vec<ServerProfile>,
    #[serde(default)]
    prefs: ServerPrefs,
}

impl Default for ServersFile {
    fn default() -> Self {
        Self {
            version: VERSION,
            profiles: Vec::new(),
            prefs: ServerPrefs::default(),
        }
    }
}

/// One profile store rooted at the server data directory.
///
/// The root is a field (not a global) so the unit tests can point it at a
/// scratch directory; production code always goes through `Store::open`.
#[derive(Debug)]
pub(crate) struct Store {
    root: PathBuf,
}

impl Store {
    /// The store of the running app.
    pub(crate) fn open() -> ServerResult<Self> {
        Ok(Self {
            root: paths::dir()?.clone(),
        })
    }

    #[cfg(test)]
    pub(crate) fn at(root: PathBuf) -> Self {
        Self { root }
    }

    fn path(&self) -> PathBuf {
        self.root.join(SERVERS_FILE)
    }

    fn temp_path(&self) -> PathBuf {
        self.root.join(format!("{SERVERS_FILE}.tmp"))
    }

    /// Profiles and preferences in one read, for `server_profiles_list`.
    pub(crate) fn snapshot(&self) -> ServerResult<ServerProfilesView> {
        let file = self.read();
        Ok(ServerProfilesView {
            profiles: file.profiles,
            prefs: file.prefs,
        })
    }

    pub(crate) fn profiles(&self) -> ServerResult<Vec<ServerProfile>> {
        Ok(self.read().profiles)
    }

    pub(crate) fn profile(&self, id: &str) -> ServerResult<Option<ServerProfile>> {
        Ok(self.read().profiles.into_iter().find(|p| p.id == id))
    }

    /// Create a profile and its vault entries.
    ///
    /// The vault is written first and the file second, so a failing credential
    /// write leaves `servers.json` untouched. A new profile is the only owner
    /// of its fresh id, so a partial failure removes whatever was written.
    pub(crate) fn create(&self, input: &ServerProfileInput) -> ServerResult<ServerProfile> {
        let now = unix_now();
        let mut profile = normalize_profile(ServerProfile {
            id: uuid::Uuid::new_v4().to_string(),
            name: input.name.clone(),
            host: input.host.clone(),
            port: input.port,
            username: input.username.clone(),
            auth_kind: input.auth_kind,
            has_private_key: false,
            has_password: false,
            has_passphrase: false,
            terminal_type: input.terminal_type.clone().unwrap_or_default(),
            note: input.note.clone().unwrap_or_default(),
            color: input.color.clone().unwrap_or_default(),
            created_at: now,
            updated_at: now,
            last_connected_at: None,
        });
        let owner = Owner {
            id: &profile.id,
            label: &profile.name,
            username: &profile.username,
        };

        let mut writes = Self::requested_secrets(input);
        let copied = self.copy_from_source(input, &writes)?;
        writes.extend(copied);

        profile.has_private_key = writes
            .iter()
            .any(|(field, _)| *field == vault_secrets::PRIVATE_KEY);
        profile.has_password = writes
            .iter()
            .any(|(field, _)| *field == vault_secrets::PASSWORD);
        profile.has_passphrase = writes
            .iter()
            .any(|(field, _)| *field == vault_secrets::PASSPHRASE);
        require_private_key(profile.auth_kind, profile.has_private_key)?;

        for (field, value) in &writes {
            if let Err(error) = vault_secrets::write(&owner, field, value) {
                let _ = vault_secrets::clear_owner(&profile.id);
                return Err(error);
            }
        }

        let stored = profile.clone();
        self.mutate(|file| {
            file.profiles.push(stored.clone());
            Ok(())
        })
        .map_err(|error| {
            // The profile never reached the file; its entries must not outlive it.
            let _ = vault_secrets::clear_owner(&profile.id);
            error
        })?;
        Ok(profile)
    }

    /// Update a profile and the vault entries its input names.
    ///
    /// `None` keeps a credential, an empty string clears it and a value replaces
    /// it. The new state is validated before anything is written.
    pub(crate) fn update(
        &self,
        id: &str,
        input: &ServerProfileInput,
    ) -> ServerResult<ServerProfile> {
        let existing = self
            .profile(id)?
            .ok_or_else(|| ServerError::not_found(id))?;
        let owner = Owner {
            id,
            label: input.name.trim(),
            username: input.username.trim(),
        };

        let changes = [
            (vault_secrets::PRIVATE_KEY, input.private_key.as_deref()),
            (vault_secrets::PASSWORD, input.password.as_deref()),
            (vault_secrets::PASSPHRASE, input.passphrase.as_deref()),
        ];
        let mut has_private_key = existing.has_private_key;
        let mut has_password = existing.has_password;
        let mut has_passphrase = existing.has_passphrase;
        for (field, value) in changes {
            let Some(value) = value else { continue };
            let present = !value.is_empty();
            match field {
                vault_secrets::PRIVATE_KEY => has_private_key = present,
                vault_secrets::PASSWORD => has_password = present,
                _ => has_passphrase = present,
            }
        }
        require_private_key(input.auth_kind, has_private_key)?;

        for (field, value) in changes {
            let Some(value) = value else { continue };
            if value.is_empty() {
                vault_secrets::clear(&owner, field)?;
            } else {
                vault_secrets::write(&owner, field, value)?;
            }
        }

        self.mutate(|file| {
            let index = file
                .profiles
                .iter()
                .position(|profile| profile.id == id)
                .ok_or_else(|| ServerError::not_found(id))?;
            let profile = normalize_profile(ServerProfile {
                id: id.to_string(),
                name: input.name.clone(),
                host: input.host.clone(),
                port: input.port,
                username: input.username.clone(),
                auth_kind: input.auth_kind,
                has_private_key,
                has_password,
                has_passphrase,
                terminal_type: input.terminal_type.clone().unwrap_or_default(),
                note: input.note.clone().unwrap_or_default(),
                color: input.color.clone().unwrap_or_default(),
                created_at: existing.created_at,
                updated_at: unix_now(),
                last_connected_at: existing.last_connected_at,
            });
            file.profiles[index] = profile.clone();
            Ok(profile)
        })
    }

    /// The vault entries requested by a create input, in a fixed order.
    fn requested_secrets(input: &ServerProfileInput) -> Vec<(&'static str, Zeroizing<String>)> {
        [
            (vault_secrets::PRIVATE_KEY, &input.private_key),
            (vault_secrets::PASSWORD, &input.password),
            (vault_secrets::PASSPHRASE, &input.passphrase),
        ]
        .into_iter()
        .filter_map(|(field, value)| {
            value
                .as_deref()
                .filter(|value| !value.is_empty())
                .map(|value| (field, Zeroizing::new(value.to_string())))
        })
        .collect()
    }

    /// Entries `copy_secrets_from` contributes; fields the input already covers
    /// and fields the source does not hold are skipped.
    fn copy_from_source(
        &self,
        input: &ServerProfileInput,
        requested: &[(&'static str, Zeroizing<String>)],
    ) -> ServerResult<Vec<(&'static str, Zeroizing<String>)>> {
        let Some(source) = input
            .copy_secrets_from
            .as_deref()
            .map(str::trim)
            .filter(|source| !source.is_empty())
        else {
            return Ok(Vec::new());
        };
        if self.profile(source)?.is_none() {
            return Err(ServerError::not_found(source));
        }

        let mut copied = Vec::new();
        for field in vault_secrets::FIELDS {
            if requested.iter().any(|(name, _)| *name == field) {
                continue;
            }
            if let Some(value) = vault_secrets::read(source, field)? {
                copied.push((field, value));
            }
        }
        Ok(copied)
    }

    /// Remove one profile and its vault entries; `Ok(false)` means it was
    /// already gone.
    ///
    /// The vault is cleared first so a locked vault leaves the profile in
    /// place: the caller can unlock and retry, and no entry is orphaned.
    pub(crate) fn delete(&self, id: &str) -> ServerResult<bool> {
        vault_secrets::clear_owner(id)?;
        self.mutate(|file| {
            let before = file.profiles.len();
            file.profiles.retain(|profile| profile.id != id);
            Ok(file.profiles.len() != before)
        })
    }

    /// Reorder the list to match `ids`. Unknown ids are ignored and profiles
    /// missing from `ids` keep their previous order at the end.
    pub(crate) fn reorder(&self, ids: &[String]) -> ServerResult<()> {
        self.mutate(|file| {
            let mut remaining: HashMap<String, ServerProfile> = std::mem::take(&mut file.profiles)
                .into_iter()
                .map(|profile| (profile.id.clone(), profile))
                .collect();
            let mut ordered = Vec::with_capacity(remaining.len());
            for id in ids {
                if let Some(profile) = remaining.remove(id) {
                    ordered.push(profile);
                }
            }
            let mut rest: Vec<ServerProfile> = remaining.into_values().collect();
            rest.sort_by(|left, right| {
                left.created_at
                    .cmp(&right.created_at)
                    .then_with(|| left.id.cmp(&right.id))
            });
            ordered.extend(rest);
            file.profiles = ordered;
            Ok(())
        })
    }

    /// Remember when a profile was last connected to.
    pub(crate) fn touch_connected(&self, id: &str, at: i64) -> ServerResult<()> {
        self.mutate(|file| {
            if let Some(profile) = file.profiles.iter_mut().find(|profile| profile.id == id) {
                profile.last_connected_at = Some(at);
                profile.updated_at = at;
            }
            Ok(())
        })
    }

    /// Whether `servers.json` predates the plaintext-credential format, so the
    /// one-shot keychain migration still has to run.
    pub(crate) fn needs_secret_migration(&self) -> bool {
        self.read().version < VERSION
    }

    /// Write one credential into the vault and record its flag. An empty value
    /// clears the entry instead of storing a blank credential.
    pub(crate) fn set_secret(&self, id: &str, kind: SecretKind, value: &str) -> ServerResult<()> {
        let profile = self
            .profile(id)?
            .ok_or_else(|| ServerError::not_found(id))?;
        let owner = Owner {
            id,
            label: &profile.name,
            username: &profile.username,
        };
        let field = vault_secrets::field(kind);
        let present = !value.is_empty();
        if present {
            vault_secrets::write(&owner, field, value)?;
        } else {
            vault_secrets::clear(&owner, field)?;
        }
        self.set_secret_flag(id, kind, present)
    }

    pub(crate) fn clear_secret(&self, id: &str, kind: SecretKind) -> ServerResult<()> {
        let profile = self
            .profile(id)?
            .ok_or_else(|| ServerError::not_found(id))?;
        let owner = Owner {
            id,
            label: &profile.name,
            username: &profile.username,
        };
        vault_secrets::clear(&owner, vault_secrets::field(kind))?;
        self.set_secret_flag(id, kind, false)
    }

    fn set_secret_flag(&self, id: &str, kind: SecretKind, present: bool) -> ServerResult<()> {
        self.mutate(|file| {
            let profile = file
                .profiles
                .iter_mut()
                .find(|profile| profile.id == id)
                .ok_or_else(|| ServerError::not_found(id))?;
            match kind {
                SecretKind::Password => profile.has_password = present,
                SecretKind::Passphrase => profile.has_passphrase = present,
            }
            profile.updated_at = unix_now();
            Ok(())
        })
    }

    /// Record that the legacy keychain migration finished for every profile.
    pub(crate) fn mark_migrated(&self) -> ServerResult<()> {
        self.mutate(|file| {
            file.version = VERSION;
            Ok(())
        })
    }

    /// The file as it is on disk, including the fields the current schema
    /// ignores. The one-shot plaintext migration reads them from here.
    pub(crate) fn raw(&self) -> Option<serde_json::Value> {
        let bytes = std::fs::read(self.path()).ok()?;
        serde_json::from_slice(&bytes).ok()
    }

    /// Recompute every `has_*` flag from the vault.
    ///
    /// The rewrite is what drops the plaintext fields older files carried: the
    /// parsed profile has no place for them, so they are gone once written. The
    /// file version is left alone; only the v1 keychain migration marks it.
    pub(crate) fn sync_secret_flags(&self) -> ServerResult<()> {
        let mut state: HashMap<String, (bool, bool, bool)> = HashMap::new();
        for profile in self.profiles()? {
            let mut flags = (false, false, false);
            for field in vault_secrets::FIELDS {
                let present = vault_secrets::read(&profile.id, field)?.is_some();
                match field {
                    vault_secrets::PRIVATE_KEY => flags.0 = present,
                    vault_secrets::PASSWORD => flags.1 = present,
                    _ => flags.2 = present,
                }
            }
            state.insert(profile.id, flags);
        }
        self.mutate(|file| {
            for profile in &mut file.profiles {
                if let Some((private_key, password, passphrase)) = state.get(&profile.id) {
                    profile.has_private_key = *private_key;
                    profile.has_password = *password;
                    profile.has_passphrase = *passphrase;
                }
            }
            Ok(())
        })
    }

    pub(crate) fn prefs(&self) -> ServerResult<ServerPrefs> {
        Ok(self.read().prefs)
    }

    /// Write preferences. `ServerPrefs` is the whitelist: nothing outside it
    /// can reach the file, and out-of-range values are clamped.
    pub(crate) fn set_prefs(&self, prefs: &ServerPrefs) -> ServerResult<ServerPrefs> {
        let prefs = sanitize_prefs(prefs.clone());
        self.mutate(|file| {
            file.prefs = prefs.clone();
            Ok(prefs.clone())
        })
    }

    fn mutate<T>(
        &self,
        apply: impl FnOnce(&mut ServersFile) -> ServerResult<T>,
    ) -> ServerResult<T> {
        let _guard = WRITE_LOCK
            .lock()
            .map_err(|_| ServerError::internal("The server store is unavailable."))?;
        let mut file = self.read();
        let value = apply(&mut file)?;
        self.write(&file)?;
        Ok(value)
    }

    /// Read the file, falling back to defaults when it is missing or broken.
    fn read(&self) -> ServersFile {
        let path = self.path();
        let bytes = match std::fs::read(&path) {
            Ok(bytes) => bytes,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                return ServersFile::default()
            }
            Err(error) => {
                log::warn!(
                    "server_store_read_failed path={} error={error}",
                    path.display()
                );
                return ServersFile::default();
            }
        };

        let value: serde_json::Value = match serde_json::from_slice(&bytes) {
            Ok(value) => value,
            Err(error) => {
                log::warn!(
                    "server_store_parse_failed path={} error={error}",
                    path.display()
                );
                backup(&path, SERVERS_FILE);
                return ServersFile::default();
            }
        };

        ServersFile::from_value(&value)
    }

    fn write(&self, file: &ServersFile) -> ServerResult<()> {
        let bytes = serde_json::to_vec_pretty(file).map_err(|error| {
            log::warn!("server_store_encode_failed error={error}");
            ServerError::internal("The server profiles could not be saved.")
        })?;

        if let Err(error) = std::fs::create_dir_all(&self.root) {
            log::warn!(
                "server_store_dir_create_failed path={} error={error}",
                self.root.display()
            );
            return Err(ServerError::internal(
                "The server data directory could not be created.",
            ));
        }

        let temp = self.temp_path();
        let written = (|| -> std::io::Result<()> {
            let mut handle = std::fs::File::create(&temp)?;
            handle.write_all(&bytes)?;
            handle.sync_all()
        })();
        if let Err(error) = written {
            log::warn!(
                "server_store_write_failed path={} error={error}",
                temp.display()
            );
            let _ = std::fs::remove_file(&temp);
            return Err(ServerError::internal(
                "The server profiles could not be saved.",
            ));
        }

        if let Err(error) = std::fs::rename(&temp, self.path()) {
            log::warn!("server_store_rename_failed error={error}");
            let _ = std::fs::remove_file(&temp);
            return Err(ServerError::internal(
                "The server profiles could not be saved.",
            ));
        }
        Ok(())
    }
}

impl ServersFile {
    fn from_value(value: &serde_json::Value) -> Self {
        let mut file = ServersFile::default();
        file.version = value
            .get("version")
            .and_then(serde_json::Value::as_u64)
            .unwrap_or(1) as u32;

        if let Some(prefs) = value.get("prefs") {
            match serde_json::from_value::<ServerPrefs>(prefs.clone()) {
                Ok(prefs) => file.prefs = prefs,
                Err(error) => log::warn!("server_store_prefs_invalid error={error}"),
            }
        }

        if let Some(rows) = value.get("profiles").and_then(|rows| rows.as_array()) {
            for (index, row) in rows.iter().enumerate() {
                match serde_json::from_value::<ServerProfile>(row.clone()) {
                    Ok(profile) if !profile.id.trim().is_empty() => {
                        // Unknown fields, including the plaintext credentials
                        // of older files, are ignored here; `migrate` reads them
                        // and moves them into the vault.
                        file.profiles.push(normalize_profile(profile))
                    }
                    Ok(_) => {
                        log::warn!("server_store_profile_invalid index={index} reason=empty-id")
                    }
                    Err(error) => {
                        log::warn!("server_store_profile_invalid index={index} error={error}")
                    }
                }
            }
        }

        file.prefs = sanitize_prefs(file.prefs);
        file
    }
}

fn normalize_profile(mut profile: ServerProfile) -> ServerProfile {
    profile.name = profile.name.trim().to_string();
    profile.host = profile.host.trim().to_string();
    profile.username = profile.username.trim().to_string();
    profile.note = profile.note.trim().to_string();
    if profile.port == 0 {
        profile.port = DEFAULT_PORT;
    }
    if profile.terminal_type.trim().is_empty() {
        profile.terminal_type = DEFAULT_TERMINAL_TYPE.to_string();
    } else {
        profile.terminal_type = profile.terminal_type.trim().to_string();
    }
    if profile.color.trim().is_empty() {
        profile.color = DEFAULT_COLOR.to_string();
    } else {
        profile.color = profile.color.trim().to_string();
    }
    profile
}

/// Key authentication needs a private key in the vault, whether it came from
/// the input, a copied profile or an earlier save.
fn require_private_key(auth_kind: AuthKind, has_private_key: bool) -> ServerResult<()> {
    if auth_kind == AuthKind::PrivateKey && !has_private_key {
        return Err(
            ServerError::internal("A private key is required for key authentication.")
                .with_detail(serde_json::json!({ "code": "invalid-input" })),
        );
    }
    Ok(())
}

fn sanitize_prefs(mut prefs: ServerPrefs) -> ServerPrefs {
    prefs.local_pane_path = trimmed(prefs.local_pane_path);
    prefs.max_concurrent_transfers = prefs
        .max_concurrent_transfers
        .clamp(1, MAX_CONCURRENT_TRANSFERS);
    prefs
}

fn trimmed(value: Option<String>) -> Option<String> {
    value
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty())
}

/// Move a file that cannot be parsed out of the way, keeping the bytes for
/// support instead of deleting the user's data.
pub(crate) fn backup(path: &std::path::Path, file_name: &str) {
    let target = path.with_file_name(format!("{file_name}.bak-{}", unix_now()));
    if let Err(error) = std::fs::rename(path, &target) {
        log::warn!(
            "server_store_backup_failed from={} to={} error={error}",
            path.display(),
            target.display()
        );
    }
}

/// Write any serialisable value to `path` through `<path>.tmp` + rename.
///
/// Shared with `host_keys` so both files follow the same atomic-write rule.
pub(crate) fn write_json_atomic<T: Serialize>(
    path: &std::path::Path,
    value: &T,
) -> std::io::Result<()> {
    let bytes = serde_json::to_vec_pretty(value)
        .map_err(|error| std::io::Error::new(std::io::ErrorKind::InvalidData, error))?;
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent)?;
    }
    let temp = path.with_extension("json.tmp");
    let result = (|| -> std::io::Result<()> {
        let mut handle = std::fs::File::create(&temp)?;
        handle.write_all(&bytes)?;
        handle.sync_all()
    })();
    if let Err(error) = result {
        let _ = std::fs::remove_file(&temp);
        return Err(error);
    }
    std::fs::rename(&temp, path).map_err(|error| {
        let _ = std::fs::remove_file(&temp);
        error
    })
}

/// Take the process-wide store lock. `host_keys` shares it so a profile
/// delete and a connect cannot interleave their reads and writes.
pub(crate) fn lock_for_write() -> ServerResult<std::sync::MutexGuard<'static, ()>> {
    WRITE_LOCK
        .lock()
        .map_err(|_| ServerError::internal("The server store is unavailable."))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::error::ServerErrorCode;
    use crate::models::AuthKind;

    struct Scratch(PathBuf);

    impl Scratch {
        fn new(label: &str) -> Self {
            let root = std::env::temp_dir().join(format!(
                "server-core-store-{label}-{}",
                uuid::Uuid::new_v4()
            ));
            std::fs::create_dir_all(&root).expect("scratch directory");
            Self(root)
        }

        fn store(&self) -> Store {
            Store::at(self.0.clone())
        }

        fn text(&self) -> String {
            std::fs::read_to_string(self.0.join(SERVERS_FILE)).expect("read servers.json")
        }
    }

    impl Drop for Scratch {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    /// Run a test body against an isolated vault engine whose files live in
    /// their own scratch directory.
    fn with_vault<R>(label: &str, run: impl FnOnce() -> R) -> R {
        let vault_dir = std::env::temp_dir().join(format!(
            "server-core-store-vault-{label}-{}",
            uuid::Uuid::new_v4()
        ));
        std::fs::create_dir_all(&vault_dir).expect("vault directory");
        let outcome = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            vault_core::engine::test_support::with_engine(vault_dir.clone(), "test-password", run)
        }));
        let _ = std::fs::remove_dir_all(&vault_dir);
        match outcome {
            Ok(value) => value,
            Err(payload) => std::panic::resume_unwind(payload),
        }
    }

    fn input(name: &str) -> ServerProfileInput {
        ServerProfileInput {
            name: name.to_string(),
            host: "10.0.0.12".to_string(),
            port: 22,
            username: "root".to_string(),
            auth_kind: AuthKind::Password,
            private_key: None,
            password: None,
            passphrase: None,
            copy_secrets_from: None,
            terminal_type: None,
            note: None,
            color: None,
        }
    }

    #[test]
    fn first_start_returns_defaults() {
        let scratch = Scratch::new("first-start");
        let store = scratch.store();
        let snapshot = store.snapshot().expect("snapshot");
        assert!(snapshot.profiles.is_empty());
        assert_eq!(snapshot.prefs.max_concurrent_transfers, 3);
        assert!(!snapshot.prefs.show_hidden_local);
        assert_eq!(
            snapshot.prefs.conflict_policy,
            crate::models::ConflictPolicy::Ask
        );
        assert_eq!(snapshot.prefs.local_pane_path, None);
    }

    #[test]
    fn create_update_delete_round_trip() {
        with_vault("crud", || {
            let scratch = Scratch::new("crud");
            let store = scratch.store();

            let mut create = input("Production");
            create.password = Some("  pass with spaces  ".to_string());
            create.passphrase = Some("key passphrase".to_string());
            create.private_key = Some(
                "-----BEGIN OPENSSH PRIVATE KEY-----\nabc\n-----END OPENSSH PRIVATE KEY-----\n"
                    .to_string(),
            );
            let created = store.create(&create).expect("create");
            assert_eq!(created.name, "Production");
            assert_eq!(created.terminal_type, DEFAULT_TERMINAL_TYPE);
            assert_eq!(created.color, DEFAULT_COLOR);
            assert!(created.has_password);
            assert!(created.has_passphrase);
            assert!(created.has_private_key);
            assert_eq!(store.profiles().expect("list").len(), 1);

            let reloaded = store
                .profile(&created.id)
                .expect("read")
                .expect("profile present");
            assert!(reloaded.has_password);
            assert!(reloaded.has_private_key);
            let password =
                vault_secrets::read(&created.id, vault_secrets::PASSWORD).expect("vault read");
            assert_eq!(
                password.as_deref().map(String::as_str),
                Some("  pass with spaces  ")
            );

            // The file holds the flags and nothing else.
            let text = scratch.text();
            assert!(!text.contains("pass with spaces"));
            assert!(!text.contains("BEGIN OPENSSH PRIVATE KEY"));

            // A form that leaves the credentials out keeps them.
            let mut edited = input("Production Web");
            edited.port = 2222;
            let updated = store.update(&created.id, &edited).expect("update");
            assert_eq!(updated.id, created.id);
            assert_eq!(updated.name, "Production Web");
            assert_eq!(updated.port, 2222);
            assert_eq!(updated.created_at, created.created_at);
            assert!(updated.has_password);
            assert!(updated.has_passphrase);
            assert!(updated.has_private_key);

            // An empty string clears.
            let mut cleared = input("Production Web");
            cleared.port = 2222;
            cleared.password = Some(String::new());
            cleared.passphrase = Some(String::new());
            cleared.private_key = Some(String::new());
            let updated = store.update(&created.id, &cleared).expect("update");
            assert!(!updated.has_password);
            assert!(!updated.has_passphrase);
            assert!(!updated.has_private_key);
            for field in vault_secrets::FIELDS {
                assert!(
                    vault_secrets::read(&created.id, field)
                        .expect("read")
                        .is_none(),
                    "{field} must be gone"
                );
            }

            assert!(store.delete(&created.id).expect("delete"));
            assert!(!store.delete(&created.id).expect("delete again"));
            assert!(store.profiles().expect("list").is_empty());
            assert!(
                vault_secrets::read(&created.id, vault_secrets::PASSWORD)
                    .expect("read")
                    .is_none(),
                "delete must clear the vault entries"
            );
        });
    }

    #[test]
    fn the_list_response_carries_no_secret_value() {
        with_vault("list-json", || {
            let scratch = Scratch::new("list-json");
            let store = scratch.store();

            let mut create = input("Hidden");
            create.password = Some("list-secret-password".to_string());
            create.passphrase = Some("list-secret-passphrase".to_string());
            create.private_key = Some("list-secret-private-key".to_string());
            let created = store.create(&create).expect("create");

            let json = serde_json::to_string(&store.snapshot().expect("snapshot")).expect("json");
            assert!(!json.contains("list-secret"), "{json}");
            assert!(json.contains("\"hasPassword\":true"), "{json}");
            assert!(json.contains("\"hasPassphrase\":true"), "{json}");
            assert!(json.contains("\"hasPrivateKey\":true"), "{json}");
            assert_eq!(
                vault_secrets::read(&created.id, vault_secrets::PRIVATE_KEY)
                    .expect("read")
                    .as_deref()
                    .map(String::as_str),
                Some("list-secret-private-key")
            );
        });
    }

    #[test]
    fn secret_set_and_clear_follow_the_flags() {
        with_vault("secret-set", || {
            let scratch = Scratch::new("secret-set");
            let store = scratch.store();
            let created = store.create(&input("Secrets")).expect("create");
            assert!(!created.has_password);

            store
                .set_secret(&created.id, SecretKind::Password, "pa ss")
                .expect("set");
            assert!(
                store
                    .profile(&created.id)
                    .expect("read")
                    .expect("present")
                    .has_password
            );
            assert_eq!(
                vault_secrets::read(&created.id, vault_secrets::PASSWORD)
                    .expect("read")
                    .as_deref()
                    .map(String::as_str),
                Some("pa ss")
            );

            store
                .clear_secret(&created.id, SecretKind::Password)
                .expect("clear");
            assert!(
                !store
                    .profile(&created.id)
                    .expect("read")
                    .expect("present")
                    .has_password
            );
            assert!(vault_secrets::read(&created.id, vault_secrets::PASSWORD)
                .expect("read")
                .is_none());
        });
    }

    #[test]
    fn copy_secrets_from_duplicates_the_entries() {
        with_vault("copy", || {
            let scratch = Scratch::new("copy");
            let store = scratch.store();
            let mut source = input("Source");
            source.password = Some("source-pass".to_string());
            source.private_key = Some("-----BEGIN KEY-----".to_string());
            let source = store.create(&source).expect("create source");

            let mut copy = input("Copy");
            copy.copy_secrets_from = Some(source.id.clone());
            let copy = store.create(&copy).expect("create copy");
            assert!(copy.has_password);
            assert!(copy.has_private_key);
            assert_eq!(
                vault_secrets::read(&copy.id, vault_secrets::PASSWORD)
                    .expect("read")
                    .as_deref()
                    .map(String::as_str),
                Some("source-pass")
            );
            // The source keeps its own entries.
            assert!(vault_secrets::read(&source.id, vault_secrets::PASSWORD)
                .expect("read")
                .is_some());

            // A value in the input wins over the copied one.
            let mut override_input = input("Override");
            override_input.copy_secrets_from = Some(source.id.clone());
            override_input.password = Some("own-pass".to_string());
            let override_profile = store.create(&override_input).expect("create override");
            assert_eq!(
                vault_secrets::read(&override_profile.id, vault_secrets::PASSWORD)
                    .expect("read")
                    .as_deref()
                    .map(String::as_str),
                Some("own-pass")
            );
        });
    }

    #[test]
    fn a_locked_vault_refuses_to_store_a_secret() {
        // No isolated engine is injected here, so the thread falls back to the
        // process-wide engine, which no test initialises: the vault reports
        // itself locked and the module maps that to `vault-locked`.
        let scratch = Scratch::new("locked");
        let mut create = input("Locked");
        create.password = Some("pw".to_string());
        let error = scratch.store().create(&create).expect_err("must fail");
        assert_eq!(error.code, ServerErrorCode::VaultLocked);
    }

    #[test]
    fn reorder_follows_given_ids() {
        let scratch = Scratch::new("reorder");
        let store = scratch.store();
        let first = store.create(&input("one")).expect("create");
        let second = store.create(&input("two")).expect("create");
        let third = store.create(&input("three")).expect("create");

        store
            .reorder(&[third.id.clone(), first.id.clone(), second.id.clone()])
            .expect("reorder");
        let ids: Vec<String> = store
            .profiles()
            .expect("list")
            .into_iter()
            .map(|profile| profile.id)
            .collect();
        assert_eq!(
            ids,
            vec![third.id.clone(), first.id.clone(), second.id.clone()]
        );

        // Unknown ids are ignored, missing ones keep their order at the end.
        store
            .reorder(&["missing".to_string(), second.id.clone()])
            .expect("reorder partial");
        let ids: Vec<String> = store
            .profiles()
            .expect("list")
            .into_iter()
            .map(|profile| profile.id)
            .collect();
        assert_eq!(ids.len(), 3);
        assert_eq!(ids[0], second.id);
    }

    #[test]
    fn corrupted_file_is_backed_up_and_reset() {
        let scratch = Scratch::new("corrupt");
        std::fs::write(scratch.0.join(SERVERS_FILE), b"{ not json").expect("write");
        let store = scratch.store();

        assert!(store.profiles().expect("list").is_empty());
        let backups: Vec<_> = std::fs::read_dir(&scratch.0)
            .expect("read dir")
            .filter_map(|entry| entry.ok())
            .filter(|entry| {
                entry
                    .file_name()
                    .to_string_lossy()
                    .starts_with("servers.json.bak-")
            })
            .collect();
        assert_eq!(backups.len(), 1, "the broken file must be preserved");
        assert!(!scratch.0.join(SERVERS_FILE).exists());
    }

    #[test]
    fn invalid_rows_are_skipped() {
        let scratch = Scratch::new("partial");
        let json = serde_json::json!({
            "version": 1,
            "profiles": [
                { "id": "keep", "name": "ok", "host": "h", "port": 22, "username": "u",
                  "authKind": "password", "privateKey": null, "password": null,
                  "passphrase": null,
                  "terminalType": "xterm-256color", "note": "", "color": "#fff",
                  "createdAt": 1, "updatedAt": 1, "lastConnectedAt": null },
                { "id": "broken" },
                "not an object"
            ],
            "prefs": { "localPanePath": null, "showHiddenLocal": true,
                       "showHiddenRemote": false, "conflictPolicy": "ask",
                       "maxConcurrentTransfers": 99 }
        });
        std::fs::write(
            scratch.0.join(SERVERS_FILE),
            serde_json::to_vec(&json).expect("encode"),
        )
        .expect("write");

        let snapshot = scratch.store().snapshot().expect("snapshot");
        assert_eq!(snapshot.profiles.len(), 1);
        assert_eq!(snapshot.profiles[0].id, "keep");
        assert!(snapshot.prefs.show_hidden_local);
        assert_eq!(
            snapshot.prefs.max_concurrent_transfers,
            MAX_CONCURRENT_TRANSFERS
        );
    }

    #[test]
    fn write_leaves_no_temp_file() {
        let scratch = Scratch::new("tmp");
        let store = scratch.store();
        store.create(&input("one")).expect("create");
        store.set_prefs(&ServerPrefs::default()).expect("prefs");

        assert!(scratch.0.join(SERVERS_FILE).exists());
        assert!(!scratch.0.join(format!("{SERVERS_FILE}.tmp")).exists());
        let leftovers: Vec<_> = std::fs::read_dir(&scratch.0)
            .expect("read dir")
            .filter_map(|entry| entry.ok())
            .filter(|entry| entry.file_name().to_string_lossy().ends_with(".tmp"))
            .collect();
        assert!(leftovers.is_empty());
    }

    #[test]
    fn prefs_are_clamped_and_trimmed() {
        let scratch = Scratch::new("prefs");
        let store = scratch.store();
        let prefs = ServerPrefs {
            local_pane_path: Some("   ".to_string()),
            show_hidden_local: true,
            show_hidden_remote: false,
            conflict_policy: crate::models::ConflictPolicy::Overwrite,
            max_concurrent_transfers: 0,
        };
        let saved = store.set_prefs(&prefs).expect("set prefs");
        assert_eq!(saved.local_pane_path, None);
        assert_eq!(saved.max_concurrent_transfers, 1);

        let loaded = store.prefs().expect("get prefs");
        assert_eq!(
            loaded.conflict_policy,
            crate::models::ConflictPolicy::Overwrite
        );
        assert!(loaded.show_hidden_local);
    }
}
