use std::{
    fs, io,
    path::{Component, Path, PathBuf, Prefix},
    process::Command,
};
use windows::{
    core::GUID,
    Win32::{
        System::Com::CoTaskMemFree,
        UI::Shell::{
            FOLDERID_Profile, FOLDERID_RoamingAppData, FOLDERID_System, SHGetKnownFolderPath,
            KF_FLAG_DEFAULT,
        },
    },
};

use super::Package;
use crate::applications::contracts::{ApplicationInventorySource as Source, Cancellation};

// Both providers use Windows known folders, never PATH or a caller-supplied executable.
pub(super) fn known_folder(id: GUID) -> Result<PathBuf, String> {
    let raw = unsafe { SHGetKnownFolderPath(&id, KF_FLAG_DEFAULT, None) }
        .map_err(|e| format!("Known folder lookup failed: {}", e.code().0))?;
    let value = unsafe { raw.to_string() };
    unsafe { CoTaskMemFree(Some(raw.0.cast())) };
    let path = PathBuf::from(value.map_err(|_| "Invalid known folder path")?);
    if !path.is_absolute()
        || !matches!(path.components().next(), Some(Component::Prefix(p)) if matches!(p.kind(), Prefix::Disk(_)))
    {
        return Err("Expected a local Windows known folder".into());
    }
    Ok(path)
}

pub(super) fn check(cancel: &Cancellation) -> Result<(), String> {
    if cancel.is_cancelled() {
        return Err("Package discovery cancelled".into());
    }
    Ok(())
}

pub(super) fn io_error(e: io::Error) -> String {
    format!("Package inventory I/O failure: {:?}", e.kind())
}

pub(super) fn present(path: &Path) -> Result<bool, String> {
    match fs::symlink_metadata(path) {
        Ok(_) => Ok(true),
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(false),
        Err(e) => Err(io_error(e)),
    }
}

// The project link and Scoop's current junctions are intentional. All other
// children must resolve exactly where expected, not merely share a path prefix.
pub(super) fn exact(path: &Path, directory: bool) -> Result<(), String> {
    let meta = fs::metadata(path).map_err(io_error)?;
    let expected_type = if directory {
        meta.is_dir()
    } else {
        meta.is_file()
    };
    let resolved = fs::canonicalize(path).map_err(io_error)?;
    if !expected_type
        || !resolved
            .as_os_str()
            .as_encoded_bytes()
            .eq_ignore_ascii_case(path.as_os_str().as_encoded_bytes())
    {
        return Err("Unexpected package path or type".into());
    }
    Ok(())
}

pub(super) fn metadata_text(path: &Path) -> Result<String, String> {
    use io::Read;
    exact(path, false)?;
    let mut text = String::new();
    const MAX: u64 = 2 * 1024 * 1024;
    fs::File::open(path)
        .map_err(io_error)?
        .take(MAX + 1)
        .read_to_string(&mut text)
        .map_err(io_error)?;
    if text.len() > MAX as usize {
        return Err("Package metadata too large".into());
    }
    Ok(text)
}

pub(super) fn valid_id(id: &str) -> bool {
    id.len() <= 128
        && id.as_bytes().first().is_some_and(u8::is_ascii_alphanumeric)
        && !id.ends_with('.')
        && !id.contains("..")
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"._-".contains(&b))
        && !id.eq_ignore_ascii_case("all")
}

fn roots() -> Result<[PathBuf; 2], String> {
    let app = if cfg!(debug_assertions) {
        "com.anfioo.wingharness.dev"
    } else {
        "com.anfioo.wingharness"
    };
    Ok([
        known_folder(FOLDERID_RoamingAppData)?
            .join(app)
            .join("ScoopCurrent"),
        known_folder(FOLDERID_Profile)?.join("scoop"),
    ])
}

fn current(dir: &Path) -> Result<PathBuf, String> {
    exact(dir, true)?;
    let target = fs::canonicalize(dir.join("current")).map_err(io_error)?;
    if target.parent() != Some(dir) {
        return Err("Scoop current escapes its app directory".into());
    }
    Ok(target)
}

fn installation(link: &Path) -> Result<Option<(PathBuf, PathBuf)>, String> {
    if !present(link)? {
        return Ok(None);
    }
    let root = fs::canonicalize(link).map_err(io_error)?;
    if !matches!(root.components().next(), Some(Component::Prefix(p)) if matches!(p.kind(), Prefix::VerbatimDisk(_) | Prefix::Disk(_)))
        || root.parent().is_none()
    {
        return Err("Invalid Scoop installation root".into());
    }
    let apps = root.join("apps");
    if !present(&apps)? {
        return Ok(None);
    }
    exact(&apps, true)?;
    let manager = current(&apps.join("scoop"))?.join(r"bin\scoop.ps1");
    exact(&manager, false)?;
    Ok(Some((apps, manager)))
}

fn json(path: &Path) -> Result<serde_json::Value, String> {
    let text = metadata_text(path)?;
    serde_json::from_str(text.trim_start_matches('\u{feff}'))
        .map_err(|_| "Invalid Scoop JSON".into())
}

fn read_package(apps: &Path, manager: &Path, id: &str) -> Result<Package, String> {
    if !valid_id(id) || id.eq_ignore_ascii_case("scoop") {
        return Err("Unsafe Scoop package ID".into());
    }
    let root = apps.join(id);
    let active = current(&root)?;
    if !json(&active.join("install.json"))?.is_object() {
        return Err("Invalid Scoop installation record".into());
    }
    let manifest = json(&active.join("manifest.json"))?;
    let version = manifest["version"]
        .as_str()
        .filter(|v| !v.trim().is_empty() && v.len() <= 256 && !v.chars().any(char::is_control))
        .ok_or("Invalid Scoop version")?;
    Ok(Package {
        source: Source::Scoop,
        id: id.into(),
        name: id.into(),
        version: Some(version.into()),
        root,
        manager: manager.into(),
    })
}

fn scan(links: &[PathBuf], cancel: &Cancellation) -> Result<Vec<Package>, String> {
    let mut packages = Vec::new();
    let mut seen = std::collections::HashSet::new();
    for link in links {
        check(cancel)?;
        let Some((apps, manager)) = installation(link)? else {
            continue;
        };
        if !seen.insert(apps.clone()) {
            continue;
        }
        for entry in fs::read_dir(&apps).map_err(io_error)? {
            check(cancel)?;
            let entry = entry.map_err(io_error)?;
            if entry.file_type().map_err(io_error)?.is_file() {
                continue;
            }
            let id = entry
                .file_name()
                .into_string()
                .map_err(|_| "Invalid Scoop directory name")?;
            if !id.eq_ignore_ascii_case("scoop") {
                packages.push(read_package(&apps, &manager, &id)?);
            }
        }
    }
    check(cancel)?;
    Ok(packages)
}

pub(super) fn discover(cancel: &Cancellation) -> Result<Vec<Package>, String> {
    check(cancel)?;
    scan(&roots()?, cancel)
}

fn command(link: &Path, system: &Path, package: &Package) -> Result<Command, String> {
    let (apps, manager) = installation(link)?.ok_or("Scoop is unavailable")?;
    if &read_package(&apps, &manager, &package.id)? != package {
        return Err("Scoop package changed".into());
    }
    let mut cmd = Command::new(system.join(r"WindowsPowerShell\v1.0\powershell.exe"));
    // Windows PowerShell 5.1 expects a normal DOS path, not a verbatim path.
    cmd.current_dir(link)
        .env("SCOOP", link)
        .args(["-NoLogo", "-NoProfile", "-NonInteractive", "-File"])
        .arg(link.join(r"apps\scoop\current\bin\scoop.ps1"))
        .args(["uninstall", &package.id]);
    Ok(cmd)
}

pub(super) fn launch(package: &Package) -> Result<(), String> {
    for link in roots()? {
        if let Some((_, manager)) = installation(&link)? {
            if manager == package.manager {
                return command(&link, &known_folder(FOLDERID_System)?, package)?
                    .spawn()
                    .map(|_| ())
                    .map_err(|e| format!("Scoop launch failed: {:?}", e.kind()));
            }
        }
    }
    Err("Unknown Scoop installation".into())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn isolated_install_and_exact_argv() {
        let tmp = tempfile::tempdir().unwrap();
        let link = tmp.path().join("Scoop Current");
        let links = [link.clone()];
        let cancel = Cancellation::new();
        assert!(scan(&links, &cancel).unwrap().is_empty());
        let bin = link.join(r"apps\scoop\current\bin");
        fs::create_dir_all(&bin).unwrap();
        fs::write(bin.join("scoop.ps1"), "").unwrap();
        let active = link.join(r"apps\foo.bar-1\current");
        fs::create_dir_all(&active).unwrap();
        fs::write(active.join("manifest.json"), r#"{"version":"1.0"}"#).unwrap();
        assert!(scan(&links, &cancel).is_err());
        fs::write(active.join("install.json"), "{}").unwrap();
        let mut package = scan(&links, &cancel).unwrap().pop().unwrap();
        let cmd = command(&link, tmp.path(), &package).unwrap();
        let args: Vec<_> = cmd.get_args().map(|a| a.to_str().unwrap()).collect();
        assert_eq!(
            &args[..4],
            &["-NoLogo", "-NoProfile", "-NonInteractive", "-File"]
        );
        assert_eq!(&args[5..], &["uninstall", "foo.bar-1"]);
        for id in ["-g", "*", "../foo", "SCOOP", "a;b", "a b", "foo@1"] {
            package.id = id.into();
            assert!(command(&link, tmp.path(), &package).is_err());
        }
        cancel.cancel();
        assert!(scan(&links, &cancel).is_err());
    }
}
