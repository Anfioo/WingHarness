//! The global scan over this machine's agent directories.
//!
//! The scan reads skills, subagents and MCP servers from each agent's global
//! location, normalizes the same asset coming from several agents into one
//! candidate (highest-priority agent wins, differences are reported), and
//! writes the winning publishable files directly into the store working tree.
//!
//! There is no separate draft area. The same [`tree::AssetIgnoreRules`] that
//! publish and check use decides which source files are publishable, so an
//! ignored file is never copied into the repository and never takes part in
//! the scan digest. A new asset gets a working-tree metadata file at version
//! `0.0.0`; an existing one keeps its version and its user-edited
//! `exclude` / `include` / `name` / `description` / `remark`. Publishing owns
//! the version bump and the commits.

use std::collections::{BTreeMap, BTreeSet, HashSet};
use std::fs;
use std::path::{Component, Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use serde_json::Value;
use sha2::{Digest, Sha256};
use walkdir::WalkDir;

use crate::adapters::{self, McpConfigFormat};
use crate::assets::{
    AgentSyncError, AgentSyncErrorCode, AssetFile, AssetKind, AssetMeta, GlobalSourceMapEntry,
    GlobalSourceRef, Result, ScanFileChange, ScanFileStatus, ScanOptions, ScanReport, ScanStatus,
    ScannedAsset, meta, repo, tree,
};
use crate::mcp::{EnvValue, McpServer};
use crate::model::{AgentId, Scope};
use crate::platform;

/// Deep enough for grouped skill trees (`skills/<group>/<name>/SKILL.md`) and
/// for nested subagent directories, while still bounding a user-controlled
/// tree.
const MAX_SCAN_DEPTH: usize = 6;
/// Files above this are reported and skipped. The real large-file transport
/// lands in P3; committing a multi-megabyte binary into a config store now
/// would only make the repository unusable.
const MAX_FILE_BYTES: u64 = 5 * 1024 * 1024;
const SKILL_ENTRY: &str = "SKILL.md";
const AGENT_ENTRY: &str = "AGENT.md";

fn internal(message: impl Into<String>) -> AgentSyncError {
    AgentSyncError::new(AgentSyncErrorCode::Internal, message)
}

fn kind_key(kind: AssetKind) -> &'static str {
    match kind {
        AssetKind::Skill => "skill",
        AssetKind::Mcp => "mcp",
        AssetKind::Agent => "agent",
    }
}

fn sha256_hex(bytes: &[u8]) -> String {
    use std::fmt::Write as _;
    let digest = Sha256::digest(bytes);
    let mut out = String::with_capacity(digest.len() * 2);
    for byte in digest {
        let _ = write!(out, "{byte:02x}");
    }
    out
}

/// Order the report lists assets the same way the page groups them.
fn kind_rank(kind: AssetKind) -> u8 {
    match kind {
        AssetKind::Skill => 0,
        AssetKind::Mcp => 1,
        AssetKind::Agent => 2,
    }
}

/// Normalization winner order: Claude Code first (the default in the plan),
/// then the other agents that can hold the same asset kind.
fn source_priority(agent: AgentId) -> u8 {
    match agent {
        AgentId::ClaudeCode => 0,
        AgentId::Codex => 1,
        AgentId::OpenCode => 2,
        AgentId::Cursor => 3,
        AgentId::Windsurf => 4,
        AgentId::Copilot => 5,
        AgentId::Gemini => 6,
        AgentId::Antigravity => 7,
        AgentId::Cline => 8,
    }
}

fn now_secs() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_secs() as i64)
        .unwrap_or(0)
}

/// One asset discovered at one agent.
struct Candidate {
    kind: AssetKind,
    id: String,
    agent: AgentId,
    origin: PathBuf,
    /// The source root the `relative` path hangs off (`root + relative` is the
    /// full source path).
    source_root: PathBuf,
    source_relative: String,
    /// Asset-relative files with `/` separators: `SKILL.md`, attachments, or
    /// `AGENT.md`, or `<id>.toml` for an MCP server.
    files: Vec<(String, Vec<u8>)>,
    /// What "the same definition" means across agents. `None` means compare
    /// the publishable file digest (skills and agents). MCP uses a canonical
    /// transport signature that leaves out source-local fields (`env`,
    /// `agents`, `scope`), so differently wired copies of the same server do
    /// not become a conflict.
    conflict_digest: Option<String>,
}

impl Candidate {
    fn source(&self) -> GlobalSourceRef {
        GlobalSourceRef {
            agent: self.agent.as_str().to_string(),
            scope: "global".to_string(),
            root: self.source_root.display().to_string(),
            relative_path: self.source_relative.clone(),
            priority: source_priority(self.agent) as u32,
        }
    }
}

/// Turn a source name into an asset ID (`[a-z0-9][a-z0-9-]{1,63}`).
/// Lowercasing and replacing separators keeps ordinary directory names
/// importable; anything that still has no usable characters is rejected.
fn normalize_id(raw: &str) -> Option<String> {
    let mut out = String::new();
    for ch in raw.chars() {
        let ch = ch.to_ascii_lowercase();
        if ch.is_ascii_alphanumeric() {
            out.push(ch);
        } else if !out.is_empty() && !out.ends_with('-') {
            out.push('-');
        }
    }
    while out.ends_with('-') {
        out.pop();
    }
    if out.len() > 64 {
        out.truncate(64);
        while out.ends_with('-') {
            out.pop();
        }
    }
    if out.len() < 2 { None } else { Some(out) }
}

fn has_git_component(path: &Path) -> bool {
    path.components()
        .any(|component| component.as_os_str() == ".git")
}

fn relative_path(dir: &Path, path: &Path) -> Option<String> {
    let relative = path.strip_prefix(dir).ok()?;
    let mut out = String::new();
    for component in relative.components() {
        match component {
            Component::Normal(part) => {
                let part = part.to_str()?;
                if !out.is_empty() {
                    out.push('/');
                }
                out.push_str(part);
            }
            _ => return None,
        }
    }
    if out.is_empty() { None } else { Some(out) }
}

/// The pair stored in `sourceMap`: the source root plus the actual relative
/// path. A grouped skill (`skills/<group>/<name>`) keeps its real path instead
/// of the `root + id` guess.
fn source_location(root: &Path, path: &Path) -> (PathBuf, String) {
    if let Some(relative) = relative_path(root, path) {
        return (root.to_path_buf(), relative);
    }
    let parent = path.parent().unwrap_or(root).to_path_buf();
    let relative = path
        .file_name()
        .and_then(|name| name.to_str())
        .unwrap_or_default()
        .to_string();
    (parent, relative)
}

/// Read every file below `dir`, skipping symlinks, nested `.git` trees and
/// oversized files. Bytes are copied verbatim: no newline translation, no
/// frontmatter re-rendering.
fn collect_directory(dir: &Path, skipped: &mut Vec<String>) -> Vec<(String, Vec<u8>)> {
    let mut files = Vec::new();
    for entry in WalkDir::new(dir)
        .max_depth(MAX_SCAN_DEPTH)
        .follow_links(false)
        .into_iter()
    {
        let entry = match entry {
            Ok(entry) => entry,
            Err(error) => {
                skipped.push(format!(
                    "{}: cannot walk the directory: {error}",
                    dir.display()
                ));
                continue;
            }
        };
        if entry.depth() == 0 {
            continue;
        }
        if entry.file_type().is_symlink() {
            skipped.push(format!(
                "{}: skipped a symbolic link",
                entry.path().display()
            ));
            continue;
        }
        if !entry.file_type().is_file() {
            continue;
        }
        if has_git_component(entry.path()) {
            skipped.push(format!(
                "{}: skipped a file inside a nested .git directory",
                entry.path().display()
            ));
            continue;
        }
        let Some(relative) = relative_path(dir, entry.path()) else {
            skipped.push(format!(
                "{}: skipped a path that is not valid UTF-8",
                entry.path().display()
            ));
            continue;
        };
        match entry.metadata() {
            Ok(metadata) if metadata.len() > MAX_FILE_BYTES => {
                skipped.push(format!(
                    "{}: skipped an oversized file ({} bytes > {MAX_FILE_BYTES})",
                    entry.path().display(),
                    metadata.len()
                ));
                continue;
            }
            Ok(_) => {}
            Err(error) => {
                skipped.push(format!(
                    "{}: cannot read file metadata: {error}",
                    entry.path().display()
                ));
                continue;
            }
        }
        match fs::read(entry.path()) {
            Ok(bytes) => files.push((relative, bytes)),
            Err(error) => skipped.push(format!(
                "{}: cannot read the file: {error}",
                entry.path().display()
            )),
        }
    }
    files
}

fn skill_candidate(
    agent: AgentId,
    id: String,
    dir: &Path,
    root: &Path,
    skipped: &mut Vec<String>,
) -> Option<Candidate> {
    let files = collect_directory(dir, skipped);
    if !files.iter().any(|(path, _)| path == SKILL_ENTRY) {
        skipped.push(format!(
            "skill/{id}: skipped because {SKILL_ENTRY} is missing from {}",
            dir.display()
        ));
        return None;
    }
    let (source_root, source_relative) = source_location(root, dir);
    Some(Candidate {
        kind: AssetKind::Skill,
        id,
        agent,
        origin: dir.to_path_buf(),
        source_root,
        source_relative,
        files,
        conflict_digest: None,
    })
}

fn discover_skills(home: &Path, out: &mut Vec<Candidate>, skipped: &mut Vec<String>) {
    for agent in [AgentId::ClaudeCode, AgentId::Codex, AgentId::OpenCode] {
        let Some(root) = adapters::by_id(agent).root(Scope::Global, home) else {
            continue;
        };
        let skills = root.join("skills");
        if !skills.is_dir() {
            continue;
        }
        for entry in WalkDir::new(&skills)
            .max_depth(MAX_SCAN_DEPTH)
            .follow_links(false)
            .into_iter()
            .flatten()
        {
            if entry.depth() == 0 || !entry.file_type().is_file() {
                continue;
            }
            let name = entry.file_name().to_string_lossy();
            if name != SKILL_ENTRY {
                // Flat `<name>.md` files are how the v1 engine imported skills;
                // this release only imports directory assets with an entry.
                if entry.depth() == 1 && entry.path().extension().is_some_and(|ext| ext == "md") {
                    skipped.push(format!(
                        "skill/{}: flat skill file not imported (expected a directory with {SKILL_ENTRY})",
                        entry.path().display()
                    ));
                }
                continue;
            }
            if entry.depth() < 2 {
                skipped.push(format!(
                    "{}: {SKILL_ENTRY} must live in its own directory",
                    entry.path().display()
                ));
                continue;
            }
            let Some(dir) = entry.path().parent() else {
                continue;
            };
            let raw_id = dir
                .file_name()
                .and_then(|name| name.to_str())
                .unwrap_or_default();
            let Some(id) = normalize_id(raw_id) else {
                skipped.push(format!(
                    "skill/{raw_id}: skipped because the directory name is not a usable asset ID"
                ));
                continue;
            };
            if let Some(candidate) = skill_candidate(agent, id, dir, &root, skipped) {
                out.push(candidate);
            }
        }
    }
}

fn agent_candidate(
    agent: AgentId,
    id: String,
    source: &Path,
    root: &Path,
    skipped: &mut Vec<String>,
) -> Option<Candidate> {
    let metadata = match fs::metadata(source) {
        Ok(metadata) => metadata,
        Err(error) => {
            skipped.push(format!(
                "agent/{id}: cannot read {}: {error}",
                source.display()
            ));
            return None;
        }
    };
    if metadata.len() > MAX_FILE_BYTES {
        skipped.push(format!(
            "agent/{id}: skipped an oversized file ({} bytes > {MAX_FILE_BYTES})",
            metadata.len()
        ));
        return None;
    }
    let bytes = match fs::read(source) {
        Ok(bytes) => bytes,
        Err(error) => {
            skipped.push(format!(
                "agent/{id}: cannot read {}: {error}",
                source.display()
            ));
            return None;
        }
    };
    let (source_root, source_relative) = source_location(root, source);
    Some(Candidate {
        kind: AssetKind::Agent,
        id,
        agent,
        origin: source.to_path_buf(),
        source_root,
        source_relative,
        files: vec![(AGENT_ENTRY.to_string(), bytes)],
        conflict_digest: None,
    })
}

fn discover_agents(home: &Path, out: &mut Vec<Candidate>, skipped: &mut Vec<String>) {
    // Only markdown subagents are imported: Codex stores subagents as TOML,
    // which cannot be the markdown `AGENT.md` payload the asset layout stores.
    let mut sources: Vec<(AgentId, PathBuf, PathBuf)> = Vec::new();
    for agent in [AgentId::ClaudeCode, AgentId::OpenCode] {
        let Some(root) = adapters::by_id(agent).root(Scope::Global, home) else {
            continue;
        };
        sources.push((agent, root.clone(), root.join("agents")));
        if agent == AgentId::OpenCode {
            // OpenCode historically used the singular directory as well.
            sources.push((agent, root.clone(), root.join("agent")));
        }
    }

    for (agent, root, dir) in sources {
        if !dir.is_dir() {
            continue;
        }
        for entry in WalkDir::new(&dir)
            .max_depth(MAX_SCAN_DEPTH)
            .follow_links(false)
            .into_iter()
            .flatten()
        {
            if entry.depth() == 0 {
                continue;
            }
            if entry.file_type().is_symlink() {
                skipped.push(format!(
                    "{}: skipped a symbolic link",
                    entry.path().display()
                ));
                continue;
            }
            if !entry.file_type().is_file()
                || !entry.path().extension().is_some_and(|ext| ext == "md")
            {
                continue;
            }
            let raw_id = entry
                .path()
                .file_stem()
                .and_then(|stem| stem.to_str())
                .unwrap_or_default();
            let Some(id) = normalize_id(raw_id) else {
                skipped.push(format!(
                    "agent/{raw_id}: skipped because the file name is not a usable asset ID"
                ));
                continue;
            };
            if let Some(candidate) = agent_candidate(agent, id, entry.path(), &root, skipped) {
                out.push(candidate);
            }
        }
    }
}

fn read_json_servers(
    path: &Path,
    servers_key: &str,
) -> std::result::Result<Vec<(String, Value)>, String> {
    let raw = match fs::read_to_string(path) {
        Ok(raw) => raw,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(error) => return Err(format!("cannot read {}: {error}", path.display())),
    };
    let value: Value = serde_json::from_str(&raw)
        .map_err(|error| format!("invalid JSON in {}: {error}", path.display()))?;
    let Some(servers) = value.get(servers_key) else {
        return Ok(Vec::new());
    };
    let servers = servers.as_object().ok_or_else(|| {
        format!(
            "{}: {servers_key:?} is not an object; refusing to read MCP servers from it",
            path.display()
        )
    })?;
    Ok(servers
        .iter()
        .map(|(name, entry)| (name.clone(), entry.clone()))
        .collect())
}

fn read_toml_servers(
    path: &Path,
    table_prefix: &str,
) -> std::result::Result<Vec<(String, Value)>, String> {
    let raw = match fs::read_to_string(path) {
        Ok(raw) => raw,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(error) => return Err(format!("cannot read {}: {error}", path.display())),
    };
    let value: toml::Value = toml::from_str(&raw)
        .map_err(|error| format!("invalid TOML in {}: {error}", path.display()))?;
    let Some(servers) = value.get(table_prefix) else {
        return Ok(Vec::new());
    };
    let table = servers.as_table().ok_or_else(|| {
        format!(
            "{}: {table_prefix:?} is not a TOML table; refusing to read MCP servers from it",
            path.display()
        )
    })?;
    let mut out = Vec::new();
    for (name, entry) in table {
        let json = serde_json::to_value(entry)
            .map_err(|error| format!("cannot convert {name:?} in {}: {error}", path.display()))?;
        out.push((name.clone(), json));
    }
    Ok(out)
}

fn read_mcp_servers(
    path: &Path,
    format: &McpConfigFormat,
) -> std::result::Result<Vec<(String, Value)>, String> {
    match format {
        McpConfigFormat::Json { servers_key } | McpConfigFormat::OpenCodeJson { servers_key } => {
            read_json_servers(path, servers_key)
        }
        McpConfigFormat::TomlTables { table_prefix } => read_toml_servers(path, table_prefix),
    }
}

/// OpenCode encodes the bearer as `headers.Authorization = "Bearer {env:NAME}"`.
fn bearer_from_opencode_headers(obj: &serde_json::Map<String, Value>) -> Option<String> {
    let auth = obj
        .get("headers")?
        .as_object()?
        .get("Authorization")?
        .as_str()?;
    let token = auth.strip_prefix("Bearer ")?.trim();
    token
        .strip_prefix("{env:")
        .and_then(|name| name.strip_suffix('}'))
        .filter(|name| !name.is_empty())
        .map(String::from)
}

fn string_array(value: Option<&Value>) -> Vec<String> {
    value
        .and_then(|value| value.as_array())
        .map(|items| {
            items
                .iter()
                .filter_map(|item| item.as_str().map(String::from))
                .collect()
        })
        .unwrap_or_default()
}

fn env_map(value: Option<&Value>) -> BTreeMap<String, EnvValue> {
    let mut env = BTreeMap::new();
    if let Some(values) = value.and_then(|value| value.as_object()) {
        for (key, value) in values {
            if let Some(value) = value.as_str() {
                env.insert(key.clone(), EnvValue::Literal(value.to_string()));
            }
        }
    }
    env
}

fn mcp_candidate(
    agent: AgentId,
    id: &str,
    origin: &Path,
    entry: &Value,
) -> std::result::Result<Candidate, String> {
    let obj = entry
        .as_object()
        .ok_or_else(|| "the server entry is not an object".to_string())?;

    let (command, args_from_command) = match obj.get("command") {
        Some(Value::String(command)) => (command.clone(), None),
        Some(Value::Array(parts)) => {
            let parts: Vec<String> = parts
                .iter()
                .filter_map(|part| part.as_str().map(String::from))
                .collect();
            match parts.split_first() {
                Some((command, rest)) => (command.clone(), Some(rest.to_vec())),
                None => (String::new(), None),
            }
        }
        _ => (String::new(), None),
    };
    let args = args_from_command.unwrap_or_else(|| string_array(obj.get("args")));
    let env = env_map(obj.get("environment").or_else(|| obj.get("env")));
    let url = obj
        .get("url")
        .and_then(|value| value.as_str())
        .map(String::from)
        .filter(|url| !url.is_empty());

    let bearer = match obj.get("bearer_token_env_var") {
        Some(Value::String(name)) if !name.trim().is_empty() => Some(name.trim().to_string()),
        _ => bearer_from_opencode_headers(obj),
    };
    if bearer.is_none()
        && url.is_some()
        && let Some(auth) = obj
            .get("headers")
            .and_then(|headers| headers.as_object())
            .and_then(|headers| headers.get("Authorization"))
            .and_then(|value| value.as_str())
        && auth
            .strip_prefix("Bearer ")
            .is_some_and(|rest| !rest.trim().is_empty())
    {
        return Err(
            "a literal Authorization bearer is not imported — use `Bearer {env:NAME}` instead"
                .to_string(),
        );
    }

    let has_stdio = !command.is_empty();
    if !has_stdio && url.is_none() {
        return Err(
            "the server entry has neither a `command` (stdio) nor a `url` (http)".to_string(),
        );
    }

    let server = McpServer {
        name: id.to_string(),
        command,
        args,
        env,
        url,
        bearer_token_env_var: bearer.map(EnvValue::Literal),
        scope: vec![Scope::Global],
        // A stdio server is usable by every agent; an HTTP-only shape is
        // Codex/OpenCode-specific, so it stays with the agent that declared it.
        agents: if has_stdio {
            AgentId::ALL.to_vec()
        } else {
            vec![agent]
        },
    };
    server.validate().map_err(|error| error.to_string())?;

    let mut bytes = toml::to_string_pretty(&server)
        .map_err(|error| format!("cannot serialize the MCP server: {error}"))?
        .into_bytes();
    if !bytes.ends_with(b"\n") {
        bytes.push(b'\n');
    }

    // Env values, the derived agent list and scope are how one machine wires
    // the server, not part of its identity. Two agents with the same command /
    // args / URL / bearer are the same server; the highest-priority source
    // wins without a conflict.
    let mut canonical = server.clone();
    canonical.env.clear();
    canonical.agents.clear();
    canonical.scope.clear();
    let canonical_bytes = toml::to_string_pretty(&canonical)
        .map_err(|error| format!("cannot serialize the MCP conflict signature: {error}"))?;
    let conflict_digest = sha256_hex(canonical_bytes.as_bytes());

    let relative = format!("{id}.toml");
    let (source_root, source_relative) = source_location(origin.parent().unwrap_or(origin), origin);
    Ok(Candidate {
        kind: AssetKind::Mcp,
        id: id.to_string(),
        agent,
        origin: origin.to_path_buf(),
        source_root,
        source_relative,
        files: vec![(relative, bytes)],
        conflict_digest: Some(conflict_digest),
    })
}

fn discover_mcp(home: &Path, out: &mut Vec<Candidate>, skipped: &mut Vec<String>) {
    for agent in AgentId::ALL {
        let Some(target) = adapters::by_id(agent).mcp_target(Scope::Global, home) else {
            continue;
        };
        let servers = match read_mcp_servers(&target.path, &target.format) {
            Ok(servers) => servers,
            Err(reason) => {
                skipped.push(format!("mcp: {reason}"));
                continue;
            }
        };
        for (raw_name, entry) in servers {
            let Some(id) = normalize_id(&raw_name) else {
                skipped.push(format!(
                    "mcp/{raw_name}: skipped because the server name is not a usable asset ID"
                ));
                continue;
            };
            match mcp_candidate(agent, &id, &target.path, &entry) {
                Ok(candidate) => out.push(candidate),
                Err(reason) => skipped.push(format!("mcp/{raw_name}: {reason}")),
            }
        }
    }
}

fn safe_relative_path(base: &Path, relative: &str) -> Option<PathBuf> {
    if relative.is_empty() {
        return None;
    }
    let mut path = base.to_path_buf();
    for part in relative.split('/') {
        if part.is_empty() || part == "." || part == ".." {
            return None;
        }
        path.push(part);
    }
    Some(path)
}

fn remove_stale_files(dir: &Path, keep: &BTreeSet<String>) {
    if !dir.is_dir() {
        return;
    }
    for entry in WalkDir::new(dir)
        .max_depth(MAX_SCAN_DEPTH)
        .follow_links(false)
        .into_iter()
        .flatten()
    {
        if entry.depth() == 0 || !entry.file_type().is_file() {
            continue;
        }
        if has_git_component(entry.path()) {
            continue;
        }
        let Some(relative) = relative_path(dir, entry.path()) else {
            continue;
        };
        if !keep.contains(&relative) {
            let _ = fs::remove_file(entry.path());
        }
    }
}

/// Write only the publishable files into the store working tree and mirror the
/// source set exactly: a file the evaluator excluded (including one an earlier
/// scan copied) is removed here.
fn write_candidate(
    store_root: &Path,
    kind: AssetKind,
    id: &str,
    files: &[(String, Vec<u8>)],
) -> Result<()> {
    let base = match kind {
        AssetKind::Skill => store_root.join("skills").join(id),
        AssetKind::Agent => store_root.join("agents").join(id),
        AssetKind::Mcp => store_root.join("mcp"),
    };
    fs::create_dir_all(&base).map_err(|source| {
        internal(format!(
            "cannot create the asset directory {}: {source}",
            base.display()
        ))
    })?;

    let keep: BTreeSet<String> = files.iter().map(|(path, _)| path.clone()).collect();
    for (relative, bytes) in files {
        let target = safe_relative_path(&base, relative).ok_or_else(|| {
            internal(format!(
                "refusing to write the unexpected asset path {relative:?}"
            ))
        })?;
        if let Some(parent) = target.parent() {
            fs::create_dir_all(parent).map_err(|source| {
                internal(format!(
                    "cannot create the asset directory {}: {source}",
                    parent.display()
                ))
            })?;
        }
        fs::write(&target, bytes).map_err(|source| {
            internal(format!(
                "cannot write the asset file {}: {source}",
                target.display()
            ))
        })?;
    }

    if kind != AssetKind::Mcp {
        remove_stale_files(&base, &keep);
    }
    Ok(())
}

/// The `supportedAgents` a scan assigns.
///
/// A brand-new asset supports every agent it was found in (the deduplicated
/// union of the group's source agents). An existing asset keeps the value the
/// user already has — including an empty value, which means "all agents" for
/// legacy metadata. A scan never narrows or widens that on its own.
fn scanned_supported_agents(existing: Option<&AssetMeta>, group: &[Candidate]) -> Vec<String> {
    if let Some(existing) = existing {
        return existing.supported_agents.clone();
    }
    let mut agents: Vec<String> = group
        .iter()
        .map(|candidate| candidate.agent.as_str().to_string())
        .collect();
    agents.sort();
    agents.dedup();
    agents
}

fn build_meta(
    kind: AssetKind,
    id: &str,
    existing: Option<&AssetMeta>,
    files: &[AssetFile],
    group: &[Candidate],
) -> AssetMeta {
    let now = now_secs();
    let digest = tree::digest_from_files(kind, files);
    AssetMeta {
        schema: meta::META_SCHEMA,
        kind,
        id: id.to_string(),
        name: existing
            .map(|meta| meta.name.clone())
            .filter(|name| !name.is_empty())
            .unwrap_or_else(|| id.to_string()),
        description: existing
            .map(|meta| meta.description.clone())
            .unwrap_or_default(),
        remark: existing.map(|meta| meta.remark.clone()).unwrap_or_default(),
        version: existing
            .map(|meta| meta.version.clone())
            .filter(|version| !version.is_empty())
            .unwrap_or_else(|| "0.0.0".to_string()),
        deleted: false,
        content_digest: Some(digest),
        entry: match kind {
            AssetKind::Mcp => None,
            _ => Some(tree::entry_name(kind, id)),
        },
        files: files.to_vec(),
        exclude: existing
            .map(|meta| meta.exclude.clone())
            .unwrap_or_default(),
        include: existing
            .map(|meta| meta.include.clone())
            .unwrap_or_default(),
        created_at: existing.map(|meta| meta.created_at).unwrap_or(now),
        updated_at: now,
        base_global_version: existing.and_then(|meta| meta.base_global_version.clone()),
        // A new asset records the union of the agents it was found in; an
        // existing asset keeps the user's edited value and never changes it.
        supported_agents: scanned_supported_agents(existing, group),
        large_files: existing
            .map(|meta| meta.large_files.clone())
            .unwrap_or_default(),
    }
}

/// Per-file status against the previous metadata index.
fn diff_files(existing: &[AssetFile], current: &[AssetFile]) -> Vec<ScanFileChange> {
    let before: BTreeMap<&str, &str> = existing
        .iter()
        .map(|file| (file.relative_path.as_str(), file.digest.as_str()))
        .collect();
    let after: BTreeMap<&str, &str> = current
        .iter()
        .map(|file| (file.relative_path.as_str(), file.digest.as_str()))
        .collect();

    let mut changes = BTreeMap::new();
    for (path, digest) in &after {
        let status = match before.get(path) {
            None => ScanFileStatus::Added,
            Some(previous) if previous == digest => ScanFileStatus::Unchanged,
            Some(_) => ScanFileStatus::Modified,
        };
        changes.insert(*path, status);
    }
    for path in before.keys() {
        if !after.contains_key(path) {
            changes.insert(*path, ScanFileStatus::Removed);
        }
    }

    changes
        .into_iter()
        .map(|(path, status)| ScanFileChange {
            path: path.to_string(),
            status,
        })
        .collect()
}

/// Scan this machine's global agent directories and write the normalized
/// publishable files plus working-tree metadata into the store.
pub fn scan_global(store_root: &Path, options: &ScanOptions) -> Result<ScanReport> {
    // `overwrite` described the old draft-conflict flow; the scan now always
    // writes the publishable set, so the flag no longer changes behaviour.
    let _ = options;
    repo::ensure_openable(store_root)?;

    let mut skipped: Vec<String> = Vec::new();
    let mut conflicts: Vec<String> = Vec::new();
    let mut candidates: Vec<Candidate> = Vec::new();

    match platform::home_dir() {
        Some(home) => {
            discover_skills(&home, &mut candidates, &mut skipped);
            discover_agents(&home, &mut candidates, &mut skipped);
            discover_mcp(&home, &mut candidates, &mut skipped);
        }
        None => skipped.push(
            "no home directory on this machine — no agent directories were scanned".to_string(),
        ),
    }

    let mut groups: BTreeMap<(u8, String), Vec<Candidate>> = BTreeMap::new();
    for candidate in candidates {
        groups
            .entry((kind_rank(candidate.kind), candidate.id.clone()))
            .or_default()
            .push(candidate);
    }

    let mut assets = Vec::new();
    let mut source_map = Vec::new();
    for (_, mut group) in groups {
        group.sort_by(|a, b| {
            source_priority(a.agent)
                .cmp(&source_priority(b.agent))
                .then_with(|| a.origin.cmp(&b.origin))
        });

        let Some(winner) = group.first() else {
            continue;
        };
        let kind = winner.kind;
        let id = winner.id.clone();
        let existing = meta::read(store_root, kind, &id)?;

        // A tombstoned asset is never re-imported: that would undo a publish
        // deletion on the next scan.
        if existing.as_ref().is_some_and(|meta| meta.deleted) {
            skipped.push(format!(
                "{}/{}: marked deleted in the store, not re-imported",
                kind_key(kind),
                id
            ));
            continue;
        }

        // The user's patterns come from the working-tree metadata, not from
        // the source directory. `exclude` wins over `include`; an entry file
        // in `exclude` is rejected here.
        let rules = tree::rules_for_meta(kind, &id, existing.as_ref())?;

        // Evaluate every source with the same rules so a conflict means "the
        // publishable content differs", not "one source has a local .env".
        let mut evaluated = Vec::with_capacity(group.len());
        for candidate in &group {
            let (files, excluded) = tree::evaluate_source_files(&rules, &candidate.files);
            let digest = tree::digest_from_files(kind, &files);
            let conflict_digest = candidate
                .conflict_digest
                .clone()
                .unwrap_or_else(|| digest.clone());
            evaluated.push((files, excluded, digest, conflict_digest));
        }
        let winner_conflict = evaluated[0].3.clone();

        let mut asset_conflicts = Vec::new();
        for (index, candidate) in group.iter().enumerate().skip(1) {
            if evaluated[index].3 != winner_conflict {
                let message = format!(
                    "{}/{}: the {} source at {} differs from the winning {} source",
                    kind_key(kind),
                    id,
                    candidate.agent.as_str(),
                    candidate.origin.display(),
                    winner.agent.as_str()
                );
                conflicts.push(message.clone());
                asset_conflicts.push(message);
            }
        }

        let (winner_files, winner_excluded, new_digest, _) = evaluated.remove(0);
        let keep: HashSet<&str> = winner_files
            .iter()
            .map(|file| file.relative_path.as_str())
            .collect();
        let writable: Vec<(String, Vec<u8>)> = winner
            .files
            .iter()
            .filter(|(path, _)| keep.contains(path.as_str()))
            .cloned()
            .collect();
        write_candidate(store_root, kind, &id, &writable)?;

        let changes = diff_files(
            existing
                .as_ref()
                .map(|meta| meta.files.as_slice())
                .unwrap_or(&[]),
            &winner_files,
        );

        // A re-scan with identical publishable content and an already current
        // schema-2 metadata file is a no-op; rewriting it would only bump
        // `updated_at` and leave the repository dirty for nothing.
        let metadata_current = existing.as_ref().is_some_and(|meta| {
            meta.schema == meta::META_SCHEMA
                && meta.content_digest.as_deref() == Some(new_digest.as_str())
                && meta.files == winner_files
        });
        if !metadata_current {
            let new_meta = build_meta(kind, &id, existing.as_ref(), &winner_files, &group);
            meta::write(store_root, &new_meta)?;
        }

        source_map.push(GlobalSourceMapEntry {
            asset_type: kind,
            asset_id: id.clone(),
            sources: group.iter().map(Candidate::source).collect(),
        });

        let status = match &existing {
            None => ScanStatus::New,
            Some(meta) if meta.content_digest.as_deref() == Some(new_digest.as_str()) => {
                ScanStatus::Unchanged
            }
            Some(_) => ScanStatus::Changed,
        };

        assets.push(ScannedAsset {
            kind,
            id,
            source: winner.agent.as_str().to_string(),
            status,
            files: winner_files,
            changes,
            excluded: winner_excluded,
            conflicts: asset_conflicts,
        });
    }

    let dedup = |items: Vec<String>| -> Vec<String> {
        let mut set = BTreeSet::new();
        for item in items {
            set.insert(item);
        }
        set.into_iter().collect()
    };

    Ok(ScanReport {
        assets,
        skipped: dedup(skipped),
        conflicts: dedup(conflicts),
        source_map,
    })
}
