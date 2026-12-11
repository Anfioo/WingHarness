//! Claude Desktop projection (A0 stub).
//!
//! B7 implements the real direct-connection profile projection.

use crate::ccs::patch::PatchOp;
use crate::ccs::provider::Provider;

pub fn is_floor_path(_path: &[String]) -> bool {
    false
}

pub fn project(_provider: &Provider) -> Result<Vec<PatchOp>, String> {
    Ok(Vec::new())
}

pub fn remove_provider(_provider_id: &str) -> Result<(), String> {
    Ok(())
}

/// Updates `_meta.json` after the profile is written; B7 fills this in.
pub fn post_apply(_provider: &Provider) -> Result<(), String> {
    Ok(())
}
