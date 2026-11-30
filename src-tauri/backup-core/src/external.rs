//! Restored UI settings and the generated external inventory.
//!
//! A restore writes the whitelisted WebView2 preferences to
//! `restored-ui-settings.json`; the frontend takes them once and deletes the
//! file. The Scoop inventory becomes a checklist of commands instead of a
//! copied install tree. B6 implements this.

use std::collections::BTreeMap;
use std::path::Path;

use crate::error::BackupResult;
use crate::models::ExternalAction;

/// Take the restored UI settings, deleting the file. `None` when nothing was
/// restored.
pub fn take_ui_settings(_dir: &Path) -> BackupResult<Option<BTreeMap<String, String>>> {
    Ok(None)
}

/// Turn a generated item (UI settings, Scoop inventory) into external actions
/// for the restore report.
pub fn restore_generated(
    _item_id: &str,
    _bytes: &[u8],
    _dir: &Path,
) -> BackupResult<Vec<ExternalAction>> {
    Ok(Vec::new())
}
