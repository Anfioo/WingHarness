//! Windows Terminal package resources. The WindowsApps parent is normally not
//! enumerable, even when the current user can read the installed package.

use std::path::{Path, PathBuf};

pub(super) const TERMINAL_LOGO: &str = "ms-appx:///Images/Square44x44Logo.png";
const PROFILE_PREFIX: &str = "ms-appx:///ProfileIcons/";

/// Only accept a single PNG name, never a path supplied by a profile.
fn resource(icon: &str) -> Option<(&'static str, String)> {
    if icon.eq_ignore_ascii_case(TERMINAL_LOGO) {
        return Some(("Images", "Square44x44Logo.png".into()));
    }
    if !icon
        .get(..PROFILE_PREFIX.len())?
        .eq_ignore_ascii_case(PROFILE_PREFIX)
    {
        return None;
    }
    let name = icon[PROFILE_PREFIX.len()..]
        .to_ascii_lowercase()
        .replace("%7b", "{")
        .replace("%7d", "}");
    let stem = name.strip_suffix(".png")?;
    if stem.is_empty()
        || stem.starts_with('.')
        || stem.contains("..")
        || !stem
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"-_.{}".contains(&b))
    {
        return None;
    }
    Some(("ProfileIcons", name))
}

#[cfg(any(windows, test))]
fn find_png(directory: &Path, name: &str) -> Option<PathBuf> {
    let exact = directory.join(name);
    if exact.is_file() {
        return Some(exact);
    }
    let stem = name.strip_suffix(".png")?;
    let base = stem.split_once(".scale-").map_or(stem, |(base, _)| base);
    [200, 150, 125, 100, 400]
        .into_iter()
        .map(|scale| directory.join(format!("{base}.scale-{scale}.png")))
        .find(|path| path.is_file())
}

#[cfg(windows)]
fn installed_png(folder: &str, name: &str) -> Option<PathBuf> {
    use windows::core::HSTRING;
    use windows::Management::Deployment::{PackageManager, PackageTypes};

    let manager = PackageManager::new().ok()?;
    for family in [
        "Microsoft.WindowsTerminal_8wekyb3d8bbwe",
        "Microsoft.WindowsTerminalPreview_8wekyb3d8bbwe",
    ] {
        // An empty SID restricts the query to the current user's registrations.
        let Ok(packages) = manager.FindPackagesByUserSecurityIdPackageFamilyNameWithPackageTypes(
            &HSTRING::new(),
            &HSTRING::from(family),
            PackageTypes::Main,
        ) else {
            continue;
        };
        for package in packages {
            let Ok(root) = package
                .InstalledPath()
                .or_else(|_| package.InstalledLocation()?.Path())
            else {
                continue;
            };
            if let Some(path) = find_png(&Path::new(&root.to_os_string()).join(folder), name) {
                return Some(path);
            }
        }
    }
    None
}

#[cfg(not(windows))]
fn installed_png(_folder: &str, _name: &str) -> Option<PathBuf> {
    None
}

pub(super) fn resolve(icon: &str) -> Option<String> {
    let (folder, name) = resource(icon.trim())?;
    installed_png(folder, &name).map(|path| path.display().to_string())
}

/// Imports store a local path when possible. Retain explicit URIs if the
/// package is absent so the same profile can still work on another machine.
pub(super) fn imported(icon: &str, guid: &str, vs_icon: Option<&str>) -> String {
    if !icon.trim().is_empty() {
        return resolve(icon).unwrap_or_else(|| icon.to_string());
    }
    if let Some(name) = vs_icon {
        let uri = format!("{PROFILE_PREFIX}{name}.png");
        return resolve(&uri).unwrap_or(uri);
    }
    // Built-in profiles (PowerShell, cmd, etc.) often specify only their GUID.
    let guid = guid.trim().trim_matches(['{', '}']);
    if guid.is_empty() {
        return String::new();
    }
    resolve(&format!("{PROFILE_PREFIX}{{{guid}}}.png")).unwrap_or_default()
}

/// A stored local path can outlive the versioned package it came from.
pub(super) fn updated_package_icon(path: &Path) -> Option<String> {
    let folder = path.parent()?;
    let package = folder.parent()?.file_name()?.to_str()?.to_ascii_lowercase();
    if !folder.file_name()?.eq_ignore_ascii_case("ProfileIcons")
        || !package.ends_with("_8wekyb3d8bbwe")
        || !(package.starts_with("microsoft.windowsterminal_")
            || package.starts_with("microsoft.windowsterminalpreview_"))
    {
        return None;
    }
    resolve(&format!("{PROFILE_PREFIX}{}", path.file_name()?.to_str()?))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn accepts_profile_png_names_but_not_paths_or_streams() {
        assert_eq!(
            resource("ms-appx:///ProfileIcons/%7B61c54bbd-c2c6-5271-96e7-009a87ff44bf%7D.png"),
            Some((
                "ProfileIcons",
                "{61c54bbd-c2c6-5271-96e7-009a87ff44bf}.png".into()
            ))
        );
        for name in [
            "../x.png",
            "..\\x.png",
            "x/y.png",
            "a:b.png",
            "%2f.png",
            "x.svg",
            ".png",
        ] {
            assert!(resource(&format!("{PROFILE_PREFIX}{name}")).is_none());
        }
        assert!(resource("ms-appx:///Images/other.png").is_none());
        assert!(resource("ms-appx://another-package/ProfileIcons/pwsh.png").is_none());
    }

    #[test]
    fn exact_then_scaled_files_and_explicit_overrides() {
        let scratch = tempfile::tempdir().unwrap();
        let root = scratch.path();
        let small = root.join("vs-cmd.scale-100.png");
        let large = root.join("vs-cmd.scale-200.png");
        let plain = root.join("vs-cmd.png");
        std::fs::write(&small, []).unwrap();
        assert_eq!(find_png(root, "vs-cmd.png"), Some(small.clone()));
        std::fs::write(&large, []).unwrap();
        assert_eq!(find_png(root, "vs-cmd.png"), Some(large));
        assert_eq!(find_png(root, "vs-cmd.scale-100.png"), Some(small));
        std::fs::write(&plain, []).unwrap();
        assert_eq!(find_png(root, "vs-cmd.png"), Some(plain));
        assert_eq!(imported("🚀", "", Some("vs-cmd")), "🚀");
        assert_eq!(imported("custom.png", "", Some("vs-cmd")), "custom.png");
    }
}
