//! The on-disk vault format.
//!
//! `vault.whv` is the header followed by one `nonce | ct_len | ciphertext`
//! record per entry. Saving is crash-safe: the new file is staged as
//! `<file>.tmp`, flushed with `sync_all`, and only then renamed into place. The
//! previous ciphertext is rotated to `<file>.bak` first, so a failed save keeps
//! both the old vault and a readable backup. A password change instead writes
//! the *new* ciphertext to both files, so the old password can never open the
//! backup either.
//!
//! A damaged file is reported as `corrupt`; it is never silently replaced with
//! an empty vault.

use std::fmt;
use std::fs::{self, File};
use std::io::{self, Write};
use std::path::{Path, PathBuf};

use crate::crypto::{self, Header, SealedEntry, MAX_ENTRIES, MAX_ENTRY_CT_LEN, NONCE_LEN};
use crate::error::{VaultError, VaultResult};

/// Refuse to read a vault larger than this; real vaults are far smaller.
pub const MAX_FILE_BYTES: u64 = 64 * 1024 * 1024;

/// The authenticated header plus the still-encrypted entry records.
pub struct StoredVault {
    pub header: Header,
    pub entries: Vec<SealedEntry>,
}

impl fmt::Debug for StoredVault {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter
            .debug_struct("StoredVault")
            .field("header", &self.header)
            .field("entries", &self.entries.len())
            .finish()
    }
}

/// Whether a save turns the current file into the backup (`Rotate`) or writes
/// the same new ciphertext to both (`Overwrite`, used after a re-key).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum BackupMode {
    Rotate,
    Overwrite,
}

/// Read and validate `vault.whv`; a missing file is `Ok(None)`.
///
/// This only parses structure: the header, the entry count and the record
/// lengths. Nothing can be decrypted until a key is derived.
pub fn load(path: &Path) -> VaultResult<Option<StoredVault>> {
    let metadata = match fs::metadata(path) {
        Ok(metadata) => metadata,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(io_error("read", path, error)),
    };
    if metadata.len() > MAX_FILE_BYTES {
        return Err(VaultError::corrupt());
    }

    let bytes = fs::read(path).map_err(|error| io_error("read", path, error))?;
    if bytes.len() as u64 > MAX_FILE_BYTES {
        return Err(VaultError::corrupt());
    }
    decode(&bytes).map(Some)
}

/// Write a new vault, rotating the previous ciphertext to `<file>.bak`.
pub fn save(path: &Path, header: &Header, entries: &[SealedEntry]) -> VaultResult<()> {
    write_vault(path, header, entries, BackupMode::Rotate)
}

/// Write a new vault after a password change, so the backup holds the new
/// ciphertext too and the old password cannot open it.
pub fn save_rekeyed(path: &Path, header: &Header, entries: &[SealedEntry]) -> VaultResult<()> {
    write_vault(path, header, entries, BackupMode::Overwrite)
}

/// The `<vault>.bak` path next to the vault file.
pub fn backup_path(path: &Path) -> PathBuf {
    let mut name = path.as_os_str().to_os_string();
    name.push(crate::paths::BACKUP_SUFFIX);
    PathBuf::from(name)
}

fn write_vault(
    path: &Path,
    header: &Header,
    entries: &[SealedEntry],
    mode: BackupMode,
) -> VaultResult<()> {
    let bytes = encode(header, entries)?;
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|error| io_error("create", parent, error))?;
    }

    let new_tmp = stage(path, &bytes)?;
    let backup = backup_path(path);
    let result = apply_backup(path, &backup, &bytes, mode).and_then(|()| commit(&new_tmp, path));
    if result.is_err() {
        let _ = fs::remove_file(&new_tmp);
    }
    result
}

fn apply_backup(path: &Path, backup: &Path, new_bytes: &[u8], mode: BackupMode) -> VaultResult<()> {
    match mode {
        BackupMode::Rotate => {
            if !path.exists() {
                return Ok(());
            }
            let previous = fs::read(path).map_err(|error| io_error("read", path, error))?;
            let staged = stage(backup, &previous)?;
            commit(&staged, backup)
        }
        BackupMode::Overwrite => {
            let staged = stage(backup, new_bytes)?;
            commit(&staged, backup)
        }
    }
}

/// Serialize the header and every sealed entry.
pub fn encode(header: &Header, entries: &[SealedEntry]) -> VaultResult<Vec<u8>> {
    if header.entry_count as usize != entries.len() {
        return Err(VaultError::internal(
            "The header entry count does not match the entry list.",
        ));
    }

    let mut out = header.encode();
    for entry in entries {
        if entry.ciphertext.is_empty() || entry.ciphertext.len() as u32 > MAX_ENTRY_CT_LEN {
            return Err(VaultError::internal(
                "An entry ciphertext has an invalid length.",
            ));
        }
        out.extend_from_slice(&entry.nonce);
        out.extend_from_slice(&(entry.ciphertext.len() as u32).to_le_bytes());
        out.extend_from_slice(&entry.ciphertext);
    }
    Ok(out)
}

/// Parse a whole vault file.
fn decode(bytes: &[u8]) -> VaultResult<StoredVault> {
    let (header, mut offset) = crypto::decode_header(bytes)?;
    if header.entry_count > MAX_ENTRIES {
        return Err(VaultError::corrupt());
    }

    let mut entries = Vec::with_capacity(header.entry_count as usize);
    for _ in 0..header.entry_count {
        let nonce_end = offset
            .checked_add(NONCE_LEN)
            .ok_or_else(VaultError::corrupt)?;
        let nonce: [u8; NONCE_LEN] = bytes
            .get(offset..nonce_end)
            .ok_or_else(VaultError::corrupt)?
            .try_into()
            .map_err(|_| VaultError::corrupt())?;
        offset = nonce_end;

        let length_end = offset.checked_add(4).ok_or_else(VaultError::corrupt)?;
        let length_bytes = bytes
            .get(offset..length_end)
            .ok_or_else(VaultError::corrupt)?;
        let length = u32::from_le_bytes([
            length_bytes[0],
            length_bytes[1],
            length_bytes[2],
            length_bytes[3],
        ]);
        offset = length_end;

        if length == 0 || length > MAX_ENTRY_CT_LEN {
            return Err(VaultError::corrupt());
        }
        let ciphertext_end = offset
            .checked_add(length as usize)
            .ok_or_else(VaultError::corrupt)?;
        let ciphertext = bytes
            .get(offset..ciphertext_end)
            .ok_or_else(VaultError::corrupt)?
            .to_vec();
        offset = ciphertext_end;

        entries.push(SealedEntry { nonce, ciphertext });
    }

    if offset != bytes.len() {
        return Err(VaultError::corrupt());
    }
    Ok(StoredVault { header, entries })
}

/// Write `bytes` to `<target>.tmp` and flush it to disk, without renaming yet.
fn stage(target: &Path, bytes: &[u8]) -> VaultResult<PathBuf> {
    let tmp = with_suffix(target, ".tmp");
    let outcome = (|| -> io::Result<()> {
        let mut file = File::create(&tmp)?;
        file.write_all(bytes)?;
        file.sync_all()?;
        Ok(())
    })();
    match outcome {
        Ok(()) => Ok(tmp),
        Err(error) => {
            let _ = fs::remove_file(&tmp);
            Err(io_error("write", &tmp, error))
        }
    }
}

/// Move a staged file into place, replacing an existing target.
fn commit(staged: &Path, target: &Path) -> VaultResult<()> {
    match fs::rename(staged, target) {
        Ok(()) => Ok(()),
        Err(error) => {
            let _ = fs::remove_file(staged);
            Err(io_error("replace", target, error))
        }
    }
}

fn with_suffix(path: &Path, suffix: &str) -> PathBuf {
    let mut name = path.as_os_str().to_os_string();
    name.push(suffix);
    PathBuf::from(name)
}

fn io_error(action: &str, path: &Path, error: io::Error) -> VaultError {
    VaultError::io(format!("Failed to {action} {}: {error}", path.display()))
}

