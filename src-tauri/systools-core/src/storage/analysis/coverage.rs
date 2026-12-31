//! Scan coverage facts and per-entry size completeness.

use crate::platform::contracts::ScanOmissionCounts;
use serde::Serialize;

pub const ANALYSIS_SCAN_POLICY_VERSION: u32 = 2;

pub(crate) fn entry_size_status(
    aggregate: crate::storage::index::cache::DirectoryAggregate,
) -> super::models::AnalysisEntrySizeStatus {
    let counts = aggregate
        .omissions
        .with_unclassified(aggregate.skipped_count);
    if counts.total() == 0 {
        super::models::AnalysisEntrySizeStatus::Complete
    } else if aggregate.bytes == 0
        && counts.permission_denied + counts.read_errors + counts.other > 0
    {
        super::models::AnalysisEntrySizeStatus::Unavailable
    } else {
        super::models::AnalysisEntrySizeStatus::Partial
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AnalysisCoverage {
    pub schema_version: u32,
    pub omissions: ScanOmissionCounts,
    pub elevated: Option<bool>,
}

/// Reports whether this process can read scopes hidden from an unelevated reader.
///
/// The elevation broker owns privileged launches; the scan kernel only needs the
/// boundary value for its cache fingerprint.
pub(crate) fn process_elevation() -> Option<bool> {
    None
}

impl AnalysisCoverage {
    pub(crate) fn new(omissions: ScanOmissionCounts, skipped: u64) -> Self {
        Self {
            schema_version: 1,
            omissions: omissions.with_unclassified(skipped),
            elevated: process_elevation(),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn native_unclassified_skips_are_never_reported_as_permission_failures() {
        let coverage = AnalysisCoverage::new(
            ScanOmissionCounts {
                excluded: 2,
                ..Default::default()
            },
            5,
        );
        assert_eq!(coverage.omissions.excluded, 2);
        assert_eq!(coverage.omissions.other, 3);
        assert_eq!(coverage.omissions.permission_denied, 0);
        assert_eq!(coverage.omissions.total(), 5);
    }
}
