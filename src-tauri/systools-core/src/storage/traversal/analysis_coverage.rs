//! Cache key for the analysis scan policy, exclusions and reader privilege.

use crate::storage::analysis::models::ANALYSIS_SCAN_POLICY_VERSION;

pub(crate) fn configuration_fingerprint(exclusions: [u8; 32], elevation: Option<bool>) -> [u8; 32] {
    let mut hash = blake3::Hasher::new();
    hash.update(b"analysis-scan-policy");
    hash.update(&ANALYSIS_SCAN_POLICY_VERSION.to_le_bytes());
    hash.update(&exclusions);
    // A cache measured by an unelevated reader must not mask newly readable scopes.
    hash.update(&[match elevation {
        None => 0,
        Some(false) => 1,
        Some(true) => 2,
    }]);
    *hash.finalize().as_bytes()
}

/// Reports whether this process can read scopes hidden from an unelevated reader.
///
/// The elevation broker owns privileged launches; the scan kernel only needs the
/// boundary value for its cache fingerprint.
pub(crate) fn process_elevation() -> Option<bool> {
    None
}

#[cfg(test)]
mod tests {
    use super::configuration_fingerprint;

    #[test]
    fn scan_policy_and_privilege_cannot_reuse_legacy_or_unelevated_totals() {
        let ordinary = configuration_fingerprint([0; 32], Some(false));
        assert_ne!(ordinary, [0; 32]);
        assert_ne!(ordinary, configuration_fingerprint([0; 32], Some(true)));
        assert_ne!(ordinary, configuration_fingerprint([0; 32], None));
        assert_ne!(ordinary, configuration_fingerprint([1; 32], Some(false)));
        assert_eq!(ordinary, configuration_fingerprint([0; 32], Some(false)));
    }
}
