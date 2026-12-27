//! Windows `WH_KEYBOARD_LL` / `WH_MOUSE_LL` observation thread.
//!
//! The callbacks only inspect input and always forward through `CallNextHookEx`;
//! they never block, allocate, log, or take a lock. Hook installation and
//! teardown happen on this dedicated thread so the message loop owns its hooks.

use std::sync::{
    atomic::{AtomicU32, Ordering},
    mpsc::{self, Sender},
    Mutex, OnceLock,
};
use std::time::Duration;

use windows::Win32::{
    Foundation::{HINSTANCE, HMODULE, LPARAM, LRESULT, WPARAM},
    System::{LibraryLoader::GetModuleHandleW, Threading::GetCurrentThreadId},
    UI::WindowsAndMessaging::{
        CallNextHookEx, GetMessageW, PostThreadMessageW, SetWindowsHookExW, UnhookWindowsHookEx,
        HC_ACTION, HHOOK, KBDLLHOOKSTRUCT, LLMHF_INJECTED, MSG, MSLLHOOKSTRUCT, WH_KEYBOARD_LL,
        WH_MOUSE_LL, WM_QUIT,
    },
};

use crate::error::KeyboardViewError;

use super::{apply_key_event, apply_mouse_event, reset_filter, MOUSE_MOVE_STATE, REPEAT_FILTER};

const HC_ACTION_I32: i32 = HC_ACTION as i32;
/// Bound on how long `stop` waits for the hook thread to unhook and exit.
const STOP_WAIT: Duration = Duration::from_secs(2);

/// Serializes start/stop calls independently of the statistics engine lock.
static LIFECYCLE: Mutex<()> = Mutex::new(());
static HOOK_THREAD_ID: AtomicU32 = AtomicU32::new(0);
/// Join handle for the current hook thread, held under `LIFECYCLE`.
static HOOK_THREAD: OnceLock<Mutex<Option<std::thread::JoinHandle<()>>>> = OnceLock::new();
/// Sender for the most recent hook thread's install result channel.
static INSTALL_SENDER: OnceLock<Mutex<Option<Sender<Result<(), u32>>>>> = OnceLock::new();

fn install_sender() -> &'static Mutex<Option<Sender<Result<(), u32>>>> {
    INSTALL_SENDER.get_or_init(|| Mutex::new(None))
}

pub fn is_running() -> bool {
    HOOK_THREAD_ID.load(Ordering::Acquire) != 0
}

pub fn start() -> crate::error::KeyboardViewResult<()> {
    let _guard = LIFECYCLE
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    if is_running() {
        return Ok(());
    }

    let (sender, receiver) = mpsc::channel::<Result<(), u32>>();
    *install_sender()
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner()) = Some(sender);

    let handle = std::thread::Builder::new()
        .name("keyboard-view-hook".into())
        .spawn(hook_thread_main)
        .map_err(|error| {
            *install_sender()
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner()) = None;
            KeyboardViewError::hook_failed(format!("failed to spawn hook thread: {error}"))
        })?;

    // The hook thread sends exactly once, right after installing (or failing to
    // install) both hooks, before entering its message loop.
    let installed = match receiver.recv() {
        Ok(Ok(())) => Ok(()),
        Ok(Err(code)) => Err(KeyboardViewError::hook_failed(format!(
            "SetWindowsHookExW failed with error={code}"
        ))),
        Err(error) => Err(KeyboardViewError::hook_failed(format!(
            "hook thread stopped during installation: {error}"
        ))),
    };
    if installed.is_ok() {
        *hook_thread()
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner()) = Some(handle);
    } else {
        wait_for_thread(handle);
    }
    installed
}

pub fn stop() {
    let _guard = LIFECYCLE
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    let thread_id = HOOK_THREAD_ID.swap(0, Ordering::AcqRel);
    if thread_id != 0 {
        unsafe {
            let _ = PostThreadMessageW(thread_id, WM_QUIT, WPARAM(0), LPARAM(0));
        }
    }
    let handle = hook_thread()
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
        .take();
    if let Some(handle) = handle {
        // Wait until the old thread has unhooked before any later `start` may
        // install a new one, otherwise both hooks observe input concurrently
        // and `INSTALL_SENDER` is overwritten while the old thread still runs.
        wait_for_thread(handle);
    }
}

fn hook_thread() -> &'static Mutex<Option<std::thread::JoinHandle<()>>> {
    HOOK_THREAD.get_or_init(|| Mutex::new(None))
}

/// Join a hook thread with a bounded wait so a stuck message loop cannot block
/// settings updates or app shutdown forever.
fn wait_for_thread(handle: std::thread::JoinHandle<()>) {
    let mut remaining = STOP_WAIT;
    let mut handle = Some(handle);
    while remaining > Duration::ZERO {
        let step = remaining.min(Duration::from_millis(20));
        std::thread::sleep(step);
        remaining = remaining.saturating_sub(step);
        if let Some(current) = handle.as_ref() {
            if current.is_finished() {
                break;
            }
        }
    }
    if let Some(handle) = handle.take() {
        if handle.is_finished() {
            let _ = handle.join();
        } else {
            // Detach: the thread owns its hooks and will exit once Windows
            // delivers WM_QUIT, but the next `start` must not be blocked.
            drop(handle);
        }
    }
}

fn hook_thread_main() {
    unsafe {
        let thread_id = GetCurrentThreadId();
        HOOK_THREAD_ID.store(thread_id, Ordering::Release);
        reset_filter();

        let hmod: Option<HINSTANCE> = GetModuleHandleW(None)
            .ok()
            .map(|module: HMODULE| HINSTANCE(module.0));

        let keyboard_hook: Option<HHOOK> =
            match SetWindowsHookExW(WH_KEYBOARD_LL, Some(keyboard_proc), hmod, 0) {
                Ok(hook) => Some(hook),
                Err(error) => {
                    report_install(Err(error.code().0 as u32));
                    HOOK_THREAD_ID.store(0, Ordering::Release);
                    return;
                }
            };
        let mouse_hook: Option<HHOOK> =
            match SetWindowsHookExW(WH_MOUSE_LL, Some(mouse_proc), hmod, 0) {
                Ok(hook) => Some(hook),
                Err(error) => {
                    if let Some(hook) = keyboard_hook {
                        let _ = UnhookWindowsHookEx(hook);
                    }
                    report_install(Err(error.code().0 as u32));
                    HOOK_THREAD_ID.store(0, Ordering::Release);
                    return;
                }
            };

        report_install(Ok(()));

        let mut message = MSG::default();
        while GetMessageW(&mut message, None, 0, 0).0 > 0 {}

        if let Some(hook) = mouse_hook {
            let _ = UnhookWindowsHookEx(hook);
        }
        if let Some(hook) = keyboard_hook {
            let _ = UnhookWindowsHookEx(hook);
        }
        HOOK_THREAD_ID.store(0, Ordering::Release);
    }
}

fn report_install(result: Result<(), u32>) {
    if let Some(sender) = install_sender()
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
        .take()
    {
        let _ = sender.send(result);
    }
}

unsafe extern "system" fn keyboard_proc(code: i32, wparam: WPARAM, lparam: LPARAM) -> LRESULT {
    if code == HC_ACTION_I32 {
        let data = &*(lparam.0 as *const KBDLLHOOKSTRUCT);
        apply_key_event(
            wparam.0 as u32,
            data.vkCode,
            data.flags.0,
            super::COUNT_KEY_REPEAT.load(Ordering::Relaxed),
            &REPEAT_FILTER,
        );
    }
    CallNextHookEx(None, code, wparam, lparam)
}

unsafe extern "system" fn mouse_proc(code: i32, wparam: WPARAM, lparam: LPARAM) -> LRESULT {
    if code == HC_ACTION_I32 {
        let data = &*(lparam.0 as *const MSLLHOOKSTRUCT);
        apply_mouse_event(
            wparam.0 as u32,
            data.pt.x,
            data.pt.y,
            data.flags & LLMHF_INJECTED,
            &MOUSE_MOVE_STATE,
        );
    }
    CallNextHookEx(None, code, wparam, lparam)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    #[ignore = "requires real Win32 hook installation and system input"]
    fn installs_and_uninstalls_real_hooks() {
        start().expect("hook installation should succeed");
        assert!(is_running());
        stop();
        assert!(!is_running());
        assert!(hook_thread()
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .is_none());
        start().expect("restart after stop should succeed");
        assert!(is_running());
        stop();
        assert!(!is_running());
    }
}
