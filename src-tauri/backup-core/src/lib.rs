//! The encrypted backup engine.
//!
//! The crate owns the whole backup feature outside Tauri: the `.whz` container
//! format, the module catalog, the creation pipeline, the pre-init restore
//! engine, the post-restore path rewriting, history and cleanup. It has no Tauri
//! dependency; the root crate hands it the backup data directory once through
//! [`init`] and drives it through the functions frozen in the plan's §6.4.
//!
//! A0 ships the public surface as compiling stubs: the interfaces are fixed so
//! the W1–W3 lanes can fill in each module without touching the root crate.

pub mod catalog;
pub mod cleanup;
pub mod container;
pub mod create;
pub mod error;
pub mod external;
pub mod history;
pub mod manifest;
pub mod models;
pub mod paths;
pub mod restore;
pub mod rewrite;
pub mod sanitize;
pub mod sqlite;
pub mod startup;

use std::path::PathBuf;

pub use error::{BackupError, BackupErrorCode, BackupResult};
pub use models::*;

/// Publish the backup data directory (`<data dir>/backup`). Called once from
/// the root crate's setup hook, after `config::init` resolved the data
/// directory.
pub fn init(dir: PathBuf) {
    let _ = paths::CONFIG_DIR.set(dir);
}
