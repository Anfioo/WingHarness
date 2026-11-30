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

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::{VaultKind, VaultModule};
    use crate::VaultErrorCode;

    fn hex_encode(bytes: &[u8]) -> String {
        let mut out = String::with_capacity(bytes.len() * 2);
        for byte in bytes {
            out.push_str(&format!("{byte:02x}"));
        }
        out
    }

    fn from_hex(text: &str) -> Vec<u8> {
        assert!(text.len() % 2 == 0, "odd hex length");
        (0..text.len())
            .step_by(2)
            .map(|index| u8::from_str_radix(&text[index..index + 2], 16).expect("hex"))
            .collect()
    }

    fn sample_entry(owner: &str, field: &str, value: &str) -> VaultEntry {
        VaultEntry {
            id: entry_id(VaultModule::Servers, owner, field),
            module: VaultModule::Servers,
            owner_id: owner.to_string(),
            field: field.to_string(),
            kind: VaultKind::Password,
            label: owner.to_string(),
            username: Some("alice".to_string()),
            value: Zeroizing::new(value.to_string()),
            created_at: 1_700_000_000_000,
            updated_at: 1_700_000_000_100,
        }
    }

    const VECTOR_PASSWORD: &str = "correct horse battery staple";
    const VECTOR_SALT: [u8; SALT_LEN] = [
        0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24,
        25, 26, 27, 28, 29, 30, 31,
    ];
    const VECTOR_VERIFIER_NONCE_EMPTY: [u8; NONCE_LEN] = [
        32, 33, 34, 35, 36, 37, 38, 39, 40, 41, 42, 43, 44, 45, 46, 47, 48, 49, 50, 51, 52, 53, 54,
        55,
    ];
    const VECTOR_VERIFIER_NONCE_SINGLE: [u8; NONCE_LEN] = [
        56, 57, 58, 59, 60, 61, 62, 63, 64, 65, 66, 67, 68, 69, 70, 71, 72, 73, 74, 75, 76, 77, 78,
        79,
    ];
    const VECTOR_ENTRY_NONCE: [u8; NONCE_LEN] = [
        80, 81, 82, 83, 84, 85, 86, 87, 88, 89, 90, 91, 92, 93, 94, 95, 96, 97, 98, 99, 100, 101,
        102, 103,
    ];

    fn vector_entry() -> VaultEntry {
        VaultEntry {
            id: "servers:demo-profile:password".to_string(),
            module: VaultModule::Servers,
            owner_id: "demo-profile".to_string(),
            field: "password".to_string(),
            kind: VaultKind::Password,
            label: "Demo profile".to_string(),
            username: Some("alice".to_string()),
            value: Zeroizing::new("s3cr3t-value".to_string()),
            created_at: 1_700_000_000_000,
            updated_at: 1_700_000_000_100,
        }
    }

    fn round_trip_header(count: u32) -> (Header, Zeroizing<[u8; KEY_LEN]>, Vec<VaultEntry>) {
        let entries = (0..count)
            .map(|index| {
                sample_entry(
                    &format!("owner-{index}"),
                    "password",
                    &format!("value-{index}"),
                )
            })
            .collect::<Vec<_>>();
        let (header, key) = create_header(VECTOR_PASSWORD.as_bytes(), count).expect("header");
        (header, key, entries)
    }

    #[test]
    fn round_trips_entries() {
        let (header, key, entries) = round_trip_header(2);
        let sealed = seal_entries(&key, &header, &entries).expect("seal");
        let opened = open_entries(&key, &header, &sealed).expect("open");
        assert_eq!(opened, entries);
    }

    #[test]
    fn a_wrong_password_is_rejected() {
        let (header, _key) = create_header(b"correct-password", 0).expect("header");
        let error = verify_password(&header, b"wrong-password").expect_err("wrong password");
        assert_eq!(error.code, VaultErrorCode::WrongPassword);
    }

    #[test]
    fn a_tampered_entry_is_corrupt() {
        let (header, key, entries) = round_trip_header(1);
        let mut sealed = seal_entries(&key, &header, &entries).expect("seal");
        sealed[0].ciphertext[0] ^= 0x01;
        let error = open_entries(&key, &header, &sealed).expect_err("tampered entry");
        assert_eq!(error.code, VaultErrorCode::Corrupt);
    }

    #[test]
    fn a_reordered_entry_is_corrupt() {
        let (header, key, entries) = round_trip_header(2);
        let mut sealed = seal_entries(&key, &header, &entries).expect("seal");
        sealed.swap(0, 1);
        let error = open_entries(&key, &header, &sealed).expect_err("reordered entries");
        assert_eq!(error.code, VaultErrorCode::Corrupt);
    }

    #[test]
    fn a_tampered_verifier_is_rejected() {
        let (mut header, _key) = create_header(b"correct-password", 0).expect("header");
        header.verifier_ct[0] ^= 0x01;
        let error = verify_password(&header, b"correct-password").expect_err("tampered verifier");
        // A verifier failure is indistinguishable from a wrong password.
        assert_eq!(error.code, VaultErrorCode::WrongPassword);
    }

    #[test]
    fn a_tampered_salt_is_rejected() {
        let (mut header, _key) = create_header(b"correct-password", 0).expect("header");
        header.salt[0] ^= 0x01;
        let error = verify_password(&header, b"correct-password").expect_err("tampered salt");
        assert_eq!(error.code, VaultErrorCode::WrongPassword);
    }

    #[test]
    fn resealing_keeps_the_password_valid_after_the_entry_count_changes() {
        let (mut header, key) = create_header(b"correct-password", 0).expect("header");
        header.entry_count = 3;
        // Without a reseal the verifier no longer matches the header.
        assert!(verify_password(&header, b"correct-password").is_err());

        reseal_verifier(&key, &mut header).expect("reseal");
        let derived = verify_password(&header, b"correct-password").expect("verify");
        assert_eq!(derived[..], key[..]);
    }

    #[test]
    fn a_newer_format_version_is_unsupported() {
        let (header, _key) = create_header(b"correct-password", 0).expect("header");
        let mut bytes = header.encode();
        let version_at = MAGIC.len();
        bytes[version_at..version_at + 2].copy_from_slice(&2u16.to_le_bytes());
        let error = decode_header(&bytes).expect_err("newer version");
        assert_eq!(error.code, VaultErrorCode::UnsupportedVersion);
    }

    #[test]
    fn a_zero_salt_length_is_corrupt() {
        let (header, _key) = create_header(b"correct-password", 0).expect("header");
        let mut bytes = header.encode();
        // magic(7) + version(2) + kdf(1) + m/t/p(12) puts salt_len at 22.
        bytes[MAGIC.len() + 15] = 0;
        let error = decode_header(&bytes).expect_err("zero salt");
        assert_eq!(error.code, VaultErrorCode::Corrupt);
    }

    #[test]
    fn an_oversized_entry_count_is_corrupt() {
        let (header, _key) = create_header(b"correct-password", 0).expect("header");
        let mut bytes = header.encode();
        let end = bytes.len();
        bytes[end - 4..].copy_from_slice(&(MAX_ENTRIES + 1).to_le_bytes());
        let error = decode_header(&bytes).expect_err("oversized count");
        assert_eq!(error.code, VaultErrorCode::Corrupt);
    }

    #[test]
    fn out_of_range_kdf_bounds_are_corrupt() {
        let (header, _key) = create_header(b"correct-password", 0).expect("header");
        let mut bytes = header.encode();
        bytes[MAGIC.len() + 3..MAGIC.len() + 7].copy_from_slice(&0u32.to_le_bytes());
        let error = decode_header(&bytes).expect_err("zero memory cost");
        assert_eq!(error.code, VaultErrorCode::Corrupt);
    }

    #[test]
    fn an_unknown_kdf_is_unsupported() {
        let (header, _key) = create_header(b"correct-password", 0).expect("header");
        let mut bytes = header.encode();
        let kdf_at = MAGIC.len() + 2;
        bytes[kdf_at] = 9;
        let error = decode_header(&bytes).expect_err("unknown kdf");
        assert_eq!(error.code, VaultErrorCode::UnsupportedVersion);
    }

    #[test]
    fn a_bad_magic_is_corrupt() {
        let (header, _key) = create_header(b"correct-password", 0).expect("header");
        let mut bytes = header.encode();
        bytes[0] ^= 0x01;
        let error = decode_header(&bytes).expect_err("bad magic");
        assert_eq!(error.code, VaultErrorCode::Corrupt);
    }

    #[test]
    fn a_truncated_header_is_corrupt() {
        let (header, _key) = create_header(b"correct-password", 0).expect("header");
        let bytes = header.encode();
        let error = decode_header(&bytes[..5]).expect_err("truncated header");
        assert_eq!(error.code, VaultErrorCode::Corrupt);
    }

    #[test]
    fn the_shared_vectors_match() {
        let document: serde_json::Value =
            serde_json::from_str(include_str!("../test-vectors.json")).expect("test vectors json");
        let kdf = &document["kdf"];
        let password = kdf["password_utf8"].as_str().expect("password");
        let salt = from_hex(kdf["salt_hex"].as_str().expect("salt"));
        let params = KdfParams {
            m_cost_kib: kdf["m_cost_kib"].as_u64().expect("m") as u32,
            t_cost: kdf["t_cost"].as_u64().expect("t") as u32,
            p_cost: kdf["p_cost"].as_u64().expect("p") as u32,
        };

        let derived = derive_key(password.as_bytes(), &salt, params).expect("derive");
        assert_eq!(
            hex_encode(&derived[..]),
            kdf["key_hex"].as_str().expect("key")
        );

        let vectors = document["vectors"].as_array().expect("vectors");
        assert!(!vectors.is_empty(), "the vector file must not be empty");

        for vector in vectors {
            let count = vector["entry_count"].as_u64().expect("entry_count") as u32;
            let nonce: [u8; NONCE_LEN] =
                from_hex(vector["verifier_nonce_hex"].as_str().expect("nonce"))
                    .try_into()
                    .expect("24-byte verifier nonce");
            let (header, key) =
                create_header_with(password.as_bytes(), count, params, &salt, &nonce)
                    .expect("header");
            assert_eq!(hex_encode(&key[..]), kdf["key_hex"].as_str().expect("key"));
            assert_eq!(
                hex_encode(&header.verifier_aad()),
                vector["verifier_aad_hex"].as_str().expect("verifier aad")
            );
            assert_eq!(
                hex_encode(&header.verifier_ct),
                vector["verifier_ciphertext_hex"]
                    .as_str()
                    .expect("verifier ct")
            );

            if count == 1 {
                let entry = vector_entry();
                assert_eq!(
                    serde_json::to_string(&entry).expect("entry json"),
                    vector["entry_plaintext_json"]
                        .as_str()
                        .expect("entry plaintext")
                );
                let entry_nonce: [u8; NONCE_LEN] =
                    from_hex(vector["entry_nonce_hex"].as_str().expect("entry nonce"))
                        .try_into()
                        .expect("24-byte entry nonce");
                assert_eq!(
                    hex_encode(&header.entry_aad(0)),
                    vector["entry_aad_hex"].as_str().expect("entry aad")
                );
                let sealed = seal_entry(&key, &header, 0, &entry_nonce, &entry).expect("seal");
                assert_eq!(
                    hex_encode(&sealed.ciphertext),
                    vector["entry_ciphertext_hex"]
                        .as_str()
                        .expect("entry ciphertext")
                );
                assert_eq!(
                    open_entries(&key, &header, &[sealed]).expect("open"),
                    vec![entry]
                );
            }
        }
    }

    /// Prints `test-vectors.json`; run with
    /// `cargo test -p vault-core generate_vectors -- --ignored --nocapture`.
    #[test]
    #[ignore = "writes the shared vector file"]
    fn generate_vectors() {
        let params = KdfParams::DEFAULT;
        let (empty_header, key) = create_header_with(
            VECTOR_PASSWORD.as_bytes(),
            0,
            params,
            &VECTOR_SALT,
            &VECTOR_VERIFIER_NONCE_EMPTY,
        )
        .expect("empty header");
        let (single_header, _) = create_header_with(
            VECTOR_PASSWORD.as_bytes(),
            1,
            params,
            &VECTOR_SALT,
            &VECTOR_VERIFIER_NONCE_SINGLE,
        )
        .expect("single header");
        let entry = vector_entry();
        let sealed =
            seal_entry(&key, &single_header, 0, &VECTOR_ENTRY_NONCE, &entry).expect("seal");

        let document = serde_json::json!({
            "format": "WingHarness vault test vectors (format v1)",
            "description": "Shared by the vault-core Rust tests and the A1 Python repair script. Byte strings are lowercase hex.",
            "aad": {
                "verifier": "header prefix || 'verifier'. The prefix is magic(7 bytes: 57 48 56 4c 54 31 00) || format_version u16le || kdf_id u8 || m_cost_kib u32le || t_cost u32le || p_cost u32le || salt_len u8 || salt || verifier_nonce(24) || entry_count u32le. The verifier ct_len and ciphertext are the AEAD output, so they are not part of the AAD.",
                "entry": "full on-disk header || 'entry' || entry_index u32le. The full header is magic(7) || format_version u16le || kdf_id u8 || m_cost_kib u32le || t_cost u32le || p_cost u32le || salt_len u8 || salt || verifier_nonce(24) || verifier_ct_len u32le || verifier_ct || entry_count u32le."
            },
            "kdf": {
                "algorithm": "argon2id",
                "version": 19,
                "m_cost_kib": params.m_cost_kib,
                "t_cost": params.t_cost,
                "p_cost": params.p_cost,
                "password_utf8": VECTOR_PASSWORD,
                "salt_hex": hex_encode(&VECTOR_SALT),
                "key_hex": hex_encode(&key[..]),
                "output_len": KEY_LEN,
            },
            "vectors": [
                {
                    "name": "empty-vault",
                    "entry_count": 0,
                    "verifier_nonce_hex": hex_encode(&VECTOR_VERIFIER_NONCE_EMPTY),
                    "verifier_aad_hex": hex_encode(&empty_header.verifier_aad()),
                    "verifier_ciphertext_hex": hex_encode(&empty_header.verifier_ct),
                },
                {
                    "name": "one-entry",
                    "entry_count": 1,
                    "verifier_nonce_hex": hex_encode(&VECTOR_VERIFIER_NONCE_SINGLE),
                    "verifier_aad_hex": hex_encode(&single_header.verifier_aad()),
                    "verifier_ciphertext_hex": hex_encode(&single_header.verifier_ct),
                    "entry_index": 0,
                    "entry_nonce_hex": hex_encode(&VECTOR_ENTRY_NONCE),
                    "entry_plaintext_json": serde_json::to_string(&entry).expect("entry json"),
                    "entry_aad_hex": hex_encode(&single_header.entry_aad(0)),
                    "entry_ciphertext_hex": hex_encode(&sealed.ciphertext),
                }
            ]
        });
        println!("{}", serde_json::to_string_pretty(&document).expect("json"));
    }
}
