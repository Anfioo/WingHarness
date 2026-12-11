//! The navigation gate: which addresses a browser tab may load.
//!
//! Only `http` and `https` are allowed. Everything else — `tauri:`, `asset:`,
//! `ipc:`, `file:`, `javascript:`, `about:` — is refused, and so is this app's
//! own origin (`tauri.localhost` and any subdomain of it): a page that became
//! Local would inherit the main window's command access. `localhost` and
//! `127.0.0.1` are ordinary allowed hosts, because they are where a local
//! development server lives.
//!
//! The gate runs twice, like the plugin page's origin check: once when a tab's
//! webview is first created, and once on every later navigation. A hand-typed
//! address therefore gets a clear error instead of a silently ignored jump.

use url::Url;

/// Why an address cannot be loaded.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum NavError {
    /// The scheme is not `http` or `https`.
    NotHttp,
    /// The host is this app's own origin.
    AppOrigin,
    /// The address is empty or is not a URL at all.
    Unparsable,
}

/// Returns the normalized absolute URL string when the address may be loaded.
///
/// Normalization is [`normalize`], so a bare host is treated as `https`. The
/// returned string is the parsed URL's canonical form.
pub fn is_allowed(raw: &str) -> Result<String, NavError> {
    let address = normalize(raw);
    if address.trim().is_empty() {
        return Err(NavError::Unparsable);
    }

    let url = Url::parse(&address).map_err(|_| NavError::Unparsable)?;
    match url.scheme() {
        "http" | "https" => {}
        _ => return Err(NavError::NotHttp),
    }

    let host = url.host_str().ok_or(NavError::Unparsable)?;
    if is_app_origin(host) {
        return Err(NavError::AppOrigin);
    }

    Ok(url.to_string())
}

/// Adds `https://` when the address carries no scheme.
///
/// An address with an explicit scheme is returned as typed, so a rejected
/// scheme surfaces as [`NavError::NotHttp`] instead of turning into a host.
/// `host:port` is recognized as a host with a port rather than as a scheme.
pub fn normalize(raw: &str) -> String {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return String::new();
    }
    if has_scheme(trimmed) {
        trimmed.to_string()
    } else {
        format!("https://{trimmed}")
    }
}

/// Whether `value` starts with a URL scheme followed by `:`.
///
/// A digit-only first segment after the colon is a port (`localhost:3000`), not
/// a scheme, so it is excluded.
fn has_scheme(value: &str) -> bool {
    let Some((scheme, rest)) = value.split_once(':') else {
        return false;
    };

    let mut chars = scheme.chars();
    match chars.next() {
        Some(first) if first.is_ascii_alphabetic() => {}
        _ => return false,
    }
    if !chars.all(|c| c.is_ascii_alphanumeric() || matches!(c, '+' | '-' | '.')) {
        return false;
    }

    let first_segment = rest.split('/').next().unwrap_or_default();
    let looks_like_port =
        !first_segment.is_empty() && first_segment.chars().all(|c| c.is_ascii_digit());
    !looks_like_port
}

/// Whether `host` is this app's own origin or a subdomain of it.
fn is_app_origin(host: &str) -> bool {
    let host = host.to_ascii_lowercase();
    host == "tauri.localhost" || host.ends_with(".tauri.localhost")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalize_adds_https_only_when_there_is_no_scheme() {
        assert_eq!(normalize("example.com"), "https://example.com");
        assert_eq!(normalize("  example.com/a?b=1  "), "https://example.com/a?b=1");
        assert_eq!(normalize("http://example.com"), "http://example.com");
        assert_eq!(normalize("https://example.com"), "https://example.com");
        assert_eq!(normalize(""), "");
    }

    #[test]
    fn normalize_keeps_a_rejected_scheme_visible() {
        // The scheme must survive so `is_allowed` can report it, rather than the
        // address becoming `https://javascript:...`.
        assert_eq!(normalize("javascript:alert(1)"), "javascript:alert(1)");
        assert_eq!(normalize("file:///C:/Windows"), "file:///C:/Windows");
        assert_eq!(normalize("tauri://localhost"), "tauri://localhost");
    }

    #[test]
    fn normalize_reads_host_port_as_a_host_not_a_scheme() {
        assert_eq!(normalize("localhost:3000"), "https://localhost:3000");
        assert_eq!(
            normalize("127.0.0.1:8080/app"),
            "https://127.0.0.1:8080/app"
        );
    }

    #[test]
    fn http_and_https_are_allowed_and_canonical() {
        assert_eq!(
            is_allowed("example.com").unwrap(),
            "https://example.com/"
        );
        assert_eq!(
            is_allowed("  http://example.com/a/b  ").unwrap(),
            "http://example.com/a/b"
        );
        assert_eq!(
            is_allowed("https://example.com/a?b=1#c").unwrap(),
            "https://example.com/a?b=1#c"
        );
    }

    #[test]
    fn local_development_hosts_are_allowed() {
        assert!(is_allowed("localhost:3000").is_ok());
        assert!(is_allowed("http://127.0.0.1:8080/").is_ok());
    }

    #[test]
    fn other_schemes_are_refused() {
        for address in [
            "javascript:alert(1)",
            "file:///C:/Windows/System32/",
            "tauri://localhost/",
            "asset://localhost/",
            "ipc://localhost/",
            "about:blank",
            "data:text/html,hi",
        ] {
            assert_eq!(is_allowed(address), Err(NavError::NotHttp), "{address}");
        }
    }

    #[test]
    fn the_app_origin_is_refused_with_its_subdomains() {
        for address in [
            "http://tauri.localhost/",
            "https://tauri.localhost/",
            "http://sub.tauri.localhost/",
            "https://a.b.tauri.localhost/",
            "http://TAURI.LOCALHOST/",
        ] {
            assert_eq!(is_allowed(address), Err(NavError::AppOrigin), "{address}");
        }
    }

    #[test]
    fn a_lookalike_host_is_not_the_app_origin() {
        // Only `tauri.localhost` and its subdomains are the app's origin.
        assert!(is_allowed("http://tauri.localhost.evil.com/").is_ok());
        assert!(is_allowed("http://notauri.localhost/").is_ok());
    }

    #[test]
    fn empty_and_unparsable_addresses_are_unparsable() {
        for address in ["", "   ", "not a url", "http://", "https://"] {
            assert_eq!(is_allowed(address), Err(NavError::Unparsable), "{address:?}");
        }
    }
}
