//! Destination derivation: the sibling folder, the in-place folder, the `(n)`
//! collision suffix and the single-subfolder flatten.
//!
//! A0 stub; B2 implements it.

use std::path::{Path, PathBuf};

use crate::error::{ArchiveError, ArchiveResult};

/// The sibling folder named after the archive (`foo.zip` -> `foo`).
pub fn extract_sibling_target(input: &Path) -> PathBuf {
    input.with_extension("")
}

/// The folder the archive itself sits in.
pub fn extract_in_place_target(input: &Path) -> PathBuf {
    input
        .parent()
        .map(Path::to_path_buf)
        .unwrap_or_else(|| PathBuf::from("."))
}

/// `path`, or `path (1)`, `path (2)`, ... when it already exists.
pub fn with_collision_suffix(path: &Path) -> PathBuf {
    path.to_path_buf()
}

/// Lift a single subfolder's contents into `dir`.
pub fn flatten_single_subdir(_dir: &Path) -> ArchiveResult<()> {
    Err(ArchiveError::not_implemented())
}
