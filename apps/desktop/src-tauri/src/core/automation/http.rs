// SPDX-License-Identifier: MIT
// Adapted from ProxyShard/ShardBrowser src-tauri/src/api.rs at
// 99e780e2e685e5b3b5357c5baee8796e10b3ce1e (Axum, HS256 and automation routes).
// Copyright (c) 2026 ShardBrowser. MIT notice in engine/LICENSE.upstream.

use super::engine::model::Project;
use super::host::{AutomationService, blocking};
use super::store::{invalid, storage_error};
use crate::core::browser::provider::{BrowserError, BrowserResult};
use crate::core::browser::provider::{BrowserProviderId, ProxyMode, WindowState};
use crate::core::browser::proxy_library::{ProxyEntry, ProxyKind, ProxyLibrary, bulk_parse};
use crate::core::database::open_database;
use crate::core::group_store::{Folder, FolderAppearance, GroupStore};
use crate::core::plugin_host::manifest::Capability;
use crate::core::plugin_host::process::PluginErrorPayload;
use crate::core::plugin_host::{HostError, PluginHost, PluginView};
use crate::core::plugin_service::{self, CallInput};
use crate::core::profile_templates::{self, SaveProfileTemplateInput};
use crate::core::shardbrowser_fingerprints;
use crate::core::shardbrowser_profiles::{ClearLocalDataOptions, Cookie};
use crate::core::window_service::{
    BrowserWindow, CreateWindowInput, UpdateWindowInput, WindowService,
};
use crate::core::window_store::WindowSettings;
use crate::core::workbench_tags::{Tag, TagLibrary};
use crate::core::workbench_trash;
use crate::core::{shardbrowser_bookmarks, shardbrowser_extensions};
use axum::{
    Extension, Json, Router,
    body::Bytes,
    extract::{DefaultBodyLimit, FromRef, Path, Query, Request, State},
    http::{HeaderMap, StatusCode, Uri, header::AUTHORIZATION},
    middleware::{self, Next},
    response::{IntoResponse, Response},
    routing::{delete, get, post, put},
};
use jsonwebtoken::{Algorithm, DecodingKey, EncodingKey, Header, Validation, decode, encode};
use ring::rand::{SecureRandom, SystemRandom};
use rusqlite::Connection;
use serde::{Deserialize, Serialize, de::DeserializeOwned};
use serde_json::{Value, json};
use std::collections::{BTreeMap, HashSet};
use std::net::{Ipv4Addr, SocketAddr};
use std::path::PathBuf;
use std::sync::{Arc, Mutex, RwLock};
use std::time::Duration;
use tauri::Emitter;
use tokio::sync::oneshot;
use tokio::task::JoinHandle;

const TOKEN_TTL: u64 = 60 * 60 * 24 * 365 * 10;
const BODY_LIMIT: usize = 32 * 1024 * 1024;
const PLUGIN_PAYLOAD_LIMIT: usize = 900 * 1024;
type Secret = Arc<RwLock<String>>;

// Explicit allowlist. The package is embedded at compile time and exported
// locally, with no runtime dependency on the repository or download service.
const MCP_FILES: &[(&str, &str)] = &[
    (
        "package.json",
        include_str!("../../../../../../packages/automation-mcp/package.json"),
    ),
    (
        "index.js",
        include_str!("../../../../../../packages/automation-mcp/index.js"),
    ),
    (
        "client.js",
        include_str!("../../../../../../packages/automation-mcp/client.js"),
    ),
    (
        "server.js",
        include_str!("../../../../../../packages/automation-mcp/server.js"),
    ),
    (
        "README.md",
        include_str!("../../../../../../packages/automation-mcp/README.md"),
    ),
    (
        "LICENSE.upstream",
        include_str!("../../../../../../packages/automation-mcp/LICENSE.upstream"),
    ),
    (
        "test/client.test.js",
        include_str!("../../../../../../packages/automation-mcp/test/client.test.js"),
    ),
    (
        "test/server.test.js",
        include_str!("../../../../../../packages/automation-mcp/test/server.test.js"),
    ),
];

fn write_mcp_package(dir: &str) -> BrowserResult<String> {
    use std::io::Write;
    let parent = std::path::Path::new(dir);
    if !parent.is_absolute() || !parent.is_dir() {
        return Err(invalid(
            "Select an existing absolute folder for the MCP package",
        ));
    }
    // Reserve a fresh directory atomically, including when another export is
    // running concurrently. Existing files, symlinks and directories are kept.
    let mut destination = None;
    for suffix in 0..1000 {
        let name = if suffix == 0 {
            "raccoon-automation-mcp".to_owned()
        } else {
            format!("raccoon-automation-mcp-{suffix}")
        };
        let candidate = parent.join(name);
        match std::fs::create_dir(&candidate) {
            Ok(()) => {
                destination = Some(candidate);
                break;
            }
            Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(_) => {
                return Err(BrowserError::new(
                    "storage_failed",
                    "Unable to create the MCP package directory",
                ));
            }
        }
    }
    let destination = destination.ok_or_else(|| {
        BrowserError::new("conflict", "Choose another folder for the MCP package")
    })?;
    let result = (|| -> std::io::Result<()> {
        std::fs::create_dir(destination.join("test"))?;
        for (name, contents) in MCP_FILES {
            let mut file = std::fs::OpenOptions::new()
                .write(true)
                .create_new(true)
                .open(destination.join(name))?;
            file.write_all(contents.as_bytes())?;
            file.sync_all()?;
        }
        Ok(())
    })();
    if result.is_err() {
        // Leave partial output available for inspection. Never remove a tree
        // that another process could have populated after its reservation.
        return Err(BrowserError::new(
            "storage_failed",
            "MCP package export was incomplete; choose a new destination and retry",
        ));
    }
    destination
        .to_str()
        .map(str::to_owned)
        .ok_or_else(|| invalid("The destination path must be valid Unicode"))
}

#[derive(Serialize, Deserialize)]
struct Claims {
    sub: String,
    iat: u64,
    exp: u64,
}

fn mint(secret: &str, ttl: u64) -> BrowserResult<String> {
    let now = super::store::now();
    encode(
        &Header::new(Algorithm::HS256),
        &Claims {
            sub: "raccoon-automation-api".into(),
            iat: now,
            exp: now.saturating_add(ttl),
        },
        &EncodingKey::from_secret(secret.as_bytes()),
    )
    .map_err(|_| BrowserError::new("authentication_failed", "Unable to issue automation token"))
}

fn verify(secret: &str, token: &str) -> bool {
    if secret.len() < 64 {
        return false;
    }
    let mut validation = Validation::new(Algorithm::HS256);
    validation.leeway = 0;
    validation.sub = Some("raccoon-automation-api".into());
    decode::<Claims>(
        token,
        &DecodingKey::from_secret(secret.as_bytes()),
        &validation,
    )
    .is_ok_and(|token| token.claims.iat <= super::store::now())
}

fn generate_secret() -> BrowserResult<String> {
    let mut bytes = [0u8; 32];
    SystemRandom::new().fill(&mut bytes).map_err(|_| {
        BrowserError::new(
            "authentication_failed",
            "Unable to generate automation signing key",
        )
    })?;
    Ok(bytes.iter().map(|byte| format!("{byte:02x}")).collect())
}

enum ApiError {
    Browser(BrowserError),
    Plugin(PluginErrorPayload),
}

impl From<BrowserError> for ApiError {
    fn from(error: BrowserError) -> Self {
        Self::Browser(error)
    }
}

impl From<PluginErrorPayload> for ApiError {
    fn from(error: PluginErrorPayload) -> Self {
        Self::Plugin(error)
    }
}

impl From<HostError> for ApiError {
    fn from(error: HostError) -> Self {
        Self::Plugin(PluginErrorPayload::new(
            error.code(),
            &error.message(),
            error.retryable(),
        ))
    }
}

impl IntoResponse for ApiError {
    fn into_response(self) -> Response {
        match self {
            Self::Browser(error) => {
                let status = status_for(&error.code);
                (
                    status,
                    Json(json!({
                        "code": error.code,
                        "error": error.message,
                        "retryable": error.retryable
                    })),
                )
                    .into_response()
            }
            Self::Plugin(error) => {
                let status = plugin_status_for(&error.code);
                (
                    status,
                    Json(json!({
                        "code": error.code,
                        "error": error.message,
                        "retryable": error.retryable
                    })),
                )
                    .into_response()
            }
        }
    }
}

fn plugin_status_for(code: &str) -> StatusCode {
    match code {
        "INVALID_REQUEST" | "INVALID_INPUT" | "VALIDATION_FAILED" => StatusCode::BAD_REQUEST,
        "PERMISSION_DENIED" | "UNAUTHORIZED" | "LICENSE_REQUIRED" => StatusCode::FORBIDDEN,
        "NOT_FOUND" | "NOT_CONFIGURED" => StatusCode::NOT_FOUND,
        "CONFLICT" | "PROXY_IN_USE" | "STALE_GENERATION" => StatusCode::CONFLICT,
        "RATE_LIMITED" => StatusCode::TOO_MANY_REQUESTS,
        "UNAVAILABLE" | "NOT_READY" | "CANCELLED" => StatusCode::SERVICE_UNAVAILABLE,
        "TIMEOUT" => StatusCode::GATEWAY_TIMEOUT,
        _ => StatusCode::BAD_GATEWAY,
    }
}

fn status_for(code: &str) -> StatusCode {
    match code {
        "invalid_config" => StatusCode::BAD_REQUEST,
        "password_required" => StatusCode::UNAUTHORIZED,
        "connection_missing" | "project_missing" | "module_missing" | "window_missing"
        | "profile_missing" | "profile_trashed" | "template_missing" | "trash_missing"
        | "proxy_missing" | "not_found" => StatusCode::NOT_FOUND,
        "scope_mismatch" | "permission_denied" => StatusCode::FORBIDDEN,
        "conflict"
        | "operation_conflict"
        | "operation_cancelled"
        | "launch_cancelled"
        | "profile_busy"
        | "proxy_in_use"
        | "tag_in_use"
        | "operation_uncertain"
        | "operation_pending" => StatusCode::CONFLICT,
        "rate_limited" => StatusCode::TOO_MANY_REQUESTS,
        "direct_confirmation_required" => StatusCode::PRECONDITION_REQUIRED,
        "change_ip_failed" | "change_ip_unchanged" => StatusCode::BAD_GATEWAY,
        "unsupported" | "unsupported_operation" => StatusCode::NOT_IMPLEMENTED,
        "unavailable" | "connection_unavailable" | "data_root_migrating" | "task_interrupted" => {
            StatusCode::SERVICE_UNAVAILABLE
        }
        _ => StatusCode::INTERNAL_SERVER_ERROR,
    }
}

type ApiResult = Result<Json<Value>, ApiError>;

fn answer(value: impl Serialize) -> ApiResult {
    Ok(Json(serde_json::to_value(value).map_err(storage_error)?))
}

fn authorized(headers: &HeaderMap, secret: &Secret) -> bool {
    headers
        .get(AUTHORIZATION)
        .and_then(|value| value.to_str().ok())
        .and_then(|value| value.split_once(' '))
        .filter(|(scheme, _)| scheme.eq_ignore_ascii_case("bearer"))
        .is_some_and(|(_, token)| {
            secret
                .read()
                .is_ok_and(|secret| verify(&secret, token.trim()))
        })
}

async fn auth(State(secret): State<Secret>, request: Request, next: Next) -> Response {
    if !authorized(request.headers(), &secret) {
        return (
            StatusCode::UNAUTHORIZED,
            [("www-authenticate", "Bearer")],
            Json(json!({"code":"unauthorized","error":"A valid automation Bearer token is required"})),
        )
            .into_response();
    }
    next.run(request).await
}

/// The canonical scope is the query on every automation request, including
/// writes. No selected desktop Workspace or payload can supply a fallback.
#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Scope {
    connection_id: String,
}

fn parse_scope(uri: &Uri) -> BrowserResult<Scope> {
    let Query(scope) = Query::<Scope>::try_from_uri(uri)
        .map_err(|_| invalid("Exactly one connectionId query parameter is required"))?;
    if scope.connection_id.is_empty()
        || scope.connection_id.len() > 256
        || scope.connection_id.trim() != scope.connection_id
        || scope.connection_id.chars().any(char::is_control)
    {
        return Err(invalid(
            "A nonempty connectionId query parameter is required",
        ));
    }
    Ok(scope)
}

async fn scope(
    State(windows): State<Arc<WindowService>>,
    mut request: Request,
    next: Next,
) -> Response {
    let scope = match parse_scope(request.uri()) {
        Ok(scope) => scope,
        Err(error) => return ApiError::from(error).into_response(),
    };
    let connection_id = scope.connection_id.clone();
    let check_windows = Arc::clone(&windows);
    if let Err(error) =
        blocking(move || check_windows.connections.get(&connection_id).map(|_| ())).await
    {
        return ApiError::from(error).into_response();
    }
    request.extensions_mut().insert(scope);
    next.run(request).await
}

#[derive(Clone)]
struct ApiState {
    service: Arc<AutomationService>,
    windows: Arc<WindowService>,
    plugins: Arc<PluginHost>,
    app: tauri::AppHandle,
}

impl FromRef<ApiState> for Arc<AutomationService> {
    fn from_ref(state: &ApiState) -> Self {
        state.service.clone()
    }
}

impl FromRef<ApiState> for Arc<WindowService> {
    fn from_ref(state: &ApiState) -> Self {
        state.windows.clone()
    }
}

impl FromRef<ApiState> for Arc<PluginHost> {
    fn from_ref(state: &ApiState) -> Self {
        state.plugins.clone()
    }
}

impl FromRef<ApiState> for tauri::AppHandle {
    fn from_ref(state: &ApiState) -> Self {
        state.app.clone()
    }
}

fn router(
    service: Arc<AutomationService>,
    plugins: Arc<PluginHost>,
    secret: Secret,
    app: tauri::AppHandle,
) -> Router {
    let state = ApiState {
        windows: service.windows.clone(),
        service,
        plugins,
        app,
    };
    let protected = Router::new()
        .route(
            "/automation/projects",
            get(list_projects).post(create_project),
        )
        .route(
            "/automation/projects/:id",
            get(get_project).put(save_project).delete(delete_project),
        )
        .route(
            "/automation/projects/:id/duplicate",
            post(duplicate_project),
        )
        .route("/automation/projects/:id/export", get(export_project))
        .route("/automation/projects/:id/run", post(run_project))
        .route(
            "/automation/projects/:id/reconcile",
            post(reconcile_project),
        )
        .route("/automation/projects/:id/stop", post(stop_project))
        .route("/automation/projects/:id/status", get(project_status))
        .route("/automation/import", post(import_project))
        .route("/automation/runs", get(list_runs))
        .route(
            "/automation/modules",
            get(list_modules).post(install_module),
        )
        .route("/automation/modules/:id", delete(remove_module))
        .route(
            "/automation/modules/:id/permissions",
            get(module_permissions),
        )
        .route("/automation/modules/:id/grant", post(grant_module))
        .route("/fingerprints", get(list_shardbrowser_fingerprints))
        .route("/fingerprint/new", get(new_shardbrowser_fingerprint))
        .route(
            "/fingerprint/new/:platform",
            get(new_shardbrowser_fingerprint_for),
        )
        .route("/proxies", get(list_proxies).post(add_proxy))
        .route("/proxies/:id", delete(delete_proxy))
        .route("/proxies/:id/change-ip", post(change_proxy_ip))
        .route("/profiles", get(list_profiles).post(create_profile))
        .route("/profiles/temporary", post(create_temporary_profile))
        .route(
            "/profiles/:id",
            get(get_profile)
                .patch(update_profile)
                .delete(delete_profile),
        )
        .route("/profiles/:id/start", post(start_profile))
        .route("/profiles/:id/cdp", get(get_profile_cdp))
        .route("/profiles/:id/launch-cancel", post(cancel_profile_launch))
        .route("/profiles/:id/stop", post(stop_profile))
        .route(
            "/profiles/:id/cookies",
            get(export_profile_cookies).post(import_profile_cookies),
        )
        .route("/profiles/:id/clear-data", post(clear_profile_local_data))
        .route("/profiles/:id/tags", put(set_profile_tags))
        .route("/running", get(list_running_profiles))
        .route("/trash", get(list_trash))
        .route("/trash/:id/restore", post(restore_trash_profile))
        .route("/trash/:id", delete(purge_trash_profile))
        .route("/folders", get(list_folders).post(create_folder))
        .route(
            "/folders/:id",
            get(get_folder).patch(update_folder).delete(delete_folder),
        )
        .route("/folders/:id/profiles", post(create_folder_profile))
        .route("/tags", get(list_tags).post(save_tag))
        .route("/tags/:id", delete(delete_tag))
        .route("/templates", get(list_templates).post(save_template))
        .route("/templates/:id", delete(delete_template))
        .route(
            "/templates/:id/profiles",
            post(create_profile_from_template),
        )
        .route("/extensions", get(list_extensions).post(add_extension))
        .route("/extensions/:id", delete(delete_extension))
        .route("/extensions/updates", get(list_extension_updates))
        .route("/extensions/updates/check", post(check_extension_updates))
        .route("/extensions/updates/apply", post(apply_extension_updates))
        .route("/bookmarks", get(list_bookmarks).post(save_bookmark))
        .route("/bookmarks/:id", delete(delete_bookmark))
        .layer(DefaultBodyLimit::max(BODY_LIMIT))
        .route_layer(middleware::from_fn_with_state(state.clone(), scope))
        .route_layer(middleware::from_fn_with_state(secret.clone(), auth))
        .with_state(state.clone());
    let app_scoped = Router::new()
        .route("/connections", get(list_connections))
        .route("/plugins", get(list_plugins))
        .route("/plugins/:id/call", post(call_plugin))
        .layer(DefaultBodyLimit::max(BODY_LIMIT))
        .route_layer(middleware::from_fn_with_state(secret, auth))
        .with_state(state);
    protected.merge(app_scoped).route("/health", get(health))
}

async fn health() -> Json<Value> {
    Json(json!({"ok":true,"name":"raccoon-automation","version":env!("CARGO_PKG_VERSION")}))
}

async fn list_connections(State(windows): State<Arc<WindowService>>) -> ApiResult {
    let views = blocking(move || {
        windows
            .connections
            .list()?
            .into_iter()
            .map(|connection| {
                let capabilities = windows.registry.get(connection.provider_id)?.capabilities();
                Ok(json!({
                    "id": connection.id,
                    "providerId": connection.provider_id,
                    "name": connection.name,
                    "enabled": connection.enabled,
                    "capabilities": capabilities,
                }))
            })
            .collect::<BrowserResult<Vec<_>>>()
    })
    .await?;
    answer(views)
}

fn default_plugin_payload() -> Value {
    json!({})
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct PluginCallRequest {
    method: String,
    #[serde(default)]
    capability: Option<String>,
    #[serde(default = "default_plugin_payload")]
    payload: Value,
    #[serde(default)]
    deadline_ms: Option<u64>,
    #[serde(default)]
    expected_identity: Option<String>,
}

fn validate_plugin_id(id: &str) -> BrowserResult<()> {
    if id.is_empty()
        || id.len() > 128
        || id.trim() != id
        || id.chars().any(char::is_control)
        || id.contains('/')
        || id.contains('\\')
    {
        return Err(invalid("A valid plugin id is required"));
    }
    Ok(())
}

fn plugin_summary(view: &PluginView) -> Value {
    let granted_caps: Vec<Capability> = view
        .granted
        .iter()
        .filter_map(|name| Capability::parse(name))
        .collect();
    let methods: Vec<&str> = view
        .methods
        .iter()
        .map(String::as_str)
        .filter(|method| plugin_service::is_http_callable_method(&granted_caps, method))
        .collect();
    let runtime_identity = view
        .runtime_generation
        .as_deref()
        .filter(|generation| !generation.is_empty() && !view.installation.is_empty())
        .map(|generation| format!("{}:{generation}", view.installation));
    json!({
        "id": view.id,
        "name": view.name,
        "version": view.version,
        "state": view.state,
        "enabled": view.enabled,
        "capabilities": view.capabilities,
        "granted": view.granted,
        "methods": methods,
        "runtimeGeneration": view.runtime_generation,
        "runtimeIdentity": runtime_identity,
        "licenseRequired": view.license_required,
    })
}

fn resolve_plugin_capability(
    requested: Option<&str>,
    view: &PluginView,
) -> Result<Capability, ApiError> {
    if let Some(raw) = requested {
        let trimmed = raw.trim();
        if trimmed.is_empty() {
            return Err(invalid("capability must be a non-empty capability name").into());
        }
        return Capability::parse(trimmed)
            .ok_or_else(|| invalid("Unknown plugin capability").into());
    }
    let granted: Vec<Capability> = view
        .granted
        .iter()
        .filter_map(|name| Capability::parse(name))
        .collect();
    match granted.as_slice() {
        [only] => Ok(*only),
        [] => Err(PluginErrorPayload::new(
            "PERMISSION_DENIED",
            "插件没有已授权的能力，请先检查插件状态或显式传入 capability",
            false,
        )
        .into()),
        _ => Err(invalid(
            "This plugin has multiple granted capabilities; specify capability explicitly",
        )
        .into()),
    }
}

async fn list_plugins(State(plugins): State<Arc<PluginHost>>) -> ApiResult {
    let views = tauri::async_runtime::spawn_blocking(move || plugins.catalog())
        .await
        .map_err(|_| BrowserError::new("unavailable", "Plugin catalog task was interrupted"))?
        .map_err(ApiError::from)?;
    let installed: Vec<Value> = views
        .iter()
        .filter(|view| view.state != "available")
        .map(plugin_summary)
        .collect();
    answer(installed)
}

async fn call_plugin(
    State(plugins): State<Arc<PluginHost>>,
    State(windows): State<Arc<WindowService>>,
    Path(id): Path<String>,
    Json(body): Json<PluginCallRequest>,
) -> ApiResult {
    validate_plugin_id(&id)?;
    let expected_identity = match body.expected_identity {
        Some(raw) => {
            if raw.trim().is_empty() || raw.len() > 512 || raw.chars().any(char::is_control) {
                return Err(invalid("expectedIdentity must be a valid runtime identity").into());
            }
            Some(raw)
        }
        None => None,
    };
    let payload_bytes = serde_json::to_vec(&body.payload)
        .map_err(|_| invalid("Plugin call payload must be valid JSON"))?;
    if payload_bytes.len() > PLUGIN_PAYLOAD_LIMIT {
        return Err(invalid("Plugin call payload exceeds the single-request size limit").into());
    }
    let deadline = Duration::from_millis(body.deadline_ms.unwrap_or(30_000).clamp(1_000, 120_000));
    let method = body.method;
    let requested_capability = body.capability;
    let payload = body.payload;
    let result = tauri::async_runtime::spawn_blocking(move || -> Result<Value, ApiError> {
        let view = plugins.view_of(&id).map_err(ApiError::from)?;
        let capability = resolve_plugin_capability(requested_capability.as_deref(), &view)?;
        plugin_service::automation_http_method_capability(capability, &method).map_err(
            |message| {
                ApiError::from(PluginErrorPayload::new(
                    "PERMISSION_DENIED",
                    &message,
                    false,
                ))
            },
        )?;
        let guard_input = CallInput {
            id: id.clone(),
            capability: capability.as_str().to_owned(),
            method: method.clone(),
            payload: payload.clone(),
            deadline_ms: Some(deadline.as_millis() as u64),
            expected_identity: expected_identity.clone(),
        };
        plugin_service::guard_proxy_pool_delete(&windows, Some(&plugins), &guard_input)
            .map_err(ApiError::from)?;
        match expected_identity.as_deref() {
            Some(identity) => {
                plugins.call_generation(&id, identity, capability, &method, payload, deadline)
            }
            None => plugins.call(&id, capability, &method, payload, deadline),
        }
        .map_err(ApiError::from)
    })
    .await
    .map_err(|_| BrowserError::new("unavailable", "Plugin call task was interrupted"))??;
    Ok(Json(result))
}

async fn list_projects(
    State(service): State<Arc<AutomationService>>,
    Extension(scope): Extension<Scope>,
) -> ApiResult {
    answer(service.list_projects(scope.connection_id).await?)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct CreateRequest {
    #[serde(default)]
    name: String,
}

async fn create_project(
    State(app): State<tauri::AppHandle>,
    State(service): State<Arc<AutomationService>>,
    Extension(scope): Extension<Scope>,
    Json(body): Json<CreateRequest>,
) -> ApiResult {
    let project = service
        .create_project(scope.connection_id, body.name)
        .await?;
    emit_store_changed(&app, "automation");
    answer(project)
}

async fn get_project(
    State(service): State<Arc<AutomationService>>,
    Extension(scope): Extension<Scope>,
    Path(id): Path<String>,
) -> ApiResult {
    answer(service.get_project(scope.connection_id, id).await?)
}

async fn save_project(
    State(app): State<tauri::AppHandle>,
    State(service): State<Arc<AutomationService>>,
    Extension(scope): Extension<Scope>,
    Path(id): Path<String>,
    Json(mut body): Json<Value>,
) -> ApiResult {
    let object = body
        .as_object_mut()
        .ok_or_else(|| invalid("A project object is required"))?;
    object.insert("id".into(), json!(id));
    let project: Project =
        serde_json::from_value(body).map_err(|_| invalid("Invalid automation project"))?;
    let saved = service.save_project(scope.connection_id, project).await?;
    emit_store_changed(&app, "automation");
    answer(saved)
}

async fn delete_project(
    State(app): State<tauri::AppHandle>,
    State(service): State<Arc<AutomationService>>,
    Extension(scope): Extension<Scope>,
    Path(id): Path<String>,
) -> ApiResult {
    service
        .delete_project(scope.connection_id, id.clone())
        .await?;
    emit_store_changed(&app, "automation");
    answer(json!({"deleted":true,"id":id}))
}

async fn duplicate_project(
    State(app): State<tauri::AppHandle>,
    State(service): State<Arc<AutomationService>>,
    Extension(scope): Extension<Scope>,
    Path(id): Path<String>,
) -> ApiResult {
    let copy = service.duplicate_project(scope.connection_id, id).await?;
    emit_store_changed(&app, "automation");
    answer(copy)
}

async fn export_project(
    State(service): State<Arc<AutomationService>>,
    Extension(scope): Extension<Scope>,
    Path(id): Path<String>,
) -> ApiResult {
    answer(service.export_bundle(&scope.connection_id, &id).await?)
}

async fn import_project(
    State(app): State<tauri::AppHandle>,
    State(service): State<Arc<AutomationService>>,
    Extension(scope): Extension<Scope>,
    Json(body): Json<Value>,
) -> ApiResult {
    let project = service.import_bundle(&scope.connection_id, body).await?;
    emit_store_changed(&app, "automation");
    answer(project)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct RunRequest {
    operation_id: String,
    #[serde(default)]
    confirm_direct: bool,
}

async fn run_project(
    State(app): State<tauri::AppHandle>,
    State(service): State<Arc<AutomationService>>,
    Extension(scope): Extension<Scope>,
    Path(id): Path<String>,
    Json(body): Json<RunRequest>,
) -> ApiResult {
    let RunRequest {
        operation_id,
        confirm_direct,
    } = body;
    if operation_id.trim().is_empty() || operation_id.len() > 256 {
        return Err(invalid("A stable operationId is required").into());
    }
    let run = service
        .run(scope.connection_id, id, operation_id, confirm_direct)
        .await?;
    emit_store_changed(&app, "automation");
    answer(run)
}

async fn stop_project(
    State(app): State<tauri::AppHandle>,
    State(service): State<Arc<AutomationService>>,
    Extension(scope): Extension<Scope>,
    Path(id): Path<String>,
) -> ApiResult {
    let returned_id = id.clone();
    blocking(move || service.stop(&scope.connection_id, &id)).await?;
    emit_store_changed(&app, "automation");
    answer(json!({"project_id":returned_id,"stopping":true}))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ReconcileRequest {
    confirmed: bool,
}

async fn reconcile_project(
    State(service): State<Arc<AutomationService>>,
    Extension(scope): Extension<Scope>,
    Path(id): Path<String>,
    Json(body): Json<ReconcileRequest>,
) -> ApiResult {
    answer(
        service
            .reconcile_run(scope.connection_id, id, body.confirmed)
            .await?,
    )
}

async fn project_status(
    State(service): State<Arc<AutomationService>>,
    Extension(scope): Extension<Scope>,
    Path(id): Path<String>,
) -> ApiResult {
    answer(service.project_status(scope.connection_id, id).await?)
}

async fn list_runs(
    State(service): State<Arc<AutomationService>>,
    Extension(scope): Extension<Scope>,
) -> ApiResult {
    answer(service.fleet(scope.connection_id).await?)
}

async fn list_modules(
    State(service): State<Arc<AutomationService>>,
    Extension(scope): Extension<Scope>,
) -> ApiResult {
    answer(service.list_modules(scope.connection_id).await?)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct InstallRequest {
    path: String,
}

async fn install_module(
    State(service): State<Arc<AutomationService>>,
    Extension(scope): Extension<Scope>,
    Json(body): Json<InstallRequest>,
) -> ApiResult {
    if body.path.trim().is_empty() {
        return Err(invalid("A local WASM path is required").into());
    }
    answer(
        service
            .install_module(&scope.connection_id, body.path)
            .await?,
    )
}

async fn remove_module(
    State(service): State<Arc<AutomationService>>,
    Extension(scope): Extension<Scope>,
    Path(id): Path<String>,
) -> ApiResult {
    service
        .remove_module(&scope.connection_id, id.clone())
        .await?;
    answer(json!({"deleted":true,"id":id}))
}

async fn module_permissions(
    State(service): State<Arc<AutomationService>>,
    Extension(scope): Extension<Scope>,
    Path(id): Path<String>,
) -> ApiResult {
    answer(service.module_permissions(scope.connection_id, id).await?)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct GrantRequest {
    modules: Vec<String>,
    flows: Vec<String>,
}

async fn grant_module(
    State(service): State<Arc<AutomationService>>,
    Extension(scope): Extension<Scope>,
    Path(id): Path<String>,
    Json(body): Json<GrantRequest>,
) -> ApiResult {
    answer(
        service
            .grant_module(scope.connection_id, id, body.modules, body.flows)
            .await?,
    )
}

async fn list_shardbrowser_fingerprints(
    State(windows): State<Arc<WindowService>>,
    Extension(scope): Extension<Scope>,
) -> ApiResult {
    let connection_id = scope.connection_id;
    let entries = blocking(move || {
        shardbrowser_fingerprints::list(&windows, &connection_id).map(|entries| {
            entries
                .into_iter()
                .map(|entry| {
                    json!({
                        "id": entry.id,
                        "label": entry.label,
                        "platform": entry.platform,
                        "chrome": entry.chrome,
                        "gpu": entry.gpu,
                        "builtin": entry.builtin,
                    })
                })
                .collect::<Vec<_>>()
        })
    })
    .await?;
    answer(entries)
}

async fn new_shardbrowser_fingerprint(
    State(windows): State<Arc<WindowService>>,
    Extension(scope): Extension<Scope>,
) -> ApiResult {
    let connection_id = scope.connection_id;
    let fingerprint =
        blocking(move || shardbrowser_fingerprints::generate(&windows, &connection_id, None, None))
            .await?;
    answer(json!({"fingerprint": fingerprint}))
}

async fn new_shardbrowser_fingerprint_for(
    State(windows): State<Arc<WindowService>>,
    Extension(scope): Extension<Scope>,
    Path(platform): Path<String>,
) -> ApiResult {
    let connection_id = scope.connection_id;
    let fingerprint = blocking(move || {
        shardbrowser_fingerprints::generate(&windows, &connection_id, Some(&platform), None)
    })
    .await?;
    answer(json!({"fingerprint": fingerprint}))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct AddProxyRequest {
    proxy: Option<String>,
    kind: Option<String>,
    host: Option<String>,
    port: Option<u16>,
    username: Option<String>,
    password: Option<String>,
    name: Option<String>,
    country: Option<String>,
    notes: Option<String>,
    #[serde(alias = "changeIpUrl")]
    change_ip_url: Option<String>,
}

fn proxy_kind(value: Option<&str>) -> ProxyKind {
    match value {
        Some("http") => ProxyKind::Http,
        Some("https") => ProxyKind::Https,
        _ => ProxyKind::Socks5,
    }
}

fn proxy_summary(entry: &ProxyEntry) -> Value {
    json!({
        "id": entry.id,
        "name": entry.name,
        "kind": entry.kind,
        "host": entry.host,
        "port": entry.port,
        "country": entry.country,
    })
}

fn add_proxy_entry(body: AddProxyRequest) -> BrowserResult<(ProxyEntry, Option<String>)> {
    let change_ip_url = body
        .change_ip_url
        .map(|url| url.trim().to_owned())
        .filter(|url| !url.is_empty());
    if let Some(url) = change_ip_url.as_deref() {
        let valid = url::Url::parse(url).is_ok_and(|url| matches!(url.scheme(), "http" | "https"));
        if !valid || url.len() > 2048 || url.chars().any(char::is_control) {
            return Err(invalid("`change_ip_url` must be an http(s) link"));
        }
    }

    let mut entry = if let Some(raw) = body.proxy {
        if raw.contains('\n') || raw.contains('\r') {
            return Err(invalid("`proxy` must contain exactly one proxy"));
        }
        bulk_parse(&raw, ProxyKind::Socks5)?
            .into_iter()
            .next()
            .ok_or_else(|| invalid("`proxy` is empty"))?
    } else {
        let host = body
            .host
            .ok_or_else(|| invalid("`proxy` string or host+port required"))?;
        let port = body.port.ok_or_else(|| invalid("`port` required"))?;
        ProxyEntry {
            id: String::new(),
            name: format!("{host}:{port}"),
            kind: proxy_kind(body.kind.as_deref()),
            host,
            port,
            username: body.username.unwrap_or_default(),
            password: body.password.unwrap_or_default(),
            country: String::new(),
            notes: String::new(),
        }
    };
    if let Some(name) = body.name.filter(|name| !name.trim().is_empty()) {
        entry.name = name;
    }
    if let Some(country) = body.country {
        entry.country = country;
    }
    if let Some(notes) = body.notes {
        entry.notes = notes;
    }
    Ok((entry, change_ip_url))
}

async fn list_proxies(
    State(windows): State<Arc<WindowService>>,
    Extension(_scope): Extension<Scope>,
) -> ApiResult {
    let entries = blocking(move || ProxyLibrary::new(windows.store.database_path()).list()).await?;
    answer(entries.iter().map(proxy_summary).collect::<Vec<_>>())
}

async fn add_proxy(
    State(app): State<tauri::AppHandle>,
    State(windows): State<Arc<WindowService>>,
    Extension(_scope): Extension<Scope>,
    Json(body): Json<AddProxyRequest>,
) -> ApiResult {
    let (entry, change_ip_url) = add_proxy_entry(body)?;
    let stored = blocking(move || {
        let library = ProxyLibrary::new(windows.store.database_path());
        let stored = library.save_dedup(entry)?;
        if let Some(url) = change_ip_url.as_deref() {
            library.rotation_set(&stored.id, Some(url))?;
        }
        Ok(stored)
    })
    .await?;
    emit_store_changed(&app, "proxies");
    answer(proxy_summary(&stored))
}

async fn delete_proxy(
    State(app): State<tauri::AppHandle>,
    State(windows): State<Arc<WindowService>>,
    Extension(_scope): Extension<Scope>,
    Path(id): Path<String>,
) -> ApiResult {
    let deleted = id.clone();
    blocking(move || ProxyLibrary::new(windows.store.database_path()).delete(&id)).await?;
    emit_store_changed(&app, "proxies");
    answer(json!({"deleted": true, "id": deleted}))
}

async fn change_proxy_ip(
    State(app): State<tauri::AppHandle>,
    State(windows): State<Arc<WindowService>>,
    Extension(_scope): Extension<Scope>,
    Path(id): Path<String>,
) -> ApiResult {
    let changed = id.clone();
    let outcome =
        blocking(move || ProxyLibrary::new(windows.store.database_path()).change_ip(&id)).await?;
    emit_store_changed(&app, "proxies");
    answer(json!({
        "id": changed,
        "changed": outcome.changed,
        "before": outcome.before,
        "ip": outcome.ip,
        "country": outcome.country,
    }))
}

async fn list_profiles(
    State(windows): State<Arc<WindowService>>,
    Extension(scope): Extension<Scope>,
) -> ApiResult {
    answer(blocking(move || windows.list(Some(&scope.connection_id))).await?)
}

#[derive(Deserialize)]
#[serde(untagged)]
enum CreateProfileRequest {
    Native(Box<CreateWindowInput>),
    Official(Box<OfficialCreateProfileRequest>),
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct OfficialCreateProfileRequest {
    fingerprint: Value,
    #[serde(default)]
    name: Option<String>,
    #[serde(default)]
    notes: Option<String>,
    #[serde(default)]
    proxy_id: Option<String>,
    #[serde(default)]
    proxy: Option<String>,
    #[serde(default)]
    folder: Option<String>,
    #[serde(default)]
    color: Option<String>,
    #[serde(default)]
    extensions: Option<Vec<String>>,
    #[serde(default)]
    refresh_rate: Option<i64>,
    #[serde(default, rename = "operationId", alias = "operation_id")]
    operation_id: Option<String>,
}

fn clean_profile_color(value: &str) -> BrowserResult<Option<String>> {
    let color = value.trim().to_ascii_lowercase();
    if color.is_empty() {
        return Ok(None);
    }
    if !(color.len() == 4 || color.len() == 7)
        || !color.starts_with('#')
        || !color[1..].bytes().all(|byte| byte.is_ascii_hexdigit())
    {
        return Err(invalid("color must be a #rgb or #rrggbb value"));
    }
    Ok(Some(color))
}

fn strict_extensions(
    windows: &WindowService,
    connection_id: &str,
    requested: &[String],
) -> BrowserResult<Vec<String>> {
    let known: HashSet<String> = shardbrowser_extensions::list_internal(windows, connection_id)?
        .into_iter()
        .map(|extension| extension.id)
        .collect();
    let missing = requested
        .iter()
        .filter(|id| !known.contains(id.as_str()))
        .cloned()
        .collect::<Vec<_>>();
    if !missing.is_empty() {
        return Err(invalid(format!(
            "no such extension: {}",
            missing.join(", ")
        )));
    }
    let mut seen = HashSet::new();
    Ok(requested
        .iter()
        .filter(|id| seen.insert((*id).clone()))
        .cloned()
        .collect())
}

fn official_create_input(
    windows: &WindowService,
    connection_id: &str,
    request: OfficialCreateProfileRequest,
    idempotency_key: Option<&str>,
) -> BrowserResult<CreateWindowInput> {
    let connection = windows.connections.get(connection_id)?;
    if connection.provider_id != BrowserProviderId::ShardBrowser {
        return Err(BrowserError::unsupported(
            "The official flat Profile payload is only supported for ShardBrowser",
        ));
    }
    let fingerprint = request
        .fingerprint
        .as_object()
        .cloned()
        .ok_or_else(|| invalid("`fingerprint` must be an object"))?;
    let fingerprint_id = fingerprint
        .get("_meta")
        .and_then(Value::as_object)
        .and_then(|meta| meta.get("gpu_preset_id"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|id| !id.is_empty())
        .unwrap_or("api")
        .to_owned();
    let mut config = Value::Object(fingerprint);
    if let Some(object) = config.as_object_mut() {
        object.remove("_meta");
    }
    let name = request
        .name
        .as_deref()
        .map(str::trim)
        .filter(|name| !name.is_empty())
        .map(str::to_owned)
        .or_else(|| {
            config
                .get("name")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|name| !name.is_empty())
                .map(str::to_owned)
        })
        .unwrap_or_else(|| "Profile".into());
    let notes = request.notes.unwrap_or_default();
    if let Some(refresh_rate) = request.refresh_rate {
        if !(1..=1_000).contains(&refresh_rate) {
            return Err(invalid("refresh_rate must be between 1 and 1000"));
        }
        if !config.get("screen").is_some_and(Value::is_object) {
            config["screen"] = json!({});
        }
        config["screen"]["refresh_rate"] = json!(refresh_rate);
    }
    let extensions = request
        .extensions
        .as_deref()
        .map(|extensions| strict_extensions(windows, connection_id, extensions))
        .transpose()?;
    let color = request
        .color
        .as_deref()
        .map(clean_profile_color)
        .transpose()?
        .flatten();
    attach_config_meta(
        &mut config,
        &fingerprint_id,
        color.as_deref(),
        extensions,
        None,
        false,
    )?;
    config["name"] = json!(name);
    config["notes"] = json!(notes);
    let proxy_id = request
        .proxy_id
        .map(|id| id.trim().to_owned())
        .filter(|id| !id.is_empty());
    let proxy = if proxy_id.is_none() {
        request
            .proxy
            .map(|proxy| proxy.trim().to_owned())
            .filter(|proxy| !proxy.is_empty())
    } else {
        None
    };
    if let Some(id) = proxy_id.as_deref() {
        ProxyLibrary::new(windows.store.database_path()).get(id)?;
    }
    let proxy_mode = if proxy_id.is_some() || proxy.is_some() {
        ProxyMode::Manual
    } else {
        ProxyMode::Direct
    };
    let header_operation_id = idempotency_key
        .map(str::trim)
        .filter(|key| uuid::Uuid::parse_str(key).is_ok())
        .map(str::to_owned);
    Ok(CreateWindowInput {
        operation_id: request
            .operation_id
            .map(|id| id.trim().to_owned())
            .filter(|id| !id.is_empty())
            .or(header_operation_id)
            .unwrap_or_else(|| uuid::Uuid::new_v4().to_string()),
        connection_id: connection_id.to_owned(),
        temporary: false,
        name,
        color,
        pinned: Some(false),
        tag_ids: None,
        extension_ids: None,
        proxy_mode,
        proxy,
        proxy_id,
        proxy_plugin: None,
        proxy_endpoint: None,
        settings: WindowSettings {
            note: notes,
            shardbrowser: Some(config),
            ..WindowSettings::default()
        },
        group_id: resolve_optional_folder(windows, connection_id, request.folder.as_deref(), true)?,
        kernel_version: None,
    })
}

async fn create_profile(
    State(app): State<tauri::AppHandle>,
    State(windows): State<Arc<WindowService>>,
    Extension(scope): Extension<Scope>,
    headers: HeaderMap,
    Json(body): Json<Value>,
) -> ApiResult {
    let request: CreateProfileRequest =
        serde_json::from_value(body).map_err(|_| invalid("Invalid Profile create payload"))?;
    let idempotency_key = headers
        .get("idempotency-key")
        .and_then(|value| value.to_str().ok())
        .map(str::to_owned);
    let connection_id = scope.connection_id.clone();
    let created = blocking(move || match request {
        CreateProfileRequest::Native(input) => {
            if input.connection_id != connection_id {
                return Err(BrowserError::new(
                    "scope_mismatch",
                    "The request body connectionId must equal the query scope",
                ));
            }
            if input.operation_id.trim().is_empty() || input.operation_id.len() > 256 {
                return Err(invalid("A stable operationId is required"));
            }
            if input.connection_id.trim().is_empty() {
                return Err(invalid("A nonempty connectionId is required"));
            }
            if input.temporary {
                return Err(invalid(
                    "Use POST /profiles/temporary for temporary Profiles",
                ));
            }
            windows.create(*input)
        }
        CreateProfileRequest::Official(request) => {
            let input = official_create_input(
                &windows,
                &connection_id,
                *request,
                idempotency_key.as_deref(),
            )?;
            windows.create(input)
        }
    })
    .await?;
    emit_store_changed(&app, "profiles");
    answer(created)
}

fn fingerprint_source(input: &CreateWindowInput) -> Option<String> {
    input
        .settings
        .shardbrowser
        .as_ref()?
        .pointer("/_meta/gpu_preset_id")?
        .as_str()
        .map(str::to_owned)
}

fn numbered_profile_name(base: &str, existing: &HashSet<String>) -> String {
    let base = base.trim();
    let base = if base.is_empty() { "Profile" } else { base };
    for number in 1..=100_000usize {
        let suffix = format!(" {number}");
        let take = 40usize.saturating_sub(suffix.chars().count()).max(1);
        let stem = base
            .chars()
            .take(take)
            .collect::<String>()
            .trim_end()
            .to_owned();
        let candidate = format!("{stem}{suffix}");
        if !existing.contains(&candidate) {
            return candidate;
        }
    }
    "Profile".into()
}

fn attach_config_meta(
    config: &mut Value,
    fingerprint_id: &str,
    color: Option<&str>,
    extensions: Option<Vec<String>>,
    android_media: Option<bool>,
    temporary: bool,
) -> BrowserResult<()> {
    let object = config
        .as_object_mut()
        .ok_or_else(|| invalid("fingerprint must be an object"))?;
    let meta = object
        .entry("_meta")
        .or_insert_with(|| json!({}))
        .as_object_mut()
        .ok_or_else(|| invalid("fingerprint _meta must be an object"))?;
    meta.insert("id".into(), json!(""));
    meta.insert("rev".into(), json!(0));
    meta.insert("pinned".into(), json!(false));
    meta.insert("gpu_preset_id".into(), json!(fingerprint_id));
    if let Some(color) = color.map(str::trim).filter(|color| !color.is_empty()) {
        meta.insert("color".into(), json!(color));
    }
    if let Some(extensions) = extensions {
        meta.insert("extensions".into(), json!(extensions));
    }
    if android_media == Some(true) {
        meta.insert("android_media".into(), json!(true));
    }
    if temporary {
        meta.insert("temporary".into(), json!(true));
    }
    Ok(())
}

fn resolve_optional_folder(
    windows: &WindowService,
    connection_id: &str,
    value: Option<&str>,
    required: bool,
) -> BrowserResult<Option<String>> {
    let Some(value) = value.map(str::trim).filter(|value| !value.is_empty()) else {
        return Ok(None);
    };
    let store = folder_store(windows)?;
    match find_folder(&store, connection_id, value) {
        Ok(folder) => Ok(Some(folder.id)),
        Err(error) if required => Err(error),
        Err(_) => Ok(None),
    }
}

fn template_extensions(
    windows: &WindowService,
    connection_id: &str,
    requested: Option<&[String]>,
) -> BrowserResult<Option<Vec<String>>> {
    let Some(requested) = requested else {
        return Ok(None);
    };
    let known: HashSet<String> = shardbrowser_extensions::list_internal(windows, connection_id)?
        .into_iter()
        .map(|entry| entry.id)
        .collect();
    let mut seen = HashSet::new();
    Ok(Some(
        requested
            .iter()
            .filter(|id| known.contains(id.as_str()) && seen.insert((**id).clone()))
            .cloned()
            .collect(),
    ))
}

fn template_tags(
    windows: &WindowService,
    connection_id: &str,
    requested: &[String],
) -> BrowserResult<Vec<String>> {
    let known = TagLibrary::new(windows.store.database_path())
        .list(connection_id)?
        .tags
        .into_iter()
        .map(|tag| tag.id)
        .collect::<HashSet<_>>();
    let mut seen = HashSet::new();
    Ok(requested
        .iter()
        .filter(|id| known.contains(id.as_str()) && seen.insert((**id).clone()))
        .cloned()
        .collect())
}

#[derive(Default, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct FromTemplateRequest {
    #[serde(default)]
    operation_id: String,
    #[serde(default)]
    name: Option<String>,
    #[serde(default)]
    notes: Option<String>,
    #[serde(default, alias = "folder")]
    folder_id: Option<String>,
}

struct TemplateCreation {
    input: CreateWindowInput,
    template_id: String,
    fingerprint_id: Option<String>,
    tags: Vec<String>,
}

fn input_tag_ids(input: &CreateWindowInput) -> Option<Vec<String>> {
    if let Some(tags) = input.tag_ids.clone() {
        return Some(tags);
    }
    input
        .settings
        .shardbrowser
        .as_ref()?
        .pointer("/_meta/raccoon_tag_ids")
        .cloned()
        .and_then(|tags| serde_json::from_value(tags).ok())
}

async fn create_profile_from_template(
    State(app): State<tauri::AppHandle>,
    State(windows): State<Arc<WindowService>>,
    Extension(scope): Extension<Scope>,
    Path(template_id): Path<String>,
    raw: Bytes,
) -> ApiResult {
    let request = optional_body::<FromTemplateRequest>(&raw, "Invalid template create options")?
        .unwrap_or_default();
    if request.operation_id.trim().is_empty() || request.operation_id.len() > 256 {
        return Err(invalid("A stable operationId is required").into());
    }
    let source = format!("template:{template_id}");
    let connection_id = scope.connection_id.clone();
    let operation_id = request.operation_id.clone();
    let plan = blocking({
        let windows = Arc::clone(&windows);
        let source = source.clone();
        let template_id = template_id.clone();
        move || {
            let path = windows.store.database_path();
            if let Some(input) = windows.existing_create_input(&operation_id, &source)? {
                let fingerprint_id = fingerprint_source(&input);
                let tags = match input_tag_ids(&input) {
                    Some(tags) => tags,
                    None => match profile_templates::get_at(&path, &connection_id, &template_id) {
                        Ok(template) => template_tags(&windows, &connection_id, &template.tag_ids)?,
                        Err(error) if error.code == "template_missing" => Vec::new(),
                        Err(error) => return Err(error),
                    },
                };
                return Ok(TemplateCreation {
                    input,
                    template_id,
                    fingerprint_id,
                    tags,
                });
            }
            let template = profile_templates::get_at(&path, &connection_id, &template_id)?;
            let (fingerprint_id, mut config) =
                shardbrowser_fingerprints::generate_with_source_fallback(
                    &windows,
                    &connection_id,
                    template.source_os.as_deref(),
                    template.source_preset_id.as_deref(),
                )?;
            profile_templates::apply_settings(&mut config, &template.settings)?;
            let extensions = template_extensions(
                &windows,
                &connection_id,
                template.settings.extensions.as_deref(),
            )?;
            attach_config_meta(
                &mut config,
                &fingerprint_id,
                template.settings.color.as_deref(),
                extensions,
                template.settings.android_media,
                false,
            )?;
            let folder = request
                .folder_id
                .as_deref()
                .map(|value| resolve_optional_folder(&windows, &connection_id, Some(value), true))
                .transpose()?
                .flatten()
                .or(resolve_optional_folder(
                    &windows,
                    &connection_id,
                    template.folder_id.as_deref(),
                    false,
                )?);
            let existing = windows
                .store
                .list()
                .map_err(storage_error)?
                .into_iter()
                .filter(|record| record.binding.connection_id == connection_id)
                .map(|record| record.name)
                .collect::<HashSet<_>>();
            let name = request
                .name
                .as_deref()
                .map(str::trim)
                .filter(|name| !name.is_empty())
                .map(str::to_owned)
                .unwrap_or_else(|| numbered_profile_name(&template.name, &existing));
            let notes = request.notes.unwrap_or_default();
            let tags = template_tags(&windows, &connection_id, &template.tag_ids)?;
            let tags_for_plan = tags.clone();
            let input_tags = (!tags.is_empty()).then_some(tags);
            let (proxy_mode, proxy_id, proxy_plugin, proxy_endpoint) =
                match template.settings.proxy_id.as_deref() {
                    None => (ProxyMode::Direct, None, None, None),
                    Some(raw) => {
                        if let Some((plugin, endpoint)) =
                            crate::core::profile_templates::parse_plugin_proxy_id(raw)
                        {
                            (ProxyMode::Plugin, None, Some(plugin.to_owned()), endpoint)
                        } else {
                            ProxyLibrary::new(windows.store.database_path())
                                .get(raw)
                                .map_err(|_| {
                                    BrowserError::new(
                                        "proxy_missing",
                                        "模板绑定的代理已不存在，请先更新模板或显式指定代理",
                                    )
                                })?;
                            (ProxyMode::Manual, Some(raw.to_owned()), None, None)
                        }
                    }
                };
            let mut settings = WindowSettings {
                note: notes.clone(),
                timezone: template.settings.timezone.clone().unwrap_or_default(),
                locale: template.settings.language.clone().unwrap_or_default(),
                extra_launch_args: template
                    .settings
                    .extra_launch_args
                    .clone()
                    .unwrap_or_default(),
                shardbrowser_camera: template.settings.shardbrowser_camera.clone(),
                ..WindowSettings::default()
            };
            config["name"] = json!(name.clone());
            config["notes"] = json!(notes);
            settings.shardbrowser = Some(config);
            Ok(TemplateCreation {
                input: CreateWindowInput {
                    operation_id,
                    connection_id,
                    temporary: false,
                    name,
                    color: template.settings.color.clone(),
                    pinned: Some(false),
                    tag_ids: input_tags,
                    extension_ids: None,
                    proxy_mode,
                    proxy: None,
                    proxy_id,
                    proxy_plugin,
                    proxy_endpoint,
                    settings,
                    group_id: folder,
                    kernel_version: None,
                },
                template_id,
                fingerprint_id: Some(fingerprint_id),
                tags: tags_for_plan,
            })
        }
    })
    .await?;
    let TemplateCreation {
        input,
        template_id,
        fingerprint_id,
        tags,
    } = plan;
    let created = blocking({
        let windows = Arc::clone(&windows);
        move || windows.create_with_source(input, &source)
    })
    .await?;
    if !tags.is_empty() {
        let assigned = blocking({
            let windows = Arc::clone(&windows);
            let connection_id = scope.connection_id.clone();
            let profile_id = created.id.clone();
            move || {
                TagLibrary::new(windows.store.database_path())
                    .assign(&connection_id, BTreeMap::from([(profile_id, tags)]))
            }
        })
        .await;
        match assigned {
            Ok(()) => emit_store_changed(&app, "tags"),
            Err(error) => eprintln!(
                "[raccoon] profile {} was created without template tags: {}",
                created.id, error.message
            ),
        }
    }
    emit_store_changed(&app, "profiles");
    let mut value = serde_json::to_value(created).map_err(storage_error)?;
    value["templateId"] = json!(template_id);
    value["fingerprintId"] = json!(fingerprint_id);
    answer(value)
}

#[derive(Default, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct TemporaryProfileRequest {
    #[serde(default)]
    operation_id: String,
    #[serde(default)]
    fingerprint_id: Option<String>,
    #[serde(default)]
    platform: Option<String>,
    #[serde(default)]
    proxy: Option<String>,
    #[serde(default)]
    name: Option<String>,
    #[serde(default, alias = "folder")]
    folder_id: Option<String>,
    #[serde(default)]
    noise: Option<Value>,
    #[serde(default)]
    refresh_rate: Option<u16>,
}

fn apply_temporary_noise(config: &mut Value, request: &Value) -> BrowserResult<()> {
    const VECTORS: &[&str] = &[
        "canvas",
        "webgl",
        "audio",
        "client_rects",
        "sensors",
        "fonts",
    ];
    let requested = request
        .as_object()
        .ok_or_else(|| invalid("noise must be an object"))?;
    let object = config
        .as_object_mut()
        .ok_or_else(|| invalid("fingerprint must be an object"))?;
    let noise = object
        .entry("noise")
        .or_insert_with(|| json!({}))
        .as_object_mut()
        .ok_or_else(|| invalid("fingerprint noise must be an object"))?;
    for (key, value) in requested {
        if !VECTORS.contains(&key.as_str()) {
            return Err(invalid(format!("unknown noise vector `{key}`")));
        }
        let slot = noise
            .entry(key.clone())
            .or_insert_with(|| json!({"enabled": false, "seed": 0}));
        let slot = slot
            .as_object_mut()
            .ok_or_else(|| invalid(format!("noise.{key} must be an object")))?;
        match value {
            Value::Bool(enabled) => {
                slot.insert("enabled".into(), json!(enabled));
                if *enabled && key == "webgl" {
                    slot.insert("intensity".into(), json!(0.0005));
                }
                if *enabled && key == "client_rects" {
                    slot.insert("max_offset".into(), json!(1));
                }
            }
            Value::Object(fields) => {
                for (field, value) in fields {
                    if !matches!(
                        field.as_str(),
                        "enabled" | "seed" | "intensity" | "max_offset"
                    ) {
                        return Err(invalid(format!("unknown noise.{key} field `{field}`")));
                    }
                    slot.insert(field.clone(), value.clone());
                }
            }
            _ => return Err(invalid(format!("noise.{key} must be a bool or object"))),
        }
    }
    Ok(())
}

fn validate_inline_proxy(proxy: Option<String>) -> BrowserResult<Option<String>> {
    let Some(proxy) = proxy
        .map(|proxy| proxy.trim().to_owned())
        .filter(|proxy| !proxy.is_empty())
    else {
        return Ok(None);
    };
    if proxy.bytes().any(|byte| matches!(byte, b'\n' | b'\r')) {
        return Err(invalid("proxy must contain exactly one proxy"));
    }
    let parsed = bulk_parse(&proxy, ProxyKind::Socks5)?;
    if parsed.len() != 1 {
        return Err(invalid("proxy must contain exactly one proxy"));
    }
    Ok(Some(proxy))
}

async fn create_temporary_profile(
    State(windows): State<Arc<WindowService>>,
    Extension(scope): Extension<Scope>,
    raw: Bytes,
) -> ApiResult {
    let request =
        optional_body::<TemporaryProfileRequest>(&raw, "Invalid temporary Profile options")?
            .unwrap_or_default();
    if request.operation_id.trim().is_empty() || request.operation_id.len() > 256 {
        return Err(invalid("A stable operationId is required").into());
    }
    let connection_id = scope.connection_id.clone();
    let operation_id = request.operation_id.clone();
    let plan = blocking({
        let windows = Arc::clone(&windows);
        move || {
            if let Some(input) = windows.existing_create_input(&operation_id, "temporary")? {
                return Ok((
                    input.clone(),
                    fingerprint_source(&input),
                    input.proxy.is_some(),
                ));
            }
            let (fingerprint_id, mut config) = shardbrowser_fingerprints::generate_with_source(
                &windows,
                &connection_id,
                request.platform.as_deref(),
                request.fingerprint_id.as_deref(),
            )?;
            if let Some(noise) = request.noise.as_ref() {
                apply_temporary_noise(&mut config, noise)?;
            }
            if let Some(refresh_rate) = request.refresh_rate {
                if !(1..=1_000).contains(&refresh_rate) {
                    return Err(invalid("refreshRate must be between 1 and 1000"));
                }
                if !config.get("screen").is_some_and(Value::is_object) {
                    config["screen"] = json!({});
                }
                config["screen"]["refresh_rate"] = json!(refresh_rate);
            }
            attach_config_meta(&mut config, &fingerprint_id, None, None, None, true)?;
            let folder = resolve_optional_folder(
                &windows,
                &connection_id,
                request.folder_id.as_deref(),
                true,
            )?;
            let name = request
                .name
                .as_deref()
                .map(str::trim)
                .filter(|name| !name.is_empty())
                .map(str::to_owned)
                .or_else(|| {
                    config
                        .get("name")
                        .and_then(Value::as_str)
                        .map(str::trim)
                        .filter(|name| !name.is_empty())
                        .map(|name| name.chars().take(40).collect())
                })
                .unwrap_or_else(|| "Temporary".into());
            config["name"] = json!(name.clone());
            let proxy = validate_inline_proxy(request.proxy.clone())?;
            let proxy_inline = proxy.is_some();
            let settings = WindowSettings {
                shardbrowser: Some(config),
                ..WindowSettings::default()
            };
            Ok((
                CreateWindowInput {
                    operation_id,
                    connection_id,
                    temporary: true,
                    name,
                    color: None,
                    pinned: Some(false),
                    tag_ids: None,
                    extension_ids: None,
                    proxy_mode: if proxy.is_some() {
                        ProxyMode::Manual
                    } else {
                        ProxyMode::Direct
                    },
                    proxy,
                    proxy_id: None,
                    proxy_plugin: None,
                    proxy_endpoint: None,
                    settings,
                    group_id: folder,
                    kernel_version: None,
                },
                Some(fingerprint_id),
                proxy_inline,
            ))
        }
    })
    .await?;
    let (input, fingerprint_id, proxy_inline) = plan;
    let id = input.name.clone();
    let created = blocking(move || windows.create_with_source(input, "temporary")).await?;
    answer(json!({
        "id": created.id,
        "name": if created.name.is_empty() { id } else { created.name },
        "fingerprintId": fingerprint_id,
        "temporary": true,
        "proxyInline": proxy_inline,
    }))
}

async fn get_profile(
    State(windows): State<Arc<WindowService>>,
    Extension(scope): Extension<Scope>,
    Path(id): Path<String>,
) -> ApiResult {
    answer(blocking(move || windows.get_summary(&scope.connection_id, &id)).await?)
}

async fn update_profile(
    State(app): State<tauri::AppHandle>,
    State(windows): State<Arc<WindowService>>,
    Extension(scope): Extension<Scope>,
    Path(id): Path<String>,
    Json(body): Json<Value>,
) -> ApiResult {
    let (updated, tags_changed) = blocking(move || {
        let current = windows.get_summary(&scope.connection_id, &id)?;
        if current.protected {
            return Err(BrowserError::new(
                "password_required",
                "密码保护的 Profile 不能通过此路由修改",
            ));
        }
        let (input, tags) = merge_profile_update(&current, &body, &windows)?;
        let tags_changed = tags.is_some();
        windows.update(input)?;
        if let Some(tags) = tags {
            TagLibrary::new(windows.store.database_path())
                .assign(&scope.connection_id, BTreeMap::from([(id.clone(), tags)]))?;
        }
        Ok((
            windows.get_summary(&scope.connection_id, &id)?,
            tags_changed,
        ))
    })
    .await?;
    emit_store_changed(&app, "profiles");
    if tags_changed {
        emit_store_changed(&app, "tags");
    }
    answer(updated)
}

async fn delete_profile(
    State(app): State<tauri::AppHandle>,
    State(windows): State<Arc<WindowService>>,
    Extension(scope): Extension<Scope>,
    Path(id): Path<String>,
) -> ApiResult {
    let returned_id = id.clone();
    let temporary = blocking(move || {
        let profile = windows.get_summary(&scope.connection_id, &id)?;
        if profile.temporary {
            windows.delete_window(&id, true)?;
            Ok(true)
        } else {
            workbench_trash::trash(&windows, &scope.connection_id, vec![id])?;
            Ok(false)
        }
    })
    .await?;
    emit_store_changed(&app, "profiles");
    if !temporary {
        emit_store_changed(&app, "trash");
    }
    answer(json!({"deleted":true,"id":returned_id,"trashed":!temporary}))
}

#[derive(Default, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct StartProfileRequest {
    #[serde(default)]
    password: Option<String>,
    #[serde(default)]
    cdp: Option<bool>,
    #[serde(default)]
    headless: Option<bool>,
    #[serde(default)]
    confirm_direct: bool,
}

#[derive(Default, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct PasswordRequest {
    #[serde(default)]
    password: Option<String>,
}

fn optional_body<T: DeserializeOwned>(body: &Bytes, message: &str) -> BrowserResult<Option<T>> {
    if body.iter().all(|byte| byte.is_ascii_whitespace()) {
        return Ok(None);
    }
    serde_json::from_slice(body.as_ref())
        .map(Some)
        .map_err(|_| invalid(message))
}

async fn start_profile(
    State(windows): State<Arc<WindowService>>,
    Extension(scope): Extension<Scope>,
    Path(id): Path<String>,
    body: Bytes,
) -> ApiResult {
    let request =
        optional_body::<StartProfileRequest>(&body, "Invalid start options")?.unwrap_or_default();
    let headless = request.headless.unwrap_or(false);
    if headless && request.cdp == Some(false) {
        return Err(BrowserError::new(
            "invalid_config",
            "无头模式必须启用自动化调试通道，不能同时传 cdp=false",
        )
        .into());
    }
    let enable_automation = request.cdp.unwrap_or(true) || headless;
    let connection_id = scope.connection_id;
    let profile_id = id.clone();
    let password = request.password;
    let confirm_direct = request.confirm_direct;
    let (profile, cdp) = blocking(move || {
        let profile = windows.get_summary(&connection_id, &profile_id)?;
        windows.start_window_with_automation_options(
            &profile_id,
            password.as_deref(),
            headless,
            enable_automation,
            confirm_direct,
        )?;
        let cdp = if enable_automation
            && matches!(
                profile.provider_id,
                BrowserProviderId::ShardBrowser
                    | BrowserProviderId::CloakBrowser
                    | BrowserProviderId::BitBrowser
                    | BrowserProviderId::AliasMode
                    | BrowserProviderId::AdsPower
            ) {
            if request.cdp == Some(true) {
                Some(
                    serde_json::to_value(windows.cdp_info(&connection_id, &profile_id)?)
                        .map_err(|_| BrowserError::new("unavailable", "CDP 信息序列化失败"))?,
                )
            } else {
                windows
                    .cdp_info(&connection_id, &profile_id)
                    .ok()
                    .and_then(|info| serde_json::to_value(info).ok())
            }
        } else {
            None
        };
        Ok((profile, cdp))
    })
    .await?;
    answer(json!({
        "id":id,
        "profileId":id,
        "started":true,
        "providerId":profile.provider_id,
        "headless":headless,
        "cdp":cdp
    }))
}

async fn get_profile_cdp(
    State(windows): State<Arc<WindowService>>,
    Extension(scope): Extension<Scope>,
    Path(id): Path<String>,
) -> ApiResult {
    let connection_id = scope.connection_id;
    let profile_id = id.clone();
    let (profile, cdp) = blocking(move || {
        let profile = windows.get_summary(&connection_id, &profile_id)?;
        let cdp = windows.cdp_info(&connection_id, &profile_id)?;
        Ok((profile, cdp))
    })
    .await?;
    answer(json!({
        "id": id,
        "profileId": id,
        "providerId": profile.provider_id,
        "cdp": cdp
    }))
}

async fn cancel_profile_launch(
    State(windows): State<Arc<WindowService>>,
    Extension(scope): Extension<Scope>,
    Path(id): Path<String>,
) -> ApiResult {
    let connection_id = scope.connection_id;
    let profile_id = id.clone();
    blocking(move || {
        windows.get_summary(&connection_id, &profile_id)?;
        windows.cancel_launch(&profile_id)
    })
    .await?;
    answer(json!({"id":id,"profileId":id,"cancelRequested":true}))
}

async fn stop_profile(
    State(windows): State<Arc<WindowService>>,
    Extension(scope): Extension<Scope>,
    Path(id): Path<String>,
    body: Bytes,
) -> ApiResult {
    let request =
        optional_body::<PasswordRequest>(&body, "Invalid stop options")?.unwrap_or_default();
    let connection_id = scope.connection_id;
    let profile_id = id.clone();
    let password = request.password;
    blocking(move || {
        windows.get_summary(&connection_id, &profile_id)?;
        windows.stop_with_password(&profile_id, password.as_deref())
    })
    .await?;
    answer(json!({"id":id,"stopped":true}))
}

async fn list_running_profiles(
    State(windows): State<Arc<WindowService>>,
    Extension(scope): Extension<Scope>,
) -> ApiResult {
    let profiles = blocking(move || windows.list(Some(&scope.connection_id))).await?;
    answer(
        profiles
            .into_iter()
            .filter(|profile| profile.state == WindowState::Running)
            .collect::<Vec<_>>(),
    )
}

async fn list_trash(
    State(windows): State<Arc<WindowService>>,
    Extension(scope): Extension<Scope>,
) -> ApiResult {
    answer(blocking(move || workbench_trash::list(&windows, &scope.connection_id)).await?)
}

async fn restore_trash_profile(
    State(app): State<tauri::AppHandle>,
    State(windows): State<Arc<WindowService>>,
    Extension(scope): Extension<Scope>,
    Path(id): Path<String>,
) -> ApiResult {
    let restored =
        blocking(move || workbench_trash::restore(&windows, &scope.connection_id, &id)).await?;
    emit_store_changed(&app, "profiles");
    emit_store_changed(&app, "trash");
    answer(restored)
}

async fn purge_trash_profile(
    State(app): State<tauri::AppHandle>,
    State(windows): State<Arc<WindowService>>,
    Extension(scope): Extension<Scope>,
    Path(id): Path<String>,
) -> ApiResult {
    let returned_id = id.clone();
    blocking(move || windows.delete_trashed_profile(&scope.connection_id, &id)).await?;
    emit_store_changed(&app, "trash");
    answer(json!({"id":returned_id,"deleted":true}))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct CookieImportRequest {
    cookies: Vec<Cookie>,
}

async fn export_profile_cookies(
    State(windows): State<Arc<WindowService>>,
    Extension(scope): Extension<Scope>,
    Path(id): Path<String>,
) -> ApiResult {
    answer(json!({
        "cookies": blocking(move || windows.export_profile_cookies(&scope.connection_id, &id)).await?
    }))
}

async fn import_profile_cookies(
    State(app): State<tauri::AppHandle>,
    State(windows): State<Arc<WindowService>>,
    Extension(scope): Extension<Scope>,
    Path(id): Path<String>,
    Json(body): Json<CookieImportRequest>,
) -> ApiResult {
    let imported =
        blocking(move || windows.import_profile_cookies(&scope.connection_id, &id, &body.cookies))
            .await?;
    emit_store_changed(&app, "profiles");
    answer(json!({"imported":imported}))
}

async fn clear_profile_local_data(
    State(app): State<tauri::AppHandle>,
    State(windows): State<Arc<WindowService>>,
    Extension(scope): Extension<Scope>,
    Path(id): Path<String>,
    Json(body): Json<ClearLocalDataOptions>,
) -> ApiResult {
    let result =
        blocking(move || windows.clear_profile_local_data(&scope.connection_id, &id, &body))
            .await?;
    emit_store_changed(&app, "profiles");
    answer(json!(result))
}

fn folder_failed(message: String) -> BrowserError {
    BrowserError::new("folder_failed", message)
}

fn folder_store(windows: &WindowService) -> BrowserResult<GroupStore> {
    GroupStore::new(windows.store.database_path()).map_err(folder_failed)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct CreateFolderRequest {
    name: String,
    #[serde(default)]
    note: Option<String>,
    #[serde(default)]
    color: Option<String>,
    #[serde(default)]
    icon: Option<String>,
}

#[derive(Deserialize, Default)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct UpdateFolderRequest {
    #[serde(default)]
    name: Option<String>,
    #[serde(default)]
    note: Option<String>,
    #[serde(default)]
    color: Option<String>,
    #[serde(default)]
    icon: Option<String>,
}

#[derive(Deserialize, Default)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct DeleteFolderQuery {
    #[serde(default)]
    delete_profiles: bool,
}

fn find_folder(store: &GroupStore, connection_id: &str, key: &str) -> BrowserResult<Folder> {
    store
        .list_for_connection(connection_id)
        .map_err(folder_failed)?
        .into_iter()
        .find(|folder| folder.id == key || folder.name.eq_ignore_ascii_case(key.trim()))
        .map(Folder::from)
        .ok_or_else(|| BrowserError::new("not_found", "Folder 不存在或不属于当前 Workspace"))
}

async fn list_folders(
    State(windows): State<Arc<WindowService>>,
    Extension(scope): Extension<Scope>,
) -> ApiResult {
    answer(
        blocking(move || {
            folder_store(&windows)?
                .list_for_connection(&scope.connection_id)
                .map_err(folder_failed)
        })
        .await?,
    )
}

async fn get_folder(
    State(windows): State<Arc<WindowService>>,
    Extension(scope): Extension<Scope>,
    Path(id): Path<String>,
) -> ApiResult {
    answer(
        blocking(move || {
            let store = folder_store(&windows)?;
            find_folder(&store, &scope.connection_id, &id)
        })
        .await?,
    )
}

async fn create_folder(
    State(app): State<tauri::AppHandle>,
    State(windows): State<Arc<WindowService>>,
    Extension(scope): Extension<Scope>,
    Json(body): Json<CreateFolderRequest>,
) -> ApiResult {
    let folder = blocking(move || {
        folder_store(&windows)?
            .create_with_appearance(
                &scope.connection_id,
                &body.name,
                body.note.as_deref().unwrap_or(""),
                FolderAppearance {
                    color: body.color,
                    icon: body.icon.unwrap_or_else(|| "folder".into()),
                },
            )
            .map_err(folder_failed)
    })
    .await?;
    emit_store_changed(&app, "folders");
    answer(folder)
}

async fn update_folder(
    State(app): State<tauri::AppHandle>,
    State(windows): State<Arc<WindowService>>,
    Extension(scope): Extension<Scope>,
    Path(id): Path<String>,
    Json(body): Json<UpdateFolderRequest>,
) -> ApiResult {
    let folder = blocking(move || {
        let store = folder_store(&windows)?;
        let current = find_folder(&store, &scope.connection_id, &id)?;
        let folder_id = current.id.clone();
        let name = body.name.unwrap_or(current.name);
        let note = body.note.unwrap_or(current.note);
        let appearance = if body.color.is_some() || body.icon.is_some() {
            Some(FolderAppearance {
                color: body.color.or(current.color),
                icon: body.icon.unwrap_or(current.icon),
            })
        } else {
            None
        };
        store
            .update_with_appearance(&scope.connection_id, &folder_id, &name, &note, appearance)
            .map_err(folder_failed)?;
        find_folder(&store, &scope.connection_id, &folder_id)
    })
    .await?;
    emit_store_changed(&app, "folders");
    emit_store_changed(&app, "profiles");
    answer(folder)
}

async fn delete_folder(
    State(app): State<tauri::AppHandle>,
    State(windows): State<Arc<WindowService>>,
    Extension(scope): Extension<Scope>,
    Path(id): Path<String>,
    Query(query): Query<DeleteFolderQuery>,
) -> ApiResult {
    let delete_profiles = query.delete_profiles;
    let result = blocking(move || {
        let store = folder_store(&windows)?;
        let folder = find_folder(&store, &scope.connection_id, &id)?;
        let folder_id = folder.id;
        let mut affected = 0usize;
        if delete_profiles {
            let ids = windows
                .list(Some(&scope.connection_id))?
                .into_iter()
                .filter(|profile| profile.group_id.as_deref() == Some(folder_id.as_str()))
                .map(|profile| profile.id)
                .collect::<Vec<_>>();
            affected = ids.len();
            if !ids.is_empty() {
                workbench_trash::trash(&windows, &scope.connection_id, ids)?;
            }
        }
        store
            .delete_for_connection(&scope.connection_id, &folder_id)
            .map_err(folder_failed)?;
        Ok(json!({
            "deletedFolder": folder_id,
            "deleteProfiles": delete_profiles,
            "profiles": affected
        }))
    })
    .await?;
    emit_store_changed(&app, "folders");
    emit_store_changed(&app, "profiles");
    if delete_profiles {
        emit_store_changed(&app, "trash");
    }
    answer(result)
}

async fn create_folder_profile(
    State(app): State<tauri::AppHandle>,
    State(windows): State<Arc<WindowService>>,
    Extension(scope): Extension<Scope>,
    Path(id): Path<String>,
    Json(mut input): Json<CreateWindowInput>,
) -> ApiResult {
    if input.connection_id != scope.connection_id {
        return Err(BrowserError::new(
            "scope_mismatch",
            "The request body connectionId must equal the query scope",
        )
        .into());
    }
    if input.operation_id.trim().is_empty() || input.operation_id.len() > 256 {
        return Err(invalid("A stable operationId is required").into());
    }
    let windows_for_folder = Arc::clone(&windows);
    let connection_id = scope.connection_id.clone();
    let folder_key = id;
    let folder_id = blocking(move || {
        let store = folder_store(&windows_for_folder)?;
        Ok::<_, BrowserError>(find_folder(&store, &connection_id, &folder_key)?.id)
    })
    .await?;
    input.group_id = Some(folder_id);
    let created = blocking(move || windows.create(input)).await?;
    emit_store_changed(&app, "profiles");
    answer(created)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct TagRequest {
    #[serde(default)]
    id: Option<String>,
    name: String,
    #[serde(default)]
    color: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct SetProfileTagsRequest {
    tags: Vec<String>,
}

async fn list_tags(
    State(windows): State<Arc<WindowService>>,
    Extension(scope): Extension<Scope>,
) -> ApiResult {
    let path = windows.store.database_path();
    answer(blocking(move || TagLibrary::new(path).list(&scope.connection_id)).await?)
}

async fn save_tag(
    State(app): State<tauri::AppHandle>,
    State(windows): State<Arc<WindowService>>,
    Extension(scope): Extension<Scope>,
    Json(body): Json<TagRequest>,
) -> ApiResult {
    const COLORS: &[&str] = &[
        "blue", "violet", "magenta", "red", "orange", "yellow", "green", "sky",
    ];
    let path = windows.store.database_path();
    let tag = blocking(move || {
        let library = TagLibrary::new(path);
        let state = library.list(&scope.connection_id)?;
        let existing = match body.id.as_deref() {
            Some(id) => Some(
                state
                    .tags
                    .iter()
                    .find(|tag| tag.id == id)
                    .ok_or_else(|| BrowserError::new("not_found", "标签不存在"))?,
            ),
            None => None,
        };
        let color = match body.color {
            Some(color) => color,
            None => existing
                .map(|tag| tag.color.clone())
                .unwrap_or_else(|| COLORS[state.tags.len() % COLORS.len()].into()),
        };
        let id = body.id.unwrap_or_else(|| uuid::Uuid::new_v4().to_string());
        library.save(
            &scope.connection_id,
            Tag {
                id,
                name: body.name,
                color,
            },
            None,
        )
    })
    .await?;
    emit_store_changed(&app, "tags");
    answer(tag)
}

async fn delete_tag(
    State(app): State<tauri::AppHandle>,
    State(windows): State<Arc<WindowService>>,
    Extension(scope): Extension<Scope>,
    Path(id): Path<String>,
) -> ApiResult {
    let returned_id = id.clone();
    let path = windows.store.database_path();
    blocking(move || TagLibrary::new(path).delete(&scope.connection_id, &id)).await?;
    emit_store_changed(&app, "tags");
    answer(json!({"deleted":true,"id":returned_id}))
}

async fn set_profile_tags(
    State(app): State<tauri::AppHandle>,
    State(windows): State<Arc<WindowService>>,
    Extension(scope): Extension<Scope>,
    Path(id): Path<String>,
    Json(body): Json<SetProfileTagsRequest>,
) -> ApiResult {
    let returned_id = id.clone();
    let path = windows.store.database_path();
    let tags = blocking(move || {
        let library = TagLibrary::new(path);
        let state = library.list(&scope.connection_id)?;
        let mut ids = Vec::new();
        for value in body.tags {
            let tag = state
                .tags
                .iter()
                .find(|tag| tag.id == value)
                .or_else(|| {
                    state
                        .tags
                        .iter()
                        .find(|tag| tag.name.eq_ignore_ascii_case(&value))
                })
                .ok_or_else(|| invalid("标签不存在或属于其他 Workspace"))?;
            if !ids.contains(&tag.id) {
                ids.push(tag.id.clone());
            }
        }
        let mut assignments = BTreeMap::new();
        assignments.insert(id, ids.clone());
        library.assign(&scope.connection_id, assignments)?;
        Ok(ids)
    })
    .await?;
    emit_store_changed(&app, "tags");
    answer(json!({"id":returned_id,"tags":tags}))
}

async fn list_templates(
    State(windows): State<Arc<WindowService>>,
    Extension(scope): Extension<Scope>,
) -> ApiResult {
    let path = windows.store.database_path();
    answer(blocking(move || profile_templates::list_at(&path, &scope.connection_id)).await?)
}

async fn save_template(
    State(app): State<tauri::AppHandle>,
    State(windows): State<Arc<WindowService>>,
    Extension(scope): Extension<Scope>,
    Json(input): Json<SaveProfileTemplateInput>,
) -> ApiResult {
    let path = windows.store.database_path();
    let template =
        blocking(move || profile_templates::save_at(&path, &scope.connection_id, input)).await?;
    emit_store_changed(&app, "templates");
    answer(template)
}

async fn delete_template(
    State(app): State<tauri::AppHandle>,
    State(windows): State<Arc<WindowService>>,
    Extension(scope): Extension<Scope>,
    Path(id): Path<String>,
) -> ApiResult {
    let returned_id = id.clone();
    let path = windows.store.database_path();
    blocking(move || profile_templates::delete_at(&path, &scope.connection_id, &id)).await?;
    emit_store_changed(&app, "templates");
    answer(json!({"deleted":true,"id":returned_id}))
}

fn extension_json(entry: &shardbrowser_extensions::ExtensionEntry, with_icon: bool) -> Value {
    let mut value = json!({
        "id": entry.id,
        "name": entry.name,
        "version": entry.version,
        "description": entry.description,
        "size_bytes": entry.size_bytes,
        "added_at": entry.added_at,
    });
    if with_icon {
        value["icon"] = json!(entry.icon);
    }
    value
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct AddExtensionRequest {
    url: Option<String>,
    path: Option<String>,
}

fn emit_store_changed(app: &tauri::AppHandle, kind: &str) {
    let _ = app.emit("store-changed", kind);
}

async fn list_extensions(
    State(windows): State<Arc<WindowService>>,
    Extension(scope): Extension<Scope>,
) -> ApiResult {
    let entries =
        blocking(move || shardbrowser_extensions::list_internal(&windows, &scope.connection_id))
            .await?;
    answer(
        entries
            .iter()
            .map(|entry| extension_json(entry, false))
            .collect::<Vec<_>>(),
    )
}

async fn add_extension(
    State(app): State<tauri::AppHandle>,
    State(windows): State<Arc<WindowService>>,
    Extension(scope): Extension<Scope>,
    Json(body): Json<AddExtensionRequest>,
) -> ApiResult {
    let event_app = app.clone();
    let (entry, locally_imported) = match (body.url, body.path) {
        (Some(url), _) if !url.trim().is_empty() => (
            shardbrowser_extensions::import_url_internal(
                app,
                windows,
                scope.connection_id,
                url,
                false,
            )
            .await?,
            false,
        ),
        (_, Some(path)) if !path.trim().is_empty() => (
            blocking(move || {
                shardbrowser_extensions::install_from_path(
                    &windows,
                    &scope.connection_id,
                    std::path::Path::new(&path),
                    false,
                )
            })
            .await?,
            true,
        ),
        _ => return Err(invalid("`url` or `path` required").into()),
    };
    if locally_imported {
        emit_store_changed(&event_app, "extensions");
    }
    answer(extension_json(&entry, true))
}

async fn delete_extension(
    State(app): State<tauri::AppHandle>,
    State(windows): State<Arc<WindowService>>,
    Extension(scope): Extension<Scope>,
    Path(id): Path<String>,
) -> ApiResult {
    let returned_id = id.clone();
    blocking(move || shardbrowser_extensions::delete_internal(&windows, &scope.connection_id, &id))
        .await?;
    emit_store_changed(&app, "extensions");
    emit_store_changed(&app, "extension-updates");
    answer(json!({"deleted":true,"id":returned_id}))
}

#[derive(Default, Deserialize)]
#[serde(deny_unknown_fields)]
struct ExtensionUpdateQuery {
    id: Option<String>,
}

#[derive(Default, Deserialize)]
#[serde(deny_unknown_fields)]
struct ExtensionUpdateRequest {
    id: Option<String>,
    #[serde(default)]
    confirmed: bool,
}

fn extension_update_request(raw: &[u8]) -> BrowserResult<ExtensionUpdateRequest> {
    if raw.iter().all(u8::is_ascii_whitespace) {
        return Ok(ExtensionUpdateRequest::default());
    }
    serde_json::from_slice(raw).map_err(|error| invalid(format!("invalid body: {error}")))
}

fn selected_extension_updates(
    mut updates: Vec<shardbrowser_extensions::ExtensionUpdate>,
    id: Option<&str>,
) -> BrowserResult<Vec<shardbrowser_extensions::ExtensionUpdate>> {
    if let Some(id) = id {
        updates.retain(|update| update.id == id);
        if updates.is_empty() {
            return Err(BrowserError::new(
                "not_found",
                format!("no extension {id} in the library"),
            ));
        }
    }
    Ok(updates)
}

fn extension_update_list(updates: &[shardbrowser_extensions::ExtensionUpdate]) -> Value {
    let checked_at = updates
        .iter()
        .filter_map(|update| update.checked_at)
        .max()
        .unwrap_or(0);
    json!({"checked_at": checked_at, "items": updates})
}

async fn list_extension_updates(
    State(windows): State<Arc<WindowService>>,
    Extension(scope): Extension<Scope>,
    Query(query): Query<ExtensionUpdateQuery>,
) -> ApiResult {
    let updates =
        blocking(move || shardbrowser_extensions::updates_internal(&windows, &scope.connection_id))
            .await?;
    let updates = selected_extension_updates(updates, query.id.as_deref())?;
    answer(extension_update_list(&updates))
}

async fn check_extension_updates(
    State(app): State<tauri::AppHandle>,
    State(windows): State<Arc<WindowService>>,
    Extension(scope): Extension<Scope>,
    raw: Bytes,
) -> ApiResult {
    let body = extension_update_request(&raw)?;
    let connection_id = scope.connection_id;
    let (updates, _) =
        shardbrowser_extensions::check_updates_internal(windows, connection_id).await?;
    let updates = selected_extension_updates(updates, body.id.as_deref())?;
    emit_store_changed(&app, "extension-updates");
    answer(extension_update_list(&updates))
}

async fn apply_extension_updates(
    State(app): State<tauri::AppHandle>,
    State(windows): State<Arc<WindowService>>,
    Extension(scope): Extension<Scope>,
    raw: Bytes,
) -> ApiResult {
    let body = extension_update_request(&raw)?;
    if body.confirmed && body.id.is_none() {
        return Err(invalid(
            "`confirmed` needs an `id`: updating them all never lets in new permissions",
        )
        .into());
    }
    let all = blocking({
        let windows = Arc::clone(&windows);
        let connection_id = scope.connection_id.clone();
        move || shardbrowser_extensions::updates_internal(&windows, &connection_id)
    })
    .await?;
    let candidates = selected_extension_updates(all, body.id.as_deref())?;
    let mut applied = 0usize;
    let mut results = Vec::new();
    for update in candidates {
        let eligible = matches!(
            update.state,
            shardbrowser_extensions::ExtensionUpdateState::Available
                | shardbrowser_extensions::ExtensionUpdateState::Ready
        ) && update.flags.is_empty();
        if body.id.is_none() && !eligible {
            results.push(json!({
                "id": update.id,
                "result": "not_eligible",
                "state": update.state,
                "flags": update.flags,
            }));
            continue;
        }
        let id = update.id;
        let done = shardbrowser_extensions::update_internal(
            app.clone(),
            Arc::clone(&windows),
            scope.connection_id.clone(),
            id.clone(),
            body.confirmed,
        )
        .await;
        let mut result = match done {
            Ok(done) => serde_json::to_value(done)
                .unwrap_or_else(|error| json!({"result": "failed", "error": error.to_string()})),
            Err(error) => json!({"result": "failed", "error": error.message}),
        };
        if result["result"] == "applied" {
            applied += 1;
        }
        if let Some(object) = result.as_object_mut() {
            object.insert("id".into(), json!(id));
        }
        results.push(result);
    }
    let updates = blocking({
        let windows = Arc::clone(&windows);
        let connection_id = scope.connection_id.clone();
        move || shardbrowser_extensions::updates_internal(&windows, &connection_id)
    })
    .await?;
    emit_store_changed(&app, "extensions");
    emit_store_changed(&app, "extension-updates");
    answer(json!({
        "applied": applied,
        "results": results,
        "items": updates,
    }))
}

async fn list_bookmarks(
    State(windows): State<Arc<WindowService>>,
    Extension(scope): Extension<Scope>,
) -> ApiResult {
    let path = windows.store.database_path();
    answer(blocking(move || shardbrowser_bookmarks::list_at(&path, &scope.connection_id)).await?)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct BookmarkRequest {
    id: Option<String>,
    url: String,
    title: Option<String>,
    folder: Option<String>,
    root: Option<String>,
    path: Option<Vec<String>>,
}

async fn save_bookmark(
    State(app): State<tauri::AppHandle>,
    State(windows): State<Arc<WindowService>>,
    Extension(scope): Extension<Scope>,
    Json(body): Json<BookmarkRequest>,
) -> ApiResult {
    let path = windows.store.database_path();
    let saved = blocking(move || {
        let id = body.id.unwrap_or_default();
        let current = if id.is_empty() || (body.root.is_some() && body.path.is_some()) {
            None
        } else {
            shardbrowser_bookmarks::list_at(&path, &scope.connection_id)?
                .into_iter()
                .find(|bookmark| bookmark.id == id)
        };
        shardbrowser_bookmarks::save_at(
            &path,
            &scope.connection_id,
            shardbrowser_bookmarks::Bookmark {
                title: body.title.unwrap_or_default(),
                url: body.url,
                folder: body.folder.unwrap_or_default(),
                root: body
                    .root
                    .or_else(|| current.as_ref().map(|bookmark| bookmark.root.clone()))
                    .unwrap_or_default(),
                path: body
                    .path
                    .or_else(|| current.map(|bookmark| bookmark.path))
                    .unwrap_or_default(),
                id,
            },
        )
    })
    .await?;
    emit_store_changed(&app, "bookmarks");
    answer(saved)
}

async fn delete_bookmark(
    State(app): State<tauri::AppHandle>,
    State(windows): State<Arc<WindowService>>,
    Extension(scope): Extension<Scope>,
    Path(id): Path<String>,
) -> ApiResult {
    let returned_id = id.clone();
    let path = windows.store.database_path();
    blocking(move || shardbrowser_bookmarks::delete_at(&path, &scope.connection_id, &id)).await?;
    emit_store_changed(&app, "bookmarks");
    answer(json!({"deleted":true,"id":returned_id}))
}

fn optional_string(value: &Value, field: &str) -> BrowserResult<Option<String>> {
    if value.is_null() {
        return Ok(None);
    }
    value
        .as_str()
        .map(str::to_owned)
        .map(Some)
        .ok_or_else(|| invalid(format!("{field} must be a string or null")))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct OfficialProfilePatch {
    #[serde(default)]
    name: Option<String>,
    #[serde(default)]
    notes: Option<String>,
    #[serde(default)]
    folder: Option<String>,
    #[serde(default)]
    proxy_id: Option<String>,
    #[serde(default)]
    proxy: Option<String>,
    #[serde(default)]
    color: Option<String>,
    #[serde(default)]
    extensions: Option<Vec<String>>,
    #[serde(default)]
    tags: Option<Vec<String>>,
    #[serde(default)]
    refresh_rate: Option<i64>,
    #[serde(default)]
    fingerprint: Option<Value>,
    #[serde(default)]
    password: Option<String>,
    #[serde(default)]
    rev: Option<u64>,
}

fn uses_official_patch(object: &serde_json::Map<String, Value>) -> bool {
    [
        "notes",
        "folder",
        "proxy_id",
        "color",
        "extensions",
        "tags",
        "refresh_rate",
        "fingerprint",
        "password",
        "rev",
    ]
    .iter()
    .any(|key| object.contains_key(*key))
        || (object.contains_key("proxy") && !object.contains_key("proxyMode"))
}

fn resolve_profile_tags(
    windows: &WindowService,
    connection_id: &str,
    requested: &[String],
) -> BrowserResult<Vec<String>> {
    let tags = TagLibrary::new(windows.store.database_path()).list(connection_id)?;
    let mut seen = HashSet::new();
    let mut ids = Vec::new();
    for value in requested {
        let value = value.trim();
        let tag = tags
            .tags
            .iter()
            .find(|tag| tag.id == value || tag.name.eq_ignore_ascii_case(value))
            .ok_or_else(|| invalid(format!("no such tag: {value}")))?;
        if seen.insert(tag.id.clone()) {
            ids.push(tag.id.clone());
        }
    }
    Ok(ids)
}

fn merge_official_profile_update(
    current: &BrowserWindow,
    patch: OfficialProfilePatch,
    windows: &WindowService,
) -> BrowserResult<(UpdateWindowInput, Option<Vec<String>>)> {
    if current.provider_id != BrowserProviderId::ShardBrowser {
        return Err(BrowserError::unsupported(
            "The official flat Profile patch is only supported for ShardBrowser",
        ));
    }
    if patch.password.is_some() {
        return Err(BrowserError::unsupported(
            "Editing a password-protected Profile through the HTTP patch is not supported",
        ));
    }
    if patch.rev.is_some() {
        return Err(BrowserError::unsupported(
            "The Raccoon Profile revision is not exposed for optimistic HTTP patches",
        ));
    }
    let mut settings = current.settings.clone();
    let current_config = settings
        .shardbrowser
        .as_ref()
        .and_then(Value::as_object)
        .cloned()
        .ok_or_else(|| invalid("The Profile does not contain a ShardBrowser fingerprint"))?;
    let old_meta = current_config
        .get("_meta")
        .and_then(Value::as_object)
        .cloned()
        .unwrap_or_default();
    let mut config = if let Some(fingerprint) = patch.fingerprint {
        let mut config = fingerprint
            .as_object()
            .cloned()
            .ok_or_else(|| invalid("`fingerprint` must be an object"))?;
        config.remove("_meta");
        config
    } else {
        current_config
    };
    config.insert("_meta".into(), Value::Object(old_meta));
    let name = patch
        .name
        .or_else(|| {
            config
                .get("name")
                .and_then(Value::as_str)
                .map(str::to_owned)
        })
        .unwrap_or_else(|| current.name.clone());
    if name.trim().is_empty() {
        return Err(invalid("name must not be empty"));
    }
    let notes = patch
        .notes
        .or_else(|| {
            config
                .get("notes")
                .and_then(Value::as_str)
                .map(str::to_owned)
        })
        .unwrap_or_else(|| settings.note.clone());
    config.insert("name".into(), json!(name));
    config.insert("notes".into(), json!(notes));
    settings.note = notes;
    let meta = config
        .get_mut("_meta")
        .and_then(Value::as_object_mut)
        .ok_or_else(|| invalid("fingerprint _meta must be an object"))?;
    if let Some(color) = patch.color.as_deref() {
        match clean_profile_color(color)? {
            Some(color) => {
                meta.insert("color".into(), json!(color));
            }
            None => {
                meta.remove("color");
            }
        }
    }
    if let Some(extensions) = patch.extensions.as_deref() {
        let extensions = strict_extensions(windows, &current.connection_id, extensions)?;
        meta.insert("extensions".into(), json!(extensions));
    }
    if let Some(refresh_rate) = patch.refresh_rate {
        if !(1..=1_000).contains(&refresh_rate) {
            return Err(invalid("refresh_rate must be between 1 and 1000"));
        }
        if !config.get("screen").is_some_and(Value::is_object) {
            config.insert("screen".into(), json!({}));
        }
        config["screen"]["refresh_rate"] = json!(refresh_rate);
    }
    let tags = patch
        .tags
        .as_deref()
        .map(|tags| resolve_profile_tags(windows, &current.connection_id, tags))
        .transpose()?;
    let group_id = match patch.folder {
        Some(folder) if folder.trim().is_empty() => None,
        Some(folder) => {
            resolve_optional_folder(windows, &current.connection_id, Some(&folder), true)?
        }
        None => current.group_id.clone(),
    };
    let (proxy_mode, proxy, proxy_id) = if let Some(proxy_id) = patch.proxy_id {
        let proxy_id = proxy_id.trim();
        if proxy_id.is_empty() {
            (ProxyMode::Direct, None, None)
        } else {
            ProxyLibrary::new(windows.store.database_path()).get(proxy_id)?;
            (ProxyMode::Manual, None, Some(proxy_id.to_owned()))
        }
    } else if let Some(proxy) = patch.proxy {
        let proxy = proxy.trim();
        if proxy.is_empty() {
            return Err(invalid("proxy must not be empty"));
        }
        (ProxyMode::Manual, Some(proxy.to_owned()), None)
    } else {
        (
            current.proxy_mode,
            current.proxy.clone(),
            current.proxy_id.clone(),
        )
    };
    let color_input = match patch.color.as_deref() {
        Some(raw) => Some(clean_profile_color(raw)?.unwrap_or_default()),
        None => current.color.clone(),
    };
    settings.shardbrowser = Some(Value::Object(config));
    Ok((
        UpdateWindowInput {
            id: current.id.clone(),
            name,
            color: color_input,
            pinned: Some(current.pinned),
            tag_ids: tags.clone(),
            extension_ids: None,
            proxy_mode,
            proxy,
            proxy_id,
            proxy_plugin: if proxy_mode == ProxyMode::Manual {
                None
            } else {
                current.proxy_plugin.clone()
            },
            proxy_endpoint: if proxy_mode == ProxyMode::Manual {
                None
            } else {
                current.proxy_endpoint
            },
            settings,
            group_id,
        },
        tags,
    ))
}

fn merge_profile_update(
    current: &BrowserWindow,
    body: &Value,
    windows: &WindowService,
) -> BrowserResult<(UpdateWindowInput, Option<Vec<String>>)> {
    let object = body
        .as_object()
        .ok_or_else(|| invalid("A Profile patch object is required"))?;
    if uses_official_patch(object) {
        let patch: OfficialProfilePatch = serde_json::from_value(body.clone())
            .map_err(|_| invalid("The official Profile patch contains an unknown field"))?;
        return merge_official_profile_update(current, patch, windows);
    }
    const ALLOWED: &[&str] = &[
        "name",
        "color",
        "pinned",
        "tagIds",
        "extensionIds",
        "proxyMode",
        "proxy",
        "proxyId",
        "proxyPlugin",
        "proxyEndpoint",
        "settings",
        "groupId",
    ];
    if object.keys().any(|key| !ALLOWED.contains(&key.as_str())) {
        return Err(invalid("The Profile patch contains an unknown field"));
    }
    let mut input = UpdateWindowInput {
        id: current.id.clone(),
        name: current.name.clone(),
        color: current.color.clone(),
        pinned: Some(current.pinned),
        tag_ids: Some(current.tag_ids.clone()),
        extension_ids: Some(current.extension_ids.clone()),
        proxy_mode: current.proxy_mode,
        proxy: current.proxy.clone(),
        proxy_id: current.proxy_id.clone(),
        proxy_plugin: current.proxy_plugin.clone(),
        proxy_endpoint: current.proxy_endpoint,
        settings: current.settings.clone(),
        group_id: current.group_id.clone(),
    };
    if let Some(value) = object.get("name") {
        input.name = value
            .as_str()
            .ok_or_else(|| invalid("name must be a string"))?
            .to_string();
    }
    if let Some(value) = object.get("color") {
        input.color = match optional_string(value, "color")? {
            Some(raw) => Some(clean_profile_color(&raw)?.unwrap_or_default()),
            None => Some(String::new()),
        };
    }
    if let Some(value) = object.get("pinned") {
        input.pinned = Some(
            value
                .as_bool()
                .ok_or_else(|| invalid("pinned must be a boolean"))?,
        );
    }
    if let Some(value) = object.get("tagIds") {
        let parsed: Vec<String> = serde_json::from_value(value.clone())
            .map_err(|_| invalid("tagIds must be an array of strings"))?;
        input.tag_ids = Some(parsed);
    }
    if let Some(value) = object.get("extensionIds") {
        let parsed: Vec<String> = serde_json::from_value(value.clone())
            .map_err(|_| invalid("extensionIds must be an array of strings"))?;
        input.extension_ids = Some(parsed);
    }
    if let Some(value) = object.get("proxyMode") {
        input.proxy_mode =
            serde_json::from_value(value.clone()).map_err(|_| invalid("proxyMode is invalid"))?;
    }
    if let Some(value) = object.get("proxy") {
        input.proxy = optional_string(value, "proxy")?;
    }
    if let Some(value) = object.get("proxyId") {
        input.proxy_id = optional_string(value, "proxyId")?;
    }
    if let Some(value) = object.get("proxyPlugin") {
        input.proxy_plugin = optional_string(value, "proxyPlugin")?;
    }
    if object.contains_key("proxyEndpoint") {
        let value = &object["proxyEndpoint"];
        input.proxy_endpoint = if value.is_null() {
            None
        } else {
            Some(
                value
                    .as_i64()
                    .ok_or_else(|| invalid("proxyEndpoint must be an integer or null"))?,
            )
        };
    }
    if let Some(value) = object.get("settings") {
        input.settings = serde_json::from_value::<WindowSettings>(value.clone())
            .map_err(|_| invalid("settings must be a complete WindowSettings object"))?;
    }
    if object.contains_key("groupId") {
        input.group_id = optional_string(&object["groupId"], "groupId")?;
    }
    Ok((input, None))
}

struct Listener {
    port: u16,
    shutdown: oneshot::Sender<()>,
    task: JoinHandle<std::io::Result<()>>,
}

impl Listener {
    async fn stop(self) {
        let Self {
            shutdown, mut task, ..
        } = self;
        let _ = shutdown.send(());
        if tokio::time::timeout(std::time::Duration::from_secs(5), &mut task)
            .await
            .is_err()
        {
            task.abort();
            let _ = task.await;
        }
    }
}

/// Managed separately from AutomationService. Construction and application
/// startup leave the listener disabled, even after a previous explicit start.
pub struct AutomationHttpServer {
    service: Arc<AutomationService>,
    plugins: Arc<PluginHost>,
    app: tauri::AppHandle,
    database: Mutex<Connection>,
    secret: Secret,
    listener: tokio::sync::Mutex<Option<Listener>>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HttpStatus {
    pub running: bool,
    pub host: &'static str,
    pub port: Option<u16>,
    pub configured_port: u16,
}

impl AutomationHttpServer {
    pub fn new(
        service: Arc<AutomationService>,
        plugins: Arc<PluginHost>,
        database: PathBuf,
        app: tauri::AppHandle,
    ) -> BrowserResult<Arc<Self>> {
        let mut database = open_database(&database).map_err(storage_error)?;
        let transaction = database.transaction().map_err(storage_error)?;
        transaction
            .execute_batch(
                "CREATE TABLE IF NOT EXISTS automation_http_settings(
               id INTEGER PRIMARY KEY CHECK(id=1),
               secret TEXT NOT NULL,
               port INTEGER NOT NULL DEFAULT 0 CHECK(port BETWEEN 0 AND 65535)
             );",
            )
            .map_err(storage_error)?;
        // INSERT OR IGNORE makes concurrent initialization keep a single key.
        transaction
            .execute(
                "INSERT OR IGNORE INTO automation_http_settings(id,secret,port) VALUES(1,?1,0)",
                [generate_secret()?],
            )
            .map_err(storage_error)?;
        let secret: String = transaction
            .query_row(
                "SELECT secret FROM automation_http_settings WHERE id=1",
                [],
                |row| row.get(0),
            )
            .map_err(storage_error)?;
        if secret.len() != 64 || !secret.bytes().all(|byte| byte.is_ascii_hexdigit()) {
            return Err(invalid("Stored automation signing key is invalid"));
        }
        transaction.commit().map_err(storage_error)?;
        Ok(Arc::new(Self {
            service,
            plugins,
            app,
            database: Mutex::new(database),
            secret: Arc::new(RwLock::new(secret)),
            listener: tokio::sync::Mutex::new(None),
        }))
    }

    fn configured_port(&self) -> BrowserResult<u16> {
        self.database
            .lock()
            .map_err(storage_error)?
            .query_row(
                "SELECT port FROM automation_http_settings WHERE id=1",
                [],
                |row| row.get(0),
            )
            .map_err(storage_error)
    }

    fn describe(&self, listener: &Option<Listener>) -> BrowserResult<HttpStatus> {
        Ok(HttpStatus {
            running: listener
                .as_ref()
                .is_some_and(|listener| !listener.task.is_finished()),
            host: "127.0.0.1",
            port: listener
                .as_ref()
                .filter(|listener| !listener.task.is_finished())
                .map(|listener| listener.port),
            configured_port: self.configured_port()?,
        })
    }

    /// None uses the persisted port. Some(0) requests an ephemeral loopback port.
    /// Explicit port changes reserve the new socket before draining the old
    /// listener. Bind or settings-write failures leave the old listener running.
    pub async fn start(&self, port: Option<u16>) -> BrowserResult<HttpStatus> {
        let mut current = self.listener.lock().await;
        let configured = self.configured_port()?;
        let requested = port.unwrap_or(configured);
        if current
            .as_ref()
            .is_some_and(|listener| !listener.task.is_finished())
            && requested == configured
        {
            return self.describe(&current);
        }
        // An ephemeral listener can already hold the newly requested fixed
        // port. Persist that choice without trying to bind its own live socket.
        if current.as_ref().is_some_and(|listener| {
            !listener.task.is_finished() && requested != 0 && listener.port == requested
        }) {
            self.database
                .lock()
                .map_err(storage_error)?
                .execute(
                    "UPDATE automation_http_settings SET port=?1 WHERE id=1",
                    [requested],
                )
                .map_err(storage_error)?;
            return self.describe(&current);
        }
        let address = SocketAddr::from((Ipv4Addr::LOCALHOST, requested));
        let listener = tokio::net::TcpListener::bind(address).await.map_err(|_| {
            BrowserError::new(
                "unavailable",
                "Unable to bind the automation API loopback port",
            )
        })?;
        let port = listener
            .local_addr()
            .map_err(|_| {
                BrowserError::new("unavailable", "Unable to read the automation API port")
            })?
            .port();
        self.database
            .lock()
            .map_err(storage_error)?
            .execute(
                "UPDATE automation_http_settings SET port=?1 WHERE id=1",
                [requested],
            )
            .map_err(storage_error)?;
        if let Some(previous) = current.take() {
            previous.stop().await;
        }
        let app = router(
            self.service.clone(),
            self.plugins.clone(),
            self.secret.clone(),
            self.app.clone(),
        );
        let (shutdown, receiver) = oneshot::channel();
        let task = tokio::spawn(async move {
            axum::serve(listener, app)
                .with_graceful_shutdown(async {
                    let _ = receiver.await;
                })
                .await
        });
        *current = Some(Listener {
            port,
            shutdown,
            task,
        });
        self.describe(&current)
    }

    pub async fn status(&self) -> BrowserResult<HttpStatus> {
        let listener = self.listener.lock().await;
        self.describe(&listener)
    }

    /// Stops accepting requests and drains for five seconds. Submitted runs
    /// remain owned by AutomationService and can be read after restarting HTTP.
    pub async fn stop(&self) -> BrowserResult<HttpStatus> {
        let mut current = self.listener.lock().await;
        if let Some(listener) = current.take() {
            listener.stop().await;
        }
        self.describe(&current)
    }

    /// Explicit credential retrieval for trusted desktop settings. HttpStatus
    /// and HTTP responses never contain the key or token.
    pub fn token(&self) -> BrowserResult<String> {
        let secret = self.secret.read().map_err(storage_error)?;
        mint(&secret, TOKEN_TTL)
    }

    pub fn rotate_token(&self) -> BrowserResult<String> {
        let replacement = generate_secret()?;
        let token = mint(&replacement, TOKEN_TTL)?;
        let mut secret = self.secret.write().map_err(storage_error)?;
        self.database
            .lock()
            .map_err(storage_error)?
            .execute(
                "UPDATE automation_http_settings SET secret=?1 WHERE id=1",
                [&replacement],
            )
            .map_err(storage_error)?;
        *secret = replacement;
        Ok(token)
    }

    pub async fn download_mcp(&self, dir: String) -> BrowserResult<String> {
        blocking(move || write_mcp_package(&dir)).await
    }
}

/// Call after host::initialize from the existing Tauri setup hook. This only
/// persists settings and registers state, with no network listener or token log.
pub fn initialize(app: &mut tauri::App) -> anyhow::Result<()> {
    use tauri::Manager;
    let root = crate::core::workspace_paths::active_space_root(&app.path().app_data_dir()?)
        .map_err(anyhow::Error::msg)?;
    let service = app.state::<Arc<AutomationService>>().inner().clone();
    let plugins = app.state::<Arc<PluginHost>>().inner().clone();
    app.manage(AutomationHttpServer::new(
        service,
        plugins,
        crate::core::workspace_paths::database_path(&root),
        app.handle().clone(),
    )?);
    Ok(())
}

#[tauri::command]
pub async fn browser_automation_http_start(
    state: tauri::State<'_, Arc<AutomationHttpServer>>,
    port: Option<u16>,
) -> BrowserResult<HttpStatus> {
    state.start(port).await
}

#[tauri::command]
pub async fn browser_automation_http_status(
    state: tauri::State<'_, Arc<AutomationHttpServer>>,
) -> BrowserResult<HttpStatus> {
    state.status().await
}

#[tauri::command]
pub async fn browser_automation_http_stop(
    state: tauri::State<'_, Arc<AutomationHttpServer>>,
) -> BrowserResult<HttpStatus> {
    state.stop().await
}

#[tauri::command]
pub async fn browser_automation_http_token(
    state: tauri::State<'_, Arc<AutomationHttpServer>>,
) -> BrowserResult<String> {
    state.token()
}

#[tauri::command]
pub async fn browser_automation_http_rotate_token(
    state: tauri::State<'_, Arc<AutomationHttpServer>>,
) -> BrowserResult<String> {
    state.rotate_token()
}

#[tauri::command]
pub async fn browser_automation_mcp_download(
    state: tauri::State<'_, Arc<AutomationHttpServer>>,
    dir: String,
) -> BrowserResult<String> {
    state.download_mcp(dir).await
}

#[cfg(test)]
mod tests {
    use super::*;

    fn test_secret() -> Secret {
        Arc::new(RwLock::new("a".repeat(64)))
    }

    #[test]
    fn scope_requires_one_explicit_nonempty_connection() {
        for path in [
            "/scope",
            "/scope?connectionId=",
            "/scope?connectionId=%20",
            "/scope?connectionId=a&connectionId=b",
            "/scope?providerId=adspower",
            "/scope?connectionId=a&workspace=b",
            "/scope?connectionId=a%00b",
        ] {
            assert!(parse_scope(&path.parse().unwrap()).is_err(), "{path}");
        }
        let first = parse_scope(&"/scope?connectionId=connection-a".parse().unwrap()).unwrap();
        let second = parse_scope(&"/scope?connectionId=connection-b".parse().unwrap()).unwrap();
        assert_eq!(first.connection_id, "connection-a");
        assert_eq!(second.connection_id, "connection-b");
    }

    #[test]
    fn bearer_header_and_live_rotation() {
        let secret = test_secret();
        let token = mint(&"a".repeat(64), 60).unwrap();
        let mut headers = HeaderMap::new();
        assert!(!authorized(&headers, &secret));
        headers.insert(AUTHORIZATION, format!("bEaReR {token}").parse().unwrap());
        assert!(authorized(&headers, &secret));
        *secret.write().unwrap() = "b".repeat(64);
        assert!(!authorized(&headers, &secret));
        headers.insert(AUTHORIZATION, format!("Basic {token}").parse().unwrap());
        assert!(!authorized(&headers, &secret));
    }

    #[test]
    fn jwt_rejects_wrong_key_subject_expiry_and_empty_key() {
        let secret = "a".repeat(64);
        let token = mint(&secret, 60).unwrap();
        assert!(verify(&secret, &token));
        assert!(!verify(&"b".repeat(64), &token));
        assert!(!verify("", &token));
        assert!(!verify(&secret, "invalid"));
        let claims = Claims {
            sub: "other-api".into(),
            iat: 1,
            exp: u64::MAX / 2,
        };
        let wrong_subject = encode(
            &Header::new(Algorithm::HS256),
            &claims,
            &EncodingKey::from_secret(secret.as_bytes()),
        )
        .unwrap();
        assert!(!verify(&secret, &wrong_subject));
        let claims = Claims {
            sub: "raccoon-automation-api".into(),
            iat: 1,
            exp: 2,
        };
        let expired = encode(
            &Header::new(Algorithm::HS256),
            &claims,
            &EncodingKey::from_secret(secret.as_bytes()),
        )
        .unwrap();
        assert!(!verify(&secret, &expired));
    }

    #[test]
    fn profile_lifecycle_errors_have_stable_http_statuses() {
        assert_eq!(status_for("password_required"), StatusCode::UNAUTHORIZED);
        assert_eq!(status_for("profile_missing"), StatusCode::NOT_FOUND);
        assert_eq!(status_for("profile_trashed"), StatusCode::NOT_FOUND);
        assert_eq!(status_for("scope_mismatch"), StatusCode::FORBIDDEN);
        assert_eq!(status_for("profile_busy"), StatusCode::CONFLICT);
        assert_eq!(status_for("operation_conflict"), StatusCode::CONFLICT);
        assert_eq!(status_for("launch_cancelled"), StatusCode::CONFLICT);
        assert_eq!(
            status_for("direct_confirmation_required"),
            StatusCode::PRECONDITION_REQUIRED
        );
        assert_eq!(status_for("unsupported"), StatusCode::NOT_IMPLEMENTED);
        assert_eq!(
            status_for("data_root_migrating"),
            StatusCode::SERVICE_UNAVAILABLE
        );
    }

    #[test]
    fn optional_profile_bodies_accept_empty_and_reject_unknown_fields() {
        let empty = Bytes::new();
        assert!(
            optional_body::<StartProfileRequest>(&empty, "invalid")
                .unwrap()
                .is_none()
        );
        let password = Bytes::from_static(br#"{"password":"secret"}"#);
        assert_eq!(
            optional_body::<StartProfileRequest>(&password, "invalid")
                .unwrap()
                .unwrap()
                .password
                .as_deref(),
            Some("secret")
        );
        let unknown = Bytes::from_static(br#"{"password":"secret","admin":true}"#);
        assert!(optional_body::<StartProfileRequest>(&unknown, "invalid").is_err());
    }

    #[test]
    fn numbered_names_are_stable_and_bounded() {
        let existing = HashSet::from(["Base 1".to_string()]);
        assert_eq!(numbered_profile_name("Base", &existing), "Base 2");
        let long = "x".repeat(80);
        let generated = numbered_profile_name(&long, &HashSet::new());
        assert_eq!(generated.chars().count(), 40);
        assert!(generated.ends_with(" 1"));
        assert_eq!(numbered_profile_name("  ", &HashSet::new()), "Profile 1");
    }

    #[test]
    fn temporary_noise_accepts_boolean_and_object_vectors() {
        let mut config = json!({
            "noise": {
                "canvas": {"enabled": false, "seed": 0},
                "webgl": {"enabled": false, "seed": 0}
            }
        });
        apply_temporary_noise(
            &mut config,
            &json!({
                "canvas": true,
                "webgl": {"enabled": true, "seed": 42, "intensity": 0.001}
            }),
        )
        .unwrap();
        assert_eq!(config["noise"]["canvas"]["enabled"], true);
        assert_eq!(config["noise"]["webgl"]["seed"], 42);
        assert_eq!(config["noise"]["webgl"]["intensity"], 0.001);
        assert!(apply_temporary_noise(&mut config, &json!({"unknown": true})).is_err());
        assert!(
            apply_temporary_noise(
                &mut config,
                &json!({"canvas": {"enabled": true, "unknown": 1}})
            )
            .is_err()
        );
        assert!(apply_temporary_noise(&mut config, &json!({"canvas": 1})).is_err());
    }

    #[test]
    fn official_profile_payload_detection_and_colors_are_explicit() {
        let request: CreateProfileRequest = serde_json::from_value(json!({
            "fingerprint": {},
            "operationId": "official-operation"
        }))
        .unwrap();
        match request {
            CreateProfileRequest::Official(request) => {
                assert_eq!(request.operation_id.as_deref(), Some("official-operation"))
            }
            CreateProfileRequest::Native(_) => panic!("official payload parsed as native"),
        }
        let official = json!({
            "name": "API",
            "fingerprint": {},
            "refresh_rate": 120
        });
        assert!(uses_official_patch(official.as_object().unwrap()));
        let native = json!({
            "name": "Native",
            "proxyMode": "direct",
            "proxy": null
        });
        assert!(!uses_official_patch(native.as_object().unwrap()));
        assert_eq!(
            clean_profile_color("#AABBCC").unwrap().as_deref(),
            Some("#aabbcc")
        );
        assert_eq!(clean_profile_color("").unwrap(), None);
        assert!(clean_profile_color("red").is_err());
        assert!(clean_profile_color("#12").is_err());
    }

    #[test]
    fn mcp_export_uses_fresh_directories_and_the_exact_embedded_files() {
        let parent = tempfile::tempdir().unwrap();
        let existing = parent.path().join("raccoon-automation-mcp");
        std::fs::create_dir(&existing).unwrap();
        std::fs::write(existing.join("user-file"), "keep").unwrap();
        let exported = write_mcp_package(parent.path().to_str().unwrap()).unwrap();
        assert_eq!(
            std::path::Path::new(&exported),
            parent.path().join("raccoon-automation-mcp-1")
        );
        assert_eq!(
            std::fs::read_to_string(existing.join("user-file")).unwrap(),
            "keep"
        );
        for (name, contents) in MCP_FILES {
            assert_eq!(
                std::fs::read_to_string(std::path::Path::new(&exported).join(name)).unwrap(),
                *contents
            );
        }
        assert_eq!(std::fs::read_dir(&exported).unwrap().count(), 7);
        assert_eq!(
            std::fs::read_dir(std::path::Path::new(&exported).join("test"))
                .unwrap()
                .count(),
            2
        );
        assert!(write_mcp_package("relative-folder").is_err());
    }

    fn sample_plugin_view(granted: Vec<&str>, methods: Vec<&str>) -> PluginView {
        use crate::core::plugin_host::manifest::{PluginPermissions, StorageScope};

        PluginView {
            id: "studio.email".into(),
            name: "邮箱管理".into(),
            version: "1.3.0".into(),
            api_version: 1,
            min_core_version: "0.1.35".into(),
            capabilities: granted.iter().map(|value| (*value).to_owned()).collect(),
            granted: granted.into_iter().map(str::to_owned).collect(),
            permissions: PluginPermissions {
                network_domains: vec!["graph.microsoft.com".into()],
                wants_browser_access: false,
                storage: StorageScope::Private,
                secrets: vec!["api-token".into()],
            },
            source: "market".into(),
            state: "running".into(),
            enabled: true,
            methods: methods.into_iter().map(str::to_owned).collect(),
            status: json!({"internal": true}),
            last_error: None,
            storage_durable: true,
            secret_slots: vec!["api-token".into()],
            source_directory: Some("/Users/private/plugins/email".into()),
            ui: None,
            installation: "install-1".into(),
            runtime_generation: Some("gen-42".into()),
            license_required: true,
        }
    }

    #[test]
    fn plugin_status_mapping_covers_host_and_plugin_error_codes() {
        assert_eq!(
            plugin_status_for("INVALID_REQUEST"),
            StatusCode::BAD_REQUEST
        );
        assert_eq!(plugin_status_for("INVALID_INPUT"), StatusCode::BAD_REQUEST);
        assert_eq!(
            plugin_status_for("VALIDATION_FAILED"),
            StatusCode::BAD_REQUEST
        );
        assert_eq!(
            plugin_status_for("PERMISSION_DENIED"),
            StatusCode::FORBIDDEN
        );
        assert_eq!(plugin_status_for("LICENSE_REQUIRED"), StatusCode::FORBIDDEN);
        assert_eq!(plugin_status_for("NOT_FOUND"), StatusCode::NOT_FOUND);
        assert_eq!(plugin_status_for("NOT_CONFIGURED"), StatusCode::NOT_FOUND);
        assert_eq!(plugin_status_for("PROXY_IN_USE"), StatusCode::CONFLICT);
        assert_eq!(plugin_status_for("STALE_GENERATION"), StatusCode::CONFLICT);
        assert_eq!(
            plugin_status_for("RATE_LIMITED"),
            StatusCode::TOO_MANY_REQUESTS
        );
        assert_eq!(
            plugin_status_for("UNAVAILABLE"),
            StatusCode::SERVICE_UNAVAILABLE
        );
        assert_eq!(
            plugin_status_for("NOT_READY"),
            StatusCode::SERVICE_UNAVAILABLE
        );
        assert_eq!(plugin_status_for("TIMEOUT"), StatusCode::GATEWAY_TIMEOUT);
        assert_eq!(
            plugin_status_for("CUSTOM_UPSTREAM_FAIL"),
            StatusCode::BAD_GATEWAY
        );
    }

    #[test]
    fn plugin_summary_redacts_local_paths_and_filters_methods() {
        let view = sample_plugin_view(
            vec!["email.provider"],
            vec![
                "email.accounts.list",
                "email.messages.get",
                "configuration.export",
                "ui.view.open",
                "sync.records.list",
                "window.detach",
            ],
        );
        let summary = plugin_summary(&view);
        assert_eq!(summary["id"], "studio.email");
        assert_eq!(summary["runtimeIdentity"], "install-1:gen-42");
        assert_eq!(
            summary["methods"],
            json!(["email.accounts.list", "email.messages.get"])
        );
        assert!(summary.get("sourceDirectory").is_none());
        assert!(summary.get("secretSlots").is_none());
        assert!(summary.get("permissions").is_none());
        assert!(summary.get("status").is_none());
    }

    #[test]
    fn plugin_capability_resolution_requires_unambiguous_grant() {
        let single = sample_plugin_view(vec!["email.provider"], vec!["email.accounts.list"]);
        assert_eq!(
            resolve_plugin_capability(None, &single).ok(),
            Some(Capability::EmailProvider)
        );
        assert_eq!(
            resolve_plugin_capability(Some("email.provider"), &single).ok(),
            Some(Capability::EmailProvider)
        );
        assert!(resolve_plugin_capability(Some("unknown.cap"), &single).is_err());
        assert!(resolve_plugin_capability(Some(" "), &single).is_err());

        let none = sample_plugin_view(vec![], vec![]);
        assert!(resolve_plugin_capability(None, &none).is_err());

        let multi = sample_plugin_view(vec!["email.provider", "verification.provider"], vec![]);
        assert!(resolve_plugin_capability(None, &multi).is_err());
        assert_eq!(
            resolve_plugin_capability(Some("verification.provider"), &multi).ok(),
            Some(Capability::VerificationProvider)
        );
    }

    #[test]
    fn plugin_call_request_validates_fields_and_defaults_payload_to_object() {
        let minimal: PluginCallRequest =
            serde_json::from_value(json!({"method": "email.accounts.list"})).unwrap();
        assert_eq!(minimal.method, "email.accounts.list");
        assert_eq!(minimal.capability, None);
        assert_eq!(minimal.payload, json!({}));
        assert_eq!(minimal.deadline_ms, None);
        assert_eq!(minimal.expected_identity, None);

        assert!(
            serde_json::from_value::<PluginCallRequest>(json!({
                "method": "email.accounts.list",
                "extra": true
            }))
            .is_err()
        );
        assert!(validate_plugin_id("studio.email").is_ok());
        for bad in ["", " studio.email", "../evil", "a/b", "a\nb"] {
            assert!(validate_plugin_id(bad).is_err(), "{bad}");
        }
    }
}
