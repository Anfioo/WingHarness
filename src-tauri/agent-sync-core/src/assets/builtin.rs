//! The built-in MCP Hub asset seeded into a fresh global store.
//!
//! WingHarness ships one built-in asset: an SSE MCP client pointed at the
//! local MCP Hub. It is written into the main store on initialization and
//! committed there like any other asset, so it enters the normal asset list,
//! install, project fork and sync flows without a separate code path.

use std::collections::BTreeMap;
use std::fs;
use std::path::Path;

use serde::{Deserialize, Serialize};

use crate::assets::{
    AgentSyncError, AgentSyncErrorCode, AssetFile, AssetKind, AssetMeta, Result,
};
use crate::assets::meta;
use crate::assets::tree;
use crate::store::git;

pub const BUILTIN_MCP_ID: &str = "mcphub";
pub const BUILTIN_MCP_PORT: u16 = 24680;
const BUILTIN_MCP_NAME: &str = "MCP Hub";
const BUILTIN_MCP_VERSION: &str = "1.0.0";
const BUILTIN_MCP_DESCRIPTION: &str = "WingHarness built-in MCP Hub (SSE)";
/// Environment variable holding the MCP Hub token; the shared config stores
/// only this reference, never the token value.
const BUILTIN_MCP_BEARER_ENV: &str = "MCPHUB_TOKEN";
/// Agents that can render HTTP MCP entries.
const BUILTIN_MCP_AGENTS: &[&str] = &[
    "claude-code",
    "cursor",
    "copilot",
    "codex",
    "opencode",
];

#[derive(Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct BuiltinMcpToml {
    name: String,
    command: String,
    args: Vec<String>,
    env: BTreeMap<String, String>,
    url: String,
    bearer_token_env_var: String,
}

fn builtin_toml() -> String {
    let server = BuiltinMcpToml {
        name: BUILTIN_MCP_NAME.to_string(),
        command: String::new(),
        args: Vec::new(),
        env: BTreeMap::new(),
        url: format!("http://127.0.0.1:{BUILTIN_MCP_PORT}/sse"),
        bearer_token_env_var: BUILTIN_MCP_BEARER_ENV.to_string(),
    };
    let mut text = toml::to_string_pretty(&server).unwrap_or_default();
    text.push('\n');
    text
}

fn map_git_error(context: &str, error: crate::error::Error) -> AgentSyncError {
    AgentSyncError::new(
        AgentSyncErrorCode::Internal,
        format!("{context}: {error}"),
    )
}

/// Seed the built-in MCP Hub asset into `root` and commit the pair of files.
///
/// Re-running is a no-op: once `meta/mcp/mcphub.json` exists, neither the
/// metadata nor the committed TOML is touched, so user edits and history stay
/// intact. A store with an existing `mcp/mcphub.toml` but no metadata is left
/// alone rather than overwriting a hand-written asset.
pub fn seed(root: &Path) -> Result<()> {
    let id = BUILTIN_MCP_ID;
    if meta::read(root, AssetKind::Mcp, id)?.is_some() {
        return Ok(());
    }
    let toml_rel = format!("mcp/{id}.toml");
    let toml_path = root.join(&toml_rel);
    if toml_path.exists() {
        return Ok(());
    }

    let text = builtin_toml();
    let digest = tree::digest_from_files(
        AssetKind::Mcp,
        &[AssetFile {
            relative_path: format!("{id}.toml"),
            digest: format!("sha256:{}", sha256_hex(text.as_bytes())),
            size: text.len() as u64,
        }],
    );

    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0);
    let meta = AssetMeta {
        schema: meta::META_SCHEMA,
        kind: AssetKind::Mcp,
        id: id.to_string(),
        name: BUILTIN_MCP_NAME.to_string(),
        description: BUILTIN_MCP_DESCRIPTION.to_string(),
        remark: String::new(),
        version: BUILTIN_MCP_VERSION.to_string(),
        deleted: false,
        content_digest: Some(digest),
        entry: Some(format!("{id}.toml")),
        files: vec![AssetFile {
            relative_path: format!("{id}.toml"),
            digest: format!("sha256:{}", sha256_hex(text.as_bytes())),
            size: text.len() as u64,
        }],
        exclude: Vec::new(),
        include: Vec::new(),
        created_at: now,
        base_global_version: None,
        supported_agents: BUILTIN_MCP_AGENTS
            .iter()
            .map(|agent| (*agent).to_string())
            .collect(),
        large_files: Vec::new(),
    };

    fs::create_dir_all(root.join("mcp")).map_err(|source| {
        AgentSyncError::new(
            AgentSyncErrorCode::Internal,
            format!("cannot create the built-in asset directory: {source}"),
        )
    })?;
    fs::write(&toml_path, text).map_err(|source| {
        AgentSyncError::new(
            AgentSyncErrorCode::Internal,
            format!("cannot write the built-in MCP asset: {source}"),
        )
    })?;
    meta::write(root, &meta)?;

    let meta_rel = meta::meta_rel_path(AssetKind::Mcp, id);
    git::add_paths(root, &[meta_rel.clone(), toml_rel.clone()])
        .map_err(|error| map_git_error("staging the built-in MCP asset", error))?;
    git::commit_paths(
        root,
        &[meta_rel, toml_rel],
        "feat(asset): add built-in MCP Hub asset",
    )
    .map_err(|error| map_git_error("committing the built-in MCP asset", error))?;
    Ok(())
}

fn sha256_hex(bytes: &[u8]) -> String {
    use sha2::Digest as _;
    use std::fmt::Write as _;
    let mut out = String::with_capacity(64);
    for byte in sha2::Sha256::digest(bytes) {
        let _ = write!(out, "{byte:02x}");
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::assets::repo;

    #[test]
    fn seeds_once_and_matches_the_asset_metadata() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        repo::init(root, None).unwrap();
        seed(root).unwrap();
        assert_eq!(meta::list_summaries(root).unwrap().len(), 1);
        let parsed = crate::mcp::parse_mcp_toml(
            &fs::read_to_string(root.join("mcp/mcphub.toml")).unwrap(),
        )
        .unwrap();
        assert_eq!(parsed.name, BUILTIN_MCP_NAME);
        assert!(parsed.has_http());
        assert!(!parsed.has_stdio());
        assert_eq!(parsed.url.as_deref(), Some("http://127.0.0.1:24680/sse"));
        assert_eq!(
            parsed.bearer_token_env_var,
            Some(crate::mcp::EnvValue::Literal(BUILTIN_MCP_BEARER_ENV.to_string()))
        );

        seed(root).unwrap();
        assert_eq!(meta::list_summaries(root).unwrap().len(), 1);
    }

    #[test]
    fn supported_agents_are_http_agents() {
        for agent in BUILTIN_MCP_AGENTS {
            assert!(crate::model::AgentId::ALL
                .iter()
                .any(|id| id.as_str() == *agent));
        }
    }
}
