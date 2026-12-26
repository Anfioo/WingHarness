use std::path::Path;

use crate::error::{KeyboardViewError, KeyboardViewResult};

/// A0 stub. B2 implements atomic writes and corrupted-file backup recovery.
pub fn write_json_atomic<T: serde::Serialize>(
    _path: &Path,
    _value: &T,
) -> KeyboardViewResult<()> {
    Err(KeyboardViewError::not_implemented())
}

pub fn read_json_or_backup<T: serde::de::DeserializeOwned>(
    _path: &Path,
) -> KeyboardViewResult<Option<T>> {
    Ok(None)
}
