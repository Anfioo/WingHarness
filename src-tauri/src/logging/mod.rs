//! Application logging, panic capture and Windows crash dumps.
//!
//! `tauri-plugin-log` installs the global `log` logger and writes rotating files
//! under [`dir`]. A feature that needs its own log file hangs it off this same
//! directory, so everything a run produced stays under one directory that moves
//! with the data directory.

pub mod store;

use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::Once;

use tauri::AppHandle;
use tauri_plugin_log::{
    Builder, FileOpenStrategy, RotationStrategy, Target, TargetKind, TimezoneStrategy,
};

const DIR: &str = "logs";
const FILE_NAME: &str = "wingharness";
/// 4 MiB per file with five archives, matching `plugins/log.rs`.
const MAX_FILE_SIZE: u128 = 4 * 1024 * 1024;
const MAX_FILES: usize = 5;
/// Target prefix emitted by `@tauri-apps/plugin-log` for frontend records.
const WEBVIEW_TARGET: &str = "webview";

static INSTALL_PANIC_HOOK: Once = Once::new();

/// Directory holding the log files.
pub fn dir() -> PathBuf {
    crate::config::dir().join(DIR)
}

/// Build the plugin's `log` command without installing a logger.
///
/// The plugin's setup hook would otherwise attach an empty global logger before
/// `config::init` runs; [`attach_file_target`] installs the real one once the
/// data directory is known.
pub fn plugin() -> tauri::plugin::TauriPlugin<tauri::Wry> {
    Builder::new().skip_logger().build()
}

/// Attach the file target once `config::init` has resolved the data directory.
///
/// The target is created here rather than in [`plugin`] so `dir()` honours
/// `data-dir.txt` instead of evaluating against Tauri's default config
/// directory before setup runs. `LogDir` is deliberately unused: it always
/// points at `%APPDATA%\<identifier>\logs`, ignoring a custom data directory.
pub fn attach_file_target<R: tauri::Runtime>(app: &tauri::AppHandle<R>) {
    store::init();
    let system = crate::config::load().system;
    let (_, max_level, logger) = match split_logger(app, system) {
        Ok(result) => result,
        Err(error) => {
            eprintln!("logging_attach_failed error={error}");
            return;
        }
    };
    if let Err(error) = tauri_plugin_log::attach_logger(max_level, logger) {
        eprintln!("logging_install_failed error={error}");
    }
    log::info!("logging initialized in {}", dir().display());
}

/// Whether this process was started with WebView inspector support enabled.
///
/// Debug builds always have it; a packaged build needs the `devtools` feature.
pub fn dev_tools_available() -> bool {
    cfg!(any(debug_assertions, feature = "devtools"))
}

/// Resolve the configured file target, kept separate for tests.
fn split_logger<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    system: crate::config::SystemConfig,
) -> Result<
    (
        tauri::plugin::TauriPlugin<R>,
        log::LevelFilter,
        Box<dyn log::Log>,
    ),
    tauri_plugin_log::Error,
> {
    Builder::new()
        .level(system.log_level.to_level_filter())
        // Application modules get one level more detail than the global floor;
        // dependencies such as `wry` and `tracing` stay quiet at Info.
        .level_for(
            "wingharness",
            system
                .log_level
                .to_level_filter()
                .max(log::LevelFilter::Info),
        )
        .level_for("wry", log::LevelFilter::Warn)
        .level_for("tauri", log::LevelFilter::Warn)
        .level_for("tracing", log::LevelFilter::Warn)
        .timezone_strategy(TimezoneStrategy::UseLocal)
        .rotation_strategy(RotationStrategy::KeepSome(MAX_FILES))
        .file_open_strategy(FileOpenStrategy::Rotate)
        .max_file_size(MAX_FILE_SIZE)
        .clear_targets()
        .target(Target::new(TargetKind::Folder {
            path: dir(),
            file_name: Some(FILE_NAME.to_string()),
        }))
        // Mirror the same records into SQLite for the Settings log viewer.
        // Even when the file level is Off, WARN/ERROR still reach the store.
        .target(
            Target::new(TargetKind::Dispatch(
                tauri_plugin_log::fern::Dispatch::new().chain(
                    tauri_plugin_log::fern::Output::call(|record| {
                        store::record(
                            record.level().as_str(),
                            record.target(),
                            &record.args().to_string(),
                            record.file(),
                            record.line(),
                        );
                    }),
                ),
            ))
            .filter(move |meta| {
                system.log_level != crate::config::LogLevelConfig::Off
                    || meta.level() <= log::Level::Warn
            }),
        )
        .split(app)
}

/// Install the panic hook once, as early as possible in `run()`.
///
/// A panic in a packaged Windows build otherwise goes only to stderr, which
/// has no console attached. The hook appends the panic location, message and
/// thread name to `logs/panic.log`, then delegates to the previous hook so
/// debug builds still print the default backtrace.
pub fn install_panic_hook() {
    INSTALL_PANIC_HOOK.call_once(|| {
        let previous = std::panic::take_hook();
        std::panic::set_hook(Box::new(move |info| {
            let location = info
                .location()
                .map(|site| format!("{}:{}", site.file(), site.line()))
                .unwrap_or_else(|| "unknown".to_string());
            let payload = info
                .payload()
                .downcast_ref::<&str>()
                .map(|text| (*text).to_string())
                .or_else(|| info.payload().downcast_ref::<String>().cloned())
                .unwrap_or_else(|| "non-string panic payload".to_string());
            let thread = std::thread::current()
                .name()
                .unwrap_or("<unnamed>")
                .to_string();
            write_panic(&format!(
                "PANIC thread={thread} location={location} message={payload}"
            ));
            previous(info);
        }));
    });
}

/// Log a panic line into `logs/panic.log`, best-effort.
fn write_panic(line: &str) {
    write_in(&dir(), "panic", line);
    log::error!("{line}");
}

/// Append one timestamped line to `<base>/<id>.log`, rotating when full.
fn write_in(base: &Path, id: &str, line: &str) {
    if fs::create_dir_all(base).is_err() {
        return;
    }
    let path = base.join(format!("{id}.log"));
    rotate_if_full(&path);
    let Ok(mut file) = OpenOptions::new().create(true).append(true).open(&path) else {
        return;
    };
    let _ = writeln!(
        file,
        "{} {line}",
        chrono::Local::now().format("%Y-%m-%d %H:%M:%S")
    );
}

/// Shift numbered archives (`<name>.1.log` … `<name>.5.log`) before opening.
fn rotate_if_full(path: &Path) {
    let size = fs::metadata(path).map(|meta| meta.len()).unwrap_or(0);
    if size <= MAX_FILE_SIZE as u64 {
        return;
    }
    let archive = |index: usize| path.with_extension(format!("{index}.log"));
    let _ = fs::remove_file(archive(MAX_FILES));
    for index in (1..MAX_FILES).rev() {
        let from = archive(index);
        if from.exists() {
            let _ = fs::rename(&from, archive(index + 1));
        }
    }
    let _ = fs::rename(path, archive(1));
}

/// Enable Windows Error Reporting `LocalDumps` for this executable on startup.
///
/// A hard crash (access violation, stack overflow, abort) kills the process
/// before Rust can log anything. WER writes a full minidump to
/// `<data dir>/logs/crashes` instead, so there is at least a dump to inspect.
/// The key is created under HKCU and needs no elevation. Best-effort: a
/// refused registry write must never prevent the app from starting.
#[cfg(windows)]
pub fn install_crash_dumps(app: &AppHandle) {
    use windows_registry::CURRENT_USER;

    let dump_dir = dir().join("crashes");
    if fs::create_dir_all(&dump_dir).is_err() {
        return;
    }
    let exe = std::env::current_exe().unwrap_or_default();
    let Some(name) = exe.file_name().and_then(|value| value.to_str()) else {
        return;
    };
    let key_path = format!(r"Software\Microsoft\Windows\Windows Error Reporting\LocalDumps\{name}");

    let Ok(key) = CURRENT_USER.create(&key_path) else {
        return;
    };
    let _ = key.set_string("DumpFolder", &dump_dir.to_string_lossy());
    let _ = key.set_u32("DumpType", 2);
    let _ = key.set_u32("DumpCount", 3);
    let _ = app;
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_dir(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("wh-logging-{tag}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        dir
    }

    #[test]
    fn a_log_lives_under_the_app_log_folder() {
        assert!(dir().ends_with(Path::new("logs")));
    }

    #[test]
    fn panic_lines_are_timestamped() {
        let base = temp_dir("panic");
        write_in(
            &base,
            "panic",
            "PANIC thread=main location=a.rs:1 message=boom",
        );
        let text = fs::read_to_string(base.join("panic.log")).unwrap();
        assert!(text.contains("PANIC thread=main location=a.rs:1 message=boom"));
        assert_eq!(&text[4..5], "-", "no date: {text}");
        let _ = fs::remove_dir_all(&base);
    }

    #[test]
    fn rotating_shifts_older_archives_along() {
        let base = temp_dir("rotate");
        fs::create_dir_all(&base).unwrap();
        let path = base.join("panic.log");
        fs::write(base.join("panic.1.log"), "newer\n").unwrap();
        fs::write(&path, vec![b'x'; MAX_FILE_SIZE as usize + 1]).unwrap();

        rotate_if_full(&path);

        assert!(!path.exists());
        assert_eq!(
            fs::read_to_string(base.join("panic.2.log")).unwrap(),
            "newer\n"
        );
        assert_eq!(
            fs::metadata(base.join("panic.1.log")).unwrap().len(),
            MAX_FILE_SIZE as u64 + 1
        );
        let _ = fs::remove_dir_all(&base);
    }
}
