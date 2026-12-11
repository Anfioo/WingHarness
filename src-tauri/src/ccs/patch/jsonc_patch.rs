//! JSONC patch operations (A0 stub).
//!
//! B2 replaces this with a comment-preserving port of cc-switch's
//! `src-tauri/src/jsonc_document.rs` (MIT). Until then the stub delegates to the
//! plain JSON implementation, which keeps existing JSON-only configs working.

use super::json_patch;
use super::PatchOp;

/// Applies patch operations to JSONC text.
pub fn apply(contents: &str, ops: &[PatchOp]) -> Result<String, String> {
    json_patch::apply(contents, ops)
}

/// Enumerates floor removals for JSONC text.
pub fn floor_removals(contents: &str, is_floor: &dyn Fn(&[String]) -> bool) -> Vec<PatchOp> {
    json_patch::floor_removals(contents, is_floor)
}
