//! Website credentials in the vault: one entry per account, keyed by origin.
//!
//! An entry's `owner_id` is the normalized origin and its `field` is
//! `password` or `password:<username>`, so one origin can hold several
//! accounts. Only http and https addresses are accepted, and every comparison
//! is exact: scheme, host and port all have to match, which keeps a password
//! for `accounts.example.com` out of `evil.example.com`.
//!
//! This module freezes the surface the browser commands and the vault window
//! share. The write paths are stubs that answer `browser-not-implemented`;
//! [`origin_of`] and [`field_for`] are final because they are pure.

use std::path::Path;

use serde::{Deserialize, Serialize};
use tauri::AppHandle;

use super::BrowserError;

const CODE_NOT_IMPLEMENTED: &str = "browser-not-implemented";

/// The metadata the panel receives for one saved account. The password never
/// leaves the backend.
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BrowserCredentialView {
    pub id: String,
    pub origin: String,
    pub username: Option<String>,
    pub label: String,
    pub updated_at: i64,
}

/// One account as the panel saves it.
///
/// `password` is required on create; on edit `None` keeps the stored value.
#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BrowserCredentialInput {
    pub id: Option<String>,
    pub origin: String,
    #[serde(default)]
    pub username: String,
    pub label: String,
    pub password: Option<String>,
}

/// What one CSV import did, counted per outcome.
#[derive(Clone, Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CsvImportReport {
    pub total: u32,
    pub imported: u32,
    pub already_present: u32,
    pub duplicate_in_file: u32,
    pub invalid_url: u32,
    pub invalid_row: u32,
    pub truncated: bool,
}

/// A structured failure, serialized into a command's `Err` string.
fn error(code: &str, message: impl Into<String>) -> String {
    let message = message.into();
    serde_json::to_string(&BrowserError {
        code: code.to_string(),
        message: message.clone(),
        detail: None,
    })
    .unwrap_or(message)
}

fn not_implemented(what: &str) -> String {
    error(CODE_NOT_IMPLEMENTED, format!("{what} is not implemented yet."))
}

/// The normalized origin of `url`: scheme + host + port, http and https only.
///
/// The host is lowercased, a default port (80/443) is omitted and an IPv6 host
/// keeps its brackets, so the string is stable enough for exact comparison.
pub fn origin_of(url: &str) -> Option<String> {
    let parsed = url::Url::parse(url).ok()?;
    if !matches!(parsed.scheme(), "http" | "https") {
        return None;
    }
    Some(parsed.origin().ascii_serialization())
}

/// The entry field an account lives under: `password` when the username is
/// empty, otherwise `password:<username>`.
pub fn field_for(username: &str) -> String {
    if username.is_empty() {
        "password".to_string()
    } else {
        format!("password:{username}")
    }
}

/// The accounts saved for one origin.
pub fn list(origin: &str) -> Result<Vec<BrowserCredentialView>, String> {
    let _ = origin;
    Err(not_implemented("Listing website credentials"))
}

/// Creates or updates one account.
pub fn save(input: BrowserCredentialInput) -> Result<BrowserCredentialView, String> {
    let _ = input;
    Err(not_implemented("Saving a website credential"))
}

/// Removes one account by its entry id.
pub fn remove(id: &str) -> Result<(), String> {
    let _ = id;
    Err(not_implemented("Removing a website credential"))
}

/// Imports accounts from a CSV export, without overwriting existing entries.
pub fn import_csv(path: &Path) -> Result<CsvImportReport, String> {
    let _ = path;
    Err(not_implemented("Importing website credentials"))
}

/// Fills the login form of the tab with one saved account.
pub fn fill(app: &AppHandle, tab_id: &str, credential_id: &str) -> Result<(), String> {
    let _ = (app, tab_id, credential_id);
    Err(not_implemented("Filling a website credential"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn origin_omits_the_default_port_and_keeps_the_path_out() {
        assert_eq!(
            origin_of("https://example.com:443/login?next=1").as_deref(),
            Some("https://example.com")
        );
        assert_eq!(
            origin_of("http://example.com:80/a").as_deref(),
            Some("http://example.com")
        );
    }

    #[test]
    fn origin_keeps_a_non_default_port() {
        assert_eq!(
            origin_of("http://localhost:3000/a").as_deref(),
            Some("http://localhost:3000")
        );
    }

    #[test]
    fn origin_lowercases_the_host() {
        assert_eq!(
            origin_of("https://Example.COM/Path").as_deref(),
            Some("https://example.com")
        );
    }

    #[test]
    fn origin_keeps_the_brackets_of_an_ipv6_host() {
        assert_eq!(
            origin_of("http://[::1]:8080/x").as_deref(),
            Some("http://[::1]:8080")
        );
    }

    #[test]
    fn origin_rejects_other_schemes_and_unparsable_urls() {
        assert_eq!(origin_of("ftp://example.com"), None);
        assert_eq!(origin_of("file:///C:/secret.txt"), None);
        assert_eq!(origin_of("not a url"), None);
        assert_eq!(origin_of(""), None);
    }

    #[test]
    fn field_without_a_username_is_the_bare_password_field() {
        assert_eq!(field_for(""), "password");
    }

    #[test]
    fn field_with_a_username_adds_it_verbatim() {
        assert_eq!(field_for("alice"), "password:alice");
        assert_eq!(field_for("a:b"), "password:a:b");
        assert_eq!(field_for("alice smith"), "password:alice smith");
    }
}
