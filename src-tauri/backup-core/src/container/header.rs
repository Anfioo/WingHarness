//! The plaintext `.whz` header: its on-disk layout, a bounded decoder and the
//! associated-data recipes shared by the verifier, the manifest and the chunks.
//!
//! Layout (all integers little-endian), as frozen in plan §5.1:
//!
//! ```text
//! magic            7 B   "WHBAK1\0"
//! format_version   u16
//! kdf_id           u8
//! m_cost_kib       u32
//! t_cost           u32
//! p_cost           u32
//! salt_len         u8
//! salt             [u8; salt_len]
//! verifier_nonce   [u8; 24]
//! verifier_ct_len  u32
//! verifier_ct      [u8; verifier_ct_len]
//! manifest_nonce   [u8; 24]
//! manifest_ct_len  u64
//! ```
//!
//! ## Associated data
//!
//! The verifier authenticates the fields that exist before it is sealed, so its
//! AAD stops at `verifier_nonce`; the ciphertext body and its length are the
//! AEAD output and cannot be part of its own input. The manifest and every
//! payload chunk authenticate the full header prefix through `verifier_ct`
//! (everything before `manifest_nonce`).
//!
//! - verifier: `prefix_through_nonce || "verifier"`
//! - manifest: `header_prefix || "manifest"`
//! - chunk:    `header_prefix || "chunk" || itemId || filePath || chunkIndex u64le`

use crate::error::{BackupError, BackupErrorCode, BackupResult};

pub const MAGIC: &[u8; 7] = b"WHBAK1\0";
pub const FORMAT_VERSION: u16 = 1;
pub const KDF_ID_ARGON2ID: u8 = 1;
pub const SALT_LEN: usize = 32;
pub const NONCE_LEN: usize = 24;
pub const KEY_LEN: usize = 32;
pub const VERIFIER_PLAINTEXT: &[u8] = b"whbackup-verifier";

/// Plaintext bytes per payload chunk.
pub const CHUNK_SIZE: u64 = 1024 * 1024;
/// Random per-file prefix length; the remaining 8 nonce bytes are the chunk index.
pub const NONCE_PREFIX_LEN: usize = 16;

/// A header larger than this is rejected without allocating.
const MAX_HEADER_BYTES: usize = 8 * 1024;
const MAX_SALT_LEN: u8 = 64;
const MAX_VERIFIER_CT_LEN: u32 = 4_096;
/// Upper bound on the encrypted manifest, from plan §5.1.
pub const MAX_MANIFEST_CT_LEN: u64 = 64 * 1024 * 1024;
/// The Poly1305 tag is always 16 bytes.
const MIN_AEAD_TAG_LEN: u32 = 16;

const VERIFIER_DOMAIN: &[u8] = b"verifier";
const MANIFEST_DOMAIN: &[u8] = b"manifest";
const CHUNK_DOMAIN: &[u8] = b"chunk";

/// The Argon2id parameters recorded in the header.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct KdfParams {
    pub m_cost_kib: u32,
    pub t_cost: u32,
    pub p_cost: u32,
}

impl KdfParams {
    pub const DEFAULT: Self = Self {
        m_cost_kib: 65_536,
        t_cost: 3,
        p_cost: 4,
    };
}

/// The plaintext header. Every field is authenticated either by the verifier or
/// by the encrypted manifest and chunks.
#[derive(Clone, PartialEq, Eq)]
pub struct Header {
    pub format_version: u16,
    pub kdf_id: u8,
    pub m_cost_kib: u32,
    pub t_cost: u32,
    pub p_cost: u32,
    pub salt: Vec<u8>,
    pub verifier_nonce: [u8; NONCE_LEN],
    pub verifier_ct: Vec<u8>,
    pub manifest_nonce: [u8; NONCE_LEN],
    pub manifest_ct_len: u64,
}

impl Header {
    pub fn params(&self) -> KdfParams {
        KdfParams {
            m_cost_kib: self.m_cost_kib,
            t_cost: self.t_cost,
            p_cost: self.p_cost,
        }
    }

    /// The full on-disk header, including the manifest ciphertext length.
    pub fn serialize(&self) -> Vec<u8> {
        let mut out = self.prefix_through_nonce();
        out.extend_from_slice(&(self.verifier_ct.len() as u32).to_le_bytes());
        out.extend_from_slice(&self.verifier_ct);
        out.extend_from_slice(&self.manifest_nonce);
        out.extend_from_slice(&self.manifest_ct_len.to_le_bytes());
        out
    }

    /// The AAD input for the verifier: everything that exists before the
    /// verifier ciphertext, followed by the domain tag.
    pub fn verifier_aad(&self) -> Vec<u8> {
        let mut aad = self.prefix_through_nonce();
        aad.extend_from_slice(VERIFIER_DOMAIN);
        aad
    }

    /// The AAD input for the encrypted manifest.
    pub fn manifest_aad(&self) -> Vec<u8> {
        let mut aad = self.header_prefix();
        aad.extend_from_slice(MANIFEST_DOMAIN);
        aad
    }

    /// The header prefix authenticated by the manifest and the chunks:
    /// everything before `manifest_nonce`.
    pub fn header_prefix(&self) -> Vec<u8> {
        let mut out = self.prefix_through_nonce();
        out.extend_from_slice(&(self.verifier_ct.len() as u32).to_le_bytes());
        out.extend_from_slice(&self.verifier_ct);
        out
    }

    /// Everything before `verifier_ct_len`.
    fn prefix_through_nonce(&self) -> Vec<u8> {
        let mut out = Vec::with_capacity(7 + 16 + self.salt.len() + NONCE_LEN);
        out.extend_from_slice(MAGIC);
        out.extend_from_slice(&self.format_version.to_le_bytes());
        out.push(self.kdf_id);
        out.extend_from_slice(&self.m_cost_kib.to_le_bytes());
        out.extend_from_slice(&self.t_cost.to_le_bytes());
        out.extend_from_slice(&self.p_cost.to_le_bytes());
        out.push(self.salt.len() as u8);
        out.extend_from_slice(&self.salt);
        out.extend_from_slice(&self.verifier_nonce);
        out
    }

    /// Parse a header from the start of `bytes`, returning it and the number of
    /// bytes it occupies. Every length is checked before it is trusted.
    pub fn parse(bytes: &[u8]) -> BackupResult<(Self, usize)> {
        let mut cursor = Cursor::new(bytes);

        if cursor.take(MAGIC.len())? != MAGIC.as_slice() {
            return Err(corrupt("The backup archive header is not recognized."));
        }
        let format_version = cursor.u16()?;
        if format_version > FORMAT_VERSION {
            return Err(BackupError::new(
                BackupErrorCode::UnsupportedVersion,
                "This backup archive was written by a newer version.",
            ));
        }
        if format_version != FORMAT_VERSION {
            return Err(corrupt("The backup archive header is invalid."));
        }
        let kdf_id = cursor.u8()?;
        if kdf_id != KDF_ID_ARGON2ID {
            return Err(BackupError::new(
                BackupErrorCode::UnsupportedVersion,
                "This backup archive uses an unsupported key derivation.",
            ));
        }

        let m_cost_kib = cursor.u32()?;
        let t_cost = cursor.u32()?;
        let p_cost = cursor.u32()?;
        // Bounds keep a hostile header from asking Argon2 for an absurd amount
        // of memory or parallelism.
        if !(8..=1_048_576).contains(&m_cost_kib)
            || !(1..=64).contains(&t_cost)
            || !(1..=64).contains(&p_cost)
        {
            return Err(corrupt("The backup archive header is invalid."));
        }

        let salt_len = cursor.u8()?;
        if salt_len == 0 || salt_len > MAX_SALT_LEN {
            return Err(corrupt("The backup archive header is invalid."));
        }
        let salt = cursor.take(salt_len as usize)?.to_vec();

        let verifier_nonce: [u8; NONCE_LEN] = cursor
            .take(NONCE_LEN)?
            .try_into()
            .map_err(|_| corrupt("The backup archive header is invalid."))?;
        let verifier_ct_len = cursor.u32()?;
        if !(MIN_AEAD_TAG_LEN..=MAX_VERIFIER_CT_LEN).contains(&verifier_ct_len) {
            return Err(corrupt("The backup archive header is invalid."));
        }
        let verifier_ct = cursor.take(verifier_ct_len as usize)?.to_vec();

        let manifest_nonce: [u8; NONCE_LEN] = cursor
            .take(NONCE_LEN)?
            .try_into()
            .map_err(|_| corrupt("The backup archive header is invalid."))?;
        let manifest_ct_len = cursor.u64()?;
        if manifest_ct_len > MAX_MANIFEST_CT_LEN {
            return Err(corrupt("The backup archive manifest is too large."));
        }

        let end = cursor.position();
        if end > MAX_HEADER_BYTES {
            return Err(corrupt("The backup archive header is too large."));
        }

        Ok((
            Self {
                format_version,
                kdf_id,
                m_cost_kib,
                t_cost,
                p_cost,
                salt,
                verifier_nonce,
                verifier_ct,
                manifest_nonce,
                manifest_ct_len,
            },
            end,
        ))
    }
}

/// Build the chunk AAD from the stored header prefix. Split out so the reader
/// and writer share one recipe.
pub fn build_chunk_aad(
    header_prefix: &[u8],
    item_id: &str,
    package_path: &str,
    index: u64,
) -> Vec<u8> {
    let mut aad =
        Vec::with_capacity(header_prefix.len() + 5 + item_id.len() + package_path.len() + 8);
    aad.extend_from_slice(header_prefix);
    aad.extend_from_slice(CHUNK_DOMAIN);
    aad.extend_from_slice(item_id.as_bytes());
    aad.extend_from_slice(package_path.as_bytes());
    aad.extend_from_slice(&index.to_le_bytes());
    aad
}

/// Build a chunk nonce from a 16-byte file prefix and the chunk index.
pub fn chunk_nonce(prefix: &[u8; NONCE_PREFIX_LEN], index: u64) -> [u8; NONCE_LEN] {
    let mut nonce = [0u8; NONCE_LEN];
    nonce[..NONCE_PREFIX_LEN].copy_from_slice(prefix);
    nonce[NONCE_PREFIX_LEN..].copy_from_slice(&index.to_le_bytes());
    nonce
}

/// The number of 1 MiB chunks a payload of `bytes` occupies.
pub fn chunk_count(bytes: u64) -> u64 {
    if bytes == 0 {
        0
    } else {
        (bytes + CHUNK_SIZE - 1) / CHUNK_SIZE
    }
}

pub(crate) fn corrupt(message: &str) -> BackupError {
    BackupError::new(BackupErrorCode::Corrupt, message)
}

/// A bounds-checked reader over the header bytes.
struct Cursor<'a> {
    bytes: &'a [u8],
    offset: usize,
}

impl<'a> Cursor<'a> {
    fn new(bytes: &'a [u8]) -> Self {
        Self { bytes, offset: 0 }
    }

    fn position(&self) -> usize {
        self.offset
    }

    fn take(&mut self, len: usize) -> BackupResult<&'a [u8]> {
        let end = self
            .offset
            .checked_add(len)
            .ok_or_else(|| corrupt("The backup archive header is invalid."))?;
        let slice = self
            .bytes
            .get(self.offset..end)
            .ok_or_else(|| corrupt("The backup archive header is truncated."))?;
        self.offset = end;
        Ok(slice)
    }

    fn u8(&mut self) -> BackupResult<u8> {
        Ok(self.take(1)?[0])
    }

    fn u16(&mut self) -> BackupResult<u16> {
        let bytes = self.take(2)?;
        Ok(u16::from_le_bytes([bytes[0], bytes[1]]))
    }

    fn u32(&mut self) -> BackupResult<u32> {
        let bytes = self.take(4)?;
        Ok(u32::from_le_bytes([bytes[0], bytes[1], bytes[2], bytes[3]]))
    }

    fn u64(&mut self) -> BackupResult<u64> {
        let bytes = self.take(8)?;
        Ok(u64::from_le_bytes([
            bytes[0], bytes[1], bytes[2], bytes[3], bytes[4], bytes[5], bytes[6], bytes[7],
        ]))
    }
}
