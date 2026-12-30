//! Markdown file-type registration and standalone document windows.
//!
//! Registering `.md` / `.markdown` writes `HKCU\Software\Classes` only: a
//! `WingHarness.Markdown` ProgID with its icon and open command, an
//! `OpenWithProgids` value on both extensions (which is what puts WingHarness
//! in the "Open with" list), the shared `Applications\wingharness.exe` entry
//! and the two `SupportedTypes` keys. The explicit associate action also points
//! the extensions' default handler at the ProgID and backs up the previous
//! values so disabling can put them back.
//!
//! The same module parses Markdown paths out of argv (cold start and forwarded
//! single-instance launches) and opens separate windows or one tabbed window.

use std::path::{Path, PathBuf};
use std::sync::Mutex;

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager, WebviewUrl, WebviewWindow, WebviewWindowBuilder};

/// The extensions a registered Markdown file can have.
#[cfg_attr(not(any(windows, test)), allow(dead_code))]
pub const MD_EXTENSIONS: [&str; 2] = ["md", "markdown"];

/// The ProgID that carries the open command and the document icon.
#[cfg_attr(not(any(windows, test)), allow(dead_code))]
const PROGID: &str = "WingHarness.Markdown";
/// The shared executable entry that gives the "Open with" chooser its name.
/// The archive integration writes the same key, so only our values are removed.
#[cfg_attr(not(any(windows, test)), allow(dead_code))]
const APPLICATION_KEY: &str = "Applications\\wingharness.exe";
#[cfg_attr(not(any(windows, test)), allow(dead_code))]
const CLASSES: &str = "Software\\Classes";
/// Where an association write records an extension's previous default ProgID
/// and icon (inside the ProgID tree, so removing it removes the backup too).
#[cfg_attr(not(any(windows, test)), allow(dead_code))]
const ASSOCIATION_BACKUP: &str = "WingHarness.Markdown\\Associations";
/// The bundled Markdown document icon. Until a build ships it the executable's
/// own icon is registered.
#[cfg_attr(not(any(windows, test)), allow(dead_code))]
const MD_ICON_RELATIVE: &str = "resources\\file-icons\\md.ico";
const WINDOW_LABEL_PREFIX: &str = "md-file-";
const SHARED_WINDOW: &str = "md-file-shared";
// A launch can reach the shared window before its webview starts listening.
static PENDING_PATHS: Mutex<Vec<String>> = Mutex::new(Vec::new());
/// A single launch never carries more documents than this.
const MAX_MD_PATHS: usize = 20;

#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct FileAssociationStatus {
    pub supported: bool,
    pub enabled: bool,
}

#[derive(Serialize, Deserialize, Clone, Copy, Default, Debug, PartialEq)]
#[serde(default, rename_all = "camelCase")]
struct AssociationPrefs {
    md: bool,
}

fn prefs_path() -> PathBuf {
    crate::config::dir().join("file-association.json")
}

fn load_prefs() -> AssociationPrefs {
    let path = prefs_path();
    let Ok(bytes) = std::fs::read(&path) else {
        return AssociationPrefs::default();
    };
    serde_json::from_slice(&bytes).unwrap_or_default()
}

fn save_prefs(prefs: AssociationPrefs) -> Result<(), String> {
    let path = prefs_path();
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent)
            .map_err(|error| format!("Failed to create {}: {error}", parent.display()))?;
    }
    let json = serde_json::to_vec_pretty(&prefs)
        .map_err(|error| format!("Failed to encode file association preferences: {error}"))?;
    let temp = PathBuf::from(format!("{}.tmp", path.display()));
    std::fs::write(&temp, json)
        .map_err(|error| format!("Failed to write {}: {error}", temp.display()))?;
    std::fs::rename(&temp, &path)
        .map_err(|error| format!("Failed to replace {}: {error}", path.display()))?;
    Ok(())
}

/// The icon value for the ProgID and its extensions: the bundled Markdown icon
/// when present, otherwise the executable's own icon.
#[cfg_attr(not(any(windows, test)), allow(dead_code))]
fn icon_value(exe: &Path) -> String {
    if let Some(dir) = exe.parent() {
        let bundled = dir.join(MD_ICON_RELATIVE);
        if bundled.is_file() {
            return format!("\"{}\",0", bundled.display());
        }
    }
    format!("\"{}\",0", exe.display())
}

/// The key list as `(key below HKCU\Software\Classes, value name, value)`; an
/// empty value name addresses the key's default value. Kept free of registry
/// calls so the tests can cover it on any platform.
#[cfg_attr(not(any(windows, test)), allow(dead_code))]
fn manifest(exe: &Path) -> Vec<(String, String, String)> {
    let exe_text = exe.display().to_string();
    let open_command = format!("\"{exe_text}\" \"%1\"");
    let icon = icon_value(exe);
    let mut entries = vec![
        (
            PROGID.to_string(),
            String::new(),
            "WingHarness Markdown".to_string(),
        ),
        (
            format!("{PROGID}\\DefaultIcon"),
            String::new(),
            icon.clone(),
        ),
        (
            format!("{PROGID}\\shell\\open\\command"),
            String::new(),
            open_command.clone(),
        ),
        (
            APPLICATION_KEY.to_string(),
            "FriendlyAppName".to_string(),
            "WingHarness".to_string(),
        ),
        (
            format!("{APPLICATION_KEY}\\DefaultIcon"),
            String::new(),
            icon,
        ),
        (
            format!("{APPLICATION_KEY}\\shell\\open\\command"),
            String::new(),
            open_command,
        ),
    ];
    for extension in MD_EXTENSIONS {
        entries.push((
            format!(".{extension}\\OpenWithProgids"),
            PROGID.to_string(),
            String::new(),
        ));
        entries.push((
            format!("{APPLICATION_KEY}\\SupportedTypes\\.{extension}"),
            String::new(),
            String::new(),
        ));
    }
    entries
}

/// Whether the registration is on. Non-Windows answers `supported: false`.
pub fn md_status() -> FileAssociationStatus {
    #[cfg(not(windows))]
    {
        FileAssociationStatus {
            supported: false,
            enabled: false,
        }
    }
    #[cfg(windows)]
    {
        use windows_registry::CURRENT_USER;

        let command_ok = CURRENT_USER
            .open(format!("{CLASSES}\\{PROGID}\\shell\\open\\command"))
            .and_then(|key| key.get_string(""))
            .map(|command| !command.trim().is_empty())
            .unwrap_or(false);
        let open_with_ok = MD_EXTENSIONS.iter().all(|extension| {
            CURRENT_USER
                .open(format!("{CLASSES}\\.{extension}\\OpenWithProgids"))
                .and_then(|key| key.get_string(PROGID))
                .is_ok()
        });
        FileAssociationStatus {
            supported: true,
            enabled: command_ok && open_with_ok,
        }
    }
}

/// Turn the Markdown registration on or off and persist the desired state.
pub fn set_md_enabled(enabled: bool) -> Result<FileAssociationStatus, String> {
    #[cfg(not(windows))]
    {
        let _ = enabled;
        Ok(md_status())
    }
    #[cfg(windows)]
    {
        windows_set_enabled(enabled)
    }
}

/// Make WingHarness the default handler for `.md` and `.markdown` and point
/// their icons at the document icon, recording the previous values first.
pub fn associate_md() -> Result<FileAssociationStatus, String> {
    #[cfg(not(windows))]
    {
        Ok(md_status())
    }
    #[cfg(windows)]
    {
        let exe = current_exe()?;
        windows_set_enabled(true)?;
        if let Err(error) = write_associations(&exe) {
            eprintln!("md_association_write_failed error={error}");
            return Err("The Markdown file associations could not be registered.".to_string());
        }
        notify_shell_changed();
        Ok(md_status())
    }
}

/// Rewrite the registered keys on startup when the user left the switch on, so
/// a moved or upgraded executable never leaves a stale command behind.
pub fn restore_md_association_at_startup() {
    if !load_prefs().md {
        return;
    }
    if let Err(error) = set_md_enabled(true) {
        eprintln!("md_association_restore_failed error={error}");
    }
}

#[tauri::command]
pub fn md_association_status() -> FileAssociationStatus {
    md_status()
}

#[tauri::command]
pub fn md_association_set(enabled: bool) -> Result<FileAssociationStatus, String> {
    set_md_enabled(enabled)
}

#[tauri::command]
pub fn md_association_associate() -> Result<FileAssociationStatus, String> {
    associate_md()
}

#[cfg(windows)]
fn current_exe() -> Result<PathBuf, String> {
    std::env::current_exe().map_err(|error| {
        eprintln!("md_association_exe_failed error={error}");
        "The application path could not be resolved.".to_string()
    })
}

#[cfg(windows)]
fn windows_set_enabled(enabled: bool) -> Result<FileAssociationStatus, String> {
    let exe = current_exe()?;

    if enabled {
        if let Err(error) = write_manifest(&exe) {
            eprintln!("md_association_write_failed error={error}");
            return Err("The Markdown file association could not be registered.".to_string());
        }
    } else {
        remove_manifest();
    }

    // Verify before persisting: a registry that could not be updated must not
    // leave the preferences claiming otherwise.
    let status = md_status();
    if enabled && !status.enabled {
        eprintln!("md_association_verify_failed enabled=true");
        return Err(
            "The Markdown file association was written but cannot be read back.".to_string(),
        );
    }
    if !enabled && status.enabled {
        eprintln!("md_association_verify_failed enabled=false");
        return Err("The Markdown file association could not be removed.".to_string());
    }

    if let Err(error) = save_prefs(AssociationPrefs { md: enabled }) {
        eprintln!("md_association_prefs_failed error={error}");
        // Keep the registry and the saved preference in agreement.
        if enabled {
            remove_manifest();
        } else if let Err(error) = write_manifest(&exe) {
            eprintln!("md_association_restore_failed error={error}");
        }
        return Err(error);
    }

    notify_shell_changed();
    Ok(status)
}

#[cfg(windows)]
enum AssociationUndo {
    Value {
        path: String,
        previous: Option<String>,
    },
    /// A `DefaultIcon` subkey this run created; rollback removes it.
    Key(String),
}

#[cfg(windows)]
fn write_manifest(exe: &Path) -> Result<(), String> {
    use windows_registry::CURRENT_USER;

    let mut created: Vec<String> = Vec::new();
    let mut replaced: Vec<(String, String, Option<String>)> = Vec::new();

    for (relative, name, value) in manifest(exe) {
        let path = format!("{CLASSES}\\{relative}");
        let existed = CURRENT_USER.open(&path).is_ok();
        let key = match CURRENT_USER.create(&path) {
            Ok(key) => key,
            Err(error) => {
                roll_back(&created, &replaced);
                return Err(format!("Cannot create HKCU\\{path}: {error}"));
            }
        };

        if created.iter().any(|known| known == &path) {
            // The tree belongs to this run; removing it undoes the value too.
        } else if existed {
            if !replaced
                .iter()
                .any(|(key_path, value_name, _)| key_path == &path && value_name == &name)
            {
                replaced.push((path.clone(), name.clone(), key.get_string(&name).ok()));
            }
        } else {
            created.push(path.clone());
        }

        if let Err(error) = key.set_string(&name, &value) {
            roll_back(&created, &replaced);
            return Err(format!(
                "Cannot write HKCU\\{path} value \"{name}\": {error}"
            ));
        }
    }

    Ok(())
}

#[cfg(windows)]
fn roll_back(created: &[String], replaced: &[(String, String, Option<String>)]) {
    use windows_registry::CURRENT_USER;

    for (path, name, previous) in replaced {
        let Some(key) = open_for_write(path) else {
            continue;
        };
        let result = match previous {
            Some(value) => key.set_string(name, value),
            None => key.remove_value(name),
        };
        if let Err(error) = result {
            eprintln!("md_association_rollback_value_failed path={path} name={name} error={error}");
        }
    }

    for path in created.iter().rev() {
        if let Err(error) = CURRENT_USER.remove_tree(path) {
            eprintln!("md_association_rollback_key_failed path={path} error={error}");
        }
    }
}

#[cfg(windows)]
fn remove_manifest() {
    restore_associations();

    remove_tree(&format!("{CLASSES}\\{PROGID}"));

    for extension in MD_EXTENSIONS {
        let path = format!("{CLASSES}\\.{extension}\\OpenWithProgids");
        let Some(key) = open_for_write(&path) else {
            continue;
        };
        if key.get_value(PROGID).is_err() {
            continue;
        }
        if let Err(error) = key.remove_value(PROGID) {
            eprintln!("md_association_remove_value_failed path={path} error={error}");
        }
        remove_tree(&format!(
            "{CLASSES}\\{APPLICATION_KEY}\\SupportedTypes\\.{extension}"
        ));
    }

    // The Applications key is shared with the archive integration; when that
    // integration is off, its values belong to this registration alone.
    if !archive_core::integration::status().enabled {
        remove_tree(&format!("{CLASSES}\\{APPLICATION_KEY}"));
    }
}

#[cfg(windows)]
fn write_associations(exe: &Path) -> Result<(), String> {
    use windows_registry::CURRENT_USER;

    let backup_path = format!("{CLASSES}\\{ASSOCIATION_BACKUP}");
    let backup = CURRENT_USER
        .create(&backup_path)
        .map_err(|error| format!("Cannot create HKCU\\{backup_path}: {error}"))?;
    let icon = icon_value(exe);
    let mut undo: Vec<AssociationUndo> = Vec::new();

    for extension in MD_EXTENSIONS {
        let path = format!("{CLASSES}\\.{extension}");
        let Some(key) = open_for_write(&path) else {
            undo_associations(&undo);
            return Err(format!("Cannot open HKCU\\{path} for writing"));
        };
        let previous = key.get_string("").ok();
        if previous.as_deref() != Some(PROGID) {
            if let Err(error) = remember_association(&backup, extension, &previous) {
                undo_associations(&undo);
                return Err(error);
            }
            undo.push(AssociationUndo::Value {
                path: path.clone(),
                previous,
            });
            if let Err(error) = key.set_string("", PROGID) {
                undo_associations(&undo);
                return Err(format!("Cannot write HKCU\\{path} default value: {error}"));
            }
        }

        let icon_path = format!("{path}\\DefaultIcon");
        let icon_existed = CURRENT_USER.open(&icon_path).is_ok();
        let icon_key = match CURRENT_USER.create(&icon_path) {
            Ok(icon_key) => icon_key,
            Err(error) => {
                undo_associations(&undo);
                return Err(format!("Cannot create HKCU\\{icon_path}: {error}"));
            }
        };
        let previous_icon = icon_key.get_string("").ok();
        if previous_icon.as_deref() == Some(icon.as_str()) {
            continue;
        }
        if let Err(error) =
            remember_association(&backup, &format!("{extension}_icon"), &previous_icon)
        {
            undo_associations(&undo);
            return Err(error);
        }
        // The written value marks the icon as ours, so disable does not undo a
        // later change the user made elsewhere.
        if let Err(error) = backup.set_string(&format!("{extension}_own"), &icon) {
            undo_associations(&undo);
            return Err(format!(
                "Cannot write HKCU\\{backup_path} value \"{extension}_own\": {error}"
            ));
        }
        if !icon_existed {
            undo.push(AssociationUndo::Key(icon_path.clone()));
        }
        undo.push(AssociationUndo::Value {
            path: icon_path.clone(),
            previous: previous_icon,
        });
        if let Err(error) = icon_key.set_string("", &icon) {
            undo_associations(&undo);
            return Err(format!(
                "Cannot write HKCU\\{icon_path} default value: {error}"
            ));
        }
    }

    Ok(())
}

#[cfg(windows)]
fn remember_association(
    backup: &windows_registry::Key,
    name: &str,
    previous: &Option<String>,
) -> Result<(), String> {
    if backup.get_value(name).is_ok() {
        return Ok(());
    }
    backup
        .set_string(name, previous.as_deref().unwrap_or(""))
        .map_err(|error| {
            format!("Cannot write HKCU\\{CLASSES}\\{ASSOCIATION_BACKUP} value \"{name}\": {error}")
        })
}

#[cfg(windows)]
fn undo_associations(undo: &[AssociationUndo]) {
    use windows_registry::CURRENT_USER;

    for item in undo.iter().rev() {
        match item {
            AssociationUndo::Value { path, previous } => {
                let Some(key) = open_for_write(path) else {
                    continue;
                };
                let result = match previous {
                    Some(value) => key.set_string("", value),
                    None => key.remove_value(""),
                };
                if let Err(error) = result {
                    eprintln!("md_association_rollback_failed path={path} error={error}");
                }
            }
            AssociationUndo::Key(path) => {
                if let Err(error) = CURRENT_USER.remove_tree(path) {
                    eprintln!("md_association_rollback_key_failed path={path} error={error}");
                }
            }
        }
    }
}

#[cfg(windows)]
fn restore_associations() {
    use windows_registry::CURRENT_USER;

    let backup_path = format!("{CLASSES}\\{ASSOCIATION_BACKUP}");
    let Ok(backup) = CURRENT_USER.open(&backup_path) else {
        return;
    };

    for extension in MD_EXTENSIONS {
        if let Ok(previous) = backup.get_string(extension) {
            let path = format!("{CLASSES}\\.{extension}");
            if let Some(key) = open_for_write(&path) {
                if key.get_string("").ok().as_deref() == Some(PROGID) {
                    let result = if previous.is_empty() {
                        key.remove_value("")
                    } else {
                        key.set_string("", &previous)
                    };
                    if let Err(error) = result {
                        eprintln!("md_association_restore_failed path={path} error={error}");
                    }
                }
            }
        }

        let Ok(own) = backup.get_string(&format!("{extension}_own")) else {
            continue;
        };
        let icon_path = format!("{CLASSES}\\.{extension}\\DefaultIcon");
        let Some(key) = open_for_write(&icon_path) else {
            continue;
        };
        if key.get_string("").ok().as_deref() != Some(own.as_str()) {
            continue;
        }
        let previous = backup
            .get_string(&format!("{extension}_icon"))
            .unwrap_or_default();
        let result = if previous.is_empty() {
            key.remove_value("")
        } else {
            key.set_string("", &previous)
        };
        if let Err(error) = result {
            eprintln!("md_association_icon_restore_failed path={icon_path} error={error}");
        }
    }
}

#[cfg(windows)]
fn open_for_write(path: &str) -> Option<windows_registry::Key> {
    use windows_registry::CURRENT_USER;

    CURRENT_USER.options().read().write().open(path).ok()
}

#[cfg(windows)]
fn remove_tree(path: &str) {
    use windows_registry::CURRENT_USER;

    if CURRENT_USER.open(path).is_err() {
        return;
    }
    if let Err(error) = CURRENT_USER.remove_tree(path) {
        eprintln!("md_association_remove_key_failed path={path} error={error}");
    }
}

#[cfg(windows)]
fn notify_shell_changed() {
    use windows::Win32::UI::Shell::{SHChangeNotify, SHCNE_ASSOCCHANGED, SHCNF_IDLIST};

    // The signature takes optional item pointers; an association change needs
    // neither.
    unsafe { SHChangeNotify(SHCNE_ASSOCCHANGED, SHCNF_IDLIST, None, None) };
}

// ---------------------------------------------------------------------------
// Launching document windows
// ---------------------------------------------------------------------------

/// Markdown document paths carried by argv. A caller that forgot to drop
/// `argv[0]` is tolerated (a leading executable is skipped); flags, missing or
/// relative paths and non-Markdown files are ignored.
pub fn md_paths_from_args(args: &[String]) -> Vec<String> {
    let args = match args.first() {
        Some(first) if first.to_ascii_lowercase().ends_with(".exe") => &args[1..],
        _ => args,
    };
    let mut paths: Vec<String> = Vec::new();
    for raw in args {
        let trimmed = raw.trim().trim_matches('"');
        if trimmed.is_empty() || trimmed.starts_with('-') {
            continue;
        }
        if trimmed.contains(['\r', '\n']) || !is_markdown_path(trimmed) {
            continue;
        }
        if !is_absolute_path(trimmed) || !Path::new(trimmed).is_file() {
            continue;
        }
        if paths
            .iter()
            .any(|known| known.eq_ignore_ascii_case(trimmed))
        {
            continue;
        }
        if paths.len() >= MAX_MD_PATHS {
            break;
        }
        paths.push(trimmed.to_string());
    }
    paths
}

fn is_markdown_path(path: &str) -> bool {
    let lower = path.to_ascii_lowercase();
    MD_EXTENSIONS
        .iter()
        .any(|extension| lower.ends_with(&format!(".{extension}")))
}

#[cfg(windows)]
fn is_absolute_path(path: &str) -> bool {
    let bytes = path.as_bytes();
    if bytes.len() >= 3
        && bytes[0].is_ascii_alphabetic()
        && bytes[1] == b':'
        && (bytes[2] == b'\\' || bytes[2] == b'/')
    {
        return true;
    }
    (path.starts_with(r"\\") || path.starts_with("//")) && path.len() > 2
}

#[cfg(not(windows))]
fn is_absolute_path(path: &str) -> bool {
    path.starts_with('/')
}

/// The stable label for one document: the same path (ignoring case) maps to the
/// same window, so a second double-click focuses the open one.
fn md_window_label(path: &str) -> String {
    let mut hash: u64 = 0xcbf29ce484222325;
    for unit in path.to_lowercase().encode_utf16() {
        hash ^= u64::from(unit);
        hash = hash.wrapping_mul(0x100000001b3);
    }
    format!("{WINDOW_LABEL_PREFIX}{hash:016x}")
}

/// Only the shared document window may consume forwarded file paths.
#[tauri::command]
pub fn md_launch_drain(window: WebviewWindow) -> Vec<String> {
    if window.label() != SHARED_WINDOW {
        return Vec::new();
    }
    std::mem::take(&mut *PENDING_PATHS.lock().unwrap_or_else(|e| e.into_inner()))
}

pub fn open_md_paths(app: &AppHandle, paths: &[String]) {
    if paths.is_empty() {
        return;
    }
    // A second Windows startup forwards argv to the first process through
    // `WM_COPYDATA` on the single-instance message window. That message runs on
    // the main thread's event loop; calling WebviewWindowBuilder::build from
    // inside it would re-enter the Win32 window procedure and hang.
    let handle = app.clone();
    let paths = paths.to_vec();
    let _ = app.run_on_main_thread(move || {
        let reuse = md_editor_core::settings::get().is_ok_and(|s| s.view.reuse_file_window);
        if reuse {
            PENDING_PATHS
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .extend(paths);
            open_md_window(&handle, SHARED_WINDOW, "/md-file-window".into());
        } else {
            for path in paths {
                let encoded: String =
                    url::form_urlencoded::byte_serialize(path.as_bytes()).collect();
                open_md_window(
                    &handle,
                    &md_window_label(&path),
                    format!("/md-file-window?path={encoded}"),
                );
            }
        }
    });
}

fn open_md_window(app: &AppHandle, label: &str, url: String) {
    if let Some(window) = app.get_webview_window(label) {
        if label == SHARED_WINDOW {
            let _ = app.emit_to(label, "md-file:launch", ());
        }
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
        return;
    }

    match WebviewWindowBuilder::new(app, label, WebviewUrl::App(url.into()))
        .title("Markdown")
        .inner_size(1000.0, 760.0)
        .min_inner_size(560.0, 400.0)
        .decorations(false)
        .transparent(true)
        .shadow(false)
        .center()
        .build()
    {
        Ok(window) => {
            let _ = window.set_focus();
        }
        Err(error) => {
            eprintln!("md_file_window_failed label={label} error={error}");
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    const EXE: &str = r"C:\Program Files\WingHarness\wingharness.exe";

    fn find<'a>(entries: &'a [(String, String, String)], key: &str, name: &str) -> Option<&'a str> {
        entries
            .iter()
            .find(|(key_path, value_name, _)| key_path == key && value_name == name)
            .map(|(_, _, value)| value.as_str())
    }

    struct Scratch(PathBuf);

    impl Scratch {
        fn new(tag: &str) -> Self {
            let dir =
                std::env::temp_dir().join(format!("wh-md-assoc-{tag}-{}", std::process::id()));
            let _ = std::fs::remove_dir_all(&dir);
            std::fs::create_dir_all(&dir).unwrap();
            Self(dir)
        }
    }

    impl Drop for Scratch {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn manifest_registers_the_progid_extensions_and_application_entry() {
        let entries = manifest(Path::new(EXE));
        assert_eq!(
            find(&entries, "WingHarness.Markdown", ""),
            Some("WingHarness Markdown")
        );
        assert_eq!(
            find(&entries, r"WingHarness.Markdown\DefaultIcon", ""),
            Some(r#""C:\Program Files\WingHarness\wingharness.exe",0"#)
        );
        assert_eq!(
            find(&entries, r"WingHarness.Markdown\shell\open\command", ""),
            Some(r#""C:\Program Files\WingHarness\wingharness.exe" "%1""#)
        );
        for extension in MD_EXTENSIONS {
            assert_eq!(
                find(
                    &entries,
                    &format!(r".{extension}\OpenWithProgids"),
                    "WingHarness.Markdown"
                ),
                Some("")
            );
            assert_eq!(
                find(
                    &entries,
                    &format!(r"Applications\wingharness.exe\SupportedTypes\.{extension}"),
                    ""
                ),
                Some("")
            );
        }
        assert_eq!(
            find(&entries, r"Applications\wingharness.exe", "FriendlyAppName"),
            Some("WingHarness")
        );
    }

    #[test]
    fn icon_value_prefers_a_bundled_icon_when_present() {
        let scratch = Scratch::new("icon");
        let exe = scratch.0.join("wingharness.exe");
        std::fs::write(&exe, b"stub").unwrap();
        assert_eq!(icon_value(&exe), format!(r#""{}",0"#, exe.display()));

        let icons = scratch.0.join("resources").join("file-icons");
        std::fs::create_dir_all(&icons).unwrap();
        let icon = icons.join("md.ico");
        std::fs::write(&icon, b"stub").unwrap();
        assert_eq!(icon_value(&exe), format!(r#""{}",0"#, icon.display()));
    }

    #[test]
    fn md_paths_from_args_keeps_existing_markdown_files_only() {
        let scratch = Scratch::new("args");
        let note = scratch.0.join("note.md");
        let long = scratch.0.join("LONG.MARKDOWN");
        let text = scratch.0.join("note.txt");
        let missing = scratch.0.join("missing.md");
        for path in [&note, &long, &text] {
            std::fs::write(path, b"# note").unwrap();
        }

        let args: Vec<String> = vec![
            EXE.to_string(),
            "--flag".to_string(),
            text.display().to_string(),
            missing.display().to_string(),
            "relative.md".to_string(),
            note.display().to_string(),
            note.display().to_string(),
            format!(" \"{}\" ", long.display()),
        ];
        let paths = md_paths_from_args(&args);
        assert_eq!(
            paths,
            vec![note.display().to_string(), long.display().to_string()]
        );
    }

    #[test]
    fn md_paths_from_args_ignores_directories_and_plain_launches() {
        let scratch = Scratch::new("dirs");
        let folder = scratch.0.join("folder.md");
        std::fs::create_dir_all(&folder).unwrap();

        assert!(md_paths_from_args(&[EXE.to_string()]).is_empty());
        assert!(md_paths_from_args(&[EXE.to_string(), folder.display().to_string()]).is_empty());
        assert!(md_paths_from_args(&["--archive-extract-here".to_string()]).is_empty());
    }

    #[test]
    fn md_window_labels_are_stable_valid_and_case_insensitive() {
        let label = md_window_label(r"C:\Notes\A.md");
        assert!(label.starts_with("md-file-"));
        assert_eq!(label, md_window_label(r"c:\notes\a.md"));
        assert_ne!(label, md_window_label(r"C:\Notes\B.md"));
        let suffix = &label["md-file-".len()..];
        assert_eq!(suffix.len(), 16);
        assert!(suffix.chars().all(|ch| ch.is_ascii_hexdigit()));
    }
}
