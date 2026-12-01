//! The restore report: what was applied, what was skipped, which `.whbak`
//! copies were created and which external steps remain.

use std::io::Write;
use std::path::{Path, PathBuf};

use crate::error::{BackupError, BackupResult};
use crate::models::BackupRestoreReport;
use crate::paths;

/// `<backup dir>/restore-report.json`.
pub(crate) fn report_path(dir: &Path) -> PathBuf {
    dir.join(paths::REPORT_FILE)
}

/// Write the report through `<name>.tmp` + `sync_all` + rename. The file holds
/// no password and no restored content, so it can stay next to the archive
/// history.
pub(crate) fn write_report(dir: &Path, report: &BackupRestoreReport) -> BackupResult<()> {
    std::fs::create_dir_all(dir).map_err(|error| {
        BackupError::io(format!(
            "Failed to create the backup directory {}: {error}",
            dir.display()
        ))
    })?;

    let path = report_path(dir);
    let temporary = path.with_extension("json.tmp");
    let bytes = serde_json::to_vec_pretty(report)?;
    {
        let mut file = std::fs::File::create(&temporary).map_err(|error| {
            BackupError::io(format!(
                "Failed to write {}: {error}",
                temporary.display()
            ))
        })?;
        file.write_all(&bytes)?;
        file.sync_all()?;
    }
    if path.exists() {
        std::fs::remove_file(&path)?;
    }
    std::fs::rename(&temporary, &path).map_err(|error| {
        BackupError::io(format!(
            "Failed to finalize {}: {error}",
            path.display()
        ))
    })?;
    Ok(())
}
