//! Command-line parsing, the single-instance merge window and the drain queue.
//!
//! Explorer starts one process per selected file and forwards each argv to the
//! running instance. Every invocation is parsed, parked for a 400 ms debounce so
//! a multi-selection lands as one request per verb, then routed onto the task
//! queue. A routed request stays parked until the page drains it, so a launch
//! that arrives before the page mounts is not lost.

use std::path::Path;
use std::sync::{Condvar, Mutex, MutexGuard, OnceLock};
use std::time::{Duration, Instant};

use tauri::{AppHandle, Emitter, Manager};

use crate::error::{ArchiveError, ArchiveResult};
use crate::integration::ARCHIVE_EXTENSIONS;
use crate::models::{
    ArchiveCompressRequest, ArchiveDoubleClickMode, ArchiveExtractRequest, ArchiveExtractTarget,
    ArchiveLaunchAction, ArchiveLaunchRequest, ArchiveSettings,
};
use crate::{store, targets, ArchiveState};

/// The window in which forwarded invocations of the same verb are merged.
const DEBOUNCE: Duration = Duration::from_millis(400);
/// One request never carries more paths than this.
const MAX_PATHS: usize = 100;
/// Routed requests waiting for the page to drain them; the oldest is dropped.
const MAX_PENDING: usize = 100;
const EVENT_LAUNCH: &str = "archive:launch";

const FLAG_COMPRESS_ZIP: &str = "--archive-compress-zip";
const FLAG_COMPRESS_7Z: &str = "--archive-compress-7z";
const FLAG_EXTRACT_HERE: &str = "--archive-extract-here";
const FLAG_ENQUEUE_COMPRESS: &str = "--archive-enqueue-compress";
const FLAG_ENQUEUE_EXTRACT: &str = "--archive-enqueue-extract";

/// The process-wide launch state. `accept_args` is re-entrant: the cold start
/// and the single-instance callback may call it from different threads.
static STATE: OnceLock<State> = OnceLock::new();

/// Opens the standalone progress window for one task. The root crate registers
/// the builder because the engine crate has no webview feature.
pub type ProgressWindowOpener = fn(&AppHandle, &str, bool);

static PROGRESS_WINDOW_OPENER: OnceLock<ProgressWindowOpener> = OnceLock::new();

/// Register the callback that opens a task's progress window.
pub fn set_progress_window_opener(opener: ProgressWindowOpener) {
    let _ = PROGRESS_WINDOW_OPENER.set(opener);
}

#[derive(Default)]
struct State {
    inner: Mutex<Inner>,
    signal: Condvar,
}

#[derive(Default)]
struct Inner {
    /// Staged entries (routed == false) plus routed entries awaiting `drain`.
    entries: Vec<Entry>,
    /// When the current debounce window closes; `None` while the worker idles.
    deadline: Option<Instant>,
    worker_started: bool,
}

struct Entry {
    request: ArchiveLaunchRequest,
    routed: bool,
}

/// Accept argv from the cold start or a forwarded single-instance launch. The
/// caller has already dropped `argv[0]`.
pub fn accept_args(app: AppHandle, args: Vec<String>) {
    let requests = parse_args(&args);
    if requests.is_empty() {
        return;
    }

    let state = STATE.get_or_init(State::default);
    let spawn_worker = {
        let mut inner = lock(&state.inner);
        for request in requests {
            park(&mut inner, request);
        }
        inner.deadline = Some(Instant::now() + DEBOUNCE);
        let spawn = !inner.worker_started;
        inner.worker_started = true;
        spawn
    };

    if spawn_worker {
        let worker_state: &'static State = state;
        let worker_app = app.clone();
        let spawned = std::thread::Builder::new()
            .name("archive-launch".to_string())
            .spawn(move || worker(worker_state, worker_app));
        if let Err(error) = spawned {
            log::warn!("archive_launch_worker_failed error={error}");
            lock(&state.inner).worker_started = false;
        }
    }

    state.signal.notify_all();
}

/// Parse the five shell flags and plain file paths.
///
/// A caller that forgot to drop `argv[0]` is tolerated: a first argument that
/// looks like an executable is ignored. Paths must be absolute and exist; the
/// ones that fail are dropped with a log line.
pub fn parse_args(args: &[String]) -> Vec<ArchiveLaunchRequest> {
    let args = strip_executable(args);
    let mut groups: Vec<(ArchiveLaunchAction, Vec<String>)> = Vec::new();
    let mut current: Option<usize> = None;
    let mut plain: Vec<String> = Vec::new();

    for raw in args {
        if let Some(action) = action_for_flag(raw) {
            current = Some(
                match groups.iter().position(|(known, _)| *known == action) {
                    Some(index) => index,
                    None => {
                        groups.push((action, Vec::new()));
                        groups.len() - 1
                    }
                },
            );
            continue;
        }
        if raw.starts_with("--") {
            log::warn!("archive_launch_flag_unknown arg={raw}");
            continue;
        }
        match current {
            Some(index) => push_path(&mut groups[index].1, raw),
            None => push_path(&mut plain, raw),
        }
    }

    let mut requests = Vec::new();
    for (action, paths) in groups {
        if paths.is_empty() {
            log::warn!("archive_launch_no_paths action={action:?}");
            continue;
        }
        requests.push(build_request(action, paths));
    }

    if !plain.is_empty() {
        if requests.is_empty() && plain.len() == 1 && is_archive_path(&plain[0]) {
            requests.push(build_request(ArchiveLaunchAction::Open, plain));
        } else {
            log::warn!("archive_launch_open_ignored paths={}", plain.len());
        }
    }

    requests
}

/// Whether this argv asks to open an archive in a progress window. A plain
/// archive path only opens one when the double-click mode starts an
/// extraction; `enqueue` keeps the queue-only flow.
pub fn opens_progress_window(args: &[String]) -> bool {
    let settings = store::load().unwrap_or_else(|_| store::defaults());
    if matches!(settings.double_click_mode, ArchiveDoubleClickMode::Enqueue) {
        return false;
    }
    parse_args(args)
        .iter()
        .any(|request| request.action == ArchiveLaunchAction::Open)
}

/// The requests the page has not confirmed yet. Staged requests still inside
/// the debounce window stay parked, so draining cannot steal them before they
/// are routed.
pub fn drain() -> Vec<ArchiveLaunchRequest> {
    match STATE.get() {
        Some(state) => drain_state(state),
        None => Vec::new(),
    }
}

fn drain_state(state: &State) -> Vec<ArchiveLaunchRequest> {
    let mut inner = lock(&state.inner);
    let entries = std::mem::take(&mut inner.entries);
    let (routed, staged): (Vec<Entry>, Vec<Entry>) =
        entries.into_iter().partition(|entry| entry.routed);
    inner.entries = staged;
    routed.into_iter().map(|entry| entry.request).collect()
}

fn strip_executable(args: &[String]) -> &[String] {
    match args.first() {
        Some(first) if first.to_ascii_lowercase().ends_with(".exe") => &args[1..],
        _ => args,
    }
}

fn action_for_flag(raw: &str) -> Option<ArchiveLaunchAction> {
    match raw {
        FLAG_COMPRESS_ZIP => Some(ArchiveLaunchAction::CompressZip),
        FLAG_COMPRESS_7Z => Some(ArchiveLaunchAction::Compress7z),
        FLAG_EXTRACT_HERE => Some(ArchiveLaunchAction::ExtractHere),
        FLAG_ENQUEUE_COMPRESS => Some(ArchiveLaunchAction::EnqueueCompress),
        FLAG_ENQUEUE_EXTRACT => Some(ArchiveLaunchAction::EnqueueExtract),
        _ => None,
    }
}

/// A path qualifies only when it is absolute, free of line breaks and exists.
fn push_path(paths: &mut Vec<String>, raw: &str) {
    if raw.contains(['\r', '\n']) || raw.trim().is_empty() {
        log::warn!("archive_launch_path_invalid");
        return;
    }
    if !is_absolute_windows_path(raw) {
        log::warn!("archive_launch_path_rejected path={raw}");
        return;
    }
    if !Path::new(raw).exists() {
        log::warn!("archive_launch_path_missing path={raw}");
        return;
    }
    if paths.iter().any(|known| known.eq_ignore_ascii_case(raw)) {
        return;
    }
    if paths.len() >= MAX_PATHS {
        log::warn!("archive_launch_paths_full limit={MAX_PATHS}");
        return;
    }
    paths.push(raw.to_string());
}

/// Drive-letter or UNC paths only; a drive-relative `C:foo` is not accepted.
fn is_absolute_windows_path(path: &str) -> bool {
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

fn is_archive_path(path: &str) -> bool {
    let lower = path.to_ascii_lowercase();
    ARCHIVE_EXTENSIONS
        .iter()
        .any(|extension| lower.ends_with(&format!(".{extension}")))
}

fn build_request(action: ArchiveLaunchAction, paths: Vec<String>) -> ArchiveLaunchRequest {
    ArchiveLaunchRequest {
        request_id: uuid::Uuid::new_v4().to_string(),
        action,
        paths,
        task_ids: Vec::new(),
        prompt_destination: false,
        windowed: false,
    }
}

/// Stage a parsed request. Flag verbs merge into the oldest un-routed request
/// of the same verb; a plain `Open` keeps one request per invocation so the
/// `extract-to` prompt can ask for one folder at a time.
fn park(inner: &mut Inner, request: ArchiveLaunchRequest) {
    if request.action != ArchiveLaunchAction::Open {
        if let Some(entry) = inner
            .entries
            .iter_mut()
            .find(|entry| !entry.routed && entry.request.action == request.action)
        {
            merge_paths(&mut entry.request.paths, &request.paths);
            return;
        }
    }

    if inner.entries.len() >= MAX_PENDING {
        log::warn!("archive_launch_pending_full limit={MAX_PENDING}");
        inner.entries.remove(0);
    }
    inner.entries.push(Entry {
        request,
        routed: false,
    });
}

fn merge_paths(target: &mut Vec<String>, incoming: &[String]) {
    for path in incoming {
        if target.iter().any(|known| known.eq_ignore_ascii_case(path)) {
            continue;
        }
        if target.len() >= MAX_PATHS {
            log::warn!("archive_launch_paths_full limit={MAX_PATHS}");
            continue;
        }
        target.push(path.clone());
    }
}

fn worker(state: &'static State, app: AppHandle) {
    loop {
        let staged = {
            let mut inner = lock(&state.inner);
            loop {
                match inner.deadline {
                    None => {
                        inner = state
                            .signal
                            .wait(inner)
                            .unwrap_or_else(|poisoned| poisoned.into_inner());
                    }
                    Some(deadline) => {
                        let now = Instant::now();
                        if now >= deadline {
                            break;
                        }
                        let (guard, _) = state
                            .signal
                            .wait_timeout(inner, deadline - now)
                            .unwrap_or_else(|poisoned| poisoned.into_inner());
                        inner = guard;
                    }
                }
            }
            inner.deadline = None;
            let mut staged = Vec::new();
            for entry in inner.entries.iter_mut() {
                if !entry.routed {
                    entry.routed = true;
                    staged.push(entry.request.clone());
                }
            }
            staged
        };

        for request in staged {
            route_request(&app, state, request);
        }
    }
}

/// What a launch does with its paths, before the queue is touched.
#[derive(Debug)]
enum RoutePlan {
    Compress {
        format: String,
        start: bool,
    },
    Extract {
        request: ArchiveExtractRequest,
        start: bool,
        prompt_destination: bool,
    },
}

fn plan_route(
    action: ArchiveLaunchAction,
    settings: &ArchiveSettings,
    paths: &[String],
) -> Option<RoutePlan> {
    if paths.is_empty() {
        return None;
    }

    let extract = |target: ArchiveExtractTarget, start: bool, prompt_destination: bool| {
        Some(RoutePlan::Extract {
            request: ArchiveExtractRequest {
                target,
                nested: None,
                flatten: None,
            },
            start,
            prompt_destination,
        })
    };

    match action {
        ArchiveLaunchAction::CompressZip => Some(RoutePlan::Compress {
            format: "zip".to_string(),
            start: true,
        }),
        ArchiveLaunchAction::Compress7z => Some(RoutePlan::Compress {
            format: "7z".to_string(),
            start: true,
        }),
        ArchiveLaunchAction::EnqueueCompress => Some(RoutePlan::Compress {
            format: "zip".to_string(),
            start: false,
        }),
        ArchiveLaunchAction::ExtractHere => extract(
            ArchiveExtractTarget::InPlace { overwrite: false },
            true,
            false,
        ),
        ArchiveLaunchAction::EnqueueExtract => extract(ArchiveExtractTarget::Sibling, false, false),
        ArchiveLaunchAction::Open => match settings.double_click_mode {
            ArchiveDoubleClickMode::ExtractSibling => {
                extract(ArchiveExtractTarget::Sibling, true, false)
            }
            ArchiveDoubleClickMode::ExtractTo => {
                let destination = settings
                    .extract_to_directory
                    .clone()
                    .filter(|directory| !directory.trim().is_empty())
                    .unwrap_or_else(|| {
                        targets::extract_sibling_target(Path::new(&paths[0]))
                            .to_string_lossy()
                            .into_owned()
                    });
                extract(
                    ArchiveExtractTarget::Custom { path: destination },
                    false,
                    true,
                )
            }
            ArchiveDoubleClickMode::Enqueue => extract(ArchiveExtractTarget::Sibling, false, false),
        },
    }
}

fn route_request(app: &AppHandle, state: &State, mut request: ArchiveLaunchRequest) {
    let settings = settings_snapshot(app);
    let opens_window = request.action == ArchiveLaunchAction::Open
        && !matches!(settings.double_click_mode, ArchiveDoubleClickMode::Enqueue);
    match execute(app, &settings, &request) {
        Ok((task_ids, prompt_destination)) => {
            request.task_ids = task_ids;
            request.prompt_destination = prompt_destination;
            request.windowed = opens_window && !request.task_ids.is_empty();
        }
        Err(error) => {
            log::warn!(
                "archive_launch_route_failed action={:?} paths={} error={error}",
                request.action,
                request.paths.len()
            );
            request.task_ids.clear();
            request.prompt_destination = false;
            request.windowed = false;
        }
    }

    {
        let mut inner = lock(&state.inner);
        if let Some(entry) = inner
            .entries
            .iter_mut()
            .find(|entry| entry.request.request_id == request.request_id)
        {
            entry.request = request.clone();
        }
    }

    if request.windowed {
        if let Some(opener) = PROGRESS_WINDOW_OPENER.get() {
            for task_id in &request.task_ids {
                opener(app, task_id, request.prompt_destination);
            }
        }
    }

    if let Err(error) = app.emit(EVENT_LAUNCH, &request) {
        log::warn!(
            "archive_launch_emit_failed request_id={} error={error}",
            request.request_id
        );
    }
}

fn execute(
    app: &AppHandle,
    settings: &ArchiveSettings,
    request: &ArchiveLaunchRequest,
) -> ArchiveResult<(Vec<String>, bool)> {
    let plan = plan_route(request.action, settings, &request.paths).ok_or_else(|| {
        ArchiveError::invalid_input("paths", "The launch carries no usable path.")
    })?;

    let state = app
        .try_state::<ArchiveState>()
        .ok_or_else(|| ArchiveError::internal("The archive engine is not running."))?;

    match plan {
        RoutePlan::Compress { format, start } => {
            let task = state.queue.enqueue_compress(
                request.paths.clone(),
                ArchiveCompressRequest {
                    format,
                    output: None,
                    password: None,
                    level: None,
                    threads: None,
                },
            )?;
            let task_id = task.id;
            if start {
                state.queue.start(vec![task_id.clone()])?;
            }
            Ok((vec![task_id], false))
        }
        RoutePlan::Extract {
            request: extract_request,
            start,
            prompt_destination,
        } => {
            let tasks = state
                .queue
                .enqueue_extract(request.paths.clone(), extract_request)?;
            let task_ids: Vec<String> = tasks.into_iter().map(|task| task.id).collect();
            if start {
                state.queue.start(task_ids.clone())?;
            }
            Ok((task_ids, prompt_destination))
        }
    }
}

/// The page's settings snapshot; fall back to the settings file when the state
/// is not managed (single-instance callbacks can fire before it is).
fn settings_snapshot(app: &AppHandle) -> ArchiveSettings {
    if let Some(state) = app.try_state::<ArchiveState>() {
        return state
            .settings
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .clone();
    }
    store::load().unwrap_or_else(|error| {
        log::warn!("archive_launch_settings_failed error={error}");
        store::defaults()
    })
}

fn lock(inner: &Mutex<Inner>) -> MutexGuard<'_, Inner> {
    inner
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

#[cfg(test)]
mod tests {
    use std::path::PathBuf;

    use super::*;

    /// A unique temporary folder of existing files, removed on drop.
    struct TempFiles {
        dir: PathBuf,
    }

    impl TempFiles {
        fn new() -> Self {
            let dir = std::env::temp_dir().join(format!(
                "wh-archive-launch-{}-{}",
                std::process::id(),
                uuid::Uuid::new_v4()
            ));
            std::fs::create_dir_all(&dir).expect("create the temporary folder");
            Self { dir }
        }

        fn file(&self, name: &str) -> String {
            let path = self.dir.join(name);
            std::fs::write(&path, b"x").expect("create a temporary file");
            path.to_string_lossy().into_owned()
        }
    }

    impl Drop for TempFiles {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.dir);
        }
    }

    fn args(values: &[&str]) -> Vec<String> {
        values.iter().map(|value| value.to_string()).collect()
    }

    fn paths(values: &[&str]) -> Vec<String> {
        args(values)
    }

    #[test]
    fn parses_each_of_the_five_flags() {
        let files = TempFiles::new();
        let path = files.file("data.bin");
        for (flag, action) in [
            (FLAG_COMPRESS_ZIP, ArchiveLaunchAction::CompressZip),
            (FLAG_COMPRESS_7Z, ArchiveLaunchAction::Compress7z),
            (FLAG_EXTRACT_HERE, ArchiveLaunchAction::ExtractHere),
            (FLAG_ENQUEUE_COMPRESS, ArchiveLaunchAction::EnqueueCompress),
            (FLAG_ENQUEUE_EXTRACT, ArchiveLaunchAction::EnqueueExtract),
        ] {
            let requests = parse_args(&args(&[flag, &path]));
            assert_eq!(requests.len(), 1, "flag {flag}");
            assert_eq!(requests[0].action, action);
            assert_eq!(requests[0].paths, vec![path.clone()]);
            assert!(requests[0].task_ids.is_empty());
            assert!(!requests[0].prompt_destination);
            assert!(!requests[0].windowed);
        }
    }

    #[test]
    fn parses_a_plain_archive_path_as_open() {
        let files = TempFiles::new();
        let path = files.file("report.zip");
        let requests = parse_args(&args(&[&path]));
        assert_eq!(requests.len(), 1);
        assert_eq!(requests[0].action, ArchiveLaunchAction::Open);
        assert_eq!(requests[0].paths, vec![path]);
    }

    #[test]
    fn ignores_a_plain_non_archive_path() {
        let files = TempFiles::new();
        let path = files.file("notes.txt");
        assert!(parse_args(&args(&[&path])).is_empty());
    }

    #[test]
    fn ignores_two_plain_paths() {
        let files = TempFiles::new();
        let first = files.file("a.zip");
        let second = files.file("b.zip");
        assert!(parse_args(&args(&[&first, &second])).is_empty());
    }

    #[test]
    fn ignores_a_leading_executable_argument() {
        let files = TempFiles::new();
        let exe = files.file("wingharness.exe");
        let archive = files.file("a.zip");
        let requests = parse_args(&args(&[&exe, FLAG_ENQUEUE_EXTRACT, &archive]));
        assert_eq!(requests.len(), 1);
        assert_eq!(requests[0].action, ArchiveLaunchAction::EnqueueExtract);
        assert_eq!(requests[0].paths, vec![archive]);
    }

    #[test]
    fn rejects_relative_paths() {
        let requests = parse_args(&args(&[FLAG_COMPRESS_ZIP, "relative.zip"]));
        assert!(requests.is_empty());
    }

    #[test]
    fn rejects_missing_paths() {
        let files = TempFiles::new();
        let missing = files.dir.join("gone.zip").to_string_lossy().into_owned();
        let requests = parse_args(&args(&[FLAG_COMPRESS_ZIP, &missing]));
        assert!(requests.is_empty());
    }

    #[test]
    fn rejects_paths_with_line_breaks() {
        let files = TempFiles::new();
        let path = files.file("a.zip");
        let injected = format!("{path}\nC:\\evil.zip");
        assert!(parse_args(&args(&[FLAG_COMPRESS_ZIP, &injected])).is_empty());
    }

    #[test]
    fn deduplicates_paths_case_insensitively() {
        let files = TempFiles::new();
        let path = files.file("dup.zip");
        let upper = path.to_ascii_uppercase();
        let requests = parse_args(&args(&[FLAG_COMPRESS_ZIP, &path, &upper]));
        assert_eq!(requests.len(), 1);
        assert_eq!(requests[0].paths.len(), 1);
    }

    #[test]
    fn merges_the_same_flag_within_one_invocation() {
        let files = TempFiles::new();
        let first = files.file("a.zip");
        let second = files.file("b.zip");
        let requests = parse_args(&args(&[
            FLAG_COMPRESS_ZIP,
            &first,
            FLAG_COMPRESS_ZIP,
            &second,
        ]));
        assert_eq!(requests.len(), 1);
        assert_eq!(requests[0].paths, vec![first, second]);
    }

    #[test]
    fn keeps_different_flags_as_separate_requests() {
        let files = TempFiles::new();
        let first = files.file("a.zip");
        let second = files.file("b.zip");
        let requests = parse_args(&args(&[
            FLAG_COMPRESS_ZIP,
            &first,
            FLAG_EXTRACT_HERE,
            &second,
        ]));
        assert_eq!(requests.len(), 2);
        assert_eq!(requests[0].action, ArchiveLaunchAction::CompressZip);
        assert_eq!(requests[1].action, ArchiveLaunchAction::ExtractHere);
    }

    #[test]
    fn caps_a_request_at_one_hundred_paths() {
        let files = TempFiles::new();
        let paths: Vec<String> = (0..101)
            .map(|index| files.file(&format!("file-{index}.bin")))
            .collect();
        let mut values = vec![FLAG_COMPRESS_ZIP.to_string()];
        values.extend(paths);
        let requests = parse_args(&values);
        assert_eq!(requests.len(), 1);
        assert_eq!(requests[0].paths.len(), MAX_PATHS);
    }

    #[test]
    fn gives_each_request_a_unique_id() {
        let files = TempFiles::new();
        let first = files.file("a.zip");
        let second = files.file("b.zip");
        let requests = parse_args(&args(&[
            FLAG_COMPRESS_ZIP,
            &first,
            FLAG_COMPRESS_7Z,
            &second,
        ]));
        assert_eq!(requests.len(), 2);
        assert_ne!(requests[0].request_id, requests[1].request_id);
    }

    #[test]
    fn accepts_unc_and_drive_paths_only() {
        assert!(is_absolute_windows_path(r"C:\folder\file.zip"));
        assert!(is_absolute_windows_path("D:/folder/file.zip"));
        assert!(is_absolute_windows_path(r"\\server\share\file.zip"));
        assert!(is_absolute_windows_path("//server/share/file.zip"));
        assert!(!is_absolute_windows_path("C:file.zip"));
        assert!(!is_absolute_windows_path(r"\folder\file.zip"));
        assert!(!is_absolute_windows_path("file.zip"));
        assert!(!is_absolute_windows_path(r"\\"));
    }

    fn request(action: ArchiveLaunchAction, paths: &[&str]) -> ArchiveLaunchRequest {
        build_request(action, paths.iter().map(|path| path.to_string()).collect())
    }

    #[test]
    fn parks_the_same_verb_into_one_request() {
        let mut inner = Inner::default();
        park(
            &mut inner,
            request(ArchiveLaunchAction::CompressZip, &["C:\\a"]),
        );
        park(
            &mut inner,
            request(ArchiveLaunchAction::CompressZip, &["C:\\b"]),
        );
        assert_eq!(inner.entries.len(), 1);
        assert_eq!(inner.entries[0].request.paths, vec!["C:\\a", "C:\\b"]);
    }

    #[test]
    fn parks_different_verbs_and_opens_separately() {
        let mut inner = Inner::default();
        park(
            &mut inner,
            request(ArchiveLaunchAction::CompressZip, &["C:\\a"]),
        );
        park(
            &mut inner,
            request(ArchiveLaunchAction::ExtractHere, &["C:\\b"]),
        );
        park(
            &mut inner,
            request(ArchiveLaunchAction::Open, &["C:\\c.zip"]),
        );
        park(
            &mut inner,
            request(ArchiveLaunchAction::Open, &["C:\\d.zip"]),
        );
        assert_eq!(inner.entries.len(), 4);
    }

    #[test]
    fn does_not_merge_into_a_routed_request() {
        let mut inner = Inner::default();
        park(
            &mut inner,
            request(ArchiveLaunchAction::CompressZip, &["C:\\a"]),
        );
        inner.entries[0].routed = true;
        park(
            &mut inner,
            request(ArchiveLaunchAction::CompressZip, &["C:\\b"]),
        );
        assert_eq!(inner.entries.len(), 2);
        assert_eq!(inner.entries[1].request.paths, vec!["C:\\b"]);
    }

    #[test]
    fn drops_the_oldest_entry_when_the_queue_is_full() {
        let mut inner = Inner::default();
        for _ in 0..MAX_PENDING {
            inner.entries.push(Entry {
                request: request(ArchiveLaunchAction::Open, &["C:\\a.zip"]),
                routed: true,
            });
        }
        let oldest = inner.entries[0].request.request_id.clone();
        park(
            &mut inner,
            request(ArchiveLaunchAction::CompressZip, &["C:\\b"]),
        );
        assert_eq!(inner.entries.len(), MAX_PENDING);
        assert!(!inner
            .entries
            .iter()
            .any(|entry| entry.request.request_id == oldest));
    }

    #[test]
    fn drain_returns_routed_requests_and_clears_them() {
        let state = State::default();
        {
            let mut inner = lock(&state.inner);
            park(
                &mut inner,
                request(ArchiveLaunchAction::CompressZip, &["C:\\a"]),
            );
            park(
                &mut inner,
                request(ArchiveLaunchAction::Open, &["C:\\b.zip"]),
            );
            for entry in inner.entries.iter_mut() {
                entry.routed = true;
            }
        }

        let drained = drain_state(&state);
        assert_eq!(drained.len(), 2);
        assert!(drain_state(&state).is_empty());
    }

    #[test]
    fn drain_keeps_staged_requests() {
        let state = State::default();
        {
            let mut inner = lock(&state.inner);
            inner.entries.push(Entry {
                request: request(ArchiveLaunchAction::CompressZip, &["C:\\a"]),
                routed: true,
            });
            inner.entries.push(Entry {
                request: request(ArchiveLaunchAction::Open, &["C:\\b.zip"]),
                routed: false,
            });
        }

        let drained = drain_state(&state);
        assert_eq!(drained.len(), 1);
        assert_eq!(drained[0].action, ArchiveLaunchAction::CompressZip);
        assert_eq!(lock(&state.inner).entries.len(), 1);
    }

    #[test]
    fn routes_the_compress_verbs() {
        let settings = ArchiveSettings::default();
        match plan_route(
            ArchiveLaunchAction::CompressZip,
            &settings,
            &paths(&["C:\\a"]),
        ) {
            Some(RoutePlan::Compress { format, start }) => {
                assert_eq!(format, "zip");
                assert!(start);
            }
            other => panic!("unexpected plan: {other:?}"),
        }
        match plan_route(
            ArchiveLaunchAction::Compress7z,
            &settings,
            &paths(&["C:\\a"]),
        ) {
            Some(RoutePlan::Compress { format, start }) => {
                assert_eq!(format, "7z");
                assert!(start);
            }
            other => panic!("unexpected plan: {other:?}"),
        }
        match plan_route(
            ArchiveLaunchAction::EnqueueCompress,
            &settings,
            &paths(&["C:\\a"]),
        ) {
            Some(RoutePlan::Compress { format, start }) => {
                assert_eq!(format, "zip");
                assert!(!start);
            }
            other => panic!("unexpected plan: {other:?}"),
        }
    }

    #[test]
    fn extract_here_targets_the_archive_folder() {
        let settings = ArchiveSettings::default();
        match plan_route(
            ArchiveLaunchAction::ExtractHere,
            &settings,
            &paths(&["C:\\a.zip"]),
        ) {
            Some(RoutePlan::Extract {
                request,
                start,
                prompt_destination,
            }) => {
                assert_eq!(
                    request.target,
                    ArchiveExtractTarget::InPlace { overwrite: false }
                );
                assert!(start);
                assert!(!prompt_destination);
                assert!(request.nested.is_none());
                assert!(request.flatten.is_none());
            }
            other => panic!("unexpected plan: {other:?}"),
        }
    }

    #[test]
    fn enqueue_extract_queues_a_sibling_target() {
        let settings = ArchiveSettings::default();
        match plan_route(
            ArchiveLaunchAction::EnqueueExtract,
            &settings,
            &paths(&["C:\\a.zip"]),
        ) {
            Some(RoutePlan::Extract {
                request,
                start,
                prompt_destination,
            }) => {
                assert_eq!(request.target, ArchiveExtractTarget::Sibling);
                assert!(!start);
                assert!(!prompt_destination);
            }
            other => panic!("unexpected plan: {other:?}"),
        }
    }

    #[test]
    fn open_follows_the_double_click_mode() {
        let path = r"C:\folder\report.zip";

        let mut settings = ArchiveSettings::default();
        settings.double_click_mode = ArchiveDoubleClickMode::ExtractSibling;
        match plan_route(ArchiveLaunchAction::Open, &settings, &paths(&[path])) {
            Some(RoutePlan::Extract {
                request,
                start,
                prompt_destination,
            }) => {
                assert_eq!(request.target, ArchiveExtractTarget::Sibling);
                assert!(start);
                assert!(!prompt_destination);
            }
            other => panic!("unexpected plan: {other:?}"),
        }

        settings.double_click_mode = ArchiveDoubleClickMode::Enqueue;
        match plan_route(ArchiveLaunchAction::Open, &settings, &paths(&[path])) {
            Some(RoutePlan::Extract {
                request,
                start,
                prompt_destination,
            }) => {
                assert_eq!(request.target, ArchiveExtractTarget::Sibling);
                assert!(!start);
                assert!(!prompt_destination);
            }
            other => panic!("unexpected plan: {other:?}"),
        }
    }

    #[test]
    fn open_extract_to_uses_the_saved_directory() {
        let mut settings = ArchiveSettings::default();
        settings.double_click_mode = ArchiveDoubleClickMode::ExtractTo;
        settings.extract_to_directory = Some(r"D:\Extracted".to_string());
        match plan_route(
            ArchiveLaunchAction::Open,
            &settings,
            &paths(&[r"C:\folder\report.zip"]),
        ) {
            Some(RoutePlan::Extract {
                request,
                start,
                prompt_destination,
            }) => {
                assert_eq!(
                    request.target,
                    ArchiveExtractTarget::Custom {
                        path: r"D:\Extracted".to_string()
                    }
                );
                assert!(!start);
                assert!(prompt_destination);
            }
            other => panic!("unexpected plan: {other:?}"),
        }
    }

    #[test]
    fn open_extract_to_falls_back_to_the_sibling_folder() {
        let mut settings = ArchiveSettings::default();
        settings.double_click_mode = ArchiveDoubleClickMode::ExtractTo;
        settings.extract_to_directory = None;
        match plan_route(
            ArchiveLaunchAction::Open,
            &settings,
            &paths(&[r"C:\folder\report.zip"]),
        ) {
            Some(RoutePlan::Extract {
                request,
                start,
                prompt_destination,
            }) => {
                assert_eq!(
                    request.target,
                    ArchiveExtractTarget::Custom {
                        path: r"C:\folder\report".to_string()
                    }
                );
                assert!(!start);
                assert!(prompt_destination);
            }
            other => panic!("unexpected plan: {other:?}"),
        }
    }

    #[test]
    fn no_plan_without_paths() {
        let settings = ArchiveSettings::default();
        assert!(plan_route(ArchiveLaunchAction::CompressZip, &settings, &[]).is_none());
    }
}
