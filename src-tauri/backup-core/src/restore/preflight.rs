//! The dry run: open the archive, validate it and describe every item, target
//! conflict, space requirement and external action without writing anything.

use std::collections::BTreeMap;
use std::io::{self, Write};
use std::path::{Path, PathBuf};

use crate::container::Archive;
use crate::error::{BackupError, BackupErrorCode, BackupResult};
use crate::manifest::{self, Limits};
use crate::models::{
    AppInfo, BackupManifest, BackupPreflightItem, BackupPreflightReport, BackupScope,
    BackupWarning, ManifestItem, RestoreAction, RestorePaths,
};

use super::{
    check_under_root, external_actions, is_sqlite_file, is_written_item, join_relative,
    relative_after_source, resolve_target, root_for_scope, sqlite_sidecars, validate_restore_rules,
};

/// The vault file magic and the format version this build accepts.
const VAULT_MAGIC: &[u8; 7] = b"WHVLT1\0";
const VAULT_VERSION: u16 = 1;

/// Dry run: open the archive, validate it, and report every item, conflict,
/// space requirement and external action without writing anything.
pub async fn preflight(
    path: &Path,
    password: &str,
    paths: &RestorePaths,
    app: &AppInfo,
) -> BackupResult<BackupPreflightReport> {
    let mut archive = Archive::open(path, password)?;
    let manifest = archive.manifest().clone();
    manifest::validate_for_restore(&manifest, app, &Limits::default())?;
    check_vault(&mut archive, &manifest)?;
    validate_restore_rules(&manifest)?;

    let mut warnings = Vec::new();
    if manifest.source.data_dir != paths.data_dir.to_string_lossy() {
        warnings.push(BackupWarning {
            code: "data-dir-differs".to_string(),
            item_id: None,
            detail: Some(
                "The backup was made for a different data directory; restore targets the current one."
                    .to_string(),
            ),
        });
    }

    let mut items = Vec::with_capacity(manifest.items.len());
    let mut space: BTreeMap<PathBuf, u64> = BTreeMap::new();

    for item in &manifest.items {
        let mut row = BackupPreflightItem {
            id: item.id.clone(),
            action: item.restore_action,
            reason: external_reason(item),
            size: item.size,
            conflicts: Vec::new(),
            required: item.required,
            selected_by_default: is_written_item(item),
        };

        if !is_written_item(item) {
            items.push(row);
            continue;
        }

        let Some(root) = root_for_scope(item.scope, paths, &manifest) else {
            row.reason = scope_unavailable_reason(item);
            row.selected_by_default = false;
            warning_for_scope(&mut warnings, item);
            items.push(row);
            continue;
        };

        if item.scope == BackupScope::Generated {
            let target = generated_target(paths, item)?;
            check_under_root(&root, &target)?;
            row.conflicts = conflicts_for(&target, &[])?;
            add_space(&mut space, &target, item.size);
            row.reason = target_reason(&row.conflicts);
            items.push(row);
            continue;
        }

        if item.replace.as_deref() == Some("directory") {
            let target = resolve_target(&root, item.target.as_deref().unwrap_or(""))?;
            check_under_root(&root, &target)?;
            for file in &item.files {
                let relative = relative_after_source(&item.id, &item_source(item)?, &file.path)?;
                let file_target = join_relative(&target, relative)?;
                check_under_root(&root, &file_target)?;
            }
            row.conflicts = conflicts_for(&target, &[])?;
            add_space(&mut space, &target, item.size);
            row.reason = target_reason(&row.conflicts);
            items.push(row);
            continue;
        }

        let source = item_source(item)?;
        let target_root = resolve_target(&root, item.target.as_deref().unwrap_or(""))?;
        let mut conflicts = Vec::new();
        for file in &item.files {
            let relative = relative_after_source(&item.id, &source, &file.path)?;
            let file_target = join_relative(&target_root, relative)?;
            check_under_root(&root, &file_target)?;
            conflicts.extend(conflict_for_file(&file_target)?);
            if is_sqlite_file(&file_target) {
                if let Ok([wal, shm]) = sqlite_sidecars(&file_target) {
                    for sidecar in [wal, shm] {
                        if sidecar.exists() {
                            conflicts.push(sidecar.display().to_string());
                        }
                    }
                }
            }
            add_space(&mut space, &file_target, file.size);
        }
        row.conflicts = dedupe(conflicts);
        row.reason = target_reason(&row.conflicts);
        items.push(row);
    }

    let required_bytes = space.values().sum::<u64>();
    let (free_bytes, space_warning) = check_space(&space)?;
    if let Some(warning) = space_warning {
        warnings.push(warning);
    }

    Ok(BackupPreflightReport {
        format: manifest.format,
        app: manifest.app.clone(),
        created_at: manifest.created_at.clone(),
        tier: manifest.tier,
        scope: manifest.scope,
        items,
        required_bytes,
        free_bytes,
        warnings,
        external: external_actions(&manifest),
    })
}

/// The target a generated item lands on: `<backup dir>/<target>`.
pub(crate) fn generated_target(paths: &RestorePaths, item: &ManifestItem) -> BackupResult<PathBuf> {
    let target = item.target.as_deref().ok_or_else(|| {
        BackupError::invalid_input(format!("The generated item '{}' has no target.", item.id))
    })?;
    resolve_target(&paths.backup_dir, target)
}

/// Read the first nine bytes of the packed vault file and check its magic and
/// format version. Only the header is inspected; the rest is discarded.
fn check_vault(archive: &mut Archive, manifest: &BackupManifest) -> BackupResult<()> {
    let Some(item) = manifest.items.iter().find(|item| item.id == "vault.file") else {
        return Ok(());
    };
    let Some(file) = item
        .files
        .iter()
        .find(|file| file.path == "vault/vault.whv")
    else {
        return Err(corrupt("The backup archive is missing the vault file."));
    };

    let mut sink = HeadSink::new(9);
    archive.read_file(&file.path, &mut sink)?;
    let head = sink.into_bytes();
    if head.len() < 9 || &head[..7] != VAULT_MAGIC {
        return Err(corrupt("The packed vault file is not a valid vault."));
    }
    let version = u16::from_le_bytes([head[7], head[8]]);
    if version > VAULT_VERSION {
        return Err(BackupError::new(
            BackupErrorCode::UnsupportedVersion,
            "The packed vault was written by a newer version of the application.",
        ));
    }
    Ok(())
}

/// Keep the first `limit` bytes a container read produces, discarding the rest.
struct HeadSink {
    head: Vec<u8>,
    limit: usize,
}

impl HeadSink {
    fn new(limit: usize) -> Self {
        Self {
            head: Vec::with_capacity(limit),
            limit,
        }
    }

    fn into_bytes(self) -> Vec<u8> {
        self.head
    }
}

impl Write for HeadSink {
    fn write(&mut self, buffer: &[u8]) -> io::Result<usize> {
        let room = self.limit.saturating_sub(self.head.len());
        if room > 0 {
            self.head
                .extend_from_slice(&buffer[..buffer.len().min(room)]);
        }
        Ok(buffer.len())
    }

    fn flush(&mut self) -> io::Result<()> {
        Ok(())
    }
}

fn item_source(item: &ManifestItem) -> BackupResult<String> {
    item.source.clone().ok_or_else(|| {
        BackupError::invalid_input(format!("The item '{}' has no source path.", item.id))
    })
}

fn external_reason(item: &ManifestItem) -> String {
    match item.restore_action {
        RestoreAction::Copy if item.files.is_empty() => {
            "The archive contains no files for this item.".to_string()
        }
        RestoreAction::Copy => item.note.clone(),
        _ if !item.note.is_empty() => item.note.clone(),
        _ => "This step is performed after the restore.".to_string(),
    }
}

fn scope_unavailable_reason(item: &ManifestItem) -> String {
    match item.scope {
        BackupScope::Scoop => "Scoop is not installed; this item is skipped.".to_string(),
        BackupScope::ScoopGlobal => {
            "Scoop's global root is not available; this item is skipped.".to_string()
        }
        _ => "The target location is unavailable; this item is skipped.".to_string(),
    }
}

fn warning_for_scope(warnings: &mut Vec<BackupWarning>, item: &ManifestItem) {
    let code = match item.scope {
        BackupScope::Scoop => "scoop-unavailable",
        BackupScope::ScoopGlobal => "scoop-global-unavailable",
        _ => "target-unavailable",
    };
    warnings.push(BackupWarning {
        code: code.to_string(),
        item_id: Some(item.id.clone()),
        detail: Some(scope_unavailable_reason(item)),
    });
}

fn target_reason(conflicts: &[String]) -> String {
    if conflicts.is_empty() {
        "Create the target; it does not exist yet.".to_string()
    } else {
        "Replace the existing target; the old copy is kept as a .whbak file.".to_string()
    }
}

fn conflicts_for(target: &Path, extra: &[PathBuf]) -> BackupResult<Vec<String>> {
    let mut conflicts = conflict_for_file(target)?;
    conflicts.extend(
        extra
            .iter()
            .filter(|path| path.exists())
            .map(|path| path.display().to_string()),
    );
    Ok(dedupe(conflicts))
}

fn conflict_for_file(target: &Path) -> BackupResult<Vec<String>> {
    Ok(if target.exists() {
        vec![target.display().to_string()]
    } else {
        Vec::new()
    })
}

fn dedupe(values: Vec<String>) -> Vec<String> {
    let mut seen = std::collections::BTreeSet::new();
    values
        .into_iter()
        .filter(|value| seen.insert(value.clone()))
        .collect()
}

fn add_space(space: &mut BTreeMap<PathBuf, u64>, target: &Path, bytes: u64) {
    if let Some(volume) = super::volume_root(target) {
        *space.entry(volume).or_default() += bytes;
    }
}

/// Check the free space on every volume the restore touches. `required` is the
/// uncompressed total; each volume needs its own share plus 20 % headroom.
fn check_space(space: &BTreeMap<PathBuf, u64>) -> BackupResult<(u64, Option<BackupWarning>)> {
    if space.is_empty() {
        return Ok((0, None));
    }

    let mut free_min = u64::MAX;
    let mut unknown = false;
    for (volume, required) in space {
        match free_bytes(volume) {
            Some(free) => {
                free_min = free_min.min(free);
                let needed = required.saturating_mul(12).saturating_add(9) / 10;
                if needed > free {
                    return Err(BackupError::new(
                        BackupErrorCode::NoSpace,
                        "There is not enough free space to restore this backup.",
                    )
                    .with_detail(format!(
                        "{} needs {needed} bytes but has {free}.",
                        volume.display()
                    )));
                }
            }
            None => unknown = true,
        }
    }

    let free_bytes = if free_min == u64::MAX { 0 } else { free_min };
    let warning = unknown.then(|| BackupWarning {
        code: "space-unknown".to_string(),
        item_id: None,
        detail: Some("The free disk space could not be determined.".to_string()),
    });
    Ok((free_bytes, warning))
}

/// Free bytes on the volume holding `volume`, when the platform can tell.
#[cfg(windows)]
fn free_bytes(volume: &Path) -> Option<u64> {
    use std::os::windows::ffi::OsStrExt;

    let wide: Vec<u16> = volume
        .as_os_str()
        .encode_wide()
        .chain(std::iter::once(0))
        .collect();
    let mut available: u64 = 0;
    let ok = unsafe {
        windows_sys::Win32::Storage::FileSystem::GetDiskFreeSpaceExW(
            wide.as_ptr(),
            &mut available,
            std::ptr::null_mut(),
            std::ptr::null_mut(),
        )
    };
    (ok != 0).then_some(available)
}

#[cfg(not(windows))]
fn free_bytes(_volume: &Path) -> Option<u64> {
    None
}

fn corrupt(message: &str) -> BackupError {
    BackupError::new(BackupErrorCode::Corrupt, message)
}
