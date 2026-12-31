//! Sets the large (`ICON_BIG`) window icon on Windows.
//!
//! `tauri::WebviewWindowBuilder::icon` only sets `ICON_SMALL` on Windows, and
//! tao does not expose `with_taskbar_icon`. Taskbar and Explorer lookups then
//! fall back to the shell's icon cache, which in dev builds is invalidated
//! constantly as `cargo` rewrites `target/debug/wingharness.exe` — every so
//! often the window ends up with the default application icon instead.
//!
//! Loading the icon from our own `RT_GROUP_ICON` resource (id 32512, the one
//! `tauri-build` embeds) and sending `WM_SETICON`/`ICON_BIG` gives Windows an
//! explicit large icon for every window. The `HICON` is owned by the window
//! once `WM_SETICON` succeeds, so we must not destroy it afterwards.

use windows::Win32::Foundation::{HINSTANCE, HWND, LPARAM, WPARAM};
use windows::Win32::System::LibraryLoader::GetModuleHandleW;
use windows::Win32::UI::WindowsAndMessaging::{
    DestroyIcon, HICON, ICON_BIG, IMAGE_ICON, LR_DEFAULTCOLOR, LoadImageW, SendMessageW, WM_SETICON,
};
use windows::core::PCWSTR;

/// Resource id `tauri-build` uses for the bundled `icons/icon.ico`.
const APP_ICON_RESOURCE_ID: usize = 32512;

/// Apply the embedded application icon as `ICON_BIG` to `hwnd`.
///
/// Best-effort: a failure only logs, so the window still opens without it.
pub(crate) fn apply_large_window_icon(hwnd: HWND) {
    unsafe {
        let handle = match LoadImageW(
            GetModuleHandleW(PCWSTR::null())
                .ok()
                .map(|module| HINSTANCE(module.0)),
            PCWSTR::from_raw(APP_ICON_RESOURCE_ID as *const u16),
            IMAGE_ICON,
            32,
            32,
            LR_DEFAULTCOLOR,
        ) {
            Ok(handle) => handle,
            Err(error) => {
                log::warn!("window_large_icon_load_failed error={error}");
                return;
            }
        };

        let icon = HICON(handle.0 as *mut _);
        let result = SendMessageW(
            hwnd,
            WM_SETICON,
            Some(WPARAM(ICON_BIG as usize)),
            Some(LPARAM(icon.0 as isize)),
        );
        // `WM_SETICON` transfers ownership of the HICON to the window. A
        // non-zero return is the previous icon, whose ownership passes to us.
        if result.0 == 0 {
            let _ = DestroyIcon(icon);
            log::warn!("window_large_icon_set_failed hwnd={:?}", hwnd);
        } else {
            let _ = DestroyIcon(HICON(result.0 as *mut _));
        }
    }
}
