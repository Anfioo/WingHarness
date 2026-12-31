//! Opening a window's WebView inspector.

use serde::Serialize;

/// Whether the System page can offer the WebView inspector switches.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DevToolsStatus {
    pub available: bool,
    /// `true` when the inspector is enabled by the System setting.
    pub enabled: bool,
}

#[tauri::command]
pub fn devtools_status() -> DevToolsStatus {
    DevToolsStatus {
        available: crate::logging::dev_tools_available(),
        enabled: crate::config::load().system.dev_tools && crate::logging::dev_tools_available(),
    }
}

/// Opens the developer tools for the calling window.
///
/// The JavaScript API has no equivalent — `@tauri-apps/api`'s `webview` module
/// exposes no devtools call — so the window context menu's "Developer tools"
/// item reaches the inspector through this command. Debug builds have it; a
/// release build needs the `devtools` feature.
#[cfg(any(debug_assertions, feature = "devtools"))]
#[tauri::command]
pub fn open_devtools(window: tauri::WebviewWindow) {
    window.open_devtools();
}

/// A build that cannot show an inspector still has to answer the call, so the
/// command exists in both forms.
#[cfg(not(any(debug_assertions, feature = "devtools")))]
#[tauri::command]
pub fn open_devtools() -> Result<(), String> {
    Err("DevTools are not available in this build.".into())
}

/// Reject the inspector when the user has not enabled it in System settings.
#[tauri::command]
pub fn devtools_gate<R: tauri::Runtime>(invoke: &tauri::ipc::Invoke<R>) -> bool {
    if invoke.message.command() != "open_devtools" {
        return true;
    }
    if crate::logging::dev_tools_available() && crate::config::load().system.dev_tools {
        return true;
    }
    invoke
        .resolver
        .clone()
        .reject("Developer tools are disabled in System settings.".to_string());
    false
}
