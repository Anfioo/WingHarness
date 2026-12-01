use serde::{Deserialize, Serialize};

/// Stable error categories that cross the Tauri command boundary.
///
/// The frontend localizes these codes on its own; `message` stays English and
/// is meant for the native log, never for display. The serialized values are
/// the kebab-case codes in plan §6.3.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum VaultErrorCode {
    /// No vault has been created yet.
    NotInitialized,
    /// A vault already exists; `vault_init` must not overwrite it.
    AlreadyInitialized,
    /// The vault is locked and the operation needs the unlocked state.
    Locked,
    /// The supplied password did not unlock the vault.
    WrongPassword,
    /// The file or an entry failed authentication.
    Corrupt,
    /// A new password does not meet the vault policy.
    InvalidPassword,
    /// The entry does not exist.
    NotFound,
    /// The file format version is newer than this build understands.
    UnsupportedVersion,
    /// The OS keychain is unavailable.
    KeychainUnavailable,
    /// Reading or writing a vault file failed.
    Io,
    /// The A0 stub's placeholder.
    NotImplemented,
    /// Anything else.
    Internal,
}

/// The single error type every vault operation returns.
///
/// Serializes as `{ "code": ..., "message": ..., "detail": ... }`; `detail` is
/// omitted when absent. The message never contains a secret value.
#[derive(Debug, Clone, Serialize, Deserialize, thiserror::Error)]
#[error("{code:?}: {message}")]
pub struct VaultError {
    pub code: VaultErrorCode,
    pub message: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub detail: Option<serde_json::Value>,
}

pub type VaultResult<T> = Result<T, VaultError>;

impl VaultError {
    pub fn new(code: VaultErrorCode, message: impl Into<String>) -> Self {
        Self {
            code,
            message: message.into(),
            detail: None,
        }
    }

    pub fn with_detail(mut self, detail: serde_json::Value) -> Self {
        self.detail = Some(detail);
        self
    }

    /// The placeholder every A0 operation returns until B1 implements it.
    pub fn not_implemented() -> Self {
        Self::new(
            VaultErrorCode::NotImplemented,
            "This vault command is not implemented yet.",
        )
    }

    pub fn not_initialized() -> Self {
        Self::new(
            VaultErrorCode::NotInitialized,
            "The vault engine has not been initialized.",
        )
    }

    pub fn already_initialized() -> Self {
        Self::new(
            VaultErrorCode::AlreadyInitialized,
            "The vault has already been created.",
        )
    }

    pub fn locked() -> Self {
        Self::new(VaultErrorCode::Locked, "The vault is locked.")
    }

    pub fn wrong_password() -> Self {
        Self::new(
            VaultErrorCode::WrongPassword,
            "The password did not unlock the vault.",
        )
    }

    pub fn corrupt() -> Self {
        Self::new(
            VaultErrorCode::Corrupt,
            "The vault file is damaged or was tampered with.",
        )
    }

    pub fn invalid_password() -> Self {
        Self::new(
            VaultErrorCode::InvalidPassword,
            "The password does not meet the vault policy.",
        )
    }

    pub fn not_found() -> Self {
        Self::new(VaultErrorCode::NotFound, "The vault entry does not exist.")
    }

    pub fn unsupported_version() -> Self {
        Self::new(
            VaultErrorCode::UnsupportedVersion,
            "The vault file was written by a newer version of the app.",
        )
    }

    pub fn keychain_unavailable() -> Self {
        Self::new(
            VaultErrorCode::KeychainUnavailable,
            "The OS keychain is not available.",
        )
    }

    pub fn io(message: impl Into<String>) -> Self {
        Self::new(VaultErrorCode::Io, message)
    }

    pub fn internal(message: impl Into<String>) -> Self {
        Self::new(VaultErrorCode::Internal, message)
    }
}
