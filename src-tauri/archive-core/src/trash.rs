//! The recycle-bin wrapper. Every delete in this module goes through here.
//!
//! A failure is returned as `io` and never falls back to `remove_file` or
//! `remove_dir_all`: the archive page promises that a mistaken delete can be
//! undone from the recycle bin, so the item is left in place when the shell
//! refuses to move it.

use std::path::Path;

use crate::error::{ArchiveError, ArchiveResult};

/// Move `path` to the recycle bin. A missing path is already in the desired
/// state, so it succeeds; every other failure is reported with the system
/// error and leaves the item untouched.
pub fn move_to_trash(path: &Path) -> ArchiveResult<()> {
    if !path.exists() {
        return Ok(());
    }
    trash::delete(path).map_err(|error| {
        ArchiveError::io(format!(
            "The item could not be moved to the recycle bin: {error}"
        ))
        .with_detail(serde_json::json!({
            "path": path.to_string_lossy(),
            "error": error.to_string(),
        }))
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_missing_path_is_already_done() {
        let path = std::env::temp_dir().join(format!(
            "archive-trash-missing-{}.tmp",
            std::process::id()
        ));
        let _ = std::fs::remove_file(&path);

        assert!(move_to_trash(&path).is_ok());
    }

    #[test]
    #[ignore = "needs a working recycle bin"]
    fn moves_a_file_to_the_recycle_bin() {
        let path = std::env::temp_dir().join(format!("archive-trash-{}.tmp", std::process::id()));
        std::fs::write(&path, b"archive").unwrap();

        move_to_trash(&path).unwrap();

        assert!(!path.exists());
    }
}
