// Part of the one-mail module, adapted from OneMail
// (https://github.com/zhihui-hu/one-mail), AGPL-3.0-only.
// See `UPSTREAM.md` in this crate for the porting record.

//! Outbound connections for the mail protocols.
//!
//! IMAP and SMTP are raw TCP protocols, so they never read the `HTTP_PROXY`
//! variables the root crate exports for the HTTP clients. Instead the root
//! crate installs a resolver that reports the same **Settings → Proxy** choice
//! the rest of the app uses — including the Windows system proxy the built-in
//! Clash page writes — re-read for every connection so a change applies
//! without a restart. HTTP proxies are reached with `CONNECT`, HTTPS proxies
//! with `CONNECT` over TLS, and SOCKS5 with no-auth or username/password.

use std::fmt;
use std::sync::OnceLock;

use base64::engine::general_purpose::STANDARD as BASE64;
use base64::Engine as _;
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt};
use tokio::net::TcpStream;
use url::{Host, Url};

use crate::error::{OneMailError, OneMailResult};

/// A stream the mail protocols can talk over: a direct socket, a proxy tunnel
/// or TLS on top of either. `async-imap` needs one concrete type, so every
/// connection sits behind this trait object.
pub(crate) trait MailStream: AsyncRead + AsyncWrite + Unpin + Send + fmt::Debug {}

impl<T> MailStream for T where T: AsyncRead + AsyncWrite + Unpin + Send + fmt::Debug {}

pub(crate) type MailConnection = Box<dyn MailStream>;

/// What the root crate reports for the app's proxy setting.
#[derive(Clone, Debug, Default)]
pub struct ProxySettings {
    /// The proxy URL, `None` when connections should go direct.
    pub url: Option<String>,
    /// The exported `NO_PROXY` value; `*` disables proxying for every host.
    pub no_proxy: String,
}

type Resolver = Box<dyn Fn() -> ProxySettings + Send + Sync>;

static RESOLVER: OnceLock<Resolver> = OnceLock::new();

/// Register the resolver the root crate owns. Called once during setup; the
/// crate's own tests never install one and therefore connect directly.
pub fn install(resolver: impl Fn() -> ProxySettings + Send + Sync + 'static) {
    let _ = RESOLVER.set(Box::new(resolver));
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum ProxyKind {
    Http,
    Https,
    Socks5,
}

#[derive(Clone, Debug, PartialEq, Eq)]
struct ProxyEndpoint {
    kind: ProxyKind,
    host: String,
    port: u16,
    username: Option<String>,
    password: Option<String>,
}

impl ProxyEndpoint {
    fn display(&self) -> String {
        format!("{}:{}", self.host, self.port)
    }
}

fn invalid_proxy() -> OneMailError {
    OneMailError::invalid_input("proxy", "The configured proxy address is not valid.")
}

/// Parse one proxy URL: `http://`, `https://` or `socks5://` (`socks5h://`),
/// with a bare `host:port` read as HTTP the way proxy apps usually display it.
fn parse_proxy_url(raw: &str) -> OneMailResult<ProxyEndpoint> {
    let trimmed = raw.trim();
    let with_scheme = if trimmed.contains("://") {
        trimmed.to_string()
    } else {
        format!("http://{trimmed}")
    };
    let parsed = Url::parse(&with_scheme).map_err(|_| invalid_proxy())?;
    let kind = match parsed.scheme().to_ascii_lowercase().as_str() {
        "http" => ProxyKind::Http,
        "https" => ProxyKind::Https,
        "socks5" | "socks5h" => ProxyKind::Socks5,
        _ => return Err(invalid_proxy()),
    };
    // A proxy address is host and port only. A path means the value is not a
    // proxy address at all, such as a PAC script URL.
    if !matches!(parsed.path(), "" | "/") || parsed.query().is_some() || parsed.fragment().is_some()
    {
        return Err(invalid_proxy());
    }
    let host = match parsed.host() {
        Some(Host::Domain(domain)) if !domain.is_empty() => domain.to_string(),
        Some(Host::Ipv4(address)) => address.to_string(),
        Some(Host::Ipv6(address)) => address.to_string(),
        _ => return Err(invalid_proxy()),
    };
    let port = parsed.port().unwrap_or(match kind {
        ProxyKind::Http => 80,
        ProxyKind::Https => 443,
        ProxyKind::Socks5 => 1080,
    });
    let username = (!parsed.username().is_empty()).then(|| parsed.username().to_string());
    let password = parsed.password().map(str::to_string);
    Ok(ProxyEndpoint {
        kind,
        host,
        port,
        username,
        password,
    })
}

fn normalize_host(host: &str) -> String {
    host.trim()
        .trim_start_matches('[')
        .trim_end_matches(']')
        .trim_end_matches('.')
        .to_ascii_lowercase()
}

/// Whether `host` is excluded from proxying by a `NO_PROXY` value.
fn is_bypassed(host: &str, no_proxy: &str) -> bool {
    let host = normalize_host(host);
    if host.is_empty() {
        return false;
    }
    for entry in no_proxy
        .split(',')
        .map(str::trim)
        .filter(|entry| !entry.is_empty())
    {
        if entry == "*" {
            return true;
        }
        let entry = entry.trim_start_matches("*.").trim_start_matches('.');
        let entry = if entry.starts_with('[') {
            entry
                .split(']')
                .next()
                .unwrap_or("")
                .trim_start_matches('[')
        } else if entry.matches(':').count() == 1 {
            // `host:port` excludes the host for every port.
            entry.split(':').next().unwrap_or("")
        } else {
            entry
        };
        let entry = normalize_host(entry);
        if entry.is_empty() {
            continue;
        }
        if host == entry || host.ends_with(&format!(".{entry}")) {
            return true;
        }
    }
    false
}

fn endpoint_for(settings: &ProxySettings, host: &str) -> OneMailResult<Option<ProxyEndpoint>> {
    if is_bypassed(host, &settings.no_proxy) {
        return Ok(None);
    }
    let Some(url) = settings
        .url
        .as_deref()
        .map(str::trim)
        .filter(|url| !url.is_empty())
    else {
        return Ok(None);
    };
    parse_proxy_url(url).map(Some)
}

/// Open a TCP connection to `host:port` for `protocol` ("IMAP" or "SMTP").
/// `use_proxy` is the account's own switch: when it is off, the account
/// connects directly even though the app proxy is configured.
pub(crate) async fn connect(
    protocol: &str,
    host: &str,
    port: u16,
    use_proxy: bool,
) -> OneMailResult<MailConnection> {
    let endpoint = if use_proxy {
        match RESOLVER.get() {
            Some(resolver) => endpoint_for(&resolver(), host)?,
            None => None,
        }
    } else {
        None
    };
    let Some(endpoint) = endpoint else {
        let tcp = TcpStream::connect((host, port)).await.map_err(|error| {
            OneMailError::network(format!(
                "Could not connect to {protocol} {host}:{port}: {error}"
            ))
        })?;
        let _ = tcp.set_nodelay(true);
        return Ok(Box::new(tcp));
    };

    let tcp = TcpStream::connect((endpoint.host.as_str(), endpoint.port))
        .await
        .map_err(|error| {
            OneMailError::network(format!(
                "Could not connect to the proxy at {} for {protocol} {host}:{port}: {error}",
                endpoint.display()
            ))
        })?;
    let _ = tcp.set_nodelay(true);
    let stream: MailConnection = if endpoint.kind == ProxyKind::Https {
        let tls = async_native_tls::TlsConnector::new()
            .connect(&endpoint.host, tcp)
            .await
            .map_err(|error| {
                OneMailError::tls(format!(
                    "TLS handshake with the proxy at {} failed: {error}",
                    endpoint.display()
                ))
            })?;
        Box::new(tls)
    } else {
        Box::new(tcp)
    };
    tunnel(stream, &endpoint, host, port).await
}

async fn tunnel(
    mut stream: MailConnection,
    endpoint: &ProxyEndpoint,
    host: &str,
    port: u16,
) -> OneMailResult<MailConnection> {
    match endpoint.kind {
        ProxyKind::Http | ProxyKind::Https => {
            http_connect(&mut stream, endpoint, host, port).await?
        }
        ProxyKind::Socks5 => socks5_connect(&mut stream, endpoint, host, port).await?,
    }
    Ok(stream)
}

fn tunnel_io_error(
    endpoint: &ProxyEndpoint,
    host: &str,
    port: u16,
    error: impl fmt::Display,
) -> OneMailError {
    OneMailError::network(format!(
        "The connection to the proxy at {} failed while tunnelling to {host}:{port}: {error}",
        endpoint.display()
    ))
}

fn authority(host: &str, port: u16) -> String {
    if host.contains(':') && !host.starts_with('[') {
        format!("[{host}]:{port}")
    } else {
        format!("{host}:{port}")
    }
}

async fn http_connect(
    stream: &mut MailConnection,
    endpoint: &ProxyEndpoint,
    host: &str,
    port: u16,
) -> OneMailResult<()> {
    let target = authority(host, port);
    let mut request = format!("CONNECT {target} HTTP/1.1\r\nHost: {target}\r\n");
    if let Some(username) = &endpoint.username {
        let credentials = format!("{username}:{}", endpoint.password.as_deref().unwrap_or(""));
        request.push_str("Proxy-Authorization: Basic ");
        request.push_str(&BASE64.encode(credentials.as_bytes()));
        request.push_str("\r\n");
    }
    request.push_str("\r\n");
    stream
        .write_all(request.as_bytes())
        .await
        .map_err(|error| tunnel_io_error(endpoint, host, port, error))?;
    stream
        .flush()
        .await
        .map_err(|error| tunnel_io_error(endpoint, host, port, error))?;

    // Read the response header block byte by byte: the target server (an IMAP
    // server, for one) may speak as soon as the proxy opens the tunnel, and
    // those bytes belong to the tunnelled protocol, not to the header block.
    let mut header = Vec::with_capacity(128);
    let mut byte = [0u8; 1];
    loop {
        let read = stream
            .read(&mut byte)
            .await
            .map_err(|error| tunnel_io_error(endpoint, host, port, error))?;
        if read == 0 {
            return Err(tunnel_io_error(
                endpoint,
                host,
                port,
                "the proxy closed the connection",
            ));
        }
        header.push(byte[0]);
        if header.ends_with(b"\r\n\r\n") {
            break;
        }
        if header.len() >= 16 * 1024 {
            return Err(OneMailError::protocol(format!(
                "The proxy at {} sent an oversized response for {host}:{port}.",
                endpoint.display()
            )));
        }
    }

    let text = String::from_utf8_lossy(&header);
    let status_line = text.lines().next().unwrap_or("").trim();
    let code = status_line
        .split_whitespace()
        .nth(1)
        .and_then(|value| value.parse::<u16>().ok())
        .unwrap_or(0);
    if code == 200 {
        return Ok(());
    }
    if code == 407 {
        return Err(OneMailError::auth_failed(format!(
            "The proxy at {} rejected the credentials for {target}.",
            endpoint.display()
        )));
    }
    Err(OneMailError::network(format!(
        "The proxy at {} refused the tunnel to {target}: {status_line}",
        endpoint.display()
    )))
}

async fn socks5_connect(
    stream: &mut MailConnection,
    endpoint: &ProxyEndpoint,
    host: &str,
    port: u16,
) -> OneMailResult<()> {
    let target = authority(host, port);
    let has_credentials = endpoint.username.is_some();
    let greeting: &[u8] = if has_credentials {
        &[0x05, 0x02, 0x00, 0x02]
    } else {
        &[0x05, 0x01, 0x00]
    };
    stream
        .write_all(greeting)
        .await
        .map_err(|error| tunnel_io_error(endpoint, host, port, error))?;
    stream
        .flush()
        .await
        .map_err(|error| tunnel_io_error(endpoint, host, port, error))?;
    let mut choice = [0u8; 2];
    stream
        .read_exact(&mut choice)
        .await
        .map_err(|error| tunnel_io_error(endpoint, host, port, error))?;
    if choice[0] != 0x05 {
        return Err(OneMailError::protocol(format!(
            "The SOCKS5 proxy at {} sent an unexpected greeting.",
            endpoint.display()
        )));
    }
    match choice[1] {
        0x00 => {}
        0x02 if has_credentials => {
            let username = endpoint.username.clone().unwrap_or_default();
            let password = endpoint.password.clone().unwrap_or_default();
            if username.len() > 255 || password.len() > 255 {
                return Err(OneMailError::invalid_input(
                    "proxy",
                    "The SOCKS5 proxy username or password is too long.",
                ));
            }
            let mut request = Vec::with_capacity(username.len() + password.len() + 3);
            request.push(0x01);
            request.push(username.len() as u8);
            request.extend_from_slice(username.as_bytes());
            request.push(password.len() as u8);
            request.extend_from_slice(password.as_bytes());
            stream
                .write_all(&request)
                .await
                .map_err(|error| tunnel_io_error(endpoint, host, port, error))?;
            stream
                .flush()
                .await
                .map_err(|error| tunnel_io_error(endpoint, host, port, error))?;
            let mut status = [0u8; 2];
            stream
                .read_exact(&mut status)
                .await
                .map_err(|error| tunnel_io_error(endpoint, host, port, error))?;
            if status[1] != 0x00 {
                return Err(OneMailError::auth_failed(format!(
                    "The SOCKS5 proxy at {} rejected the credentials.",
                    endpoint.display()
                )));
            }
        }
        _ => {
            return Err(OneMailError::auth_failed(format!(
                "The SOCKS5 proxy at {} accepts no supported authentication method.",
                endpoint.display()
            )));
        }
    }

    let host_bytes = host.as_bytes();
    if host_bytes.is_empty() || host_bytes.len() > 255 {
        return Err(OneMailError::invalid_input(
            "host",
            "The mail server host name is too long for a SOCKS5 tunnel.",
        ));
    }
    let mut request = Vec::with_capacity(host_bytes.len() + 7);
    request.extend_from_slice(&[0x05, 0x01, 0x00, 0x03, host_bytes.len() as u8]);
    request.extend_from_slice(host_bytes);
    request.extend_from_slice(&port.to_be_bytes());
    stream
        .write_all(&request)
        .await
        .map_err(|error| tunnel_io_error(endpoint, host, port, error))?;
    stream
        .flush()
        .await
        .map_err(|error| tunnel_io_error(endpoint, host, port, error))?;
    let mut reply = [0u8; 4];
    stream
        .read_exact(&mut reply)
        .await
        .map_err(|error| tunnel_io_error(endpoint, host, port, error))?;
    if reply[0] != 0x05 {
        return Err(OneMailError::protocol(format!(
            "The SOCKS5 proxy at {} sent an unexpected reply.",
            endpoint.display()
        )));
    }
    if reply[1] != 0x00 {
        let reason = match reply[1] {
            0x01 => "general proxy failure",
            0x02 => "connection not allowed by the proxy rules",
            0x03 => "network unreachable",
            0x04 => "host unreachable",
            0x05 => "connection refused",
            0x06 => "TTL expired",
            0x07 => "command not supported",
            0x08 => "address type not supported",
            _ => "unknown error",
        };
        return Err(OneMailError::network(format!(
            "The SOCKS5 proxy at {} could not reach {target}: {reason}.",
            endpoint.display()
        )));
    }
    let address_length = match reply[3] {
        0x01 => 4,
        0x04 => 16,
        0x03 => {
            let mut length = [0u8; 1];
            stream
                .read_exact(&mut length)
                .await
                .map_err(|error| tunnel_io_error(endpoint, host, port, error))?;
            length[0] as usize
        }
        _ => {
            return Err(OneMailError::protocol(format!(
                "The SOCKS5 proxy at {} sent an unsupported address type.",
                endpoint.display()
            )));
        }
    };
    let mut discard = vec![0u8; address_length + 2];
    stream
        .read_exact(&mut discard)
        .await
        .map_err(|error| tunnel_io_error(endpoint, host, port, error))?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::net::TcpListener;

    #[test]
    fn parses_a_bare_host_port_as_an_http_proxy() {
        let endpoint = parse_proxy_url("127.0.0.1:7890").expect("parse");
        assert_eq!(endpoint.kind, ProxyKind::Http);
        assert_eq!(endpoint.host, "127.0.0.1");
        assert_eq!(endpoint.port, 7890);
        assert_eq!(endpoint.username, None);
    }

    #[test]
    fn parses_scheme_defaults_and_credentials() {
        let socks = parse_proxy_url("socks5://user:secret@proxy.example:1081").expect("parse");
        assert_eq!(socks.kind, ProxyKind::Socks5);
        assert_eq!(socks.host, "proxy.example");
        assert_eq!(socks.port, 1081);
        assert_eq!(socks.username.as_deref(), Some("user"));
        assert_eq!(socks.password.as_deref(), Some("secret"));

        let https = parse_proxy_url("https://proxy.example").expect("parse");
        assert_eq!(https.kind, ProxyKind::Https);
        assert_eq!(https.port, 443);
    }

    #[test]
    fn rejects_unknown_schemes_and_paths() {
        assert!(parse_proxy_url("ftp://proxy.example:21").is_err());
        assert!(parse_proxy_url("http://proxy.example/proxy.pac").is_err());
        assert!(parse_proxy_url("").is_err());
    }

    #[test]
    fn bypass_matches_exact_suffix_and_wildcard() {
        assert!(is_bypassed("localhost", "localhost,127.0.0.1,::1"));
        assert!(is_bypassed("imap.example.com", ".example.com"));
        assert!(is_bypassed("smtp.example.com", "example.com"));
        assert!(is_bypassed("anything.example", "*"));
        assert!(is_bypassed("127.0.0.1", "localhost,127.0.0.1,::1"));
        assert!(!is_bypassed("imap.gmail.com", "localhost,127.0.0.1"));
        assert!(!is_bypassed("notexample.com", "example.com"));
        assert!(!is_bypassed("example.com.evil.test", "example.com"));
    }

    #[test]
    fn selects_the_proxy_until_a_bypass_matches() {
        let settings = ProxySettings {
            url: Some("http://127.0.0.1:7890".to_string()),
            no_proxy: "localhost,127.0.0.1".to_string(),
        };
        assert!(endpoint_for(&settings, "imap.gmail.com").unwrap().is_some());
        assert!(endpoint_for(&settings, "127.0.0.1").unwrap().is_none());

        let direct = ProxySettings {
            url: None,
            no_proxy: "localhost".to_string(),
        };
        assert!(endpoint_for(&direct, "imap.gmail.com").unwrap().is_none());
    }

    #[tokio::test]
    async fn http_connect_tunnels_and_keeps_bytes_after_the_header() {
        let listener = TcpListener::bind("127.0.0.1:0").await.expect("bind");
        let address = listener.local_addr().expect("addr");
        let server = tokio::spawn(async move {
            let (mut socket, _) = listener.accept().await.expect("accept");
            let mut request = Vec::new();
            let mut byte = [0u8; 1];
            while !request.ends_with(b"\r\n\r\n") {
                socket.read_exact(&mut byte).await.expect("read");
                request.push(byte[0]);
            }
            let request = String::from_utf8_lossy(&request);
            assert!(request.starts_with("CONNECT mail.example.com:993 HTTP/1.1\r\n"));
            assert!(request.contains("Proxy-Authorization: Basic "));
            // The greeting is sent in the same write as the 200: the tunnel must
            // not swallow it while reading the response headers.
            socket
                .write_all(b"HTTP/1.1 200 Connection established\r\n\r\n* OK IMAP ready\r\n")
                .await
                .expect("write");
            let mut ping = [0u8; 4];
            socket.read_exact(&mut ping).await.expect("ping");
            assert_eq!(&ping, b"PING");
            socket.write_all(b"PONG").await.expect("pong");
        });

        let tcp = TcpStream::connect(address).await.expect("connect");
        let stream: MailConnection = Box::new(tcp);
        let endpoint = ProxyEndpoint {
            kind: ProxyKind::Http,
            host: "127.0.0.1".to_string(),
            port: address.port(),
            username: Some("user".to_string()),
            password: Some("secret".to_string()),
        };
        let mut stream = tunnel(stream, &endpoint, "mail.example.com", 993)
            .await
            .expect("tunnel");
        let mut greeting = [0u8; 17];
        stream.read_exact(&mut greeting).await.expect("greeting");
        assert_eq!(&greeting, b"* OK IMAP ready\r\n");
        stream.write_all(b"PING").await.expect("ping");
        let mut pong = [0u8; 4];
        stream.read_exact(&mut pong).await.expect("pong");
        assert_eq!(&pong, b"PONG");
        server.await.expect("server");
    }

    #[tokio::test]
    async fn http_connect_reports_a_rejected_tunnel() {
        let listener = TcpListener::bind("127.0.0.1:0").await.expect("bind");
        let address = listener.local_addr().expect("addr");
        tokio::spawn(async move {
            let (mut socket, _) = listener.accept().await.expect("accept");
            let mut request = Vec::new();
            let mut byte = [0u8; 1];
            while !request.ends_with(b"\r\n\r\n") {
                socket.read_exact(&mut byte).await.expect("read");
                request.push(byte[0]);
            }
            socket
                .write_all(b"HTTP/1.1 407 Proxy Authentication Required\r\n\r\n")
                .await
                .expect("write");
        });

        let tcp = TcpStream::connect(address).await.expect("connect");
        let stream: MailConnection = Box::new(tcp);
        let endpoint = ProxyEndpoint {
            kind: ProxyKind::Http,
            host: "127.0.0.1".to_string(),
            port: address.port(),
            username: None,
            password: None,
        };
        let error = tunnel(stream, &endpoint, "mail.example.com", 993)
            .await
            .expect_err("must fail");
        assert_eq!(error.code, crate::error::OneMailErrorCode::AuthFailed);
    }

    #[tokio::test]
    async fn socks5_connect_tunnels_to_a_domain_target() {
        let listener = TcpListener::bind("127.0.0.1:0").await.expect("bind");
        let address = listener.local_addr().expect("addr");
        let server = tokio::spawn(async move {
            let (mut socket, _) = listener.accept().await.expect("accept");
            let mut greeting = [0u8; 3];
            socket.read_exact(&mut greeting).await.expect("greeting");
            assert_eq!(&greeting, &[0x05, 0x01, 0x00]);
            socket.write_all(&[0x05, 0x00]).await.expect("choice");
            let mut head = [0u8; 5];
            socket.read_exact(&mut head).await.expect("head");
            assert_eq!(&head[..4], &[0x05, 0x01, 0x00, 0x03]);
            let mut host = vec![0u8; head[4] as usize];
            socket.read_exact(&mut host).await.expect("host");
            assert_eq!(host, b"smtp.example.com");
            let mut port = [0u8; 2];
            socket.read_exact(&mut port).await.expect("port");
            assert_eq!(u16::from_be_bytes(port), 587);
            socket
                .write_all(&[0x05, 0x00, 0x00, 0x01, 127, 0, 0, 1, 0, 0])
                .await
                .expect("reply");
            socket.write_all(b"220 ready\r\n").await.expect("banner");
            let mut ping = [0u8; 4];
            socket.read_exact(&mut ping).await.expect("ping");
            assert_eq!(&ping, b"PING");
        });

        let tcp = TcpStream::connect(address).await.expect("connect");
        let stream: MailConnection = Box::new(tcp);
        let endpoint = ProxyEndpoint {
            kind: ProxyKind::Socks5,
            host: "127.0.0.1".to_string(),
            port: address.port(),
            username: None,
            password: None,
        };
        let mut stream = tunnel(stream, &endpoint, "smtp.example.com", 587)
            .await
            .expect("tunnel");
        let mut banner = [0u8; 11];
        stream.read_exact(&mut banner).await.expect("banner");
        assert_eq!(&banner, b"220 ready\r\n");
        stream.write_all(b"PING").await.expect("ping");
        server.await.expect("server");
    }
}
