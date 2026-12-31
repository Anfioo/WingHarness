#[cfg(all(test, windows))]
pub(crate) mod atomic_replace;
pub mod commands;
pub(crate) mod exclusion_paths;
mod scan_exclusions;
pub use scan_exclusions::ScanExclusionOptions;
mod directory_selection;
pub(crate) mod metadata;
pub mod models;
pub(crate) mod permanent_delete;
#[cfg(windows)]
pub(crate) mod permanent_delete_diagnostics;

#[cfg(test)]
pub use models::PermanentDeleteFailureStage;
pub use models::{
    PermanentDeleteBatchResult, PermanentDeleteCandidate, PermanentDeleteFailure,
    PermanentDeleteFailureReason,
};
