use std::sync::OnceLock;

use crate::error::KeyboardViewResult;
use crate::models::{StatsQuery, StatsRange};

/// A0 stub. B2 implements the stats engine, flusher, persistence and aggregation.
pub struct StatsEngine;

static ENGINE: OnceLock<StatsEngine> = OnceLock::new();

pub fn engine() -> &'static StatsEngine {
    ENGINE.get_or_init(|| StatsEngine)
}

impl StatsEngine {
    pub fn query(&self, _range: StatsRange) -> KeyboardViewResult<StatsQuery> {
        Ok(StatsQuery::default())
    }

    pub fn flush_now(&self) -> KeyboardViewResult<()> {
        Ok(())
    }

    pub fn clear_today(&self) -> KeyboardViewResult<()> {
        Ok(())
    }

    pub fn clear_all(&self) -> KeyboardViewResult<()> {
        Ok(())
    }

    pub fn spawn_flusher(&'static self) {}
}
