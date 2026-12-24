// Adapted from Soflution1/McpHub (MIT)

/// Core proxy server: routes JSON-RPC to child servers.
/// Two modes: discover (2 meta-tools) or passthrough (all tools exposed).
use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, AtomicUsize, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant, SystemTime};

use tokio::io::{self, AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::sync::Mutex;

/// Cached result of an execute call.
struct ExecuteCacheEntry {
    result: serde_json::Value,
    cached_at: Instant,
}

/// In-memory TTL cache for execute results.
/// Key: "<server>/<tool>/<args_hash>", Value: cached response + timestamp.
struct ExecuteCache {
    entries: HashMap<String, ExecuteCacheEntry>,
    ttl: Duration,
}

impl ExecuteCache {
    fn new(ttl_secs: u64) -> Self {
        Self {
            entries: HashMap::new(),
            ttl: Duration::from_secs(ttl_secs),
        }
    }

    fn get(&self, key: &str) -> Option<&serde_json::Value> {
        self.entries.get(key).and_then(|e| {
            if e.cached_at.elapsed() < self.ttl {
                Some(&e.result)
            } else {
                None
            }
        })
    }

    fn insert(&mut self, key: String, result: serde_json::Value) {
        self.entries.insert(
            key,
            ExecuteCacheEntry {
                result,
                cached_at: Instant::now(),
            },
        );
        // Evict expired entries every 100 inserts to keep memory bounded
        if self.entries.len() % 100 == 0 {
            let ttl = self.ttl;
            self.entries.retain(|_, e| e.cached_at.elapsed() < ttl);
        }
    }
}

fn execution_key(
    cache: bool,
    server: &str,
    tool: &str,
    arguments: &serde_json::Value,
) -> Option<String> {
    (cache && !builtin::is_builtin(server)).then(|| execute_cache_key(server, tool, arguments))
}
#[test]
fn builtin_never_uses_execute_cache() {
    for cache in [true, false] {
        assert!(
            execution_key(cache, "servers", "profiles_list", &serde_json::Value::Null).is_none()
        );
    }
    assert!(execution_key(true, "other", "profiles_list", &serde_json::Value::Null).is_some());
}
fn execute_cache_key(server: &str, tool: &str, arguments: &serde_json::Value) -> String {
    use std::collections::hash_map::DefaultHasher;
    use std::hash::{Hash, Hasher};
    let mut hasher = DefaultHasher::new();
    arguments.to_string().hash(&mut hasher);
    format!("{}/{}/{:x}", server, tool, hasher.finish())
}

/// Semantic cache key for discover queries.
/// Normalizes the query (lowercase, sorted words) so that "deploy worker" and
/// "worker deploy" or "Deploy Worker" all map to the same cache entry.
fn discover_cache_key(
    query: &str,
    server_filter: Option<&str>,
    top_k: usize,
    offset: usize,
    authorized: bool,
    policy: &ToolPolicy,
) -> String {
    let mut words: Vec<&str> = query.split_whitespace().collect();
    words.sort_unstable();
    let normalized = words.join(" ").to_lowercase();
    serde_json::json!([normalized, server_filter, top_k, offset, authorized, policy]).to_string()
}

/// Slice one page out of a list. Returns the page, the total number of items
/// and the offset of the next page when there is one.
fn paginate<T>(items: Vec<T>, offset: usize, top_k: usize) -> (Vec<T>, usize, Option<usize>) {
    let total = items.len();
    let page: Vec<T> = items.into_iter().skip(offset).take(top_k).collect();
    let consumed = offset.min(total).saturating_add(page.len());
    let next_offset = if consumed < total {
        Some(consumed)
    } else {
        None
    };
    (page, total, next_offset)
}

fn enabled_server_names(config: &ProxyConfig, authorized: bool) -> Vec<String> {
    let mut names: Vec<String> = config
        .servers
        .iter()
        .filter(|(_, sc)| sc.enabled)
        .map(|(name, _)| name.clone())
        .collect();
    if authorized {
        names.extend(builtin::server_names().into_iter().map(str::to_owned));
    }
    names.sort();
    names
}

fn format_server_list(servers: &[String]) -> String {
    if servers.is_empty() {
        "none enabled".to_string()
    } else {
        servers.join(", ")
    }
}

/// Build the `initialize` instructions from the live configuration so the
/// examples and server list always match what is enabled, and describe only
/// the meta-tools that actually exist in the current mode.
fn build_instructions(mode: &Mode, servers: &[String], samples: &[(String, String)]) -> String {
    let server_list = format_server_list(servers);
    match mode {
        Mode::Discover => {
            let example_tool = samples.first();
            let query_example = example_tool
                .map(|(_, tool)| tool.replace('_', " "))
                .unwrap_or_else(|| "natural language description of the task".to_string());

            let mut text = format!(
                "McpHub is an MCP gateway that routes to these enabled child servers: [{servers}].\n\
                \n\
                WORKFLOW:\n\
                1. If you already know the server and tool name, call execute directly.\n\
                2. Otherwise call discover(query=\"natural language\", server?, top_k?, offset?) to search all indexed tools, then execute the tool it returns.\n\
                \n\
                discover(query, server?, top_k?, offset?) -> ranked matching tools with compact parameter lists.\n\
                - top_k defaults to 10 (max 50); offset defaults to 0 and pages through the remaining matches.\n\
                - The result includes total_matches, has_more and next_offset; pass offset=next_offset to fetch the next page.\n\
                - An empty query lists indexed tools in stored order; page through them with offset.\n\
                execute(server, tool, arguments) -> runs the tool on the named server.\n\
                \n\
                RULES:\n\
                - Prefer a matching hub tool over running an equivalent shell command when one exists.\n\
                - Server and tool names are case-sensitive; use the exact values returned by discover.\n",
                servers = server_list
            );

            if !samples.is_empty() {
                text.push_str("\nEXAMPLES (from your enabled servers):\n");
                text.push_str(&format!("- discover(\"{}\")\n", query_example));
                for (server, tool) in samples {
                    text.push_str(&format!(
                        "- execute(server=\"{}\", tool=\"{}\", arguments={{...}})\n",
                        server, tool
                    ));
                }
            }
            text
        }
        Mode::Passthrough => format!(
            "McpHub is an MCP gateway that routes to these enabled child servers: [{servers}].\n\
            \n\
            Every enabled tool is listed directly by tools/list and named \"<server>__<tool>\".\n\
            Call it by that exact name through tools/call. Server and tool names are case-sensitive.\n\
            Prefer a matching hub tool over running an equivalent shell command when one exists.",
            servers = server_list
        ),
    }
}

/// Build the two meta-tools exposed in discover mode. Descriptions are derived
/// from the enabled servers and sample tools, with no hardcoded example servers.
fn build_meta_tools(servers: &[String], samples: &[(String, String)]) -> serde_json::Value {
    let server_list = format_server_list(servers);

    let discover_example = samples
        .first()
        .map(|(_, tool)| format!(" Example: discover(\"{}\").", tool.replace('_', " ")))
        .unwrap_or_default();
    let execute_example = samples
        .first()
        .map(|(server, tool)| {
            format!(
                " Example: execute(server=\"{}\", tool=\"{}\", arguments={{...}}).",
                server, tool
            )
        })
        .unwrap_or_default();

    let discover_desc = format!(
        "Search for available MCP tools across all enabled servers [{servers}]. \
        Returns matching tools with their compact parameter lists. \
        Use this when you do not know the exact tool name or server. \
        Supports paging with top_k (default 10, max 50) and offset (default 0); \
        results include total_matches, has_more and next_offset. \
        An empty query lists indexed tools in stored order. \
        Then call execute() with the server and tool names from the results.{example}",
        servers = server_list,
        example = discover_example
    );

    let execute_desc = format!(
        "Execute a tool on a specific MCP server. Available servers: [{servers}]. \
        If you know the server and tool, call directly. \
        If unsure, call discover() first and use the server and tool names it returns.{example}",
        servers = server_list,
        example = execute_example
    );

    serde_json::json!([
        {
            "name": "discover",
            "description": discover_desc,
            "inputSchema": {
                "type": "object",
                "properties": {
                    "query": {
                        "type": "string",
                        "description": "Natural language search query, or an empty string to list indexed tools"
                    },
                    "server": {
                        "type": "string",
                        "description": format!("Optional: restrict results to a single server. One of: {}", server_list)
                    },
                    "top_k": {
                        "type": "number",
                        "description": "Page size (default: 10, max: 50)",
                        "default": 10
                    },
                    "offset": {
                        "type": "number",
                        "description": "Number of matching tools to skip (default: 0). Use next_offset from the previous page to continue.",
                        "default": 0
                    }
                },
                "required": ["query"]
            }
        },
        {
            "name": "execute",
            "description": execute_desc,
            "inputSchema": {
                "type": "object",
                "properties": {
                    "server": {
                        "type": "string",
                        "description": format!("Server name. One of: {}", server_list)
                    },
                    "tool": {
                        "type": "string",
                        "description": "Tool name (from discover results, or known tool name)"
                    },
                    "arguments": {
                        "type": "object",
                        "description": "Tool arguments matching the tool's inputSchema",
                        "default": {}
                    }
                },
                "required": ["server", "tool"]
            }
        }
    ])
}

use super::{
    builtin::{self, Client},
    config::ToolPolicy,
};
use crate::mcphub::child::ChildManager;
use crate::mcphub::config::{Mode, Preload, ProxyConfig};
use crate::mcphub::health::HealthMonitor;
use crate::mcphub::log_store::LogStore;
use crate::mcphub::protocol::*;
use crate::mcphub::search::{IndexedTool, SearchEngine};

#[derive(Debug, Clone, serde::Serialize)]
pub struct ServerMetrics {
    pub call_count: u64,
    pub error_count: u64,
    pub total_latency_ms: u64,
    pub last_call_time: Option<SystemTime>,
    pub last_error: Option<String>,
}

impl Default for ServerMetrics {
    fn default() -> Self {
        Self {
            call_count: 0,
            error_count: 0,
            total_latency_ms: 0,
            last_call_time: None,
            last_error: None,
        }
    }
}

#[derive(Debug, Clone, serde::Serialize)]
pub struct GlobalMetrics {
    pub start_time: SystemTime,
    pub total_requests: u64,
    pub active_sse_sessions: usize,
    pub servers: HashMap<String, ServerMetrics>,
}

impl GlobalMetrics {
    pub fn new() -> Self {
        Self {
            start_time: SystemTime::now(),
            total_requests: 0,
            active_sse_sessions: 0,
            servers: HashMap::new(),
        }
    }
}

fn build_catalog(engine: &mut SearchEngine, mut servers: HashMap<String, Vec<ToolDef>>) {
    builtin::merge(&mut servers);
    let mut all = Vec::new();
    for (server_name, tools) in servers {
        for tool in tools {
            all.push(IndexedTool {
                name: format!("{}__{}", server_name, tool.name),
                original_name: tool.name.clone(),
                server_name: server_name.clone(),
                description: tool.description.clone(),
                tool_def: tool,
            });
        }
    }
    engine.build_index(all);
}

pub struct ProxyServer {
    app: tauri::AppHandle,
    stopped: std::sync::atomic::AtomicBool,
    config: Arc<Mutex<ProxyConfig>>,
    child_manager: Arc<ChildManager>,
    search_engine: Arc<Mutex<SearchEngine>>,
    pub metrics: Arc<Mutex<GlobalMetrics>>,
    /// Monotonic counter: every inbound JSON-RPC request bumps this once.
    total_requests: Arc<AtomicU64>,
    /// Live SSE connection count, shared with `SseManager` so the dashboard can
    /// read it without reaching into the HTTP accept loop.
    active_sessions: Arc<AtomicUsize>,
    /// TTL cache for execute results. Default TTL: 60s.
    execute_cache: Arc<Mutex<ExecuteCache>>,
    /// Semantic cache for discover results. TTL: 30s.
    discover_cache: Arc<Mutex<ExecuteCache>>,
    log_store: Arc<LogStore>,
}

impl ProxyServer {
    pub fn new(config: ProxyConfig, app: tauri::AppHandle) -> Self {
        let log_store = Arc::new(LogStore::with_file(
            crate::mcphub::paths::logs_dir().join("mcphub.log"),
        ));
        let child_manager = Arc::new(ChildManager::with_full_options(
            config.servers.clone(),
            config.idle_timeout_ms,
            config.request_timeout_secs,
            log_store.clone(),
        ));

        Self {
            app,
            stopped: false.into(),
            config: Arc::new(Mutex::new(config)),
            child_manager,
            search_engine: Arc::new(Mutex::new(SearchEngine::new())),
            metrics: Arc::new(Mutex::new(GlobalMetrics::new())),
            total_requests: Arc::new(AtomicU64::new(0)),
            active_sessions: Arc::new(AtomicUsize::new(0)),
            execute_cache: Arc::new(Mutex::new(ExecuteCache::new(60))),
            discover_cache: Arc::new(Mutex::new(ExecuteCache::new(30))),
            log_store,
        }
    }

    pub fn log_store(&self) -> Arc<LogStore> {
        self.log_store.clone()
    }

    /// Handle to the child process manager (dashboard reads runtime state).
    pub fn child_manager(&self) -> Arc<ChildManager> {
        self.child_manager.clone()
    }

    /// Snapshot of the global request counter.
    pub fn total_requests(&self) -> u64 {
        self.total_requests.load(Ordering::Relaxed)
    }

    /// Shared handle to the live SSE session counter (SseManager bumps it).
    pub fn active_sessions_handle(&self) -> Arc<AtomicUsize> {
        self.active_sessions.clone()
    }

    /// Current live SSE session count.
    pub fn active_sessions(&self) -> usize {
        self.active_sessions.load(Ordering::Relaxed)
    }

    /// In-memory live config (also updated by the hot-reload watcher).
    pub fn config_store(&self) -> Arc<Mutex<ProxyConfig>> {
        self.config.clone()
    }

    /// Live search index (catalog of known tools).
    pub fn search_engine(&self) -> Arc<Mutex<SearchEngine>> {
        self.search_engine.clone()
    }

    /// Re-read config.json from disk and hot-apply server changes. Same effect
    /// as the file watcher, but synchronous from the caller's perspective.
    pub async fn reload_config(&self) {
        let new_config = crate::mcphub::config::auto_detect();
        let new_servers = new_config.servers.clone();
        let new_timeout = new_config.request_timeout_secs;
        let new_idle = new_config.idle_timeout_ms;
        {
            let mut cfg = self.config.lock().await;
            *cfg = new_config;
        }
        self.child_manager.set_default_timeout(new_timeout);
        self.child_manager.set_idle_timeout(new_idle);
        let diff = self.child_manager.update_configs(new_servers).await;
        if diff.is_empty() {
            eprintln!("[McpHub][INFO] Manual config reload (no server changes)");
        } else {
            eprintln!(
                "[McpHub][INFO] Manual config reload — added: {:?}, removed: {:?}, changed: {:?}",
                diff.added, diff.removed, diff.changed
            );
        }
    }

    /// Initialize proxy: load cache, start background tasks.
    /// Call this before stdio_loop() or serving SSE.
    pub async fn init(&self) {
        let servers = crate::mcphub::cache::load_cache()
            .map(|c| c.servers)
            .unwrap_or_default();
        build_catalog(&mut *self.search_engine.lock().await, servers);

        // 2. Start idle reaper
        let manager_reap = self.child_manager.clone();
        tokio::spawn(async move {
            loop {
                tokio::time::sleep(tokio::time::Duration::from_secs(60)).await;
                manager_reap.reap_idle().await;
            }
        });

        // 3. Start config & cache hot-reload watcher
        let engine_watch = self.search_engine.clone();
        let config_watch = self.config.clone();
        let child_manager_watch = self.child_manager.clone();
        tokio::spawn(async move {
            config_and_cache_watcher(engine_watch, config_watch, child_manager_watch).await;
        });

        // 4. Start health monitor (notifications + auto-restart)
        let config = self.config.lock().await;
        if config.health_notifications {
            let monitor = HealthMonitor::new(
                self.child_manager.clone(),
                config.health_check_interval_secs,
                config.health_auto_restart,
            );
            tokio::spawn(async move {
                monitor.run().await;
            });
        }

        // 5. Preload enabled servers so tools go live without waiting for a
        //    client call. Staggered and off the caller's path.
        let preload_names: Vec<String> = match &config.preload {
            Preload::None => Vec::new(),
            Preload::All => config
                .servers
                .iter()
                .filter(|(_, sc)| sc.enabled)
                .map(|(n, _)| n.clone())
                .collect(),
            Preload::Some(names) => names
                .iter()
                .filter(|n| config.servers.get(*n).map(|sc| sc.enabled).unwrap_or(false))
                .cloned()
                .collect(),
        };
        let preload_delay = config.preload_delay_ms;
        drop(config);

        if !preload_names.is_empty() {
            let manager = self.child_manager.clone();
            let engine = self.search_engine.clone();
            tokio::spawn(async move {
                preload_servers(manager, engine, preload_names, preload_delay).await;
            });
        }
    }

    /// Full run: init + stdio loop. Backward compatible.
    pub async fn run(&self) {
        self.init().await;
        self.stdio_loop().await;
    }

    pub async fn shutdown(&self) {
        self.stopped.store(true, Ordering::Release);
        self.child_manager.stop_all().await;
    }

    #[allow(dead_code)]
    async fn servers_to_preload(&self) -> Vec<String> {
        let config = self.config.lock().await;
        match &config.preload {
            Preload::All => self.child_manager.server_names().await,
            Preload::Some(names) => names.clone(),
            Preload::None => Vec::new(),
        }
    }

    /// stdin/stdout transport. Kept for parity with the upstream CLI; the Tauri
    /// build only drives SSE, so this is never invoked at runtime.
    pub async fn stdio_loop(&self) {
        let stdin = io::stdin();
        let mut stdout = io::stdout();
        let reader = BufReader::new(stdin);
        let mut lines = reader.lines();

        while let Ok(Some(line)) = lines.next_line().await {
            let line = line.trim().to_string();
            if line.is_empty() {
                continue;
            }

            let request: JsonRpcRequest = match serde_json::from_str(&line) {
                Ok(r) => r,
                Err(_) => continue,
            };

            let response = self.handle_request(request).await;

            if let Some(resp) = response {
                let mut msg = serde_json::to_string(&resp).unwrap();
                msg.push('\n');
                let _ = stdout.write_all(msg.as_bytes()).await;
                let _ = stdout.flush().await;
            }
        }

        // Cleanup
        self.child_manager.stop_all().await;
    }

    pub async fn handle_request(&self, req: JsonRpcRequest) -> Option<JsonRpcResponse> {
        self.handle_request_with_client(req, None).await
    }
    pub(super) async fn handle_request_with_client(
        &self,
        req: JsonRpcRequest,
        client: Option<&Client>,
    ) -> Option<JsonRpcResponse> {
        let client = client.filter(|_| !self.stopped.load(Ordering::Acquire));
        // Count every inbound request (including notifications) for the metrics
        // command. Per-server call counts are still tallied where the call is
        // actually dispatched.
        self.total_requests.fetch_add(1, Ordering::Relaxed);
        match req.method.as_str() {
            "initialize" => Some(self.handle_initialize(req.id, req.params, client).await),
            "notifications/initialized" => None,
            "tools/list" => Some(self.handle_tools_list(req.id, client).await),
            "tools/call" => Some(self.handle_tools_call(req.id, req.params, client).await),
            "prompts/list" => Some(self.handle_prompts_list(req.id).await),
            "prompts/get" => Some(self.handle_prompts_get(req.id, req.params).await),
            "resources/list" => Some(self.handle_resources_list(req.id).await),
            "resources/templates/list" => Some(self.handle_resource_templates_list(req.id).await),
            "resources/read" => Some(self.handle_resources_read(req.id, req.params).await),
            "completion/complete" => Some(JsonRpcResponse::success(
                req.id,
                serde_json::json!({ "completion": { "values": [] } }),
            )),
            "ping" => Some(JsonRpcResponse::success(req.id, serde_json::json!({}))),
            "notifications/cancelled" => {
                self.handle_cancel(req.params).await;
                None
            }
            _ => {
                eprintln!("[McpHub][WARN] Unknown method");
                Some(JsonRpcResponse::error(
                    req.id,
                    -32601,
                    format!("Method not found: {}", req.method),
                ))
            }
        }
    }

    async fn handle_initialize(
        &self,
        id: Option<serde_json::Value>,
        params: serde_json::Value,
        client: Option<&Client>,
    ) -> JsonRpcResponse {
        let (mode, server_names) = {
            let config = self.config.lock().await;
            (
                config.mode.clone(),
                enabled_server_names(&config, client.is_some()),
            )
        };
        let mode_str = match mode {
            Mode::Discover => "discover",
            Mode::Passthrough => "passthrough",
        };

        eprintln!(
            "[McpHub][INFO] Initialize: mode={}, enabled servers={}",
            mode_str,
            server_names.len()
        );

        // Echo the client's requested protocol version. Per MCP spec, the
        // server responds with the version it intends to use; we just mirror
        // what the client asked for and fall back to the oldest supported
        // version if the client did not send one.
        let protocol_version = params
            .get("protocolVersion")
            .and_then(|v| v.as_str())
            .unwrap_or("2024-11-05")
            .to_string();

        let samples = self.sample_tools(&server_names).await;
        let instructions = build_instructions(&mode, &server_names, &samples);

        let result = InitializeResult {
            protocol_version,
            capabilities: Capabilities {
                tools: ToolsCapability {},
                prompts: PromptsCapability {},
                resources: ResourcesCapability {},
            },
            server_info: ServerInfo {
                name: "McpHub".into(),
                version: env!("CARGO_PKG_VERSION").into(),
            },
            instructions: Some(instructions),
        };

        JsonRpcResponse::success(id, serde_json::to_value(result).unwrap())
    }

    /// Pick up to three indexed tools from distinct enabled servers to use in
    /// generated examples. Empty when the index is still cold.
    async fn sample_tools(&self, enabled_servers: &[String]) -> Vec<(String, String)> {
        if enabled_servers.is_empty() {
            return Vec::new();
        }
        let engine = self.search_engine.lock().await;
        let policy = ToolPolicy::load();
        let mut samples: Vec<(String, String)> = Vec::new();
        let mut seen_servers: Vec<String> = Vec::new();
        for entry in engine.get_catalog() {
            if samples.len() >= 3 {
                break;
            }
            if !enabled_servers.contains(&entry.server) {
                continue;
            }
            if seen_servers.contains(&entry.server) {
                continue;
            }
            if !policy.is_tool_enabled(&entry.server, &entry.name) {
                continue;
            }
            seen_servers.push(entry.server.clone());
            samples.push((entry.server, entry.name));
        }
        samples
    }

    async fn handle_tools_list(
        &self,
        id: Option<serde_json::Value>,
        client: Option<&Client>,
    ) -> JsonRpcResponse {
        let mode = {
            let config = self.config.lock().await;
            config.mode.clone()
        };

        let tools = match mode {
            Mode::Discover => self.get_discover_tools(client).await,
            Mode::Passthrough => self.get_passthrough_tools(client).await,
        };

        JsonRpcResponse::success(id, serde_json::json!({ "tools": tools }))
    }

    async fn get_discover_tools(&self, client: Option<&Client>) -> serde_json::Value {
        let server_names = {
            let config = self.config.lock().await;
            enabled_server_names(&config, client.is_some())
        };
        let samples = self.sample_tools(&server_names).await;
        build_meta_tools(&server_names, &samples)
    }

    async fn get_passthrough_tools(&self, client: Option<&Client>) -> serde_json::Value {
        let engine = self.search_engine.lock().await;
        let catalog = engine.get_catalog();
        let policy = ToolPolicy::load();

        // Expose all tools with prefixed names, skipping ones toggled off.
        let mut tools = Vec::new();
        for entry in &catalog {
            if builtin::is_builtin(&entry.server) && client.is_none() {
                continue;
            }
            if !policy.is_tool_enabled(&entry.server, &entry.name) {
                continue;
            }
            if let Some(indexed) = engine.find_tool(&entry.server, &entry.name) {
                let mut tool_json = serde_json::to_value(&indexed.tool_def).unwrap();
                if let Some(obj) = tool_json.as_object_mut() {
                    obj.insert(
                        "name".into(),
                        serde_json::Value::String(indexed.name.clone()),
                    );
                }
                tools.push(tool_json);
            }
        }

        serde_json::Value::Array(tools)
    }

    async fn handle_tools_call(
        &self,
        id: Option<serde_json::Value>,
        params: serde_json::Value,
        client: Option<&Client>,
    ) -> JsonRpcResponse {
        let tool_name = params.get("name").and_then(|v| v.as_str()).unwrap_or("");
        let arguments = params
            .get("arguments")
            .cloned()
            .unwrap_or(serde_json::json!({}));

        let mode = {
            let config = self.config.lock().await;
            config.mode.clone()
        };

        match mode {
            Mode::Discover => match tool_name {
                "discover" => self.handle_discover(id, arguments, client).await,
                "execute" => self.handle_execute(id, arguments, client).await,
                _ => JsonRpcResponse::error(
                    id,
                    -32602,
                    format!("Unknown tool: {}. Use 'discover' first.", tool_name),
                ),
            },
            Mode::Passthrough => {
                self.handle_passthrough_call(id, tool_name, arguments, client)
                    .await
            }
        }
    }

    async fn handle_discover(
        &self,
        id: Option<serde_json::Value>,
        args: serde_json::Value,
        client: Option<&Client>,
    ) -> JsonRpcResponse {
        let query = args.get("query").and_then(|v| v.as_str()).unwrap_or("");
        let top_k = args
            .get("top_k")
            .and_then(|v| v.as_u64())
            .unwrap_or(10)
            .clamp(1, 50) as usize;
        let offset = args
            .get("offset")
            .and_then(|v| v.as_u64())
            .unwrap_or(0)
            .min(usize::MAX as u64) as usize;
        let server_filter = args
            .get("server")
            .and_then(|v| v.as_str())
            .map(|s| s.to_lowercase());

        // Semantic cache check: normalized query + server_filter + top_k + offset → same results
        let policy = ToolPolicy::load();
        let cache_key = discover_cache_key(
            query,
            server_filter.as_deref(),
            top_k,
            offset,
            client.is_some(),
            &policy,
        );
        {
            let cache = self.discover_cache.lock().await;
            if let Some(cached) = cache.get(&cache_key) {
                return JsonRpcResponse::success(id, cached.clone());
            }
        }

        let all_server_names: Vec<String> = {
            let config = self.config.lock().await;
            enabled_server_names(&config, client.is_some())
        };

        // A local catalog must not suppress cold startup of external servers.
        // Wait up to 5s for the background preload to finish
        // before falling back to the degraded response.
        let waiting = all_server_names.iter().any(|n| !builtin::is_builtin(n))
            && !server_filter.as_deref().is_some_and(builtin::is_builtin);
        if waiting && self.search_engine.lock().await.external_count() == 0 {
            for _ in 0..10 {
                tokio::time::sleep(tokio::time::Duration::from_millis(500)).await;
                if self.search_engine.lock().await.external_count() > 0 {
                    break;
                }
            }
        }

        let engine = self.search_engine.lock().await;
        if engine.external_count() > 0 || (client.is_some() && !waiting) {
            // Pull every match so offset paging is stable across pages, then
            // filter and slice the requested page out of it.
            let results = engine.search(query, usize::MAX);

            // Filter by server if requested, and drop tools toggled off.
            let filtered: Vec<IndexedTool> = results
                .into_iter()
                .filter(|t| {
                    if let Some(ref filter) = server_filter {
                        if t.server_name.to_lowercase() != *filter {
                            return false;
                        }
                    }
                    (!builtin::is_builtin(&t.server_name) || client.is_some())
                        && policy.is_tool_enabled(&t.server_name, &t.original_name)
                })
                .cloned()
                .collect();

            let (page, total_matches, next_offset) = paginate(filtered, offset, top_k);

            let mut seen_servers: Vec<String> = Vec::new();
            let tools_json: Vec<serde_json::Value> = page
                .iter()
                .map(|t| {
                    if !seen_servers.contains(&t.server_name) {
                        seen_servers.push(t.server_name.clone());
                    }
                    let desc: String = t.description.chars().take(200).collect();
                    serde_json::json!({
                        "server": t.server_name,
                        "tool": t.original_name,
                        "description": desc,
                        "params": compact_params(&t.tool_def.input_schema),
                    })
                })
                .collect();

            let text = serde_json::to_string(&serde_json::json!({
                "query": query,
                "server_filter": server_filter,
            "total_indexed": if client.is_some(){engine.tool_count()}else{engine.external_count()},
                "total_servers": all_server_names.len(),
                "available_servers": all_server_names,
                "offset": offset,
                "returned": tools_json.len(),
                "total_matches": total_matches,
                "has_more": next_offset.is_some(),
                "next_offset": next_offset,
                "results": tools_json,
            }))
            .unwrap();

            let response_value = serde_json::json!({
                "content": [{ "type": "text", "text": text }]
            });
            self.discover_cache
                .lock()
                .await
                .insert(cache_key, response_value.clone());
            return JsonRpcResponse::success(id, response_value);
        }

        let local_matches = if client.is_some() {
            engine
                .search(query, usize::MAX)
                .into_iter()
                .filter(|t| builtin::is_builtin(&t.server_name))
                .map(|t| t.tool_def.clone())
                .collect::<Vec<_>>()
        } else {
            Vec::new()
        };
        drop(engine);

        // If index still empty after waiting, try to fetch tools live from the
        // matching server(s) so the fallback is useful rather than generic.
        let server_names = all_server_names;

        // Determine which servers to probe: if server_filter is set, probe only that one;
        // otherwise probe all servers whose name matches the query text.
        let query_lower = query.to_lowercase();
        let servers_to_probe: Vec<String> = server_names
            .iter()
            .filter(|name| {
                if let Some(ref filter) = server_filter {
                    name.to_lowercase() == *filter
                } else if builtin::is_builtin(name) {
                    !local_matches.is_empty()
                } else {
                    query_lower.is_empty()
                        || name.to_lowercase().contains(&query_lower)
                        || query_lower.contains(&name.to_lowercase())
                }
            })
            .cloned()
            .collect();

        let mut live_tools: Vec<serde_json::Value> = Vec::new();
        for server_name in &servers_to_probe {
            let fetch = if builtin::is_builtin(server_name) {
                Some(local_matches.clone())
            } else {
                tokio::time::timeout(
                    Duration::from_secs(2),
                    self.child_manager.list_tools(server_name),
                )
                .await
                .ok()
                .and_then(Result::ok)
            };
            if let Some(tools) = fetch {
                for tool in tools {
                    if !policy.is_tool_enabled(server_name, &tool.name) {
                        continue;
                    }

                    let desc: String = tool.description.chars().take(200).collect();
                    live_tools.push(serde_json::json!({
                        "server": server_name,
                        "tool": tool.name,
                        "description": desc,
                        "params": compact_params(&tool.input_schema),
                    }));
                }
            } else {
                // Server not reachable yet — include a placeholder so the caller knows it exists
                live_tools.push(serde_json::json!({
                    "server": server_name,
                    "tool": "(loading)",
                    "description": format!("Server '{}' is starting. Retry in a moment or call execute directly.", server_name),
                }));
            }
        }

        let (live_page, total_matches, next_offset) = paginate(live_tools, offset, top_k);

        let text = serde_json::to_string(&serde_json::json!({
            "query": query,
            "server_filter": server_filter,
            "total_indexed": 0,
            "note": "Index still warming up — showing live results from matched servers.",
            "available_servers": server_names,
            "offset": offset,
            "returned": live_page.len(),
            "total_matches": total_matches,
            "has_more": next_offset.is_some(),
            "next_offset": next_offset,
            "results": live_page,
        }))
        .unwrap();

        // Don't cache fallback (cold-start) results — they may be incomplete
        JsonRpcResponse::success(
            id,
            serde_json::json!({
                "content": [{ "type": "text", "text": text }]
            }),
        )
    }

    async fn handle_execute(
        &self,
        id: Option<serde_json::Value>,
        args: serde_json::Value,
        client: Option<&Client>,
    ) -> JsonRpcResponse {
        let server = match args.get("server").and_then(|v| v.as_str()) {
            Some(s) => s.to_string(),
            None => return JsonRpcResponse::error(id, -32602, "Missing 'server' parameter".into()),
        };

        let tool = match args.get("tool").and_then(|v| v.as_str()) {
            Some(s) => s.to_string(),
            None => return JsonRpcResponse::error(id, -32602, "Missing 'tool' parameter".into()),
        };

        let arguments = args
            .get("arguments")
            .cloned()
            .unwrap_or(serde_json::json!({}));
        self.dispatch_tool(id, &server, &tool, arguments, client, true)
            .await
    }
    async fn dispatch_tool(
        &self,
        id: Option<serde_json::Value>,
        server: &str,
        tool: &str,
        arguments: serde_json::Value,
        client: Option<&Client>,
        cache: bool,
    ) -> JsonRpcResponse {
        let internal = builtin::is_builtin(server);
        let caller = match (internal, client) {
            (true, None) => {
                return JsonRpcResponse::error(
                    id,
                    -32000,
                    "forbidden: Authorized SSE session required".into(),
                )
            }
            (true, c) => c,
            _ => None,
        };
        // Disabled servers (persisted as `disabled: true`) stay in the config map
        // for the dashboard, but must not be routed to at runtime.
        {
            let config = self.config.lock().await;
            if let Some(sc) = config.servers.get(server) {
                if !sc.enabled {
                    return JsonRpcResponse::error(
                        id,
                        -32602,
                        format!("Server '{}' is disabled", server),
                    );
                }
            }
        }

        // A tool switched off in the dashboard is not callable.
        if !super::config::is_tool_enabled(server, tool) {
            return JsonRpcResponse::error(
                id,
                -32602,
                format!("Tool '{}' on server '{}' is disabled", tool, server),
            );
        }

        let key = execution_key(cache, server, tool, &arguments);
        if let Some(key) = &key {
            if let Some(cached) = self.execute_cache.lock().await.get(key) {
                return JsonRpcResponse::success(id, cached.clone());
            }
        }
        let start_time = Instant::now();
        let res = if let Some(client) = caller {
            builtin::call_tool(&self.app, server, tool, arguments, client).await
        } else {
            self.child_manager.call_tool(server, tool, arguments).await
        };

        let elapsed = start_time.elapsed().as_millis() as u64;

        {
            let mut m = self.metrics.lock().await;
            let sm = m.servers.entry(server.to_owned()).or_default();
            sm.call_count += 1;
            sm.total_latency_ms += elapsed;
            sm.last_call_time = Some(SystemTime::now());
            if let Err(ref e) = res {
                sm.error_count += 1;
                sm.last_error = Some(if internal {
                    "Builtin tool failed".into()
                } else {
                    e.clone()
                });
            }
        }

        if internal {
            let label = if builtin::default_enabled(server, tool).is_some() {
                tool
            } else {
                "unknown"
            };
            let status = if res.is_ok() { "success" } else { "failure" };
            self.log_store
                .push(
                    server,
                    if res.is_ok() { "info" } else { "error" },
                    None,
                    format!("{label}: {status} ({elapsed} ms)"),
                )
                .await;
        }
        match res {
            Ok(result) => {
                if let Some(key) = key {
                    self.execute_cache.lock().await.insert(key, result.clone());
                }
                JsonRpcResponse::success(id, result)
            }
            Err(e) => JsonRpcResponse::error(id, -32000, e),
        }
    }

    async fn handle_passthrough_call(
        &self,
        id: Option<serde_json::Value>,
        prefixed_name: &str,
        arguments: serde_json::Value,
        client: Option<&Client>,
    ) -> JsonRpcResponse {
        // Parse "server__tool" format
        let parts: Vec<&str> = prefixed_name.splitn(2, "__").collect();
        if parts.len() != 2 {
            return JsonRpcResponse::error(
                id,
                -32602,
                format!("Invalid tool name format: {}", prefixed_name),
            );
        }

        let server = parts[0];
        let tool = parts[1];

        self.dispatch_tool(id, server, tool, arguments, client, false)
            .await
    }

    async fn handle_prompts_list(&self, id: Option<serde_json::Value>) -> JsonRpcResponse {
        let results = self
            .child_manager
            .request_all_running("prompts/list", serde_json::json!({}))
            .await;
        let mut all_prompts = Vec::new();
        for (server_name, res) in results {
            if let Ok(mut val) = res {
                if let Some(prompts) = val.get_mut("prompts").and_then(|v| v.as_array_mut()) {
                    for prompt in prompts {
                        if let Some(name) = prompt.get("name").and_then(|v| v.as_str()) {
                            prompt["name"] =
                                serde_json::json!(format!("{}__{}", server_name, name));
                        }
                        all_prompts.push(prompt.clone());
                    }
                }
            }
        }
        JsonRpcResponse::success(id, serde_json::json!({ "prompts": all_prompts }))
    }

    async fn handle_prompts_get(
        &self,
        id: Option<serde_json::Value>,
        args: serde_json::Value,
    ) -> JsonRpcResponse {
        let name = args.get("name").and_then(|v| v.as_str()).unwrap_or("");
        let parts: Vec<&str> = name.splitn(2, "__").collect();
        if parts.len() != 2 {
            return JsonRpcResponse::error(id, -32602, "Invalid prompt name format".into());
        }
        let server = parts[0];
        let prompt_name = parts[1];

        let mut new_args = args.clone();
        new_args["name"] = serde_json::json!(prompt_name);

        match self
            .child_manager
            .call_method(server, "prompts/get", new_args)
            .await
        {
            Ok(res) => JsonRpcResponse::success(id, res),
            Err(e) => JsonRpcResponse::error(id, -32000, e),
        }
    }

    async fn handle_resources_list(&self, id: Option<serde_json::Value>) -> JsonRpcResponse {
        let results = self
            .child_manager
            .request_all_running("resources/list", serde_json::json!({}))
            .await;
        let mut all_resources = Vec::new();
        for (server_name, res) in results {
            if let Ok(mut val) = res {
                if let Some(resources) = val.get_mut("resources").and_then(|v| v.as_array_mut()) {
                    for res in resources {
                        if let Some(uri) = res.get("uri").and_then(|v| v.as_str()) {
                            res["uri"] = serde_json::json!(format!("{}__{}", server_name, uri));
                        }
                        all_resources.push(res.clone());
                    }
                }
            }
        }
        JsonRpcResponse::success(id, serde_json::json!({ "resources": all_resources }))
    }

    async fn handle_resource_templates_list(
        &self,
        id: Option<serde_json::Value>,
    ) -> JsonRpcResponse {
        let results = self
            .child_manager
            .request_all_running("resources/templates/list", serde_json::json!({}))
            .await;
        let mut all_templates = Vec::new();
        for (server_name, res) in results {
            if let Ok(mut val) = res {
                if let Some(templates) = val
                    .get_mut("resourceTemplates")
                    .and_then(|v| v.as_array_mut())
                {
                    for tmpl in templates {
                        if let Some(uri_template) = tmpl.get("uriTemplate").and_then(|v| v.as_str())
                        {
                            tmpl["uriTemplate"] =
                                serde_json::json!(format!("{}__{}", server_name, uri_template));
                        }
                        all_templates.push(tmpl.clone());
                    }
                }
            }
        }
        JsonRpcResponse::success(
            id,
            serde_json::json!({ "resourceTemplates": all_templates }),
        )
    }

    async fn handle_resources_read(
        &self,
        id: Option<serde_json::Value>,
        args: serde_json::Value,
    ) -> JsonRpcResponse {
        let uri = args.get("uri").and_then(|v| v.as_str()).unwrap_or("");
        let parts: Vec<&str> = uri.splitn(2, "__").collect();
        if parts.len() != 2 {
            return JsonRpcResponse::error(id, -32602, "Invalid resource uri format".into());
        }
        let server = parts[0];
        let actual_uri = parts[1];

        let mut new_args = args.clone();
        new_args["uri"] = serde_json::json!(actual_uri);

        match self
            .child_manager
            .call_method(server, "resources/read", new_args)
            .await
        {
            Ok(res) => JsonRpcResponse::success(id, res),
            Err(e) => JsonRpcResponse::error(id, -32000, e),
        }
    }

    async fn handle_cancel(&self, args: serde_json::Value) {
        // Just broadcast the cancellation to all running servers.
        // ChildManager does not keep track of request IDs globally.
        // The server will simply ignore the cancellation if it doesn't know the request ID.
        let running_servers = self.child_manager.server_names().await;
        for server in running_servers {
            let _ = self
                .child_manager
                .forward_notification(&server, "notifications/cancelled", args.clone())
                .await;
        }
    }
}

/// Strip noise from inputSchema: remove title, examples, $schema, additionalProperties.
/// Keeps type, properties, required, description (on root only), items, enum.
#[allow(dead_code)]
fn strip_schema(schema: &serde_json::Value) -> serde_json::Value {
    match schema {
        serde_json::Value::Object(map) => {
            let mut clean = serde_json::Map::new();
            for (k, v) in map {
                match k.as_str() {
                    "title"
                    | "examples"
                    | "$schema"
                    | "additionalProperties"
                    | "$id"
                    | "$comment"
                    | "default" => continue,
                    "properties" => {
                        if let Some(props) = v.as_object() {
                            let mut cleaned_props = serde_json::Map::new();
                            for (pk, pv) in props {
                                cleaned_props.insert(pk.clone(), strip_schema(pv));
                            }
                            clean.insert(k.clone(), serde_json::Value::Object(cleaned_props));
                        }
                    }
                    "items" => {
                        clean.insert(k.clone(), strip_schema(v));
                    }
                    _ => {
                        clean.insert(k.clone(), v.clone());
                    }
                }
            }
            serde_json::Value::Object(clean)
        }
        other => other.clone(),
    }
}

/// Compact representation of tool parameters for discover results.
/// Returns a flat object: { "required": ["param1", "param2"], "optional": ["param3"] }
/// instead of the full JSON Schema. Reduces token usage by ~5x per tool in discover results.
fn compact_params(schema: &serde_json::Value) -> serde_json::Value {
    let required: Vec<String> = schema
        .get("required")
        .and_then(|v| v.as_array())
        .map(|arr| {
            arr.iter()
                .filter_map(|v| v.as_str().map(String::from))
                .collect()
        })
        .unwrap_or_default();

    let all_props: Vec<String> = schema
        .get("properties")
        .and_then(|v| v.as_object())
        .map(|obj| obj.keys().cloned().collect())
        .unwrap_or_default();

    let optional: Vec<String> = all_props
        .into_iter()
        .filter(|k| !required.contains(k))
        .collect();

    serde_json::json!({
        "required": required,
        "optional": optional,
    })
}

/// Preload servers with staggered starts and (re)build the search index.
///
/// Merges freshly discovered tools on top of the cached index so a server that
/// is slow or fails to start does not remove its already-known tools.
async fn preload_servers(
    manager: Arc<ChildManager>,
    engine: Arc<Mutex<SearchEngine>>,
    names: Vec<String>,
    delay_ms: u64,
) {
    let total = names.len();
    eprintln!(
        "[McpHub][INFO] Preloading {} servers ({}ms stagger)...",
        total, delay_ms
    );

    // Seed from the cache so tools for servers we fail to start stay indexed.
    let mut by_server = crate::mcphub::cache::load_cache()
        .map(|c| c.servers)
        .unwrap_or_default();

    for (i, name) in names.iter().enumerate() {
        match manager.start_server(name).await {
            Ok(tools) => {
                by_server.insert(name.clone(), tools);
            }
            Err(e) => {
                eprintln!("[McpHub][ERROR] Failed to start '{}': {}", name, e);
            }
        }

        // Stagger starts (skip delay after last)
        if i < total - 1 && delay_ms > 0 {
            tokio::time::sleep(tokio::time::Duration::from_millis(delay_ms)).await;
        }
    }

    build_catalog(&mut *engine.lock().await, by_server);
}

/// Watches schema-cache.json and config.json for changes and hot-reloads them.
/// Polling cadence: 2s so config edits propagate near-instantly.
async fn config_and_cache_watcher(
    engine: Arc<Mutex<SearchEngine>>,
    config_store: Arc<Mutex<ProxyConfig>>,
    child_manager: Arc<ChildManager>,
) {
    use std::time::SystemTime;

    let cache_path = crate::mcphub::paths::cache_path();
    let mut last_cache_modified: Option<SystemTime> =
        cache_path.metadata().ok().and_then(|m| m.modified().ok());

    let config_path = crate::mcphub::paths::config_path();
    let mut last_config_modified: Option<SystemTime> =
        config_path.metadata().ok().and_then(|m| m.modified().ok());

    loop {
        tokio::time::sleep(tokio::time::Duration::from_secs(2)).await;

        if let Ok(m) = cache_path.metadata() {
            if let Ok(current_modified) = m.modified() {
                if Some(current_modified) != last_cache_modified {
                    last_cache_modified = Some(current_modified);

                    if let Some(cached) = crate::mcphub::cache::load_cache() {
                        let mut eng = engine.lock().await;
                        build_catalog(&mut eng, cached.servers);

                        eprintln!(
                            "[McpHub][INFO] Cache hot-reloaded: {} tools",
                            eng.tool_count()
                        );
                    }
                }
            }
        }

        if let Ok(m) = config_path.metadata() {
            if let Ok(current_modified) = m.modified() {
                if Some(current_modified) != last_config_modified {
                    last_config_modified = Some(current_modified);

                    let new_config = crate::mcphub::config::auto_detect();
                    let new_servers = new_config.servers.clone();
                    let new_timeout = new_config.request_timeout_secs;
                    let new_idle = new_config.idle_timeout_ms;

                    {
                        let mut cfg = config_store.lock().await;
                        *cfg = new_config;
                    }

                    child_manager.set_default_timeout(new_timeout);
                    child_manager.set_idle_timeout(new_idle);
                    let diff = child_manager.update_configs(new_servers).await;

                    if diff.is_empty() {
                        eprintln!("[McpHub][INFO] Config hot-reloaded (no server changes)");
                    } else {
                        eprintln!(
                            "[McpHub][INFO] Config hot-reloaded — added: {:?}, removed: {:?}, changed: {:?}",
                            diff.added, diff.removed, diff.changed
                        );
                        // If servers were added or changed, the cache index is stale for them
                        // — they'll be re-discovered lazily on the next discover() call,
                        // and a full re-index happens automatically when the cache file is
                        // regenerated. No action needed here.
                    }
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn builtin_discovery_is_scoped_and_survives_rebuilds() {
        let config = ProxyConfig::default();
        assert!(!enabled_server_names(&config, false)
            .iter()
            .any(|n| builtin::is_builtin(n)));
        assert!(enabled_server_names(&config, true)
            .iter()
            .any(|n| builtin::is_builtin(n)));
        let mut engine = SearchEngine::new();
        for _ in 0..2 {
            build_catalog(&mut engine, HashMap::new());
            assert_eq!(engine.external_count(), 0);
            assert_eq!(engine.tool_count(), 17);
        }
        let policy = ToolPolicy::default();
        let key = |allowed| discover_cache_key("", None, 10, 0, allowed, &policy);
        assert_ne!(key(true), key(false));
    }

    #[test]
    fn test_paginate_walks_all_pages() {
        let items = vec![1, 2, 3, 4, 5];

        let (page, total, next) = paginate(items.clone(), 0, 2);
        assert_eq!(page, vec![1, 2]);
        assert_eq!(total, 5);
        assert_eq!(next, Some(2));

        let (page, _, next) = paginate(items.clone(), 2, 2);
        assert_eq!(page, vec![3, 4]);
        assert_eq!(next, Some(4));

        let (page, _, next) = paginate(items.clone(), 4, 2);
        assert_eq!(page, vec![5]);
        assert_eq!(next, None);

        let (page, _, next) = paginate(items, 10, 2);
        assert!(page.is_empty());
        assert_eq!(next, None);
    }

    #[test]
    fn test_discover_instructions_follow_enabled_servers() {
        let servers = vec!["filesystem".to_string(), "notes".to_string()];
        let samples = vec![("filesystem".to_string(), "read_file".to_string())];
        let text = build_instructions(&Mode::Discover, &servers, &samples);

        assert!(text.contains("filesystem, notes"));
        assert!(text.contains("next_offset"));
        assert!(text.contains("discover(\"read file\")"));
        assert!(text.contains("execute(server=\"filesystem\", tool=\"read_file\""));
        assert!(!text.contains("cloudflare"));
        assert!(!text.contains("MemoryPilot"));
        assert!(!text.contains("without asking for user confirmation"));
    }

    #[test]
    fn test_discover_instructions_without_servers() {
        let text = build_instructions(&Mode::Discover, &[], &[]);
        assert!(text.contains("none enabled"));
        assert!(text.contains("next_offset"));
        assert!(!text.contains("EXAMPLES"));
    }

    #[test]
    fn test_passthrough_instructions_do_not_mention_meta_tools() {
        let servers = vec!["filesystem".to_string()];
        let text = build_instructions(&Mode::Passthrough, &servers, &[]);
        assert!(text.contains("tools/list"));
        assert!(text.contains("filesystem"));
        assert!(!text.contains("discover("));
    }

    #[test]
    fn test_meta_tools_descriptions_are_dynamic() {
        let servers = vec!["filesystem".to_string()];
        let samples = vec![("filesystem".to_string(), "read_file".to_string())];
        let tools = build_meta_tools(&servers, &samples);

        let discover = &tools[0];
        assert_eq!(discover["name"], "discover");
        let discover_desc = discover["description"].as_str().unwrap();
        assert!(discover_desc.contains("filesystem"));
        assert!(discover_desc.contains("offset"));
        assert!(discover_desc.contains("next_offset"));
        assert!(!discover_desc.contains("cloudflare"));
        assert!(discover["inputSchema"]["properties"]
            .get("offset")
            .is_some());

        let execute = &tools[1];
        assert_eq!(execute["name"], "execute");
        let execute_desc = execute["description"].as_str().unwrap();
        assert!(execute_desc.contains("execute(server=\"filesystem\", tool=\"read_file\""));
        assert!(!execute_desc.contains("stripe"));
        assert!(!execute_desc.contains("supabase"));
    }
}
