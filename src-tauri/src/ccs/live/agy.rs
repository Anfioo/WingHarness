//! Antigravity CLI live reader (A0 stub).
//!
//! B3 implements the real `config/config.json` reader.

use crate::ccs::project::LiveProvider;
use crate::ccs::provider::Provider;

pub fn read_live() -> Result<Vec<LiveProvider>, String> {
    Ok(Vec::new())
}

pub fn read_live_default() -> Result<Option<Provider>, String> {
    Ok(None)
}
