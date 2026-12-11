//! The child webviews behind the browser page's tabs.
//!
//! Every tab is one child webview of the main window, labelled
//! `browser-view-default-<tabId>` and sharing the `default` WebView2 profile.
//! Switching tabs hides the inactive ones instead of destroying them, so a
//! page keeps its state — and its login — while the user moves around.
//!
//! # Timeline
//!
//! A0 freezes the surface: these functions are stubs that answer
//! `browser-not-implemented`. B1 fills the bodies without changing a signature.
//! `clear_data` already returns what a caller can rely on (nothing was deleted,
//! a clear is pending); B3 fills its body.
//!
//! # Lock discipline
//!
//! The implementations must not hold [`super::BrowserState`] while calling into
//! the window system: `add_child` and a close both wait on the main thread, and
//! holding a lock across that call would stall every other browser command.

use tauri::AppHandle;

use super::{Bounds, ClearDataReport, Direction};

/// The answer of every operation B1 has yet to implement.
const NOT_IMPLEMENTED: &str = "browser-not-implemented";

/// Creates the tab's webview on its first real navigation.
///
/// A blank tab has no webview; the frontend calls this only once the user asks
/// for an address. `document` and `run` identify who opened it.
pub fn open(
    _app: &AppHandle,
    _document: &str,
    _run: &str,
    _tab_id: &str,
    _url: &str,
    _bounds: Bounds,
) -> Result<(), String> {
    Err(NOT_IMPLEMENTED.to_string())
}

/// Navigates an existing tab's webview through the navigation gate.
pub fn navigate(_app: &AppHandle, _tab_id: &str, _url: &str) -> Result<(), String> {
    Err(NOT_IMPLEMENTED.to_string())
}

/// Moves and resizes a tab's webview.
pub fn set_bounds(_app: &AppHandle, _tab_id: &str, _bounds: Bounds) -> Result<(), String> {
    Err(NOT_IMPLEMENTED.to_string())
}

/// Shows or hides a tab's webview; an inactive tab is hidden, not destroyed.
pub fn set_visible(_app: &AppHandle, _tab_id: &str, _visible: bool) -> Result<(), String> {
    Err(NOT_IMPLEMENTED.to_string())
}

/// Walks a tab's history back or forward.
pub fn history(_app: &AppHandle, _tab_id: &str, _direction: Direction) -> Result<(), String> {
    Err(NOT_IMPLEMENTED.to_string())
}

/// Reloads a tab's page.
pub fn reload(_app: &AppHandle, _tab_id: &str) -> Result<(), String> {
    Err(NOT_IMPLEMENTED.to_string())
}

/// Opens the tab's inspector, for development builds.
pub fn devtools(_app: &AppHandle, _tab_id: &str) -> Result<(), String> {
    Err(NOT_IMPLEMENTED.to_string())
}

/// The address a tab's webview is on right now, for the address bar's poll.
pub fn current_url(_app: &AppHandle, _tab_id: &str) -> Result<String, String> {
    Err(NOT_IMPLEMENTED.to_string())
}

/// Closes one tab's webview.
pub fn close(_app: &AppHandle, _tab_id: &str) -> Result<(), String> {
    Err(NOT_IMPLEMENTED.to_string())
}

/// Closes every tab webview opened by `document`.
pub fn close_all(_app: &AppHandle, _document: &str) -> Result<(), String> {
    Err(NOT_IMPLEMENTED.to_string())
}

/// Requests a browsing-data clear.
///
/// B3 fills the body: it asks every live webview to clear its profile data and
/// only removes the profile directory when no webview is left. The report is
/// deliberately honest — a clear is asynchronous, so it never claims the data
/// is gone.
pub fn clear_data(_app: &AppHandle) -> Result<ClearDataReport, String> {
    Ok(ClearDataReport {
        requested: false,
        pending: true,
        removed_directory: false,
    })
}
