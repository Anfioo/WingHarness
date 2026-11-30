//! Destination derivation: the sibling folder, the in-place folder, the `(n)`
//! collision suffix and the single-subfolder flatten.
//!
//! A sibling target strips the longest known archive suffix (`.tar.gz` before
//! `.gz`) so `foo.tar.gz` extracts into `foo`, not `foo.tar`. A name that
//! carries no known suffix, or whose stem would be empty or hidden (`.zip`),
//! falls back to `extracted` so a destination always has a usable name.

use std::ffi::{OsStr, OsString};
use std::fs;
use std::path::{Path, PathBuf};

use crate::error::{ArchiveError, ArchiveResult};

/// Known archive suffixes, longest first so `.tar.gz` wins over `.gz`.
const ARCHIVE_SUFFIXES: &[&str] = &[
    ".tar.gz", ".tar.bz2", ".tar.xz", ".tgz", ".tbz2", ".txz", ".zip", ".7z", ".rar", ".tar",
    ".gz", ".bz2", ".xz",
];

/// The destination name used when the archive's own name has no usable stem.
const FALLBACK_STEM: &str = "extracted";

/// Whether `name` ends with one of the archive suffixes this module knows.
pub(crate) fn has_archive_suffix(name: &str) -> bool {
    archive_suffix(name).is_some()
}

/// Whether `path`'s file name carries a known archive suffix.
pub(crate) fn is_archive_path(path: &Path) -> bool {
    path.file_name()
        .and_then(OsStr::to_str)
        .map(has_archive_suffix)
        .unwrap_or(false)
}

/// The known suffix `name` ends with, matched case-insensitively.
fn archive_suffix(name: &str) -> Option<&'static str> {
    ARCHIVE_SUFFIXES
        .iter()
        .copied()
        .find(|suffix| ends_with_ignore_case(name, suffix))
}

fn ends_with_ignore_case(name: &str, suffix: &str) -> bool {
    let Some(start) = name.len().checked_sub(suffix.len()) else {
        return false;
    };
    name.get(start..)
        .map(|tail| tail.eq_ignore_ascii_case(suffix))
        .unwrap_or(false)
}

/// The archive stem, or `None` when the name has no usable one.
fn archive_stem(name: &str) -> Option<&str> {
    let suffix = archive_suffix(name)?;
    let stem = &name[..name.len() - suffix.len()];
    if stem.is_empty() || stem.starts_with('.') {
        None
    } else {
        Some(stem)
    }
}

/// The sibling folder named after the archive (`foo.zip` -> `foo`,
/// `foo.tar.gz` -> `foo`). A hidden or unusable stem falls back to
/// `<parent>/extracted`.
pub fn extract_sibling_target(input: &Path) -> PathBuf {
    let parent = match input.parent() {
        Some(parent) => parent.to_path_buf(),
        None => PathBuf::new(),
    };
    let fallback = || parent.join(FALLBACK_STEM);
    let Some(name) = input.file_name().and_then(OsStr::to_str) else {
        return fallback();
    };
    match archive_stem(name) {
        Some(stem) => parent.join(stem),
        None => fallback(),
    }
}

/// The folder the archive itself sits in.
pub fn extract_in_place_target(input: &Path) -> PathBuf {
    input
        .parent()
        .map(Path::to_path_buf)
        .unwrap_or_else(|| PathBuf::from("."))
}

/// `path`, or `path (1)`, `path (2)`, ... when it already exists.
///
/// A file keeps its extension (`a.zip` -> `a (1).zip`), and a compound archive
/// suffix is kept whole (`a.tar.gz` -> `a (1).tar.gz`). A directory has no
/// extension to preserve, so the suffix goes on the end of its name.
pub fn with_collision_suffix(path: &Path) -> PathBuf {
    if !path.exists() {
        return path.to_path_buf();
    }

    let keep_extension = path.is_file();
    let mut index: u64 = 1;
    loop {
        let mut candidate = path.to_path_buf();
        candidate.set_file_name(numbered_name(
            path.file_name().unwrap_or_default(),
            index,
            keep_extension,
        ));
        if !candidate.exists() {
            return candidate;
        }
        index += 1;
    }
}

fn numbered_name(file_name: &OsStr, index: u64, keep_extension: bool) -> OsString {
    if !keep_extension {
        let mut name = file_name.to_os_string();
        name.push(format!(" ({index})"));
        return name;
    }

    if let Some(text) = file_name.to_str() {
        if let Some(suffix) = archive_suffix(text) {
            let stem = &text[..text.len() - suffix.len()];
            if !stem.is_empty() {
                return OsString::from(format!("{stem} ({index}){suffix}"));
            }
        }
        let as_path = Path::new(text);
        if let (Some(stem), Some(extension)) = (
            as_path.file_stem().and_then(OsStr::to_str),
            as_path.extension().and_then(OsStr::to_str),
        ) {
            return OsString::from(format!("{stem} ({index}).{extension}"));
        }
    }

    // A non-UTF-8 name still keeps its last extension when it has one.
    let as_path = Path::new(file_name);
    if let (Some(stem), Some(extension)) = (as_path.file_stem(), as_path.extension()) {
        let mut name = stem.to_os_string();
        name.push(format!(" ({index})."));
        name.push(extension);
        return name;
    }

    let mut name = file_name.to_os_string();
    name.push(format!(" ({index})"));
    name
}

/// Lift a single subfolder's contents into `dir`.
///
/// The directory is flattened only when it holds exactly one entry and that
/// entry is a directory. Contents move with `fs::rename`; the emptied subfolder
/// is then removed with `fs::remove_dir`, which refuses a non-empty directory,
/// so nothing is ever deleted recursively. A cross-device rename surfaces as
/// an `io` error instead of silently copying and deleting.
pub fn flatten_single_subdir(dir: &Path) -> ArchiveResult<()> {
    let entries = read_entries(dir)?;
    if entries.len() != 1 {
        return Ok(());
    }

    let entry = &entries[0];
    let file_type = entry.file_type().map_err(|error| {
        ArchiveError::io(format!(
            "The contents of the extraction folder could not be inspected: {error}"
        ))
    })?;
    if !file_type.is_dir() {
        return Ok(());
    }

    let subfolder = entry.path();
    for child in read_entries(&subfolder)? {
        let target = dir.join(child.file_name());
        fs::rename(child.path(), &target).map_err(|error| {
            ArchiveError::io(format!(
                "Could not move {} out of the single subfolder: {error}",
                child.path().display()
            ))
        })?;
    }

    fs::remove_dir(&subfolder).map_err(|error| {
        ArchiveError::io(format!(
            "Could not remove the emptied single subfolder: {error}"
        ))
    })
}

fn read_entries(dir: &Path) -> ArchiveResult<Vec<fs::DirEntry>> {
    let entries = fs::read_dir(dir).map_err(|error| {
        ArchiveError::io(format!(
            "The folder {} could not be read: {error}",
            dir.display()
        ))
    })?;
    entries
        .collect::<Result<Vec<_>, _>>()
        .map_err(|error| ArchiveError::io(format!("The folder could not be read: {error}")))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use std::path::PathBuf;

    struct TempDir(PathBuf);

    impl TempDir {
        fn new() -> Self {
            let path =
                std::env::temp_dir().join(format!("wh-archive-targets-{}", uuid::Uuid::new_v4()));
            fs::create_dir_all(&path).expect("create temp dir");
            Self(path)
        }

        fn path(&self) -> &Path {
            &self.0
        }
    }

    impl Drop for TempDir {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn sibling_target_strips_known_suffixes() {
        assert_eq!(
            extract_sibling_target(Path::new("C:/downloads/foo.zip")),
            PathBuf::from("C:/downloads/foo")
        );
        assert_eq!(
            extract_sibling_target(Path::new("C:/downloads/foo.tar.gz")),
            PathBuf::from("C:/downloads/foo")
        );
        assert_eq!(
            extract_sibling_target(Path::new("C:/downloads/foo.TAR.XZ")),
            PathBuf::from("C:/downloads/foo")
        );
        assert_eq!(
            extract_sibling_target(Path::new("C:/downloads/foo.7z")),
            PathBuf::from("C:/downloads/foo")
        );
        assert_eq!(
            extract_sibling_target(Path::new("C:/downloads/foo.tgz")),
            PathBuf::from("C:/downloads/foo")
        );
    }

    #[test]
    fn sibling_target_falls_back_for_unusable_names() {
        assert_eq!(
            extract_sibling_target(Path::new("C:/downloads/.zip")),
            PathBuf::from("C:/downloads/extracted")
        );
        assert_eq!(
            extract_sibling_target(Path::new("C:/downloads/.hidden.zip")),
            PathBuf::from("C:/downloads/extracted")
        );
        assert_eq!(
            extract_sibling_target(Path::new("C:/downloads/readme.txt")),
            PathBuf::from("C:/downloads/extracted")
        );
        assert_eq!(
            extract_sibling_target(Path::new("C:/downloads/no-extension")),
            PathBuf::from("C:/downloads/extracted")
        );
    }

    #[test]
    fn in_place_target_is_the_parent_folder() {
        assert_eq!(
            extract_in_place_target(Path::new("C:/downloads/foo.zip")),
            PathBuf::from("C:/downloads")
        );
    }

    #[test]
    fn collision_suffix_leaves_a_free_path_alone() {
        let temp = TempDir::new();
        let free = temp.path().join("free");
        assert_eq!(with_collision_suffix(&free), free);
    }

    #[test]
    fn collision_suffix_numbers_directories() {
        let temp = TempDir::new();
        fs::create_dir_all(temp.path().join("foo")).unwrap();
        assert_eq!(
            with_collision_suffix(&temp.path().join("foo")),
            temp.path().join("foo (1)")
        );

        fs::create_dir_all(temp.path().join("foo (1)")).unwrap();
        assert_eq!(
            with_collision_suffix(&temp.path().join("foo")),
            temp.path().join("foo (2)")
        );
    }

    #[test]
    fn collision_suffix_keeps_a_file_extension() {
        let temp = TempDir::new();
        fs::write(temp.path().join("foo.zip"), b"x").unwrap();
        assert_eq!(
            with_collision_suffix(&temp.path().join("foo.zip")),
            temp.path().join("foo (1).zip")
        );
    }

    #[test]
    fn collision_suffix_keeps_a_compound_archive_suffix() {
        let temp = TempDir::new();
        fs::write(temp.path().join("foo.tar.gz"), b"x").unwrap();
        assert_eq!(
            with_collision_suffix(&temp.path().join("foo.tar.gz")),
            temp.path().join("foo (1).tar.gz")
        );
    }

    #[test]
    fn flatten_lifts_one_subfolder() {
        let temp = TempDir::new();
        let root = temp.path().join("out");
        let inner = root.join("inner");
        fs::create_dir_all(inner.join("nested")).unwrap();
        fs::write(inner.join("a.txt"), b"a").unwrap();
        fs::write(inner.join("nested/b.txt"), b"b").unwrap();

        flatten_single_subdir(&root).unwrap();

        assert!(root.join("a.txt").is_file());
        assert!(root.join("nested/b.txt").is_file());
        assert!(!inner.exists());
    }

    #[test]
    fn flatten_removes_an_empty_single_subfolder() {
        let temp = TempDir::new();
        let root = temp.path().join("out");
        let inner = root.join("inner");
        fs::create_dir_all(&inner).unwrap();

        flatten_single_subdir(&root).unwrap();

        assert!(!inner.exists());
        assert!(root.is_dir());
    }

    #[test]
    fn flatten_leaves_multiple_entries_alone() {
        let temp = TempDir::new();
        let root = temp.path().join("out");
        fs::create_dir_all(root.join("one")).unwrap();
        fs::create_dir_all(root.join("two")).unwrap();

        flatten_single_subdir(&root).unwrap();

        assert!(root.join("one").is_dir());
        assert!(root.join("two").is_dir());
    }

    #[test]
    fn flatten_leaves_a_single_file_alone() {
        let temp = TempDir::new();
        let root = temp.path().join("out");
        fs::create_dir_all(&root).unwrap();
        fs::write(root.join("only.txt"), b"x").unwrap();

        flatten_single_subdir(&root).unwrap();

        assert!(root.join("only.txt").is_file());
    }
}
