// Adapted from Soflution1/McpHub (MIT)

//! MCP Protocol types - JSON-RPC 2.0 messages for Model Context Protocol.
//! We implement the protocol directly (no SDK) for smallest binary and fastest startup.

use serde::{Deserialize, Serialize};
use serde_json::Value;

// ─── JSON-RPC 2.0 Base Types ─────────────────────────────────

#[derive(Debug)]
pub struct JsonRpcRequest {
    pub id: Option<Value>,
    pub method: String,
    pub params: Value,
}

impl JsonRpcRequest {
    pub(super) fn parse(body: &[u8]) -> Result<Self, JsonRpcResponse> {
        let mut value: Value = serde_json::from_slice(body)
            .map_err(|_| JsonRpcResponse::error(Some(Value::Null), -32700, "Parse error".into()))?;
        // Only an absent id denotes a notification. An explicit null needs a reply.
        let id = value.get_mut("id").map(Value::take);
        let valid_id = matches!(
            id,
            None | Some(Value::Null | Value::String(_) | Value::Number(_))
        );
        if !valid_id
            || value.get("jsonrpc").and_then(Value::as_str) != Some("2.0")
            || !value
                .get("method")
                .and_then(Value::as_str)
                .is_some_and(|method| {
                    !method.trim().is_empty()
                        && !(id.is_some() && method.starts_with("notifications/"))
                })
            || !matches!(
                value.get("params"),
                None | Some(Value::Object(_) | Value::Array(_))
            )
            || value.get("result").is_some()
            || value.get("error").is_some()
        {
            let reply_id = if valid_id {
                id.unwrap_or_default()
            } else {
                Value::Null
            };
            return Err(JsonRpcResponse::error(
                Some(reply_id),
                -32600,
                "Invalid Request".into(),
            ));
        }
        Ok(Self {
            id,
            method: value["method"].as_str().unwrap().to_owned(),
            params: value.get_mut("params").map(Value::take).unwrap_or_default(),
        })
    }
}

#[derive(Debug, Serialize)]
pub struct JsonRpcResponse {
    pub jsonrpc: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub id: Option<Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub result: Option<Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<JsonRpcError>,
}

#[derive(Debug, Serialize)]
pub struct JsonRpcError {
    pub code: i64,
    pub message: String,
}

impl JsonRpcResponse {
    pub fn success(id: Option<Value>, result: Value) -> Self {
        Self {
            jsonrpc: "2.0".into(),
            id,
            result: Some(result),
            error: None,
        }
    }

    pub fn error(id: Option<Value>, code: i64, message: String) -> Self {
        Self {
            jsonrpc: "2.0".into(),
            id,
            result: None,
            error: Some(JsonRpcError { code, message }),
        }
    }

    #[allow(dead_code)]
    pub fn notification(method: &str, params: Value) -> String {
        serde_json::to_string(&serde_json::json!({
            "jsonrpc": "2.0",
            "method": method,
            "params": params,
        }))
        .unwrap()
    }
}

// ─── MCP Tool Types ──────────────────────────────────────────

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ToolDef {
    pub name: String,
    #[serde(default)]
    pub description: String,
    #[serde(rename = "inputSchema", default)]
    pub input_schema: Value,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub annotations: Option<Value>,
}

#[derive(Debug, Serialize)]
#[allow(dead_code)]
pub struct ToolContent {
    #[serde(rename = "type")]
    pub content_type: String,
    pub text: String,
}

#[allow(dead_code)]
impl ToolContent {
    pub fn text(s: impl Into<String>) -> Self {
        Self {
            content_type: "text".into(),
            text: s.into(),
        }
    }
}

// ─── MCP Initialize Types ────────────────────────────────────

#[derive(Debug, Serialize)]
pub struct ServerInfo {
    pub name: String,
    pub version: String,
}

#[derive(Debug, Serialize)]
pub struct InitializeResult {
    #[serde(rename = "protocolVersion")]
    pub protocol_version: String,
    pub capabilities: Capabilities,
    #[serde(rename = "serverInfo")]
    pub server_info: ServerInfo,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub instructions: Option<String>,
}

#[derive(Debug, Serialize)]
pub struct Capabilities {
    pub tools: ToolsCapability,
    pub prompts: PromptsCapability,
    pub resources: ResourcesCapability,
}

#[derive(Debug, Serialize)]
pub struct ToolsCapability {}

#[derive(Debug, Serialize)]
pub struct PromptsCapability {}

#[derive(Debug, Serialize)]
pub struct ResourcesCapability {}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn test_jsonrpc_request_parsing() {
        let req_str = r#"{"jsonrpc":"2.0","id":1,"method":"tools/list"}"#;
        let req = JsonRpcRequest::parse(req_str.as_bytes()).unwrap();
        assert_eq!(req.id, Some(json!(1)));
        assert_eq!(req.method, "tools/list");
        assert_eq!(req.params, json!(null));
    }

    #[test]
    fn invalid_envelopes_are_not_notifications() {
        for input in [
            json!(null),
            json!([]),
            json!(["2.0", 1, "ping"]),
            json!({"method":"ping"}),
            json!({"jsonrpc":2,"method":"ping"}),
            json!({"jsonrpc":"2.0","method":false}),
            json!({"jsonrpc":"2.0","method":"   "}),
            json!({"jsonrpc":"2.0","method":"notifications/cancelled","id":null}),
            json!({"jsonrpc":"2.0"}),
            json!({"jsonrpc":"2.0","method":"ping","params":null}),
            json!({"jsonrpc":"2.0","method":"ping","params":"bad"}),
            json!({"jsonrpc":"2.0","method":"ping","id":true}),
            json!({"jsonrpc":"2.0","method":"ping","id":{}}),
            json!({"jsonrpc":"2.0","method":"ping","id":[]}),
            json!({"jsonrpc":"2.0","method":"ping","result":null}),
        ] {
            let err = JsonRpcRequest::parse(input.to_string().as_bytes()).unwrap_err();
            assert_eq!(
                json!(err),
                json!({"jsonrpc":"2.0","id":null,"error":{"code":-32600,"message":"Invalid Request"}})
            );
        }
        let err =
            JsonRpcRequest::parse(br#"{"jsonrpc":"1.0","method":"ping","id":"a"}"#).unwrap_err();
        assert_eq!(err.id, Some(json!("a")));
        assert_eq!(err.error.unwrap().code, -32600);
        let err = JsonRpcRequest::parse(b"{").unwrap_err();
        assert_eq!(err.id, Some(Value::Null));
        assert_eq!(err.error.unwrap().code, -32700);
    }

    #[test]
    fn only_missing_id_is_a_notification() {
        let notification =
            JsonRpcRequest::parse(br#"{"jsonrpc":"2.0","method":"notifications/initialized"}"#)
                .unwrap();
        assert!(notification.id.is_none());
        for id in [json!(null), json!(0), json!("test")] {
            let input = json!({"jsonrpc":"2.0","method":"ping","params":[],"id":id});
            let req = JsonRpcRequest::parse(input.to_string().as_bytes()).unwrap();
            assert_eq!(req.id, Some(id));
        }
    }

    #[test]
    fn test_jsonrpc_response_success() {
        let resp = JsonRpcResponse::success(Some(json!(1)), json!({"status": "ok"}));
        let resp_str = serde_json::to_string(&resp).unwrap();
        assert!(resp_str.contains(r#""jsonrpc":"2.0""#));
        assert!(resp_str.contains(r#""id":1"#));
        assert!(resp_str.contains(r#""result":{"status":"ok"}"#));
        assert!(!resp_str.contains("error"));
    }

    #[test]
    fn test_jsonrpc_response_error() {
        let resp = JsonRpcResponse::error(Some(json!(2)), -32601, "Method not found".to_string());
        let resp_str = serde_json::to_string(&resp).unwrap();
        assert!(resp_str.contains(r#""jsonrpc":"2.0""#));
        assert!(resp_str.contains(r#""id":2"#));
        assert!(resp_str.contains(r#""error":{"code":-32601,"message":"Method not found"}"#));
        assert!(!resp_str.contains("result"));
    }

    #[test]
    fn test_capabilities_serialization() {
        let init_result = InitializeResult {
            protocol_version: "2024-11-05".to_string(),
            capabilities: Capabilities {
                tools: ToolsCapability {},
                prompts: PromptsCapability {},
                resources: ResourcesCapability {},
            },
            server_info: ServerInfo {
                name: "McpHub".to_string(),
                version: "2.0.0".to_string(),
            },
            instructions: None,
        };

        let result_str = serde_json::to_string(&init_result).unwrap();
        assert!(result_str.contains(r#""capabilities":{"tools":{},"prompts":{},"resources":{}}"#));
        assert!(result_str.contains(r#""serverInfo":{"name":"McpHub","version":"2.0.0"}"#));
    }
}
