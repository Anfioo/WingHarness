//! The Scoop inventory a standard or full archive carries instead of a
//! recursive copy of `persist/`.
//!
//! A0 ships the stub; B2 maps `scoop_status` / `scoop_bucket_info` onto the
//! `ScoopInventory` DTO. The root layer is the only place that can call the
//! Scoop commands — `backup-core` has no Tauri dependency.

use backup_core::ScoopInventory;

/// Build the bucket/app/hold inventory, or `None` when Scoop is not installed.
pub fn scoop_inventory() -> Option<ScoopInventory> {
    None
}
