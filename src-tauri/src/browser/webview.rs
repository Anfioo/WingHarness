//! The child webviews behind the browser page's tabs.
//!
//! Every tab is one child webview of the main window, labelled
//! `browser-view-default-<tabId>` and sharing the `default` WebView2 profile.
//! Switching tabs hides the inactive ones instead of destroying them, so a
//! page keeps its state — and its login — while the user moves around.
//!
//! # Timeline
//!
//! A0 froze the surface; B1 fills the bodies without changing a signature.
//! `clear_data` already returns what a caller can rely on (nothing was deleted,
//! a clear is pending); B3 fills its body.
//!
//! # Lock discipline
//!
//! The implementations must not hold [`super::BrowserState`] while calling into
//! the window system: `add_child` and a close both wait on the main thread, and
//! holding a lock across that call would stall every other browser command.
//! [`super::ops_lock`] is the narrower lock that serializes creating and
//! destroying tabs; reading or writing the state table is a brief separate
//! critical section.

use tauri::webview::{Webview, WebviewBuilder};
use tauri::{AppHandle, LogicalPosition, LogicalSize, Manager, WebviewUrl};
use url::Url;

use super::nav::{self, NavError};
use super::{
    forget_tab, insert_tab, is_owned_by_document, label_of, ops_lock, sweep_other_documents,
    tab_id_of, tabs_owned_by, Bounds, BrowserError, BrowserState, ClearDataReport, Direction,
    TabState, PROFILE,
};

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

/// The tab's webview, or a `not-found` error when the tab has none yet.
///
/// A blank tab legitimately has no webview (it is created on first navigation),
/// so the callers that must tolerate that check first instead of using this.
fn webview_of(app: &AppHandle, tab_id: &str) -> Result<Webview, String> {
    app.get_webview(&label_of(tab_id))
        .ok_or_else(|| error("not-found", format!("The tab '{tab_id}' has no webview.")))
}

/// Creates the tab's webview on its first real navigation.
///
/// A blank tab has no webview; the frontend calls this only once the user asks
/// for an address. `document` and `run` identify who opened it.
///
/// Reuses the webview when one is already open under the tab's label, so
/// pressing around the UI never stacks duplicates. Creating and destroying run
/// under [`super::ops_lock`] and sweep the previous document's webviews first,
/// so the label found below is genuinely this document's.
pub fn open(
    app: &AppHandle,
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

    let label = label_of(tab_id);
    let state = TabState {
        document: document.to_string(),
        run: run.to_string(),
        loaded: true,
    };

    // A webview under this label may belong to the document that was just
    // replaced. Sweeping first clears every tab this window holds that this
    // document did not open — the reused label excepted — so what is found
    // below is ours.
    sweep_other_documents(app, document, tab_id);

    if app.get_webview(&label).is_some() {
        insert_tab(app, tab_id, state);
        set_bounds(app, tab_id, bounds)?;
        return set_visible(app, tab_id, true);
    }

    let target = Url::parse(&allowed).map_err(|_| gate_error(NavError::Unparsable))?;
    // Owned, because `on_navigation`'s handler is `'static`.
    let log_tab = tab_id.to_string();

    let window = app
        .get_window("main")
        .ok_or_else(|| error("webview-unavailable", "The main window is not available."))?;

    // Every tab shares one profile, which is what makes a login shared between
    // tabs. The directory is not created here: Tauri creates it before building
    // the webview. Passing it explicitly keeps the browser's cookies and storage
    // inside the configurable data directory instead of the app's default one.
    let data_directory = crate::config::dir().join("browser-webview").join(PROFILE);

    let created = window.add_child(
        WebviewBuilder::new(label.clone(), WebviewUrl::External(target))
            .data_directory(data_directory)
            // The gate runs again on every later navigation, so a page cannot
            // navigate itself to the app's own origin and inherit the main
            // window's command access. Only the host is logged: the query may
            // carry private values.
            .on_navigation(move |next| match nav::is_allowed(next.as_str()) {
                Ok(_) => true,
                Err(_) => {
                    eprintln!(
                        "browser: blocked navigation for tab {log_tab} to {}://{}",
                        next.scheme(),
                        next.host_str().unwrap_or("(no host)")
                    );
                    false
                }
            }),
        LogicalPosition::new(bounds.x, bounds.y),
        LogicalSize::new(bounds.width.max(1.0), bounds.height.max(1.0)),
    );

    // Someone else got there first (a concurrent open, or a webview left over
    // from a reload). The webview exists, which is all the caller asked for, so
    // reuse it rather than turning a working tab into an error.
    match created {
        Ok(_) => {}
        Err(_) if app.get_webview(&label).is_some() => {
            insert_tab(app, tab_id, state);
            set_bounds(app, tab_id, bounds)?;
            set_visible(app, tab_id, true)?;
            return Ok(());
        }
        Err(cause) => {
            eprintln!("browser: failed to open a webview for tab {tab_id}: {cause}");
            return Err(error(
                "webview-unavailable",
                format!("Failed to open the tab webview: {cause}"),
            ));
        }
    };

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

    webview_of(app, tab_id)?
        .navigate(target)
        .map_err(|cause| error("internal", format!("Failed to navigate the tab: {cause}")))
}

/// Moves and resizes a tab's webview.
///
/// A blank tab has no webview; the frontend still syncs every tab's bounds, so a
/// missing webview is not an error.
pub fn set_bounds(app: &AppHandle, tab_id: &str, bounds: Bounds) -> Result<(), String> {
    let Some(webview) = app.get_webview(&label_of(tab_id)) else {
        return Ok(());
    };
    webview
        .set_position(LogicalPosition::new(bounds.x, bounds.y))
        .map_err(|cause| error("internal", format!("Failed to move the tab webview: {cause}")))?;
    webview
        .set_size(LogicalSize::new(
            bounds.width.max(1.0),
            bounds.height.max(1.0),
        ))
        .map_err(|cause| error("internal", format!("Failed to resize the tab webview: {cause}")))
}

/// Shows or hides a tab's webview; an inactive tab is hidden, not destroyed.
///
/// Needed because the webview is an OS-level view: CSS cannot hide it, so an
/// inactive tab has to say so explicitly. Switching tabs calls this for every
/// tab, including blank ones with no webview, so a missing webview is not an
/// error.
pub fn set_visible(app: &AppHandle, tab_id: &str, visible: bool) -> Result<(), String> {
    let Some(webview) = app.get_webview(&label_of(tab_id)) else {
        return Ok(());
    };
    let result = if visible {
        webview.show()
    } else {
        webview.hide()
    };
    result.map_err(|cause| error("internal", format!("Failed to show or hide the tab: {cause}")))
}

/// Walks a tab's history back or forward.
///
/// Done with `eval` rather than a Tauri history API: `history` belongs to the
/// page, and a site's client-side router is what actually handles the move.
pub fn history(app: &AppHandle, tab_id: &str, direction: Direction) -> Result<(), String> {
    let script = match direction {
        Direction::Back => "history.back()",
        Direction::Forward => "history.forward()",
    };
    webview_of(app, tab_id)?
        .eval(script)
        .map_err(|cause| error("internal", format!("Failed to move through the history: {cause}")))
}

/// Reloads a tab's page.
pub fn reload(app: &AppHandle, tab_id: &str) -> Result<(), String> {
    webview_of(app, tab_id)?
        .reload()
        .map_err(|cause| error("internal", format!("Failed to reload the tab: {cause}")))
}

/// Opens the tab's inspector, for development builds.
///
/// The page is an OS-level view, so the inspector's *Application* panel is the
/// only place its cookies and storage are visible. A release build has to be
/// made with the `devtools` feature; without it the command still answers, with
/// the reason.
#[cfg(any(debug_assertions, feature = "devtools"))]
pub fn devtools(app: &AppHandle, tab_id: &str) -> Result<(), String> {
    webview_of(app, tab_id)?.open_devtools();
    Ok(())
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

/// The address a tab's webview is on right now, for the address bar's poll.
///
/// Read by polling rather than pushed: a client-side route change is not a
/// navigation the host is told about, but it does change the document's
/// address, which is what this returns. There is no change log here — the
/// browser page polls every 400 ms and does not need one.
pub fn current_url(app: &AppHandle, tab_id: &str) -> Result<String, String> {
    webview_of(app, tab_id)?
        .url()
        .map(|url| url.to_string())
        .map_err(|cause| error("internal", format!("Failed to read the tab address: {cause}")))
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
    if let Some(webview) = app.get_webview(&label_of(tab_id)) {
        webview
            .close()
            .map_err(|cause| error("internal", format!("Failed to close the tab: {cause}")))?;
    }
    Ok(())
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
        if let Some(webview) = app.get_webview(&label_of(&tab_id)) {
            let _ = webview.close();
        }
    }
    Ok(())
}

/// Whether `label` belongs to this module's webview family.
///
/// The tab id is the only thing that tells a browser tab apart; a label with an
/// empty tab id or a dot cannot have come from [`super::label_of`].
fn is_our_label(label: &str) -> bool {
    tab_id_of(label).is_some()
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

/// Labels of every live webview in this module's family.
///
/// Two sources, because a child webview belongs to the window rather than to
/// the page: the tab table is this module's own record of what the page asked
/// for, and the webview map adds leftovers no tab claims. Only a label with a
/// live webview can be asked to clear, so both are filtered through
/// `get_webview`.
fn live_labels(app: &AppHandle) -> Vec<String> {
    let tab_labels: Vec<String> = app
        .state::<BrowserState>()
        .tabs
        .lock()
        .map(|tabs| tabs.keys().map(|tab_id| label_of(tab_id)).collect())
        .unwrap_or_default();

    let mut labels: Vec<String> = Vec::new();
    for label in tab_labels
        .into_iter()
        .chain(app.webviews().into_keys().filter(|label| is_our_label(label)))
    {
        if app.get_webview(&label).is_some() && !labels.contains(&label) {
            labels.push(label);
        }
    }
    labels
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

        for label in live_labels(app) {
            let Some(webview) = app.get_webview(&label) else {
                continue;
            };
            match webview.clear_all_browsing_data() {
                Ok(()) => requested = true,
                Err(cause) => {
                    // A webview closed before the request reached it has nothing
                    // left to clear, so that failure is not one.
                    if app.get_webview(&label).is_some() && first_error.is_none() {
                        eprintln!("browser: failed to request a data clear for {label}: {cause}");
                        first_error =
                            Some(error("internal", "The browsing data could not be cleared."));
                    }
                }
            }
        }

        // Read before the lock is released, so an open or close cannot slip
        // between the last request and this count.
        alive = app
            .webviews()
            .keys()
            .filter(|label| is_our_label(label))
            .count();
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
    fn only_browser_labels_belong_to_the_family() {
        assert!(is_our_label(&label_of("a1b2c3d4")));
        assert!(!is_our_label("main"));
        assert!(!is_our_label("plugin-view-default-x"));
        assert!(!is_our_label("browser-view-work-a1b2"));
        assert!(!is_our_label("browser-view-default-"));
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
