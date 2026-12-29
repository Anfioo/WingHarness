//! The child webviews behind the browser page's tabs.
//!
//! Every tab is one wry child webview of its calling window (the main window's
//! browser page or the server manager's tunneled browser), keyed by its tab id
//! and sharing the `default` WebView2 profile. Switching tabs hides the inactive
//! ones instead of destroying them, so a page keeps its state — and its login —
//! while the user moves around.
//!
//! # Why wry and not a Tauri webview
//!
//! Tauri injects its IPC bootstrap (`window.__TAURI_INTERNALS__` and `isTauri`)
//! into every webview it creates, child webviews included, and defines those
//! globals non-configurably, so an initialization script cannot remove them. A
//! site that is itself a Tauri app sees them, takes itself for its desktop
//! build and calls commands this app does not have — `https://dbx.anfioo.com`
//! is one — and its startup fails on the ACL refusal. A browser tab has no use
//! for Tauri's IPC at all, so the tab webview is built directly on wry: the page
//! gets a plain browser environment with no Tauri globals and no IPC surface,
//! which is stronger isolation than the ACL alone would give.
//!
//! # Threading
//!
//! A wry `WebView` is a window-system object: it must be created, driven and
//! destroyed on the main thread — the thread that owns the window. The browser
//! commands arrive on blocking threads, so every operation posts a closure to
//! the event loop with `AppHandle::run_on_main_thread` and waits for its answer.
//! The views live in main-thread thread-local storage and never cross a thread;
//! the entry we hand back is an `Rc` used only inside the closure.
//!
//! # Lock discipline
//!
//! The implementations must not hold [`super::BrowserState`] while calling into
//! the window system: the main thread may need the state table while an
//! operation is in flight. [`super::ops_lock`] is the narrower lock that
//! serializes creating and destroying tabs; reading or writing the state table
//! is a brief separate critical section.

use std::cell::RefCell;
use std::collections::HashMap;
use std::rc::Rc;
use std::sync::mpsc;

use tauri::{AppHandle, Manager};
use url::Url;
use wry::WebViewBuilder;

use super::nav::{self, NavError};
use super::{
    forget_tab, insert_tab, is_owned_by_document, ops_lock, sweep_other_documents, tabs_owned_by,
    Bounds, BrowserError, ClearDataReport, Direction, TabState, PROFILE,
};

/// One live tab webview and the window whose client area holds it.
struct ViewEntry {
    view: Rc<wry::WebView>,
    window: String,
}

thread_local! {
    /// Live tab webviews, keyed by tab id. Only the main thread touches this.
    static VIEWS: RefCell<HashMap<String, ViewEntry>> = RefCell::new(HashMap::new());

    /// The WebView2 profile shared by every tab. It has to outlive the webviews
    /// built from it, so it stays on the main thread for as long as the app.
    static CONTEXT: RefCell<Option<wry::WebContext>> = RefCell::new(None);
}

/// A structured failure, serialized into a command's `Err` string.
///
/// The frontend's `isBrowserError` parses this string and reads `code`, so a
/// bare string would degrade every failure to the generic fallback text.
fn error(code: &str, message: impl Into<String>) -> String {
    let message = message.into();
    serde_json::to_string(&BrowserError {
        code: code.to_string(),
        message: message.clone(),
        detail: None,
    })
    .unwrap_or(message)
}

/// Maps a navigation-gate refusal onto the public error codes.
fn gate_error(reason: NavError) -> String {
    match reason {
        NavError::NotHttp | NavError::AppOrigin => error(
            "blocked-navigation",
            "Only ordinary web addresses can be opened in a browser tab.",
        ),
        NavError::Unparsable => error("invalid-input", "The address is not a valid URL."),
    }
}

/// The failure for a tab that has no webview yet.
///
/// A blank tab legitimately has no webview (it is created on first navigation),
/// so the callers that must tolerate that check first instead of using this.
fn missing_view(tab_id: &str) -> String {
    error("not-found", format!("The tab '{tab_id}' has no webview."))
}

/// Runs `work` on the main thread and waits for its answer.
///
/// Every wry call has to happen on the thread that owns the window; the browser
/// commands arrive on blocking threads, so this is the bridge. The commands are
/// always dispatched off the main thread (see `commands/browser.rs`), so the
/// wait cannot deadlock against the call itself.
fn on_main_thread<T: Send + 'static>(
    app: &AppHandle,
    work: impl FnOnce() -> T + Send + 'static,
) -> Result<T, String> {
    let (tx, rx) = mpsc::channel();
    app.run_on_main_thread(move || {
        let _ = tx.send(work());
    })
    .map_err(|cause| {
        error(
            "internal",
            format!("Failed to reach the main thread: {cause}"),
        )
    })?;
    rx.recv().map_err(|_| {
        error(
            "internal",
            "The main thread stopped before the browser task ran.",
        )
    })
}

/// Runs `work` with the tab's webview on the main thread; `None` when the tab
/// has no webview (a blank tab).
fn with_existing_view<T: Send + 'static>(
    app: &AppHandle,
    tab_id: &str,
    work: impl FnOnce(&wry::WebView) -> Result<T, String> + Send + 'static,
) -> Result<Option<T>, String> {
    let tab = tab_id.to_string();
    on_main_thread(app, move || {
        let Some(view) =
            VIEWS.with(|views| views.borrow().get(&tab).map(|entry| entry.view.clone()))
        else {
            return Ok(None);
        };
        work(&view).map(Some)
    })?
}

/// Runs `work` with the tab's webview on the main thread; a tab without one is
/// a `not-found` error.
fn with_view<T: Send + 'static>(
    app: &AppHandle,
    tab_id: &str,
    work: impl FnOnce(&wry::WebView) -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    with_existing_view(app, tab_id, work)?.ok_or_else(|| missing_view(tab_id))
}

/// Whether the tab has a live webview, answered on the main thread.
fn has_view(app: &AppHandle, tab_id: &str) -> Result<bool, String> {
    Ok(with_existing_view(app, tab_id, |_| Ok(()))?.is_some())
}

/// The tab webview's rectangle, in logical pixels relative to the window's
/// client area — the units a measured `getBoundingClientRect()` is in.
fn wry_rect(bounds: Bounds) -> wry::Rect {
    wry::Rect {
        position: wry::dpi::LogicalPosition::new(bounds.x, bounds.y).into(),
        size: wry::dpi::LogicalSize::new(bounds.width.max(1.0), bounds.height.max(1.0)).into(),
    }
}

#[cfg(windows)]
fn wry_theme(theme: tauri::Theme) -> wry::Theme {
    match theme {
        tauri::Theme::Dark => wry::Theme::Dark,
        _ => wry::Theme::Light,
    }
}

/// Creates the tab's webview on its first real navigation.
///
/// A blank tab has no webview; the frontend calls this only once the user asks
/// for an address. `document` and `run` identify who opened it.
///
/// Reuses the webview when one is already open under the tab, so pressing
/// around the UI never stacks duplicates. Creating and destroying run under
/// [`super::ops_lock`] and sweep the previous document's webviews first, so the
/// tab found below is genuinely this document's.
#[allow(clippy::too_many_arguments)]
pub fn open(
    app: &AppHandle,
    window: &str,
    document: &str,
    run: &str,
    tab_id: &str,
    url: &str,
    bounds: Bounds,
) -> Result<(), String> {
    let allowed = nav::is_allowed(url).map_err(gate_error)?;

    let _guard = ops_lock()
        .lock()
        .map_err(|_| error("internal", "The browser lock is poisoned."))?;

    let state = TabState {
        window: window.to_string(),
        document: document.to_string(),
        run: run.to_string(),
        loaded: true,
    };

    // A webview under this tab may belong to the document that was just
    // replaced. Sweeping first clears every tab this window holds that this
    // document did not open — the reused tab excepted — so what is found below
    // is ours.
    sweep_other_documents(app, window, document, tab_id);

    if has_view(app, tab_id)? {
        insert_tab(app, tab_id, state);
        set_bounds(app, tab_id, bounds)?;
        return set_visible(app, tab_id, true);
    }

    let target = Url::parse(&allowed).map_err(|_| gate_error(NavError::Unparsable))?;

    let window_handle = app.get_window(window).ok_or_else(|| {
        error(
            "webview-unavailable",
            "The browser window is not available.",
        )
    })?;
    // `theme()` is a blocking getter, so it has to be read here on the calling
    // thread rather than inside the main-thread closure.
    #[cfg(windows)]
    let theme = window_handle
        .theme()
        .map(wry_theme)
        .unwrap_or(wry::Theme::Light);
    drop(window_handle);

    // Every tab shares one profile, which is what makes a login shared between
    // tabs. Passing it explicitly keeps the browser's cookies and storage
    // inside the configurable data directory instead of the app's default one.
    // wry leaves creating the directory to its caller.
    let data_directory = crate::config::dir().join("browser-webview").join(PROFILE);
    std::fs::create_dir_all(&data_directory).map_err(|cause| {
        eprintln!("browser: could not create the profile directory: {cause}");
        error(
            "webview-unavailable",
            "The browser profile directory could not be created.",
        )
    })?;

    // Owned, because the closure is `'static`.
    let tab = tab_id.to_string();
    let log_tab = tab_id.to_string();
    let target = target.to_string();
    let window_label = window.to_string();
    let app_for_build = app.clone();

    on_main_thread(app, move || -> Result<(), String> {
        let window = app_for_build.get_window(&window_label).ok_or_else(|| {
            error(
                "webview-unavailable",
                "The browser window is not available.",
            )
        })?;

        CONTEXT.with(|slot| -> Result<(), String> {
            let mut slot = slot.borrow_mut();
            if slot.is_none() {
                *slot = Some(wry::WebContext::new(Some(data_directory.clone())));
            }
            let context = slot.as_mut().expect("the context was just created");

            // The gate runs again on every later navigation, so a page cannot
            // navigate itself to the app's own origin and inherit the main
            // window's command access. Only the host is logged: the query may
            // carry private values.
            let on_navigation = move |next: String| match nav::is_allowed(&next) {
                Ok(_) => true,
                Err(_) => {
                    let (scheme, host) = Url::parse(&next)
                        .map(|parsed| {
                            (
                                parsed.scheme().to_string(),
                                parsed.host_str().unwrap_or("(no host)").to_string(),
                            )
                        })
                        .unwrap_or_else(|_| ("(unparsable)".to_string(), "(no host)".to_string()));
                    eprintln!("browser: blocked navigation for tab {log_tab} to {scheme}://{host}");
                    false
                }
            };

            #[allow(unused_mut)]
            let mut builder = WebViewBuilder::new_with_web_context(context)
                .with_url(target.as_str())
                .with_bounds(wry_rect(bounds))
                .with_visible(true)
                .with_navigation_handler(on_navigation);

            #[cfg(any(debug_assertions, feature = "devtools"))]
            {
                builder = builder.with_devtools(true);
            }

            #[cfg(windows)]
            {
                use wry::WebViewBuilderExtWindows;
                builder = builder.with_theme(theme);
            }

            let view = builder.build_as_child(&window).map_err(|cause| {
                eprintln!("browser: failed to open a webview for tab {tab}: {cause}");
                error(
                    "webview-unavailable",
                    format!("Failed to open the tab webview: {cause}"),
                )
            })?;

            VIEWS.with(|views| {
                views.borrow_mut().insert(
                    tab.clone(),
                    ViewEntry {
                        view: Rc::new(view),
                        window: window_label.clone(),
                    },
                );
            });
            Ok(())
        })
    })??;

    insert_tab(app, tab_id, state);
    Ok(())
}

/// Navigates an existing tab's webview through the navigation gate.
///
/// The webview must already exist: the first load is [`open`]'s job, so this
/// never creates one.
pub fn navigate(app: &AppHandle, tab_id: &str, url: &str) -> Result<(), String> {
    let allowed = nav::is_allowed(url).map_err(gate_error)?;
    let target = Url::parse(&allowed).map_err(|_| gate_error(NavError::Unparsable))?;
    let address = target.to_string();

    with_view(app, tab_id, move |view| {
        view.load_url(&address)
            .map_err(|cause| error("internal", format!("Failed to navigate the tab: {cause}")))
    })
}

/// Moves and resizes a tab's webview.
///
/// A blank tab has no webview; the frontend still syncs every tab's bounds, so a
/// missing webview is not an error.
pub fn set_bounds(app: &AppHandle, tab_id: &str, bounds: Bounds) -> Result<(), String> {
    with_existing_view(app, tab_id, move |view| {
        view.set_bounds(wry_rect(bounds)).map_err(|cause| {
            error(
                "internal",
                format!("Failed to move or resize the tab webview: {cause}"),
            )
        })
    })?;
    Ok(())
}

/// Shows or hides a tab's webview; an inactive tab is hidden, not destroyed.
///
/// Needed because the webview is an OS-level view: CSS cannot hide it, so an
/// inactive tab has to say so explicitly. Switching tabs calls this for every
/// tab, including blank ones with no webview, so a missing webview is not an
/// error.
pub fn set_visible(app: &AppHandle, tab_id: &str, visible: bool) -> Result<(), String> {
    with_existing_view(app, tab_id, move |view| {
        view.set_visible(visible).map_err(|cause| {
            error(
                "internal",
                format!("Failed to show or hide the tab: {cause}"),
            )
        })
    })?;
    Ok(())
}

/// Walks a tab's history back or forward.
///
/// Done with `eval` rather than a browser history API: `history` belongs to the
/// page, and a site's client-side router is what actually handles the move.
pub fn history(app: &AppHandle, tab_id: &str, direction: Direction) -> Result<(), String> {
    let script = match direction {
        Direction::Back => "history.back()",
        Direction::Forward => "history.forward()",
    };
    with_view(app, tab_id, move |view| {
        view.evaluate_script(script).map_err(|cause| {
            error(
                "internal",
                format!("Failed to move through the history: {cause}"),
            )
        })
    })
}

/// Reloads a tab's page.
pub fn reload(app: &AppHandle, tab_id: &str) -> Result<(), String> {
    with_view(app, tab_id, |view| {
        view.reload()
            .map_err(|cause| error("internal", format!("Failed to reload the tab: {cause}")))
    })
}

/// Opens the tab's inspector, for development builds.
///
/// The page is an OS-level view, so the inspector's *Application* panel is the
/// only place its cookies and storage are visible. A release build has to be
/// made with the `devtools` feature; without it the command still answers, with
/// the reason.
#[cfg(any(debug_assertions, feature = "devtools"))]
pub fn devtools(app: &AppHandle, tab_id: &str) -> Result<(), String> {
    with_view(app, tab_id, |view| {
        view.open_devtools();
        Ok(())
    })
}

/// See the other [`devtools`]: a build without the inspector answers the same
/// call with the reason it cannot comply.
#[cfg(not(any(debug_assertions, feature = "devtools")))]
pub fn devtools(_app: &AppHandle, _tab_id: &str) -> Result<(), String> {
    Err(error(
        "webview-unavailable",
        "DevTools are not available in this build.",
    ))
}

/// The address a tab's webview is on right now, for the address bar's poll and
/// the credential fill's origin check.
///
/// Read by polling rather than pushed: a client-side route change is not a
/// navigation the host is told about, but it does change the document's
/// address, which is what this returns. There is no change log here — the
/// browser page polls every 400 ms and does not need one.
pub fn current_url(app: &AppHandle, tab_id: &str) -> Result<String, String> {
    with_view(app, tab_id, |view| {
        view.url().map_err(|cause| {
            error(
                "internal",
                format!("Failed to read the tab address: {cause}"),
            )
        })
    })
}

/// Evaluates `script` in the tab's page, for the credential fill.
///
/// Kept alongside the other view operations so the caller never needs a handle
/// to the view itself — a wry webview must not leave the main thread.
pub(crate) fn evaluate_script(app: &AppHandle, tab_id: &str, script: &str) -> Result<(), String> {
    let script = script.to_string();
    with_view(app, tab_id, move |view| {
        view.evaluate_script(&script).map_err(|cause| {
            error(
                "internal",
                format!("Failed to evaluate the script: {cause}"),
            )
        })
    })
}

/// Removes the tab's webview on the main thread, dropping it there.
///
/// A blank tab has no webview, so that case is a no-op.
pub(crate) fn close_view(app: &AppHandle, tab_id: &str) -> Result<(), String> {
    let tab = tab_id.to_string();
    on_main_thread(app, move || {
        let removed = VIEWS.with(|views| views.borrow_mut().remove(&tab));
        drop(removed);
    })
}

/// The tab ids whose webviews are alive right now, optionally only in one window.
pub(crate) fn live_tab_ids(app: &AppHandle, window: Option<&str>) -> Result<Vec<String>, String> {
    let window = window.map(str::to_string);
    on_main_thread(app, move || {
        VIEWS.with(|views| {
            views
                .borrow()
                .iter()
                .filter(|(_, entry)| match window.as_deref() {
                    Some(label) => entry.window == label,
                    None => true,
                })
                .map(|(id, _)| id.clone())
                .collect()
        })
    })
}

/// Closes one tab's webview.
///
/// Deliberately simpler than `plugins::browser::close`: there is no
/// document/run ownership comparison, because a browser tab is managed by the
/// page itself. Closing means the user closed the tab — whoever asks, the tab
/// goes. A blank tab has no webview, so the close is a no-op.
pub fn close(app: &AppHandle, tab_id: &str) -> Result<(), String> {
    let _guard = ops_lock()
        .lock()
        .map_err(|_| error("internal", "The browser lock is poisoned."))?;

    forget_tab(app, tab_id);
    close_view(app, tab_id)
}

/// Closes every tab webview opened by `document`.
///
/// Called when the browser page is left or reloaded. A child webview outlives
/// the frontend that created it, so this is the only thing standing between
/// "switched to another page in the sidebar" and "a site is still painted over
/// it". Only this document's tabs are touched.
pub fn close_all(app: &AppHandle, document: &str) -> Result<(), String> {
    for tab_id in tabs_owned_by(app, document) {
        let _guard = ops_lock()
            .lock()
            .map_err(|_| error("internal", "The browser lock is poisoned."))?;
        // Re-checked under the lock, because the list was collected before it:
        // an `open` may have claimed this tab in between, handing it to another
        // document.
        if !is_owned_by_document(app, &tab_id, document) {
            continue;
        }
        forget_tab(app, &tab_id);
        let _ = close_view(app, &tab_id);
    }
    Ok(())
}

/// Drops every tab webview and tab entry.
///
/// Runs on the main thread, from the main window's `Destroyed` event and the
/// app's exit path. A raw wry webview is a child of the window's HWND and its
/// window dies with the parent, so the handles must not outlive it; dropping
/// them here also keeps a rebuilt window from finding stale entries.
pub(crate) fn drop_all_views(app: &AppHandle) {
    if let Some(state) = app.try_state::<super::BrowserState>() {
        if let Ok(mut tabs) = state.tabs.lock() {
            tabs.clear();
        }
    }

    let removed: Vec<ViewEntry> = VIEWS.with(|views| {
        let mut views = views.borrow_mut();
        let ids: Vec<String> = views.keys().cloned().collect();
        ids.into_iter().filter_map(|id| views.remove(&id)).collect()
    });
    drop(removed);
}

/// Drops the tab webviews that belong to one destroyed window, and their tab
/// entries. Called on the main thread from that window's `Destroyed` event.
pub(crate) fn drop_window_views(app: &AppHandle, window_label: &str) {
    if let Some(state) = app.try_state::<super::BrowserState>() {
        if let Ok(mut tabs) = state.tabs.lock() {
            tabs.retain(|_, tab| tab.window != window_label);
        }
    }
    let removed: Vec<ViewEntry> = VIEWS.with(|views| {
        let mut views = views.borrow_mut();
        let ids: Vec<String> = views
            .iter()
            .filter(|(_, entry)| entry.window == window_label)
            .map(|(id, _)| id.clone())
            .collect();
        ids.into_iter().filter_map(|id| views.remove(&id)).collect()
    });
    drop(removed);
}

/// Retints every live tab webview to match the window theme.
///
/// Tauri does this for the webviews it owns; a raw wry webview has to be told
/// by the app. Runs on the main thread, from the window's `ThemeChanged` event.
pub(crate) fn apply_theme(theme: tauri::Theme) {
    #[cfg(windows)]
    {
        use wry::WebViewExtWindows;
        let views: Vec<Rc<wry::WebView>> = VIEWS.with(|views| {
            views
                .borrow()
                .values()
                .map(|entry| entry.view.clone())
                .collect()
        });
        for view in views {
            let _ = view.set_theme(wry_theme(theme));
        }
    }
    #[cfg(not(windows))]
    let _ = theme;
}

/// Whether the profile directory may be removed: only once no tab is left that
/// could still hold it open.
fn should_remove_directory(alive: usize) -> bool {
    alive == 0
}

/// Builds the report from what the clear actually managed to do.
///
/// The three fields must agree with one another: nothing is removed unless a
/// clear was requested, and a directory that was removed cannot also be
/// pending. Computing them in one place is what keeps [`clear_data`] from
/// returning a report that contradicts itself.
fn report(requested: bool, alive: usize, removed: bool) -> ClearDataReport {
    let removed_directory = requested && should_remove_directory(alive) && removed;
    ClearDataReport {
        requested,
        pending: alive > 0 || (requested && !removed_directory),
        removed_directory,
    }
}

/// Requests a browsing-data clear for every live browser webview.
///
/// `clear_all_browsing_data` returns once the request has been dispatched, not
/// once the data is gone, so this function never claims the profile is empty.
/// The report separates "the request was made" from "something is still
/// outstanding": while any tab is alive the clear is left to WebView2 and
/// `pending` stays `true`; the profile directory is deleted only when no tab is
/// left to hold it. A failed delete is reported through `pending` rather than as
/// an error, because a directory still in use is the normal case. The UI must
/// therefore say "clear requested", never "deleted".
///
/// Bookmarks and local apps live in `browser/` and are user data: only
/// `browser-webview/` is ever touched.
pub fn clear_data(app: &AppHandle) -> Result<ClearDataReport, String> {
    let mut requested = false;
    let mut first_error: Option<String> = None;
    let alive: usize;

    {
        let _guard = ops_lock()
            .lock()
            .map_err(|_| error("internal", "The browser lock is poisoned."))?;

        for tab_id in live_tab_ids(app, None)? {
            let result = with_existing_view(app, &tab_id, |view| {
                view.clear_all_browsing_data().map_err(|cause| {
                    error(
                        "internal",
                        format!("The browsing data could not be cleared: {cause}"),
                    )
                })
            });
            match result {
                Ok(Some(())) => requested = true,
                // Closed before the request reached it: nothing left to clear.
                Ok(None) => {}
                Err(failure) => {
                    if first_error.is_none() {
                        eprintln!(
                            "browser: failed to request a data clear for tab {tab_id}: {failure}"
                        );
                        first_error =
                            Some(error("internal", "The browsing data could not be cleared."));
                    }
                }
            }
        }

        // Read before the lock is released, so an open or close cannot slip
        // between the last request and this count.
        alive = live_tab_ids(app, None)?.len();
    }

    let mut removed = false;
    if requested && should_remove_directory(alive) {
        // Deliberately outside the lock: deleting the profile can take a while
        // and must not stall every other browser command. A webview opened in
        // between keeps its files busy, so the delete simply fails below and
        // the report stays honest.
        let directory = crate::config::dir().join("browser-webview");
        if directory.exists() {
            match std::fs::remove_dir_all(&directory) {
                Ok(()) => removed = true,
                Err(cause) => eprintln!("browser: could not remove the profile directory: {cause}"),
            }
        }
    }

    // Nothing was cleared: report the first real failure instead of a report
    // that claims a clear nobody could request.
    if !requested {
        if let Some(failure) = first_error {
            return Err(failure);
        }
    }

    Ok(report(requested, alive, removed))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn errors_serialize_as_structured_json() {
        let text = error("blocked-navigation", "no");
        let parsed: serde_json::Value = serde_json::from_str(&text).unwrap();

        assert_eq!(parsed["code"], "blocked-navigation");
        assert_eq!(parsed["message"], "no");
        assert!(parsed["detail"].is_null());
    }

    #[test]
    fn gate_refusals_map_to_the_public_codes() {
        for (reason, code) in [
            (NavError::NotHttp, "blocked-navigation"),
            (NavError::AppOrigin, "blocked-navigation"),
            (NavError::Unparsable, "invalid-input"),
        ] {
            let parsed: serde_json::Value = serde_json::from_str(&gate_error(reason)).unwrap();
            assert_eq!(parsed["code"], code);
        }
    }

    #[test]
    fn a_missing_tab_is_a_not_found_error() {
        let parsed: serde_json::Value = serde_json::from_str(&missing_view("a1b2")).unwrap();
        assert_eq!(parsed["code"], "not-found");
        assert_eq!(parsed["message"], "The tab 'a1b2' has no webview.");
    }

    #[test]
    fn a_rect_keeps_the_measured_position_and_clamps_an_empty_size() {
        let rect = wry_rect(Bounds {
            x: 12.0,
            y: 34.0,
            width: 0.0,
            height: -5.0,
        });

        match rect.position {
            wry::dpi::Position::Logical(position) => {
                assert_eq!(position.x, 12.0);
                assert_eq!(position.y, 34.0);
            }
            other => panic!("unexpected position: {other:?}"),
        }
        match rect.size {
            wry::dpi::Size::Logical(size) => {
                assert_eq!(size.width, 1.0);
                assert_eq!(size.height, 1.0);
            }
            other => panic!("unexpected size: {other:?}"),
        }
    }

    #[test]
    fn the_profile_directory_goes_only_when_no_webview_is_left() {
        assert!(should_remove_directory(0));
        assert!(!should_remove_directory(1));
        assert!(!should_remove_directory(3));
    }

    #[test]
    fn the_report_fields_never_contradict_each_other() {
        for requested in [false, true] {
            for alive in [0usize, 1, 4] {
                for removed in [false, true] {
                    let report = report(requested, alive, removed);
                    if !report.requested {
                        assert!(!report.removed_directory, "{report:?}");
                    }
                    if report.removed_directory {
                        assert!(!report.pending, "{report:?}");
                    }
                    if alive > 0 {
                        assert!(report.pending, "{report:?}");
                        assert!(!report.removed_directory, "{report:?}");
                    }
                }
            }
        }
    }
}
