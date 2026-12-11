//! ZCode live reader (A0 stub).
//!
//! B4 implements the real `v2/provider_config.json` reader.

use crate::ccs::project::LiveProvider;
use crate::ccs::provider::Provider;

pub fn read_live() -> Result<Vec<LiveProvider>, String> {
    Ok(Vec::new())
}

pub fn read_live_default() -> Result<Option<Provider>, String> {
    Ok(None)
}
