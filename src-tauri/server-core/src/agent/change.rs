//! AI SFTP change proposals: evaluate the profile policy, show a before/after
//! diff in the server manager window and apply the change only after the user
//! allows it.

use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use similar::{ChangeTag, DiffOp, TextDiff};
use tauri::Manager;
use tokio::sync::oneshot;
use tokio::time::Instant;

use crate::commands::sftp as sftp_cmd;
use crate::error::{ServerError, ServerErrorCode, ServerResult};
use crate::models::{
    DiffHunk, DiffLine, EntryKind, FileChangeStatus, FileDiff, SftpChange, SftpChangeKind,
    SftpChangeOutcome, SftpTextFile,
};
use crate::sftp::ops::TEXT_LIMIT;
use crate::{AgentPolicy, ServerState};

use super::view::TerminalMessage;

const APPROVAL: Duration = Duration::from_secs(110);
const SHOW: Duration = Duration::from_secs(15);

fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as i64
}

fn require_profile(profile_id: &str) -> ServerResult<()> {
    if profile_id.trim().is_empty() {
        return Err(ServerError::internal("A profile id is required."));
    }
    Ok(())
}

/// Normalize a remote path and refuse the filesystem root, matching the SFTP
/// operations' own guards so an invalid request fails before the approval card.
fn normalize(path: &str) -> ServerResult<String> {
    if path.trim().is_empty() || path.contains('\0') {
        return Err(ServerError::path_invalid(path));
    }
    let normalized = crate::sftp::paths::normalize(path)?;
    if normalized == "/" || normalized == "." || normalized == ".." {
        return Err(ServerError::permission_denied(path));
    }
    Ok(normalized)
}

// ---------------------------------------------------------------------------
// Pending change registry.

struct Pending {
    change: SftpChange,
    shown: bool,
    reply: Option<oneshot::Sender<ServerResult<()>>>,
    deadline: Instant,
}

#[derive(Default)]
struct Inner {
    pending: HashMap<String, Pending>,
    window_bound: bool,
}

/// Pending AI file changes waiting for a decision in the server manager window.
#[derive(Clone, Default)]
pub struct ChangeRegistry {
    inner: Arc<Mutex<Inner>>,
}

impl ChangeRegistry {
    fn cancel_all(&self) {
        let pending: Vec<Pending> = {
            let mut inner = self.inner.lock().unwrap();
            inner.window_bound = false;
            inner.pending.drain().map(|(_, pending)| pending).collect()
        };
        for mut pending in pending {
            if let Some(reply) = pending.reply.take() {
                let _ = reply.send(Err(ServerError::approval_denied()));
            }
        }
    }

    fn drop_pending(&self, id: &str) {
        self.inner.lock().unwrap().pending.remove(id);
    }

    fn take_pending(&self, id: &str) -> Option<Pending> {
        self.inner.lock().unwrap().pending.remove(id)
    }

    fn deadline_of(&self, id: &str) -> Option<Instant> {
        self.inner
            .lock()
            .unwrap()
            .pending
            .get(id)
            .map(|pending| pending.deadline)
    }
}

fn bind_window(state: &ServerState) {
    let Some(window) = state.app.get_webview_window(super::WINDOW) else {
        return;
    };
    {
        let mut inner = state.changes.inner.lock().unwrap();
        if inner.window_bound {
            return;
        }
        inner.window_bound = true;
    }
    let registry = state.changes.clone();
    window.on_window_event(move |event| {
        if matches!(event, tauri::WindowEvent::Destroyed) {
            registry.cancel_all();
        }
    });
}

fn emit(state: &ServerState, message: TerminalMessage) {
    let _ = state.agents.view.send(message);
}

/// UI confirms the change card is rendered and visible; start its countdown.
pub fn presented(state: &ServerState, request_id: String, visible: bool) -> ServerResult<()> {
    if request_id.is_empty() {
        return Err(ServerError::invalid_input("Missing change request."));
    }
    if !visible {
        return Ok(());
    }
    let updated = {
        let mut inner = state.changes.inner.lock().unwrap();
        let Some(pending) = inner.pending.get_mut(&request_id) else {
            return Ok(());
        };
        if pending.shown {
            None
        } else {
            let now = now_ms();
            pending.shown = true;
            pending.deadline = Instant::now() + APPROVAL;
            pending.change.expires_at = now + APPROVAL.as_millis() as i64;
            Some(pending.change.clone())
        }
    };
    if let Some(change) = updated {
        emit(state, TerminalMessage::Change(change));
    }
    Ok(())
}

/// Answer one pending change from the approval card.
pub fn answer(state: &ServerState, request_id: String, allow: bool) -> ServerResult<()> {
    if request_id.is_empty() {
        return Err(ServerError::invalid_input("Missing change request."));
    }
    super::visible(&state.app)?;
    let pending = {
        let mut inner = state.changes.inner.lock().unwrap();
        let Some(pending) = inner.pending.get(&request_id) else {
            return Err(ServerError::not_found(&request_id));
        };
        if !pending.shown {
            return Err(ServerError::internal("The approval card is not visible."));
        }
        inner.pending.remove(&request_id).unwrap()
    };
    let result = if allow {
        Ok(())
    } else {
        Err(ServerError::approval_denied())
    };
    emit(
        state,
        TerminalMessage::ChangeDone {
            request_id: request_id.clone(),
        },
    );
    if let Some(reply) = pending.reply {
        let _ = reply.send(result);
    }
    Ok(())
}

fn expire(state: &ServerState, id: &str) {
    let pending = state.changes.take_pending(id);
    if let Some(mut pending) = pending {
        emit(
            state,
            TerminalMessage::ChangeDone {
                request_id: id.to_string(),
            },
        );
        if let Some(reply) = pending.reply.take() {
            let _ = reply.send(Err(ServerError::approval_timeout()));
        }
    }
}

async fn present_change(state: &ServerState, change: &SftpChange) -> ServerResult<()> {
    super::ensure_server_window(&state.app, &change.profile_id, None)?;
    bind_window(state);
    let channel = tokio::time::timeout(SHOW, state.agents.view.wait_channel())
        .await
        .map_err(|_| super::unavailable())?;
    channel
        .send(TerminalMessage::Change(change.clone()))
        .map_err(|_| super::unavailable())?;
    super::visible(&state.app)
}

async fn wait_for_approval(state: &ServerState, change: &SftpChange) -> ServerResult<()> {
    let id = change.request_id.clone();
    let (reply, mut rx) = oneshot::channel();
    let deadline = Instant::now() + APPROVAL;
    state.changes.inner.lock().unwrap().pending.insert(
        id.clone(),
        Pending {
            change: change.clone(),
            shown: false,
            reply: Some(reply),
            deadline,
        },
    );

    if let Err(error) = present_change(state, change).await {
        state.changes.drop_pending(&id);
        emit(state, TerminalMessage::ChangeDone { request_id: id });
        return Err(error);
    }

    let mut target = deadline;
    loop {
        tokio::select! {
            result = &mut rx => {
                return match result {
                    Ok(Ok(())) => super::visible(&state.app),
                    Ok(Err(error)) => Err(error),
                    Err(_) => Err(ServerError::approval_denied()),
                };
            }
            _ = tokio::time::sleep_until(target) => {
                match state.changes.deadline_of(&id) {
                    Some(deadline) if deadline > Instant::now() => target = deadline,
                    _ => {
                        expire(state, &id);
                        return Err(ServerError::approval_timeout());
                    }
                }
            }
        }
    }
}

async fn gate(state: &ServerState, change: &SftpChange) -> ServerResult<()> {
    let prefs = super::prefs_get(state).await?;
    let policy = prefs
        .profile_policies
        .as_ref()
        .and_then(|policies| policies.get(&change.profile_id))
        .copied()
        .unwrap_or(prefs.default_policy);
    match policy {
        AgentPolicy::Full => Ok(()),
        AgentPolicy::Readonly => Err(ServerError::policy_denied_file("readonly")),
        AgentPolicy::Approval => wait_for_approval(state, change).await,
    }
}

// ---------------------------------------------------------------------------
// Diff construction.

const DIFF_CONTEXT_LINES: usize = 3;
/// Context wide enough to keep a file at the 2 MiB text limit in a single hunk.
const WHOLE_FILE_CONTEXT: usize = 10_000_000;

fn collect_hunks(diff: &TextDiff<'_, '_, '_, str>, context: usize) -> (Vec<DiffHunk>, u32, u32) {
    let mut hunks = Vec::new();
    let mut additions = 0u32;
    let mut deletions = 0u32;

    for group in diff.grouped_ops(context) {
        if group.is_empty() {
            continue;
        }
        let mut old_index = usize::MAX;
        let mut new_index = usize::MAX;
        let mut old_lines = 0u32;
        let mut new_lines = 0u32;
        let mut lines = Vec::new();

        for op in &group {
            match op {
                DiffOp::Equal {
                    old_index: i,
                    new_index: j,
                    len,
                } => {
                    old_index = old_index.min(*i);
                    new_index = new_index.min(*j);
                    old_lines += *len as u32;
                    new_lines += *len as u32;
                }
                DiffOp::Delete {
                    old_index: i,
                    old_len,
                    new_index: j,
                } => {
                    old_index = old_index.min(*i);
                    new_index = new_index.min(*j);
                    old_lines += *old_len as u32;
                }
                DiffOp::Insert {
                    old_index: i,
                    new_index: j,
                    new_len,
                } => {
                    old_index = old_index.min(*i);
                    new_index = new_index.min(*j);
                    new_lines += *new_len as u32;
                }
                DiffOp::Replace {
                    old_index: i,
                    old_len,
                    new_index: j,
                    new_len,
                } => {
                    old_index = old_index.min(*i);
                    new_index = new_index.min(*j);
                    old_lines += *old_len as u32;
                    new_lines += *new_len as u32;
                }
            }

            for change in diff.iter_changes(op) {
                let value = change.value();
                let content = value.strip_suffix('\n').unwrap_or(value);
                let content = content.strip_suffix('\r').unwrap_or(content).to_string();
                let (kind, old_line_no, new_line_no) = match change.tag() {
                    ChangeTag::Equal => (
                        "context",
                        change.old_index().map(|index| index as u32 + 1),
                        change.new_index().map(|index| index as u32 + 1),
                    ),
                    ChangeTag::Delete => {
                        deletions += 1;
                        (
                            "deletion",
                            change.old_index().map(|index| index as u32 + 1),
                            None,
                        )
                    }
                    ChangeTag::Insert => {
                        additions += 1;
                        (
                            "addition",
                            None,
                            change.new_index().map(|index| index as u32 + 1),
                        )
                    }
                };
                lines.push(DiffLine {
                    kind: kind.to_string(),
                    old_line_no,
                    new_line_no,
                    content,
                });
            }
        }

        let old_index = if old_index == usize::MAX {
            0
        } else {
            old_index
        };
        let new_index = if new_index == usize::MAX {
            0
        } else {
            new_index
        };
        let old_start = if old_lines == 0 {
            old_index as u32
        } else {
            old_index as u32 + 1
        };
        let new_start = if new_lines == 0 {
            new_index as u32
        } else {
            new_index as u32 + 1
        };
        hunks.push(DiffHunk {
            header: format!(
                "@@ -{},{} +{},{} @@",
                old_start, old_lines, new_start, new_lines
            ),
            old_start,
            old_lines,
            new_start,
            new_lines,
            lines,
        });
    }

    (hunks, additions, deletions)
}

fn make_diff(
    path: &str,
    old_path: Option<String>,
    status: FileChangeStatus,
    old: &str,
    new: &str,
) -> FileDiff {
    let diff = TextDiff::from_lines(old, new);
    let (hunks, additions, deletions) = collect_hunks(&diff, DIFF_CONTEXT_LINES);
    let (full_hunks, _, _) = collect_hunks(&diff, WHOLE_FILE_CONTEXT);

    FileDiff {
        path: path.to_string(),
        old_path,
        status: status.as_str().to_string(),
        hunks,
        full_hunks,
        is_binary: false,
        is_image: false,
        old_image: None,
        new_image: None,
        additions,
        deletions,
    }
}

fn binary_diff(path: &str, old_path: Option<String>, status: FileChangeStatus) -> FileDiff {
    FileDiff {
        path: path.to_string(),
        old_path,
        status: status.as_str().to_string(),
        hunks: Vec::new(),
        full_hunks: Vec::new(),
        is_binary: true,
        is_image: false,
        old_image: None,
        new_image: None,
        additions: 0,
        deletions: 0,
    }
}

fn build_change(
    profile_id: &str,
    path: String,
    old_path: Option<String>,
    kind: SftpChangeKind,
    status: FileChangeStatus,
    diff: Option<FileDiff>,
) -> SftpChange {
    let now = now_ms();
    SftpChange {
        request_id: uuid::Uuid::new_v4().to_string(),
        profile_id: profile_id.to_string(),
        path,
        old_path,
        kind,
        status,
        diff,
        requested_at: now,
        expires_at: now + APPROVAL.as_millis() as i64,
    }
}

fn outcome(change: &SftpChange) -> SftpChangeOutcome {
    let (additions, deletions) = change
        .diff
        .as_ref()
        .map(|diff| (diff.additions, diff.deletions))
        .unwrap_or((0, 0));
    SftpChangeOutcome {
        path: change.path.clone(),
        status: change.status,
        additions,
        deletions,
    }
}

/// Best-effort read of an existing file for a deletion diff.
async fn read_for_diff(state: &ServerState, profile_id: &str, path: &str) -> Option<String> {
    sftp_cmd::read_text(state, profile_id, path)
        .await
        .ok()
        .map(|file| file.content)
}

// ---------------------------------------------------------------------------
// Gated AI write operations.

/// Full-file write proposed by an AI client.
pub async fn change_write_text(
    state: &ServerState,
    profile_id: &str,
    path: &str,
    content: &str,
) -> ServerResult<SftpChangeOutcome> {
    require_profile(profile_id)?;
    let path = normalize(path)?;
    let size = content.len() as u64;
    if size > TEXT_LIMIT {
        return Err(ServerError::file_too_large(size, TEXT_LIMIT));
    }

    let existing = match sftp_cmd::stat(state, profile_id, &path).await {
        Ok(entry) => Some(entry),
        Err(error) if error.code == ServerErrorCode::NotFound => None,
        Err(error) => return Err(error),
    };

    let (status, old_text, old_meta) = match existing {
        None => (FileChangeStatus::New, None, None),
        Some(entry) => {
            if entry.kind == EntryKind::Dir {
                return Err(ServerError::permission_denied(&path));
            }
            let meta = (entry.modified_at, entry.size);
            match sftp_cmd::read_text(state, profile_id, &path).await {
                Ok(file) => {
                    if file.content == content {
                        return Err(ServerError::invalid_input("The file content is unchanged."));
                    }
                    (FileChangeStatus::Modified, Some(file.content), Some(meta))
                }
                Err(_) => (FileChangeStatus::Modified, None, Some(meta)),
            }
        }
    };

    let diff = match old_text.as_deref() {
        Some(old) => make_diff(&path, None, status, old, content),
        None if status == FileChangeStatus::New => make_diff(&path, None, status, "", content),
        None => binary_diff(&path, None, status),
    };
    let change = build_change(
        profile_id,
        path.clone(),
        None,
        SftpChangeKind::Write,
        status,
        Some(diff),
    );
    gate(state, &change).await?;

    match old_meta {
        Some((modified_at, current_size)) => {
            sftp_cmd::write_text(
                state,
                profile_id,
                &path,
                content,
                modified_at,
                Some(current_size),
            )
            .await?;
        }
        None => {
            // The file did not exist when the proposal was built; do not
            // overwrite a file that appeared while the user was deciding.
            match sftp_cmd::stat(state, profile_id, &path).await {
                Ok(_) => return Err(ServerError::conflict_external_change(&path)),
                Err(error) if error.code == ServerErrorCode::NotFound => {}
                Err(error) => return Err(error),
            }
            sftp_cmd::write_text(state, profile_id, &path, content, None, None).await?;
        }
    }
    Ok(outcome(&change))
}

/// Exact text replacement proposed by an AI client.
pub async fn change_edit_text(
    state: &ServerState,
    profile_id: &str,
    path: &str,
    old_text: &str,
    new_text: &str,
    replace_all: bool,
) -> ServerResult<SftpChangeOutcome> {
    require_profile(profile_id)?;
    let path = normalize(path)?;
    if old_text.is_empty() {
        return Err(ServerError::invalid_input(
            "The text to replace cannot be empty.",
        ));
    }

    let file: SftpTextFile = sftp_cmd::read_text(state, profile_id, &path).await?;
    let count = file.content.matches(old_text).count();
    if count == 0 {
        return Err(ServerError::invalid_input(
            "The text to replace was not found.",
        ));
    }
    if count > 1 && !replace_all {
        return Err(ServerError::invalid_input(
            "The text to replace occurs more than once; set replace_all or include more context.",
        ));
    }
    let next = if replace_all {
        file.content.replace(old_text, new_text)
    } else {
        file.content.replacen(old_text, new_text, 1)
    };
    if next == file.content {
        return Err(ServerError::invalid_input(
            "The replacement does not change the file.",
        ));
    }
    let size = next.len() as u64;
    if size > TEXT_LIMIT {
        return Err(ServerError::file_too_large(size, TEXT_LIMIT));
    }

    let diff = make_diff(
        &path,
        None,
        FileChangeStatus::Modified,
        &file.content,
        &next,
    );
    let change = build_change(
        profile_id,
        path.clone(),
        None,
        SftpChangeKind::Edit,
        FileChangeStatus::Modified,
        Some(diff),
    );
    gate(state, &change).await?;
    sftp_cmd::write_text(
        state,
        profile_id,
        &path,
        &next,
        file.modified_at,
        Some(file.size),
    )
    .await?;
    Ok(outcome(&change))
}

/// Delete proposed by an AI client.
pub async fn change_delete(
    state: &ServerState,
    profile_id: &str,
    path: &str,
    is_dir: bool,
) -> ServerResult<SftpChangeOutcome> {
    require_profile(profile_id)?;
    let path = normalize(path)?;
    let entry = sftp_cmd::stat(state, profile_id, &path).await?;
    let actual_dir = entry.kind == EntryKind::Dir;
    let is_dir = is_dir || actual_dir;

    let diff = if is_dir {
        None
    } else {
        match read_for_diff(state, profile_id, &path).await {
            Some(old) => Some(make_diff(&path, None, FileChangeStatus::Deleted, &old, "")),
            None => Some(binary_diff(&path, None, FileChangeStatus::Deleted)),
        }
    };
    let change = build_change(
        profile_id,
        path.clone(),
        None,
        SftpChangeKind::Delete,
        FileChangeStatus::Deleted,
        diff,
    );
    gate(state, &change).await?;

    match sftp_cmd::stat(state, profile_id, &path).await {
        Ok(current)
            if !is_dir
                && (current.modified_at != entry.modified_at || current.size != entry.size) =>
        {
            return Err(ServerError::conflict_external_change(&path));
        }
        Ok(_) => {}
        Err(error) if error.code == ServerErrorCode::NotFound => {
            return Err(ServerError::not_found(&path));
        }
        Err(error) => return Err(error),
    }
    sftp_cmd::delete(state, profile_id, &path, is_dir).await?;
    Ok(outcome(&change))
}

/// Rename proposed by an AI client.
pub async fn change_rename(
    state: &ServerState,
    profile_id: &str,
    from: &str,
    to: &str,
) -> ServerResult<SftpChangeOutcome> {
    require_profile(profile_id)?;
    let from = normalize(from)?;
    let to = normalize(to)?;
    sftp_cmd::stat(state, profile_id, &from).await?;

    let change = build_change(
        profile_id,
        to.clone(),
        Some(from.clone()),
        SftpChangeKind::Rename,
        FileChangeStatus::Renamed,
        None,
    );
    gate(state, &change).await?;
    sftp_cmd::rename(state, profile_id, &from, &to).await?;
    Ok(outcome(&change))
}

/// New directory proposed by an AI client.
pub async fn change_mkdir(
    state: &ServerState,
    profile_id: &str,
    path: &str,
) -> ServerResult<SftpChangeOutcome> {
    require_profile(profile_id)?;
    let path = normalize(path)?;
    match sftp_cmd::stat(state, profile_id, &path).await {
        Ok(_) => {
            return Err(ServerError::internal("target exists")
                .with_detail(serde_json::json!({ "path": path })))
        }
        Err(error) if error.code == ServerErrorCode::NotFound => {}
        Err(error) => return Err(error),
    }

    let change = build_change(
        profile_id,
        path.clone(),
        None,
        SftpChangeKind::Mkdir,
        FileChangeStatus::New,
        None,
    );
    gate(state, &change).await?;
    match sftp_cmd::stat(state, profile_id, &path).await {
        Ok(_) => {
            return Err(ServerError::internal("target exists")
                .with_detail(serde_json::json!({ "path": path })))
        }
        Err(error) if error.code == ServerErrorCode::NotFound => {}
        Err(error) => return Err(error),
    }
    sftp_cmd::mkdir(state, profile_id, &path).await?;
    Ok(outcome(&change))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn diff_reports_added_modified_and_deleted_lines() {
        let diff = make_diff(
            "/tmp/a.txt",
            None,
            FileChangeStatus::Modified,
            "one\ntwo\nthree\n",
            "one\nTWO\nthree\nfour\n",
        );
        assert_eq!(diff.status, "modified");
        assert_eq!(diff.additions, 2);
        assert_eq!(diff.deletions, 1);
        assert!(!diff.hunks.is_empty());
        let lines: Vec<_> = diff
            .hunks
            .iter()
            .flat_map(|hunk| hunk.lines.iter())
            .map(|line| (line.kind.as_str(), line.content.as_str()))
            .collect();
        assert!(lines.contains(&("deletion", "two")));
        assert!(lines.contains(&("addition", "TWO")));
        assert!(lines.contains(&("addition", "four")));
    }

    #[test]
    fn full_hunks_keep_unchanged_lines_outside_the_compact_context() {
        let old = (1..=20).map(|n| format!("line {n}\n")).collect::<String>();
        let new = old.replace("line 10\n", "line ten\n");
        let diff = make_diff("/tmp/a.txt", None, FileChangeStatus::Modified, &old, &new);
        assert_eq!(diff.hunks.len(), 1);
        assert!(!diff.hunks[0]
            .lines
            .iter()
            .any(|line| line.content == "line 1"));
        assert_eq!(diff.full_hunks.len(), 1);
        assert_eq!(diff.full_hunks[0].lines.len(), 21);
        assert!(diff.full_hunks[0]
            .lines
            .iter()
            .any(|line| line.content == "line 1"));
        assert!(diff.full_hunks[0]
            .lines
            .iter()
            .any(|line| line.content == "line 20"));
    }

    #[test]
    fn new_file_diff_is_all_additions() {
        let diff = make_diff(
            "/tmp/new.txt",
            None,
            FileChangeStatus::New,
            "",
            "alpha\nbeta\n",
        );
        assert_eq!(diff.status, "new");
        assert_eq!(diff.additions, 2);
        assert_eq!(diff.deletions, 0);
        assert!(diff
            .hunks
            .iter()
            .all(|hunk| hunk.lines.iter().all(|line| line.kind == "addition")));
    }

    #[test]
    fn deleted_file_diff_is_all_deletions() {
        let diff = make_diff(
            "/tmp/old.txt",
            None,
            FileChangeStatus::Deleted,
            "alpha\nbeta\n",
            "",
        );
        assert_eq!(diff.status, "deleted");
        assert_eq!(diff.additions, 0);
        assert_eq!(diff.deletions, 2);
        assert!(diff
            .hunks
            .iter()
            .all(|hunk| hunk.lines.iter().all(|line| line.kind == "deletion")));
    }
}
