//! Asset trees: entry discovery, file collection, publish sets and digests.
//!
//! The tree is always read from the store working tree, byte for byte. A
//! directory asset is a directory below `skills/` or `agents/` whose entry
//! (`SKILL.md` / `AGENT.md`) must exist; an `mcp` asset is the single
//! `mcp/<id>.toml` file. Nothing here rewrites content or calls
//! `format_skill`: the scan already copied the source bytes, and publishing
//! must commit exactly those bytes.
//!
//! Ignore decisions are git's, not ours: candidates are filtered with
//! `git check-ignore --no-index`, which also honours `.gitignore`,
//! `.git/info/exclude` and nested `.gitignore` files. The asset-level
//! `.skillignore` is rewritten to repo-relative patterns and passed as the
//! extra excludes file. The user's global excludes file is always disabled so
//! one machine's `~/.config/git/ignore` cannot change what gets published.

use std::collections::HashSet;
use std::fs;
use std::io::Write as _;
use std::path::{Path, PathBuf};

use sha2::{Digest, Sha256};
use walkdir::WalkDir;

use crate::assets::meta::{kind_key, validate_id};
use crate::assets::{
    AgentSyncError, AgentSyncErrorCode, AssetFile, AssetKind, AssetTree, PublishSet, Result,
};
use crate::error::Error as StoreError;
use crate::store::git;

const SKILL_ENTRY: &str = "SKILL.md";
const AGENT_ENTRY: &str = "AGENT.md";
const SKILL_IGNORE: &str = ".skillignore";

fn internal(message: impl Into<String>) -> AgentSyncError {
    AgentSyncError::new(AgentSyncErrorCode::Internal, message)
}

fn not_found(message: impl Into<String>) -> AgentSyncError {
    AgentSyncError::new(AgentSyncErrorCode::AssetNotFound, message)
}

fn map_git_error(context: &str, error: StoreError) -> AgentSyncError {
    let code = match error {
        StoreError::PathEscape { .. } | StoreError::SymlinkEscape(_) => {
            AgentSyncErrorCode::PathEscape
        }
        StoreError::InvalidRemote(_) => AgentSyncErrorCode::InvalidInput,
        _ => AgentSyncErrorCode::Internal,
    };
    AgentSyncError::new(code, format!("{context}: {error}"))
}

/// The directory holding the asset: `skills/<id>`, `agents/<id>`, or `mcp`
/// for the single-file kind.
pub fn asset_dir_rel(kind: AssetKind, id: &str) -> String {
    match kind {
        AssetKind::Skill => format!("skills/{id}"),
        AssetKind::Agent => format!("agents/{id}"),
        AssetKind::Mcp => "mcp".to_string(),
    }
}

/// The entry file name relative to the asset root (`SKILL.md`, `AGENT.md`, or
/// `<id>.toml` for an MCP asset).
pub fn entry_name(kind: AssetKind, id: &str) -> String {
    match kind {
        AssetKind::Skill => SKILL_ENTRY.to_string(),
        AssetKind::Agent => AGENT_ENTRY.to_string(),
        AssetKind::Mcp => format!("{id}.toml"),
    }
}

/// The repo-relative path of the asset's entry file.
pub fn entry_repo_path(kind: AssetKind, id: &str) -> String {
    repo_relative(kind, id, &entry_name(kind, id))
}

/// The repo-relative prefix that a publish owns: the directory for directory
/// assets, the exact file for an MCP asset.
pub fn asset_prefix(kind: AssetKind, id: &str) -> String {
    match kind {
        AssetKind::Mcp => entry_repo_path(kind, id),
        _ => asset_dir_rel(kind, id),
    }
}

pub(crate) fn repo_relative(kind: AssetKind, id: &str, relative: &str) -> String {
    format!("{}/{}", asset_dir_rel(kind, id), relative)
}

pub(crate) fn asset_relative(kind: AssetKind, id: &str, repo_path: &str) -> Option<String> {
    let prefix = format!("{}/", asset_dir_rel(kind, id));
    repo_path
        .strip_prefix(&prefix)
        .map(str::to_string)
        .filter(|relative| !relative.is_empty())
}

fn hex(bytes: &[u8]) -> String {
    use std::fmt::Write as _;
    let mut out = String::with_capacity(bytes.len() * 2);
    for byte in bytes {
        let _ = write!(out, "{byte:02x}");
    }
    out
}

fn sha256_hex(bytes: &[u8]) -> String {
    hex(&Sha256::digest(bytes))
}

fn to_slash(path: &Path) -> Option<String> {
    let mut out = String::new();
    for component in path.components() {
        match component {
            std::path::Component::Normal(part) => {
                let part = part.to_str()?;
                if !out.is_empty() {
                    out.push('/');
                }
                out.push_str(part);
            }
            _ => return None,
        }
    }
    if out.is_empty() { None } else { Some(out) }
}

/// One existing file of the asset, already read. `relative` is asset-relative
/// and `/`-separated; `digest` is the file's own sha256.
pub(crate) struct LoadedFile {
    pub(crate) relative: String,
    pub(crate) size: u64,
    pub(crate) sha256: String,
}

impl LoadedFile {
    fn digest(&self) -> String {
        format!("sha256:{}", self.sha256)
    }
}

/// The collected asset tree plus the files the ignore rules excluded.
pub(crate) struct Collected {
    pub(crate) files: Vec<LoadedFile>,
    pub(crate) ignored: Vec<String>,
}

struct Candidate {
    relative: String,
    path: PathBuf,
}

/// Every regular file below the asset directory, before any ignore rule is
/// applied. Symlinks and nested `.git` trees are skipped, never followed.
fn candidate_files(root: &Path, kind: AssetKind, id: &str) -> Result<Vec<Candidate>> {
    if kind == AssetKind::Mcp {
        let relative = entry_name(kind, id);
        let path = root.join(asset_dir_rel(kind, id)).join(&relative);
        if !path.is_file() {
            return Err(not_found(format!(
                "the MCP asset {id} has no {} file",
                path.display()
            )));
        }
        return Ok(vec![Candidate { relative, path }]);
    }

    let dir = root.join(asset_dir_rel(kind, id));
    if !dir.is_dir() {
        return Err(not_found(format!(
            "the {} asset {id} does not exist at {}",
            kind_key(kind),
            dir.display()
        )));
    }

    let mut candidates = Vec::new();
    for entry in WalkDir::new(&dir).follow_links(false) {
        let entry = entry.map_err(|error| {
            internal(format!(
                "cannot walk the asset directory {}: {error}",
                dir.display()
            ))
        })?;
        if entry.depth() == 0 || !entry.file_type().is_file() {
            continue;
        }
        let relative = match entry.path().strip_prefix(&dir) {
            Ok(relative) => relative,
            Err(_) => continue,
        };
        if relative
            .components()
            .any(|component| component.as_os_str() == ".git")
        {
            continue;
        }
        let Some(relative) = to_slash(relative) else {
            return Err(AgentSyncError::new(
                AgentSyncErrorCode::InvalidInput,
                format!(
                    "the asset file {} is not a valid UTF-8 relative path",
                    entry.path().display()
                ),
            ));
        };
        candidates.push(Candidate {
            relative,
            path: entry.path().to_path_buf(),
        });
    }
    candidates.sort_by(|a, b| a.relative.cmp(&b.relative));

    let entry = entry_name(kind, id);
    if !candidates.iter().any(|file| file.relative == entry) {
        return Err(not_found(format!(
            "the {} asset {id} is missing its {entry} entry file",
            kind_key(kind)
        )));
    }
    Ok(candidates)
}

/// Rewrite `.skillignore` for use as a global excludes file.
///
/// A pattern containing a slash (other than only a trailing one) is anchored
/// to the ignore file's directory in gitignore semantics, while global
/// excludes are anchored to the repository root — so those patterns gain the
/// asset prefix. Patterns without an inner slash keep matching at any depth,
/// which is what asset-root semantics expect.
fn rewrite_skillignore(raw: &str, asset_prefix: &str) -> String {
    let mut out = String::new();
    for line in raw.lines() {
        let line = line.trim_end_matches('\r');
        if line.is_empty() || line.starts_with('#') {
            out.push_str(line);
            out.push('\n');
            continue;
        }
        let (negation, pattern) = match line.strip_prefix('!') {
            Some(rest) => ("!", rest),
            None => ("", line),
        };
        let without_trailing_slash = pattern.strip_suffix('/').unwrap_or(pattern);
        let rewritten = if let Some(anchored) = pattern.strip_prefix('/') {
            format!("{asset_prefix}/{anchored}")
        } else if without_trailing_slash.contains('/') {
            format!("{asset_prefix}/{pattern}")
        } else {
            pattern.to_string()
        };
        out.push_str(negation);
        out.push_str(&rewritten);
        out.push('\n');
    }
    out
}

/// The asset-relative paths the ignore rules exclude from a publish.
fn ignored_files(
    root: &Path,
    kind: AssetKind,
    id: &str,
    candidates: &[Candidate],
) -> Result<HashSet<String>> {
    if kind == AssetKind::Mcp || candidates.is_empty() {
        return Ok(HashSet::new());
    }

    let repo_paths: Vec<String> = candidates
        .iter()
        .map(|candidate| repo_relative(kind, id, &candidate.relative))
        .collect();

    let skillignore = root
        .join(asset_dir_rel(kind, id))
        .join(SKILL_IGNORE);
    let ignored = if skillignore.is_file() {
        let raw = fs::read_to_string(&skillignore).map_err(|source| {
            internal(format!(
                "cannot read the asset ignore file {}: {source}",
                skillignore.display()
            ))
        })?;
        let rewritten = rewrite_skillignore(&raw, &asset_dir_rel(kind, id));
        let mut file = tempfile::NamedTempFile::new()
            .map_err(|source| internal(format!("cannot create a temporary ignore file: {source}")))?;
        file.write_all(rewritten.as_bytes())
            .map_err(|source| internal(format!("cannot write the temporary ignore file: {source}")))?;
        file.flush()
            .map_err(|source| internal(format!("cannot flush the temporary ignore file: {source}")))?;
        let result = git::check_ignore_with_excludes(root, &repo_paths, Some(file.path()))
            .map_err(|error| map_git_error("checking the asset ignore rules", error))?;
        // The temporary file has to outlive the git call above.
        drop(file);
        result
    } else {
        git::check_ignore(root, &repo_paths)
            .map_err(|error| map_git_error("checking the repository ignore rules", error))?
    };

    Ok(ignored
        .into_iter()
        .filter_map(|path| asset_relative(kind, id, &path))
        .collect())
}

/// Collect the asset tree with the ignore rules applied. The entry file is
/// always part of the tree: ignoring it would leave the asset unreadable.
pub(crate) fn collect(root: &Path, kind: AssetKind, id: &str) -> Result<Collected> {
    validate_id(id)?;
    let candidates = candidate_files(root, kind, id)?;
    let ignored = ignored_files(root, kind, id, &candidates)?;
    let entry = entry_name(kind, id);

    let mut files = Vec::new();
    for candidate in &candidates {
        if ignored.contains(&candidate.relative) && candidate.relative != entry {
            continue;
        }
        let bytes = fs::read(&candidate.path).map_err(|source| {
            internal(format!(
                "cannot read the asset file {}: {source}",
                candidate.path.display()
            ))
        })?;
        files.push(LoadedFile {
            relative: candidate.relative.clone(),
            size: bytes.len() as u64,
            sha256: sha256_hex(&bytes),
        });
    }
    files.sort_by(|a, b| a.relative.cmp(&b.relative));

    let mut ignored: Vec<String> = candidates
        .iter()
        .filter(|candidate| {
            ignored.contains(&candidate.relative) && candidate.relative != entry
        })
        .map(|candidate| candidate.relative.clone())
        .collect();
    ignored.sort();

    Ok(Collected { files, ignored })
}

/// data-design §5.3: sorted `<sha256>  <size>  <relative path>` lines hashed
/// again. The relative path is asset-relative, which keeps the digest stable
/// if the asset is ever copied between kinds of stores.
fn directory_digest(files: &[LoadedFile]) -> String {
    let mut lines = String::new();
    for file in files {
        lines.push_str(&format!(
            "{}  {}  {}\n",
            file.sha256, file.size, file.relative
        ));
    }
    format!("sha256:{}", sha256_hex(lines.as_bytes()))
}

fn tree_digest(kind: AssetKind, files: &[LoadedFile]) -> String {
    match kind {
        AssetKind::Mcp => files
            .first()
            .map(LoadedFile::digest)
            .unwrap_or_else(|| format!("sha256:{}", sha256_hex(&[]))),
        _ => directory_digest(files),
    }
}

/// Collect a directory asset or an MCP file, with the ignore rules applied.
pub fn collect_tree(root: &Path, kind: AssetKind, id: &str) -> Result<AssetTree> {
    let collected = collect(root, kind, id)?;
    let digest = tree_digest(kind, &collected.files);
    Ok(AssetTree {
        kind,
        id: id.to_string(),
        entry: entry_name(kind, id),
        files: collected
            .files
            .iter()
            .map(|file| AssetFile {
                relative_path: file.relative.clone(),
                digest: file.digest(),
                size: file.size,
            })
            .collect(),
        digest,
    })
}

/// The exact repo-relative file set a publish commits, plus the paths the
/// previous HEAD has and this set does not.
pub fn publish_set(root: &Path, kind: AssetKind, id: &str) -> Result<PublishSet> {
    let collected = collect(root, kind, id)?;
    let mut files: Vec<String> = collected
        .files
        .iter()
        .map(|file| repo_relative(kind, id, &file.relative))
        .collect();
    files.sort();

    // A brand new store has an unborn HEAD; everything it has is unpublished.
    let tracked = if git::rev_parse(root, "HEAD").is_ok() {
        git::ls_tree(root, "HEAD", &asset_prefix(kind, id))
            .map_err(|error| map_git_error("reading the published asset tree", error))?
    } else {
        Vec::new()
    };
    let kept: HashSet<&String> = files.iter().collect();
    let mut removed: Vec<String> = tracked
        .into_iter()
        .filter(|path| !kept.contains(path))
        .collect();
    removed.sort();

    Ok(PublishSet {
        files,
        removed,
        digest: tree_digest(kind, &collected.files),
    })
}

/// The `content_digest` of the asset as it currently sits in the working tree.
pub fn digest_tree(root: &Path, kind: AssetKind, id: &str) -> Result<String> {
    Ok(collect_tree(root, kind, id)?.digest)
}
