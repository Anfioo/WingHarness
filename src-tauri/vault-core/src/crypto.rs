//! Cryptographic primitives for the vault.
//!
//! The file format is the one frozen in plan §5.1: a plaintext header that is
//! authenticated as associated data, one verifier ciphertext proving a password
//! is correct, and one XChaCha20-Poly1305 ciphertext per entry. Argon2id v19
//! derives the 32-byte master key from the password and the header salt.
//!
//! ## Associated data
//!
//! The verifier cannot include its own ciphertext in its AAD, so the two AAD
//! inputs differ slightly:
//!
//! - Verifier AAD is the *header prefix* followed by `b"verifier"`, where the
//!   prefix is `magic | format_version | kdf | m | t | p | salt_len | salt |
//!   verifier_nonce | entry_count`. The verifier ciphertext body (and its
//!   length field) is the AEAD output and therefore not part of the prefix.
//! - Entry AAD is the *full on-disk header* — the prefix with
//!   `verifier_ct_len | verifier_ct` inserted before `entry_count` — followed
//!   by `b"entry"` and the entry index as a little-endian `u32`.
//!
//! Both recipes are spelled out in `test-vectors.json`, which the Rust tests and
//! the A1 Python repair script share.
//!
//! ## Error split
//!
//! A verifier authentication failure is indistinguishable from a wrong password
//! (both change the key or the AAD), so it is reported as `wrong-password`. Once
//! the verifier passes, an entry that fails to authenticate or decode is
//! `corrupt`. Structural damage (magic, lengths, truncation) is `corrupt`, and a
//! newer `format_version` or `kdf_id` is `unsupported-version`.

use std::fmt;

use argon2::{Algorithm, Argon2, Params, Version};
use chacha20poly1305::{
    aead::{Aead, Payload},
    Key, KeyInit, XChaCha20Poly1305, XNonce,
};
use rand::{rngs::OsRng, RngCore};
use zeroize::Zeroizing;

use crate::error::{VaultError, VaultResult};
use crate::models::{entry_id, VaultEntry};

/// Length of the derived master key, in bytes.
pub const KEY_LEN: usize = 32;

/// Length of the random salt stored in the header, in bytes.
pub const SALT_LEN: usize = 32;

/// Length of every XChaCha20-Poly1305 nonce, in bytes.
pub const NONCE_LEN: usize = 24;

/// The verifier's fixed plaintext: a correct password reproduces it.
pub const VERIFIER_PLAINTEXT: &[u8] = b"whvault-verifier";

/// File magic: `WHVLT1` followed by a NUL (seven bytes, as in plan §5.1).
pub const MAGIC: &[u8; 7] = b"WHVLT1\0";

/// The only file format version this build writes or reads.
pub const FORMAT_VERSION: u16 = 1;

/// KDF identifier for Argon2id v19.
pub const KDF_ID_ARGON2ID: u8 = 1;

/// Argon2id memory cost in 1 KiB blocks (64 MiB).
pub const DEFAULT_M_COST_KIB: u32 = 65_536;
/// Argon2id iteration count.
pub const DEFAULT_T_COST: u32 = 3;
/// Argon2id parallelism.
pub const DEFAULT_P_COST: u32 = 4;

/// Upper bound on entries in one vault, from plan §5.1.
pub const MAX_ENTRIES: u32 = 10_000;

/// Upper bound on a header salt; the app writes 32.
const MAX_SALT_LEN: u8 = 64;
/// Upper bound on the verifier ciphertext (tag + the fixed plaintext).
const MAX_VERIFIER_CT_LEN: u32 = 4_096;
/// Upper bound on one entry ciphertext, to keep a hostile file from forcing a
/// huge allocation.
pub const MAX_ENTRY_CT_LEN: u32 = 4 * 1024 * 1024;

/// Domain separation for the verifier AAD.
const VERIFIER_DOMAIN: &[u8] = b"verifier";
/// Domain separation for entry AAD.
const ENTRY_DOMAIN: &[u8] = b"entry";

/// The Argon2id parameters stored in the header.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct KdfParams {
    pub m_cost_kib: u32,
    pub t_cost: u32,
    pub p_cost: u32,
}

impl KdfParams {
    pub const DEFAULT: Self = Self {
        m_cost_kib: DEFAULT_M_COST_KIB,
        t_cost: DEFAULT_T_COST,
        p_cost: DEFAULT_P_COST,
    };
}

/// The plaintext header. Everything here is authenticated: tampering with any
/// field makes the verifier or an entry fail to open.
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
    pub entry_count: u32,
}

impl fmt::Debug for Header {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter
            .debug_struct("Header")
            .field("format_version", &self.format_version)
            .field("kdf_id", &self.kdf_id)
            .field("m_cost_kib", &self.m_cost_kib)
            .field("t_cost", &self.t_cost)
            .field("p_cost", &self.p_cost)
            .field("salt_len", &self.salt.len())
            .field("verifier_ct_len", &self.verifier_ct.len())
            .field("entry_count", &self.entry_count)
            .finish()
    }
}

impl Header {
    pub fn params(&self) -> KdfParams {
        KdfParams {
            m_cost_kib: self.m_cost_kib,
            t_cost: self.t_cost,
            p_cost: self.p_cost,
        }
    }

    /// The verifier AAD input: the header prefix plus `b"verifier"`.
    pub fn verifier_aad(&self) -> Vec<u8> {
        let mut aad = self.aad_prefix();
        aad.extend_from_slice(VERIFIER_DOMAIN);
        aad
    }

    /// The full header as written to disk (and as entry AAD input).
    pub fn encode(&self) -> Vec<u8> {
        let mut out = self.aad_prefix_without_count();
        out.extend_from_slice(&(self.verifier_ct.len() as u32).to_le_bytes());
        out.extend_from_slice(&self.verifier_ct);
        out.extend_from_slice(&self.entry_count.to_le_bytes());
        out
    }

    /// The entry AAD input for one entry index.
    pub fn entry_aad(&self, index: u32) -> Vec<u8> {
        let mut aad = self.encode();
        aad.extend_from_slice(ENTRY_DOMAIN);
        aad.extend_from_slice(&index.to_le_bytes());
        aad
    }

    /// The verifier prefix: everything before the verifier ciphertext, with
    /// `entry_count` moved up so it is known before the verifier is sealed.
    fn aad_prefix(&self) -> Vec<u8> {
        let mut out = self.aad_prefix_without_count();
        out.extend_from_slice(&self.entry_count.to_le_bytes());
        out
    }

    fn aad_prefix_without_count(&self) -> Vec<u8> {
        let mut out = Vec::with_capacity(8 + 16 + self.salt.len() + NONCE_LEN + 4);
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
    /// bytes consumed.
    fn decode(bytes: &[u8]) -> VaultResult<(Self, usize)> {
        let mut cursor = Cursor::new(bytes);

        let magic = cursor.take(MAGIC.len())?;
        if magic != MAGIC.as_slice() {
            return Err(VaultError::corrupt());
        }
        let format_version = cursor.u16()?;
        if format_version > FORMAT_VERSION {
            return Err(VaultError::unsupported_version());
        }
        if format_version != FORMAT_VERSION {
            return Err(VaultError::corrupt());
        }
        let kdf_id = cursor.u8()?;
        if kdf_id != KDF_ID_ARGON2ID {
            return Err(VaultError::unsupported_version());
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
            return Err(VaultError::corrupt());
        }
        let salt_len = cursor.u8()?;
        if salt_len == 0 || salt_len > MAX_SALT_LEN {
            return Err(VaultError::corrupt());
        }
        let salt = cursor.take(salt_len as usize)?.to_vec();

        let verifier_nonce: [u8; NONCE_LEN] = cursor
            .take(NONCE_LEN)?
            .try_into()
            .map_err(|_| VaultError::corrupt())?;
        let verifier_ct_len = cursor.u32()?;
        if verifier_ct_len == 0 || verifier_ct_len > MAX_VERIFIER_CT_LEN {
            return Err(VaultError::corrupt());
        }
        let verifier_ct = cursor.take(verifier_ct_len as usize)?.to_vec();

        let entry_count = cursor.u32()?;
        if entry_count > MAX_ENTRIES {
            return Err(VaultError::corrupt());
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
                entry_count,
            },
            cursor.position(),
        ))
    }
}

/// One encrypted entry, as it sits after the header.
#[derive(Clone, PartialEq, Eq)]
pub struct SealedEntry {
    pub nonce: [u8; NONCE_LEN],
    pub ciphertext: Vec<u8>,
}

impl fmt::Debug for SealedEntry {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter
            .debug_struct("SealedEntry")
            .field("nonce", &"<binary>")
            .field("ciphertext_len", &self.ciphertext.len())
            .finish()
    }
}

/// Derive the master key with Argon2id v19.
pub fn derive_key(
    password: &[u8],
    salt: &[u8],
    params: KdfParams,
) -> VaultResult<Zeroizing<[u8; KEY_LEN]>> {
    let params = Params::new(
        params.m_cost_kib,
        params.t_cost,
        params.p_cost,
        Some(KEY_LEN),
    )
    .map_err(|error| VaultError::internal(format!("Invalid Argon2 parameters: {error}")))?;
    let argon = Argon2::new(Algorithm::Argon2id, Version::V0x13, params);
    let mut key = Zeroizing::new([0u8; KEY_LEN]);
    argon
        .hash_password_into(password, salt, key.as_mut())
        .map_err(|error| VaultError::internal(format!("Argon2 key derivation failed: {error}")))?;
    Ok(key)
}

/// Build a fresh header for `password`, returning it and the derived key.
///
/// The verifier is computed here, so the returned header is complete and its
/// `entry_count` must already match the number of entries that will be sealed.
pub fn create_header(
    password: &[u8],
    entry_count: u32,
) -> VaultResult<(Header, Zeroizing<[u8; KEY_LEN]>)> {
    let salt = random_bytes(SALT_LEN);
    let nonce = random_nonce();
    create_header_with(password, entry_count, KdfParams::DEFAULT, &salt, &nonce)
}

/// The deterministic core of [`create_header`], used by the shared test vectors.
pub(crate) fn create_header_with(
    password: &[u8],
    entry_count: u32,
    params: KdfParams,
    salt: &[u8],
    verifier_nonce: &[u8; NONCE_LEN],
) -> VaultResult<(Header, Zeroizing<[u8; KEY_LEN]>)> {
    let key = derive_key(password, salt, params)?;
    let mut header = Header {
        format_version: FORMAT_VERSION,
        kdf_id: KDF_ID_ARGON2ID,
        m_cost_kib: params.m_cost_kib,
        t_cost: params.t_cost,
        p_cost: params.p_cost,
        salt: salt.to_vec(),
        verifier_nonce: *verifier_nonce,
        verifier_ct: Vec::new(),
        entry_count,
    };
    let aad = header.verifier_aad();
    header.verifier_ct = seal(&key, &aad, verifier_nonce, VERIFIER_PLAINTEXT)?;
    Ok((header, key))
}

/// Re-seal the verifier after the header changed (for example because
/// `entry_count` did).
///
/// The verifier authenticates the header, including the entry count, so it must
/// be rebuilt with a fresh nonce whenever the header changes. The caller has the
/// key in memory; without it the header cannot be re-sealed.
pub(crate) fn reseal_verifier(key: &[u8; KEY_LEN], header: &mut Header) -> VaultResult<()> {
    let nonce = random_nonce();
    header.verifier_nonce = nonce;
    header.verifier_ct = seal(key, &header.verifier_aad(), &nonce, VERIFIER_PLAINTEXT)?;
    Ok(())
}

/// Verify a password against the header's verifier and return the key.
pub fn verify_password(header: &Header, password: &[u8]) -> VaultResult<Zeroizing<[u8; KEY_LEN]>> {
    let key = derive_key(password, &header.salt, header.params())?;
    if !verifier_matches(header, &key) {
        return Err(VaultError::wrong_password());
    }
    Ok(key)
}

/// Whether `key` (e.g. one loaded from the OS keychain) matches the header.
pub fn verify_key(header: &Header, key: &[u8; KEY_LEN]) -> bool {
    verifier_matches(header, key)
}

fn verifier_matches(header: &Header, key: &[u8; KEY_LEN]) -> bool {
    let aad = header.verifier_aad();
    match open(key, &aad, &header.verifier_nonce, &header.verifier_ct) {
        Ok(plaintext) => plaintext.as_slice() == VERIFIER_PLAINTEXT,
        Err(()) => false,
    }
}

/// Encrypt every entry with fresh nonces.
///
/// `header.entry_count` must already equal `entries.len()`; the caller updates
/// it before sealing because the value is authenticated by every entry AAD.
pub fn seal_entries(
    key: &[u8; KEY_LEN],
    header: &Header,
    entries: &[VaultEntry],
) -> VaultResult<Vec<SealedEntry>> {
    if header.entry_count as usize != entries.len() {
        return Err(VaultError::internal(
            "The header entry count does not match the entry list.",
        ));
    }

    let mut sealed = Vec::with_capacity(entries.len());
    for (index, entry) in entries.iter().enumerate() {
        let nonce = random_nonce();
        sealed.push(seal_entry(key, header, index as u32, &nonce, entry)?);
    }
    Ok(sealed)
}

/// Seal one entry with an explicit nonce (test vectors use this).
pub(crate) fn seal_entry(
    key: &[u8; KEY_LEN],
    header: &Header,
    index: u32,
    nonce: &[u8; NONCE_LEN],
    entry: &VaultEntry,
) -> VaultResult<SealedEntry> {
    let plaintext =
        Zeroizing::new(serde_json::to_vec(entry).map_err(|error| {
            VaultError::internal(format!("Could not encode an entry: {error}"))
        })?);
    let aad = header.entry_aad(index);
    let ciphertext = seal(key, &aad, nonce, plaintext.as_slice())?;
    Ok(SealedEntry {
        nonce: *nonce,
        ciphertext,
    })
}

/// Decrypt every entry with the key that already passed the verifier.
pub fn open_entries(
    key: &[u8; KEY_LEN],
    header: &Header,
    sealed: &[SealedEntry],
) -> VaultResult<Vec<VaultEntry>> {
    if header.entry_count as usize != sealed.len() {
        return Err(VaultError::corrupt());
    }

    let mut entries = Vec::with_capacity(sealed.len());
    for (index, entry) in sealed.iter().enumerate() {
        let aad = header.entry_aad(index as u32);
        let plaintext = Zeroizing::new(
            open(key, &aad, &entry.nonce, &entry.ciphertext).map_err(|_| VaultError::corrupt())?,
        );
        let decoded: VaultEntry =
            serde_json::from_slice(plaintext.as_slice()).map_err(|_| VaultError::corrupt())?;
        let expected = entry_id(decoded.module, &decoded.owner_id, &decoded.field);
        if decoded.id != expected {
            return Err(VaultError::corrupt());
        }
        entries.push(decoded);
    }
    Ok(entries)
}

fn seal(
    key: &[u8; KEY_LEN],
    aad: &[u8],
    nonce: &[u8; NONCE_LEN],
    plaintext: &[u8],
) -> VaultResult<Vec<u8>> {
    let cipher = XChaCha20Poly1305::new(&Key::from(*key));
    cipher
        .encrypt(
            &XNonce::from(*nonce),
            Payload {
                msg: plaintext,
                aad,
            },
        )
        .map_err(|_| VaultError::internal("Encryption failed."))
}

fn open(
    key: &[u8; KEY_LEN],
    aad: &[u8],
    nonce: &[u8; NONCE_LEN],
    ciphertext: &[u8],
) -> Result<Vec<u8>, ()> {
    let cipher = XChaCha20Poly1305::new(&Key::from(*key));
    cipher
        .decrypt(
            &XNonce::from(*nonce),
            Payload {
                msg: ciphertext,
                aad,
            },
        )
        .map_err(|_| ())
}

fn random_bytes(len: usize) -> Vec<u8> {
    let mut bytes = vec![0u8; len];
    OsRng.fill_bytes(&mut bytes);
    bytes
}

fn random_nonce() -> [u8; NONCE_LEN] {
    let mut nonce = [0u8; NONCE_LEN];
    OsRng.fill_bytes(&mut nonce);
    nonce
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

    fn take(&mut self, len: usize) -> VaultResult<&'a [u8]> {
        let end = self
            .offset
            .checked_add(len)
            .ok_or_else(VaultError::corrupt)?;
        let slice = self
            .bytes
            .get(self.offset..end)
            .ok_or_else(VaultError::corrupt)?;
        self.offset = end;
        Ok(slice)
    }

    fn u8(&mut self) -> VaultResult<u8> {
        Ok(self.take(1)?[0])
    }

    fn u16(&mut self) -> VaultResult<u16> {
        let bytes = self.take(2)?;
        Ok(u16::from_le_bytes([bytes[0], bytes[1]]))
    }

    fn u32(&mut self) -> VaultResult<u32> {
        let bytes = self.take(4)?;
        Ok(u32::from_le_bytes([bytes[0], bytes[1], bytes[2], bytes[3]]))
    }
}

/// Expose the header decoder to the store without making it public API.
pub(crate) fn decode_header(bytes: &[u8]) -> VaultResult<(Header, usize)> {
    Header::decode(bytes)
}

