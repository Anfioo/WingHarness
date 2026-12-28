//! Browser discovery and native, session-only approval of portable browsers.

use std::path::{Path, PathBuf};
use std::sync::Mutex;
use tauri_plugin_dialog::DialogExt;

#[derive(serde::Serialize, Debug)]
pub struct Browser {
    name: &'static str,
    path: String,
    family: &'static str,
}

static PICKED: Mutex<Vec<PathBuf>> = Mutex::new(Vec::new());

// Match executable names, never a substring of a directory or a registry label.
const BROWSERS: &[(&str, &str, &str)] = &[
    ("chrome.exe", "Google Chrome", "chrome"),
    ("msedge.exe", "Microsoft Edge", "edge"),
    ("brave.exe", "Brave", "chrome"),
    ("vivaldi.exe", "Vivaldi", "chrome"),
    ("opera.exe", "Opera", "chrome"),
    ("chromium.exe", "Chromium", "chrome"),
    ("firefox.exe", "Mozilla Firefox", "firefox"),
    ("librewolf.exe", "LibreWolf", "firefox"),
    ("waterfox.exe", "Waterfox", "firefox"),
    ("zen.exe", "Zen Browser", "firefox"),
    (
        "GoogleChromePortable.exe",
        "Google Chrome Portable",
        "chrome",
    ),
    ("ChromiumPortable.exe", "Chromium Portable", "chrome"),
    ("FirefoxPortable.exe", "Firefox Portable", "firefox"),
    ("OperaPortable.exe", "Opera Portable", "chrome"),
];

fn identify(path: &Path) -> Option<(&'static str, &'static str)> {
    let file = path.file_name()?.to_str()?;
    let &(_, mut name, family) = BROWSERS
        .iter()
        .find(|(exe, _, _)| file.eq_ignore_ascii_case(exe))?;
    if file.eq_ignore_ascii_case("chrome.exe")
        && path.ancestors().any(|p| {
            p.file_name().and_then(|s| s.to_str()).is_some_and(|s| {
                s.eq_ignore_ascii_case("chromium") || s.eq_ignore_ascii_case("ungoogled-chromium")
            })
        })
    {
        name = "Chromium";
    }
    Some((name, family))
}

fn inspect(path: &Path) -> Option<Browser> {
    if !path.is_absolute() || !path.is_file() {
        return None;
    }
    let (_, expected) = identify(path)?;
    let resolved = path.canonicalize().ok()?;
    let (name, family) = identify(&resolved)?;
    if family != expected {
        return None;
    }
    let path = resolved.to_str()?;
    #[cfg(windows)]
    let path = {
        use std::path::{Component, Prefix};
        let Component::Prefix(prefix) = resolved.components().next()? else {
            return None;
        };
        if !matches!(prefix.kind(), Prefix::Disk(_) | Prefix::VerbatimDisk(_)) {
            return None;
        }
        path.strip_prefix(r"\\?\").unwrap_or(path)
    };
    Some(Browser {
        name,
        path: path.to_owned(),
        family,
    })
}

#[cfg(any(windows, test))]
fn registry_exe(value: &str) -> Option<PathBuf> {
    let value = value.trim();
    let exe = if let Some(rest) = value.strip_prefix('"') {
        rest.split_once('"')?.0
    } else {
        let end = value.to_ascii_lowercase().find(".exe")? + 4;
        if !value[end..].is_empty() && !value[end..].starts_with(char::is_whitespace) {
            return None;
        }
        &value[..end]
    };
    Some(PathBuf::from(exe))
}

#[cfg(windows)]
fn registered(paths: &mut Vec<PathBuf>) {
    use windows_registry::{CURRENT_USER, LOCAL_MACHINE};
    for hive in [CURRENT_USER, LOCAL_MACHINE] {
        for base in [r"Software", r"Software\WOW6432Node"] {
            let mut add = |key: String| {
                if let Ok(value) = hive.open(key).and_then(|k| k.get_string("")) {
                    paths.extend(registry_exe(&value));
                }
            };
            let clients = format!(r"{base}\Clients\StartMenuInternet");
            if let Ok(key) = hive.open(&clients) {
                if let Ok(names) = key.keys() {
                    for name in names {
                        add(format!(r"{clients}\{name}\shell\open\command"));
                    }
                }
            }
            for (exe, _, _) in BROWSERS {
                add(format!(
                    r"{base}\Microsoft\Windows\CurrentVersion\App Paths\{exe}"
                ));
            }
        }
    }
}

#[cfg(windows)]
fn installed(paths: &mut Vec<PathBuf>) {
    use std::env::var_os;
    registered(paths);
    for root in [
        "ProgramFiles",
        "ProgramFiles(x86)",
        "ProgramW6432",
        "LOCALAPPDATA",
    ]
    .into_iter()
    .filter_map(var_os)
    .map(PathBuf::from)
    {
        for relative in [
            r"Google\Chrome\Application\chrome.exe",
            r"Microsoft\Edge\Application\msedge.exe",
            r"BraveSoftware\Brave-Browser\Application\brave.exe",
            r"Vivaldi\Application\vivaldi.exe",
            r"Opera\opera.exe",
            r"Programs\Opera\opera.exe",
            r"Programs\Opera GX\opera.exe",
            r"Chromium\Application\chrome.exe",
            r"Mozilla Firefox\firefox.exe",
            r"LibreWolf\librewolf.exe",
            r"Waterfox\waterfox.exe",
            r"Zen Browser\zen.exe",
        ] {
            paths.push(root.join(relative));
        }
    }
    let mut roots = vec![
        super::scoop::scoop_root().ok(),
        var_os("SCOOP").map(PathBuf::from),
        var_os("SCOOP_GLOBAL").map(PathBuf::from),
        var_os("USERPROFILE").map(|p| PathBuf::from(p).join("scoop")),
        var_os("ProgramData").map(|p| PathBuf::from(p).join("scoop")),
    ];
    roots.sort();
    roots.dedup();
    for root in roots.into_iter().flatten() {
        let apps = root.join("apps");
        for (package, exe) in [
            ("microsoft-edge", "msedge.exe"),
            ("googlechrome", "chrome.exe"),
            ("googlechrome", r"App\Chrome-bin\chrome.exe"),
            ("chromium", "chrome.exe"),
            ("ungoogled-chromium", "chrome.exe"),
            ("brave", "brave.exe"),
            ("vivaldi", r"Application\vivaldi.exe"),
            ("firefox", "firefox.exe"),
            ("firefox-esr", "firefox.exe"),
            ("librewolf", "librewolf.exe"),
            ("waterfox", "waterfox.exe"),
            ("zen-browser", "zen.exe"),
        ] {
            paths.push(apps.join(package).join("current").join(exe));
        }
    }
}

fn collect(paths: Vec<PathBuf>) -> Vec<Browser> {
    let mut browsers = Vec::<Browser>::new();
    for browser in paths.iter().filter_map(|p| inspect(p)) {
        if !browsers
            .iter()
            .any(|b| b.path.eq_ignore_ascii_case(&browser.path))
        {
            browsers.push(browser);
        }
    }
    browsers
}

#[tauri::command(async)]
pub fn extension_browsers() -> Result<Vec<Browser>, String> {
    let picked = PICKED
        .lock()
        .map_err(|_| "Browser list unavailable")?
        .clone();
    let mut paths = Vec::new();
    #[cfg(windows)]
    installed(&mut paths);
    // A replacement symlink must not grant approval to another executable.
    paths.extend(picked.into_iter().filter(|path| {
        inspect(path).is_some_and(|browser| Path::new(&browser.path) == path.as_path())
    }));
    Ok(collect(paths))
}

#[tauri::command(async)]
pub fn extension_pick_browser(app: tauri::AppHandle) -> Result<Option<Browser>, String> {
    let Some(file) = app
        .dialog()
        .file()
        .add_filter("*.exe", &["exe"])
        .blocking_pick_file()
    else {
        return Ok(None);
    };
    let path = file.into_path().map_err(|e| e.to_string())?;
    let browser = inspect(&path).ok_or("Unsupported browser executable")?;
    let mut picked = PICKED.lock().map_err(|_| "Browser list unavailable")?;
    let path = PathBuf::from(&browser.path);
    if !picked.contains(&path) {
        picked.push(path);
    }
    Ok(Some(browser))
}

fn approved(browsers: Vec<Browser>, path: &str) -> Result<Browser, String> {
    browsers
        .into_iter()
        .find(|b| b.path == path)
        .ok_or_else(|| "Browser not found or not approved".to_owned())
}

#[tauri::command(async)]
pub fn extension_launch(path: String) -> Result<(), String> {
    // Never resolve a webview-supplied path or reuse registry command arguments.
    let browser = approved(extension_browsers()?, &path)?;
    let target = super::extension_runtime::install_target(browser.family)?;
    std::process::Command::new(&browser.path)
        .arg(target)
        .spawn()
        .map_err(|e| format!("Could not launch browser: {e}"))?;
    // Only launches started from Settings get a short pairing window; grant it
    // after the spawn succeeds so a failed launch leaves no authorization.
    moin_core::rpc::grant_install(browser.family)?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn registry_discards_flags_and_placeholders() {
        assert_eq!(
            registry_exe(r#""C:\Program Files\Chrome\chrome.exe" --profile-directory=Test "%1""#),
            Some(PathBuf::from(r"C:\Program Files\Chrome\chrome.exe"))
        );
        assert_eq!(
            registry_exe("C:/My Apps/firefox.EXE -osint"),
            Some(PathBuf::from("C:/My Apps/firefox.EXE"))
        );
        assert!(registry_exe("chrome.exe.cmd").is_none());
        assert!(registry_exe("\"chrome.exe").is_none());
    }

    #[test]
    fn identifies_only_known_basenames() {
        assert_eq!(
            identify(Path::new("FirefoxPortable.EXE")).unwrap().1,
            "firefox"
        );
        assert_eq!(
            identify(Path::new("Chromium/chrome.exe")),
            Some(("Chromium", "chrome"))
        );
        assert_eq!(identify(Path::new("msedge.exe")).unwrap().1, "edge");
        for name in [
            "Chrome/cmd.exe",
            "chrome.exe.bat",
            "myfirefox.exe",
            "launcher.exe",
        ] {
            assert!(identify(Path::new(name)).is_none());
        }
    }

    #[test]
    fn only_exact_backend_paths_are_approved() {
        let known = || {
            vec![Browser {
                name: "Brave",
                path: "C:/Apps/brave.exe".into(),
                family: "chrome",
            }]
        };
        assert!(approved(known(), "C:/Apps/brave.exe").is_ok());
        for other in [
            "C:/Other/brave.exe",
            "C:/Apps/brave.exe --flag",
            "cmd.exe",
            "brave.exe",
        ] {
            assert!(approved(known(), other).is_err());
        }
    }

    #[test]
    fn rechecks_files_and_deduplicates_installations() {
        let dir = std::env::temp_dir().join(format!("wh-browser-{}", std::process::id()));
        std::fs::create_dir(&dir).unwrap();
        let file = dir.join("FirefoxPortable.exe");
        std::fs::write(&file, []).unwrap();
        let paths = vec![file.clone(), file.clone()];
        assert_eq!(collect(paths.clone()).len(), 1);
        std::fs::remove_file(file).unwrap();
        assert!(collect(paths).is_empty());
        std::fs::remove_dir(dir).unwrap();
    }
}
