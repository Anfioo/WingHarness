// Adapted from Soflution1/McpHub (MIT)

//! API token management for SSE clients (Cursor / Claude Desktop).
//!
//! Upstream kept the token store inline in `main.rs` / `dashboard.rs`; the
//! standalone `auth` module was declared but never shipped. Rebuilt here from
//! the call sites in `dashboard.rs` (handle_list_tokens / handle_create_token
//! / handle_revoke_token / validate_token) and `main.rs` (CLI `token`
//! subcommands).

use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::time::UNIX_EPOCH;

use crate::mcphub::paths;

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct TokenEntry {
    pub name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub allowed_servers: Option<Vec<String>>,
    #[serde(default)]
    pub created_at: u64,
}

#[derive(Serialize, Deserialize, Default)]
pub struct TokenStore {
    pub tokens: HashMap<String, TokenEntry>,
}

fn now_secs() -> u64 {
    std::time::SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

fn read_store(path: &std::path::Path) -> std::io::Result<TokenStore> {
    match std::fs::read(path) {
        Ok(bytes) => Ok(serde_json::from_slice(&bytes)?),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound && missing(path) => {
            Ok(TokenStore::default())
        }
        Err(e) => Err(e),
    }
}

// A dangling link or metadata error is not proof of absence.
fn missing(path: &std::path::Path) -> bool {
    matches!(std::fs::symlink_metadata(path), Err(e) if e.kind() == std::io::ErrorKind::NotFound)
}

pub fn load_tokens() -> TokenStore {
    read_store(&paths::tokens_path()).unwrap_or_default()
}

/// Persist the token store. Written with 0600 permissions on Unix.
pub fn save_tokens(store: &TokenStore) -> std::io::Result<()> {
    let path = paths::tokens_path();
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent)?;
    }
    let json = serde_json::to_string_pretty(store)?;
    std::fs::write(&path, json)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let perms = std::fs::Permissions::from_mode(0o600);
        let _ = std::fs::set_permissions(&path, perms);
    }
    Ok(())
}

/// Create a new named token, persist it, and return the opaque token string.
pub fn create_token(name: &str, allowed_servers: Option<Vec<String>>) -> String {
    let token = format!("mcphub_{}", uuid::Uuid::new_v4());
    let entry = TokenEntry {
        name: name.to_string(),
        allowed_servers,
        created_at: now_secs(),
    };
    let mut store = load_tokens();
    store.tokens.insert(token.clone(), entry);
    if let Err(e) = save_tokens(&store) {
        eprintln!("[McpHub][WARN] Failed to save tokens: {}", e);
    }
    token
}

/// Update a token's display name and allowed servers. The opaque token string
/// and creation time never change. `None` for `allowed_servers` means all
/// servers; `Some(vec![])` keeps the existing allow-all semantics on read.
pub fn update_token(
    token: &str,
    name: Option<&str>,
    allowed_servers: Option<Vec<String>>,
) -> Option<TokenEntry> {
    let mut store = load_tokens();
    let updated = {
        let entry = store.tokens.get_mut(token)?;
        if let Some(name) = name {
            let trimmed = name.trim();
            if !trimmed.is_empty() {
                entry.name = trimmed.to_string();
            }
        }
        entry.allowed_servers = allowed_servers;
        entry.clone()
    };
    if let Err(e) = save_tokens(&store) {
        eprintln!("[McpHub][WARN] Failed to save tokens: {}", e);
    }
    Some(updated)
}

/// Remove a token by its opaque string. Returns true if it existed.
pub fn revoke_token(token: &str) -> bool {
    let mut store = load_tokens();
    if store.tokens.remove(token).is_some() {
        let _ = save_tokens(&store);
        true
    } else {
        false
    }
}

/// Bind a session to a credential, never to a user-provided display name.
#[derive(Clone, Copy, PartialEq, Eq)]
pub struct Principal {
    pub fingerprint: [u8; 32],
    pub servers: bool,
}

impl Principal {
    fn new(token: &str, entry: &TokenEntry) -> Self {
        use sha2::{Digest, Sha256};
        Self {
            fingerprint: Sha256::digest(token.as_bytes()).into(),
            servers: entry.allowed_servers.as_ref().map_or(true, |names| {
                names.iter().any(|n| super::builtin::is_builtin(n))
            }),
        }
    }
}

/// Decide access and scope from one snapshot. Only Ok(None) permits anonymous access.
pub(super) fn authenticate(header: Option<&str>) -> Result<Option<Principal>, ()> {
    authenticate_at(header, &paths::tokens_path(), &paths::legacy_marker_path())
}

fn authenticate_at(
    header: Option<&str>,
    store_path: &std::path::Path,
    marker: &std::path::Path,
) -> Result<Option<Principal>, ()> {
    let store = read_store(store_path).map_err(|_| ())?;
    if store.tokens.is_empty() {
        // Never read the retired credential. Upgrades require a named token.
        return if missing(marker) { Ok(None) } else { Err(()) };
    }
    let header = header.ok_or(())?;
    let token = header
        .strip_prefix("Bearer ")
        .or_else(|| header.strip_prefix("bearer "))
        .unwrap_or(header)
        .trim();
    if token.is_empty() {
        return Err(());
    }
    let entry = store.tokens.get(token).ok_or(())?;
    Ok(Some(Principal::new(token, entry)))
}

#[test]
fn upgrades_require_named_tokens_without_legacy_fallback() {
    let dir = tempfile::tempdir().unwrap();
    let store = dir.path().join("tokens.json");
    let marker = dir.path().join("auth-token");
    let check = |header: Option<&str>| authenticate_at(header, &store, &marker);
    assert!(matches!(check(None), Ok(None)));
    std::fs::write(&marker, "old").unwrap();
    assert!(check(None).is_err());
    assert!(check(Some("Bearer old")).is_err());
    std::fs::write(
        &store,
        r#"{"tokens":{"new":{"name":"demo","allowed_servers":[]}}}"#,
    )
    .unwrap();
    assert!(check(None).is_err());
    assert!(check(Some("old")).is_err());
    for header in ["Bearer new", "bearer new", "new"] {
        assert!(!check(Some(header)).unwrap().unwrap().servers);
    }
    std::fs::write(&store, r#"{"tokens":{}}"#).unwrap();
    assert!(check(None).is_err());
    let absent = dir.path().join("absent");
    let check = |header: Option<&str>| authenticate_at(header, &store, &absent);
    assert!(matches!(check(None), Ok(None)));
    std::fs::write(&store, "{").unwrap();
    assert!(check(None).is_err());
}

#[test]
fn token_scope_is_checked_independently_of_name() {
    let mut entry = TokenEntry {
        name: "client".into(),
        created_at: 0,
        allowed_servers: None,
    };
    let a = Principal::new("mock-a", &entry);
    assert!(a.servers);
    assert_ne!(a.fingerprint, Principal::new("mock-b", &entry).fingerprint);
    for scope in [vec![], vec!["other".into()]] {
        entry.allowed_servers = Some(scope);
        assert!(!Principal::new("mock-a", &entry).servers);
    }
    entry.allowed_servers = Some(vec!["servers".into()]);
    assert!(Principal::new("mock-a", &entry).servers);
}
