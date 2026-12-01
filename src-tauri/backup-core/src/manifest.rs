//! Manifest validation, path guards and aggregate digests.
//!
//! `validate_for_write` checks the structure a freshly built manifest must have
//! before it goes into a container. `validate_for_restore` adds the checks that
//! depend on the machine the archive is opened on: the application identifier,
//! the application version, the hard size limits and the tier/secret rule.
//! `validate_relative` is the single path guard used for every manifest path.

use std::collections::HashSet;

use sha2::{Digest, Sha256};

use crate::container::{chunk_count, decode_nonce_prefix};
use crate::error::{BackupError, BackupErrorCode, BackupResult};
use crate::models::{
    AppInfo, BackupManifest, BackupScope, BackupTier, Compression, ManifestFile, PreparedFile,
    RestoreAction, Sensitivity,
};

/// The manifest format this build writes.
pub const MANIFEST_FORMAT: u16 = 1;

/// The longest manifest path, in UTF-8 bytes.
pub const MAX_PATH_BYTES: usize = 1024;

/// The Windows device names that cannot be used as file names, with or without
/// an extension.
const RESERVED_NAMES: &[&str] = &[
    "CON", "PRN", "AUX", "NUL", "COM1", "COM2", "COM3", "COM4", "COM5", "COM6", "COM7", "COM8",
    "COM9", "LPT1", "LPT2", "LPT3", "LPT4", "LPT5", "LPT6", "LPT7", "LPT8", "LPT9",
];

/// Hard bounds applied to an archive that is about to be restored.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Limits {
    pub max_files: u64,
    pub max_file_bytes: u64,
    pub max_total_bytes: u64,
    pub max_manifest_bytes: u64,
    pub max_path_bytes: usize,
}

impl Default for Limits {
    fn default() -> Self {
        const MIB: u64 = 1024 * 1024;
        const GIB: u64 = 1024 * MIB;
        Self {
            max_files: 100_000,
            max_file_bytes: 8 * GIB,
            max_total_bytes: 32 * GIB,
            max_manifest_bytes: 64 * MIB,
            max_path_bytes: MAX_PATH_BYTES,
        }
    }
}

/// Reject a manifest path that is empty, absolute, a drive or UNC path, contains
/// `..`, a trailing dot or space, a NUL, a Windows device name, or is too long.
/// Manifest paths always use `/` separators.
pub fn validate_relative(path: &str) -> BackupResult<()> {
    if path.is_empty() {
        return Err(unsafe_path("A manifest path must not be empty."));
    }
    if path.len() > MAX_PATH_BYTES {
        return Err(unsafe_path("A manifest path is too long."));
    }
    if path.contains('\0') {
        return Err(unsafe_path("A manifest path contains a NUL byte."));
    }
    if path.contains('\\') {
        return Err(unsafe_path(
            "A manifest path must use '/' as its separator.",
        ));
    }
    if path.starts_with('/') {
        return Err(unsafe_path("A manifest path must be relative."));
    }
    if path.contains(':') {
        return Err(unsafe_path(
            "A manifest path must not contain a drive or stream separator.",
        ));
    }

    for component in path.split('/') {
        if component.is_empty() {
            return Err(unsafe_path("A manifest path has an empty component."));
        }
        if component == ".." {
            return Err(unsafe_path("A manifest path must not contain '..'."));
        }
        if component.ends_with('.') || component.ends_with(' ') {
            return Err(unsafe_path(
                "A manifest path component must not end with a dot or a space.",
            ));
        }
        let stem = component.split('.').next().unwrap_or(component);
        let upper = stem.to_ascii_uppercase();
        if RESERVED_NAMES.contains(&upper.as_str()) {
            return Err(unsafe_path(
                "A manifest path uses a reserved Windows device name.",
            ));
        }
    }

    Ok(())
}

/// Check an outgoing manifest: every `files[].path` starts with its item's
/// source, sizes agree, no path escapes its scope and no forbidden file is
/// included.
pub fn validate_for_write(manifest: &BackupManifest) -> BackupResult<()> {
    if manifest.format > MANIFEST_FORMAT {
        return Err(BackupError::new(
            BackupErrorCode::UnsupportedVersion,
            "This backup manifest was written by a newer version.",
        ));
    }
    if manifest.format != MANIFEST_FORMAT {
        return Err(BackupError::invalid_input(
            "The backup manifest format is invalid.",
        ));
    }

    let mut paths = HashSet::new();
    let mut file_count = 0u64;
    let mut total_bytes = 0u64;

    for item in &manifest.items {
        if item.scope == BackupScope::System
            && (!item.files.is_empty() || item.source.is_some() || item.target.is_some())
        {
            return Err(BackupError::invalid_input(
                "A system item must not carry files or paths.",
            ));
        }
        if item.scope == BackupScope::Generated && item.target.is_none() {
            return Err(BackupError::invalid_input(
                "A generated item must have a target.",
            ));
        }
        if let Some(replace) = &item.replace {
            if replace != "directory" && replace != "files" {
                return Err(BackupError::invalid_input(
                    "A manifest item has an unknown replacement mode.",
                ));
            }
        }
        if let Some(source) = &item.source {
            validate_relative(source)?;
        }
        if let Some(target) = &item.target {
            validate_relative(target)?;
        }

        let mut item_bytes = 0u64;
        for file in &item.files {
            validate_relative(&file.path)?;
            check_file_entry(
                item.id.as_str(),
                item.source.as_deref(),
                item.replace.as_deref(),
                file,
            )?;
            if !paths.insert(file.path.clone()) {
                return Err(BackupError::invalid_input(
                    "The backup manifest lists the same file twice.",
                ));
            }
            item_bytes = item_bytes.saturating_add(file.size);
            file_count += 1;
            total_bytes = total_bytes.saturating_add(file.size);
        }

        if item.size != item_bytes {
            return Err(BackupError::invalid_input(
                "A manifest item's size does not match its files.",
            ));
        }
    }

    if manifest.totals.items != manifest.items.len() as u64
        || manifest.totals.files != file_count
        || manifest.totals.bytes != total_bytes
    {
        return Err(BackupError::invalid_input(
            "The backup manifest totals do not match its items.",
        ));
    }

    Ok(())
}

/// One file entry: source prefix, single-file rule, sidecars and metadata.
fn check_file_entry(
    item_id: &str,
    source: Option<&str>,
    replace: Option<&str>,
    file: &ManifestFile,
) -> BackupResult<()> {
    let source = source.ok_or_else(|| {
        BackupError::invalid_input(format!(
            "Manifest item '{item_id}' has files but no source."
        ))
    })?;
    let prefix = source.trim_end_matches('/');
    let inside = file.path == prefix || file.path.starts_with(&format!("{prefix}/"));
    if !inside {
        return Err(unsafe_path(
            "A manifest file path is outside its item's source.",
        ));
    }
    if replace.is_none() && file.path != source {
        return Err(unsafe_path(
            "A single-file manifest item's file must match its source path.",
        ));
    }

    let name = file.path.rsplit('/').next().unwrap_or(&file.path);
    let lower = name.to_ascii_lowercase();
    if lower.ends_with("-wal") || lower.ends_with("-shm") {
        return Err(BackupError::new(
            BackupErrorCode::UnsafeSqliteSidecar,
            "The backup archive must not contain SQLite sidecar files.",
        ));
    }
    if lower == "data-dir.txt" || lower == ".window-state.json" {
        return Err(BackupError::invalid_input(
            "The backup archive must not contain application pointer or window state files.",
        ));
    }

    if !is_sha256_hex(&file.sha256) {
        return Err(BackupError::invalid_input(
            "A manifest file has an invalid SHA-256 digest.",
        ));
    }
    decode_nonce_prefix(&file.nonce_prefix)?;

    if file.chunks != chunk_count(file.compressed_size) {
        return Err(BackupError::invalid_input(
            "A manifest file has an inconsistent chunk count.",
        ));
    }
    match file.compression {
        Compression::None => {
            if file.compressed_size != file.size {
                return Err(BackupError::invalid_input(
                    "An uncompressed manifest file has a different compressed size.",
                ));
            }
        }
        Compression::Deflate => {
            if file.compressed_size >= file.size {
                return Err(BackupError::invalid_input(
                    "A compressed manifest file is not smaller than its source.",
                ));
            }
        }
    }

    Ok(())
}

/// Check an incoming manifest before any file is written.
pub fn validate_for_restore(
    manifest: &BackupManifest,
    app: &AppInfo,
    limits: &Limits,
) -> BackupResult<()> {
    validate_for_write(manifest)?;

    if manifest.app.identifier != app.identifier {
        return Err(BackupError::new(
            BackupErrorCode::IdentifierMismatch,
            "This backup belongs to a different application.",
        ));
    }
    if version_greater(&manifest.app.version, &app.version) {
        return Err(BackupError::new(
            BackupErrorCode::AppTooNew,
            "This backup was written by a newer version of the application.",
        ));
    }

    if manifest.totals.files > limits.max_files || manifest.totals.bytes > limits.max_total_bytes {
        return Err(too_large("The backup archive exceeds the restore limits."));
    }
    let manifest_bytes = serde_json::to_vec(manifest)?.len() as u64;
    if manifest_bytes > limits.max_manifest_bytes {
        return Err(too_large("The backup manifest exceeds the restore limit."));
    }

    for item in &manifest.items {
        if item.restore_action == RestoreAction::Copy
            && (item.source.is_none() || item.target.is_none())
        {
            return Err(BackupError::invalid_input(
                "A copy item must have both a source and a target.",
            ));
        }
        if manifest.tier != BackupTier::Full
            && !item.files.is_empty()
            && item.sensitivity == Sensitivity::Secret
        {
            return Err(BackupError::new(
                BackupErrorCode::CredentialInStandard,
                "This archive includes credentials but is not a full backup.",
            ));
        }
        for file in &item.files {
            if file.size > limits.max_file_bytes {
                return Err(too_large("A backup file exceeds the restore limit."));
            }
            if file.path.len() > limits.max_path_bytes {
                return Err(too_large("A backup path exceeds the restore limit."));
            }
        }
    }

    Ok(())
}

/// Aggregate digest of a set of files: `sha256` over sorted
/// `"path\0sha256\0size\n"` lines. Returns the hex digest and the total size.
pub fn dir_digest(files: &[PreparedFile]) -> (String, u64) {
    let mut ordered: Vec<&PreparedFile> = files.iter().collect();
    ordered.sort_by(|left, right| left.package_path.cmp(&right.package_path));

    let mut hasher = Sha256::new();
    let mut total = 0u64;
    for file in ordered {
        hasher.update(file.package_path.as_bytes());
        hasher.update([0u8]);
        hasher.update(file.sha256.as_bytes());
        hasher.update([0u8]);
        hasher.update(file.size.to_string().as_bytes());
        hasher.update(b"\n");
        total = total.saturating_add(file.size);
    }
    (hex_lower(&hasher.finalize()), total)
}

fn is_sha256_hex(value: &str) -> bool {
    value.len() == 64 && value.bytes().all(|byte| byte.is_ascii_hexdigit())
}

/// Whether `left` is a newer dotted numeric version than `right`. Segments are
/// compared as numbers; missing segments count as zero.
fn version_greater(left: &str, right: &str) -> bool {
    let left = version_segments(left);
    let right = version_segments(right);
    let len = left.len().max(right.len());
    for index in 0..len {
        let left = left.get(index).copied().unwrap_or(0);
        let right = right.get(index).copied().unwrap_or(0);
        if left != right {
            return left > right;
        }
    }
    false
}

fn version_segments(version: &str) -> Vec<u64> {
    version
        .split('.')
        .map(|segment| segment.trim().parse::<u64>().unwrap_or(0))
        .collect()
}

fn unsafe_path(message: &str) -> BackupError {
    BackupError::new(BackupErrorCode::UnsafePath, message)
}

fn too_large(message: &str) -> BackupError {
    BackupError::new(BackupErrorCode::TooLarge, message)
}

fn hex_lower(bytes: &[u8]) -> String {
    let mut out = String::with_capacity(bytes.len() * 2);
    for byte in bytes {
        out.push_str(&format!("{byte:02x}"));
    }
    out
}
