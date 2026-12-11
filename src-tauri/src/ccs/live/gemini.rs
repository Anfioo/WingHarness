//! Gemini CLI live reader (A0 stub).
//!
//! B1 implements the real `.env` + `settings.json` reader.

use crate::ccs::project::LiveProvider;
use crate::ccs::provider::Provider;

pub fn read_live() -> Result<Vec<LiveProvider>, String> {
    Ok(Vec::new())
}

pub fn read_live_default() -> Result<Option<Provider>, String> {
    Ok(None)
}
