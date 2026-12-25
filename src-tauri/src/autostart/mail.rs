//! The mail engine's background sync loop.
//!
//! While the mail module switch is on, one loop refreshes every enabled account
//! on the interval from the mail settings and raises a notification when new
//! messages arrived and the `/one-mail` page is not in front of the user. The
//! page notifies for itself while it is open, so the Rust side stays quiet there
//! (D21).
//!
//! A busy sync (the page started one) and a locked vault are normal: both are
//! logged and retried on the next cycle. Neither stops the loop.

use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Mutex, OnceLock};
use std::time::Duration;

use tauri::{AppHandle, Manager};
use tokio_util::sync::CancellationToken;

use one_mail_core::error::OneMailErrorCode;
use one_mail_core::models::{OneMailSettings, SyncInput, SyncMode};
use one_mail_core::state::OneMailState;

/// The settings document refuses anything outside this range, but a hand-edited
/// file could still hold one; the loop clamps rather than spinning.
const MIN_INTERVAL_MINUTES: u64 = 1;
const MAX_INTERVAL_MINUTES: u64 = 1440;
/// Used when the settings cannot be read at all.
const DEFAULT_INTERVAL_MINUTES: u64 = 5;

struct MailLoop {
    cancel: CancellationToken,
    generation: u64,
}

static LOOP_HANDLE: OnceLock<Mutex<Option<MailLoop>>> = OnceLock::new();
static GENERATION: AtomicU64 = AtomicU64::new(0);

fn handle() -> &'static Mutex<Option<MailLoop>> {
    LOOP_HANDLE.get_or_init(|| Mutex::new(None))
}

fn next_generation() -> u64 {
    GENERATION.fetch_add(1, Ordering::SeqCst) + 1
}

/// Starts the loop when mail startup is on, stops it when it is off, and
/// leaves a running loop alone otherwise.
pub fn reconcile(app: &AppHandle) {
    let enabled = crate::config::load().autostart.modules.mail;
    let slot = handle();
    let mut guard = match slot.lock() {
        Ok(guard) => guard,
        Err(poisoned) => poisoned.into_inner(),
    };

    if enabled {
        if guard.is_some() {
            return;
        }
        let generation = next_generation();
        let cancel = CancellationToken::new();
        *guard = Some(MailLoop {
            cancel: cancel.clone(),
            generation,
        });
        drop(guard);
        tauri::async_runtime::spawn(run_loop(app.clone(), generation, cancel));
    } else if let Some(existing) = guard.take() {
        existing.cancel.cancel();
    }
}

pub fn is_running() -> bool {
    match handle().lock() {
        Ok(guard) => guard.is_some(),
        Err(poisoned) => poisoned.into_inner().is_some(),
    }
}

async fn run_loop(app: AppHandle, generation: u64, cancel: CancellationToken) {
    loop {
        // A loop cancelled before its task got to run must not sync once first.
        if cancel.is_cancelled() {
            break;
        }
        // Re-read on every cycle: the user may change the interval or turn
        // notifications off while the loop is already running.
        let settings = one_mail_core::settings::read().unwrap_or_default();
        sync_once(&app, &settings).await;

        let sleep = Duration::from_secs(interval_minutes(Some(&settings)).saturating_mul(60));
        tokio::select! {
            _ = tokio::time::sleep(sleep) => {}
            _ = cancel.cancelled() => break,
        }
    }

    // Only clear the handle this loop owns: a newer loop may have replaced it
    // while this one was shutting down.
    let slot = handle();
    let mut guard = match slot.lock() {
        Ok(guard) => guard,
        Err(poisoned) => poisoned.into_inner(),
    };
    if guard.as_ref().map(|loop_state| loop_state.generation) == Some(generation) {
        *guard = None;
    }
}

async fn sync_once(app: &AppHandle, settings: &OneMailSettings) {
    let Some(state) = app.try_state::<OneMailState>() else {
        eprintln!("autostart_mail_sync_skipped reason=no-state");
        return;
    };

    let input = SyncInput {
        account_id: None,
        mode: SyncMode::Refresh,
    };

    match one_mail_core::sync::start(state.inner(), input).await {
        Ok(report) => {
            if report.new_message_count > 0 && settings.notify_on_new_mail && !mail_page_open(app) {
                notify_new_mail(app, report.new_message_count);
            }
        }
        Err(error) => match error.code {
            // Normal states, not failures: the page is syncing, or the vault is
            // still locked. The next cycle tries again.
            OneMailErrorCode::Busy | OneMailErrorCode::VaultLocked => {
                eprintln!("autostart_mail_sync_skipped code={:?}", error.code);
            }
            _ => {
                eprintln!(
                    "autostart_mail_sync_failed code={:?} message={}",
                    error.code, error.message
                );
            }
        },
    }
}

fn notify_new_mail(app: &AppHandle, count: u32) {
    let title = app.package_info().name.clone();
    let body = if count == 1 {
        "1 new message".to_string()
    } else {
        format!("{count} new messages")
    };
    if let Err(error) = tauri_plugin_notification::NotificationExt::notification(app)
        .builder()
        .title(title)
        .body(body)
        // Clicking the toast brings the main window to the mail page.
        .extra("route", "/one-mail")
        .show()
    {
        eprintln!("autostart_mail_notification_failed error={error}");
    }
}

/// Whether the user is looking at the mail page; it raises its own notification.
fn mail_page_open(app: &AppHandle) -> bool {
    app.get_webview_window("main")
        .and_then(|window| window.url().ok())
        .map(|url| url.path() == "/one-mail")
        .unwrap_or(false)
}

/// The interval in minutes, clamped to what the engine accepts. `None` is a
/// settings document that could not be read.
fn interval_minutes(settings: Option<&OneMailSettings>) -> u64 {
    match settings {
        Some(settings) => (settings.refresh_interval_minutes as u64)
            .clamp(MIN_INTERVAL_MINUTES, MAX_INTERVAL_MINUTES),
        None => DEFAULT_INTERVAL_MINUTES,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn settings(minutes: u32) -> OneMailSettings {
        OneMailSettings {
            refresh_interval_minutes: minutes,
            ..OneMailSettings::default()
        }
    }

    #[test]
    fn a_missing_settings_document_uses_the_default() {
        assert_eq!(interval_minutes(None), 5);
    }

    #[test]
    fn the_interval_is_clamped_to_the_engine_range() {
        assert_eq!(interval_minutes(Some(&settings(15))), 15);
        assert_eq!(interval_minutes(Some(&settings(0))), 1);
        assert_eq!(interval_minutes(Some(&settings(2000))), 1440);
    }
}
