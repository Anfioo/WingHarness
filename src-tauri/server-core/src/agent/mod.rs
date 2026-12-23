mod capture;

use crate::{
    AgentPolicy, AgentRunResult, AgentShellSession, AgentTerminalPrefs, ServerError, ServerResult,
    ServerState,
};

#[derive(Default)]
pub struct AgentRegistry {}

pub async fn shell_open(
    _state: &ServerState,
    _profile_id: String,
    _agent: String,
    _name: String,
    _cols: u16,
    _rows: u16,
) -> ServerResult<AgentShellSession> {
    Err(ServerError::not_implemented())
}

pub async fn shell_run(
    _state: &ServerState,
    _session_id: String,
    _command: String,
    _timeout_ms: Option<u64>,
) -> ServerResult<AgentRunResult> {
    Err(ServerError::not_implemented())
}

pub async fn shell_interrupt(
    _state: &ServerState,
    _session_id: String,
) -> ServerResult<AgentShellSession> {
    Err(ServerError::not_implemented())
}

pub async fn shell_close(_state: &ServerState, _session_id: String) -> ServerResult<()> {
    Err(ServerError::not_implemented())
}

pub async fn shell_takeover(
    _state: &ServerState,
    _session_id: String,
    _takeover: bool,
) -> ServerResult<AgentShellSession> {
    Err(ServerError::not_implemented())
}

pub async fn shell_set_policy(
    _state: &ServerState,
    _session_id: String,
    _policy: AgentPolicy,
) -> ServerResult<AgentShellSession> {
    Err(ServerError::not_implemented())
}

pub async fn shell_approve(
    _state: &ServerState,
    _session_id: String,
    _request_id: String,
    _allow: bool,
) -> ServerResult<()> {
    Err(ServerError::not_implemented())
}

pub fn shell_list(_state: &ServerState) -> ServerResult<Vec<AgentShellSession>> {
    Err(ServerError::not_implemented())
}

pub fn shell_state(_state: &ServerState, _session_id: String) -> ServerResult<AgentShellSession> {
    Err(ServerError::not_implemented())
}

pub async fn prefs_get(_state: &ServerState) -> ServerResult<AgentTerminalPrefs> {
    Err(ServerError::not_implemented())
}

pub async fn prefs_set(
    _state: &ServerState,
    _prefs: AgentTerminalPrefs,
) -> ServerResult<AgentTerminalPrefs> {
    Err(ServerError::not_implemented())
}
