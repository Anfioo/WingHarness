//! Field-level scrubbing applied before a standard-tier archive is written.
//!
//! The standard tier may carry user content but no credentials, so proxy
//! userinfo, API credentials (auth, variables, sensitive headers and bodies,
//! URL query credentials) and the moin RPC token are stripped while the rest
//! of each file stays intact. The full tier keeps everything: the archive is
//! encrypted, so the credentials stay inside the package.
//!
//! Malformed JSON is normally preserved. Terminal settings are the exception:
//! a non-full backup must not include unparsed command arguments.

use serde_json::Value;

use crate::error::{BackupError, BackupResult};
use crate::models::BackupTier;

/// The JSON keys an API client's `auth` object may hold a credential in.
const API_AUTH_SECRET_KEYS: [&str; 5] =
    ["token", "username", "password", "apiKeyName", "apiKeyValue"];

/// Substrings that mark a key or query parameter as credential-bearing.
const API_SENSITIVE_NAMES: [&str; 15] = [
    "authorization",
    "cookie",
    "token",
    "secret",
    "password",
    "passwd",
    "api-key",
    "apikey",
    "api_key",
    "access-key",
    "private-key",
    "credential",
    "signature",
    "session",
    "bearer",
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
        "core.terminal" => sanitize_terminal(bytes),
        "workspace.api" if package_path.to_ascii_lowercase().ends_with(".json") => {
            sanitize_api_file(bytes)
        }
        "content.moinSettings" => sanitize_moin_settings(bytes),
        _ => Ok(bytes),
    }
}

/// Split off the executable without interpreting or expanding user arguments.
/// A quoted Windows program path may contain spaces, but never a quote.
pub(crate) fn terminal_command(line: &str) -> (&str, &str) {
    let line = line.trim_start();
    let end = if let Some(quoted) = line.strip_prefix('"') {
        let Some(end) = quoted.find('"') else {
            return ("", line);
        };
        end + 2
    } else {
        line.find(char::is_whitespace).unwrap_or(line.len())
    };
    line.split_at(end)
}

fn sanitize_terminal(bytes: Vec<u8>) -> BackupResult<Vec<u8>> {
    // Never fall back to copying an unparsed command line into a non-secret tier.
    let mut value: Value = serde_json::from_slice(bytes.strip_prefix(b"\xef\xbb\xbf").unwrap_or(&bytes))
        .map_err(|_| BackupError::io("Cannot remove command arguments from invalid terminal settings. Repair the file or deselect this item."))?;
    if let Some(Value::Array(profiles)) = value.get_mut("profiles") {
        for profile in profiles {
            if let Some(Value::String(line)) = profile.get_mut("commandLine") {
                *line = terminal_command(line).0.to_string();
            }
        }
    }
    Ok(serde_json::to_vec(&value)?)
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

/// `workspace.api/**/*.json`: credentials are cleared throughout the document
/// while the rest of the shape is preserved.
fn sanitize_api_file(bytes: Vec<u8>) -> BackupResult<Vec<u8>> {
    let Ok(mut value) = serde_json::from_slice::<Value>(&bytes) else {
        return Ok(bytes);
    };
    scrub_api_value(&mut value);
    Ok(serde_json::to_vec(&value)?)
}

/// Whether a key or query parameter name can carry a credential. The match
/// ignores case and treats any known credential substring as sensitive;
/// `key` and `auth` are sensitive only as whole names.
pub fn is_sensitive_api_name(name: &str) -> bool {
    let lower = name.trim().to_ascii_lowercase();
    if lower == "key" || lower == "auth" {
        return true;
    }
    API_SENSITIVE_NAMES
        .iter()
        .any(|pattern| lower.contains(pattern))
}

/// Clear every credential-bearing field in one API client JSON document.
/// Used by both the standard-tier create scrub and the post-restore fallback.
pub(crate) fn scrub_api_value(value: &mut Value) {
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
            // Environment and request-private variables: every value is a
            // candidate credential; keep the key and enabled flag.
            if let Some(Value::Array(rows)) = map.get_mut("variables") {
                for row in rows.iter_mut() {
                    if let Some(object) = row.as_object_mut() {
                        object.insert("value".into(), Value::String(String::new()));
                    }
                }
            }
            for field in ["headers", "params"] {
                if let Some(Value::Array(rows)) = map.get_mut(field) {
                    clear_sensitive_rows(rows);
                }
            }
            if let Some(Value::Object(body)) = map.get_mut("body") {
                if let Some(Value::Array(rows)) = body.get_mut("rows") {
                    clear_sensitive_rows(rows);
                }
                scrub_body_text(body);
            }
            if let Some(Value::Array(examples)) = map.get_mut("examples") {
                for example in examples.iter_mut() {
                    let Some(object) = example.as_object_mut() else {
                        continue;
                    };
                    if let Some(Value::String(body)) = object.get_mut("body") {
                        scrub_json_text(body);
                    }
                }
            }
            if let Some(Value::String(url)) = map.get_mut("url") {
                *url = scrub_url(url);
            }
            for child in map.values_mut() {
                scrub_api_value(child);
            }
        }
        Value::Array(items) => {
            for child in items {
                scrub_api_value(child);
            }
        }
        _ => {}
    }
}

fn clear_sensitive_rows(rows: &mut [Value]) {
    for row in rows.iter_mut() {
        let Some(object) = row.as_object_mut() else {
            continue;
        };
        let Some(name) = object.get("key").and_then(Value::as_str) else {
            continue;
        };
        if is_sensitive_api_name(name) {
            object.insert("value".into(), Value::String(String::new()));
        }
    }
}

fn scrub_body_text(body: &mut serde_json::Map<String, Value>) {
    let is_json = body
        .get("kind")
        .and_then(Value::as_str)
        .map(|kind| kind.eq_ignore_ascii_case("json"))
        .unwrap_or(false)
        || body
            .get("rawContentType")
            .and_then(Value::as_str)
            .map(|content_type| content_type.to_ascii_lowercase().contains("json"))
            .unwrap_or(false);
    if !is_json {
        return;
    }
    if let Some(Value::String(text)) = body.get_mut("text") {
        scrub_json_text(text);
    }
}

/// Parse a JSON text field and clear the strings under sensitive keys; an
/// unparsable text stays exactly as it was.
fn scrub_json_text(text: &mut String) {
    let Ok(mut parsed) = serde_json::from_str::<Value>(text) else {
        return;
    };
    scrub_sensitive_json(&mut parsed);
    if let Ok(encoded) = serde_json::to_string(&parsed) {
        *text = encoded;
    }
}

fn scrub_sensitive_json(value: &mut Value) {
    match value {
        Value::Object(map) => {
            for (key, child) in map.iter_mut() {
                if is_sensitive_api_name(key) {
                    clear_string_leaves(child);
                } else {
                    scrub_sensitive_json(child);
                }
            }
        }
        Value::Array(items) => {
            for child in items {
                scrub_sensitive_json(child);
            }
        }
        _ => {}
    }
}

fn clear_string_leaves(value: &mut Value) {
    match value {
        Value::String(text) => text.clear(),
        Value::Array(items) => {
            for child in items {
                clear_string_leaves(child);
            }
        }
        Value::Object(map) => {
            for child in map.values_mut() {
                clear_string_leaves(child);
            }
        }
        _ => {}
    }
}

/// Remove URL userinfo and empty the values of sensitive query parameters.
fn scrub_url(url: &str) -> String {
    let stripped = strip_url_userinfo(url);
    let Some(question) = stripped.find('?') else {
        return stripped;
    };
    let (head, rest) = stripped.split_at(question + 1);
    let (query, fragment) = match rest.find('#') {
        Some(index) => (&rest[..index], &rest[index..]),
        None => (rest, ""),
    };
    let pairs: Vec<String> = query
        .split('&')
        .map(|pair| match pair.find('=') {
            Some(equals) => {
                let name = &pair[..equals];
                if is_sensitive_api_name(name) {
                    format!("{name}=")
                } else {
                    pair.to_string()
                }
            }
            None => pair.to_string(),
        })
        .collect();
    format!("{head}{}{fragment}", pairs.join("&"))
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
    fn terminal_commands_only_keep_the_program_without_full_confirmation() {
        for (command, program) in [
            ("pwsh.exe -NoLogo", "pwsh.exe"),
            (
                r#""C:\My Shell\cmd.exe" /k startup.cmd"#,
                r#""C:\My Shell\cmd.exe""#,
            ),
            ("  %SystemRoot%\\cmd.exe\t/k echo", "%SystemRoot%\\cmd.exe"),
            ("\"unterminated --token hidden", ""),
            ("", ""),
        ] {
            assert_eq!(terminal_command(command).0, program);
        }
        assert!(sanitize_terminal(b"{broken".to_vec()).is_err());
    }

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
        assert_eq!(strip_url_userinfo("http://user@host"), "http://host");
    }

    #[test]
    fn leaves_urls_without_credentials_alone() {
        assert_eq!(
            strip_url_userinfo("http://host:8080/path"),
            "http://host:8080/path"
        );
        assert_eq!(strip_url_userinfo("host:8080"), "host:8080");
        assert_eq!(strip_url_userinfo(""), "");
        // An `@` in the path is not userinfo.
        assert_eq!(strip_url_userinfo("http://host/a@b"), "http://host/a@b");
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
            sanitize_file(
                "core.config",
                "config.json",
                config.clone(),
                BackupTier::Full
            )
            .unwrap(),
            config
        );
        assert_eq!(
            sanitize_file(
                "workspace.api",
                ".api-client/a.json",
                api.clone(),
                BackupTier::Full
            )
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
    fn api_scrub_clears_all_credential_fields() {
        let input = br#"{
            "environments": [{"id":"e1","variables":[{"key":"TOKEN","value":"env-secret","enabled":true},{"key":"BASE_URL","value":"https://x","enabled":true}]}],
            "requests": [{
                "url": "http://user:pass@example.test/a?token=qsecret&page=2#frag",
                "variables": [{"key":"privateVar","value":"var-secret","enabled":true}],
                "headers": [{"key":"Authorization","value":"Bearer h","enabled":true},{"key":"X-Ok","value":"keep","enabled":true}],
                "params": [{"key":"api_key","value":"psecret","enabled":true},{"key":"page","value":"2","enabled":true}],
                "body": {
                    "kind": "json",
                    "text": "{\"token\":\"jsecret\",\"nested\":{\"password\":{\"inner\":\"deep\"},\"ok\":\"keep\"},\"list\":[{\"secret\":\"s\"}]}",
                    "rows": [{"key":"password","value":"rsecret","enabled":true},{"key":"user","value":"u","enabled":true}],
                    "filePaths": {},
                    "rawContentType": ""
                },
                "responses": [{
                    "headers": [{"key":"Set-Cookie","value":"c","enabled":true},{"key":"X-Trace","value":"keep","enabled":true}],
                    "examples": [{"body":"{\"access_token\":\"abc\",\"ok\":\"yes\"}"}]
                }]
            }],
            "rawJson": {"url": "{{baseUrl}}/raw", "body": {"kind": "raw", "text": "{\"apikey\":\"raw-secret\"}", "rows": [], "filePaths": {}, "rawContentType": "application/json"}}
        }"#;
        let output = sanitize_file(
            "workspace.api",
            ".api-client/workspace.json",
            input.to_vec(),
            BackupTier::Standard,
        )
        .unwrap();
        let value: Value = serde_json::from_slice(&output).unwrap();
        let env = &value["environments"][0]["variables"];
        assert_eq!(env[0]["key"], "TOKEN");
        assert_eq!(env[0]["value"], "");
        assert_eq!(env[0]["enabled"], true);
        assert_eq!(env[1]["value"], "");
        let request = &value["requests"][0];
        assert_eq!(request["variables"][0]["value"], "");
        assert_eq!(request["headers"][0]["value"], "");
        assert_eq!(request["headers"][1]["value"], "keep");
        assert_eq!(request["params"][0]["value"], "");
        assert_eq!(request["params"][1]["value"], "2");
        assert_eq!(request["body"]["rows"][0]["value"], "");
        assert_eq!(request["body"]["rows"][1]["value"], "u");
        assert_eq!(request["url"], "http://example.test/a?token=&page=2#frag");
        let body: Value = serde_json::from_str(request["body"]["text"].as_str().unwrap()).unwrap();
        assert_eq!(body["token"], "");
        assert_eq!(body["nested"]["password"]["inner"], "");
        assert_eq!(body["nested"]["ok"], "keep");
        assert_eq!(body["list"][0]["secret"], "");
        assert_eq!(request["responses"][0]["headers"][0]["value"], "");
        assert_eq!(request["responses"][0]["headers"][1]["value"], "keep");
        let example: Value = serde_json::from_str(
            request["responses"][0]["examples"][0]["body"]
                .as_str()
                .unwrap(),
        )
        .unwrap();
        assert_eq!(example["access_token"], "");
        assert_eq!(example["ok"], "yes");
        let raw = &value["rawJson"]["body"];
        let raw_body: Value = serde_json::from_str(raw["text"].as_str().unwrap()).unwrap();
        assert_eq!(raw_body["apikey"], "");
        assert_eq!(value["rawJson"]["url"], "{{baseUrl}}/raw");
    }

    #[test]
    fn api_scrub_leaves_unparsable_body_text_alone() {
        let mut value = serde_json::json!({
            "body": { "kind": "json", "text": "not json {", "rows": [], "filePaths": {}, "rawContentType": "" }
        });
        scrub_api_value(&mut value);
        assert_eq!(value["body"]["text"], "not json {");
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
