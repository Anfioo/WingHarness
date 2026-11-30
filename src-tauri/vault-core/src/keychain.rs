//! The OS-keychain "remember this device" entry.
//!
//! B1 fills this module in W1: storing base64 of the derived key under the
//! service/account pair below, reading it on startup and deleting it when the
//! user locks with `forget = true`. The password itself is never stored.

/// Windows Credential Manager service name for the vault key.
pub const SERVICE: &str = "WingHarnessVault";

/// Account name the derived key is filed under.
pub const ACCOUNT: &str = "vault-key";
