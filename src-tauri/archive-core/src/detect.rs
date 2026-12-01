//! 7-Zip detection and version parsing.
//!
//! The probe is read-only: it never writes the settings file, so the page can
//! call it at any time. The resolution order is the configured path, `PATH`,
//! the registry and finally the common install folders. A missing or too-old
//! binary is still a successful probe: the status carries `minimum_ok == false`
//! so the page can explain why extraction will not start. Only a task start
//! turns that into `tool-missing` / `tool-unavailable`.

use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

use crate::error::ArchiveResult;
use crate::models::{ArchiveToolSource, ArchiveToolStatus};

/// `CREATE_NO_WINDOW`: the version probe must never flash a console.
#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

/// The oldest accepted 7-Zip, encoded as major * 100 + minor (18.00).
const MINIMUM_VERSION: u32 = 1800;

/// Probe the local 7-Zip. `configured` is the settings override, if any.
pub fn detect(configured: Option<&str>) -> ArchiveResult<ArchiveToolStatus> {
    let candidate = resolve(
        configured,
        &path_lookup,
        &registry_lookup,
        &common_candidates(),
    );
    Ok(status_for(candidate, &probe_version))
}

/// Extract the version from `7z i` output, e.g. `7-Zip 24.09 (x64)` -> `24.09`.
pub fn parse_version(output: &str) -> Option<String> {
    for line in output.lines() {
        let line = line.trim_start_matches('\u{feff}').trim();
        let Some(rest) = line.strip_prefix("7-Zip ") else {
            continue;
        };
        for token in rest.split_whitespace() {
            let candidate = token.trim_end_matches(|c: char| !c.is_ascii_digit() && c != '.');
            let numeric = !candidate.is_empty()
                && candidate.starts_with(|c: char| c.is_ascii_digit())
                && candidate
                    .chars()
                    .all(|c| c.is_ascii_digit() || c == '.');
            if numeric {
                return Some(candidate.to_string());
            }
        }
    }
    None
}

/// The minimum version the engine accepts (7-Zip 18).
pub fn minimum_version_ok(version: &str) -> bool {
    let mut parts = version.trim().split('.');
    let Some(major) = parts.next().and_then(|part| part.trim().parse::<u32>().ok()) else {
        return false;
    };
    let minor = parts
        .next()
        .and_then(|part| part.trim().parse::<u32>().ok())
        .unwrap_or(0);
    major.saturating_mul(100).saturating_add(minor) >= MINIMUM_VERSION
}

/// The first hit in priority order, with the source that produced it.
fn resolve(
    configured: Option<&str>,
    path_lookup: &dyn Fn() -> Option<PathBuf>,
    registry_lookup: &dyn Fn() -> Option<PathBuf>,
    common_paths: &[PathBuf],
) -> Option<(PathBuf, ArchiveToolSource)> {
    if let Some(candidate) = configured.and_then(configured_candidate) {
        return Some((candidate, ArchiveToolSource::Configured));
    }
    if let Some(candidate) = path_lookup() {
        return Some((candidate, ArchiveToolSource::Path));
    }
    if let Some(candidate) = registry_lookup() {
        return Some((candidate, ArchiveToolSource::Registry));
    }
    common_paths
        .iter()
        .find(|path| path.is_file())
        .cloned()
        .map(|path| (path, ArchiveToolSource::Common))
}

/// Accept a full executable path, an install folder or a bare command name.
fn configured_candidate(value: &str) -> Option<PathBuf> {
    let trimmed = value.trim().trim_matches('"');
    if trimmed.is_empty() {
        return None;
    }
    let path = PathBuf::from(trimmed);
    if path.is_dir() {
        return Some(path.join("7z.exe"));
    }
    Some(path)
}

fn status_for(
    candidate: Option<(PathBuf, ArchiveToolSource)>,
    probe: &dyn Fn(&Path) -> Option<String>,
) -> ArchiveToolStatus {
    let Some((path, source)) = candidate else {
        return ArchiveToolStatus {
            path: None,
            version: None,
            source: None,
            minimum_ok: false,
        };
    };
    let version = probe(&path);
    let minimum_ok = version.as_deref().map(minimum_version_ok).unwrap_or(false);
    ArchiveToolStatus {
        path: Some(path.to_string_lossy().into_owned()),
        version,
        source: Some(source),
        minimum_ok,
    }
}

fn path_lookup() -> Option<PathBuf> {
    which::which("7z").ok()
}

#[cfg(windows)]
fn registry_lookup() -> Option<PathBuf> {
    use windows_registry::{CURRENT_USER, LOCAL_MACHINE};

    let keys = [
        (LOCAL_MACHINE, "SOFTWARE\\7-Zip"),
        (LOCAL_MACHINE, "SOFTWARE\\WOW6432Node\\7-Zip"),
        (CURRENT_USER, "SOFTWARE\\7-Zip"),
    ];
    keys.iter().find_map(|(root, key_path)| {
        let key = root.open(*key_path).ok()?;
        let folder = key.get_string("Path").ok()?;
        let exe = Path::new(folder.trim()).join("7z.exe");
        exe.is_file().then_some(exe)
    })
}

#[cfg(not(windows))]
fn registry_lookup() -> Option<PathBuf> {
    None
}

fn common_candidates() -> Vec<PathBuf> {
    let mut paths = vec![
        PathBuf::from(r"C:\Program Files\7-Zip\7z.exe"),
        PathBuf::from(r"C:\Program Files (x86)\7-Zip\7z.exe"),
    ];
    if let Ok(local_app_data) = std::env::var("LOCALAPPDATA") {
        paths.push(Path::new(&local_app_data).join(r"Programs\7-Zip\7z.exe"));
    }
    if let Ok(user_profile) = std::env::var("USERPROFILE") {
        paths.push(Path::new(&user_profile).join(r"scoop\shims\7z.exe"));
    }
    paths
}

/// Run `7z i` with a hidden window and parse the banner.
fn probe_version(exe: &Path) -> Option<String> {
    let mut command = Command::new(exe);
    command
        .arg("i")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(CREATE_NO_WINDOW);
    }
    let output = command.output().ok()?;
    let stdout = String::from_utf8_lossy(&output.stdout);
    parse_version(&stdout).or_else(|| {
        let stderr = String::from_utf8_lossy(&output.stderr);
        parse_version(&stderr)
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_the_version_from_the_banner() {
        let output =
            "7-Zip 24.09 (x64) : Copyright (c) 1999-2024 Igor Pavlov : 2024-11-29\n\nMore text";
        assert_eq!(parse_version(output), Some("24.09".to_string()));
    }

    #[test]
    fn parses_a_fork_banner() {
        assert_eq!(
            parse_version("7-Zip ZS 21.03 (x64) : Copyright"),
            Some("21.03".to_string())
        );
    }

    #[test]
    fn ignores_output_without_a_banner() {
        assert_eq!(parse_version(""), None);
        assert_eq!(parse_version("Everything is Ok"), None);
        assert_eq!(parse_version("7-Zip"), None);
    }

    #[test]
    fn accepts_versions_at_or_above_the_minimum() {
        assert!(minimum_version_ok("18.00"));
        assert!(minimum_version_ok("18"));
        assert!(minimum_version_ok("24.09"));
        assert!(minimum_version_ok("24.09.1"));
    }

    #[test]
    fn rejects_older_or_invalid_versions() {
        assert!(!minimum_version_ok("17.99"));
        assert!(!minimum_version_ok("9.20"));
        assert!(!minimum_version_ok(""));
        assert!(!minimum_version_ok("newest"));
    }

    #[test]
    fn a_configured_path_has_priority() {
        let configured = Some("D:\\Tools\\7z.exe");
        let path = || Some(PathBuf::from("C:\\path\\7z.exe"));
        let registry = || Some(PathBuf::from("C:\\registry\\7z.exe"));
        let common = vec![PathBuf::from("C:\\common\\7z.exe")];

        let (resolved, source) = resolve(configured, &path, &registry, &common).unwrap();
        assert_eq!(resolved, PathBuf::from("D:\\Tools\\7z.exe"));
        assert_eq!(source, ArchiveToolSource::Configured);
    }

    #[test]
    fn a_path_hit_wins_over_the_registry_and_common_folders() {
        let path = || Some(PathBuf::from("C:\\path\\7z.exe"));
        let registry = || Some(PathBuf::from("C:\\registry\\7z.exe"));
        let common = vec![PathBuf::from("C:\\common\\7z.exe")];

        let (resolved, source) = resolve(None, &path, &registry, &common).unwrap();
        assert_eq!(resolved, PathBuf::from("C:\\path\\7z.exe"));
        assert_eq!(source, ArchiveToolSource::Path);
    }

    #[test]
    fn the_registry_wins_over_common_folders() {
        let path = || None;
        let registry = || Some(PathBuf::from("C:\\registry\\7z.exe"));
        let common = vec![PathBuf::from("C:\\common\\7z.exe")];

        let (resolved, source) = resolve(None, &path, &registry, &common).unwrap();
        assert_eq!(resolved, PathBuf::from("C:\\registry\\7z.exe"));
        assert_eq!(source, ArchiveToolSource::Registry);
    }

    #[test]
    fn a_common_folder_must_exist() {
        let dir = std::env::temp_dir().join(format!("archive-detect-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let exe = dir.join("7z.exe");
        std::fs::write(&exe, b"").unwrap();
        let path = || None;
        let registry = || None;
        let common = vec![exe.clone()];

        let (resolved, source) = resolve(None, &path, &registry, &common).unwrap();
        assert_eq!(resolved, exe);
        assert_eq!(source, ArchiveToolSource::Common);

        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn a_missing_tool_is_still_a_successful_probe() {
        let status = status_for(None, &|_: &Path| Some("24.09".to_string()));
        assert!(status.path.is_none());
        assert!(status.version.is_none());
        assert!(status.source.is_none());
        assert!(!status.minimum_ok);
    }

    #[test]
    fn a_too_old_tool_reports_minimum_ok_false() {
        let candidate = Some((
            PathBuf::from("C:\\7-Zip\\7z.exe"),
            ArchiveToolSource::Common,
        ));

        let status = status_for(candidate, &|_: &Path| Some("17.01".to_string()));
        assert_eq!(status.path.as_deref(), Some("C:\\7-Zip\\7z.exe"));
        assert_eq!(status.version.as_deref(), Some("17.01"));
        assert_eq!(status.source, Some(ArchiveToolSource::Common));
        assert!(!status.minimum_ok);
    }

    #[test]
    fn an_unrunnable_tool_still_returns_a_status() {
        let candidate = Some((
            PathBuf::from("C:\\gone\\7z.exe"),
            ArchiveToolSource::Configured,
        ));

        let status = status_for(candidate, &|_: &Path| None);
        assert_eq!(status.path.as_deref(), Some("C:\\gone\\7z.exe"));
        assert!(status.version.is_none());
        assert!(!status.minimum_ok);
    }
}
