//! The Scoop inventory a standard or full archive carries instead of a
//! recursive copy of `persist/`.
//!
//! The root layer is the only place that can call the Scoop commands —
//! `backup-core` has no Tauri dependency. The DTO deliberately records names,
//! versions, buckets and the hold flag only: no application data and no
//! absolute install paths beyond the two Scoop roots.

use backup_core::models::{ScoopApp, ScoopBucket};
use backup_core::ScoopInventory;

/// Build the bucket/app/hold inventory, or `None` when Scoop is not installed.
pub fn scoop_inventory() -> Option<ScoopInventory> {
    let status = crate::commands::scoop::scoop_status();
    if !status.installed {
        return None;
    }

    let buckets = status
        .buckets
        .iter()
        .map(|bucket| {
            let info = crate::commands::scoop::scoop_bucket_info(bucket.name.clone()).ok();
            ScoopBucket {
                name: bucket.name.clone(),
                remote: info.as_ref().and_then(|info| info.remote.clone()),
                branch: info.as_ref().and_then(|info| info.branch.clone()),
            }
        })
        .collect();

    let apps = status
        .apps
        .iter()
        .map(|app| ScoopApp {
            name: app.name.clone(),
            version: app.version.clone().unwrap_or_default(),
            bucket: app.bucket.clone().unwrap_or_default(),
            global: app.global,
            hold: app.hold,
            plugin: app.plugin,
        })
        .collect();

    Some(ScoopInventory {
        scoop_root: Some(status.root),
        scoop_global_root: Some(status.global_root),
        buckets,
        apps,
    })
}
