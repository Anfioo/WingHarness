//! Cryptographic primitives for the vault.
//!
//! B1 fills this module in W1: Argon2id key derivation, XChaCha20-Poly1305
//! sealing and opening, and the header/verifier layout from plan §5.1. A0 only
//! freezes the shared size constants so the store and engine can name them.

/// Length of the derived master key, in bytes.
pub const KEY_LEN: usize = 32;

/// Length of the random salt stored in the header, in bytes.
pub const SALT_LEN: usize = 32;

/// Length of every XChaCha20-Poly1305 nonce, in bytes.
pub const NONCE_LEN: usize = 24;

/// The verifier's fixed plaintext: a correct password reproduces it.
pub const VERIFIER_PLAINTEXT: &[u8] = b"whvault-verifier";
