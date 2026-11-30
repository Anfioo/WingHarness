//! Field-level scrubbing applied before a standard-tier archive is written.
//!
//! The standard tier may carry user content but no credentials, so proxy
//! userinfo, API authentication, the moin RPC token and moin task headers are
//! stripped while the rest of each file stays intact. B3 implements this.
