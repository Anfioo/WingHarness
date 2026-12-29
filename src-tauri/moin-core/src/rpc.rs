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
//! - `POST /pair` with a browser-extension `Origin` → `200 { "token": "...", "port": 47653 }`
//!   when the app recorded an installation launch for that browser family within
//!   the last 10 minutes, `403` for a non-extension origin or a normal install
//!   with no active launch window, `503` when the app has no configured token.
//!   Chromium origins must also match the published Chrome/Edge store id. No
//!   polling or UI confirmation is involved: the extension saves the token it
//!   receives immediately. The Settings page shows the window's remaining time;
//!   a successful exchange, or any authenticated request such as the extension's
//!   connection test, marks it paired and ends the countdown.
//!
//! The HTTP layer is hand-written on `tokio::net` on purpose: one request per
//! connection, no keep-alive, no dependency on `hyper` / `axum`.

use std::collections::BTreeMap;
use std::net::SocketAddr;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicI64, Ordering};
use std::sync::{Arc, Mutex, OnceLock, RwLock};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::watch;

use crate::error::MoinResult;
use crate::models::{InstallGrantStatus, Settings, Task};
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

/// How long an installation launched from Settings keeps pairing allowed.
const INSTALL_GRANT_TTL: Duration = Duration::from_secs(10 * 60);

/// One installation launch recorded by the Settings window. `paired` flips on
/// the first successful exchange or authenticated request, so the same launch
/// can never authorize a second exchange and the Settings page can show that
/// pairing is complete.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct InstallGrant {
    family: &'static str,
    expires_at: u64,
    paired: bool,
}

static INSTALL_GRANT: OnceLock<Mutex<Option<InstallGrant>>> = OnceLock::new();

fn grant_slot() -> &'static Mutex<Option<InstallGrant>> {
    INSTALL_GRANT.get_or_init(|| Mutex::new(None))
}

/// Record that the user just launched an extension install from Settings.
/// Only the browser family and an expiry are kept — no token is written to disk
/// or handed to the extension here.
pub fn grant_install(family: &str) -> Result<(), String> {
    let family = match family {
        // Edge's extension origin is also `chrome-extension://`; the published
        // store id distinguishes it from Chrome during pairing.
        "chrome" | "edge" => "chrome",
        "firefox" => "firefox",
        _ => return Err("Unknown browser family".into()),
    };
    let now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_err(|error| error.to_string())?
        .as_secs();
    let mut slot = grant_slot()
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    *slot = Some(InstallGrant {
        family,
        expires_at: now + INSTALL_GRANT_TTL.as_secs(),
        paired: false,
    });
    Ok(())
}

#[cfg(test)]
fn set_grant_for_test(family: Option<&'static str>, expires_at: u64) {
    let mut slot = grant_slot()
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    *slot = family.map(|family| InstallGrant {
        family,
        expires_at,
        paired: false,
    });
}

fn epoch_secs() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|value| value.as_secs())
        .unwrap_or(0)
}

/// Consume a matching, unexpired installation launch. The grant stays in the
/// slot with `paired` set so the Settings page can show the result and a
/// second exchange is always refused.
fn take_install_grant(family: &str) -> bool {
    let now = epoch_secs();
    let mut slot = grant_slot()
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    let Some(grant) = slot.as_mut() else {
        return false;
    };
    if grant.paired || grant.family != family || now >= grant.expires_at {
        return false;
    }
    grant.paired = true;
    true
}

/// Drop the installation launch after an exchange failed to deliver a token.
fn clear_install_grant() {
    let mut slot = grant_slot()
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    *slot = None;
}

/// An authenticated request during the installation window — the extension's
/// connection test is enough — proves pairing succeeded and ends the countdown.
fn complete_install_grant() {
    let mut slot = grant_slot()
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    if let Some(grant) = slot.as_mut() {
        grant.paired = true;
    }
}

/// The current installation window for the Settings page, if one was opened
/// during this session. Expiry is left to the reader: an expired window stays
/// visible as not paired so the page can say it ran out.
pub fn install_grant_status() -> Option<InstallGrantStatus> {
    let slot = grant_slot()
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    let grant = (*slot)?;
    Some(InstallGrantStatus {
        expires_at_ms: grant.expires_at.saturating_mul(1000) as i64,
        paired: grant.paired,
    })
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
            log::warn!("The browser integration could not read its settings: {error}");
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
            .add_http(
                payload.url,
                dir,
                category,
                payload.headers,
                payload.filename,
            )
            .await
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
    let version = fields.next().ok_or(RequestError::Malformed(
        "the request line has no HTTP version",
    ))?;
    if fields.next().is_some() {
        return Err(RequestError::Malformed("the request line has extra fields"));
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
/// `Some(origin)` when `/pair` echoes a validated extension origin, and `None`
/// when `/pair` must omit `Access-Control-Allow-Origin` entirely (a wildcard
/// there would let any web page read the token).
struct Response {
    status: u16,
    body: Vec<u8>,
    cors_origin: Option<String>,
    /// `/pair` responses use the narrower allow-list and add `Vary: Origin`.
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

    /// Mark a response as belonging to `/pair`. `origin` is the validated
    /// extension origin to echo, or `None` to omit the header.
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
    // `/pair` echoes a validated extension origin instead of `*`; everything
    // else keeps the wildcard it always had.
    if method == "OPTIONS" {
        if path == "/pair" {
            return handle_pair_options(request);
        }
        return Response::empty(204);
    }

    if path == "/pair" {
        let cors = pair_origin(request);
        return match method {
            "POST" => handle_pair(cors.as_deref(), sink).await,
            _ => Response::error(405, "method not allowed").pair_cors(cors),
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

/// Whether the origin is one of the published Chrome or Edge extension ids.
/// Firefox ids are random per profile, so Firefox relies on the 10-minute
/// installation grant alone.
fn verify_chromium_origin(origin: &str) -> bool {
    verify_chromium_origin_at(origin, extensions_index_path().as_deref())
}

fn verify_chromium_origin_at(origin: &str, index: Option<&Path>) -> bool {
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

/// Exchange a fresh Settings-initiated install launch for the app's token.
///
/// The grant is consumed before the token is read: a normal install (no grant)
/// never learns whether a token is configured, and gets no dialog to click.
async fn handle_pair(origin: Option<&str>, sink: &dyn CaptureSink) -> Response {
    let Some(origin) = origin else {
        return Response::error(403, "pairing is only available to browser extensions")
            .pair_cors(None);
    };
    let cors = Some(origin.to_string());
    let family = if origin.starts_with("moz-extension://") {
        "firefox"
    } else if origin.starts_with("chrome-extension://") {
        "chrome"
    } else {
        return Response::error(403, "pairing is only available to browser extensions")
            .pair_cors(None);
    };
    // Chromium can prove it is the published extension by its Origin; Firefox
    // cannot, so the short-lived installation launch is the only proof there.
    if family == "chrome" && !verify_chromium_origin(origin) {
        return Response::error(403, "no active installation from WingHarness").pair_cors(cors);
    }
    if !take_install_grant(family) {
        return Response::error(403, "no active installation from WingHarness").pair_cors(cors);
    }

    let settings = match sink.settings().await {
        Ok(settings) => settings,
        Err(error) => {
            log::warn!("The browser integration could not read its settings: {error}");
            clear_install_grant();
            return Response::error(500, "the download engine is unavailable").pair_cors(cors);
        }
    };
    // Never hand out an empty token.
    if settings.rpc_token.is_empty() {
        clear_install_grant();
        return Response::error(503, "the access token is not configured").pair_cors(cors);
    }
    Response::json(
        200,
        &serde_json::json!({
            "token": settings.rpc_token,
            "port": settings.rpc_port,
        }),
    )
    .pair_cors(cors)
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
    // The connection probe posts `{}` and reaches this point once the token is
    // accepted, so a successful test also ends the install countdown.
    complete_install_grant();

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
        category: payload.category.filter(|value| !value.trim().is_empty()),
        filename: payload.filename.filter(|value| !value.trim().is_empty()),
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
        assert!(parse_request(raw)
            .expect("a well-formed request")
            .body
            .is_empty());
    }

    #[test]
    fn drops_the_query_string_from_the_path() {
        let raw = b"GET /ping?probe=1 HTTP/1.1\r\n\r\n";
        assert_eq!(
            parse_request(raw).expect("a well-formed request").path,
            "/ping"
        );
    }

    #[test]
    fn a_body_over_one_mebibyte_is_refused() {
        let raw = format!(
            "POST /add HTTP/1.1\r\nContent-Length: {}\r\n\r\n",
            MAX_BODY + 1
        );
        assert_eq!(
            parse_request(raw.as_bytes()).unwrap_err(),
            RequestError::TooLarge
        );
    }

    #[test]
    fn a_truncated_body_asks_for_more_bytes() {
        let raw = b"POST /add HTTP/1.1\r\nContent-Length: 10\r\n\r\n{}";
        assert_eq!(parse_request(raw).unwrap_err(), RequestError::Incomplete);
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
        assert_eq!(
            redact("https://user:pass@example.com/a.zip"),
            "example.com/a.zip"
        );
        assert_eq!(redact("https://example.com?x=1"), "example.com");
    }

    struct StubSink {
        settings: Mutex<Settings>,
        captured: Mutex<Vec<String>>,
    }

    impl StubSink {
        fn new(settings: Settings) -> Self {
            Self {
                settings: Mutex::new(settings),
                captured: Mutex::new(Vec::new()),
            }
        }

        fn set_settings(&self, settings: Settings) {
            if let Ok(mut current) = self.settings.lock() {
                *current = settings;
            }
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
    }

    /// Serializes the tests that share the process-wide installation grant.
    static GRANT_TESTS: Mutex<()> = Mutex::new(());

    fn grant_guard() -> std::sync::MutexGuard<'static, ()> {
        let guard = GRANT_TESTS
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        set_grant_for_test(None, 0);
        guard
    }

    fn test_settings() -> Settings {
        Settings {
            rpc_token: "test-token".to_string(),
            rpc_port: 47653,
            ..Default::default()
        }
    }

    fn pair_request(method: &str, path: &str, origin: Option<&str>, body: &str) -> HttpRequest {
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
        assert!(body["version"]
            .as_str()
            .is_some_and(|value| !value.is_empty()));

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
    fn pair_rejects_non_extension_origins_without_wildcard_cors() {
        let _guard = grant_guard();
        set_grant_for_test(Some("chrome"), epoch_secs() + 600);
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
            assert!(text.contains("Vary: Origin"), "{text}");
        }
        // A rejected request must not spend the grant.
        assert!(take_install_grant("chrome"));
    }

    #[test]
    fn pair_requires_a_fresh_matching_install_grant() {
        let _guard = grant_guard();
        let sink = StubSink::new(test_settings());
        let runtime = tokio::runtime::Builder::new_current_thread()
            .build()
            .expect("a test runtime");
        let chrome_store = "a".repeat(32);
        let origin = format!("chrome-extension://{chrome_store}");
        let dir = tempfile::tempdir().unwrap();
        let index = dir.path().join("extensions.json");
        std::fs::write(
            &index,
            serde_json::json!({ "storeId": chrome_store }).to_string(),
        )
        .unwrap();
        // The store check is exercised through verify_chromium_origin_at; the
        // dispatch path uses the app's configured index, so cover the grant
        // state machine directly here and the origin check separately below.
        assert!(verify_chromium_origin_at(&origin, Some(&index)));

        // No install launch: refused.
        let denied = runtime.block_on(dispatch(
            &pair_request("POST", "/pair", Some(&origin), "{}"),
            &sink,
        ));
        assert_eq!(denied.status, 403);
        assert_eq!(
            body_json(&denied)["error"],
            "no active installation from WingHarness"
        );

        // Expired launch: refused.
        set_grant_for_test(Some("chrome"), epoch_secs().saturating_sub(1));
        let expired = runtime.block_on(dispatch(
            &pair_request("POST", "/pair", Some(&origin), "{}"),
            &sink,
        ));
        assert_eq!(expired.status, 403);

        // Wrong browser family: refused without consuming the grant.
        set_grant_for_test(Some("firefox"), epoch_secs() + 600);
        let wrong_family = runtime.block_on(dispatch(
            &pair_request("POST", "/pair", Some(&origin), "{}"),
            &sink,
        ));
        assert_eq!(wrong_family.status, 403);
        assert!(take_install_grant("firefox"));
    }

    #[test]
    fn pair_spends_the_grant_and_reads_token_fresh() {
        let _guard = grant_guard();
        let sink = StubSink::new(test_settings());
        let runtime = tokio::runtime::Builder::new_current_thread()
            .build()
            .expect("a test runtime");
        let origin = "moz-extension://profile-uuid";
        set_grant_for_test(Some("firefox"), epoch_secs() + 600);

        let mut updated = test_settings();
        updated.rpc_token = "fresh-token".to_string();
        updated.rpc_port = 51234;
        sink.set_settings(updated);

        let approved = runtime.block_on(dispatch(
            &pair_request("POST", "/pair", Some(origin), "{}"),
            &sink,
        ));
        assert_eq!(approved.status, 200);
        let body = body_json(&approved);
        assert_eq!(body["token"], "fresh-token");
        assert_eq!(body["port"], 51234);
        let text = encoded(approved);
        assert!(
            text.contains(&format!("Access-Control-Allow-Origin: {origin}\r\n")),
            "{text}"
        );
        assert!(text.contains("Vary: Origin"), "{text}");
        assert!(!text.contains("Access-Control-Allow-Origin: *"), "{text}");

        // The grant is single-use: a second exchange fails.
        let second = runtime.block_on(dispatch(
            &pair_request("POST", "/pair", Some(origin), "{}"),
            &sink,
        ));
        assert_eq!(second.status, 403);
    }

    #[test]
    fn pair_rejects_empty_configured_token() {
        let _guard = grant_guard();
        let sink = StubSink::new(Settings {
            rpc_token: String::new(),
            ..test_settings()
        });
        let runtime = tokio::runtime::Builder::new_current_thread()
            .build()
            .expect("a test runtime");
        set_grant_for_test(Some("firefox"), epoch_secs() + 600);
        let response = runtime.block_on(dispatch(
            &pair_request("POST", "/pair", Some("moz-extension://profile-uuid"), "{}"),
            &sink,
        ));
        assert_eq!(response.status, 503);
        assert_eq!(
            body_json(&response)["error"],
            "the access token is not configured"
        );
        assert!(!encoded(response).contains("Access-Control-Allow-Origin: *"));
        // The failed exchange spent the launch and must not read as paired.
        assert!(install_grant_status().is_none());
    }

    #[test]
    fn install_grant_status_reports_the_window_and_tracks_pairing() {
        let _guard = grant_guard();
        let sink = StubSink::new(test_settings());
        let runtime = tokio::runtime::Builder::new_current_thread()
            .build()
            .expect("a test runtime");
        let expires = epoch_secs() + 600;
        set_grant_for_test(Some("firefox"), expires);

        let before = install_grant_status().expect("a recorded window");
        assert_eq!(before.expires_at_ms, expires as i64 * 1000);
        assert!(!before.paired);

        let origin = "moz-extension://profile-uuid";
        let approved = runtime.block_on(dispatch(
            &pair_request("POST", "/pair", Some(origin), "{}"),
            &sink,
        ));
        assert_eq!(approved.status, 200);
        assert!(install_grant_status().expect("the window is kept").paired);

        // Still single-use after the exchange.
        let second = runtime.block_on(dispatch(
            &pair_request("POST", "/pair", Some(origin), "{}"),
            &sink,
        ));
        assert_eq!(second.status, 403);
    }

    #[test]
    fn authenticated_request_ends_the_install_grant() {
        let _guard = grant_guard();
        let sink = StubSink::new(test_settings());
        let runtime = tokio::runtime::Builder::new_current_thread()
            .build()
            .expect("a test runtime");
        set_grant_for_test(Some("firefox"), epoch_secs() + 600);

        let mut wrong = pair_request("POST", "/add", None, "{}");
        wrong
            .headers
            .insert("authorization".to_string(), "Bearer wrong".to_string());
        let rejected = runtime.block_on(dispatch(&wrong, &sink));
        assert_eq!(rejected.status, 401);
        assert!(!install_grant_status().expect("an active window").paired);

        // The extension's connection test: the token is accepted, only the URL is missing.
        let mut probe = pair_request("POST", "/add", None, "{}");
        probe
            .headers
            .insert("authorization".to_string(), "Bearer test-token".to_string());
        let tested = runtime.block_on(dispatch(&probe, &sink));
        assert_eq!(tested.status, 400);
        assert!(install_grant_status().expect("the window is kept").paired);

        let exchange = runtime.block_on(dispatch(
            &pair_request("POST", "/pair", Some("moz-extension://profile-uuid"), "{}"),
            &sink,
        ));
        assert_eq!(exchange.status, 403);
    }

    #[test]
    fn expired_install_grant_stays_visible_as_not_paired() {
        let _guard = grant_guard();
        let expired = epoch_secs().saturating_sub(1);
        set_grant_for_test(Some("firefox"), expired);
        let status = install_grant_status().expect("the expired window is still reported");
        assert_eq!(status.expires_at_ms, expired as i64 * 1000);
        assert!(!status.paired);
    }

    #[test]
    fn pair_methods_options_and_cors_keep_existing_routes_intact() {
        let _guard = grant_guard();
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
        add.headers
            .insert("authorization".to_string(), "Bearer test-token".to_string());
        let add = runtime.block_on(dispatch(&add, &sink));
        assert_eq!(add.status, 400);
        assert!(encoded(add).contains("Access-Control-Allow-Origin: *\r\n"));

        let get_pair = runtime.block_on(dispatch(
            &pair_request("GET", "/pair", Some(origin), ""),
            &sink,
        ));
        assert_eq!(get_pair.status, 405);
        assert!(!encoded(get_pair).contains("Access-Control-Allow-Origin: *"));

        for path in ["/pair/some-id", "/pair/"] {
            let response = runtime.block_on(dispatch(
                &pair_request("GET", path, Some(origin), ""),
                &sink,
            ));
            assert_eq!(response.status, 404, "{path}");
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
            &pair_request("OPTIONS", "/pair", Some("https://evil.test"), ""),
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
    fn verified_chromium_origin_matches_cached_store_ids_only() {
        let dir = tempfile::tempdir().unwrap();
        let index = dir.path().join("extensions.json");
        let store = "a".repeat(32);
        let edge = "b".repeat(32);
        std::fs::write(
            &index,
            serde_json::json!({ "storeId": store, "edgeStoreId": edge }).to_string(),
        )
        .unwrap();

        assert!(verify_chromium_origin_at(
            &format!("chrome-extension://{store}"),
            Some(&index)
        ));
        assert!(verify_chromium_origin_at(
            &format!("chrome-extension://{edge}"),
            Some(&index)
        ));
        assert!(!verify_chromium_origin_at(
            "chrome-extension://cccc",
            Some(&index)
        ));
        assert!(!verify_chromium_origin_at(
            &format!("moz-extension://{store}"),
            Some(&index)
        ));
        assert!(!verify_chromium_origin_at(
            &format!("chrome-extension://{store}"),
            None
        ));

        let missing = dir.path().join("missing.json");
        assert!(!verify_chromium_origin_at(
            &format!("chrome-extension://{store}"),
            Some(&missing)
        ));

        std::fs::write(&index, "not json").unwrap();
        assert!(!verify_chromium_origin_at(
            &format!("chrome-extension://{store}"),
            Some(&index)
        ));
    }
}
