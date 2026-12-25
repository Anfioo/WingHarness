//! Remote directory and file commands over the SFTP subsystem.

use crate::error::{ServerError, ServerErrorCode, ServerResult};
use crate::models::{SftpEntry, SftpTextFile};
use crate::sftp::ops::{PREVIEW_LIMIT, TEXT_LIMIT};
use crate::ServerState;

fn require_profile(profile_id: &str) -> ServerResult<()> {
    if profile_id.trim().is_empty() {
        return Err(ServerError::internal("A profile id is required."));
    }
    Ok(())
}

fn require_path(path: &str) -> ServerResult<&str> {
    if path.trim().is_empty() || path.contains('\0') {
        return Err(ServerError::path_invalid(path));
    }
    Ok(path)
}

pub(crate) async fn home(state: &ServerState, profile_id: &str) -> ServerResult<String> {
    require_profile(profile_id)?;
    state.connections.sftp(profile_id).await?.home().await
}

pub(crate) async fn list(
    state: &ServerState,
    profile_id: &str,
    path: &str,
) -> ServerResult<Vec<SftpEntry>> {
    require_profile(profile_id)?;
    require_path(path)?;
    state.connections.sftp(profile_id).await?.list(path).await
}

pub(crate) async fn stat(
    state: &ServerState,
    profile_id: &str,
    path: &str,
) -> ServerResult<SftpEntry> {
    require_profile(profile_id)?;
    require_path(path)?;
    state.connections.sftp(profile_id).await?.stat(path).await
}

pub(crate) async fn mkdir(
    state: &ServerState,
    profile_id: &str,
    path: &str,
) -> ServerResult<()> {
    require_profile(profile_id)?;
    require_path(path)?;
    state
        .connections
        .sftp(profile_id)
        .await?
        .mkdir(path)
        .await
}

pub(crate) async fn rename(
    state: &ServerState,
    profile_id: &str,
    from: &str,
    to: &str,
) -> ServerResult<()> {
    require_profile(profile_id)?;
    require_path(from)?;
    require_path(to)?;
    state
        .connections
        .sftp(profile_id)
        .await?
        .rename(from, to)
        .await
}

pub(crate) async fn delete(
    state: &ServerState,
    profile_id: &str,
    path: &str,
    is_dir: bool,
) -> ServerResult<()> {
    require_profile(profile_id)?;
    require_path(path)?;
    state
        .connections
        .sftp(profile_id)
        .await?
        .remove(path, is_dir)
        .await
}

pub(crate) async fn read_text(
    state: &ServerState,
    profile_id: &str,
    path: &str,
) -> ServerResult<SftpTextFile> {
    require_profile(profile_id)?;
    require_path(path)?;

    let file = state
        .connections
        .sftp(profile_id)
        .await?
        .read_file(path, TEXT_LIMIT)
        .await?;

    let content = String::from_utf8(file.bytes)
        .map_err(|_| ServerError::internal("The remote file is not valid UTF-8."))?;

    Ok(SftpTextFile {
        content,
        modified_at: file.modified_at,
        size: file.size,
    })
}

/// Raw bytes of a remote file for the read-only preview, up to
/// `PREVIEW_LIMIT`. Returned as raw IPC rather than a JSON array of numbers.
pub(crate) async fn read_bytes(
    state: &ServerState,
    profile_id: &str,
    path: &str,
) -> ServerResult<tauri::ipc::Response> {
    require_profile(profile_id)?;
    require_path(path)?;

    let file = state
        .connections
        .sftp(profile_id)
        .await?
        .read_file(path, PREVIEW_LIMIT)
        .await?;

    Ok(tauri::ipc::Response::new(file.bytes))
}

pub(crate) async fn write_text(
    state: &ServerState,
    profile_id: &str,
    path: &str,
    content: &str,
    expected_mtime: Option<i64>,
    expected_size: Option<u64>,
) -> ServerResult<()> {
    require_profile(profile_id)?;
    require_path(path)?;

    let size = content.len() as u64;
    if size > TEXT_LIMIT {
        return Err(ServerError::file_too_large(size, TEXT_LIMIT));
    }

    let sftp = state.connections.sftp(profile_id).await?;
    if expected_mtime.is_some() || expected_size.is_some() {
        match sftp.file_meta(path).await {
            Ok((modified_at, current_size)) => {
                if expected_mtime.is_some_and(|expected| modified_at != Some(expected))
                    || expected_size.is_some_and(|expected| current_size != expected)
                {
                    return Err(ServerError::conflict_external_change(path));
                }
            }
            Err(error) if error.code == ServerErrorCode::NotFound => {
                return Err(ServerError::conflict_external_change(path));
            }
            Err(error) => return Err(error),
        }
    }

    sftp.write_file(path, content.as_bytes()).await
}
