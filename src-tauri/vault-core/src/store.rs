//! The on-disk vault format.
//!
//! B1 fills this module in W1: reading and writing `vault.whv`, the atomic
//! `.tmp` → `sync_all` → rename write, the `.bak` rotation, and the
//! `unsupported-version` / `corrupt` cases from plan §5.1. A0 ships the module
//! so the crate layout is final.
