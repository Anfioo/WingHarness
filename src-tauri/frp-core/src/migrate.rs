//! One-shot migration of the plaintext credentials of older `frp.json` files
//! into the credential vault.
//!
//! The current schema ignores a profile's `token` and never keeps a tunnel's
//! `secretKey`, so the only place those values still exist is the raw JSON. The
//! migration reads them from there, writes the vault, reads the entries back,
//! and only then rewrites the file with the `has*` flags set.
//!
//! The migration is idempotent: an entry that already exists in the vault is
//! counted as skipped, so a retry after a partial run only moves what is left.

use std::path::Path;

use serde_json::Value;

use vault_core::models::{ModuleMigration, ModuleScan, VaultModule};

use crate::error::{FrpError, FrpResult};
use crate::models::TunnelOptions;
use crate::paths;
use crate::{secrets, store};

/// One plaintext credential still present in `frp.json`.
enum LegacyEntry {
    Token {
        profile_id: String,
        name: String,
        server_addr: String,
        value: String,
    },
    SecretKey {
        tunnel_id: String,
        name: String,
        profile_name: String,
        value: String,
    },
}

/// Count the plaintext credentials `frp.json` still holds.
pub fn scan() -> FrpResult<ModuleScan> {
    scan_in(&paths::dir()?)
}

/// Move every plaintext credential of `frp.json` into the vault.
pub fn migrate_to_vault() -> FrpResult<ModuleMigration> {
    migrate_in(&paths::dir()?)
}

pub(crate) fn scan_in(root: &Path) -> FrpResult<ModuleScan> {
    let count = legacy_entries(root)?.len() as u32;
    Ok(ModuleScan {
        module: VaultModule::Frp,
        count,
    })
}

pub(crate) fn migrate_in(root: &Path) -> FrpResult<ModuleMigration> {
    let mut report = ModuleMigration {
        module: VaultModule::Frp,
        found: 0,
        migrated: 0,
        skipped: 0,
        errors: Vec::new(),
    };
    let entries = legacy_entries(root)?;
    if entries.is_empty() {
        return Ok(report);
    }
    let mut workspace = store::load_at(root)?;

    for entry in entries {
        report.found += 1;
        match entry {
            LegacyEntry::Token {
                profile_id,
                name,
                server_addr,
                value,
            } => {
                let written = move_secret(
                    &profile_id,
                    &name,
                    Some(&server_addr),
                    secrets::TOKEN,
                    &value,
                )?;
                count(&mut report, written);
                if let Some(profile) = workspace
                    .profiles
                    .iter_mut()
                    .find(|profile| profile.id == profile_id)
                {
                    profile.has_token = true;
                }
            }
            LegacyEntry::SecretKey {
                tunnel_id,
                name,
                profile_name,
                value,
            } => {
                let written = move_secret(
                    &tunnel_id,
                    &name,
                    Some(&profile_name),
                    secrets::SECRET_KEY,
                    &value,
                )?;
                count(&mut report, written);
                if let Some(tunnel) = workspace
                    .tunnels
                    .iter_mut()
                    .find(|tunnel| tunnel.id == tunnel_id)
                {
                    tunnel.has_secret_key = true;
                    if let TunnelOptions::Secret { secret_key, .. } = &mut tunnel.options {
                        secret_key.clear();
                    }
                }
            }
        }
    }

    // The rewrite drops the plaintext the parsed workspace already scrubbed,
    // and only happens once every credential made it into the vault.
    if report.errors.is_empty() {
        store::save_at(root, &workspace)?;
    }
    Ok(report)
}

/// Write one credential unless the vault already holds it; `true` means this
/// run wrote it and `false` means it was already there. A locked vault
/// propagates as `vault-locked` so the caller can ask for the password.
fn move_secret(
    owner_id: &str,
    label: &str,
    username: Option<&str>,
    field: &str,
    value: &str,
) -> FrpResult<bool> {
    let existing = vault_core::engine::secret(VaultModule::Frp, owner_id, field)?;
    if existing.is_some() {
        return Ok(false);
    }
    let input = vault_core::models::VaultSetInput {
        id: None,
        module: VaultModule::Frp,
        owner_id: owner_id.to_string(),
        field: field.to_string(),
        kind: kind(field),
        label: label.to_string(),
        username: username
            .map(str::trim)
            .filter(|value| !value.is_empty())
            .map(str::to_string),
        value: zeroize::Zeroizing::new(value.to_string()),
    };
    vault_core::engine::set_secret(input)?;
    let stored = vault_core::engine::secret(VaultModule::Frp, owner_id, field)?;
    match stored {
        Some(stored) if stored.as_str() == value => Ok(true),
        _ => {
            log::warn!("frp_migrate_read_back_failed owner={owner_id} field={field}");
            Err(FrpError::internal(
                "The migrated credential could not be read back.",
            ))
        }
    }
}

fn kind(field: &str) -> vault_core::models::VaultKind {
    if field == secrets::SECRET_KEY {
        vault_core::models::VaultKind::SecretKey
    } else {
        vault_core::models::VaultKind::Token
    }
}

fn count(report: &mut ModuleMigration, written: bool) {
    if written {
        report.migrated += 1;
    } else {
        report.skipped += 1;
    }
}

/// Everything still plaintext in the raw file. A token and a secret key are
/// separate credentials; tunnels without one are ignored.
fn legacy_entries(root: &Path) -> FrpResult<Vec<LegacyEntry>> {
    let Some(raw) = store::raw_at(root)? else {
        return Ok(Vec::new());
    };
    let profile_names = profile_names(&raw);
    let mut entries = Vec::new();

    if let Some(profiles) = raw.get("profiles").and_then(Value::as_array) {
        for profile in profiles {
            let Some(id) = text(profile, "id") else {
                continue;
            };
            let Some(token) = secret(profile, "token") else {
                continue;
            };
            entries.push(LegacyEntry::Token {
                profile_id: id.to_string(),
                name: text(profile, "name").unwrap_or_default(),
                server_addr: text(profile, "serverAddr").unwrap_or_default(),
                value: token,
            });
        }
    }

    if let Some(tunnels) = raw.get("tunnels").and_then(Value::as_array) {
        for tunnel in tunnels {
            let Some(id) = text(tunnel, "id") else {
                continue;
            };
            let options = tunnel.get("options");
            let is_secret = options
                .and_then(|options| options.get("kind"))
                .and_then(Value::as_str)
                .is_some_and(|kind| kind.eq_ignore_ascii_case("secret"));
            if !is_secret {
                continue;
            }
            let Some(secret_key) = options.and_then(|options| secret(options, "secretKey")) else {
                continue;
            };
            let profile_id = text(tunnel, "profileId").unwrap_or_default();
            entries.push(LegacyEntry::SecretKey {
                tunnel_id: id.to_string(),
                name: text(tunnel, "name").unwrap_or_default(),
                profile_name: profile_names
                    .iter()
                    .find(|(profile, _)| profile == &profile_id)
                    .map(|(_, name)| name.clone())
                    .unwrap_or_default(),
                value: secret_key,
            });
        }
    }

    Ok(entries)
}

fn profile_names(raw: &Value) -> Vec<(String, String)> {
    raw.get("profiles")
        .and_then(Value::as_array)
        .map(|profiles| {
            profiles
                .iter()
                .filter_map(|profile| {
                    Some((
                        text(profile, "id")?.to_string(),
                        text(profile, "name").unwrap_or_default(),
                    ))
                })
                .collect()
        })
        .unwrap_or_default()
}

fn text(value: &Value, key: &str) -> Option<String> {
    value
        .get(key)
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(str::to_string)
}

/// Credentials are never trimmed: whitespace is part of the value.
fn secret(value: &Value, key: &str) -> Option<String> {
    value
        .get(key)
        .and_then(Value::as_str)
        .filter(|value| !value.is_empty())
        .map(str::to_string)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::store::test_support::scratch;

    struct Fixture {
        root: std::path::PathBuf,
    }

    impl Fixture {
        fn new(label: &str) -> Self {
            Self {
                root: scratch(label),
            }
        }

        fn write(&self, value: &serde_json::Value) {
            std::fs::write(
                self.root.join("frp.json"),
                serde_json::to_vec(value).expect("encode"),
            )
            .expect("write");
        }

        fn text(&self) -> String {
            std::fs::read_to_string(self.root.join("frp.json")).expect("read frp.json")
        }
    }

    fn with_vault<R>(label: &str, run: impl FnOnce() -> R) -> R {
        let directory = scratch(label);
        let outcome = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            vault_core::engine::test_support::with_engine(directory.clone(), "test-password", run)
        }));
        let _ = std::fs::remove_dir_all(&directory);
        match outcome {
            Ok(value) => value,
            Err(payload) => std::panic::resume_unwind(payload),
        }
    }

    fn legacy_workspace() -> serde_json::Value {
        serde_json::json!({
            "version": 1,
            "profiles": [{
                "id": "p1", "name": "Home", "serverAddr": "frps.example.com",
                "serverPort": 7000, "token": "secret-token", "runtimePolicy": "recommended",
                "reconnectEnabled": true, "note": "", "configRevision": 0,
                "sortOrder": 0, "createdAt": 1, "updatedAt": 1
            }],
            "tunnels": [{
                "id": "t1", "profileId": "p1", "name": "secret_ssh", "type": "stcp",
                "enabled": true, "localIp": "127.0.0.1", "localPort": 22,
                "options": { "kind": "secret", "secretKey": "shared-key",
                             "role": "server", "serverName": null },
                "createdAt": 1, "updatedAt": 1
            }]
        })
    }

    #[test]
    fn scan_counts_tokens_and_secret_keys() {
        let fixture = Fixture::new("frp-migrate-scan");
        fixture.write(&legacy_workspace());
        let scan = scan_in(&fixture.root).expect("scan");
        assert_eq!(scan.module, VaultModule::Frp);
        assert_eq!(scan.count, 2);
    }

    #[test]
    fn migrate_writes_the_vault_and_drops_the_plaintext() {
        with_vault("frp-migrate-run", || {
            let fixture = Fixture::new("frp-migrate-run-data");
            fixture.write(&legacy_workspace());

            let report = migrate_in(&fixture.root).expect("migrate");
            assert_eq!(report.found, 2);
            assert_eq!(report.migrated, 2);
            assert!(report.errors.is_empty());

            assert_eq!(
                secrets::token("p1")
                    .expect("read")
                    .as_deref()
                    .map(String::as_str),
                Some("secret-token")
            );
            assert_eq!(
                secrets::secret_key("t1")
                    .expect("read")
                    .as_deref()
                    .map(String::as_str),
                Some("shared-key")
            );

            let text = fixture.text();
            assert!(!text.contains("secret-token"));
            assert!(!text.contains("shared-key"));

            let workspace = store::load_at(&fixture.root).expect("load");
            assert!(workspace.profiles[0].has_token);
            assert!(workspace.tunnels[0].has_secret_key);
        });
    }

    #[test]
    fn a_second_run_skips_existing_entries() {
        with_vault("frp-migrate-idempotent", || {
            let fixture = Fixture::new("frp-migrate-idempotent-data");
            fixture.write(&legacy_workspace());
            migrate_in(&fixture.root).expect("first");

            fixture.write(&legacy_workspace());
            let report = migrate_in(&fixture.root).expect("second");
            assert_eq!(report.found, 2);
            assert_eq!(report.migrated, 0);
            assert_eq!(report.skipped, 2);
        });
    }

    #[test]
    fn a_locked_vault_fails_the_migration_and_keeps_the_file() {
        let fixture = Fixture::new("frp-migrate-locked");
        fixture.write(&legacy_workspace());

        let error = migrate_in(&fixture.root).expect_err("locked vault");
        assert_eq!(error.code, crate::error::FrpErrorCode::VaultLocked);
        // The file is untouched, so no credential is lost.
        let text = fixture.text();
        assert!(text.contains("secret-token"));
        assert!(text.contains("shared-key"));
    }

    #[test]
    fn loading_never_exposes_a_secret_key() {
        let fixture = Fixture::new("frp-migrate-scrub");
        fixture.write(&legacy_workspace());
        let workspace = store::load_at(&fixture.root).expect("load");
        match &workspace.tunnels[0].options {
            TunnelOptions::Secret { secret_key, .. } => assert!(secret_key.is_empty()),
            other => panic!("unexpected options: {other:?}"),
        }
    }
}
