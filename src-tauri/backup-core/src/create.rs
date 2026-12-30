//! The create pipeline: collect every selected item, snapshot SQLite, sanitize,
//! prepare the container, write the archive and append history.
//!
//! A0 ships the surface; B3 implements the pipeline. The one hook the core
//! cannot perform itself is stopping Codeg's server before its database is
//! snapshotted — the root command layer supplies it through [`CreateHooks`].

use std::collections::{BTreeMap, BTreeSet};
use std::fs;
use std::path::{Path, PathBuf};

use chrono::{SecondsFormat, Utc};
use serde_json::json;
use uuid::Uuid;

use crate::error::{BackupError, BackupErrorCode, BackupResult};
use crate::models::{
    AppInfo, ArchiveScope, BackupHistoryEntry, BackupManifest, BackupPaths, BackupPhase,
    BackupPlan, BackupScope, BackupTaskKind, BackupTier, CancelToken, ItemMode, ManifestFile,
    ManifestItem, ManifestSource, ManifestTotals, PlanInput, PlanItem, PreparedFile, Progress,
    RestoreAction, ScoopInventory, Sensitivity, Source, SourceFile, SqliteSanitize,
};
use crate::{catalog, container, history, manifest, sanitize, sqlite};

/// Everything `backup_create` hands to the pipeline.
#[derive(Debug, Clone)]
pub struct CreateInput {
    pub path: PathBuf,
    pub tier: BackupTier,
    pub selected_ids: Vec<String>,
    pub password: String,
    pub confirm_secrets: bool,
    pub project_root: Option<String>,
    pub ui_settings: Option<BTreeMap<String, String>>,
    pub scoop_inventory: Option<ScoopInventory>,
}

/// Side effects the root crate must perform on the pipeline's behalf.
pub trait CreateHooks {
    /// Called before an item's SQLite database is snapshotted. The root layer
    /// stops Codeg's server for `platform.codeg`.
    fn before_sqlite(&mut self, item_id: &str);
}

/// Run a full create. Emits progress through `progress` and returns the history
/// entry that was appended.
pub async fn run(
    input: CreateInput,
    paths: &BackupPaths,
    app: &AppInfo,
    hooks: &mut dyn CreateHooks,
    cancel: &CancelToken,
    progress: &mut dyn FnMut(Progress),
) -> BackupResult<BackupHistoryEntry> {
    validate_input(&input)?;

    let plan_input = PlanInput {
        tier: input.tier,
        project_root: input.project_root.clone(),
        paths: paths.clone(),
        scoop_inventory: input.scoop_inventory.clone(),
    };
    let plan = catalog::plan(&plan_input)?;
    let selected = validate_selection(&plan, &input)?;

    let tmp_root = paths
        .backup_dir
        .join("tmp")
        .join(Uuid::new_v4().to_string());
    fs::create_dir_all(&tmp_root).map_err(|error| {
        BackupError::io(format!(
            "Failed to create the scratch directory {}: {error}",
            tmp_root.display()
        ))
    })?;

    let result = run_pipeline(
        &input,
        paths,
        app,
        hooks,
        cancel,
        progress,
        &plan_input,
        &plan,
        &selected,
        &tmp_root,
    )
    .await;

    // Snapshots and intermediate files never outlive the task, on success or
    // failure alike.
    let _ = fs::remove_dir_all(&tmp_root);
    result
}

fn validate_input(input: &CreateInput) -> BackupResult<()> {
    if input.password.chars().count() < 12 {
        return Err(BackupError::new(
            BackupErrorCode::WeakPassword,
            "Use a backup password with at least 12 characters.",
        ));
    }
    if let Some(root) = &input.project_root {
        let root = Path::new(root);
        if !root.is_dir() {
            return Err(BackupError::new(
                BackupErrorCode::NotFound,
                "The project folder was not found.",
            ));
        }
    }
    Ok(())
}

/// Check the requested ids against the plan: every id must exist and be
/// selectable, required items must be included, and a secret item demands the
/// full tier plus an explicit confirmation.
fn validate_selection(plan: &BackupPlan, input: &CreateInput) -> BackupResult<BTreeSet<String>> {
    let by_id: BTreeMap<&str, &PlanItem> = plan
        .items
        .iter()
        .map(|item| (item.id.as_str(), item))
        .collect();
    let mut selected = BTreeSet::new();
    for id in &input.selected_ids {
        let Some(item) = by_id.get(id.as_str()) else {
            return Err(BackupError::invalid_input(format!(
                "Unknown backup item: {id}"
            )));
        };
        if !item.selectable {
            return Err(BackupError::invalid_input(format!(
                "The backup item cannot be selected: {id}"
            )));
        }
        selected.insert(id.clone());
    }

    for item in &plan.items {
        // An unavailable required item is not offered at all, so it cannot be
        // selected; only a required item the plan actually offers must be in.
        if item.required && item.selectable && !selected.contains(&item.id) {
            return Err(BackupError::invalid_input(format!(
                "The required backup item must be selected: {}",
                item.id
            )));
        }
    }

    let includes_secret = plan
        .items
        .iter()
        .any(|item| selected.contains(&item.id) && item.sensitivity == Sensitivity::Secret);
    if includes_secret && (input.tier != BackupTier::Full || !input.confirm_secrets) {
        return Err(BackupError::new(
            BackupErrorCode::ConfirmationRequired,
            "The full backup includes saved credentials and must be confirmed.",
        ));
    }
    Ok(selected)
}

#[allow(clippy::too_many_arguments)]
async fn run_pipeline(
    input: &CreateInput,
    paths: &BackupPaths,
    app: &AppInfo,
    hooks: &mut dyn CreateHooks,
    cancel: &CancelToken,
    progress: &mut dyn FnMut(Progress),
    plan_input: &PlanInput,
    plan: &BackupPlan,
    selected: &BTreeSet<String>,
    tmp_root: &Path,
) -> BackupResult<BackupHistoryEntry> {
    let total = plan.items.len() as u64;
    let mut collected: Vec<SourceFile> = Vec::new();

    for (index, item) in plan.items.iter().enumerate() {
        if cancel.is_cancelled() {
            return Err(cancelled());
        }
        progress(Progress {
            task: BackupTaskKind::Create,
            phase: BackupPhase::Collect,
            item_id: Some(item.id.clone()),
            current: index as u64 + 1,
            total,
            bytes_done: 0,
            bytes_total: 0,
        });
        if !selected.contains(&item.id) {
            // Unselected items contribute nothing; skip records still reach the
            // manifest so the restore guide can list them.
            continue;
        }
        let files = collect_item(item, input, plan_input, hooks, cancel, tmp_root)
            .await
            .map_err(|mut error| {
                if error.code == BackupErrorCode::Io && error.detail.is_none() {
                    error.detail = item.source.clone();
                }
                error
            })?;
        collected.extend(files);
    }

    if cancel.is_cancelled() {
        return Err(cancelled());
    }

    progress(Progress {
        task: BackupTaskKind::Create,
        phase: BackupPhase::Prepare,
        item_id: None,
        current: total,
        total,
        bytes_done: 0,
        bytes_total: 0,
    });
    let prepared = container::prepare(&collected, cancel, progress)?;
    if cancel.is_cancelled() {
        return Err(cancelled());
    }

    let archive = build_manifest(input, paths, app, plan, selected, &prepared)?;
    manifest::validate_for_write(&archive)?;

    if let Err(error) = container::write(
        &input.path,
        &input.password,
        &archive,
        &collected,
        cancel,
        progress,
    ) {
        // `write` owns `.part`, but a short-circuit before it created one must
        // not leave a stale package behind a previous failed attempt either.
        remove_part(&input.path);
        return Err(error);
    }

    progress(Progress {
        task: BackupTaskKind::Create,
        phase: BackupPhase::Finalize,
        item_id: None,
        current: total,
        total,
        bytes_done: 0,
        bytes_total: 0,
    });

    let entry = BackupHistoryEntry {
        id: Uuid::new_v4().to_string(),
        path: input.path.to_string_lossy().into_owned(),
        created_at: archive.created_at.clone(),
        tier: archive.tier,
        scope: archive.scope,
        project_root: archive.source.project_root.clone(),
        app_version: app.version.clone(),
        item_count: archive.totals.items,
        file_count: archive.totals.files,
        bytes: archive.totals.bytes,
        status: "completed".to_string(),
    };
    history::append(&paths.backup_dir, &entry)?;
    Ok(entry)
}

async fn collect_item(
    item: &PlanItem,
    input: &CreateInput,
    plan_input: &PlanInput,
    hooks: &mut dyn CreateHooks,
    cancel: &CancelToken,
    tmp_root: &Path,
) -> BackupResult<Vec<SourceFile>> {
    if item.scope == BackupScope::Generated {
        return generated_files(item, input);
    }

    let mut files = catalog::collect(item, plan_input, cancel)?;
    if cancel.is_cancelled() {
        return Err(cancelled());
    }

    let sqlite_files = sqlite_targets(item);
    if !sqlite_files.is_empty() {
        hooks.before_sqlite(&item.id);
        for (relative, sanitize) in sqlite_files {
            if cancel.is_cancelled() {
                return Err(cancelled());
            }
            let relative = normalize_path(&relative);
            let Some(index) = match_source_index(&files, item, &relative) else {
                return Err(BackupError::internal(format!(
                    "The database source for {} was not collected.",
                    item.id
                )));
            };
            let source_path = match &files[index].source {
                Source::Path(path) => path.clone(),
                Source::Bytes(_) => {
                    return Err(BackupError::internal(format!(
                        "The database source for {} is not a file.",
                        item.id
                    )))
                }
            };
            let destination = tmp_root.join(&relative);
            if let Some(parent) = destination.parent() {
                fs::create_dir_all(parent)?;
            }
            if destination.is_file() {
                fs::remove_file(&destination)?;
            }
            sqlite::vacuum_into(&source_path, &destination).await?;
            if sanitize == SqliteSanitize::MoinHeaders || item.id == "content.moinDb" {
                sqlite::sanitize_moin_snapshot(&destination, input.tier == BackupTier::Full)
                    .await?;
            }
            files[index].source = Source::Path(destination);
        }
    }

    sanitize_item_files(item, &mut files, input.tier)?;
    Ok(files)
}

/// The databases to snapshot for an item. `PlanItem.sqlite_files` is the
/// authority; a `files` item whose include whitelist names a `.db` file is
/// snapshotted too, so a plan that omits the metadata still yields a consistent
/// copy instead of a raw live file.
fn sqlite_targets(item: &PlanItem) -> Vec<(String, SqliteSanitize)> {
    if !item.sqlite_files.is_empty() {
        return item
            .sqlite_files
            .iter()
            .map(|file| (file.relative_path.clone(), file.sanitize))
            .collect();
    }
    match item.mode {
        ItemMode::Files | ItemMode::Sqlite => item
            .filters
            .as_ref()
            .map(|filters| {
                filters
                    .include
                    .iter()
                    .filter(|pattern| {
                        !pattern.contains('*') && pattern.to_ascii_lowercase().ends_with(".db")
                    })
                    .map(|pattern| (pattern.clone(), SqliteSanitize::None))
                    .collect()
            })
            .unwrap_or_default(),
        ItemMode::Single | ItemMode::Directory => Vec::new(),
    }
}

/// The generated items are produced in memory: the root layer has already
/// collected the UI settings and the Scoop inventory.
fn generated_files(item: &PlanItem, input: &CreateInput) -> BackupResult<Vec<SourceFile>> {
    let (fallback_path, bytes) = match item.id.as_str() {
        "core.uiSettings" => {
            let settings = input.ui_settings.as_ref().ok_or_else(|| {
                BackupError::invalid_input("The UI settings for the backup are missing.")
            })?;
            let value = json!({ "version": 1, "settings": settings });
            ("external/ui-settings.json", serde_json::to_vec(&value)?)
        }
        "dev.scoopInventory" => {
            let inventory = input.scoop_inventory.as_ref().ok_or_else(|| {
                BackupError::new(BackupErrorCode::NotFound, "Scoop is not installed.")
            })?;
            (
                "generated/scoop-inventory.json",
                serde_json::to_vec(inventory)?,
            )
        }
        other => {
            return Err(BackupError::invalid_input(format!(
                "Unsupported generated backup item: {other}"
            )))
        }
    };
    let package_path = item
        .source
        .clone()
        .filter(|path| !path.is_empty())
        .unwrap_or_else(|| fallback_path.to_string());
    Ok(vec![SourceFile {
        item_id: item.id.clone(),
        package_path,
        source: Source::Bytes(bytes),
    }])
}

/// Read the small sensitive JSON documents into memory and apply the field
/// scrub. Only the three item ids with a rule are read; everything else stays a
/// path and the container streams it.
fn sanitize_item_files(
    item: &PlanItem,
    files: &mut [SourceFile],
    tier: BackupTier,
) -> BackupResult<()> {
    if tier == BackupTier::Full {
        return Ok(());
    }
    let applies = matches!(
        item.id.as_str(),
        "core.config" | "workspace.api" | "content.moinSettings"
    );
    if !applies {
        return Ok(());
    }
    for file in files.iter_mut() {
        if item.id == "workspace.api" && !file.package_path.to_ascii_lowercase().ends_with(".json")
        {
            continue;
        }
        let bytes = match &file.source {
            Source::Path(path) => fs::read(path).map_err(|error| {
                BackupError::io(format!("Failed to read {}: {error}", path.display()))
            })?,
            Source::Bytes(bytes) => bytes.clone(),
        };
        let sanitized = sanitize::sanitize_file(&item.id, &file.package_path, bytes, tier)?;
        file.source = Source::Bytes(sanitized);
    }
    Ok(())
}

fn build_manifest(
    input: &CreateInput,
    paths: &BackupPaths,
    app: &AppInfo,
    plan: &BackupPlan,
    selected: &BTreeSet<String>,
    prepared: &[PreparedFile],
) -> BackupResult<BackupManifest> {
    let mut grouped: BTreeMap<&str, Vec<&PreparedFile>> = BTreeMap::new();
    for file in prepared {
        grouped.entry(file.item_id.as_str()).or_default().push(file);
    }

    let mut items = Vec::new();
    for item in &plan.items {
        let is_selected = selected.contains(&item.id);
        if !is_selected && item.action != RestoreAction::Skip {
            continue;
        }
        let files = if is_selected {
            grouped.get(item.id.as_str()).cloned().unwrap_or_default()
        } else {
            Vec::new()
        };
        let (sha256, size) = if is_selected {
            item_digest(&files)
        } else {
            (None, 0)
        };
        let manifest_files = files
            .iter()
            .map(|file| ManifestFile {
                path: file.package_path.clone(),
                size: file.size,
                sha256: file.sha256.clone(),
                compression: file.compression,
                compressed_size: file.compressed_size,
                chunks: file.chunks,
                nonce_prefix: file.nonce_prefix.clone(),
            })
            .collect();
        items.push(ManifestItem {
            id: item.id.clone(),
            group: item.group.clone(),
            scope: item.scope,
            source: item.source.clone(),
            target: item.target.clone(),
            restore_action: item.action,
            sensitivity: item.sensitivity,
            required: item.required,
            replace: replace_kind(item.mode),
            sha256,
            size,
            note: item.note.clone(),
            files: manifest_files,
        });
    }

    let totals = ManifestTotals {
        items: items.len() as u64,
        files: prepared.len() as u64,
        bytes: prepared.iter().map(|file| file.size).sum(),
    };

    Ok(BackupManifest {
        format: 1,
        app: app.clone(),
        created_at: Utc::now().to_rfc3339_opts(SecondsFormat::Secs, true),
        tier: plan.tier,
        scope: plan.scope,
        source: ManifestSource {
            data_dir: display(&paths.data_dir),
            default_dir: display(&paths.default_dir),
            home: display(&paths.home),
            downloads_dir: display(&paths.downloads_dir),
            scoop_root: paths.scoop_root.as_deref().map(display),
            scoop_global_root: paths.scoop_global_root.as_deref().map(display),
            codeg_data_dir: display(&paths.codeg_data_dir),
            project_root: if plan.scope == ArchiveScope::Project {
                input.project_root.clone()
            } else {
                None
            },
        },
        totals,
        items,
    })
}

/// The item-level digest: a single file uses its own hash, otherwise the
/// aggregate over sorted `"path\0sha256\0size\n"` lines (plan §5.2).
fn item_digest(files: &[&PreparedFile]) -> (Option<String>, u64) {
    match files {
        [] => (None, 0),
        [file] => (Some(file.sha256.clone()), file.size),
        _ => {
            let owned: Vec<PreparedFile> = files.iter().map(|file| (*file).clone()).collect();
            let (digest, size) = manifest::dir_digest(&owned);
            (Some(digest), size)
        }
    }
}

fn replace_kind(mode: ItemMode) -> Option<String> {
    match mode {
        ItemMode::Directory => Some("directory".to_string()),
        // A `sqlite` item is one database file under a directory-shaped source,
        // so it replaces that file, not the whole directory.
        ItemMode::Files | ItemMode::Sqlite => Some("files".to_string()),
        ItemMode::Single => None,
    }
}

/// The package path a SQLite database has inside its item. `collect` builds
/// `item.source + "/" + relative`, but some plans carry the file itself as the
/// source, so both shapes are accepted.
fn expected_package_path(item: &PlanItem, relative: &str) -> String {
    match item
        .source
        .as_deref()
        .map(normalize_path)
        .filter(|source| !source.is_empty())
    {
        Some(source) => {
            let suffix = format!("/{relative}");
            if source == relative || source.ends_with(&suffix) {
                source
            } else {
                format!("{source}/{relative}")
            }
        }
        None => relative.to_string(),
    }
}

fn match_source_index(files: &[SourceFile], item: &PlanItem, relative: &str) -> Option<usize> {
    let expected = expected_package_path(item, relative);
    if let Some(index) = files
        .iter()
        .position(|file| normalize_path(&file.package_path) == expected)
    {
        return Some(index);
    }
    let suffix = format!("/{relative}");
    files.iter().position(|file| {
        let path = normalize_path(&file.package_path);
        path == relative || path.ends_with(&suffix)
    })
}

fn normalize_path(path: &str) -> String {
    let path = path.replace('\\', "/");
    path.trim_start_matches("./")
        .trim_start_matches('/')
        .to_string()
}

fn display(path: &Path) -> String {
    path.to_string_lossy().into_owned()
}

fn part_path(path: &Path) -> PathBuf {
    let mut value = path.as_os_str().to_os_string();
    value.push(".part");
    PathBuf::from(value)
}

fn remove_part(path: &Path) {
    let _ = fs::remove_file(part_path(path));
}

fn cancelled() -> BackupError {
    BackupError::new(BackupErrorCode::Cancelled, "The backup task was cancelled.")
}
