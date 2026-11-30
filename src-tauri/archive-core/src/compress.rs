//! The six compression formats, their arguments and the output validation.
//!
//! A0 stub; B3 implements it.

use std::path::{Path, PathBuf};

use crate::error::{ArchiveError, ArchiveResult};
use crate::models::ArchiveCompressRequest;

/// The `7z` arguments for one compression run.
pub fn build_args(
    _request: &ArchiveCompressRequest,
    _output: &Path,
    _inputs: &[PathBuf],
) -> ArchiveResult<Vec<String>> {
    Err(ArchiveError::not_implemented())
}

/// The output path: the request's own, or a sibling named after the input.
pub fn resolve_output(
    _request: &ArchiveCompressRequest,
    _inputs: &[PathBuf],
) -> ArchiveResult<PathBuf> {
    Err(ArchiveError::not_implemented())
}

/// The common ancestor of every input; the child runs with it as its cwd so the
/// archive stores relative paths.
pub fn workdir(_inputs: &[PathBuf]) -> PathBuf {
    PathBuf::new()
}

/// Refuse formats, passwords and outputs that cannot work together.
pub fn validate(_request: &ArchiveCompressRequest, _inputs: &[PathBuf]) -> ArchiveResult<()> {
    Err(ArchiveError::not_implemented())
}
