//! The `.whz` container: header, Argon2id key derivation, encrypted manifest,
//! per-file DEFLATE and 1 MiB AEAD chunks.
//!
//! The public surface is the one frozen in plan §6.4: [`prepare`], [`write`],
//! [`verify_header`] and [`Archive`]. Everything below them is private to the
//! module.

mod compress;
mod crypto;
mod header;
mod reader;
mod writer;

use base64::Engine;

use crate::error::{BackupError, BackupErrorCode, BackupResult};

pub use header::{chunk_count, CHUNK_SIZE};
pub use reader::{verify_header, Archive};
pub use writer::{prepare, write};

/// Decode a manifest's base64 nonce prefix into its 16 raw bytes.
pub(crate) fn decode_nonce_prefix(text: &str) -> BackupResult<[u8; header::NONCE_PREFIX_LEN]> {
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(text)
        .map_err(|_| {
            BackupError::invalid_input("The manifest nonce prefix is not valid base64.")
        })?;
    bytes
        .try_into()
        .map_err(|_| BackupError::invalid_input("The manifest nonce prefix must be 16 bytes long."))
}

/// The error a cancelled task returns.
pub(crate) fn cancelled_error() -> BackupError {
    BackupError::new(BackupErrorCode::Cancelled, "The backup task was cancelled.")
}
