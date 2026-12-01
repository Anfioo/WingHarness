//! Field-level scrubbing applied before a standard-tier archive is written.
//!
//! The standard tier may carry user content but no credentials, so proxy
//! userinfo, API authentication and the moin RPC token are stripped while the
//! rest of each file stays intact. The full tier keeps everything: the archive
//! is encrypted, so the credentials stay inside the package.
//!
//! A file that does not parse as JSON is returned untouched rather than failing
//! the whole backup; one broken document must not block the remaining items.

use serde_json::Value;

use crate::error::BackupResult;
use crate::models::BackupTier;

/// The JSON keys an API client's `auth` object may hold a credential in.
const API_AUTH_SECRET_KEYS: [&str; 5] = [
    "token",
    "username",
    "password",
    "apiKeyName",
    "apiKeyValue",
];

/// Scrub one package file when its item carries credentials in the standard
/// tier. `Full` returns the bytes unchanged, as does any item without a
/// sanitize rule.
pub fn sanitize_file(
    item_id: &str,
    package_path: &str,
    bytes: Vec<u8>,
    tier: BackupTier,
) -> BackupResult<Vec<u8>> {
    if tier == BackupTier::Full {
        return Ok(bytes);
    }
    match item_id {
        "core.config" => sanitize_config(bytes),
        "workspace.api" if package_path.to_ascii_lowercase().ends_with(".json") => {
            sanitize_api_file(bytes)
        }
        "content.moinSettings" => sanitize_moin_settings(bytes),
        _ => Ok(bytes),
    }
}

/// Strip the `user:password@` part of a URL's authority. Returns the input
/// unchanged when there is no `://`, no `/`-delimited authority or no `@`.
pub fn strip_url_userinfo(url: &str) -> String {
    let Some(scheme_end) = url.find("://") else {
        return url.to_string();
    };
    let authority_start = scheme_end + 3;
    let after_scheme = &url[authority_start..];
    let authority_end = after_scheme.find('/').unwrap_or(after_scheme.len());
    let authority = &after_scheme[..authority_end];
    let Some(at) = authority.rfind('@') else {
        return url.to_string();
    };
    let mut stripped = String::with_capacity(url.len());
    stripped.push_str(&url[..authority_start]);
    stripped.push_str(&after_scheme[at + 1..]);
    stripped
}

/// `config.json`: only the outbound proxy URL carries credentials.
fn sanitize_config(bytes: Vec<u8>) -> BackupResult<Vec<u8>> {
    let Ok(mut value) = serde_json::from_slice::<Value>(&bytes) else {
        return Ok(bytes);
    };
    let Some(url) = value
        .get("proxy")
        .and_then(|proxy| proxy.get("url"))
        .and_then(Value::as_str)
    else {
        return Ok(bytes);
    };
    if url.is_empty() {
        return Ok(bytes);
    }
    let stripped = strip_url_userinfo(url);
    if stripped == url {
        return Ok(bytes);
    }
    if let Some(proxy) = value.get_mut("proxy") {
        proxy["url"] = Value::String(stripped);
    }
    Ok(serde_json::to_vec(&value)?)
}

/// `workspace.api/**/*.json`: every object with an `auth` object and a `kind`
/// field becomes an unauthenticated request while the rest of the document is
/// preserved.
fn sanitize_api_file(bytes: Vec<u8>) -> BackupResult<Vec<u8>> {
    let Ok(mut value) = serde_json::from_slice::<Value>(&bytes) else {
        return Ok(bytes);
    };
    scrub_api_auth(&mut value);
    Ok(serde_json::to_vec(&value)?)
}

fn scrub_api_auth(value: &mut Value) {
    match value {
        Value::Object(map) => {
            if let Some(Value::Object(auth)) = map.get_mut("auth") {
                if auth.contains_key("kind") {
                    auth.insert("kind".into(), Value::String("none".into()));
                    for key in API_AUTH_SECRET_KEYS {
                        if auth.contains_key(key) {
                            auth.insert(key.into(), Value::String(String::new()));
                        }
                    }
                }
            }
            for (_, child) in map.iter_mut() {
                scrub_api_auth(child);
            }
        }
        Value::Array(items) => {
            for child in items {
                scrub_api_auth(child);
            }
        }
        _ => {}
    }
}

/// `moin/settings.json`: the extension RPC token is the only credential.
fn sanitize_moin_settings(bytes: Vec<u8>) -> BackupResult<Vec<u8>> {
    let Ok(mut value) = serde_json::from_slice::<Value>(&bytes) else {
        return Ok(bytes);
    };
    let Some(settings) = value.as_object_mut() else {
        return Ok(bytes);
    };
    if !settings.contains_key("rpc_token") {
        return Ok(bytes);
    }
    settings.insert("rpc_token".into(), Value::String(String::new()));
    Ok(serde_json::to_vec(&value)?)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn strips_user_and_password() {
        assert_eq!(
            strip_url_userinfo("http://user:secret@127.0.0.1:7890"),
            "http://127.0.0.1:7890"
        );
        assert_eq!(
            strip_url_userinfo("socks5://user:secret@host:1080/path?x=1"),
            "socks5://host:1080/path?x=1"
        );
        assert_eq!(
            strip_url_userinfo("http://user@host"),
            "http://host"
        );
    }

    #[test]
    fn leaves_urls_without_credentials_alone() {
        assert_eq!(strip_url_userinfo("http://host:8080/path"), "http://host:8080/path");
        assert_eq!(strip_url_userinfo("host:8080"), "host:8080");
        assert_eq!(strip_url_userinfo(""), "");
        // An `@` in the path is not userinfo.
        assert_eq!(
            strip_url_userinfo("http://host/a@b"),
            "http://host/a@b"
        );
        // An `@` in the query is not userinfo either.
        assert_eq!(
            strip_url_userinfo("http://host/?mail=a@b"),
            "http://host/?mail=a@b"
        );
    }

    #[test]
    fn config_strips_proxy_userinfo() {
        let input = br#"{"proxy":{"mode":"custom","url":"http://user:pass@127.0.0.1:7890"}}"#;
        let output = sanitize_file(
            "core.config",
            "config.json",
            input.to_vec(),
            BackupTier::Standard,
        )
        .unwrap();
        let value: Value = serde_json::from_slice(&output).unwrap();
        assert_eq!(
            value["proxy"]["url"].as_str().unwrap(),
            "http://127.0.0.1:7890"
        );
        assert_eq!(value["proxy"]["mode"].as_str().unwrap(), "custom");
    }

    #[test]
    fn config_keeps_other_fields_byte_for_byte() {
        let input = br#"{"proxy":{"mode":"none","url":""},"other":1}"#;
        let output = sanitize_file(
            "core.config",
            "config.json",
            input.to_vec(),
            BackupTier::Standard,
        )
        .unwrap();
        assert_eq!(output, input);
    }

    #[test]
    fn api_auth_is_reset_to_none() {
        let input = br#"{"requests":[{"url":"/a","auth":{"kind":"bearer","token":"t","username":"u","password":"p","apiKeyName":"k","apiKeyValue":"v","extra":1},"body":{}}]}"#;
        let output = sanitize_file(
            "workspace.api",
            ".api-client/collection.json",
            input.to_vec(),
            BackupTier::Standard,
        )
        .unwrap();
        let value: Value = serde_json::from_slice(&output).unwrap();
        let auth = &value["requests"][0]["auth"];
        assert_eq!(auth["kind"].as_str().unwrap(), "none");
        assert_eq!(auth["token"].as_str().unwrap(), "");
        assert_eq!(auth["username"].as_str().unwrap(), "");
        assert_eq!(auth["password"].as_str().unwrap(), "");
        assert_eq!(auth["apiKeyName"].as_str().unwrap(), "");
        assert_eq!(auth["apiKeyValue"].as_str().unwrap(), "");
        assert_eq!(auth["extra"].as_i64().unwrap(), 1);
        assert_eq!(value["requests"][0]["url"].as_str().unwrap(), "/a");
    }

    #[test]
    fn api_objects_without_kind_are_untouched() {
        let input = br#"{"auth":{"token":"keep"}}"#;
        let output = sanitize_file(
            "workspace.api",
            ".api-client/a.json",
            input.to_vec(),
            BackupTier::Standard,
        )
        .unwrap();
        let value: Value = serde_json::from_slice(&output).unwrap();
        assert_eq!(value["auth"]["token"].as_str().unwrap(), "keep");
    }

    #[test]
    fn moin_rpc_token_is_emptied() {
        let input = br#"{"rpc_token":"secret","sort":"name"}"#;
        let output = sanitize_file(
            "content.moinSettings",
            "moin/settings.json",
            input.to_vec(),
            BackupTier::Standard,
        )
        .unwrap();
        let value: Value = serde_json::from_slice(&output).unwrap();
        assert_eq!(value["rpc_token"].as_str().unwrap(), "");
        assert_eq!(value["sort"].as_str().unwrap(), "name");
    }

    #[test]
    fn full_tier_keeps_every_credential() {
        let config = br#"{"proxy":{"url":"http://user:pass@host"}}"#.to_vec();
        let api = br#"{"auth":{"kind":"bearer","token":"t"}}"#.to_vec();
        let moin = br#"{"rpc_token":"secret"}"#.to_vec();
        assert_eq!(
            sanitize_file("core.config", "config.json", config.clone(), BackupTier::Full)
                .unwrap(),
            config
        );
        assert_eq!(
            sanitize_file("workspace.api", ".api-client/a.json", api.clone(), BackupTier::Full)
                .unwrap(),
            api
        );
        assert_eq!(
            sanitize_file(
                "content.moinSettings",
                "moin/settings.json",
                moin.clone(),
                BackupTier::Full
            )
            .unwrap(),
            moin
        );
    }

    #[test]
    fn unparsable_json_is_returned_unchanged() {
        let input = b"not json".to_vec();
        let output = sanitize_file(
            "core.config",
            "config.json",
            input.clone(),
            BackupTier::Standard,
        )
        .unwrap();
        assert_eq!(output, input);
    }
}
