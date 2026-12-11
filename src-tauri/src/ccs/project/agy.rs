//! Antigravity CLI projection (A0 stub).
//!
//! B3 implements the real `config/config.json` projection.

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
