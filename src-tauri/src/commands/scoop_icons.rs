//! Homepage favicons for installed Scoop apps.
//!
//! The app's own icon comes from its manifest (see `scoop.rs`); a command line
//! tool usually has none, so the page falls back to the icon of its homepage.
//! That icon is fetched here once per origin and cached under
//! `<data dir>/scoop-page/icon-cache/<sha256(origin)>.json`: successful results
//! for seven days, failures for twenty-four hours so a missing icon does not
//! turn every overview refresh into a network request.
//!
//! The cache is derivative only: it never touches `apps.json` and is not part
//! of any backup. Requests are restricted to public `http`/`https` hosts, with
//! a 5 second timeout, at most three redirects and a 256 KiB body cap.

use std::fs;
use std::net::{IpAddr, Ipv4Addr, Ipv6Addr, ToSocketAddrs};
use std::path::{Path, PathBuf};
use std::sync::OnceLock;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use base64::Engine;
use regex::Regex;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use url::{Host, Url};

const CACHE_VERSION: u32 = 1;
const SUCCESS_TTL_SECS: u64 = 7 * 24 * 60 * 60;
const FAILURE_TTL_SECS: u64 = 24 * 60 * 60;
const REQUEST_TIMEOUT_SECS: u64 = 5;
const MAX_REDIRECTS: usize = 3;
const MAX_BODY_BYTES: usize = 256 * 1024;
const MAX_ICON_LINKS: usize = 6;
const CACHE_DIR_NAME: &str = "icon-cache";
const BROWSER_UA: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 \
                          (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36";

/// One cache file, named after the SHA-256 of the homepage origin.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
struct CacheEntry {
    version: u32,
    origin: String,
    ok: bool,
    #[serde(default)]
    src: Option<String>,
    /// Seconds since the Unix epoch.
    fetched_at: u64,
    #[serde(default)]
    content_type: Option<String>,
}

/// What a cache lookup answered.
#[derive(Debug, PartialEq, Eq)]
enum CacheLookup {
    /// A cached data URL that is still fresh.
    Hit(String),
    /// A recent failure; do not ask the network again yet.
    Negative,
    /// Nothing usable: fetch and write a fresh entry.
    Miss,
}

fn now_secs() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_secs())
        .unwrap_or(0)
}

/// `<data dir>/scoop-page/icon-cache`, beside the generated Scoop scripts.
fn cache_dir() -> PathBuf {
    crate::config::dir().join("scoop-page").join(CACHE_DIR_NAME)
}

fn cache_file_name(origin: &str) -> String {
    format!("{:x}.json", Sha256::digest(origin.as_bytes()))
}

fn cache_path(dir: &Path, origin: &str) -> PathBuf {
    dir.join(cache_file_name(origin))
}

fn read_cache(dir: &Path, origin: &str, now: u64) -> CacheLookup {
    let Ok(text) = fs::read_to_string(cache_path(dir, origin)) else {
        return CacheLookup::Miss;
    };
    let Ok(entry) = serde_json::from_str::<CacheEntry>(&text) else {
        return CacheLookup::Miss;
    };
    if entry.version != CACHE_VERSION || entry.origin != origin || entry.fetched_at > now {
        return CacheLookup::Miss;
    }
    let age = now - entry.fetched_at;
    if entry.ok {
        if age < SUCCESS_TTL_SECS {
            if let Some(src) = entry.src.filter(|src| !src.is_empty()) {
                return CacheLookup::Hit(src);
            }
        }
    } else if age < FAILURE_TTL_SECS {
        return CacheLookup::Negative;
    }
    CacheLookup::Miss
}

/// Writes the entry through a temp file and renames it into place, so a failed
/// write never leaves a half-written cache file behind.
fn write_cache(dir: &Path, entry: &CacheEntry) -> Result<(), String> {
    fs::create_dir_all(dir)
        .map_err(|error| format!("Failed to create {}: {error}", dir.display()))?;
    let path = cache_path(dir, &entry.origin);
    let text = serde_json::to_string_pretty(entry)
        .map_err(|error| format!("Failed to encode {}: {error}", path.display()))?;
    let temp = path.with_extension("json.tmp");
    fs::write(&temp, format!("{text}\n")).map_err(|error| {
        let _ = fs::remove_file(&temp);
        format!("Failed to write {}: {error}", temp.display())
    })?;
    fs::rename(&temp, &path).map_err(|error| {
        let _ = fs::remove_file(&temp);
        format!("Failed to replace {}: {error}", path.display())
    })
}

fn write_negative(dir: &Path, origin: &str, now: u64) {
    let entry = CacheEntry {
        version: CACHE_VERSION,
        origin: origin.to_string(),
        ok: false,
        src: None,
        fetched_at: now,
        content_type: None,
    };
    let _ = write_cache(dir, &entry);
}

// ---------------------------------------------------------------------------
// Host checks

fn is_public_ipv4(ip: Ipv4Addr) -> bool {
    let octets = ip.octets();
    !(ip.is_unspecified()
        || ip.is_loopback()
        || ip.is_private()
        || ip.is_link_local()
        || ip.is_broadcast()
        || ip.is_multicast()
        || ip.is_documentation()
        // 0.0.0.0/8, 100.64.0.0/10 (carrier-grade NAT) and 240.0.0.0/4.
        || octets[0] == 0
        || (octets[0] == 100 && (64..=127).contains(&octets[1]))
        || octets[0] >= 240)
}

fn is_public_ipv6(ip: Ipv6Addr) -> bool {
    if let Some(mapped) = ip.to_ipv4_mapped() {
        return is_public_ipv4(mapped);
    }
    let segments = ip.segments();
    !(ip.is_unspecified()
        || ip.is_loopback()
        || ip.is_multicast()
        // fc00::/7 unique local, fe80::/10 link local, fec0::/10 site local.
        || (segments[0] & 0xfe00) == 0xfc00
        || (segments[0] & 0xffc0) == 0xfe80
        || (segments[0] & 0xffc0) == 0xfec0)
}

fn is_public_ip(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(ip) => is_public_ipv4(ip),
        IpAddr::V6(ip) => is_public_ipv6(ip),
    }
}

fn host_name_is_allowed(host: &str) -> bool {
    let name = host.trim_end_matches('.').to_ascii_lowercase();
    !(name.is_empty()
        || name == "localhost"
        || name.ends_with(".localhost")
        || name == "local"
        || name.ends_with(".local"))
}

/// Checks that a URL is one this module may request: `http` or `https`, with a
/// host that is not local, private or link-local by name or literal address.
fn validate_request_url(url: &Url) -> Result<(), String> {
    if !matches!(url.scheme(), "http" | "https") {
        return Err("Only http and https addresses are allowed.".to_string());
    }
    if !url.username().is_empty() || url.password().is_some() {
        return Err("Addresses with credentials are not allowed.".to_string());
    }
    match url.host() {
        Some(Host::Domain(domain)) => {
            if host_name_is_allowed(domain) {
                Ok(())
            } else {
                Err(format!("'{domain}' is not a public host."))
            }
        }
        Some(Host::Ipv4(ip)) => {
            if is_public_ipv4(ip) {
                Ok(())
            } else {
                Err(format!("'{ip}' is not a public address."))
            }
        }
        Some(Host::Ipv6(ip)) => {
            if is_public_ipv6(ip) {
                Ok(())
            } else {
                Err(format!("'{ip}' is not a public address."))
            }
        }
        None => Err("The address has no host.".to_string()),
    }
}

fn validate_homepage(homepage: &str) -> Result<Url, String> {
    let url = Url::parse(homepage.trim())
        .map_err(|error| format!("'{homepage}' is not a valid address: {error}"))?;
    validate_request_url(&url)?;
    Ok(url)
}

fn origin_of(url: &Url) -> String {
    url.origin().ascii_serialization()
}

enum AddressCheck {
    Public,
    Private,
    Unresolved,
}

/// Resolves a domain and rejects it if any answer is private. Runs on a
/// blocking worker from the command, never on the async runtime.
fn check_resolved_addresses(host: &str, port: u16) -> AddressCheck {
    let Ok(addresses) = (host, port).to_socket_addrs() else {
        return AddressCheck::Unresolved;
    };
    let mut any = false;
    for address in addresses {
        any = true;
        if !is_public_ip(address.ip()) {
            return AddressCheck::Private;
        }
    }
    if any {
        AddressCheck::Public
    } else {
        AddressCheck::Unresolved
    }
}

// ---------------------------------------------------------------------------
// Image checks and HTML parsing

/// Recognises an image by its magic bytes and returns its MIME type.
fn detect_image_mime(bytes: &[u8]) -> Option<&'static str> {
    if bytes.starts_with(&[0x89, b'P', b'N', b'G', 0x0d, 0x0a, 0x1a, 0x0a]) {
        return Some("image/png");
    }
    if bytes.len() >= 6
        && bytes[0..4] == [0x00, 0x00, 0x01, 0x00]
        && u16::from_le_bytes([bytes[4], bytes[5]]) > 0
    {
        return Some("image/x-icon");
    }
    if bytes.starts_with(&[0xff, 0xd8, 0xff]) {
        return Some("image/jpeg");
    }
    if bytes.starts_with(b"GIF87a") || bytes.starts_with(b"GIF89a") {
        return Some("image/gif");
    }
    if bytes.len() >= 12 && &bytes[0..4] == b"RIFF" && &bytes[8..12] == b"WEBP" {
        return Some("image/webp");
    }
    if is_safe_svg(bytes) {
        return Some("image/svg+xml");
    }
    None
}

/// An SVG is only accepted when it starts as an `<svg` document and carries no
/// script; anything else (an HTML page, for instance) is not an icon.
fn is_safe_svg(bytes: &[u8]) -> bool {
    let Ok(text) = std::str::from_utf8(bytes) else {
        return false;
    };
    let trimmed = text.trim_start_matches('\u{feff}').trim_start();
    let lowercase = trimmed.to_ascii_lowercase();
    lowercase.starts_with("<svg") && !lowercase.contains("<script")
}

fn link_tag_regex() -> &'static Regex {
    static LINK: OnceLock<Regex> = OnceLock::new();
    LINK.get_or_init(|| Regex::new(r"(?is)<link\b[^>]*>").expect("valid link regex"))
}

fn attr_regex() -> &'static Regex {
    static ATTR: OnceLock<Regex> = OnceLock::new();
    ATTR.get_or_init(|| {
        Regex::new(
            r#"(?is)([a-zA-Z_:][-a-zA-Z0-9_:.]*)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))"#,
        )
        .expect("valid attribute regex")
    })
}

fn decode_entities(text: &str) -> String {
    text.replace("&quot;", "\"")
        .replace("&#39;", "'")
        .replace("&apos;", "'")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&amp;", "&")
}

/// `<link rel="icon">` and `rel="shortcut icon"` hrefs from an HTML page,
/// resolved against `base` and limited to public http/https URLs.
fn icon_link_urls(html: &str, base: &Url) -> Vec<Url> {
    let mut urls = Vec::new();
    for tag in link_tag_regex().find_iter(html) {
        let mut rel: Option<String> = None;
        let mut href: Option<String> = None;
        for captures in attr_regex().captures_iter(tag.as_str()) {
            let name = captures
                .get(1)
                .map(|matched| matched.as_str().to_ascii_lowercase())
                .unwrap_or_default();
            let value = captures
                .get(2)
                .or_else(|| captures.get(3))
                .or_else(|| captures.get(4))
                .map(|matched| matched.as_str())
                .unwrap_or_default();
            match name.as_str() {
                "rel" => rel = Some(decode_entities(value).to_ascii_lowercase()),
                "href" => href = Some(decode_entities(value)),
                _ => {}
            }
        }
        let (Some(rel), Some(href)) = (rel, href) else {
            continue;
        };
        if !rel.split_whitespace().any(|token| token == "icon") {
            continue;
        }
        let href = href.trim();
        if href.is_empty() {
            continue;
        }
        let Ok(resolved) = base.join(href) else {
            continue;
        };
        if validate_request_url(&resolved).is_err() {
            continue;
        }
        urls.push(resolved);
        if urls.len() >= MAX_ICON_LINKS {
            break;
        }
    }
    urls
}

// ---------------------------------------------------------------------------
// Fetching

fn build_client() -> Result<reqwest::Client, String> {
    let redirect = reqwest::redirect::Policy::custom(|attempt| {
        if attempt.previous().len() >= MAX_REDIRECTS {
            return attempt.error("too many redirects");
        }
        match validate_request_url(attempt.url()) {
            Ok(()) => attempt.follow(),
            Err(error) => attempt.error(error),
        }
    });
    reqwest::Client::builder()
        .timeout(Duration::from_secs(REQUEST_TIMEOUT_SECS))
        .redirect(redirect)
        .user_agent(BROWSER_UA)
        .build()
        .map_err(|error| format!("Failed to build the HTTP client: {error}"))
}

/// Reads a response body while enforcing the 256 KiB cap, whether or not the
/// server sent a Content-Length. The final URL is checked again so a redirect
/// cannot land on a disallowed scheme or host.
async fn read_limited(mut response: reqwest::Response) -> Result<Vec<u8>, String> {
    validate_request_url(response.url())?;
    if !response.status().is_success() {
        return Err(format!("HTTP {}", response.status()));
    }
    if let Some(length) = response.content_length() {
        if length > MAX_BODY_BYTES as u64 {
            return Err("The response is too large.".to_string());
        }
    }
    let mut body = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|error| error.to_string())? {
        if body.len() + chunk.len() > MAX_BODY_BYTES {
            return Err("The response is too large.".to_string());
        }
        body.extend_from_slice(&chunk);
    }
    Ok(body)
}

async fn fetch_image(client: &reqwest::Client, url: &Url) -> Result<(String, String), String> {
    let response = client
        .get(url.clone())
        .send()
        .await
        .map_err(|error| error.to_string())?;
    let body = read_limited(response).await?;
    let mime = detect_image_mime(&body)
        .ok_or_else(|| "The response is not a supported image.".to_string())?;
    let src = format!(
        "data:{mime};base64,{}",
        base64::engine::general_purpose::STANDARD.encode(&body)
    );
    Ok((src, mime.to_string()))
}

async fn fetch_html(client: &reqwest::Client, url: &Url) -> Result<String, String> {
    let response = client
        .get(url.clone())
        .send()
        .await
        .map_err(|error| error.to_string())?;
    let body = read_limited(response).await?;
    Ok(String::from_utf8_lossy(&body).into_owned())
}

/// `/favicon.ico` first, then the homepage's `<link rel="icon">` entries.
async fn fetch_favicon(homepage: &Url, origin: &str) -> Result<Option<(String, String)>, String> {
    let client = build_client()?;

    let ico_url = Url::parse(&format!("{origin}/favicon.ico"))
        .map_err(|error| format!("Failed to build the favicon address: {error}"))?;
    if let Ok(found) = fetch_image(&client, &ico_url).await {
        return Ok(Some(found));
    }

    let html_url = Url::parse(&format!("{origin}/"))
        .map_err(|error| format!("Failed to build the homepage address: {error}"))?;
    let Ok(html) = fetch_html(&client, &html_url).await else {
        return Ok(None);
    };
    for link in icon_link_urls(&html, homepage) {
        if let Ok(found) = fetch_image(&client, &link).await {
            return Ok(Some(found));
        }
    }
    Ok(None)
}

/// The cached favicon of an app's homepage as a data URL, or `None` when the
/// site has no usable icon or could not be reached.
#[tauri::command]
pub async fn scoop_app_favicon(homepage: String) -> Result<Option<String>, String> {
    let url = validate_homepage(&homepage)?;
    let origin = origin_of(&url);
    let dir = cache_dir();
    let now = now_secs();

    match read_cache(&dir, &origin, now) {
        CacheLookup::Hit(src) => return Ok(Some(src)),
        CacheLookup::Negative => return Ok(None),
        CacheLookup::Miss => {}
    }

    if let Some(Host::Domain(domain)) = url.host() {
        let host = domain.to_string();
        let port = url.port_or_known_default().unwrap_or(443);
        let check = {
            let lookup_host = host.clone();
            tauri::async_runtime::spawn_blocking(move || {
                check_resolved_addresses(&lookup_host, port)
            })
            .await
            .map_err(|error| format!("Failed to check the address of '{host}': {error}"))?
        };
        match check {
            AddressCheck::Public => {}
            AddressCheck::Private => return Err(format!("'{host}' is not a public host.")),
            AddressCheck::Unresolved => {
                write_negative(&dir, &origin, now);
                return Ok(None);
            }
        }
    }

    match fetch_favicon(&url, &origin).await {
        Ok(Some((src, content_type))) => {
            let entry = CacheEntry {
                version: CACHE_VERSION,
                origin,
                ok: true,
                src: Some(src.clone()),
                fetched_at: now,
                content_type: Some(content_type),
            };
            let _ = write_cache(&dir, &entry);
            Ok(Some(src))
        }
        Ok(None) | Err(_) => {
            write_negative(&dir, &origin, now);
            Ok(None)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::{
        cache_file_name, cache_path, detect_image_mime, icon_link_urls, is_public_ip, origin_of,
        read_cache, validate_homepage, validate_request_url, write_cache, CacheEntry, CacheLookup,
        CACHE_VERSION,
    };
    use std::fs;
    use std::net::IpAddr;
    use url::Url;

    #[test]
    fn only_public_http_addresses_are_accepted() {
        assert!(validate_homepage("https://example.com/app?x=1#y").is_ok());
        assert!(validate_homepage("http://example.com:8080/").is_ok());
        assert!(validate_homepage("http://8.8.8.8/").is_ok());

        for rejected in [
            "",
            "not a url",
            "ftp://example.com/",
            "file:///C:/Windows/win.ini",
            "javascript:alert(1)",
            "http://localhost/",
            "http://localhost.:8080/",
            "http://app.localhost/",
            "http://printer.local/",
            "http://127.0.0.1/",
            "http://10.0.0.5/",
            "http://172.16.0.1/",
            "http://192.168.1.1/",
            "http://169.254.169.254/",
            "http://0.0.0.0/",
            "http://[::1]/",
            "http://[fe80::1]/",
            "http://[fd00::1]/",
            "http://user:pass@example.com/",
        ] {
            assert!(validate_homepage(rejected).is_err(), "{rejected}");
        }
    }

    #[test]
    fn private_addresses_are_recognised() {
        for public in [
            "8.8.8.8",
            "1.1.1.1",
            "93.184.216.34",
            "2606:4700:4700::1111",
        ] {
            assert!(is_public_ip(public.parse::<IpAddr>().unwrap()), "{public}");
        }
        for private in [
            "127.0.0.1",
            "10.1.2.3",
            "172.31.255.255",
            "192.168.0.1",
            "169.254.1.1",
            "100.64.0.1",
            "0.0.0.0",
            "224.0.0.1",
            "::1",
            "::",
            "fc00::1",
            "fe80::1",
            "::ffff:127.0.0.1",
        ] {
            assert!(
                !is_public_ip(private.parse::<IpAddr>().unwrap()),
                "{private}"
            );
        }
    }

    #[test]
    fn the_origin_drops_the_path_and_default_port() {
        let url = validate_homepage("https://Example.COM:443/docs/page?x=1#frag").unwrap();
        assert_eq!(origin_of(&url), "https://example.com");
        let url = validate_homepage("http://example.com:8080/docs").unwrap();
        assert_eq!(origin_of(&url), "http://example.com:8080");
    }

    #[test]
    fn a_redirect_target_is_validated_like_the_homepage() {
        let ok = Url::parse("https://cdn.example.com/icon.ico").unwrap();
        assert!(validate_request_url(&ok).is_ok());
        let bad = Url::parse("http://127.0.0.1/icon.ico").unwrap();
        assert!(validate_request_url(&bad).is_err());
    }

    #[test]
    fn images_are_recognised_by_magic_bytes() {
        assert_eq!(
            detect_image_mime(&[0x89, b'P', b'N', b'G', 0x0d, 0x0a, 0x1a, 0x0a, 0, 0]),
            Some("image/png")
        );
        assert_eq!(
            detect_image_mime(&[0x00, 0x00, 0x01, 0x00, 0x01, 0x00]),
            Some("image/x-icon")
        );
        // An ICO header without a single image is not an icon.
        assert_eq!(
            detect_image_mime(&[0x00, 0x00, 0x01, 0x00, 0x00, 0x00]),
            None
        );
        assert_eq!(
            detect_image_mime(&[0xff, 0xd8, 0xff, 0xe0]),
            Some("image/jpeg")
        );
        assert_eq!(detect_image_mime(b"GIF89a...."), Some("image/gif"));
        assert_eq!(detect_image_mime(b"GIF87a...."), Some("image/gif"));
        let mut webp = b"RIFF".to_vec();
        webp.extend_from_slice(&[0, 0, 0, 0]);
        webp.extend_from_slice(b"WEBP");
        assert_eq!(detect_image_mime(&webp), Some("image/webp"));

        assert_eq!(
            detect_image_mime(b"<svg xmlns=\"http://www.w3.org/2000/svg\"></svg>"),
            Some("image/svg+xml")
        );
        assert_eq!(
            detect_image_mime(b"  \n<svg><circle /></svg>"),
            Some("image/svg+xml")
        );
        assert_eq!(
            detect_image_mime(b"<svg><script>alert(1)</script></svg>"),
            None
        );
        assert_eq!(detect_image_mime(b"<html></html>"), None);
        assert_eq!(detect_image_mime(b""), None);
    }

    #[test]
    fn icon_links_are_parsed_from_html() {
        let base = Url::parse("https://example.com/docs/page").unwrap();
        let html = r#"
            <html><head>
              <link rel="stylesheet" href="/style.css">
              <link rel="icon" href="/favicon-32.png">
              <link rel="SHORTCUT ICON" href='images/tiny.ico'>
              <link rel="apple-touch-icon" href="/touch.png">
              <link rel="icon" href="javascript:alert(1)">
              <link rel="icon" href="http://127.0.0.1/private.ico">
            </head></html>
        "#;
        let urls = icon_link_urls(html, &base);
        assert_eq!(
            urls.iter().map(Url::as_str).collect::<Vec<_>>(),
            vec![
                "https://example.com/favicon-32.png",
                "https://example.com/docs/images/tiny.ico",
            ]
        );
    }

    #[test]
    fn the_cache_respects_its_ttl_and_shapes() {
        let dir = std::env::temp_dir().join(format!(
            "wingharness-favicon-cache-{}-success",
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&dir);

        // The file name is the SHA-256 of the origin followed by `.json`.
        let origin = "https://example.com";
        let name = cache_file_name(origin);
        assert_eq!(name.len(), 64 + 5);
        assert!(name.ends_with(".json"));
        assert_eq!(cache_path(&dir, origin), dir.join(&name));

        let success = CacheEntry {
            version: CACHE_VERSION,
            origin: origin.to_string(),
            ok: true,
            src: Some("data:image/png;base64,AAAA".to_string()),
            fetched_at: 1_000,
            content_type: Some("image/png".to_string()),
        };
        write_cache(&dir, &success).unwrap();
        assert_eq!(
            read_cache(&dir, origin, 1_000 + 7 * 24 * 60 * 60 - 1),
            CacheLookup::Hit("data:image/png;base64,AAAA".to_string())
        );
        assert_eq!(
            read_cache(&dir, origin, 1_000 + 7 * 24 * 60 * 60),
            CacheLookup::Miss
        );

        // The JSON keeps the documented camelCase keys.
        let text = fs::read_to_string(cache_path(&dir, origin)).unwrap();
        assert!(text.contains("\"fetchedAt\""));
        assert!(text.contains("\"contentType\""));

        // A different origin does not match the file.
        assert_eq!(
            read_cache(&dir, "https://other.example", 1_001),
            CacheLookup::Miss
        );

        // A broken file is a cache miss, not a failure.
        fs::write(cache_path(&dir, origin), "{not json").unwrap();
        assert_eq!(read_cache(&dir, origin, 1_001), CacheLookup::Miss);

        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn a_failed_lookup_is_cached_for_a_day() {
        let dir = std::env::temp_dir().join(format!(
            "wingharness-favicon-cache-{}-negative",
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&dir);

        let origin = "https://no-icon.example";
        let failure = CacheEntry {
            version: CACHE_VERSION,
            origin: origin.to_string(),
            ok: false,
            src: None,
            fetched_at: 10_000,
            content_type: None,
        };
        write_cache(&dir, &failure).unwrap();
        assert_eq!(
            read_cache(&dir, origin, 10_000 + 24 * 60 * 60 - 1),
            CacheLookup::Negative
        );
        assert_eq!(
            read_cache(&dir, origin, 10_000 + 24 * 60 * 60),
            CacheLookup::Miss
        );

        fs::remove_dir_all(&dir).unwrap();
    }
}
