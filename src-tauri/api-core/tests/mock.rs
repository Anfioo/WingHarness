//! Integration tests for the loopback Mock server's route matching, example
//! selection, snapshot refresh and lifecycle. Tests that bind a real TCP port
//! are marked `#[ignore]` so `cargo test -p api-core` stays free of socket races.

use api_core::commands::mock as commands;
use api_core::commands::mock::engine::{self as mock, MockReply, MockRequest};
use api_core::test_api as core;
use serde_json::json;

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

fn response(status: &str, body: &str, headers: Vec<core::KeyValue>) -> core::ApiResponse {
    core::ApiResponse {
        status: status.to_string(),
        name: String::new(),
        description: String::new(),
        content_type: "application/json".to_string(),
        schema: json!({}),
        headers,
        examples: vec![example("default", status, body)],
    }
}

fn request(method: &str, url: &str, responses: Vec<core::ApiResponse>) -> core::RequestDef {
    core::RequestDef {
        id: format!("{method} {url}"),
        name: String::new(),
        method: method.to_string(),
        url: url.to_string(),
        responses,
        ..Default::default()
    }
}

fn workspace(requests: Vec<core::RequestDef>) -> core::WorkspaceTree {
    core::WorkspaceTree {
        id: "mock-test".to_string(),
        name: "Mock test".to_string(),
        revision: 0,
        collections: vec![core::CollectionNode {
            id: "root".to_string(),
            name: "Root".to_string(),
            requests,
            children: vec![],
        }],
        environments: vec![],
        schemas: vec![],
        updated_at: chrono::Utc::now(),
    }
}

fn incoming(method: &str, path: &str) -> MockRequest {
    MockRequest {
        method: method.to_string(),
        path: path.to_string(),
    }
}

fn expected(status: u16, body: &str, headers: Vec<core::KeyValue>) -> MockReply {
    MockReply {
        status,
        status_text: match status {
            200 => "OK",
            201 => "Created",
            404 => "Not Found",
            _ => "OK",
        }
        .to_string(),
        headers,
        body: body.to_string(),
    }
}

#[test]
fn matches_method_and_path_and_returns_first_example() {
    let tree = workspace(vec![request(
        "GET",
        "{{baseUrl}}/pets/{{id}}",
        vec![
            response("200", "{\"id\":1}", vec![header("X-Mock", "pet")]),
            response("404", "{\"error\":\"missing\"}", vec![]),
        ],
    )]);
    let routes = mock::build_routes(&tree);
    let reply = mock::match_request(&incoming("GET", "/pets/42"), "", &routes);
    assert_eq!(
        reply,
        Some(expected(
            200,
            "{\"id\":1}",
            vec![
                header("X-Mock", "pet"),
                header("Content-Type", "application/json"),
            ]
        ))
    );
    assert_eq!(
        mock::match_request(&incoming("POST", "/pets/42"), "", &routes),
        None
    );
}

#[test]
fn base_path_prefix_and_query_are_handled() {
    let tree = workspace(vec![request(
        "GET",
        "http://api.example.com/pets",
        vec![response("200", "[]", vec![])],
    )]);
    let routes = mock::build_routes(&tree);
    let reply = mock::match_request(&incoming("GET", "/v1/pets?limit=10"), "/v1/", &routes);
    assert_eq!(
        reply,
        Some(expected(
            200,
            "[]",
            vec![header("Content-Type", "application/json")]
        ))
    );
    // `basePath` must match on a segment boundary.
    assert_eq!(
        mock::match_request(&incoming("GET", "/v10/pets"), "/v1", &routes),
        None
    );
}

#[test]
fn literal_route_wins_over_path_parameter() {
    let tree = workspace(vec![
        request(
            "GET",
            "{{baseUrl}}/pets/{id}",
            vec![response("200", "{\"from\":\"param\"}", vec![])],
        ),
        request(
            "GET",
            "{{baseUrl}}/pets/mine",
            vec![response("200", "{\"from\":\"literal\"}", vec![])],
        ),
    ]);
    let routes = mock::build_routes(&tree);
    let json = vec![header("Content-Type", "application/json")];
    assert_eq!(
        mock::match_request(&incoming("GET", "/pets/mine"), "", &routes),
        Some(expected(200, "{\"from\":\"literal\"}", json.clone()))
    );
    assert_eq!(
        mock::match_request(&incoming("GET", "/pets/7"), "", &routes),
        Some(expected(200, "{\"from\":\"param\"}", json))
    );
}

#[test]
fn rejects_traversal_and_returns_404_for_unmatched_paths() {
    let tree = workspace(vec![request(
        "GET",
        "{{baseUrl}}/pets",
        vec![response("200", "[]", vec![])],
    )]);
    let routes = mock::build_routes(&tree);
    assert_eq!(
        mock::match_request(&incoming("GET", "/unknown"), "", &routes),
        None
    );
    assert_eq!(mock::normalize_target("/../etc/passwd"), None);
    assert_eq!(mock::normalize_target("/%2e%2e/etc/passwd"), None);
    assert_eq!(mock::normalize_target("/pets/%2e%2e/secret"), None);
    assert_eq!(
        mock::normalize_target("/pets?next=../secret"),
        Some("/pets".to_string())
    );
    assert_eq!(mock::normalize_target("pets"), None);
}

#[test]
fn selects_first_named_example_for_lowest_success_status() {
    let mut ok = response("200", "{\"first\":true}", vec![]);
    ok.examples
        .push(example("second", "200", "{\"first\":false}"));
    let responses = vec![
        response("500", "{\"error\":\"boom\"}", vec![]),
        response("404", "{\"error\":\"missing\"}", vec![]),
        ok,
    ];
    let json = vec![header("Content-Type", "application/json")];
    assert_eq!(
        mock::build_reply(&responses),
        Some(expected(200, "{\"first\":true}", json.clone()))
    );
    assert_eq!(
        mock::build_reply(&[response("404", "{\"error\":\"missing\"}", vec![])]),
        Some(expected(404, "{\"error\":\"missing\"}", json))
    );
    assert_eq!(mock::build_reply(&[]), None);
}

#[test]
fn configure_refreshes_reply_after_snapshot_change() {
    let before = workspace(vec![request(
        "GET",
        "{{baseUrl}}/pets",
        vec![response("200", "{\"version\":1}", vec![])],
    )]);
    let after = workspace(vec![request(
        "GET",
        "{{baseUrl}}/pets",
        vec![response(
            "200",
            "{\"version\":2}",
            vec![header("X-Version", "2")],
        )],
    )]);
    let routes_before = mock::build_routes(&before);
    let routes_after = mock::build_routes(&after);
    assert_ne!(
        mock::match_request(&incoming("GET", "/pets"), "", &routes_before),
        mock::match_request(&incoming("GET", "/pets"), "", &routes_after)
    );
    assert_eq!(
        mock::reply_for_definition(
            &incoming("GET", "/pets"),
            "",
            &after.collections[0].requests[0]
        ),
        mock::match_request(&incoming("GET", "/pets"), "", &routes_after)
    );
    assert_eq!(
        mock::reply_for_definition(
            &incoming("POST", "/pets"),
            "",
            &after.collections[0].requests[0]
        ),
        None
    );
}

#[tokio::test]
async fn status_is_stopped_before_start() {
    let status = commands::api_mock_status().await.unwrap();
    assert!(!status.running);
    assert_eq!(status.port, 0);
    assert!(status.url.is_empty());
}

#[tokio::test]
#[ignore = "binds a real loopback TCP port; run with --ignored --test-threads=1"]
async fn start_serves_example_and_stop_releases_port() {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::TcpStream;

    let _ = commands::api_mock_stop().await;
    let config = core::MockConfig {
        enabled: true,
        port: 0,
        base_path: "/v1".to_string(),
    };
    let status = commands::api_mock_start(config.clone()).await.unwrap();
    assert!(status.running);
    assert!(status.port > 0);
    assert_eq!(
        status.url,
        format!("http://127.0.0.1:{}/v1", status.port),
        "the status URL carries the configured base path"
    );
    // Starting twice keeps the same listener.
    let again = commands::api_mock_start(config).await.unwrap();
    assert_eq!(again, status);

    let tree = workspace(vec![request(
        "GET",
        "{{baseUrl}}/pets/42",
        vec![response(
            "200",
            "{\"id\":42}",
            vec![header("Content-Type", "application/json")],
        )],
    )]);
    let configured = commands::api_mock_configure(tree).await.unwrap();
    assert_eq!(configured, status);

    let routes = mock::build_routes(&workspace(vec![request(
        "GET",
        "{{baseUrl}}/pets/42",
        vec![response("200", "{\"id\":42}", vec![])],
    )]));
    let expected_relative = mock::match_request(&incoming("GET", "/v1/pets/42"), "/v1", &routes);
    assert_eq!(
        expected_relative
            .as_ref()
            .map(|reply| (reply.status, reply.body.as_str())),
        Some((200, "{\"id\":42}"))
    );

    let mut stream = TcpStream::connect(("127.0.0.1", status.port))
        .await
        .unwrap();
    stream
        .write_all(b"GET /v1/pets/42?expand=1 HTTP/1.1\r\nHost: 127.0.0.1\r\nAuthorization: Bearer secret\r\n\r\n")
        .await
        .unwrap();
    let mut raw = Vec::new();
    stream.read_to_end(&mut raw).await.unwrap();
    let text = String::from_utf8_lossy(&raw);
    assert!(
        text.starts_with("HTTP/1.1 200 OK\r\n"),
        "response: {text:?}; status={status:?}"
    );
    assert!(text.contains("Content-Type: application/json\r\n"));
    assert!(text.ends_with("{\"id\":42}"));
    assert!(!text.contains("Authorization"));

    let stopped = commands::api_mock_stop().await.unwrap();
    assert!(!stopped.running);
    assert_eq!(stopped.port, 0);
}

#[tokio::test]
#[ignore = "binds a real loopback TCP port; run with --ignored --test-threads=1"]
async fn port_conflict_returns_structured_error() {
    let _ = commands::api_mock_stop().await;
    let listener = tokio::net::TcpListener::bind(("127.0.0.1", 0))
        .await
        .unwrap();
    let port = listener.local_addr().unwrap().port();
    let error = commands::api_mock_start(core::MockConfig {
        enabled: true,
        port,
        base_path: String::new(),
    })
    .await
    .unwrap_err();
    assert_eq!(serde_json::to_value(&error).unwrap()["code"], "other");
    let status = commands::api_mock_status().await.unwrap();
    assert!(!status.running);
    assert!(status.error.is_some());
    drop(listener);
    let _ = commands::api_mock_stop().await;
}
