mod capture;
mod policy;
mod prefs;
mod session;

use crate::{
    events, AgentPolicy, AgentRunResult, AgentShellSession, AgentTerminalPrefs, ServerError,
    ServerResult, ServerState,
};
pub use session::AgentRegistry;
pub(crate) use session::Control;
use std::time::Duration;
use tauri::{Emitter, Manager};
use tokio::time::{timeout_at, Instant};

const WINDOW: &str = "server-manager";
const APPROVAL: Duration = Duration::from_secs(110);
fn unavailable() -> ServerError {
    ServerError::internal("The server terminal window is unavailable.")
}
pub(crate) fn send(
    app: &tauri::AppHandle,
    event: &str,
    payload: impl serde::Serialize + Clone,
) -> ServerResult<()> {
    app.emit_to(tauri::EventTarget::webview_window(WINDOW), event, payload)
        .map_err(|_| unavailable())
}
fn visible(app: &tauri::AppHandle) -> ServerResult<()> {
    let window = app.get_webview_window(WINDOW).ok_or_else(unavailable)?;
    if !window.is_visible().unwrap_or(false) || window.is_minimized().unwrap_or(true) {
        return Err(unavailable());
    }
    Ok(())
}
fn ensure_server_window(
    app: &tauri::AppHandle,
    profile: &str,
    session_id: &str,
) -> ServerResult<()> {
    let window = if let Some(w) = app.get_webview_window(WINDOW) {
        w
    } else {
        let encode = |value: &str| {
            value
                .bytes()
                .map(|b| format!("%{b:02X}"))
                .collect::<String>()
        };
        let url = format!(
            "/server-window?profile={}&sessionId={}",
            encode(profile),
            encode(session_id)
        );
        tauri::WebviewWindowBuilder::new(app, WINDOW, tauri::WebviewUrl::App(url.into()))
            .title("Server manager")
            .inner_size(1280., 860.)
            .min_inner_size(1024., 700.)
            .decorations(false)
            .transparent(true)
            .shadow(false)
            .resizable(true)
            .minimizable(true)
            .maximizable(true)
            .build()
            .map_err(|_| unavailable())?
    };
    window
        .unminimize()
        .and_then(|_| window.show())
        .and_then(|_| window.set_focus())
        .map_err(|_| unavailable())?;
    send(
        app,
        events::SERVER_OPEN_PROFILE,
        serde_json::json!({"profileId":profile,"sessionId":session_id}),
    )?;
    visible(app)
}

pub async fn shell_open(
    state: &ServerState,
    profile_id: String,
    agent: String,
    name: String,
    cols: u16,
    rows: u16,
) -> ServerResult<AgentShellSession> {
    if profile_id.trim().is_empty() {
        return Err(ServerError::not_found(&profile_id));
    }
    let (agent, name) = (agent.trim(), name.trim());
    if [agent, name]
        .iter()
        .any(|v| v.is_empty() || v.chars().count() > 64 || v.chars().any(char::is_control))
    {
        return Err(ServerError::invalid_input("Invalid terminal name."));
    }
    let prefs = prefs_get(state).await?;
    let policy = prefs
        .profile_policies
        .as_ref()
        .and_then(|m| m.get(&profile_id))
        .copied()
        .unwrap_or(prefs.default_policy);
    let app = state.app.clone();
    let control = state.agents.create(
        Some(Box::new(move |session, action| match action {
            Some(action) => send(
                &app,
                events::SERVER_AGENT_SESSION,
                events::AgentSessionEvent {
                    action,
                    session: session.clone(),
                },
            ),
            None => send(&app, events::SERVER_AGENT_STATE, session.clone()),
        })),
        profile_id.clone(),
        agent.into(),
        name.into(),
        policy,
    );
    state.connections.attach_app(state.app.clone());
    let outcome = state
        .connections
        .connect_agent(&profile_id, cols, rows, control.clone())
        .await?;
    let opened = ensure_server_window(&state.app, &profile_id, &outcome.session_id)
        .and_then(|_| {
            bind_window(state, &control)?;
            control.register()
        })
        .and_then(|_| control.snapshot());
    if opened.is_err() {
        let _ = state.connections.disconnect(&outcome.session_id).await;
    }
    opened
}

fn bind_window(state: &ServerState, control: &std::sync::Arc<Control>) -> ServerResult<()> {
    if control.inner.lock().unwrap().window_bound {
        return Ok(());
    }
    let window = state
        .app
        .get_webview_window(WINDOW)
        .ok_or_else(unavailable)?;
    control.inner.lock().unwrap().window_bound = true;
    let weak = std::sync::Arc::downgrade(control);
    window.on_window_event(move |event| {
        if matches!(event, tauri::WindowEvent::Destroyed) {
            if let Some(c) = weak.upgrade() {
                c.window_lost();
            }
        }
    });
    Ok(())
}

async fn wait_ready(control: &Control, epoch: u64) -> ServerResult<()> {
    let deadline = Instant::now() + Duration::from_secs(15);
    loop {
        let changed = control.changed.notified();
        {
            let s = control.inner.lock().unwrap();
            s.check(epoch, false)?;
            if s.ready {
                return Ok(());
            }
        }
        timeout_at(deadline, changed)
            .await
            .map_err(|_| unavailable())?;
    }
}

pub async fn shell_run(
    state: &ServerState,
    session_id: String,
    command: String,
    timeout_ms: Option<u64>,
) -> ServerResult<AgentRunResult> {
    let control = state.agents.get(&session_id)?;
    let run = control.begin()?;
    let verdict = policy::evaluate(run.session.policy, &prefs_get(state).await?, &command)?;
    ensure_server_window(&state.app, &run.session.profile_id, &run.session.session_id)?;
    bind_window(state, &control)?;
    wait_ready(&control, run.epoch).await?;
    if verdict == policy::Verdict::NeedsApproval {
        let (deadline, reply) = control.request(run.epoch, command.clone(), APPROVAL)?;
        timeout_at(deadline, reply)
            .await
            .map_err(|_| ServerError::approval_timeout())?
            .map_err(|_| ServerError::approval_denied())??;
        if Instant::now() >= deadline {
            return Err(ServerError::approval_timeout());
        }
    }
    visible(&state.app)?;
    let token = uuid::Uuid::new_v4().simple().to_string();
    let mut data = format!("{command}\n{}\n", capture::marker_command(&token));
    let start = Instant::now();
    let deadline = start + Duration::from_millis(timeout_ms.unwrap_or(30000).clamp(1000, 600000));
    {
        let mut s = control.inner.lock().unwrap();
        s.check(run.epoch, false)?;
        if s.manual {
            let (a, b) = token.split_at(token.len() / 2);
            data = format!(
                r"printf '\036BEGIN%s%s\037' '{a}' '{b}'
{data}"
            );
            s.start_marker = Some(format!("\0\x1eBEGIN{token}\x1f").into_bytes());
        }
        s.capture = Some((run.epoch, capture::SessionCapture::new(&token)));
    }
    let write = state
        .connections
        .write_checked(&session_id, data.as_bytes(), Some((run.epoch, deadline)))
        .await;
    if let Err(error) = write {
        if !matches!(
            error.code,
            crate::ServerErrorCode::TakenOver | crate::ServerErrorCode::ConnectTimeout
        ) {
            return Err(error);
        }
    }
    finish(&control, run.epoch, start, deadline).await
}

async fn finish(
    control: &Control,
    epoch: u64,
    start: Instant,
    deadline: Instant,
) -> ServerResult<AgentRunResult> {
    loop {
        let changed = control.changed.notified();
        let result = {
            let mut s = control.inner.lock().unwrap();
            s.check(s.epoch, s.session.takeover)?;
            let taken_over = s.last_takeover > epoch;
            let cancelled = epoch != s.epoch;
            let code = s
                .capture
                .as_ref()
                .ok_or_else(ServerError::not_connected)?
                .1
                .code;
            if cancelled || code.is_some() || Instant::now() >= deadline {
                Some((s.capture.take().unwrap().1, taken_over, code, cancelled))
            } else {
                None
            }
        };
        if let Some((capture, taken_over, code, cancelled)) = result {
            return Ok(AgentRunResult {
                output: capture.output(),
                exit_code: if taken_over { None } else { code.flatten() },
                timed_out: !cancelled && code.is_none(),
                taken_over,
                duration_ms: start.elapsed().as_millis() as u64,
            });
        }
        let _ = timeout_at(deadline, changed).await;
    }
}

pub async fn shell_interrupt(
    state: &ServerState,
    session_id: String,
) -> ServerResult<AgentShellSession> {
    let c = state.agents.get(&session_id)?;
    let epoch = c.interrupt()?;
    wait_ready(&c, epoch).await?;
    visible(&state.app)?;
    state
        .connections
        .write_checked(
            &session_id,
            b"\x03",
            Some((epoch, Instant::now() + Duration::from_secs(5))),
        )
        .await?;
    c.snapshot()
}
pub async fn shell_close(state: &ServerState, session_id: String) -> ServerResult<()> {
    state.agents.get(&session_id)?.close();
    state.connections.disconnect(&session_id).await
}
pub async fn shell_takeover(
    state: &ServerState,
    session_id: String,
    takeover: bool,
) -> ServerResult<AgentShellSession> {
    state.agents.get(&session_id)?.update(Some(takeover), None)
}
pub async fn shell_set_policy(
    state: &ServerState,
    session_id: String,
    policy: AgentPolicy,
) -> ServerResult<AgentShellSession> {
    state.agents.get(&session_id)?.update(None, Some(policy))
}
pub async fn shell_approve(
    state: &ServerState,
    session_id: String,
    request_id: String,
    allow: bool,
) -> ServerResult<()> {
    state.agents.get(&session_id)?.approve(&request_id, allow)
}
pub fn shell_list(state: &ServerState) -> ServerResult<Vec<AgentShellSession>> {
    Ok(state.agents.list())
}
pub fn shell_state(state: &ServerState, session_id: String) -> ServerResult<AgentShellSession> {
    state.agents.get(&session_id)?.snapshot()
}
pub async fn prefs_get(_state: &ServerState) -> ServerResult<AgentTerminalPrefs> {
    prefs::access(&crate::paths::agent_path()?, None)
}
pub async fn prefs_set(
    _state: &ServerState,
    _prefs: AgentTerminalPrefs,
) -> ServerResult<AgentTerminalPrefs> {
    prefs::access(&crate::paths::agent_path()?, Some(_prefs))
}

#[cfg(test)]
mod tests;
