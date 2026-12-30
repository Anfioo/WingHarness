//! The standalone archive progress window opened for each double-clicked
//! archive.
//!
//! One window per task, labelled `archive-progress-<taskId>`. The window page
//! reads the task id and the destination-prompt flag from its query string and
//! subscribes to the archive events itself; the archive page is not involved.

use tauri::{AppHandle, Manager, WebviewUrl, WebviewWindowBuilder};

/// Label prefix shared with the capability entry `archive-progress-*`.
pub const WINDOW_LABEL_PREFIX: &str = "archive-progress-";

/// Build (or focus) the progress window of one task. The launch worker calls
/// this off the main thread, so the window is built on the event-loop thread.
pub fn open(app: &AppHandle, task_id: &str, prompt_destination: bool) {
    let app = app.clone();
    let task_id = task_id.to_string();
    let handle = app.clone();
    if let Err(error) =
        app.run_on_main_thread(move || open_on_main(&handle, &task_id, prompt_destination))
    {
        eprintln!("archive_progress_window_dispatch_failed error={error}");
    }
}

fn open_on_main(app: &AppHandle, task_id: &str, prompt_destination: bool) {
    let label = format!("{WINDOW_LABEL_PREFIX}{task_id}");
    if let Some(window) = app.get_webview_window(&label) {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
        return;
    }

    let encoded: String = url::form_urlencoded::byte_serialize(task_id.as_bytes()).collect();
    let url = format!(
        "/archive-progress?task={encoded}&prompt={}",
        if prompt_destination { "1" } else { "0" }
    );
    match WebviewWindowBuilder::new(app, &label, WebviewUrl::App(url.into()))
        .title("Archive")
        .inner_size(540.0, 340.0)
        .min_inner_size(460.0, 300.0)
        .decorations(false)
        .transparent(true)
        .shadow(false)
        .center()
        .build()
    {
        Ok(window) => {
            let _ = window.set_focus();
        }
        Err(error) => {
            eprintln!("archive_progress_window_failed task={task_id} error={error}");
        }
    }
}

/// Show progress windows that the tray's "minimize to tray" setting hid.
pub fn show_hidden<R: tauri::Runtime>(app: &AppHandle<R>) {
    for (label, window) in app.webview_windows() {
        if !label.starts_with(WINDOW_LABEL_PREFIX) {
            continue;
        }
        if window.is_visible().unwrap_or(false) {
            continue;
        }
        let _ = window.show();
        let _ = window.set_focus();
    }
}
