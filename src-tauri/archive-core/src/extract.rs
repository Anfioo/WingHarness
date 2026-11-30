//! Single-layer extraction, the nested loop and the rollback policy.
//!
//! A0 stub; B2 implements it.

use std::path::Path;

use crate::error::{ArchiveError, ArchiveResult};
use crate::models::{ArchiveCollision, TaskRuntime, TaskSink};

/// The knobs one extraction run takes from its request and the settings.
pub struct ArchiveExtractOptions {
    pub nested: bool,
    pub flatten: bool,
    pub in_place: bool,
    pub collision: ArchiveCollision,
}

/// Run one extraction task, reporting progress and logs through `sink`.
pub fn run(
    _exe: &Path,
    _task: &mut TaskRuntime,
    _options: &ArchiveExtractOptions,
    _sink: TaskSink<'_>,
) -> ArchiveResult<()> {
    Err(ArchiveError::not_implemented())
}
