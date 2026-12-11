//! The v2 MCP install path: selection-aware planning, config merging, the
//! install ledger and the v2 provenance manifest.
//!
//! MCP is the same lifecycle as a skill or an agent; only its unit of content
//! is a server object inside a shared agent config file instead of a file.
//! This module owns:
//!
//! - the transport capability table (`meta.supportedAgents` is checked first);
//! - merging only the managed keys into JSON/TOML, preserving every unknown
//!   key the user or the agent owns;
//! - a `.bak` copy before any shared config file is rewritten;
//! - the `installMap` target with `form: "mcp-object"` and the v2 manifest.
//!
//! TODO: MCP credential policy — `env` and secret references are written into
//! the agent config as-is in this round. Do not add vault/redaction here until
//! the policy is decided.

use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};

use serde_json::{Map, Value};
use toml_edit::{DocumentMut, Item as TomlItem, Table, Value as TomlValue};

use crate::adapters::{self, McpConfigFormat, McpTarget};
use crate::assets::{
    AgentSyncError, AgentSyncErrorCode, AssetKind, BlockedFile, InstallFile, InstallMapEntry,
    InstallOutcome, InstallPlan, InstalledTarget, McpInstallWrite, Result, meta,
};
use crate::materialize::writer::{self, AgentManifest, ManifestKind, TrackedContent};
use crate::mcp::{McpServer, resolve_bearer_env_var_name, resolve_env};
use crate::model::{AgentId, Scope};

/// The install-map form of a merged MCP server object.
pub const FORM_MCP_OBJECT: &str = "mcp-object";

fn internal(message: impl Into<String>) -> AgentSyncError {
    AgentSyncError::new(AgentSyncErrorCode::Internal, message)
}

fn map_manifest_error(error: crate::error::Error) -> AgentSyncError {
    let code = match error {
        crate::error::Error::PathEscape { .. } | crate::error::Error::SymlinkEscape(_) => {
            AgentSyncErrorCode::PathEscape
        }
        _ => AgentSyncErrorCode::Internal,
    };
    AgentSyncError::new(code, error.to_string())
}

fn parse_agent(value: &str) -> Option<AgentId> {
    AgentId::ALL
        .iter()
        .copied()
        .find(|agent| agent.as_str() == value)
}

#[derive(Debug, Clone, Copy)]
struct TransportCapability {
    stdio: bool,
    http: bool,
}

/// The agent capability table for MCP transport.
///
/// These shapes are the documented ones for the agent versions this build
/// targets. An agent that is not listed simply skips MCP explicitly; it never
/// receives a guessed format.
fn capability(agent: AgentId) -> TransportCapability {
    match agent {
        AgentId::ClaudeCode => TransportCapability {
            stdio: true,
            http: true,
        },
        AgentId::Cursor => TransportCapability {
            stdio: true,
            http: true,
        },
        // Windsurf's HTTP shape (`serverUrl` vs `url`) is not confirmed for the
        // versions this build covers, so HTTP skips explicitly instead of
        // writing a shape that may be ignored.
        AgentId::Windsurf => TransportCapability {
            stdio: true,
            http: false,
        },
        AgentId::Copilot => TransportCapability {
            stdio: true,
            http: true,
        },
        AgentId::Codex => TransportCapability {
            stdio: true,
            http: true,
        },
        AgentId::OpenCode => TransportCapability {
            stdio: true,
            http: true,
        },
        AgentId::Gemini | AgentId::Antigravity | AgentId::Cline => TransportCapability {
            stdio: false,
            http: false,
        },
    }
}

/// One server definition read from `mcp/<id>.toml`.
pub fn read_server(store_root: &Path, id: &str) -> Result<McpServer> {
    let path = store_root.join("mcp").join(format!("{id}.toml"));
    let raw = fs::read_to_string(&path).map_err(|source| {
        internal(format!(
            "cannot read the MCP server {}: {source}",
            path.display()
        ))
    })?;
    crate::mcp::parse_mcp_toml(&raw).map_err(|error| {
        AgentSyncError::new(
            AgentSyncErrorCode::InvalidInput,
            format!("mcp/{id}: {error}"),
        )
    })
}

fn supported_agents_of(meta: &crate::assets::AssetMeta) -> Vec<AgentId> {
    if meta.supported_agents.is_empty() {
        AgentId::ALL.to_vec()
    } else {
        meta.supported_agents
            .iter()
            .filter_map(|name| parse_agent(name))
            .collect()
    }
}

/// Plan the selected MCP assets for the selected agents.
///
/// Filter order matches skills: `meta.supportedAgents` (empty = all), then the
/// transport capability table. A server that cannot be written to an agent is
/// skipped with an explicit reason and never produces a partial target.
pub fn plan_mcp_selected(
    store_root: &Path,
    ids: &[String],
    targets: &[AgentId],
    availability_targets: &[AgentId],
    scope: Scope,
    project_root: &Path,
    project_id: &str,
    plan: &mut InstallPlan,
) -> Result<()> {
    let mut ids: Vec<&String> = ids.iter().collect();
    ids.sort();
    ids.dedup();

    for id in ids {
        let Some(asset_meta) = meta::read(store_root, AssetKind::Mcp, id)? else {
            plan.skipped.push(format!(
                "mcp/{id}: the asset does not exist in the repository"
            ));
            continue;
        };
        if asset_meta.deleted {
            plan.skipped
                .push(format!("mcp/{id}: the asset is marked deleted"));
            continue;
        }
        if meta::state(store_root, &asset_meta)? != crate::assets::AssetState::Ready {
            plan.skipped.push(format!(
                "mcp/{id}: not installed because its state is not ready"
            ));
            continue;
        }
        let server = match read_server(store_root, id) {
            Ok(server) => server,
            Err(error) => {
                plan.skipped.push(format!("mcp/{id}: {}", error.message));
                continue;
            }
        };
        let supported = supported_agents_of(&asset_meta);
        let credential_warning = !server.env.is_empty() || server.bearer_token_env_var.is_some();

        for agent_id in availability_targets {
            let selected = targets.contains(agent_id);
            let record = |plan: &mut InstallPlan,
                          in_supported_agents: bool,
                          available: bool,
                          reason: Option<String>| {
                plan.targets.push(crate::assets::TargetAvailability {
                    asset_type: AssetKind::Mcp,
                    asset_id: id.clone(),
                    agent: agent_id.as_str().to_string(),
                    in_supported_agents,
                    available,
                    reason: reason.clone(),
                });
                if selected && !available {
                    if let Some(reason) = reason {
                        plan.skipped.push(reason);
                    }
                }
            };

            if !supported.contains(agent_id) {
                record(
                    plan,
                    false,
                    false,
                    Some(format!(
                        "mcp/{id}: {} is not in this asset's supportedAgents; edit supportedAgents to include it",
                        agent_id.as_str()
                    )),
                );
                continue;
            }
            let agent = adapters::by_id(*agent_id);
            let Some(target) = agent.mcp_target(scope, project_root) else {
                record(
                    plan,
                    true,
                    false,
                    Some(format!(
                        "mcp/{id}: {} has no MCP config for {} scope on this machine",
                        agent.display_name(),
                        scope_str(scope)
                    )),
                );
                continue;
            };
            let capability = capability(*agent_id);
            if !server.has_stdio() && !server.has_http() {
                record(
                    plan,
                    true,
                    false,
                    Some(format!(
                        "mcp/{id}: the server has neither a command nor a URL"
                    )),
                );
                continue;
            }
            if server.has_http() && !capability.http {
                record(
                    plan,
                    true,
                    false,
                    Some(format!(
                        "mcp/{id}: {} does not support HTTP MCP servers; skipped",
                        agent.display_name()
                    )),
                );
                continue;
            }
            if server.has_stdio() && !capability.stdio {
                record(
                    plan,
                    true,
                    false,
                    Some(format!(
                        "mcp/{id}: {} does not support stdio MCP servers; skipped",
                        agent.display_name()
                    )),
                );
                continue;
            }

            let candidate = match render_entry(&server, *agent_id, &target.format) {
                Ok(candidate) => candidate,
                Err(error) => {
                    record(
                        plan,
                        true,
                        false,
                        Some(format!("mcp/{id}: {}", error.message)),
                    );
                    continue;
                }
            };
            if !selected {
                record(plan, true, true, None);
                continue;
            }

            let existing = read_servers(&target)?;
            let existing_entry = existing.get(&server.name);
            let merged = merge_entry(existing_entry, &candidate, &target.format);
            let action = match existing_entry {
                Some(current) if *current == merged => "noop",
                Some(_) => "update",
                None => "create",
            };

            plan.mcp_writes.push(McpInstallWrite {
                server: server.name.clone(),
                agent: agent_id.as_str().to_string(),
                scope: scope_str(scope).to_string(),
                project_id: project_id.to_string(),
                path: target.path.to_string_lossy().into_owned(),
                form: FORM_MCP_OBJECT.to_string(),
                action: action.to_string(),
                summary: server.transport_summary(),
                credential_warning,
                candidate: serde_json::to_string(&merged).unwrap_or_default(),
            });
            record(plan, true, true, None);
        }
    }
    Ok(())
}

fn scope_str(scope: Scope) -> &'static str {
    match scope {
        Scope::Global => "global",
        Scope::Project => "project",
    }
}

fn scope_from_str(value: &str) -> Option<Scope> {
    match value {
        "global" => Some(Scope::Global),
        "project" => Some(Scope::Project),
        _ => None,
    }
}

fn format_for(agent: AgentId, scope: Scope) -> Option<McpTarget> {
    let agent = adapters::by_id(agent);
    // Only the format is used here; the concrete path comes from the ledger
    // target, so a placeholder project root is enough for the project scope.
    agent.mcp_target(scope, Path::new(""))
}

fn render_entry(server: &McpServer, agent: AgentId, format: &McpConfigFormat) -> Result<Value> {
    let capability = capability(agent);
    let use_http = server.has_http() && capability.http;
    match format {
        McpConfigFormat::Json { .. } => {
            // TODO: MCP credential policy — env values are resolved and written
            // into the shared config as-is.
            if use_http {
                Ok(json_http_entry(server)?)
            } else if server.has_stdio() {
                let env = resolve_env(server).map_err(mcp_error)?;
                Ok(json_stdio_entry(server, &env))
            } else {
                Err(internal(format!(
                    "mcp/{}: {} has no usable transport",
                    server.name,
                    agent.as_str()
                )))
            }
        }
        McpConfigFormat::OpenCodeJson { .. } => {
            if use_http {
                let bearer = resolve_bearer_env_var_name(server).map_err(mcp_error)?;
                Ok(opencode_remote_entry(server, bearer.as_deref()))
            } else if server.has_stdio() {
                let env = resolve_env(server).map_err(mcp_error)?;
                Ok(opencode_local_entry(server, &env))
            } else {
                Err(internal(format!(
                    "mcp/{}: {} has no usable transport",
                    server.name,
                    agent.as_str()
                )))
            }
        }
        McpConfigFormat::TomlTables { .. } => {
            if use_http {
                let bearer = resolve_bearer_env_var_name(server).map_err(mcp_error)?;
                Ok(toml_http_entry(server, bearer.as_deref()))
            } else if server.has_stdio() {
                let env = resolve_env(server).map_err(mcp_error)?;
                Ok(json_stdio_entry(server, &env))
            } else {
                Err(internal(format!(
                    "mcp/{}: {} has no usable transport",
                    server.name,
                    agent.as_str()
                )))
            }
        }
    }
}

fn mcp_error(error: crate::error::Error) -> AgentSyncError {
    let code = match error {
        crate::error::Error::SecretNotSet { .. } => AgentSyncErrorCode::InvalidInput,
        _ => AgentSyncErrorCode::Internal,
    };
    AgentSyncError::new(code, error.to_string())
}

fn json_stdio_entry(server: &McpServer, env: &BTreeMap<String, String>) -> Value {
    let mut obj = Map::new();
    obj.insert("command".to_string(), server.command.clone().into());
    if !server.args.is_empty() {
        obj.insert("args".to_string(), server.args.clone().into());
    }
    if !env.is_empty() {
        let env: Map<String, Value> = env
            .iter()
            .map(|(key, value)| (key.clone(), value.clone().into()))
            .collect();
        obj.insert("env".to_string(), Value::Object(env));
    }
    Value::Object(obj)
}

/// Claude Code and Copilot use `type: "http"`; Cursor only needs `url`.
/// `Authorization` stays an env reference (`${NAME}`) so the token value is
/// not written into the shared file.
fn json_http_entry(server: &McpServer) -> Result<Value> {
    let bearer = resolve_bearer_env_var_name(server).map_err(mcp_error)?;
    let mut obj = Map::new();
    obj.insert("type".to_string(), "http".into());
    if let Some(url) = &server.url {
        obj.insert("url".to_string(), url.clone().into());
    }
    if let Some(name) = bearer {
        let mut headers = Map::new();
        headers.insert(
            "Authorization".to_string(),
            format!("Bearer ${{{name}}}").into(),
        );
        obj.insert("headers".to_string(), Value::Object(headers));
    }
    Ok(Value::Object(obj))
}

fn opencode_local_entry(server: &McpServer, env: &BTreeMap<String, String>) -> Value {
    let mut command = vec![Value::String(server.command.clone())];
    command.extend(server.args.iter().cloned().map(Value::String));
    let mut obj = Map::new();
    obj.insert("type".to_string(), "local".into());
    obj.insert("command".to_string(), Value::Array(command));
    if !env.is_empty() {
        let env: Map<String, Value> = env
            .iter()
            .map(|(key, value)| (key.clone(), value.clone().into()))
            .collect();
        obj.insert("environment".to_string(), Value::Object(env));
    }
    Value::Object(obj)
}

fn opencode_remote_entry(server: &McpServer, bearer_env_var: Option<&str>) -> Value {
    let mut obj = Map::new();
    obj.insert("type".to_string(), "remote".into());
    if let Some(url) = &server.url {
        obj.insert("url".to_string(), url.clone().into());
    }
    if let Some(name) = bearer_env_var {
        obj.insert("oauth".to_string(), false.into());
        let mut headers = Map::new();
        headers.insert(
            "Authorization".to_string(),
            format!("Bearer {{env:{name}}}").into(),
        );
        obj.insert("headers".to_string(), Value::Object(headers));
    }
    Value::Object(obj)
}

fn toml_http_entry(server: &McpServer, bearer_env_var: Option<&str>) -> Value {
    let mut obj = Map::new();
    if let Some(url) = &server.url {
        obj.insert("url".to_string(), url.clone().into());
    }
    if let Some(name) = bearer_env_var {
        obj.insert("bearer_token_env_var".to_string(), name.into());
    }
    Value::Object(obj)
}

fn managed_keys(format: &McpConfigFormat) -> &'static [&'static str] {
    match format {
        McpConfigFormat::Json { .. } => &[
            "command",
            "args",
            "env",
            "type",
            "url",
            "headers",
            "serverUrl",
        ],
        McpConfigFormat::OpenCodeJson { .. } => {
            &["type", "command", "environment", "url", "headers", "oauth"]
        }
        McpConfigFormat::TomlTables { .. } => {
            &["command", "args", "env", "url", "bearer_token_env_var"]
        }
    }
}

/// Merge only the managed keys into an existing server object. Unknown keys
/// such as OpenCode's `enabled`, or Claude's `timeout`/`type`, are preserved.
fn merge_entry(existing: Option<&Value>, candidate: &Value, format: &McpConfigFormat) -> Value {
    let mut merged = existing
        .and_then(Value::as_object)
        .cloned()
        .unwrap_or_default();
    for key in managed_keys(format) {
        merged.remove(*key);
    }
    if let Some(candidate) = candidate.as_object() {
        for (key, value) in candidate {
            merged.insert(key.clone(), value.clone());
        }
    }
    Value::Object(merged)
}

fn read_servers(target: &McpTarget) -> Result<BTreeMap<String, Value>> {
    match &target.format {
        McpConfigFormat::Json { servers_key } => {
            let top = read_top_level_json(&target.path)?;
            read_json_servers_at(&top, &[servers_key], &target.path)
        }
        McpConfigFormat::OpenCodeJson {
            container_key,
            servers_key,
        } => {
            let top = read_top_level_json(&target.path)?;
            read_json_servers_at(&top, &[container_key, servers_key], &target.path)
        }
        McpConfigFormat::TomlTables { table_prefix } => {
            read_toml_servers(&target.path, table_prefix)
        }
    }
}

fn read_json_servers_at(
    top: &Map<String, Value>,
    path: &[&str],
    file: &Path,
) -> Result<BTreeMap<String, Value>> {
    let mut current = top;
    for key in path {
        match current.get(*key) {
            None => return Ok(BTreeMap::new()),
            Some(Value::Object(next)) => current = next,
            Some(other) => {
                return Err(internal(format!(
                    "{}: {:?} is {}, not a JSON object",
                    file.display(),
                    key,
                    json_type_name(other)
                )));
            }
        }
    }
    Ok(current
        .iter()
        .map(|(key, value)| (key.clone(), value.clone()))
        .collect())
}

/// Read one server entry from a config file. Used by uninstall to compare the
/// current object with the recorded digest.
pub fn read_server_entry(
    agent: &str,
    scope: &str,
    path: &Path,
    server: &str,
) -> Result<Option<Value>> {
    let Some(agent_id) = parse_agent(agent) else {
        return Err(internal(format!("unknown agent {agent:?}")));
    };
    let Some(scope) = scope_from_str(scope) else {
        return Err(internal(format!("unknown scope {scope:?}")));
    };
    let Some(target) = format_for(agent_id, scope) else {
        return Ok(None);
    };
    let target = McpTarget {
        path: path.to_path_buf(),
        format: target.format,
    };
    Ok(read_servers(&target)?.remove(server))
}

/// The redacted provenance key: the server object without its env values.
pub fn server_manifest_key(entry: &Value) -> String {
    let mut redacted = entry.clone();
    if let Some(obj) = redacted.as_object_mut() {
        obj.remove("env");
        obj.remove("environment");
    }
    serde_json::to_string(&redacted).unwrap_or_default()
}

/// Apply the plan's MCP writes, return the install-map entries they produce.
pub fn apply_mcp_writes(
    store_root: &Path,
    state_root: &Path,
    plan: &InstallPlan,
    source: Option<(&str, &str)>,
    existing: &[InstallMapEntry],
    outcome: &mut InstallOutcome,
) -> Result<Vec<InstallMapEntry>> {
    if plan.mcp_writes.is_empty() {
        return Ok(Vec::new());
    }

    let mut entries: BTreeMap<String, InstallMapEntry> = BTreeMap::new();
    // destination -> writes
    let mut groups: BTreeMap<(String, String, String, String), Vec<&McpInstallWrite>> =
        BTreeMap::new();
    for write in &plan.mcp_writes {
        groups
            .entry((
                write.agent.clone(),
                write.scope.clone(),
                write.project_id.clone(),
                write.path.clone(),
            ))
            .or_default()
            .push(write);
    }

    for ((agent_name, scope_name, _project_id, path), writes) in groups {
        let Some(agent_id) = parse_agent(&agent_name) else {
            for _write in &writes {
                outcome.blocked.push(BlockedFile {
                    path: path.clone(),
                    reason: format!("unknown agent {agent_name:?}"),
                });
            }
            continue;
        };
        let Some(scope) = scope_from_str(&scope_name) else {
            outcome.blocked.push(BlockedFile {
                path: path.clone(),
                reason: format!("unknown scope {scope_name:?}"),
            });
            continue;
        };
        let Some(format) = format_for(agent_id, scope) else {
            outcome.blocked.push(BlockedFile {
                path: path.clone(),
                reason: format!("{agent_name} has no MCP config for {scope_name} scope"),
            });
            continue;
        };
        let target = McpTarget {
            path: PathBuf::from(&path),
            format: format.format,
        };

        let mut servers = match read_servers(&target) {
            Ok(servers) => servers,
            Err(error) => {
                outcome.blocked.push(BlockedFile {
                    path: path.clone(),
                    reason: error.message,
                });
                continue;
            }
        };
        let manifest_path = AgentManifest::path_for_agent(state_root, agent_id);
        let mut manifest = AgentManifest::load(state_root, agent_id).map_err(map_manifest_error)?;

        for write in &writes {
            let Ok(merged) = serde_json::from_str::<Value>(&write.candidate) else {
                outcome.blocked.push(BlockedFile {
                    path: path.clone(),
                    reason: format!("the planned MCP entry for {:?} is unreadable", write.server),
                });
                continue;
            };
            let key = server_manifest_key(&merged);
            manifest.record_in(
                &write.project_id,
                ManifestKind::Mcp,
                &write.server,
                TrackedContent::Whole,
                &key,
            );
            servers.insert(write.server.clone(), merged);
        }

        // A pure no-op (the config already carries the same managed keys) only
        // needs the provenance record; rewriting it would reformat a file for
        // nothing.
        let changed = writes.iter().any(|write| write.action != "noop");
        if changed {
            match write_servers(&target, &servers) {
                Ok(true) => {}
                Ok(false) => outcome.warnings.push(format!(
                    "{path}: rewrote the whole file; JSONC comments and formatting were not preserved"
                )),
                Err(error) => {
                    outcome.blocked.push(BlockedFile {
                        path: path.clone(),
                        reason: error.message,
                    });
                    continue;
                }
            }
        }
        if let Err(error) = manifest.save(&manifest_path) {
            outcome.warnings.push(format!(
                "could not record the MCP provenance for {path}: {error}"
            ));
        }

        for write in &writes {
            let Some(server_meta) = meta::read(store_root, AssetKind::Mcp, &write.server)? else {
                continue;
            };
            let Some(merged) = servers.get(&write.server) else {
                continue;
            };
            let key = server_manifest_key(merged);
            let digest = writer::content_digest(key.as_bytes());
            let size = key.len() as u64;
            let entry = entries
                .entry(write.server.clone())
                .or_insert_with(|| {
                    let (source_scope, source_project_id) = crate::assets::install::resolve_entry_source(
                        existing,
                        source,
                        AssetKind::Mcp,
                        &write.server,
                    );
                    InstallMapEntry {
                        asset_type: AssetKind::Mcp,
                        asset_id: write.server.clone(),
                        source_scope,
                        source_project_id,
                        version: server_meta.version.clone(),
                        content_digest: server_meta.content_digest.clone().unwrap_or_default(),
                        targets: Vec::new(),
                    }
                });
            entry.targets.push(InstalledTarget {
                agent: write.agent.clone(),
                scope: write.scope.clone(),
                project_id: write.project_id.clone(),
                path: path.clone(),
                form: FORM_MCP_OBJECT.to_string(),
                entry: Some(write.server.clone()),
                files: vec![InstallFile {
                    path: write.server.clone(),
                    tracked: "object".to_string(),
                    digest,
                    size,
                    manifest_key: write.server.clone(),
                }],
            });
        }
    }

    Ok(entries.into_values().collect())
}

fn read_top_level_json(path: &Path) -> Result<Map<String, Value>> {
    match fs::read_to_string(path) {
        Ok(raw) => {
            // JSONC tolerance: OpenCode's shared config may carry `//`/`/* */`
            // comments and trailing commas. The same parser is used for every
            // JSON config, so a hand-edited `.json` does not block a merge.
            let value: Value = crate::jsonc::parse_value(&raw).map_err(|error| {
                internal(format!(
                    "{}: invalid JSON ({error}); refusing to merge MCP servers into it",
                    path.display()
                ))
            })?;
            match value {
                Value::Object(map) => Ok(map),
                _ => Err(internal(format!(
                    "{}: expected a JSON object at the top level",
                    path.display()
                ))),
            }
        }
        Err(source) if source.kind() == std::io::ErrorKind::NotFound => Ok(Map::new()),
        Err(source) => Err(internal(format!(
            "cannot read {}: {source}",
            path.display()
        ))),
    }
}

fn json_type_name(value: &Value) -> &'static str {
    match value {
        Value::Null => "null",
        Value::Bool(_) => "a boolean",
        Value::Number(_) => "a number",
        Value::String(_) => "a string",
        Value::Array(_) => "an array",
        Value::Object(_) => "an object",
    }
}

fn backup(path: &Path) {
    if path.is_file() {
        let name = path
            .file_name()
            .and_then(|name| name.to_str())
            .unwrap_or("config");
        let backup = path.with_file_name(format!("{name}.bak"));
        let _ = fs::copy(path, backup);
    }
}

fn write_servers(target: &McpTarget, servers: &BTreeMap<String, Value>) -> Result<bool> {
    match &target.format {
        McpConfigFormat::Json { servers_key } => {
            write_json_servers(&target.path, &[servers_key], servers)
        }
        McpConfigFormat::OpenCodeJson {
            container_key,
            servers_key,
        } => write_json_servers(&target.path, &[container_key, servers_key], servers),
        McpConfigFormat::TomlTables { table_prefix } => {
            write_toml_servers(&target.path, table_prefix, servers)?;
            Ok(true)
        }
    }
}

/// Returns `true` when a JSONC document's comments and formatting survived the
/// write (or there was nothing to preserve), `false` when the whole file had to
/// be reformatted.
fn write_json_servers(
    path: &Path,
    keys: &[&str],
    servers: &BTreeMap<String, Value>,
) -> Result<bool> {
    let mut top = read_top_level_json(path)?;
    // `servers` is the complete set read from this file plus the planned
    // changes, so writing it as the whole object both installs and removes
    // correctly while every other key stays untouched.
    let object: Map<String, Value> = servers
        .iter()
        .map(|(name, value)| (name.clone(), value.clone()))
        .collect();
    let value = Value::Object(object);
    insert_json_path(&mut top, keys, value.clone())
        .map_err(|message| internal(format!("{}: {message}", path.display())))?;

    let existing = fs::read_to_string(path).ok();
    let mut preserved = true;

    let mut text = match existing
        .as_deref()
        .and_then(|raw| crate::jsonc::splice_object_entries(raw, keys, servers))
    {
        Some(spliced) => spliced,
        None => {
            // A new file has nothing to preserve; an existing one that cannot
            // be spliced falls back to a full rewrite.
            preserved = existing.is_none();
            pretty_json_document(path, &top)?
        }
    };
    if !text.ends_with('\n') {
        text.push('\n');
    }
    backup(path);
    write_atomic_config(path, &text)?;
    Ok(preserved)
}

/// Insert `value` at `keys`, creating missing intermediate objects.
fn insert_json_path(
    top: &mut Map<String, Value>,
    keys: &[&str],
    value: Value,
) -> std::result::Result<(), String> {
    let Some((last, parents)) = keys.split_last() else {
        return Err("empty JSON key path".to_string());
    };
    let mut current = top;
    for key in parents {
        let entry = current
            .entry((*key).to_string())
            .or_insert_with(|| Value::Object(Map::new()));
        let Value::Object(next) = entry else {
            return Err(format!("{key:?} is not a JSON object"));
        };
        current = next;
    }
    current.insert((*last).to_string(), value);
    Ok(())
}

fn pretty_json_document(path: &Path, top: &Map<String, Value>) -> Result<String> {
    serde_json::to_string_pretty(&Value::Object(top.clone()))
        .map_err(|error| internal(format!("cannot serialize {}: {error}", path.display())))
}

fn read_toml_document(path: &Path) -> Result<DocumentMut> {
    match fs::read_to_string(path) {
        Ok(raw) if raw.trim().is_empty() => Ok(DocumentMut::new()),
        Ok(raw) => raw.parse::<DocumentMut>().map_err(|error| {
            internal(format!(
                "{}: invalid TOML ({error}); refusing to merge MCP servers into it",
                path.display()
            ))
        }),
        Err(source) if source.kind() == std::io::ErrorKind::NotFound => Ok(DocumentMut::new()),
        Err(source) => Err(internal(format!(
            "cannot read {}: {source}",
            path.display()
        ))),
    }
}

fn read_toml_servers(path: &Path, prefix: &str) -> Result<BTreeMap<String, Value>> {
    let doc = read_toml_document(path)?;
    let Some(item) = doc.get(prefix) else {
        return Ok(BTreeMap::new());
    };
    let Some(table) = item.as_table() else {
        return Err(internal(format!(
            "{}: {prefix:?} is not a TOML table",
            path.display()
        )));
    };
    let mut servers = BTreeMap::new();
    for (name, item) in table.iter() {
        if let Some(sub) = item.as_table() {
            servers.insert(name.to_string(), table_to_json(sub));
        }
    }
    Ok(servers)
}

fn write_toml_servers(path: &Path, prefix: &str, servers: &BTreeMap<String, Value>) -> Result<()> {
    let mut doc = read_toml_document(path)?;
    if doc.get(prefix).is_none() {
        let mut empty = Table::new();
        empty.set_implicit(false);
        doc.insert(prefix, TomlItem::Table(empty));
    }
    let Some(prefix_item) = doc.get_mut(prefix) else {
        return Err(internal(format!(
            "{}: missing {prefix:?} table",
            path.display()
        )));
    };
    let Some(prefix_table) = prefix_item.as_table_mut() else {
        return Err(internal(format!(
            "{}: {prefix:?} is not a TOML table",
            path.display()
        )));
    };
    let stale: Vec<String> = prefix_table
        .iter()
        .map(|(key, _)| key.to_string())
        .filter(|key| !servers.contains_key(key))
        .collect();
    for key in stale {
        prefix_table.remove(&key);
    }
    for (name, value) in servers {
        let existing = prefix_table
            .get(name)
            .and_then(|item| item.as_table())
            .cloned();
        prefix_table.insert(
            name,
            TomlItem::Table(merge_toml_table(existing.as_ref(), value)),
        );
    }
    let mut text = doc.to_string();
    if !text.ends_with('\n') {
        text.push('\n');
    }
    backup(path);
    write_atomic_config(path, &text)
}

/// Keys the v2 MCP install owns inside a server table.
const MANAGED_TOML_KEYS: &[&str] = &["command", "args", "env", "url", "bearer_token_env_var"];

fn merge_toml_table(existing: Option<&Table>, value: &Value) -> Table {
    let mut table = existing.cloned().unwrap_or_else(Table::new);
    for key in MANAGED_TOML_KEYS {
        table.remove(*key);
    }
    if let Some(obj) = value.as_object() {
        for (key, value) in obj {
            table.insert(key, json_to_toml_item(value));
        }
    }
    table
}

fn table_to_json(table: &Table) -> Value {
    let mut map = Map::new();
    for (key, item) in table.iter() {
        map.insert(key.to_string(), toml_item_to_json(item));
    }
    Value::Object(map)
}

fn toml_item_to_json(item: &TomlItem) -> Value {
    match item {
        TomlItem::Value(value) => toml_value_to_json(value),
        TomlItem::Table(table) => table_to_json(table),
        TomlItem::ArrayOfTables(_) => Value::Null,
        TomlItem::None => Value::Null,
    }
}

fn toml_value_to_json(value: &TomlValue) -> Value {
    match value {
        TomlValue::String(text) => text.value().clone().into(),
        TomlValue::Integer(number) => (*number.value()).into(),
        TomlValue::Float(number) => serde_json::Number::from_f64(*number.value())
            .map(Value::Number)
            .unwrap_or(Value::Null),
        TomlValue::Boolean(boolean) => (*boolean.value()).into(),
        TomlValue::Datetime(datetime) => datetime.to_string().into(),
        TomlValue::Array(array) => Value::Array(array.iter().map(toml_value_to_json).collect()),
        TomlValue::InlineTable(table) => {
            let map: Map<String, Value> = table
                .iter()
                .map(|(key, value)| (key.to_string(), toml_value_to_json(value)))
                .collect();
            Value::Object(map)
        }
    }
}

fn json_to_toml_item(value: &Value) -> TomlItem {
    match value {
        Value::Null => TomlItem::None,
        Value::Bool(boolean) => TomlItem::Value(TomlValue::from(*boolean)),
        Value::Number(number) => {
            if let Some(integer) = number.as_i64() {
                TomlItem::Value(TomlValue::from(integer))
            } else if let Some(float) = number.as_f64() {
                TomlItem::Value(TomlValue::from(float))
            } else {
                TomlItem::Value(TomlValue::from(number.to_string()))
            }
        }
        Value::String(text) => TomlItem::Value(TomlValue::from(text.as_str())),
        Value::Array(array) => {
            let mut out = toml_edit::Array::new();
            for value in array {
                if let Some(scalar) = json_scalar_to_toml(value) {
                    out.push(scalar);
                }
            }
            TomlItem::Value(TomlValue::Array(out))
        }
        Value::Object(object) => {
            let mut table = Table::new();
            for (key, value) in object {
                table.insert(key, json_to_toml_item(value));
            }
            TomlItem::Table(table)
        }
    }
}

fn json_scalar_to_toml(value: &Value) -> Option<TomlValue> {
    match value {
        Value::String(text) => Some(TomlValue::from(text.as_str())),
        Value::Number(number) => number
            .as_i64()
            .map(TomlValue::from)
            .or_else(|| number.as_f64().map(TomlValue::from)),
        Value::Bool(boolean) => Some(TomlValue::from(*boolean)),
        _ => None,
    }
}

fn write_atomic_config(path: &Path, contents: &str) -> Result<()> {
    let base = path.parent().unwrap_or_else(|| Path::new("."));
    // `write_atomic` revalidates the target's ancestors against an existing
    // base, so an agent config directory that does not exist yet is created
    // first (the write itself creates only the file's parent).
    fs::create_dir_all(base).map_err(|source| {
        internal(format!(
            "cannot create the MCP config directory {}: {source}",
            base.display()
        ))
    })?;
    writer::write_atomic(base, path, contents, 0o600).map_err(|error| {
        let code = match error {
            crate::error::Error::PathEscape { .. } | crate::error::Error::SymlinkEscape(_) => {
                AgentSyncErrorCode::PathEscape
            }
            _ => AgentSyncErrorCode::Internal,
        };
        AgentSyncError::new(code, error.to_string())
    })
}

/// Remove one server object from its shared config, preserving every other
/// server and unknown top-level key. The caller has already verified the
/// provenance digest.
pub fn remove_server(agent: &str, scope: &str, path: &Path, server: &str) -> Result<()> {
    let Some(agent_id) = parse_agent(agent) else {
        return Err(internal(format!("unknown agent {agent:?}")));
    };
    let Some(scope) = scope_from_str(scope) else {
        return Err(internal(format!("unknown scope {scope:?}")));
    };
    let Some(format) = format_for(agent_id, scope) else {
        return Ok(());
    };
    let target = McpTarget {
        path: path.to_path_buf(),
        format: format.format,
    };
    let mut servers = read_servers(&target)?;
    if servers.remove(server).is_none() {
        return Ok(());
    }
    write_servers(&target, &servers).map(|_| ())
}
