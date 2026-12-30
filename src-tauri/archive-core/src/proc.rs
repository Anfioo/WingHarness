//! The 7-Zip child process: hidden window, progress parsing and cancellation.
//!
//! 7-Zip writes progress to stderr (`-bsp2`) and file names to stdout
//! (`-bso1`). Each pipe is drained by its own reader thread; the main thread
//! only polls the child and invokes the callbacks, so a slow callback can never
//! block a pipe. Progress is monotonic: 7-Zip's percentage jumps back between
//! files and at layer boundaries. The full command line is never logged — it
//! may carry `-p<password>`.

use std::io::{BufRead, BufReader, Read};
use std::path::Path;
use std::process::{ChildStderr, ChildStdout, Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{self, RecvTimeoutError, Sender};
use std::time::Duration;

use crate::error::{ArchiveError, ArchiveErrorCode, ArchiveResult};
use crate::models::ProcOutcome;

/// `CREATE_NO_WINDOW`: never flash a console window for the child.
#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;
/// `BELOW_NORMAL_PRIORITY_CLASS`: the child yields CPU to foreground work.
#[cfg(windows)]
const BELOW_NORMAL_PRIORITY_CLASS: u32 = 0x0000_4000;

/// How often the main thread checks the child and drains its output.
const POLL_INTERVAL: Duration = Duration::from_millis(10);

/// How many stderr lines the outcome keeps for password classification.
const STDERR_TAIL_LINES: usize = 20;

/// Which pipe a frame came from.
enum Stream {
    Stdout,
    Stderr,
}

/// One framed chunk of child output, handed to the main thread.
struct Frame {
    stream: Stream,
    text: String,
}

/// One parsed update from the child process.
pub enum ProcUpdate<'a> {
    /// A monotonic progress percentage (`0..=100`).
    Progress(f32),
    /// A line from stdout: usually an extracted file name.
    Stdout(&'a str),
    /// A non-progress line from stderr.
    Stderr(&'a str),
}

/// Run `exe` with `args`, framing its output into progress and line updates.
#[allow(clippy::too_many_arguments)]
pub fn run(
    exe: &Path,
    args: &[String],
    cwd: Option<&Path>,
    cancel: &AtomicBool,
    low_priority: bool,
    on_update: &mut dyn FnMut(ProcUpdate<'_>),
) -> ArchiveResult<ProcOutcome> {
    let mut command = Command::new(exe);
    command
        .args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    if let Some(directory) = cwd {
        command.current_dir(directory);
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        let mut flags = CREATE_NO_WINDOW;
        if low_priority {
            flags |= BELOW_NORMAL_PRIORITY_CLASS;
        }
        command.creation_flags(flags);
    }
    #[cfg(not(windows))]
    let _ = low_priority;

    let mut child = command.spawn().map_err(|error| {
        ArchiveError::new(
            ArchiveErrorCode::ToolUnavailable,
            format!("The 7-Zip process could not be started: {error}"),
        )
    })?;

    let (sender, receiver) = mpsc::channel();
    let stderr_reader = child.stderr.take().map(|pipe| {
        let sender = sender.clone();
        std::thread::spawn(move || read_stderr(pipe, sender))
    });
    let stdout_reader = child.stdout.take().map(|pipe| {
        let sender = sender.clone();
        std::thread::spawn(move || read_stdout(pipe, sender))
    });
    drop(sender);

    let mut progress = -1.0f32;
    let mut stderr_tail: Vec<String> = Vec::new();
    let mut cancelled = false;
    let mut wait_error: Option<ArchiveError> = None;

    let status = loop {
        if cancel.load(Ordering::SeqCst) {
            cancelled = true;
            let _ = child.kill();
            let _ = child.wait();
            break None;
        }
        match child.try_wait() {
            Ok(Some(status)) => break Some(status),
            Ok(None) => {}
            Err(error) => {
                let _ = child.kill();
                let _ = child.wait();
                wait_error = Some(ArchiveError::io(format!(
                    "The 7-Zip process could not be polled: {error}"
                )));
                break None;
            }
        }
        match receiver.recv_timeout(POLL_INTERVAL) {
            Ok(frame) => handle_frame(frame, &mut progress, &mut stderr_tail, on_update),
            Err(RecvTimeoutError::Timeout) => {}
            // Both readers are done; keep polling until the child exits too.
            Err(RecvTimeoutError::Disconnected) => std::thread::sleep(POLL_INTERVAL),
        }
    };

    if let Some(handle) = stderr_reader {
        if handle.join().is_err() {
            return Err(ArchiveError::io("A 7-Zip stderr reader thread panicked."));
        }
    }
    if let Some(handle) = stdout_reader {
        if handle.join().is_err() {
            return Err(ArchiveError::io("A 7-Zip stdout reader thread panicked."));
        }
    }
    // Collect what the pipes still held when the child exited.
    while let Ok(frame) = receiver.try_recv() {
        handle_frame(frame, &mut progress, &mut stderr_tail, on_update);
    }

    if let Some(error) = wait_error {
        return Err(error);
    }
    if cancelled {
        return Err(ArchiveError::new(
            ArchiveErrorCode::Cancelled,
            "The task was cancelled.",
        ));
    }
    Ok(ProcOutcome {
        code: status.and_then(|status| status.code()),
        stderr_tail: stderr_tail.join("\n"),
    })
}

/// The percentage on a `-bsp2` progress line, when there is one.
pub fn parse_percent(line: &str) -> Option<f32> {
    let percent_index = line.rfind('%')?;
    let mut number = String::new();
    for character in line[..percent_index].chars().rev() {
        if character.is_ascii_digit() || (character == '.' && !number.is_empty()) {
            number.insert(0, character);
        } else if character == ' ' || character == '\t' {
            if !number.is_empty() {
                break;
            }
        } else {
            break;
        }
    }
    if number.is_empty() {
        return None;
    }
    number.parse::<f32>().ok().filter(|value| value.is_finite())
}

fn handle_frame(
    frame: Frame,
    progress: &mut f32,
    stderr_tail: &mut Vec<String>,
    on_update: &mut dyn FnMut(ProcUpdate<'_>),
) {
    match frame.stream {
        Stream::Stdout => on_update(ProcUpdate::Stdout(&frame.text)),
        Stream::Stderr => match parse_percent(&frame.text) {
            Some(percent) => {
                let percent = percent.clamp(0.0, 100.0);
                if percent > *progress {
                    *progress = percent;
                    on_update(ProcUpdate::Progress(percent));
                }
            }
            None => {
                stderr_tail.push(frame.text.clone());
                if stderr_tail.len() > STDERR_TAIL_LINES {
                    stderr_tail.remove(0);
                }
                on_update(ProcUpdate::Stderr(&frame.text));
            }
        },
    }
}

/// Frame stderr on `\r`, `\n` and `\x08`. The latter is the backspace 7-Zip
/// emits between in-place progress updates; it still carries a percentage.
fn read_stderr(pipe: ChildStderr, sender: Sender<Frame>) {
    let mut reader = BufReader::new(pipe);
    let mut buffer = [0u8; 4096];
    let mut frame = Vec::new();
    loop {
        let read = match reader.read(&mut buffer) {
            Ok(0) => break,
            Ok(read) => read,
            Err(error) if error.kind() == std::io::ErrorKind::Interrupted => continue,
            Err(_) => break,
        };
        for &byte in &buffer[..read] {
            if byte == b'\r' || byte == b'\n' || byte == b'\x08' {
                if !frame.is_empty() {
                    let text = String::from_utf8_lossy(&frame).into_owned();
                    frame.clear();
                    if sender
                        .send(Frame {
                            stream: Stream::Stderr,
                            text,
                        })
                        .is_err()
                    {
                        return;
                    }
                }
            } else {
                frame.push(byte);
            }
        }
    }
    if !frame.is_empty() {
        let text = String::from_utf8_lossy(&frame).into_owned();
        let _ = sender.send(Frame {
            stream: Stream::Stderr,
            text,
        });
    }
}

/// Read stdout line by line.
fn read_stdout(pipe: ChildStdout, sender: Sender<Frame>) {
    let mut reader = BufReader::new(pipe);
    let mut line = Vec::new();
    loop {
        line.clear();
        match reader.read_until(b'\n', &mut line) {
            Ok(0) => break,
            Ok(_) => {
                while matches!(line.last(), Some(&b'\n') | Some(&b'\r')) {
                    line.pop();
                }
                if line.is_empty() {
                    continue;
                }
                let text = String::from_utf8_lossy(&line).into_owned();
                if sender
                    .send(Frame {
                        stream: Stream::Stdout,
                        text,
                    })
                    .is_err()
                {
                    break;
                }
            }
            Err(_) => break,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::AtomicBool;

    #[test]
    fn parses_the_progress_forms_7zip_emits() {
        assert_eq!(parse_percent("  0%"), Some(0.0));
        assert_eq!(parse_percent("  3%"), Some(3.0));
        assert_eq!(parse_percent(" 12% 435"), Some(12.0));
        assert_eq!(parse_percent("100%"), Some(100.0));
        assert_eq!(parse_percent("Extracting  archive.zip   15%"), Some(15.0));
        assert_eq!(parse_percent(" 99.5%"), Some(99.5));
    }

    #[test]
    fn ignores_lines_without_a_percentage() {
        assert_eq!(parse_percent("Everything is Ok"), None);
        assert_eq!(parse_percent("  %"), None);
        assert_eq!(parse_percent(""), None);
    }

    #[test]
    #[ignore = "spawns a real child process"]
    fn passes_the_working_directory_to_the_child() {
        let dir = std::env::temp_dir().join(format!("archive-proc-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();

        let cancel = AtomicBool::new(false);
        let mut lines: Vec<String> = Vec::new();
        let mut on_update = |update: ProcUpdate<'_>| match update {
            ProcUpdate::Stdout(line) | ProcUpdate::Stderr(line) => lines.push(line.to_string()),
            ProcUpdate::Progress(_) => {}
        };
        let args = vec!["/C".to_string(), "cd".to_string()];

        let outcome = run(
            Path::new("cmd.exe"),
            &args,
            Some(&dir),
            &cancel,
            false,
            &mut on_update,
        )
        .unwrap();

        assert_eq!(outcome.code, Some(0));
        let expected = dir.to_string_lossy().to_lowercase();
        let printed = lines.join("\n").to_lowercase();
        assert!(printed.contains(&expected), "child printed {printed:?}");

        std::fs::remove_dir_all(&dir).ok();
    }
}
