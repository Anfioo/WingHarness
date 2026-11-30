//! The OS-keychain "remember this device" entry.
//!
//! When the user asks to remember the vault on this device, the derived master
//! key — never the password — is base64-encoded and stored in the platform
//! credential store under [`SERVICE`] / [`ACCOUNT`]. Windows protects the entry
//! with DPAPI. The key is only a convenience: deleting the entry makes the
//! vault require the password again, and a vault file copied elsewhere is not
//! helped by the keychain at all.

use base64::{engine::general_purpose::STANDARD, Engine as _};
use zeroize::Zeroizing;

use crate::crypto::KEY_LEN;
use crate::error::{VaultError, VaultErrorCode, VaultResult};

/// Windows Credential Manager service name for the vault key.
pub const SERVICE: &str = "WingHarnessVault";

/// Account name the derived key is filed under.
pub const ACCOUNT: &str = "vault-key";

/// Store the derived key, replacing any previous entry.
pub(crate) fn store(key: &[u8; KEY_LEN]) -> VaultResult<()> {
    let encoded = Zeroizing::new(STANDARD.encode(key));
    let entry = entry()?;
    entry.set_password(encoded.as_str()).map_err(unavailable)
}

/// Read the remembered key; `Ok(None)` when nothing is stored.
pub(crate) fn load() -> VaultResult<Option<[u8; KEY_LEN]>> {
    let entry = entry()?;
    match entry.get_password() {
        Ok(encoded) => {
            let encoded = Zeroizing::new(encoded);
            let decoded = Zeroizing::new(
                STANDARD
                    .decode(encoded.as_bytes())
                    .map_err(|_| malformed())?,
            );
            if decoded.len() != KEY_LEN {
                return Err(malformed());
            }
            let mut key = [0u8; KEY_LEN];
            key.copy_from_slice(&decoded);
            Ok(Some(key))
        }
        Err(keyring::Error::NoEntry) => Ok(None),
        Err(error) => Err(unavailable(error)),
    }
}

/// Delete the remembered key; removing a missing entry is not an error.
pub(crate) fn clear() -> VaultResult<()> {
    let entry = entry()?;
    match entry.delete_credential() {
        Ok(()) => Ok(()),
        Err(keyring::Error::NoEntry) => Ok(()),
        Err(error) => Err(unavailable(error)),
    }
}

fn entry() -> VaultResult<keyring::Entry> {
    keyring::Entry::new(SERVICE, ACCOUNT).map_err(unavailable)
}

fn unavailable(error: keyring::Error) -> VaultError {
    VaultError::new(
        VaultErrorCode::KeychainUnavailable,
        format!("The OS keychain is unavailable: {error}"),
    )
}

fn malformed() -> VaultError {
    VaultError::new(
        VaultErrorCode::KeychainUnavailable,
        "The stored vault key is unusable.",
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_platform_failure_is_keychain_unavailable() {
        let error = keyring::Error::PlatformFailure(Box::new(std::io::Error::new(
            std::io::ErrorKind::Other,
            "boom",
        )));
        assert_eq!(unavailable(error).code, VaultErrorCode::KeychainUnavailable);
    }

    #[test]
    fn a_malformed_key_is_keychain_unavailable() {
        assert_eq!(malformed().code, VaultErrorCode::KeychainUnavailable);
    }

    /// Real credential-store round trip; needs a logged-in Windows session.
    #[test]
    #[ignore = "touches the real Windows Credential Manager"]
    fn real_keychain_round_trip() {
        let key = [7u8; KEY_LEN];
        store(&key).expect("store");
        assert_eq!(load().expect("load"), Some(key));
        clear().expect("clear");
        assert_eq!(load().expect("load after clear"), None);
    }
}
