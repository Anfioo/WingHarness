//! Single-layer extraction, the nested loop and the rollback policy.
//!
//! `run` extracts the task's own archive into `task.destination`, then walks
//! the destination for further archives and expands them layer by layer. Nested
//! archives are grouped by parent folder: a folder that holds an archive this
//! run created and nothing else is expanded, while a folder with two or more
//! archives is skipped as a whole so unrelated packages never get unpacked in
//! an arbitrary order. Every nested package is moved to the recycle bin after a
//! successful extraction.
//!
//! The queue owns rollback; this module only reports the error.

use std::collections::{BTreeMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::atomic::Ordering;
use std::time::{SystemTime, UNIX_EPOCH};

use walkdir::WalkDir;

use crate::error::{ArchiveError, ArchiveErrorCode, ArchiveResult};
use crate::models::{
    ArchiveCollision, ArchiveLogLevel, ArchiveLogLine, ProcOutcome, TaskRuntime, TaskSink,
};
use crate::proc;
use crate::targets;
use crate::trash;

/// The deepest layer a nested expansion may reach, counting the archive's own
/// first extraction as layer 1.
const MAX_NESTED_DEPTH: u32 = 20;

/// The knobs one extraction run takes from its request and the settings.
pub struct ArchiveExtractOptions {
    pub nested: bool,
    pub flatten: bool,
    pub in_place: bool,
    pub collision: ArchiveCollision,
    pub low_priority: bool,
}

/// Run one extraction task, reporting progress and logs through `sink`.
pub fn run(
    exe: &Path,
    task: &mut TaskRuntime,
    options: &ArchiveExtractOptions,
    sink: TaskSink<'_>,
) -> ArchiveResult<()> {
    let Some(input) = task.inputs.first().map(PathBuf::from) else {
        return Err(ArchiveError::invalid_input(
            "inputs",
            "The extraction task has no input archive.",
        ));
    };
    let destination = PathBuf::from(&task.destination);

    // The queue normally creates the destination before the run; doing it here
    // as well keeps a direct call (and its tests) self-contained.
    std::fs::create_dir_all(&destination).map_err(|error| {
        log::warn!(
            "archive_extract_destination_create_failed path={} error={error}",
            destination.display()
        );
        ArchiveError::io(format!(
            "The destination folder could not be created: {error}"
        ))
    })?;

    log(
        &sink,
        task,
        ArchiveLogLevel::Info,
        format!(
            "Extracting {} into {}.",
            display_name(&input),
            destination.display()
        ),
    );
    if options.in_place {
        log(
            &sink,
            task,
            ArchiveLogLevel::Info,
            "In-place extraction writes into the archive's own folder.".to_string(),
        );
    }

    if task.cancel.load(Ordering::SeqCst) {
        return Err(cancelled_error());
    }

    let mut layer = 1;
    task.depth = layer;
    extract_layer(
        exe,
        &input,
        &destination,
        task,
        layer,
        options.collision,
        options.low_priority,
        &sink,
    )?;

    // A retry after a password failure keeps `Skip` on the nested layers too:
    // the files an earlier attempt produced are still on disk.
    let nested_collision = match options.collision {
        ArchiveCollision::Skip => ArchiveCollision::Skip,
        _ => ArchiveCollision::Rename,
    };

    if options.nested {
        // The task's own archive is outside the destination for a sibling or
        // custom target, but an in-place extraction puts it inside, so it must
        // never be treated as a nested package of itself.
        let mut processed: HashSet<PathBuf> = HashSet::new();
        processed.insert(canonical(&input));

        layer += 1;
        loop {
            if layer > MAX_NESTED_DEPTH {
                log(
                    &sink,
                    task,
                    ArchiveLogLevel::Info,
                    format!("Stopped nested extraction at the {MAX_NESTED_DEPTH}-layer limit."),
                );
                break;
            }

            let groups = scan_nested_groups(&destination, &processed);
            if groups.is_empty() {
                break;
            }

            let mut expanded_any = false;
            for (parent, archives) in groups {
                if archives.len() >= 2 {
                    let names: Vec<String> =
                        archives.iter().map(|path| display_name(path)).collect();
                    log(
                        &sink,
                        task,
                        ArchiveLogLevel::Info,
                        format!(
                            "Skipping {} nested archives in {} ({}); a folder with several archives is left alone.",
                            archives.len(),
                            parent.display(),
                            names.join(", ")
                        ),
                    );
                    for archive in archives {
                        processed.insert(canonical(&archive));
                    }
                    continue;
                }

                let Some(archive) = archives.into_iter().next() else {
                    continue;
                };
                if task.cancel.load(Ordering::SeqCst) {
                    return Err(cancelled_error());
                }

                task.depth = layer;
                log(
                    &sink,
                    task,
                    ArchiveLogLevel::Info,
                    format!(
                        "Extracting nested archive {} (layer {layer}) into {}.",
                        display_name(&archive),
                        parent.display()
                    ),
                );
                extract_layer(
                    exe,
                    &archive,
                    &parent,
                    task,
                    layer,
                    nested_collision,
                    options.low_priority,
                    &sink,
                )?;
                processed.insert(canonical(&archive));

                match trash::move_to_trash(&archive) {
                    Ok(()) => log(
                        &sink,
                        task,
                        ArchiveLogLevel::Info,
                        format!(
                            "Moved the nested archive {} to the recycle bin.",
                            display_name(&archive)
                        ),
                    ),
                    Err(error) => log(
                        &sink,
                        task,
                        ArchiveLogLevel::Error,
                        format!(
                            "The nested archive {} could not be moved to the recycle bin: {error}",
                            display_name(&archive)
                        ),
                    ),
                }
                expanded_any = true;
            }

            if !expanded_any {
                break;
            }
            layer += 1;
        }
    }

    if options.flatten {
        if task.cancel.load(Ordering::SeqCst) {
            return Err(cancelled_error());
        }
        task.progress = 98.0;
        (sink.task)(&task.to_view());
        targets::flatten_single_subdir(&destination)?;
        log(
            &sink,
            task,
            ArchiveLogLevel::Info,
            "Moved the single subfolder's contents up into the destination.".to_string(),
        );
    }

    Ok(())
}

fn extract_layer(
    exe: &Path,
    archive: &Path,
    destination: &Path,
    task: &mut TaskRuntime,
    layer: u32,
    collision: ArchiveCollision,
    low_priority: bool,
    sink: &TaskSink<'_>,
) -> ArchiveResult<()> {
    let (base, span) = layer_band(layer);
    let mut args = vec![
        "x".to_string(),
        archive.to_string_lossy().into_owned(),
        format!("-o{}", destination.to_string_lossy()),
        "-y".to_string(),
        "-bso1".to_string(),
        "-bse1".to_string(),
        "-bsp2".to_string(),
        "-bb1".to_string(),
    ];
    if let Some(password) = task.password.as_deref().filter(|value| !value.is_empty()) {
        args.push(format!("-p{password}"));
    }
    match collision {
        // `-y` already assumes yes for every question, which overwrites.
        ArchiveCollision::Overwrite => {}
        // Rename the extracted file instead of overwriting or skipping it.
        ArchiveCollision::Rename => args.push("-aou".to_string()),
        // Skip files that already exist, used when a task is retried after a
        // password failure.
        ArchiveCollision::Skip => args.push("-aos".to_string()),
    }

    // Clone the flag so the progress closure can borrow the task mutably while
    // the child still reads the same cancellation bit.
    let cancel = std::sync::Arc::clone(&task.cancel);
    task.current_progress = 0.0;
    task.current_file = None;
    let mut on_update = |update: proc::ProcUpdate<'_>| match update {
        proc::ProcUpdate::Progress(percent) => {
            let clamped = percent.clamp(0.0, 100.0);
            task.current_progress = clamped;
            task.progress = base + clamped / 100.0 * span;
            task.depth = layer;
            (sink.task)(&task.to_view());
        }
        proc::ProcUpdate::Stdout(line) => {
            // `-bb1` lists each processed entry as `- <path>` on stdout;
            // directories end with a separator and are skipped.
            let line = line.trim();
            let Some(name) = line.strip_prefix("- ") else {
                return;
            };
            let name = name.trim_end();
            if name.is_empty() || name.ends_with('\\') || name.ends_with('/') {
                return;
            }
            task.current_file = Some(name.to_string());
            task.depth = layer;
            (sink.task)(&task.to_view());
        }
        proc::ProcUpdate::Stderr(_) => {}
    };

    let outcome = proc::run(
        exe,
        &args,
        None,
        cancel.as_ref(),
        low_priority,
        &mut on_update,
    )?;
    if cancel.load(Ordering::SeqCst) {
        return Err(cancelled_error());
    }
    if let Some(error) = classify_failure(&outcome, task.password.as_deref()) {
        return Err(error);
    }
    Ok(())
}

/// Turn a finished 7-Zip child into an error, if it is one.
///
/// 7-Zip reports a missing or wrong password through exit code 2; without a
/// password the same failure means one is required, so the page can ask for it.
pub(crate) fn classify_failure(
    outcome: &ProcOutcome,
    password: Option<&str>,
) -> Option<ArchiveError> {
    let has_password = password.map(|value| !value.is_empty()).unwrap_or(false);
    let redacted = redact_password_fragments(&outcome.stderr_tail);
    let stderr_tail = redacted.trim();
    let wrong_password = redacted.to_ascii_lowercase().contains("wrong password");

    if wrong_password || outcome.code == Some(2) {
        let error = if has_password {
            ArchiveError::new(
                ArchiveErrorCode::WrongPassword,
                "The archive password is incorrect.",
            )
        } else {
            ArchiveError::new(
                ArchiveErrorCode::PasswordRequired,
                "The archive is encrypted; a password is required.",
            )
        };
        return Some(error.with_detail(serde_json::json!({ "stderr": stderr_tail })));
    }

    match outcome.code {
        Some(0) => None,
        Some(code) => Some(
            ArchiveError::new(
                ArchiveErrorCode::Io,
                format!("7-Zip exited with code {code}."),
            )
            .with_detail(serde_json::json!({ "stderr": stderr_tail })),
        ),
        None => Some(
            ArchiveError::new(
                ArchiveErrorCode::Io,
                "7-Zip ended without reporting an exit code.",
            )
            .with_detail(serde_json::json!({ "stderr": stderr_tail })),
        ),
    }
}

/// Hide any `-p<password>` fragment before a tail reaches an error message or
/// the task console. 7-Zip does not echo the command line on a normal failure,
/// but a command-line error can quote it.
fn redact_password_fragments(text: &str) -> String {
    let mut output = String::with_capacity(text.len());
    for (line_index, line) in text.lines().enumerate() {
        if line_index > 0 {
            output.push('\n');
        }
        let mut rest = line;
        while let Some(position) = rest.find("-p") {
            let boundary = rest[..position]
                .chars()
                .last()
                .map(char::is_whitespace)
                .unwrap_or(true);
            if !boundary {
                output.push_str(&rest[..position + 2]);
                rest = &rest[position + 2..];
                continue;
            }
            let after = &rest[position + 2..];
            let end = after.find(char::is_whitespace).unwrap_or(after.len());
            output.push_str(&rest[..position]);
            if end == 0 {
                output.push_str("-p");
            } else {
                output.push_str("-p***");
            }
            rest = &after[end..];
        }
        output.push_str(rest);
    }
    output
}

/// The slice of the 0-100 total that one layer's own 0-100 covers.
fn layer_band(layer: u32) -> (f32, f32) {
    if layer <= 1 {
        (0.0, 55.0)
    } else {
        let base = (55.0 + (layer as f32 - 2.0) * 4.0).min(90.0);
        (base, 5.0_f32.min(95.0 - base))
    }
}

/// Archive files under `destination`, grouped by their parent folder and
/// ignoring anything already processed (or deliberately skipped) this run.
fn scan_nested_groups(
    destination: &Path,
    processed: &HashSet<PathBuf>,
) -> BTreeMap<PathBuf, Vec<PathBuf>> {
    let mut groups: BTreeMap<PathBuf, Vec<PathBuf>> = BTreeMap::new();
    for entry in WalkDir::new(destination)
        .follow_links(false)
        .into_iter()
        .filter_map(Result::ok)
    {
        if !entry.file_type().is_file() {
            continue;
        }
        let path = entry.into_path();
        if !targets::is_archive_path(&path) || processed.contains(&canonical(&path)) {
            continue;
        }
        let parent = path
            .parent()
            .map(Path::to_path_buf)
            .unwrap_or_else(|| destination.to_path_buf());
        groups.entry(parent).or_default().push(path);
    }
    for archives in groups.values_mut() {
        archives.sort();
    }
    groups
}

fn canonical(path: &Path) -> PathBuf {
    std::fs::canonicalize(path).unwrap_or_else(|_| path.to_path_buf())
}

fn cancelled_error() -> ArchiveError {
    ArchiveError::new(ArchiveErrorCode::Cancelled, "The extraction was cancelled.")
}

fn display_name(path: &Path) -> String {
    path.file_name()
        .map(|name| name.to_string_lossy().into_owned())
        .unwrap_or_else(|| path.display().to_string())
}

fn log(sink: &TaskSink<'_>, task: &TaskRuntime, level: ArchiveLogLevel, message: String) {
    (sink.log)(&ArchiveLogLine {
        task_id: task.id.clone(),
        // The queue assigns the sequence and timestamp when it appends the
        // line to the task's ring.
        seq: 0,
        level,
        message,
        at_ms: now_ms(),
    });
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|elapsed| elapsed.as_millis() as u64)
        .unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    struct TempDir(PathBuf);

    impl TempDir {
        fn new() -> Self {
            let path =
                std::env::temp_dir().join(format!("wh-archive-extract-{}", uuid::Uuid::new_v4()));
            fs::create_dir_all(&path).expect("create temp dir");
            Self(path)
        }

        fn path(&self) -> &Path {
            &self.0
        }
    }

    impl Drop for TempDir {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn success_reports_no_error() {
        let outcome = ProcOutcome {
            code: Some(0),
            stderr_tail: String::new(),
        };
        assert!(classify_failure(&outcome, None).is_none());
    }

    #[test]
    fn exit_code_two_without_a_password_requires_one() {
        let outcome = ProcOutcome {
            code: Some(2),
            stderr_tail: "Enter password".to_string(),
        };
        let error = classify_failure(&outcome, None).expect("password required");
        assert_eq!(error.code, ArchiveErrorCode::PasswordRequired);
    }

    #[test]
    fn exit_code_two_with_a_password_is_a_wrong_password() {
        let outcome = ProcOutcome {
            code: Some(2),
            stderr_tail: "Wrong password".to_string(),
        };
        let error = classify_failure(&outcome, Some("secret")).expect("wrong password");
        assert_eq!(error.code, ArchiveErrorCode::WrongPassword);
    }

    #[test]
    fn a_wrong_password_message_wins_even_on_another_code() {
        let outcome = ProcOutcome {
            code: Some(1),
            stderr_tail: "ERROR: Wrong password".to_string(),
        };
        let error = classify_failure(&outcome, Some("secret")).expect("wrong password");
        assert_eq!(error.code, ArchiveErrorCode::WrongPassword);
    }

    #[test]
    fn another_exit_code_is_an_io_error_with_the_tail() {
        let outcome = ProcOutcome {
            code: Some(7),
            stderr_tail: "Command line error".to_string(),
        };
        let error = classify_failure(&outcome, Some("secret")).expect("io error");
        assert_eq!(error.code, ArchiveErrorCode::Io);
        let detail = error.detail.expect("detail");
        assert_eq!(detail["stderr"], "Command line error");
    }

    #[test]
    fn empty_password_counts_as_no_password() {
        let outcome = ProcOutcome {
            code: Some(2),
            stderr_tail: String::new(),
        };
        let error = classify_failure(&outcome, Some("")).expect("password required");
        assert_eq!(error.code, ArchiveErrorCode::PasswordRequired);
    }

    #[test]
    fn nested_groups_are_split_by_parent_folder() {
        let temp = TempDir::new();
        let root = temp.path().join("out");
        let left = root.join("left");
        let right = root.join("right");
        fs::create_dir_all(&left).unwrap();
        fs::create_dir_all(&right).unwrap();
        fs::write(root.join("root.7z"), b"x").unwrap();
        fs::write(left.join("a.zip"), b"x").unwrap();
        fs::write(left.join("b.zip"), b"x").unwrap();
        fs::write(right.join("c.tar.gz"), b"x").unwrap();
        fs::write(right.join("notes.txt"), b"x").unwrap();

        let groups = scan_nested_groups(&root, &HashSet::new());

        assert_eq!(groups.len(), 3);
        assert_eq!(groups[&root], vec![root.join("root.7z")]);
        assert_eq!(groups[&left], vec![left.join("a.zip"), left.join("b.zip")]);
        assert_eq!(groups[&right], vec![right.join("c.tar.gz")]);
    }

    #[test]
    fn nested_groups_skip_processed_paths() {
        let temp = TempDir::new();
        let root = temp.path().join("out");
        fs::create_dir_all(&root).unwrap();
        let archive = root.join("done.7z");
        fs::write(&archive, b"x").unwrap();
        let other = root.join("todo.7z");
        fs::write(&other, b"x").unwrap();

        let mut processed = HashSet::new();
        processed.insert(canonical(&archive));
        let groups = scan_nested_groups(&root, &processed);

        assert_eq!(groups[&root], vec![other]);
    }

    #[test]
    fn password_fragments_are_redacted() {
        assert_eq!(
            redact_password_fragments("ERROR: -psecret cannot open archive"),
            "ERROR: -p*** cannot open archive"
        );
        assert_eq!(redact_password_fragments("no -p value"), "no -p value");
        assert_eq!(redact_password_fragments("x-p1 stays"), "x-p1 stays");
        assert_eq!(
            redact_password_fragments("first -p1\nsecond -p2"),
            "first -p***\nsecond -p***"
        );
    }

    #[test]
    fn layer_bands_stay_inside_zero_to_one_hundred() {
        let mut previous_start = -1.0;
        for layer in 1..=MAX_NESTED_DEPTH {
            let (start, span) = layer_band(layer);
            assert!(start >= previous_start);
            assert!(start >= 0.0 && start + span <= 100.0);
            previous_start = start;
        }
    }
}
