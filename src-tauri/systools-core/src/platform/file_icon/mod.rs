//! Native application icon resolution with a PNG disk cache.

mod cache;
mod windows;

use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;

use base64::engine::general_purpose::STANDARD as BASE64;
use base64::Engine as _;

use crate::applications::models::ApplicationIcon;

/// Bounds one IPC batch; the UI renders far fewer rows per viewport.
const MAX_REQUESTS: usize = 200;
const CACHE_SCHEMA: &[u8] = b"systools-file-icon-v1";

/// Loads icons for application executable paths.
///
/// Only paths that resolve to an icon are returned; callers fall back to an
/// initial block for everything else.
pub(crate) fn load_application_icons(paths: &[String], cache_root: &Path) -> Vec<ApplicationIcon> {
    let cache = cache::IconCache::new(cache_root);
    let mut seen = HashSet::new();
    let mut unique = Vec::new();
    for path in paths.iter().take(MAX_REQUESTS) {
        let path_buf = PathBuf::from(path);
        if !path_buf.is_absolute() || !seen.insert(path.clone()) {
            continue;
        }
        unique.push((path.clone(), path_buf));
    }

    let mut resolved = HashMap::new();
    let mut misses = Vec::new();
    for (index, (_, path)) in unique.iter().enumerate() {
        let key = cache_key(path, "application");
        match cache.lookup(&key) {
            Some(png) => {
                resolved.insert(index, png);
            }
            None => misses.push((index, path.clone(), key)),
        }
    }

    if !misses.is_empty() {
        let paths = misses
            .iter()
            .map(|(_, path, _)| path.clone())
            .collect::<Vec<_>>();
        let pngs = windows::extract_icons_png(&paths);
        for ((index, _, key), png) in misses.into_iter().zip(pngs) {
            if let Some(png) = png {
                cache.store(&key, &png);
                resolved.insert(index, png);
            }
        }
    }

    unique
        .into_iter()
        .enumerate()
        .filter_map(|(index, (path, _))| {
            resolved.get(&index).map(|png| ApplicationIcon {
                path,
                data_url: data_url(png),
            })
        })
        .collect()
}

/// Cache identity of one source path.
///
/// Order is fixed: normalized source path, modification time, size, then mode.
fn cache_key(path: &Path, mode: &str) -> String {
    let mut hasher = blake3::Hasher::new();
    hasher.update(CACHE_SCHEMA);
    hasher.update(normalize_source_path(path).as_bytes());
    if let Ok(metadata) = fs::metadata(path) {
        if let Ok(modified) = metadata.modified() {
            if let Ok(duration) = modified.duration_since(UNIX_EPOCH) {
                hasher.update(&duration.as_secs().to_le_bytes());
                hasher.update(&duration.subsec_nanos().to_le_bytes());
            }
        }
        hasher.update(&metadata.len().to_le_bytes());
    }
    hasher.update(mode.as_bytes());
    hasher.finalize().to_hex().to_string()
}

fn normalize_source_path(path: &Path) -> String {
    let text = path.to_string_lossy().replace('/', "\\");
    let text = text.trim_end_matches('\\');
    let text = text.strip_prefix(r"\\?\").unwrap_or(text);
    if text.is_empty() {
        "\\".to_string()
    } else {
        text.to_ascii_lowercase()
    }
}

fn data_url(png: &[u8]) -> String {
    format!("data:image/png;base64,{}", BASE64.encode(png))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn source_paths_are_normalized_case_and_separator_insensitively() {
        assert_eq!(
            normalize_source_path(Path::new(r"C:\Program Files\App.EXE")),
            normalize_source_path(Path::new("c:/program files/app.exe"))
        );
        assert_eq!(
            normalize_source_path(Path::new(r"\\?\C:\Folder")),
            r"c:\folder"
        );
    }

    #[test]
    fn cache_keys_change_with_content_and_mode() {
        let root = std::env::temp_dir().join(format!(
            "systools-icon-key-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .map(|value| value.as_nanos())
                .unwrap_or_default()
        ));
        fs::create_dir_all(&root).expect("fixture root must be created");
        let file = root.join("fixture.bin");
        fs::write(&file, b"first").expect("fixture must be written");

        let first = cache_key(&file, "automatic");
        assert_eq!(first, cache_key(&file, "automatic"));
        assert_ne!(first, cache_key(&file, "path"));

        fs::write(&file, b"second-and-longer").expect("fixture must change");
        assert_ne!(first, cache_key(&file, "automatic"));
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn application_icons_ignore_relative_paths() {
        let cache_root = std::env::temp_dir().join(format!(
            "systools-app-icon-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .map(|value| value.as_nanos())
                .unwrap_or_default()
        ));
        let icons = load_application_icons(&["relative.exe".to_string()], &cache_root);
        assert!(icons.is_empty());
        let _ = fs::remove_dir_all(cache_root);
    }
}
