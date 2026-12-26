//! Bridge between the copied Kivo models and the first-party workspace model.
//!
//! Import calls [`crate::kivo::import::parse_collection_content`] and converts
//! HTTP `RequestRecord`s into [`RequestDef`]s; export does the reverse and calls
//! [`crate::kivo::export::build_export_value`]. This module is pure in-memory
//! conversion and takes no locks.

use std::collections::{BTreeMap, BTreeSet, HashMap};

use crate::error::{AppError, AppResult};
use crate::kivo::export::{self, ExportEnvOptions};
use crate::kivo::import;
use crate::kivo::models::{
    default_auth_record, AuthRecord, CollectionRecord, KeyValueRow, RequestRecord,
    RequestTextOrJson,
};
use crate::models::{
    Auth, AuthKind, BodyKind, CollectionNode, ExportBuildResult, ExportOptions, ExportSource,
    ImportParseResult, ImportResult, KeyValue, KivoImportTarget, RequestBody, RequestDef,
    WorkspaceTree,
};

const MAX_TEXT_BYTES: u64 = 8 * 1024 * 1024;
const ILLEGAL_FILENAME_CHARS: &[char] = &['<', '>', ':', '"', '/', '\\', '|', '?', '*', '\0'];

/// Parse a collection document in one of the six supported formats and map its
/// HTTP requests into the first-party import tree. cURL text is rejected here
/// because cURL parsing lives in the TypeScript layer.
pub fn parse_import_content(
    content: &str,
    target: &KivoImportTarget,
) -> AppResult<ImportParseResult> {
    let trimmed = content.trim_start();
    if trimmed
        .get(..4)
        .map(|prefix| prefix.eq_ignore_ascii_case("curl"))
        .unwrap_or(false)
        && trimmed
            .as_bytes()
            .get(4)
            .map(|byte| byte.is_ascii_whitespace())
            .unwrap_or(false)
    {
        return Err(AppError::other(
            "cURL text must be parsed by the frontend cURL parser before importing",
        ));
    }

    if content.len() as u64 > MAX_TEXT_BYTES {
        return Err(AppError::other(format!(
            "the document is {} bytes; the limit is {MAX_TEXT_BYTES} bytes (8 MiB)",
            content.len()
        )));
    }

    let imported = import::parse_collection_content(content)
        .map_err(|message| AppError::other(format!("import failed: {message}")))?;

    let mut warnings = Vec::new();
    let mut skipped_non_http = 0u64;
    let mut records = Vec::new();
    for record in &imported.collection.requests {
        let mode = record.request_mode.trim().to_ascii_lowercase();
        if mode.is_empty() || mode == "http" {
            records.push(record);
        } else {
            skipped_non_http += 1;
            warnings.push(format!(
                "skipped non-HTTP request {:?} (mode {:?}); only HTTP requests are supported",
                record.name, record.request_mode
            ));
        }
    }

    let collection_name = format!("{}{}", target.name_prefix, imported.collection.name);
    let collections = build_import_tree(&collection_name, &imported.collection.folders, &records);

    Ok(ImportParseResult {
        detected_format: imported.detected_format,
        result: ImportResult {
            collections,
            warnings: warnings.clone(),
            base_url: String::new(),
            schemas: Vec::new(),
        },
        warnings,
        skipped_non_http,
    })
}

/// Build an export document for the selected scope of `tree` in the requested
/// format, applying both redaction switches from [`ExportOptions`].
pub fn build_export_document(
    tree: &WorkspaceTree,
    source: &ExportSource,
    options: &ExportOptions,
) -> AppResult<ExportBuildResult> {
    let format = export::normalize_export_format(&options.format);
    let (name, records) = select_requests(tree, source)?;
    if records.is_empty() {
        return Err(AppError::other(
            "no exportable HTTP requests in the selected scope",
        ));
    }

    let env_options = ExportEnvOptions {
        exclude_env_contained_fields: options.exclude_env_contained_fields,
        replace_env_vars_with_values: options.replace_env_vars_with_values,
        env_vars: options.env_vars.clone(),
    };

    let export_requests = export::prepare_requests_for_export(&records, &env_options);
    if export_requests.is_empty() {
        return Err(AppError::other(
            "No exportable requests found. Export supports only HTTP and GraphQL requests.",
        ));
    }
    let value = if format == "kivo" {
        export::kivo_collection_export_value(&CollectionRecord {
            id: String::new(),
            name: name.clone(),
            folders: folder_paths(&export_requests),
            folder_settings: Vec::new(),
            requests: export_requests.clone(),
        })
    } else {
        export::build_export_value(
            &format,
            &name,
            &export_requests,
            &ExportEnvOptions {
                exclude_env_contained_fields: false,
                replace_env_vars_with_values: false,
                env_vars: HashMap::new(),
            },
        )
        .map_err(|message| AppError::other(format!("export failed: {message}")))?
    };
    let wire_format = serialization_format(&format, options.yaml);
    let content = export::serialize_export_value(&wire_format, &value)
        .map_err(|message| AppError::other(format!("export serialization failed: {message}")))?;
    let filename = export_filename(&name, &format, options.yaml);

    Ok(ExportBuildResult {
        content,
        format,
        filename,
        warning_plain_credentials: records.iter().any(has_plain_credentials),
    })
}

/// Convert a Kivo collection's flat folder paths into a nested `CollectionNode`
/// tree. The collection itself is the single top-level node; every folder path
/// becomes a chain of child nodes below it.
fn build_import_tree(
    collection_name: &str,
    folder_paths: &[String],
    records: &[&RequestRecord],
) -> Vec<CollectionNode> {
    let mut tree = FolderTree::default();
    for path in folder_paths {
        tree.ensure_folder(path);
    }
    for record in records {
        tree.insert_request(&record.folder_path, request_from_kivo(record));
    }

    vec![tree.into_root(collection_name)]
}

#[derive(Default)]
struct FolderTree {
    children: BTreeMap<String, FolderTree>,
    requests: Vec<RequestDef>,
}

impl FolderTree {
    fn ensure_folder(&mut self, path: &str) {
        let mut cursor = self;
        for segment in folder_segments(path) {
            cursor = cursor.children.entry(segment).or_default();
        }
    }

    fn insert_request(&mut self, path: &str, request: RequestDef) {
        let mut cursor = self;
        for segment in folder_segments(path) {
            cursor = cursor.children.entry(segment).or_default();
        }
        cursor.requests.push(request);
    }

    fn into_node(self, name: String) -> CollectionNode {
        CollectionNode {
            id: String::new(),
            name,
            children: self
                .children
                .into_iter()
                .map(|(segment, child)| child.into_node(segment))
                .collect(),
            requests: self.requests,
        }
    }

    fn into_root(self, name: &str) -> CollectionNode {
        let mut root = self.into_node(name.to_string());
        if root.name.trim().is_empty() {
            root.name = "Imported Collection".to_string();
        }
        root
    }
}

fn folder_segments(path: &str) -> Vec<String> {
    path.split('/')
        .map(str::trim)
        .filter(|segment| !segment.is_empty())
        .map(ToString::to_string)
        .collect()
}

fn folder_paths(records: &[RequestRecord]) -> Vec<String> {
    let mut paths: BTreeSet<String> = records
        .iter()
        .map(|record| record.folder_path.trim())
        .filter(|path| !path.is_empty())
        .map(ToString::to_string)
        .collect();
    for path in records.iter().map(|record| record.folder_path.trim()) {
        let mut prefix = String::new();
        for segment in folder_segments(path) {
            prefix = if prefix.is_empty() {
                segment
            } else {
                format!("{prefix}/{segment}")
            };
            paths.insert(prefix.clone());
        }
    }
    paths.into_iter().collect()
}

fn key_value_to_kivo(row: &KeyValue) -> KeyValueRow {
    KeyValueRow {
        key: row.key.clone(),
        value: row.value.clone(),
        enabled: row.enabled,
        field_type: String::new(),
        file_path: String::new(),
    }
}

fn key_value_from_kivo(row: &KeyValueRow) -> KeyValue {
    KeyValue {
        key: row.key.clone(),
        value: row.value.clone(),
        enabled: row.enabled,
    }
}

fn request_from_kivo(record: &RequestRecord) -> RequestDef {
    let (kind, text, rows, file_paths, raw_content_type) =
        match record.body_type.trim().to_ascii_lowercase().as_str() {
            "none" | "" => (
                BodyKind::None,
                String::new(),
                Vec::new(),
                HashMap::new(),
                String::new(),
            ),
            "json" | "graphql" => (
                BodyKind::Json,
                text_or_json_to_string(&record.body),
                Vec::new(),
                HashMap::new(),
                String::new(),
            ),
            "form-urlencoded" => (
                BodyKind::Form,
                String::new(),
                record.body_rows.iter().map(key_value_from_kivo).collect(),
                HashMap::new(),
                String::new(),
            ),
            "multipart" | "form-data" => {
                let mut file_paths = HashMap::new();
                let mut rows = Vec::new();
                for row in &record.body_rows {
                    if row.field_type == "file" {
                        if !row.key.trim().is_empty() && !row.file_path.trim().is_empty() {
                            file_paths.insert(row.key.clone(), row.file_path.clone());
                        }
                    } else {
                        rows.push(key_value_from_kivo(row));
                    }
                }
                (
                    BodyKind::Multipart,
                    String::new(),
                    rows,
                    file_paths,
                    String::new(),
                )
            }
            other => (
                BodyKind::Raw,
                text_or_json_to_string(&record.body),
                Vec::new(),
                HashMap::new(),
                raw_content_type_for(other),
            ),
        };

    let auth = match record.auth.auth_type.trim().to_ascii_lowercase().as_str() {
        "bearer" => Auth {
            kind: AuthKind::Bearer,
            token: record.auth.token.clone(),
            ..Default::default()
        },
        "basic" => Auth {
            kind: AuthKind::Basic,
            username: record.auth.username.clone(),
            password: record.auth.password.clone(),
            ..Default::default()
        },
        "apikey" => Auth {
            kind: AuthKind::ApiKey,
            api_key_name: record.auth.api_key_name.clone(),
            api_key_value: record.auth.api_key_value.clone(),
            ..Default::default()
        },
        _ => Auth::default(),
    };

    RequestDef {
        id: String::new(),
        name: record.name.clone(),
        method: record.method.trim().to_ascii_uppercase(),
        url: record.url.clone(),
        params: record
            .query_params
            .iter()
            .map(key_value_from_kivo)
            .collect(),
        headers: record.headers.iter().map(key_value_from_kivo).collect(),
        body: RequestBody {
            kind,
            text,
            rows,
            file_paths,
            raw_content_type,
        },
        auth,
        variables: Vec::new(),
        timeout_ms: (record.timeout_ms > 0).then_some(record.timeout_ms),
        follow_redirects: Some(record.follow_redirects),
        response_examples: Vec::new(),
    }
}

fn text_or_json_to_string(value: &RequestTextOrJson) -> String {
    match value {
        RequestTextOrJson::Text(text) => text.clone(),
        RequestTextOrJson::Json(json) => serde_json::to_string_pretty(json).unwrap_or_default(),
    }
}

fn raw_content_type_for(body_type: &str) -> String {
    match body_type {
        "xml" | "soap" => "application/xml".to_string(),
        "yaml" | "yml" => "application/yaml".to_string(),
        "text" | "plain" => "text/plain".to_string(),
        other => format!("application/{other}"),
    }
}

/// Build a Kivo `RequestRecord` with every mandatory field populated. The
/// verbatim Kivo `empty_request` helper is private to `kivo::import`, so this
/// adapts only the fields the first-party model can represent.
fn empty_kivo_request(name: String, method: String, url: String) -> RequestRecord {
    RequestRecord {
        name,
        request_mode: "http".to_string(),
        method,
        url,
        query_params: Vec::new(),
        headers: Vec::new(),
        auth: default_auth_record(),
        body_type: "none".to_string(),
        body: RequestTextOrJson::Text(String::new()),
        body_rows: Vec::new(),
        body_file_path: String::new(),
        graphql_variables: RequestTextOrJson::Text(String::new()),
        grpc_proto_file_path: String::new(),
        grpc_method_path: String::new(),
        grpc_streaming_mode: "bidi".to_string(),
        grpc_direct_proto_files: Vec::new(),
        grpc_proto_directories: Vec::new(),
        docs: String::new(),
        contract: serde_json::Value::Null,
        comparison_profiles: Vec::new(),
        regression_baselines: Vec::new(),
        tags: Vec::new(),
        url_encoding: true,
        follow_redirects: true,
        max_redirects: 5,
        timeout_ms: 0,
        use_cookie_jar: true,
        proxy_mode: String::new(),
        proxy_http: String::new(),
        proxy_https: String::new(),
        no_proxy: String::new(),
        client_certificate_path: String::new(),
        client_key_path: String::new(),
        folder_path: String::new(),
        script_pre_request: String::new(),
        script_after_response: String::new(),
        script_active_phase: "pre-request".to_string(),
        script_last_run_at: String::new(),
        script_last_phase: String::new(),
        script_last_status: String::new(),
        script_last_error: String::new(),
        script_last_logs: Vec::new(),
        script_last_tests: Vec::new(),
        script_last_vars: HashMap::new(),
        active_editor_tab: "Params".to_string(),
        active_response_tab: "Body".to_string(),
        response_body_view: "JSON".to_string(),
        last_response: None,
    }
}

fn request_to_kivo(request: &RequestDef, folder_path: &str) -> RequestRecord {
    let mut record = empty_kivo_request(
        request.name.clone(),
        request.method.to_ascii_uppercase(),
        request.url.clone(),
    );
    record.folder_path = folder_path.to_string();
    record.query_params = request.params.iter().map(key_value_to_kivo).collect();
    record.headers = request.headers.iter().map(key_value_to_kivo).collect();
    record.timeout_ms = request.timeout_ms.unwrap_or(0);
    record.follow_redirects = request.follow_redirects.unwrap_or(true);

    match request.body.kind {
        BodyKind::None => {}
        BodyKind::Json => {
            record.body_type = "json".to_string();
            record.body = RequestTextOrJson::Text(request.body.text.clone());
        }
        BodyKind::Form => {
            record.body_type = "form-urlencoded".to_string();
            record.body_rows = request.body.rows.iter().map(key_value_to_kivo).collect();
        }
        BodyKind::Multipart => {
            record.body_type = "multipart".to_string();
            record.body_rows = request.body.rows.iter().map(key_value_to_kivo).collect();
            for (field, path) in &request.body.file_paths {
                record.body_rows.push(KeyValueRow {
                    key: field.clone(),
                    value: String::new(),
                    enabled: true,
                    field_type: "file".to_string(),
                    file_path: path.clone(),
                });
            }
        }
        BodyKind::Raw => {
            let body_type = match request.body.raw_content_type.to_ascii_lowercase().as_str() {
                "application/xml" | "text/xml" | "application/soap+xml" => "xml",
                "application/yaml" | "text/yaml" | "application/x-yaml" => "yaml",
                "text/plain" => "text",
                _ => "text",
            };
            record.body_type = body_type.to_string();
            record.body = RequestTextOrJson::Text(request.body.text.clone());
        }
    }

    record.auth = match request.auth.kind {
        AuthKind::None => default_auth_record(),
        AuthKind::Bearer => AuthRecord {
            auth_type: "bearer".to_string(),
            token: request.auth.token.clone(),
            ..default_auth_record()
        },
        AuthKind::Basic => AuthRecord {
            auth_type: "basic".to_string(),
            username: request.auth.username.clone(),
            password: request.auth.password.clone(),
            ..default_auth_record()
        },
        AuthKind::ApiKey => AuthRecord {
            auth_type: "apikey".to_string(),
            api_key_name: request.auth.api_key_name.clone(),
            api_key_value: request.auth.api_key_value.clone(),
            api_key_in: "header".to_string(),
            ..default_auth_record()
        },
    };

    record
}

fn collect_tree_requests(
    node: &CollectionNode,
    folder_path: &str,
    requests: &mut Vec<RequestRecord>,
) {
    for request in &node.requests {
        requests.push(request_to_kivo(request, folder_path));
    }
    for child in &node.children {
        let child_path = if folder_path.is_empty() {
            child.name.clone()
        } else {
            format!("{folder_path}/{}", child.name)
        };
        collect_tree_requests(child, &child_path, requests);
    }
}

fn find_collection<'a>(nodes: &'a [CollectionNode], id: &str) -> Option<&'a CollectionNode> {
    for node in nodes {
        if !id.is_empty() && node.id == id {
            return Some(node);
        }
        if let Some(found) = find_collection(&node.children, id) {
            return Some(found);
        }
    }
    None
}

fn find_request<'a>(nodes: &'a [CollectionNode], id: &str) -> Option<&'a RequestDef> {
    for node in nodes {
        for request in &node.requests {
            if !id.is_empty() && request.id == id {
                return Some(request);
            }
        }
        if let Some(found) = find_request(&node.children, id) {
            return Some(found);
        }
    }
    None
}

fn select_requests(
    tree: &WorkspaceTree,
    source: &ExportSource,
) -> AppResult<(String, Vec<RequestRecord>)> {
    let scope = source.scope.trim().to_ascii_lowercase();
    let mut records = Vec::new();
    let name = match scope.as_str() {
        "workspace" | "" => {
            for node in &tree.collections {
                collect_tree_requests(node, "", &mut records);
            }
            tree.name.clone()
        }
        "collection" => {
            let id = source.collection_id.as_deref().unwrap_or("");
            let node = find_collection(&tree.collections, id)
                .ok_or_else(|| AppError::NotFound(format!("collection {id}")))?;
            collect_tree_requests(node, "", &mut records);
            node.name.clone()
        }
        "request" => {
            let id = source.request_id.as_deref().unwrap_or("");
            let request = find_request(&tree.collections, id)
                .ok_or_else(|| AppError::NotFound(format!("request {id}")))?;
            records.push(request_to_kivo(request, ""));
            request.name.clone()
        }
        other => {
            return Err(AppError::other(format!(
                "unsupported export scope {other:?}; use workspace, collection or request"
            )))
        }
    };
    Ok((
        if name.trim().is_empty() {
            "Export".to_string()
        } else {
            name
        },
        records,
    ))
}

/// The copied `serialize_export_value` selects YAML by format suffix or
/// `bruno`; derive that argument from the normalized format plus `yaml`.
fn serialization_format(format: &str, yaml: bool) -> String {
    if format == "bruno" {
        "bruno".to_string()
    } else if yaml {
        format!("{format}.yaml")
    } else {
        format.to_string()
    }
}

fn export_filename(name: &str, format: &str, yaml: bool) -> String {
    let extension = match format {
        "bruno" => "yml",
        "kivo" | "postman" | "insomnia" => "json",
        _ if yaml => "yaml",
        _ => "json",
    };
    let cleaned: String = name
        .trim()
        .chars()
        .map(|ch| {
            if ch.is_control() || ILLEGAL_FILENAME_CHARS.contains(&ch) {
                '_'
            } else {
                ch
            }
        })
        .collect();
    let stem = cleaned.trim().trim_matches('.').trim();
    let stem = if stem.is_empty() { "export" } else { stem };
    let max_len = 100usize.saturating_sub(extension.len() + 1);
    let stem: String = stem.chars().take(max_len).collect();
    format!("{stem}.{extension}")
}

fn is_template_only(value: &str) -> bool {
    let trimmed = value.trim();
    trimmed.starts_with("{{")
        && trimmed.ends_with("}}")
        && !trimmed[2..trimmed.len() - 2].contains("{{")
        && !trimmed[2..trimmed.len() - 2].contains("}}")
}

/// A plaintext credential is a non-template secret on a non-`none` auth scheme.
fn has_plain_credentials(request: &RequestRecord) -> bool {
    if request.auth.auth_type.trim().is_empty() || request.auth.auth_type == "none" {
        return false;
    }
    let secret = match request.auth.auth_type.trim().to_ascii_lowercase().as_str() {
        "bearer" => request.auth.token.as_str(),
        "basic" => {
            return (!request.auth.password.trim().is_empty()
                && !is_template_only(&request.auth.password))
                || (!request.auth.username.trim().is_empty()
                    && !is_template_only(&request.auth.username))
        }
        "apikey" => request.auth.api_key_value.as_str(),
        _ => return false,
    };
    !secret.trim().is_empty() && !is_template_only(secret)
}
