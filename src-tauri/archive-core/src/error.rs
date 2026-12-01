use serde::{Deserialize, Serialize};

/// Stable error codes returned by every `archive_*` command.
///
/// The frontend localizes by `code`; `message` is English and meant for logs.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum ArchiveErrorCode {
    ToolMissing,
    ToolUnavailable,
    InvalidInput,
    NotFound,
    Busy,
    PasswordRequired,
    WrongPassword,
    Cancelled,
    Io,
    Internal,
}

/// A rejected command, serialized as `{ code, message, detail? }`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ArchiveError {
    pub code: ArchiveErrorCode,
    pub message: String,
    pub detail: Option<serde_json::Value>,
}

pub type ArchiveResult<T> = Result<T, ArchiveError>;

impl ArchiveError {
    pub fn new(code: ArchiveErrorCode, message: impl Into<String>) -> Self {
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

    /// Placeholder for a module a later lane has not implemented yet.
    pub fn not_implemented() -> Self {
        Self::new(
            ArchiveErrorCode::Internal,
            "This archive command is not implemented yet.",
        )
    }

    pub fn internal(message: impl Into<String>) -> Self {
        Self::new(ArchiveErrorCode::Internal, message)
    }

    pub fn invalid_input(field: &str, message: impl Into<String>) -> Self {
        Self::new(ArchiveErrorCode::InvalidInput, message)
            .with_detail(serde_json::json!({ "field": field }))
    }

    pub fn not_found(message: impl Into<String>) -> Self {
        Self::new(ArchiveErrorCode::NotFound, message)
    }

    pub fn io(message: impl Into<String>) -> Self {
        Self::new(ArchiveErrorCode::Io, message)
    }
}

impl std::fmt::Display for ArchiveError {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.write_str(&self.message)
    }
}

impl std::error::Error for ArchiveError {}
