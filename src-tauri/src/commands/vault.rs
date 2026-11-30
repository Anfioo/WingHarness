//! The twelve vault commands.
//!
//! Thin shells over `vault_core::engine`: the root crate owns only the event
//! emission and the config override of the idle timeout. A0 freezes this
//! surface; until B1 lands the engine every operation returns `not-implemented`
//! and the migration pair keeps returning it until W2-C wires the modules in.

use tauri::{AppHandle, Emitter};

use vault_core::engine;
use vault_core::error::{VaultError, VaultResult};
use vault_core::models::{
    VaultEntryView, VaultMigrationReport, VaultMigrationStatus, VaultReveal, VaultSetInput,
    VaultStatus,
};

/// Emitted after any operation that changed the stored entries.
fn emit_changed(app: &AppHandle) {
    let _ = app.emit("vault:changed", serde_json::json!({}));
}

#[tauri::command]
pub fn vault_status() -> VaultResult<VaultStatus> {
    let mut status = engine::global()?.status()?;
    // The settings page writes `config.json`; reading it here is what makes a
    // changed timeout take effect without restarting the app. The engine's own
    // value is only the startup fallback.
    status.auto_lock_minutes = crate::config::load().vault.auto_lock_minutes;
    Ok(status)
}

#[tauri::command]
pub fn vault_init(
    password: String,
    remember: bool,
    app: AppHandle,
) -> VaultResult<VaultStatus> {
    let status = engine::global()?.init_vault(&password, remember)?;
    emit_changed(&app);
    Ok(status)
}

#[tauri::command]
pub fn vault_unlock(
    password: String,
    remember: bool,
    app: AppHandle,
) -> VaultResult<VaultStatus> {
    let status = engine::global()?.unlock(&password, remember)?;
    emit_changed(&app);
    Ok(status)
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
pub fn vault_reveal(id: String, password: String) -> VaultResult<VaultReveal> {
    let value = engine::global()?.reveal(&id, &password)?;
    Ok(VaultReveal { value })
}

#[tauri::command]
pub fn vault_set(
    input: VaultSetInput,
    password: Option<String>,
    app: AppHandle,
) -> VaultResult<VaultEntryView> {
    let view = engine::global()?.set(input, password.as_deref())?;
    emit_changed(&app);
    Ok(view)
}

#[tauri::command]
pub fn vault_remove(
    id: String,
    password: Option<String>,
    app: AppHandle,
) -> VaultResult<()> {
    engine::global()?.remove(&id, password.as_deref())?;
    emit_changed(&app);
    Ok(())
}

#[tauri::command]
pub fn vault_change_password(
    old_password: String,
    new_password: String,
    remember: bool,
    app: AppHandle,
) -> VaultResult<VaultStatus> {
    let status = engine::global()?.change_password(&old_password, &new_password, remember)?;
    emit_changed(&app);
    Ok(status)
}

#[tauri::command]
pub fn vault_touch() -> VaultResult<()> {
    engine::global()?.touch();
    Ok(())
}

#[tauri::command]
pub fn vault_migration_status() -> VaultResult<VaultMigrationStatus> {
    Err(VaultError::not_implemented())
}

#[tauri::command]
pub fn vault_migrate(_app: AppHandle) -> VaultResult<VaultMigrationReport> {
    Err(VaultError::not_implemented())
}
