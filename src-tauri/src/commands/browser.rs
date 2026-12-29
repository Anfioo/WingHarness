//! The browser page's command surface.
//!
//! Twenty-four commands, all thin: each one validates its arguments only where
//! the webview API requires it, then calls the module that owns the work. They
//! are all `async` and run the module call on a blocking thread — on Windows a
//! webview operation has to reach the main thread, and that wait would deadlock
//! a synchronous command (`WebviewBuilder::new`, wry#583).
//!
//! `browser_links_save`, `browser_links_remove`, `browser_apps_save` and
//! `browser_apps_remove` emit an event after a successful write, because the
//! sidebar and the page are separate components that both draw the same data.
//! The credential writes announce `browser:credentials-changed` for the same
//! reason, and `vault:changed` so the vault window reloads its list. The other
//! commands are plain request/response.

use tauri::{AppHandle, Emitter};

use crate::browser::apps::{self, AppsView, LocalApp};
use crate::browser::credentials::{
    self, BrowserCredentialInput, BrowserCredentialView, CsvImportReport,
};
use crate::browser::links::{self as link_store, Link, LinksFile};
use crate::browser::webview;
use crate::browser::{Bounds, ClearDataReport, Direction};

/// Emitted after a bookmark write, with `{ links: Link[] }`.
pub const BROWSER_LINKS_CHANGED: &str = "browser:links-changed";

/// Emitted after a local-app write, with `{ apps: AppView[] }`.
pub const BROWSER_APPS_CHANGED: &str = "browser:apps-changed";

/// Emitted after a credential write, with `{ origins: string[] }`.
pub const BROWSER_CREDENTIALS_CHANGED: &str = "browser:credentials-changed";

/// Runs one webview operation off the main thread.
async fn off_thread<F>(work: F) -> Result<(), String>
where
    F: FnOnce() -> Result<(), String> + Send + 'static,
{
    tauri::async_runtime::spawn_blocking(work)
        .await
        .map_err(|error| format!("Browser task failed: {error}"))?
}

/// Runs one value-returning operation off the main thread.
///
/// The plugin browser's `off_thread` only returns `()`, but the store commands
/// hand back a DTO; this keeps that shape without touching the other module.
async fn off_thread_t<T, F>(work: F) -> Result<T, String>
where
    T: Send + 'static,
    F: FnOnce() -> Result<T, String> + Send + 'static,
{
    tauri::async_runtime::spawn_blocking(work)
        .await
        .map_err(|error| format!("Browser task failed: {error}"))?
}

/// Creates a tab's webview on its first real navigation.
#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn browser_open(
    app: AppHandle,
    window: String,
    document: String,
    run: String,
    tab_id: String,
    url: String,
    bounds: Bounds,
) -> Result<(), String> {
    off_thread(move || webview::open(&app, &window, &document, &run, &tab_id, &url, bounds)).await
}

/// Navigates a tab to another address.
#[tauri::command]
pub async fn browser_navigate(app: AppHandle, tab_id: String, url: String) -> Result<(), String> {
    off_thread(move || webview::navigate(&app, &tab_id, &url)).await
}

/// Moves and resizes a tab's webview onto the caller's placeholder.
#[tauri::command]
pub async fn browser_set_bounds(
    app: AppHandle,
    tab_id: String,
    bounds: Bounds,
) -> Result<(), String> {
    off_thread(move || webview::set_bounds(&app, &tab_id, bounds)).await
}

/// Shows or hides a tab's webview.
#[tauri::command]
pub async fn browser_set_visible(
    app: AppHandle,
    tab_id: String,
    visible: bool,
) -> Result<(), String> {
    off_thread(move || webview::set_visible(&app, &tab_id, visible)).await
}

/// Walks a tab back through its history.
#[tauri::command]
pub async fn browser_back(app: AppHandle, tab_id: String) -> Result<(), String> {
    off_thread(move || webview::history(&app, &tab_id, Direction::Back)).await
}

/// Walks a tab forward through its history.
#[tauri::command]
pub async fn browser_forward(app: AppHandle, tab_id: String) -> Result<(), String> {
    off_thread(move || webview::history(&app, &tab_id, Direction::Forward)).await
}

/// Reloads a tab's page.
#[tauri::command]
pub async fn browser_reload(app: AppHandle, tab_id: String) -> Result<(), String> {
    off_thread(move || webview::reload(&app, &tab_id)).await
}

/// Opens a tab's inspector.
#[tauri::command]
pub async fn browser_devtools(app: AppHandle, tab_id: String) -> Result<(), String> {
    off_thread(move || webview::devtools(&app, &tab_id)).await
}

/// The address a tab is on right now, polled by the address bar.
#[tauri::command]
pub async fn browser_current_url(app: AppHandle, tab_id: String) -> Result<String, String> {
    off_thread_t(move || webview::current_url(&app, &tab_id)).await
}

/// Closes one tab's webview.
#[tauri::command]
pub async fn browser_close(app: AppHandle, tab_id: String) -> Result<(), String> {
    off_thread(move || webview::close(&app, &tab_id)).await
}

/// Closes every tab webview opened by the calling document.
#[tauri::command]
pub async fn browser_close_all(app: AppHandle, document: String) -> Result<(), String> {
    off_thread(move || webview::close_all(&app, &document)).await
}

/// Requests a browsing-data clear; the report never claims the data is gone.
#[tauri::command]
pub async fn browser_clear_data(app: AppHandle) -> Result<ClearDataReport, String> {
    off_thread_t(move || webview::clear_data(&app)).await
}

/// The saved bookmarks.
#[tauri::command]
pub async fn browser_links_list() -> Result<LinksFile, String> {
    off_thread_t(link_store::load).await
}

/// Replaces the saved bookmarks, then announces the new list.
#[tauri::command]
pub async fn browser_links_save(app: AppHandle, links: Vec<Link>) -> Result<LinksFile, String> {
    let saved = off_thread_t(move || link_store::save(links)).await?;
    let _ = app.emit(
        BROWSER_LINKS_CHANGED,
        serde_json::json!({ "links": &saved.links }),
    );
    Ok(saved)
}

/// Removes one bookmark, then announces the new list.
#[tauri::command]
pub async fn browser_links_remove(app: AppHandle, id: String) -> Result<LinksFile, String> {
    let saved = off_thread_t(move || link_store::remove(&id)).await?;
    let _ = app.emit(
        BROWSER_LINKS_CHANGED,
        serde_json::json!({ "links": &saved.links }),
    );
    Ok(saved)
}

/// The saved local apps, each with its `available` flag.
#[tauri::command]
pub async fn browser_apps_list() -> Result<AppsView, String> {
    off_thread_t(apps::load).await
}

/// Adds or updates one local app, then announces the new list.
#[tauri::command]
pub async fn browser_apps_save(handle: AppHandle, app: LocalApp) -> Result<AppsView, String> {
    let saved = off_thread_t(move || apps::save(app)).await?;
    let _ = handle.emit(
        BROWSER_APPS_CHANGED,
        serde_json::json!({ "apps": &saved.apps }),
    );
    Ok(saved)
}

/// Removes one local app, then announces the new list.
#[tauri::command]
pub async fn browser_apps_remove(app: AppHandle, id: String) -> Result<AppsView, String> {
    let saved = off_thread_t(move || apps::remove(&id)).await?;
    let _ = app.emit(
        BROWSER_APPS_CHANGED,
        serde_json::json!({ "apps": &saved.apps }),
    );
    Ok(saved)
}

/// Starts one local app.
#[tauri::command]
pub async fn browser_apps_launch(id: String) -> Result<(), String> {
    off_thread(move || apps::launch(&id)).await
}

/// The accounts saved for one origin.
#[tauri::command]
pub async fn browser_credentials_list(
    origin: String,
) -> Result<Vec<BrowserCredentialView>, String> {
    off_thread_t(move || credentials::list(&origin)).await
}

/// Creates or updates one website credential, then announces its origin.
#[tauri::command]
pub async fn browser_credential_save(
    app: AppHandle,
    input: BrowserCredentialInput,
) -> Result<BrowserCredentialView, String> {
    let view = off_thread_t(move || credentials::save(input)).await?;
    let _ = app.emit(
        BROWSER_CREDENTIALS_CHANGED,
        serde_json::json!({ "origins": [&view.origin] }),
    );
    let _ = app.emit("vault:changed", serde_json::json!({}));
    Ok(view)
}

/// Removes one website credential, then announces the change.
#[tauri::command]
pub async fn browser_credential_remove(app: AppHandle, id: String) -> Result<(), String> {
    let origin = off_thread_t(move || {
        let origin = credentials::origin_for_id(&id)?;
        credentials::remove(&id)?;
        Ok(origin)
    })
    .await?;
    let _ = app.emit(
        BROWSER_CREDENTIALS_CHANGED,
        serde_json::json!({ "origins": [origin] }),
    );
    let _ = app.emit("vault:changed", serde_json::json!({}));
    Ok(())
}

/// Fills a tab's login form from one saved account.
#[tauri::command]
pub async fn browser_credential_fill(
    app: AppHandle,
    tab_id: String,
    credential_id: String,
) -> Result<(), String> {
    off_thread(move || credentials::fill(&app, &tab_id, &credential_id)).await
}

/// Imports website credentials from a browser CSV export.
#[tauri::command]
pub async fn browser_credentials_import_csv(
    app: AppHandle,
    path: String,
) -> Result<CsvImportReport, String> {
    let (report, origins) =
        off_thread_t(move || credentials::import_csv_with_origins(std::path::Path::new(&path)))
            .await?;
    let _ = app.emit(
        BROWSER_CREDENTIALS_CHANGED,
        serde_json::json!({ "origins": origins }),
    );
    let _ = app.emit("vault:changed", serde_json::json!({}));
    Ok(report)
}
