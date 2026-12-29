//! Integration tests for the Kivo ↔ workspace bridge: six-format import and
//! export round trips, redaction switches, non-HTTP skipping, optimistic lock
//! conflicts, and the 8 MiB export write cap.

use std::collections::HashMap;
use std::fs;
use std::path::Path;
use std::sync::{Mutex, MutexGuard, OnceLock};

use api_core::commands::kivo::{api_export_build, api_export_write_file, api_import_parse};
use api_core::kivo::{build_export_document, parse_import_content};
use api_core::models::{
    Auth, AuthKind, BodyKind, CollectionNode, ExportOptions, ExportSource, ImportOptions,
    ImportResult, KivoImportTarget, RequestBody, RequestDef, WorkspaceTree,
};
use api_core::test_api as core;
use api_core::AppError;
use chrono::Utc;
use tempfile::TempDir;

/// Shared temp data dir for the workspace tests (`CONFIG_DIR` is a `OnceLock`).
static CONFIG_DIR: OnceLock<TempDir> = OnceLock::new();
static SERIAL: Mutex<()> = Mutex::new(());

fn setup() -> (MutexGuard<'static, ()>, &'static Path) {
    let guard = SERIAL
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    let dir = CONFIG_DIR
        .get_or_init(|| {
            let dir = tempfile::tempdir().unwrap();
            core::CONFIG_DIR
                .set(dir.path().to_path_buf())
                .expect("no other test claims CONFIG_DIR");
            dir
        })
        .path();
    (guard, dir)
}

fn runtime() -> tokio::runtime::Runtime {
    tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .unwrap()
}

fn parse(content: &str) -> api_core::models::ImportParseResult {
    parse_import_content(
        content,
        &KivoImportTarget {
            scope: "workspace".to_string(),
            collection_id: None,
            name_prefix: String::new(),
        },
    )
    .unwrap()
}

fn export_options(format: &str, yaml: bool) -> ExportOptions {
    ExportOptions {
        format: format.to_string(),
        yaml,
        exclude_env_contained_fields: false,
        replace_env_vars_with_values: false,
        env_vars: HashMap::new(),
    }
}

fn count_requests(nodes: &[CollectionNode]) -> usize {
    nodes
        .iter()
        .map(|node| node.requests.len() + count_requests(&node.children))
        .sum()
}

fn sample_tree() -> WorkspaceTree {
    let request = RequestDef {
        id: "req-1".to_string(),
        name: "List users".to_string(),
        method: "GET".to_string(),
        url: "https://api.example.com/users".to_string(),
        params: vec![core::KeyValue {
            key: "page".to_string(),
            value: "1".to_string(),
            enabled: true,
        }],
        headers: vec![core::KeyValue {
            key: "Accept".to_string(),
            value: "application/json".to_string(),
            enabled: true,
        }],
        body: RequestBody {
            kind: BodyKind::Json,
            text: r#"{"active":true}"#.to_string(),
            ..Default::default()
        },
        ..Default::default()
    };
    WorkspaceTree {
        id: "ws-1".to_string(),
        name: "Sample API".to_string(),
        revision: 0,
        schemas: Vec::new(),
        collections: vec![CollectionNode {
            id: "col-1".to_string(),
            name: "Users".to_string(),
            children: vec![CollectionNode {
                id: "col-1-1".to_string(),
                name: "Admin".to_string(),
                children: Vec::new(),
                requests: vec![RequestDef {
                    id: "req-2".to_string(),
                    name: "Delete user".to_string(),
                    method: "DELETE".to_string(),
                    url: "https://api.example.com/users/1".to_string(),
                    ..Default::default()
                }],
            }],
            requests: vec![request],
        }],
        environments: Vec::new(),
        updated_at: Utc::now(),
    }
}

const KIVO_JSON: &str = r#"{
  "kivo": "1.0",
  "type": "collection",
  "collection": {
    "name": "Kivo Demo",
    "requests": [
      { "name": "Get items", "method": "GET", "url": "https://example.com/items" }
    ]
  }
}"#;

const POSTMAN_JSON: &str = r#"{
  "info": { "name": "Postman Demo", "schema": "https://schema.getpostman.com/json/collection/v2.1.0/collection.json" },
  "item": [
    { "name": "Get item", "request": { "method": "GET", "url": "https://example.com/items/1" } }
  ]
}"#;

const INSOMNIA_JSON: &str = r#"{
  "_type": "export",
  "__export_format": 4,
  "resources": [
    { "_id": "wrk_1", "_type": "workspace", "name": "Insomnia Demo" },
    { "_id": "req_1", "_type": "request", "parentId": "wrk_1", "name": "Ping", "method": "GET", "url": "https://example.com/ping" }
  ]
}"#;

const OPENAPI3_JSON: &str = r#"{
  "openapi": "3.0.0",
  "info": { "title": "OpenAPI Demo", "version": "1.0.0" },
  "paths": { "/pets": { "get": { "summary": "List pets", "responses": { "200": { "description": "OK" } } } } }
}"#;

const SWAGGER2_JSON: &str = r#"{
  "swagger": "2.0",
  "info": { "title": "Swagger Demo", "version": "1.0.0" },
  "paths": { "/orders": { "post": { "summary": "Create order", "responses": { "200": { "description": "OK" } } } } }
}"#;

const BRUNO_JSON: &str = r#"{
  "opencollection": "1.0.0",
  "info": { "name": "Bruno Demo" },
  "items": [
    { "info": { "name": "Fetch", "type": "http" }, "http": { "method": "GET", "url": "https://example.com/fetch" } }
  ]
}"#;

/// The six user-visible formats plus detected-format markers.
const FORMATS: &[(&str, &str)] = &[
    ("kivo", "kivo"),
    ("postman", "postman"),
    ("insomnia", "insomnia"),
    ("openapi3.0", "openapi3"),
    ("swagger2.0", "swagger2"),
    ("bruno", "bruno"),
];

fn sample_for(format: &str) -> &'static str {
    match format {
        "kivo" => KIVO_JSON,
        "postman" => POSTMAN_JSON,
        "insomnia" => INSOMNIA_JSON,
        "openapi3.0" => OPENAPI3_JSON,
        "swagger2.0" => SWAGGER2_JSON,
        "bruno" => BRUNO_JSON,
        other => panic!("unknown format {other}"),
    }
}

#[test]
fn six_formats_import_as_json_and_yaml() {
    for &(format, detected) in FORMATS {
        let json_result = parse(sample_for(format));
        assert_eq!(json_result.detected_format, detected, "format {format}");
        assert_eq!(
            count_requests(&json_result.result.collections),
            1,
            "format {format}"
        );

        let value: serde_json::Value = serde_json::from_str(sample_for(format)).unwrap();
        let yaml = serde_yaml::to_string(&value).unwrap();
        let yaml_result = parse(&yaml);
        assert_eq!(
            yaml_result.detected_format, detected,
            "yaml format {format}"
        );
        assert_eq!(
            count_requests(&yaml_result.result.collections),
            1,
            "yaml format {format}"
        );
    }
}

#[test]
fn six_formats_export_and_reimport_roundtrip() {
    let tree = sample_tree();
    for &(format, detected) in FORMATS {
        for &yaml in &[false, true] {
            let options = export_options(format, yaml);
            let built = build_export_document(&tree, &ExportSource::default(), &options).unwrap();
            assert_eq!(built.format, format);
            assert!(!built.content.is_empty());
            let expected_name = match format {
                "kivo" => format!("{}.json", tree.name),
                "bruno" => "Sample API.yml".to_string(),
                "postman" | "insomnia" => "Sample API.json".to_string(),
                "openapi3.0" | "swagger2.0" if yaml => format!("{}.yaml", tree.name),
                "openapi3.0" | "swagger2.0" => format!("{}.json", tree.name),
                other => panic!("unexpected format {other}"),
            };
            assert_eq!(built.filename, expected_name, "format {format} yaml {yaml}");
            assert!(serde_yaml::from_str::<serde_json::Value>(&built.content).is_ok());
            let parsed = parse(&built.content);
            assert_eq!(
                parsed.detected_format, detected,
                "format {format} yaml {yaml}"
            );
            assert_eq!(
                count_requests(&parsed.result.collections),
                2,
                "format {format} yaml {yaml}"
            );
        }
    }
}

#[test]
fn export_scope_selects_workspace_collection_and_request() {
    let tree = sample_tree();
    let all = build_export_document(
        &tree,
        &ExportSource::default(),
        &export_options("kivo", false),
    )
    .unwrap();
    assert_eq!(count_requests(&parse(&all.content).result.collections), 2);

    let collection = build_export_document(
        &tree,
        &ExportSource {
            scope: "collection".to_string(),
            collection_id: Some("col-1-1".to_string()),
            request_id: None,
        },
        &export_options("kivo", false),
    )
    .unwrap();
    let parsed = parse(&collection.content);
    assert_eq!(count_requests(&parsed.result.collections), 1);
    assert_eq!(parsed.result.collections[0].requests[0].name, "Delete user");

    let single = build_export_document(
        &tree,
        &ExportSource {
            scope: "request".to_string(),
            collection_id: None,
            request_id: Some("req-1".to_string()),
        },
        &export_options("kivo", false),
    )
    .unwrap();
    let parsed = parse(&single.content);
    assert_eq!(count_requests(&parsed.result.collections), 1);
    assert_eq!(parsed.result.collections[0].requests[0].name, "List users");

    let missing = build_export_document(
        &tree,
        &ExportSource {
            scope: "collection".to_string(),
            collection_id: Some("does-not-exist".to_string()),
            request_id: None,
        },
        &export_options("kivo", false),
    )
    .unwrap_err();
    assert!(matches!(missing, AppError::NotFound(_)), "got {missing:?}");
}

#[test]
fn non_http_requests_are_skipped_with_warnings() {
    let payload = serde_json::json!({
        "kivo": "1.0",
        "type": "collection",
        "collection": {
            "name": "Mixed",
            "requests": [
                { "name": "HTTP one", "requestMode": "http", "method": "GET", "url": "https://example.com" },
                { "name": "gRPC one", "requestMode": "grpc", "grpcMethodPath": "/pkg.Service/Call" },
                { "name": "WS one", "requestMode": "websocket", "url": "wss://example.com" }
            ]
        }
    });
    let parsed = parse_import_content(&payload.to_string(), &KivoImportTarget::default()).unwrap();
    assert_eq!(parsed.detected_format, "kivo");
    assert_eq!(parsed.skipped_non_http, 2);
    assert_eq!(parsed.warnings.len(), 2);
    assert_eq!(count_requests(&parsed.result.collections), 1);
    assert_eq!(parsed.result.collections[0].requests[0].name, "HTTP one");
}

#[test]
fn curl_text_is_rejected_for_frontend_parsing() {
    let error =
        parse_import_content("curl https://example.com", &KivoImportTarget::default()).unwrap_err();
    assert!(error.to_string().contains("frontend cURL parser"));
}

#[test]
fn import_prefix_is_applied_to_top_level_name() {
    let target = KivoImportTarget {
        scope: "workspace".to_string(),
        collection_id: None,
        name_prefix: "[Imported] ".to_string(),
    };
    let parsed = parse_import_content(KIVO_JSON, &target).unwrap();
    assert_eq!(parsed.result.collections[0].name, "[Imported] Kivo Demo");
}

#[test]
fn apply_import_optimistic_lock_accepts_current_and_rejects_stale() {
    let (_guard, _dir) = setup();
    let meta = core::create("Lock Target").unwrap();
    let parsed = parse(POSTMAN_JSON);

    let applied = core::apply_import(
        &meta.id,
        ImportResult {
            collections: parsed.result.collections.clone(),
            warnings: Vec::new(),
            base_url: String::new(),
            schemas: Vec::new(),
        },
        ImportOptions::default(),
        Some(0),
    )
    .unwrap();
    assert_eq!(applied.revision, 1);
    assert_eq!(applied.added, 1);

    let error = core::apply_import(
        &meta.id,
        ImportResult::default(),
        ImportOptions::default(),
        Some(0),
    )
    .unwrap_err();
    assert!(matches!(error, AppError::Conflict), "got {error:?}");
    assert_eq!(core::load(&meta.id).unwrap().revision, 1);

    core::delete(&meta.id).unwrap();
}

#[test]
fn import_document_above_8_mib_is_rejected() {
    let oversized = format!(
        r#"{{"kivo":"1.0","padding":"{}"}}"#,
        "x".repeat(8 * 1024 * 1024)
    );
    let error = parse_import_content(&oversized, &KivoImportTarget::default()).unwrap_err();
    assert!(error.to_string().contains("8 MiB"), "got {error}");
}

#[test]
fn export_write_file_enforces_8_mib_cap_and_reads_back() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("collection.json");
    let over_limit = "x".repeat(8 * 1024 * 1024 + 1);

    let error = runtime()
        .block_on(api_export_write_file(
            path.to_string_lossy().into_owned(),
            over_limit,
        ))
        .unwrap_err();
    assert!(error.to_string().contains("limit"));
    assert!(!path.exists());

    let text = r#"{"kivo":"1.0"}"#;
    let file = runtime()
        .block_on(api_export_write_file(
            path.to_string_lossy().into_owned(),
            text.to_string(),
        ))
        .unwrap();
    assert_eq!(file.text, text);
    assert_eq!(file.bytes, text.len() as u64);
    assert_eq!(fs::read_to_string(&path).unwrap(), text);
}

#[test]
fn tauri_commands_parse_and_build_from_workspace() {
    let (_guard, _dir) = setup();
    let meta = core::create("Command Target").unwrap();

    let preview = runtime()
        .block_on(api_import_parse(
            KIVO_JSON.to_string(),
            KivoImportTarget::default(),
        ))
        .unwrap();
    assert_eq!(preview.detected_format, "kivo");
    assert_eq!(count_requests(&preview.result.collections), 1);

    let applied =
        core::apply_import(&meta.id, preview.result, ImportOptions::default(), Some(0)).unwrap();
    assert_eq!(applied.revision, 1);

    let built = runtime()
        .block_on(api_export_build(
            meta.id.clone(),
            ExportSource::default(),
            export_options("postman", false),
        ))
        .unwrap();
    assert_eq!(built.format, "postman");
    assert_eq!(count_requests(&parse(&built.content).result.collections), 1);

    core::delete(&meta.id).unwrap();
}

#[test]
fn request_fields_survive_bridge_roundtrip() {
    let request = RequestDef {
        id: "req-1".to_string(),
        name: "Create".to_string(),
        method: "post".to_string(),
        url: "https://api.example.com/items".to_string(),
        params: vec![core::KeyValue {
            key: "dryRun".to_string(),
            value: "true".to_string(),
            enabled: false,
        }],
        headers: vec![core::KeyValue {
            key: "Content-Type".to_string(),
            value: "application/json".to_string(),
            enabled: true,
        }],
        body: RequestBody {
            kind: BodyKind::Json,
            text: r#"{"name":"demo"}"#.to_string(),
            ..Default::default()
        },
        auth: Auth {
            kind: AuthKind::Bearer,
            token: "{{token}}".to_string(),
            ..Default::default()
        },
        timeout_ms: Some(12_000),
        follow_redirects: Some(false),
        ..Default::default()
    };
    let tree = WorkspaceTree {
        id: "ws-1".to_string(),
        name: "API".to_string(),
        revision: 0,
        schemas: Vec::new(),
        collections: vec![CollectionNode {
            id: String::new(),
            name: "Root".to_string(),
            children: vec![CollectionNode {
                id: String::new(),
                name: "Nested".to_string(),
                children: Vec::new(),
                requests: vec![request.clone()],
            }],
            requests: Vec::new(),
        }],
        environments: Vec::new(),
        updated_at: Utc::now(),
    };

    let built = build_export_document(
        &tree,
        &ExportSource::default(),
        &export_options("kivo", false),
    )
    .unwrap();
    let parsed = parse(&built.content);
    assert_eq!(
        parsed.result.collections.len(),
        1,
        "content={}",
        built.content
    );
    assert_eq!(
        count_requests(&parsed.result.collections),
        1,
        "content={}",
        built.content
    );
    let imported = &parsed.result.collections[0].children[0].requests[0];
    assert_eq!(imported.method, "POST");
    assert_eq!(imported.url, request.url);
    assert_eq!(imported.params, request.params);
    assert_eq!(imported.headers, request.headers);
    assert_eq!(imported.body, request.body);
    assert_eq!(imported.auth, request.auth);
    assert_eq!(imported.timeout_ms, request.timeout_ms);
    assert_eq!(imported.follow_redirects, request.follow_redirects);
}

#[test]
fn redaction_switches_and_plaintext_credential_warning() {
    let mut tree = sample_tree();
    tree.collections[0].requests[0].auth = Auth {
        kind: AuthKind::Bearer,
        token: "plain-secret".to_string(),
        ..Default::default()
    };

    let options = export_options("kivo", false);
    let built = build_export_document(&tree, &ExportSource::default(), &options).unwrap();
    assert!(built.warning_plain_credentials);
    assert!(built.content.contains("plain-secret"));

    let mut redact = export_options("kivo", false);
    redact.exclude_env_contained_fields = true;
    let built = build_export_document(&tree, &ExportSource::default(), &redact).unwrap();
    assert!(built.warning_plain_credentials);
    assert!(built.content.contains("plain-secret"));

    tree.collections[0].requests[0].auth = Auth {
        kind: AuthKind::Bearer,
        token: "{{token}}".to_string(),
        ..Default::default()
    };
    let mut env = export_options("kivo", false);
    env.exclude_env_contained_fields = true;
    env.env_vars
        .insert("token".to_string(), "resolved-secret".to_string());
    let built = build_export_document(&tree, &ExportSource::default(), &env).unwrap();
    assert!(!built.warning_plain_credentials);
    assert!(!built.content.contains("{{token}}"));
    assert!(!built.content.contains("resolved-secret"));

    tree.collections[0].requests[0].auth = Auth {
        kind: AuthKind::None,
        ..Default::default()
    };
    let built = build_export_document(&tree, &ExportSource::default(), &options).unwrap();
    assert!(!built.warning_plain_credentials);
}

/// When both redaction switches are on, `exclude_env_contained_fields` checks
/// the original template (before substitution) and clears that field, so a
/// resolved environment secret is never written out.
#[test]
fn replace_env_vars_with_values_substitutes_the_active_environment() {
    let mut tree = sample_tree();
    tree.collections[0].requests[0].headers[0].value = "{{apiKey}}".to_string();
    tree.collections[0].requests[0].auth = Auth {
        kind: AuthKind::ApiKey,
        api_key_name: "X-API-Key".to_string(),
        api_key_value: "{{apiKey}}".to_string(),
        ..Default::default()
    };

    let mut options = export_options("kivo", false);
    options.replace_env_vars_with_values = true;
    options
        .env_vars
        .insert("apiKey".to_string(), "resolved-secret".to_string());
    let built = build_export_document(&tree, &ExportSource::default(), &options).unwrap();
    assert!(built.content.contains("resolved-secret"));
    assert!(!built.content.contains("{{apiKey}}"));
    assert!(!built.warning_plain_credentials);

    // `exclude_env_contained_fields` alone strips fields carrying a template.
    options.replace_env_vars_with_values = false;
    options.exclude_env_contained_fields = true;
    let built = build_export_document(&tree, &ExportSource::default(), &options).unwrap();
    assert!(!built.content.contains("{{apiKey}}"));
    assert!(!built.content.contains("resolved-secret"));
}

#[test]
fn redaction_applies_to_every_export_format() {
    let mut tree = sample_tree();
    tree.collections[0].requests[0].auth = Auth {
        kind: AuthKind::Bearer,
        token: "{{token}}".to_string(),
        ..Default::default()
    };
    let mut options = export_options("kivo", false);
    options.exclude_env_contained_fields = true;
    options
        .env_vars
        .insert("token".to_string(), "resolved-secret".to_string());

    for &(format, _) in FORMATS {
        options.format = format.to_string();
        let built = build_export_document(&tree, &ExportSource::default(), &options).unwrap();
        assert!(
            !built.content.contains("{{token}}"),
            "template leaked in {format}"
        );
        assert!(
            !built.content.contains("resolved-secret"),
            "resolved secret leaked in {format}"
        );
    }
}
