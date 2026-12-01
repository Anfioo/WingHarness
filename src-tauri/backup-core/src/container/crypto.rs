//! Cryptographic primitives for the `.whz` container.
//!
//! Argon2id v19 derives a 32-byte key from the password and the header salt;
//! XChaCha20-Poly1305 seals the verifier, the manifest and every payload chunk.
//! The password is only used while the key is derived; the key itself lives in a
//! [`Zeroizing`] buffer so it is cleared when the owning value drops.

use argon2::{Algorithm, Argon2, Params, Version};
use chacha20poly1305::{
    aead::{Aead, Payload},
    Key, KeyInit, XChaCha20Poly1305, XNonce,
};
use rand::{rngs::OsRng, RngCore};
use zeroize::Zeroizing;

use crate::error::{BackupError, BackupErrorCode, BackupResult};

use super::header::{KdfParams, KEY_LEN, NONCE_LEN};

/// Derive the archive key with Argon2id v19.
pub fn derive_key(
    password: &[u8],
    salt: &[u8],
    params: KdfParams,
) -> BackupResult<Zeroizing<[u8; KEY_LEN]>> {
    let params = Params::new(
        params.m_cost_kib,
        params.t_cost,
        params.p_cost,
        Some(KEY_LEN),
    )
    .map_err(|error| BackupError::internal(format!("Invalid Argon2 parameters: {error}")))?;
    let argon = Argon2::new(Algorithm::Argon2id, Version::V0x13, params);
    let mut key = Zeroizing::new([0u8; KEY_LEN]);
    argon
        .hash_password_into(password, salt, key.as_mut())
        .map_err(|error| BackupError::internal(format!("Argon2 key derivation failed: {error}")))?;
    Ok(key)
}

/// Encrypt `plaintext` with XChaCha20-Poly1305.
pub fn seal(
    key: &[u8; KEY_LEN],
    nonce: &[u8; NONCE_LEN],
    aad: &[u8],
    plaintext: &[u8],
) -> BackupResult<Vec<u8>> {
    let cipher = XChaCha20Poly1305::new(&Key::from(*key));
    cipher
        .encrypt(
            &XNonce::from(*nonce),
            Payload {
                msg: plaintext,
                aad,
            },
        )
        .map_err(|_| BackupError::internal("Encryption failed."))
}

/// Decrypt one AEAD message. Any authentication failure is `corrupt`; callers
/// that are checking a password map it to `wrong-password` instead.
pub fn open(
    key: &[u8; KEY_LEN],
    nonce: &[u8; NONCE_LEN],
    aad: &[u8],
    ciphertext: &[u8],
) -> BackupResult<Vec<u8>> {
    let cipher = XChaCha20Poly1305::new(&Key::from(*key));
    cipher
        .decrypt(
            &XNonce::from(*nonce),
            Payload {
                msg: ciphertext,
                aad,
            },
        )
        .map_err(|_| {
            BackupError::new(
                BackupErrorCode::Corrupt,
                "The backup archive failed its integrity check.",
            )
        })
}

/// `len` random bytes from the operating system.
pub fn random_bytes(len: usize) -> Vec<u8> {
    let mut bytes = vec![0u8; len];
    OsRng.fill_bytes(&mut bytes);
    bytes
}

/// A random 24-byte nonce.
pub fn random_nonce() -> [u8; NONCE_LEN] {
    let mut nonce = [0u8; NONCE_LEN];
    OsRng.fill_bytes(&mut nonce);
    nonce
}
