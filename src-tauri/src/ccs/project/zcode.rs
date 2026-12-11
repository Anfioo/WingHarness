//! ZCode projection (A0 stub).
//!
//! B4 implements the real `v2/provider_config.json` projection.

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
