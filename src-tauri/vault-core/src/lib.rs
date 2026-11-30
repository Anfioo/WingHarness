//! The credential vault engine.
//!
//! The crate owns the on-disk vault format (`vault.whv`), the Argon2id /
//! XChaCha20-Poly1305 primitives behind it, the process-wide unlocked state and
//! the OS-keychain "remember this device" entry. It has no Tauri dependency: the
//! root crate hands it the data directory once through [`engine::init`], and the
//! module crates read secrets through the free
//! [`engine::secret`] / [`engine::set_secret`] / [`engine::remove_owner`]
//! functions.
//!
//! A0 ships the public surface as compiling stubs; B1 fills in `crypto`,
//! `store`, `engine` and `keychain` from W1 on.

pub mod crypto;
pub mod engine;
pub mod error;
pub mod keychain;
pub mod models;
pub mod paths;
pub mod store;

pub use engine::VaultEngine;
pub use error::{VaultError, VaultErrorCode, VaultResult};
pub use models::*;
