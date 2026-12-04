//! Pull-and-follow and the in-app schedule tick.
//!
//! A pull is deliberately conservative: the repository is fast-forwarded and
//! every changed installed asset is scanned file by file, but nothing is
//! written into an agent directory until the install trust gate accepts the
//! new `remote + commit + plan digest` triplet. An unconfirmed pull therefore
//! only updates the repository and reports what changed; the page confirms by
//! running the normal install path with the trust entry the install command
//! returned.
//!
//! The schedule is not a second scheduler: the command layer's one-minute
//! loop asks [`schedule_tick`] whether the last sync is far enough in the
//! past. This function performs no locking.

use std::fs;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use crate::assets::{
    AgentSyncError, AgentSyncErrorCode, AssetChange, AssetKind, GlobalLocal, InstalledSelection,
    Result, ScheduleTick, SyncOutcome, SyncRecord, install, local, meta, repo, tree,
};
use crate::error::Error as StoreError;
use crate::security::secret_scan;
use crate::store::{Store, git};

/// Incoming files above this are reported instead of scanned — the same bound
/// the scanner uses when it collects assets for publishing.
const MAX_SCAN_BYTES: u64 = 5 * 1024 * 1024;

fn now_secs() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_secs() as i64)
        .unwrap_or(0)
}

fn map_store_error(context: &str, error: StoreError) -> AgentSyncError {
    let code = match error {
        StoreError::SecretDetected(_) => AgentSyncErrorCode::SecretDetected,
        StoreError::StoreNotInitialized => AgentSyncErrorCode::RepoNotInitialized,
        StoreError::Diverged { .. } | StoreError::UncommittedChanges { .. } => {
            AgentSyncErrorCode::GitConflict
        }
        StoreError::InvalidRemote(_) => AgentSyncErrorCode::InvalidInput,
        StoreError::SchemaTooNew { .. } => AgentSyncErrorCode::RepoSchemaUnsupported,
        StoreError::PathEscape { .. } | StoreError::SymlinkEscape(_) => {
            AgentSyncErrorCode::PathEscape
        }
        _ => AgentSyncErrorCode::Internal,
    };
    AgentSyncError::new(code, format!("{context}: {error}"))
}

/// `<data dir>/agent-sync/global.local.json`, the same location the install
/// path writes. `state_root` is `<data dir>/agent-sync/state`.
fn global_local_path(state_root: &Path) -> PathBuf {
    match state_root.parent() {
        Some(parent) if !parent.as_os_str().is_empty() => parent.join("global.local.json"),
        _ => state_root.join("global.local.json"),
    }
}

fn record_last_sync(
    state_root: &Path,
    local: &mut GlobalLocal,
    head: &str,
    result: &str,
    message: Option<&str>,
) -> Result<()> {
    local.last_sync = Some(SyncRecord {
        head: if head.is_empty() {
            None
        } else {
            Some(head.to_string())
        },
        at: now_secs(),
        result: result.to_string(),
        message: message.map(str::to_string),
    });
    local::write_global_atomic(&global_local_path(state_root), local)
}

/// Installed assets whose version or content digest no longer matches the
/// install-map entry.
fn changed_assets(store_root: &Path, local: &GlobalLocal) -> Result<Vec<AssetChange>> {
    let mut changed = Vec::new();
    for entry in &local.install_map {
        let change = match meta::read(store_root, entry.asset_type, &entry.asset_id)? {
            None => Some(("deleted", entry.version.clone())),
            Some(meta) if meta.deleted => Some(("deleted", meta.version)),
            Some(meta) => {
                let digest = meta.content_digest.clone().unwrap_or_default();
                if meta.version != entry.version || digest != entry.content_digest {
                    Some(("updated", meta.version))
                } else {
                    None
                }
            }
        };
        if let Some((change, version)) = change {
            changed.push(AssetChange {
                kind: entry.asset_type,
                id: entry.asset_id.clone(),
                version,
                change: change.to_string(),
            });
        }
    }
    Ok(changed)
}

fn asset_file_path(store_root: &Path, kind: AssetKind, id: &str, relative: &str) -> PathBuf {
    store_root
        .join(tree::asset_dir_rel(kind, id))
        .join(relative)
}

/// Read and scan every file of every changed asset.
///
/// `Store::pull` already scans the incoming patch before merging, so this is
/// the per-file pass on the material the user's own agent directories would
/// receive. A binary or oversized file cannot be scanned, so it sets
/// `unscannable` and the caller asks for an explicit confirmation instead of
/// materializing on trust alone.
fn scan_changed_assets(
    store_root: &Path,
    changed: &[AssetChange],
    warnings: &mut Vec<String>,
    unscannable: &mut bool,
) -> Result<()> {
    for change in changed {
        if change.change == "deleted" {
            continue;
        }
        let collected = match tree::collect_tree(store_root, change.kind, &change.id) {
            Ok(collected) => collected,
            Err(error) => {
                warnings.push(format!(
                    "could not scan {}/{}: {}",
                    meta::kind_key(change.kind),
                    change.id,
                    error.message
                ));
                *unscannable = true;
                continue;
            }
        };
        for file in &collected.files {
            let path = asset_file_path(store_root, change.kind, &change.id, &file.relative_path);
            let bytes = match fs::read(&path) {
                Ok(bytes) => bytes,
                Err(source) => {
                    warnings.push(format!(
                        "could not read {} for scanning: {source}",
                        path.display()
                    ));
                    *unscannable = true;
                    continue;
                }
            };
            if bytes.len() as u64 > MAX_SCAN_BYTES {
                warnings.push(format!(
                    "{} is larger than {} bytes and could not be scanned",
                    path.display(),
                    MAX_SCAN_BYTES
                ));
                *unscannable = true;
                continue;
            }
            let text = match String::from_utf8(bytes) {
                Ok(text) => text,
                Err(_) => {
                    warnings.push(format!(
                        "{} is not UTF-8 text and could not be scanned",
                        path.display()
                    ));
                    *unscannable = true;
                    continue;
                }
            };
            let hits = secret_scan::scan(&text);
            if !hits.is_empty() {
                let summary = hits
                    .iter()
                    .map(|hit| format!("line {}: {}", hit.line, hit.pattern))
                    .collect::<Vec<_>>()
                    .join("; ");
                return Err(AgentSyncError::new(
                    AgentSyncErrorCode::SecretDetected,
                    format!(
                        "the incoming file {} contains a potential secret: {summary}",
                        path.display()
                    ),
                ));
            }
        }
    }
    Ok(())
}

pub fn pull_and_follow(
    store_root: &Path,
    state_root: &Path,
    local: &mut GlobalLocal,
    selection: &InstalledSelection,
    targets: &[String],
) -> Result<SyncOutcome> {
    let status = repo::open(store_root)?;
    if !status.initialized {
        return Err(AgentSyncError::new(
            AgentSyncErrorCode::RepoNotInitialized,
            format!(
                "{} is not an agent-sync repository; initialize or clone it first",
                store_root.display()
            ),
        ));
    }

    let store = Store::open(store_root)
        .map_err(|error| map_store_error("opening the repository", error))?;
    let pulled = store
        .pull(false)
        .map_err(|error| map_store_error("pulling the remote", error))?;
    let after = git::rev_parse(store_root, "HEAD").unwrap_or_default();
    let head = if after.is_empty() {
        None
    } else {
        Some(after.clone())
    };

    let mut outcome = SyncOutcome {
        pulled: pulled.updated,
        head,
        needs_confirm: false,
        changed: Vec::new(),
        materialized: 0,
        warnings: Vec::new(),
    };

    if !pulled.updated {
        record_last_sync(state_root, local, &after, "ok", None)?;
        return Ok(outcome);
    }

    outcome.changed = changed_assets(store_root, local)?;

    let mut unscannable = false;
    scan_changed_assets(
        store_root,
        &outcome.changed,
        &mut outcome.warnings,
        &mut unscannable,
    )?;
    if unscannable {
        outcome.needs_confirm = true;
        record_last_sync(
            state_root,
            local,
            &after,
            "needs-confirm",
            Some("an incoming file could not be scanned"),
        )?;
        return Ok(outcome);
    }

    // Nothing installed changed: the commit may only touch unpublished or
    // unrelated files, so there is nothing to follow.
    if outcome.changed.is_empty() {
        record_last_sync(state_root, local, &after, "ok", None)?;
        return Ok(outcome);
    }

    let plan = install::plan_install_with_ledger(
        store_root,
        state_root,
        selection,
        targets,
        None,
        &local.install_map,
        None,
    )?;
    outcome.warnings.extend(plan.warnings.iter().cloned());
    outcome.warnings.extend(
        plan.skipped
            .iter()
            .map(|line| format!("not materialized: {line}")),
    );

    let trust = local
        .trust
        .iter()
        .find(|entry| Some(entry.remote.as_str()) == status.remote.as_deref())
        .cloned();
    let before_map = local.install_map.clone();
    let applied = install::apply_install(store_root, state_root, &plan, local, trust.as_ref())?;
    outcome.warnings.extend(applied.warnings);
    outcome.warnings.extend(
        applied
            .blocked
            .iter()
            .map(|file| format!("{}: {}", file.path, file.reason)),
    );
    outcome.needs_confirm = applied.needs_confirm;

    if !applied.needs_confirm {
        // Only a version/digest change counts as materialized; the planner
        // re-renders the whole selection, and the no-op writes are not work.
        outcome.materialized = applied
            .installed
            .iter()
            .filter(|entry| {
                match before_map.iter().find(|old| {
                    old.asset_type == entry.asset_type && old.asset_id == entry.asset_id
                }) {
                    Some(old) => {
                        old.version != entry.version || old.content_digest != entry.content_digest
                    }
                    None => true,
                }
            })
            .count();
    }

    let (result, message) = if outcome.needs_confirm {
        (
            "needs-confirm",
            Some("remote changes need confirmation before they are materialized"),
        )
    } else {
        ("ok", None)
    };
    record_last_sync(state_root, local, &after, result, message)?;
    Ok(outcome)
}

pub fn schedule_tick(local: &GlobalLocal, now: i64) -> Result<ScheduleTick> {
    if !local.schedule.enabled {
        return Ok(ScheduleTick {
            due: false,
            skipped_reason: Some("schedule-disabled".to_string()),
        });
    }
    if local.schedule.interval_minutes == 0 {
        return Ok(ScheduleTick {
            due: false,
            skipped_reason: Some("interval-not-set".to_string()),
        });
    }

    let interval = (local.schedule.interval_minutes as i64).saturating_mul(60);
    match &local.last_sync {
        None => Ok(ScheduleTick {
            due: true,
            skipped_reason: None,
        }),
        Some(record) => {
            let next = record.at.saturating_add(interval);
            if next > now {
                Ok(ScheduleTick {
                    due: false,
                    skipped_reason: Some("not-due".to_string()),
                })
            } else {
                Ok(ScheduleTick {
                    due: true,
                    skipped_reason: None,
                })
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::assets::{ScheduleSettings, SyncRecord};

    fn local_with(schedule: ScheduleSettings, last_sync: Option<SyncRecord>) -> GlobalLocal {
        let mut local = local::default_global();
        local.schedule = schedule;
        local.last_sync = last_sync;
        local
    }

    #[test]
    fn disabled_schedule_never_runs() {
        let tick = schedule_tick(
            &local_with(
                ScheduleSettings {
                    enabled: false,
                    interval_minutes: 60,
                },
                None,
            ),
            1_000,
        )
        .unwrap();
        assert!(!tick.due);
        assert_eq!(tick.skipped_reason.as_deref(), Some("schedule-disabled"));
    }

    #[test]
    fn zero_interval_is_not_due() {
        let tick = schedule_tick(
            &local_with(
                ScheduleSettings {
                    enabled: true,
                    interval_minutes: 0,
                },
                None,
            ),
            1_000,
        )
        .unwrap();
        assert!(!tick.due);
        assert_eq!(tick.skipped_reason.as_deref(), Some("interval-not-set"));
    }

    #[test]
    fn never_synced_is_due() {
        let tick = schedule_tick(
            &local_with(
                ScheduleSettings {
                    enabled: true,
                    interval_minutes: 60,
                },
                None,
            ),
            1_000,
        )
        .unwrap();
        assert!(tick.due);
        assert!(tick.skipped_reason.is_none());
    }

    #[test]
    fn schedule_waits_for_the_interval_and_then_fires() {
        let schedule = ScheduleSettings {
            enabled: true,
            interval_minutes: 10,
        };
        let last_sync = Some(SyncRecord {
            head: Some("abc".to_string()),
            at: 1_000,
            result: "ok".to_string(),
            message: None,
        });
        let not_due = schedule_tick(&local_with(schedule, last_sync.clone()), 1_599).unwrap();
        assert!(!not_due.due);
        assert_eq!(not_due.skipped_reason.as_deref(), Some("not-due"));

        let due = schedule_tick(&local_with(schedule, last_sync), 1_600).unwrap();
        assert!(due.due);
        assert!(due.skipped_reason.is_none());
    }
}
