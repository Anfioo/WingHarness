// Adapted from moin (MIT), https://github.com/exxvius/moin at 79e7587.
// See `UPSTREAM.md` for the porting record.

//! Browser-extension loopback RPC.
//!
//! The extension is already deployed against this contract, so the wire format
//! is frozen: `GET /ping`, `POST /add`, bearer `rpc_token`, port from settings.
//! The plumbing around it is wired elsewhere — `lib.rs` calls [`spawn`] during
//! setup and [`stop`] on exit, and `moin_rpc_status` reads [`bound_address`].
//!
//! Contract, for the extension in `extension/`:
//!
//! - `GET /ping` → `200 { "app": "wingharness", "version": "<cargo version>" }`
//! - `POST /add` with `Authorization: Bearer <settings.rpc_token>` → `200 <Task>`
//! - anything else → non-2xx with `{ "error": "<english message>" }`
//! - bound to `127.0.0.1` only, never `0.0.0.0`.
//!
//! Two details of that contract are load-bearing for the extension's "test
//! connection" button, which posts an empty `{}` to `/add` and reads the status:
//! `401` means "wrong token", `400` means "paired, but no URL given", anything
//! else means "not reachable". So the checks run in that order — token, then
//! body, then URL — and never collapse into one code.
//!
//! ## Auto-pairing
//!
//! Pairing replaces the manual token copy. Both routes are gated on the
//! `Origin` header instead of the bearer token, because the extension does not
//! have the token yet:
//!
//! - `POST /pair` with `Origin: chrome-extension://<id>` or
//!   `moz-extension://<id>` → `202 { "id": "<uuid>", "expiresInMs": 90000 }`.
//!   The request is queued for 90 seconds, the `main` window is brought forward
//!   and `moin:pair-request` is emitted with
//!   `{ id, origin, browser, extensionId, version, verified }`. A live pending
//!   request from the same origin is deduped (same id, no second event). At most
//!   8 live requests may exist; the 9th gets `429`. An empty configured token
//!   answers `503` so an unconfigured app can never hand one out.
//! - `GET` or `POST /pair/<id>` with the same `Origin` → `200 { "status": "pending" }`,
//!   `200 { "status": "approved", "token": "...", "port": 47653 }` (token and
//!   port read fresh from settings) or `200 { "status": "denied" }`. Unknown or
//!   expired ids answer `404`; a different origin answers `403`. Decisions are
//!   kept readable until the entry expires, so repeated polls within the TTL
//!   work. `POST` is accepted as well because browsers always attach `Origin`
//!   to it, while some fetch paths drop the header on a plain `GET`.
//! - `OPTIONS /pair*` echoes a valid extension origin (`204`), otherwise it
//!   omits `Access-Control-Allow-Origin` so a browser blocks the response.
//! - No `/pair*` response ever sends `Access-Control-Allow-Origin: *`: the
//!   wildcard would let any web page read the token. `/ping` and `/add` keep
//!   the wildcard they always had.
//!
//! The HTTP layer is hand-written on `tokio::net` on purpose: one request per
//! connection, no keep-alive, no dependency on `hyper` / `axum`.

use std::collections::{BTreeMap, HashMap};
use std::net::SocketAddr;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicI64, Ordering};
use std::sync::{Arc, Mutex, OnceLock, RwLock};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use tauri::{Emitter, Manager};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::watch;

use crate::error::{MoinError, MoinResult};
use crate::events;
use crate::models::{Settings, Task};
use crate::state::MoinState;

/// Name the extension sees in `/ping`.
///
/// Upstream answered `moin`; the extension only checks `res.ok` and never reads
/// the field, so the WingHarness name is safe here (branding decision A12).
const APP_NAME: &str = "wingharness";

/// Largest request body accepted. The extension posts a URL, a file name and a
/// handful of captured headers, so anything near this is not a real capture.
const MAX_BODY: usize = 1024 * 1024;

/// Cap on the header block, so a peer that never sends `\r\n\r\n` cannot make
/// the server buffer without bound.
const MAX_HEAD: usize = 16 * 1024;

/// Budget for the whole request, not per `read` call — otherwise a client could
/// stay connected forever by dribbling a byte at a time.
const READ_TIMEOUT: Duration = Duration::from_secs(10);

/// How long a pairing request stays alive waiting for the user's decision.
const PAIR_TTL_MS: i64 = 90_000;

/// Largest number of live pairing requests kept at once.
const MAX_PENDING_PAIRS: usize = 8;

/// Longest string kept from the pairing request body before it reaches the UI.
const PAIR_FIELD_MAX_CHARS: usize = 64;

/// One live pairing request, waiting for `moin_pair_decision` or expiry.
struct Pending {
    request: PairRequest,
    /// Monotonic creation order; timestamps only have millisecond resolution
    /// and two extensions can ask in the same tick.
    seq: u64,
    expires_at: i64,
    /// `None` while pending, `Some(true)` approved, `Some(false)` denied.
    decision: Option<bool>,
}

/// The pairing request payload shared by the `moin:pair-request` event and the
/// `moin_pending_pairs` command.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PairRequest {
    pub id: String,
    pub origin: String,
    pub browser: String,
    pub extension_id: String,
    pub version: String,
    pub verified: bool,
}

static PENDING: OnceLock<Mutex<HashMap<String, Pending>>> = OnceLock::new();
static PAIR_SEQ: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);

fn pending_table() -> &'static Mutex<HashMap<String, Pending>> {
    PENDING.get_or_init(|| Mutex::new(HashMap::new()))
}

fn prune_expired(map: &mut HashMap<String, Pending>, now: i64) {
    map.retain(|_, entry| now < entry.expires_at);
}

#[cfg(test)]
fn reset_pending_for_test() {
    if let Ok(mut map) = pending_table().lock() {
        map.clear();
    }
}

#[cfg(test)]
fn expire_pair_for_test(id: &str) {
    if let Ok(mut map) = pending_table().lock() {
        if let Some(entry) = map.get_mut(id) {
            entry.expires_at = 0;
        }
    }
}

/// Resolve a live pairing request. Unknown or expired ids are an input error;
/// deciding an entry twice is an idempotent no-op that keeps the first answer.
pub fn decide_pair(id: &str, allow: bool) -> MoinResult<()> {
    let now = crate::models::now_ms();
    let mut map = pending_table()
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    prune_expired(&mut map, now);
    let Some(entry) = map.get_mut(id) else {
        return Err(MoinError::invalid_input(
            "id",
            "Unknown or expired pairing request.",
        ));
    };
    if entry.decision.is_none() {
        entry.decision = Some(allow);
    }
    Ok(())
}

/// Live, undecided pairing requests in creation order, so a dialog mounted
/// after the event can still catch up.
pub fn pending_pairs() -> Vec<PairRequest> {
    let now = crate::models::now_ms();
    let mut map = pending_table()
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    prune_expired(&mut map, now);
    let mut live: Vec<(u64, PairRequest)> = map
        .values()
        .filter(|entry| entry.decision.is_none())
        .map(|entry| (entry.seq, entry.request.clone()))
        .collect();
    live.sort_by_key(|(seq, _)| *seq);
    live.into_iter().map(|(_, request)| request).collect()
}

static BOUND: OnceLock<RwLock<Option<SocketAddr>>> = OnceLock::new();
static SHUTDOWN: OnceLock<watch::Sender<bool>> = OnceLock::new();

fn bound_slot() -> &'static RwLock<Option<SocketAddr>> {
    BOUND.get_or_init(|| RwLock::new(None))
}

/// The address the listener is actually serving on, or `None` when it is off.
///
/// `moin_rpc_status` reports this instead of echoing the configured port, so the
/// settings page can tell "enabled but the port was taken" from "listening".
pub fn bound_address() -> Option<SocketAddr> {
    bound_slot().read().ok().and_then(|value| *value)
}

/// Publish (or clear) the bound address. [`serve`] calls this once it owns a
/// listener and again when it stops.
pub fn publish_bound(address: Option<SocketAddr>) {
    if let Ok(mut value) = bound_slot().write() {
        *value = address;
    }
}

/// Start the listener for the lifetime of the app. Called once from `setup`.
pub fn spawn(state: MoinState) {
    let (sender, receiver) = watch::channel(false);
    let _ = SHUTDOWN.set(sender);
    tauri::async_runtime::spawn(async move {
        serve(state, receiver).await;
    });
}

/// Ask the listener to stop accepting connections. Called on `RunEvent::Exit`.
pub fn stop() {
    if let Some(sender) = SHUTDOWN.get() {
        let _ = sender.send(true);
    }
}

/// Serve the extension endpoints until `shutdown` flips.
///
/// `rpc_enabled` and `rpc_port` are read once, at startup: flipping either takes
/// a restart. The token is not read here — [`CaptureSink::settings`] re-reads it
/// per request, so regenerating it locks out the extension immediately.
pub async fn serve(state: MoinState, shutdown: watch::Receiver<bool>) {
    serve_sink(Arc::new(state), shutdown).await;
}

/// The listener itself, over whatever supplies the engine operations.
///
/// Split from [`serve`] only so the wire format can be driven over a real socket
/// in tests without booting a Tauri app; production always passes a [`MoinState`].
async fn serve_sink(sink: Arc<dyn CaptureSink>, mut shutdown: watch::Receiver<bool>) {
    let settings = match sink.settings().await {
        Ok(settings) => settings,
        Err(error) => {
            log::warn!(
                "The browser integration could not read its settings: {error}"
            );
            return;
        }
    };
    if !settings.rpc_enabled {
        log::info!("The browser integration is disabled in settings.");
        return;
    }
    // Loopback only, always. The token is the only thing standing between a
    // local process and the download queue, so this must never widen.
    let addr = SocketAddr::from(([127, 0, 0, 1], settings.rpc_port));
    let listener = match TcpListener::bind(addr).await {
        Ok(listener) => listener,
        Err(error) => {
            // A taken port is the user's problem to fix, not a reason to die:
            // the rest of the app works fine without browser integration.
            log::warn!("The browser integration could not listen on {addr}: {error}");
            publish_bound(None);
            return;
        }
    };
    let local = listener.local_addr().unwrap_or(addr);
    publish_bound(Some(local));
    log::info!("The browser integration is listening on http://{local}");

    loop {
        tokio::select! {
            accepted = listener.accept() => match accepted {
                Ok((stream, _)) => {
                    let sink = sink.clone();
                    tokio::spawn(async move {
                        handle_connection(stream, sink).await;
                    });
                }
                Err(error) => {
                    // Do not spin: a persistent accept error would otherwise
                    // burn a core for the rest of the session.
                    log::warn!("The browser integration could not accept a connection: {error}");
                    tokio::time::sleep(Duration::from_millis(50)).await;
                }
            },
            _ = shutdown.changed() => break,
        }
    }

    publish_bound(None);
    log::info!("The browser integration stopped listening.");
}

/// What `/add` needs from the engine.
///
/// A trait rather than a direct [`MoinState`] call so the HTTP layer can be
/// exercised in tests; `MoinState` is the only production implementation.
#[async_trait::async_trait]
trait CaptureSink: Send + Sync {
    /// Settings as they are right now, so a token change applies to the next
    /// request instead of waiting for a restart.
    async fn settings(&self) -> MoinResult<Settings>;

    /// Where a download lands when `settings.download_dir` is empty.
    fn fallback_dir(&self) -> PathBuf;

    /// Queue a captured link, resolving its category first.
    async fn capture(&self, payload: AddPayload) -> MoinResult<Task>;

    /// Tell the front end a new pairing request is waiting for a decision and
    /// bring the main window forward.
    fn notify_pair_request(&self, request: &PairRequest);
}

#[async_trait::async_trait]
impl CaptureSink for MoinState {
    async fn settings(&self) -> MoinResult<Settings> {
        Ok(self.engine().await?.settings())
    }

    fn fallback_dir(&self) -> PathBuf {
        self.downloads_dir.clone()
    }

    async fn capture(&self, payload: AddPayload) -> MoinResult<Task> {
        let engine = self.engine().await?;
        let dir = engine
            .settings()
            .download_dir
            .as_deref()
            .map(str::trim)
            .filter(|value| !value.is_empty())
            .map(PathBuf::from)
            .unwrap_or_else(|| self.fallback_dir());
        // The extension never picks a category, so run the same matching rules a
        // manual add uses, as a browser capture. An explicit id still wins.
        let category = match payload.category {
            Some(id) => Some(id),
            None => engine.categorize_capture(&payload.url, payload.filename.as_deref()),
        };
        engine
            .add_http(payload.url, dir, category, payload.headers, payload.filename)
            .await
    }

    fn notify_pair_request(&self, request: &PairRequest) {
        // Only the main window hosts the confirmation dialog; a request that
        // arrives while that window is gone is still picked up by the dialog's
        // `moin_pending_pairs` catch-up when the window comes back.
        let _ = self.app.emit_to("main", events::PAIR_REQUEST, request);
        if let Some(window) = self.app.get_webview_window("main") {
            let _ = window.unminimize();
            let _ = window.show();
            let _ = window.set_focus();
        }
    }
}

/// The JSON body of a `POST /add`. Only `url` matters; everything else refines
/// where and how the download runs.
///
/// Every field is `#[serde(default)]` because the extension sends just
/// `{ url, headers }` — and the connection probe sends `{}`.
#[derive(Debug, Deserialize)]
struct AddPayload {
    #[serde(default)]
    url: String,
    /// The extension does not send this today; a hand-rolled client may.
    #[serde(default)]
    category: Option<String>,
    /// The name the browser would have used, sanitized engine-side.
    #[serde(default)]
    filename: Option<String>,
    /// Captured request headers (Cookie, Referer, User-Agent…) so an auth-gated
    /// link downloads the way the browser would have.
    #[serde(default)]
    headers: BTreeMap<String, String>,
}

/// A parsed request. Only what the two routes need — the version, the raw target
/// and the remaining headers are dropped.
#[derive(Debug)]
struct HttpRequest {
    method: String,
    /// Path with the query string already removed; routing never reads query
    /// parameters, and logging must not see them either.
    path: String,
    /// Header names lower-cased, values trimmed.
    headers: BTreeMap<String, String>,
    body: Vec<u8>,
}

impl HttpRequest {
    fn header(&self, name: &str) -> Option<&str> {
        self.headers.get(name).map(String::as_str)
    }
}

/// Why a request could not be turned into an [`HttpRequest`].
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum RequestError {
    /// Not enough bytes yet. The reader loops on this instead of failing.
    Incomplete,
    /// The request line or a header line is unusable.
    Malformed(&'static str),
    /// Anything but HTTP/1.1.
    UnsupportedVersion,
    /// `Content-Length` is over [`MAX_BODY`], or the headers over [`MAX_HEAD`].
    TooLarge,
    /// The peer stopped talking mid-request.
    TimedOut,
}

impl RequestError {
    fn status(self) -> u16 {
        match self {
            Self::TooLarge => 413,
            _ => 400,
        }
    }

    fn message(self) -> &'static str {
        match self {
            Self::Incomplete => "the request is incomplete",
            Self::Malformed(reason) => reason,
            Self::UnsupportedVersion => "only HTTP/1.1 is supported",
            Self::TooLarge => "the request is too large",
            Self::TimedOut => "the request timed out",
        }
    }
}

/// Parse one complete request off the wire: request line, headers, then exactly
/// `Content-Length` bytes of body.
///
/// Absent `Content-Length` means an empty body; a short body is [`RequestError::Incomplete`]
/// so the caller can read more, not an error on its own.
fn parse_request(raw: &[u8]) -> Result<HttpRequest, RequestError> {
    let Some(end) = find_head_end(raw) else {
        return Err(if raw.len() > MAX_HEAD {
            RequestError::TooLarge
        } else {
            RequestError::Incomplete
        });
    };

    let head = std::str::from_utf8(&raw[..end])
        .map_err(|_| RequestError::Malformed("the request headers are not valid UTF-8"))?;
    let mut lines = head.split("\r\n");

    let request_line = lines
        .next()
        .ok_or(RequestError::Malformed("the request line is missing"))?;
    let mut fields = request_line.split_whitespace();
    let method = fields
        .next()
        .ok_or(RequestError::Malformed("the request line has no method"))?;
    let target = fields
        .next()
        .ok_or(RequestError::Malformed("the request line has no path"))?;
    let version = fields
        .next()
        .ok_or(RequestError::Malformed("the request line has no HTTP version"))?;
    if fields.next().is_some() {
        return Err(RequestError::Malformed(
            "the request line has extra fields",
        ));
    }
    if !version.eq_ignore_ascii_case("HTTP/1.1") {
        return Err(RequestError::UnsupportedVersion);
    }

    let mut headers = BTreeMap::new();
    for line in lines {
        if line.is_empty() {
            continue;
        }
        let (name, value) = line
            .split_once(':')
            .ok_or(RequestError::Malformed("a header line has no colon"))?;
        let name = name.trim();
        if name.is_empty() {
            return Err(RequestError::Malformed("a header line has no name"));
        }
        headers.insert(name.to_ascii_lowercase(), value.trim().to_string());
    }

    let declared = match headers.get("content-length") {
        Some(value) => value
            .parse::<usize>()
            .map_err(|_| RequestError::Malformed("Content-Length is not a number"))?,
        None => 0,
    };
    if declared > MAX_BODY {
        return Err(RequestError::TooLarge);
    }
    let body = raw
        .get(end..end + declared)
        .ok_or(RequestError::Incomplete)?
        .to_vec();

    Ok(HttpRequest {
        method: method.to_string(),
        path: target.split('?').next().unwrap_or(target).to_string(),
        headers,
        body,
    })
}

/// Byte offset just past the blank line that ends the headers.
fn find_head_end(raw: &[u8]) -> Option<usize> {
    raw.windows(4)
        .position(|window| window == b"\r\n\r\n")
        .map(|index| index + 4)
}

/// Read one request, bounded in both size and time.
///
/// `Ok(None)` means the peer hung up without saying anything, which is normal
/// for a probe that opened and closed a socket.
async fn read_request(stream: &mut TcpStream) -> Result<Option<HttpRequest>, RequestError> {
    let deadline = Instant::now() + READ_TIMEOUT;
    let mut buffer: Vec<u8> = Vec::with_capacity(1024);
    let mut chunk = [0u8; 8 * 1024];

    loop {
        let remaining = deadline.saturating_duration_since(Instant::now());
        if remaining.is_zero() {
            return Err(RequestError::TimedOut);
        }
        let read = match tokio::time::timeout(remaining, stream.read(&mut chunk)).await {
            Ok(Ok(read)) => read,
            // A reset socket is not worth a response.
            Ok(Err(_)) => return Ok(None),
            Err(_) => return Err(RequestError::TimedOut),
        };
        if read == 0 {
            return if buffer.is_empty() {
                Ok(None)
            } else {
                Err(RequestError::Malformed(
                    "the connection closed before the request was complete",
                ))
            };
        }
        buffer.extend_from_slice(&chunk[..read]);

        match parse_request(&buffer) {
            Ok(request) => return Ok(Some(request)),
            Err(RequestError::Incomplete) => continue,
            Err(error) => return Err(error),
        }
    }
}

/// A response, encoded with the CORS headers the extension needs on every path
/// (including the error ones, or the browser hides the real status).
///
/// `cors_origin` is `Some("*")` for the existing `/ping` and `/add` routes,
/// `Some(origin)` when a `/pair*` route echoes a validated extension origin,
/// and `None` when a `/pair*` route must omit `Access-Control-Allow-Origin`
/// entirely (a wildcard there would let any web page read the token).
struct Response {
    status: u16,
    body: Vec<u8>,
    cors_origin: Option<String>,
    /// `/pair*` responses use the narrower allow-list and add `Vary: Origin`.
    pair_cors: bool,
}

impl Response {
    fn json<T: Serialize>(status: u16, value: &T) -> Self {
        let body = serde_json::to_vec(value).unwrap_or_else(|_| b"{}".to_vec());
        Self {
            status,
            body,
            cors_origin: Some("*".to_string()),
            pair_cors: false,
        }
    }

    fn error(status: u16, message: &str) -> Self {
        Self::json(status, &serde_json::json!({ "error": message }))
    }

    fn empty(status: u16) -> Self {
        Self {
            status,
            body: Vec::new(),
            cors_origin: Some("*".to_string()),
            pair_cors: false,
        }
    }

    /// Mark a response as belonging to the `/pair*` family. `origin` is the
    /// validated extension origin to echo, or `None` to omit the header.
    fn pair_cors(mut self, origin: Option<String>) -> Self {
        self.cors_origin = origin;
        self.pair_cors = true;
        self
    }

    /// One `Connection: close` response. The listener never keeps a connection
    /// alive, which keeps the state machine to "read one request, write one
    /// response, hang up".
    fn encode(self) -> Vec<u8> {
        let mut out = Vec::with_capacity(self.body.len() + 256);
        out.extend_from_slice(
            format!("HTTP/1.1 {} {}\r\n", self.status, reason(self.status)).as_bytes(),
        );
        if let Some(origin) = &self.cors_origin {
            out.extend_from_slice(format!("Access-Control-Allow-Origin: {origin}\r\n").as_bytes());
        }
        if self.pair_cors {
            out.extend_from_slice(b"Vary: Origin\r\n");
            out.extend_from_slice(b"Access-Control-Allow-Headers: Content-Type\r\n");
            out.extend_from_slice(b"Access-Control-Allow-Methods: GET, POST, OPTIONS\r\n");
        } else {
            out.extend_from_slice(b"Access-Control-Allow-Headers: Authorization, Content-Type\r\n");
            out.extend_from_slice(b"Access-Control-Allow-Methods: GET, POST, OPTIONS\r\n");
        }
        if !self.body.is_empty() {
            out.extend_from_slice(b"Content-Type: application/json\r\n");
        }
        out.extend_from_slice(format!("Content-Length: {}\r\n", self.body.len()).as_bytes());
        out.extend_from_slice(b"Connection: close\r\n\r\n");
        out.extend_from_slice(&self.body);
        out
    }
}

fn reason(status: u16) -> &'static str {
    match status {
        200 => "OK",
        202 => "Accepted",
        204 => "No Content",
        400 => "Bad Request",
        401 => "Unauthorized",
        403 => "Forbidden",
        404 => "Not Found",
        405 => "Method Not Allowed",
        413 => "Payload Too Large",
        429 => "Too Many Requests",
        503 => "Service Unavailable",
        _ => "Internal Server Error",
    }
}

async fn handle_connection(mut stream: TcpStream, sink: Arc<dyn CaptureSink>) {
    let response = match read_request(&mut stream).await {
        Ok(Some(request)) => dispatch(&request, sink.as_ref()).await,
        Ok(None) => return,
        Err(error) => Response::error(error.status(), error.message()),
    };
    // A failed write means the browser already went away; there is nobody left
    // to tell, so this is not worth a log line above debug.
    if let Err(error) = stream.write_all(&response.encode()).await {
        log::debug!("The browser integration could not answer a request: {error}");
    }
    let _ = stream.shutdown().await;
}

async fn dispatch(request: &HttpRequest, sink: &dyn CaptureSink) -> Response {
    let method = request.method.as_str();
    let path = request.path.as_str();

    // Preflight carries no credentials, so it is answered before any check.
    // `/pair*` echoes a validated extension origin instead of `*`; everything
    // else keeps the wildcard it always had.
    if method == "OPTIONS" {
        if is_pair_path(path) {
            return handle_pair_options(request);
        }
        return Response::empty(204);
    }

    if is_pair_path(path) {
        let cors = pair_origin(request);
        return match (method, path) {
            ("POST", "/pair") => handle_pair_create(request, sink).await,
            ("GET", "/pair") => Response::error(405, "method not allowed").pair_cors(cors),
            (_, "/pair") => Response::error(405, "method not allowed").pair_cors(cors),
            // Polling accepts GET and POST: browsers always send `Origin` on a
            // POST, while a plain GET may omit it on some fetch paths.
            ("GET", _) | ("POST", _) => match pair_id(path) {
                Some(id) => handle_pair_status(id, request, sink).await,
                None => Response::error(404, "not found").pair_cors(cors),
            },
            // Any other method on a concrete id is not a route; a malformed
            // `/pair/...` tail is simply unknown.
            (_, _) => Response::error(405, "method not allowed").pair_cors(cors),
        };
    }

    match (method, path) {
        ("GET", "/ping") => Response::json(
            200,
            &Ping {
                app: APP_NAME,
                version: env!("CARGO_PKG_VERSION"),
            },
        ),
        ("POST", "/add") => handle_add(request, sink).await,
        ("GET", "/add") | ("POST", "/ping") => Response::error(405, "method not allowed"),
        _ => Response::error(404, "not found"),
    }
}

/// Whether the path belongs to the pairing endpoints (`/pair` or `/pair/...`).
fn is_pair_path(path: &str) -> bool {
    path == "/pair" || path.starts_with("/pair/")
}

/// The single path segment after `/pair/`, if the tail is exactly one non-empty
/// segment with no further slash.
fn pair_id(path: &str) -> Option<&str> {
    let rest = path.strip_prefix("/pair/")?;
    if rest.is_empty() || rest.contains('/') {
        return None;
    }
    Some(rest)
}

/// The request's `Origin` when it is a well-formed browser-extension origin,
/// ready to echo back in `Access-Control-Allow-Origin`.
fn pair_origin(request: &HttpRequest) -> Option<String> {
    valid_extension_origin(request.header("origin")).map(str::to_string)
}

/// `chrome-extension://<id>` or `moz-extension://<id>` with a non-empty id of
/// ASCII alphanumerics, `.`, `_` or `-` (no path, query or whitespace).
fn valid_extension_origin(origin: Option<&str>) -> Option<&str> {
    let origin = origin?;
    let id = origin
        .strip_prefix("chrome-extension://")
        .or_else(|| origin.strip_prefix("moz-extension://"))?;
    if id.is_empty() {
        return None;
    }
    if !id
        .bytes()
        .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'.' | b'_' | b'-'))
    {
        return None;
    }
    Some(origin)
}

/// Trim a caller-supplied display string to a bounded, control-free label.
fn sanitize_pair_field(value: Option<&str>) -> Option<String> {
    let value = value?;
    let cleaned: String = value
        .chars()
        .filter(|ch| !ch.is_control())
        .take(PAIR_FIELD_MAX_CHARS)
        .collect();
    let trimmed = cleaned.trim();
    if trimmed.is_empty() {
        None
    } else {
        Some(trimmed.to_string())
    }
}

/// The optional JSON body of `POST /pair`.
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct PairPayload {
    #[serde(default)]
    browser: Option<String>,
    #[serde(default)]
    extension_id: Option<String>,
    #[serde(default)]
    version: Option<String>,
}

/// The `202` body of `POST /pair`.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct PairAccepted {
    id: String,
    expires_in_ms: i64,
}

/// The cached extension release index, only the two store ids matter here.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ExtensionIndex {
    #[serde(default)]
    store_id: Option<String>,
    #[serde(default)]
    edge_store_id: Option<String>,
}

/// `<data dir>/runtime/browser-extension/extensions.json`, derived from the
/// moin data directory (`<data dir>/moin`) published at startup.
fn extensions_index_path() -> Option<PathBuf> {
    let moin_dir = crate::paths::CONFIG_DIR.get()?;
    let data_dir = moin_dir.parent()?;
    Some(
        data_dir
            .join("runtime")
            .join("browser-extension")
            .join("extensions.json"),
    )
}

/// Whether the origin is the published Chrome or Edge extension. Firefox is
/// always `false` because `moz-extension://` ids are random per profile.
fn verify_origin(origin: &str) -> bool {
    verify_origin_at(origin, extensions_index_path().as_deref())
}

fn verify_origin_at(origin: &str, index: Option<&Path>) -> bool {
    let Some(index) = index else {
        return false;
    };
    let Some(id) = origin.strip_prefix("chrome-extension://") else {
        return false;
    };
    let Ok(bytes) = std::fs::read(index) else {
        return false;
    };
    let Ok(info) = serde_json::from_slice::<ExtensionIndex>(&bytes) else {
        return false;
    };
    let matches = [info.store_id.as_deref(), info.edge_store_id.as_deref()]
        .into_iter()
        .flatten()
        .any(|candidate| !candidate.is_empty() && candidate == id);
    matches
}

fn handle_pair_options(request: &HttpRequest) -> Response {
    let origin = pair_origin(request);
    Response::empty(204).pair_cors(origin)
}

async fn handle_pair_create(request: &HttpRequest, sink: &dyn CaptureSink) -> Response {
    let Some(origin) = valid_extension_origin(request.header("origin")).map(str::to_string) else {
        return Response::error(403, "pairing is only available to browser extensions")
            .pair_cors(None);
    };
    let cors = Some(origin.clone());

    let payload: PairPayload = match serde_json::from_slice(&request.body) {
        Ok(payload) => payload,
        Err(_) => return Response::error(400, "the request body is not valid JSON").pair_cors(cors),
    };

    let settings = match sink.settings().await {
        Ok(settings) => settings,
        Err(error) => {
            log::warn!("The browser integration could not read its settings: {error}");
            return Response::error(500, "the download engine is unavailable").pair_cors(cors);
        }
    };
    // Never hand out an empty token.
    if settings.rpc_token.is_empty() {
        return Response::error(503, "the access token is not configured").pair_cors(cors);
    }

    let browser = sanitize_pair_field(payload.browser.as_deref())
        .unwrap_or_else(|| "unknown".to_string());
    let extension_id = sanitize_pair_field(payload.extension_id.as_deref()).unwrap_or_default();
    let version = sanitize_pair_field(payload.version.as_deref()).unwrap_or_default();

    let now = crate::models::now_ms();
    let created = {
        let mut map = pending_table()
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        prune_expired(&mut map, now);
        // A live, still-undecided request from the same origin is reused so a
        // retrying extension does not spam the user with dialogs.
        if let Some(existing) = map
            .values()
            .find(|entry| entry.decision.is_none() && entry.request.origin == origin)
        {
            Some((existing.request.id.clone(), None))
        } else if map.len() >= MAX_PENDING_PAIRS {
            None
        } else {
            let id = uuid::Uuid::new_v4().to_string();
            let request = PairRequest {
                id: id.clone(),
                origin: origin.clone(),
                browser,
                extension_id,
                version,
                verified: verify_origin(&origin),
            };
            map.insert(
                id.clone(),
                Pending {
                    request: request.clone(),
                    seq: PAIR_SEQ.fetch_add(1, Ordering::Relaxed),
                    expires_at: now + PAIR_TTL_MS,
                    decision: None,
                },
            );
            Some((id, Some(request)))
        }
    };

    match created {
        Some((id, request)) => {
            if let Some(request) = &request {
                sink.notify_pair_request(request);
            }
            Response::json(
                202,
                &PairAccepted {
                    id,
                    expires_in_ms: PAIR_TTL_MS,
                },
            )
            .pair_cors(cors)
        }
        None => Response::error(429, "too many pairing requests").pair_cors(cors),
    }
}

async fn handle_pair_status(
    id: &str,
    request: &HttpRequest,
    sink: &dyn CaptureSink,
) -> Response {
    let Some(origin) = valid_extension_origin(request.header("origin")).map(str::to_string) else {
        return Response::error(403, "pairing is only available to browser extensions")
            .pair_cors(None);
    };
    let cors = Some(origin.clone());

    let now = crate::models::now_ms();
    let found = {
        let mut map = pending_table()
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        prune_expired(&mut map, now);
        map.get(id)
            .map(|entry| (entry.request.origin.clone(), entry.decision))
    };

    let Some((owner, decision)) = found else {
        return Response::error(404, "unknown or expired pairing request").pair_cors(cors);
    };
    if owner != origin {
        return Response::error(403, "pairing request belongs to a different origin").pair_cors(cors);
    }

    match decision {
        None => Response::json(200, &serde_json::json!({ "status": "pending" })).pair_cors(cors),
        Some(false) => Response::json(200, &serde_json::json!({ "status": "denied" })).pair_cors(cors),
        Some(true) => {
            let settings = match sink.settings().await {
                Ok(settings) => settings,
                Err(error) => {
                    log::warn!("The browser integration could not read its settings: {error}");
                    return Response::error(500, "the download engine is unavailable").pair_cors(cors);
                }
            };
            if settings.rpc_token.is_empty() {
                return Response::error(503, "the access token is not configured").pair_cors(cors);
            }
            Response::json(
                200,
                &serde_json::json!({
                    "status": "approved",
                    "token": settings.rpc_token,
                    "port": settings.rpc_port,
                }),
            )
            .pair_cors(cors)
        }
    }
}

/// The `/ping` body. Unauthenticated on purpose: it lets the extension's options
/// page confirm the app is running before a token has been entered, and it
/// reveals nothing but the name and the version.
#[derive(Serialize)]
struct Ping {
    app: &'static str,
    version: &'static str,
}

// A successful probe also counts, even though its empty payload returns 400.
static LAST_AUTHENTICATED: AtomicI64 = AtomicI64::new(0);

pub fn last_authenticated_ms() -> Option<i64> {
    let ms = LAST_AUTHENTICATED.load(Ordering::Relaxed);
    (ms > 0).then_some(ms)
}

async fn handle_add(request: &HttpRequest, sink: &dyn CaptureSink) -> Response {
    let settings = match sink.settings().await {
        Ok(settings) => settings,
        Err(error) => {
            log::warn!("The browser integration could not read its settings: {error}");
            return Response::error(500, "the download engine is unavailable");
        }
    };

    // Token first. The extension probes `/add` with `{}` and reads 401 as "wrong
    // token" but 400 as "paired, just no URL" — checking the body first would
    // make every probe look like a bad token.
    if !authorize(request.header("authorization"), &settings.rpc_token) {
        return Response::error(401, "bad or missing token");
    }

    LAST_AUTHENTICATED.store(crate::models::now_ms(), Ordering::Relaxed);

    let payload: AddPayload = match serde_json::from_slice(&request.body) {
        Ok(payload) => payload,
        Err(_) => return Response::error(400, "the request body is not valid JSON"),
    };

    let url = payload.url.trim().to_string();
    if url.is_empty() {
        return Response::error(400, "the request has no url");
    }
    // No torrent engine in this build, and a browser-only `blob:` / `file:` URL
    // cannot be fetched by anything but that browser.
    if !is_supported_url(&url) {
        return Response::error(400, "only http(s) links are supported");
    }

    let payload = AddPayload {
        url,
        // An empty string is the extension's way of saying "no preference".
        category: payload
            .category
            .filter(|value| !value.trim().is_empty()),
        filename: payload
            .filename
            .filter(|value| !value.trim().is_empty()),
        headers: payload.headers,
    };
    let url = payload.url.clone();

    match sink.capture(payload).await {
        Ok(task) => {
            log::info!("The browser integration queued {}.", redact(&url));
            Response::json(200, &task)
        }
        Err(error) => {
            // The message goes to the extension verbatim; only the code is
            // logged, because the message can quote the URL back.
            log::warn!(
                "The browser integration rejected {} ({:?}).",
                redact(&url),
                error.code
            );
            Response::error(400, &error.message)
        }
    }
}

/// Whether the `Authorization` header carries the configured token.
///
/// An empty configured token never matches: a mis-seeded token must not turn the
/// endpoint into an open door.
fn authorize(presented: Option<&str>, token: &str) -> bool {
    if token.is_empty() {
        return false;
    }
    match presented.and_then(|value| value.strip_prefix("Bearer ")) {
        Some(value) => value == token,
        None => false,
    }
}

/// Only `http` and `https` can be handed to the HTTP engine. `magnet:`, `file:`,
/// `blob:` and friends have no backend behind them.
fn is_supported_url(url: &str) -> bool {
    let trimmed = url.trim().as_bytes();
    let scheme_len = if starts_with_ignore_case(trimmed, b"https://") {
        8
    } else if starts_with_ignore_case(trimmed, b"http://") {
        7
    } else {
        return false;
    };
    // A bare `http://` has no host to connect to.
    trimmed.len() > scheme_len
}

fn starts_with_ignore_case(value: &[u8], prefix: &[u8]) -> bool {
    value.len() >= prefix.len() && value[..prefix.len()].eq_ignore_ascii_case(prefix)
}

/// `host/path` for a log line: scheme, credentials, query string and fragment
/// all dropped, so a token passed in `?token=…` never reaches a log file.
fn redact(url: &str) -> String {
    let trimmed = url.trim();
    let after_scheme = match trimmed.find("://") {
        Some(index) => &trimmed[index + 3..],
        None => trimmed,
    };
    let split = after_scheme
        .find(|character| character == '/' || character == '?' || character == '#')
        .unwrap_or(after_scheme.len());
    let (authority, tail) = after_scheme.split_at(split);
    let host = authority.rsplit('@').next().unwrap_or(authority);
    let end = tail
        .find(|character| character == '?' || character == '#')
        .unwrap_or(tail.len());
    format!("{host}{}", &tail[..end])
}

#[cfg(test)]
mod tests {
    use std::sync::Mutex;

    use super::*;
    use crate::models::{TaskKind, TaskStatus};

    #[test]
    fn parses_a_post_with_headers_and_a_body() {
        let raw = b"POST /add HTTP/1.1\r\nHost: 127.0.0.1\r\nAuthorization: Bearer abc\r\nContent-Length: 2\r\n\r\n{}";
        let request = parse_request(raw).expect("a well-formed request");
        assert_eq!(request.method, "POST");
        assert_eq!(request.path, "/add");
        assert_eq!(request.header("authorization"), Some("Bearer abc"));
        assert_eq!(request.body, b"{}");
    }

    #[test]
    fn keeps_header_names_case_insensitive() {
        let raw = b"GET /ping HTTP/1.1\r\nContent-Type: application/json\r\n\r\n";
        let request = parse_request(raw).expect("a well-formed request");
        assert_eq!(request.header("content-type"), Some("application/json"));
    }

    #[test]
    fn a_missing_content_length_means_an_empty_body() {
        let raw = b"GET /ping HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n";
        assert!(parse_request(raw).expect("a well-formed request").body.is_empty());
    }

    #[test]
    fn drops_the_query_string_from_the_path() {
        let raw = b"GET /ping?probe=1 HTTP/1.1\r\n\r\n";
        assert_eq!(parse_request(raw).expect("a well-formed request").path, "/ping");
    }

    #[test]
    fn a_body_over_one_mebibyte_is_refused() {
        let raw = format!("POST /add HTTP/1.1\r\nContent-Length: {}\r\n\r\n", MAX_BODY + 1);
        assert_eq!(
            parse_request(raw.as_bytes()).unwrap_err(),
            RequestError::TooLarge
        );
    }

    #[test]
    fn a_truncated_body_asks_for_more_bytes() {
        let raw = b"POST /add HTTP/1.1\r\nContent-Length: 10\r\n\r\n{}";
        assert_eq!(
            parse_request(raw).unwrap_err(),
            RequestError::Incomplete
        );
    }

    #[test]
    fn rejects_anything_but_http_1_1() {
        let raw = b"GET /ping HTTP/1.0\r\n\r\n";
        assert_eq!(
            parse_request(raw).unwrap_err(),
            RequestError::UnsupportedVersion
        );
    }

    #[test]
    fn an_empty_token_never_authorizes() {
        assert!(!authorize(Some("Bearer anything"), ""));
        assert!(!authorize(None, ""));
    }

    #[test]
    fn a_wrong_or_missing_token_is_rejected() {
        assert!(!authorize(None, "secret"));
        assert!(!authorize(Some("Bearer other"), "secret"));
        assert!(!authorize(Some("secret"), "secret"));
        assert!(!authorize(Some("Bearer "), "secret"));
    }

    #[test]
    fn the_matching_token_authorizes() {
        assert!(authorize(Some("Bearer secret"), "secret"));
    }

    #[test]
    fn accepts_http_and_https_only() {
        assert!(is_supported_url("https://example.com/a.zip"));
        assert!(is_supported_url("http://example.com"));
        assert!(is_supported_url("HTTPS://EXAMPLE.COM/a.zip"));
        assert!(is_supported_url("  https://example.com/a.zip  "));
        assert!(!is_supported_url("magnet:?xt=urn:btih:abc"));
        assert!(!is_supported_url("file:///C:/a.zip"));
        assert!(!is_supported_url("blob:https://example.com/abc"));
        assert!(!is_supported_url("https://"));
        assert!(!is_supported_url(""));
        assert!(!is_supported_url("   "));
    }

    #[test]
    fn redaction_keeps_host_and_path_only() {
        assert_eq!(
            redact("https://example.com/files/a.zip?token=s3cret#frag"),
            "example.com/files/a.zip"
        );
        assert_eq!(redact("https://user:pass@example.com/a.zip"), "example.com/a.zip");
        assert_eq!(redact("https://example.com?x=1"), "example.com");
    }

    struct StubSink {
        settings: Mutex<Settings>,
        captured: Mutex<Vec<String>>,
        pairs: Mutex<Vec<PairRequest>>,
    }

    impl StubSink {
        fn new(settings: Settings) -> Self {
            Self {
                settings: Mutex::new(settings),
                captured: Mutex::new(Vec::new()),
                pairs: Mutex::new(Vec::new()),
            }
        }

        fn set_settings(&self, settings: Settings) {
            if let Ok(mut current) = self.settings.lock() {
                *current = settings;
            }
        }

        fn pairs(&self) -> Vec<PairRequest> {
            self.pairs
                .lock()
                .map(|list| list.clone())
                .unwrap_or_default()
        }
    }

    #[async_trait::async_trait]
    impl CaptureSink for StubSink {
        async fn settings(&self) -> MoinResult<Settings> {
            Ok(self
                .settings
                .lock()
                .map(|settings| settings.clone())
                .unwrap_or_default())
        }

        fn fallback_dir(&self) -> PathBuf {
            PathBuf::from("downloads")
        }

        async fn capture(&self, payload: AddPayload) -> MoinResult<Task> {
            if let Ok(mut captured) = self.captured.lock() {
                captured.push(payload.url.clone());
            }
            Ok(stub_task(&payload.url))
        }

        fn notify_pair_request(&self, request: &PairRequest) {
            if let Ok(mut pairs) = self.pairs.lock() {
                pairs.push(request.clone());
            }
        }
    }

    /// Serializes the pairing tests: they share the process-wide pending table.
    static PAIR_TESTS: Mutex<()> = Mutex::new(());

    fn pair_guard() -> std::sync::MutexGuard<'static, ()> {
        let guard = PAIR_TESTS.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        reset_pending_for_test();
        guard
    }

    fn test_settings() -> Settings {
        Settings {
            rpc_token: "test-token".to_string(),
            rpc_port: 47653,
            ..Default::default()
        }
    }

    fn pair_request(
        method: &str,
        path: &str,
        origin: Option<&str>,
        body: &str,
    ) -> HttpRequest {
        let mut headers = BTreeMap::new();
        if let Some(origin) = origin {
            headers.insert("origin".to_string(), origin.to_string());
        }
        HttpRequest {
            method: method.to_string(),
            path: path.to_string(),
            headers,
            body: body.as_bytes().to_vec(),
        }
    }

    fn encoded(response: Response) -> String {
        String::from_utf8(response.encode()).expect("a UTF-8 HTTP response")
    }

    fn body_json(response: &Response) -> serde_json::Value {
        serde_json::from_slice(&response.body).expect("a JSON response body")
    }

    fn stub_task(url: &str) -> Task {
        Task {
            id: "task-1".to_string(),
            kind: TaskKind::Http,
            url: url.to_string(),
            filename: "a.zip".to_string(),
            dest: "downloads/a.zip".to_string(),
            status: TaskStatus::Queued,
            total: None,
            received: 0,
            error: None,
            created_at: 0,
            updated_at: 0,
            completed_at: None,
            active_ms: 0,
            backend: Some("embedded".to_string()),
            category: None,
            final_dir: None,
            headers: BTreeMap::new(),
        }
    }

    /// Drives the real listener over a real socket. Ignored by default because
    /// it binds a port; run with `cargo test -p moin-core -- --ignored`.
    #[tokio::test]
    #[ignore = "binds a loopback port"]
    async fn serves_ping_and_add_over_loopback() {
        publish_bound(None);
        let mut settings = Settings::default();
        // Port 0 lets the OS pick a free one; `bound_address` reports the real
        // port, which is exactly what the settings page shows.
        settings.rpc_port = 0;
        settings.rpc_token = "test-token".to_string();
        let sink: Arc<dyn CaptureSink> = Arc::new(StubSink::new(settings));

        let (sender, receiver) = watch::channel(false);
        let server = tokio::spawn(serve_sink(sink, receiver));
        let address = loop {
            if let Some(address) = bound_address() {
                break address;
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
        };
        let base = format!("http://{address}");
        let client = reqwest::Client::new();

        let ping = client
            .get(format!("{base}/ping"))
            .send()
            .await
            .expect("a ping response");
        assert_eq!(ping.status(), 200);
        assert_eq!(
            ping.headers()
                .get("access-control-allow-origin")
                .and_then(|value| value.to_str().ok()),
            Some("*")
        );
        let body: serde_json::Value = ping.json().await.expect("a ping body");
        assert_eq!(body["app"], APP_NAME);
        assert!(body["version"].as_str().is_some_and(|value| !value.is_empty()));

        let preflight = client
            .request(reqwest::Method::OPTIONS, format!("{base}/add"))
            .send()
            .await
            .expect("a preflight response");
        assert_eq!(preflight.status(), 204);

        let anonymous = client
            .post(format!("{base}/add"))
            .body("{}")
            .send()
            .await
            .expect("an unauthorized response");
        assert_eq!(anonymous.status(), 401);

        // The extension's connection probe: paired, but no URL.
        let unpaired = client
            .post(format!("{base}/add"))
            .bearer_auth("test-token")
            .body("{}")
            .send()
            .await
            .expect("a probe response");
        assert_eq!(unpaired.status(), 400);
        let body: serde_json::Value = unpaired.json().await.expect("an error body");
        assert!(body["error"].is_string());

        let magnet = client
            .post(format!("{base}/add"))
            .bearer_auth("test-token")
            .json(&serde_json::json!({ "url": "magnet:?xt=urn:btih:abc" }))
            .send()
            .await
            .expect("a magnet response");
        assert_eq!(magnet.status(), 400);

        let accepted = client
            .post(format!("{base}/add"))
            .bearer_auth("test-token")
            .json(&serde_json::json!({
                "url": "https://example.com/a.zip",
                "filename": "a.zip",
                "headers": { "Referer": "https://example.com" }
            }))
            .send()
            .await
            .expect("an add response");
        assert_eq!(accepted.status(), 200);
        let task: serde_json::Value = accepted.json().await.expect("a task body");
        assert_eq!(task["id"], "task-1");
        assert_eq!(task["url"], "https://example.com/a.zip");

        let unknown = client
            .get(format!("{base}/nope"))
            .send()
            .await
            .expect("a 404 response");
        assert_eq!(unknown.status(), 404);

        let _ = sender.send(true);
        server.await.expect("the listener task");
        assert!(bound_address().is_none());
    }

    #[test]
    fn accepts_only_extension_origins() {
        assert_eq!(
            valid_extension_origin(Some("chrome-extension://abcdefghijklmnopabcdefghijklmnop")),
            Some("chrome-extension://abcdefghijklmnopabcdefghijklmnop")
        );
        assert_eq!(
            valid_extension_origin(Some("moz-extension://1234-abcd_ef.gh")),
            Some("moz-extension://1234-abcd_ef.gh")
        );
        for invalid in [
            None,
            Some(""),
            Some("null"),
            Some("http://example.com"),
            Some("https://example.com"),
            Some("chrome-extension://"),
            Some("moz-extension://"),
            Some("chrome-extension://abc/def"),
            Some("chrome-extension://abc?x=1"),
            Some("chrome-extension://abc def"),
            Some("chrome-extension://abc\r\nX: y"),
            Some("extension://abc"),
            Some("CHROME-EXTENSION://abc"),
        ] {
            assert_eq!(valid_extension_origin(invalid), None, "{invalid:?}");
        }
    }

    #[test]
    fn pair_origin_must_be_an_extension_and_never_gets_wildcard_cors() {
        let _guard = pair_guard();
        let sink = StubSink::new(test_settings());
        let runtime = tokio::runtime::Builder::new_current_thread()
            .build()
            .expect("a test runtime");

        for origin in [None, Some("http://evil.test"), Some("null")] {
            let response = runtime.block_on(dispatch(
                &pair_request("POST", "/pair", origin, "{}"),
                &sink,
            ));
            assert_eq!(response.status, 403);
            assert_eq!(
                body_json(&response)["error"],
                "pairing is only available to browser extensions"
            );
            let text = encoded(response);
            assert!(!text.contains("Access-Control-Allow-Origin"), "{text}");
            assert!(!text.contains("Access-Control-Allow-Origin: *"), "{text}");
            assert!(text.contains("Vary: Origin"), "{text}");
        }
        assert!(sink.pairs().is_empty());
    }

    #[test]
    fn pair_accepts_valid_origin_and_emits_sanitized_request() {
        let _guard = pair_guard();
        let sink = StubSink::new(test_settings());
        let runtime = tokio::runtime::Builder::new_current_thread()
            .build()
            .expect("a test runtime");
        let origin = "chrome-extension://abcdefghijklmnopabcdefghijklmnop";
        let long_version = format!("{}\u{7}", "v".repeat(80));

        let response = runtime.block_on(dispatch(
            &pair_request(
                "POST",
                "/pair",
                Some(origin),
                &serde_json::json!({
                    "browser": "chrome\u{1}",
                    "extensionId": "abcdefghijklmnopabcdefghijklmnop",
                    "version": long_version,
                })
                .to_string(),
            ),
            &sink,
        ));

        assert_eq!(response.status, 202);
        let body = body_json(&response);
        let id = body["id"].as_str().expect("an id").to_string();
        assert!(uuid::Uuid::parse_str(&id).is_ok(), "not a UUID: {id}");
        assert_eq!(body["expiresInMs"], 90000);
        let text = encoded(response);
        assert!(
            text.contains(&format!("Access-Control-Allow-Origin: {origin}\r\n")),
            "{text}"
        );
        assert!(text.contains("Vary: Origin"), "{text}");
        assert!(!text.contains("Access-Control-Allow-Origin: *"), "{text}");

        let emitted = sink.pairs();
        assert_eq!(emitted.len(), 1);
        assert_eq!(emitted[0].id, id);
        assert_eq!(emitted[0].origin, origin);
        assert_eq!(emitted[0].browser, "chrome");
        assert_eq!(emitted[0].extension_id, "abcdefghijklmnopabcdefghijklmnop");
        assert_eq!(emitted[0].version.chars().count(), 64);
        assert!(!emitted[0].version.contains('\u{7}'));
        assert!(!emitted[0].verified);

        // Missing browser falls back to "unknown".
        let other = "moz-extension://other-id";
        let response = runtime.block_on(dispatch(
            &pair_request("POST", "/pair", Some(other), "{}"),
            &sink,
        ));
        assert_eq!(response.status, 202);
        let emitted = sink.pairs();
        assert_eq!(emitted.len(), 2);
        assert_eq!(emitted[1].browser, "unknown");
        assert_eq!(emitted[1].extension_id, "");
        assert_eq!(emitted[1].version, "");
        assert!(!emitted[1].verified);
    }

    #[test]
    fn pair_rejects_malformed_json_and_empty_token() {
        let _guard = pair_guard();
        let runtime = tokio::runtime::Builder::new_current_thread()
            .build()
            .expect("a test runtime");
        let origin = "chrome-extension://abcdefghijklmnopabcdefghijklmnop";
        let sink = StubSink::new(test_settings());

        let response = runtime.block_on(dispatch(
            &pair_request("POST", "/pair", Some(origin), "{not json"),
            &sink,
        ));
        assert_eq!(response.status, 400);
        assert!(sink.pairs().is_empty());

        let empty_token = StubSink::new(Settings {
            rpc_token: String::new(),
            ..test_settings()
        });
        let response = runtime.block_on(dispatch(
            &pair_request("POST", "/pair", Some(origin), "{}"),
            &empty_token,
        ));
        assert_eq!(response.status, 503);
        assert_eq!(
            body_json(&response)["error"],
            "the access token is not configured"
        );
        assert!(empty_token.pairs().is_empty());
        assert!(!encoded(response).contains("Access-Control-Allow-Origin: *"));
    }

    #[test]
    fn pair_dedupes_same_origin_and_separates_different_origins() {
        let _guard = pair_guard();
        let sink = StubSink::new(test_settings());
        let runtime = tokio::runtime::Builder::new_current_thread()
            .build()
            .expect("a test runtime");
        let origin = "chrome-extension://abcdefghijklmnopabcdefghijklmnop";
        let other = "chrome-extension://ponmlkjihgfedcbaponmlkjihgfedcba";

        let first = runtime.block_on(dispatch(
            &pair_request("POST", "/pair", Some(origin), "{}"),
            &sink,
        ));
        let second = runtime.block_on(dispatch(
            &pair_request("POST", "/pair", Some(origin), "{}"),
            &sink,
        ));
        assert_eq!(first.status, 202);
        assert_eq!(second.status, 202);
        let first_id = body_json(&first)["id"].as_str().unwrap().to_string();
        let second_id = body_json(&second)["id"].as_str().unwrap().to_string();
        assert_eq!(first_id, second_id);
        assert_eq!(sink.pairs().len(), 1);

        let third = runtime.block_on(dispatch(
            &pair_request("POST", "/pair", Some(other), "{}"),
            &sink,
        ));
        let third_id = body_json(&third)["id"].as_str().unwrap().to_string();
        assert_ne!(third_id, first_id);
        assert_eq!(sink.pairs().len(), 2);
    }

    #[test]
    fn pair_poll_reports_pending_approved_denied_and_errors() {
        let _guard = pair_guard();
        let sink = StubSink::new(test_settings());
        let runtime = tokio::runtime::Builder::new_current_thread()
            .build()
            .expect("a test runtime");
        let origin = "chrome-extension://abcdefghijklmnopabcdefghijklmnop";
        let other = "chrome-extension://ponmlkjihgfedcbaponmlkjihgfedcba";

        let created = runtime.block_on(dispatch(
            &pair_request("POST", "/pair", Some(origin), "{}"),
            &sink,
        ));
        let id = body_json(&created)["id"].as_str().unwrap().to_string();

        // Pending.
        let pending = runtime.block_on(dispatch(
            &pair_request("GET", &format!("/pair/{id}"), Some(origin), ""),
            &sink,
        ));
        assert_eq!(pending.status, 200);
        assert_eq!(body_json(&pending)["status"], "pending");

        // Approved with token and port read fresh at request time.
        let mut updated = test_settings();
        updated.rpc_token = "fresh-token".to_string();
        updated.rpc_port = 51234;
        sink.set_settings(updated);
        decide_pair(&id, true).expect("approve");
        // Deciding twice is an idempotent no-op.
        decide_pair(&id, true).expect("approve again");
        let approved = runtime.block_on(dispatch(
            &pair_request("GET", &format!("/pair/{id}"), Some(origin), ""),
            &sink,
        ));
        assert_eq!(approved.status, 200);
        let body = body_json(&approved);
        assert_eq!(body["status"], "approved");
        assert_eq!(body["token"], "fresh-token");
        assert_eq!(body["port"], 51234);
        let text = encoded(approved);
        assert!(
            text.contains(&format!("Access-Control-Allow-Origin: {origin}\r\n")),
            "{text}"
        );
        assert!(!text.contains("Access-Control-Allow-Origin: *"), "{text}");

        // Still readable on a repeated poll within the TTL.
        let again = runtime.block_on(dispatch(
            &pair_request("GET", &format!("/pair/{id}"), Some(origin), ""),
            &sink,
        ));
        assert_eq!(body_json(&again)["status"], "approved");

        // Wrong origin is refused, an unknown id is 404.
        let wrong = runtime.block_on(dispatch(
            &pair_request("GET", &format!("/pair/{id}"), Some(other), ""),
            &sink,
        ));
        assert_eq!(wrong.status, 403);
        let unknown = runtime.block_on(dispatch(
            &pair_request("GET", "/pair/00000000-0000-4000-8000-000000000000", Some(origin), ""),
            &sink,
        ));
        assert_eq!(unknown.status, 404);
        assert_eq!(
            body_json(&unknown)["error"],
            "unknown or expired pairing request"
        );

        // Denied.
        let denied_origin = "moz-extension://denied-request";
        let created = runtime.block_on(dispatch(
            &pair_request("POST", "/pair", Some(denied_origin), "{}"),
            &sink,
        ));
        let denied_id = body_json(&created)["id"].as_str().unwrap().to_string();
        decide_pair(&denied_id, false).expect("deny");
        let denied = runtime.block_on(dispatch(
            &pair_request("GET", &format!("/pair/{denied_id}"), Some(denied_origin), ""),
            &sink,
        ));
        assert_eq!(denied.status, 200);
        assert_eq!(body_json(&denied)["status"], "denied");

        // Expired entries disappear from both poll and decision.
        expire_pair_for_test(&id);
        let expired = runtime.block_on(dispatch(
            &pair_request("GET", &format!("/pair/{id}"), Some(origin), ""),
            &sink,
        ));
        assert_eq!(expired.status, 404);
        assert!(decide_pair(&id, true).is_err());
    }

    #[test]
    fn pair_caps_live_requests_and_evicts_expired() {
        let _guard = pair_guard();
        let sink = StubSink::new(test_settings());
        let runtime = tokio::runtime::Builder::new_current_thread()
            .build()
            .expect("a test runtime");

        let mut ids = Vec::new();
        for index in 0..MAX_PENDING_PAIRS {
            let origin = format!("chrome-extension://origin-{index}");
            let response = runtime.block_on(dispatch(
                &pair_request("POST", "/pair", Some(&origin), "{}"),
                &sink,
            ));
            assert_eq!(response.status, 202, "request {index}");
            ids.push(body_json(&response)["id"].as_str().unwrap().to_string());
        }
        let overflow = runtime.block_on(dispatch(
            &pair_request("POST", "/pair", Some("chrome-extension://origin-overflow"), "{}"),
            &sink,
        ));
        assert_eq!(overflow.status, 429);
        assert_eq!(body_json(&overflow)["error"], "too many pairing requests");

        expire_pair_for_test(&ids[0]);
        let after_expiry = runtime.block_on(dispatch(
            &pair_request("POST", "/pair", Some("chrome-extension://origin-overflow"), "{}"),
            &sink,
        ));
        assert_eq!(after_expiry.status, 202);
    }

    #[test]
    fn pending_pairs_lists_only_live_undecided_requests() {
        let _guard = pair_guard();
        let sink = StubSink::new(test_settings());
        let runtime = tokio::runtime::Builder::new_current_thread()
            .build()
            .expect("a test runtime");

        let first = runtime.block_on(dispatch(
            &pair_request("POST", "/pair", Some("chrome-extension://first"), "{}"),
            &sink,
        ));
        let first_id = body_json(&first)["id"].as_str().unwrap().to_string();
        let second = runtime.block_on(dispatch(
            &pair_request("POST", "/pair", Some("chrome-extension://second"), "{}"),
            &sink,
        ));
        let second_id = body_json(&second)["id"].as_str().unwrap().to_string();

        let listed = pending_pairs();
        assert_eq!(
            listed.iter().map(|request| request.id.clone()).collect::<Vec<_>>(),
            vec![first_id.clone(), second_id.clone()]
        );
        // The payload is the same camelCase shape the event carries.
        let value = serde_json::to_value(&listed[0]).unwrap();
        for field in ["id", "origin", "browser", "extensionId", "version", "verified"] {
            assert!(value.get(field).is_some(), "missing {field}");
        }

        decide_pair(&first_id, false).unwrap();
        expire_pair_for_test(&second_id);
        assert!(pending_pairs().is_empty());
    }

    #[test]
    fn pair_methods_options_and_cors_keep_existing_routes_intact() {
        let _guard = pair_guard();
        let sink = StubSink::new(test_settings());
        let runtime = tokio::runtime::Builder::new_current_thread()
            .build()
            .expect("a test runtime");
        let origin = "chrome-extension://abcdefghijklmnopabcdefghijklmnop";

        // Existing routes keep the wildcard CORS they always had.
        let ping = runtime.block_on(dispatch(&pair_request("GET", "/ping", None, ""), &sink));
        assert_eq!(ping.status, 200);
        assert!(encoded(ping).contains("Access-Control-Allow-Origin: *\r\n"));

        let mut add = pair_request("POST", "/add", None, "{}");
        add.headers.insert("authorization".to_string(), "Bearer test-token".to_string());
        let add = runtime.block_on(dispatch(&add, &sink));
        assert_eq!(add.status, 400);
        assert!(encoded(add).contains("Access-Control-Allow-Origin: *\r\n"));

        // Pair routing.
        let get_pair = runtime.block_on(dispatch(
            &pair_request("GET", "/pair", Some(origin), ""),
            &sink,
        ));
        assert_eq!(get_pair.status, 405);
        assert!(!encoded(get_pair).contains("Access-Control-Allow-Origin: *"));

        let post_id = runtime.block_on(dispatch(
            &pair_request("POST", "/pair/some-id", Some(origin), "{}"),
            &sink,
        ));
        assert_eq!(post_id.status, 404);
        assert!(!encoded(post_id).contains("Access-Control-Allow-Origin: *"));

        for path in ["/pair/", "/pair/a/b", "/pair/a?x=1"] {
            let response = runtime.block_on(dispatch(
                &pair_request("GET", path, Some(origin), ""),
                &sink,
            ));
            assert_eq!(response.status, 404, "{path}");
            assert!(!encoded(response).contains("Access-Control-Allow-Origin: *"));
        }

        // Preflight on /pair echoes a valid origin, omits it otherwise.
        let preflight = runtime.block_on(dispatch(
            &pair_request("OPTIONS", "/pair", Some(origin), ""),
            &sink,
        ));
        assert_eq!(preflight.status, 204);
        let text = encoded(preflight);
        assert!(text.contains(&format!("Access-Control-Allow-Origin: {origin}\r\n")));
        assert!(text.contains("Vary: Origin\r\n"));
        assert!(text.contains("Access-Control-Allow-Headers: Content-Type\r\n"));
        assert!(text.contains("Access-Control-Allow-Methods: GET, POST, OPTIONS\r\n"));

        let bad_preflight = runtime.block_on(dispatch(
            &pair_request("OPTIONS", "/pair/abc", Some("https://evil.test"), ""),
            &sink,
        ));
        assert_eq!(bad_preflight.status, 204);
        assert!(!encoded(bad_preflight).contains("Access-Control-Allow-Origin"));

        let legacy_preflight =
            runtime.block_on(dispatch(&pair_request("OPTIONS", "/ping", None, ""), &sink));
        assert_eq!(legacy_preflight.status, 204);
        assert!(encoded(legacy_preflight).contains("Access-Control-Allow-Origin: *\r\n"));
    }

    #[test]
    fn verified_origin_matches_cached_store_ids_only_for_chrome() {
        let dir = tempfile::tempdir().unwrap();
        let index = dir.path().join("extensions.json");
        let store = "a".repeat(32);
        let edge = "b".repeat(32);
        std::fs::write(
            &index,
            serde_json::json!({ "storeId": store, "edgeStoreId": edge }).to_string(),
        )
        .unwrap();

        assert!(verify_origin_at(&format!("chrome-extension://{store}"), Some(&index)));
        assert!(verify_origin_at(&format!("chrome-extension://{edge}"), Some(&index)));
        assert!(!verify_origin_at("chrome-extension://cccc", Some(&index)));
        assert!(!verify_origin_at(&format!("moz-extension://{store}"), Some(&index)));
        assert!(!verify_origin_at(&format!("chrome-extension://{store}"), None));

        let missing = dir.path().join("missing.json");
        assert!(!verify_origin_at(&format!("chrome-extension://{store}"), Some(&missing)));

        std::fs::write(&index, "not json").unwrap();
        assert!(!verify_origin_at(&format!("chrome-extension://{store}"), Some(&index)));
    }
}
