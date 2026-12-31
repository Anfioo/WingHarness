//! Steam owns confirmation and removal. Never run a manifest's LauncherPath or a URI handler.
use super::Package;
use crate::applications::contracts::{ApplicationInventorySource, Cancellation};
use std::collections::{BTreeMap, HashSet};
use std::fs::{self, File};
use std::io::{self, Read};
use std::os::windows::fs::{MetadataExt, OpenOptionsExt};
use std::path::{Component, Path, PathBuf, Prefix};
use std::process::Command;
use windows_sys::Win32::Storage::FileSystem::{FILE_ATTRIBUTE_REPARSE_POINT, FILE_SHARE_READ};
use winreg::{enums::*, RegKey};

fn check(cancel: &Cancellation) -> Result<(), String> {
    if cancel.is_cancelled() {
        return Err("Steam discovery cancelled".into());
    }
    Ok(())
}

fn io_error(e: io::Error) -> String {
    format!("Steam inventory I/O failure: {e}")
}

fn valid_leaf(s: &str) -> bool {
    !s.trim().is_empty()
        && !s.ends_with([' ', '.'])
        && !s.contains(['/', '\\', ':', '"', '<', '>', '|', '?', '*'])
        && !s.chars().any(char::is_control)
}

fn plain(path: &Path, directory: bool) -> Result<(), String> {
    let meta = fs::symlink_metadata(path).map_err(io_error)?;
    if meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0
        || (if directory {
            !meta.is_dir()
        } else {
            !meta.is_file()
        })
    {
        return Err("Unexpected Steam path type or reparse point".into());
    }
    Ok(())
}

fn directory(path: &Path) -> Result<(), String> {
    let mut parts = path.components();
    if !matches!(parts.next(), Some(Component::Prefix(p)) if matches!(p.kind(), Prefix::Disk(_)))
        || parts.next() != Some(Component::RootDir)
        || !parts.all(|p| matches!(p, Component::Normal(s) if s.to_str().is_some_and(valid_leaf)))
    {
        return Err("Invalid Steam directory".into());
    }
    let mut current = PathBuf::new();
    for part in path.components() {
        current.push(part);
        if matches!(part, Component::Normal(_)) {
            plain(&current, true)?;
        }
    }
    Ok(())
}

// Only a missing registration is absence. An inaccessible key or stale path is incomplete.
fn client() -> Result<Option<(PathBuf, File)>, String> {
    for (hive, view, value) in [
        (HKEY_LOCAL_MACHINE, KEY_WOW64_32KEY, "InstallPath"),
        (HKEY_LOCAL_MACHINE, KEY_WOW64_64KEY, "InstallPath"),
        (HKEY_CURRENT_USER, 0, "SteamPath"),
    ] {
        let key = match RegKey::predef(hive)
            .open_subkey_with_flags(r"Software\Valve\Steam", KEY_READ | view)
        {
            Ok(key) => key,
            Err(e) if e.kind() == io::ErrorKind::NotFound => continue,
            Err(e) => return Err(io_error(e)),
        };
        let root = PathBuf::from(key.get_value::<String, _>(value).map_err(io_error)?);
        directory(&root)?;
        let exe = root.join("steam.exe");
        plain(&exe, false)?;
        // Hold the same executable without write/delete sharing through CreateProcess.
        let file = File::options()
            .read(true)
            .share_mode(FILE_SHARE_READ)
            .open(&exe)
            .map_err(io_error)?;
        if !signature::valve(&exe, &file) {
            return Err("Steam client signature is not trusted".into());
        }
        return Ok(Some((exe, file)));
    }
    Ok(None)
}

pub(super) fn discover(cancel: &Cancellation) -> Result<Vec<Package>, String> {
    check(cancel)?;
    let client = client()?;
    check(cancel)?;
    match client {
        None => Ok(Vec::new()),
        Some((manager, _)) => scan(&manager, cancel),
    }
}

fn app_id(id: &str) -> Result<&str, String> {
    if id.starts_with('0') || !id.bytes().all(|b| b.is_ascii_digit()) || id.parse::<u32>().is_err()
    {
        return Err("Invalid Steam app ID".into());
    }
    Ok(id)
}

fn uninstall_command(package: &Package, manager: &Path) -> Result<Command, String> {
    if package.source != ApplicationInventorySource::Steam || package.manager != manager {
        return Err("Steam client identity changed".into());
    }
    let mut cmd = Command::new(manager);
    cmd.current_dir(manager.parent().ok_or("Invalid Steam client path")?)
        .arg(format!("steam://uninstall/{}", app_id(&package.id)?));
    Ok(cmd)
}

pub(super) fn launch(package: &Package) -> Result<(), String> {
    let (manager, _guard) = client()?.ok_or("Steam client is missing")?;
    uninstall_command(package, &manager)?
        .spawn()
        .map_err(|e| format!("Cannot launch Steam: {e}"))?;
    Ok(())
}

fn scan(manager: &Path, cancel: &Cancellation) -> Result<Vec<Package>, String> {
    check(cancel)?;
    let primary = manager.parent().ok_or("Invalid Steam client path")?;
    let apps = primary.join("steamapps");
    plain(&apps, true)?;
    let folders = read_object(&apps.join("libraryfolders.vdf"), "libraryfolders", cancel)?;
    let mut libraries = vec![primary.to_path_buf()];
    let mut expected = HashSet::new();
    for (key, entry) in &folders {
        check(cancel)?;
        if matches!(key.as_str(), "timenextstatsreport" | "contentstatsid") {
            continue;
        }
        if key.is_empty() || !key.bytes().all(|b| b.is_ascii_digit()) {
            return Err("Invalid Steam library index".into());
        }
        let path = match entry {
            Value::Text(path) => path.as_str(),
            Value::Object(fields) => {
                if let Some(apps) = fields.get("apps") {
                    for id in apps.object()?.keys() {
                        expected.insert(app_id(id)?);
                    }
                }
                text(fields, "path")?
            }
        };
        libraries.push(PathBuf::from(path));
    }
    if folders.is_empty() {
        return Err("Empty Steam library metadata".into());
    }
    let mut seen = HashSet::new();
    let mut packages = BTreeMap::new();
    for library in libraries {
        check(cancel)?;
        directory(&library)?;
        let apps = library.join("steamapps");
        plain(&apps, true)?;
        if !seen.insert(apps.canonicalize().map_err(io_error)?) {
            continue;
        }
        for item in fs::read_dir(&apps).map_err(io_error)? {
            check(cancel)?;
            let item = item.map_err(io_error)?;
            let file = item.file_name().to_string_lossy().to_ascii_lowercase();
            let Some(id) = file
                .strip_prefix("appmanifest_")
                .and_then(|s| s.strip_suffix(".acf"))
            else {
                continue;
            };
            let id = app_id(id)?;
            let state = read_object(&item.path(), "appstate", cancel)?;
            if text(&state, "appid")? != id || packages.contains_key(id) {
                return Err("Conflicting Steam manifest ID".into());
            }
            let leaf = text(&state, "installdir")?;
            if !valid_leaf(leaf) {
                return Err("Invalid Steam installation directory".into());
            }
            let common = apps.join("common");
            plain(&common, true)?;
            let root = common.join(leaf);
            plain(&root, true)?;
            if root.canonicalize().map_err(io_error)?.parent()
                != Some(common.canonicalize().map_err(io_error)?.as_path())
            {
                return Err("Steam installation escapes library".into());
            }
            let version = state
                .get("buildid")
                .map(|_| text(&state, "buildid").map(str::to_owned))
                .transpose()?;
            packages.insert(
                id.to_owned(),
                Package {
                    source: ApplicationInventorySource::Steam,
                    id: id.to_owned(),
                    name: text(&state, "name")?.to_owned(),
                    version,
                    root,
                    manager: manager.to_path_buf(),
                },
            );
            expected.remove(id);
        }
    }
    check(cancel)?;
    if !expected.is_empty() {
        return Err("Steam library lists missing manifests".into());
    }
    Ok(packages.into_values().collect())
}

// Steam writes quoted KeyValues. Parse scope rather than searching for matching lines:
// nested depot/user records must never supply a missing top-level identity.
type Fields = BTreeMap<String, Value>;
enum Value {
    Text(String),
    Object(Fields),
}
impl Value {
    fn object(&self) -> Result<&Fields, String> {
        match self {
            Self::Object(fields) => Ok(fields),
            _ => Err("Expected Steam object".into()),
        }
    }
}

fn text<'a>(fields: &'a Fields, key: &str) -> Result<&'a str, String> {
    match fields.get(key) {
        Some(Value::Text(s)) if !s.trim().is_empty() => Ok(s),
        _ => Err(format!("Invalid Steam field: {key}")),
    }
}

fn read_object(path: &Path, key: &str, cancel: &Cancellation) -> Result<Fields, String> {
    const LIMIT: u64 = 4 * 1024 * 1024;
    plain(path, false)?;
    let mut data = String::new();
    File::open(path)
        .map_err(io_error)?
        .take(LIMIT + 1)
        .read_to_string(&mut data)
        .map_err(io_error)?;
    if data.len() as u64 > LIMIT || data.contains('\0') {
        return Err("Invalid Steam metadata size or encoding".into());
    }
    let mut input = data.trim_start_matches('\u{feff}').trim_start();
    if !quoted(&mut input)?.eq_ignore_ascii_case(key) {
        return Err("Unexpected Steam document root".into());
    }
    let fields = object(&mut input, 0, cancel)?;
    if !input.is_empty() {
        return Err("Trailing Steam metadata".into());
    }
    Ok(fields)
}

fn quoted(input: &mut &str) -> Result<String, String> {
    let mut chars = input
        .strip_prefix('"')
        .ok_or("Expected quoted Steam field")?
        .chars();
    let mut value = String::new();
    while let Some(c) = chars.next() {
        match c {
            '"' => {
                *input = chars.as_str().trim_start();
                return Ok(value);
            }
            '\\' => match chars.next() {
                Some(c @ ('"' | '\\')) => value.push(c),
                _ => return Err("Invalid Steam escape".into()),
            },
            _ => value.push(c),
        }
    }
    Err("Truncated Steam string".into())
}

fn object(input: &mut &str, depth: usize, cancel: &Cancellation) -> Result<Fields, String> {
    if depth > 32 {
        return Err("Steam metadata nesting limit exceeded".into());
    }
    *input = input
        .strip_prefix('{')
        .ok_or("Expected Steam object")?
        .trim_start();
    let mut fields = Fields::new();
    loop {
        check(cancel)?;
        if let Some(rest) = input.strip_prefix('}') {
            *input = rest.trim_start();
            return Ok(fields);
        }
        let key = quoted(input)?.to_ascii_lowercase();
        let value = if input.starts_with('{') {
            Value::Object(object(input, depth + 1, cancel)?)
        } else {
            Value::Text(quoted(input)?)
        };
        if fields.insert(key, value).is_some() {
            return Err("Duplicate Steam field".into());
        }
    }
}

// The crate does not enable the WinTrust bindings. Keep the native ABI local and
// inspect the leaf from the actual verified chain, not an unrelated embedded cert.
mod signature {
    use std::ffi::c_void;
    use std::fs::File;
    use std::mem::size_of;
    use std::os::windows::{ffi::OsStrExt, io::AsRawHandle};
    use std::path::Path;
    use std::ptr::null_mut;
    use windows_sys::core::GUID;

    type Ptr = *mut c_void;
    #[repr(C)]
    struct FileInfo {
        size: u32,
        path: *const u16,
        file: Ptr,
        subject: Ptr,
    }
    #[repr(C)]
    struct TrustData {
        size: u32,
        policy: Ptr,
        sip: Ptr,
        ui: u32,
        revocation: u32,
        choice: u32,
        file: *mut FileInfo,
        action: u32,
        state: Ptr,
        url: Ptr,
        flags: u32,
        context: u32,
        settings: Ptr,
    }
    #[repr(C)]
    struct ProviderCertPrefix {
        size: u32,
        cert: Ptr,
    }
    #[link(name = "wintrust")]
    extern "system" {
        fn WinVerifyTrust(window: Ptr, action: *mut GUID, data: *mut TrustData) -> i32;
        fn WTHelperProvDataFromStateData(state: Ptr) -> Ptr;
        fn WTHelperGetProvSignerFromChain(data: Ptr, index: u32, counter: i32, sub: u32) -> Ptr;
        fn WTHelperGetProvCertFromChain(signer: Ptr, index: u32) -> *const ProviderCertPrefix;
    }
    #[link(name = "crypt32")]
    extern "system" {
        fn CertGetNameStringW(
            cert: Ptr,
            kind: u32,
            flags: u32,
            param: Ptr,
            name: *mut u16,
            len: u32,
        ) -> u32;
    }

    pub(super) fn valve(path: &Path, handle: &File) -> bool {
        let wide: Vec<_> = path.as_os_str().encode_wide().chain([0]).collect();
        let mut file = FileInfo {
            size: size_of::<FileInfo>() as u32,
            path: wide.as_ptr(),
            file: handle.as_raw_handle(),
            subject: null_mut(),
        };
        let mut action = GUID::from_u128(0x00aac56b_cd44_11d0_8cc2_00c04fc295ee);
        let mut data = TrustData {
            size: size_of::<TrustData>() as u32,
            policy: null_mut(),
            sip: null_mut(),
            ui: 2,
            revocation: 0,
            choice: 1,
            file: &mut file,
            action: 1,
            state: null_mut(),
            url: null_mut(),
            flags: 0x1000, // WTD_CACHE_ONLY_URL_RETRIEVAL
            context: 0,
            settings: null_mut(),
        };
        // SAFETY: the path, handle and native structures outlive VERIFY and CLOSE.
        // Provider pointers are borrowed only until CLOSE and checked before use.
        unsafe {
            let status = WinVerifyTrust(null_mut(), &mut action, &mut data);
            let trusted = status == 0 && !data.state.is_null() && {
                let provider = WTHelperProvDataFromStateData(data.state);
                let signer = if provider.is_null() {
                    null_mut()
                } else {
                    WTHelperGetProvSignerFromChain(provider, 0, 0, 0)
                };
                !signer.is_null()
                    && WTHelperGetProvCertFromChain(signer, 0)
                        .as_ref()
                        .is_some_and(|leaf| {
                            if leaf.cert.is_null() {
                                return false;
                            }
                            let mut name = [0u16; 128];
                            // CERT_NAME_ATTR_TYPE, organizationName.
                            let count = CertGetNameStringW(
                                leaf.cert,
                                3,
                                0,
                                b"2.5.4.10\0".as_ptr() as Ptr,
                                name.as_mut_ptr(),
                                name.len() as u32,
                            ) as usize;
                            count > 1
                                && count <= name.len()
                                && ["Valve Corp.", "Valve Corporation"]
                                    .iter()
                                    .any(|publisher| {
                                        name[..count - 1]
                                            .iter()
                                            .copied()
                                            .eq(publisher.encode_utf16())
                                    })
                        })
            };
            data.action = 2;
            WinVerifyTrust(null_mut(), &mut action, &mut data);
            trusted
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fixture() -> (tempfile::TempDir, PathBuf) {
        let temp = tempfile::tempdir().unwrap();
        let primary = temp.path().join("Fake Client");
        let other = temp.path().join("Second Library");
        for (root, id) in [(&primary, "10"), (&other, "20")] {
            let apps = root.join("steamapps");
            fs::create_dir_all(apps.join("common/Game")).unwrap();
            fs::write(apps.join(format!("appmanifest_{id}.acf")), format!(r#""AppState" {{ "appid" "{id}" "name" "Example" "installdir" "Game" "buildid" "77" "UserConfig" {{ "appid" "99" }} }}"#)).unwrap();
        }
        fs::write(
            primary.join("steamapps/libraryfolders.vdf"),
            format!(
                r#""LibraryFolders" {{ "0" "{}" "1" {{ "path" "{}" "apps" {{ "20" "500" }} }} }}"#,
                primary.display().to_string().replace('\\', "\\\\"),
                other.display().to_string().replace('\\', "\\\\")
            ),
        )
        .unwrap();
        (temp, primary.join("steam.exe"))
    }

    #[test]
    fn scans_legacy_and_current_libraries_and_only_builds_a_command() {
        let (_temp, manager) = fixture();
        let packages = scan(&manager, &Cancellation::new()).unwrap();
        assert_eq!(packages.len(), 2);
        let game = &packages[1];
        assert_eq!(game.version.as_deref(), Some("77"));
        assert!(game.root.ends_with("Second Library/steamapps/common/Game"));
        let cmd = uninstall_command(game, &manager).unwrap();
        assert_eq!(cmd.get_program(), manager.as_os_str());
        assert_eq!(
            cmd.get_args().collect::<Vec<_>>(),
            [std::ffi::OsStr::new("steam://uninstall/20")]
        );
        assert!(uninstall_command(game, Path::new("steam.exe")).is_err());
    }

    #[test]
    fn rejects_ambiguous_ids_and_paths() {
        for id in [
            "",
            "0",
            "01",
            "+1",
            "１２",
            "4294967296",
            "1/2",
            "1 -silent",
        ] {
            assert!(app_id(id).is_err());
        }
        for leaf in [
            "",
            ".",
            "..",
            ".. ",
            "a/b",
            r"..\game",
            "C:game",
            "game:stream",
        ] {
            assert!(!valid_leaf(leaf));
        }
    }

    #[test]
    fn cancellation_and_bad_manifests_never_return_partial_results() {
        let (_temp, manager) = fixture();
        let cancel = Cancellation::new();
        cancel.cancel();
        assert!(scan(&manager, &cancel).is_err());
        let manifest = manager
            .with_file_name("steamapps")
            .join("appmanifest_10.acf");
        for fields in [
            r#""appid" "11" "installdir" "Game""#,
            r#""appid" "10" "installdir" "..""#,
            r#""appid" "10" "AppID" "10" "installdir" "Game""#,
            r#""appid" "10" "installdir" "Game" "broken""#,
        ] {
            fs::write(
                &manifest,
                format!(r#""AppState" {{ "name" "Game" {fields} }}"#),
            )
            .unwrap();
            assert!(scan(&manager, &Cancellation::new()).is_err());
        }
    }
}
