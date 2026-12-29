//! The task manager page's thin command surface.
//!
//! Every command is registered in four places: `invoke.rs`, `build.rs`,
//! `capabilities/default.json` and the generated permission files. Commands
//! only move small values around: sampling happens on its own thread, and
//! process actions run locally first, with the service consulted only when the
//! host's own rights fall short.

use argus_core::actions::{self, ActionError, Priority, TreeKillReport};
use argus_core::collector::Snapshot;
use argus_core::connections;
use argus_core::details::{self, ProcessDetails};
use argus_core::filelock::{self, LockReport};
use argus_core::history;
use argus_core::models::{
    ArgusSettings, Connection, HistoryMoment, HistoryPoint, HistoryUsage, StartupItem,
};
use argus_core::services::{ServiceAction, ServiceInfo, StartType};
use argus_core::startup;
use argus_core::{ArgusError, ArgusErrorCode};
use argus_service::{Operation, Reply, Routed, ServiceStatus};
use base64::Engine as _;
use tauri::ipc::Channel;
use tauri::{Emitter, State};

use crate::argus::{service, store, ArgusState};

#[tauri::command]
pub fn argus_snapshot_start(
    state: State<'_, ArgusState>,
    channel: Channel<Snapshot>,
    interval_ms: u64,
) -> Result<(), ArgusError> {
    // Keep the background fields: this command only changes the foreground
    // interval.
    let settings = {
        let mut settings = state.settings().clone();
        settings.interval_ms = interval_ms;
        settings.clamped()
    };
    // The page may also be the first thing to start the thread; applying the
    // settings afterwards gives a freshly spawned thread the background
    // interval and the history directory as well.
    {
        let mut sampler = state.sampler();
        if sampler.is_none() {
            *sampler = Some(crate::argus::sampler::Sampler::spawn(state.meta.clone()));
        }
        let subscribe = |running: &crate::argus::sampler::Sampler| {
            running.send(crate::argus::sampler::Control::Subscribe(
                channel.clone(),
                settings.interval_ms,
            ))
        };
        // The previous page may have gone away without a stop, in which case
        // the thread exited by itself; its handle is dead, so replace it
        // instead of leaving this page subscribed to nothing.
        if !sampler.as_ref().is_some_and(subscribe) {
            *sampler = Some(crate::argus::sampler::Sampler::spawn(state.meta.clone()));
            if let Some(running) = sampler.as_ref() {
                subscribe(running);
            }
        }
    }
    state.apply_settings(&settings);
    Ok(())
}

/// The process icon at `id` as a data URL, or `null` when it is not cached
/// yet. Icons are resolved off the sampling thread, so a row may name an id
/// before its PNG exists; the next snapshot resolves it.
#[tauri::command(async)]
pub fn argus_icon(state: State<'_, ArgusState>, id: u32) -> Option<String> {
    state.meta.icon_png(id).map(|png| {
        format!(
            "data:image/png;base64,{}",
            base64::engine::general_purpose::STANDARD.encode(&png)
        )
    })
}

#[tauri::command]
pub fn argus_snapshot_stop(state: State<'_, ArgusState>) -> Result<(), ArgusError> {
    // With background monitoring on, the page only drops its subscription: the
    // sampler keeps feeding the history recorder.
    if state.settings().background_monitoring {
        state.unsubscribe_sampler();
    } else {
        state.stop_sampler();
    }
    Ok(())
}

#[tauri::command]
pub fn argus_set_interval(
    state: State<'_, ArgusState>,
    interval_ms: u64,
) -> Result<ArgusSettings, ArgusError> {
    // Only the foreground interval changes; the background fields survive.
    let settings = {
        let mut settings = state.settings().clone();
        settings.interval_ms = interval_ms;
        settings.clamped()
    };
    let settings = store::set(settings)?;
    *state.settings() = settings.clone();
    state.send(crate::argus::sampler::Control::SetInterval(
        settings.interval_ms,
    ));
    Ok(settings)
}

#[tauri::command]
pub fn argus_refresh(state: State<'_, ArgusState>) -> Result<(), ArgusError> {
    state.refresh();
    Ok(())
}

#[tauri::command]
pub fn argus_settings_get(state: State<'_, ArgusState>) -> Result<ArgusSettings, ArgusError> {
    let settings = store::get()?;
    *state.settings() = settings.clone();
    Ok(settings)
}

#[tauri::command]
pub fn argus_settings_set(
    app: tauri::AppHandle,
    state: State<'_, ArgusState>,
    settings: ArgusSettings,
) -> Result<ArgusSettings, ArgusError> {
    let settings = store::set(settings)?;
    *state.settings() = settings.clone();
    state.apply_settings(&settings);
    app.emit("argus-settings-changed", &settings)
        .map_err(|error| ArgusError::internal(format!("Could not broadcast settings: {error}")))?;
    Ok(settings)
}

#[tauri::command(async)]
pub fn argus_startup_list(state: State<'_, ArgusState>) -> Vec<StartupItem> {
    startup::list(&state.meta)
}

#[tauri::command(async)]
pub fn argus_startup_set_enabled(id: String, enabled: bool) -> Result<(), ArgusError> {
    startup::set_enabled(&id, enabled).map_err(map_action_error)
}

#[tauri::command(async)]
pub fn argus_connections_list() -> Vec<Connection> {
    connections::list()
}

#[tauri::command(async)]
pub fn argus_connections_close(
    local_address: String,
    local_port: u16,
    remote_address: String,
    remote_port: u16,
) -> Result<(), ArgusError> {
    service::close_connection(local_address, local_port, remote_address, remote_port)
}

#[tauri::command(async)]
pub fn argus_history_range() -> Option<(i64, i64)> {
    let dir = history::dir().ok()?;
    history::range(&dir)
}

#[tauri::command(async)]
pub fn argus_history_series(from: i64, to: i64, buckets: u32) -> Vec<HistoryPoint> {
    let Ok(dir) = history::dir() else {
        return Vec::new();
    };
    history::series(&dir, from, to, buckets as usize)
}

#[tauri::command(async)]
pub fn argus_history_moment(ts: i64) -> Option<HistoryMoment> {
    let dir = history::dir().ok()?;
    history::moment(&dir, ts)
}

#[tauri::command(async)]
pub fn argus_history_usage() -> HistoryUsage {
    let Ok(dir) = history::dir() else {
        return HistoryUsage::default();
    };
    history::usage(&dir)
}

#[tauri::command(async)]
pub fn argus_history_clear(state: State<'_, ArgusState>) -> Result<(), ArgusError> {
    state.clear_history()
}

#[tauri::command]
pub fn argus_set_background_monitoring(
    app: tauri::AppHandle,
    state: State<'_, ArgusState>,
    enabled: bool,
) -> Result<ArgusSettings, ArgusError> {
    let settings = {
        let mut settings = state.settings().clone();
        settings.background_monitoring = enabled;
        settings
    };
    let settings = store::set(settings)?;
    *state.settings() = settings.clone();
    state.apply_settings(&settings);
    app.emit("argus-settings-changed", &settings)
        .map_err(|error| ArgusError::internal(format!("Could not broadcast settings: {error}")))?;
    Ok(settings)
}

/// Replaces the favorite ports shown by the connections tab. Only settings
/// change: the sampler's interval and background mode stay as they are.
#[tauri::command]
pub fn argus_set_pinned_ports(
    app: tauri::AppHandle,
    state: State<'_, ArgusState>,
    ports: Vec<u16>,
) -> Result<ArgusSettings, ArgusError> {
    let settings = {
        let mut settings = state.settings().clone();
        settings.pinned_ports = ports;
        settings.clamped()
    };
    let settings = store::set(settings)?;
    *state.settings() = settings.clone();
    app.emit("argus-settings-changed", &settings)
        .map_err(|error| ArgusError::internal(format!("Could not broadcast settings: {error}")))?;
    Ok(settings)
}

#[tauri::command(async)]
pub fn argus_process_details(pid: u32) -> Result<ProcessDetails, ArgusError> {
    if !details::exists(pid) {
        return Err(ArgusError::new(
            ArgusErrorCode::NotFound,
            "The process has already exited.",
        ));
    }
    // The page only knows the PID; resolve the image path here so the version
    // resource can be read on demand.
    let path = details::image_path_of(pid);
    Ok(details::query(pid, path.as_deref()))
}

#[tauri::command(async)]
pub fn argus_kill_process(
    state: State<'_, ArgusState>,
    pid: u32,
    create_time: i64,
    force: bool,
) -> Result<(), ArgusError> {
    if pid == std::process::id() {
        return Err(ArgusError::invalid_input(
            "The task manager cannot end its own process.",
        ));
    }
    let result = route_operation(
        &state,
        || actions::terminate(pid, create_time, force),
        Operation::Terminate {
            pid,
            create_time,
            force,
        },
        |reply| match reply {
            Reply::Done => Ok(()),
            Reply::Error(error) => Err(map_action_error(error)),
            other => Err(unexpected_reply(other)),
        },
    );
    state.refresh();
    result
}

#[tauri::command(async)]
pub fn argus_kill_process_tree(
    state: State<'_, ArgusState>,
    pid: u32,
    create_time: i64,
) -> Result<TreeKillReport, ArgusError> {
    if pid == std::process::id() {
        return Err(ArgusError::invalid_input(
            "The task manager cannot end its own process.",
        ));
    }
    let result =
        actions::terminate_tree_with(
            pid,
            create_time,
            |pid, create_time| match actions::terminate(pid, create_time, false) {
                Ok(()) => Ok(()),
                Err(ActionError::AccessDenied) if !state.elevated => {
                    match argus_service::route(Operation::Terminate {
                        pid,
                        create_time,
                        force: false,
                    }) {
                        Routed::Replied(Reply::Done) => Ok(()),
                        Routed::Replied(Reply::Error(error)) => Err(error),
                        Routed::Replied(other) => Err(ActionError::Os(format!(
                            "unexpected reply from the privileged service: {other:?}"
                        ))),
                        Routed::Outdated => Err(ActionError::ServiceOutdated),
                        Routed::Absent | Routed::Denied => Err(ActionError::AccessDenied),
                    }
                }
                Err(error) => Err(error),
            },
        )
        .map_err(|error| match error {
            ActionError::ServiceOutdated => service_outdated(),
            other => map_action_error(other),
        });
    state.refresh();
    result
}

#[tauri::command(async)]
pub fn argus_set_priority(
    state: State<'_, ArgusState>,
    pid: u32,
    create_time: i64,
    priority: Priority,
) -> Result<Priority, ArgusError> {
    let result = route_operation(
        &state,
        || actions::set_priority(pid, create_time, priority),
        Operation::Priority {
            pid,
            create_time,
            priority,
        },
        |reply| match reply {
            Reply::Priority(actual) => Ok(actual),
            Reply::Error(error) => Err(map_action_error(error)),
            other => Err(unexpected_reply(other)),
        },
    );
    state.refresh();
    result
}

#[tauri::command(async)]
pub fn argus_set_efficiency(
    state: State<'_, ArgusState>,
    pid: u32,
    create_time: i64,
    on: bool,
) -> Result<(), ArgusError> {
    let result = route_operation(
        &state,
        || actions::set_efficiency_mode(pid, create_time, on),
        Operation::Efficiency {
            pid,
            create_time,
            on,
        },
        |reply| match reply {
            Reply::Done => Ok(()),
            Reply::Error(error) => Err(map_action_error(error)),
            other => Err(unexpected_reply(other)),
        },
    );
    state.refresh();
    result
}

// The status probe may have to wait for the service pipe (a few seconds when
// it is running but unresponsive), so it must not block the main thread.
#[tauri::command(async)]
pub fn argus_service_status() -> Result<ServiceStatus, ArgusError> {
    service::status()
}

#[tauri::command(async)]
pub fn argus_service_manage(
    state: State<'_, ArgusState>,
    action: String,
) -> Result<ServiceStatus, ArgusError> {
    let status = service::manage(&action)?;
    state.refresh();
    Ok(status)
}

/// Every service the SCM knows about, with its cached configuration.
#[tauri::command(async)]
pub fn argus_services_list(state: State<'_, ArgusState>) -> Result<Vec<ServiceInfo>, ArgusError> {
    state.services.list().map_err(map_action_error)
}

/// Starts, stops or restarts one service, locally first and through the
/// privileged service when the account's own rights are not enough.
#[tauri::command(async)]
pub fn argus_service_control(
    state: State<'_, ArgusState>,
    name: String,
    action: ServiceAction,
) -> Result<(), ArgusError> {
    let result = route_operation(
        &state,
        || state.services.control(&name, action),
        Operation::ControlService {
            name: name.clone(),
            action,
        },
        |reply| match reply {
            Reply::Done => Ok(()),
            Reply::Error(error) => Err(map_action_error(error)),
            other => Err(unexpected_reply(other)),
        },
    );
    // A control action can change the service's PID, and the cached
    // configuration may be stale after a restart.
    if result.is_ok() {
        state.services.invalidate(&name);
    }
    state.refresh();
    result
}

/// Changes a service's start type; changing one needs `SERVICE_CHANGE_CONFIG`,
/// which the privileged service holds.
#[tauri::command(async)]
pub fn argus_service_start_type(
    state: State<'_, ArgusState>,
    name: String,
    start_type: StartType,
) -> Result<(), ArgusError> {
    let result = route_operation(
        &state,
        || state.services.set_start_type(&name, start_type),
        Operation::ServiceStartType {
            name: name.clone(),
            start_type,
        },
        |reply| match reply {
            Reply::Done => Ok(()),
            Reply::Error(error) => Err(map_action_error(error)),
            other => Err(unexpected_reply(other)),
        },
    );
    if result.is_ok() {
        state.services.invalidate(&name);
    }
    result
}

/// Opens the Windows Services console. It is a separate process, so the page
/// does not wait for it.
#[tauri::command]
pub fn argus_services_console() -> Result<(), ArgusError> {
    std::process::Command::new("mmc.exe")
        .arg("services.msc")
        .spawn()
        .map(|_| ())
        .map_err(|error| ArgusError::internal(format!("Could not open Services: {error}")))
}

/// Finds the processes holding the given files or folders using Restart
/// Manager, supplemented by an on-demand handle scan in a disposable helper.
#[tauri::command(async)]
pub fn argus_find_lockers(paths: Vec<String>) -> Result<LockReport, ArgusError> {
    if paths.is_empty() {
        return Err(ArgusError::invalid_input("No file or folder was provided."));
    }
    let missing = paths.iter().any(|p| !std::path::Path::new(p).exists());
    if missing {
        return Err(ArgusError::new(
            ArgusErrorCode::NotFound,
            "The file or folder no longer exists.",
        ));
    }
    let base = filelock::find_lockers(&paths);
    let handles = match argus_service::route(Operation::FindHandles {
        paths: paths.clone(),
    }) {
        Routed::Replied(Reply::Handles(report)) => report,
        _ => crate::argus::handle_scan::scan_local(paths),
    };
    LockReport::combine(base, handles).map_err(|error| match error.code {
        ArgusErrorCode::NotFound => error,
        _ => ArgusError {
            code: ArgusErrorCode::Internal,
            message: "The file lock query failed.".into(),
            detail: Some(error.message),
        },
    })
}

/// Native file or folder picker for the file-lock dialog.
#[tauri::command]
pub fn argus_pick_path(app: tauri::AppHandle, folder: bool) -> Option<String> {
    use tauri_plugin_dialog::DialogExt;
    let dialog = app.dialog().file();
    let picked = if folder {
        dialog.blocking_pick_folder()
    } else {
        dialog.blocking_pick_file()
    };
    picked
        .and_then(|p| p.into_path().ok())
        .map(|p| p.to_string_lossy().into_owned())
}

/// Runs an operation with the host's own rights first. When the host is denied
/// and is not elevated, the same operation is handed to the privileged service;
/// the service's answer is authoritative and the host never retries locally.
fn route_operation<T>(
    state: &ArgusState,
    local: impl FnOnce() -> Result<T, ActionError>,
    operation: Operation,
    on_reply: impl FnOnce(Reply) -> Result<T, ArgusError>,
) -> Result<T, ArgusError> {
    match local() {
        Ok(value) => Ok(value),
        Err(ActionError::AccessDenied) if !state.elevated => {
            match argus_service::route(operation) {
                Routed::Replied(reply) => on_reply(reply),
                Routed::Outdated => Err(service_outdated()),
                Routed::Absent => Err(service_absent()),
                Routed::Denied => Err(ArgusError::new(
                    ArgusErrorCode::AccessDenied,
                    "The privileged service refused to change this process.",
                )),
            }
        }
        Err(error) => Err(map_action_error(error)),
    }
}

fn service_outdated() -> ArgusError {
    ArgusError::new(
        ArgusErrorCode::ServiceUnavailable,
        "The privileged service speaks an incompatible protocol; updating it is required.",
    )
}

fn service_absent() -> ArgusError {
    ArgusError::new(
        ArgusErrorCode::AccessDenied,
        "Access denied. Install or start the privileged service to change protected processes.",
    )
}

fn unexpected_reply(reply: Reply) -> ArgusError {
    ArgusError::internal(format!(
        "Unexpected reply from the privileged service: {reply:?}"
    ))
}

/// The page's stable error surface: the UI branches on `code`, and `message`
/// is an English fallback for anything it does not know.
fn map_action_error(error: ActionError) -> ArgusError {
    match error {
        ActionError::AccessDenied => ArgusError::new(
            ArgusErrorCode::AccessDenied,
            "Access denied. Administrator rights are required for this process.",
        ),
        ActionError::Critical => ArgusError::new(
            ArgusErrorCode::AccessDenied,
            "This is a critical process; terminating it would crash the system.",
        ),
        ActionError::Refused => ArgusError::new(
            ArgusErrorCode::AccessDenied,
            "The operation was refused for this process.",
        ),
        ActionError::ServiceOutdated => ArgusError::new(
            ArgusErrorCode::AccessDenied,
            "The privileged service is out of date; updating it is required.",
        ),
        ActionError::NotFound => ArgusError::new(
            ArgusErrorCode::NotFound,
            "The process has already exited or its PID was reused.",
        ),
        ActionError::Os(message) => ArgusError {
            code: ArgusErrorCode::Internal,
            message: "The process operation failed.".into(),
            detail: Some(message),
        },
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn argus_errors_serialize_with_kebab_case_codes() {
        let error = ArgusError::new(ArgusErrorCode::NotFound, "gone");
        assert_eq!(
            serde_json::to_value(&error).unwrap(),
            serde_json::json!({ "code": "not-found", "message": "gone" })
        );
        let internal = map_action_error(ActionError::Os("boom".into()));
        assert_eq!(
            serde_json::to_value(&internal).unwrap(),
            serde_json::json!({
                "code": "internal",
                "message": "The process operation failed.",
                "detail": "boom",
            })
        );
    }

    #[test]
    fn action_errors_map_to_the_documented_codes() {
        let code = |error: ActionError| match map_action_error(error).code {
            ArgusErrorCode::NotFound => "not-found",
            ArgusErrorCode::InvalidInput => "invalid-input",
            ArgusErrorCode::AccessDenied => "access-denied",
            ArgusErrorCode::ServiceUnavailable => "service-unavailable",
            ArgusErrorCode::Internal => "internal",
        };
        assert_eq!(code(ActionError::AccessDenied), "access-denied");
        assert_eq!(code(ActionError::Critical), "access-denied");
        assert_eq!(code(ActionError::Refused), "access-denied");
        assert_eq!(code(ActionError::ServiceOutdated), "access-denied");
        assert_eq!(code(ActionError::NotFound), "not-found");
        assert_eq!(code(ActionError::Os("x".into())), "internal");
    }
}
