use serde::Serialize;
use std::collections::HashSet;

use super::auth::{validate_host, AuthManager};
use super::state::{
    BeginCaptureOutcome, CaptureBroker, ExtensionCaptureEvent, ExtensionCaptureRequest,
    ExtensionCategory, ExtensionProject, ExtensionPrompt, ExtensionSubcategory, SharedSnapshot,
    EXTENSION_API_VERSION,
};

pub const DEFAULT_PROMPT_LIMIT: usize = 50;
pub const MAX_PROMPT_LIMIT: usize = 200;
pub const MAX_SEARCH_LEN: usize = 200;
pub const MAX_ID_LEN: usize = 128;

#[derive(Debug, Clone)]
pub struct RequestContext<'a> {
    pub method: &'a str,
    pub raw_url: &'a str,
    pub host_headers: Vec<String>,
    pub origin_headers: Vec<String>,
    pub auth_headers: Vec<String>,
    pub bound_port: u16,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RouteResponse {
    pub status_code: u16,
    pub content_type: &'static str,
    pub body: String,
    pub allow_header: Option<&'static str>,
    pub cors_allow_origin: Option<String>,
}

/// Non-sensitive health payload.
/// Security invariant: Does NOT disclose desktop lock state,
/// prompt counts, prompt content, paths, or secrets to unauthenticated clients.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct HealthResponse {
    api_version: &'static str,
    status: &'static str,
    bridge_enabled: bool,
    snapshot_version: u64,
    synced_at: Option<i64>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct PaginationMeta {
    total: usize,
    limit: usize,
    offset: usize,
    has_more: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct PromptListResponse<'a> {
    api_version: &'static str,
    items: Vec<&'a ExtensionPrompt>,
    pagination: PaginationMeta,
    snapshot_version: u64,
    synced_at: Option<i64>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct PromptDetailResponse<'a> {
    api_version: &'static str,
    prompt: &'a ExtensionPrompt,
    snapshot_version: u64,
    synced_at: Option<i64>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct CategoryListResponse<'a> {
    api_version: &'static str,
    categories: Vec<&'a ExtensionCategory>,
    subcategories: Vec<&'a ExtensionSubcategory>,
    snapshot_version: u64,
    synced_at: Option<i64>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct ProjectListResponse<'a> {
    api_version: &'static str,
    projects: Vec<&'a ExtensionProject>,
    snapshot_version: u64,
    synced_at: Option<i64>,
}

#[derive(Debug, Serialize)]
struct ErrorBody {
    code: &'static str,
    message: &'static str,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct ApiErrorResponse {
    api_version: &'static str,
    error: ErrorBody,
}

#[derive(Debug, Default)]
struct PromptQuery {
    search: Option<String>,
    category_id: Option<String>,
    project_id: Option<String>,
    favorite: Option<bool>,
    limit: usize,
    offset: usize,
}

fn json_ok<T: Serialize>(payload: &T, cors_allow_origin: Option<String>) -> RouteResponse {
    match serde_json::to_string(payload) {
        Ok(body) => RouteResponse {
            status_code: 200,
            content_type: "application/json; charset=utf-8",
            body,
            allow_header: None,
            cors_allow_origin,
        },
        Err(_) => json_error(
            500,
            "INTERNAL_ERROR",
            "Failed to serialize response.",
            cors_allow_origin,
        ),
    }
}

fn json_error(
    status_code: u16,
    code: &'static str,
    message: &'static str,
    cors_allow_origin: Option<String>,
) -> RouteResponse {
    let payload = ApiErrorResponse {
        api_version: EXTENSION_API_VERSION,
        error: ErrorBody { code, message },
    };
    let body = serde_json::to_string(&payload).unwrap_or_else(|_| {
        r#"{"apiVersion":"1.0","error":{"code":"INTERNAL_ERROR","message":"Serialization failed."}}"#
            .to_string()
    });
    RouteResponse {
        status_code,
        content_type: "application/json; charset=utf-8",
        body,
        allow_header: if status_code == 405 {
            Some("GET, OPTIONS")
        } else {
            None
        },
        cors_allow_origin,
    }
}

fn split_path_and_query(raw_url: &str) -> (&str, Option<&str>) {
    let (raw_path, query) = match raw_url.split_once('?') {
        Some((p, q)) => (p, Some(q)),
        None => (raw_url, None),
    };
    let trimmed = raw_path.trim_end_matches('/');
    let path = if trimmed.is_empty() { "/" } else { trimmed };
    (path, query)
}

fn percent_decode(input: &str) -> Result<String, &'static str> {
    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        match bytes[i] {
            b'+' => {
                out.push(b' ');
                i += 1;
            }
            b'%' => {
                if i + 2 >= bytes.len() {
                    return Err("Malformed percent-encoding.");
                }
                let hi = (bytes[i + 1] as char)
                    .to_digit(16)
                    .ok_or("Malformed percent-encoding.")?;
                let lo = (bytes[i + 2] as char)
                    .to_digit(16)
                    .ok_or("Malformed percent-encoding.")?;
                out.push(((hi << 4) | lo) as u8);
                i += 3;
            }
            b => {
                out.push(b);
                i += 1;
            }
        }
    }
    String::from_utf8(out).map_err(|_| "Invalid UTF-8 in query or path parameter.")
}

fn validate_prompt_id(raw_id: &str) -> Result<String, &'static str> {
    let decoded = percent_decode(raw_id)?;
    if decoded.is_empty() || decoded.len() > MAX_ID_LEN {
        return Err("Invalid prompt ID length.");
    }
    if decoded.contains("..")
        || decoded.contains('/')
        || decoded.contains('\\')
        || decoded.chars().any(|c| c.is_control())
    {
        return Err("Malformed prompt ID.");
    }
    Ok(decoded)
}

fn parse_prompt_query(raw_query: Option<&str>) -> Result<PromptQuery, &'static str> {
    let mut query = PromptQuery {
        limit: DEFAULT_PROMPT_LIMIT,
        offset: 0,
        ..Default::default()
    };

    let qs = match raw_query {
        Some(q) if !q.is_empty() => q,
        _ => return Ok(query),
    };

    let mut seen_keys = HashSet::new();

    for pair in qs.split('&') {
        if pair.is_empty() {
            return Err("Empty query segment.");
        }
        let (raw_key, raw_val) = pair
            .split_once('=')
            .ok_or("Query parameter must be in key=value format.")?;
        let key = percent_decode(raw_key)?;
        let val = percent_decode(raw_val)?;

        if !seen_keys.insert(key.clone()) {
            return Err("Duplicate query parameter.");
        }

        match key.as_str() {
            "search" => {
                if val.chars().count() > MAX_SEARCH_LEN {
                    return Err("Search query exceeds maximum allowed length.");
                }
                if !val.trim().is_empty() {
                    query.search = Some(val.to_lowercase());
                }
            }
            "categoryId" => {
                if val.is_empty() || val.len() > MAX_ID_LEN || val.chars().any(|c| c.is_control()) {
                    return Err("Invalid categoryId parameter.");
                }
                query.category_id = Some(val);
            }
            "projectId" => {
                if val.is_empty() || val.len() > MAX_ID_LEN || val.chars().any(|c| c.is_control()) {
                    return Err("Invalid projectId parameter.");
                }
                query.project_id = Some(val);
            }
            "favorite" => match val.as_str() {
                "true" => query.favorite = Some(true),
                "false" => query.favorite = Some(false),
                _ => return Err("favorite must be 'true' or 'false'."),
            },
            "limit" => {
                let parsed: usize = val
                    .parse()
                    .map_err(|_| "limit must be a positive integer.")?;
                if parsed < 1 || parsed > MAX_PROMPT_LIMIT {
                    return Err("limit must be between 1 and 200.");
                }
                query.limit = parsed;
            }
            "offset" => {
                let parsed: usize = val
                    .parse()
                    .map_err(|_| "offset must be a non-negative integer.")?;
                query.offset = parsed;
            }
            _ => return Err("Unknown query parameter."),
        }
    }

    Ok(query)
}

fn reject_any_query(raw_query: Option<&str>) -> Result<(), &'static str> {
    if let Some(q) = raw_query {
        if !q.is_empty() {
            return Err("Query parameters are not supported on this endpoint.");
        }
    }
    Ok(())
}

fn is_known_v1_route(path: &str) -> bool {
    if matches!(
        path,
        "/api/v1/health" | "/api/v1/prompts" | "/api/v1/categories" | "/api/v1/projects"
    ) {
        return true;
    }
    if let Some(rest) = path.strip_prefix("/api/v1/prompts/") {
        return !rest.is_empty() && !rest.contains('/');
    }
    false
}

fn matches_search(prompt: &ExtensionPrompt, needle: &str) -> bool {
    if prompt.title.to_lowercase().contains(needle) {
        return true;
    }
    if let Some(ref desc) = prompt.description {
        if desc.to_lowercase().contains(needle) {
            return true;
        }
    }
    if let Some(ref content) = prompt.current_content {
        if content.to_lowercase().contains(needle) {
            return true;
        }
    }
    prompt
        .tags
        .iter()
        .any(|tag| tag.to_lowercase().contains(needle))
}

/// Request dispatcher enforcing the Phase 1C-1B + Phase 1C-2 security order:
/// 1. Strict Host-header validation (403).
/// 2. Strict paired Origin validation (403).
/// 3. Route & method validation (404 / 204 / 405).
/// 4. Unauthenticated `GET /api/v1/health` (200, non-sensitive metadata only).
/// 5. Constant-time Bearer auth + bounded rate limit (401 / 429).
/// 6. Desktop lock-state enforcement (423 Locked).
/// 7. Query/path validation (400) and read-only snapshot serving (200 / 404).
pub fn handle_request(
    ctx: &RequestContext<'_>,
    snapshot: &SharedSnapshot,
    auth: &AuthManager,
    bridge_enabled: bool,
) -> RouteResponse {
    // 1. Strict Host-header validation (DNS rebinding & Host spoofing protection).
    // Does NOT consume the Bearer authentication rate-limit budget (prevents cross-origin DoS).
    if validate_host(&ctx.host_headers, ctx.bound_port).is_err() {
        return json_error(
            403,
            "FORBIDDEN_HOST_OR_ORIGIN",
            "Request Host header is not permitted.",
            None,
        );
    }

    // 2. Strict Origin validation against explicit paired extension allowlist.
    // Does NOT consume the Bearer authentication rate-limit budget (prevents cross-origin DoS).
    let cors_origin = match auth.check_origin(&ctx.origin_headers) {
        Ok(origin) => origin,
        Err(_) => {
            return json_error(
                403,
                "FORBIDDEN_HOST_OR_ORIGIN",
                "Request Origin is not paired or not permitted.",
                None,
            );
        }
    };

    let (path, raw_query) = split_path_and_query(ctx.raw_url);

    if !is_known_v1_route(path) {
        return json_error(
            404,
            "NOT_FOUND",
            "The requested endpoint does not exist.",
            cors_origin,
        );
    }

    match ctx.method {
        "OPTIONS" => RouteResponse {
            status_code: 204,
            content_type: "text/plain; charset=utf-8",
            body: String::new(),
            allow_header: Some("GET, OPTIONS"),
            cors_allow_origin: cors_origin,
        },
        "GET" => {
            if path == "/api/v1/health" {
                let (snapshot_version, synced_at) = match snapshot.read() {
                    Ok(guard) => (guard.snapshot_version, guard.synced_at),
                    Err(_) => (0, None),
                };

                let health = HealthResponse {
                    api_version: EXTENSION_API_VERSION,
                    status: "ok",
                    bridge_enabled,
                    snapshot_version,
                    synced_at,
                };

                return json_ok(&health, cors_origin);
            }

            // 3. Constant-time Bearer token authentication + bounded rate limit
            match auth.authenticate_request(&ctx.auth_headers) {
                Ok(()) => {}
                Err("RATE_LIMITED") => {
                    return json_error(
                        429,
                        "RATE_LIMITED",
                        "Too many authentication failures. Try again later.",
                        cors_origin,
                    );
                }
                Err(_) => {
                    return json_error(
                        401,
                        "UNAUTHORIZED",
                        "Missing or invalid bearer token.",
                        cors_origin,
                    );
                }
            }

            // 4. Acquire read-only snapshot and enforce desktop lock state
            let guard = match snapshot.read() {
                Ok(g) => g,
                Err(_) => {
                    return json_error(
                        500,
                        "INTERNAL_ERROR",
                        "Bridge snapshot is temporarily unavailable.",
                        cors_origin,
                    );
                }
            };

            if guard.is_locked {
                return json_error(
                    423,
                    "DESKTOP_LOCKED",
                    "Desktop application is locked.",
                    cors_origin,
                );
            }

            if !guard.is_initialized {
                return json_error(
                    503,
                    "SNAPSHOT_UNAVAILABLE",
                    "Desktop library snapshot is not yet synchronized.",
                    cors_origin,
                );
            }

            // 5. Route-specific validation and read-only snapshot serving
            if path == "/api/v1/prompts" {
                let query = match parse_prompt_query(raw_query) {
                    Ok(q) => q,
                    Err(msg) => {
                        return json_error(400, "INVALID_QUERY_PARAM", msg, cors_origin);
                    }
                };

                let mut filtered: Vec<&ExtensionPrompt> = guard
                    .prompts
                    .iter()
                    .filter(|p| {
                        if let Some(ref cid) = query.category_id {
                            let matches_id = p.category_id.as_deref() == Some(cid.as_str());
                            let matches_name = p.category == *cid;
                            if !matches_id && !matches_name {
                                return false;
                            }
                        }
                        if let Some(ref pid) = query.project_id {
                            if p.project_id.as_deref() != Some(pid.as_str()) {
                                return false;
                            }
                        }
                        if let Some(fav) = query.favorite {
                            if p.is_favorite != fav {
                                return false;
                            }
                        }
                        if let Some(ref needle) = query.search {
                            if !matches_search(p, needle) {
                                return false;
                            }
                        }
                        true
                    })
                    .collect();

                // Deterministic ordering: updated_at DESC, id ASC
                filtered.sort_by(|a, b| {
                    b.updated_at
                        .cmp(&a.updated_at)
                        .then_with(|| a.id.cmp(&b.id))
                });

                let total = filtered.len();
                let start = query.offset.min(total);
                let end = start.saturating_add(query.limit).min(total);
                let items = filtered[start..end].to_vec();
                let has_more = end < total;

                let resp = PromptListResponse {
                    api_version: EXTENSION_API_VERSION,
                    items,
                    pagination: PaginationMeta {
                        total,
                        limit: query.limit,
                        offset: query.offset,
                        has_more,
                    },
                    snapshot_version: guard.snapshot_version,
                    synced_at: guard.synced_at,
                };
                return json_ok(&resp, cors_origin);
            }

            if let Some(raw_id) = path.strip_prefix("/api/v1/prompts/") {
                if let Err(msg) = reject_any_query(raw_query) {
                    return json_error(400, "INVALID_QUERY_PARAM", msg, cors_origin);
                }
                let prompt_id = match validate_prompt_id(raw_id) {
                    Ok(id) => id,
                    Err(msg) => {
                        return json_error(400, "INVALID_QUERY_PARAM", msg, cors_origin);
                    }
                };

                match guard.prompts.iter().find(|p| p.id == prompt_id) {
                    Some(prompt) => {
                        let resp = PromptDetailResponse {
                            api_version: EXTENSION_API_VERSION,
                            prompt,
                            snapshot_version: guard.snapshot_version,
                            synced_at: guard.synced_at,
                        };
                        return json_ok(&resp, cors_origin);
                    }
                    None => {
                        return json_error(
                            404,
                            "PROMPT_NOT_FOUND",
                            "Prompt not found.",
                            cors_origin,
                        );
                    }
                }
            }

            if path == "/api/v1/categories" {
                if let Err(msg) = reject_any_query(raw_query) {
                    return json_error(400, "INVALID_QUERY_PARAM", msg, cors_origin);
                }

                let mut categories: Vec<&ExtensionCategory> = guard.categories.iter().collect();
                categories.sort_by(|a, b| {
                    a.sort_order
                        .cmp(&b.sort_order)
                        .then_with(|| a.id.cmp(&b.id))
                });

                let mut subcategories: Vec<&ExtensionSubcategory> =
                    guard.subcategories.iter().collect();
                subcategories.sort_by(|a, b| {
                    a.sort_order
                        .cmp(&b.sort_order)
                        .then_with(|| a.id.cmp(&b.id))
                });

                let resp = CategoryListResponse {
                    api_version: EXTENSION_API_VERSION,
                    categories,
                    subcategories,
                    snapshot_version: guard.snapshot_version,
                    synced_at: guard.synced_at,
                };
                return json_ok(&resp, cors_origin);
            }

            if path == "/api/v1/projects" {
                if let Err(msg) = reject_any_query(raw_query) {
                    return json_error(400, "INVALID_QUERY_PARAM", msg, cors_origin);
                }

                let mut projects: Vec<&ExtensionProject> = guard.projects.iter().collect();
                projects.sort_by(|a, b| {
                    a.sort_order
                        .cmp(&b.sort_order)
                        .then_with(|| a.id.cmp(&b.id))
                });

                let resp = ProjectListResponse {
                    api_version: EXTENSION_API_VERSION,
                    projects,
                    snapshot_version: guard.snapshot_version,
                    synced_at: guard.synced_at,
                };
                return json_ok(&resp, cors_origin);
            }

            json_error(
                404,
                "NOT_FOUND",
                "The requested endpoint does not exist.",
                cors_origin,
            )
        }
        _ => json_error(
            405,
            "METHOD_NOT_ALLOWED",
            "Only GET and OPTIONS requests are supported on this read-only API.",
            cors_origin,
        ),
    }
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct CaptureSuccessResponse {
    api_version: &'static str,
    status: &'static str,
    prompt_id: String,
    duplicate: bool,
}

/// Stage 3B-2: Authenticated POST /api/v1/prompts handler with bounded body,
/// strict Content-Type, within-session idempotency, and Tauri persistence ACK.
pub fn handle_capture_post<F>(
    ctx: &RequestContext<'_>,
    content_type: Option<&str>,
    body: &str,
    body_too_large: bool,
    snapshot: &SharedSnapshot,
    auth: &AuthManager,
    broker: &CaptureBroker,
    emit_capture: F,
    ack_timeout: std::time::Duration,
) -> RouteResponse
where
    F: FnOnce(ExtensionCaptureEvent) -> Result<(), String>,
{
    if validate_host(&ctx.host_headers, ctx.bound_port).is_err() {
        return json_error(403, "FORBIDDEN_HOST_OR_ORIGIN", "Request Host header is not permitted.", None);
    }
    let cors_origin = match auth.check_origin(&ctx.origin_headers) {
        Ok(origin) => origin,
        Err(_) => {
            return json_error(403, "FORBIDDEN_HOST_OR_ORIGIN", "Request Origin is not paired or not permitted.", None);
        }
    };

    let (path, raw_query) = split_path_and_query(ctx.raw_url);
    if path != "/api/v1/prompts" {
        return json_error(405, "METHOD_NOT_ALLOWED", "POST is only supported on /api/v1/prompts.", cors_origin);
    }
    if reject_any_query(raw_query).is_err() {
        return json_error(400, "INVALID_QUERY_PARAM", "Query parameters are not supported on POST /api/v1/prompts.", cors_origin);
    }

    match auth.authenticate_request(&ctx.auth_headers) {
        Ok(()) => {}
        Err("RATE_LIMITED") => {
            return json_error(429, "RATE_LIMITED", "Too many authentication failures. Please try again later.", cors_origin);
        }
        Err(_) => {
            return json_error(401, "UNAUTHORIZED", "Missing or invalid Bearer authentication token.", cors_origin);
        }
    }

    let is_locked = snapshot.read().map(|g| g.is_locked).unwrap_or(true);
    if is_locked {
        return json_error(423, "DESKTOP_LOCKED", "Prompty Desktop is currently locked.", cors_origin);
    }

    let ct_valid = content_type
        .map(|ct| ct.split(';').next().unwrap_or("").trim().eq_ignore_ascii_case("application/json"))
        .unwrap_or(false);
    if !ct_valid {
        return json_error(415, "UNSUPPORTED_MEDIA_TYPE", "Content-Type must be application/json.", cors_origin);
    }

    if body_too_large {
        return json_error(413, "PAYLOAD_TOO_LARGE", "Request body exceeds maximum allowed size (64 KiB).", cors_origin);
    }

    let req: ExtensionCaptureRequest = match serde_json::from_str(body) {
        Ok(parsed) => parsed,
        Err(_) => return json_error(400, "INVALID_PAYLOAD", "Malformed or invalid JSON capture payload.", cors_origin),
    };

    if let Err(msg) = req.validate() {
        return json_error(400, "INVALID_PAYLOAD", msg, cors_origin);
    }

    let client_req_id = req.client_request_id.trim().to_string();
    let fingerprint = req.fingerprint();

    let (correlation_id, rx) = match broker.begin_capture(&client_req_id, fingerprint) {
        Ok(BeginCaptureOutcome::Proceed { correlation_id, rx }) => (correlation_id, rx),
        Ok(BeginCaptureOutcome::InFlight) => {
            return json_error(409, "CAPTURE_IN_FLIGHT", "A capture with this clientRequestId is already in progress.", cors_origin);
        }
        Ok(BeginCaptureOutcome::Duplicate(prompt_id)) => {
            let resp = CaptureSuccessResponse {
                api_version: EXTENSION_API_VERSION,
                status: "saved",
                prompt_id,
                duplicate: true,
            };
            return json_ok(&resp, cors_origin);
        }
        Ok(BeginCaptureOutcome::Mismatch) => {
            return json_error(409, "IDEMPOTENCY_KEY_MISMATCH", "clientRequestId was already used with a different payload.", cors_origin);
        }
        Err(_) => {
            return json_error(500, "INTERNAL_ERROR", "Capture broker unavailable.", cors_origin);
        }
    };

    let event = ExtensionCaptureEvent {
        correlation_id: correlation_id.clone(),
        client_request_id: client_req_id.clone(),
        title: req.title.trim().to_string(),
        content: req.content,
        description: req.description.map(|d| d.trim().to_string()).filter(|d| !d.is_empty()),
        category_id: req.category_id.filter(|s| !s.trim().is_empty()),
        subcategory_id: req.subcategory_id.filter(|s| !s.trim().is_empty()),
        project_id: req.project_id.filter(|s| !s.trim().is_empty()),
        tags: req.tags,
    };

    if emit_capture(event).is_err() {
        broker.cancel_pending(&correlation_id, &client_req_id);
        return json_error(503, "DESKTOP_UNAVAILABLE", "Prompty Desktop window is unavailable to receive captures.", cors_origin);
    }

    match rx.recv_timeout(ack_timeout) {
        Ok(ack) if ack.ok => {
            let resp = CaptureSuccessResponse {
                api_version: EXTENSION_API_VERSION,
                status: "saved",
                prompt_id: ack.prompt_id.unwrap_or_default(),
                duplicate: false,
            };
            let body = serde_json::to_string(&resp).unwrap_or_else(|_| "{}".to_string());
            RouteResponse {
                status_code: 201,
                content_type: "application/json",
                body,
                allow_header: None,
                cors_allow_origin: cors_origin,
            }
        }
        Ok(ack) => {
            let (status, code, msg) = match ack.error_code.as_deref() {
                Some("DESKTOP_LOCKED") => (423, "DESKTOP_LOCKED", "Prompty Desktop is currently locked."),
                Some("INVALID_PAYLOAD") => (400, "INVALID_PAYLOAD", "Desktop rejected the capture payload."),
                _ => (500, "INTERNAL_ERROR", "Desktop failed to persist the captured prompt."),
            };
            json_error(status, code, msg, cors_origin)
        }
        Err(_) => {
            broker.cancel_pending(&correlation_id, &client_req_id);
            json_error(504, "GATEWAY_TIMEOUT", "Timed out waiting for Prompty Desktop to persist capture.", cors_origin)
        }
    }
}
