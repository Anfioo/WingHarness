use std::sync::atomic::{AtomicBool, Ordering};

// Only the platforms that keep a native menu build one.
#[cfg(not(target_os = "windows"))]
use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{
    plugin::{Builder, TauriPlugin},
    AppHandle, Emitter, Manager, Runtime,
};
#[cfg(not(target_os = "windows"))]
use tauri_plugin_dialog::DialogExt;

/// Set when the user asks for `main` after startup — a tray click, the tray
/// menu, a second launch or the settings window's shortcut.
///
/// A login launch keeps the window in the tray, but that rule only covers the
/// window built during setup: a window rebuilt on request has to be shown,
/// which is exactly what this flag tells [`init`]'s hook.
static MAIN_WINDOW_REQUESTED: AtomicBool = AtomicBool::new(false);

/// Set when this cold start already opened a document window (a registered
/// `.md` file), so the startup `main` window stays in the tray. A window
/// rebuilt later on request still shows, because `MAIN_WINDOW_REQUESTED` wins.
static MAIN_WINDOW_START_HIDDEN: AtomicBool = AtomicBool::new(false);

/// Records that the startup `main` window should not be shown.
pub(crate) fn mark_main_window_start_hidden() {
    MAIN_WINDOW_START_HIDDEN.store(true, Ordering::SeqCst);
}

/// Records that the next `main` window is a user request, not the startup one.
pub(crate) fn mark_main_window_requested() {
    MAIN_WINDOW_REQUESTED.store(true, Ordering::SeqCst);
}

/// Label prefix of a plugin's own window. A window with this label is one the
/// plugins page may be showing as a greyed-out tab, so its destruction has to be
/// announced — see [`init`].
const PLUGIN_WINDOW_PREFIX: &str = "plugin-window-";

/// Emitted when a plugin's own window is destroyed. Payload: the plugin id.
///
/// The plugins page greys out a plugin's tab while that plugin's window is open,
/// and has no other reliable way to learn the window is gone: a webview torn
/// down natively does not always finish its own `pagehide` work, so the frontend
/// cannot announce the close itself. This comes from the window system, which
/// always knows.
const PLUGIN_WINDOW_CLOSED_EVENT: &str = "plugin-window-closed";

// Update tray menu with localized text
//
// Windows no longer has a native tray menu — right-clicks pop the themed popup
// window instead (`tray_popup`), and its labels come from the frontend's i18n.
// This stays for the platforms that still use the native menu.
pub fn update_tray_menu(app: &AppHandle, show_text: &str, quit_text: &str) -> Result<(), String> {
    #[cfg(target_os = "windows")]
    {
        // Attaching a menu here would suppress the popup, so do nothing at all.
        let _ = (app, show_text, quit_text);
        Ok(())
    }

    #[cfg(not(target_os = "windows"))]
    {
        let menu = Menu::with_id_and_items(
            app,
            "system-tray",
            &[
                &MenuItem::with_id(app, "show", show_text, true, None::<&str>)
                    .map_err(|e| e.to_string())?,
                &MenuItem::with_id(app, "preview-toggle", "Space Preview", true, None::<&str>)
                    .map_err(|e| e.to_string())?,
                &MenuItem::with_id(app, "open-file", "Open File…", true, None::<&str>)
                    .map_err(|e| e.to_string())?,
                &PredefinedMenuItem::separator(app).map_err(|e| e.to_string())?,
                &MenuItem::with_id(app, "quit", quit_text, true, None::<&str>)
                    .map_err(|e| e.to_string())?,
            ],
        )
        .map_err(|e| e.to_string())?;

        if let Some(tray) = app.tray_by_id("main-tray") {
            tray.set_menu(Some(menu)).map_err(|e| e.to_string())?;
        }

        Ok(())
    }
}

pub fn init<R: Runtime>() -> TauriPlugin<R> {
    Builder::new("system-tray")
        .setup(|app, _| {
            let builder = TrayIconBuilder::with_id("main-tray")
                .icon(app.default_window_icon().unwrap().clone())
                .tooltip("WingHarness")
                .show_menu_on_left_click(false)
                .on_tray_icon_event(|tray, event| {
                    match event {
                        TrayIconEvent::Click {
                            button: MouseButton::Left,
                            button_state: MouseButtonState::Up,
                            ..
                        } => {
                            // Left click to show main window and any progress
                            // windows minimized to the tray.
                            let app = tray.app_handle();
                            crate::archive_window::show_hidden(app);
                            if let Err(error) = crate::show_or_create_main_window(app) {
                                eprintln!("main_window_show_failed error={error}");
                            }
                        }
                        #[cfg(target_os = "windows")]
                        TrayIconEvent::Click {
                            button: MouseButton::Right,
                            button_state: MouseButtonState::Up,
                            position,
                            rect,
                            ..
                        } => crate::plugins::tray_popup::on_tray_right_click(
                            tray.app_handle(),
                            &rect,
                            position,
                        ),
                        _ => {}
                    }
                })
                .on_menu_event(|app, event| match event.id.as_ref() {
                    "show" => {
                        crate::archive_window::show_hidden(app);
                        if let Err(error) = crate::show_or_create_main_window(app) {
                            eprintln!("main_window_show_failed error={error}");
                        }
                    }
                    "preview-toggle" => {
                        #[cfg(not(target_os = "windows"))]
                        {
                            let mut preferences =
                                space_preview_core::prefs::load().unwrap_or_default();
                            preferences.space_enabled = !preferences.space_enabled;
                            let enabled = preferences.space_enabled;
                            match space_preview_core::prefs::save(preferences) {
                                Ok(_) => space_preview_core::agent::set_enabled(enabled),
                                Err(error) => {
                                    log::warn!("space_preview_tray_toggle_failed error={error}");
                                }
                            }
                        }
                    }
                    "open-file" => {
                        #[cfg(not(target_os = "windows"))]
                        {
                            let handle = app.clone();
                            app.dialog().file().pick_file(move |picked| {
                                let Some(path) = picked else {
                                    return;
                                };
                                if let Some(window) = handle.get_webview_window("preview") {
                                    let _ = window.show();
                                    let _ = window.set_focus();
                                }
                                let _ = handle.emit(
                                    "sp:preview-files",
                                    serde_json::json!({
                                        "paths": [path.to_string()],
                                        "text": false,
                                    }),
                                );
                            });
                        }
                    }
                    "quit" => {
                        app.exit(0);
                    }
                    _ => {}
                });

            // Windows draws its own themed menu instead; on the platforms that
            // keep the native one, this is what it shows.
            #[cfg(not(target_os = "windows"))]
            let builder = {
                let menu = Menu::with_id_and_items(
                    app,
                    "system-tray",
                    &[
                        &MenuItem::with_id(app, "show", "Show Window", true, None::<&str>)?,
                        &MenuItem::with_id(
                            app,
                            "preview-toggle",
                            "Space Preview",
                            true,
                            None::<&str>,
                        )?,
                        &MenuItem::with_id(app, "open-file", "Open File…", true, None::<&str>)?,
                        &PredefinedMenuItem::separator(app)?,
                        &MenuItem::with_id(app, "quit", "Quit", true, None::<&str>)?,
                    ],
                )?;
                builder.menu(&menu)
            };

            builder.build(app)?;
            Ok(())
        })
        .on_window_ready(move |window| {
            #[cfg(target_os = "windows")]
            if let Ok(hwnd) = window.hwnd() {
                crate::plugins::window_icon::apply_large_window_icon(hwnd);
            }

            // A plugin's own window announces its destruction, so the plugins
            // page stops showing that plugin's tab as greyed out. Registered
            // for every label, since the window system — not the page — is what
            // reliably knows the window is gone.
            if let Some(encoded) = window.label().strip_prefix(PLUGIN_WINDOW_PREFIX) {
                // The label carries the encoded id; the frontend matches the
                // event payload against the real id, so decode it back.
                let id = crate::plugins::decode_label_id(encoded);
                let app = window.app_handle().clone();
                window.on_window_event(move |event| {
                    if let tauri::WindowEvent::Destroyed = event {
                        let _ =
                            app.emit(PLUGIN_WINDOW_CLOSED_EVENT, serde_json::json!({ "id": id }));
                    }
                });
            }

            // Only the main window hides on close, so the app keeps living in
            // the tray. Every other window is a thing the user can close for
            // good — a settings pane, a plugin's page — and hiding one would
            // leave it alive but invisible, which for a plugin window also
            // means its tab stays greyed out forever.
            if window.label() != "main" {
                return;
            }

            // The main window is declared hidden (`tauri.conf.json`) and is
            // shown only here, after the window-state plugin has restored the
            // saved size, position and maximized state. That plugin is
            // registered before this one, and plugins get `window_created` in
            // registration order, so the window is shown already at its saved
            // geometry. Declaring it visible would put the 800x600 default on
            // screen while the webview initializes and the setup hook runs,
            // and only then jump to the restored size — the small window that
            // used to appear on a slow start.
            //
            // The window-state plugin shows the window itself when the saved
            // state says it was visible. This show covers the other case: the
            // user quit from the tray while the window was hidden, and the
            // next launch still has to open it.
            //
            // A login launch is the exception: it starts hidden in the tray, so
            // signing in neither puts a window on screen nor steals focus. A
            // window rebuilt later at the user's request is not that startup
            // window, so it always shows.
            if (crate::autostart::launched_from_autostart()
                || MAIN_WINDOW_START_HIDDEN.load(Ordering::SeqCst))
                && !MAIN_WINDOW_REQUESTED.load(Ordering::SeqCst)
            {
                let _ = window.hide();
            } else {
                let _ = window.show();
            }

            let window_clone = window.clone();
            window.on_window_event(move |event| {
                if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                    // Hide window instead of exiting when close is requested
                    let _ = window_clone.hide();
                    api.prevent_close();
                }
            });
        })
        .build()
}
