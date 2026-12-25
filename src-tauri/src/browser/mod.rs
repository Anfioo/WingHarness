//! The browser page's own webviews: one child webview per tab, plus the JSON
//! stores behind its bookmarks and local-app shortcuts.
//!
//! # The isolation layers
//!
//! A browser tab shows an arbitrary http(s) site, which is untrusted content
//! running inside this app. The layers that keep it harmless:
//!
//! 1. **The app declares its own ACL manifest** (`build.rs`). Without one Tauri
//!    skips access control for application commands entirely, for any origin.
//!    With it, `resolve_access` compares the caller's origin first: a page
//!    served from a remote site is `Origin::Remote`, and every capability here is
//!    Local-only, so nothing matches.
//! 2. **The navigation gate** ([`nav::is_allowed`]) allows only `http` and
//!    `https`, and refuses this app's own origin (`tauri.localhost` and its
//!    subdomains) — reaching it is how a remote page would turn Local and
//!    inherit the main window's commands. It runs on the first load and on every
//!    later navigation.
//! 3. **Tab webviews are not Tauri webviews.** They are built directly on wry
//!    ([`webview`]), so Tauri never injects its IPC bootstrap into them: the
//!    page has no `__TAURI_INTERNALS__`, no `isTauri` and no command surface at
//!    all. This also keeps sites that detect Tauri — themselves desktop apps
//!    with a web build — on their web transport instead of calling commands
//!    that would answer "not allowed". The `browser-view-*` label family stays
//!    absent from `capabilities/default.json`, because no Tauri webview carries
//!    it.
//!
//! # Storage
//!
//! Bookmarks and local apps are plain JSON under `<data dir>/browser/`; the
//! WebView2 profile itself lives under `<data dir>/browser-webview/default/` so
//! a browser session is reproducible and moves with the data directory. That
//! profile is deliberately **not** part of backups.
//!
//! # State
//!
//! [`BrowserState`] holds one entry per open tab. The map is the only thing the
//! module keeps in app state; the webviews themselves live in main-thread
//! storage owned by [`webview`], and creating, closing and resizing them happens
//! off the state lock (see the implementations in [`webview`]).

use std::collections::HashMap;
use std::sync::{Mutex, OnceLock};

use tauri::{AppHandle, Manager};

pub mod apps;
pub mod credentials;
pub mod links;
pub mod nav;
pub mod webview;

/// The WebView2 profile every browser tab uses. One profile for all tabs is
/// what makes a login shared between tabs and preserved across restarts.
pub const PROFILE: &str = "default";

/// Every open tab, keyed by tab id.
///
/// Holds bookkeeping only. The webview operations themselves run off the
/// lock so a slow main-thread round trip never blocks another command.
#[derive(Default)]
pub struct BrowserState {
    pub tabs: Mutex<HashMap<String, TabState>>,
}

/// What the backend remembers about one tab.
#[derive(Clone, Debug)]
pub struct TabState {
    /// The page load (`document`) that opened this tab.
    pub document: String,
    /// The effect run inside that document that opened it.
    pub run: String,
    /// `false` while the tab is still a blank page with no webview: a tab is
    /// only created on its first real navigation.
    pub loaded: bool,
}

/// Where the webview sits, in logical pixels relative to the window's client
/// area — the units CSS uses, so a measured `getBoundingClientRect()` can be
/// passed straight through.
#[derive(Clone, Copy, Debug, serde::Deserialize)]
pub struct Bounds {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

/// Which way to walk the history.
#[derive(Clone, Copy, Debug, serde::Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum Direction {
    Back,
    Forward,
}

/// What `browser_clear_data` could do, and what it did not promise.
///
/// Clearing is asynchronous, so a truthful report separates "the request was
/// made" from "the data is gone". The UI must not claim the latter.
#[derive(Clone, Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ClearDataReport {
    pub requested: bool,
    pub pending: bool,
    pub removed_directory: bool,
}

/// A structured failure, serialized into the `Err` string of a command.
///
/// `code` is one of `not-found`, `invalid-input`, `blocked-navigation`,
/// `unsupported-version`, `app-missing`, `spawn-failed`, `webview-unavailable`,
/// `vault-locked`, `origin-mismatch` or `internal`. `message` is an English
/// fallback; `detail` is for logs and is never rendered as-is.
#[derive(Clone, Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BrowserError {
    pub code: String,
    pub message: String,
    pub detail: Option<String>,
}

/// Serializes creating and destroying tab webviews.
///
/// The frontend can ask to open and close the same tab in the same breath —
/// React re-running an effect does exactly that — and both calls are
/// asynchronous, so without this they interleave: the second open looks up the
/// tab before the first has registered it, then fails to create it because by
/// then it exists. The tab is fine; the answer was not. One lock for all tabs is
/// enough, because these calls are rare and each is quick.
pub(crate) fn ops_lock() -> &'static Mutex<()> {
    static OPS: OnceLock<Mutex<()>> = OnceLock::new();
    OPS.get_or_init(|| Mutex::new(()))
}

/// Records `state` as the tab's bookkeeping entry.
///
/// Overwrites any previous entry: when a tab is reused across a navigation or a
/// remount, the document now showing it is the one that owns it.
pub(crate) fn insert_tab(app: &AppHandle, tab_id: &str, state: TabState) {
    if let Ok(mut tabs) = app.state::<BrowserState>().tabs.lock() {
        tabs.insert(tab_id.to_string(), state);
    }
}

/// Drops the tab's bookkeeping entry, if there is one.
pub(crate) fn forget_tab(app: &AppHandle, tab_id: &str) {
    if let Ok(mut tabs) = app.state::<BrowserState>().tabs.lock() {
        tabs.remove(tab_id);
    }
}

/// The tab's bookkeeping entry, or `None` when the tab is unknown.
///
/// A poisoned lock is read as an empty table rather than a panic, matching the
/// plugin page's registry.
pub(crate) fn tab_state(app: &AppHandle, tab_id: &str) -> Option<TabState> {
    app.state::<BrowserState>()
        .tabs
        .lock()
        .ok()
        .and_then(|tabs| tabs.get(tab_id).cloned())
}

/// The tabs `document` opened.
pub(crate) fn tabs_owned_by(app: &AppHandle, document: &str) -> Vec<String> {
    app.state::<BrowserState>()
        .tabs
        .lock()
        .map(|tabs| {
            tabs.iter()
                .filter(|(_, tab)| tab.document == document)
                .map(|(tab_id, _)| tab_id.clone())
                .collect()
        })
        .unwrap_or_default()
}

/// Whether `tab_id` belongs to `document`.
pub(crate) fn is_owned_by_document(app: &AppHandle, tab_id: &str, document: &str) -> bool {
    tab_state(app, tab_id)
        .map(|tab| tab.document == document)
        .unwrap_or(false)
}

/// Closes every tab webview the previous document left behind, except `keep`.
///
/// Run as a new document opens one of its tabs. Within one window there is only
/// ever one live browser document, so any tab owned by a different document —
/// or by none at all, a leftover — belongs to the page that was just replaced
/// and is safe to remove. Doing it on the way in, rather than only on the way
/// out, is what makes a stale tab impossible: by the time the new document shows
/// anything, the old document's webviews are gone, whether or not its own
/// `pagehide` cleanup ran.
///
/// This matters because a child webview belongs to the window, not to the page
/// that asked for it: navigating away or reloading the frontend does not make it
/// disappear on its own.
pub(crate) fn sweep_other_documents(app: &AppHandle, document: &str, keep: &str) {
    // Tabs this table knows about, opened by another document.
    let foreign: Vec<String> = app
        .state::<BrowserState>()
        .tabs
        .lock()
        .map(|tabs| {
            tabs.iter()
                .filter(|(tab_id, tab)| tab_id.as_str() != keep && tab.document != document)
                .map(|(tab_id, _)| tab_id.clone())
                .collect()
        })
        .unwrap_or_default();

    for tab_id in foreign {
        let _ = webview::close_view(app, &tab_id);
        forget_tab(app, &tab_id);
    }

    // Webviews of this module that no tab claims at all: leftovers from a page
    // load that never registered them. This window's live document owns every
    // tab it opened, so anything unregistered here can be swept.
    for tab_id in webview::live_tab_ids(app).unwrap_or_default() {
        if tab_id != keep && tab_state(app, &tab_id).is_none() {
            let _ = webview::close_view(app, &tab_id);
        }
    }
}
