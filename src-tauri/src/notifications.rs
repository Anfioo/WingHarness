//! Click handling for the app's system notifications.
//!
//! Every notification carries the page it belongs to in its `extra` payload
//! under [`ROUTE_KEY`]. Clicking the toast body brings the main window forward
//! and sends it to that route through the same `app:navigate` event the tray
//! popup uses.
//!
//! The handler has to exist before a notification is shown: the plugin only
//! tracks clicks while a listener is registered. [`init`] therefore runs during
//! setup, before any module can reach its first notification.

use tauri::{AppHandle, Emitter, Runtime};
use tauri_plugin_notification::{ActionPerformed, NotificationExt};

/// The `extra` key that names the page a notification belongs to.
pub const ROUTE_KEY: &str = "route";
const NAVIGATE_EVENT: &str = "app:navigate";

/// Starts reporting notification clicks. Call once from setup, before any
/// module can show a notification.
pub fn init<R: Runtime>(app: &AppHandle<R>) {
    let handle = app.clone();
    if let Err(error) = app
        .notification()
        .on_action(move |action| handle_action(&handle, action))
    {
        eprintln!("notification_action_listener_failed error={error}");
    }
}

/// Route of the notification behind an action, when the action is a click on
/// the notification itself and it names an in-app path.
fn route_of(action: &ActionPerformed) -> Option<String> {
    if action.action_id() != "tap" {
        return None;
    }
    let route = action
        .notification()?
        .extra()
        .get(ROUTE_KEY)?
        .as_str()?
        .trim();
    route.starts_with('/').then(|| route.to_owned())
}

fn handle_action<R: Runtime>(app: &AppHandle<R>, action: &ActionPerformed) {
    let Some(route) = route_of(action) else {
        return;
    };
    let handle = app.clone();
    // The plugin calls the handler on a worker thread; window creation and the
    // event emission belong on the main thread.
    if let Err(error) = app.run_on_main_thread(move || {
        if let Err(error) = crate::show_or_create_main_window(&handle) {
            eprintln!("main_window_show_failed error={error}");
            return;
        }
        if let Err(error) = handle.emit_to("main", NAVIGATE_EVENT, route) {
            eprintln!("notification_navigate_emit_failed error={error}");
        }
    }) {
        eprintln!("notification_action_dispatch_failed error={error}");
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn action(payload: serde_json::Value) -> ActionPerformed {
        serde_json::from_value(payload).expect("action payload")
    }

    #[test]
    fn a_tap_carries_the_route_from_the_extra_payload() {
        let action = action(json!({
            "actionId": "tap",
            "inputValue": null,
            "notification": {
                "id": 1,
                "extra": { "route": "/moin" }
            }
        }));
        assert_eq!(route_of(&action).as_deref(), Some("/moin"));
    }

    #[test]
    fn only_taps_on_an_in_app_route_navigate() {
        let button = action(json!({
            "actionId": "other",
            "inputValue": null,
            "notification": { "id": 1, "extra": { "route": "/moin" } }
        }));
        let external = action(json!({
            "actionId": "tap",
            "inputValue": null,
            "notification": { "id": 1, "extra": { "route": "https://example.com" } }
        }));
        let unlabelled = action(json!({
            "actionId": "tap",
            "inputValue": null,
            "notification": { "id": 1 }
        }));
        assert_eq!(route_of(&button), None);
        assert_eq!(route_of(&external), None);
        assert_eq!(route_of(&unlabelled), None);
    }
}
