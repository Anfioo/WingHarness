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

mod servers;

pub fn tool_defs(server: &str) -> Vec<ToolDef> {
    if is_builtin(server) {
        servers::defs()
    } else {
        vec![]
    }
}
pub fn default_enabled(server: &str, tool: &str) -> Option<bool> {
    if is_builtin(server) {
        servers::default_enabled(tool)
    } else {
        None
    }
}
pub async fn call_tool(
    app: &tauri::AppHandle,
    server: &str,
    tool: &str,
    arguments: serde_json::Value,
    client: &Client,
) -> Result<serde_json::Value, String> {
    if !is_builtin(server) {
        return Err("not-found: Unknown builtin provider".into());
    }
    servers::call(app, tool, arguments, client).await
}

#[test]
fn catalog_defaults_annotations_and_cache_replacement() {
    let old: ToolDef = serde_json::from_str(r#"{"name":"stale"}"#).unwrap();
    assert!(old.annotations.is_none());
    let mut map = HashMap::from([
        ("servers".into(), vec![old.clone()]),
        ("external".into(), vec![old]),
    ]);
    merge(&mut map);
    merge(&mut map);
    assert_eq!(map["external"][0].name, "stale");
    let mut names = HashSet::new();
    let mut enabled = 0;
    for def in &map["servers"] {
        assert!(names.insert(&def.name));
        let on = default_enabled("servers", &def.name).unwrap();
        assert_eq!(
            !on,
            matches!(
                def.name.as_str(),
                "sftp_mkdir" | "sftp_delete" | "sftp_rename" | "sftp_write_text" | "sftp_edit_text"
            )
        );
        enabled += usize::from(on);
        let decoded: ToolDef = serde_json::from_value(serde_json::json!(def)).unwrap();
        let flags = decoded.annotations.unwrap();
        let read = on && (!def.name.starts_with("shell_") || def.name == "shell_list");
        assert_eq!(flags["readOnlyHint"], read);
        assert_eq!(flags["destructiveHint"], !read);
    }
    assert_eq!((names.len(), enabled), (17, 12));
    assert_eq!(server_names(), vec!["servers"]);
    assert!(tool_defs("external").is_empty());
    assert_eq!(default_enabled("external", "profiles_list"), None);
    assert_eq!(default_enabled("servers", "shell_run"), Some(true));
    assert_eq!(default_enabled("servers", "sftp_write_text"), Some(false));
    let shell = tool_defs("servers")
        .into_iter()
        .find(|t| t.name == "shell_open")
        .unwrap();
    assert_eq!(
        shell.input_schema["required"],
        serde_json::json!(["profile_id", "name"])
    );
    assert!(shell.input_schema["properties"].get("agent").is_some());
}
