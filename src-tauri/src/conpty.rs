//! Select the packaged Microsoft console host before portable-pty caches its
//! backend. Some inbox Windows builds consume Sixel instead of forwarding it.

use std::fs::File;
use std::io;
use std::os::windows::ffi::OsStrExt;
use std::path::Path;

use sha2::{Digest, Sha256};
use tauri::Manager;
use windows_sys::Win32::System::LibraryLoader::{LoadLibraryExW, LOAD_LIBRARY_SEARCH_SYSTEM32};

// Microsoft.Windows.Console.ConPTY 1.25.260930003. Keep the DLL and host paired;
// the architecture is the app's, including when running under emulation.
const RUNTIMES: &[(&str, &str, &str)] = &[
    (
        "x64",
        "feeef341d891643c62d30b6b07800bc70f0bc148f44cb8c3bee84aa557ae805a",
        "3d66b23d0a71bb8eed2b77edc8b9df9bf54ce6c8fb74c863a30e760997f80586",
    ),
    (
        "arm64",
        "151a02355227710c20c9f8f1eaf68ac4668aa09cdc921adc7ec661804d8eb1bf",
        "4313825a3ba634d113cc6ed3bc8ce735e3c19d360cecd985794787479469f91f",
    ),
    (
        "x86",
        "d145f621bf64a9da3b7395587ddef9831ca404805d8987ec8c9903d0c4603d93",
        "e3e475547d57da0689dc9fc5e0101d10390e2a4719a6eb5dcad569f6cb33c1a3",
    ),
];

pub fn initialize(app: &tauri::AppHandle) {
    if windows_version::OsVersion::current().build < 19041 {
        return;
    }
    let result = app
        .path()
        .resource_dir()
        .map_err(io::Error::other)
        .and_then(|root| preload(&root));
    if let Err(error) = result {
        eprintln!("Bundled ConPTY unavailable; using the default terminal backend: {error}");
    }
}

fn verify(path: &Path, expected: &str) -> io::Result<()> {
    let mut hash = Sha256::new();
    io::copy(&mut File::open(path)?, &mut hash)?;
    if format!("{:x}", hash.finalize()) != expected {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            format!("Unexpected ConPTY runtime content: {}", path.display()),
        ));
    }
    Ok(())
}

fn preload(root: &Path) -> io::Result<()> {
    let arch = match std::env::consts::ARCH {
        "x86_64" => "x64",
        "aarch64" => "arm64",
        other => other,
    };
    let (_, dll_hash, host_hash) = RUNTIMES
        .iter()
        .find(|(name, _, _)| *name == arch)
        .ok_or_else(|| io::Error::other("Unsupported ConPTY architecture"))?;
    let dir = root.join("resources/conpty").join(arch);
    let dll = dir.join("conpty.dll");
    verify(&dll, dll_hash)?;
    verify(&dir.join("OpenConsole.exe"), host_hash)?;

    // SAFETY: the verified DLL path is absolute and NUL-terminated. Resolve its
    // dependencies only in System32. Keep this reference for the process lifetime
    // so portable-pty's later LoadLibraryW("conpty.dll") reuses this module.
    let wide: Vec<u16> = dll.as_os_str().encode_wide().chain([0]).collect();
    let module = unsafe {
        LoadLibraryExW(
            wide.as_ptr(),
            std::ptr::null_mut(),
            LOAD_LIBRARY_SEARCH_SYSTEM32,
        )
    };
    if module.is_null() {
        return Err(io::Error::last_os_error());
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use portable_pty::{native_pty_system, CommandBuilder, PtySize};
    use std::io::{Read, Write};
    use std::sync::mpsc;
    use std::time::Duration;

    // tauri-build stages resources next to the profile's build directory.
    // The test executable itself can be in deps or nested under build/.
    fn staged_resources() -> &'static Path {
        Path::new(env!("OUT_DIR"))
            .ancestors()
            .find(|dir| dir.ends_with("build"))
            .and_then(Path::parent)
            .expect("missing Cargo profile directory")
    }

    #[test]
    fn stages_matching_console_hosts_and_license() {
        let base = staged_resources().join("resources/conpty");
        for (arch, dll, host) in RUNTIMES {
            verify(&base.join(arch).join("conpty.dll"), dll).unwrap();
            verify(&base.join(arch).join("OpenConsole.exe"), host).unwrap();
        }
        assert_eq!(
            std::fs::read(base.join("LICENSE.txt")).unwrap(),
            include_bytes!("../../licenses/Microsoft-ConPTY-LICENSE.txt")
        );
    }

    #[test]
    fn forwards_sixel_to_the_terminal() {
        if windows_version::OsVersion::current().build < 19041 {
            return;
        }
        preload(staged_resources()).unwrap();
        // A 12 by 6 red block. `type` requires neither ImageMagick nor Yazi.
        const SIXEL: &[u8] = b"\x1bP0;1;0q#1;2;100;0;0#1!12~\x1b\\";
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("sample.six"), SIXEL).unwrap();
        let pair = native_pty_system().openpty(PtySize::default()).unwrap();
        let mut reader = pair.master.try_clone_reader().unwrap();
        let mut writer = pair.master.take_writer().unwrap();
        let mut cmd = CommandBuilder::new("cmd.exe");
        cmd.cwd(dir.path());
        cmd.args(["/d", "/c", "type", "sample.six"]);
        let mut child = pair.slave.spawn_command(cmd).unwrap();
        drop(pair.slave);

        let (tx, rx) = mpsc::channel();
        std::thread::spawn(move || {
            let mut buf = [0; 4096];
            while let Ok(n) = reader.read(&mut buf) {
                if n == 0 || tx.send(buf[..n].to_vec()).is_err() {
                    break;
                }
            }
        });

        // Keep stdin open until cmd exits: closing it terminates the console.
        let mut output = Vec::new();
        while let Ok(chunk) = rx.recv_timeout(Duration::from_secs(10)) {
            let start = output.len().saturating_sub(2);
            output.extend_from_slice(&chunk);
            if output[start..].windows(3).any(|w| w == b"\x1b[c") {
                writer.write_all(b"\x1b[?62;4;9;22c").unwrap();
            }
            if output.windows(SIXEL.len()).any(|w| w == SIXEL) {
                let status = child.wait().unwrap();
                assert!(status.success(), "cmd exited with {status:?}");
                return;
            }
        }
        let _ = child.kill();
        panic!("Sixel was missing from the PTY output");
    }
}
