use super::{Client, ToolDef};
use serde_json::{json, Value};
use server_core::agent::{
    change_delete, change_edit_text, change_mkdir, change_rename, change_write_text,
};
use server_core::{commands::*, ServerError, ServerState};
use tauri::Manager;

#[derive(PartialEq, Clone, Copy)]
enum Kind {
    Read,
    Write,
    Terminal,
}
use Kind::*;

struct Tool(&'static str, Kind, &'static str, &'static [&'static str]);
const TOOLS: &[Tool] = &[
    Tool("profiles_list", Read, "List server profiles without secrets or preferences (read only).", &[]),
    Tool("connection_state", Read, "Read the connection status for profile_id.", &["profile_id"]),
    Tool("sftp_home", Read, "Read the remote home directory for profile_id.", &["profile_id"]),
    Tool("sftp_list", Read, "List remote directory path on profile_id (read only).", &["profile_id", "path"]),
    Tool("sftp_stat", Read, "Read metadata for remote path on profile_id.", &["profile_id", "path"]),
    Tool("sftp_read_text", Read, "Read remote text at path on profile_id. Returns {path, content, modifiedAt, size}.", &["profile_id", "path"]),
    Tool("transfer_list", Read, "List current file transfers (read only).", &[]),
    Tool("shell_list", Read, "List only this client's visible terminals (read only).", &[]),
    Tool("sftp_mkdir", Write, "Create directory path on profile_id. Shows an approval card under the approval policy.", &["profile_id", "path"]),
    Tool("sftp_rename", Write, "Rename remote `from` to `to` on profile_id; may overwrite data. Shows an approval card under the approval policy.", &["profile_id", "from", "to"]),
    Tool("sftp_delete", Write, "Delete remote path on profile_id (set is_dir for a directory). Shows a before/after diff and requires approval under the approval policy.", &["profile_id", "path", "is_dir"]),
    Tool("sftp_write_text", Write, "Write full text content to remote path on profile_id (create or overwrite). Shows a before/after diff and requires approval under the approval policy.", &["profile_id", "path", "content"]),
    Tool("sftp_edit_text", Write, "Replace exact text in remote path on profile_id. old_text must match once unless replace_all is true. Shows a before/after diff and requires approval under the approval policy.", &["profile_id", "path", "old_text", "new_text", "replace_all"]),
    Tool("shell_open", Terminal, "Open a user-visible terminal on profile_id under session policy. Supply a task name and optional agent display label. Commands may change remote state.", &["profile_id", "name", "agent"]),
    Tool("shell_run", Terminal, "Run command in session_id; may modify data or require approval. Takeover or timeout_ms stops waiting, not the process. Returns output, exitCode, timedOut, takenOver, durationMs.", &["session_id", "command", "timeout_ms"]),
    Tool("shell_interrupt", Terminal, "Interrupt the foreground task in session_id; unsaved work may be lost.", &["session_id"]),
    Tool("shell_close", Terminal, "Close terminal session_id; running tasks may be lost.", &["session_id"]),
];

pub(super) fn default_enabled(name: &str) -> Option<bool> {
    TOOLS.iter().find(|t| t.0 == name).map(|t| t.1 != Write)
}

pub(super) fn defs() -> Vec<ToolDef> {
    TOOLS
        .iter()
        .map(|&Tool(name, kind, description, fields)| {
            let mut properties = json!({});
            let mut required = Vec::new();
            for &field in fields {
                properties[field] = match field {
                    "is_dir" | "replace_all" => json!({"type": "boolean"}),
                    "timeout_ms" => json!({"type": "integer", "minimum": 0}),
                    _ => json!({"type": "string"}),
                };
                if !matches!(field, "agent" | "timeout_ms" | "replace_all") {
                    required.push(field);
                }
            }
            ToolDef {
                name: name.into(),
                description: description.into(),
                input_schema: json!({
                    "type": "object", "properties": properties,
                    "required": required, "additionalProperties": false
                }),
                annotations: Some(json!({
                    "readOnlyHint": kind == Read, "destructiveHint": kind != Read
                })),
            }
        })
        .collect()
}

fn message(error: ServerError) -> String {
    let code = json!(error.code);
    let mut text = format!("{}: {}", code.as_str().unwrap_or("internal"), error.message);
    if let Some(detail) = error.detail {
        text.push_str(&format!(" | detail: {detail}"));
    }
    text
}

fn validate(tool: &str, args: &Value, client: &Client) -> Result<(), String> {
    let spec = TOOLS
        .iter()
        .find(|t| t.0 == tool)
        .ok_or("not-found: Unknown builtin tool")?;
    let obj = args
        .as_object()
        .ok_or("invalid-input: Expected an object")?;
    if obj.keys().any(|k| !spec.3.contains(&k.as_str())) {
        return Err("invalid-input: Unexpected parameter".into());
    }
    for &key in spec.3 {
        let value = &args[key];
        let valid = match key {
            "is_dir" => value.is_boolean(),
            "replace_all" => value.is_null() || value.is_boolean(),
            "agent" => value.is_null() || value.is_string(),
            "timeout_ms" => value.is_null() || value.is_u64(),
            "content" | "new_text" => value.is_string(),
            _ => value.as_str().is_some_and(|s| !s.trim().is_empty()),
        };
        if !valid && key == "name" {
            return Err("invalid-input: name is required".into());
        }
        if !valid {
            return Err(format!("invalid-input: {key} is required or invalid"));
        }
    }
    if let Some(id) = args["session_id"].as_str() {
        if !client.shells.lock().unwrap().contains(id) {
            return Err("not-found: Terminal not found".into());
        }
    }
    Ok(())
}

fn display_agent<'a>(args: &'a Value, client: &'a Client) -> &'a str {
    args["agent"]
        .as_str()
        .into_iter()
        .chain(client.name.as_deref())
        .map(str::trim)
        .find(|name| !name.is_empty())
        .unwrap_or("mcp")
}

pub(super) async fn call(
    app: &tauri::AppHandle,
    tool: &str,
    args: Value,
    client: &Client,
) -> Result<Value, String> {
    validate(tool, &args, client)?;
    let state = app.state::<ServerState>();
    let text = |key: &str| args[key].as_str().unwrap_or_default().to_owned();
    let profile = text("profile_id");
    let path = text("path");
    let id = text("session_id");
    let value = match tool {
        "profiles_list" => json!(server_profiles_list(state).await.map_err(message)?.profiles),
        "connection_state" => json!(server_connection_state(state, profile).map_err(message)?),
        "sftp_home" => json!(server_sftp_home(state, profile).await.map_err(message)?),
        "sftp_list" => json!(server_sftp_list(state, profile, path)
            .await
            .map_err(message)?),
        "sftp_stat" => json!(server_sftp_stat(state, profile, path)
            .await
            .map_err(message)?),
        "sftp_read_text" => {
            let file = server_sftp_read_text(state, profile, path.clone())
                .await
                .map_err(message)?;
            json!({"path": path, "content": file.content, "modifiedAt": file.modified_at, "size": file.size})
        }
        "transfer_list" => json!(server_transfer_list().map_err(message)?),
        "sftp_mkdir" => json!(change_mkdir(&state, &profile, &path)
            .await
            .map_err(message)?),
        "sftp_rename" => json!(change_rename(&state, &profile, &text("from"), &text("to"))
            .await
            .map_err(message)?),
        "sftp_delete" => json!(
            change_delete(&state, &profile, &path, args["is_dir"] == true)
                .await
                .map_err(message)?
        ),
        "sftp_write_text" => json!(change_write_text(&state, &profile, &path, &text("content"))
            .await
            .map_err(message)?),
        "sftp_edit_text" => json!(change_edit_text(
            &state,
            &profile,
            &path,
            &text("old_text"),
            &text("new_text"),
            args["replace_all"] == true,
        )
        .await
        .map_err(message)?),
        "shell_open" => {
            let agent = display_agent(&args, client);
            let session =
                server_agent_shell_open(state, profile, agent.into(), text("name"), None, None)
                    .await
                    .map_err(message)?;
            client
                .shells
                .lock()
                .unwrap()
                .insert(session.session_id.clone());
            json!(session)
        }
        "shell_list" => {
            let mut sessions = server_agent_shell_list(state).map_err(message)?;
            let owned = client.shells.lock().unwrap();
            sessions.retain(|s| owned.contains(&s.session_id));
            json!(sessions)
        }
        "shell_run" => {
            json!(
                server_agent_shell_run(state, id, text("command"), args["timeout_ms"].as_u64())
                    .await
                    .map_err(message)?
            )
        }
        "shell_interrupt" => json!(server_agent_shell_interrupt(state, id)
            .await
            .map_err(message)?),
        "shell_close" => {
            server_agent_shell_close(state, id.clone())
                .await
                .map_err(message)?;
            client.shells.lock().unwrap().remove(&id);
            Value::Null
        }
        _ => return Err("not-found: Unknown builtin tool".into()),
    };
    Ok(json!({"content":[{"type":"text","text":value.to_string()}],"isError":false}))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn display_name_falls_back_without_granting_access() {
        let mut client = Client::default();
        assert_eq!(display_agent(&json!({}), &client), "mcp");
        client.name = Some("client".into());
        assert_eq!(display_agent(&json!({"agent":" "}), &client), "client");
        assert_eq!(display_agent(&json!({"agent":" label "}), &client), "label");
    }

    #[test]
    fn terminal_ownership_is_not_a_display_name() {
        let a = Client::default();
        let b = Client::default();
        a.shells.lock().unwrap().insert("one".into());
        for tool in ["shell_run", "shell_interrupt", "shell_close"] {
            let mut args = json!({"session_id":"one"});
            if tool == "shell_run" {
                args["command"] = json!("mock");
            }
            assert!(validate(tool, &args, &a.clone()).is_ok());
            assert!(validate(tool, &args, &b).is_err());
        }
        assert!(validate("shell_open", &json!({"profile_id":"p","name":" "}), &a).is_err());
        assert!(validate("shell_approve", &json!({}), &a).is_err());
    }
}
