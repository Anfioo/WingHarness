//! Minimal local PTY (cmd.exe on Windows) wired to xterm.js over Tauri events.
//!
//! Protocol:
//!  - frontend -> backend: `local_shell_start` / `local_shell_write` / `local_shell_resize` / `local_shell_kill`
//!  - backend -> frontend: event `local-shell-output`  { sessionId, data(base64) }
//!                         event `local-shell-exit`    { sessionId, code }

use std::io::{Read, Write};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::Duration;

use base64::engine::general_purpose::{STANDARD, STANDARD_NO_PAD};
use base64::Engine as _;
use portable_pty::{CommandBuilder, MasterPty, NativePtySystem, PtySize, PtySystem};
use serde::Serialize;
use tauri::{AppHandle, Emitter};

use crate::config::terminal::{TerminalAppearancePrefs, TerminalProfile, TerminalSettings};

/// The profiles read from a Windows Terminal `settings.json`.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TerminalWindowsImport {
    pub source: String,
    pub profiles: Vec<TerminalProfile>,
}

struct PtySession {
    writer: Mutex<Box<dyn Write + Send>>,
    master: Mutex<Box<dyn MasterPty + Send>>,
    child: Arc<Mutex<Box<dyn portable_pty::Child + Send>>>,
    /// Can kill while another thread is blocked in `child.wait()`.
    killer: Mutex<Box<dyn portable_pty::ChildKiller + Send + Sync>>,
    pid: Option<u32>,
}

static SESSIONS: OnceLock<Mutex<std::collections::HashMap<String, PtySession>>> = OnceLock::new();
static NEXT_ID: AtomicU64 = AtomicU64::new(1);

fn sessions() -> &'static Mutex<std::collections::HashMap<String, PtySession>> {
    SESSIONS.get_or_init(|| Mutex::new(std::collections::HashMap::new()))
}

/// Opens a pseudo-console.
///
/// With no `command` and no `command_line` this is the interactive shell the
/// terminal page uses. With `command` it runs that command line through the
/// shell and exits — the Scoop page uses it to stream an installer, and passes
/// the variables it needs through `env` rather than writing them into a script
/// file. With `command_line` the program is parsed according to the Windows
/// `CommandLineToArgvW` rules and spawned directly, without a shell.
#[tauri::command]
pub fn local_shell_start(
    app: AppHandle,
    cols: u16,
    rows: u16,
    command: Option<String>,
    cwd: Option<String>,
    env: Option<std::collections::HashMap<String, String>>,
    command_line: Option<String>,
) -> Result<String, String> {
    let pty_system = NativePtySystem::default();
    let pair = pty_system
        .openpty(PtySize {
            rows,
            cols,
            pixel_width: 0,
            pixel_height: 0,
        })
        .map_err(|e| e.to_string())?;

    let mut cmd = if let Some(line) = command_line
        .as_deref()
        .map(str::trim)
        .filter(|line| !line.is_empty())
    {
        // Windows Terminal profiles commonly use `%SystemRoot%` and other
        // environment variables in `commandline`; expand them the same way as
        // `startingDirectory` before handing the program to CreateProcessW.
        let expanded = expand_env_vars(line);
        let (program, args) = parse_command_line(&expanded)?;
        let mut cmd = CommandBuilder::new(program);
        for arg in args {
            cmd.arg(arg);
        }
        cmd
    } else {
        // On Windows launch cmd.exe; elsewhere fall back to $SHELL / /bin/sh.
        let shell = if cfg!(target_os = "windows") {
            std::env::var("COMSPEC").unwrap_or_else(|_| "cmd.exe".to_string())
        } else {
            std::env::var("SHELL").unwrap_or_else(|_| "/bin/sh".to_string())
        };
        let mut cmd = CommandBuilder::new(shell);
        if let Some(line) = command.as_deref() {
            if cfg!(target_os = "windows") {
                // `/d` skips AutoRun, which could otherwise run a user's startup
                // commands before ours; `/c` runs the line and exits.
                cmd.arg("/d");
                cmd.arg("/c");
            } else {
                cmd.arg("-c");
            }
            cmd.arg(line);
        }
        cmd
    };

    if let Some(dir) = cwd.as_deref().map(str::trim).filter(|dir| !dir.is_empty()) {
        cmd.cwd(expand_env_vars(dir));
    }
    // Programs that draw inline images identify the terminal through these
    // variables, and ConPTY exposes Windows Terminal's capabilities to them.
    // Caller-provided values still win.
    if cfg!(target_os = "windows") {
        cmd.env("TERM", "xterm-256color");
        cmd.env("COLORTERM", "truecolor");
        cmd.env("TERM_PROGRAM", "Windows Terminal");
        cmd.env("WT_SESSION", std::env::var("WT_SESSION").unwrap_or_else(|_| {
            format!("{:08x}-{:04x}-{:04x}-{:04x}-{:012x}", std::process::id(), 0, 0, 0, 0)
        }));
    }
    if let Some(values) = env {
        for (key, value) in values {
            cmd.env(key, value);
        }
    }

    let child = pair.slave.spawn_command(cmd).map_err(|e| e.to_string())?;
    // The slave side is owned by the spawned process; drop it in the parent.
    drop(pair.slave);

    let mut reader = pair.master.try_clone_reader().map_err(|e| e.to_string())?;
    let writer = pair.master.take_writer().map_err(|e| e.to_string())?;

    let id = NEXT_ID.fetch_add(1, Ordering::SeqCst);
    let session_id = format!("local-{id}");
    let pid = child.process_id();
    let killer = child.clone_killer();
    let child_shared: Arc<Mutex<Box<dyn portable_pty::Child + Send>>> = Arc::new(Mutex::new(child));

    sessions().lock().unwrap().insert(
        session_id.clone(),
        PtySession {
            writer: Mutex::new(writer),
            master: Mutex::new(pair.master),
            child: child_shared.clone(),
            killer: Mutex::new(killer),
            pid,
        },
    );

    // Pump PTY output onto the event bus. Only a real EOF (Ok(0)) ends the
    // pump; transient read errors (common on Windows ConPTY when a TUI child
    // takes over the console) are retried instead of killing the session.
    {
        let session_id = session_id.clone();
        let app = app.clone();
        std::thread::spawn(move || {
            let mut buf = [0u8; 8192];
            let mut consecutive_errors = 0u32;
            loop {
                match reader.read(&mut buf) {
                    Ok(0) => break,
                    Ok(n) => {
                        consecutive_errors = 0;
                        let payload = serde_json::json!({
                            "sessionId": session_id,
                            "data": STANDARD_NO_PAD.encode(&buf[..n]),
                        });
                        if app.emit("local-shell-output", payload).is_err() {
                            break;
                        }
                    }
                    Err(_) => {
                        consecutive_errors += 1;
                        if consecutive_errors > 100 {
                            break;
                        }
                        std::thread::sleep(Duration::from_millis(10));
                    }
                }
            }
        });
    }

    // Exit watcher. ConPTY does not report EOF when the child exits, so a
    // pump that only watched the reader would block forever and `exit` would
    // never be announced. Waiting on the child is what produces the event;
    // dropping the session afterwards closes the console and unblocks the
    // pump.
    {
        let app = app.clone();
        let session_id = session_id.clone();
        let child = child_shared;
        std::thread::spawn(move || {
            let code = {
                let mut child_guard = child.lock().unwrap();
                child_guard.wait().ok().map(|status| status.exit_code())
            };
            // Let the last chunk of output reach the event bus first.
            std::thread::sleep(Duration::from_millis(150));
            sessions().lock().unwrap().remove(&session_id);
            let _ = app.emit(
                "local-shell-exit",
                serde_json::json!({ "sessionId": session_id, "code": code }),
            );
        });
    }

    Ok(session_id)
}

#[tauri::command]
pub fn local_shell_write(session_id: String, data: String) -> Result<(), String> {
    let bytes = data.into_bytes();
    let map = sessions().lock().unwrap();
    let session = map
        .get(&session_id)
        .ok_or_else(|| "no such session".to_string())?;
    let mut w = session.writer.lock().unwrap();
    w.write_all(&bytes).map_err(|e| e.to_string())?;
    w.flush().map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
pub fn local_shell_resize(session_id: String, cols: u16, rows: u16) -> Result<(), String> {
    let map = sessions().lock().unwrap();
    let session = map
        .get(&session_id)
        .ok_or_else(|| "no such session".to_string())?;
    let m = session.master.lock().unwrap();
    m.resize(PtySize {
        rows,
        cols,
        pixel_width: 0,
        pixel_height: 0,
    })
    .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn local_shell_kill(session_id: String) -> Result<(), String> {
    let session = sessions().lock().unwrap().remove(&session_id);
    if let Some(session) = session {
        // The killer is independent of `child`, so this does not deadlock
        // with the exit watcher that is blocked in `wait`.
        let _ = session.killer.lock().unwrap().kill();
        if let Some(pid) = session.pid {
            let _ = crate::proc::kill_tree_of(pid);
        }
        let mut child = session.child.lock().unwrap();
        let _ = child.wait();
    }
    Ok(())
}

/// Enumerate system-installed font family names for the terminal font picker.
#[tauri::command]
pub fn local_shell_list_fonts() -> Vec<String> {
    font_kit::source::SystemSource::new()
        .all_families()
        .unwrap_or_default()
}

const MAX_ICON_BYTES: u64 = 512 * 1024;

/// Splits a command line using the Windows `CommandLineToArgvW` rules.
///
/// Whitespace separates arguments and `"` toggles quoting. Backslashes are
/// literal except directly before a `"`, where `2n` backslashes produce `n`
/// backslashes and toggle quoting and `2n+1` backslashes produce `n`
/// backslashes followed by a literal `"`. An unclosed quote runs to the end of
/// the line.
fn parse_command_line(line: &str) -> Result<(String, Vec<String>), String> {
    let mut args: Vec<String> = Vec::new();
    let mut current = String::new();
    let mut in_arg = false;
    let mut in_quotes = false;
    let mut chars = line.chars().peekable();

    while let Some(ch) = chars.next() {
        match ch {
            '"' => {
                in_arg = true;
                in_quotes = !in_quotes;
            }
            '\\' => {
                let mut backslashes = 1usize;
                while matches!(chars.peek(), Some('\\')) {
                    chars.next();
                    backslashes += 1;
                }
                in_arg = true;
                if matches!(chars.peek(), Some('"')) {
                    chars.next();
                    let pairs = backslashes / 2;
                    for _ in 0..pairs {
                        current.push('\\');
                    }
                    if backslashes % 2 == 1 {
                        current.push('"');
                    } else {
                        in_quotes = !in_quotes;
                    }
                } else {
                    for _ in 0..backslashes {
                        current.push('\\');
                    }
                }
            }
            ch if ch.is_whitespace() && !in_quotes => {
                if in_arg {
                    args.push(std::mem::take(&mut current));
                    in_arg = false;
                }
            }
            ch => {
                in_arg = true;
                current.push(ch);
            }
        }
    }
    if in_arg {
        args.push(current);
    }

    let mut iter = args.into_iter();
    let program = iter.next().unwrap_or_default();
    if program.is_empty() {
        return Err("command line is empty".to_string());
    }
    Ok((program, iter.collect()))
}

/// Replaces `%NAME%` with the value returned by `lookup`; unknown or malformed
/// placeholders are left untouched.
fn expand_env_vars_with<F>(value: &str, lookup: F) -> String
where
    F: Fn(&str) -> Option<String>,
{
    let chars: Vec<char> = value.chars().collect();
    let mut output = String::with_capacity(value.len());
    let mut index = 0;
    while index < chars.len() {
        if chars[index] == '%' {
            if let Some(offset) = chars[index + 1..].iter().position(|&ch| ch == '%') {
                let end = index + 1 + offset;
                let name: String = chars[index + 1..end].iter().collect();
                let valid_name = !name.is_empty()
                    && name
                        .chars()
                        .all(|ch| ch.is_ascii_alphanumeric() || ch == '_');
                if valid_name {
                    if let Some(resolved) = lookup(&name) {
                        output.push_str(&resolved);
                        index = end + 1;
                        continue;
                    }
                }
            }
            output.push('%');
            index += 1;
        } else {
            output.push(chars[index]);
            index += 1;
        }
    }
    output
}

/// Resolves a Windows Terminal `ms-appx:///ProfileIcons/<name>.png` icon to a
/// real file under the installed Windows Terminal package, so the profile icon
/// and the default terminal icon can be loaded by `terminal_icon_data`.
#[cfg(target_os = "windows")]
fn resolve_ms_appx_icon(icon: &str) -> Option<String> {
    let rest = icon.strip_prefix("ms-appx:///")?;
    let (package, relative) = rest.split_once('/')?;
    if !package.eq_ignore_ascii_case("ProfileIcons") {
        return None;
    }
    let name = std::path::Path::new(relative).file_name()?.to_str()?;
    if name.is_empty() || name.contains("..") {
        return None;
    }
    let base = std::env::var_os("ProgramFiles")
        .or_else(|| std::env::var_os("ProgramFiles(x86)"))
        .or_else(|| std::env::var_os("ProgramW6432"))?;
    let root = std::path::PathBuf::from(base).join("WindowsApps");
    let mut candidates = vec![root.clone()];
    if let Ok(entries) = std::fs::read_dir(&root) {
        candidates.extend(entries.flatten().filter_map(|entry| {
            let name = entry.file_name().to_string_lossy().into_owned();
            name.starts_with("Microsoft.WindowsTerminal")
                .then(|| entry.path())
        }));
    }
    for candidate in candidates {
        let icon_dir = candidate.join("ProfileIcons");
        let paths = [
            icon_dir.join(name),
            icon_dir.join(format!(
                "{}.scale-100.png",
                name.strip_suffix(".png").unwrap_or(name)
            )),
        ];
        if let Some(path) = paths.into_iter().find(|path| path.is_file()) {
            return Some(path.display().to_string());
        }
    }
    // Some installs keep the icons inside the versioned package folder.
    let entries = std::fs::read_dir(&root).ok()?;
    for entry in entries.flatten() {
        let file_name = entry.file_name().to_string_lossy().into_owned();
        if !file_name.starts_with("Microsoft.WindowsTerminal")
            || !file_name.contains("_8wekyb3d8bbwe")
        {
            continue;
        }
        let icon_dir = entry.path().join("ProfileIcons");
        let candidates = [
            icon_dir.join(name),
            icon_dir.join(format!(
                "{}.scale-100.png",
                name.strip_suffix(".png").unwrap_or(name)
            )),
        ];
        if let Some(path) = candidates.into_iter().find(|path| path.is_file()) {
            return Some(path.display().to_string());
        }
    }
    None
}

#[cfg(not(target_os = "windows"))]
fn resolve_ms_appx_icon(_icon: &str) -> Option<String> {
    None
}

/// Builds the command line, working directory and icon for a Windows Terminal
/// profile that only declares `source` (and a guid), as the VS Developer shells
/// do. Returns none for dynamic sources we cannot resolve.
#[cfg(target_os = "windows")]
fn resolve_dynamic_profile(object: &serde_json::Map<String, serde_json::Value>) -> Option<(String, String, String)> {
    let source = object.get("source")?.as_str()?;
    if !source.eq_ignore_ascii_case("Windows.Terminal.VisualStudio") {
        return None;
    }
    let install_path = visual_studio_install_path()?;
    let tools = install_path.join("Common7").join("Tools");
    let is_powershell = object
        .get("name")
        .and_then(serde_json::Value::as_str)
        .is_some_and(|name| name.to_ascii_lowercase().contains("powershell"));
    let (command_line, icon) = if is_powershell {
        let dev_shell = tools.join("Launch-VsDevShell.ps1");
        if !dev_shell.is_file() {
            return None;
        }
        // Windows Terminal's VS Developer PowerShell invokes the DevShell
        // module directly; passing the script through -File reaches the same
        // `Enter-VsDevShell` setup without needing a fixed instance id.
        (
            format!(
                "powershell.exe -NoExit -ExecutionPolicy Bypass -File \"{}\"",
                dev_shell.display()
            ),
            "vs-powershell.scale-100.png",
        )
    } else {
        let dev_cmd = tools.join("VsDevCmd.bat");
        if !dev_cmd.is_file() {
            return None;
        }
        (
            format!("cmd.exe /k \"{}\"", dev_cmd.display()),
            "vs-cmd.scale-100.png",
        )
    };
    let icon_path = resolve_ms_appx_icon(&format!("ms-appx:///ProfileIcons/{icon}")).unwrap_or_default();
    Some((command_line, install_path.display().to_string(), icon_path))
}

#[cfg(not(target_os = "windows"))]
fn resolve_dynamic_profile(
    _object: &serde_json::Map<String, serde_json::Value>,
) -> Option<(String, String, String)> {
    None
}

/// Finds the Visual Studio installation that owns Windows Terminal's dynamic
/// Developer profiles, preferring `vswhere.exe` and falling back to the known
/// Program Files locations.
#[cfg(target_os = "windows")]
fn visual_studio_install_path() -> Option<std::path::PathBuf> {
    let vswhere = std::path::PathBuf::from(
        std::env::var_os("ProgramFiles(x86)")
            .or_else(|| std::env::var_os("ProgramFiles"))
            .unwrap_or_else(|| std::ffi::OsString::from("C:\\Program Files (x86)")),
    )
    .join("Microsoft Visual Studio")
    .join("Installer")
    .join("vswhere.exe");
    if vswhere.is_file() {
        if let Ok(output) = std::process::Command::new(vswhere)
            .args(["-products", "*", "-latest", "-property", "installationPath"])
            .output()
        {
            let path = String::from_utf8_lossy(&output.stdout).trim().to_string();
            let path = std::path::PathBuf::from(path);
            if path.is_dir() {
                return Some(path);
            }
        }
    }
    let roots = [
        std::env::var_os("ProgramFiles(x86)").map(std::path::PathBuf::from),
        std::env::var_os("ProgramFiles").map(std::path::PathBuf::from),
    ];
    let mut candidates = Vec::new();
    for root in roots.into_iter().flatten() {
        let vs = root.join("Microsoft Visual Studio");
        for edition in ["18", "17", "16"] {
            for kind in ["BuildTools", "Community", "Professional", "Enterprise"] {
                candidates.push(vs.join(edition).join(kind));
            }
        }
    }
    candidates.into_iter().find(|path| path.join("Common7").join("Tools").join("VsDevCmd.bat").is_file())
}

#[cfg(target_os = "windows")]
fn expand_env_vars(value: &str) -> String {
    expand_env_vars_with(value, |name| std::env::var(name).ok())
}

#[cfg(not(target_os = "windows"))]
fn expand_env_vars(value: &str) -> String {
    value.to_string()
}

#[tauri::command]
pub fn terminal_icon_data(path: String) -> Result<String, String> {
    let path = path.trim().trim_matches('"').trim();
    if path.is_empty() {
        return Err("unsupported image type".into());
    }
    let extension = std::path::Path::new(path)
        .extension()
        .and_then(|ext| ext.to_str())
        .map(str::to_ascii_lowercase);
    let mime = match extension.as_deref() {
        Some("png") => "image/png",
        Some("jpg" | "jpeg") => "image/jpeg",
        Some("gif") => "image/gif",
        Some("webp") => "image/webp",
        Some("bmp") => "image/bmp",
        Some("ico") => "image/x-icon",
        _ => return Err("unsupported image type".into()),
    };

    let metadata =
        std::fs::metadata(path).map_err(|error| format!("failed to read image: {error}"))?;
    if metadata.len() > MAX_ICON_BYTES {
        return Err("image is too large".into());
    }
    let bytes = std::fs::read(path).map_err(|error| format!("failed to read image: {error}"))?;
    let encoded = STANDARD.encode(bytes);
    Ok(format!("data:{mime};base64,{encoded}"))
}

/// Removes `//` and `/* */` comments outside strings, then drops trailing
/// commas before a closing `}` or `]`.
fn strip_jsonc(input: &str) -> String {
    let mut without_comments = String::with_capacity(input.len());
    let mut chars = input.chars().peekable();
    let mut in_string = false;
    while let Some(ch) = chars.next() {
        if in_string {
            without_comments.push(ch);
            if ch == '\\' {
                if let Some(escaped) = chars.next() {
                    without_comments.push(escaped);
                }
            } else if ch == '"' {
                in_string = false;
            }
            continue;
        }
        match ch {
            '"' => {
                in_string = true;
                without_comments.push(ch);
            }
            '/' => match chars.peek() {
                Some('/') => {
                    chars.next();
                    while let Some(&next) = chars.peek() {
                        if next == '\n' {
                            break;
                        }
                        chars.next();
                    }
                }
                Some('*') => {
                    chars.next();
                    let mut previous = '\0';
                    for next in chars.by_ref() {
                        if previous == '*' && next == '/' {
                            break;
                        }
                        previous = next;
                    }
                }
                _ => without_comments.push(ch),
            },
            _ => without_comments.push(ch),
        }
    }
    remove_trailing_commas(&without_comments)
}

fn remove_trailing_commas(input: &str) -> String {
    let chars: Vec<char> = input.chars().collect();
    let mut output = String::with_capacity(input.len());
    let mut in_string = false;
    let mut index = 0;
    while index < chars.len() {
        let ch = chars[index];
        if in_string {
            output.push(ch);
            if ch == '\\' {
                if index + 1 < chars.len() {
                    output.push(chars[index + 1]);
                    index += 2;
                    continue;
                }
            } else if ch == '"' {
                in_string = false;
            }
            index += 1;
            continue;
        }
        if ch == '"' {
            in_string = true;
            output.push(ch);
            index += 1;
            continue;
        }
        if ch == ',' {
            let mut next = index + 1;
            while next < chars.len() && chars[next].is_whitespace() {
                next += 1;
            }
            if next < chars.len() && (chars[next] == '}' || chars[next] == ']') {
                index += 1;
                continue;
            }
        }
        output.push(ch);
        index += 1;
    }
    output
}

fn map_color_scheme(name: &str) -> String {
    let key: String = name
        .chars()
        .filter(|ch| !ch.is_whitespace())
        .collect::<String>()
        .to_ascii_lowercase();
    match key.as_str() {
        "campbell" => "campbell",
        "onehalfdark" => "one-half-dark",
        "onehalflight" => "one-half-light",
        "solarizeddark" => "solarized-dark",
        "solarizedlight" => "solarized-light",
        "tangodark" => "tango-dark",
        "tangolight" => "tango-light",
        _ => "",
    }
    .to_string()
}

fn parse_font_size(value: &serde_json::Value) -> Option<f64> {
    let size = match value {
        serde_json::Value::Number(number) => number.as_f64()?,
        serde_json::Value::String(text) => text.trim().parse::<f64>().ok()?,
        _ => return None,
    };
    if !size.is_finite() || size <= 0.0 {
        return None;
    }
    Some(size)
}

fn parse_font_weight(value: &serde_json::Value) -> Option<u16> {
    let number = match value {
        serde_json::Value::Number(number) => number.as_f64()?,
        serde_json::Value::String(text) => match text.trim().to_ascii_lowercase().as_str() {
            "normal" => return Some(400),
            "bold" => return Some(700),
            other => other.parse::<f64>().ok()?,
        },
        _ => return None,
    };
    if !number.is_finite() || number <= 0.0 {
        return None;
    }
    let rounded = (number / 100.0).round() * 100.0;
    if !(100.0..=900.0).contains(&rounded) {
        return None;
    }
    Some(rounded as u16)
}

/// Reads the profiles out of a Windows Terminal `settings.json` (JSONC).
fn parse_windows_terminal_settings(json: &str) -> Result<Vec<TerminalProfile>, String> {
    let json = json.strip_prefix('\u{feff}').unwrap_or(json);
    let cleaned = strip_jsonc(json);
    let value: serde_json::Value = serde_json::from_str(&cleaned)
        .map_err(|error| format!("failed to parse Windows Terminal settings: {error}"))?;

    let entries = match value.get("profiles") {
        Some(serde_json::Value::Array(items)) => items.as_slice(),
        Some(serde_json::Value::Object(map)) => match map.get("list") {
            Some(serde_json::Value::Array(items)) => items.as_slice(),
            _ => return Ok(Vec::new()),
        },
        _ => return Ok(Vec::new()),
    };

    let mut profiles: Vec<TerminalProfile> = Vec::new();
    for entry in entries {
        let Some(object) = entry.as_object() else {
            continue;
        };
        let name = object
            .get("name")
            .and_then(serde_json::Value::as_str)
            .map(str::trim)
            .unwrap_or("");
        if name.is_empty() || name == "Defaults" {
            continue;
        }

        let font = object.get("font").and_then(serde_json::Value::as_object);
        let font_family = font
            .and_then(|map| map.get("face"))
            .and_then(serde_json::Value::as_str)
            .map(str::trim)
            .filter(|face| !face.is_empty())
            .map(str::to_string);
        let font_size = font
            .and_then(|map| map.get("size"))
            .and_then(parse_font_size);
        let font_weight = font
            .and_then(|map| map.get("weight"))
            .and_then(parse_font_weight);
        let text = |key: &str| {
            object
                .get(key)
                .and_then(serde_json::Value::as_str)
                .unwrap_or("")
                .to_string()
        };
        let color_scheme = object
            .get("colorScheme")
            .and_then(serde_json::Value::as_str)
            .map(map_color_scheme)
            .unwrap_or_default();
        let dynamic = resolve_dynamic_profile(object);

        profiles.push(TerminalProfile {
            id: format!("wt-{}", profiles.len() + 1),
            name: name.to_string(),
            command_line: dynamic
                .as_ref()
                .map(|(command, _, _)| command.clone())
                .unwrap_or_else(|| text("commandline")),
            starting_directory: dynamic
                .as_ref()
                .map(|(_, cwd, _)| cwd.clone())
                .unwrap_or_else(|| text("startingDirectory")),
            icon: resolve_ms_appx_icon(&text("icon"))
                .or_else(|| dynamic.as_ref().and_then(|(_, _, icon)| {
                    (!icon.is_empty()).then(|| icon.clone())
                }))
                .unwrap_or_else(|| text("icon")),
            tab_title: text("tabTitle"),
            tab_color: text("tabColor"),
            hidden: object
                .get("hidden")
                .and_then(serde_json::Value::as_bool)
                .unwrap_or(false),
            color_scheme,
            font_family,
            fallback_font_family: None,
            font_size,
            line_height: None,
            column_width: None,
            font_weight,
            font_weight_bold: None,
        });
    }
    Ok(profiles)
}

/// Runs imported profiles through the shared `TerminalSettings` normalizer.
fn normalize_imported_profiles(profiles: Vec<TerminalProfile>) -> Vec<TerminalProfile> {
    let mut settings = TerminalSettings {
        appearance: TerminalAppearancePrefs::default(),
        profiles,
        default_profile_id: String::new(),
    };
    settings.normalize();
    settings.profiles
}

#[cfg(target_os = "windows")]
fn windows_terminal_settings_path() -> Option<std::path::PathBuf> {
    let local_app_data = std::env::var_os("LOCALAPPDATA")?;
    let base = std::path::PathBuf::from(local_app_data);
    let candidates = [
        base.join("Packages")
            .join("Microsoft.WindowsTerminal_8wekyb3d8bbwe")
            .join("LocalState")
            .join("settings.json"),
        base.join("Packages")
            .join("Microsoft.WindowsTerminalPreview_8wekyb3d8bbwe")
            .join("LocalState")
            .join("settings.json"),
        base.join("Microsoft")
            .join("Windows Terminal")
            .join("settings.json"),
    ];
    candidates.into_iter().find(|path| path.is_file())
}

/// Path of the Windows Terminal PowerShell icon used for the default shell tab.
#[tauri::command]
pub fn terminal_default_icon() -> Result<Option<String>, String> {
    Ok(resolve_ms_appx_icon(
        "ms-appx:///ProfileIcons/{61c54bbd-c2c6-5271-96e7-009a87ff44bf}.png",
    ))
}

#[tauri::command]
pub fn terminal_windows_import() -> Result<TerminalWindowsImport, String> {
    #[cfg(target_os = "windows")]
    {
        let path = windows_terminal_settings_path()
            .ok_or_else(|| "no Windows Terminal settings found".to_string())?;
        let contents = std::fs::read_to_string(&path)
            .map_err(|error| format!("failed to read settings: {error}"))?;
        let profiles = normalize_imported_profiles(parse_windows_terminal_settings(&contents)?);
        Ok(TerminalWindowsImport {
            source: path.display().to_string(),
            profiles,
        })
    }
    #[cfg(not(target_os = "windows"))]
    {
        Err("no Windows Terminal settings found".into())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashMap;
    use std::path::PathBuf;

    struct Scratch(PathBuf);

    impl Scratch {
        fn new(tag: &str) -> Self {
            let dir =
                std::env::temp_dir().join(format!("wh-local-shell-{tag}-{}", std::process::id()));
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
    fn parse_command_line_handles_plain_and_quoted_arguments() {
        assert_eq!(
            parse_command_line("pwsh.exe -NoLogo -NoExit").unwrap(),
            (
                "pwsh.exe".to_string(),
                vec!["-NoLogo".to_string(), "-NoExit".to_string()]
            )
        );
        assert_eq!(
            parse_command_line("\"C:\\Program Files\\PowerShell\\7\\pwsh.exe\" -NoLogo").unwrap(),
            (
                "C:\\Program Files\\PowerShell\\7\\pwsh.exe".to_string(),
                vec!["-NoLogo".to_string()]
            )
        );
        assert_eq!(
            parse_command_line("cmd.exe /k \"echo hi\"").unwrap(),
            (
                "cmd.exe".to_string(),
                vec!["/k".to_string(), "echo hi".to_string()]
            )
        );
        assert_eq!(
            parse_command_line("C:\\a\"b c\"\\d").unwrap(),
            ("C:\\ab c\\d".to_string(), vec![])
        );
    }

    #[test]
    fn parse_command_line_follows_windows_backslash_and_quote_rules() {
        assert_eq!(
            parse_command_line(r#"echo "a\"b""#).unwrap(),
            ("echo".to_string(), vec!["a\"b".to_string()])
        );
        assert_eq!(
            parse_command_line(r#"echo a\"b"#).unwrap(),
            ("echo".to_string(), vec!["a\"b".to_string()])
        );
        assert_eq!(
            parse_command_line(r#"echo "a\\b""#).unwrap(),
            ("echo".to_string(), vec!["a\\\\b".to_string()])
        );
        assert_eq!(
            parse_command_line(r#"echo "a\\" b"#).unwrap(),
            ("echo".to_string(), vec!["a\\".to_string(), "b".to_string()])
        );
        assert_eq!(
            parse_command_line(r#"echo "a\\\"b""#).unwrap(),
            ("echo".to_string(), vec!["a\\\"b".to_string()])
        );
        assert_eq!(
            parse_command_line(r#"echo a\\"#).unwrap(),
            ("echo".to_string(), vec!["a\\\\".to_string()])
        );
        assert_eq!(
            parse_command_line("foo\"bar baz\"qux").unwrap(),
            ("foobar bazqux".to_string(), vec![])
        );
    }

    #[test]
    fn parse_command_line_handles_empty_quotes_unclosed_quotes_and_errors() {
        assert_eq!(
            parse_command_line("echo \"\" x").unwrap(),
            ("echo".to_string(), vec![String::new(), "x".to_string()])
        );
        assert_eq!(
            parse_command_line("\"C:\\Program Files\\app.exe").unwrap(),
            ("C:\\Program Files\\app.exe".to_string(), vec![])
        );
        assert_eq!(
            parse_command_line("echo \"unclosed arg").unwrap(),
            ("echo".to_string(), vec!["unclosed arg".to_string()])
        );
        assert_eq!(
            parse_command_line("   ").unwrap_err(),
            "command line is empty"
        );
        assert_eq!(parse_command_line("").unwrap_err(), "command line is empty");
        assert_eq!(
            parse_command_line("\"\"").unwrap_err(),
            "command line is empty"
        );
    }

    #[test]
    fn expand_env_vars_replaces_known_placeholders_only() {
        let mut variables = HashMap::new();
        variables.insert("USERPROFILE".to_string(), "C:\\Users\\tester".to_string());
        variables.insert("EMPTY".to_string(), String::new());
        let lookup = |name: &str| variables.get(name).cloned();

        assert_eq!(
            expand_env_vars_with("%USERPROFILE%\\projects", lookup),
            "C:\\Users\\tester\\projects"
        );
        assert_eq!(expand_env_vars_with("%UNKNOWN%\\x", lookup), "%UNKNOWN%\\x");
        assert_eq!(expand_env_vars_with("plain path", lookup), "plain path");
        assert_eq!(expand_env_vars_with("100%%", lookup), "100%%");
        assert_eq!(expand_env_vars_with("%EMPTY%x", lookup), "x");
        assert_eq!(expand_env_vars_with("%1BAD%", lookup), "%1BAD%");
    }

    #[cfg(not(target_os = "windows"))]
    #[test]
    fn expand_env_vars_is_a_noop_off_windows() {
        assert_eq!(expand_env_vars("%USERPROFILE%\\x"), "%USERPROFILE%\\x");
    }

    #[cfg(target_os = "windows")]
    #[test]
    fn expand_env_vars_keeps_values_without_placeholders() {
        assert_eq!(expand_env_vars("C:\\plain\\path"), "C:\\plain\\path");
    }

    #[test]
    fn terminal_icon_data_rejects_unsupported_types() {
        assert_eq!(
            terminal_icon_data(String::new()).unwrap_err(),
            "unsupported image type"
        );
        assert_eq!(
            terminal_icon_data("C:\\icons\\icon.txt".to_string()).unwrap_err(),
            "unsupported image type"
        );
        assert_eq!(
            terminal_icon_data("C:\\icons\\no-extension".to_string()).unwrap_err(),
            "unsupported image type"
        );
    }

    #[test]
    fn terminal_icon_data_returns_a_base64_data_url() {
        let scratch = Scratch::new("icon");
        let path = scratch.0.join("icon.PNG");
        let bytes = b"\x89PNG\r\n\x1a\nminimal";
        std::fs::write(&path, bytes).unwrap();

        let quoted = format!("\"{}\"", path.display());
        let result = terminal_icon_data(quoted).unwrap();
        let expected = format!("data:image/png;base64,{}", STANDARD.encode(bytes));
        assert_eq!(result, expected);
    }

    #[test]
    fn terminal_icon_data_rejects_large_images() {
        let scratch = Scratch::new("large");
        let path = scratch.0.join("big.png");
        std::fs::write(&path, vec![0u8; (MAX_ICON_BYTES + 1) as usize]).unwrap();

        assert_eq!(
            terminal_icon_data(path.display().to_string()).unwrap_err(),
            "image is too large"
        );
    }

    #[test]
    fn terminal_icon_data_reports_read_errors() {
        let scratch = Scratch::new("missing");
        let path = scratch.0.join("missing.png");
        let error = terminal_icon_data(path.display().to_string()).unwrap_err();
        assert!(error.starts_with("failed to read image: "), "{error}");
    }

    #[test]
    fn jsonc_stripping_keeps_strings_and_drops_comments_and_trailing_commas() {
        let input = "{\n  // line comment\n  \"a\": \"http://x /* y */\",\n  /* block */\n  \"b\": [1, 2,],\n}";
        let cleaned = strip_jsonc(input);
        let value: serde_json::Value = serde_json::from_str(&cleaned).unwrap();
        assert_eq!(value["a"], "http://x /* y */");
        assert_eq!(value["b"], serde_json::json!([1, 2]));
    }

    #[test]
    fn parse_windows_terminal_settings_reads_profiles_list_with_comments() {
        let json = r##"
        {
          // Windows Terminal settings are JSONC.
          "profiles": {
            "defaults": { "name": "Defaults" },
            /* block comment
               spanning lines */
            "list": [
              {
                "name": "Defaults",
                "font": { "face": "X" }
              },
              {
                "name": "PowerShell",
                "commandline": "pwsh.exe -NoLogo",
                "startingDirectory": "%USERPROFILE%",
                "icon": "C:\\icons\\ps.png",
                "tabTitle": "PS",
                "tabColor": "#0C0C0C",
                "hidden": false,
                "colorScheme": "One Half Dark",
                "font": {
                  "face": "Cascadia Mono",
                  "size": 12,
                  "weight": "bold"
                },
              },
              {
                "name": "// not a comment /* nor this */",
                "colorScheme": "Unknown Scheme",
                "font": { "size": "13.5", "weight": 450 },
                "hidden": true,
              },
            ]
          }
        }
        "##;

        let profiles = parse_windows_terminal_settings(json).unwrap();
        assert_eq!(profiles.len(), 2);

        let first = &profiles[0];
        assert_eq!(first.id, "wt-1");
        assert_eq!(first.name, "PowerShell");
        assert_eq!(first.command_line, "pwsh.exe -NoLogo");
        assert_eq!(first.starting_directory, "%USERPROFILE%");
        assert_eq!(first.icon, "C:\\icons\\ps.png");
        assert_eq!(first.tab_title, "PS");
        assert_eq!(first.tab_color, "#0C0C0C");
        assert!(!first.hidden);
        assert_eq!(first.color_scheme, "one-half-dark");
        assert_eq!(first.font_family.as_deref(), Some("Cascadia Mono"));
        assert_eq!(first.font_size, Some(12.0));
        assert_eq!(first.font_weight, Some(700));
        assert_eq!(first.font_weight_bold, None);
        assert_eq!(first.fallback_font_family, None);
        assert_eq!(first.column_width, None);
        assert_eq!(first.line_height, None);

        let second = &profiles[1];
        assert_eq!(second.id, "wt-2");
        assert_eq!(second.name, "// not a comment /* nor this */");
        assert_eq!(second.color_scheme, "");
        assert_eq!(second.font_family, None);
        assert_eq!(second.font_size, Some(13.5));
        assert_eq!(second.font_weight, Some(500));
        assert!(second.hidden);
    }

    #[test]
    fn parse_windows_terminal_settings_reads_profile_arrays() {
        let json = r#"[
            { "name": "Ubuntu", "commandline": "wsl.exe -d Ubuntu", "hidden": true },
            { "name": "   " },
            { "name": "Git Bash", "commandline": 42, "colorScheme": "  campbell " }
        ]"#;
        let wrapped = format!("{{\"profiles\": {json}}}");

        let profiles = parse_windows_terminal_settings(&wrapped).unwrap();
        assert_eq!(profiles.len(), 2);
        assert_eq!(profiles[0].id, "wt-1");
        assert_eq!(profiles[0].name, "Ubuntu");
        assert_eq!(profiles[0].command_line, "wsl.exe -d Ubuntu");
        assert!(profiles[0].hidden);
        assert_eq!(profiles[1].id, "wt-2");
        assert_eq!(profiles[1].name, "Git Bash");
        assert_eq!(profiles[1].command_line, "");
        assert_eq!(profiles[1].color_scheme, "campbell");
    }

    #[test]
    fn parse_windows_terminal_settings_handles_missing_or_broken_shapes() {
        assert_eq!(
            parse_windows_terminal_settings("{}").unwrap(),
            Vec::<TerminalProfile>::new()
        );
        assert_eq!(
            parse_windows_terminal_settings("{\"profiles\": {}}").unwrap(),
            Vec::<TerminalProfile>::new()
        );
        let error = parse_windows_terminal_settings("{ not json").unwrap_err();
        assert!(
            error.starts_with("failed to parse Windows Terminal settings: "),
            "{error}"
        );
        // A UTF-8 BOM in front of the object must not break parsing.
        let with_bom = "\u{feff}{\"profiles\": [{\"name\": \"Bom\"}]}";
        let profiles = parse_windows_terminal_settings(with_bom).unwrap();
        assert_eq!(profiles.len(), 1);
        assert_eq!(profiles[0].name, "Bom");
    }

    #[test]
    fn color_scheme_names_map_to_builtin_ids() {
        let cases = [
            ("Campbell", "campbell"),
            ("One Half Dark", "one-half-dark"),
            ("one  half   light", "one-half-light"),
            ("SOLARIZED DARK", "solarized-dark"),
            ("Solarized Light", "solarized-light"),
            ("Tango Dark", "tango-dark"),
            ("tango light", "tango-light"),
            ("Unknown", ""),
            ("", ""),
        ];
        for (input, expected) in cases {
            assert_eq!(map_color_scheme(input), expected, "input: {input}");
        }
    }

    #[test]
    fn font_size_and_weight_parsing_rejects_invalid_values() {
        assert_eq!(parse_font_size(&serde_json::json!(14)), Some(14.0));
        assert_eq!(parse_font_size(&serde_json::json!("12.5")), Some(12.5));
        assert_eq!(parse_font_size(&serde_json::json!(0)), None);
        assert_eq!(parse_font_size(&serde_json::json!(-3)), None);
        assert_eq!(parse_font_size(&serde_json::json!("abc")), None);
        assert_eq!(parse_font_size(&serde_json::json!(null)), None);

        assert_eq!(parse_font_weight(&serde_json::json!("normal")), Some(400));
        assert_eq!(parse_font_weight(&serde_json::json!("BOLD")), Some(700));
        assert_eq!(parse_font_weight(&serde_json::json!("400")), Some(400));
        assert_eq!(parse_font_weight(&serde_json::json!(450)), Some(500));
        assert_eq!(parse_font_weight(&serde_json::json!(100)), Some(100));
        assert_eq!(parse_font_weight(&serde_json::json!(900)), Some(900));
        assert_eq!(parse_font_weight(&serde_json::json!(0)), None);
        assert_eq!(parse_font_weight(&serde_json::json!(1000)), None);
        assert_eq!(parse_font_weight(&serde_json::json!("heavy")), None);
    }

    #[test]
    fn imported_profiles_are_normalized() {
        let profiles = vec![
            TerminalProfile {
                id: "wt-1".to_string(),
                name: "  Pwsh  ".to_string(),
                tab_color: "#AABBCC".to_string(),
                color_scheme: "one-half-dark".to_string(),
                font_size: Some(100.0),
                ..TerminalProfile::default()
            },
            TerminalProfile {
                id: "wt-2".to_string(),
                name: "Bad Color".to_string(),
                tab_color: "red".to_string(),
                ..TerminalProfile::default()
            },
        ];
        let normalized = normalize_imported_profiles(profiles);
        assert_eq!(normalized.len(), 2);
        assert_eq!(normalized[0].name, "Pwsh");
        assert_eq!(normalized[0].tab_color, "#aabbcc");
        assert_eq!(normalized[0].font_size, None);
        assert_eq!(normalized[1].tab_color, "");
    }

    #[test]
    fn terminal_icon_data_maps_every_allowed_extension_to_its_mime() {
        let scratch = Scratch::new("icon-mimes");
        let cases = [
            ("icon.png", "image/png"),
            ("icon.JPG", "image/jpeg"),
            ("icon.jpeg", "image/jpeg"),
            ("icon.Gif", "image/gif"),
            ("icon.webp", "image/webp"),
            ("icon.bmp", "image/bmp"),
            ("icon.ico", "image/x-icon"),
        ];
        for (name, mime) in cases {
            let path = scratch.0.join(name);
            std::fs::write(&path, b"xx").unwrap();
            let result = terminal_icon_data(path.display().to_string()).unwrap();
            let expected = format!("data:{mime};base64,{}", STANDARD.encode(b"xx"));
            assert_eq!(result, expected, "file: {name}");
        }
    }

    #[test]
    fn terminal_icon_data_accepts_an_image_at_the_size_limit() {
        let scratch = Scratch::new("icon-limit");
        let path = scratch.0.join("limit.png");
        std::fs::write(&path, vec![0u8; MAX_ICON_BYTES as usize]).unwrap();

        let result = terminal_icon_data(format!("  \"{}\"  ", path.display())).unwrap();
        assert!(result.starts_with("data:image/png;base64,"));
    }

    #[test]
    fn jsonc_stripping_keeps_escaped_quotes_and_commas_inside_strings() {
        let input = r#"{"a": "say \"//\" /* not a comment */ , }", "b": [1, 2,]}"#;
        let cleaned = strip_jsonc(input);
        let value: serde_json::Value = serde_json::from_str(&cleaned).unwrap();
        assert_eq!(value["a"], "say \"//\" /* not a comment */ , }");
        assert_eq!(value["b"], serde_json::json!([1, 2]));
    }

    #[test]
    fn expand_env_vars_handles_adjacent_and_dangling_placeholders() {
        let lookup = |name: &str| match name {
            "A" => Some("a".to_string()),
            "B" => Some("b".to_string()),
            _ => None,
        };
        assert_eq!(expand_env_vars_with("%A%%B%", lookup), "ab");
        assert_eq!(expand_env_vars_with("%A%/%A%", lookup), "a/a");
        assert_eq!(expand_env_vars_with("50%", lookup), "50%");
        assert_eq!(expand_env_vars_with("%UNKNOWN%/x", lookup), "%UNKNOWN%/x");
        assert_eq!(
            expand_env_vars_with("%A% %bad name%", lookup),
            "a %bad name%"
        );
    }

    #[test]
    fn parse_command_line_handles_tabs_unicode_and_repeated_whitespace() {
        assert_eq!(
            parse_command_line("  pwsh.exe\t-NoLogo   -NoExit  ").unwrap(),
            (
                "pwsh.exe".to_string(),
                vec!["-NoLogo".to_string(), "-NoExit".to_string()]
            )
        );
        assert_eq!(
            parse_command_line("\"C:\\工具\\app.exe\" \"标题 文件.txt\"").unwrap(),
            (
                "C:\\工具\\app.exe".to_string(),
                vec!["标题 文件.txt".to_string()]
            )
        );
    }
}
