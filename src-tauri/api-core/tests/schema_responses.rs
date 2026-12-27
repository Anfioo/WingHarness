//! Integration tests for structured response and data-model payloads, plus
//! their persistence inside a workspace tree. The data directory is redirected
//! to a `tempfile::tempdir()` before first use, mirroring `tests/workspace.rs`.

use std::path::Path;
use std::sync::{Mutex, MutexGuard, OnceLock};

use api_core::test_api as core;
use api_core::AppError;
use serde_json::{json, Value};
use tempfile::TempDir;

/// `store::CONFIG_DIR` is a process-wide `OnceLock`, so it can only be set once
/// per test binary.
static CONFIG_DIR: OnceLock<TempDir> = OnceLock::new();

/// Serializes the tests: each one reads and writes the shared `workspaces.json`
/// index, which would otherwise race.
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

fn header(key: &str, value: &str) -> core::KeyValue {
    core::KeyValue {
        key: key.to_string(),
        value: value.to_string(),
        enabled: true,
    }
}

fn example(name: &str, status: &str, body: &str, success: bool) -> core::ApiResponseExample {
    core::ApiResponseExample {
        name: name.to_string(),
        status: status.to_string(),
        description: format!("{name} example"),
        success,
        body: body.to_string(),
        content_type: "application/json".to_string(),
    }
}

/// A 200 response with an inline schema and two named examples.
fn inline_ok_response() -> core::ApiResponse {
    core::ApiResponse {
        status: "200".to_string(),
        name: "Pet found".to_string(),
        description: "Returns a single pet".to_string(),
        content_type: "application/json".to_string(),
        schema: json!({
            "type": "object",
            "required": ["id", "name"],
            "properties": {
                "id": { "type": "integer", "format": "int64", "example": 1 },
                "name": { "type": "string" },
                "status": { "type": "string", "enum": ["available", "pending", "sold"] }
            }
        }),
        headers: vec![header("X-Request-Id", "req-200")],
        examples: vec![
            example(
                "available",
                "200",
                r#"{"id":1,"name":"Rex","status":"available"}"#,
                true,
            ),
            example(
                "sold",
                "200",
                r#"{"id":1,"name":"Rex","status":"sold"}"#,
                true,
            ),
        ],
    }
}

/// A failure response whose schema points at a workspace model via `$ref`.
fn ref_response(status: &str, model: &str) -> core::ApiResponse {
    core::ApiResponse {
        status: status.to_string(),
        name: format!("{status} response"),
        description: format!("Error payload for status {status}"),
        content_type: "application/json".to_string(),
        schema: json!({ "$ref": model }),
        headers: vec![header("X-Error-Code", status)],
        examples: vec![example(
            "default",
            status,
            &format!(r#"{{"code":"{status}","message":"error"}}"#),
            false,
        )],
    }
}

/// A 500 response with an inline schema (no `$ref`).
fn server_error_response() -> core::ApiResponse {
    core::ApiResponse {
        status: "500".to_string(),
        name: "Server error".to_string(),
        description: "Unexpected server failure".to_string(),
        content_type: "application/json".to_string(),
        schema: json!({
            "type": "object",
            "required": ["message"],
            "properties": {
                "message": { "type": "string" },
                "traceId": { "type": "string", "format": "uuid" }
            }
        }),
        headers: vec![header("Retry-After", "60")],
        examples: vec![example(
            "internal",
            "500",
            r#"{"message":"internal error","traceId":"00000000-0000-0000-0000-000000000000"}"#,
            false,
        )],
    }
}

fn sample_schemas() -> Vec<core::ApiSchema> {
    vec![
        core::ApiSchema {
            name: "Pet".to_string(),
            schema: json!({
                "type": "object",
                "description": "A pet in the store",
                "required": ["id", "name"],
                "properties": {
                    "id": { "type": "integer", "format": "int64", "example": 1 },
                    "name": { "type": "string", "example": "Rex" },
                    "tags": {
                        "type": "array",
                        "items": { "$ref": "Tag" }
                    }
                }
            }),
        },
        core::ApiSchema {
            name: "ApiError".to_string(),
            schema: json!({
                "type": "object",
                "properties": {
                    "code": { "type": "string" },
                    "message": { "type": "string" }
                }
            }),
        },
    ]
}

fn expected_responses() -> Vec<core::ApiResponse> {
    vec![
        inline_ok_response(),
        ref_response("404", "ApiError"),
        server_error_response(),
    ]
}

#[test]
fn api_response_example_json_round_trip_uses_camel_case() {
    let original = example("available", "200", r#"{"id":1,"name":"Rex"}"#, true);
    let value = serde_json::to_value(&original).unwrap();
    assert_eq!(value["name"], "available");
    assert_eq!(value["status"], "200");
    assert_eq!(value["description"], "available example");
    assert_eq!(value["success"], true);
    assert_eq!(value["body"], r#"{"id":1,"name":"Rex"}"#);
    assert_eq!(value["contentType"], "application/json");
    assert!(value.get("content_type").is_none());

    let decoded: core::ApiResponseExample = serde_json::from_value(value).unwrap();
    assert_eq!(decoded, original);
}

#[test]
fn api_response_json_round_trip_preserves_inline_schema_headers_and_examples() {
    let original = inline_ok_response();
    let value = serde_json::to_value(&original).unwrap();
    assert_eq!(value["status"], "200");
    assert_eq!(value["name"], "Pet found");
    assert_eq!(value["contentType"], "application/json");
    assert_eq!(value["headers"][0]["key"], "X-Request-Id");
    assert_eq!(value["examples"].as_array().unwrap().len(), 2);
    assert_eq!(value["examples"][0]["name"], "available");
    assert_eq!(value["schema"]["properties"]["id"]["format"], "int64");
    assert_eq!(
        value["schema"]["properties"]["status"]["enum"][0],
        "available"
    );
    assert!(value.get("content_type").is_none());

    let decoded: core::ApiResponse = serde_json::from_value(value).unwrap();
    assert_eq!(decoded, original);
}

#[test]
fn api_response_and_schema_round_trip_preserve_model_refs() {
    let response = ref_response("404", "ApiError");
    let value = serde_json::to_value(&response).unwrap();
    assert_eq!(value["schema"]["$ref"], "ApiError");
    assert_eq!(
        serde_json::from_value::<core::ApiResponse>(value).unwrap(),
        response
    );

    for schema in sample_schemas() {
        let value = serde_json::to_value(&schema).unwrap();
        assert_eq!(value["name"], schema.name);
        let decoded: core::ApiSchema = serde_json::from_value(value).unwrap();
        assert_eq!(decoded, schema);
    }
    let pet = &sample_schemas()[0];
    assert_eq!(pet.schema["properties"]["tags"]["items"]["$ref"], "Tag");
}

#[test]
fn partial_dto_json_defaults_missing_fields() {
    assert_eq!(
        serde_json::from_value::<core::ApiResponseExample>(json!({})).unwrap(),
        core::ApiResponseExample::default()
    );
    assert_eq!(
        serde_json::from_value::<core::ApiSchema>(json!({})).unwrap(),
        core::ApiSchema::default()
    );
    assert_eq!(
        serde_json::from_value::<core::ApiResponse>(json!({ "status": "204" })).unwrap(),
        core::ApiResponse {
            status: "204".to_string(),
            ..Default::default()
        }
    );
    assert_eq!(
        serde_json::from_value::<core::RequestDef>(json!({ "id": "req-1" })).unwrap(),
        core::RequestDef {
            id: "req-1".to_string(),
            ..Default::default()
        }
    );
}

#[test]
fn workspace_save_load_round_trip_preserves_schemas_and_responses() {
    let (_guard, dir) = setup();
    let meta = core::create("Schema Workspace").unwrap();
    let mut tree = core::load(&meta.id).unwrap();

    tree.schemas = sample_schemas();
    tree.collections.push(core::CollectionNode {
        id: "col-1".to_string(),
        name: "Pets".to_string(),
        children: Vec::new(),
        requests: vec![core::RequestDef {
            id: "req-1".to_string(),
            name: "Get pet".to_string(),
            method: "GET".to_string(),
            url: "https://example.com/pets/1".to_string(),
            responses: expected_responses(),
            ..Default::default()
        }],
    });

    let revision = core::save(&meta.id, &tree, Some(0)).unwrap();
    assert_eq!(revision, 1);

    let reloaded = core::load(&meta.id).unwrap();
    assert_eq!(reloaded.revision, 1);
    assert_eq!(reloaded.schemas, tree.schemas);
    assert_eq!(reloaded.collections, tree.collections);
    let responses = &reloaded.collections[0].requests[0].responses;
    assert_eq!(responses.len(), 3);
    assert_eq!(responses[0].status, "200");
    assert_eq!(responses[0].examples.len(), 2);
    assert_eq!(responses[1].status, "404");
    assert_eq!(responses[1].schema["$ref"], "ApiError");
    assert_eq!(responses[2].status, "500");

    // Verify the on-disk document uses the same camelCase wire keys.
    let raw = std::fs::read_to_string(dir.join(format!("{}.json", meta.id))).unwrap();
    let disk: Value = serde_json::from_str(&raw).unwrap();
    assert_eq!(disk["schemas"][0]["name"], "Pet");
    assert_eq!(
        disk["collections"][0]["requests"][0]["responses"][0]["status"],
        "200"
    );
    assert_eq!(
        disk["collections"][0]["requests"][0]["responses"][0]["contentType"],
        "application/json"
    );
    assert_eq!(
        disk["collections"][0]["requests"][0]["responses"][1]["schema"]["$ref"],
        "ApiError"
    );

    core::delete(&meta.id).unwrap();
}

#[test]
fn stale_expected_revision_returns_conflict_without_overwriting() {
    let (_guard, _dir) = setup();
    let meta = core::create("Conflict Workspace").unwrap();
    let mut tree = core::load(&meta.id).unwrap();
    tree.schemas = sample_schemas();
    tree.collections.push(core::CollectionNode {
        id: "col-conflict".to_string(),
        name: "Pets".to_string(),
        children: Vec::new(),
        requests: vec![core::RequestDef {
            id: "req-conflict".to_string(),
            responses: expected_responses(),
            ..Default::default()
        }],
    });
    assert_eq!(core::save(&meta.id, &tree, Some(0)).unwrap(), 1);

    let mut stale = tree.clone();
    stale.schemas.clear();
    stale.collections.clear();
    let error = core::save(&meta.id, &stale, Some(0)).unwrap_err();
    assert!(matches!(error, AppError::Conflict), "got {error:?}");

    let stored = core::load(&meta.id).unwrap();
    assert_eq!(stored.revision, 1);
    assert_eq!(stored.schemas, tree.schemas);
    assert_eq!(stored.collections, tree.collections);

    // Saving with the current revision succeeds and advances it.
    let mut next = stored;
    next.schemas.pop();
    assert_eq!(core::save(&meta.id, &next, Some(1)).unwrap(), 2);
    assert_eq!(core::load(&meta.id).unwrap().schemas.len(), 1);

    core::delete(&meta.id).unwrap();
}

#[test]
fn legacy_workspace_json_deserializes_missing_fields_as_empty() {
    let (_guard, dir) = setup();
    let meta = core::create("Legacy Workspace").unwrap();
    let legacy = json!({
        "id": meta.id,
        "name": "Legacy API",
        "revision": 0,
        "collections": [{
            "id": "col-legacy",
            "name": "Old",
            "children": [],
            "requests": [{
                "id": "req-legacy",
                "name": "Old request",
                "method": "GET",
                "url": "https://example.com/old",
                "responseExamples": [{ "status": "200", "body": "legacy" }]
            }]
        }],
        "updatedAt": "2026-01-01T00:00:00Z"
    });
    std::fs::write(
        dir.join(format!("{}.json", meta.id)),
        serde_json::to_vec_pretty(&legacy).unwrap(),
    )
    .unwrap();

    let tree = core::load(&meta.id).unwrap();
    assert_eq!(tree.name, "Legacy API");
    assert!(tree.schemas.is_empty());
    assert_eq!(tree.environments.len(), 1);
    assert_eq!(tree.environments[0].name, "Default");
    let request = &tree.collections[0].requests[0];
    assert!(request.responses.is_empty());

    // A save persists the backfilled defaults cleanly.
    assert_eq!(core::save(&meta.id, &tree, Some(0)).unwrap(), 1);
    let reloaded = core::load(&meta.id).unwrap();
    assert!(reloaded.schemas.is_empty());
    assert!(reloaded.collections[0].requests[0].responses.is_empty());

    core::delete(&meta.id).unwrap();
}
