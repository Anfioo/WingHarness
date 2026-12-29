//! SSH port forwarding: local (`-L`) listeners and remote (`-R`) listeners.
//!
//! A local rule binds a TCP listener on this machine and opens a
//! `direct-tcpip` channel to the target through the profile's connection for
//! every accepted connection. A remote rule asks the server (through
//! `tcpip-forward`) to listen there; incoming `forwarded-tcpip` channels are
//! handed to the local target by the client handler (`ssh::client`), using the
//! [`RemoteRegistry`] shared with it.
//!
//! Rules keyed by profile. Manual rules auto-start when their profile connects;
//! rules created by the server-scoped browser (`ForwardMode::Auto`) start on
//! demand and disappear once the browser releases them. Persisted rules live
//! in `<data dir>/server/forwards.json`; the user opts in from the port
//! forwarding view.

use std::collections::{HashMap, HashSet};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::Duration;

use serde::{Deserialize, Serialize};
use tokio::net::{TcpListener, TcpStream};
use tokio::task::JoinHandle;

use crate::error::{ServerError, ServerResult};
use crate::events;
use crate::models::{ForwardKind, ForwardMode, ForwardRule, ForwardRuleInput, ForwardStatus};
use crate::paths;
use crate::ssh::Connection;
use crate::store;

const VERSION: u32 = 1;
const FORWARDS_FILE: &str = "forwards.json";
const WATCH_INTERVAL: Duration = Duration::from_secs(2);
const CANCEL_TIMEOUT: Duration = Duration::from_secs(3);

fn now() -> i64 {
    store::unix_now()
}

fn new_id() -> String {
    uuid::Uuid::new_v4().to_string()
}

/// Targets of the remote forwards currently active on one profile's connection,
/// keyed by the port the server listens on.
#[derive(Default)]
pub struct RemoteRegistry {
    targets: Mutex<HashMap<u16, (String, u16)>>,
}

impl RemoteRegistry {
    pub(crate) fn lookup(&self, port: u16) -> Option<(String, u16)> {
        self.targets
            .lock()
            .ok()
            .and_then(|targets| targets.get(&port).cloned())
    }

    fn insert(&self, port: u16, target: (String, u16)) {
        if let Ok(mut targets) = self.targets.lock() {
            targets.insert(port, target);
        }
    }

    fn remove(&self, port: u16) {
        if let Ok(mut targets) = self.targets.lock() {
            targets.remove(&port);
        }
    }

    fn clear(&self) {
        if let Ok(mut targets) = self.targets.lock() {
            targets.clear();
        }
    }
}

/// What a running rule owns.
enum Runtime {
    Local {
        task: JoinHandle<()>,
    },
    Remote {
        registry: Arc<RemoteRegistry>,
        connection: Arc<Connection>,
        bind_host: String,
        remote_port: u16,
    },
}

struct RuleEntry {
    rule: ForwardRule,
    /// Browser tabs holding an auto rule; irrelevant for manual rules.
    owners: HashSet<String>,
    runtime: Option<Runtime>,
}

/// Owns every forward rule and the local listeners behind them.
pub struct ForwardManager {
    rules: Mutex<HashMap<String, RuleEntry>>,
    connections: Mutex<HashMap<String, Arc<Connection>>>,
    registries: Mutex<HashMap<String, Arc<RemoteRegistry>>>,
    /// Serialises every mutating operation, across await points.
    ops: tokio::sync::Mutex<()>,
    loaded: Mutex<bool>,
    app: OnceLock<tauri::AppHandle>,
}

impl Default for ForwardManager {
    fn default() -> Self {
        Self {
            rules: Mutex::new(HashMap::new()),
            connections: Mutex::new(HashMap::new()),
            registries: Mutex::new(HashMap::new()),
            ops: tokio::sync::Mutex::new(()),
            loaded: Mutex::new(false),
            app: OnceLock::new(),
        }
    }
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ForwardsFile {
    version: u32,
    #[serde(default)]
    rules: Vec<StoredForward>,
}

impl Default for ForwardsFile {
    fn default() -> Self {
        Self {
            version: VERSION,
            rules: Vec::new(),
        }
    }
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct StoredForward {
    id: String,
    profile_id: String,
    kind: ForwardKind,
    bind_host: String,
    bind_port: Option<u16>,
    target_host: String,
    target_port: u16,
    enabled: bool,
    created_at: i64,
    updated_at: i64,
}

fn normalize_host(raw: Option<&str>, default: &str) -> ServerResult<String> {
    let host = raw
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .unwrap_or(default);
    if host.len() > 253 || host.chars().any(|c| c.is_whitespace() || c.is_control()) {
        return Err(ServerError::invalid_input("The host is not valid."));
    }
    Ok(host.to_string())
}

fn require_port(port: u16) -> ServerResult<u16> {
    if port == 0 {
        return Err(ServerError::invalid_input(
            "The target port must be between 1 and 65535.",
        ));
    }
    Ok(port)
}

fn rule_ports(
    bind_host: Option<&str>,
    bind_port: Option<u16>,
    target_host: Option<&str>,
    target_port: u16,
) -> ServerResult<(String, Option<u16>, String, u16)> {
    let target_port = require_port(target_port)?;
    let target_host = normalize_host(target_host, "127.0.0.1")?;
    let bind_host = normalize_host(bind_host, "127.0.0.1")?;
    let bind_port = bind_port.filter(|port| *port != 0);
    Ok((bind_host, bind_port, target_host, target_port))
}

fn reusable_rule(
    rules: &HashMap<String, RuleEntry>,
    profile_id: &str,
    target_host: &str,
    target_port: u16,
) -> Option<(String, ForwardMode)> {
    rules
        .values()
        .filter(|entry| {
            entry.rule.profile_id == profile_id
                && entry.rule.kind == ForwardKind::Local
                && entry.rule.target_port == target_port
                && entry.rule.target_host.eq_ignore_ascii_case(target_host)
        })
        .min_by_key(|entry| {
            let mode_rank = if entry.rule.mode == ForwardMode::Manual {
                0
            } else {
                1
            };
            let status_rank = match entry.rule.status {
                ForwardStatus::Running => 0,
                ForwardStatus::Stopped => 1,
                ForwardStatus::Failed => 2,
            };
            (mode_rank, status_rank, entry.rule.created_at)
        })
        .map(|entry| (entry.rule.id.clone(), entry.rule.mode))
}

impl ForwardManager {
    pub fn new() -> Self {
        Self::default()
    }

    pub(crate) fn attach_app(&self, app: tauri::AppHandle) {
        let _ = self.app.set(app);
    }

    fn emit(&self, profile_id: &str) {
        if let Some(app) = self.app.get() {
            events::emit(
                app,
                events::SERVER_FORWARDS,
                serde_json::json!({ "profileId": profile_id }),
            );
        }
    }

    /// The remote-forward registry shared with a profile's SSH client handler.
    pub(crate) fn registry(&self, profile_id: &str) -> Arc<RemoteRegistry> {
        let mut registries = match self.registries.lock() {
            Ok(registries) => registries,
            Err(poisoned) => poisoned.into_inner(),
        };
        registries
            .entry(profile_id.to_string())
            .or_insert_with(|| Arc::new(RemoteRegistry::default()))
            .clone()
    }

    /// Load persisted rules once, on first use.
    fn ensure_loaded(&self) {
        let mut loaded = match self.loaded.lock() {
            Ok(loaded) => loaded,
            Err(poisoned) => poisoned.into_inner(),
        };
        if *loaded {
            return;
        }
        *loaded = true;
        drop(loaded);

        let Ok(path) = paths::forwards_path() else {
            return;
        };
        let bytes = match std::fs::read(&path) {
            Ok(bytes) => bytes,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => return,
            Err(error) => {
                log::warn!(
                    "server_forwards_read_failed path={} error={error}",
                    path.display()
                );
                return;
            }
        };
        let file = match serde_json::from_slice::<ForwardsFile>(&bytes) {
            Ok(file) if file.version == VERSION => file,
            Ok(file) => {
                log::warn!(
                    "server_forwards_unsupported_version path={} version={}",
                    path.display(),
                    file.version
                );
                store::backup(&path, FORWARDS_FILE);
                return;
            }
            Err(error) => {
                log::warn!(
                    "server_forwards_parse_failed path={} error={error}",
                    path.display()
                );
                store::backup(&path, FORWARDS_FILE);
                return;
            }
        };

        if let Ok(mut rules) = self.rules.lock() {
            for stored in file.rules {
                rules.insert(
                    stored.id.clone(),
                    RuleEntry {
                        rule: ForwardRule {
                            id: stored.id,
                            profile_id: stored.profile_id,
                            kind: stored.kind,
                            mode: ForwardMode::Manual,
                            bind_host: stored.bind_host,
                            bind_port: stored.bind_port,
                            actual_bind_port: None,
                            target_host: stored.target_host,
                            target_port: stored.target_port,
                            enabled: stored.enabled,
                            persisted: true,
                            status: ForwardStatus::Stopped,
                            error: None,
                            created_at: stored.created_at,
                            updated_at: stored.updated_at,
                        },
                        owners: HashSet::new(),
                        runtime: None,
                    },
                );
            }
        }
    }

    /// Write the persisted manual rules to `forwards.json`.
    fn save_persisted(&self) {
        let Ok(path) = paths::forwards_path() else {
            return;
        };
        let Ok(_guard) = store::lock_for_write() else {
            return;
        };
        let rules: Vec<StoredForward> = match self.rules.lock() {
            Ok(rules) => rules
                .values()
                .filter(|entry| entry.rule.persisted && entry.rule.mode == ForwardMode::Manual)
                .map(|entry| StoredForward {
                    id: entry.rule.id.clone(),
                    profile_id: entry.rule.profile_id.clone(),
                    kind: entry.rule.kind,
                    bind_host: entry.rule.bind_host.clone(),
                    bind_port: entry.rule.bind_port,
                    target_host: entry.rule.target_host.clone(),
                    target_port: entry.rule.target_port,
                    enabled: entry.rule.enabled,
                    created_at: entry.rule.created_at,
                    updated_at: entry.rule.updated_at,
                })
                .collect(),
            Err(_) => Vec::new(),
        };
        let file = ForwardsFile {
            version: VERSION,
            rules,
        };
        if let Err(error) = store::write_json_atomic(&path, &file) {
            log::warn!(
                "server_forwards_write_failed path={} error={error}",
                path.display()
            );
        }
    }

    /// Persisted rules for one profile, oldest first.
    pub fn list(&self, profile_id: &str) -> ServerResult<Vec<ForwardRule>> {
        self.ensure_loaded();
        let rules = match self.rules.lock() {
            Ok(rules) => rules,
            Err(_) => return Err(ServerError::internal("The forward table is unavailable.")),
        };
        let mut list: Vec<ForwardRule> = rules
            .values()
            .filter(|entry| entry.rule.profile_id == profile_id)
            .map(|entry| entry.rule.clone())
            .collect();
        list.sort_by(|a, b| a.created_at.cmp(&b.created_at).then(a.id.cmp(&b.id)));
        Ok(list)
    }

    fn snapshot(&self, rule_id: &str) -> ServerResult<ForwardRule> {
        self.rules
            .lock()
            .ok()
            .and_then(|rules| rules.get(rule_id).map(|entry| entry.rule.clone()))
            .ok_or_else(|| ServerError::not_found(rule_id))
    }

    fn set_status(
        &self,
        rule_id: &str,
        status: ForwardStatus,
        actual_bind_port: Option<u16>,
        error: Option<String>,
    ) {
        if let Ok(mut rules) = self.rules.lock() {
            if let Some(entry) = rules.get_mut(rule_id) {
                entry.rule.status = status;
                entry.rule.actual_bind_port = actual_bind_port;
                entry.rule.error = error;
                entry.rule.updated_at = now();
            }
        }
    }

    async fn cancel_runtime(runtime: Runtime) {
        match runtime {
            Runtime::Local { task } => task.abort(),
            Runtime::Remote {
                registry,
                connection,
                bind_host,
                remote_port,
            } => {
                registry.remove(remote_port);
                let _ = tokio::time::timeout(
                    CANCEL_TIMEOUT,
                    connection.cancel_tcpip_forward(&bind_host, remote_port as u32),
                )
                .await;
            }
        }
    }

    /// Detach the runtime of one rule; the caller updates the status.
    async fn take_runtime(&self, rule_id: &str) -> Option<Runtime> {
        self.rules.lock().ok().and_then(|mut rules| {
            rules
                .get_mut(rule_id)
                .and_then(|entry| entry.runtime.take())
        })
    }

    async fn stop_runtime(&self, rule_id: &str) {
        if let Some(runtime) = self.take_runtime(rule_id).await {
            Self::cancel_runtime(runtime).await;
        }
    }

    /// Start one rule; the caller holds `ops` and has loaded the file.
    async fn start_rule_locked(self: &Arc<Self>, rule_id: &str) -> ServerResult<()> {
        let rule = self.snapshot(rule_id)?;
        if rule.status == ForwardStatus::Running {
            return Ok(());
        }

        let connection = self
            .connections
            .lock()
            .ok()
            .and_then(|connections| connections.get(&rule.profile_id).cloned());
        let connection = match connection {
            Some(connection) if connection.is_alive().await => connection,
            _ => {
                self.set_status(rule_id, ForwardStatus::Stopped, None, None);
                return Ok(());
            }
        };

        match rule.kind {
            ForwardKind::Local => {
                let pref = rule.bind_port;
                let preferred = pref.unwrap_or(rule.target_port);
                let listener = match bind_local(&rule.bind_host, pref, rule.target_port).await {
                    Ok(listener) => listener,
                    Err(error) => {
                        self.set_status(
                            rule_id,
                            ForwardStatus::Failed,
                            None,
                            Some(format!(
                                "Could not listen on {}:{}: {error}",
                                rule.bind_host, preferred
                            )),
                        );
                        return Ok(());
                    }
                };
                let actual = listener
                    .local_addr()
                    .map_err(|error| ServerError::internal(error.to_string()))?
                    .port();

                let target_host = rule.target_host.clone();
                let target_port = rule.target_port;
                let profile_id = rule.profile_id.clone();
                let manager = Arc::clone(self);
                let mut task = Some(tokio::spawn(async move {
                    loop {
                        match listener.accept().await {
                            Ok((stream, origin)) => {
                                let connection = connection.clone();
                                let host = target_host.clone();
                                let profile = profile_id.clone();
                                tokio::spawn(async move {
                                    match connection
                                        .open_direct_tcpip(&host, target_port, origin)
                                        .await
                                    {
                                        Ok(channel) => {
                                            let mut remote = channel.into_stream();
                                            let mut local = stream;
                                            if let Err(error) = tokio::io::copy_bidirectional(
                                                &mut local,
                                                &mut remote,
                                            )
                                            .await
                                            {
                                                log::debug!(
                                                    "server_forward_bridge_ended profile={profile} target={host}:{target_port} error={error}"
                                                );
                                            }
                                        }
                                        Err(error) => {
                                            log::warn!(
                                                "server_forward_direct_tcpip_failed profile={profile} target={host}:{target_port} error={}",
                                                error.message
                                            );
                                        }
                                    }
                                });
                            }
                            Err(error) => {
                                log::warn!(
                                    "server_forward_accept_failed profile={} error={error}",
                                    profile_id
                                );
                                tokio::time::sleep(Duration::from_millis(200)).await;
                            }
                        }
                    }
                }));

                let installed = {
                    let mut rules = match manager.rules.lock() {
                        Ok(rules) => rules,
                        Err(_) => {
                            if let Some(task) = task.take() {
                                task.abort();
                            }
                            return Err(ServerError::internal("The forward table is unavailable."));
                        }
                    };
                    match rules.get_mut(rule_id) {
                        Some(entry) if entry.rule.enabled => {
                            if let Some(task) = task.take() {
                                entry.runtime = Some(Runtime::Local { task });
                            }
                            entry.rule.status = ForwardStatus::Running;
                            entry.rule.actual_bind_port = Some(actual);
                            entry.rule.error = None;
                            entry.rule.updated_at = now();
                            true
                        }
                        _ => false,
                    }
                };
                if !installed {
                    // The rule was removed while the listener was starting.
                    if let Some(task) = task.take() {
                        task.abort();
                    }
                }
            }
            ForwardKind::Remote => {
                let registry = self.registry(&rule.profile_id);
                let target = (rule.target_host.clone(), rule.target_port);
                let requested = rule.bind_port;
                if let Some(port) = requested {
                    registry.insert(port, target.clone());
                }
                let result = connection
                    .tcpip_forward(&rule.bind_host, requested.unwrap_or(0) as u32)
                    .await;
                match result {
                    Ok(actual_port) => {
                        let actual_port = actual_port as u16;
                        if requested != Some(actual_port) {
                            if let Some(port) = requested {
                                registry.remove(port);
                            }
                            registry.insert(actual_port, target);
                        }
                        let installed = {
                            let mut rules = match self.rules.lock() {
                                Ok(rules) => rules,
                                Err(_) => {
                                    registry.remove(actual_port);
                                    return Err(ServerError::internal(
                                        "The forward table is unavailable.",
                                    ));
                                }
                            };
                            match rules.get_mut(rule_id) {
                                Some(entry) if entry.rule.enabled => {
                                    entry.runtime = Some(Runtime::Remote {
                                        registry: registry.clone(),
                                        connection: connection.clone(),
                                        bind_host: rule.bind_host.clone(),
                                        remote_port: actual_port,
                                    });
                                    entry.rule.status = ForwardStatus::Running;
                                    entry.rule.actual_bind_port = Some(actual_port);
                                    entry.rule.error = None;
                                    entry.rule.updated_at = now();
                                    true
                                }
                                _ => false,
                            }
                        };
                        if !installed {
                            registry.remove(actual_port);
                            let _ = tokio::time::timeout(
                                CANCEL_TIMEOUT,
                                connection
                                    .cancel_tcpip_forward(&rule.bind_host, actual_port as u32),
                            )
                            .await;
                        }
                    }
                    Err(error) => {
                        if let Some(port) = requested {
                            registry.remove(port);
                        }
                        self.set_status(
                            rule_id,
                            ForwardStatus::Failed,
                            None,
                            Some(format!(
                                "The SSH server refused the remote forward: {}",
                                error.message
                            )),
                        );
                    }
                }
            }
        }
        Ok(())
    }

    /// Attach a freshly connected profile: start its enabled manual rules.
    pub(crate) fn attach(self: &Arc<Self>, profile_id: &str, connection: Arc<Connection>) {
        self.ensure_loaded();
        if let Ok(mut connections) = self.connections.lock() {
            connections.insert(profile_id.to_string(), connection.clone());
        }
        // The registry is per profile; a fresh connection starts clean.
        let registry = self.registry(profile_id);
        registry.clear();

        let manager = Arc::clone(self);
        let profile = profile_id.to_string();
        let connection_id = connection.id().to_string();
        tokio::spawn(async move {
            manager.start_enabled(&profile).await;
            loop {
                tokio::time::sleep(WATCH_INTERVAL).await;
                if !connection.is_alive().await {
                    manager.detach_if(&profile, &connection_id).await;
                    break;
                }
            }
        });
    }

    async fn start_enabled(self: &Arc<Self>, profile_id: &str) {
        let _guard = self.ops.lock().await;
        self.ensure_loaded();
        let ids: Vec<String> = match self.rules.lock() {
            Ok(rules) => rules
                .values()
                .filter(|entry| {
                    entry.rule.profile_id == profile_id
                        && entry.rule.enabled
                        && entry.rule.mode == ForwardMode::Manual
                })
                .map(|entry| entry.rule.id.clone())
                .collect(),
            Err(_) => Vec::new(),
        };
        for id in ids {
            if let Err(error) = self.start_rule_locked(&id).await {
                log::warn!(
                    "server_forward_autostart_failed profile={profile_id} rule={id} error={}",
                    error.message
                );
            }
        }
        self.emit(profile_id);
    }

    async fn detach_if(self: &Arc<Self>, profile_id: &str, connection_id: &str) {
        let _guard = self.ops.lock().await;
        let matches = self
            .connections
            .lock()
            .ok()
            .and_then(|connections| connections.get(profile_id).cloned())
            .map(|connection| connection.id() == connection_id)
            .unwrap_or(false);
        if matches {
            self.detach_locked(profile_id).await;
        }
    }

    /// Stop every forward of a profile when its connection goes away.
    pub async fn detach(self: &Arc<Self>, profile_id: &str) {
        let _guard = self.ops.lock().await;
        self.detach_locked(profile_id).await;
    }

    async fn detach_locked(self: &Arc<Self>, profile_id: &str) {
        if let Ok(mut connections) = self.connections.lock() {
            connections.remove(profile_id);
        }
        if let Ok(mut registries) = self.registries.lock() {
            if let Some(registry) = registries.remove(profile_id) {
                registry.clear();
            }
        }
        let mut runtimes = Vec::new();
        if let Ok(mut rules) = self.rules.lock() {
            // Auto rules belong to the connection that created them: drop them
            // with it so a closed window leaves no stale browser rules behind.
            rules.retain(|_, entry| {
                if entry.rule.profile_id != profile_id {
                    return true;
                }
                if let Some(runtime) = entry.runtime.take() {
                    runtimes.push(runtime);
                }
                if entry.rule.mode == ForwardMode::Auto {
                    return false;
                }
                entry.rule.status = ForwardStatus::Stopped;
                entry.rule.actual_bind_port = None;
                entry.rule.error = None;
                entry.rule.updated_at = now();
                true
            });
        }
        for runtime in runtimes {
            Self::cancel_runtime(runtime).await;
        }
        self.emit(profile_id);
    }

    pub async fn add(
        self: &Arc<Self>,
        profile_id: &str,
        input: ForwardRuleInput,
    ) -> ServerResult<ForwardRule> {
        let _guard = self.ops.lock().await;
        self.ensure_loaded();
        let (bind_host, bind_port, target_host, target_port) = rule_ports(
            input.bind_host.as_deref(),
            input.bind_port,
            input.target_host.as_deref(),
            input.target_port,
        )?;
        let timestamp = now();
        let id = new_id();
        let persisted = input.persist.unwrap_or(false);
        let rule = ForwardRule {
            id: id.clone(),
            profile_id: profile_id.to_string(),
            kind: input.kind,
            mode: ForwardMode::Manual,
            bind_host,
            bind_port,
            actual_bind_port: None,
            target_host,
            target_port,
            enabled: true,
            persisted,
            status: ForwardStatus::Stopped,
            error: None,
            created_at: timestamp,
            updated_at: timestamp,
        };
        if let Ok(mut rules) = self.rules.lock() {
            rules.insert(
                id.clone(),
                RuleEntry {
                    rule,
                    owners: HashSet::new(),
                    runtime: None,
                },
            );
        }
        if persisted {
            self.save_persisted();
        }
        self.start_rule_locked(&id).await?;
        self.emit(profile_id);
        self.snapshot(&id)
    }

    pub async fn update(
        self: &Arc<Self>,
        rule_id: &str,
        input: ForwardRuleInput,
    ) -> ServerResult<ForwardRule> {
        let _guard = self.ops.lock().await;
        self.ensure_loaded();
        let existing = self.snapshot(rule_id)?;
        let (bind_host, bind_port, target_host, target_port) = rule_ports(
            input.bind_host.as_deref(),
            input.bind_port,
            input.target_host.as_deref(),
            input.target_port,
        )?;
        self.stop_runtime(rule_id).await;
        {
            let mut rules = match self.rules.lock() {
                Ok(rules) => rules,
                Err(_) => return Err(ServerError::internal("The forward table is unavailable.")),
            };
            let entry = rules
                .get_mut(rule_id)
                .ok_or_else(|| ServerError::not_found(rule_id))?;
            entry.rule.kind = input.kind;
            entry.rule.bind_host = bind_host;
            entry.rule.bind_port = bind_port;
            entry.rule.target_host = target_host;
            entry.rule.target_port = target_port;
            if let Some(persisted) = input.persist {
                entry.rule.persisted = persisted;
            }
            // Editing a browser-owned rule turns it into a manual one.
            entry.rule.mode = ForwardMode::Manual;
            entry.owners.clear();
            entry.rule.status = ForwardStatus::Stopped;
            entry.rule.actual_bind_port = None;
            entry.rule.error = None;
            entry.rule.updated_at = now();
        }
        self.save_persisted();
        if existing.enabled {
            self.start_rule_locked(rule_id).await?;
        }
        self.emit(&existing.profile_id);
        self.snapshot(rule_id)
    }

    pub async fn remove(self: &Arc<Self>, rule_id: &str) -> ServerResult<()> {
        let _guard = self.ops.lock().await;
        self.ensure_loaded();
        let rule = self.snapshot(rule_id)?;
        self.stop_runtime(rule_id).await;
        if let Ok(mut rules) = self.rules.lock() {
            rules.remove(rule_id);
        }
        if rule.persisted {
            self.save_persisted();
        }
        self.emit(&rule.profile_id);
        Ok(())
    }

    pub async fn start(self: &Arc<Self>, rule_id: &str) -> ServerResult<ForwardRule> {
        let _guard = self.ops.lock().await;
        self.ensure_loaded();
        let rule = self.snapshot(rule_id)?;
        if let Ok(mut rules) = self.rules.lock() {
            if let Some(entry) = rules.get_mut(rule_id) {
                entry.rule.enabled = true;
                entry.rule.updated_at = now();
            }
        }
        self.start_rule_locked(rule_id).await?;
        self.emit(&rule.profile_id);
        self.snapshot(rule_id)
    }

    pub async fn stop(self: &Arc<Self>, rule_id: &str) -> ServerResult<ForwardRule> {
        let _guard = self.ops.lock().await;
        self.ensure_loaded();
        let rule = self.snapshot(rule_id)?;
        self.stop_runtime(rule_id).await;
        if let Ok(mut rules) = self.rules.lock() {
            if let Some(entry) = rules.get_mut(rule_id) {
                entry.rule.enabled = false;
                entry.rule.status = ForwardStatus::Stopped;
                entry.rule.actual_bind_port = None;
                entry.rule.error = None;
                entry.rule.updated_at = now();
            }
        }
        self.emit(&rule.profile_id);
        self.snapshot(rule_id)
    }

    pub async fn set_persisted(
        self: &Arc<Self>,
        rule_id: &str,
        persisted: bool,
    ) -> ServerResult<ForwardRule> {
        let _guard = self.ops.lock().await;
        self.ensure_loaded();
        let rule = self.snapshot(rule_id)?;
        if let Ok(mut rules) = self.rules.lock() {
            let entry = rules
                .get_mut(rule_id)
                .ok_or_else(|| ServerError::not_found(rule_id))?;
            entry.rule.persisted = persisted;
            if persisted {
                entry.rule.mode = ForwardMode::Manual;
                entry.owners.clear();
            }
            entry.rule.updated_at = now();
        }
        self.save_persisted();
        self.emit(&rule.profile_id);
        self.snapshot(rule_id)
    }

    /// Find or create the browser-owned local rule for `target_host:target_port`.
    pub async fn ensure_auto(
        self: &Arc<Self>,
        profile_id: &str,
        target_host: &str,
        target_port: u16,
        owner: &str,
    ) -> ServerResult<ForwardRule> {
        let target_port = require_port(target_port)?;
        let target_host = normalize_host(Some(target_host), "127.0.0.1")?;
        if owner.trim().is_empty() {
            return Err(ServerError::invalid_input("The owner id cannot be empty."));
        }
        let _guard = self.ops.lock().await;
        self.ensure_loaded();

        let connected = self
            .connections
            .lock()
            .ok()
            .map(|connections| connections.contains_key(profile_id))
            .unwrap_or(false);
        if !connected {
            return Err(ServerError::not_connected());
        }

        // Reuse an existing local rule for the same target — a manual rule the
        // user already created takes precedence over an auto one, so opening a
        // service in the browser does not duplicate a manual forward or fall
        // back to a second port because the manual listener holds the first.
        let existing = self
            .rules
            .lock()
            .ok()
            .and_then(|rules| reusable_rule(&rules, profile_id, &target_host, target_port));

        if let Some((id, mode)) = existing {
            if let Ok(mut rules) = self.rules.lock() {
                if let Some(entry) = rules.get_mut(&id) {
                    if mode == ForwardMode::Auto {
                        entry.owners.insert(owner.to_string());
                    }
                    entry.rule.enabled = true;
                }
            }
            self.start_rule_locked(&id).await?;
            let rule = self.snapshot(&id)?;
            self.emit(profile_id);
            return if rule.status == ForwardStatus::Failed {
                Err(ServerError::internal(rule.error.clone().unwrap_or_else(
                    || "The forward could not be started.".to_string(),
                )))
            } else {
                Ok(rule)
            };
        }

        let timestamp = now();
        let id = new_id();
        let rule = ForwardRule {
            id: id.clone(),
            profile_id: profile_id.to_string(),
            kind: ForwardKind::Local,
            mode: ForwardMode::Auto,
            bind_host: "127.0.0.1".to_string(),
            bind_port: None,
            actual_bind_port: None,
            target_host,
            target_port,
            enabled: true,
            persisted: false,
            status: ForwardStatus::Stopped,
            error: None,
            created_at: timestamp,
            updated_at: timestamp,
        };
        if let Ok(mut rules) = self.rules.lock() {
            rules.insert(
                id.clone(),
                RuleEntry {
                    rule,
                    owners: HashSet::from([owner.to_string()]),
                    runtime: None,
                },
            );
        }
        self.start_rule_locked(&id).await?;
        let started = self.snapshot(&id)?;
        if started.status == ForwardStatus::Failed {
            let message = started
                .error
                .clone()
                .unwrap_or_else(|| "The forward could not be started.".to_string());
            let _ = self.remove_locked(&id).await;
            self.emit(profile_id);
            return Err(ServerError::internal(message));
        }
        self.emit(profile_id);
        Ok(started)
    }

    async fn remove_locked(&self, rule_id: &str) -> ServerResult<()> {
        self.stop_runtime(rule_id).await;
        if let Ok(mut rules) = self.rules.lock() {
            rules.remove(rule_id);
        }
        Ok(())
    }

    /// A browser tab dropped its hold on an auto rule; drop the rule when no
    /// tab holds it and the user has not persisted it.
    pub async fn release_auto(self: &Arc<Self>, rule_id: &str, owner: &str) -> ServerResult<()> {
        let _guard = self.ops.lock().await;
        self.ensure_loaded();
        let remove_profile = {
            let mut rules = match self.rules.lock() {
                Ok(rules) => rules,
                Err(_) => return Ok(()),
            };
            let Some(entry) = rules.get_mut(rule_id) else {
                return Ok(());
            };
            if entry.rule.mode != ForwardMode::Auto {
                return Ok(());
            }
            entry.owners.remove(owner);
            if entry.owners.is_empty() {
                Some(entry.rule.profile_id.clone())
            } else {
                None
            }
        };
        let Some(profile_id) = remove_profile else {
            return Ok(());
        };
        let _ = self.remove_locked(rule_id).await;
        self.emit(&profile_id);
        Ok(())
    }

    /// Remove every rule of a profile, for profile deletion.
    pub async fn remove_for_profile(self: &Arc<Self>, profile_id: &str) -> ServerResult<()> {
        let _guard = self.ops.lock().await;
        self.ensure_loaded();
        let ids: Vec<String> = self
            .rules
            .lock()
            .ok()
            .map(|rules| {
                rules
                    .values()
                    .filter(|entry| entry.rule.profile_id == profile_id)
                    .map(|entry| entry.rule.id.clone())
                    .collect()
            })
            .unwrap_or_default();
        let mut removed_persisted = false;
        for id in ids {
            if let Some(rule) = self
                .rules
                .lock()
                .ok()
                .and_then(|rules| rules.get(&id).map(|e| e.rule.clone()))
            {
                removed_persisted |= rule.persisted;
            }
            let _ = self.remove_locked(&id).await;
        }
        if removed_persisted {
            self.save_persisted();
        }
        Ok(())
    }
}

/// Bind the local listener: an explicit port must bind exactly; an automatic
/// rule prefers the target port, and falls back to any free loopback port.
async fn bind_local(
    bind_host: &str,
    requested: Option<u16>,
    preferred_port: u16,
) -> std::io::Result<TcpListener> {
    match requested {
        Some(port) => TcpListener::bind((bind_host, port)).await,
        None => match TcpListener::bind((bind_host, preferred_port)).await {
            Ok(listener) => Ok(listener),
            Err(_) => TcpListener::bind((bind_host, 0)).await,
        },
    }
}

/// Copies bytes between a forwarded channel and its local TCP target.
pub(crate) async fn bridge_forwarded_channel(
    channel: russh::Channel<russh::client::Msg>,
    target_host: String,
    target_port: u16,
) {
    let stream = TcpStream::connect((target_host.as_str(), target_port)).await;
    match stream {
        Ok(mut local) => {
            let mut remote = channel.into_stream();
            if let Err(error) = tokio::io::copy_bidirectional(&mut local, &mut remote).await {
                log::debug!(
                    "server_forward_remote_bridge_ended target={target_host}:{target_port} error={error}"
                );
            }
        }
        Err(error) => {
            log::warn!(
                "server_forward_local_target_failed target={target_host}:{target_port} error={error}"
            );
            let _ = channel.close().await;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::net::TcpListener;

    #[tokio::test]
    async fn auto_bind_prefers_the_target_port_when_free() {
        let probe = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
        let free = probe.local_addr().unwrap().port();
        drop(probe);
        let listener = bind_local("127.0.0.1", None, free).await.unwrap();
        assert_eq!(listener.local_addr().unwrap().port(), free);
    }

    #[tokio::test]
    async fn auto_bind_falls_back_when_the_target_port_is_busy() {
        let blocker = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
        let busy = blocker.local_addr().unwrap().port();
        let listener = bind_local("127.0.0.1", None, busy).await.unwrap();
        assert_ne!(listener.local_addr().unwrap().port(), busy);
    }

    #[tokio::test]
    async fn explicit_bind_refuses_an_occupied_port() {
        let blocker = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
        let busy = blocker.local_addr().unwrap().port();
        assert!(bind_local("127.0.0.1", Some(busy), busy).await.is_err());
    }

    #[test]
    fn remote_registry_maps_a_port_to_its_target() {
        let registry = RemoteRegistry::default();
        registry.insert(9000, ("127.0.0.1".to_string(), 3000));
        assert_eq!(registry.lookup(9000), Some(("127.0.0.1".to_string(), 3000)));
        registry.remove(9000);
        assert_eq!(registry.lookup(9000), None);
    }

    fn test_entry(
        id: &str,
        mode: ForwardMode,
        status: ForwardStatus,
        target_port: u16,
        created_at: i64,
    ) -> RuleEntry {
        RuleEntry {
            rule: ForwardRule {
                id: id.to_string(),
                profile_id: "p1".to_string(),
                kind: ForwardKind::Local,
                mode,
                bind_host: "127.0.0.1".to_string(),
                bind_port: None,
                actual_bind_port: None,
                target_host: "127.0.0.1".to_string(),
                target_port,
                enabled: true,
                persisted: false,
                status,
                error: None,
                created_at,
                updated_at: created_at,
            },
            owners: HashSet::new(),
            runtime: None,
        }
    }

    #[test]
    fn a_manual_rule_is_reused_before_an_auto_one() {
        let mut rules = HashMap::new();
        for (id, mode, status, created) in [
            ("auto", ForwardMode::Auto, ForwardStatus::Running, 1),
            ("manual", ForwardMode::Manual, ForwardStatus::Stopped, 2),
            ("other", ForwardMode::Manual, ForwardStatus::Running, 3),
        ] {
            let port = if id == "other" { 9090 } else { 8080 };
            rules.insert(id.to_string(), test_entry(id, mode, status, port, created));
        }
        assert_eq!(
            reusable_rule(&rules, "p1", "127.0.0.1", 8080),
            Some(("manual".to_string(), ForwardMode::Manual))
        );
        assert_eq!(
            reusable_rule(&rules, "p1", "127.0.0.1", 9090).map(|r| r.0),
            Some("other".to_string())
        );
        assert_eq!(reusable_rule(&rules, "p1", "127.0.0.1", 7070), None);
    }

    #[test]
    fn host_and_port_validation_rejects_bad_input() {
        assert!(normalize_host(Some("bad host"), "127.0.0.1").is_err());
        assert!(require_port(0).is_err());
        assert_eq!(normalize_host(None, "127.0.0.1").unwrap(), "127.0.0.1");
    }
}
