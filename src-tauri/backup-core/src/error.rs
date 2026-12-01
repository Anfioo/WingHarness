//! The error type every backup entry point returns.
//!
//! `BackupError` serializes as `{ code, message, detail? }` so the frontend can
//! map `code` onto the `backup.error.<code>` i18n keys. `message` is the
//! English fallback; it never carries a password, key or mail body.

use serde::{Deserialize, Serialize};

/// The machine-readable failure reason. Serializes kebab-case.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum BackupErrorCode {
    /// The archive, target directory or project root does not exist.
    NotFound,
    /// Missing or invalid parameters, an unknown item id or an invalid tier.
    InvalidInput,
    /// A create or restore task is already running.
    AlreadyRunning,
    /// The backup password is shorter than 12 characters.
    WeakPassword,
    /// The full tier contains secrets but `confirmSecrets` was not set.
    ConfirmationRequired,
    /// The password verifier did not match.
    WrongPassword,
    /// Header, manifest or chunk authentication failed, or the archive is truncated.
    Corrupt,
    /// The archive format or vault version is newer than this build supports.
    UnsupportedVersion,
    /// The archive was written by an app with a different identifier.
    IdentifierMismatch,
    /// The archive was written by a newer app version.
    AppTooNew,
    /// File count, single file, total size or manifest exceeds a hard limit.
    TooLarge,
    /// A manifest path is absolute, contains `..`, a drive letter, a UNC prefix,
    /// a trailing dot or space, or leaves its scope root.
    UnsafePath,
    /// The target volume has less free space than the restore needs.
    NoSpace,
    /// A standard-tier archive contains a `secret` copy item.
    CredentialInStandard,
    /// The archive contains a SQLite `-wal` or `-shm` sidecar.
    UnsafeSqliteSidecar,
    /// A SQLite database stayed busy after stopping its writer.
    Busy,
    /// The user cancelled the task.
    Cancelled,
    /// The A0 stub for this function has not been implemented yet.
    NotImplemented,
    /// An I/O failure.
    Io,
    /// An unexpected internal failure.
    Internal,
}

/// A structured backup failure.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BackupError {
    pub code: BackupErrorCode,
    pub message: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub detail: Option<String>,
}

impl BackupError {
    /// Build an error with an English message and no detail.
    pub fn new(code: BackupErrorCode, message: impl Into<String>) -> Self {
        Self {
            code,
            message: message.into(),
            detail: None,
        }
    }

    /// Attach a technical detail line (never a secret).
    pub fn with_detail(mut self, detail: impl Into<String>) -> Self {
        self.detail = Some(detail.into());
        self
    }

    /// The A0 placeholder: the function exists and compiles but has no body yet.
    pub fn not_implemented() -> Self {
        Self::new(
            BackupErrorCode::NotImplemented,
            "This backup operation is not implemented yet.",
        )
    }

    pub fn invalid_input(message: impl Into<String>) -> Self {
        Self::new(BackupErrorCode::InvalidInput, message)
    }

    pub fn already_running() -> Self {
        Self::new(
            BackupErrorCode::AlreadyRunning,
            "Another backup task is already running.",
        )
    }

    pub fn io(message: impl Into<String>) -> Self {
        Self::new(BackupErrorCode::Io, message)
    }

    pub fn internal(message: impl Into<String>) -> Self {
        Self::new(BackupErrorCode::Internal, message)
    }
}

impl std::fmt::Display for BackupError {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match &self.detail {
            Some(detail) => write!(formatter, "{}: {}", self.message, detail),
            None => formatter.write_str(&self.message),
        }
    }
}

impl std::error::Error for BackupError {}

impl From<std::io::Error> for BackupError {
    fn from(error: std::io::Error) -> Self {
        Self::io(format!("I/O error: {error}"))
    }
}

impl From<serde_json::Error> for BackupError {
    fn from(error: serde_json::Error) -> Self {
        Self::new(
            BackupErrorCode::Internal,
            format!("JSON error: {error}"),
        )
    }
}

pub type BackupResult<T> = Result<T, BackupError>;
