//! Asset trees: entry discovery, file collection, publish sets and digests.
//!
//! The tree is always read from the store working tree, byte for byte. A
//! directory asset is a directory below `skills/` or `agents/` whose entry
//! (`SKILL.md` / `AGENT.md`) must exist; an `mcp` asset is the single
//! `mcp/<id>.toml` file. Nothing here rewrites content or calls
//! `format_skill`: the scan already copied the source bytes, and publishing
//! must commit exactly those bytes.
//!
//! Ignore decisions belong to the app, not to git. [`AssetIgnoreRules`] applies
//! the built-in patterns first, re-admits a built-in-ignored path only when the
//! metadata's `include` lists it, and lets `exclude` win over both. The result
//! is the same file set the scan writes and the publish commits. Git's own
//! ignore machinery is never consulted here; with no generated `.gitignore`,
//! any inherited exclude is bypassed by the path-limited `git add -f` the
//! publisher uses.

use std::collections::HashSet;
use std::fs;
use std::path::{Path, PathBuf};

use sha2::{Digest, Sha256};
use walkdir::WalkDir;

use crate::assets::meta::{kind_key, validate_id};
use crate::assets::{
    AgentSyncError, AgentSyncErrorCode, AssetFile, AssetKind, AssetMeta, AssetTree, ExcludedFile,
    PublishSet, Result,
};
use crate::error::Error as StoreError;
use crate::store::git;

const SKILL_ENTRY: &str = "SKILL.md";
const AGENT_ENTRY: &str = "AGENT.md";

fn internal(message: impl Into<String>) -> AgentSyncError {
    AgentSyncError::new(AgentSyncErrorCode::Internal, message)
}

fn invalid(message: impl Into<String>) -> AgentSyncError {
    AgentSyncError::new(AgentSyncErrorCode::InvalidInput, message)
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
    match kind {
        AssetKind::Mcp => repo_path
            .strip_prefix(&format!("{}/", asset_dir_rel(kind, id)))
            .map(str::to_string),
        _ => {
            let prefix = format!("{}/", asset_dir_rel(kind, id));
            repo_path
                .strip_prefix(&prefix)
                .map(str::to_string)
                .filter(|relative| !relative.is_empty())
        }
    }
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

/// The collected asset tree plus the files the ignore rules excluded.
pub(crate) struct Collected {
    pub(crate) files: Vec<AssetFile>,
    pub(crate) excluded: Vec<ExcludedFile>,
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
            return Err(invalid(format!(
                "the asset file {} is not a valid UTF-8 relative path",
                entry.path().display()
            )));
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

/// `*` and `?` never cross a `/`; `**` crosses anything. The matcher is
/// deliberately small: user patterns are asset-relative paths or simple globs,
/// never a full gitignore parser.
fn glob_match(pattern: &[u8], text: &[u8]) -> bool {
    if pattern.is_empty() {
        return text.is_empty();
    }
    if pattern.starts_with(b"**") {
        let rest = &pattern[2..];
        // `**/foo` matches `foo` anywhere, including at the asset root; the
        // directory separator is consumed by the wildcard, not required in the
        // text.
        let body = rest.strip_prefix(b"/").unwrap_or(rest);
        return (0..=text.len()).any(|index| glob_match(body, &text[index..]));
    }
    match pattern[0] {
        b'*' => {
            let mut index = 0;
            loop {
                if glob_match(&pattern[1..], &text[index..]) {
                    return true;
                }
                if index >= text.len() || text[index] == b'/' {
                    return false;
                }
                index += 1;
            }
        }
        b'?' => !text.is_empty() && text[0] != b'/' && glob_match(&pattern[1..], &text[1..]),
        byte => !text.is_empty() && text[0] == byte && glob_match(&pattern[1..], &text[1..]),
    }
}

fn pattern_matches(pattern: &str, relative: &str) -> bool {
    let pattern = pattern.strip_suffix('/').unwrap_or(pattern);
    if pattern.is_empty() {
        return false;
    }
    if pattern.contains('/') {
        glob_match(pattern.as_bytes(), relative.as_bytes())
    } else {
        relative
            .split('/')
            .any(|component| glob_match(pattern.as_bytes(), component.as_bytes()))
    }
}

/// Reject rules that could escape the asset root or that the evaluator does
/// not understand. Only relative `/`-separated paths and simple globs are
/// accepted.
fn validate_pattern(pattern: &str) -> Result<()> {
    let trimmed = pattern.trim();
    if trimmed.is_empty() {
        return Err(invalid("an asset ignore pattern must not be empty"));
    }
    if trimmed != pattern {
        return Err(invalid(format!(
            "the asset ignore pattern {pattern:?} must not have surrounding whitespace"
        )));
    }
    if pattern.starts_with('!') {
        return Err(invalid(format!(
            "the asset ignore pattern {pattern:?} uses negation, which is not supported"
        )));
    }
    if pattern.starts_with('/') || pattern.contains('\\') {
        return Err(invalid(format!(
            "the asset ignore pattern {pattern:?} must be a relative path with forward slashes"
        )));
    }
    let bytes = pattern.as_bytes();
    if bytes.len() >= 2 && bytes[0].is_ascii_alphabetic() && bytes[1] == b':' {
        return Err(invalid(format!(
            "the asset ignore pattern {pattern:?} must not be an absolute drive path"
        )));
    }
    if pattern
        .split('/')
        .any(|component| component == ".." || component == ".")
    {
        return Err(invalid(format!(
            "the asset ignore pattern {pattern:?} must not contain `.` or `..` components"
        )));
    }
    Ok(())
}

/// The built-in rule that excludes `relative`, and whether `include` may
/// re-admit it. A `.skillignore` file is never part of an asset: it was the
/// old ignore format and is never re-admitted.
fn builtin_rule(relative: &str) -> Option<(&'static str, bool)> {
    let name = relative.rsplit('/').next().unwrap_or(relative);
    if name == ".skillignore" {
        return Some((".skillignore", false));
    }
    if relative
        .split('/')
        .any(|component| component == "node_modules")
    {
        return Some(("node_modules/", true));
    }
    if name == ".env" {
        return Some((".env", true));
    }
    if name.starts_with(".env.") {
        return Some((".env.*", true));
    }
    if name.ends_with(".pem") {
        return Some(("*.pem", true));
    }
    if name.ends_with(".key") {
        return Some(("*.key", true));
    }
    if name.starts_with("id_rsa") {
        return Some(("id_rsa*", true));
    }
    if name == ".DS_Store" {
        return Some((".DS_Store", true));
    }
    None
}

/// The one ignore evaluator used by scan, publish and check.
pub struct AssetIgnoreRules {
    entry: String,
    exclude: Vec<String>,
    include: Vec<String>,
}

impl AssetIgnoreRules {
    /// Build the rules for `kind/id`. The entry file is always protected and
    /// an empty asset is never publishable.
    pub fn new(kind: AssetKind, id: &str, exclude: &[String], include: &[String]) -> Result<Self> {
        for pattern in exclude.iter().chain(include.iter()) {
            validate_pattern(pattern)?;
        }
        let entry = entry_name(kind, id);
        if let Some(pattern) = exclude
            .iter()
            .find(|pattern| pattern_matches(pattern, &entry))
        {
            return Err(invalid(format!(
                "the asset ignore pattern {pattern:?} excludes the entry file {entry}, which must always be published"
            )));
        }
        Ok(Self {
            entry,
            exclude: exclude.to_vec(),
            include: include.to_vec(),
        })
    }

    /// `None` means the file is part of the publish set. `exclude` wins over
    /// `include`; `include` only re-admits a built-in-ignored file.
    pub fn decide(&self, relative: &str) -> Option<ExcludedFile> {
        if relative == self.entry {
            return None;
        }
        if let Some(pattern) = self
            .exclude
            .iter()
            .find(|pattern| pattern_matches(pattern, relative))
        {
            return Some(ExcludedFile {
                path: relative.to_string(),
                rule: pattern.clone(),
                layer: "exclude".to_string(),
            });
        }
        let (rule, includable) = builtin_rule(relative)?;
        if includable
            && self
                .include
                .iter()
                .any(|pattern| pattern_matches(pattern, relative))
        {
            return None;
        }
        Some(ExcludedFile {
            path: relative.to_string(),
            rule: rule.to_string(),
            layer: "builtin".to_string(),
        })
    }

    pub fn entry(&self) -> &str {
        &self.entry
    }
}

/// Collect the asset tree with the ignore rules applied. The entry file is
/// always part of the tree: excluding it is refused by
/// [`AssetIgnoreRules::new`].
pub(crate) fn collect(root: &Path, kind: AssetKind, id: &str) -> Result<Collected> {
    validate_id(id)?;
    let meta = crate::assets::meta::read(root, kind, id)?;
    let (exclude, include) = match meta.as_ref() {
        Some(meta) => (meta.exclude.as_slice(), meta.include.as_slice()),
        None => (&[][..], &[][..]),
    };
    let rules = AssetIgnoreRules::new(kind, id, exclude, include)?;
    collect_with_rules(root, kind, id, &rules)
}

/// The files the asset's ignore rules exclude, computed from names only so an
/// incremental check does not have to read every file it already checked.
pub fn list_excluded(root: &Path, kind: AssetKind, id: &str) -> Result<Vec<ExcludedFile>> {
    validate_id(id)?;
    let meta = crate::assets::meta::read(root, kind, id)?;
    let (exclude, include) = match meta.as_ref() {
        Some(meta) => (meta.exclude.as_slice(), meta.include.as_slice()),
        None => (&[][..], &[][..]),
    };
    let rules = AssetIgnoreRules::new(kind, id, exclude, include)?;
    let mut excluded = Vec::new();
    for candidate in candidate_files(root, kind, id)? {
        if let Some(found) = rules.decide(&candidate.relative) {
            excluded.push(found);
        }
    }
    excluded.sort_by(|a, b| a.path.cmp(&b.path));
    Ok(excluded)
}

/// The same collection with rules built by the caller — the scan evaluates a
/// source directory against the metadata that lives in the store.
pub(crate) fn collect_with_rules(
    root: &Path,
    kind: AssetKind,
    id: &str,
    rules: &AssetIgnoreRules,
) -> Result<Collected> {
    validate_id(id)?;
    let candidates = candidate_files(root, kind, id)?;

    let mut files = Vec::new();
    let mut excluded = Vec::new();
    for candidate in candidates {
        if let Some(found) = rules.decide(&candidate.relative) {
            excluded.push(found);
            continue;
        }
        let bytes = fs::read(&candidate.path).map_err(|source| {
            internal(format!(
                "cannot read the asset file {}: {source}",
                candidate.path.display()
            ))
        })?;
        files.push(AssetFile {
            relative_path: candidate.relative,
            digest: format!("sha256:{}", sha256_hex(&bytes)),
            size: bytes.len() as u64,
        });
    }
    if files.is_empty() {
        return Err(invalid(format!(
            "the {} asset {id} has no publishable files",
            kind_key(kind)
        )));
    }
    files.sort_by(|a, b| a.relative_path.cmp(&b.relative_path));
    excluded.sort_by(|a, b| a.path.cmp(&b.path));
    Ok(Collected { files, excluded })
}

/// The asset digest derived from the persisted file index (`files[]`).
///
/// A directory asset hashes sorted `<sha256>  <size>  <path>` lines; an MCP
/// asset is its single file's digest. `files[].digest` carries the `sha256:`
/// prefix, which is stripped before hashing so the value matches what the
/// publisher recorded for earlier versions.
pub fn digest_from_files(kind: AssetKind, files: &[AssetFile]) -> String {
    match kind {
        AssetKind::Mcp => files
            .first()
            .map(|file| file.digest.clone())
            .unwrap_or_else(|| format!("sha256:{}", sha256_hex(&[]))),
        _ => {
            let mut sorted: Vec<&AssetFile> = files.iter().collect();
            sorted.sort_by(|a, b| a.relative_path.cmp(&b.relative_path));
            let mut lines = String::new();
            for file in sorted {
                let hex = file.digest.strip_prefix("sha256:").unwrap_or(&file.digest);
                lines.push_str(&format!("{}  {}  {}\n", hex, file.size, file.relative_path));
            }
            format!("sha256:{}", sha256_hex(lines.as_bytes()))
        }
    }
}

/// Collect a directory asset or an MCP file, with the ignore rules applied.
pub fn collect_tree(root: &Path, kind: AssetKind, id: &str) -> Result<AssetTree> {
    let collected = collect(root, kind, id)?;
    let digest = digest_from_files(kind, &collected.files);
    Ok(AssetTree {
        kind,
        id: id.to_string(),
        entry: entry_name(kind, id),
        files: collected.files,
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
        .map(|file| repo_relative(kind, id, &file.relative_path))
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
        digest: digest_from_files(kind, &collected.files),
    })
}

/// The `content_digest` of the asset as it currently sits in the working tree.
pub fn digest_tree(root: &Path, kind: AssetKind, id: &str) -> Result<String> {
    Ok(collect_tree(root, kind, id)?.digest)
}

/// Build the asset-relative file list for a source directory the scan has
/// already read, applying the same evaluator the store uses.
pub fn evaluate_source_files(
    rules: &AssetIgnoreRules,
    files: &[(String, Vec<u8>)],
) -> (Vec<AssetFile>, Vec<ExcludedFile>) {
    let mut included = Vec::new();
    let mut excluded = Vec::new();
    for (relative, bytes) in files {
        if let Some(found) = rules.decide(relative) {
            excluded.push(found);
            continue;
        }
        included.push(AssetFile {
            relative_path: relative.clone(),
            digest: format!("sha256:{}", sha256_hex(bytes)),
            size: bytes.len() as u64,
        });
    }
    included.sort_by(|a, b| a.relative_path.cmp(&b.relative_path));
    excluded.sort_by(|a, b| a.path.cmp(&b.path));
    (included, excluded)
}

/// The rules for an asset's existing metadata (empty when none exists yet).
pub fn rules_for_meta(
    kind: AssetKind,
    id: &str,
    meta: Option<&AssetMeta>,
) -> Result<AssetIgnoreRules> {
    match meta {
        Some(meta) => AssetIgnoreRules::new(kind, id, &meta.exclude, &meta.include),
        None => AssetIgnoreRules::new(kind, id, &[], &[]),
    }
}
