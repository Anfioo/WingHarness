//! Local loopback Mock server driven by the active workspace snapshot.
//!
//! The listener only ever binds `127.0.0.1`, reads at most one HTTP request
//! header/body exchange per connection, and never touches the filesystem. A
//! read-only `Arc<WorkspaceTree>` snapshot is copied out of the state lock before
//! matching a route, so no network IO happens while a lock is held.

use std::sync::{Arc, Mutex, MutexGuard, OnceLock, RwLock};
use std::time::Duration;

use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufStream};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::oneshot;

use crate::error::{AppError, AppResult};
use crate::models::{ApiResponse, ApiResponseExample, KeyValue, MockConfig, MockStatus, RequestDef, WorkspaceTree};

/// Bound on the request body read from a single connection.
const MAX_REQUEST_BODY: usize = 1024 * 1024;
/// Bound on the total request header section (request line + headers).
const MAX_HEADER_BYTES: usize = 64 * 1024;
/// Upper bound on the number of request headers parsed from one connection.
const MAX_HEADER_COUNT: usize = 128;
/// Read timeout so an idle connection cannot hold a task open indefinitely.
const CONNECTION_TIMEOUT: Duration = Duration::from_secs(10);
/// Reason phrase for status codes that do not have a common name.
const DEFAULT_STATUS_TEXT: &str = "OK";

/// One built route from a saved request definition.
#[derive(Debug, Clone)]
pub struct Route {
    method: String,
    segments: Vec<String>,
    responses: Vec<ApiResponse>,
}

/// The HTTP response built for one incoming request.
#[derive(Debug, Clone, PartialEq)]
pub struct MockReply {
    pub status: u16,
    pub status_text: String,
    pub headers: Vec<KeyValue>,
    pub body: String,
}

/// The immutable match context for one incoming request.
#[derive(Debug, Clone)]
pub struct MockRequest {
    pub method: String,
    /// Percent-decoded path, with query stripped and `..` already rejected.
    pub path: String,
}

/// An immutable read-only workspace snapshot shared with the listener tasks.
#[derive(Debug, Clone, Default)]
struct Snapshot {
    base_path: String,
    routes: Vec<Route>,
}

/// A live listener plus its cancellation channel.
struct RunningServer {
    port: u16,
    cancel_tx: Option<oneshot::Sender<()>>,
    handle: tokio::task::JoinHandle<()>,
}

/// Process-wide Mock server state.
///
/// `snapshot` is an `Arc<RwLock<Snapshot>>` shared with the listener tasks: a
/// connection clones `base_path` and `routes` under a brief read guard, while
/// `configure` swaps the routes under a brief write guard. Neither holds the
/// state mutex across network IO.
struct MockState {
    config: MockConfig,
    snapshot: Arc<RwLock<Snapshot>>,
    running: Option<RunningServer>,
    last_error: Option<String>,
}

impl Default for MockState {
    fn default() -> Self {
        Self {
            config: MockConfig::default(),
            snapshot: Arc::new(RwLock::new(Snapshot::default())),
            running: None,
            last_error: None,
        }
    }
}

fn mock_state() -> &'static Mutex<MockState> {
    static STATE: OnceLock<Mutex<MockState>> = OnceLock::new();
    STATE.get_or_init(|| Mutex::new(MockState::default()))
}

fn lock_state() -> MutexGuard<'static, MockState> {
    let state = mock_state();
    state
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

/// Build the status returned to the frontend for the current state.
pub fn status() -> AppResult<MockStatus> {
    let guard = lock_state();
    Ok(status_from(&guard))
}

fn status_from(state: &MockState) -> MockStatus {
    match &state.running {
        Some(server) => MockStatus {
            running: true,
            port: server.port,
            // Requests must carry the configured path prefix, so the displayed
            // base URL includes it as well.
            url: format!("http://127.0.0.1:{}{}", server.port, state.config.base_path),
            error: state.last_error.clone(),
        },
        None => MockStatus {
            running: false,
            port: 0,
            url: String::new(),
            error: state.last_error.clone(),
        },
    }
}

/// Start (or restart with a new configuration) the loopback listener.
///
/// If the server is already running, the current status is returned unchanged:
/// use [`stop`] followed by [`start`] to change the port or base path.
pub async fn start(config: MockConfig) -> AppResult<MockStatus> {
    let base_path = normalize_base_path(&config.base_path);
    {
        let guard = lock_state();
        if guard.running.is_some() {
            return Ok(status_from(&guard));
        }
    }

    // Bind outside the state lock: no IO while holding it.
    let listener = match TcpListener::bind(("127.0.0.1", config.port)).await {
        Ok(listener) => listener,
        Err(error) => {
            let message = format!(
                "failed to bind the Mock server on 127.0.0.1:{}: {error}",
                config.port
            );
            let mut guard = lock_state();
            guard.last_error = Some(message.clone());
            return Err(AppError::other(message));
        }
    };
    let port = match listener.local_addr() {
        Ok(addr) => addr.port(),
        Err(error) => {
            let message = format!("failed to read the Mock server address: {error}");
            let mut guard = lock_state();
            guard.last_error = Some(message.clone());
            return Err(AppError::other(message));
        }
    };

    let mut guard = lock_state();
    if guard.running.is_some() {
        // Another start won the race; keep its listener and drop ours.
        return Ok(status_from(&guard));
    }

    let (cancel_tx, cancel_rx) = oneshot::channel::<()>();
    // Only refresh the base path when the listener starts; routes are pushed
    // separately by `api_mock_configure`.
    let snapshot = Arc::new(RwLock::new(Snapshot {
        base_path: base_path.clone(),
        routes: Vec::new(),
    }));
    // Abort the accept task on cancellation; dropping its TcpListener unblocks
    // `accept()` without needing tokio's `macros` feature.
    let listener_task = tokio::spawn(run_listener(listener, Arc::clone(&snapshot)));
    let handle = tokio::spawn(async move {
        let _ = cancel_rx.await;
        cancel_task(listener_task).await;
    });

    guard.config = config;
    guard.config.base_path = base_path;
    guard.snapshot = snapshot;
    guard.running = Some(RunningServer {
        port,
        cancel_tx: Some(cancel_tx),
        handle,
    });
    guard.last_error = None;
    Ok(status_from(&guard))
}

/// Stop the listener and return the stopped status.
pub async fn stop() -> AppResult<MockStatus> {
    // Take the running server out of the state lock so the awaits below cannot
    // hold the lock while the listener task winds down.
    let running = {
        let mut guard = lock_state();
        guard.running.take()
    };
    if let Some(mut server) = running {
        if let Some(tx) = server.cancel_tx.take() {
            let _ = tx.send(());
        }
        let _ = (&mut server.handle).await;
    }
    status()
}

/// Cancel a listener task by aborting it and awaiting its termination.
async fn cancel_task(handle: tokio::task::JoinHandle<()>) {
    handle.abort();
    let _ = handle.await;
}

/// Replace the read-only workspace snapshot used for route matching.
///
/// The listener holds a clone of the same `Arc<RwLock<Snapshot>>`; updating it
/// in place swaps the snapshot under a brief write guard while a connection
/// copies the routes under a brief read guard. No network IO happens while a
/// lock is held.
pub fn configure(tree: WorkspaceTree) -> AppResult<MockStatus> {
    let mut guard = lock_state();
    {
        let mut current = guard
            .snapshot
            .write()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        current.routes = build_routes(&tree);
    }
    guard.last_error = None;
    Ok(status_from(&guard))
}

async fn run_listener(listener: TcpListener, snapshot: Arc<RwLock<Snapshot>>) {
    loop {
        match listener.accept().await {
            Ok((stream, _peer)) => {
                let snapshot = Arc::clone(&snapshot);
                tokio::spawn(handle_connection(stream, snapshot));
            }
            Err(error) => {
                // A transient accept error must not kill the listener; a closed
                // listener (from `stop`) ends the loop on the next error.
                if error.kind() == std::io::ErrorKind::Interrupted {
                    continue;
                }
                eprintln!("mock server accept failed: {error}");
                tokio::time::sleep(Duration::from_millis(10)).await;
                if error.raw_os_error().is_some() {
                    break;
                }
            }
        }
    }
}

async fn handle_connection(stream: TcpStream, snapshot: Arc<RwLock<Snapshot>>) {
    let _ = stream.set_nodelay(true);
    let _ = tokio::time::timeout(CONNECTION_TIMEOUT, serve_connection(stream, snapshot)).await;
}

async fn serve_connection(
    stream: TcpStream,
    snapshot: Arc<RwLock<Snapshot>>,
) -> std::io::Result<()> {
    // `read_request` wraps the stream in its own buffered reader so its internal
    // buffer never swallows bytes of the response we write back.
    let mut stream = BufStream::new(stream);
    let request = match read_request(&mut stream).await {
        Ok(request) => request,
        Err(RequestReadError::Malformed) => {
            return write_reply(&mut stream, not_found_reply()).await;
        }
        Err(RequestReadError::TooLarge) => {
            return write_reply(&mut stream, too_large_reply()).await;
        }
        Err(RequestReadError::Io(error)) => return Err(error),
    };

    // Copy the immutable snapshot components before dropping the read guard.
    let (base_path, routes) = {
        let guard = match snapshot.read() {
            Ok(guard) => guard,
            Err(poisoned) => poisoned.into_inner(),
        };
        (guard.base_path.clone(), guard.routes.clone())
    };
    let reply = match_request(&request, &base_path, &routes).unwrap_or_else(not_found_reply);
    write_reply(&mut stream, reply).await
}

enum RequestReadError {
    Malformed,
    TooLarge,
    Io(std::io::Error),
}

/// Read the request line, headers and up to 1 MiB of body. The body and header
/// values are discarded: only method and path are needed for matching, and
/// logging secrets is forbidden.
async fn read_request<R: AsyncBufReadExt + Unpin>(
    reader: &mut R,
) -> Result<MockRequest, RequestReadError> {
    let mut header_bytes = 0usize;
    let mut line = String::new();
    let read = reader
        .read_line(&mut line)
        .await
        .map_err(RequestReadError::Io)?;
    if read == 0 {
        return Err(RequestReadError::Malformed);
    }
    header_bytes += line.len();
    if header_bytes > MAX_HEADER_BYTES {
        return Err(RequestReadError::Malformed);
    }
    let request_line = line.trim_end_matches(['\r', '\n']);
    let mut parts = request_line.split_whitespace();
    let method = parts
        .next()
        .ok_or(RequestReadError::Malformed)?
        .to_ascii_uppercase();
    let target = parts.next().ok_or(RequestReadError::Malformed)?;
    let version = parts.next().unwrap_or("HTTP/1.1");
    if !is_token(&method) || !version.starts_with("HTTP/") || parts.next().is_some() {
        return Err(RequestReadError::Malformed);
    }
    let path = normalize_target(target).ok_or(RequestReadError::Malformed)?;

    let mut header_count = 0usize;
    let mut content_length = 0usize;
    loop {
        line.clear();
        let read = reader
            .read_line(&mut line)
            .await
            .map_err(RequestReadError::Io)?;
        if read == 0 {
            return Err(RequestReadError::Malformed);
        }
        header_bytes += line.len();
        if header_bytes > MAX_HEADER_BYTES {
            return Err(RequestReadError::Malformed);
        }
        let trimmed = line.trim_end_matches(['\r', '\n']);
        if trimmed.is_empty() {
            break;
        }
        header_count += 1;
        if header_count > MAX_HEADER_COUNT {
            return Err(RequestReadError::Malformed);
        }
        let (name, value) = trimmed
            .split_once(':')
            .ok_or(RequestReadError::Malformed)?;
        if !is_token(name.trim()) {
            return Err(RequestReadError::Malformed);
        }
        if name.trim().eq_ignore_ascii_case("content-length") {
            let parsed = value
                .trim()
                .parse::<usize>()
                .map_err(|_| RequestReadError::Malformed)?;
            if parsed > MAX_REQUEST_BODY {
                return Err(RequestReadError::TooLarge);
            }
            content_length = parsed;
        }
    }

    if content_length > 0 {
        let mut body = vec![0u8; content_length];
        reader
            .read_exact(&mut body)
            .await
            .map_err(RequestReadError::Io)?;
    }
    Ok(MockRequest { method, path })
}

fn is_token(value: &str) -> bool {
    !value.is_empty()
        && value
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"!#$%&'*+-.^_`|~".contains(&b))
}

/// Strip query/fragment, reject `..` traversal and decode percent escapes.
/// Returns `None` for anything that cannot be a safe loopback path.
pub fn normalize_target(target: &str) -> Option<String> {
    if target.is_empty() || target.len() > 4096 || !target.starts_with('/') {
        return None;
    }
    let path = target.split(['?', '#']).next().unwrap_or(target);
    if path.contains("..") || path.contains('\\') || path.contains('\0') {
        return None;
    }
    let mut decoded = String::with_capacity(path.len());
    let bytes = path.as_bytes();
    let mut index = 0;
    while index < bytes.len() {
        if bytes[index] == b'%' {
            if index + 2 >= bytes.len() {
                return None;
            }
            let hi = hex_value(bytes[index + 1])?;
            let lo = hex_value(bytes[index + 2])?;
            let byte = (hi << 4) | lo;
            if byte == 0 || byte == b'\\' {
                return None;
            }
            decoded.push(byte as char);
            index += 3;
        } else {
            decoded.push(bytes[index] as char);
            index += 1;
        }
    }
    if decoded.contains("..") || decoded.contains('\\') || decoded.contains('\0') {
        return None;
    }
    Some(decoded)
}

fn hex_value(byte: u8) -> Option<u8> {
    match byte {
        b'0'..=b'9' => Some(byte - b'0'),
        b'a'..=b'f' => Some(byte - b'a' + 10),
        b'A'..=b'F' => Some(byte - b'A' + 10),
        _ => None,
    }
}

/// Normalize `basePath` to a rooted path with no trailing slash.
pub fn normalize_base_path(base_path: &str) -> String {
    let trimmed = base_path.trim();
    let trimmed = trimmed.trim_end_matches('/');
    if trimmed.is_empty() {
        return String::new();
    }
    if trimmed.starts_with('/') {
        trimmed.to_string()
    } else {
        format!("/{trimmed}")
    }
}

/// Extract the path portion of a saved `RequestDef.url`, dropping the scheme,
/// host, query and fragment. Templates such as `{{baseUrl}}` are ignored.
pub fn request_path(url: &str) -> Option<String> {
    let url = url.trim();
    if url.is_empty() {
        return None;
    }
    if url.starts_with("{{") {
        // `{{baseUrl}}/pets` — skip the leading template and take the rest.
        let rest = url.split_once("}}").map(|(_, rest)| rest).unwrap_or(url);
        return normalize_target(rest);
    }
    if url.contains("://") {
        let after_scheme = url.split_once("://")?.1;
        let path = after_scheme
            .split_once('/')
            .map(|(_, rest)| format!("/{rest}"))
            .unwrap_or_else(|| "/".to_string());
        return normalize_target(&path);
    }
    if url.starts_with('/') {
        normalize_target(url)
    } else {
        normalize_target(&format!("/{url}"))
    }
}

/// Build the route table from a workspace tree, walking collections recursively.
pub fn build_routes(tree: &WorkspaceTree) -> Vec<Route> {
    fn collect(nodes: &[crate::models::CollectionNode], out: &mut Vec<Route>) {
        for node in nodes {
            for request in &node.requests {
                if let Some(segments) = request_path(&request.url).as_deref().map(split_segments) {
                    out.push(Route {
                        method: request.method.trim().to_ascii_uppercase(),
                        segments,
                        responses: request.responses.clone(),
                    });
                }
            }
            collect(&node.children, out);
        }
    }
    let mut routes = Vec::new();
    collect(&tree.collections, &mut routes);
    routes
}

fn split_segments(path: &str) -> Vec<String> {
    path.split('/')
        .filter(|segment| !segment.is_empty())
        .map(|segment| segment.to_string())
        .collect()
}

/// Match a request against the snapshot and pick the first example for the
/// selected status code. Returns `None` on a miss or path escape.
pub fn match_request(
    request: &MockRequest,
    base_path: &str,
    routes: &[Route],
) -> Option<MockReply> {
    let base = normalize_base_path(base_path);
    let decoded = normalize_target(&request.path)?;
    let relative = strip_base_path(&decoded, &base)?;
    let candidates = [split_segments(relative), split_segments(&decoded)];
    let method = request.method.trim().to_ascii_uppercase();

    let mut best: Option<MockReply> = None;
    let mut best_score: Option<usize> = None;
    for route in routes {
        if !route.method.is_empty() && route.method != method {
            continue;
        }
        let score = candidates
            .iter()
            .filter_map(|segments| segment_score(segments, &route.segments))
            .max();
        if let Some(score) = score {
            if best_score.is_none_or(|current| score > current) {
                if let Some(reply) = build_reply(&route.responses) {
                    best = Some(reply);
                    best_score = Some(score);
                }
            }
        }
    }
    best
}

/// Strip the configured `basePath` prefix on a segment boundary.
fn strip_base_path<'a>(path: &'a str, base_path: &str) -> Option<&'a str> {
    if base_path.is_empty() {
        return Some(path);
    }
    if !path.starts_with(base_path) {
        return None;
    }
    let rest = &path[base_path.len()..];
    if rest.is_empty() || rest.starts_with('/') {
        Some(rest)
    } else {
        None
    }
}

/// Check whether `actual` matches `pattern`, returning a literal-vs-placeholder
/// specificity score (higher is better).
fn segment_score(actual: &[String], pattern: &[String]) -> Option<usize> {
    if actual.len() != pattern.len() {
        return None;
    }
    let mut score = 0usize;
    for (value, expected) in actual.iter().zip(pattern.iter()) {
        if is_placeholder(expected) {
            if value.is_empty() {
                return None;
            }
        } else if value == expected {
            score += 2;
        } else {
            return None;
        }
    }
    Some(score)
}

fn is_placeholder(segment: &str) -> bool {
    (segment.starts_with('{') && segment.ends_with('}') && segment.len() > 2)
        || (segment.starts_with("{{") && segment.ends_with("}}") && segment.len() > 4)
}

/// Pick the lowest 2xx `ApiResponse` and its first example, falling back to the
/// first response with an example.
pub fn build_reply(responses: &[ApiResponse]) -> Option<MockReply> {
    let mut candidates: Vec<&ApiResponse> = responses
        .iter()
        .filter(|response| parse_status(&response.status).is_some())
        .collect();
    candidates.sort_by_key(|response| {
        let status = parse_status(&response.status).unwrap_or(500);
        let preferred = if (200..300).contains(&status) { 0 } else { 1 };
        (preferred, status)
    });
    for response in candidates {
        if let Some(example) = response.examples.first() {
            return Some(reply_from(response, example));
        }
    }
    None
}

fn reply_from(response: &ApiResponse, example: &ApiResponseExample) -> MockReply {
    let status = parse_status(&response.status).unwrap_or(200);
    let mut headers: Vec<KeyValue> = response
        .headers
        .iter()
        .filter(|row| row.enabled)
        .cloned()
        .collect();
    let has_content_type = headers
        .iter()
        .any(|row| row.key.trim().eq_ignore_ascii_case("content-type"));
    if !has_content_type {
        let content_type = if example.content_type.trim().is_empty() {
            response.content_type.trim()
        } else {
            example.content_type.trim()
        };
        if !content_type.is_empty() {
            headers.push(KeyValue {
                key: "Content-Type".to_string(),
                value: content_type.to_string(),
                enabled: true,
            });
        }
    }
    MockReply {
        status,
        status_text: status_text(status).to_string(),
        headers,
        body: example.body.clone(),
    }
}

fn too_large_reply() -> MockReply {
    MockReply {
        status: 413,
        status_text: "Payload Too Large".to_string(),
        headers: vec![KeyValue {
            key: "Content-Type".to_string(),
            value: "text/plain; charset=utf-8".to_string(),
            enabled: true,
        }],
        body: "413 Payload Too Large".to_string(),
    }
}

fn parse_status(status: &str) -> Option<u16> {
    let trimmed = status.trim();
    if trimmed.len() != 3 || !trimmed.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    let code = trimmed.parse::<u16>().ok()?;
    (100..=599).contains(&code).then_some(code)
}

fn status_text(status: u16) -> &'static str {
    match status {
        200 => "OK",
        201 => "Created",
        202 => "Accepted",
        204 => "No Content",
        206 => "Partial Content",
        301 => "Moved Permanently",
        302 => "Found",
        304 => "Not Modified",
        400 => "Bad Request",
        401 => "Unauthorized",
        403 => "Forbidden",
        404 => "Not Found",
        405 => "Method Not Allowed",
        409 => "Conflict",
        413 => "Payload Too Large",
        422 => "Unprocessable Entity",
        429 => "Too Many Requests",
        500 => "Internal Server Error",
        502 => "Bad Gateway",
        503 => "Service Unavailable",
        504 => "Gateway Timeout",
        _ => DEFAULT_STATUS_TEXT,
    }
}

fn not_found_reply() -> MockReply {
    MockReply {
        status: 404,
        status_text: "Not Found".to_string(),
        headers: vec![KeyValue {
            key: "Content-Type".to_string(),
            value: "text/plain; charset=utf-8".to_string(),
            enabled: true,
        }],
        body: "404 Not Found".to_string(),
    }
}

async fn write_reply<R: AsyncWriteExt + Unpin>(
    writer: &mut R,
    reply: MockReply,
) -> std::io::Result<()> {
    let mut response = format!(
        "HTTP/1.1 {} {}\r\n",
        reply.status, reply.status_text
    );
    let mut has_content_type = false;
    let mut headers = reply.headers;
    headers.retain(|row| !row.key.trim().is_empty() && !row.value.contains(['\r', '\n']));
    for row in &headers {
        if row.key.trim().eq_ignore_ascii_case("content-type") {
            has_content_type = true;
        }
        response.push_str(&format!("{}: {}\r\n", row.key.trim(), row.value));
    }
    if !has_content_type {
        response.push_str("Content-Type: text/plain; charset=utf-8\r\n");
    }
    response.push_str(&format!("Content-Length: {}\r\n", reply.body.len()));
    response.push_str("Connection: close\r\n\r\n");
    response.push_str(&reply.body);
    writer.write_all(response.as_bytes()).await?;
    writer.flush().await
}

/// Build a reply directly from a single saved request definition.
pub fn reply_for_definition(
    request: &MockRequest,
    base_path: &str,
    definition: &RequestDef,
) -> Option<MockReply> {
    let path = request_path(&definition.url)?;
    let base = normalize_base_path(base_path);
    let decoded = normalize_target(&request.path)?;
    let relative = strip_base_path(&decoded, &base)?;
    if !definition.method.is_empty()
        && definition.method.trim().to_ascii_uppercase()
            != request.method.trim().to_ascii_uppercase()
    {
        return None;
    }
    let segments = split_segments(relative);
    let pattern = split_segments(&path);
    segment_score(&segments, &pattern)?;
    build_reply(&definition.responses)
}
