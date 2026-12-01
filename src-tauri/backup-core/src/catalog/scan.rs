//! Directory walking for the catalog: the whitelist and exclusion rules are
//! applied here, once, for both the plan's size estimate and the collection
//! that feeds the container.
//!
//! Windows specifics: reparse points (junctions included) are never followed,
//! and name comparisons are case-insensitive.

use std::fs;
use std::path::{Path, PathBuf};

use crate::error::{BackupError, BackupErrorCode, BackupResult};
use crate::models::{BackupWarning, ItemFilters};

/// One file found below a root.
pub(crate) struct WalkedFile {
    /// `/`-separated path relative to the walked root.
    pub relative: String,
    pub absolute: PathBuf,
}

/// Everything one walk produced.
pub(crate) struct WalkOutput {
    pub files: Vec<WalkedFile>,
    pub bytes: u64,
    pub file_count: u64,
    pub largest_file: u64,
    pub warnings: Vec<BackupWarning>,
}

/// Walk `root` and return every file the filters allow.
///
/// A missing or unreadable root is an error the caller turns into an
/// unavailable item. Unreadable subdirectories are skipped and reported as
/// warnings instead of failing the whole plan.
pub(crate) fn walk(root: &Path, filters: Option<&ItemFilters>) -> BackupResult<WalkOutput> {
    let metadata = fs::metadata(root).map_err(|error| {
        BackupError::new(
            BackupErrorCode::NotFound,
            format!("Cannot read {}: {error}", root.display()),
        )
    })?;
    if !metadata.is_dir() {
        return Err(BackupError::new(
            BackupErrorCode::NotFound,
            format!("{} is not a directory.", root.display()),
        ));
    }

    let empty = ItemFilters::default();
    let filters = filters.unwrap_or(&empty);
    let mut output = WalkOutput {
        files: Vec::new(),
        bytes: 0,
        file_count: 0,
        largest_file: 0,
        warnings: Vec::new(),
    };

    let mut stack: Vec<(PathBuf, String)> = vec![(root.to_path_buf(), String::new())];
    while let Some((dir, relative_dir)) = stack.pop() {
        let entries = match fs::read_dir(&dir) {
            Ok(entries) => entries,
            Err(error) => {
                output.warnings.push(BackupWarning {
                    code: "scan-failed".into(),
                    item_id: None,
                    detail: Some(format!("Cannot read {}: {error}", dir.display())),
                });
                continue;
            }
        };
        for entry in entries {
            let entry = match entry {
                Ok(entry) => entry,
                Err(error) => {
                    output.warnings.push(BackupWarning {
                        code: "scan-failed".into(),
                        item_id: None,
                        detail: Some(format!(
                            "Cannot read an entry in {}: {error}",
                            dir.display()
                        )),
                    });
                    continue;
                }
            };
            let name = entry.file_name().to_string_lossy().into_owned();
            let relative = join_relative(&relative_dir, &name);
            if is_globally_skipped(&name) || is_excluded(&relative, &filters.exclude) {
                continue;
            }

            // `DirEntry::metadata` does not follow links, so a symlink or a
            // junction reports its own file type and attributes.
            let metadata = match entry.metadata() {
                Ok(metadata) => metadata,
                Err(error) => {
                    output.warnings.push(BackupWarning {
                        code: "scan-failed".into(),
                        item_id: None,
                        detail: Some(format!(
                            "Cannot read the metadata of {}: {error}",
                            entry.path().display()
                        )),
                    });
                    continue;
                }
            };
            if metadata.file_type().is_symlink() || is_reparse_point(&metadata) {
                continue;
            }
            if metadata.is_dir() {
                stack.push((entry.path(), relative));
            } else if metadata.is_file() {
                if !is_included(&relative, &filters.include) {
                    continue;
                }
                let size = metadata.len();
                if size > output.largest_file {
                    output.largest_file = size;
                }
                output.bytes = output.bytes.saturating_add(size);
                output.file_count += 1;
                output.files.push(WalkedFile {
                    relative,
                    absolute: entry.path(),
                });
            }
        }
    }

    output
        .files
        .sort_by(|left, right| left.relative.cmp(&right.relative));
    Ok(output)
}

#[cfg(windows)]
fn is_reparse_point(metadata: &fs::Metadata) -> bool {
    use std::os::windows::fs::MetadataExt;
    const FILE_ATTRIBUTE_REPARSE_POINT: u32 = 0x400;
    metadata.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0
}

#[cfg(not(windows))]
fn is_reparse_point(_metadata: &fs::Metadata) -> bool {
    false
}

fn join_relative(directory: &str, name: &str) -> String {
    if directory.is_empty() {
        name.to_string()
    } else {
        format!("{directory}/{name}")
    }
}

/// Names every item skips regardless of its own filters.
fn is_globally_skipped(name: &str) -> bool {
    let name = name.to_lowercase();
    name == "scoopcurrent"
        || name == "scoopglobalcurrent"
        || name.ends_with(".tmp")
        || name.contains(".bak-")
        || name.ends_with("-wal")
        || name.ends_with("-shm")
}

fn is_included(relative: &str, includes: &[String]) -> bool {
    includes.is_empty()
        || includes
            .iter()
            .any(|pattern| path_matches(pattern, relative))
}

fn is_excluded(relative: &str, excludes: &[String]) -> bool {
    excludes
        .iter()
        .any(|pattern| path_matches(pattern, relative))
}

/// Match a `/`-separated relative path against a pattern. `*` matches within a
/// segment, `?` one character, and a `**` segment matches any number of
/// segments. The comparison is case-insensitive.
fn path_matches(pattern: &str, path: &str) -> bool {
    let pattern: Vec<&str> = pattern.split('/').filter(|part| !part.is_empty()).collect();
    let path: Vec<&str> = path.split('/').filter(|part| !part.is_empty()).collect();
    match_segments(&pattern, &path)
}

fn match_segments(pattern: &[&str], path: &[&str]) -> bool {
    match pattern.split_first() {
        None => path.is_empty(),
        Some((&"**", rest)) => {
            if match_segments(rest, path) {
                return true;
            }
            if path.is_empty() {
                false
            } else {
                match_segments(pattern, &path[1..])
            }
        }
        Some((segment, rest)) => match path.split_first() {
            Some((first, tail)) => segment_matches(segment, first) && match_segments(rest, tail),
            None => false,
        },
    }
}

fn segment_matches(pattern: &str, value: &str) -> bool {
    let pattern: Vec<char> = pattern.to_lowercase().chars().collect();
    let value: Vec<char> = value.to_lowercase().chars().collect();
    wildcard_match(&pattern, &value)
}

fn wildcard_match(pattern: &[char], value: &[char]) -> bool {
    let (mut pi, mut vi) = (0_usize, 0_usize);
    let mut star: Option<usize> = None;
    let mut star_value = 0_usize;
    while vi < value.len() {
        if pi < pattern.len() && (pattern[pi] == '?' || pattern[pi] == value[vi]) {
            pi += 1;
            vi += 1;
        } else if pi < pattern.len() && pattern[pi] == '*' {
            star = Some(pi);
            pi += 1;
            star_value = vi;
        } else if let Some(star_index) = star {
            pi = star_index + 1;
            star_value += 1;
            vi = star_value;
        } else {
            return false;
        }
    }
    while pi < pattern.len() && pattern[pi] == '*' {
        pi += 1;
    }
    pi == pattern.len()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn glob_patterns_match_relative_paths() {
        assert!(path_matches("config.json", "config.json"));
        assert!(!path_matches("config.json", "sub/config.json"));
        assert!(path_matches("*.tmp", "cache.tmp"));
        assert!(path_matches("forks/**", "forks/a.json"));
        assert!(path_matches("forks/**", "forks/2026/a.json"));
        assert!(!path_matches("forks/**", "other/a.json"));
        assert!(path_matches(
            "wingharness-*/**",
            "wingharness-notes/data.json"
        ));
        assert!(path_matches(
            "git-credential-*.bat",
            "git-credential-foo.bat"
        ));
    }

    #[test]
    fn global_skips_cover_sidecars_and_temporary_files() {
        assert!(is_globally_skipped("downloads.db-wal"));
        assert!(is_globally_skipped("downloads.db-shm"));
        assert!(is_globally_skipped("settings.json.tmp"));
        assert!(is_globally_skipped("history.json.bak-1712"));
        assert!(is_globally_skipped("ScoopCurrent"));
        assert!(!is_globally_skipped("notes.md"));
    }
}
