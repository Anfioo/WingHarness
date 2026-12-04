use std::collections::BTreeMap;
use std::fs;
use std::hash::{Hash, Hasher};
use std::io::Write;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use crate::assets::{AgentSyncError, AgentSyncErrorCode, WrittenFile};
use crate::error::{Error, Result};
use crate::model::{AgentId, ContentForm, Scope};
use crate::platform;
use crate::security::path_guard;

pub const BEGIN_MARKER: &str = "<!-- shaic:begin -->";
pub const END_MARKER: &str = "<!-- shaic:end -->";

/// Every marker is `<!-- shaic:` + zero or more backslashes + `begin`/`end` +
/// ` -->`. Zero backslashes is a *real* marker; one or more is an escaped
/// mention of one inside a body.
const MARKER_PREFIX: &str = "<!-- shaic:";
const MARKER_SUFFIX: &str = " -->";
const MARKER_WORDS: &[&str] = &["begin", "end"];

/// If a marker token starts at `at`, its backslash depth and total byte
/// length. `None` for anything else, including a prefix that isn't followed
/// by a recognized word.
fn marker_at(s: &str, at: usize) -> Option<(usize, usize)> {
    let after_prefix = s.get(at..)?.strip_prefix(MARKER_PREFIX)?;
    let depth = after_prefix.len() - after_prefix.trim_start_matches('\\').len();
    let word = MARKER_WORDS
        .iter()
        .find(|w| after_prefix[depth..].starts_with(&format!("{w}{MARKER_SUFFIX}")))?;
    Some((
        depth,
        MARKER_PREFIX.len() + depth + word.len() + MARKER_SUFFIX.len(),
    ))
}

/// Rewrite every marker token in `region`, changing its backslash depth by
/// `delta`, and copy everything else through untouched.
fn reindent_markers(region: &str, delta: i32) -> String {
    let mut out = String::with_capacity(region.len());
    let mut i = 0;
    while i < region.len() {
        match marker_at(region, i) {
            Some((depth, len)) => {
                let new_depth = (depth as i32 + delta).max(0) as usize;
                out.push_str(MARKER_PREFIX);
                for _ in 0..new_depth {
                    out.push('\\');
                }
                out.push_str(&region[i + MARKER_PREFIX.len() + depth..i + len]);
                i += len;
            }
            None => {
                // Byte-wise would split a multi-byte char; step one char.
                let ch_len = region[i..]
                    .chars()
                    .next()
                    .map(char::len_utf8)
                    .unwrap_or(1)
                    .max(1);
                out.push_str(&region[i..i + ch_len]);
                i += ch_len;
            }
        }
    }
    out
}

/// Escape marker mentions in a body so `find(END_MARKER)` can't truncate
/// mid-region.
///
/// A backslash is added to *every* marker token, not just unescaped ones,
/// which is what makes the transform injective and therefore reversible —
/// the same class of fix as `adapters::common::escape_heading_lines`.
/// Escaping only real markers while unescaping any depth meant a body that
/// deliberately contained the literal text `<!-- shaic:\begin -->` came back
/// as a *real* marker, silently rewriting content (and, worse, planting a
/// marker inside a managed region). Now `<!-- shaic:begin -->` ->
/// `<!-- shaic:\begin -->` -> `<!-- shaic:begin -->` and
/// `<!-- shaic:\begin -->` -> `<!-- shaic:\\begin -->` ->
/// `<!-- shaic:\begin -->`, at every depth.
fn escape_markers_in_region(region: &str) -> String {
    reindent_markers(region, 1)
}

fn unescape_markers_in_region(region: &str) -> String {
    reindent_markers(region, -1)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WriteAction {
    Create,
    Update,
    NoOp,
}

/// The region between `BEGIN_MARKER`/`END_MARKER` in `content`, if both are
/// present — never any hand-written text outside the managed block. Callers
/// that reconcile agent-on-disk content back into the store must scope to
/// this, not the whole file, or hand-written notes (and even the markers
/// themselves) end up misread as part of an item's body. Marker text that
/// appeared in the original body is unescaped so round-trips stay faithful.
pub fn managed_region(content: &str) -> Option<String> {
    let start = content.find(BEGIN_MARKER)? + BEGIN_MARKER.len();
    let end = content[start..].find(END_MARKER)? + start;
    Some(unescape_markers_in_region(content[start..end].trim()))
}

/// Read the current managed region (between markers) from `path`, if the
/// file and markers exist.
fn read_managed_region(path: &Path) -> Option<String> {
    let content = fs::read_to_string(path).ok()?;
    managed_region(&content)
}

/// Splice `region` into whatever `path` already contains: replace an existing
/// marker block in place, or append a new one at the end. Content outside the
/// markers is preserved byte-for-byte. Creates the file with just the region
/// if it doesn't exist yet. Marker substrings inside `region` are escaped so
/// they cannot close the block early.
fn splice_managed_region(existing: Option<&str>, region: &str) -> String {
    let escaped = escape_markers_in_region(region.trim());
    let block = format!("{BEGIN_MARKER}\n{escaped}\n{END_MARKER}");
    match existing {
        None => format!("{block}\n"),
        Some(existing) => match existing
            .find(BEGIN_MARKER)
            .and_then(|start| Some((start, existing[start..].find(END_MARKER)?)))
        {
            Some((start, end_offset)) => {
                let end = start + end_offset + END_MARKER.len();
                format!("{}{}{}", &existing[..start], block, &existing[end..])
            }
            _ => {
                let mut out = existing.trim_end().to_string();
                if !out.is_empty() {
                    out.push_str("\n\n");
                }
                out.push_str(&block);
                out.push('\n');
                out
            }
        },
    }
}

/// Read-only comparison: does writing `new_contents` (or region, for
/// single-file agents) to `target` actually change anything?
pub fn classify(target: &Path, form: ContentForm, new_contents: &str) -> WriteAction {
    match form {
        ContentForm::Directory => match fs::read_to_string(target) {
            Ok(existing) if existing == new_contents => WriteAction::NoOp,
            Ok(_) => WriteAction::Update,
            Err(_) => WriteAction::Create,
        },
        ContentForm::SingleFile => match read_managed_region(target) {
            Some(region) if region == new_contents.trim() => WriteAction::NoOp,
            Some(_) => WriteAction::Update,
            None => WriteAction::Create,
        },
    }
}

/// Atomically write `final_contents` to `target`: create a temp file in the
/// same parent directory with `O_EXCL`-style `create_new`, then rename into
/// place. Re-checks for an escaping symlink (both the leaf and the whole
/// ancestor chain back to `root`) immediately before `create_dir_all` and
/// again immediately before the rename, to shrink the TOCTOU window as far as
/// std's APIs allow. `mode` is the temp file's permission bits (carried
/// through the rename) — `0o644` for agent-owned content, `0o600` for
/// anything that might hold a resolved credential — narrowed by
/// `never_loosen` against whatever the file already has.
pub(crate) fn write_atomic(
    root: &Path,
    target: &Path,
    final_contents: &str,
    mode: u32,
) -> Result<()> {
    write_atomic_bytes(root, target, final_contents.as_bytes(), mode)
}

/// [`write_atomic`] for raw bytes. Directory assets are copied byte for byte —
/// decoding them as text first would corrupt any binary attachment.
fn write_atomic_bytes(root: &Path, target: &Path, bytes: &[u8], mode: u32) -> Result<()> {
    path_guard::reject_if_symlink(target)?;
    path_guard::revalidate_within(root, target)?;
    let parent = target
        .parent()
        .ok_or_else(|| Error::NoParentDirectory(target.to_path_buf()))?;
    fs::create_dir_all(parent).map_err(|source| Error::Io {
        path: parent.to_path_buf(),
        source,
    })?;

    let mode = platform::effective_mode(target, mode);
    let tmp_path = parent.join(format!(
        ".shaic-tmp-{}-{}",
        std::process::id(),
        fastrand_ish()
    ));
    let result = (|| {
        {
            let mut f = platform::open_create_new(&tmp_path, mode)?;
            f.write_all(bytes).map_err(|source| Error::Io {
                path: tmp_path.clone(),
                source,
            })?;
        }
        path_guard::reject_if_symlink(target)?;
        path_guard::revalidate_within(root, target)?;
        fs::rename(&tmp_path, target).map_err(|source| Error::Io {
            path: target.to_path_buf(),
            source,
        })
    })();
    if result.is_err() {
        let _ = fs::remove_file(&tmp_path);
    }
    result
}

/// Cheap non-cryptographic uniqueness for temp file names — collisions only
/// matter for avoiding an accidental clash, not as a security boundary.
fn fastrand_ish() -> u64 {
    let mut hasher = std::collections::hash_map::DefaultHasher::new();
    std::time::SystemTime::now().hash(&mut hasher);
    std::thread::current().id().hash(&mut hasher);
    hasher.finish()
}

/// Validate `relative_path` is safely contained in `root`, classify, and
/// (if it's not a no-op) perform the write. This is the only function in the
/// whole workspace permitted to write into an agent-owned directory.
pub fn write_item(
    root: &Path,
    relative_path: &Path,
    form: ContentForm,
    contents: &str,
) -> Result<(PathBuf, WriteAction)> {
    let target = path_guard::ensure_within(root, relative_path)?;
    // `ensure_within` is pure and creates nothing — materialize the root
    // explicitly only after validation passed, so a rejected path never
    // litters the filesystem.
    fs::create_dir_all(root).map_err(|source| Error::Io {
        path: root.to_path_buf(),
        source,
    })?;
    let action = classify(&target, form, contents);
    if action == WriteAction::NoOp {
        return Ok((target, action));
    }
    let final_contents = match form {
        ContentForm::Directory => contents.to_string(),
        ContentForm::SingleFile => {
            let existing = fs::read_to_string(&target).ok();
            splice_managed_region(existing.as_deref(), contents)
        }
    };
    write_atomic(root, &target, &final_contents, 0o644)?;
    Ok((target, action))
}

/// Copy one directory asset into an agent root, one file at a time.
///
/// This is the v2 directory-asset primitive. `ContentForm::Directory` on
/// [`write_item`] means "the target file *is* the complete content", which is
/// a different thing: it must never be used to copy a whole asset directory.
/// Every file is written with [`write_atomic_bytes`] and recorded in the
/// agent/scope manifest under `relative_dir/<file>` as
/// [`TrackedContent::Whole`], so uninstall can delete exactly what was
/// written and nothing the user added later.
pub fn write_asset_tree(
    root: &Path,
    state_root: &Path,
    agent: AgentId,
    _scope: Scope,
    project_id: &str,
    asset_type: crate::assets::AssetKind,
    relative_dir: &Path,
    files: &[(String, Vec<u8>)],
) -> crate::assets::Result<Vec<WrittenFile>> {
    let manifest_path = AgentManifest::path_for_agent(state_root, agent);
    let mut manifest = AgentManifest::load(state_root, agent, project_id)
        .map_err(|error| map_write_error("loading the manifest", error))?;
    let kind = ManifestKind::for_asset(asset_type);
    let mut written = Vec::new();
    let mut failure = None;

    // `revalidate_within` canonicalizes the root, so it has to exist before
    // the first write. `write_item` does the same for single-file targets.
    if let Err(source) = fs::create_dir_all(root) {
        return Err(map_write_error(
            "creating the agent root",
            Error::Io {
                path: root.to_path_buf(),
                source,
            },
        ));
    }

    for (relative, bytes) in files {
        let target = match path_guard::ensure_within(root, &relative_dir.join(relative)) {
            Ok(target) => target,
            Err(error) => {
                failure = Some(map_write_error("validating an asset file path", error));
                break;
            }
        };
        if let Err(error) = write_atomic_bytes(root, &target, bytes, 0o644) {
            failure = Some(map_write_error("writing an asset file", error));
            break;
        }
        let key = slash_path(&relative_dir.join(relative));
        manifest.record_bytes_in(project_id, kind, &key, TrackedContent::Whole, bytes);
        written.push(WrittenFile {
            path: key,
            digest: content_digest(bytes),
            size: bytes.len() as u64,
            tracked: "whole".to_string(),
        });
    }

    let saved = manifest.save(&manifest_path);
    match failure {
        Some(error) => {
            let _ = saved;
            Err(error)
        }
        None => {
            saved.map_err(|error| map_write_error("recording the asset tree", error))?;
            Ok(written)
        }
    }
}

/// Delete the files of one directory asset that are both recorded in
/// `manifest` and still exactly what was written there. Files the user added
/// later, or edited after installation, are never touched. Empty directories
/// left behind are pruned up to (but not including) `root`.
pub fn delete_asset_tree(
    root: &Path,
    _state_root: &Path,
    project_id: &str,
    kind: ManifestKind,
    relative_dir: &Path,
    manifest: &AgentManifest,
) -> crate::assets::Result<Vec<String>> {
    let prefix = format!("{}/", slash_path(relative_dir));
    let mut removed = Vec::new();
    let mut affected_dirs: Vec<PathBuf> = Vec::new();

    for key in manifest.tracked_paths_in(project_id, kind) {
        let Some(relative) = key.strip_prefix(&prefix) else {
            continue;
        };
        if relative.is_empty() {
            continue;
        }
        let target =
            path_guard::ensure_within(root, &relative_dir.join(relative)).map_err(|error| {
                map_write_error("validating an asset file path before deleting it", error)
            })?;
        match fs::read(&target) {
            Ok(bytes) => {
                if !manifest.owns_bytes_in(project_id, kind, key, TrackedContent::Whole, &bytes) {
                    continue;
                }
                fs::remove_file(&target).map_err(|source| {
                    map_write_error(
                        "deleting an asset file",
                        Error::Io {
                            path: target.clone(),
                            source,
                        },
                    )
                })?;
                removed.push(key.to_string());
                if let Some(parent) = target.parent() {
                    affected_dirs.push(parent.to_path_buf());
                }
            }
            // Already gone: the manifest entry is still stale, so report it
            // for the caller to forget.
            Err(source) if source.kind() == std::io::ErrorKind::NotFound => {
                removed.push(key.to_string());
            }
            Err(source) => {
                return Err(map_write_error(
                    "reading an asset file before deleting it",
                    Error::Io {
                        path: target.clone(),
                        source,
                    },
                ));
            }
        }
    }

    affected_dirs.push(root.join(relative_dir));
    for dir in affected_dirs {
        prune_empty_dirs(root, &dir);
    }

    Ok(removed)
}

/// Remove `dir` and then each empty parent, stopping at `root`.
fn prune_empty_dirs(root: &Path, dir: &Path) {
    let mut current = dir.to_path_buf();
    while current != root && current.starts_with(root) {
        match fs::remove_dir(&current) {
            Ok(()) => {}
            // Non-empty or already gone: stop climbing.
            Err(_) => break,
        }
        match current.parent() {
            Some(parent) => current = parent.to_path_buf(),
            None => break,
        }
    }
}

/// Forward-slash spelling of a relative path, for manifest keys and the
/// `installMap` — backslashes would make a Windows key impossible to match
/// against the repo-relative spelling used everywhere else.
pub fn slash_path(path: &Path) -> String {
    path.to_string_lossy().replace('\\', "/")
}

fn map_write_error(context: &str, error: Error) -> AgentSyncError {
    let code = match error {
        Error::PathEscape { .. } | Error::SymlinkEscape(_) => AgentSyncErrorCode::PathEscape,
        _ => AgentSyncErrorCode::Internal,
    };
    AgentSyncError::new(code, format!("{context}: {error}"))
}

/// What a manifest entry's digest covers.
///
/// The distinction is the whole reason single-file agents can be tracked at
/// all: for `ContentForm::SingleFile` shaic owns only the text between the
/// markers, and the user legitimately edits everything around it, so hashing
/// the whole file would report "not mine" the instant they added a note.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TrackedContent {
    /// The entire file (directory-form items) or the entire serialized value
    /// (one MCP server entry inside a shared config file).
    Whole,
    /// Only the region between `BEGIN_MARKER` and `END_MARKER`.
    ManagedRegion,
}

impl TrackedContent {
    /// Tagging the digest with what it covers means a `Whole` digest can
    /// never accidentally satisfy a `ManagedRegion` question (or vice versa)
    /// — a same-shaped hex string compared against the wrong thing would be
    /// a licence to delete.
    fn prefix(self) -> &'static str {
        match self {
            TrackedContent::Whole => "whole:",
            TrackedContent::ManagedRegion => "region:",
        }
    }

    pub fn for_form(form: ContentForm) -> Self {
        match form {
            ContentForm::Directory => TrackedContent::Whole,
            ContentForm::SingleFile => TrackedContent::ManagedRegion,
        }
    }
}

/// SHA-256, lowercase hex, prefixed with what the digest covers.
///
/// Deliberately not `std::collections::hash_map::DefaultHasher`, which this
/// used to be. std explicitly does not guarantee `DefaultHasher`'s output is
/// stable across releases, so a routine toolchain upgrade would silently
/// invalidate every entry in every manifest — after which shaic could never
/// again recognize (and therefore never clean up) a file it had written. 64
/// bits was also thin for what this decides, which is "may I delete this
/// file?".
fn digest_bytes(tracked: TrackedContent, contents: &[u8]) -> String {
    format!("{}{}", tracked.prefix(), sha256_hex(contents))
}

fn sha256_hex(bytes: &[u8]) -> String {
    let mut hasher = Sha256::new();
    hasher.update(bytes);
    let digest = hasher.finalize();
    // `sha2` 0.11 changed digest output type. Encode explicitly.
    let mut hex = String::with_capacity(64);
    for b in digest {
        use std::fmt::Write;
        write!(&mut hex, "{:02x}", b).expect("hex write");
    }
    hex
}

/// The plain `sha256:<hex>` digest recorded in `installMap.files[].digest`.
pub fn content_digest(bytes: &[u8]) -> String {
    format!("sha256:{}", sha256_hex(bytes))
}

/// Whether `raw` is a digest this build knows how to compare against.
///
/// Anything else — an integer left by the pre-SHA-256 format, a truncated
/// line, a shape a future version introduces — is treated as *not tracked*.
/// That is the conservative direction on purpose: an unrecognized entry means
/// shaic refuses to delete a file it may well have written (the user cleans
/// it up by hand, once), whereas guessing the other way means deleting a file
/// that might be theirs. Never delete wrongly beats never leave a stale file.
fn is_recognized_digest(raw: &str) -> bool {
    [TrackedContent::Whole, TrackedContent::ManagedRegion]
        .iter()
        .any(|tracked| {
            raw.strip_prefix(tracked.prefix()).is_some_and(|hex| {
                hex.len() == 64 && hex.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
            })
        })
}

/// Current manifest format. Version 3 groups project-owned entries by
/// project id; version 2 (a flat `[entries]` table shared by every project) is
/// read once and migrated into the first project that touches it.
const MANIFEST_VERSION: u32 = 3;
/// The flat format written before project groups existed.
const LEGACY_MANIFEST_VERSION: u32 = 2;

/// One project's file/server ownership records.
#[derive(Debug, Default, Serialize, Deserialize)]
pub struct ManifestEntries {
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    entries: BTreeMap<String, String>,
}

/// Per-machine record of what shaic itself last wrote, keyed by relative path
/// (or, for MCP, by server name), so a rename/removal can be told apart from
/// a hand-authored file with the same name. Lives under the agent-sync state
/// root — never inside the git-tracked store, never synced.
///
/// Project installs are grouped by project id:
///
/// ```toml
/// version = 3
///
/// [entries]                     # the global target
/// "skills/x/SKILL.md" = "whole:..."
///
/// [projects.demo.entries]       # project "demo"
/// "skills/x/SKILL.md" = "whole:..."
/// ```
#[derive(Debug, Serialize, Deserialize)]
pub struct Manifest {
    /// See `MANIFEST_VERSION`.
    version: u32,
    /// Relative path -> `digest(...)` for the global target.
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    entries: BTreeMap<String, String>,
    /// Project id -> that project's entries.
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    projects: BTreeMap<String, ManifestEntries>,
    /// Set only while loading a v2 file; cleared by `load_for_target`.
    #[serde(skip)]
    legacy_project_entries: bool,
}

impl Default for Manifest {
    fn default() -> Self {
        Manifest {
            version: MANIFEST_VERSION,
            entries: BTreeMap::new(),
            projects: BTreeMap::new(),
            legacy_project_entries: false,
        }
    }
}

impl Manifest {
    /// The manifest file under an explicit state root. One file per
    /// agent+scope; project ownership is a group inside it.
    pub fn path_for_root(state_root: &Path, agent: AgentId, scope: Scope) -> PathBuf {
        state_root.join(format!("{}-{:?}.toml", agent.as_str(), scope).to_lowercase())
    }

    /// Separate manifest file for MCP servers, keyed by server *name* rather
    /// than file path — same provenance mechanism (record a content hash,
    /// only ever delete what's still exactly what shaic last wrote), applied
    /// to JSON object keys within one shared file instead of whole files.
    pub fn mcp_path_for_root(state_root: &Path, agent: AgentId, scope: Scope) -> PathBuf {
        state_root.join(format!("{}-{:?}-mcp.toml", agent.as_str(), scope).to_lowercase())
    }

    /// Load a manifest. A missing file is an empty manifest (a fresh machine;
    /// nothing was written yet, so every path is untracked and nothing can be
    /// deleted). A file that exists but is unreadable, fails to parse, or
    /// declares a version newer than this build is an error.
    ///
    /// Version 2 is accepted only for the one-time migration performed by
    /// [`Manifest::load_for_target`]; every other caller sees the version 3
    /// shape.
    pub fn load(path: &Path) -> Result<Manifest> {
        let raw = match fs::read_to_string(path) {
            Ok(raw) => raw,
            Err(source) if source.kind() == std::io::ErrorKind::NotFound => {
                return Ok(Manifest::default());
            }
            Err(source) => {
                return Err(Error::Io {
                    path: path.to_path_buf(),
                    source,
                });
            }
        };
        let mut manifest: Manifest = toml::from_str(&raw).map_err(|error| {
            Error::Config(format!(
                "{}: not a v{MANIFEST_VERSION} agent-sync manifest: {error}",
                path.display()
            ))
        })?;
        let loaded_version = manifest.version;
        if loaded_version != MANIFEST_VERSION && loaded_version != LEGACY_MANIFEST_VERSION {
            return Err(Error::Config(format!(
                "{}: manifest version {loaded_version}; this build reads version {LEGACY_MANIFEST_VERSION} (migrating) and {MANIFEST_VERSION}",
                path.display()
            )));
        }
        manifest.legacy_project_entries = loaded_version == LEGACY_MANIFEST_VERSION;
        manifest.version = MANIFEST_VERSION;
        manifest
            .entries
            .retain(|_, digest| is_recognized_digest(digest));
        for project in manifest.projects.values_mut() {
            project
                .entries
                .retain(|_, digest| is_recognized_digest(digest));
        }
        Ok(manifest)
    }

    /// Load for one concrete target, migrating a version 2 flat file.
    ///
    /// A v2 project manifest could not tell its projects apart. The first
    /// project that touches it adopts the flat entries; a later project starts
    /// with its own group and records what it writes. A v2 global manifest
    /// keeps its entries in the global section.
    pub fn load_for_target(path: &Path, project_id: &str) -> Result<Manifest> {
        let mut manifest = Self::load(path)?;
        if manifest.legacy_project_entries {
            if !project_id.is_empty() {
                let entries = std::mem::take(&mut manifest.entries);
                manifest
                    .projects
                    .entry(project_id.to_string())
                    .or_default()
                    .entries = entries;
            }
            manifest.legacy_project_entries = false;
        }
        Ok(manifest)
    }

    /// Discovery-only variant of [`Manifest::load`]. The `Agent` discovery
    /// trait cannot return an error, and treating an unreadable manifest as
    /// "no provenance" can only make a file look unowned — it never licenses a
    /// deletion. Paths that write or delete use the strict `load` instead.
    pub fn load_for_discovery(path: &Path) -> Manifest {
        Self::load(path).unwrap_or_default()
    }

    /// Written via temp-file-then-rename so a crash or a full disk mid-write
    /// can never leave a truncated, unparseable manifest on disk — see
    /// `load` for why that degradation is safe but still worth avoiding.
    ///
    /// Mode `0o600`, matching the sibling secrets index in the same state
    /// directory.
    pub fn save(&self, path: &Path) -> Result<()> {
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent).map_err(|source| Error::Io {
                path: parent.to_path_buf(),
                source,
            })?;
        }
        let toml = toml::to_string_pretty(self).map_err(|e| Error::Config(e.to_string()))?;
        let tmp_path = path.with_file_name(format!(
            "{}.tmp-{}",
            path.file_name()
                .and_then(|n| n.to_str())
                .unwrap_or("manifest"),
            std::process::id()
        ));
        let result = write_private_then_rename(&tmp_path, path, &toml);
        if result.is_err() {
            let _ = fs::remove_file(&tmp_path);
        }
        result
    }

    fn entries_for(&self, project_id: &str) -> Option<&BTreeMap<String, String>> {
        if project_id.is_empty() {
            Some(&self.entries)
        } else {
            self.projects
                .get(project_id)
                .map(|project| &project.entries)
        }
    }

    fn entries_for_mut(&mut self, project_id: &str) -> &mut BTreeMap<String, String> {
        if project_id.is_empty() {
            &mut self.entries
        } else {
            &mut self
                .projects
                .entry(project_id.to_string())
                .or_default()
                .entries
        }
    }

    /// Record that shaic just wrote `contents` for the global target.
    pub fn record(&mut self, relative_path: &str, tracked: TrackedContent, contents: &str) {
        self.record_in("", relative_path, tracked, contents);
    }

    /// [`Manifest::record`] for one project target.
    pub fn record_in(
        &mut self,
        project_id: &str,
        relative_path: &str,
        tracked: TrackedContent,
        contents: &str,
    ) {
        self.record_bytes_in(project_id, relative_path, tracked, contents.as_bytes());
    }

    /// [`Manifest::record`] for raw bytes, global target.
    pub fn record_bytes(&mut self, relative_path: &str, tracked: TrackedContent, contents: &[u8]) {
        self.record_bytes_in("", relative_path, tracked, contents);
    }

    /// [`Manifest::record_in`] for raw bytes — directory assets may carry
    /// binary attachments that must not be round-tripped through `String`.
    pub fn record_bytes_in(
        &mut self,
        project_id: &str,
        relative_path: &str,
        tracked: TrackedContent,
        contents: &[u8],
    ) {
        self.entries_for_mut(project_id)
            .insert(relative_path.to_string(), digest_bytes(tracked, contents));
    }

    pub fn forget(&mut self, relative_path: &str) {
        self.forget_in("", relative_path);
    }

    pub fn forget_in(&mut self, project_id: &str, relative_path: &str) {
        self.entries_for_mut(project_id).remove(relative_path);
    }

    /// Whether what's on disk at `relative_path` is still exactly what shaic
    /// last wrote there for the global target.
    pub fn owns(&self, relative_path: &str, tracked: TrackedContent, contents: &str) -> bool {
        self.owns_in("", relative_path, tracked, contents)
    }

    /// [`Manifest::owns`] for one project target.
    pub fn owns_in(
        &self,
        project_id: &str,
        relative_path: &str,
        tracked: TrackedContent,
        contents: &str,
    ) -> bool {
        self.owns_bytes_in(project_id, relative_path, tracked, contents.as_bytes())
    }

    /// [`Manifest::owns`] for raw bytes, global target.
    pub fn owns_bytes(
        &self,
        relative_path: &str,
        tracked: TrackedContent,
        contents: &[u8],
    ) -> bool {
        self.owns_bytes_in("", relative_path, tracked, contents)
    }

    /// [`Manifest::owns_in`] for raw bytes.
    pub fn owns_bytes_in(
        &self,
        project_id: &str,
        relative_path: &str,
        tracked: TrackedContent,
        contents: &[u8],
    ) -> bool {
        self.entries_for(project_id)
            .and_then(|entries| entries.get(relative_path))
            .is_some_and(|recorded| *recorded == digest_bytes(tracked, contents))
    }

    /// A path is safe to delete only if the manifest tracks it as a *whole*
    /// file shaic wrote and the on-disk content still matches.
    pub fn safe_to_delete(&self, relative_path: &str, on_disk_contents: &str) -> bool {
        self.owns(relative_path, TrackedContent::Whole, on_disk_contents)
    }

    pub fn tracked_paths(&self) -> impl Iterator<Item = &str> {
        self.entries.keys().map(String::as_str)
    }

    pub fn tracked_paths_in(&self, project_id: &str) -> impl Iterator<Item = &str> {
        self.entries_for(project_id)
            .into_iter()
            .flat_map(|entries| entries.keys().map(String::as_str))
    }

    /// Every `(project id, key, digest)` of a migration source. The empty
    /// project id is the global target.
    pub(crate) fn dump_entries(&self) -> Vec<(String, String, String)> {
        let mut out: Vec<(String, String, String)> = self
            .entries
            .iter()
            .map(|(key, digest)| (String::new(), key.clone(), digest.clone()))
            .collect();
        for (project_id, project) in &self.projects {
            for (key, digest) in &project.entries {
                out.push((project_id.clone(), key.clone(), digest.clone()));
            }
        }
        out
    }
}

/// The three ownership kinds the v4 agent manifest separates.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ManifestKind {
    Skill,
    Agent,
    Mcp,
}

impl ManifestKind {
    pub fn for_asset(kind: crate::assets::AssetKind) -> Self {
        match kind {
            crate::assets::AssetKind::Skill => ManifestKind::Skill,
            crate::assets::AssetKind::Agent => ManifestKind::Agent,
            crate::assets::AssetKind::Mcp => ManifestKind::Mcp,
        }
    }
}

/// One target's ownership entries, split by asset kind.
#[derive(Debug, Default, Serialize, Deserialize)]
pub struct ManifestBucket {
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    skills: BTreeMap<String, String>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    agents: BTreeMap<String, String>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    mcp: BTreeMap<String, String>,
}

impl ManifestBucket {
    fn map(&self, kind: ManifestKind) -> &BTreeMap<String, String> {
        match kind {
            ManifestKind::Skill => &self.skills,
            ManifestKind::Agent => &self.agents,
            ManifestKind::Mcp => &self.mcp,
        }
    }

    fn map_mut(&mut self, kind: ManifestKind) -> &mut BTreeMap<String, String> {
        match kind {
            ManifestKind::Skill => &mut self.skills,
            ManifestKind::Agent => &mut self.agents,
            ManifestKind::Mcp => &mut self.mcp,
        }
    }

    fn is_empty(&self) -> bool {
        self.skills.is_empty() && self.agents.is_empty() && self.mcp.is_empty()
    }
}

/// One file per agent. Global and project ownership are sections of the same
/// document, and each target splits skills, agents and MCP servers:
///
/// ```toml
/// version = 4
///
/// [global.skills]
/// "skills/x/SKILL.md" = "whole:…"
///
/// [global.mcp]
/// agentmemory = "whole:…"
///
/// [projects.demo.skills]
/// "skills/x/SKILL.md" = "whole:…"
/// ```
const AGENT_MANIFEST_VERSION: u32 = 4;

#[derive(Debug, Serialize, Deserialize)]
pub struct AgentManifest {
    version: u32,
    #[serde(default, skip_serializing_if = "ManifestBucket::is_empty")]
    global: ManifestBucket,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    projects: BTreeMap<String, ManifestBucket>,
}

impl Default for AgentManifest {
    fn default() -> Self {
        AgentManifest {
            version: AGENT_MANIFEST_VERSION,
            global: ManifestBucket::default(),
            projects: BTreeMap::new(),
        }
    }
}

impl AgentManifest {
    pub fn path_for_agent(state_root: &Path, agent: AgentId) -> PathBuf {
        state_root.join(format!("{}.toml", agent.as_str()).to_lowercase())
    }

    /// Load the single agent manifest, migrating the previous per-scope files
    /// when the new file does not exist yet.
    pub fn load(state_root: &Path, agent: AgentId, project_id: &str) -> Result<AgentManifest> {
        let path = Self::path_for_agent(state_root, agent);
        if path.is_file() {
            let raw = fs::read_to_string(&path).map_err(|source| Error::Io {
                path: path.clone(),
                source,
            })?;
            let mut manifest: AgentManifest = toml::from_str(&raw).map_err(|error| {
                Error::Config(format!(
                    "{}: not a v{AGENT_MANIFEST_VERSION} agent manifest: {error}",
                    path.display()
                ))
            })?;
            if manifest.version != AGENT_MANIFEST_VERSION {
                return Err(Error::Config(format!(
                    "{}: manifest version {}; this build reads version {AGENT_MANIFEST_VERSION}",
                    path.display(),
                    manifest.version
                )));
            }
            manifest.retain_recognized();
            return Ok(manifest);
        }

        let mut manifest = AgentManifest::default();
        let migrated = manifest.migrate_legacy(state_root, agent, project_id)?;
        if !migrated.is_empty() {
            // Write the consolidated file first; only then remove the old
            // per-scope files. A failed save leaves the old files in place.
            manifest.save(&path)?;
            for old in migrated {
                let _ = fs::remove_file(old);
            }
        }
        Ok(manifest)
    }

    fn bucket(&self, project_id: &str) -> Option<&ManifestBucket> {
        if project_id.is_empty() {
            Some(&self.global)
        } else {
            self.projects.get(project_id)
        }
    }

    fn bucket_mut(&mut self, project_id: &str) -> &mut ManifestBucket {
        if project_id.is_empty() {
            &mut self.global
        } else {
            self.projects.entry(project_id.to_string()).or_default()
        }
    }

    pub fn record_in(
        &mut self,
        project_id: &str,
        kind: ManifestKind,
        key: &str,
        tracked: TrackedContent,
        contents: &str,
    ) {
        self.record_bytes_in(project_id, kind, key, tracked, contents.as_bytes());
    }

    pub fn record_bytes_in(
        &mut self,
        project_id: &str,
        kind: ManifestKind,
        key: &str,
        tracked: TrackedContent,
        contents: &[u8],
    ) {
        self.bucket_mut(project_id)
            .map_mut(kind)
            .insert(key.to_string(), digest_bytes(tracked, contents));
    }

    pub fn forget_in(&mut self, project_id: &str, kind: ManifestKind, key: &str) {
        if let Some(project) = if project_id.is_empty() {
            Some(&mut self.global)
        } else {
            self.projects.get_mut(project_id)
        } {
            project.map_mut(kind).remove(key);
        }
    }

    pub fn owns_in(
        &self,
        project_id: &str,
        kind: ManifestKind,
        key: &str,
        tracked: TrackedContent,
        contents: &str,
    ) -> bool {
        self.owns_bytes_in(project_id, kind, key, tracked, contents.as_bytes())
    }

    pub fn owns_bytes_in(
        &self,
        project_id: &str,
        kind: ManifestKind,
        key: &str,
        tracked: TrackedContent,
        contents: &[u8],
    ) -> bool {
        self.bucket(project_id)
            .and_then(|bucket| bucket.map(kind).get(key))
            .is_some_and(|recorded| *recorded == digest_bytes(tracked, contents))
    }

    pub fn tracked_paths_in(
        &self,
        project_id: &str,
        kind: ManifestKind,
    ) -> impl Iterator<Item = &str> {
        self.bucket(project_id)
            .into_iter()
            .flat_map(move |bucket| bucket.map(kind).keys().map(String::as_str))
    }

    pub fn save(&self, path: &Path) -> Result<()> {
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent).map_err(|source| Error::Io {
                path: parent.to_path_buf(),
                source,
            })?;
        }
        let toml = toml::to_string_pretty(self).map_err(|e| Error::Config(e.to_string()))?;
        let tmp_path = path.with_file_name(format!(
            "{}.tmp-{}",
            path.file_name()
                .and_then(|n| n.to_str())
                .unwrap_or("manifest"),
            std::process::id()
        ));
        let result = write_private_then_rename(&tmp_path, path, &toml);
        if result.is_err() {
            let _ = fs::remove_file(&tmp_path);
        }
        result
    }

    fn retain_recognized(&mut self) {
        let keep = |entries: &mut BTreeMap<String, String>| {
            entries.retain(|_, digest| is_recognized_digest(digest));
        };
        keep(&mut self.global.skills);
        keep(&mut self.global.agents);
        keep(&mut self.global.mcp);
        for project in self.projects.values_mut() {
            keep(&mut project.skills);
            keep(&mut project.agents);
            keep(&mut project.mcp);
        }
    }

    fn migrate_legacy(
        &mut self,
        state_root: &Path,
        agent: AgentId,
        project_id: &str,
    ) -> Result<Vec<PathBuf>> {
        let agent_name = agent.as_str().to_lowercase();
        let mut migrated = Vec::new();
        for (suffix, is_project, is_mcp) in [
            ("-global.toml", false, false),
            ("-project.toml", true, false),
            ("-global-mcp.toml", false, true),
            ("-project-mcp.toml", true, true),
        ] {
            let path = state_root.join(format!("{agent_name}{suffix}"));
            if !path.is_file() {
                continue;
            }
            let legacy = Manifest::load_for_target(&path, project_id)?;
            migrated.push(path.clone());
            for (legacy_project, key, digest) in legacy.dump_entries() {
                let target_project = if is_project {
                    if legacy_project.is_empty() {
                        project_id.to_string()
                    } else {
                        legacy_project
                    }
                } else {
                    String::new()
                };
                let kind = if is_mcp {
                    ManifestKind::Mcp
                } else {
                    classify_file_key(&key)
                };
                self.bucket_mut(&target_project)
                    .map_mut(kind)
                    .insert(key, digest);
            }
        }
        Ok(migrated)
    }
}

/// Old v3 files mixed skills and agents in one table. Agent files live in a
/// top-level `agents/` directory (Claude, Codex, OpenCode, Cursor); everything
/// else is a skill or one of its attachments.
fn classify_file_key(key: &str) -> ManifestKind {
    let key = key.replace('\\', "/").to_lowercase();
    let is_agent = key.starts_with("agents/")
        || key.starts_with(".opencode/agents/")
        || key.starts_with(".opencode/agent/")
        || key.starts_with(".codex/agents/")
        || key.starts_with(".cursor/agents/");
    if is_agent {
        ManifestKind::Agent
    } else {
        ManifestKind::Skill
    }
}

/// `fs::write` + rename, but with an explicit `0o600` on creation rather than
/// the process umask's idea of a default.
fn write_private_then_rename(tmp_path: &Path, path: &Path, contents: &str) -> Result<()> {
    let parent = path
        .parent()
        .ok_or_else(|| Error::NoParentDirectory(path.to_path_buf()))?;
    platform::atomic_write_truncate_in_parent(parent, tmp_path, path, contents, 0o600)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn splice_escapes_end_marker_inside_region_so_it_cannot_truncate() {
        let region = format!("docs mention {END_MARKER} in prose");
        let out = splice_managed_region(None, &region);
        let round_trip = managed_region(&out).expect("markers present");
        assert_eq!(round_trip, region.trim());
        assert!(
            !out[BEGIN_MARKER.len()..].contains(END_MARKER) || out.matches(END_MARKER).count() == 1,
            "escaped body must not introduce a second real end marker: {out}"
        );
    }

    #[test]
    fn splice_creates_markers_in_new_file() {
        let out = splice_managed_region(None, "hello");
        assert!(out.contains(BEGIN_MARKER));
        assert!(out.contains("hello"));
    }

    #[test]
    fn splice_preserves_content_outside_markers() {
        let existing = format!(
            "# My notes\n\nHand-written stuff.\n\n{BEGIN_MARKER}\nold\n{END_MARKER}\n\nMore notes."
        );
        let out = splice_managed_region(Some(&existing), "new region");
        assert!(out.contains("Hand-written stuff."));
        assert!(out.contains("More notes."));
        assert!(out.contains("new region"));
        assert!(!out.contains("old"));
    }

    #[test]
    fn splice_ignores_end_marker_text_mentioned_before_the_real_block() {
        // A hand-written doc that merely *mentions* the end marker (e.g. as an
        // example) must not confuse the search for the real block: end marker
        // must be found after begin marker's position, not anywhere in the file.
        let existing = format!(
            "# Notes\n\nExample: `{END_MARKER}` closes a managed block.\n\n{BEGIN_MARKER}\nold\n{END_MARKER}\n"
        );
        let out = splice_managed_region(Some(&existing), "new region");
        assert_eq!(
            out.matches(BEGIN_MARKER).count(),
            1,
            "must not duplicate the block"
        );
        assert!(out.contains("new region"));
        assert!(!out.contains("old"));
        assert!(out.contains("Example:"));
    }

    #[test]
    fn classify_reports_noop_when_region_matches() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("CLAUDE.md");
        fs::write(&path, format!("{BEGIN_MARKER}\nsame\n{END_MARKER}")).unwrap();
        assert_eq!(
            classify(&path, ContentForm::SingleFile, "same"),
            WriteAction::NoOp
        );
    }

    #[test]
    fn escaped_marker_text_in_a_body_survives_a_round_trip_unchanged() {
        // The escape has to be injective: a body that deliberately contains
        // the *escaped* spelling must come back as that same text, not be
        // promoted into a real marker (which would also plant a marker inside
        // a managed region).
        for body in [
            format!("mentions {BEGIN_MARKER} in prose"),
            format!("mentions {END_MARKER} in prose"),
            "already escaped: <!-- shaic:\\begin -->".to_string(),
            "already escaped: <!-- shaic:\\end -->".to_string(),
            "twice escaped: <!-- shaic:\\\\end -->".to_string(),
            "not a marker: <!-- shaic:middle -->".to_string(),
            "unicode ✂ then <!-- shaic:\\begin --> tail".to_string(),
        ] {
            let out = splice_managed_region(None, &body);
            assert_eq!(
                managed_region(&out).as_deref(),
                Some(body.trim()),
                "body {body:?} did not round-trip through {out:?}"
            );
            assert_eq!(
                out.matches(END_MARKER).count(),
                1,
                "exactly one real end marker must survive escaping: {out}"
            );
        }
    }

    #[test]
    fn manifest_round_trips_a_hex_digest_through_toml() {
        // v1 stored an `i64` purely to squeeze a `u64` hash through TOML's
        // signed integer type. A hex string has no such hazard — this pins
        // that the digest survives save/load byte-for-byte, and that the
        // version field is written and accepted.
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("manifest.toml");
        let mut m = Manifest::default();
        m.record("skills/a.md", TrackedContent::Whole, "content");
        m.save(&path).unwrap();

        let loaded = Manifest::load(&path).unwrap();
        assert!(loaded.safe_to_delete("skills/a.md", "content"));
        assert_eq!(loaded.version, MANIFEST_VERSION);
    }

    #[test]
    #[cfg(unix)]
    fn manifest_is_written_private() {
        use std::os::unix::fs::PermissionsExt;
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("manifest.toml");
        Manifest::default().save(&path).unwrap();
        let mode = fs::metadata(&path).unwrap().permissions().mode() & 0o777;
        assert_eq!(mode, 0o600, "manifest must match the sibling secrets index");
    }

    #[test]
    fn a_v1_manifest_is_rejected_with_a_clear_error() {
        // Older manifests are not silently treated as empty: reading one is an
        // error so the incompatible state is visible instead of guessed at.
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("manifest.toml");
        fs::write(&path, "[entries]\n\"skills/a.md\" = -42\n").unwrap();
        let error = Manifest::load(&path).unwrap_err();
        assert!(
            error.to_string().contains("not a v3 agent-sync manifest"),
            "unexpected error: {error}"
        );
    }

    #[test]
    fn a_v2_flat_manifest_migrates_into_the_project_group() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("manifest.toml");
        let digest = digest_bytes(TrackedContent::Whole, b"content");
        fs::write(
            &path,
            format!("version = 2\n[entries]\n\"skills/a.md\" = \"{digest}\"\n"),
        )
        .unwrap();

        let mut loaded = Manifest::load_for_target(&path, "demo").unwrap();
        assert!(loaded.owns_in("demo", "skills/a.md", TrackedContent::Whole, "content"));
        assert!(!loaded.owns_in("other", "skills/a.md", TrackedContent::Whole, "content"));
        loaded.save(&path).unwrap();

        let text = fs::read_to_string(&path).unwrap();
        assert!(text.contains("version = 3"), "{text}");
        assert!(text.contains("[projects.demo.entries]"), "{text}");
        assert!(
            !text.contains("\n[entries]"),
            "the migrated file must not keep a global copy: {text}"
        );
    }

    #[test]
    fn the_agent_manifest_splits_global_project_and_kind() {
        let dir = tempfile::tempdir().unwrap();
        let state = dir.path();
        let path = AgentManifest::path_for_agent(state, AgentId::ClaudeCode);
        let mut manifest = AgentManifest::default();
        manifest.record_in(
            "",
            ManifestKind::Skill,
            "skills/a/SKILL.md",
            TrackedContent::Whole,
            "a",
        );
        manifest.record_in(
            "demo",
            ManifestKind::Mcp,
            "agentmemory",
            TrackedContent::Whole,
            "m",
        );
        manifest.save(&path).unwrap();

        let text = fs::read_to_string(&path).unwrap();
        assert!(text.contains("version = 4"), "{text}");
        assert!(text.contains("[global.skills]"), "{text}");
        assert!(text.contains("[projects.demo.mcp]"), "{text}");

        let loaded = AgentManifest::load(state, AgentId::ClaudeCode, "").unwrap();
        assert!(loaded.owns_in(
            "",
            ManifestKind::Skill,
            "skills/a/SKILL.md",
            TrackedContent::Whole,
            "a"
        ));
        assert!(loaded.owns_in(
            "demo",
            ManifestKind::Mcp,
            "agentmemory",
            TrackedContent::Whole,
            "m"
        ));
        assert!(!loaded.owns_in(
            "",
            ManifestKind::Mcp,
            "agentmemory",
            TrackedContent::Whole,
            "m"
        ));
    }

    #[test]
    fn the_agent_manifest_migrates_the_old_scope_files() {
        let dir = tempfile::tempdir().unwrap();
        let state = dir.path();
        let skill = digest_bytes(TrackedContent::Whole, b"skill");
        let agent = digest_bytes(TrackedContent::Whole, b"agent");
        let mcp = digest_bytes(TrackedContent::Whole, b"mcp");
        fs::write(
            state.join("claude-code-global.toml"),
            format!(
                "version = 3\n[entries]\n\"skills/a/SKILL.md\" = \"{skill}\"\n\"agents/reviewer.md\" = \"{agent}\"\n"
            ),
        )
        .unwrap();
        fs::write(
            state.join("claude-code-project-mcp.toml"),
            format!("version = 3\n[projects.demo.entries]\nagentmemory = \"{mcp}\"\n"),
        )
        .unwrap();

        let mut manifest = AgentManifest::load(state, AgentId::ClaudeCode, "demo").unwrap();
        assert!(
            !state.join("claude-code-global.toml").exists(),
            "the migrated per-scope files are removed"
        );
        assert!(state.join("claude-code.toml").is_file());
        assert!(manifest.owns_in(
            "",
            ManifestKind::Skill,
            "skills/a/SKILL.md",
            TrackedContent::Whole,
            "skill"
        ));
        assert!(manifest.owns_in(
            "",
            ManifestKind::Agent,
            "agents/reviewer.md",
            TrackedContent::Whole,
            "agent"
        ));
        assert!(manifest.owns_in(
            "demo",
            ManifestKind::Mcp,
            "agentmemory",
            TrackedContent::Whole,
            "mcp"
        ));

        let path = AgentManifest::path_for_agent(state, AgentId::ClaudeCode);
        manifest.save(&path).unwrap();
        let text = fs::read_to_string(&path).unwrap();
        assert!(text.contains("[global.skills]"), "{text}");
        assert!(text.contains("[global.agents]"), "{text}");
        assert!(text.contains("[projects.demo.mcp]"), "{text}");
    }

    #[test]
    fn a_project_group_round_trips_without_touching_the_global_group() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("manifest.toml");
        let mut manifest = Manifest::default();
        manifest.record("skills/global.md", TrackedContent::Whole, "global");
        manifest.record_in(
            "demo",
            "skills/project.md",
            TrackedContent::Whole,
            "project",
        );
        manifest.save(&path).unwrap();

        let loaded = Manifest::load(&path).unwrap();
        assert!(loaded.owns("skills/global.md", TrackedContent::Whole, "global"));
        assert!(loaded.owns_in(
            "demo",
            "skills/project.md",
            TrackedContent::Whole,
            "project"
        ));
        assert!(!loaded.owns_in(
            "other",
            "skills/project.md",
            TrackedContent::Whole,
            "project"
        ));
        assert!(!loaded.owns("skills/project.md", TrackedContent::Whole, "project"));
    }

    #[test]
    fn a_manifest_with_another_version_is_rejected() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("manifest.toml");
        fs::write(
            &path,
            "version = 1\n[entries]\n\"skills/a.md\" = \"whole:abc\"\n",
        )
        .unwrap();
        let error = Manifest::load(&path).unwrap_err();
        assert!(
            error.to_string().contains("manifest version 1"),
            "unexpected error: {error}"
        );
    }

    #[test]
    fn an_unrecognized_digest_shape_is_dropped_not_trusted() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("manifest.toml");
        fs::write(
            &path,
            "version = 2\n[entries]\n\"skills/a.md\" = \"whole:not-hex\"\n\"skills/b.md\" = \"AABB\"\n",
        )
        .unwrap();
        let loaded = Manifest::load(&path).unwrap();
        assert_eq!(loaded.tracked_paths().count(), 0);
    }

    #[test]
    fn manifest_tracks_and_forgets() {
        let mut m = Manifest::default();
        m.record("skills/a.md", TrackedContent::Whole, "content");
        assert!(m.safe_to_delete("skills/a.md", "content"));
        assert!(!m.safe_to_delete("skills/a.md", "different content"));
        m.forget("skills/a.md");
        assert!(!m.safe_to_delete("skills/a.md", "content"));
    }

    #[test]
    fn a_managed_region_entry_is_never_safe_to_delete_as_a_whole_file() {
        // `.cursorrules` is the user's file; shaic owns only the region
        // inside it. Tracking that region must never authorize unlinking the
        // file, no matter what it happens to contain.
        let mut m = Manifest::default();
        m.record(".cursorrules", TrackedContent::ManagedRegion, "region body");
        assert!(m.owns(".cursorrules", TrackedContent::ManagedRegion, "region body"));
        assert!(!m.safe_to_delete(".cursorrules", "region body"));
    }

    #[test]
    #[cfg(unix)]
    fn a_rewrite_never_loosens_an_existing_files_permissions() {
        use std::os::unix::fs::PermissionsExt;
        // `~/.claude.json` is the motivating case: a user who tightened it
        // must not find it widened because shaic merged in one MCP server.
        let dir = tempfile::tempdir().unwrap();
        let target = dir.path().join("config.json");
        fs::write(&target, "{}").unwrap();
        fs::set_permissions(&target, fs::Permissions::from_mode(0o400)).unwrap();

        write_atomic(dir.path(), &target, "{\"a\":1}", 0o600).unwrap();
        let mode = fs::metadata(&target).unwrap().permissions().mode() & 0o777;
        assert_eq!(mode, 0o400, "the stricter existing mode must be kept");

        // A fresh file still gets exactly what was asked for.
        let fresh = dir.path().join("fresh.json");
        write_atomic(dir.path(), &fresh, "{}", 0o600).unwrap();
        let fresh_mode = fs::metadata(&fresh).unwrap().permissions().mode() & 0o777;
        assert_eq!(fresh_mode, 0o600);
    }
}
