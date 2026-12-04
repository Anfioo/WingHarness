//! Local state files: `<data dir>/agent-sync/global.local.json` and a
//! project's `.agent-sync.local.json`.
//!
//! Both files are machine-local JSON. They are written atomically (same-
//! directory temp file, `sync_all`, rename). Only a missing file falls back to
//! the defaults; a present-but-unreadable or old-format file is a clear error
//! and is left in place for the user to inspect. The project file additionally
//! refuses to be written into version control: it is ignored through the
//! project's `.gitignore` only when git does not already track it.

use std::fs::{self, File};
use std::io::Write;
use std::path::Path;

use crate::assets::{
    AgentSyncError, AgentSyncErrorCode, GlobalLocal, InstalledSelection, ProjectLocal,
    ProjectRecord, Result, ScheduleSettings,
};

/// The project-local file name. Callers pass the full path; this is the name
/// git commands and the `.gitignore` entry use.
pub const PROJECT_LOCAL_FILE: &str = ".agent-sync.local.json";

const LOCAL_SCHEMA: u32 = 1;

fn internal(message: impl Into<String>) -> AgentSyncError {
    AgentSyncError::new(AgentSyncErrorCode::Internal, message)
}

fn default_schedule() -> ScheduleSettings {
    ScheduleSettings {
        enabled: false,
        interval_minutes: 0,
    }
}

/// The defaults of a machine that has never configured global sync.
pub fn default_global() -> GlobalLocal {
    GlobalLocal {
        schema: LOCAL_SCHEMA,
        remote: None,
        repo_path: String::new(),
        installed: InstalledSelection::default(),
        install_targets: Vec::new(),
        install_map: Vec::new(),
        source_map: Vec::new(),
        projects: Vec::new(),
        trust: Vec::new(),
        schedule: default_schedule(),
        last_sync: None,
    }
}

/// A project file's defaults. P2 only reads this structure, so the default
/// fills the fields that can be derived from the path itself and leaves the
/// rest empty.
pub fn default_project(path: &Path) -> ProjectLocal {
    let parent = path.parent().unwrap_or_else(|| Path::new(""));
    let project_id = parent
        .file_name()
        .and_then(|name| name.to_str())
        .unwrap_or_default()
        .to_string();
    ProjectLocal {
        schema: LOCAL_SCHEMA,
        project_id,
        project_root: parent.display().to_string(),
        remote: None,
        branch: String::new(),
        worktree_path: String::new(),
        included: InstalledSelection::default(),
        source_map: Vec::new(),
        schedule: default_schedule(),
        promoted_to_global: Vec::new(),
        last_sync: None,
    }
}

/// Read a machine-local JSON file. A missing file is a fresh machine and gets
/// the defaults; a file that exists but is unreadable, unparsable, or declares
/// another schema is a clear error. It is left in place for the user to
/// inspect or remove, never renamed aside and never defaulted over: silently
/// replacing old or damaged state would be exactly the format guess this build
/// avoids.
fn read_json_or_default<T: serde::de::DeserializeOwned>(
    path: &Path,
    default: impl FnOnce() -> T,
) -> Result<T> {
    match fs::read(path) {
        Ok(bytes) => serde_json::from_slice::<T>(&bytes).map_err(|error| {
            AgentSyncError::new(
                AgentSyncErrorCode::RepoSchemaUnsupported,
                format!(
                    "cannot parse the local state {}: {error}; this build only reads the current format — back it up and remove it to start fresh",
                    path.display()
                ),
            )
        }),
        Err(source) if source.kind() == std::io::ErrorKind::NotFound => Ok(default()),
        Err(source) => Err(internal(format!(
            "cannot read the local state {}: {source}",
            path.display()
        ))),
    }
}

fn write_json_atomic<T: serde::Serialize>(path: &Path, value: &T) -> Result<()> {
    if let Some(parent) = path.parent()
        && !parent.as_os_str().is_empty()
    {
        fs::create_dir_all(parent).map_err(|source| {
            internal(format!(
                "cannot create the directory {}: {source}",
                parent.display()
            ))
        })?;
    }

    let mut text = serde_json::to_string_pretty(value)
        .map_err(|source| internal(format!("cannot serialize local state: {source}")))?;
    text.push('\n');

    let file_name = path
        .file_name()
        .and_then(|name| name.to_str())
        .ok_or_else(|| internal(format!("{} has no usable file name", path.display())))?;
    let temp = path.with_file_name(format!("{file_name}.{}.tmp", std::process::id()));

    let write_result = (|| -> std::io::Result<()> {
        let mut file = File::create(&temp)?;
        file.write_all(text.as_bytes())?;
        file.sync_all()?;
        Ok(())
    })();
    if let Err(source) = write_result {
        let _ = fs::remove_file(&temp);
        return Err(internal(format!(
            "cannot write the temporary local state file {}: {source}",
            temp.display()
        )));
    }

    if let Err(source) = fs::rename(&temp, path) {
        let _ = fs::remove_file(&temp);
        return Err(internal(format!(
            "cannot replace {}: {source}",
            path.display()
        )));
    }
    Ok(())
}

pub fn read_global(path: &Path) -> Result<GlobalLocal> {
    let value = read_json_or_default(path, default_global)?;
    if value.schema != LOCAL_SCHEMA {
        return Err(AgentSyncError::new(
            AgentSyncErrorCode::RepoSchemaUnsupported,
            format!(
                "{} declares local schema {}; this build only reads schema {LOCAL_SCHEMA}",
                path.display(),
                value.schema
            ),
        ));
    }
    Ok(value)
}

pub fn write_global_atomic(path: &Path, value: &GlobalLocal) -> Result<()> {
    write_json_atomic(path, value)
}

pub fn read_project(path: &Path) -> Result<ProjectLocal> {
    let value = read_json_or_default(path, || default_project(path))?;
    if value.schema != LOCAL_SCHEMA {
        return Err(AgentSyncError::new(
            AgentSyncErrorCode::RepoSchemaUnsupported,
            format!(
                "{} declares local schema {}; this build only reads schema {LOCAL_SCHEMA}",
                path.display(),
                value.schema
            ),
        ));
    }
    Ok(value)
}

/// Write one project's `projects/<id>.local.json` under the agent-sync data
/// directory.
///
/// The registry used to put `.agent-sync.local.json` into the project root,
/// which polluted the user's project. The per-project record now lives with
/// the rest of the machine-local state, so a project directory is only ever
/// written by an actual install.
pub fn write_project_record_atomic(path: &Path, value: &ProjectLocal) -> Result<()> {
    write_json_atomic(path, value)
}

/// Recover the project registry from `<agent-sync dir>/projects/*.local.json`.
///
/// `global.local.json` is the primary registry, but the per-project records
/// are the durable copy. If the global file is lost or reset, the project tab
/// and install-target resolution can still find the projects instead of
/// silently losing them. A damaged record is skipped and left in place.
pub fn read_project_records(dir: &Path) -> Vec<ProjectRecord> {
    let projects_dir = dir.join("projects");
    let entries = match fs::read_dir(&projects_dir) {
        Ok(entries) => entries,
        Err(_) => return Vec::new(),
    };

    let mut records = Vec::new();
    for entry in entries.flatten() {
        let path = entry.path();
        let Some(name) = path.file_name().and_then(|name| name.to_str()) else {
            continue;
        };
        let Some(id) = name.strip_suffix(".local.json") else {
            continue;
        };
        let Ok(state) = read_project(&path) else {
            eprintln!(
                "agent-sync: ignoring unreadable project record {}",
                path.display()
            );
            continue;
        };
        let record_id = if state.project_id.is_empty() {
            id.to_string()
        } else {
            state.project_id
        };
        records.push(ProjectRecord {
            name: record_id.clone(),
            id: record_id,
            root: state.project_root,
            updated_at: 0,
        });
    }
    records.sort_by(|left, right| left.id.cmp(&right.id));
    records
}

/// Write the project-local file, first making sure git does not track it.
///
/// - untracked in a git repository: the file name is appended to the
///   project's `.gitignore`;
/// - already tracked: refused, because an ignored file git already knows
///   about would still be committed;
/// - not a git repository (or no git on PATH): written without an ignore.
pub fn write_project_atomic(path: &Path, value: &ProjectLocal) -> Result<()> {
    ensure_project_local_untracked(path)?;
    write_json_atomic(path, value)
}

fn ensure_project_local_untracked(path: &Path) -> Result<()> {
    let Some(file_name) = path.file_name().and_then(|name| name.to_str()) else {
        return Err(AgentSyncError::new(
            AgentSyncErrorCode::InvalidInput,
            format!("{} has no usable file name", path.display()),
        ));
    };
    let project_root = path.parent().unwrap_or_else(|| Path::new("."));

    let output = crate::proc::hidden("git")
        .arg("-C")
        .arg(project_root)
        .args(["ls-files", "--error-unmatch", "--", file_name])
        .output();

    let output = match output {
        Ok(output) => output,
        // No git on PATH: nothing tracks the file, so skip the ignore step.
        Err(_) => return Ok(()),
    };

    match output.status.code() {
        // Tracked in the index or in HEAD.
        Some(0) => Err(AgentSyncError::new(
            AgentSyncErrorCode::InvalidInput,
            format!(
                "{file_name} is already tracked by git; run `git rm --cached {file_name}` before writing it"
            ),
        )),
        // Not tracked: safe to write, but keep it out of the project's diff.
        Some(1) => append_to_gitignore(project_root, file_name),
        // 128 is git's "not a git repository" for a directory outside any
        // work tree. Any other fatal code is still treated as "cannot tell",
        // which must not block the write.
        _ => Ok(()),
    }
}

fn append_to_gitignore(project_root: &Path, file_name: &str) -> Result<()> {
    let path = project_root.join(".gitignore");
    let mut content = match fs::read_to_string(&path) {
        Ok(content) => content,
        Err(source) if source.kind() == std::io::ErrorKind::NotFound => String::new(),
        Err(source) => {
            return Err(internal(format!(
                "cannot read {}: {source}",
                path.display()
            )));
        }
    };
    let already_ignored = content.lines().any(|line| {
        let line = line.trim();
        line == file_name || line == format!("/{file_name}")
    });
    if already_ignored {
        return Ok(());
    }
    if !content.is_empty() && !content.ends_with('\n') {
        content.push('\n');
    }
    content.push_str(file_name);
    content.push('\n');
    fs::write(&path, content)
        .map_err(|source| internal(format!("cannot write {}: {source}", path.display())))
}
