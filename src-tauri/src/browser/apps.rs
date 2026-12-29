//! The local-app store: `<data dir>/browser/apps.json`.
//!
//! A local app is an `.exe` or `.lnk` the user picked, with optional arguments
//! and a working directory. The file only ever holds absolute paths, so a path
//! restored from another machine can be dead: reads report `available` per
//! entry instead of dropping anything, and launching a dead path answers
//! `app-missing` without attempting to spawn.
//!
//! # File handling
//!
//! The same rules as the bookmark store: temp file → flush → rename, a file
//! that will not parse is moved aside as `<file>.bak-<unix seconds>` and
//! reported as `recovered`, and a file from a newer build (`version > 1`) is
//! refused untouched. `available` is computed on read from the file system and
//! is never written back.
//!
//! # Launching
//!
//! An `.exe` is started directly with its arguments split into one array —
//! never through `cmd` or a shell. A `.lnk` is handed to the system through
//! `ShellExecuteW`, because only the shell knows what the shortcut points at.

use std::collections::HashSet;
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};

use super::BrowserError;

const DIR_NAME: &str = "browser";
const FILE_NAME: &str = "apps.json";
const VERSION: u32 = 1;

/// The most local apps one file may hold. Refused on save rather than
/// truncated.
const MAX_ENTRIES: usize = 500;

const ID_PREFIX: &str = "a_";
const ID_LENGTH: usize = 6;
const ID_ATTEMPTS: usize = 16;

const CODE_NOT_FOUND: &str = "not-found";
const CODE_INVALID_INPUT: &str = "invalid-input";
const CODE_UNSUPPORTED_VERSION: &str = "unsupported-version";
const CODE_APP_MISSING: &str = "app-missing";
const CODE_SPAWN_FAILED: &str = "spawn-failed";
const CODE_INTERNAL: &str = "internal";

/// Distinguishes the temp files of two saves racing each other.
static WRITE_SEQ: AtomicU64 = AtomicU64::new(0);

/// Serializes the read-modify-write of `save` and `remove`, so two edits cannot
/// each load the old list and then overwrite the other's result.
static WRITE_LOCK: Mutex<()> = Mutex::new(());

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalApp {
    pub id: String,
    pub label: String,
    pub path: String,
    pub args: Option<String>,
    pub workdir: Option<String>,
    pub icon: Option<String>,
}

/// One entry as the page draws it: the record plus whether its path exists.
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AppView {
    pub app: LocalApp,
    pub available: bool,
}

/// The whole file, with `recovered` telling a caller the original was
/// unreadable and has been set aside (it is never silently discarded).
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AppsView {
    pub version: u32,
    pub apps: Vec<AppView>,
    pub recovered: bool,
}

/// What actually goes on disk: no `available`, no `recovered`.
#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct StoredApps {
    #[serde(default = "initial_version")]
    version: u32,
    #[serde(default)]
    apps: Vec<LocalApp>,
}

fn initial_version() -> u32 {
    VERSION
}

impl StoredApps {
    fn empty() -> Self {
        Self {
            version: VERSION,
            apps: Vec::new(),
        }
    }
}

fn dir() -> PathBuf {
    crate::config::dir().join(DIR_NAME)
}

/// The store file inside `dir`; tests build their own directory instead of
/// touching the real data directory.
fn apps_path_in(dir: &Path) -> PathBuf {
    dir.join(FILE_NAME)
}

/// The saved apps, each with its `available` flag.
pub fn load() -> Result<AppsView, String> {
    load_in(&dir())
}

/// Adds or updates one app, keyed by its id.
///
/// Unlike the bookmark list, this is a per-entry edit: an empty id appends a
/// new app and the backend generates the id; a known id replaces that entry in
/// place. The path must end in `.exe` or `.lnk`, but it is not required to
/// exist — an app on a drive that is currently unplugged is still a valid
/// record, it just reads back as unavailable.
pub fn save(app: LocalApp) -> Result<AppsView, String> {
    save_in(&dir(), app)
}

/// Removes one app by id. A missing id is not an error.
pub fn remove(id: &str) -> Result<AppsView, String> {
    remove_in(&dir(), id)
}

/// Starts one app, refusing a missing path with `app-missing`.
pub fn launch(id: &str) -> Result<(), String> {
    launch_in(&dir(), id)
}

fn load_in(dir: &Path) -> Result<AppsView, String> {
    let (stored, recovered) = load_stored(&apps_path_in(dir))?;
    Ok(view_of(stored, recovered))
}

fn save_in(dir: &Path, app: LocalApp) -> Result<AppsView, String> {
    let path = app.path.trim().to_string();
    if path.is_empty() {
        return Err(failure(CODE_INVALID_INPUT, "A local app has no path."));
    }
    if !matches!(extension_of(&path).as_str(), "exe" | "lnk") {
        return Err(failure(
            CODE_INVALID_INPUT,
            "A local app must point at an .exe or .lnk file.",
        ));
    }

    let _guard = lock();
    let (mut stored, _) = load_stored(&apps_path_in(dir))?;

    let mut entry = LocalApp {
        id: app.id.trim().to_string(),
        label: app.label.trim().to_string(),
        path,
        args: non_empty(app.args),
        workdir: non_empty(app.workdir),
        icon: non_empty(app.icon),
    };
    if entry.label.is_empty() {
        entry.label = label_from_path(&entry.path);
    }

    if entry.id.is_empty() {
        entry.id = new_id(stored.apps.iter().map(|existing| existing.id.as_str()))?;
        stored.apps.push(entry);
    } else if let Some(slot) = stored
        .apps
        .iter_mut()
        .find(|existing| existing.id == entry.id)
    {
        *slot = entry;
    } else {
        stored.apps.push(entry);
    }

    if stored.apps.len() > MAX_ENTRIES {
        return Err(failure(
            CODE_INVALID_INPUT,
            format!(
                "At most {MAX_ENTRIES} local apps can be saved; got {}.",
                stored.apps.len()
            ),
        ));
    }

    stored.apps = sorted(stored.apps);
    write_at(&apps_path_in(dir), &stored.apps)?;
    Ok(view_of(stored, false))
}

fn remove_in(dir: &Path, id: &str) -> Result<AppsView, String> {
    let _guard = lock();
    let (mut loaded, recovered) = load_stored(&apps_path_in(dir))?;
    let before = loaded.apps.len();
    loaded.apps.retain(|app| app.id != id);

    // A removal that removed nothing must not rewrite the file.
    if loaded.apps.len() != before {
        write_at(&apps_path_in(dir), &loaded.apps)?;
    }

    Ok(view_of(loaded, recovered))
}

fn launch_in(dir: &Path, id: &str) -> Result<(), String> {
    let view = load_in(dir)?;
    let entry = view
        .apps
        .iter()
        .find(|entry| entry.app.id == id)
        .ok_or_else(|| failure(CODE_NOT_FOUND, format!("No local app has the id {id}.")))?;

    if !entry.available {
        return Err(failure(
            CODE_APP_MISSING,
            "The app's path no longer exists.",
        ));
    }

    start(&entry.app)
}

/// The stored records plus whether an unreadable original was moved aside.
fn load_stored(target: &Path) -> Result<(StoredApps, bool), String> {
    let bytes = match fs::read(target) {
        Ok(bytes) => bytes,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
            return Ok((StoredApps::empty(), false));
        }
        Err(error) => {
            eprintln!(
                "browser_apps_read_failed path={} error={error}",
                target.display()
            );
            set_aside(target);
            return Ok((StoredApps::empty(), true));
        }
    };

    let value: serde_json::Value = match serde_json::from_slice(&bytes) {
        Ok(value) => value,
        Err(error) => {
            eprintln!(
                "browser_apps_parse_failed path={} error={error}",
                target.display()
            );
            set_aside(target);
            return Ok((StoredApps::empty(), true));
        }
    };

    // Checked before deserializing: a newer file may use a shape this build
    // cannot parse, and it must still be refused rather than backed up.
    if let Some(version) = value.get("version").and_then(serde_json::Value::as_u64) {
        if version > u64::from(VERSION) {
            return Err(failure(
                CODE_UNSUPPORTED_VERSION,
                format!(
                    "The local app file uses version {version}; this build understands version {VERSION}."
                ),
            ));
        }
    }

    let mut stored: StoredApps = match serde_json::from_value(value) {
        Ok(stored) => stored,
        Err(error) => {
            eprintln!(
                "browser_apps_parse_failed path={} error={error}",
                target.display()
            );
            set_aside(target);
            return Ok((StoredApps::empty(), true));
        }
    };

    if stored.version == 0 {
        stored.version = VERSION;
    }
    stored.apps = sorted(stored.apps);
    Ok((stored, false))
}

/// Wraps the stored records in the view the page reads, asking the file system
/// about each path. Nothing here changes what is on disk.
fn view_of(stored: StoredApps, recovered: bool) -> AppsView {
    AppsView {
        version: stored.version,
        apps: stored
            .apps
            .into_iter()
            .map(|app| {
                let available = Path::new(&app.path).exists();
                AppView { app, available }
            })
            .collect(),
        recovered,
    }
}

/// Ascending label order, case-insensitively, so `Firefox` and `firefox` sit
/// together; the sort is stable, so equal labels keep their saved order.
fn sorted(mut apps: Vec<LocalApp>) -> Vec<LocalApp> {
    apps.sort_by_key(|app| app.label.to_lowercase());
    apps
}

fn extension_of(path: &str) -> String {
    Path::new(path)
        .extension()
        .and_then(|extension| extension.to_str())
        .unwrap_or_default()
        .to_ascii_lowercase()
}

/// The file stem a label-less app is named after.
fn label_from_path(path: &str) -> String {
    Path::new(path)
        .file_stem()
        .map(|stem| stem.to_string_lossy().into_owned())
        .filter(|stem| !stem.is_empty())
        .unwrap_or_else(|| path.to_string())
}

fn non_empty(value: Option<String>) -> Option<String> {
    value
        .map(|text| text.trim().to_string())
        .filter(|text| !text.is_empty())
}

/// `a_` plus six lowercase hex characters, never reusing an id already in the
/// list.
fn new_id<'a>(taken: impl Iterator<Item = &'a str>) -> Result<String, String> {
    let taken: HashSet<&str> = taken.collect();
    for _ in 0..ID_ATTEMPTS {
        let random = uuid::Uuid::new_v4().simple().to_string();
        let id = format!("{ID_PREFIX}{}", &random[..ID_LENGTH]);
        if !taken.contains(id.as_str()) {
            return Ok(id);
        }
    }
    Err(failure(
        CODE_INTERNAL,
        "Could not allocate a local app id after several attempts.",
    ))
}

fn lock() -> std::sync::MutexGuard<'static, ()> {
    WRITE_LOCK
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

/// Writes the list atomically: a temp file beside the target, flushed to disk,
/// then renamed over it. The temp file is removed on failure.
fn write_at(target: &Path, apps: &[LocalApp]) -> Result<(), String> {
    if let Some(parent) = target.parent() {
        fs::create_dir_all(parent)
            .map_err(|error| format!("Failed to create {}: {error}", parent.display()))?;
    }

    let stored = StoredApps {
        version: VERSION,
        apps: apps.to_vec(),
    };
    let json = serde_json::to_vec_pretty(&stored)
        .map_err(|error| format!("Failed to serialize the local app file: {error}"))?;

    let temp = temp_path(target);
    let result = write_and_rename(&temp, target, &json);
    if result.is_err() {
        let _ = fs::remove_file(&temp);
    }
    result.map_err(|error| format!("Failed to write {}: {error}", target.display()))
}

fn write_and_rename(temp: &Path, target: &Path, json: &[u8]) -> std::io::Result<()> {
    {
        let mut file = fs::File::create(temp)?;
        file.write_all(json)?;
        file.sync_all()?;
    }
    fs::rename(temp, target)
}

/// A temp file beside the target whose name differs on every call.
fn temp_path(target: &Path) -> PathBuf {
    let seq = WRITE_SEQ.fetch_add(1, Ordering::Relaxed);
    target.with_extension(format!("{seq}.tmp"))
}

/// Moves a file that will not be used next to the original instead of dropping
/// it. A rename that fails leaves the original in place, so the failure is
/// logged and otherwise ignored.
fn set_aside(target: &Path) {
    let stamp = unix_seconds();
    let mut backup = target.with_file_name(format!("{FILE_NAME}.bak-{stamp}"));
    let mut suffix = 1;
    while backup.exists() {
        backup = target.with_file_name(format!("{FILE_NAME}.bak-{stamp}-{suffix}"));
        suffix += 1;
    }
    if let Err(error) = fs::rename(target, &backup) {
        eprintln!(
            "browser_apps_backup_failed path={} error={error}",
            target.display()
        );
    }
}

fn unix_seconds() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|elapsed| elapsed.as_secs())
        .unwrap_or(0)
}

/// A structured `Err` string the frontend can parse.
fn failure(code: &str, message: impl Into<String>) -> String {
    serde_json::to_string(&BrowserError {
        code: code.to_string(),
        message: message.into(),
        detail: None,
    })
    .unwrap_or_else(|_| "browser-error".to_string())
}

#[cfg(windows)]
fn start(app: &LocalApp) -> Result<(), String> {
    // The extension is safe to log; the arguments and the full path are not.
    eprintln!(
        "browser_app_launch id={} extension={}",
        app.id,
        extension_of(&app.path)
    );

    match extension_of(&app.path).as_str() {
        "exe" => start_exe(app),
        "lnk" => start_shortcut(app),
        _ => Err(failure(
            CODE_SPAWN_FAILED,
            "Only .exe and .lnk apps can be started.",
        )),
    }
}

#[cfg(not(windows))]
fn start(_app: &LocalApp) -> Result<(), String> {
    Err(failure(
        CODE_SPAWN_FAILED,
        "Launching local apps is not implemented on this platform.",
    ))
}

/// Starts an executable directly. Arguments are passed as one array — the
/// command line is never handed to a shell.
#[cfg(windows)]
fn start_exe(app: &LocalApp) -> Result<(), String> {
    let mut command = std::process::Command::new(&app.path);
    let args = split_args(app.args.as_deref().unwrap_or_default());
    if !args.is_empty() {
        command.args(&args);
    }
    if let Some(workdir) = app
        .workdir
        .as_deref()
        .map(str::trim)
        .filter(|workdir| !workdir.is_empty())
    {
        command.current_dir(workdir);
    }

    match command.spawn() {
        Ok(child) => {
            // The app is the user's to close; this process must not wait for it.
            drop(child);
            Ok(())
        }
        Err(error) => {
            eprintln!("browser_app_spawn_failed id={} error={error}", app.id);
            Err(failure(CODE_SPAWN_FAILED, "The app could not be started."))
        }
    }
}

/// Opens a shortcut through the shell, the only thing that knows what it
/// points at. The working directory is left to the shell; arguments are passed
/// through verbatim.
#[cfg(windows)]
fn start_shortcut(app: &LocalApp) -> Result<(), String> {
    use windows::core::PCWSTR;
    use windows::Win32::UI::Shell::ShellExecuteW;
    use windows::Win32::UI::WindowsAndMessaging::SW_SHOWNORMAL;

    // Shell calls expect COM on the calling thread; the command runs on a
    // blocking-pool thread that has none.
    let _com = ComGuard::initialize()?;

    let verb = wide("open");
    let file = wide(&app.path);
    let parameters = non_empty(app.args.clone()).map(|args| wide(&args));

    let result = unsafe {
        ShellExecuteW(
            None,
            PCWSTR::from_raw(verb.as_ptr()),
            PCWSTR::from_raw(file.as_ptr()),
            parameters
                .as_ref()
                .map_or(PCWSTR::null(), |value| PCWSTR::from_raw(value.as_ptr())),
            PCWSTR::null(),
            SW_SHOWNORMAL,
        )
    };

    // The return value is a fake handle, not a real one: anything up to 32 is
    // one of the ShellExecute error codes.
    if result.0 as isize <= 32 {
        eprintln!(
            "browser_app_shell_open_failed id={} code={}",
            app.id, result.0 as isize
        );
        return Err(failure(
            CODE_SPAWN_FAILED,
            "The shortcut could not be opened.",
        ));
    }

    Ok(())
}

#[cfg(windows)]
fn wide(value: &str) -> Vec<u16> {
    value.encode_utf16().chain(std::iter::once(0)).collect()
}

/// A COM initialization on this thread. `CoInitializeEx` is reference counted,
/// so it is undone only when this guard performed the call;
/// `RPC_E_CHANGED_MODE` means the thread is already initialized in another
/// apartment and must not be uninitialized here.
#[cfg(windows)]
struct ComGuard {
    uninitialize: bool,
}

#[cfg(windows)]
impl ComGuard {
    fn initialize() -> Result<Self, String> {
        use windows::Win32::Foundation::RPC_E_CHANGED_MODE;
        use windows::Win32::System::Com::{CoInitializeEx, COINIT_MULTITHREADED};

        let result = unsafe { CoInitializeEx(None, COINIT_MULTITHREADED) };
        if result.is_ok() {
            Ok(Self { uninitialize: true })
        } else if result.0 == RPC_E_CHANGED_MODE.0 {
            Ok(Self {
                uninitialize: false,
            })
        } else {
            Err(failure(
                CODE_SPAWN_FAILED,
                format!("COM initialization failed: {result:?}"),
            ))
        }
    }
}

#[cfg(windows)]
impl Drop for ComGuard {
    fn drop(&mut self) {
        if self.uninitialize {
            unsafe { windows::Win32::System::Com::CoUninitialize() };
        }
    }
}

/// Splits a command-line string into separate arguments without a shell:
/// whitespace separates, double quotes group (and are removed), and `\"` is a
/// literal quote inside or outside quotes. No other escaping is interpreted.
#[cfg_attr(not(windows), allow(dead_code))]
fn split_args(raw: &str) -> Vec<String> {
    let mut args = Vec::new();
    let mut current = String::new();
    let mut quoted = false;
    let mut has_token = false;
    let mut chars = raw.chars().peekable();

    while let Some(ch) = chars.next() {
        match ch {
            '\\' if chars.peek() == Some(&'"') => {
                current.push('"');
                has_token = true;
                chars.next();
            }
            '"' => {
                quoted = !quoted;
                has_token = true;
            }
            ch if ch.is_whitespace() && !quoted => {
                if has_token {
                    args.push(std::mem::take(&mut current));
                    has_token = false;
                }
            }
            ch => {
                current.push(ch);
                has_token = true;
            }
        }
    }

    if has_token {
        args.push(current);
    }
    args
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::AtomicU32;

    static TEST_SEQ: AtomicU32 = AtomicU32::new(0);

    fn temp_dir(tag: &str) -> PathBuf {
        let seq = TEST_SEQ.fetch_add(1, Ordering::Relaxed);
        let dir = std::env::temp_dir().join(format!(
            "wh-browser-apps-{tag}-{}-{seq}",
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).expect("the temp directory is creatable");
        dir
    }

    fn app(id: &str, label: &str, path: &str) -> LocalApp {
        LocalApp {
            id: id.to_string(),
            label: label.to_string(),
            path: path.to_string(),
            args: None,
            workdir: None,
            icon: None,
        }
    }

    /// A real file with the given name, so `available` has something to find.
    fn touch(dir: &Path, name: &str) -> String {
        let path = dir.join(name);
        fs::write(&path, b"").expect("the file is creatable");
        path.to_string_lossy().into_owned()
    }

    fn error_code(error: &str) -> String {
        serde_json::from_str::<serde_json::Value>(error)
            .ok()
            .and_then(|value| {
                value
                    .get("code")
                    .and_then(|code| code.as_str())
                    .map(str::to_string)
            })
            .unwrap_or_default()
    }

    fn has_temp_file(dir: &Path) -> bool {
        fs::read_dir(dir)
            .expect("the temp directory is readable")
            .filter_map(Result::ok)
            .any(|entry| entry.file_name().to_string_lossy().ends_with(".tmp"))
    }

    #[test]
    fn a_first_run_reads_an_empty_list_without_creating_a_file() {
        let dir = temp_dir("first-run");
        let view = load_in(&dir).expect("an absent file is not an error");
        assert_eq!(view.version, 1);
        assert!(view.apps.is_empty());
        assert!(!view.recovered);
        assert!(!apps_path_in(&dir).exists());

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn saved_apps_round_trip_and_sort_by_label_case_insensitively() {
        let dir = temp_dir("round-trip");
        let alpha = touch(&dir, "alpha.exe");
        let beta = touch(&dir, "beta.exe");

        save_in(&dir, app("", "Zulu", &alpha)).expect("the first app is saved");
        save_in(&dir, app("", "alpha", &beta)).expect("the second app is saved");

        let view = load_in(&dir).expect("the file is readable");
        let labels: Vec<&str> = view
            .apps
            .iter()
            .map(|entry| entry.app.label.as_str())
            .collect();
        assert_eq!(labels, vec!["alpha", "Zulu"]);
        assert!(view.apps.iter().all(|entry| entry.available));
        assert!(!has_temp_file(&dir));

        let text = fs::read_to_string(apps_path_in(&dir)).expect("the file is readable");
        assert!(!text.contains("available"));
        assert!(!text.contains("recovered"));

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn saving_an_existing_id_replaces_it_in_place() {
        let dir = temp_dir("update");
        let first = touch(&dir, "first.exe");
        let second = touch(&dir, "second.exe");

        let saved = save_in(&dir, app("a_aaaaaa", "First", &first)).expect("the app is saved");
        assert_eq!(saved.apps.len(), 1);

        let saved = save_in(&dir, app("a_aaaaaa", "Renamed", &second)).expect("the app is updated");
        assert_eq!(saved.apps.len(), 1);
        assert_eq!(saved.apps[0].app.label, "Renamed");
        assert_eq!(saved.apps[0].app.path, second);

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn generated_ids_are_unique_and_prefixed() {
        let dir = temp_dir("ids");
        for index in 0..20 {
            let path = touch(&dir, &format!("app{index}.exe"));
            save_in(&dir, app("", &format!("App {index}"), &path)).expect("the app is saved");
        }

        let view = load_in(&dir).expect("the file is readable");
        let ids: HashSet<&str> = view
            .apps
            .iter()
            .map(|entry| entry.app.id.as_str())
            .collect();
        assert_eq!(ids.len(), 20);
        for id in ids {
            assert!(id.starts_with("a_"));
            assert_eq!(id.len(), 8);
            assert!(id[2..]
                .chars()
                .all(|ch| ch.is_ascii_hexdigit() && !ch.is_ascii_uppercase()));
        }

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn availability_follows_the_file_system_and_is_not_written_back() {
        let dir = temp_dir("availability");
        let present = touch(&dir, "present.exe");
        let missing = dir.join("missing.exe").to_string_lossy().into_owned();

        save_in(&dir, app("a_aaaaaa", "Present", &present)).expect("the present app is saved");
        save_in(&dir, app("a_bbbbbb", "Missing", &missing)).expect("the missing app is saved");

        let view = load_in(&dir).expect("the file is readable");
        let present_entry = view
            .apps
            .iter()
            .find(|entry| entry.app.id == "a_aaaaaa")
            .expect("the present app is listed");
        let missing_entry = view
            .apps
            .iter()
            .find(|entry| entry.app.id == "a_bbbbbb")
            .expect("the missing app is kept");
        assert!(present_entry.available);
        assert!(!missing_entry.available);

        // Still there after a reload: an unavailable entry is never dropped.
        let again = load_in(&dir).expect("the file is readable");
        assert_eq!(again.apps.len(), 2);

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn only_exe_and_lnk_paths_are_accepted() {
        let dir = temp_dir("extensions");
        let exe = touch(&dir, "APP.EXE");
        let lnk = dir.join("Shortcut.LNK").to_string_lossy().into_owned();
        let text = touch(&dir, "notes.txt");

        save_in(&dir, app("", "Upper exe", &exe)).expect("an .EXE is accepted");
        save_in(&dir, app("", "Upper lnk", &lnk)).expect("a .LNK is accepted");

        let error = save_in(&dir, app("", "Text", &text)).expect_err("a .txt is refused");
        assert_eq!(error_code(&error), "invalid-input");

        let error = save_in(&dir, app("", "Blank", "   ")).expect_err("a blank path is refused");
        assert_eq!(error_code(&error), "invalid-input");

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_corrupt_file_is_set_aside_and_reported_as_recovered() {
        let dir = temp_dir("corrupt");
        fs::write(apps_path_in(&dir), b"not json at all").expect("the corrupt file is written");

        let view = load_in(&dir).expect("a corrupt file is recovered, not fatal");
        assert!(view.recovered);
        assert!(view.apps.is_empty());
        assert!(!apps_path_in(&dir).exists());
        let backups = fs::read_dir(&dir)
            .expect("the temp directory is readable")
            .filter_map(Result::ok)
            .filter(|entry| {
                entry
                    .file_name()
                    .to_string_lossy()
                    .starts_with("apps.json.bak-")
            })
            .count();
        assert_eq!(backups, 1);

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_newer_version_is_refused_without_touching_the_file() {
        let dir = temp_dir("newer-version");
        let target = apps_path_in(&dir);
        let bytes = br#"{"version":7,"apps":[],"future":{}}"#;
        fs::write(&target, bytes).expect("the newer file is written");

        let error = load_in(&dir).expect_err("a newer version is refused");
        assert_eq!(error_code(&error), "unsupported-version");
        assert_eq!(fs::read(&target).expect("the file is readable"), bytes);

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn more_than_the_cap_is_refused_instead_of_truncated() {
        let dir = temp_dir("cap");
        for index in 0..MAX_ENTRIES {
            let path = touch(&dir, &format!("app{index}.exe"));
            save_in(&dir, app(&format!("a_{index:06x}"), "App", &path)).expect("the app is saved");
        }

        let path = touch(&dir, "overflow.exe");
        let error =
            save_in(&dir, app("a_ffffff", "Overflow", &path)).expect_err("the list is too large");
        assert_eq!(error_code(&error), "invalid-input");

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn removing_an_unknown_id_is_not_an_error() {
        let dir = temp_dir("remove");
        let path = touch(&dir, "app.exe");
        save_in(&dir, app("a_aaaaaa", "App", &path)).expect("the app is saved");

        let view = remove_in(&dir, "a_zzzzzz").expect("a missing id is tolerated");
        assert_eq!(view.apps.len(), 1);

        let view = remove_in(&dir, "a_aaaaaa").expect("the app is removed");
        assert!(view.apps.is_empty());

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn launching_a_missing_path_reports_app_missing() {
        let dir = temp_dir("launch-missing");
        let missing = dir.join("gone.exe").to_string_lossy().into_owned();
        save_in(&dir, app("a_aaaaaa", "Gone", &missing)).expect("the app is saved");

        let error = launch_in(&dir, "a_aaaaaa").expect_err("a dead path is refused");
        assert_eq!(error_code(&error), "app-missing");

        let error = launch_in(&dir, "a_zzzzzz").expect_err("an unknown id is refused");
        assert_eq!(error_code(&error), "not-found");

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn split_args_groups_quoted_text_and_unescapes_quotes() {
        assert!(split_args("").is_empty());
        assert!(split_args("   ").is_empty());
        assert_eq!(split_args("-a  b"), vec!["-a", "b"]);
        assert_eq!(split_args(r#"-a "b c" d"#), vec!["-a", "b c", "d"]);
        assert_eq!(split_args(r#""a \"b\"" c"#), vec![r#"a "b""#, "c"]);
        assert_eq!(split_args(r#""""#), vec![""]);
        assert_eq!(split_args(r#"C:\path\to\file"#), vec![r#"C:\path\to\file"#]);
    }

    #[cfg(windows)]
    #[test]
    #[ignore = "starts a real process"]
    fn launching_an_exe_starts_it() {
        let dir = temp_dir("launch-exe");
        let mut entry = app("a_aaaaaa", "Cmd", r"C:\Windows\System32\cmd.exe");
        entry.args = Some("/c exit".to_string());

        save_in(&dir, entry).expect("the app is saved");
        launch_in(&dir, "a_aaaaaa").expect("cmd starts");

        let _ = fs::remove_dir_all(&dir);
    }

    #[cfg(windows)]
    #[test]
    #[ignore = "opens a real shortcut through the shell"]
    fn launching_a_shortcut_uses_the_shell() {
        let Some(shortcut) = first_start_menu_shortcut() else {
            return;
        };
        let dir = temp_dir("launch-lnk");
        save_in(&dir, app("a_aaaaaa", "Shortcut", &shortcut)).expect("the app is saved");
        launch_in(&dir, "a_aaaaaa").expect("the shortcut opens");

        let _ = fs::remove_dir_all(&dir);
    }

    #[cfg(windows)]
    fn first_start_menu_shortcut() -> Option<String> {
        let root = std::env::var_os("ProgramData")?;
        let programs = Path::new(&root).join("Microsoft/Windows/Start Menu/Programs");
        walk_for_shortcut(&programs, 0)
    }

    #[cfg(windows)]
    fn walk_for_shortcut(dir: &Path, depth: usize) -> Option<String> {
        let entries = fs::read_dir(dir).ok()?;
        let mut subdirectories = Vec::new();
        for entry in entries.filter_map(Result::ok) {
            let path = entry.path();
            if path.is_dir() && depth < 2 {
                subdirectories.push(path);
            } else if path
                .extension()
                .is_some_and(|extension| extension.eq_ignore_ascii_case("lnk"))
            {
                return Some(path.to_string_lossy().into_owned());
            }
        }
        subdirectories
            .into_iter()
            .find_map(|subdirectory| walk_for_shortcut(&subdirectory, depth + 1))
    }
}
