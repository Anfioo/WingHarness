//! JSON and path helpers shared by the post-restore rewrite.
//!
//! Every document is read into a `serde_json::Value` with `preserve_order`, so
//! the rewrite changes the fields it owns and leaves the rest of the document
//! as it was. A file that does not parse is reported through [`Loaded::Invalid`]
//! and never written, so one broken document cannot take the others down.

use std::fs;
use std::io::Write as _;
use std::path::Path;

use serde_json::Value;

use crate::error::{BackupError, BackupResult};

/// What an existence check expects the rewritten path to be.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PathKind {
    File,
    Directory,
}

/// The result of reading a JSON document.
#[derive(Debug)]
pub enum Loaded {
    /// The file is not there; the item may not have carried it.
    Missing,
    /// The file exists but does not parse.
    Invalid,
    Value(Value),
}

/// Read and parse a JSON document.
pub fn load(path: &Path) -> Loaded {
    let bytes = match fs::read(path) {
        Ok(bytes) => bytes,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Loaded::Missing,
        Err(_) => return Loaded::Invalid,
    };
    match serde_json::from_slice(bytes.strip_prefix(b"\xef\xbb\xbf").unwrap_or(&bytes)) {
        Ok(value) => Loaded::Value(value),
        Err(_) => Loaded::Invalid,
    }
}

/// Read and parse a JSON document, treating any failure as absent.
pub fn read_json(path: &Path) -> Option<Value> {
    match load(path) {
        Loaded::Value(value) => Some(value),
        Loaded::Missing | Loaded::Invalid => None,
    }
}

/// Encode `value` and replace `path` atomically: stage `<name>.tmp`, flush it,
/// then rename over the destination.
pub fn write_json_atomic(path: &Path, value: &Value) -> BackupResult<()> {
    let mut bytes = serde_json::to_vec_pretty(value).map_err(|error| {
        BackupError::internal(format!("Failed to encode a JSON document: {error}"))
    })?;
    bytes.push(b'\n');
    write_bytes_atomic(path, &bytes)
}

/// Write `bytes` to `path` through a `.tmp` sibling and a rename.
pub fn write_bytes_atomic(path: &Path, bytes: &[u8]) -> BackupResult<()> {
    let parent = path.parent().unwrap_or_else(|| Path::new("."));
    fs::create_dir_all(parent).map_err(|error| {
        BackupError::io(format!(
            "Failed to create the directory {}: {error}",
            parent.display()
        ))
    })?;

    let file_name = path
        .file_name()
        .map(|name| name.to_string_lossy().into_owned())
        .unwrap_or_else(|| "document".to_string());
    let tmp = path.with_file_name(format!("{file_name}.tmp"));

    let staged = (|| -> std::io::Result<()> {
        let mut handle = fs::File::create(&tmp)?;
        handle.write_all(bytes)?;
        handle.sync_all()?;
        Ok(())
    })();
    if let Err(error) = staged {
        let _ = fs::remove_file(&tmp);
        return Err(BackupError::io(format!(
            "Failed to write {}: {error}",
            path.display()
        )));
    }
    if let Err(error) = fs::rename(&tmp, path) {
        let _ = fs::remove_file(&tmp);
        return Err(BackupError::io(format!(
            "Failed to replace {}: {error}",
            path.display()
        )));
    }
    Ok(())
}

/// The mutable object a zustand `persist` store keeps its fields in.
///
/// A wrapped document is `{ "state": { … }, "version": 0 }`; rewriting the
/// inner object keeps the envelope and its version. A document without a
/// `state` object is treated as the state itself.
pub fn state_mut(value: &mut Value) -> &mut Value {
    if value.get("state").map(Value::is_object).unwrap_or(false) {
        &mut value["state"]
    } else {
        value
    }
}

/// Replace the old prefix of `value` with the new one, returning `None` when
/// the value does not start with the old prefix.
///
/// The comparison ignores case and treats `\` and `/` alike; the rest of the
/// path is kept and its separators become the platform's own.
pub fn try_rewrite_path(value: &str, old_prefix: &str, new_prefix: &str) -> Option<String> {
    let old = normalize_prefix(old_prefix);
    if old.is_empty() || value.is_empty() {
        return None;
    }

    let normalized = value.replace('\\', "/");
    let lower_value = normalized.to_ascii_lowercase();
    let lower_old = old.to_ascii_lowercase();
    let matched = lower_value == lower_old
        || lower_value
            .strip_prefix(&lower_old)
            .map(|rest| rest.starts_with('/'))
            .unwrap_or(false);
    if !matched {
        return None;
    }

    let suffix = &normalized[old.len()..];
    let mut rewritten = String::with_capacity(new_prefix.len() + suffix.len());
    rewritten.push_str(new_prefix.trim_end_matches(['\\', '/']));
    rewritten.push_str(&suffix.replace('/', std::path::MAIN_SEPARATOR_STR));
    Some(rewritten)
}

/// Replace the old prefix of `value` with the new one. A value that does not
/// start with the old prefix is returned unchanged.
pub fn rewrite_path(value: &str, old_prefix: &str, new_prefix: &str) -> String {
    try_rewrite_path(value, old_prefix, new_prefix).unwrap_or_else(|| value.to_string())
}

/// The machine directories a restored path can point into: the old and new
/// data directories and the old and new home directories.
#[derive(Debug, Clone)]
pub struct MachinePaths {
    pub old_data_dir: String,
    pub new_data_dir: String,
    pub old_home: String,
    pub new_home: String,
}

impl MachinePaths {
    /// Rewrite a machine path: try the data directory first, then the home
    /// directory, and return the input unchanged when neither matches.
    pub fn rewrite(&self, value: &str) -> String {
        if let Some(rewritten) = try_rewrite_path(value, &self.old_data_dir, &self.new_data_dir) {
            return rewritten;
        }
        try_rewrite_path(value, &self.old_home, &self.new_home).unwrap_or_else(|| value.to_string())
    }

    /// Rewrite a machine path for a git pointer or config file, where written
    /// paths always use `/` separators.
    pub fn rewrite_slashes(&self, value: &str) -> String {
        self.rewrite(value).replace('\\', "/")
    }
}

/// Rewrite a path and return it only when the result exists as `kind`.
pub fn rewrite_path_exists(
    value: &str,
    old_home: &str,
    new_home: &str,
    kind: PathKind,
) -> Option<String> {
    if value.trim().is_empty() {
        return None;
    }
    let rewritten = rewrite_path(value, old_home, new_home);
    let path = Path::new(&rewritten);
    let exists = match kind {
        PathKind::File => path.is_file(),
        PathKind::Directory => path.is_dir(),
    };
    exists.then_some(rewritten)
}

/// The key two paths that name the same location on Windows share: separators
/// unified, trailing slash dropped and case ignored.
pub fn normalized_key(value: &str) -> String {
    value
        .replace('\\', "/")
        .trim_end_matches('/')
        .to_ascii_lowercase()
}

/// FNV-1a over the UTF-8 bytes, the stable hash `db-core` uses.
pub fn fnv1a32(value: &str) -> u32 {
    let mut hash: u32 = 0x811c_9dc5;
    for byte in value.as_bytes() {
        hash ^= u32::from(*byte);
        hash = hash.wrapping_mul(0x0100_0193);
    }
    hash
}

/// The project workspace folder name for `root`.
///
/// Copied from `db-core/src/paths.rs` rather than imported: the backup engine
/// has no dependency on the database crate, and this must stay byte-identical
/// to it so a renamed folder is the one `db-core` looks for.
pub fn project_folder(root: &str) -> String {
    let mut slug = String::new();
    for character in root.chars() {
        if character.is_ascii_alphanumeric() {
            slug.push(character.to_ascii_lowercase());
        } else if !slug.ends_with('-') {
            slug.push('-');
        }
    }
    let slug: String = slug.trim_matches('-').chars().take(40).collect();
    format!("{slug}-{:08x}", fnv1a32(root))
}

fn normalize_prefix(value: &str) -> String {
    value
        .trim()
        .replace('\\', "/")
        .trim_end_matches('/')
        .to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn accepts_terminal_settings_with_a_utf8_bom() {
        let temp = tempfile::tempdir().unwrap();
        let file = temp.path().join("terminal.json");
        fs::write(&file, b"\xef\xbb\xbf{\"profiles\":[]}").unwrap();
        assert!(read_json(&file).unwrap()["profiles"].is_array());
    }

    #[test]
    fn rewrites_the_home_prefix_case_insensitively() {
        assert_eq!(
            rewrite_path(r"c:\Users\OLD\work\app", r"C:\Users\Old", r"D:\Users\New"),
            r"D:\Users\New\work\app"
        );
        assert_eq!(
            rewrite_path("C:/Users/Old/work/app", r"C:\Users\Old", "/home/new"),
            format!(
                "/home/new{}work{}app",
                std::path::MAIN_SEPARATOR,
                std::path::MAIN_SEPARATOR
            )
        );
    }

    #[test]
    fn keeps_values_outside_the_old_home() {
        assert_eq!(
            rewrite_path(r"C:\Users\Older\app", r"C:\Users\Old", r"D:\New"),
            r"C:\Users\Older\app"
        );
        assert_eq!(
            rewrite_path("/mnt/elsewhere", r"C:\Users\Old", r"D:\New"),
            "/mnt/elsewhere"
        );
    }

    #[test]
    fn project_folder_matches_db_core() {
        assert_eq!(project_folder(r"C:\work\app"), "c-work-app-b088708a");
    }

    #[test]
    fn try_rewrite_path_reports_whether_the_prefix_matched() {
        assert_eq!(
            try_rewrite_path(r"C:\Users\Old\data", r"C:\Users\Old", r"D:\Data"),
            Some(r"D:\Data\data".to_string())
        );
        assert_eq!(
            try_rewrite_path(r"C:\Users\Older\data", r"C:\Users\Old", r"D:\Data"),
            None
        );
    }

    #[test]
    fn machine_paths_prefer_the_data_directory() {
        let paths = MachinePaths {
            old_data_dir: r"C:\Users\Old\AppData\WingHarness".into(),
            new_data_dir: r"D:\Data".into(),
            old_home: r"C:\Users\Old".into(),
            new_home: r"C:\Users\New".into(),
        };
        assert_eq!(
            paths.rewrite(r"C:\Users\Old\AppData\WingHarness\notes\a.md"),
            r"D:\Data\notes\a.md"
        );
        assert_eq!(
            paths.rewrite(r"C:\Users\Old\work\app"),
            r"C:\Users\New\work\app"
        );
        assert_eq!(
            paths.rewrite("https://github.com/a/b"),
            "https://github.com/a/b"
        );
    }
}
