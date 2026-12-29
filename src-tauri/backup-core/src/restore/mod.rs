//! The restore engine: preflight (dry-run) and apply (replace, back up, roll
//! back).
//!
//! Restore runs before any module initializes, so it replaces the data
//! directory underneath them. Both entry points reopen the archive and
//! validate it before touching a target; the shared helpers here resolve a
//! manifest target under its scope root, guard every path against escapes and
//! reparse points, and name the `.whbak` copies.

mod apply;
mod preflight;
mod report;

use std::path::{Component, Path, PathBuf};

use crate::error::{BackupError, BackupErrorCode, BackupResult};
use crate::manifest::validate_relative;
use crate::models::{
    BackupManifest, BackupScope, ExternalAction, ManifestItem, RestoreAction, RestorePaths,
};
use crate::paths;

pub use apply::apply;
pub use preflight::preflight;

/// The `.whbak-<timestamp>` suffix a replaced target is renamed to.
const WHBAK: &str = ".whbak";

/// The scope root a manifest item writes under, or `None` when the item has no
/// physical target (system steps) or its root is not installed (Scoop).
///
/// The project root comes from the manifest: the archive records where it was
/// made, and the restore window has no project picker of its own.
pub(crate) fn root_for_scope(
    scope: BackupScope,
    paths: &RestorePaths,
    manifest: &BackupManifest,
) -> Option<PathBuf> {
    match scope {
        BackupScope::DataDir => Some(paths.data_dir.clone()),
        BackupScope::DefaultDir => Some(paths.default_dir.clone()),
        BackupScope::Home => Some(paths.home.clone()),
        BackupScope::Project => manifest.source.project_root.as_ref().map(PathBuf::from),
        BackupScope::Scoop => paths.scoop_root.clone(),
        BackupScope::ScoopGlobal => paths.scoop_global_root.clone(),
        BackupScope::Generated => Some(paths.backup_dir.clone()),
        BackupScope::System => None,
    }
}

/// Join a manifest-relative target onto `root`. The relative path is validated
/// again even though the manifest was already checked, so a target taken from
/// anywhere still cannot climb out of the root.
pub(crate) fn resolve_target(root: &Path, relative: &str) -> BackupResult<PathBuf> {
    validate_relative(relative)?;
    let mut target = root.to_path_buf();
    for component in relative.split('/') {
        target.push(component);
    }
    Ok(target)
}

/// The part of a package path below its item's source, using `/` separators.
/// A single-file item whose package path equals its source yields `""`.
pub(crate) fn relative_after_source<'a>(
    item_id: &str,
    source: &str,
    package_path: &'a str,
) -> BackupResult<&'a str> {
    let source = source.trim_end_matches('/');
    if package_path == source {
        return Ok("");
    }
    if let Some(rest) = package_path
        .strip_prefix(source)
        .and_then(|rest| rest.strip_prefix('/'))
    {
        if !rest.is_empty() {
            validate_relative(rest)?;
        }
        return Ok(rest);
    }
    Err(BackupError::new(
        BackupErrorCode::UnsafePath,
        format!("A file of '{item_id}' is outside its source path."),
    ))
}

/// Append a package-relative path to a target directory.
pub(crate) fn join_relative(target: &Path, relative: &str) -> BackupResult<PathBuf> {
    let mut out = target.to_path_buf();
    if relative.is_empty() {
        return Ok(out);
    }
    validate_relative(relative)?;
    for component in relative.split('/') {
        out.push(component);
    }
    Ok(out)
}

/// Reject a target that leaves `root`, either lexically or after resolving the
/// existing ancestors. A reparse point (symlink or junction) below the root is
/// rejected too: the restore never follows one onto another volume.
pub(crate) fn check_under_root(root: &Path, target: &Path) -> BackupResult<()> {
    if !target.starts_with(root) {
        return Err(unsafe_path(
            "A restore target is outside its scope root.",
            target,
        ));
    }

    let real_root = canonical_if_exists(root);
    if let (Some(real_root), Some(real_ancestor)) = (real_root, canonical_existing_ancestor(target))
    {
        if !real_ancestor.starts_with(&real_root) {
            return Err(unsafe_path(
                "A restore target resolves outside its scope root.",
                target,
            ));
        }
    }

    let relative = target.strip_prefix(root).unwrap_or(Path::new(""));
    let mut current = root.to_path_buf();
    for component in relative.components() {
        current.push(component);
        if current.exists() && is_reparse_point(&current) {
            return Err(unsafe_path(
                "A restore target passes through a reparse point.",
                target,
            ));
        }
    }

    Ok(())
}

/// The `.whbak-<timestamp>` path a target is renamed to. A second target with
/// the same name and second gets `-1`, `-2`, … so two items can never collide.
pub(crate) fn unique_backup_path(target: &Path) -> PathBuf {
    let suffix = paths::backup_suffix();
    let parent = target.parent().unwrap_or_else(|| Path::new(""));
    let name = target
        .file_name()
        .map(|value| value.to_string_lossy().into_owned())
        .unwrap_or_else(|| "backup".into());

    let mut candidate = parent.join(format!("{name}{WHBAK}-{suffix}"));
    let mut index = 1u32;
    while candidate.exists() {
        candidate = parent.join(format!("{name}{WHBAK}-{suffix}-{index}"));
        index += 1;
    }
    candidate
}

/// Move `target` aside to its `.whbak` name and return the new path.
pub(crate) fn move_to_backup(target: &Path) -> BackupResult<PathBuf> {
    let backup = unique_backup_path(target);
    std::fs::rename(target, &backup).map_err(|error| {
        BackupError::io(format!(
            "Failed to move {} to {}: {error}",
            target.display(),
            backup.display()
        ))
    })?;
    Ok(backup)
}

/// The sibling temporary path a file is written to before its rename.
pub(crate) fn temp_path(target: &Path) -> PathBuf {
    let name = target
        .file_name()
        .map(|value| value.to_string_lossy().into_owned())
        .unwrap_or_else(|| "restore".into());
    target.with_file_name(format!("{name}.tmp"))
}

/// The `-wal` and `-shm` paths beside a SQLite database.
pub(crate) fn sqlite_sidecars(target: &Path) -> BackupResult<[PathBuf; 2]> {
    let name = target
        .file_name()
        .map(|value| value.to_string_lossy().into_owned())
        .ok_or_else(|| BackupError::internal("A SQLite target has no file name."))?;
    let parent = target.parent().unwrap_or_else(|| Path::new(""));
    Ok([
        parent.join(format!("{name}-wal")),
        parent.join(format!("{name}-shm")),
    ])
}

/// Whether a file is a SQLite database that carries sidecars.
pub(crate) fn is_sqlite_file(target: &Path) -> bool {
    target
        .extension()
        .map(|value| value.eq_ignore_ascii_case("db"))
        .unwrap_or(false)
}

/// Check the archive-wide restore rules the manifest alone cannot express.
/// The project root has to exist on this machine; sidecar and pointer files
/// must never have been packed in the first place.
pub(crate) fn validate_restore_rules(manifest: &BackupManifest) -> BackupResult<()> {
    for item in &manifest.items {
        for file in &item.files {
            let name = file
                .path
                .rsplit('/')
                .next()
                .unwrap_or(&file.path)
                .to_ascii_lowercase();
            if name.ends_with("-wal") || name.ends_with("-shm") {
                return Err(BackupError::new(
                    BackupErrorCode::UnsafeSqliteSidecar,
                    "The backup archive contains SQLite sidecar files.",
                ));
            }
            if name == "data-dir.txt" || name == ".window-state.json" {
                return Err(unsafe_path(
                    "The backup archive contains an application pointer or window state file.",
                    Path::new(&file.path),
                ));
            }
        }
    }

    if manifest.scope == crate::models::ArchiveScope::Project {
        let available = manifest
            .source
            .project_root
            .as_deref()
            .map(Path::new)
            .filter(|root| root.is_dir())
            .is_some();
        if !available {
            return Err(BackupError::new(
                BackupErrorCode::NotFound,
                "The project root recorded in the backup no longer exists.",
            ));
        }
    }

    Ok(())
}

/// The post-restore checklist every external or system item contributes.
pub(crate) fn external_actions(manifest: &BackupManifest) -> Vec<ExternalAction> {
    manifest
        .items
        .iter()
        .filter(|item| item.restore_action != RestoreAction::Copy && item.files.is_empty())
        .map(|item| ExternalAction {
            id: item.id.clone(),
            restore_action: item.restore_action,
            note: item.note.clone(),
            status: "todo".to_string(),
            commands: Vec::new(),
        })
        .collect()
}

/// Whether an item writes anything at all. Generated items are produced in
/// memory; every other non-copy item is an external step.
pub(crate) fn is_written_item(item: &ManifestItem) -> bool {
    item.restore_action == RestoreAction::Copy && !item.files.is_empty()
}

pub(crate) fn unsafe_path(message: &str, path: &Path) -> BackupError {
    BackupError::new(BackupErrorCode::UnsafePath, message).with_detail(path.display().to_string())
}

fn canonical_if_exists(path: &Path) -> Option<PathBuf> {
    if path.exists() {
        std::fs::canonicalize(path).ok()
    } else {
        None
    }
}

fn canonical_existing_ancestor(path: &Path) -> Option<PathBuf> {
    let mut current = Some(path);
    while let Some(candidate) = current {
        if candidate.exists() {
            return std::fs::canonicalize(candidate).ok();
        }
        current = candidate.parent();
    }
    None
}

/// Whether `path` is a symlink or, on Windows, any reparse point (a junction
/// counts even though it is not a symlink).
pub(crate) fn is_reparse_point(path: &Path) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        const FILE_ATTRIBUTE_REPARSE_POINT: u32 = 0x400;
        std::fs::symlink_metadata(path)
            .map(|metadata| metadata.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0)
            .unwrap_or(false)
    }
    #[cfg(not(windows))]
    {
        std::fs::symlink_metadata(path)
            .map(|metadata| metadata.file_type().is_symlink())
            .unwrap_or(false)
    }
}

/// The drive (or `/`) a path belongs to, for grouping a restore's space need.
#[cfg_attr(not(windows), allow(dead_code))]
pub(crate) fn volume_root(path: &Path) -> Option<PathBuf> {
    let mut components = path.components();
    match components.next() {
        Some(Component::Prefix(prefix)) => {
            let mut root = PathBuf::from(prefix.as_os_str());
            if components.next() == Some(Component::RootDir) {
                root.push(std::path::MAIN_SEPARATOR.to_string());
            }
            Some(root)
        }
        Some(Component::RootDir) => Some(PathBuf::from(std::path::MAIN_SEPARATOR.to_string())),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn root() -> PathBuf {
        std::env::temp_dir().join("wingharness-restore-guard")
    }

    #[test]
    fn resolve_target_rejects_escapes() {
        let root = root();
        for relative in [
            "../x",
            "a/../../x",
            "C:/x",
            "//server/share/x",
            "a./b",
            "a /b",
        ] {
            let error = resolve_target(&root, relative).expect_err(relative);
            assert_eq!(error.code, BackupErrorCode::UnsafePath, "{relative}");
        }
        assert_eq!(
            resolve_target(&root, "notes/a.md").expect("safe"),
            root.join("notes").join("a.md")
        );
    }

    #[test]
    fn check_under_root_rejects_a_sibling() {
        let base = root();
        let target = root().with_file_name("wingharness-restore-guard-other");
        let error = check_under_root(&base, &target).expect_err("sibling");
        assert_eq!(error.code, BackupErrorCode::UnsafePath);
        assert!(check_under_root(&base, &base.join("notes/a.md")).is_ok());
    }

    #[test]
    fn relative_after_source_strips_the_prefix() {
        assert_eq!(
            relative_after_source("content.notes", "notes", "notes/a.md").unwrap(),
            "a.md"
        );
        assert_eq!(
            relative_after_source("core.config", "config.json", "config.json").unwrap(),
            ""
        );
        assert!(relative_after_source("x", "notes", "other/a.md").is_err());
    }

    #[test]
    fn backup_paths_never_collide() {
        let first = unique_backup_path(Path::new("target.txt"));
        assert!(first.to_string_lossy().contains(".whbak-"));
    }
}
