//! Cross-module integration tests: structured responses and models persisted
//! through the workspace store feed the Mock server's route table after a
//! reload. The data directory is redirected to a temporary folder so the real
//! user workspace list is never touched.

use std::path::Path;
use std::sync::{Mutex, MutexGuard, OnceLock};

use api_core::commands::mock::engine as mock;
use api_core::test_api as core;
use serde_json::json;
use tempfile::TempDir;

/// `store::CONFIG_DIR` is a process-wide `OnceLock`, set once per test binary.
static CONFIG_DIR: OnceLock<TempDir> = OnceLock::new();

/// Serializes the tests: the workspace index file is shared within the binary.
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

fn example(name: &str, status: &str, body: &str) -> core::ApiResponseExample {
    core::ApiResponseExample {
        name: name.to_string(),
        status: status.to_string(),
        description: String::new(),
        success: status.starts_with('2'),
        body: body.to_string(),
        content_type: "application/json".to_string(),
    }
}

fn structured_tree(tree: &mut core::WorkspaceTree) {
    tree.schemas = vec![core::ApiSchema {
        name: "Pet".to_string(),
        schema: json!({
            "type": "object",
            "required": ["id", "name"],
            "properties": {
                "id": { "type": "integer", "format": "int64" },
                "name": { "type": "string" }
            }
        }),
    }];
    tree.collections = vec![core::CollectionNode {
        id: "pets".to_string(),
        name: "Pets".to_string(),
        children: Vec::new(),
        requests: vec![core::RequestDef {
            id: "get-pet".to_string(),
            name: "Get pet".to_string(),
            method: "GET".to_string(),
            url: "{{baseUrl}}/pets/{{id}}".to_string(),
            responses: vec![
                core::ApiResponse {
                    status: "200".to_string(),
                    name: "Found".to_string(),
                    description: "Returns one pet".to_string(),
                    content_type: "application/json".to_string(),
                    schema: json!({ "$ref": "#/components/schemas/Pet" }),
                    headers: vec![header("X-Mock", "pet")],
                    examples: vec![
                        example("cat", "200", r#"{"id":1,"name":"Milo"}"#),
                        example("dog", "200", r#"{"id":2,"name":"Rex"}"#),
                    ],
                },
                core::ApiResponse {
                    status: "404".to_string(),
                    name: "Missing".to_string(),
                    description: "No such pet".to_string(),
                    content_type: "application/json".to_string(),
                    schema: json!({ "$ref": "#/components/schemas/Pet" }),
                    headers: Vec::new(),
                    examples: vec![example("missing", "404", r#"{"id":0,"name":""}"#)],
                },
            ],
            ..Default::default()
        }],
    }];
}

fn incoming(method: &str, path: &str) -> mock::MockRequest {
    mock::MockRequest {
        method: method.to_string(),
        path: path.to_string(),
    }
}

#[test]
fn saved_structured_responses_feed_mock_routes_after_reload() {
    let (_guard, _dir) = setup();
    let meta = core::create("Mock Linked Workspace").unwrap();
    let mut tree = core::load(&meta.id).unwrap();
    structured_tree(&mut tree);
    assert_eq!(core::save(&meta.id, &tree, Some(0)).unwrap(), 1);

    let reloaded = core::load(&meta.id).unwrap();
    let saved = &reloaded.collections[0].requests[0];
    assert_eq!(saved.responses.len(), 2);
    assert_eq!(
        saved.responses[0].schema["$ref"],
        "#/components/schemas/Pet"
    );
    assert_eq!(
        saved.responses[0]
            .examples
            .iter()
            .map(|item| item.name.as_str())
            .collect::<Vec<_>>(),
        vec!["cat", "dog"]
    );

    let routes = mock::build_routes(&reloaded);
    let reply = mock::match_request(&incoming("GET", "/pets/42"), "", &routes).unwrap();
    assert_eq!(reply.status, 200);
    assert_eq!(reply.body, r#"{"id":1,"name":"Milo"}"#);
    assert!(reply.headers.contains(&header("X-Mock", "pet")));
    assert!(reply
        .headers
        .contains(&header("Content-Type", "application/json")));

    // Method mismatch and unknown paths miss.
    assert_eq!(
        mock::match_request(&incoming("POST", "/pets/42"), "", &routes),
        None
    );
    assert_eq!(
        mock::match_request(&incoming("GET", "/orders"), "", &routes),
        None
    );

    // A configured base path requires the request to carry the prefix.
    assert!(mock::match_request(&incoming("GET", "/api/pets/42"), "/api", &routes).is_some());
    assert_eq!(
        mock::match_request(&incoming("GET", "/pets/42"), "/api", &routes),
        None
    );

    core::delete(&meta.id).unwrap();
}

#[test]
fn configure_accepts_a_reloaded_structured_tree() {
    let (_guard, _dir) = setup();
    let meta = core::create("Mock Configure Workspace").unwrap();
    let mut tree = core::load(&meta.id).unwrap();
    structured_tree(&mut tree);
    core::save(&meta.id, &tree, Some(0)).unwrap();

    let reloaded = core::load(&meta.id).unwrap();
    let status = mock::configure(reloaded).unwrap();
    assert!(!status.running);
    assert!(status.error.is_none());

    core::delete(&meta.id).unwrap();
}
