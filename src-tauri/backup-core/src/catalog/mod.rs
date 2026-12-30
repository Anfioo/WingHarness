//! The module catalog: the whitelist of everything an archive may contain,
//! the three tier presets, directory scanning and the generated Scoop
//! inventory.
//!
//! The authority table lives in [`items`]; this module turns it into a plan and
//! turns one planned item back into the files the container should read.

mod items;
mod scan;

use std::path::PathBuf;

use crate::error::{BackupError, BackupErrorCode, BackupResult};
use crate::models::{
    ArchiveScope, BackupPlan, BackupScope, BackupTier, BackupWarning, CancelToken, ItemFilters,
    ItemMode, PlanInput, PlanItem, Sensitivity, Source, SourceFile, SqliteFile, SqliteSanitize,
};

use items::{ItemSpec, RootKind, ITEMS, PROJECT_DB, SKIPS};

/// The plan's archive limits. The container enforces them as well; the plan
/// only warns because writing is where they actually matter.
const MAX_FILES: u64 = 100_000;
const MAX_FILE_BYTES: u64 = 8 * 1024 * 1024 * 1024;

/// Build the plan for a tier. Project mode returns only the project's database
/// workspace; app mode returns the tier's items plus every external record.
pub fn plan(input: &PlanInput) -> BackupResult<BackupPlan> {
    if input.project_root.is_some() {
        return Ok(project_plan(input));
    }
    Ok(app_plan(input))
}

fn project_plan(input: &PlanInput) -> BackupPlan {
    let mut warnings = Vec::new();
    let item = build_item(&PROJECT_DB, input, &mut warnings);
    let selected = item.default_selected;
    BackupPlan {
        tier: input.tier,
        scope: ArchiveScope::Project,
        project_root: input.project_root.clone(),
        total_bytes: if selected { item.size } else { 0 },
        file_count: if selected { item.file_count } else { 0 },
        items: vec![item],
        warnings,
    }
}

fn app_plan(input: &PlanInput) -> BackupPlan {
    let mut warnings = Vec::new();
    let mut items = Vec::new();
    for spec in ITEMS {
        if !tier_allows(spec, input.tier) {
            continue;
        }
        // A standard or light archive may not contain a secret copy item.
        if input.tier != BackupTier::Full && spec.sensitivity == Sensitivity::Secret {
            continue;
        }
        items.push(build_item(spec, input, &mut warnings));
    }
    for skip in SKIPS {
        items.push(skip_item(skip));
    }

    let mut total_bytes = 0_u64;
    let mut file_count = 0_u64;
    for item in &items {
        if item.default_selected {
            total_bytes = total_bytes.saturating_add(item.size);
            file_count = file_count.saturating_add(item.file_count);
        }
    }
    BackupPlan {
        tier: input.tier,
        scope: ArchiveScope::App,
        project_root: None,
        items,
        total_bytes,
        file_count,
        warnings,
    }
}

fn tier_allows(spec: &ItemSpec, tier: BackupTier) -> bool {
    match tier {
        BackupTier::Light => spec.light,
        BackupTier::Standard => spec.standard,
        BackupTier::Full => spec.full,
    }
}

fn default_for(spec: &ItemSpec, tier: BackupTier) -> bool {
    match tier {
        BackupTier::Full => spec.full_default,
        _ => true,
    }
}

fn build_item(spec: &ItemSpec, input: &PlanInput, warnings: &mut Vec<BackupWarning>) -> PlanItem {
    let filters = item_filters(spec);
    let mut item = PlanItem {
        id: spec.id.to_string(),
        group: spec.group.to_string(),
        scope: spec.scope,
        source: Some(spec.source.to_string()),
        target: Some(spec.target.to_string()),
        action: spec.action,
        // Full terminal profiles include arbitrary command arguments, so
        // exporting them requires the same consent as other secrets.
        sensitivity: if spec.id == "core.terminal" && input.tier == BackupTier::Full {
            Sensitivity::Secret
        } else {
            spec.sensitivity
        },
        required: spec.required,
        default_selected: false,
        selectable: false,
        size: 0,
        file_count: 0,
        mode: spec.mode,
        note: spec.note.to_string(),
        warning: None,
        filters,
        sqlite_files: Vec::new(),
    };

    if spec.root == RootKind::Generated {
        build_generated(spec, input, &mut item, warnings);
        item.default_selected = item.selectable && default_for(spec, input.tier);
        return item;
    }

    let Some(root) = resolve_root(spec.root, input) else {
        warnings.push(missing_warning(
            spec.id,
            "The source location is unavailable for this scope.",
        ));
        return item;
    };

    if spec.mode == ItemMode::Single {
        let path = single_source_path(spec, &root);
        match std::fs::metadata(&path) {
            Ok(metadata) if metadata.is_file() => {
                item.selectable = true;
                item.size = metadata.len();
                item.file_count = 1;
            }
            _ => warnings.push(missing_warning(spec.id, &path.display().to_string())),
        }
        item.default_selected = item.selectable && default_for(spec, input.tier);
        return item;
    }

    let base = root.join(spec.walk);
    match scan::walk(&base, item.filters.as_ref()) {
        Ok(output) => {
            // Modules create their databases lazily. A settings-only directory
            // is not a database, but a mixed item may still have files to save.
            if !spec.sqlite.is_empty() {
                item.sqlite_files = sqlite_files(spec, &output.files, input.tier);
            }
            item.selectable = spec.sqlite.is_empty() || output.file_count > 0;
            if !item.selectable {
                warnings.push(missing_warning(spec.id, &base.display().to_string()));
            }
            item.size = output.bytes;
            item.file_count = output.file_count;
            if output.file_count > MAX_FILES {
                warnings.push(BackupWarning {
                    code: "too-many-files".into(),
                    item_id: Some(spec.id.to_string()),
                    detail: Some(format!(
                        "{} holds {} files; the archive accepts at most {}.",
                        spec.id, output.file_count, MAX_FILES
                    )),
                });
            }
            if output.largest_file > MAX_FILE_BYTES {
                warnings.push(BackupWarning {
                    code: "file-too-large".into(),
                    item_id: Some(spec.id.to_string()),
                    detail: Some(format!("{} contains a file larger than 8 GiB.", spec.id)),
                });
            }
            for mut warning in output.warnings {
                warning.item_id = Some(spec.id.to_string());
                warnings.push(warning);
            }
            if output.file_count == 0 {
                item.note = format!(
                    "{} Empty directories are not stored in the archive.",
                    spec.note
                );
            }
        }
        Err(error) => warnings.push(missing_warning(spec.id, &error.to_string())),
    }

    item.default_selected = item.selectable && default_for(spec, input.tier);
    item
}

fn build_generated(
    spec: &ItemSpec,
    input: &PlanInput,
    item: &mut PlanItem,
    warnings: &mut Vec<BackupWarning>,
) {
    if spec.id == "dev.scoopInventory" {
        match &input.scoop_inventory {
            Some(inventory) => {
                item.selectable = true;
                item.size = serde_json::to_vec(inventory)
                    .map(|bytes| bytes.len() as u64)
                    .unwrap_or(0);
                item.file_count = 1;
            }
            None => warnings.push(BackupWarning {
                code: "scoop-not-installed".into(),
                item_id: Some(spec.id.to_string()),
                detail: Some(
                    "Scoop is not installed, so the bucket and application list cannot be generated."
                        .into(),
                ),
            }),
        }
    } else {
        // UI preferences are produced from the create input, not from disk.
        item.selectable = true;
        item.file_count = 1;
    }
}

fn skip_item(spec: &items::SkipSpec) -> PlanItem {
    PlanItem {
        id: spec.id.to_string(),
        group: "external".into(),
        scope: BackupScope::System,
        source: None,
        target: None,
        action: spec.action,
        sensitivity: spec.sensitivity,
        required: false,
        default_selected: false,
        selectable: false,
        size: 0,
        file_count: 0,
        mode: ItemMode::Files,
        note: spec.note.into(),
        warning: None,
        filters: None,
        sqlite_files: Vec::new(),
    }
}

fn sqlite_files(spec: &ItemSpec, files: &[scan::WalkedFile], tier: BackupTier) -> Vec<SqliteFile> {
    let sanitize = if spec.id == "content.moinDb" && tier != BackupTier::Full {
        SqliteSanitize::MoinHeaders
    } else {
        SqliteSanitize::None
    };
    files
        .iter()
        .filter(|file| {
            spec.sqlite
                .iter()
                .any(|db| file.relative.eq_ignore_ascii_case(db))
        })
        .map(|file| SqliteFile {
            relative_path: file.relative.clone(),
            sanitize,
        })
        .collect()
}

fn item_filters(spec: &ItemSpec) -> Option<ItemFilters> {
    match spec.mode {
        ItemMode::Single => None,
        _ => Some(ItemFilters {
            include: spec
                .include
                .iter()
                .map(|value| (*value).to_string())
                .collect(),
            exclude: spec
                .exclude
                .iter()
                .map(|value| (*value).to_string())
                .collect(),
        }),
    }
}

fn missing_warning(item_id: &str, detail: &str) -> BackupWarning {
    BackupWarning {
        code: "item-missing".into(),
        item_id: Some(item_id.to_string()),
        detail: Some(detail.to_string()),
    }
}

fn resolve_root(root: RootKind, input: &PlanInput) -> Option<PathBuf> {
    match root {
        RootKind::DataDir => Some(input.paths.data_dir.clone()),
        RootKind::Scoop => input.paths.scoop_root.clone(),
        RootKind::ScoopGlobal => input.paths.scoop_global_root.clone(),
        RootKind::CodegDataDir => Some(input.paths.codeg_data_dir.clone()),
        RootKind::CcsDir => Some(input.paths.ccs_dir.clone()),
        RootKind::MiseConfig => Some(input.paths.mise_config.clone()),
        RootKind::ScoopConfig => Some(input.paths.scoop_config.clone()),
        RootKind::Project => input.project_root.as_ref().map(PathBuf::from),
        RootKind::Generated => None,
    }
}

fn single_source_path(spec: &ItemSpec, root: &std::path::Path) -> PathBuf {
    match spec.root {
        RootKind::MiseConfig | RootKind::ScoopConfig => root.to_path_buf(),
        _ => root.join(spec.source),
    }
}

/// Collect one item's source files. Generated items return no bytes here; the
/// create pipeline produces them itself. SQLite items still return the live
/// database file; the pipeline swaps in its snapshot.
pub fn collect(
    item: &PlanItem,
    input: &PlanInput,
    cancel: &CancelToken,
) -> BackupResult<Vec<SourceFile>> {
    let Some(source_prefix) = item.source.as_deref() else {
        return Ok(Vec::new());
    };
    if item.scope == BackupScope::Generated {
        return Ok(Vec::new());
    }

    match item.mode {
        ItemMode::Single => {
            let path = single_item_path(item, input)?;
            if !path.is_file() {
                return Err(BackupError::new(
                    BackupErrorCode::NotFound,
                    format!("Cannot read {}: the file does not exist.", path.display()),
                ));
            }
            Ok(vec![SourceFile {
                item_id: item.id.clone(),
                package_path: source_prefix.to_string(),
                source: Source::Path(path),
            }])
        }
        ItemMode::Directory | ItemMode::Files | ItemMode::Sqlite => {
            let base = directory_base(item, input)?;
            let output = scan::walk(&base, item.filters.as_ref())?;
            // Never stream a newly appeared database as a raw file without its WAL.
            if let Some(spec) = ITEMS
                .iter()
                .find(|spec| spec.id == item.id && !spec.sqlite.is_empty())
            {
                if sqlite_files(spec, &output.files, input.tier) != item.sqlite_files {
                    return Err(BackupError::io(
                        "The database list changed during collection. Retry the backup.",
                    )
                    .with_detail(source_prefix));
                }
            }
            let mut files = Vec::with_capacity(output.files.len());
            for (index, file) in output.files.into_iter().enumerate() {
                if index % 256 == 0 && cancel.is_cancelled() {
                    return Err(BackupError::new(
                        BackupErrorCode::Cancelled,
                        "The backup was cancelled.",
                    ));
                }
                files.push(SourceFile {
                    item_id: item.id.clone(),
                    package_path: join_package(source_prefix, &file.relative),
                    source: Source::Path(file.absolute),
                });
            }
            Ok(files)
        }
    }
}

fn single_item_path(item: &PlanItem, input: &PlanInput) -> BackupResult<PathBuf> {
    match item.id.as_str() {
        "dev.miseGlobal" => Ok(input.paths.mise_config.clone()),
        "dev.scoopConfig" => Ok(input.paths.scoop_config.clone()),
        _ => {
            let root = scope_root(item.scope, input)?;
            Ok(root.join(item.source.as_deref().unwrap_or("")))
        }
    }
}

fn directory_base(item: &PlanItem, input: &PlanInput) -> BackupResult<PathBuf> {
    let base = match item.id.as_str() {
        "platform.codeg" => input.paths.codeg_data_dir.clone(),
        "ai.ccs" => input.paths.ccs_dir.clone(),
        "dev.scoopPersist" | "dev.pluginsPersist" => input
            .paths
            .scoop_root
            .clone()
            .ok_or_else(|| missing_scoop_root("Scoop"))?
            .join("persist"),
        "dev.scoopPersistGlobal" => input
            .paths
            .scoop_global_root
            .clone()
            .ok_or_else(|| missing_scoop_root("Scoop (global)"))?
            .join("persist"),
        "project.db" => input
            .project_root
            .as_ref()
            .map(PathBuf::from)
            .ok_or_else(|| {
                BackupError::new(
                    BackupErrorCode::NotFound,
                    "The project root is required for the project database.",
                )
            })?
            .join(".wh/db"),
        _ => scope_root(item.scope, input)?.join(item.source.as_deref().unwrap_or("")),
    };
    Ok(base)
}

fn scope_root(scope: BackupScope, input: &PlanInput) -> BackupResult<PathBuf> {
    match scope {
        BackupScope::DataDir => Ok(input.paths.data_dir.clone()),
        BackupScope::DefaultDir => Ok(input.paths.default_dir.clone()),
        BackupScope::Home => Ok(input.paths.home.clone()),
        BackupScope::Scoop => input
            .paths
            .scoop_root
            .clone()
            .ok_or_else(|| missing_scoop_root("Scoop")),
        BackupScope::ScoopGlobal => input
            .paths
            .scoop_global_root
            .clone()
            .ok_or_else(|| missing_scoop_root("Scoop (global)")),
        BackupScope::Project => input
            .project_root
            .as_ref()
            .map(PathBuf::from)
            .ok_or_else(|| {
                BackupError::new(
                    BackupErrorCode::NotFound,
                    "The project root is required for this item.",
                )
            }),
        BackupScope::Generated | BackupScope::System => Err(BackupError::invalid_input(
            "This item has no physical source directory.",
        )),
    }
}

fn missing_scoop_root(label: &str) -> BackupError {
    BackupError::new(
        BackupErrorCode::NotFound,
        format!("{label} is not installed."),
    )
}

fn join_package(prefix: &str, relative: &str) -> String {
    if prefix.is_empty() {
        relative.to_string()
    } else {
        format!("{prefix}/{relative}")
    }
}
