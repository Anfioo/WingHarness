//! The `.whz` container: header, Argon2id key derivation, encrypted manifest,
//! per-file DEFLATE and 1 MiB AEAD chunks.
//!
//! A0 fixes the public surface only; B1 implements it. Every function here has
//! the final signature and returns [`BackupError::not_implemented`] until then.

use std::io::Write;
use std::path::Path;

use crate::error::{BackupError, BackupResult};
use crate::models::{
    BackupManifest, CancelToken, HeaderInfo, PreparedFile, Progress, SourceFile,
};

/// Pre-scan every source file: hash, compression choice, compressed size,
/// chunk count and nonce prefix. Runs before `write` so the manifest can be
/// written ahead of the payload.
pub fn prepare(
    _files: &[SourceFile],
    _cancel: &CancelToken,
    _progress: &mut dyn FnMut(Progress),
) -> BackupResult<Vec<PreparedFile>> {
    Err(BackupError::not_implemented())
}

/// Write a complete archive to `path` (`.whz.part` then rename). The source
/// files are hashed a second time and any change fails the write.
pub fn write(
    _path: &Path,
    _password: &str,
    _manifest: &BackupManifest,
    _files: &[SourceFile],
    _cancel: &CancelToken,
    _progress: &mut dyn FnMut(Progress),
) -> BackupResult<()> {
    Err(BackupError::not_implemented())
}

/// Read the plaintext header only — no password needed.
pub fn verify_header(_path: &Path) -> BackupResult<HeaderInfo> {
    Err(BackupError::not_implemented())
}

/// An opened archive. `open` derives the key, checks the verifier and decrypts
/// the manifest; `read_file` then streams one file out by package path.
pub struct Archive {
    manifest: BackupManifest,
}

impl Archive {
    pub fn open(_path: &Path, _password: &str) -> BackupResult<Archive> {
        Err(BackupError::not_implemented())
    }

    pub fn manifest(&self) -> &BackupManifest {
        &self.manifest
    }

    pub fn read_file(
        &mut self,
        _package_path: &str,
        _sink: &mut dyn Write,
    ) -> BackupResult<u64> {
        Err(BackupError::not_implemented())
    }
}
