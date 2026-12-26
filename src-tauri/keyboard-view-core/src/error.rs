use serde::{Deserialize, Serialize};

/// Stable error codes returned by every `keyboard_view_*` command.
///
/// The frontend localizes by `code`; `message` is English and meant for logs.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum KeyboardViewErrorCode {
    UnsupportedPlatform,
    InvalidInput,
    NotFound,
    Io,
    HookFailed,
    Internal,
}

/// A rejected command, serialized as `{ code, message, detail? }`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct KeyboardViewError {
    pub code: KeyboardViewErrorCode,
    pub message: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub detail: Option<serde_json::Value>,
}

pub type KeyboardViewResult<T> = Result<T, KeyboardViewError>;

impl KeyboardViewError {
    pub fn new(code: KeyboardViewErrorCode, message: impl Into<String>) -> Self {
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
            KeyboardViewErrorCode::Internal,
            "This keyboard statistics command is not implemented yet.",
        )
    }

    pub fn unsupported_platform() -> Self {
        Self::new(
            KeyboardViewErrorCode::UnsupportedPlatform,
            "Global keyboard and mouse collection is not supported on this platform.",
        )
    }

    pub fn invalid_input(field: &str, message: impl Into<String>) -> Self {
        Self::new(KeyboardViewErrorCode::InvalidInput, message)
            .with_detail(serde_json::json!({ "field": field }))
    }

    pub fn not_found(message: impl Into<String>) -> Self {
        Self::new(KeyboardViewErrorCode::NotFound, message)
    }

    pub fn io(message: impl Into<String>) -> Self {
        Self::new(KeyboardViewErrorCode::Io, message)
    }

    pub fn hook_failed(message: impl Into<String>) -> Self {
        Self::new(KeyboardViewErrorCode::HookFailed, message)
    }

    pub fn internal(message: impl Into<String>) -> Self {
        Self::new(KeyboardViewErrorCode::Internal, message)
    }
}

impl std::fmt::Display for KeyboardViewError {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.write_str(&self.message)
    }
}

impl std::error::Error for KeyboardViewError {}
