//! The recycle-bin wrapper. Every delete in this module goes through here.
//!
//! A0 stub; B1 implements it.

use std::path::Path;

use crate::error::{ArchiveError, ArchiveResult};

/// Move `path` to the recycle bin. A failure never falls back to `remove_dir_all`.
pub fn move_to_trash(_path: &Path) -> ArchiveResult<()> {
    Err(ArchiveError::not_implemented())
}
