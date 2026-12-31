//! User-editable application configuration.
//!
//! Deliberately plain `std` — no Tauri handle — so it stays usable from tests
//! and tools. The real config directory is handed over once at startup through
//! [`init`], with a `%APPDATA%` fallback for anything running outside the app.

use std::env;
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};

use serde::{Deserialize, Serialize};

pub mod autostart;
pub mod terminal;

/// Identifier of the packaged build; matches `identifier` in `tauri.conf.json`.
///
/// Only the `%APPDATA%` fallback goes through here. A dev build overrides the
/// identifier (`src-tauri/tauri.dev.conf.json`), but it always reaches [`init`]
/// first with the directory Tauri resolved from that identifier, so this
/// constant is only seen by tools running outside the app.
pub const IDENTIFIER: &str = "com.anfioo.wingharness";

const FILE_NAME: &str = "config.json";
/// Lives in the default directory and names the directory to use instead.
///
/// Kept in the default directory on purpose: it has to be found before the app
/// knows where anything else is.
pub const POINTER_FILE: &str = "data-dir.txt";

/// Directory Tauri resolved, holding the pointer file. Never changes.
static DEFAULT_DIR: OnceLock<PathBuf> = OnceLock::new();
/// Directory everything is actually stored in, resolved once from the pointer.
static DATA_DIR: OnceLock<PathBuf> = OnceLock::new();
static SAVE_LOCK: Mutex<()> = Mutex::new(());

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq, Default)]
#[serde(default)]
pub struct Config {
    /// CC Switch（AI 编程 CLI 供应商切换）设置。
    pub ccs: crate::ccs::settings::CcsSettings,
    /// The outbound proxy the app and the tools it spawns use.
    pub proxy: ProxyConfig,
    /// 文件预览页的读取上限与高亮开关。
    #[serde(rename = "filePreview")]
    pub file_preview: FilePreviewConfig,
    /// Codeg（开发）—— how the app launches and embeds the Codeg app.
    pub codeg: CodegConfig,
    /// The credential vault's idle-lock timeout.
    pub vault: VaultConfig,
    /// Login launch, elevation and which modules start with the app.
    pub autostart: autostart::AutostartConfig,
    /// Whether the app runs in networked mode.
    ///
    /// Standalone (the default) hides the sidebar's account menu; networked
    /// mode shows it, with the guest placeholder until a real account exists.
    pub networked: bool,
    /// Whether the main window's sidebar draws its scrollbar.
    ///
    /// Off by default: the sidebar still scrolls with the wheel or trackpad,
    /// the scrollbar is just hidden so the rows reach the edge.
    #[serde(rename = "sidebarScrollbar")]
    pub sidebar_scrollbar: bool,
    /// Logging verbosity and the WebView inspector switches.
    pub system: SystemConfig,
}

/// Settings shown on the sidebar's System page. Both take effect after a
/// restart: the global logger and the WebView2 inspector flag are installed
/// once at startup and cannot be reconfigured while the process is running.
#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(default, rename_all = "camelCase")]
pub struct SystemConfig {
    /// Global `log` level: `off`, `warn`, `info` or `debug`.
    pub log_level: LogLevelConfig,
    /// Enable the WebView2 developer tools menu item, icon and F12 shortcut.
    pub dev_tools: bool,
}

impl Default for SystemConfig {
    fn default() -> Self {
        Self {
            log_level: LogLevelConfig::Warn,
            // Debug builds default to the `WH_DEVTOOLS` environment variable so
            // the historical `WH_DEVTOOLS=1 pnpm tauri dev` workflow keeps
            // working; packaged builds keep it off unless the user opts in.
            dev_tools: cfg!(debug_assertions) && dev_flag("WH_DEVTOOLS"),
        }
    }
}

/// `1` or `true` (any case) enables the flag; anything else leaves it off.
pub(crate) fn dev_flag(name: &str) -> bool {
    env::var(name).is_ok_and(|value| value == "1" || value.eq_ignore_ascii_case("true"))
}

/// Persisted log verbosity.
#[derive(Serialize, Deserialize, Clone, Copy, Debug, Default, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum LogLevelConfig {
    Off,
    #[default]
    Warn,
    Info,
    Debug,
}

impl LogLevelConfig {
    pub fn to_level_filter(self) -> log::LevelFilter {
        match self {
            Self::Off => log::LevelFilter::Off,
            Self::Warn => log::LevelFilter::Warn,
            Self::Info => log::LevelFilter::Info,
            Self::Debug => log::LevelFilter::Debug,
        }
    }
}

/// How outbound requests choose a proxy.
#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum ProxyMode {
    /// Ignore both the environment and the OS proxy; every request goes direct.
    None,
    /// Use the OS proxy (the Windows Internet Settings proxy).
    System,
    /// Use [`ProxyConfig::url`].
    Custom,
}

/// Proxy the app applies to its own HTTP clients and to its child processes.
///
/// Stored as a URL rather than a host/port pair so it covers whatever the user
/// already has — `http://`, `https://` or `socks5://`.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq, Default)]
#[serde(default)]
pub struct ProxyConfig {
    /// Missing in configs written before the three modes existed; see
    /// [`ProxyConfig::resolved_mode`] for how those are migrated.
    pub mode: Option<ProxyMode>,
    /// Proxy URL, e.g. `http://127.0.0.1:7890`. Custom mode only.
    pub url: String,
    /// Comma-separated hosts that bypass the proxy. Loopback is always added.
    #[serde(rename = "noProxy")]
    pub no_proxy: String,
}

impl ProxyConfig {
    /// The effective mode. A config from before modes existed is read as custom
    /// when it names an address, and as system when it does not — that is what
    /// "leave the environment alone" used to mean in practice.
    pub fn resolved_mode(&self) -> ProxyMode {
        self.mode.unwrap_or(if self.url.trim().is_empty() {
            ProxyMode::System
        } else {
            ProxyMode::Custom
        })
    }
}

/// The preview page's limits and display options.
///
/// The threshold is what the backend refuses to read and what the metadata's
/// `overCap` flag reports, so it is enforced where the bytes are read rather
/// than only in the page. The bounds keep a hand-edited `config.json` from
/// asking the webview to hold an unreasonable amount of memory.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
#[serde(default, rename_all = "camelCase")]
pub struct FilePreviewConfig {
    /// Largest file, in bytes, the preview will read.
    pub max_bytes: u64,
    /// Syntax-highlight text previews and the file editor.
    pub highlight: bool,
}

/// 64 MiB: generous for a PDF, image or short video and cheap to hold twice.
pub const DEFAULT_FILE_PREVIEW_BYTES: u64 = 64 * 1024 * 1024;
pub const MIN_FILE_PREVIEW_BYTES: u64 = 1024 * 1024;
pub const MAX_FILE_PREVIEW_BYTES: u64 = 1024 * 1024 * 1024;

impl Default for FilePreviewConfig {
    fn default() -> Self {
        Self {
            max_bytes: DEFAULT_FILE_PREVIEW_BYTES,
            highlight: true,
        }
    }
}

impl FilePreviewConfig {
    /// The threshold every read uses, with the bounds applied.
    pub fn bytes_cap(&self) -> u64 {
        self.max_bytes
            .clamp(MIN_FILE_PREVIEW_BYTES, MAX_FILE_PREVIEW_BYTES)
    }
}

/// Where the Codeg app lives, how it is served and where it keeps its data.
///
/// Codeg is a separate product, not a built-in page: the app starts
/// `codeg-server` as its own child process and shows the static export it serves
/// in a child webview. Everything here therefore describes an external
/// installation, which is why the defaults are a developer's checkout under
/// `D:\codeg` rather than something the app installed itself.
///
/// `data_dir` is empty in the default configuration, meaning "inside the app's
/// own data directory" — see [`CodegConfig::resolved_data_dir`]. It is kept
/// separate from wherever the user's own Codeg installation keeps its database
/// on purpose: this copy is a development sandbox, and pointing it at the real
/// one would pollute it.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
#[serde(default, rename_all = "camelCase")]
pub struct CodegConfig {
    /// Codeg's source checkout. Used as the server's working directory.
    pub repo_path: String,
    /// The static export (`next build` output) the server serves.
    pub static_dir: String,
    /// The `codeg-server` executable.
    pub server_path: String,
    /// Loopback port the server listens on.
    pub port: u16,
    /// Codeg's data directory; empty means [`CodegConfig::resolved_data_dir`].
    pub data_dir: String,
}

/// The port the settings page offers and the server starts on.
pub const DEFAULT_CODEG_PORT: u16 = 3080;

impl Default for CodegConfig {
    fn default() -> Self {
        Self {
            repo_path: "D:\\codeg".to_string(),
            static_dir: "D:\\codeg\\out".to_string(),
            server_path: "D:\\codeg\\src-tauri\\target\\debug\\codeg-server.exe".to_string(),
            port: DEFAULT_CODEG_PORT,
            data_dir: String::new(),
        }
    }
}

impl CodegConfig {
    /// The directory Codeg is pointed at, as an absolute path.
    ///
    /// A blank `data_dir` means "inside the app's data directory", so the whole
    /// feature keeps moving with the directory the rest of the app uses. A
    /// relative path is resolved the same way rather than against the process's
    /// working directory, which is not something a user can reason about.
    pub fn resolved_data_dir(&self) -> PathBuf {
        let configured = PathBuf::from(self.data_dir.trim());
        if configured.as_os_str().is_empty() || !configured.is_absolute() {
            return dir().join("codeg");
        }
        configured
    }

    /// The address the embedded page and the health probe both use.
    pub fn url(&self) -> String {
        format!("http://127.0.0.1:{}", self.port)
    }
}

/// The credential vault's settings.
///
/// Only the idle timeout lives here; the vault file and its password stay in
/// `<data dir>/vault` and the OS keychain. A value of `0` means "never lock
/// automatically".
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
#[serde(default, rename_all = "camelCase")]
pub struct VaultConfig {
    /// Minutes of inactivity before the vault locks; `0` never locks.
    pub auto_lock_minutes: u64,
}

/// The default idle timeout, in minutes.
pub const DEFAULT_AUTO_LOCK_MINUTES: u64 = 10;

/// The largest idle timeout the settings page offers, in minutes.
pub const MAX_AUTO_LOCK_MINUTES: u64 = 1440;

impl Default for VaultConfig {
    fn default() -> Self {
        Self {
            auto_lock_minutes: DEFAULT_AUTO_LOCK_MINUTES,
        }
    }
}

/// Names reqwest and most command-line tools read to find a proxy. Both cases
/// are written because tools differ in which one they look at.
const PROXY_VARS: [&str; 6] = [
    "HTTP_PROXY",
    "HTTPS_PROXY",
    "ALL_PROXY",
    "http_proxy",
    "https_proxy",
    "all_proxy",
];
const NO_PROXY_VARS: [&str; 2] = ["NO_PROXY", "no_proxy"];

/// Loopback hosts must never be proxied. The app talks to local services over
/// HTTP — the Clash controller, for one — and a proxy in global mode would route
/// those requests back into itself.
const LOOPBACK_BYPASS: [&str; 3] = ["localhost", "127.0.0.1", "::1"];

impl Config {
    /// Repairs values that would otherwise break a feature silently.
    fn normalize(&mut self) {
        self.proxy.url = self.proxy.url.trim().to_string();
        // A bare `host:port` is how proxy apps usually display their address.
        // Without a scheme reqwest cannot parse it, so it is assumed to be HTTP.
        if !self.proxy.url.is_empty() && !self.proxy.url.contains("://") {
            self.proxy.url = format!("http://{}", self.proxy.url);
        }
        self.proxy.no_proxy = self.proxy.no_proxy.trim().to_string();
        // Persist the inference once, so the file read by the settings page and
        // the file on disk always name a concrete mode.
        self.proxy.mode = Some(self.proxy.resolved_mode());

        // A missing key or a zero is "use the default"; anything else is pulled
        // into the range the settings page offers, so the value on disk and the
        // value the page shows never disagree.
        self.file_preview.max_bytes = if self.file_preview.max_bytes == 0 {
            DEFAULT_FILE_PREVIEW_BYTES
        } else {
            self.file_preview.bytes_cap()
        };

        // Paths pasted from Explorer's "Copy as path" arrive wrapped in quotes,
        // and a zeroed port is what an older or hand-edited config holds. Both
        // would fail the start with a message about a path that looks right.
        for value in [
            &mut self.codeg.repo_path,
            &mut self.codeg.static_dir,
            &mut self.codeg.server_path,
            &mut self.codeg.data_dir,
        ] {
            *value = value.trim().trim_matches('"').trim().to_string();
        }
        if self.codeg.port == 0 {
            self.codeg.port = DEFAULT_CODEG_PORT;
        }

        // The vault accepts `0` (never) or 1–1440 minutes. Anything else falls
        // back to the default instead of silently meaning "never".
        if self.vault.auto_lock_minutes > MAX_AUTO_LOCK_MINUTES {
            self.vault.auto_lock_minutes = DEFAULT_AUTO_LOCK_MINUTES;
        }
    }
}

/// Records the directory resolved by Tauri and resolves the data directory.
///
/// Called once from `.setup()`. The pointer is read exactly once here and the
/// result cached: a directory that changed under a running app would scatter
/// state (plugins, logs, cache) across two roots. Moving the data directory
/// therefore only takes effect after a restart, which the settings page asks for.
pub fn init(dir: PathBuf) {
    let resolved = read_pointer_at(&dir).unwrap_or_else(|| dir.clone());
    let _ = DEFAULT_DIR.set(dir);
    let _ = DATA_DIR.set(resolved);
}

/// Directory holding `config.json` and every other piece of persisted state.
pub fn dir() -> PathBuf {
    DATA_DIR.get().cloned().unwrap_or_else(fallback_dir)
}

/// Directory Tauri handed us: where the pointer file lives and where data falls
/// back to when no directory is configured.
pub fn default_dir() -> PathBuf {
    DEFAULT_DIR.get().cloned().unwrap_or_else(fallback_dir)
}

/// Points this process — and everything it spawns — at the configured proxy.
///
/// reqwest reads these variables when it builds a client, so every request made
/// afterwards goes through the proxy without each caller knowing about the
/// setting. Child processes inherit them too, which is why the setting replaces
/// launching the app from a console with the proxy already exported.
///
/// Called once at startup, before any client is built, and again whenever the
/// setting is saved. Already-built clients keep the proxy they were created
/// with; restarting is the only way to reach those.
pub fn apply_proxy_env(proxy: &ProxyConfig) {
    // Every mode owns these variables. "System" has to remove any inherited
    // proxy for the OS setting to take effect, so the old "leave the shell's
    // environment alone" rule only survives as the default mode inference.
    for key in PROXY_VARS {
        env::remove_var(key);
    }

    let mode = proxy.resolved_mode();
    let url = proxy.url.trim();
    if mode == ProxyMode::Custom && !url.is_empty() {
        for key in PROXY_VARS {
            env::set_var(key, url);
        }
    }

    let bypass = bypass_list(proxy);
    for key in NO_PROXY_VARS {
        env::set_var(key, &bypass);
    }
}

/// The proxy Windows itself is configured to use, for the system mode.
///
/// Read from WinINET's Internet Settings rather than from the environment: in
/// system mode every proxy variable is deliberately cleared, so the
/// environment has nothing to answer with.
#[cfg(windows)]
pub fn system_proxy_url() -> Option<String> {
    use windows_registry::CURRENT_USER;

    let key = CURRENT_USER
        .open(r"Software\Microsoft\Windows\CurrentVersion\Internet Settings")
        .ok()?;

    if key.get_u32("ProxyEnable").ok().unwrap_or(0) != 0 {
        if let Ok(server) = key.get_string("ProxyServer") {
            let server = server.trim();
            if !server.is_empty() {
                return Some(preferred_proxy_server(server));
            }
        }
    }

    // A PAC script decides per request; the URL is the only address to show.
    key.get_string("AutoConfigURL")
        .ok()
        .map(|url| url.trim().to_string())
        .filter(|url| !url.is_empty())
}

#[cfg(not(windows))]
pub fn system_proxy_url() -> Option<String> {
    None
}

/// Windows stores either one `host:port` or `http=…;https=…`; prefer the HTTPS
/// entry because that is what the update endpoints use.
fn preferred_proxy_server(server: &str) -> String {
    if !server.contains('=') {
        return server.to_string();
    }

    let mut https = None;
    let mut http = None;
    for part in server.split(';') {
        if let Some((scheme, value)) = part.split_once('=') {
            let value = value.trim();
            if value.is_empty() {
                continue;
            }
            match scheme.trim().to_ascii_lowercase().as_str() {
                "https" => https = Some(value),
                "http" => http = Some(value),
                _ => {}
            }
        }
    }

    https.or(http).unwrap_or(server).to_string()
}

/// The `NO_PROXY` value a mode exports.
///
/// `*` disables proxying entirely (including the OS proxy for clients that read
/// it); system mode keeps loopback direct because the Clash controller lives
/// there; custom mode adds the user's hosts on top of loopback.
pub fn bypass_list(proxy: &ProxyConfig) -> String {
    if proxy.resolved_mode() == ProxyMode::Custom && proxy.url.trim().is_empty() {
        // A custom mode with no address behaves like "none" instead of silently
        // falling back to the system proxy.
        return "*".to_string();
    }

    match proxy.resolved_mode() {
        ProxyMode::None => "*".to_string(),
        ProxyMode::System => LOOPBACK_BYPASS.join(","),
        ProxyMode::Custom => {
            let mut bypass: Vec<&str> = LOOPBACK_BYPASS.to_vec();
            for entry in proxy
                .no_proxy
                .split(',')
                .map(str::trim)
                .filter(|e| !e.is_empty())
            {
                if !bypass.iter().any(|kept| kept.eq_ignore_ascii_case(entry)) {
                    bypass.push(entry);
                }
            }
            bypass.join(",")
        }
    }
}

/// The directory the pointer currently names, read fresh from disk.
///
/// Unlike [`dir`], this is not cached: the settings page uses it to show what a
/// restart would apply, including a change made in this very session.
pub fn configured_data_dir() -> Option<PathBuf> {
    read_pointer_at(&default_dir())
}

/// Path of the pointer file itself, shown in the UI so it can be edited by hand.
pub fn pointer_path() -> PathBuf {
    default_dir().join(POINTER_FILE)
}

/// Reads the pointer file under `base`, if it names a usable directory.
///
/// `None` covers every "nothing configured" case: a missing file, a blank one,
/// a relative path, or a path that exists but is a file rather than a folder.
pub(crate) fn read_pointer_at(base: &Path) -> Option<PathBuf> {
    let bytes = fs::read(base.join(POINTER_FILE)).ok()?;
    // Notepad adds a BOM by default, so it is dropped before decoding.
    let text = String::from_utf8_lossy(strip_bom(&bytes));
    // Explorer's "Copy as path" wraps the value in quotes; dropping them means
    // pasting straight into the file works.
    let text = text.trim().trim_matches('"').trim();
    if text.is_empty() {
        return None;
    }

    let path = PathBuf::from(text);
    // A relative path would resolve against the working directory, which is not
    // something a user can reason about, so it is treated as unset.
    if !path.is_absolute() {
        return None;
    }
    // An existing non-directory means the value points at a file: using it would
    // make every create_dir_all fail.
    if path.exists() && !path.is_dir() {
        return None;
    }
    Some(path)
}

/// Writes or clears the pointer file under `base`.
///
/// `Some` writes the path atomically; `None` removes the file, which is how the
/// data directory returns to its default. Removing a file that is not there is
/// success, so clearing twice is harmless.
pub(crate) fn write_pointer_at(base: &Path, target: Option<&Path>) -> Result<(), String> {
    let pointer = base.join(POINTER_FILE);

    let Some(target) = target else {
        return match fs::remove_file(&pointer) {
            Ok(()) => Ok(()),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(()),
            Err(error) => Err(format!("Failed to remove {}: {error}", pointer.display())),
        };
    };

    fs::create_dir_all(base)
        .map_err(|error| format!("Failed to create {}: {error}", base.display()))?;

    let mut line = target.display().to_string();
    line.push('\n');

    let temp = pointer.with_extension("txt.tmp");
    fs::write(&temp, line)
        .map_err(|error| format!("Failed to write {}: {error}", temp.display()))?;
    fs::rename(&temp, &pointer)
        .map_err(|error| format!("Failed to replace {}: {error}", pointer.display()))
}

fn fallback_dir() -> PathBuf {
    env::var_os("APPDATA")
        .map(PathBuf::from)
        .or_else(|| {
            env::var_os("USERPROFILE")
                .map(|profile| PathBuf::from(profile).join("AppData").join("Roaming"))
        })
        .unwrap_or_else(|| PathBuf::from("."))
        .join(IDENTIFIER)
}

/// Full path of the configuration file.
pub fn path() -> PathBuf {
    dir().join(FILE_NAME)
}

/// Reads the configuration, falling back to defaults for anything unreadable.
///
/// Never fails: a corrupt or missing file must not stop the app from starting.
pub fn load() -> Config {
    let mut config = fs::read(path())
        .ok()
        .and_then(|bytes| serde_json::from_slice::<Config>(strip_bom(&bytes)).ok())
        .unwrap_or_default();
    config.normalize();
    config
}

/// Persists the configuration atomically.
pub fn save(config: &Config) -> Result<(), String> {
    let _guard = SAVE_LOCK
        .lock()
        .map_err(|_| "Config lock poisoned.".to_string())?;

    let mut normalized = config.clone();
    normalized.normalize();

    let dir = dir();
    fs::create_dir_all(&dir)
        .map_err(|error| format!("Failed to create {}: {error}", dir.display()))?;

    let json = serde_json::to_vec_pretty(&normalized)
        .map_err(|error| format!("Failed to serialize config: {error}"))?;

    let target = path();
    let temp = target.with_extension("json.tmp");

    {
        let mut file = fs::File::create(&temp)
            .map_err(|error| format!("Failed to write {}: {error}", temp.display()))?;
        file.write_all(&json)
            .map_err(|error| format!("Failed to write {}: {error}", temp.display()))?;
        file.sync_all()
            .map_err(|error| format!("Failed to flush {}: {error}", temp.display()))?;
    }

    // `fs::rename` maps to MoveFileExW with MOVEFILE_REPLACE_EXISTING on
    // Windows, so replacing an existing config is atomic on the same volume.
    fs::rename(&temp, &target)
        .map_err(|error| format!("Failed to replace {}: {error}", target.display()))
}

/// Drops a UTF-8 byte order mark.
///
/// Notepad adds one by default, and serde rejects it, which would look like
/// "my settings never save".
pub(crate) fn strip_bom(bytes: &[u8]) -> &[u8] {
    bytes.strip_prefix(&[0xEF, 0xBB, 0xBF]).unwrap_or(bytes)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn partial_json_falls_back_to_defaults() {
        let config: Config = serde_json::from_str("{}").unwrap();
        assert_eq!(config.proxy, ProxyConfig::default());
        assert_eq!(config.file_preview, FilePreviewConfig::default());
        // Standalone is the default, so the sidebar's account stays hidden.
        assert!(!config.networked);
        // The sidebar scrollbar is hidden unless the user turns it on.
        assert!(!config.sidebar_scrollbar);
    }

    #[test]
    fn sidebar_scrollbar_round_trips_as_camel_case() {
        let mut config = Config::default();
        config.sidebar_scrollbar = true;
        let json = serde_json::to_string(&config).unwrap();
        assert!(json.contains("\"sidebarScrollbar\":true"), "{json}");
        let back: Config = serde_json::from_str(&json).unwrap();
        assert!(back.sidebar_scrollbar);
    }

    /// The preview threshold is normalized into the range the settings page
    /// offers: zero means "never written" and becomes the default, while an
    /// out-of-range value pinned to the nearest bound.
    #[test]
    fn file_preview_bytes_are_clamped() {
        let mut config = Config::default();
        assert_eq!(config.file_preview.max_bytes, DEFAULT_FILE_PREVIEW_BYTES);
        assert!(config.file_preview.highlight);

        config.file_preview.max_bytes = 0;
        config.normalize();
        assert_eq!(config.file_preview.max_bytes, DEFAULT_FILE_PREVIEW_BYTES);

        config.file_preview.max_bytes = 1;
        config.normalize();
        assert_eq!(config.file_preview.max_bytes, MIN_FILE_PREVIEW_BYTES);

        config.file_preview.max_bytes = u64::MAX;
        config.normalize();
        assert_eq!(config.file_preview.max_bytes, MAX_FILE_PREVIEW_BYTES);
    }

    /// The Codeg defaults are a developer checkout, and a blank or relative data
    /// directory falls back to the app's own data directory so the feature moves
    /// with everything else.
    #[test]
    fn codeg_defaults_name_a_checkout_and_a_sandboxed_data_dir() {
        let config = Config::default();
        assert_eq!(config.codeg.repo_path, "D:\\codeg");
        assert_eq!(config.codeg.static_dir, "D:\\codeg\\out");
        assert_eq!(config.codeg.port, DEFAULT_CODEG_PORT);
        assert_eq!(config.codeg.url(), "http://127.0.0.1:3080");
        assert_eq!(config.codeg.resolved_data_dir(), dir().join("codeg"));

        // A quoted path pasted from Explorer and a zeroed port are repaired.
        let mut patched: Config = serde_json::from_str(
            r#"{"codeg":{"repoPath":" \"D:\\codeg\" ","port":0,"serverPath":" D:\\codeg\\codeg-server.exe "}}"#,
        )
        .unwrap();
        patched.normalize();
        assert_eq!(patched.codeg.repo_path, "D:\\codeg");
        assert_eq!(patched.codeg.server_path, "D:\\codeg\\codeg-server.exe");
        assert_eq!(patched.codeg.port, DEFAULT_CODEG_PORT);

        let json = serde_json::to_string(&config).unwrap();
        assert!(json.contains("\"repoPath\""), "{json}");
        assert!(json.contains("\"dataDir\""), "{json}");
    }

    #[test]
    fn a_plain_proxy_server_is_kept() {
        assert_eq!(preferred_proxy_server("127.0.0.1:7890"), "127.0.0.1:7890");
    }

    #[test]
    fn an_https_entry_wins_over_http() {
        assert_eq!(
            preferred_proxy_server("http=127.0.0.1:7890;https=127.0.0.1:7891"),
            "127.0.0.1:7891"
        );
        assert_eq!(
            preferred_proxy_server("ftp=127.0.0.1:21;http=127.0.0.1:8080"),
            "127.0.0.1:8080"
        );
    }

    /// A value pasted from a proxy app is usually `host:port`; the scheme is
    /// filled in so reqwest can parse it, and an explicit scheme is kept.
    #[test]
    fn proxy_url_is_trimmed_and_gets_a_default_scheme() {
        let mut config = Config::default();
        config.proxy.url = " 127.0.0.1:7890 ".to_string();
        config.proxy.no_proxy = " localhost,127.0.0.1 ".to_string();
        config.normalize();
        assert_eq!(config.proxy.url, "http://127.0.0.1:7890");
        assert_eq!(config.proxy.no_proxy, "localhost,127.0.0.1");
        // A pre-mode config with an address reads as custom.
        assert_eq!(config.proxy.mode, Some(ProxyMode::Custom));

        config.proxy.url = "socks5://127.0.0.1:7891".to_string();
        config.normalize();
        assert_eq!(config.proxy.url, "socks5://127.0.0.1:7891");
    }

    #[test]
    fn proxy_round_trips_through_json() {
        let mut config = Config::default();
        config.proxy.mode = Some(ProxyMode::Custom);
        config.proxy.url = "http://127.0.0.1:7890".to_string();
        config.proxy.no_proxy = "localhost".to_string();

        let json = serde_json::to_string(&config).unwrap();
        assert!(json.contains("\"mode\":\"custom\""), "{json}");
        assert!(json.contains("\"noProxy\":\"localhost\""), "{json}");

        let back: Config = serde_json::from_str(&json).unwrap();
        assert_eq!(back.proxy, config.proxy);
    }

    /// A config from before modes existed names no mode; the address decides
    /// whether it meant custom or system.
    #[test]
    fn a_missing_proxy_mode_is_inferred_from_the_url() {
        let mut with_url: Config =
            serde_json::from_str(r#"{"proxy":{"url":"http://127.0.0.1:7890"}}"#).unwrap();
        with_url.normalize();
        assert_eq!(with_url.proxy.mode, Some(ProxyMode::Custom));

        let mut without_url: Config = serde_json::from_str(r#"{"proxy":{}}"#).unwrap();
        without_url.normalize();
        assert_eq!(without_url.proxy.mode, Some(ProxyMode::System));

        let mut explicit: Config =
            serde_json::from_str(r#"{"proxy":{"mode":"none","url":"http://127.0.0.1:7890"}}"#)
                .unwrap();
        explicit.normalize();
        assert_eq!(explicit.proxy.mode, Some(ProxyMode::None));
    }

    /// The vault timeout keeps "never" (0) and the offered range, and falls
    /// back to the default for anything larger. The key is camelCase on the
    /// wire like the rest of the config.
    #[test]
    fn vault_auto_lock_minutes_are_normalized() {
        let mut config = Config::default();
        assert_eq!(config.vault.auto_lock_minutes, DEFAULT_AUTO_LOCK_MINUTES);

        config.vault.auto_lock_minutes = 0;
        config.normalize();
        assert_eq!(config.vault.auto_lock_minutes, 0);

        config.vault.auto_lock_minutes = MAX_AUTO_LOCK_MINUTES;
        config.normalize();
        assert_eq!(config.vault.auto_lock_minutes, MAX_AUTO_LOCK_MINUTES);

        config.vault.auto_lock_minutes = MAX_AUTO_LOCK_MINUTES + 1;
        config.normalize();
        assert_eq!(config.vault.auto_lock_minutes, DEFAULT_AUTO_LOCK_MINUTES);
    }

    /// An older `config.json` has no `vault` section at all; it must read as the
    /// default timeout rather than "never", and it must round-trip as
    /// `autoLockMinutes`.
    #[test]
    fn a_missing_vault_section_uses_the_default_timeout() {
        let config: Config = serde_json::from_str(r#"{"networked":true}"#).unwrap();
        assert_eq!(config.vault.auto_lock_minutes, DEFAULT_AUTO_LOCK_MINUTES);

        let json = serde_json::to_string(&config).unwrap();
        assert!(json.contains("\"autoLockMinutes\""), "{json}");
    }

    #[test]
    fn proxy_env_is_applied_and_cleared() {
        let keys = ["HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY"];
        let saved: Vec<Option<String>> = keys.iter().map(|key| env::var(key).ok()).collect();
        let saved_no_proxy = env::var("NO_PROXY").ok();

        apply_proxy_env(&ProxyConfig {
            mode: Some(ProxyMode::Custom),
            url: "http://127.0.0.1:7890".to_string(),
            no_proxy: "localhost".to_string(),
        });
        for key in keys {
            assert_eq!(env::var(key).ok().as_deref(), Some("http://127.0.0.1:7890"));
        }
        assert_eq!(
            env::var("NO_PROXY").ok().as_deref(),
            Some("localhost,127.0.0.1,::1")
        );

        // None clears the address and tells every client to bypass the OS
        // proxy as well.
        apply_proxy_env(&ProxyConfig {
            mode: Some(ProxyMode::None),
            url: "http://127.0.0.1:7890".to_string(),
            no_proxy: String::new(),
        });
        for key in keys {
            assert!(env::var(key).is_err(), "{key} should be removed");
        }
        assert_eq!(env::var("NO_PROXY").ok().as_deref(), Some("*"));

        // System removes the environment proxy so the OS setting can answer,
        // while still keeping loopback direct.
        apply_proxy_env(&ProxyConfig {
            mode: Some(ProxyMode::System),
            url: String::new(),
            no_proxy: String::new(),
        });
        for key in keys {
            assert!(env::var(key).is_err(), "{key} should be removed");
        }
        assert_eq!(
            env::var("NO_PROXY").ok().as_deref(),
            Some("localhost,127.0.0.1,::1")
        );

        for (key, value) in keys.iter().zip(saved) {
            match value {
                Some(value) => env::set_var(key, value),
                None => env::remove_var(key),
            }
        }
        match saved_no_proxy {
            Some(value) => env::set_var("NO_PROXY", value),
            None => env::remove_var("NO_PROXY"),
        }
    }

    /// The AI config sync settings were removed from this struct. An older
    /// `config.json` still carries the `aiConfig` key, which serde must ignore
    /// rather than reject — a deny-unknown-fields mistake would make the whole
    /// file fail to load.
    #[test]
    fn legacy_ai_config_key_is_ignored() {
        let config: Config =
            serde_json::from_str(r#"{"aiConfig":{"enabledAgents":["cursor"]}}"#).unwrap();
        assert_eq!(config, Config::default());
    }

    #[test]
    fn strips_utf8_bom() {
        let mut bytes = vec![0xEF, 0xBB, 0xBF];
        bytes.extend_from_slice(b"{}");
        assert_eq!(strip_bom(&bytes), b"{}");
        assert_eq!(strip_bom(b"{}"), b"{}");
    }

    /// A scratch directory that removes itself, so the pointer tests never touch
    /// the real app-data folder.
    struct Scratch(PathBuf);

    impl Scratch {
        fn new(tag: &str) -> Self {
            let dir = env::temp_dir().join(format!("mabang-config-{tag}-{}", std::process::id()));
            let _ = fs::remove_dir_all(&dir);
            fs::create_dir_all(&dir).unwrap();
            Self(dir)
        }
    }

    impl Drop for Scratch {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn writes_and_reads_back_a_pointer() {
        let scratch = Scratch::new("roundtrip");
        let target = scratch.0.join("data");

        write_pointer_at(&scratch.0, Some(&target)).unwrap();
        assert_eq!(read_pointer_at(&scratch.0), Some(target.clone()));

        // Clearing removes the file, and clearing again is still success.
        write_pointer_at(&scratch.0, None).unwrap();
        assert_eq!(read_pointer_at(&scratch.0), None);
        write_pointer_at(&scratch.0, None).unwrap();
    }

    #[test]
    fn pointer_tolerates_a_hand_edited_file() {
        let scratch = Scratch::new("hand-edited");
        let target = scratch.0.join("data");
        let write = |contents: &[u8]| fs::write(scratch.0.join(POINTER_FILE), contents).unwrap();

        // BOM, surrounding quotes copied from Explorer, and a trailing newline.
        let mut with_bom = vec![0xEF, 0xBB, 0xBF];
        with_bom.extend_from_slice(format!("\"{}\"\r\n", target.display()).as_bytes());
        write(&with_bom);
        assert_eq!(read_pointer_at(&scratch.0), Some(target.clone()));

        write(b"   \n");
        assert_eq!(read_pointer_at(&scratch.0), None);
    }

    #[test]
    fn pointer_rejects_values_that_are_not_a_directory() {
        let scratch = Scratch::new("invalid");

        // A relative path would resolve against the working directory.
        fs::write(scratch.0.join(POINTER_FILE), "data\n").unwrap();
        assert_eq!(read_pointer_at(&scratch.0), None);

        // An existing file cannot be used as a directory.
        let file = scratch.0.join("a-file");
        fs::write(&file, b"x").unwrap();
        fs::write(
            scratch.0.join(POINTER_FILE),
            format!("{}\n", file.display()),
        )
        .unwrap();
        assert_eq!(read_pointer_at(&scratch.0), None);

        // A directory that does not exist yet is fine: it starts empty.
        let missing = scratch.0.join("not-yet");
        fs::write(
            scratch.0.join(POINTER_FILE),
            format!("{}\n", missing.display()),
        )
        .unwrap();
        assert_eq!(read_pointer_at(&scratch.0), Some(missing));
    }
}
