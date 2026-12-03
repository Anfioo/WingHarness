//! The classic Explorer context menu and the file association, written to
//! `HKCU` only.
//!
//! One key list drives all three consumers: `set_enabled(true)` writes it,
//! `set_enabled(false)` removes it, and the NSIS uninstall hook mirrors it. The
//! test-only [`key_manifest`] exposes that same list so the hook can be compared
//! against it without touching the registry.

use std::path::Path;

use crate::error::{ArchiveError, ArchiveResult};
use crate::models::ArchiveIntegrationStatus;
use crate::store;

/// The archive extensions the association and the extract verbs cover. Shared
/// with `launch`, which decides whether a path is double-clickable.
pub(crate) const ARCHIVE_EXTENSIONS: [&str; 8] =
    ["zip", "7z", "rar", "tar", "gz", "tgz", "bz2", "xz"];

/// The app's fallback ProgID and its entry under `Applications`.
const PROGID: &str = "WingHarness.Archive";

/// One ProgID per archive format, so Explorer can show that format's icon. The
/// order matches [`ARCHIVE_EXTENSIONS`].
const ARCHIVE_PROGIDS: [(&str, &str); 8] = [
    ("zip", "WingHarness.Archive.zip"),
    ("7z", "WingHarness.Archive.7z"),
    ("rar", "WingHarness.Archive.rar"),
    ("tar", "WingHarness.Archive.tar"),
    ("gz", "WingHarness.Archive.gz"),
    ("tgz", "WingHarness.Archive.tgz"),
    ("bz2", "WingHarness.Archive.bz2"),
    ("xz", "WingHarness.Archive.xz"),
];
const APPLICATION_KEY: &str = "Applications\\wingharness.exe";
const CLASSES: &str = "Software\\Classes";

/// The per-format icons in the bundle's resource directory. `bundle.resources`
/// keeps the source path, so an installed app finds them under its own
/// `resources\archive-icons` folder.
#[cfg(windows)]
const ICON_SUBDIR: &str = "resources\\archive-icons";

/// Where an association write records an extension's previous default ProgID
/// (an empty string means "there was none"), so disabling the integration or
/// uninstalling can put it back. It lives inside the base ProgID tree, which
/// the removal path deletes anyway.
#[cfg(windows)]
const ASSOCIATION_BACKUP: &str = "WingHarness.Archive\\Associations";

struct Verb {
    key: &'static str,
    label: &'static str,
    position: &'static str,
    flag: &'static str,
}

/// Compress verbs go on every file and folder; they must not be repeated under
/// `SystemFileAssociations`, or archives would show them twice.
const COMPRESS_VERBS: [Verb; 3] = [
    Verb {
        key: "WingHarness.CompressZip",
        label: "Compress to ZIP with WingHarness",
        position: "10",
        flag: "--archive-compress-zip",
    },
    Verb {
        key: "WingHarness.Compress7z",
        label: "Compress to 7Z with WingHarness",
        position: "11",
        flag: "--archive-compress-7z",
    },
    Verb {
        key: "WingHarness.EnqueueCompress",
        label: "Add to WingHarness compress queue",
        position: "13",
        flag: "--archive-enqueue-compress",
    },
];

/// Extract verbs go on the archive extensions only.
const EXTRACT_VERBS: [Verb; 2] = [
    Verb {
        key: "WingHarness.ExtractHere",
        label: "Extract here with WingHarness",
        position: "12",
        flag: "--archive-extract-here",
    },
    Verb {
        key: "WingHarness.EnqueueExtract",
        label: "Add to WingHarness extract queue",
        position: "14",
        flag: "--archive-enqueue-extract",
    },
];

/// The three places a compress verb is registered. `%V` addresses the folder a
/// background menu was opened on; `%1` is the selected file or folder.
const COMPRESS_ROOTS: [(&str, &str); 3] = [
    ("*", "%1"),
    ("Directory", "%1"),
    ("Directory\\Background", "%V"),
];

/// Whether the integration is on. Non-Windows answers `supported: false`.
///
/// Enabled means the ProgID's open command and at least one verb can be read
/// back; a partially written set of keys therefore reads as disabled.
pub fn status() -> ArchiveIntegrationStatus {
    integration_status()
}

/// Turn the integration on or off, writing the keys and persisting the desired
/// state.
///
/// Enabling rolls the keys back when a write or the settings save fails.
/// Disabling removes only this app's verbs, ProgID, `OpenWithProgids` values and
/// `Applications` entry, never the extension keys themselves; it first restores
/// the default handler `associate` replaced.
pub fn set_enabled(enabled: bool) -> ArchiveResult<ArchiveIntegrationStatus> {
    #[cfg(not(windows))]
    {
        let _ = enabled;
        Ok(integration_status())
    }
    #[cfg(windows)]
    {
        windows_set_enabled(enabled)
    }
}

/// Make WingHarness the default handler for the eight archive formats.
///
/// This is the explicit "associate" action: it turns the integration on, then
/// writes each `.<ext>` default ProgID and backs the previous one up so that
/// `set_enabled(false)` can put it back. A `UserChoice` written through
/// Windows' *Default apps* still wins; the app never rewrites it.
pub fn associate() -> ArchiveResult<ArchiveIntegrationStatus> {
    #[cfg(not(windows))]
    {
        Ok(integration_status())
    }
    #[cfg(windows)]
    {
        windows_associate()
    }
}

#[cfg(not(windows))]
fn integration_status() -> ArchiveIntegrationStatus {
    ArchiveIntegrationStatus {
        supported: false,
        enabled: false,
        error: None,
    }
}

#[cfg(windows)]
fn integration_status() -> ArchiveIntegrationStatus {
    use windows_registry::CURRENT_USER;

    let prog_id_ok = CURRENT_USER
        .open(format!("{CLASSES}\\{PROGID}\\shell\\open\\command"))
        .and_then(|key| key.get_string(""))
        .map(|command| !command.trim().is_empty())
        .unwrap_or(false);

    // The format ProgIDs are written in the same pass as the base one, so a
    // missing format ProgID means the manifest was only partially written.
    let format_prog_ids_ok = ARCHIVE_PROGIDS.iter().all(|(_, prog_id)| {
        CURRENT_USER
            .open(format!("{CLASSES}\\{prog_id}\\shell\\open\\command"))
            .and_then(|key| key.get_string(""))
            .map(|command| !command.trim().is_empty())
            .unwrap_or(false)
    });

    let verb_ok = COMPRESS_ROOTS.iter().any(|(root, _)| {
        CURRENT_USER
            .open(format!("{CLASSES}\\{root}\\shell\\{}", COMPRESS_VERBS[0].key))
            .is_ok()
    }) || ARCHIVE_EXTENSIONS.iter().any(|extension| {
        CURRENT_USER
            .open(format!(
                "{CLASSES}\\SystemFileAssociations\\.{extension}\\shell\\{}",
                EXTRACT_VERBS[0].key
            ))
            .is_ok()
    });

    ArchiveIntegrationStatus {
        supported: true,
        enabled: prog_id_ok && format_prog_ids_ok && verb_ok,
        error: None,
    }
}

/// The key list, as `(key below HKCU\Software\Classes, value name, value)`.
/// An empty value name addresses the key's default value.
///
/// Kept free of registry calls so the test suite can compare it with the NSIS
/// uninstall hook on any platform.
///
/// `icons` is the installed `resources\archive-icons` folder, or `None` when the
/// bundle did not provide it (a dev build, or an incomplete install). Without
/// it every ProgID falls back to the executable's own icon.
#[cfg_attr(not(any(windows, test)), allow(dead_code))]
fn manifest(exe: &Path, icons: Option<&str>) -> Vec<(String, String, String)> {
    let exe = exe.display().to_string();
    let exe_icon = format!("\"{exe}\",0");
    let open_command = format!("\"{exe}\" \"%1\"");
    let mut entries = Vec::new();

    // The fallback ProgID: it carries the shared open command, and the status
    // check reads it. It is not referenced by any extension any more.
    entries.push((
        PROGID.to_string(),
        String::new(),
        "WingHarness Archive".to_string(),
    ));
    entries.push((
        format!("{PROGID}\\DefaultIcon"),
        String::new(),
        exe_icon.clone(),
    ));
    entries.push((
        format!("{PROGID}\\shell\\open\\command"),
        String::new(),
        open_command.clone(),
    ));

    // One ProgID per extension: its own icon, the same open command, and an
    // `OpenWithProgids` value that replaces the shared one. The value is what
    // Explorer reads, and it is removed as a value on uninstall — never the
    // extension key.
    for (extension, prog_id) in ARCHIVE_PROGIDS {
        let icon = match icons {
            Some(dir) => format!("\"{dir}\\{extension}.ico\",0"),
            None => exe_icon.clone(),
        };
        entries.push((
            prog_id.to_string(),
            String::new(),
            "WingHarness Archive".to_string(),
        ));
        entries.push((
            format!("{prog_id}\\DefaultIcon"),
            String::new(),
            icon,
        ));
        entries.push((
            format!("{prog_id}\\shell\\open\\command"),
            String::new(),
            open_command.clone(),
        ));
        entries.push((
            format!(".{extension}\\OpenWithProgids"),
            prog_id.to_string(),
            String::new(),
        ));
    }

    // The `Applications` entry keeps the "Open with" list showing the app name.
    entries.push((
        APPLICATION_KEY.to_string(),
        "FriendlyAppName".to_string(),
        "WingHarness".to_string(),
    ));
    entries.push((
        format!("{APPLICATION_KEY}\\DefaultIcon"),
        String::new(),
        exe_icon.clone(),
    ));
    entries.push((
        format!("{APPLICATION_KEY}\\shell\\open\\command"),
        String::new(),
        open_command,
    ));
    for extension in ARCHIVE_EXTENSIONS {
        entries.push((
            format!("{APPLICATION_KEY}\\SupportedTypes\\.{extension}"),
            String::new(),
            String::new(),
        ));
    }

    for (root, placeholder) in COMPRESS_ROOTS {
        for verb in COMPRESS_VERBS.iter() {
            entries.extend(verb_entries(
                &format!("{root}\\shell\\{}", verb.key),
                &exe_icon,
                &exe,
                placeholder,
                verb,
            ));
        }
    }

    for extension in ARCHIVE_EXTENSIONS {
        for verb in EXTRACT_VERBS.iter() {
            entries.extend(verb_entries(
                &format!(
                    "SystemFileAssociations\\.{extension}\\shell\\{}",
                    verb.key
                ),
                &exe_icon,
                &exe,
                "%1",
                verb,
            ));
        }
    }

    entries
}

fn verb_entries(
    key: &str,
    icon: &str,
    exe: &str,
    placeholder: &str,
    verb: &Verb,
) -> Vec<(String, String, String)> {
    vec![
        (
            key.to_string(),
            "MUIVerb".to_string(),
            verb.label.to_string(),
        ),
        (key.to_string(), "Icon".to_string(), icon.to_string()),
        (
            key.to_string(),
            "MultiSelectModel".to_string(),
            "Player".to_string(),
        ),
        (
            key.to_string(),
            "Position".to_string(),
            verb.position.to_string(),
        ),
        (
            format!("{key}\\command"),
            String::new(),
            format!("\"{exe}\" {} \"{placeholder}\"", verb.flag),
        ),
    ]
}

/// The frozen key list `set_enabled` writes, for the tests and for the NSIS
/// uninstall hook to mirror.
#[cfg(test)]
pub fn key_manifest(exe: &Path, icons: Option<&str>) -> Vec<(String, String, String)> {
    manifest(exe, icons)
}

/// The installed per-format icon folder, or `None` when the bundle did not copy
/// it (a dev build) or the install is incomplete. The manifest then falls back
/// to the executable icon rather than registering a path that cannot load.
#[cfg(windows)]
fn installed_icon_dir(exe: &Path) -> Option<String> {
    let dir = exe.parent()?.join(ICON_SUBDIR);
    let complete = ARCHIVE_EXTENSIONS
        .iter()
        .all(|extension| dir.join(format!("{extension}.ico")).is_file());
    complete.then(|| dir.display().to_string())
}

#[cfg(windows)]
fn windows_set_enabled(enabled: bool) -> ArchiveResult<ArchiveIntegrationStatus> {
    let exe = std::env::current_exe().map_err(|error| {
        log::warn!("archive_integration_exe_failed error={error}");
        ArchiveError::io("The application path could not be resolved.")
    })?;

    if enabled {
        if let Err(error) = write_manifest(&exe) {
            log::warn!("archive_integration_write_failed error={error}");
            return Err(ArchiveError::io(
                "The Explorer integration could not be registered.",
            ));
        }
    } else {
        remove_manifest();
    }

    // Verify before persisting: a registry that could not be written or
    // removed must not leave the settings claiming otherwise.
    let status = integration_status();
    if enabled && !status.enabled {
        log::warn!("archive_integration_verify_failed enabled=true");
        return Err(ArchiveError::io(
            "The Explorer integration was written but cannot be read back.",
        ));
    }
    if !enabled && status.enabled {
        log::warn!("archive_integration_verify_failed enabled=false");
        return Err(ArchiveError::io(
            "The Explorer integration could not be removed.",
        ));
    }

    if let Err(error) = persist_enabled(enabled) {
        log::warn!("archive_integration_settings_failed enabled={enabled} error={error}");
        // The registry and the settings document must not disagree about the
        // desired state, so the registry change is undone.
        if enabled {
            remove_manifest();
        } else if let Err(error) = write_manifest(&exe) {
            log::warn!("archive_integration_restore_failed error={error}");
        }
        return Err(error);
    }

    notify_shell_changed();
    Ok(status)
}

#[cfg(windows)]
fn windows_associate() -> ArchiveResult<ArchiveIntegrationStatus> {
    let exe = std::env::current_exe().map_err(|error| {
        log::warn!("archive_integration_exe_failed error={error}");
        ArchiveError::io("The application path could not be resolved.")
    })?;

    // The default ProgID must exist before an extension can point at it.
    windows_set_enabled(true)?;

    if let Err(error) = write_associations(&exe) {
        log::warn!("archive_association_write_failed error={error}");
        return Err(ArchiveError::io(
            "The archive file associations could not be registered.",
        ));
    }

    notify_shell_changed();
    Ok(integration_status())
}

/// One registry value or key the associate write touched, for rollback.
#[cfg(windows)]
enum AssociationUndo {
    Value {
        path: String,
        previous: Option<String>,
    },
    /// A `DefaultIcon` subkey this run created; rollback removes it.
    Key(String),
}

/// Point every archive extension at its format ProgID and icon, recording the
/// previous values first. The first backup wins: an earlier run's copy is kept,
/// so the value restored on disable is the one the user had before WingHarness.
///
/// The per-extension `DefaultIcon` is what makes Explorer show the format icon
/// while the default application still belongs to Windows' user choice; it is
/// ignored on an extension whose `UserChoice` names another app.
#[cfg(windows)]
fn write_associations(exe: &Path) -> Result<(), String> {
    use windows_registry::CURRENT_USER;

    let backup_path = format!("{CLASSES}\\{ASSOCIATION_BACKUP}");
    let backup = match CURRENT_USER.create(&backup_path) {
        Ok(backup) => backup,
        Err(error) => return Err(format!("Cannot create HKCU\\{backup_path}: {error}")),
    };
    let icons = installed_icon_dir(exe);
    let mut undo: Vec<AssociationUndo> = Vec::new();

    for (extension, prog_id) in ARCHIVE_PROGIDS {
        let path = format!("{CLASSES}\\.{extension}");
        let Some(key) = open_for_write(&path) else {
            undo_associations(&undo);
            return Err(format!("Cannot open HKCU\\{path} for writing"));
        };
        let previous = key.get_string("").ok();
        if previous.as_deref() != Some(prog_id) {
            if let Err(error) = remember_association(&backup, extension, &previous) {
                undo_associations(&undo);
                return Err(error);
            }
            undo.push(AssociationUndo::Value {
                path: path.clone(),
                previous,
            });
            if let Err(error) = key.set_string("", prog_id) {
                undo_associations(&undo);
                return Err(format!("Cannot write HKCU\\{path} default value: {error}"));
            }
        }

        let Some(dir) = icons.as_deref() else {
            continue;
        };
        let icon_path = format!("{path}\\DefaultIcon");
        let icon_existed = CURRENT_USER.open(&icon_path).is_ok();
        let icon_key = match CURRENT_USER.create(&icon_path) {
            Ok(icon_key) => icon_key,
            Err(error) => {
                undo_associations(&undo);
                return Err(format!("Cannot create HKCU\\{icon_path}: {error}"));
            }
        };
        let own = format!("\"{dir}\\{extension}.ico\",0");
        let previous_icon = icon_key.get_string("").ok();
        if previous_icon.as_deref() == Some(own.as_str()) {
            continue;
        }
        if let Err(error) =
            remember_association(&backup, &format!("{extension}_icon"), &previous_icon)
        {
            undo_associations(&undo);
            return Err(error);
        }
        // The written value marks the icon as ours, so disable does not undo a
        // later change the user made elsewhere.
        if let Err(error) = backup.set_string(&format!("{extension}_own"), &own) {
            undo_associations(&undo);
            return Err(format!(
                "Cannot write HKCU\\{backup_path} value \"{extension}_own\": {error}"
            ));
        }
        if !icon_existed {
            undo.push(AssociationUndo::Key(icon_path.clone()));
        }
        undo.push(AssociationUndo::Value {
            path: icon_path.clone(),
            previous: previous_icon,
        });
        if let Err(error) = icon_key.set_string("", &own) {
            undo_associations(&undo);
            return Err(format!(
                "Cannot write HKCU\\{icon_path} default value: {error}"
            ));
        }
    }

    Ok(())
}

/// Records a previous value once; a later associate run must not overwrite the
/// backup made by the first one.
#[cfg(windows)]
fn remember_association(
    backup: &windows_registry::Key,
    name: &str,
    previous: &Option<String>,
) -> Result<(), String> {
    if backup.get_value(name).is_ok() {
        return Ok(());
    }
    backup
        .set_string(name, previous.as_deref().unwrap_or(""))
        .map_err(|error| {
            format!(
                "Cannot write HKCU\\{CLASSES}\\{ASSOCIATION_BACKUP} value \"{name}\": {error}"
            )
        })
}

#[cfg(windows)]
fn undo_associations(undo: &[AssociationUndo]) {
    use windows_registry::CURRENT_USER;

    for item in undo.iter().rev() {
        match item {
            AssociationUndo::Value { path, previous } => {
                let Some(key) = open_for_write(path) else {
                    continue;
                };
                let result = match previous {
                    Some(value) => key.set_string("", value),
                    None => key.remove_value(""),
                };
                if let Err(error) = result {
                    log::warn!("archive_association_rollback_failed path={path} error={error}");
                }
            }
            AssociationUndo::Key(path) => {
                if let Err(error) = CURRENT_USER.remove_tree(path) {
                    log::warn!("archive_association_rollback_key_failed path={path} error={error}");
                }
            }
        }
    }
}

/// Put back the default handler and icon `write_associations` replaced. A value
/// the user changed afterwards is left alone: that later choice is theirs.
#[cfg(windows)]
fn restore_associations() {
    use windows_registry::CURRENT_USER;

    let backup_path = format!("{CLASSES}\\{ASSOCIATION_BACKUP}");
    let Ok(backup) = CURRENT_USER.open(&backup_path) else {
        return;
    };

    for (extension, prog_id) in ARCHIVE_PROGIDS {
        if let Ok(previous) = backup.get_string(extension) {
            let path = format!("{CLASSES}\\.{extension}");
            if let Some(key) = open_for_write(&path) {
                if key.get_string("").ok().as_deref() == Some(prog_id) {
                    let result = if previous.is_empty() {
                        key.remove_value("")
                    } else {
                        key.set_string("", &previous)
                    };
                    if let Err(error) = result {
                        log::warn!("archive_association_restore_failed path={path} error={error}");
                    }
                }
            }
        }

        let Ok(own) = backup.get_string(&format!("{extension}_own")) else {
            continue;
        };
        let icon_path = format!("{CLASSES}\\.{extension}\\DefaultIcon");
        let Some(key) = open_for_write(&icon_path) else {
            continue;
        };
        if key.get_string("").ok().as_deref() != Some(own.as_str()) {
            continue;
        }
        let previous = backup
            .get_string(&format!("{extension}_icon"))
            .unwrap_or_default();
        let result = if previous.is_empty() {
            key.remove_value("")
        } else {
            key.set_string("", &previous)
        };
        if let Err(error) = result {
            log::warn!("archive_association_icon_restore_failed path={icon_path} error={error}");
        }
    }
}

#[cfg(windows)]
fn persist_enabled(enabled: bool) -> ArchiveResult<()> {
    let mut settings = store::load()?;
    if settings.integration_enabled != enabled {
        settings.integration_enabled = enabled;
        store::save(settings)?;
    }
    Ok(())
}

/// Opens a key for changing or deleting values. `Key::open` requests read
/// access only, so `remove_value` and `set_string` on that handle would fail
/// with access denied.
#[cfg(windows)]
fn open_for_write(path: &str) -> Option<windows_registry::Key> {
    use windows_registry::CURRENT_USER;

    CURRENT_USER.options().read().write().open(path).ok()
}

#[cfg(windows)]
fn write_manifest(exe: &Path) -> Result<(), String> {
    use windows_registry::CURRENT_USER;

    // Keys created by this run are deleted on rollback; values of keys that
    // already existed are restored.
    let mut created: Vec<String> = Vec::new();
    let mut replaced: Vec<(String, String, Option<String>)> = Vec::new();
    let icons = installed_icon_dir(exe);

    for (relative, name, value) in manifest(exe, icons.as_deref()) {
        let path = format!("{CLASSES}\\{relative}");
        let existed = CURRENT_USER.open(&path).is_ok();
        let key = match CURRENT_USER.create(&path) {
            Ok(key) => key,
            Err(error) => {
                roll_back(&created, &replaced);
                return Err(format!("Cannot create HKCU\\{path}: {error}"));
            }
        };

        if created.iter().any(|known| known == &path) {
            // The tree belongs to this run; its removal undoes the value too.
        } else if existed {
            if !replaced
                .iter()
                .any(|(key_path, value_name, _)| key_path == &path && value_name == &name)
            {
                replaced.push((path.clone(), name.clone(), key.get_string(&name).ok()));
            }
        } else {
            created.push(path.clone());
        }

        if let Err(error) = key.set_string(&name, &value) {
            roll_back(&created, &replaced);
            return Err(format!("Cannot write HKCU\\{path} value \"{name}\": {error}"));
        }
    }

    // Releases before the per-format ProgIDs registered the shared value on
    // every extension. Keeping it next to the format value would show the app
    // twice in "Open with", so it is removed; rollback restores it if a later
    // step fails.
    for extension in ARCHIVE_EXTENSIONS {
        let path = format!("{CLASSES}\\.{extension}\\OpenWithProgids");
        let Some(key) = open_for_write(&path) else {
            continue;
        };
        if key.get_value(PROGID).is_err() {
            continue;
        }
        if !created.iter().any(|known| known == &path)
            && !replaced
                .iter()
                .any(|(key_path, value_name, _)| key_path == &path && value_name == PROGID)
        {
            replaced.push((
                path.clone(),
                PROGID.to_string(),
                key.get_string(PROGID).ok(),
            ));
        }
        if let Err(error) = key.remove_value(PROGID) {
            roll_back(&created, &replaced);
            return Err(format!(
                "Cannot remove HKCU\\{path} value \"{PROGID}\": {error}"
            ));
        }
    }

    Ok(())
}

#[cfg(windows)]
fn roll_back(created: &[String], replaced: &[(String, String, Option<String>)]) {
    use windows_registry::CURRENT_USER;

    for (path, name, previous) in replaced {
        let Some(key) = open_for_write(path) else {
            continue;
        };
        let result = match previous {
            Some(value) => key.set_string(name, value),
            None => key.remove_value(name),
        };
        if let Err(error) = result {
            log::warn!(
                "archive_integration_rollback_value_failed path={path} name={name} error={error}"
            );
        }
    }

    for path in created.iter().rev() {
        if let Err(error) = CURRENT_USER.remove_tree(path) {
            log::warn!("archive_integration_rollback_key_failed path={path} error={error}");
        }
    }
}

#[cfg(windows)]
fn remove_manifest() {
    // Give each extension back the handler the associate action replaced
    // before the backup key itself is removed with the base ProgID.
    restore_associations();

    for (root, _) in COMPRESS_ROOTS {
        for verb in COMPRESS_VERBS.iter() {
            remove_tree(&format!("{CLASSES}\\{root}\\shell\\{}", verb.key));
        }
    }

    for extension in ARCHIVE_EXTENSIONS {
        for verb in EXTRACT_VERBS.iter() {
            remove_tree(&format!(
                "{CLASSES}\\SystemFileAssociations\\.{extension}\\shell\\{}",
                verb.key
            ));
        }
    }

    remove_tree(&format!("{CLASSES}\\{PROGID}"));
    for (_, prog_id) in ARCHIVE_PROGIDS {
        remove_tree(&format!("{CLASSES}\\{prog_id}"));
    }
    remove_tree(&format!("{CLASSES}\\{APPLICATION_KEY}"));

    // The shared value may survive from a release that predates the per-format
    // ProgIDs; both names are removed if present.
    for (extension, prog_id) in ARCHIVE_PROGIDS {
        let path = format!("{CLASSES}\\.{extension}\\OpenWithProgids");
        let Some(key) = open_for_write(&path) else {
            continue;
        };
        for name in [prog_id, PROGID] {
            if key.get_value(name).is_err() {
                continue;
            }
            if let Err(error) = key.remove_value(name) {
                log::warn!(
                    "archive_integration_remove_value_failed path={path} name={name} error={error}"
                );
            }
        }
    }
}

#[cfg(windows)]
fn remove_tree(path: &str) {
    use windows_registry::CURRENT_USER;

    if CURRENT_USER.open(path).is_err() {
        return;
    }
    if let Err(error) = CURRENT_USER.remove_tree(path) {
        log::warn!("archive_integration_remove_key_failed path={path} error={error}");
    }
}

#[cfg(windows)]
fn notify_shell_changed() {
    use windows::Win32::UI::Shell::{SHChangeNotify, SHCNE_ASSOCCHANGED, SHCNF_IDLIST};

    // The signature of the `windows` crate takes optional item pointers; an
    // association change needs neither.
    unsafe { SHChangeNotify(SHCNE_ASSOCCHANGED, SHCNF_IDLIST, None, None) };
}

#[cfg(test)]
mod tests {
    use std::path::Path;

    use super::*;

    const EXE: &str = r"C:\Program Files\WingHarness\wingharness.exe";
    const ICONS: &str = r"C:\Program Files\WingHarness\resources\archive-icons";

    fn entries() -> Vec<(String, String, String)> {
        key_manifest(Path::new(EXE), Some(ICONS))
    }

    fn find<'a>(
        entries: &'a [(String, String, String)],
        key: &str,
        name: &str,
    ) -> Option<&'a str> {
        entries
            .iter()
            .find(|(key_path, value_name, _)| key_path == key && value_name == name)
            .map(|(_, _, value)| value.as_str())
    }

    #[test]
    fn manifest_covers_every_key_of_the_frozen_list() {
        let entries = entries();
        // Base ProgID (3) + format ProgIDs (8 x 3) + OpenWithProgids (8) +
        // Applications (3) + SupportedTypes (8) + compress verbs
        // (3 roots x 3 verbs x 5 values) + extract verbs
        // (8 extensions x 2 verbs x 5 values).
        assert_eq!(entries.len(), 3 + 24 + 8 + 3 + 8 + 45 + 80);
    }

    #[test]
    fn the_format_prog_ids_pair_with_the_archive_extensions() {
        assert_eq!(ARCHIVE_PROGIDS.len(), ARCHIVE_EXTENSIONS.len());
        for (extension, prog_id) in ARCHIVE_PROGIDS {
            assert!(ARCHIVE_EXTENSIONS.contains(&extension));
            assert_eq!(prog_id, format!("WingHarness.Archive.{extension}"));
        }
    }

    #[test]
    fn manifest_registers_the_prog_id() {
        let entries = entries();
        assert_eq!(
            find(&entries, "WingHarness.Archive", ""),
            Some("WingHarness Archive")
        );
        assert_eq!(
            find(&entries, r"WingHarness.Archive\DefaultIcon", ""),
            Some(r#""C:\Program Files\WingHarness\wingharness.exe",0"#)
        );
        assert_eq!(
            find(&entries, r"WingHarness.Archive\shell\open\command", ""),
            Some(r#""C:\Program Files\WingHarness\wingharness.exe" "%1""#)
        );
    }

    #[test]
    fn manifest_registers_one_prog_id_per_extension() {
        let entries = entries();
        for (extension, prog_id) in ARCHIVE_PROGIDS {
            assert_eq!(find(&entries, prog_id, ""), Some("WingHarness Archive"));
            let icon = format!(r#""{ICONS}\{extension}.ico",0"#);
            assert_eq!(
                find(&entries, &format!("{prog_id}\\DefaultIcon"), ""),
                Some(icon.as_str())
            );
            assert_eq!(
                find(&entries, &format!("{prog_id}\\shell\\open\\command"), ""),
                Some(r#""C:\Program Files\WingHarness\wingharness.exe" "%1""#)
            );
        }
    }

    #[test]
    fn manifest_falls_back_to_the_executable_icon_without_resources() {
        let entries = key_manifest(Path::new(EXE), None);
        for (_, prog_id) in ARCHIVE_PROGIDS {
            assert_eq!(
                find(&entries, &format!("{prog_id}\\DefaultIcon"), ""),
                Some(r#""C:\Program Files\WingHarness\wingharness.exe",0"#)
            );
        }
    }

    #[test]
    fn manifest_registers_open_with_progids_as_values() {
        let entries = entries();
        for (extension, prog_id) in ARCHIVE_PROGIDS {
            let key = format!(".{extension}\\OpenWithProgids");
            assert_eq!(find(&entries, &key, prog_id), Some(""));
            // The shared value must not survive next to the format value, or
            // "Open with" would list the app twice.
            assert_eq!(find(&entries, &key, PROGID), None);
        }
    }

    #[test]
    fn manifest_registers_the_application_and_supported_types() {
        let entries = entries();
        let application = "Applications\\wingharness.exe";
        assert_eq!(find(&entries, application, "FriendlyAppName"), Some("WingHarness"));
        assert_eq!(
            find(&entries, &format!("{application}\\DefaultIcon"), ""),
            Some(r#""C:\Program Files\WingHarness\wingharness.exe",0"#)
        );
        assert_eq!(
            find(&entries, &format!("{application}\\shell\\open\\command"), ""),
            Some(r#""C:\Program Files\WingHarness\wingharness.exe" "%1""#)
        );
        for extension in ARCHIVE_EXTENSIONS {
            let key = format!("{application}\\SupportedTypes\\.{extension}");
            assert_eq!(find(&entries, &key, ""), Some(""));
        }
    }

    #[test]
    fn manifest_puts_the_compress_verbs_on_files_and_folders() {
        let entries = entries();
        let roots = ["*", "Directory", "Directory\\Background"];
        for root in roots {
            for (verb, label, position, flag) in [
                (
                    "WingHarness.CompressZip",
                    "Compress to ZIP with WingHarness",
                    "10",
                    "--archive-compress-zip",
                ),
                (
                    "WingHarness.Compress7z",
                    "Compress to 7Z with WingHarness",
                    "11",
                    "--archive-compress-7z",
                ),
                (
                    "WingHarness.EnqueueCompress",
                    "Add to WingHarness compress queue",
                    "13",
                    "--archive-enqueue-compress",
                ),
            ] {
                let key = format!("{root}\\shell\\{verb}");
                assert_eq!(find(&entries, &key, "MUIVerb"), Some(label));
                assert_eq!(
                    find(&entries, &key, "Icon"),
                    Some(r#""C:\Program Files\WingHarness\wingharness.exe",0"#)
                );
                assert_eq!(find(&entries, &key, "MultiSelectModel"), Some("Player"));
                assert_eq!(find(&entries, &key, "Position"), Some(position));
                let placeholder = if root == "Directory\\Background" {
                    "%V"
                } else {
                    "%1"
                };
                let expected = format!(
                    "\"C:\\Program Files\\WingHarness\\wingharness.exe\" {flag} \"{placeholder}\""
                );
                assert_eq!(
                    find(&entries, &format!("{key}\\command"), ""),
                    Some(expected.as_str())
                );
            }
        }
    }

    #[test]
    fn manifest_puts_the_extract_verbs_on_archive_extensions_only() {
        let entries = entries();
        for extension in ARCHIVE_EXTENSIONS {
            for (verb, label, position, flag) in [
                (
                    "WingHarness.ExtractHere",
                    "Extract here with WingHarness",
                    "12",
                    "--archive-extract-here",
                ),
                (
                    "WingHarness.EnqueueExtract",
                    "Add to WingHarness extract queue",
                    "14",
                    "--archive-enqueue-extract",
                ),
            ] {
                let key = format!("SystemFileAssociations\\.{extension}\\shell\\{verb}");
                assert_eq!(find(&entries, &key, "MUIVerb"), Some(label));
                assert_eq!(find(&entries, &key, "MultiSelectModel"), Some("Player"));
                assert_eq!(find(&entries, &key, "Position"), Some(position));
                let expected = format!(
                    "\"C:\\Program Files\\WingHarness\\wingharness.exe\" {flag} \"%1\""
                );
                assert_eq!(
                    find(&entries, &format!("{key}\\command"), ""),
                    Some(expected.as_str())
                );
            }
        }

        // Compress verbs never appear under SystemFileAssociations.
        assert!(!entries.iter().any(|(key, _, _)| {
            key.starts_with("SystemFileAssociations") && key.contains("WingHarness.Compress")
        }));
    }

    #[test]
    fn manifest_does_not_touch_extension_keys_directly() {
        let entries = entries();
        for extension in ARCHIVE_EXTENSIONS {
            let bare = format!(".{extension}");
            assert!(!entries
                .iter()
                .any(|(key, name, _)| key == &bare && name.is_empty()));
        }
    }

    /// The uninstall hook must remove exactly what the manifest writes: one
    /// `DeleteRegKey` per owned key tree and one `DeleteRegValue` per
    /// `OpenWithProgids` value.
    #[test]
    fn uninstall_hook_mirrors_the_manifest() {
        use std::collections::BTreeSet;

        let hook = include_str!("../../windows/installer-hooks.nsh");
        let classes = r"Software\Classes\";

        let mut deleted_keys = BTreeSet::new();
        let mut deleted_values = BTreeSet::new();
        for line in hook.lines() {
            let line = line.trim();
            if line.starts_with(';') || line.starts_with('!') || line.is_empty() {
                continue;
            }
            if line.ends_with(':') {
                // A label in the association-restore macro.
                continue;
            }
            let (kind, rest) = line
                .split_once(' ')
                .expect("the hook only holds directives");
            let quoted: Vec<&str> = rest
                .split('"')
                .skip(1)
                .step_by(2)
                .collect();
            match kind {
                // The restore macro reads the backup and writes it back; it
                // touches no key the manifest owns.
                "ReadRegStr" | "WriteRegStr" | "StrCmp" | "Goto" => continue,
                "DeleteRegKey" => {
                    assert_eq!(quoted.len(), 1, "unexpected DeleteRegKey line: {line}");
                    deleted_keys.insert(
                        quoted[0]
                            .strip_prefix(classes)
                            .unwrap_or_else(|| panic!("key outside Software\\Classes: {line}"))
                            .to_string(),
                    );
                }
                "DeleteRegValue" => {
                    assert_eq!(quoted.len(), 2, "unexpected DeleteRegValue line: {line}");
                    if quoted[1].is_empty() {
                        // The association restore clears an extension's default
                        // value; the manifest never writes extension defaults.
                        continue;
                    }
                    deleted_values.insert((
                        quoted[0]
                            .strip_prefix(classes)
                            .unwrap_or_else(|| panic!("key outside Software\\Classes: {line}"))
                            .to_string(),
                        quoted[1].to_string(),
                    ));
                }
                other => panic!("unexpected directive {other} in the uninstall hook"),
            }
        }

        let mut expected_keys = BTreeSet::new();
        let mut expected_values = BTreeSet::new();
        for (key, name, _) in entries() {
            if key.ends_with("\\OpenWithProgids") {
                expected_values.insert((key, name));
            } else if let Some(prog_id) = ARCHIVE_PROGIDS
                .iter()
                .map(|(_, prog_id)| *prog_id)
                .find(|prog_id| key == *prog_id || key.starts_with(&format!("{prog_id}\\")))
            {
                // Each format ProgID is removed as one tree.
                expected_keys.insert(prog_id.to_string());
            } else if key.starts_with(PROGID) {
                expected_keys.insert(PROGID.to_string());
            } else if key.starts_with(APPLICATION_KEY) {
                expected_keys.insert(APPLICATION_KEY.to_string());
            } else {
                // Verb entries come twice (the key's values and its `\command`
                // child); the hook removes the whole verb subtree once.
                let verb_key = key.strip_suffix("\\command").unwrap_or(&key);
                expected_keys.insert(verb_key.to_string());
            }
        }

        assert_eq!(deleted_keys, expected_keys);
        assert_eq!(deleted_values, expected_values);
    }

    /// Writes and removes the real HKCU keys and the real settings file. Run
    /// manually on a Windows desktop, never in CI:
    /// `cargo test -p archive-core -- --ignored registry_round_trip`.
    #[cfg(windows)]
    #[test]
    #[ignore = "writes HKCU and the archive settings file"]
    fn registry_round_trip() {
        let was_enabled = status().enabled;
        let _ = crate::paths::CONFIG_DIR.set(std::env::temp_dir().join("wingharness-archive-test"));

        let enabled = set_enabled(true).expect("enable");
        assert!(enabled.enabled);
        assert!(status().enabled);

        let disabled = set_enabled(false).expect("disable");
        assert!(!disabled.enabled);
        assert!(!status().enabled);

        // Status only reads the ProgIDs, so the "Open with" values need their
        // own check: a key opened read-only would leave them behind silently.
        for (extension, prog_id) in ARCHIVE_PROGIDS {
            let path = format!("{CLASSES}\\.{extension}\\OpenWithProgids");
            let Ok(key) = windows_registry::CURRENT_USER.open(&path) else {
                continue;
            };
            assert!(
                key.get_value(prog_id).is_err(),
                "disable left {prog_id} on .{extension}"
            );
            assert!(
                key.get_value(PROGID).is_err(),
                "disable left the shared value on .{extension}"
            );
        }

        if was_enabled {
            set_enabled(true).expect("restore");
        }
    }
}
