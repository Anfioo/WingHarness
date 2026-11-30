//! The twelve vault commands.
//!
//! Thin shells over `vault_core::engine`: the root crate owns the event
//! emission, the config override of the idle timeout and the wiring of the four
//! modules into the migration pair.

use std::path::PathBuf;

use tauri::{AppHandle, Emitter, WebviewWindow};

use vault_core::engine;
use vault_core::error::{VaultError, VaultErrorCode, VaultResult};
use vault_core::models::{
    ModuleScan, VaultEntryView, VaultMigrationReport, VaultMigrationStatus, VaultModule,
    VaultReveal, VaultSetInput, VaultStatus,
};

/// The frontend label of the standalone vault window. A password entered in
/// that window starts a viewing session bound to the label; closing the window
/// clears it. Unlocking from another window (the global unlock dialog) does not
/// open the viewing session.
const VAULT_WINDOW_LABEL: &str = "vault";

/// Start the viewing session when the caller is the vault window. Called after
/// an operation that just proved the password there.
fn open_viewing_session(window: &WebviewWindow) -> VaultResult<()> {
    if window.label() == VAULT_WINDOW_LABEL {
        engine::global()?.start_session(window.label())?;
    }
    Ok(())
}

/// The directory the database module keeps its data sources under.
fn database_dir() -> PathBuf {
    crate::config::dir().join("db")
}

/// Carries a module failure across the crate boundary.
///
/// The module crates report a locked vault as their own `vault-locked` code; on
/// this surface the same state is `locked`. Anything else is an internal
/// failure of the migration, and its message never carries a secret value.
fn module_error(message: String, locked: bool) -> VaultError {
    let code = if locked {
        VaultErrorCode::Locked
    } else {
        VaultErrorCode::Internal
    };
    VaultError::new(code, message)
}

fn server_module_error(error: server_core::ServerError) -> VaultError {
    module_error(
        error.message,
        error.code == server_core::ServerErrorCode::VaultLocked,
    )
}

fn mail_module_error(error: one_mail_core::OneMailError) -> VaultError {
    module_error(
        error.message,
        error.code == one_mail_core::OneMailErrorCode::VaultLocked,
    )
}

fn database_module_error(error: db_core::DbError) -> VaultError {
    module_error(
        error.message,
        error.code == db_core::DbErrorCode::VaultLocked,
    )
}

fn frp_module_error(error: frp_core::FrpError) -> VaultError {
    module_error(
        error.message,
        error.code == frp_core::FrpErrorCode::VaultLocked,
    )
}

/// Emitted after any operation that changed the stored entries.
fn emit_changed(app: &AppHandle) {
    let _ = app.emit("vault:changed", serde_json::json!({}));
}

#[tauri::command]
pub fn vault_status() -> VaultResult<VaultStatus> {
    // The settings page writes `config.json`; reading it here is what makes a
    // changed timeout take effect without restarting the app. The engine's own
    // value is only the startup fallback, and the deadline is recomputed from
    // the same value so the two fields never disagree.
    engine::global()?.status_with_minutes(crate::config::load().vault.auto_lock_minutes)
}

#[tauri::command]
pub fn vault_init(
    password: String,
    remember: bool,
    window: WebviewWindow,
    app: AppHandle,
) -> VaultResult<VaultStatus> {
    engine::global()?.init_vault(&password, remember)?;
    open_viewing_session(&window)?;
    emit_changed(&app);
    engine::global()?.status_with_minutes(crate::config::load().vault.auto_lock_minutes)
}

#[tauri::command]
pub fn vault_unlock(
    password: String,
    remember: bool,
    window: WebviewWindow,
    app: AppHandle,
) -> VaultResult<VaultStatus> {
    engine::global()?.unlock(&password, remember)?;
    open_viewing_session(&window)?;
    emit_changed(&app);
    engine::global()?.status_with_minutes(crate::config::load().vault.auto_lock_minutes)
}

#[tauri::command]
pub fn vault_lock(forget: bool, app: AppHandle) -> VaultResult<VaultStatus> {
    let status = engine::global()?.lock(forget)?;
    let _ = app.emit("vault:locked", serde_json::json!({ "reason": "manual" }));
    Ok(status)
}

#[tauri::command]
pub fn vault_list() -> VaultResult<Vec<VaultEntryView>> {
    engine::global()?.list()
}

#[tauri::command]
pub fn vault_reveal(id: String, window: WebviewWindow) -> VaultResult<VaultReveal> {
    let value = engine::global()?.reveal(&id, window.label())?;
    Ok(VaultReveal { value })
}

#[tauri::command]
pub fn vault_set(
    input: VaultSetInput,
    window: WebviewWindow,
    app: AppHandle,
) -> VaultResult<VaultEntryView> {
    let view = engine::global()?.set(input, window.label())?;
    emit_changed(&app);
    Ok(view)
}

#[tauri::command]
pub fn vault_remove(id: String, window: WebviewWindow, app: AppHandle) -> VaultResult<()> {
    engine::global()?.remove(&id, window.label())?;
    emit_changed(&app);
    Ok(())
}

#[tauri::command]
pub fn vault_change_password(
    old_password: String,
    new_password: String,
    remember: bool,
    window: WebviewWindow,
    app: AppHandle,
) -> VaultResult<VaultStatus> {
    engine::global()?.change_password(&old_password, &new_password, remember)?;
    open_viewing_session(&window)?;
    emit_changed(&app);
    engine::global()?.status_with_minutes(crate::config::load().vault.auto_lock_minutes)
}

#[tauri::command]
pub fn vault_touch() -> VaultResult<()> {
    engine::global()?.touch();
    Ok(())
}

#[tauri::command]
pub async fn vault_migration_status() -> VaultResult<VaultMigrationStatus> {
    let initialized = engine::global()?.status()?.initialized;

    let servers = server_core::migrate::scan().map_err(server_module_error)?;
    let mail = one_mail_core::migrate::scan()
        .await
        .map_err(mail_module_error)?;
    let database = db_core::migrate::scan(&database_dir()).map_err(database_module_error)?;
    let frp = frp_core::migrate::scan().map_err(frp_module_error)?;

    let modules = vec![
        servers,
        ModuleScan {
            module: VaultModule::Mail,
            count: mail,
        },
        ModuleScan {
            module: VaultModule::Database,
            count: database,
        },
        frp,
    ];
    let needed = modules.iter().any(|scan| scan.count > 0);

    Ok(VaultMigrationStatus {
        initialized,
        needed,
        modules,
    })
}

#[tauri::command]
pub async fn vault_migrate(app: AppHandle) -> VaultResult<VaultMigrationReport> {
    // A module whose plaintext is already gone reports `found = 0`; leaving it
    // out of the report keeps the dialog to the modules that actually moved.
    let mut modules = Vec::new();

    let servers = server_core::migrate::migrate_to_vault().map_err(server_module_error)?;
    if servers.found > 0 {
        modules.push(servers);
    }

    let mail = one_mail_core::migrate::migrate_to_vault()
        .await
        .map_err(mail_module_error)?;
    if mail.found > 0 {
        modules.push(mail);
    }

    let database =
        db_core::migrate::migrate_to_vault(&database_dir()).map_err(database_module_error)?;
    if database.found > 0 {
        modules.push(database);
    }

    let frp = frp_core::migrate::migrate_to_vault().map_err(frp_module_error)?;
    if frp.found > 0 {
        modules.push(frp);
    }

    emit_changed(&app);
    Ok(VaultMigrationReport { modules })
}
