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

#[cfg(test)]
mod tests {
    use super::*;
    use crate::crypto::{create_header, seal_entries, MAGIC};
    use crate::models::{VaultEntry, VaultKind, VaultModule};
    use crate::VaultErrorCode;
    use std::sync::atomic::{AtomicU64, Ordering};
    use zeroize::Zeroizing;

    static COUNTER: AtomicU64 = AtomicU64::new(0);

    struct Scratch(PathBuf);

    impl Scratch {
        fn new(label: &str) -> Self {
            let dir = std::env::temp_dir().join(format!(
                "whvault-store-{}-{label}-{}",
                std::process::id(),
                COUNTER.fetch_add(1, Ordering::SeqCst)
            ));
            let _ = fs::remove_dir_all(&dir);
            fs::create_dir_all(&dir).expect("scratch directory");
            Self(dir)
        }

        fn vault(&self) -> PathBuf {
            self.0.join(crate::paths::VAULT_FILE)
        }

        fn backup(&self) -> PathBuf {
            backup_path(&self.vault())
        }
    }

    impl Drop for Scratch {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    fn entry(owner: &str, value: &str) -> VaultEntry {
        VaultEntry {
            id: crate::models::entry_id(VaultModule::Servers, owner, "password"),
            module: VaultModule::Servers,
            owner_id: owner.to_string(),
            field: "password".to_string(),
            kind: VaultKind::Password,
            label: owner.to_string(),
            username: None,
            value: Zeroizing::new(value.to_string()),
            created_at: 1,
            updated_at: 2,
        }
    }

    fn vault_with(count: usize, password: &[u8]) -> (Header, Vec<SealedEntry>) {
        let entries: Vec<VaultEntry> = (0..count)
            .map(|index| entry(&format!("owner-{index}"), &format!("value-{index}")))
            .collect();
        let (header, key) = create_header(password, count as u32).expect("header");
        let sealed = seal_entries(&key, &header, &entries).expect("seal");
        (header, sealed)
    }

    fn assert_tmp_absent(path: &Path) {
        assert!(
            !with_suffix(path, ".tmp").exists(),
            "a staged .tmp file was left behind"
        );
    }

    #[test]
    fn a_missing_file_is_none() {
        let scratch = Scratch::new("missing");
        assert!(load(&scratch.vault()).expect("load").is_none());
    }

    #[test]
    fn save_then_load_round_trips() {
        let scratch = Scratch::new("round-trip");
        let (header, entries) = vault_with(2, b"password");
        save(&scratch.vault(), &header, &entries).expect("save");

        assert_tmp_absent(&scratch.vault());
        assert!(!scratch.backup().exists(), "no backup on the first save");

        let stored = load(&scratch.vault()).expect("load").expect("some");
        assert_eq!(stored.header, header);
        assert_eq!(stored.entries, entries);
    }

    #[test]
    fn a_second_save_rotates_the_previous_ciphertext() {
        let scratch = Scratch::new("rotation");
        let (first_header, first_entries) = vault_with(1, b"password");
        save(&scratch.vault(), &first_header, &first_entries).expect("first save");
        let first_bytes = fs::read(scratch.vault()).expect("read first");

        let (second_header, second_entries) = vault_with(2, b"password");
        save(&scratch.vault(), &second_header, &second_entries).expect("second save");

        assert_tmp_absent(&scratch.vault());
        assert_eq!(
            fs::read(scratch.backup()).expect("read backup"),
            first_bytes
        );
        let stored = load(&scratch.vault()).expect("load").expect("some");
        assert_eq!(stored.header, second_header);
        assert_eq!(stored.entries, second_entries);
    }

    #[test]
    fn a_rekey_save_overwrites_the_backup_with_the_new_ciphertext() {
        let scratch = Scratch::new("rekey");
        let (first_header, first_entries) = vault_with(1, b"old-password");
        save(&scratch.vault(), &first_header, &first_entries).expect("first save");

        let (second_header, second_entries) = vault_with(1, b"new-password");
        save_rekeyed(&scratch.vault(), &second_header, &second_entries).expect("rekey save");

        let current = fs::read(scratch.vault()).expect("read vault");
        assert_eq!(fs::read(scratch.backup()).expect("read backup"), current);
        assert_tmp_absent(&scratch.vault());
    }

    #[test]
    fn a_newer_version_is_rejected_without_touching_the_file() {
        let scratch = Scratch::new("version");
        let (header, entries) = vault_with(0, b"password");
        save(&scratch.vault(), &header, &entries).expect("save");

        let mut bytes = fs::read(scratch.vault()).expect("read");
        let version_at = MAGIC.len();
        bytes[version_at..version_at + 2].copy_from_slice(&2u16.to_le_bytes());
        fs::write(scratch.vault(), &bytes).expect("write newer version");

        let error = load(&scratch.vault()).expect_err("newer version");
        assert_eq!(error.code, VaultErrorCode::UnsupportedVersion);
        assert_eq!(fs::read(scratch.vault()).expect("re-read"), bytes);
    }

    #[test]
    fn a_tampered_magic_is_corrupt() {
        let scratch = Scratch::new("magic");
        let (header, entries) = vault_with(0, b"password");
        save(&scratch.vault(), &header, &entries).expect("save");

        let mut bytes = fs::read(scratch.vault()).expect("read");
        bytes[0] ^= 0x01;
        fs::write(scratch.vault(), &bytes).expect("write tampered");

        let error = load(&scratch.vault()).expect_err("bad magic");
        assert_eq!(error.code, VaultErrorCode::Corrupt);
    }

    #[test]
    fn a_truncated_file_is_corrupt() {
        let scratch = Scratch::new("truncated");
        let (header, entries) = vault_with(1, b"password");
        save(&scratch.vault(), &header, &entries).expect("save");

        let bytes = fs::read(scratch.vault()).expect("read");
        fs::write(scratch.vault(), &bytes[..bytes.len() - 3]).expect("truncate");

        let error = load(&scratch.vault()).expect_err("truncated");
        assert_eq!(error.code, VaultErrorCode::Corrupt);
    }

    #[test]
    fn a_zero_length_entry_record_is_corrupt() {
        let scratch = Scratch::new("zero-entry");
        let (header, entries) = vault_with(0, b"password");
        let mut bytes = encode(&header, &entries).expect("encode");
        // Claim one entry, then give it a zero-length ciphertext.
        let count_at = bytes.len() - 4;
        bytes[count_at..].copy_from_slice(&1u32.to_le_bytes());
        bytes.extend_from_slice(&[0u8; NONCE_LEN]);
        bytes.extend_from_slice(&0u32.to_le_bytes());
        fs::write(scratch.vault(), &bytes).expect("write");

        let error = load(&scratch.vault()).expect_err("zero-length entry");
        assert_eq!(error.code, VaultErrorCode::Corrupt);
    }

    #[test]
    fn trailing_bytes_are_corrupt() {
        let scratch = Scratch::new("trailing");
        let (header, entries) = vault_with(1, b"password");
        save(&scratch.vault(), &header, &entries).expect("save");

        let mut bytes = fs::read(scratch.vault()).expect("read");
        bytes.push(0);
        fs::write(scratch.vault(), &bytes).expect("append");

        let error = load(&scratch.vault()).expect_err("trailing bytes");
        assert_eq!(error.code, VaultErrorCode::Corrupt);
    }
}
