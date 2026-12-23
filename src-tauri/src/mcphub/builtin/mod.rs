use super::protocol::ToolDef;
use std::collections::{HashMap, HashSet};
use std::sync::{Arc, Mutex};

pub const SERVERS_SERVER: &str = "servers";

pub fn is_builtin(server: &str) -> bool {
    server == SERVERS_SERVER
}
pub fn server_names() -> Vec<&'static str> {
    vec![SERVERS_SERVER]
}

pub fn merge(servers: &mut HashMap<String, Vec<ToolDef>>) {
    for name in server_names() {
        servers.insert(name.into(), tool_defs(name));
    }
}

/// Only the transport creates this capability after checking the live session and token.
#[derive(Clone, Default)]
pub struct Client {
    pub name: Option<String>,
    pub shells: Arc<Mutex<HashSet<String>>>,
}

pub fn tool_defs(_server: &str) -> Vec<ToolDef> {
    Vec::new()
}
pub fn default_enabled(_server: &str, _tool: &str) -> Option<bool> {
    None
}
pub async fn call_tool(
    _app: &tauri::AppHandle,
    _server: &str,
    _tool: &str,
    _arguments: serde_json::Value,
    _client: &Client,
) -> Result<serde_json::Value, String> {
    Err("not-found: Unknown builtin tool".into())
}
