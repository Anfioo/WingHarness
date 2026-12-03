//! Child-process creation: every non-interactive child is hidden.
//!
//! A packaged GUI build has no console attached, so Windows would give each
//! spawned process a console window of its own — a flash of black cmd windows
//! for every git invocation. `hidden` sets `CREATE_NO_WINDOW` to prevent that.
//! The interactive editor is the one deliberate exception and spawns directly.

use std::ffi::OsStr;
use std::process::Command;

/// `CREATE_NO_WINDOW`: never flash a console window for the child.
#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

/// Build a command for a non-interactive child process. On Windows the
/// `CREATE_NO_WINDOW` flag keeps a GUI build from opening a console window for
/// every git invocation.
#[cfg(windows)]
pub fn hidden<S: AsRef<OsStr>>(program: S) -> Command {
    use std::os::windows::process::CommandExt;
    let mut command = Command::new(program);
    command.creation_flags(CREATE_NO_WINDOW);
    command
}

/// Build a command for a non-interactive child process. Other platforms need
/// no flag.
#[cfg(not(windows))]
pub fn hidden<S: AsRef<OsStr>>(program: S) -> Command {
    Command::new(program)
}

#[cfg(test)]
mod tests {
    use std::path::{Path, PathBuf};

    fn rust_sources(dir: &Path, out: &mut Vec<PathBuf>) {
        for entry in std::fs::read_dir(dir).expect("read src dir").flatten() {
            let path = entry.path();
            if path.is_dir() {
                rust_sources(&path, out);
            } else if path.extension().is_some_and(|ext| ext == "rs") {
                out.push(path);
            }
        }
    }

    /// A source-level guard: a new spawn that skips [`super::hidden`] brings
    /// the console-window flash back. `editor.rs` is exempt because the user's
    /// editor must stay visible, and code under `#[cfg(test)]` is not shipped.
    #[test]
    fn every_spawn_goes_through_hidden() {
        let src = Path::new(env!("CARGO_MANIFEST_DIR")).join("src");
        let mut files = Vec::new();
        rust_sources(&src, &mut files);
        let mut offenders = Vec::new();
        for file in files {
            let name = file
                .file_name()
                .and_then(|name| name.to_str())
                .unwrap_or_default();
            if name == "proc.rs" || name == "editor.rs" {
                continue;
            }
            let text = std::fs::read_to_string(&file).expect("read source");
            let mut in_test_code = false;
            for (index, line) in text.lines().enumerate() {
                let trimmed = line.trim_start();
                if trimmed.starts_with("#[cfg(test)]") {
                    in_test_code = true;
                }
                if in_test_code || trimmed.starts_with("//") {
                    continue;
                }
                if line.contains("Command::new(") {
                    offenders.push(format!("{}:{}", file.display(), index + 1));
                }
            }
        }
        assert!(
            offenders.is_empty(),
            "spawn without proc::hidden (flashes a console window on Windows): {}",
            offenders.join(", ")
        );
    }
}
