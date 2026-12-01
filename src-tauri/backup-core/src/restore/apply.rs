//! Replacement, `.whbak` rotation, cancellation and the reverse-order rollback.
//!
//! The pipeline validates the archive and the selection before it touches a
//! target. Every replaceable old target is renamed to `.whbak-<timestamp>`
//! first, and every new file is written to a sibling `.tmp` and renamed only
//! after `sync_all`. A failure anywhere rolls every recorded action back in
//! reverse order; pending-restore is left for the root command layer.

use std::collections::BTreeSet;
use std::fs::{self, File};
use std::io::Write;
use std::path::{Path, PathBuf};

use crate::container::Archive;
use crate::error::{BackupError, BackupErrorCode, BackupResult};
use crate::manifest::{self, Limits};
use crate::models::{
    AppInfo, BackupManifest, BackupPhase, BackupRestoreReport, BackupScope, BackupTaskKind,
    CancelToken, ExternalAction, ManifestItem, Progress, Projects, RestoreAction, RestorePaths,
    RestoreReportItem,
};
use crate::rewrite;

use super::{
    check_under_root, external_actions, is_sqlite_file, is_written_item, join_relative,
    move_to_backup, relative_after_source, resolve_target, root_for_scope, sqlite_sidecars,
    temp_path, validate_restore_rules,
};

/// One replacement this restore made, remembered for the rollback.
struct ApplyRecord {
    target: PathBuf,
    backup: Option<PathBuf>,
    directory: bool,
}

#[derive(Default)]
struct ApplyState {
    records: Vec<ApplyRecord>,
    applied: Vec<RestoreReportItem>,
    applied_ids: Vec<String>,
    skipped: Vec<String>,
    backups: Vec<String>,
    external: Vec<ExternalAction>,
    notes: Vec<String>,
    ui_settings_restored: bool,
}

/// How many files and bytes have been written so far.
struct Cursor {
    current: u64,
    total: u64,
    bytes_done: u64,
    bytes_total: u64,
}

impl Cursor {
    fn advance(&mut self, bytes: u64) {
        self.current += 1;
        self.bytes_done += bytes;
    }
}

/// Replace the selected items. Every old target becomes `.whbak-<timestamp>`;
/// a failure rolls back in reverse order.
pub async fn apply(
    path: &Path,
    password: &str,
    selected: &[String],
    paths: &RestorePaths,
    app: &AppInfo,
    cancel: &CancelToken,
    progress: &mut dyn FnMut(Progress),
) -> BackupResult<BackupRestoreReport> {
    let mut archive = Archive::open(path, password)?;
    let manifest = archive.manifest().clone();
    manifest::validate_for_restore(&manifest, app, &Limits::default())?;
    validate_restore_rules(&manifest)?;

    let selected = validate_selection(&manifest, selected)?;
    let old_projects = read_old_projects(&mut archive, &manifest, &selected);

    let mut cursor = Cursor {
        current: 0,
        total: 0,
        bytes_done: 0,
        bytes_total: 0,
    };
    for item in &manifest.items {
        if selected.contains(&item.id) && is_written_item(item) {
            cursor.total += item.files.len() as u64;
            cursor.bytes_total += item.size;
        }
    }

    let mut state = ApplyState::default();
    emit(
        progress,
        BackupPhase::Apply,
        None,
        &cursor,
    );

    let outcome = apply_items(
        &mut archive,
        &manifest,
        &selected,
        paths,
        cancel,
        progress,
        &mut state,
        &mut cursor,
    );
    if let Err(error) = outcome {
        let failures = rollback(&state.records);
        return Err(rollback_error(error, failures));
    }

    let plan = rewrite::plan(&manifest, paths, &state.applied_ids, old_projects.as_ref());
    if !plan.actions.is_empty() {
        if let Err(error) = rewrite::apply(&plan) {
            let failures = rollback(&state.records);
            return Err(rollback_error(error, failures));
        }
    }
    state.notes.extend(plan.notes.iter().cloned());

    emit(progress, BackupPhase::Report, None, &cursor);

    let mut external = external_actions(&manifest);
    for action in &state.external {
        if !external.iter().any(|existing| existing.id == action.id) {
            external.push(action.clone());
        }
    }

    let report = BackupRestoreReport {
        applied: state.applied,
        skipped: state.skipped,
        backups: state.backups,
        external,
        report_path: super::report::report_path(&paths.backup_dir)
            .display()
            .to_string(),
        ui_settings_restored: state.ui_settings_restored,
        notes: state.notes,
    };
    if let Err(error) = super::report::write_report(&paths.backup_dir, &report) {
        let failures = rollback(&state.records);
        return Err(rollback_error(error, failures));
    }
    Ok(report)
}

/// Deduplicate the selection, reject unknown and external ids, and require
/// every required copy item.
fn validate_selection(
    manifest: &BackupManifest,
    selected: &[String],
) -> BackupResult<BTreeSet<String>> {
    let mut set = BTreeSet::new();
    for id in selected {
        if !set.insert(id.clone()) {
            continue;
        }
        let item = manifest
            .items
            .iter()
            .find(|item| &item.id == id)
            .ok_or_else(|| {
                BackupError::invalid_input(format!(
                    "The backup does not contain the item '{id}'."
                ))
            })?;
        if item.restore_action != RestoreAction::Copy {
            return Err(BackupError::invalid_input(format!(
                "'{id}' is an external step and cannot be restored from the archive."
            )));
        }
    }

    for item in &manifest.items {
        if item.required
            && item.restore_action == RestoreAction::Copy
            && !set.contains(&item.id)
        {
            return Err(BackupError::invalid_input(format!(
                "The required item '{}' is not selected.",
                item.id
            )));
        }
    }
    Ok(set)
}

/// The old `projects.json` the rewrite needs to rename database folders.
fn read_old_projects(
    archive: &mut Archive,
    manifest: &BackupManifest,
    selected: &BTreeSet<String>,
) -> Option<Projects> {
    if !selected.contains("core.projects") {
        return None;
    }
    let item = manifest.items.iter().find(|item| item.id == "core.projects")?;
    let file = item.files.first()?;
    let mut bytes = Vec::new();
    if archive.read_file(&file.path, &mut bytes).is_err() {
        return None;
    }
    serde_json::from_slice(&bytes).ok()
}

#[allow(clippy::too_many_arguments)]
fn apply_items(
    archive: &mut Archive,
    manifest: &BackupManifest,
    selected: &BTreeSet<String>,
    paths: &RestorePaths,
    cancel: &CancelToken,
    progress: &mut dyn FnMut(Progress),
    state: &mut ApplyState,
    cursor: &mut Cursor,
) -> BackupResult<()> {
    for item in &manifest.items {
        if !selected.contains(&item.id) {
            if item.restore_action != RestoreAction::Copy && !item.files.is_empty() {
                state
                    .external
                    .push(generated_external(archive, item, paths));
            }
            state.skipped.push(item.id.clone());
            continue;
        }

        if item.restore_action != RestoreAction::Copy {
            state.skipped.push(item.id.clone());
            continue;
        }

        if item.files.is_empty() {
            state.skipped.push(item.id.clone());
            state.notes.push(format!(
                "The archive contains no files for '{}'; nothing was replaced.",
                item.id
            ));
            continue;
        }

        if cancel.is_cancelled() {
            return Err(crate::container::cancelled_error());
        }

        let Some(root) = root_for_scope(item.scope, paths, manifest) else {
            state.skipped.push(item.id.clone());
            state.notes.push(format!(
                "'{}' was skipped because its target location is unavailable.",
                item.id
            ));
            continue;
        };

        if item.scope == BackupScope::Generated {
            apply_generated(archive, item, paths, state, cursor)?;
            emit(progress, BackupPhase::Apply, Some(&item.id), cursor);
            continue;
        }

        if item.replace.as_deref() == Some("directory") {
            apply_directory(archive, item, &root, cancel, cursor, state)?;
        } else {
            apply_files(archive, item, &root, cancel, cursor, state)?;
        }
        emit(progress, BackupPhase::Apply, Some(&item.id), cursor);
    }
    Ok(())
}

/// Write a generated item to `<backup dir>/<target>` without a `.whbak`: the
/// file is one-shot output the frontend takes and deletes.
fn apply_generated(
    archive: &mut Archive,
    item: &ManifestItem,
    paths: &RestorePaths,
    state: &mut ApplyState,
    cursor: &mut Cursor,
) -> BackupResult<()> {
    let file = item.files.first().ok_or_else(|| {
        BackupError::invalid_input(format!("The generated item '{}' has no file.", item.id))
    })?;
    let target = super::preflight::generated_target(paths, item)?;
    check_under_root(&paths.backup_dir, &target)?;

    let mut bytes = Vec::new();
    archive.read_file(&file.path, &mut bytes)?;
    write_atomic(&target, &bytes)?;

    let mut external = crate::external::restore_generated(&item.id, &bytes, &paths.backup_dir)?;
    state.external.append(&mut external);
    if item.id == "core.uiSettings" {
        state.ui_settings_restored = true;
    }

    state.applied_ids.push(item.id.clone());
    state.applied.push(RestoreReportItem {
        id: item.id.clone(),
        action: item.restore_action,
        target: Some(target.display().to_string()),
        files: item.files.len() as u64,
        bytes: item.size,
        backup: None,
    });
    cursor.advance(item.size);
    Ok(())
}

/// Replace a whole directory: move the old one aside, recreate it, then write
/// every packed file beneath it.
fn apply_directory(
    archive: &mut Archive,
    item: &ManifestItem,
    root: &Path,
    cancel: &CancelToken,
    cursor: &mut Cursor,
    state: &mut ApplyState,
) -> BackupResult<()> {
    let relative = item.target.as_deref().unwrap_or("");
    let target = resolve_target(root, relative)?;
    check_under_root(root, &target)?;
    let source = item_source(item)?;

    let backup = if target.exists() {
        if !target.is_dir() {
            return Err(BackupError::io(format!(
                "The target {} is not a directory.",
                target.display()
            )));
        }
        Some(move_to_backup(&target)?)
    } else {
        None
    };
    state.records.push(ApplyRecord {
        target: target.clone(),
        backup: backup.clone(),
        directory: true,
    });
    if let Some(backup) = &backup {
        state.backups.push(backup.display().to_string());
    }

    fs::create_dir_all(&target).map_err(|error| {
        BackupError::io(format!(
            "Failed to create {}: {error}",
            target.display()
        ))
    })?;

    for file in &item.files {
        if cancel.is_cancelled() {
            return Err(crate::container::cancelled_error());
        }
        let below = relative_after_source(&item.id, &source, &file.path)?;
        let file_target = join_relative(&target, below)?;
        check_under_root(root, &file_target)?;
        write_file(archive, &file.path, &file_target)?;
        cursor.advance(file.size);
    }

    state.applied_ids.push(item.id.clone());
    state.applied.push(RestoreReportItem {
        id: item.id.clone(),
        action: item.restore_action,
        target: Some(target.display().to_string()),
        files: item.files.len() as u64,
        bytes: item.size,
        backup: backup.map(|path| path.display().to_string()),
    });
    Ok(())
}

/// Replace single files or a whitelist inside a directory. A SQLite database's
/// `-wal`/`-shm` sidecars move to `.whbak` with the same suffix.
fn apply_files(
    archive: &mut Archive,
    item: &ManifestItem,
    root: &Path,
    cancel: &CancelToken,
    cursor: &mut Cursor,
    state: &mut ApplyState,
) -> BackupResult<()> {
    let relative_target = item.target.as_deref().unwrap_or("");
    let target_root = resolve_target(root, relative_target)?;
    check_under_root(root, &target_root)?;
    let source = item_source(item)?;
    let mut item_backup = None;

    for file in &item.files {
        if cancel.is_cancelled() {
            return Err(crate::container::cancelled_error());
        }
        let below = relative_after_source(&item.id, &source, &file.path)?;
        let target = join_relative(&target_root, below)?;
        check_under_root(root, &target)?;

        let backup = if target.exists() {
            let backup = move_to_backup(&target)?;
            state.backups.push(backup.display().to_string());
            if item.files.len() == 1 {
                item_backup = Some(backup.display().to_string());
            }

            if is_sqlite_file(&target) {
                for sidecar in sqlite_sidecars(&target)?.into_iter().filter(|path| path.exists()) {
                    let sidecar_backup = move_sidecar_to_backup(&sidecar, &backup)?;
                    state
                        .backups
                        .push(sidecar_backup.display().to_string());
                    state.records.push(ApplyRecord {
                        target: sidecar,
                        backup: Some(sidecar_backup),
                        directory: false,
                    });
                }
            }
            Some(backup)
        } else {
            None
        };

        state.records.push(ApplyRecord {
            target: target.clone(),
            backup,
            directory: false,
        });
        write_file(archive, &file.path, &target)?;
        cursor.advance(file.size);
    }

    state.applied_ids.push(item.id.clone());
    state.applied.push(RestoreReportItem {
        id: item.id.clone(),
        action: item.restore_action,
        target: Some(target_root.display().to_string()),
        files: item.files.len() as u64,
        bytes: item.size,
        backup: item_backup,
    });
    Ok(())
}

/// Write one archive file through a sibling `.tmp`, `sync_all`, then rename.
fn write_file(archive: &mut Archive, package_path: &str, target: &Path) -> BackupResult<u64> {
    if let Some(parent) = target.parent() {
        fs::create_dir_all(parent).map_err(|error| {
            BackupError::io(format!(
                "Failed to create {}: {error}",
                parent.display()
            ))
        })?;
    }

    let temporary = temp_path(target);
    if temporary.exists() {
        fs::remove_file(&temporary)?;
    }

    let written = (|| {
        let mut file = File::create(&temporary).map_err(|error| {
            BackupError::io(format!(
                "Failed to write {}: {error}",
                temporary.display()
            ))
        })?;
        let written = archive.read_file(package_path, &mut file)?;
        file.sync_all()?;
        Ok::<u64, BackupError>(written)
    })();

    match written {
        Ok(bytes) => {
            if target.exists() {
                fs::remove_file(target)?;
            }
            fs::rename(&temporary, target).map_err(|error| {
                BackupError::io(format!(
                    "Failed to finalize {}: {error}",
                    target.display()
                ))
            })?;
            Ok(bytes)
        }
        Err(error) => {
            let _ = fs::remove_file(&temporary);
            Err(error)
        }
    }
}

/// Write bytes to `target` through a sibling `.tmp`, replacing an existing
/// generated file without keeping a `.whbak`.
fn write_atomic(target: &Path, bytes: &[u8]) -> BackupResult<()> {
    if let Some(parent) = target.parent() {
        fs::create_dir_all(parent)?;
    }
    let temporary = temp_path(target);
    {
        let mut file = File::create(&temporary)?;
        file.write_all(bytes)?;
        file.sync_all()?;
    }
    if target.exists() {
        fs::remove_file(target)?;
    }
    fs::rename(&temporary, target)?;
    Ok(())
}

/// The `.whbak` name a SQLite sidecar takes: the main file's suffix, so the
/// three files stay recognisable as one old database.
fn move_sidecar_to_backup(sidecar: &Path, main_backup: &Path) -> BackupResult<PathBuf> {
    let main_suffix = backup_suffix_of(main_backup).ok_or_else(|| {
        BackupError::internal("The SQLite backup name has no suffix.")
    })?;
    let parent = sidecar.parent().unwrap_or_else(|| Path::new(""));
    let name = sidecar
        .file_name()
        .map(|value| value.to_string_lossy().into_owned())
        .unwrap_or_else(|| "sidecar".into());
    let mut candidate = parent.join(format!("{name}.whbak-{main_suffix}"));
    let mut index = 1u32;
    while candidate.exists() {
        candidate = parent.join(format!("{name}.whbak-{main_suffix}-{index}"));
        index += 1;
    }
    fs::rename(sidecar, &candidate)?;
    Ok(candidate)
}

/// The `yyyyMMdd-HHmmss[-n]` part of a `.whbak` path.
fn backup_suffix_of(backup: &Path) -> Option<String> {
    let name = backup.file_name()?.to_string_lossy();
    let (_, suffix) = name.split_once(".whbak-")?;
    Some(suffix.to_string())
}

/// Undo every recorded action in reverse order. Failures are collected, not
/// hidden: the caller reports them together with the original error.
fn rollback(records: &[ApplyRecord]) -> Vec<String> {
    let mut failures = Vec::new();
    for record in records.iter().rev() {
        let removed = if record.directory {
            remove_dir_if_exists(&record.target)
        } else {
            remove_file_if_exists(&record.target)
        };
        if let Err(error) = removed {
            failures.push(format!("{}: {error}", record.target.display()));
        }
        if let Some(backup) = &record.backup {
            if let Err(error) = fs::rename(backup, &record.target) {
                failures.push(format!(
                    "{} -> {}: {error}",
                    backup.display(),
                    record.target.display()
                ));
            }
        }
    }
    failures
}

fn remove_file_if_exists(path: &Path) -> std::io::Result<()> {
    match fs::remove_file(path) {
        Ok(()) => Ok(()),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(error) => Err(error),
    }
}

fn remove_dir_if_exists(path: &Path) -> std::io::Result<()> {
    match fs::remove_dir_all(path) {
        Ok(()) => Ok(()),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(error) => Err(error),
    }
}

/// Combine the original failure with any rollback failures. A clean rollback
/// keeps the original error code; a dirty one becomes `internal`.
fn rollback_error(original: BackupError, failures: Vec<String>) -> BackupError {
    if failures.is_empty() {
        return original;
    }
    let mut error = BackupError::internal(format!(
        "{} The rollback also failed for {} target(s).",
        original.message,
        failures.len()
    ));
    let mut detail = original
        .detail
        .clone()
        .map(|detail| format!("{detail}; "))
        .unwrap_or_default();
    detail.push_str(&failures.join("; "));
    error.detail = Some(detail);
    error.code = BackupErrorCode::Internal;
    error
}

fn item_source(item: &ManifestItem) -> BackupResult<String> {
    item.source.clone().ok_or_else(|| {
        BackupError::invalid_input(format!("The item '{}' has no source path.", item.id))
    })
}

fn external_action(item: &ManifestItem) -> ExternalAction {
    ExternalAction {
        id: item.id.clone(),
        restore_action: item.restore_action,
        note: item.note.clone(),
        status: "todo".to_string(),
        commands: Vec::new(),
    }
}

/// Turn a packed generated item (the Scoop inventory) into its checklist entry.
/// The archive holds the data; [`crate::external::restore_generated`] builds the
/// commands. A read or parse failure falls back to the plain action so the
/// report still lists the step.
fn generated_external(
    archive: &mut Archive,
    item: &ManifestItem,
    paths: &RestorePaths,
) -> ExternalAction {
    if item.scope == BackupScope::Generated {
        if let Some(file) = item.files.first() {
            let mut bytes = Vec::new();
            if archive.read_file(&file.path, &mut bytes).is_ok() {
                if let Ok(actions) =
                    crate::external::restore_generated(&item.id, &bytes, &paths.backup_dir)
                {
                    if let Some(action) = actions.into_iter().find(|action| action.id == item.id) {
                        return action;
                    }
                }
            }
        }
    }
    external_action(item)
}

fn emit(
    progress: &mut dyn FnMut(Progress),
    phase: BackupPhase,
    item_id: Option<&str>,
    cursor: &Cursor,
) {
    progress(Progress {
        task: BackupTaskKind::Restore,
        phase,
        item_id: item_id.map(str::to_string),
        current: cursor.current,
        total: cursor.total,
        bytes_done: cursor.bytes_done,
        bytes_total: cursor.bytes_total,
    });
}
