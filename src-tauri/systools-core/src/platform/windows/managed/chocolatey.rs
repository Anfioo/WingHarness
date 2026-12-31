use std::{
    fs,
    path::{Path, PathBuf},
    process::Command,
};
use windows::Win32::UI::Shell::FOLDERID_ProgramData;

use super::{
    scoop::{check, exact, io_error, known_folder, metadata_text, present, valid_id},
    Package,
};
use crate::applications::contracts::{ApplicationInventorySource as Source, Cancellation};

fn standard_root() -> Result<PathBuf, String> {
    Ok(known_folder(FOLDERID_ProgramData)?.join("chocolatey"))
}

fn installation(root: &Path) -> Result<Option<PathBuf>, String> {
    if !present(root)? {
        return Ok(None);
    }
    let meta = fs::symlink_metadata(root).map_err(io_error)?;
    use std::os::windows::fs::MetadataExt;
    if !meta.is_dir()
        || meta.file_attributes()
            & windows_sys::Win32::Storage::FileSystem::FILE_ATTRIBUTE_REPARSE_POINT
            != 0
    {
        return Err("Invalid Chocolatey root".into());
    }
    let root = fs::canonicalize(root).map_err(io_error)?;
    let manager = root.join(r"bin\choco.exe");
    let lib = root.join("lib");
    if !present(&manager)? && !present(&lib)? {
        return Ok(None);
    }
    exact(&manager, false)?;
    exact(&lib, true)?;
    Ok(Some(root))
}

// Accept only the simple identity fields of an installed NuGet manifest. Never
// use the title, dependency IDs, XML entities or embedded markup as identity.
fn identity(text: &str) -> Result<(&str, &str), String> {
    let invalid = "Unsupported Chocolatey package metadata";
    let mut text = text.trim_start_matches('\u{feff}').trim();
    if let Some(xml) = text.strip_prefix("<?xml ") {
        text = xml.split_once("?>").ok_or(invalid)?.1.trim_start();
    }
    for tag in ["package", "metadata"] {
        let (open, rest) = text.split_once('>').ok_or(invalid)?;
        let name = open.strip_prefix('<').ok_or(invalid)?;
        if name.split_whitespace().next() != Some(tag) || name.contains('<') || name.ends_with('/')
        {
            return Err(invalid.into());
        }
        text = rest.trim_start();
    }
    let text = text
        .strip_suffix("</package>")
        .ok_or(invalid)?
        .trim_end()
        .strip_suffix("</metadata>")
        .ok_or(invalid)?;
    let mut id = None;
    let mut version = None;
    let mut rest = text;
    while id.is_none() || version.is_none() {
        rest = rest.trim_start();
        if let Some(comment) = rest.strip_prefix("<!--") {
            rest = comment.split_once("-->").ok_or(invalid)?.1;
            continue;
        }
        let (tag, body) = rest
            .strip_prefix('<')
            .ok_or(invalid)?
            .split_once('>')
            .ok_or(invalid)?;
        if tag.is_empty() || !tag.bytes().all(|b| b.is_ascii_alphanumeric()) {
            return Err(invalid.into());
        }
        let (value, after) = body.split_once(&format!("</{tag}>")).ok_or(invalid)?;
        if value.contains('<') {
            return Err(invalid.into());
        }
        match tag {
            "id" if id.is_none() => id = Some(value.trim()),
            "version" if version.is_none() => version = Some(value.trim()),
            "id" | "version" => return Err(invalid.into()),
            _ => (),
        }
        rest = after;
    }
    let id = id.ok_or(invalid)?;
    let version = version.ok_or(invalid)?;
    if rest.contains("<id>")
        || rest.contains("<version>")
        || !valid_id(id)
        || id.eq_ignore_ascii_case("chocolatey")
        || !version.as_bytes().first().is_some_and(u8::is_ascii_digit)
        || version.len() > 128
        || !version
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b".+-".contains(&b))
    {
        return Err(invalid.into());
    }
    Ok((id, version))
}

fn read_package(base: &Path, folder: &str) -> Result<Package, String> {
    if !valid_id(folder) || folder.eq_ignore_ascii_case("chocolatey") {
        return Err("Unsafe Chocolatey package ID".into());
    }
    let root = base.join("lib").join(folder);
    exact(&root, true)?;
    let manifest = metadata_text(&root.join(format!("{folder}.nuspec")))?;
    let (id, version) = identity(&manifest)?;
    if !id.eq_ignore_ascii_case(folder) {
        return Err("Chocolatey ID does not match its installation".into());
    }
    Ok(Package {
        source: Source::Chocolatey,
        id: id.into(),
        name: id.into(),
        version: Some(version.into()),
        root,
        manager: base.join(r"bin\choco.exe"),
    })
}

fn scan(root: &Path, cancel: &Cancellation) -> Result<Vec<Package>, String> {
    check(cancel)?;
    let Some(base) = installation(root)? else {
        return Ok(Vec::new());
    };
    let mut packages = Vec::new();
    for entry in fs::read_dir(base.join("lib")).map_err(io_error)? {
        check(cancel)?;
        let entry = entry.map_err(io_error)?;
        if entry.file_type().map_err(io_error)?.is_file() {
            continue;
        }
        let folder = entry
            .file_name()
            .into_string()
            .map_err(|_| "Invalid Chocolatey directory name")?;
        if !folder.eq_ignore_ascii_case("chocolatey") {
            packages.push(read_package(&base, &folder)?);
        }
    }
    check(cancel)?;
    Ok(packages)
}

pub(super) fn discover(cancel: &Cancellation) -> Result<Vec<Package>, String> {
    check(cancel)?;
    scan(&standard_root()?, cancel)
}

fn command(root: &Path, package: &Package) -> Result<Command, String> {
    let base = installation(root)?.ok_or("Chocolatey is unavailable")?;
    let folder = package
        .root
        .file_name()
        .and_then(|s| s.to_str())
        .ok_or("Invalid package path")?;
    let current = read_package(&base, folder)?;
    if &current != package {
        return Err("Chocolatey package changed".into());
    }
    let mut cmd = Command::new(current.manager);
    cmd.current_dir(root).env("ChocolateyInstall", root).args([
        "uninstall",
        &current.id,
        "--version",
        current
            .version
            .as_deref()
            .ok_or("Missing Chocolatey version")?,
    ]);
    Ok(cmd)
}

pub(super) fn launch(package: &Package) -> Result<(), String> {
    command(&standard_root()?, package)?
        .spawn()
        .map(|_| ())
        .map_err(|e| format!("Chocolatey launch failed: {:?}", e.kind()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn isolated_inventory_binds_command_to_id_version_and_manager() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path().join("chocolatey");
        let cancel = Cancellation::new();
        assert!(scan(&root, &cancel).unwrap().is_empty());
        fs::create_dir_all(root.join("bin")).unwrap();
        fs::write(root.join(r"bin\choco.exe"), "").unwrap();
        assert!(scan(&root, &cancel).is_err());
        let dir = root.join(r"lib\tool.install");
        fs::create_dir_all(&dir).unwrap();
        let nuspec = dir.join("tool.install.nuspec");
        let xml = r#"<?xml version="1.0"?><package xmlns="urn:test"><metadata><!-- ignored --><id>Tool.install</id><version>1.2-beta</version><title>Other</title></metadata></package>"#;
        fs::write(&nuspec, xml).unwrap();
        let mut package = scan(&root, &cancel).unwrap().pop().unwrap();
        let cmd = command(&root, &package).unwrap();
        assert_eq!(cmd.get_program(), package.manager.as_os_str());
        assert_eq!(
            cmd.get_args()
                .map(|a| a.to_str().unwrap())
                .collect::<Vec<_>>(),
            ["uninstall", "Tool.install", "--version", "1.2-beta"]
        );
        package.manager = root.join("other.exe");
        assert!(command(&root, &package).is_err());
        for id in [
            "other",
            "all",
            "--force",
            "a b",
            "a;b",
            "chocolatey",
            "a/../b",
        ] {
            fs::write(&nuspec, xml.replace("Tool.install", id)).unwrap();
            assert!(scan(&root, &cancel).is_err());
        }
        fs::write(&nuspec, xml).unwrap();
        cancel.cancel();
        assert!(scan(&root, &cancel).is_err());
    }
}
