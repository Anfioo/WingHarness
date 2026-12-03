//! The v2 repository marker: initialization, opening and status.
//!
//! A store is a git repository whose root carries `.agent-sync-store.json`
//! with `schema = 2` and `kind = "agent-sync-store"`. The marker is the first
//! commit, before any metadata or asset. A v1 store (`.shaic-store.toml`) is
//! never migrated: opening it is refused and the caller is told to create a
//! new store or clone one.

use std::fs;
use std::path::Path;
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};

use crate::assets::{AgentSyncError, AgentSyncErrorCode, RepoStatus, Result};
use crate::error::Error as StoreError;
use crate::store::git;

/// The marker file at the store root.
pub const MARKER_FILE: &str = ".agent-sync-store.json";
/// The marker file of the v1 engine; its presence marks a store this build
/// refuses to open.
const V1_MARKER_FILE: &str = ".shaic-store.toml";
const STORE_SCHEMA: u32 = 2;
const STORE_KIND: &str = "agent-sync-store";
const INITIAL_COMMIT_MESSAGE: &str = "chore: initialize agent-sync store";

/// The built-in ignores every store carries. Kept small and explicit: the
/// checker is the real backstop, this only keeps obvious secrets and
/// machine-local directories out of a history the user may publish.
const DEFAULT_IGNORES: &[&str] = &[
    ".env",
    ".env.*",
    "*.pem",
    "*.key",
    "id_rsa*",
    ".DS_Store",
    "node_modules/",
];

#[derive(Debug, Clone, Serialize, Deserialize)]
struct Marker {
    schema: u32,
    kind: String,
    created_at: i64,
    tool_version: String,
}

fn internal(message: impl Into<String>) -> AgentSyncError {
    AgentSyncError::new(AgentSyncErrorCode::Internal, message)
}

fn schema_unsupported(message: impl Into<String>) -> AgentSyncError {
    AgentSyncError::new(AgentSyncErrorCode::RepoSchemaUnsupported, message)
}

fn map_store_error(error: StoreError, context: &str) -> AgentSyncError {
    let code = match error {
        StoreError::InvalidRemote(_) => AgentSyncErrorCode::InvalidInput,
        StoreError::StoreNotInitialized => AgentSyncErrorCode::RepoNotInitialized,
        StoreError::PathEscape { .. } | StoreError::SymlinkEscape(_) => {
            AgentSyncErrorCode::PathEscape
        }
        _ => AgentSyncErrorCode::Internal,
    };
    AgentSyncError::new(code, format!("{context}: {error}"))
}

fn now_secs() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0)
}

/// Read and validate the marker. `Ok(None)` means the root carries neither
/// marker; a v1 marker, a malformed marker or a marker with another schema is
/// an error the caller must surface instead of writing next to it.
fn load_marker(root: &Path) -> Result<Option<Marker>> {
    let marker_path = root.join(MARKER_FILE);
    if !marker_path.is_file() {
        if root.join(V1_MARKER_FILE).is_file() {
            return Err(schema_unsupported(format!(
                "{} is a v1 (shaic) store; this build only opens schema {STORE_SCHEMA} stores — create a new store or clone an existing one",
                root.display()
            )));
        }
        return Ok(None);
    }
    let raw = fs::read_to_string(&marker_path).map_err(|source| {
        internal(format!(
            "cannot read the store marker {}: {source}",
            marker_path.display()
        ))
    })?;
    let marker: Marker = serde_json::from_str(&raw).map_err(|source| {
        schema_unsupported(format!(
            "cannot parse the store marker {}: {source}",
            marker_path.display()
        ))
    })?;
    if marker.schema != STORE_SCHEMA || marker.kind != STORE_KIND {
        return Err(schema_unsupported(format!(
            "{} declares schema {} kind {:?}; this build only opens schema {STORE_SCHEMA} kind {STORE_KIND:?}",
            marker_path.display(),
            marker.schema,
            marker.kind
        )));
    }
    Ok(Some(marker))
}

fn write_marker(root: &Path) -> Result<()> {
    let marker = Marker {
        schema: STORE_SCHEMA,
        kind: STORE_KIND.to_string(),
        created_at: now_secs(),
        tool_version: env!("CARGO_PKG_VERSION").to_string(),
    };
    let mut text = serde_json::to_string_pretty(&marker)
        .map_err(|source| internal(format!("cannot serialize the store marker: {source}")))?;
    text.push('\n');
    let path = root.join(MARKER_FILE);
    fs::write(&path, text).map_err(|source| {
        internal(format!(
            "cannot write the store marker {}: {source}",
            path.display()
        ))
    })
}

/// Append any missing default ignore lines. Returns `true` when the file
/// changed.
fn ensure_gitignore(root: &Path) -> Result<bool> {
    let path = root.join(".gitignore");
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
    let mut changed = false;
    for line in DEFAULT_IGNORES {
        if content.lines().any(|existing| existing.trim() == *line) {
            continue;
        }
        if !content.is_empty() && !content.ends_with('\n') {
            content.push('\n');
        }
        content.push_str(line);
        content.push('\n');
        changed = true;
    }
    if changed || !path.is_file() {
        fs::write(&path, content)
            .map_err(|source| internal(format!("cannot write {}: {source}", path.display())))?;
        changed = true;
    }
    Ok(changed)
}

fn run_git(root: &Path, args: &[&str]) -> std::io::Result<std::process::Output> {
    crate::proc::hidden("git")
        .arg("-C")
        .arg(root)
        .args(args)
        .output()
}

fn git_failure(args: &[&str], output: &std::process::Output) -> AgentSyncError {
    internal(format!(
        "git {} failed: {}",
        args.join(" "),
        String::from_utf8_lossy(&output.stderr).trim()
    ))
}

fn git_ok(root: &Path, args: &[&str]) -> Result<String> {
    let output = run_git(root, args)
        .map_err(|source| internal(format!("could not run git {}: {source}", args.join(" "))))?;
    if !output.status.success() {
        return Err(git_failure(args, &output));
    }
    Ok(String::from_utf8_lossy(&output.stdout).into_owned())
}

/// Commits on a machine with no global git identity would otherwise fail with
/// git's own "please tell me who you are". This configures one locally in the
/// app-owned store repository only; the user's other repositories and their
/// global config are untouched.
fn ensure_identity(root: &Path) {
    for (key, value) in [
        ("user.name", "agent-sync"),
        ("user.email", "agent-sync@localhost"),
    ] {
        let current = run_git(root, &["config", "--get", key])
            .ok()
            .filter(|output| output.status.success())
            .map(|output| String::from_utf8_lossy(&output.stdout).trim().to_string());
        if current.is_none_or(|value| value.is_empty()) {
            let _ = run_git(root, &["config", key, value]);
        }
    }
}

fn has_staged_changes(root: &Path) -> Result<bool> {
    let args = ["diff", "--cached", "--quiet"];
    let output = run_git(root, &args)
        .map_err(|source| internal(format!("could not run git {}: {source}", args.join(" "))))?;
    match output.status.code() {
        Some(0) => Ok(false),
        Some(1) => Ok(true),
        _ => Err(git_failure(&args, &output)),
    }
}

fn commit_initial(root: &Path) -> Result<()> {
    git_ok(root, &["add", "--", MARKER_FILE, ".gitignore"])?;
    // A clone can already contain an identical `.gitignore`; there is then
    // nothing to record beyond the marker we just wrote, but guard anyway.
    if !has_staged_changes(root)? {
        return Ok(());
    }
    git_ok(root, &["commit", "-m", INITIAL_COMMIT_MESSAGE])?;
    Ok(())
}

/// Validate that `root` is an initialized v2 store without running git. Used
/// by callers (the scanner) that only need the schema guarantee before
/// touching the working tree.
pub(crate) fn ensure_openable(root: &Path) -> Result<()> {
    if !root.join(".git").exists() {
        return Err(AgentSyncError::new(
            AgentSyncErrorCode::RepoNotInitialized,
            format!(
                "the agent-sync store at {} is not initialized; initialize or clone it first",
                root.display()
            ),
        ));
    }
    match load_marker(root)? {
        Some(_) => Ok(()),
        None => Err(schema_unsupported(format!(
            "{} has a git repository but no {MARKER_FILE}; create a new store or clone an existing one",
            root.display()
        ))),
    }
}

/// Initialize or clone the store at `root`.
///
/// - a repository with a valid v2 marker is reused as-is;
/// - a repository with a missing or v1 marker is refused, never migrated;
/// - otherwise `remote` selects `git clone`, no remote selects `git init`,
///   followed by the marker, `.gitignore`, the initial commit and a push.
pub fn init(root: &Path, remote: Option<&str>) -> Result<RepoStatus> {
    if let Some(url) = remote {
        git::validate_remote_url(url).map_err(|error| {
            AgentSyncError::new(
                AgentSyncErrorCode::InvalidInput,
                format!("invalid remote url {url:?}: {error}"),
            )
        })?;
    }

    if root.join(".git").exists() {
        // Reuse only a correct v2 store; `load_marker` refuses v1 and any
        // other schema, which is exactly what Q4 asks for.
        load_marker(root)?;
        return status(root);
    }

    if let Some(url) = remote {
        if root.is_dir()
            && fs::read_dir(root)
                .map(|mut entries| entries.next().is_some())
                .unwrap_or(false)
        {
            return Err(AgentSyncError::new(
                AgentSyncErrorCode::InvalidInput,
                format!(
                    "cannot clone the agent-sync store into {}: the directory is not empty",
                    root.display()
                ),
            ));
        }
        git::clone(url, root)
            .map_err(|error| map_store_error(error, "cloning the agent-sync store"))?;
        // A cloned store may already be initialized: keep its marker and
        // history untouched instead of adding an initial commit on top.
        if load_marker(root)?.is_some() {
            return status(root);
        }
    } else {
        fs::create_dir_all(root).map_err(|source| {
            internal(format!(
                "cannot create the store directory {}: {source}",
                root.display()
            ))
        })?;
        git::init(root)
            .map_err(|error| map_store_error(error, "initializing the agent-sync store"))?;
    }

    write_marker(root)?;
    ensure_gitignore(root)?;
    ensure_identity(root);
    commit_initial(root)?;

    if git::has_remote(root) {
        let branch = git::current_branch(root)
            .map_err(|error| map_store_error(error, "reading the store branch"))?;
        if !branch.is_empty() && branch != "HEAD" {
            git::push(root, &branch).map_err(|error| {
                internal(format!(
                    "the store at {} was initialized locally, but the initial push failed: {error}",
                    root.display()
                ))
            })?;
        }
    }

    status(root)
}

/// Open an initialized store, refusing anything that is not schema 2.
pub fn open(root: &Path) -> Result<RepoStatus> {
    ensure_openable(root)?;
    status(root)
}

/// Report the store's state. An uninitialized directory is not an error —
/// `initialized: false` is what the page renders — but a git repository with
/// a missing or unsupported marker is.
pub fn status(root: &Path) -> Result<RepoStatus> {
    let path = root.display().to_string();
    if !root.join(".git").exists() {
        return Ok(RepoStatus {
            initialized: false,
            path,
            remote: None,
            branch: String::new(),
            head: None,
            clean: true,
        });
    }

    if load_marker(root)?.is_none() {
        return Err(schema_unsupported(format!(
            "{} has a git repository but no {MARKER_FILE}; create a new store or clone an existing one",
            root.display()
        )));
    }

    let remote = git::origin_url(root)
        .ok()
        .map(|url| url.trim().to_string())
        .filter(|url| !url.is_empty());
    let branch = git::current_branch(root).unwrap_or_default();
    let branch = if branch == "HEAD" {
        String::new()
    } else {
        branch
    };
    let head = git::rev_parse(root, "HEAD")
        .ok()
        .map(|head| head.trim().to_string())
        .filter(|head| !head.is_empty());
    let clean = git::status_porcelain(root)
        .map(|status| status.trim().is_empty())
        .unwrap_or(false);

    Ok(RepoStatus {
        initialized: true,
        path,
        remote,
        branch,
        head,
        clean,
    })
}
