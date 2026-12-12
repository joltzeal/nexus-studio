//! HTTP + WebSocket API surface of `raccoon-sync-server`.
//!
//! Serves two isolated space tiers over the `raccoon-tls/1` encrypted link:
//! - `/me/*`: Member-private multi-device sync space (`personal:<member_id>`).
//! - `/*` & `/admin/*`: Shared team collaboration space governed by hierarchical [`Grant`]s,
//!   signed Ed25519 [`Permission`] capabilities, exclusive device leases, and Team Trash.

use std::collections::BTreeMap;
use std::sync::Arc;
use std::time::Duration;

use axum::body::{Body, Bytes, HttpBody};
use axum::extract::ws::{Message, WebSocket};
use axum::extract::{DefaultBodyLimit, Path, Query, Request, State, WebSocketUpgrade};
use axum::http::header::{AUTHORIZATION, CONTENT_LENGTH, CONTENT_TYPE};
use axum::http::{HeaderMap, HeaderName, HeaderValue, StatusCode};
use axum::middleware::{self, Next};
use axum::response::{IntoResponse, Response};
use axum::routing::{delete, get, patch, post, put};
use axum::{Json, Router};
use base64::{Engine, engine::general_purpose::STANDARD};
use hyper::body::{Frame, SizeHint};
use serde::{Deserialize, Serialize};
use tokio::sync::broadcast;
use tower_http::trace::{DefaultMakeSpan, DefaultOnResponse, TraceLayer};
use tracing::Level;

use crate::auth::{self, PERMISSION_TTL_SECS, PermissionKey};
use crate::live::{Event, Hub, MAX_SOCKETS, Seat};
use crate::model::{
    ADMIN_ID, Action, BlobMeta, ChangeEntry, Grant, Lease, ListedRecord, Member, NamespaceStat,
    PluginRequirement, RecordMeta, RecordSummary, Target, TrashEntry, admin_grants,
    blob_owner_collection, core_collections, decide, is_valid_collection, is_valid_namespace,
    is_valid_plugin_version, is_valid_record_id, is_valid_sha256_hex, plugin_namespace,
    sort_grants,
};
use crate::store::{
    BodyRef, BundleAppliedItem, BundleOp, CHUNK, ListFilter, ReapedLease, RecordWriteFields,
    Refusal, Standing, Store, TEAM_SPACE, TransferMode, TransferSpec, Upload, Writer,
    personal_space,
};

/// JSON request body cap for structured record/batch endpoints (`16 MiB`).
const MAX_JSON_BODY: usize = 16 * 1024 * 1024;
/// Default streaming cap for portable browser session archives (`512 MiB`).
pub const SESSION_MAX: usize = 512 * 1024 * 1024;
/// Default streaming cap for CAS attachments and extension/WASM packages (`128 MiB`).
pub const BLOB_MAX: usize = 128 * 1024 * 1024;

const BODY_IDLE: Duration = Duration::from_secs(60);
const RENEW_EVERY: Duration = Duration::from_secs(20);
pub(crate) const LEASE_TTL_SECS: u64 = 90;

const MAX_IDS: usize = 500;
const MAX_BATCH_PUT: usize = 200;
const MAX_BUNDLE_OPS: usize = 500;
const MAX_CAS_PROBE: usize = 1000;
const MAX_SERVER_NAME: usize = 64;
const MAX_LABEL: usize = 200;
const MAX_LIVE_IN: usize = 4096;

pub const DEFAULT_SERVER_NAME: &str = "Raccoon Sync";
const ADMIN_NAME: &str = "Admin";
const ADMIN_EPOCH: u64 = 1;

const DEVICE_ID_HDR: &str = "x-device-id";
const DEVICE_NAME_HDR: &str = "x-device-name";
const BLOB_REV_HDR: &str = "x-blob-rev";
const BLOB_SHA256_HDR: &str = "x-blob-sha256";
const BLOB_SIZE_HDR: &str = "x-blob-size";
const EXPECTED_SHA256_HDR: &str = "x-expected-sha256";

#[derive(Clone)]
pub struct AppState {
    pub store: Arc<Store>,
    pub key: Arc<PermissionKey>,
    pub admin_secret: Arc<str>,
    pub server_id: Arc<str>,
    pub hub: Hub,
    pub trash_ttl_secs: u64,
    pub session_max: usize,
    pub blob_max: usize,
    pub public_url: Option<Arc<str>>,
}

pub fn router(state: AppState) -> Router {
    let admin = Router::new()
        .route("/admin/members", get(members_list).post(members_create))
        .route(
            "/admin/members/:id",
            patch(member_set_active).delete(member_delete),
        )
        .route(
            "/admin/members/:id/grants",
            get(member_grants).put(member_set_grants),
        )
        .route("/admin/members/:id/token", post(member_reissue))
        .route("/admin/plugins", get(admin_plugins_list))
        .route("/admin/plugins/:plugin_id", put(admin_plugin_lock))
        .route("/admin/server", patch(server_rename))
        .route_layer(middleware::from_fn_with_state(state.clone(), admin_gate));

    let member = Router::new()
        // Identity, capabilities & live push channel
        .route("/me", get(me_get))
        .route("/permission", get(permission_get))
        .route("/live", get(live_ws))
        // Personal Sync Space (`/me/...`)
        .route("/me/namespaces", get(my_namespaces))
        .route("/me/plugins", get(my_plugins_list))
        .route("/me/plugins/:plugin_id", put(my_plugin_lock))
        .route("/me/changes", get(my_changes))
        .route("/me/bundle", post(my_bundle_apply))
        .route("/me/bundle-to-team", post(my_bundle_to_team))
        .route("/me/reset", delete(my_reset))
        .route("/me/records/:namespace/:collection", get(my_records_list))
        .route(
            "/me/records/:namespace/:collection/batch-get",
            post(my_records_batch_get),
        )
        .route(
            "/me/records/:namespace/:collection/batch-put",
            post(my_records_batch_put),
        )
        .route(
            "/me/records/:namespace/:collection/:id",
            get(my_record_get)
                .put(my_record_put)
                .delete(my_record_delete),
        )
        .route(
            "/me/records/:namespace/:collection/:id/to-team",
            post(my_record_to_team),
        )
        .route(
            "/me/leases/:namespace/:collection/:id",
            post(my_lease_take).delete(my_lease_release),
        )
        .route(
            "/me/blobs/:namespace/:kind/:id",
            get(my_blob_get)
                .head(my_blob_head)
                .put(my_blob_put)
                .delete(my_blob_delete),
        )
        .route("/me/cas/:namespace/missing", post(my_cas_missing))
        .route(
            "/me/cas/:namespace/:sha256",
            get(my_cas_get).head(my_cas_head).put(my_cas_put),
        )
        // Team Shared Space (`/...`)
        .route("/namespaces", get(team_namespaces))
        .route("/plugins", get(team_plugins_list))
        .route("/changes", get(team_changes))
        .route("/bundle", post(team_bundle_apply))
        .route("/bundle-to-me", post(team_bundle_to_me))
        .route("/records/:namespace/:collection", get(team_records_list))
        .route(
            "/records/:namespace/:collection/batch-get",
            post(team_records_batch_get),
        )
        .route(
            "/records/:namespace/:collection/batch-put",
            post(team_records_batch_put),
        )
        .route(
            "/records/:namespace/:collection/:id",
            get(team_record_get)
                .put(team_record_put)
                .delete(team_record_delete),
        )
        .route(
            "/records/:namespace/:collection/:id/to-me",
            post(team_record_to_me),
        )
        .route(
            "/leases/:namespace/:collection/:id",
            post(team_lease_take).delete(team_lease_release),
        )
        .route(
            "/blobs/:namespace/:kind/:id",
            get(team_blob_get)
                .head(team_blob_head)
                .put(team_blob_put)
                .delete(team_blob_delete),
        )
        .route("/cas/:namespace/missing", post(team_cas_missing))
        .route(
            "/cas/:namespace/:sha256",
            get(team_cas_get).head(team_cas_head).put(team_cas_put),
        )
        // Team Trash
        .route("/trash", get(trash_list))
        .route(
            "/trash/:namespace/:collection/:id/restore",
            post(trash_restore),
        )
        .route("/trash/:namespace/:collection/:id", delete(trash_purge))
        .route_layer(middleware::from_fn_with_state(state.clone(), member_gate));

    Router::new()
        .route(raccoon_sync_wire::HEALTH, get(health))
        .route(raccoon_sync_wire::VOUCH, post(vouch))
        .merge(admin)
        .merge(member)
        .layer(DefaultBodyLimit::max(MAX_JSON_BODY))
        .layer(middleware::from_fn(json_errors))
        // One INFO line per request (method, path, status, latency); headers and bodies,
        // where tokens and sealed data live, are never logged.
        .layer(
            TraceLayer::new_for_http()
                .make_span_with(DefaultMakeSpan::new().level(Level::INFO))
                .on_response(DefaultOnResponse::new().level(Level::INFO)),
        )
        .with_state(state)
}

pub mod code {
    pub const UNAUTHORIZED: &str = "unauthorized";
    pub const TOKEN_REPLACED: &str = "token_replaced";
    pub const SWITCHED_OFF: &str = "switched_off";
    pub const FORBIDDEN: &str = "forbidden";
    pub const NOT_FOUND: &str = "not_found";
    pub const BAD_REQUEST: &str = "bad_request";
    pub const STALE: &str = "stale";
    pub const LEASED: &str = "leased";
    pub const NO_LEASE: &str = "no_lease";
    pub const HASH_MISMATCH: &str = "hash_mismatch";
    pub const CONFLICT: &str = "conflict";
    pub const IN_TRASH: &str = "in_trash";
    pub const PERSONAL_ONLY_ENCRYPTION: &str = "personal_only_encryption";
    pub const PLUGIN_OUTDATED: &str = "plugin_outdated";
    pub const PLUGIN_SCHEMA_LOCKED: &str = "plugin_schema_locked";
    pub const BUNDLE_FAILED: &str = "bundle_failed";
    pub const TOO_LARGE: &str = "too_large";
    pub const METHOD: &str = "method_not_allowed";
    pub const UNKNOWN_TOKEN: &str = raccoon_sync_wire::UNKNOWN_TOKEN;
    pub const INTERNAL: &str = "internal";
}

async fn json_errors(req: Request, next: Next) -> Response {
    let res = next.run(req).await;
    let status = res.status();
    let ours = res
        .headers()
        .get(CONTENT_TYPE)
        .is_some_and(|v| v.as_bytes().starts_with(b"application/json"));
    if !(status.is_client_error() || status.is_server_error())
        || ours
        || status == StatusCode::NO_CONTENT
    {
        return res;
    }
    let (message, err_code) = match status {
        StatusCode::NOT_FOUND => ("route or resource not found", code::NOT_FOUND),
        StatusCode::METHOD_NOT_ALLOWED => ("method not allowed on this route", code::METHOD),
        StatusCode::PAYLOAD_TOO_LARGE => ("request payload exceeds limit", code::TOO_LARGE),
        StatusCode::UNSUPPORTED_MEDIA_TYPE => ("expected application/json", code::BAD_REQUEST),
        s if s.is_server_error() => ("internal server error", code::INTERNAL),
        _ => ("invalid request", code::BAD_REQUEST),
    };
    let (mut parts, _) = res.into_parts();
    parts.headers.remove(CONTENT_LENGTH);
    parts
        .headers
        .insert(CONTENT_TYPE, HeaderValue::from_static("application/json"));
    let body = serde_json::json!({ "error": message, "code": err_code }).to_string();
    Response::from_parts(parts, Body::from(body))
}

#[derive(Debug)]
pub struct ApiError {
    pub status: StatusCode,
    pub message: &'static str,
    pub code: &'static str,
    pub conflict: Option<Box<ConflictDetail>>,
}

#[derive(Debug)]
pub enum ConflictDetail {
    Lease(Lease),
    Revision(u64),
    BlobRevision(u64),
    PluginRequirement(PluginRequirement),
    PluginSchemaLocked {
        plugin_id: String,
        current_schema_version: u32,
    },
    BundleFailure {
        index: usize,
        namespace: String,
        collection: String,
        id: String,
        item_code: &'static str,
        item_message: &'static str,
    },
}

impl ApiError {
    fn new(status: StatusCode, code: &'static str, message: &'static str) -> Self {
        ApiError {
            status,
            message,
            code,
            conflict: None,
        }
    }
    fn unauthorized() -> Self {
        ApiError::new(
            StatusCode::UNAUTHORIZED,
            code::UNAUTHORIZED,
            "valid bearer token required",
        )
    }
    fn token_replaced() -> Self {
        ApiError::new(
            StatusCode::UNAUTHORIZED,
            code::TOKEN_REPLACED,
            "this member token was replaced by a newer invite",
        )
    }
    fn switched_off() -> Self {
        ApiError::new(
            StatusCode::FORBIDDEN,
            code::SWITCHED_OFF,
            "member access is disabled",
        )
    }
    fn unknown_token() -> Self {
        ApiError::new(
            StatusCode::NOT_FOUND,
            code::UNKNOWN_TOKEN,
            "server does not recognize this token",
        )
    }
    fn forbidden() -> Self {
        ApiError::new(StatusCode::FORBIDDEN, code::FORBIDDEN, "permission denied")
    }
    fn missing() -> Self {
        ApiError::new(StatusCode::NOT_FOUND, code::NOT_FOUND, "not found")
    }
    fn bad(message: &'static str) -> Self {
        ApiError::new(StatusCode::BAD_REQUEST, code::BAD_REQUEST, message)
    }
    fn conflict(message: &'static str) -> Self {
        ApiError::new(StatusCode::CONFLICT, code::CONFLICT, message)
    }
    fn no_device() -> Self {
        ApiError::bad("X-Device-Id header is required for lease-bound operations")
    }
    fn too_large() -> Self {
        ApiError::new(
            StatusCode::PAYLOAD_TOO_LARGE,
            code::TOO_LARGE,
            "payload exceeds maximum allowed size",
        )
    }
    fn in_trash() -> Self {
        ApiError::new(
            StatusCode::CONFLICT,
            code::IN_TRASH,
            "record with this ID is currently in Team Trash",
        )
    }
}

impl IntoResponse for ApiError {
    fn into_response(self) -> Response {
        let mut body = serde_json::json!({ "error": self.message, "code": self.code });
        match self.conflict.map(|c| *c) {
            Some(ConflictDetail::Lease(l)) => {
                body["lease"] = serde_json::to_value(l).unwrap_or_default();
            }
            Some(ConflictDetail::Revision(n)) => body["current_revision"] = n.into(),
            Some(ConflictDetail::BlobRevision(n)) => body["current_blob_rev"] = n.into(),
            Some(ConflictDetail::PluginRequirement(req)) => {
                body["plugin_requirement"] = serde_json::to_value(req).unwrap_or_default();
            }
            Some(ConflictDetail::PluginSchemaLocked {
                plugin_id,
                current_schema_version,
            }) => {
                body["plugin_id"] = plugin_id.into();
                body["current_schema_version"] = current_schema_version.into();
            }
            Some(ConflictDetail::BundleFailure {
                index,
                namespace,
                collection,
                id,
                item_code,
                item_message,
            }) => {
                body["failed_index"] = index.into();
                body["namespace"] = namespace.into();
                body["collection"] = collection.into();
                body["id"] = id.into();
                body["item_code"] = item_code.into();
                body["item_error"] = item_message.into();
            }
            None => {}
        }
        (self.status, Json(body)).into_response()
    }
}

impl From<anyhow::Error> for ApiError {
    fn from(e: anyhow::Error) -> Self {
        tracing::error!("{e:#}");
        ApiError::new(
            StatusCode::INTERNAL_SERVER_ERROR,
            code::INTERNAL,
            "internal server error",
        )
    }
}

impl From<Refusal> for ApiError {
    fn from(r: Refusal) -> Self {
        match r {
            Refusal::Leased(lease) => ApiError {
                status: StatusCode::CONFLICT,
                message: "resource is currently open on another device",
                code: code::LEASED,
                conflict: Some(Box::new(ConflictDetail::Lease(lease))),
            },
            Refusal::Stale { current } => ApiError {
                status: StatusCode::CONFLICT,
                message: "record changed since base_revision",
                code: code::STALE,
                conflict: Some(Box::new(ConflictDetail::Revision(current))),
            },
            Refusal::BlobStale { current } => ApiError {
                status: StatusCode::CONFLICT,
                message: "blob changed since base_rev",
                code: code::STALE,
                conflict: Some(Box::new(ConflictDetail::BlobRevision(current))),
            },
            Refusal::NoLease => ApiError::new(
                StatusCode::CONFLICT,
                code::NO_LEASE,
                "caller device does not hold a live lease on this resource",
            ),
            Refusal::HashMismatch => ApiError::new(
                StatusCode::BAD_REQUEST,
                code::HASH_MISMATCH,
                "uploaded content SHA-256 did not match expected digest",
            ),
            Refusal::AlreadyExists => {
                ApiError::conflict("record ID already exists in target space")
            }
            Refusal::PersonalOnlyEncryption => ApiError::new(
                StatusCode::BAD_REQUEST,
                code::PERSONAL_ONLY_ENCRYPTION,
                "per-profile personal password locks must be unlocked before sharing into a team space",
            ),
            Refusal::PluginOutdated(req) => ApiError {
                status: StatusCode::CONFLICT,
                message: "client plugin version or schema is older than the space minimum requirement",
                code: code::PLUGIN_OUTDATED,
                conflict: Some(Box::new(ConflictDetail::PluginRequirement(req))),
            },
            Refusal::PluginSchemaLocked {
                plugin_id,
                current_schema_version,
            } => ApiError {
                status: StatusCode::CONFLICT,
                message: "plugin schema upgrade in a team space must be performed by the team admin",
                code: code::PLUGIN_SCHEMA_LOCKED,
                conflict: Some(Box::new(ConflictDetail::PluginSchemaLocked {
                    plugin_id,
                    current_schema_version,
                })),
            },
            Refusal::BundleItemFailed {
                index,
                namespace,
                collection,
                id,
                refusal,
            } => {
                let inner: ApiError = (*refusal).into();
                ApiError {
                    status: inner.status,
                    message: "atomic bundle aborted and rolled back due to item failure",
                    code: code::BUNDLE_FAILED,
                    conflict: Some(Box::new(ConflictDetail::BundleFailure {
                        index,
                        namespace,
                        collection,
                        id,
                        item_code: inner.code,
                        item_message: inner.message,
                    })),
                }
            }
            Refusal::Forbidden => ApiError::forbidden(),
            Refusal::SwitchedOff => ApiError::switched_off(),
            Refusal::Removed => ApiError::unauthorized(),
            Refusal::Missing | Refusal::InTrash(_) => ApiError::missing(),
        }
    }
}

// ---- Authentication & Caller extraction ----

fn bearer(headers: &HeaderMap) -> Option<&str> {
    let raw = headers.get(AUTHORIZATION)?.to_str().ok()?;
    let (scheme, token) = raw.split_once(' ')?;
    if !scheme.eq_ignore_ascii_case("bearer") {
        return None;
    }
    let token = token.trim();
    (!token.is_empty()).then_some(token)
}

fn header_utf8<'a>(headers: &'a HeaderMap, name: &str) -> Option<&'a str> {
    let v = std::str::from_utf8(headers.get(name)?.as_bytes())
        .ok()?
        .trim();
    (!v.is_empty()).then_some(v)
}

struct Device {
    id: Option<String>,
    name: String,
}

fn extract_device(headers: &HeaderMap) -> Device {
    Device {
        id: header_utf8(headers, DEVICE_ID_HDR)
            .filter(|s| is_valid_record_id(s))
            .map(str::to_owned),
        name: header_utf8(headers, DEVICE_NAME_HDR)
            .map(|s| s.chars().take(64).collect())
            .unwrap_or_default(),
    }
}

/// Audit line for every applied bundle: who wrote what where (no record content).
fn audit_bundle(c: &Caller, space: &str, applied: &[BundleAppliedItem]) {
    let mut puts: BTreeMap<String, usize> = BTreeMap::new();
    let mut deletes = 0usize;
    for item in applied {
        match item {
            BundleAppliedItem::Put { meta, .. } => {
                *puts
                    .entry(format!("{}/{}", meta.namespace, meta.collection))
                    .or_default() += 1;
            }
            BundleAppliedItem::Delete { .. } => deletes += 1,
        }
    }
    tracing::info!(
        space,
        member = %c.member.id,
        device = c.device.id.as_deref().unwrap_or(""),
        device_name = %c.device.name,
        puts = ?puts,
        deletes,
        "bundle applied"
    );
}

struct Caller {
    member: Member,
    grants: Vec<Grant>,
    device: Device,
    admin: bool,
    token_hash: String,
}

impl Caller {
    fn may(&self, action: Action, target: &Target<'_>) -> bool {
        decide(&self.grants, action, target).is_allowed()
    }

    fn writer(&self) -> Writer<'_> {
        Writer {
            member_id: &self.member.id,
            device_id: self.device.id.as_deref(),
        }
    }

    fn mine(&self) -> String {
        personal_space(&self.member.id)
    }
}

fn require_admin(st: &AppState, headers: &HeaderMap) -> Result<(), ApiError> {
    let token = bearer(headers).ok_or_else(ApiError::unauthorized)?;
    if auth::is_admin(&st.admin_secret, token) {
        Ok(())
    } else {
        Err(ApiError::unauthorized())
    }
}

fn require_member(st: &AppState, headers: &HeaderMap) -> Result<Caller, ApiError> {
    let token = bearer(headers).ok_or_else(ApiError::unauthorized)?;
    if auth::is_admin(&st.admin_secret, token) {
        return Ok(Caller {
            member: Member {
                id: ADMIN_ID.into(),
                name: ADMIN_NAME.into(),
                active: true,
                created_at: 0,
                epoch: ADMIN_EPOCH,
                last_seen_at: None,
            },
            grants: admin_grants(),
            device: extract_device(headers),
            admin: true,
            token_hash: String::new(),
        });
    }
    let hash = auth::token_hash(token);
    let member = match st.store.member_by_token_hash(&hash)? {
        Some(m) => m,
        None if st.store.token_replaced(&hash)? => return Err(ApiError::token_replaced()),
        None => return Err(ApiError::unauthorized()),
    };
    if !member.active {
        return Err(ApiError::switched_off());
    }
    let grants = st.store.grants_of(&member.id)?;
    Ok(Caller {
        member,
        grants,
        device: extract_device(headers),
        admin: false,
        token_hash: hash,
    })
}

async fn admin_gate(State(st): State<AppState>, req: Request, next: Next) -> Response {
    match require_admin(&st, req.headers()) {
        Ok(()) => next.run(req).await,
        Err(e) => e.into_response(),
    }
}

async fn member_gate(State(st): State<AppState>, req: Request, next: Next) -> Response {
    match require_member(&st, req.headers()) {
        Ok(c) => {
            if !c.admin
                && let Err(e) = st.store.seen(&c.member.id, &c.token_hash)
            {
                tracing::warn!("seen update failed: {e:#}");
            }
            next.run(req).await
        }
        Err(e) => e.into_response(),
    }
}

// ---- Validation & RBAC helpers ----

fn ns_arg(ns: &str) -> Result<&str, ApiError> {
    if is_valid_namespace(ns) {
        Ok(ns)
    } else {
        Err(ApiError::bad("invalid namespace"))
    }
}

fn col_arg(col: &str) -> Result<&str, ApiError> {
    if is_valid_collection(col) {
        Ok(col)
    } else {
        Err(ApiError::bad("invalid collection or blob kind"))
    }
}

fn id_arg(id: &str) -> Result<&str, ApiError> {
    if is_valid_record_id(id) {
        Ok(id)
    } else {
        Err(ApiError::bad("invalid record or blob id"))
    }
}

fn sha256_arg(digest: &str) -> Result<&str, ApiError> {
    if is_valid_sha256_hex(digest) {
        Ok(digest)
    } else {
        Err(ApiError::bad("invalid 64-character lowercase hex SHA-256"))
    }
}

fn label_arg(s: &str) -> Result<&str, ApiError> {
    if s.chars().count() <= MAX_LABEL {
        Ok(s)
    } else {
        Err(ApiError::bad("label exceeds 200 characters"))
    }
}

pub fn server_name_arg(raw: &str) -> Option<&str> {
    let trimmed = raw.trim();
    (!trimmed.is_empty() && trimmed.chars().count() <= MAX_SERVER_NAME).then_some(trimmed)
}

fn decode_b64(b64: &str) -> Result<Vec<u8>, ApiError> {
    STANDARD
        .decode(b64.trim())
        .map_err(|_| ApiError::bad("data must be valid standard base64"))
}

fn live_grants(s: &Standing) -> Result<&[Grant], Refusal> {
    if !s.known {
        Err(Refusal::Removed)
    } else if !s.active {
        Err(Refusal::SwitchedOff)
    } else {
        Ok(&s.grants)
    }
}

fn still_active(s: &Standing) -> Result<(), Refusal> {
    live_grants(s).map(|_| ())
}

fn target_for<'a>(
    namespace: &'a str,
    collection: &'a str,
    id: &'a str,
    summary: &'a RecordSummary,
) -> Target<'a> {
    Target::record(
        namespace,
        collection,
        id,
        summary.normalized_workspace(),
        summary.normalized_folder(),
    )
}

fn container_for<'a>(
    namespace: &'a str,
    collection: &'a str,
    summary: &'a RecordSummary,
) -> Target<'a> {
    Target::container(
        namespace,
        collection,
        summary.normalized_workspace(),
        summary.normalized_folder(),
    )
}

fn allows(grants: &[Grant], action: Action, target: &Target<'_>) -> bool {
    decide(grants, action, target).is_allowed()
}

fn may_read_payload(grants: &[Grant], target: &Target<'_>, is_profile: bool) -> bool {
    if !allows(grants, Action::See, target) {
        return false;
    }
    let actions: &[Action] = if is_profile {
        &[
            Action::Read,
            Action::Start,
            Action::Edit,
            Action::Session,
            Action::TakeOut,
        ]
    } else {
        &[Action::Read, Action::Start, Action::Edit, Action::TakeOut]
    };
    actions.iter().any(|a| allows(grants, *a, target))
}

fn see_then(grants: &[Grant], action: Action, target: &Target<'_>) -> Result<(), Refusal> {
    if !allows(grants, Action::See, target) {
        Err(Refusal::Missing)
    } else if !allows(grants, action, target) {
        Err(Refusal::Forbidden)
    } else {
        Ok(())
    }
}

fn authorize_team_put(
    standing: &Standing,
    namespace: &str,
    collection: &str,
    id: &str,
    existing: Option<(&RecordMeta, &RecordSummary)>,
    next_summary: &RecordSummary,
) -> Result<(), Refusal> {
    let g = live_grants(standing)?;
    match existing {
        None => {
            if allows(
                g,
                Action::Create,
                &container_for(namespace, collection, next_summary),
            ) {
                Ok(())
            } else {
                Err(Refusal::Forbidden)
            }
        }
        Some((_, prev_sum)) => {
            let here = target_for(namespace, collection, id, prev_sum);
            see_then(g, Action::Edit, &here)?;
            let container_changed = prev_sum.normalized_workspace()
                != next_summary.normalized_workspace()
                || prev_sum.normalized_folder() != next_summary.normalized_folder();
            if container_changed {
                let dest_container = container_for(namespace, collection, next_summary);
                if !allows(g, Action::Create, &dest_container) {
                    return Err(Refusal::Forbidden);
                }
                let there = target_for(namespace, collection, id, next_summary);
                let widens = Action::ALL
                    .iter()
                    .filter(|a| !a.is_container_level())
                    .any(|a| allows(g, *a, &there) && !allows(g, *a, &here));
                if widens {
                    return Err(Refusal::Forbidden);
                }
            }
            Ok(())
        }
    }
}

fn map_team_refusal(c: &Caller, r: Refusal, may_create: bool) -> ApiError {
    match r {
        Refusal::InTrash(t)
            if c.may(
                Action::See,
                &target_for(&t.namespace, &t.collection, &t.id, &t.summary),
            ) =>
        {
            ApiError::in_trash()
        }
        Refusal::Missing | Refusal::InTrash(_) if !may_create => ApiError::forbidden(),
        other => other.into(),
    }
}

async fn notify_personal(
    st: &AppState,
    member_id: &str,
    seq: u64,
    namespace: &str,
    collection: &str,
    id: &str,
    op: &'static str,
) {
    st.hub
        .send_to(
            member_id,
            Event::PersonalChanged {
                seq,
                namespace: namespace.to_owned(),
                collection: collection.to_owned(),
                id: id.to_owned(),
                op,
            },
        )
        .await;
}

async fn notify_team(
    st: &AppState,
    seq: u64,
    namespace: &str,
    collection: &str,
    id: &str,
    op: &'static str,
    sees: impl Fn(&[Grant]) -> bool,
) {
    for listener in st.hub.listeners().await {
        match st.store.standing(&listener) {
            Ok(s) if s.active && sees(&s.grants) => {
                st.hub
                    .send_to(
                        &listener,
                        Event::TeamChanged {
                            seq,
                            namespace: namespace.to_owned(),
                            collection: collection.to_owned(),
                            id: id.to_owned(),
                            op,
                        },
                    )
                    .await;
            }
            Ok(_) => {}
            Err(e) => tracing::error!("notify_team standing check failed: {e:#}"),
        }
    }
}

pub async fn sweep_trash(st: &AppState) -> anyhow::Result<usize> {
    let purged = st.store.sweep_expired_trash(st.trash_ttl_secs)?;
    let count = purged.len();
    for (seq, entry) in purged {
        notify_team(
            st,
            seq,
            &entry.namespace,
            &entry.collection,
            &entry.id,
            "trash-purged",
            |g| {
                allows(
                    g,
                    Action::See,
                    &target_for(
                        &entry.namespace,
                        &entry.collection,
                        &entry.id,
                        &entry.summary,
                    ),
                )
            },
        )
        .await;
    }
    if count > 0 {
        spawn_gc(&st.store);
    }
    Ok(count)
}

pub async fn reap_leases(st: &AppState) -> anyhow::Result<usize> {
    let reaped: Vec<ReapedLease> = st.store.reap_leases()?;
    let count = reaped.len();
    for r in reaped {
        if r.space == TEAM_SPACE {
            let ws = r.workspace_id.as_deref();
            let fl = r.folder_id.as_deref();
            notify_team(st, 0, &r.namespace, &r.collection, &r.id, "lease", |g| {
                allows(
                    g,
                    Action::See,
                    &Target::record(&r.namespace, &r.collection, &r.id, ws, fl),
                )
            })
            .await;
        } else if let Some(owner) = r.space.strip_prefix("personal:") {
            notify_personal(st, owner, 0, &r.namespace, &r.collection, &r.id, "lease").await;
        }
    }
    Ok(count)
}

// ---- Health & Vouch ----

pub async fn health(State(st): State<AppState>) -> Json<serde_json::Value> {
    Json(serde_json::json!({
        "status": "ok",
        "service": "raccoon-sync-server",
        "version": env!("CARGO_PKG_VERSION"),
        "server_id": &*st.server_id,
    }))
}

async fn vouch(
    State(st): State<AppState>,
    Json(v): Json<raccoon_sync_wire::Vouch>,
) -> Result<Json<raccoon_sync_wire::Vouched>, ApiError> {
    let challenge = v
        .challenge_bytes()
        .ok_or_else(|| ApiError::bad("vouch requires a 32-byte base64url challenge"))?;
    let hash = match (&v.member, &v.admin) {
        (Some(kid), None) => st
            .store
            .token_hashes()?
            .into_iter()
            .find(|h| raccoon_sync_wire::key_id(h) == *kid),
        (None, Some(signed)) => {
            // Recompute HS256 over signed prefix; if valid, prove with its hash, otherwise
            // prove with a deterministic non-matching hash so timing does not reveal admin validity.
            let candidate = auth::admin_token_of(&st.admin_secret, signed)
                .unwrap_or_else(|| format!("invalid.{signed}"));
            Some(auth::token_hash(&candidate))
        }
        _ => return Err(ApiError::bad("vouch must specify either member or admin")),
    };
    let Some(hash) = hash else {
        return Err(ApiError::unknown_token());
    };
    Ok(Json(raccoon_sync_wire::Vouched::new(
        &hash,
        &challenge,
        &st.key.public_raw(),
    )))
}

// ---- Admin routes ----

#[derive(Serialize)]
struct MemberWithGrants {
    #[serde(flatten)]
    member: Member,
    grants: Vec<Grant>,
}

#[derive(Deserialize)]
struct CreateMemberReq {
    name: String,
    #[serde(default)]
    grants: Vec<Grant>,
}

#[derive(Serialize)]
struct CreatedMemberRes {
    member: Member,
    token: String,
}

#[derive(Deserialize)]
struct SetActiveReq {
    active: bool,
}

#[derive(Deserialize)]
struct SetGrantsReq {
    grants: Vec<Grant>,
}

#[derive(Deserialize)]
struct RenameServerReq {
    name: String,
}

async fn members_list(
    State(st): State<AppState>,
    headers: HeaderMap,
) -> Result<Json<Vec<MemberWithGrants>>, ApiError> {
    require_admin(&st, &headers)?;
    let rows = st
        .store
        .members_with_grants()?
        .into_iter()
        .map(|(member, grants)| MemberWithGrants { member, grants })
        .collect();
    Ok(Json(rows))
}

async fn members_create(
    State(st): State<AppState>,
    headers: HeaderMap,
    Json(body): Json<CreateMemberReq>,
) -> Result<(StatusCode, Json<CreatedMemberRes>), ApiError> {
    require_admin(&st, &headers)?;
    let name = label_arg(body.name.trim())?;
    if name.is_empty() {
        return Err(ApiError::bad("member name cannot be empty"));
    }
    for g in &body.grants {
        if let Some(problem) = g.problem() {
            return Err(ApiError::bad(problem));
        }
    }
    let token = auth::new_member_token();
    let id = uuid::Uuid::new_v4().to_string();
    let member = st.store.add_member(&id, name, &auth::token_hash(&token))?;
    if !body.grants.is_empty() {
        st.store.set_grants(&id, &body.grants)?;
    }
    Ok((
        StatusCode::CREATED,
        Json(CreatedMemberRes { member, token }),
    ))
}

async fn member_set_active(
    State(st): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<String>,
    Json(body): Json<SetActiveReq>,
) -> Result<Json<Member>, ApiError> {
    require_admin(&st, &headers)?;
    let Some((member, freed)) = st.store.set_member_active(&id, body.active)? else {
        return Err(ApiError::missing());
    };
    if !body.active {
        st.hub.send_to(&id, Event::Revoked).await;
        broadcast_freed_leases(&st, freed).await;
    } else {
        st.hub
            .send_to(
                &id,
                Event::GrantsChanged {
                    epoch: member.epoch,
                },
            )
            .await;
    }
    Ok(Json(member))
}

async fn member_delete(
    State(st): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<String>,
) -> Result<StatusCode, ApiError> {
    require_admin(&st, &headers)?;
    let Some(freed) = st.store.delete_member(&id)? else {
        return Err(ApiError::missing());
    };
    st.hub.send_to(&id, Event::Revoked).await;
    broadcast_freed_leases(&st, freed).await;
    Ok(StatusCode::NO_CONTENT)
}

async fn broadcast_freed_leases(st: &AppState, freed: Vec<ReapedLease>) {
    for r in freed {
        if r.space == TEAM_SPACE {
            let ws = r.workspace_id.as_deref();
            let fl = r.folder_id.as_deref();
            notify_team(st, 0, &r.namespace, &r.collection, &r.id, "lease", |g| {
                allows(
                    g,
                    Action::See,
                    &Target::record(&r.namespace, &r.collection, &r.id, ws, fl),
                )
            })
            .await;
        }
    }
}

async fn member_grants(
    State(st): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<String>,
) -> Result<Json<Vec<Grant>>, ApiError> {
    require_admin(&st, &headers)?;
    let s = st.store.standing(&id)?;
    if !s.known || id == ADMIN_ID {
        return Err(ApiError::missing());
    }
    Ok(Json(s.grants))
}

async fn member_set_grants(
    State(st): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<String>,
    Json(body): Json<SetGrantsReq>,
) -> Result<Json<serde_json::Value>, ApiError> {
    require_admin(&st, &headers)?;
    for g in &body.grants {
        if let Some(problem) = g.problem() {
            return Err(ApiError::bad(problem));
        }
    }
    let Some(epoch) = st.store.set_grants(&id, &body.grants)? else {
        return Err(ApiError::missing());
    };
    st.hub.send_to(&id, Event::GrantsChanged { epoch }).await;
    Ok(Json(serde_json::json!({ "epoch": epoch })))
}

async fn member_reissue(
    State(st): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<String>,
) -> Result<Json<CreatedMemberRes>, ApiError> {
    require_admin(&st, &headers)?;
    let token = auth::new_member_token();
    let Some(member) = st.store.reissue_token(&id, &auth::token_hash(&token))? else {
        return Err(ApiError::missing());
    };
    st.hub.send_to(&id, Event::TokenReplaced).await;
    Ok(Json(CreatedMemberRes { member, token }))
}

async fn server_rename(
    State(st): State<AppState>,
    headers: HeaderMap,
    Json(body): Json<RenameServerReq>,
) -> Result<Json<serde_json::Value>, ApiError> {
    require_admin(&st, &headers)?;
    let name = server_name_arg(&body.name)
        .ok_or_else(|| ApiError::bad("server name must be 1 to 64 characters"))?;
    st.store
        .meta_set_all(&[(crate::store::META_SERVER_NAME, name)])?;
    notify_team(&st, 0, "core", "server", &st.server_id, "renamed", |_| true).await;
    Ok(Json(serde_json::json!({ "name": name })))
}

#[derive(Deserialize)]
struct SetPluginRequirementReq {
    min_plugin_version: String,
    min_schema_version: u32,
}

fn validate_plugin_lock_req<'a>(
    plugin_id: &'a str,
    body: &'a SetPluginRequirementReq,
) -> Result<(String, &'a str, u32), ApiError> {
    let ns = plugin_namespace(plugin_id).ok_or_else(|| ApiError::bad("invalid plugin_id"))?;
    let ver = body.min_plugin_version.trim();
    if !is_valid_plugin_version(ver) {
        return Err(ApiError::bad(
            "min_plugin_version must be a valid SemVer string",
        ));
    }
    if body.min_schema_version == 0 {
        return Err(ApiError::bad("min_schema_version must be >= 1"));
    }
    Ok((ns, ver, body.min_schema_version))
}

async fn admin_plugins_list(
    State(st): State<AppState>,
    headers: HeaderMap,
) -> Result<Json<Vec<PluginRequirement>>, ApiError> {
    require_admin(&st, &headers)?;
    Ok(Json(st.store.list_plugin_requirements(TEAM_SPACE)?))
}

async fn admin_plugin_lock(
    State(st): State<AppState>,
    headers: HeaderMap,
    Path(plugin_id): Path<String>,
    Json(body): Json<SetPluginRequirementReq>,
) -> Result<Json<PluginRequirement>, ApiError> {
    require_admin(&st, &headers)?;
    let (ns, ver, min_schema) = validate_plugin_lock_req(&plugin_id, &body)?;
    let req = st
        .store
        .set_plugin_requirement(TEAM_SPACE, &plugin_id, ver, min_schema, ADMIN_ID)??;
    notify_team(
        &st,
        0,
        &ns,
        "requirement",
        &plugin_id,
        "plugin-locked",
        |g| allows(g, Action::See, &Target::namespace(&ns)),
    )
    .await;
    Ok(Json(req))
}

// ---- Identity, Permission & Live WebSocket ----

async fn me_get(
    State(st): State<AppState>,
    headers: HeaderMap,
) -> Result<Json<serde_json::Value>, ApiError> {
    let c = require_member(&st, &headers)?;
    let name = st
        .store
        .meta_get(crate::store::META_SERVER_NAME)?
        .unwrap_or_else(|| DEFAULT_SERVER_NAME.into());
    let personal_seq = st.store.space_seq(&c.mine())?;
    let team_seq = st.store.space_seq(TEAM_SPACE)?;
    let mut out = serde_json::json!({
        "member_id": c.member.id,
        "name": c.member.name,
        "admin": c.admin,
        "epoch": c.member.epoch,
        "server_id": &*st.server_id,
        "server_name": name,
        "public_key": st.key.public_b64(),
        "personal_seq": personal_seq,
        "team_seq": team_seq,
    });
    if c.admin
        && let Some(url) = &st.public_url
    {
        out["public_url"] = serde_json::Value::String((**url).to_owned());
    }
    Ok(Json(out))
}

async fn permission_get(
    State(st): State<AppState>,
    headers: HeaderMap,
) -> Result<Json<serde_json::Value>, ApiError> {
    let c = require_member(&st, &headers)?;
    let mut grants = c.grants;
    sort_grants(&mut grants);
    let perm = auth::permission_for(
        &c.member.id,
        &st.server_id,
        c.member.epoch,
        grants,
        PERMISSION_TTL_SECS,
    );
    let signed = st.key.sign(&perm)?;
    Ok(Json(serde_json::json!({
        "permission": signed,
        "epoch": perm.epoch,
        "expires_at": perm.exp,
    })))
}

async fn live_ws(
    State(st): State<AppState>,
    headers: HeaderMap,
    ws: WebSocketUpgrade,
) -> Result<Response, ApiError> {
    let c = require_member(&st, &headers)?;
    let member_id = c.member.id.clone();
    let rx = st.hub.subscribe(&member_id).await;
    let seat = st.hub.seat(&member_id, MAX_SOCKETS);
    Ok(ws
        .max_message_size(MAX_LIVE_IN)
        .max_frame_size(MAX_LIVE_IN)
        .on_upgrade(move |socket| serve_live_socket(socket, rx, seat)))
}

async fn serve_live_socket(mut socket: WebSocket, mut rx: broadcast::Receiver<Event>, seat: Seat) {
    loop {
        tokio::select! {
            _ = seat.closed.notified() => {
                let _ = socket.close().await;
                break;
            }
            ev = rx.recv() => {
                match ev {
                    Ok(event) => {
                        let terminal = matches!(event, Event::Revoked | Event::TokenReplaced);
                        if let Ok(text) = serde_json::to_string(&event)
                            && socket.send(Message::Text(text)).await.is_err()
                        {
                            break;
                        }
                        if terminal {
                            let _ = socket.close().await;
                            break;
                        }
                    }
                    Err(broadcast::error::RecvError::Lagged(_)) => continue,
                    Err(broadcast::error::RecvError::Closed) => break,
                }
            }
            incoming = socket.recv() => {
                match incoming {
                    Some(Ok(Message::Ping(p))) => {
                        if socket.send(Message::Pong(p)).await.is_err() {
                            break;
                        }
                    }
                    Some(Ok(Message::Pong(_))) => {}
                    Some(Ok(Message::Close(_))) | None | Some(Err(_)) => break,
                    Some(Ok(_)) => {}
                }
            }
        }
    }
}

// ---- Records, Batch, & Changefeed DTOs ----

#[derive(Deserialize, Default)]
struct RecordListQuery {
    workspace_id: Option<String>,
    folder_id: Option<String>,
    ids: Option<String>,
}

#[derive(Deserialize, Default)]
struct ChangesQuery {
    #[serde(default)]
    since: u64,
    namespace: Option<String>,
    #[serde(default = "default_changes_limit")]
    limit: usize,
}

fn default_changes_limit() -> usize {
    500
}

#[derive(Serialize)]
struct ChangesRes {
    head_seq: u64,
    changes: Vec<ChangeEntry>,
}

#[derive(Deserialize)]
struct RecordWriteReq {
    #[serde(default)]
    name: String,
    data: String,
    summary: Option<RecordSummary>,
    base_revision: Option<u64>,
    created_at: Option<i64>,
}

#[derive(Serialize)]
struct RecordWithData {
    #[serde(flatten)]
    record: ListedRecord,
    data: String,
}

#[derive(Deserialize)]
struct BatchGetReq {
    ids: Vec<String>,
}

#[derive(Deserialize)]
struct BatchPutItem {
    id: String,
    #[serde(default)]
    name: String,
    data: String,
    summary: Option<RecordSummary>,
    base_revision: Option<u64>,
    created_at: Option<i64>,
}

#[derive(Deserialize)]
struct BatchPutReq {
    items: Vec<BatchPutItem>,
}

#[derive(Serialize)]
struct BatchPutItemOutcome {
    id: String,
    ok: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    meta: Option<RecordMeta>,
    #[serde(skip_serializing_if = "Option::is_none")]
    code: Option<&'static str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    current_revision: Option<u64>,
}

#[derive(Deserialize, Default)]
struct BaseRevisionQuery {
    base_revision: Option<u64>,
}

#[derive(Deserialize, Default)]
struct MoveReq {
    workspace_id: Option<String>,
    folder_id: Option<String>,
}

#[derive(Deserialize)]
#[serde(tag = "op", rename_all = "snake_case")]
enum BundleOpReq {
    Put {
        namespace: String,
        collection: String,
        id: String,
        #[serde(default)]
        name: String,
        data: String,
        summary: Option<RecordSummary>,
        base_revision: Option<u64>,
        created_at: Option<i64>,
    },
    Delete {
        namespace: String,
        collection: String,
        id: String,
        base_revision: Option<u64>,
    },
}

#[derive(Deserialize)]
struct BundleApplyReq {
    ops: Vec<BundleOpReq>,
}

#[derive(Serialize)]
struct BundleApplyRes {
    applied: Vec<BundleAppliedItem>,
}

#[derive(Deserialize, Clone, Copy, Default)]
#[serde(rename_all = "snake_case")]
enum TransferModeReq {
    #[default]
    Move,
    Copy,
}

impl From<TransferModeReq> for TransferMode {
    fn from(m: TransferModeReq) -> Self {
        match m {
            TransferModeReq::Move => TransferMode::Move,
            TransferModeReq::Copy => TransferMode::Copy,
        }
    }
}

#[derive(Deserialize)]
struct TransferBundleItemReq {
    namespace: String,
    collection: String,
    id: String,
    target_id: Option<String>,
    workspace_id: Option<String>,
    folder_id: Option<String>,
}

#[derive(Deserialize)]
struct TransferBundleReq {
    #[serde(default)]
    mode: TransferModeReq,
    items: Vec<TransferBundleItemReq>,
}

#[derive(Serialize)]
struct TransferredItemRes {
    source_id: String,
    meta: RecordMeta,
}

#[derive(Serialize)]
struct TransferBundleRes {
    items: Vec<TransferredItemRes>,
}

enum DecodedBundleOp<'a> {
    Put {
        namespace: &'a str,
        collection: &'a str,
        id: &'a str,
        name: &'a str,
        data: Vec<u8>,
        summary: Option<&'a RecordSummary>,
        base_revision: Option<u64>,
        created_at: Option<i64>,
    },
    Delete {
        namespace: &'a str,
        collection: &'a str,
        id: &'a str,
        base_revision: Option<u64>,
    },
}

fn validate_bundle_ops<'a>(raw: &'a [BundleOpReq]) -> Result<Vec<DecodedBundleOp<'a>>, ApiError> {
    if raw.len() > MAX_BUNDLE_OPS {
        return Err(ApiError::bad("bundle accepts at most 500 operations"));
    }
    let mut out = Vec::with_capacity(raw.len());
    for op in raw {
        match op {
            BundleOpReq::Put {
                namespace,
                collection,
                id,
                name,
                data,
                summary,
                base_revision,
                created_at,
            } => {
                let ns = ns_arg(namespace)?;
                let col = col_arg(collection)?;
                let rec_id = id_arg(id)?;
                let trimmed = label_arg(name.trim())?;
                if let Some(sum) = summary
                    && let Some(problem) = sum.problem()
                {
                    return Err(ApiError::bad(problem));
                }
                let bytes = decode_b64(data)?;
                out.push(DecodedBundleOp::Put {
                    namespace: ns,
                    collection: col,
                    id: rec_id,
                    name: trimmed,
                    data: bytes,
                    summary: summary.as_ref(),
                    base_revision: *base_revision,
                    created_at: *created_at,
                });
            }
            BundleOpReq::Delete {
                namespace,
                collection,
                id,
                base_revision,
            } => {
                out.push(DecodedBundleOp::Delete {
                    namespace: ns_arg(namespace)?,
                    collection: col_arg(collection)?,
                    id: id_arg(id)?,
                    base_revision: *base_revision,
                });
            }
        }
    }
    Ok(out)
}

fn as_store_bundle_ops<'a>(decoded: &'a [DecodedBundleOp<'a>]) -> Vec<BundleOp<'a>> {
    decoded
        .iter()
        .map(|op| match op {
            DecodedBundleOp::Put {
                namespace,
                collection,
                id,
                name,
                data,
                summary,
                base_revision,
                created_at,
            } => BundleOp::Put {
                namespace,
                collection,
                id,
                fields: RecordWriteFields {
                    name,
                    data,
                    summary: *summary,
                    created_at: *created_at,
                },
                base_revision: *base_revision,
            },
            DecodedBundleOp::Delete {
                namespace,
                collection,
                id,
                base_revision,
            } => BundleOp::Delete {
                namespace,
                collection,
                id,
                base_revision: *base_revision,
            },
        })
        .collect()
}

fn validate_transfer_specs<'a>(
    items: &'a [TransferBundleItemReq],
) -> Result<Vec<TransferSpec<'a>>, ApiError> {
    if items.len() > MAX_BUNDLE_OPS {
        return Err(ApiError::bad("transfer bundle accepts at most 500 items"));
    }
    let mut specs = Vec::with_capacity(items.len());
    for item in items {
        let ns = ns_arg(&item.namespace)?;
        let col = col_arg(&item.collection)?;
        let id = id_arg(&item.id)?;
        let target_id = item
            .target_id
            .as_deref()
            .filter(|s| !s.is_empty())
            .map(id_arg)
            .transpose()?;
        let ws = item
            .workspace_id
            .as_deref()
            .filter(|s| !s.is_empty())
            .map(id_arg)
            .transpose()?;
        let fl = item
            .folder_id
            .as_deref()
            .filter(|s| !s.is_empty())
            .map(id_arg)
            .transpose()?;
        specs.push(TransferSpec {
            namespace: ns,
            collection: col,
            id,
            target_id,
            workspace_override: ws,
            folder_override: fl,
        });
    }
    Ok(specs)
}

fn parse_ids_csv(raw: Option<&str>) -> Result<Option<Vec<String>>, ApiError> {
    let Some(raw) = raw.map(str::trim).filter(|s| !s.is_empty()) else {
        return Ok(None);
    };
    let ids: Vec<String> = raw
        .split(',')
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_owned)
        .collect();
    if ids.len() > MAX_IDS {
        return Err(ApiError::bad("at most 500 IDs per query"));
    }
    for id in &ids {
        id_arg(id)?;
    }
    Ok(Some(ids))
}

fn validate_write_req(body: &RecordWriteReq) -> Result<(&str, Vec<u8>), ApiError> {
    let name = label_arg(body.name.trim())?;
    if let Some(sum) = &body.summary
        && let Some(problem) = sum.problem()
    {
        return Err(ApiError::bad(problem));
    }
    let data = decode_b64(&body.data)?;
    Ok((name, data))
}

fn status_for_rev(rev: u64) -> StatusCode {
    if rev == 1 {
        StatusCode::CREATED
    } else {
        StatusCode::OK
    }
}

// ---- Personal Space (`/me/*`) handlers ----

async fn my_namespaces(
    State(st): State<AppState>,
    headers: HeaderMap,
) -> Result<Json<Vec<NamespaceStat>>, ApiError> {
    let c = require_member(&st, &headers)?;
    Ok(Json(st.store.namespace_stats(&c.mine())?))
}

async fn my_plugins_list(
    State(st): State<AppState>,
    headers: HeaderMap,
) -> Result<Json<Vec<PluginRequirement>>, ApiError> {
    let c = require_member(&st, &headers)?;
    Ok(Json(st.store.list_plugin_requirements(&c.mine())?))
}

async fn my_plugin_lock(
    State(st): State<AppState>,
    headers: HeaderMap,
    Path(plugin_id): Path<String>,
    Json(body): Json<SetPluginRequirementReq>,
) -> Result<Json<PluginRequirement>, ApiError> {
    let c = require_member(&st, &headers)?;
    let (ns, ver, min_schema) = validate_plugin_lock_req(&plugin_id, &body)?;
    let req =
        st.store
            .set_plugin_requirement(&c.mine(), &plugin_id, ver, min_schema, &c.member.id)??;
    notify_personal(
        &st,
        &c.member.id,
        0,
        &ns,
        "requirement",
        &plugin_id,
        "plugin-locked",
    )
    .await;
    Ok(Json(req))
}

async fn my_bundle_apply(
    State(st): State<AppState>,
    headers: HeaderMap,
    Json(body): Json<BundleApplyReq>,
) -> Result<Json<BundleApplyRes>, ApiError> {
    let c = require_member(&st, &headers)?;
    let decoded = validate_bundle_ops(&body.ops)?;
    let ops = as_store_bundle_ops(&decoded);
    let has_delete = ops.iter().any(|o| matches!(o, BundleOp::Delete { .. }));
    let applied = st.store.apply_bundle(
        &c.mine(),
        &ops,
        c.writer(),
        |s, _, _, _, _, _| still_active(s),
        |s, _, _, _, _, _| still_active(s),
    )??;
    if has_delete {
        spawn_gc(&st.store);
    }
    if let Some(last) = applied.last() {
        let (seq, ns, col, id) = match last {
            BundleAppliedItem::Put { meta, .. } => {
                (meta.seq, &meta.namespace, &meta.collection, &meta.id)
            }
            BundleAppliedItem::Delete {
                seq,
                namespace,
                collection,
                id,
                ..
            } => (*seq, namespace, collection, id),
        };
        notify_personal(&st, &c.member.id, seq, ns, col, id, "bundle").await;
    }
    audit_bundle(&c, &c.mine(), &applied);
    Ok(Json(BundleApplyRes { applied }))
}

async fn my_bundle_to_team(
    State(st): State<AppState>,
    headers: HeaderMap,
    Json(body): Json<TransferBundleReq>,
) -> Result<Json<TransferBundleRes>, ApiError> {
    let c = require_member(&st, &headers)?;
    let specs = validate_transfer_specs(&body.items)?;
    let mode: TransferMode = body.mode.into();
    let r = st.store.transfer_bundle(
        &specs,
        &c.mine(),
        TEAM_SPACE,
        mode,
        c.writer(),
        |s, spec, _, dest_sum| {
            let g = live_grants(s)?;
            if allows(
                g,
                Action::Create,
                &container_for(spec.namespace, spec.collection, dest_sum),
            ) {
                Ok(())
            } else {
                Err(Refusal::Forbidden)
            }
        },
    )?;
    let transferred = match r {
        Ok(rows) => rows,
        Err(Refusal::BundleItemFailed {
            index,
            namespace,
            collection,
            id,
            refusal,
        }) => {
            let may_create = c.may(Action::Create, &Target::collection(&namespace, &collection));
            let inner = map_team_refusal(&c, *refusal, may_create);
            return Err(ApiError {
                status: inner.status,
                message: "atomic bundle aborted and rolled back due to item failure",
                code: code::BUNDLE_FAILED,
                conflict: Some(Box::new(ConflictDetail::BundleFailure {
                    index,
                    namespace,
                    collection,
                    id,
                    item_code: inner.code,
                    item_message: inner.message,
                })),
            });
        }
        Err(other) => return Err(other.into()),
    };

    if mode == TransferMode::Move
        && let Some(last) = transferred.last()
        && let Some(from_seq) = last.from_seq
    {
        notify_personal(
            &st,
            &c.member.id,
            from_seq,
            &last.meta.namespace,
            &last.meta.collection,
            &last.source_id,
            "bundle-delete",
        )
        .await;
    }
    for item in &transferred {
        notify_team(
            &st,
            item.meta.seq,
            &item.meta.namespace,
            &item.meta.collection,
            &item.meta.id,
            "upsert",
            |g| {
                allows(
                    g,
                    Action::See,
                    &target_for(
                        &item.meta.namespace,
                        &item.meta.collection,
                        &item.meta.id,
                        &item.dest_summary,
                    ),
                )
            },
        )
        .await;
    }
    let items = transferred
        .into_iter()
        .map(|t| TransferredItemRes {
            source_id: t.source_id,
            meta: t.meta,
        })
        .collect();
    Ok(Json(TransferBundleRes { items }))
}

async fn my_changes(
    State(st): State<AppState>,
    headers: HeaderMap,
    Query(q): Query<ChangesQuery>,
) -> Result<Json<ChangesRes>, ApiError> {
    let c = require_member(&st, &headers)?;
    let ns = q.namespace.as_deref().map(ns_arg).transpose()?;
    let (head_seq, changes) = st.store.changes_since(&c.mine(), q.since, ns, q.limit)?;
    Ok(Json(ChangesRes { head_seq, changes }))
}

async fn my_reset(
    State(st): State<AppState>,
    headers: HeaderMap,
) -> Result<Json<serde_json::Value>, ApiError> {
    let c = require_member(&st, &headers)?;
    let seq = st.store.reset_personal_space(&c.member.id)?;
    spawn_gc(&st.store);
    notify_personal(&st, &c.member.id, seq, "sync", "space", "reset", "reset").await;
    Ok(Json(serde_json::json!({ "seq": seq })))
}

async fn my_records_list(
    State(st): State<AppState>,
    headers: HeaderMap,
    Path((namespace, collection)): Path<(String, String)>,
    Query(q): Query<RecordListQuery>,
) -> Result<Json<Vec<ListedRecord>>, ApiError> {
    let c = require_member(&st, &headers)?;
    ns_arg(&namespace)?;
    col_arg(&collection)?;
    let ids = parse_ids_csv(q.ids.as_deref())?;
    let rows = st.store.list_records(
        &c.mine(),
        &namespace,
        &collection,
        &ListFilter {
            workspace_id: q.workspace_id.as_deref(),
            folder_id: q.folder_id.as_deref(),
            ids: ids.as_deref(),
        },
    )?;
    Ok(Json(rows))
}

async fn my_records_batch_get(
    State(st): State<AppState>,
    headers: HeaderMap,
    Path((namespace, collection)): Path<(String, String)>,
    Json(body): Json<BatchGetReq>,
) -> Result<Json<Vec<RecordWithData>>, ApiError> {
    let c = require_member(&st, &headers)?;
    ns_arg(&namespace)?;
    col_arg(&collection)?;
    if body.ids.len() > MAX_IDS {
        return Err(ApiError::bad("batch-get accepts at most 500 IDs"));
    }
    for id in &body.ids {
        id_arg(id)?;
    }
    let rows = st
        .store
        .batch_get_records(&c.mine(), &namespace, &collection, &body.ids)?
        .into_iter()
        .map(|(record, data)| RecordWithData {
            record,
            data: STANDARD.encode(data),
        })
        .collect();
    Ok(Json(rows))
}

async fn my_records_batch_put(
    State(st): State<AppState>,
    headers: HeaderMap,
    Path((namespace, collection)): Path<(String, String)>,
    Json(body): Json<BatchPutReq>,
) -> Result<Json<Vec<BatchPutItemOutcome>>, ApiError> {
    let c = require_member(&st, &headers)?;
    ns_arg(&namespace)?;
    col_arg(&collection)?;
    if body.items.len() > MAX_BATCH_PUT {
        return Err(ApiError::bad("batch-put accepts at most 200 items"));
    }
    let space = c.mine();
    let mut outcomes = Vec::with_capacity(body.items.len());
    let mut last_written: Option<(u64, String)> = None;

    for item in &body.items {
        id_arg(&item.id)?;
        let name = label_arg(item.name.trim())?;
        if let Some(sum) = &item.summary
            && let Some(problem) = sum.problem()
        {
            return Err(ApiError::bad(problem));
        }
        let data = decode_b64(&item.data)?;
        let fields = RecordWriteFields {
            name,
            data: &data,
            summary: item.summary.as_ref(),
            created_at: item.created_at,
        };
        match st.store.put_record(
            &space,
            &namespace,
            &collection,
            &item.id,
            &fields,
            c.writer(),
            item.base_revision,
            |s, _, _| still_active(s),
        )? {
            Ok((meta, _)) => {
                last_written = Some((meta.seq, item.id.clone()));
                outcomes.push(BatchPutItemOutcome {
                    id: item.id.clone(),
                    ok: true,
                    meta: Some(meta),
                    code: None,
                    current_revision: None,
                });
            }
            Err(Refusal::Stale { current }) => {
                outcomes.push(BatchPutItemOutcome {
                    id: item.id.clone(),
                    ok: false,
                    meta: None,
                    code: Some(code::STALE),
                    current_revision: Some(current),
                });
            }
            Err(Refusal::Leased(_)) => {
                outcomes.push(BatchPutItemOutcome {
                    id: item.id.clone(),
                    ok: false,
                    meta: None,
                    code: Some(code::LEASED),
                    current_revision: None,
                });
            }
            Err(other) => return Err(other.into()),
        }
    }
    if let Some((seq, id)) = last_written {
        notify_personal(
            &st,
            &c.member.id,
            seq,
            &namespace,
            &collection,
            &id,
            "batch-upsert",
        )
        .await;
    }
    Ok(Json(outcomes))
}

async fn my_record_get(
    State(st): State<AppState>,
    headers: HeaderMap,
    Path((namespace, collection, id)): Path<(String, String, String)>,
) -> Result<Json<RecordWithData>, ApiError> {
    let c = require_member(&st, &headers)?;
    ns_arg(&namespace)?;
    col_arg(&collection)?;
    id_arg(&id)?;
    let (record, data) = st
        .store
        .get_record(&c.mine(), &namespace, &collection, &id)?
        .ok_or_else(ApiError::missing)?;
    Ok(Json(RecordWithData {
        record,
        data: STANDARD.encode(data),
    }))
}

async fn my_record_put(
    State(st): State<AppState>,
    headers: HeaderMap,
    Path((namespace, collection, id)): Path<(String, String, String)>,
    Json(body): Json<RecordWriteReq>,
) -> Result<(StatusCode, Json<RecordMeta>), ApiError> {
    let c = require_member(&st, &headers)?;
    ns_arg(&namespace)?;
    col_arg(&collection)?;
    id_arg(&id)?;
    let (name, data) = validate_write_req(&body)?;
    let fields = RecordWriteFields {
        name,
        data: &data,
        summary: body.summary.as_ref(),
        created_at: body.created_at,
    };
    let (meta, _) = st.store.put_record(
        &c.mine(),
        &namespace,
        &collection,
        &id,
        &fields,
        c.writer(),
        body.base_revision,
        |s, _, _| still_active(s),
    )??;
    notify_personal(
        &st,
        &c.member.id,
        meta.seq,
        &namespace,
        &collection,
        &id,
        "upsert",
    )
    .await;
    Ok((status_for_rev(meta.revision), Json(meta)))
}

async fn my_record_delete(
    State(st): State<AppState>,
    headers: HeaderMap,
    Path((namespace, collection, id)): Path<(String, String, String)>,
    Query(q): Query<BaseRevisionQuery>,
) -> Result<StatusCode, ApiError> {
    let c = require_member(&st, &headers)?;
    ns_arg(&namespace)?;
    col_arg(&collection)?;
    id_arg(&id)?;
    let (seq, _) = st.store.delete_record(
        &c.mine(),
        &namespace,
        &collection,
        &id,
        c.writer(),
        q.base_revision,
        |s, _, _| still_active(s),
    )??;
    spawn_gc(&st.store);
    notify_personal(
        &st,
        &c.member.id,
        seq,
        &namespace,
        &collection,
        &id,
        "delete",
    )
    .await;
    Ok(StatusCode::NO_CONTENT)
}

async fn my_record_to_team(
    State(st): State<AppState>,
    headers: HeaderMap,
    Path((namespace, collection, id)): Path<(String, String, String)>,
    Json(body): Json<MoveReq>,
) -> Result<Json<RecordMeta>, ApiError> {
    let c = require_member(&st, &headers)?;
    ns_arg(&namespace)?;
    col_arg(&collection)?;
    id_arg(&id)?;
    if let Some(ws) = body.workspace_id.as_deref().filter(|s| !s.is_empty()) {
        id_arg(ws)?;
    }
    if let Some(fl) = body.folder_id.as_deref().filter(|s| !s.is_empty()) {
        id_arg(fl)?;
    }
    let ns_ref = namespace.as_str();
    let col_ref = collection.as_str();
    let r = st.store.move_record(
        ns_ref,
        col_ref,
        &id,
        &c.mine(),
        TEAM_SPACE,
        body.workspace_id.as_deref(),
        body.folder_id.as_deref(),
        c.writer(),
        |s, _, dest_sum| {
            let g = live_grants(s)?;
            if allows(g, Action::Create, &container_for(ns_ref, col_ref, dest_sum)) {
                Ok(())
            } else {
                Err(Refusal::Forbidden)
            }
        },
    )?;
    let (meta, summary, from_seq) = r.map_err(|e| {
        map_team_refusal(
            &c,
            e,
            c.may(Action::Create, &Target::collection(&namespace, &collection)),
        )
    })?;
    notify_personal(
        &st,
        &c.member.id,
        from_seq,
        &namespace,
        &collection,
        &id,
        "delete",
    )
    .await;
    notify_team(&st, meta.seq, &namespace, &collection, &id, "upsert", |g| {
        allows(
            g,
            Action::See,
            &target_for(&namespace, &collection, &id, &summary),
        )
    })
    .await;
    Ok(Json(meta))
}

// ---- Team Space (`/*`) handlers ----

async fn team_namespaces(
    State(st): State<AppState>,
    headers: HeaderMap,
) -> Result<Json<Vec<NamespaceStat>>, ApiError> {
    let c = require_member(&st, &headers)?;
    let stats = st
        .store
        .namespace_stats(TEAM_SPACE)?
        .into_iter()
        .filter(|s| {
            c.may(
                Action::See,
                &Target::collection(&s.namespace, &s.collection),
            ) || c.may(Action::See, &Target::namespace(&s.namespace))
                || c.grants.iter().any(|g| g.allow && g.action == Action::See)
        })
        .collect();
    Ok(Json(stats))
}

async fn team_plugins_list(
    State(st): State<AppState>,
    headers: HeaderMap,
) -> Result<Json<Vec<PluginRequirement>>, ApiError> {
    let c = require_member(&st, &headers)?;
    let reqs = st
        .store
        .list_plugin_requirements(TEAM_SPACE)?
        .into_iter()
        .filter(|req| {
            if c.admin {
                return true;
            }
            let Some(ns) = plugin_namespace(&req.plugin_id) else {
                return false;
            };
            c.may(Action::See, &Target::namespace(&ns))
                || c.grants.iter().any(|g| {
                    g.allow
                        && g.action == Action::See
                        && match &g.scope {
                            crate::model::Scope::Collection { namespace, .. }
                            | crate::model::Scope::Record { namespace, .. } => namespace == &ns,
                            _ => false,
                        }
                })
        })
        .collect();
    Ok(Json(reqs))
}

async fn team_bundle_apply(
    State(st): State<AppState>,
    headers: HeaderMap,
    Json(body): Json<BundleApplyReq>,
) -> Result<Json<BundleApplyRes>, ApiError> {
    let c = require_member(&st, &headers)?;
    let decoded = validate_bundle_ops(&body.ops)?;
    let ops = as_store_bundle_ops(&decoded);
    let r = st.store.apply_bundle(
        TEAM_SPACE,
        &ops,
        c.writer(),
        authorize_team_put,
        |s, ns, col, id, _, sum| {
            see_then(
                live_grants(s)?,
                Action::Delete,
                &target_for(ns, col, id, sum),
            )
        },
    )?;

    let applied = match r {
        Ok(rows) => rows,
        Err(Refusal::BundleItemFailed {
            index,
            namespace,
            collection,
            id,
            refusal,
        }) => {
            let inner = match ops.get(index) {
                Some(BundleOp::Put { fields, .. }) => {
                    let cand = fields.summary.cloned().unwrap_or_default();
                    let may_create = c.may(
                        Action::Create,
                        &container_for(&namespace, &collection, &cand),
                    );
                    map_team_refusal(&c, *refusal, may_create)
                }
                _ => (*refusal).into(),
            };
            return Err(ApiError {
                status: inner.status,
                message: "atomic bundle aborted and rolled back due to item failure",
                code: code::BUNDLE_FAILED,
                conflict: Some(Box::new(ConflictDetail::BundleFailure {
                    index,
                    namespace,
                    collection,
                    id,
                    item_code: inner.code,
                    item_message: inner.message,
                })),
            });
        }
        Err(other) => return Err(other.into()),
    };

    for item in &applied {
        match item {
            BundleAppliedItem::Put { meta, summary } => {
                notify_team(
                    &st,
                    meta.seq,
                    &meta.namespace,
                    &meta.collection,
                    &meta.id,
                    "upsert",
                    |g| {
                        allows(
                            g,
                            Action::See,
                            &target_for(&meta.namespace, &meta.collection, &meta.id, summary),
                        )
                    },
                )
                .await;
            }
            BundleAppliedItem::Delete {
                namespace,
                collection,
                id,
                seq,
                summary,
            } => {
                notify_team(&st, *seq, namespace, collection, id, "delete", |g| {
                    allows(
                        g,
                        Action::See,
                        &target_for(namespace, collection, id, summary),
                    )
                })
                .await;
            }
        }
    }
    audit_bundle(&c, TEAM_SPACE, &applied);
    Ok(Json(BundleApplyRes { applied }))
}

async fn team_bundle_to_me(
    State(st): State<AppState>,
    headers: HeaderMap,
    Json(body): Json<TransferBundleReq>,
) -> Result<Json<TransferBundleRes>, ApiError> {
    let c = require_member(&st, &headers)?;
    let specs = validate_transfer_specs(&body.items)?;
    let mode: TransferMode = body.mode.into();
    let transferred = st.store.transfer_bundle(
        &specs,
        TEAM_SPACE,
        &c.mine(),
        mode,
        c.writer(),
        |s, spec, _, sum| {
            see_then(
                live_grants(s)?,
                Action::TakeOut,
                &target_for(spec.namespace, spec.collection, spec.id, sum),
            )
        },
    )??;

    if mode == TransferMode::Move {
        for item in &transferred {
            if let Some(team_seq) = item.from_seq {
                notify_team(
                    &st,
                    team_seq,
                    &item.meta.namespace,
                    &item.meta.collection,
                    &item.source_id,
                    "delete",
                    |g| {
                        allows(
                            g,
                            Action::See,
                            &target_for(
                                &item.meta.namespace,
                                &item.meta.collection,
                                &item.source_id,
                                &item.prev_summary,
                            ),
                        )
                    },
                )
                .await;
            }
        }
    }
    if let Some(last) = transferred.last() {
        notify_personal(
            &st,
            &c.member.id,
            last.meta.seq,
            &last.meta.namespace,
            &last.meta.collection,
            &last.meta.id,
            "bundle-upsert",
        )
        .await;
    }
    let items = transferred
        .into_iter()
        .map(|t| TransferredItemRes {
            source_id: t.source_id,
            meta: t.meta,
        })
        .collect();
    Ok(Json(TransferBundleRes { items }))
}

async fn team_changes(
    State(st): State<AppState>,
    headers: HeaderMap,
    Query(q): Query<ChangesQuery>,
) -> Result<Json<ChangesRes>, ApiError> {
    let c = require_member(&st, &headers)?;
    let ns = q.namespace.as_deref().map(ns_arg).transpose()?;
    let (head_seq, raw_changes) = st.store.changes_since(TEAM_SPACE, q.since, ns, q.limit)?;
    let visible = raw_changes
        .into_iter()
        .filter(|ch| match &ch.summary {
            Some(sum) => c.may(
                Action::See,
                &target_for(&ch.namespace, &ch.collection, &ch.id, sum),
            ),
            None => c.may(
                Action::See,
                &Target::collection(&ch.namespace, &ch.collection),
            ),
        })
        .collect();
    Ok(Json(ChangesRes {
        head_seq,
        changes: visible,
    }))
}

async fn team_records_list(
    State(st): State<AppState>,
    headers: HeaderMap,
    Path((namespace, collection)): Path<(String, String)>,
    Query(q): Query<RecordListQuery>,
) -> Result<Json<Vec<ListedRecord>>, ApiError> {
    let c = require_member(&st, &headers)?;
    ns_arg(&namespace)?;
    col_arg(&collection)?;
    let ids = parse_ids_csv(q.ids.as_deref())?;
    let rows = st
        .store
        .list_records(
            TEAM_SPACE,
            &namespace,
            &collection,
            &ListFilter {
                workspace_id: q.workspace_id.as_deref(),
                folder_id: q.folder_id.as_deref(),
                ids: ids.as_deref(),
            },
        )?
        .into_iter()
        .filter(|r| {
            c.may(
                Action::See,
                &target_for(&namespace, &collection, &r.meta.id, &r.summary),
            )
        })
        .collect();
    Ok(Json(rows))
}

async fn team_records_batch_get(
    State(st): State<AppState>,
    headers: HeaderMap,
    Path((namespace, collection)): Path<(String, String)>,
    Json(body): Json<BatchGetReq>,
) -> Result<Json<Vec<RecordWithData>>, ApiError> {
    let c = require_member(&st, &headers)?;
    ns_arg(&namespace)?;
    col_arg(&collection)?;
    if body.ids.len() > MAX_IDS {
        return Err(ApiError::bad("batch-get accepts at most 500 IDs"));
    }
    for id in &body.ids {
        id_arg(id)?;
    }
    let is_profile = namespace == "core" && collection == core_collections::PROFILES;
    let rows = st
        .store
        .batch_get_records(TEAM_SPACE, &namespace, &collection, &body.ids)?
        .into_iter()
        .filter(|(r, _)| {
            let t = target_for(&namespace, &collection, &r.meta.id, &r.summary);
            may_read_payload(&c.grants, &t, is_profile)
        })
        .map(|(record, data)| RecordWithData {
            record,
            data: STANDARD.encode(data),
        })
        .collect();
    Ok(Json(rows))
}

async fn team_records_batch_put(
    State(st): State<AppState>,
    headers: HeaderMap,
    Path((namespace, collection)): Path<(String, String)>,
    Json(body): Json<BatchPutReq>,
) -> Result<Json<Vec<BatchPutItemOutcome>>, ApiError> {
    let c = require_member(&st, &headers)?;
    ns_arg(&namespace)?;
    col_arg(&collection)?;
    if body.items.len() > MAX_BATCH_PUT {
        return Err(ApiError::bad("batch-put accepts at most 200 items"));
    }
    let ns_ref = namespace.as_str();
    let col_ref = collection.as_str();
    let mut outcomes = Vec::with_capacity(body.items.len());

    for item in &body.items {
        id_arg(&item.id)?;
        let name = label_arg(item.name.trim())?;
        if let Some(sum) = &item.summary
            && let Some(problem) = sum.problem()
        {
            return Err(ApiError::bad(problem));
        }
        let data = decode_b64(&item.data)?;
        let fields = RecordWriteFields {
            name,
            data: &data,
            summary: item.summary.as_ref(),
            created_at: item.created_at,
        };
        let cand_sum = item.summary.clone().unwrap_or_default();
        let may_create = c.may(Action::Create, &container_for(ns_ref, col_ref, &cand_sum));
        let id_ref = item.id.as_str();
        match st.store.put_record(
            TEAM_SPACE,
            ns_ref,
            col_ref,
            id_ref,
            &fields,
            c.writer(),
            item.base_revision,
            |s, existing, next_sum| {
                authorize_team_put(s, ns_ref, col_ref, id_ref, existing, next_sum)
            },
        )? {
            Ok((meta, summary)) => {
                notify_team(
                    &st,
                    meta.seq,
                    &namespace,
                    &collection,
                    &item.id,
                    "upsert",
                    |g| {
                        allows(
                            g,
                            Action::See,
                            &target_for(&namespace, &collection, &item.id, &summary),
                        )
                    },
                )
                .await;
                outcomes.push(BatchPutItemOutcome {
                    id: item.id.clone(),
                    ok: true,
                    meta: Some(meta),
                    code: None,
                    current_revision: None,
                });
            }
            Err(Refusal::Stale { current }) => {
                outcomes.push(BatchPutItemOutcome {
                    id: item.id.clone(),
                    ok: false,
                    meta: None,
                    code: Some(code::STALE),
                    current_revision: Some(current),
                });
            }
            Err(Refusal::Leased(_)) => {
                outcomes.push(BatchPutItemOutcome {
                    id: item.id.clone(),
                    ok: false,
                    meta: None,
                    code: Some(code::LEASED),
                    current_revision: None,
                });
            }
            Err(other) => {
                let err = map_team_refusal(&c, other, may_create);
                outcomes.push(BatchPutItemOutcome {
                    id: item.id.clone(),
                    ok: false,
                    meta: None,
                    code: Some(err.code),
                    current_revision: None,
                });
            }
        }
    }
    Ok(Json(outcomes))
}

async fn team_record_get(
    State(st): State<AppState>,
    headers: HeaderMap,
    Path((namespace, collection, id)): Path<(String, String, String)>,
) -> Result<Json<RecordWithData>, ApiError> {
    let c = require_member(&st, &headers)?;
    ns_arg(&namespace)?;
    col_arg(&collection)?;
    id_arg(&id)?;
    let (record, data) = st
        .store
        .get_record(TEAM_SPACE, &namespace, &collection, &id)?
        .ok_or_else(ApiError::missing)?;
    let t = target_for(&namespace, &collection, &id, &record.summary);
    if !c.may(Action::See, &t) {
        return Err(ApiError::missing());
    }
    let is_profile = namespace == "core" && collection == core_collections::PROFILES;
    if !may_read_payload(&c.grants, &t, is_profile) {
        return Err(ApiError::forbidden());
    }
    Ok(Json(RecordWithData {
        record,
        data: STANDARD.encode(data),
    }))
}

async fn team_record_put(
    State(st): State<AppState>,
    headers: HeaderMap,
    Path((namespace, collection, id)): Path<(String, String, String)>,
    Json(body): Json<RecordWriteReq>,
) -> Result<(StatusCode, Json<RecordMeta>), ApiError> {
    let c = require_member(&st, &headers)?;
    ns_arg(&namespace)?;
    col_arg(&collection)?;
    id_arg(&id)?;
    let (name, data) = validate_write_req(&body)?;
    let fields = RecordWriteFields {
        name,
        data: &data,
        summary: body.summary.as_ref(),
        created_at: body.created_at,
    };
    let candidate_sum = body.summary.clone().unwrap_or_default();
    let may_create = c.may(
        Action::Create,
        &container_for(&namespace, &collection, &candidate_sum),
    );
    let ns_ref = namespace.as_str();
    let col_ref = collection.as_str();
    let id_ref = id.as_str();
    let r = st.store.put_record(
        TEAM_SPACE,
        ns_ref,
        col_ref,
        id_ref,
        &fields,
        c.writer(),
        body.base_revision,
        |s, existing, next_sum| authorize_team_put(s, ns_ref, col_ref, id_ref, existing, next_sum),
    )?;
    let (meta, summary) = r.map_err(|e| map_team_refusal(&c, e, may_create))?;
    notify_team(&st, meta.seq, &namespace, &collection, &id, "upsert", |g| {
        allows(
            g,
            Action::See,
            &target_for(&namespace, &collection, &id, &summary),
        )
    })
    .await;
    Ok((status_for_rev(meta.revision), Json(meta)))
}

async fn team_record_delete(
    State(st): State<AppState>,
    headers: HeaderMap,
    Path((namespace, collection, id)): Path<(String, String, String)>,
    Query(q): Query<BaseRevisionQuery>,
) -> Result<StatusCode, ApiError> {
    let c = require_member(&st, &headers)?;
    ns_arg(&namespace)?;
    col_arg(&collection)?;
    id_arg(&id)?;
    let ns_ref = namespace.as_str();
    let col_ref = collection.as_str();
    let id_ref = id.as_str();
    let (seq, summary) = st.store.delete_record(
        TEAM_SPACE,
        ns_ref,
        col_ref,
        id_ref,
        c.writer(),
        q.base_revision,
        |s, _, sum| {
            see_then(
                live_grants(s)?,
                Action::Delete,
                &target_for(ns_ref, col_ref, id_ref, sum),
            )
        },
    )??;
    notify_team(&st, seq, &namespace, &collection, &id, "delete", |g| {
        allows(
            g,
            Action::See,
            &target_for(&namespace, &collection, &id, &summary),
        )
    })
    .await;
    Ok(StatusCode::NO_CONTENT)
}

async fn team_record_to_me(
    State(st): State<AppState>,
    headers: HeaderMap,
    Path((namespace, collection, id)): Path<(String, String, String)>,
) -> Result<Json<RecordMeta>, ApiError> {
    let c = require_member(&st, &headers)?;
    ns_arg(&namespace)?;
    col_arg(&collection)?;
    id_arg(&id)?;
    let ns_ref = namespace.as_str();
    let col_ref = collection.as_str();
    let id_ref = id.as_str();
    let (meta, prev_summary, team_seq) = st.store.move_record(
        ns_ref,
        col_ref,
        id_ref,
        TEAM_SPACE,
        &c.mine(),
        None,
        None,
        c.writer(),
        |s, _, sum| {
            see_then(
                live_grants(s)?,
                Action::TakeOut,
                &target_for(ns_ref, col_ref, id_ref, sum),
            )
        },
    )??;
    notify_team(&st, team_seq, &namespace, &collection, &id, "delete", |g| {
        allows(
            g,
            Action::See,
            &target_for(&namespace, &collection, &id, &prev_summary),
        )
    })
    .await;
    notify_personal(
        &st,
        &c.member.id,
        meta.seq,
        &namespace,
        &collection,
        &id,
        "upsert",
    )
    .await;
    Ok(Json(meta))
}

// ---- Leases (`/me/leases/*` & `/leases/*`) ----

#[derive(Deserialize, Default)]
struct TakeoverQuery {
    #[serde(default)]
    takeover: bool,
}

async fn my_lease_take(
    State(st): State<AppState>,
    headers: HeaderMap,
    Path((namespace, collection, id)): Path<(String, String, String)>,
    Query(q): Query<TakeoverQuery>,
) -> Result<Json<Lease>, ApiError> {
    let c = require_member(&st, &headers)?;
    ns_arg(&namespace)?;
    col_arg(&collection)?;
    id_arg(&id)?;
    let device_id = c.device.id.as_deref().ok_or_else(ApiError::no_device)?;
    let (taken, _) = st.store.lease_take(
        &c.mine(),
        &namespace,
        &collection,
        &id,
        &c.member.id,
        device_id,
        &c.device.name,
        LEASE_TTL_SECS,
        q.takeover,
        |s, _, _| still_active(s),
    )??;
    if taken.fresh || q.takeover {
        notify_personal(&st, &c.member.id, 0, &namespace, &collection, &id, "lease").await;
    }
    Ok(Json(taken.lease))
}

async fn my_lease_release(
    State(st): State<AppState>,
    headers: HeaderMap,
    Path((namespace, collection, id)): Path<(String, String, String)>,
) -> Result<StatusCode, ApiError> {
    let c = require_member(&st, &headers)?;
    ns_arg(&namespace)?;
    col_arg(&collection)?;
    id_arg(&id)?;
    let device_id = c.device.id.as_deref().ok_or_else(ApiError::no_device)?;
    let space = c.mine();
    if st.store.lease_release(
        &space,
        &namespace,
        &collection,
        &id,
        &c.member.id,
        device_id,
    )? {
        notify_personal(&st, &c.member.id, 0, &namespace, &collection, &id, "lease").await;
        return Ok(StatusCode::NO_CONTENT);
    }
    if let Some(held) = st.store.lease_live(&space, &namespace, &collection, &id)? {
        return Err(Refusal::Leased(held).into());
    }
    Ok(StatusCode::NO_CONTENT)
}

async fn team_lease_take(
    State(st): State<AppState>,
    headers: HeaderMap,
    Path((namespace, collection, id)): Path<(String, String, String)>,
) -> Result<Json<Lease>, ApiError> {
    let c = require_member(&st, &headers)?;
    ns_arg(&namespace)?;
    col_arg(&collection)?;
    id_arg(&id)?;
    let (_, pre_sum) = st
        .store
        .record_summary_meta(TEAM_SPACE, &namespace, &collection, &id)?
        .ok_or_else(ApiError::missing)?;
    let pre_target = target_for(&namespace, &collection, &id, &pre_sum);
    if !c.may(Action::See, &pre_target) {
        return Err(ApiError::missing());
    }
    let device_id = c.device.id.as_deref().ok_or_else(ApiError::no_device)?;
    let ns_ref = namespace.as_str();
    let col_ref = collection.as_str();
    let id_ref = id.as_str();
    let (taken, summary) = st.store.lease_take(
        TEAM_SPACE,
        ns_ref,
        col_ref,
        id_ref,
        &c.member.id,
        device_id,
        &c.device.name,
        LEASE_TTL_SECS,
        false,
        |s, _, sum| {
            see_then(
                live_grants(s)?,
                Action::Start,
                &target_for(ns_ref, col_ref, id_ref, sum),
            )
        },
    )??;
    if taken.fresh {
        notify_team(&st, 0, &namespace, &collection, &id, "lease", |g| {
            allows(
                g,
                Action::See,
                &target_for(&namespace, &collection, &id, &summary),
            )
        })
        .await;
    }
    Ok(Json(taken.lease))
}

async fn team_lease_release(
    State(st): State<AppState>,
    headers: HeaderMap,
    Path((namespace, collection, id)): Path<(String, String, String)>,
) -> Result<StatusCode, ApiError> {
    let c = require_member(&st, &headers)?;
    ns_arg(&namespace)?;
    col_arg(&collection)?;
    id_arg(&id)?;
    let (_, sum) = st
        .store
        .record_summary_meta(TEAM_SPACE, &namespace, &collection, &id)?
        .ok_or_else(ApiError::missing)?;
    let hidden = !c.may(Action::See, &target_for(&namespace, &collection, &id, &sum));
    let Some(device_id) = c.device.id.as_deref() else {
        return Err(if hidden {
            ApiError::missing()
        } else {
            ApiError::no_device()
        });
    };
    if st.store.lease_release(
        TEAM_SPACE,
        &namespace,
        &collection,
        &id,
        &c.member.id,
        device_id,
    )? {
        notify_team(&st, 0, &namespace, &collection, &id, "lease", |g| {
            allows(
                g,
                Action::See,
                &target_for(&namespace, &collection, &id, &sum),
            )
        })
        .await;
        return Ok(StatusCode::NO_CONTENT);
    }
    if hidden {
        return Err(ApiError::missing());
    }
    if let Some(held) = st
        .store
        .lease_live(TEAM_SPACE, &namespace, &collection, &id)?
    {
        return Err(Refusal::Leased(held).into());
    }
    Ok(StatusCode::NO_CONTENT)
}

// ---- Streaming Chunked Blobs & Content-Addressed Storage (CAS) ----

async fn blocking<T: Send + 'static>(
    f: impl FnOnce() -> anyhow::Result<T> + Send + 'static,
) -> Result<T, ApiError> {
    Ok(tokio::task::spawn_blocking(f)
        .await
        .map_err(anyhow::Error::from)??)
}

struct HeldBody {
    store: Arc<Store>,
    body: i64,
}

impl Drop for HeldBody {
    fn drop(&mut self) {
        self.store.let_go(self.body);
        spawn_gc(&self.store);
    }
}

fn spawn_gc(store: &Arc<Store>) {
    let store = store.clone();
    if let Ok(rt) = tokio::runtime::Handle::try_current() {
        rt.spawn_blocking(move || {
            if let Err(e) = store.collect_bodies() {
                tracing::warn!("blob GC error: {e:#}");
            }
        });
    }
}

struct Streamed {
    store: Arc<Store>,
    body: Option<BodyRef>,
    held: Option<HeldBody>,
    next: u64,
    left: u64,
    reading: Option<tokio::task::JoinHandle<anyhow::Result<Vec<u8>>>>,
}

impl Streamed {
    fn new(store: Arc<Store>, body: BodyRef, held: HeldBody) -> Self {
        let left = body.size;
        Streamed {
            store,
            body: Some(body),
            held: Some(held),
            next: 0,
            left,
            reading: None,
        }
    }
}

impl HttpBody for Streamed {
    type Data = Bytes;
    type Error = anyhow::Error;

    fn poll_frame(
        self: std::pin::Pin<&mut Self>,
        cx: &mut std::task::Context<'_>,
    ) -> std::task::Poll<Option<Result<Frame<Bytes>, Self::Error>>> {
        use std::future::Future;
        use std::task::Poll;
        let this = self.get_mut();
        loop {
            if let Some(reading) = this.reading.as_mut() {
                let got = std::task::ready!(std::pin::Pin::new(reading).poll(cx));
                this.reading = None;
                let chunk = match got.map_err(anyhow::Error::from).and_then(|r| r) {
                    Ok(c) => c,
                    Err(e) => {
                        tracing::error!("blob stream read error: {e:#}");
                        this.body = None;
                        this.held = None;
                        return Poll::Ready(Some(Err(e)));
                    }
                };
                this.next += 1;
                if chunk.is_empty() {
                    continue;
                }
                this.left = this.left.saturating_sub(chunk.len() as u64);
                return Poll::Ready(Some(Ok(Frame::data(Bytes::from(chunk)))));
            }
            let Some(body) = this.body.as_ref().filter(|b| this.next < b.chunks()) else {
                this.held = None;
                return Poll::Ready(None);
            };
            let (store, body_ref, seq) = (this.store.clone(), body.clone(), this.next);
            this.reading = Some(tokio::task::spawn_blocking(move || {
                store.body_chunk(&body_ref, seq)
            }));
        }
    }

    fn is_end_stream(&self) -> bool {
        self.left == 0
    }

    fn size_hint(&self) -> SizeHint {
        SizeHint::with_exact(self.left)
    }
}

struct UnderLease {
    space: String,
    namespace: String,
    collection: String,
    id: String,
    member_id: String,
    device_id: String,
}

impl UnderLease {
    fn renew(&self, st: &AppState) -> Result<(), ApiError> {
        if st.store.lease_extend(
            &self.space,
            &self.namespace,
            &self.collection,
            &self.id,
            &self.member_id,
            &self.device_id,
            LEASE_TTL_SECS,
        )? {
            return Ok(());
        }
        let s = st.store.standing(&self.member_id)?;
        Err(match live_grants(&s) {
            Err(r) => r.into(),
            Ok(_) => st
                .store
                .lease_live(&self.space, &self.namespace, &self.collection, &self.id)?
                .map_or(Refusal::NoLease, Refusal::Leased)
                .into(),
        })
    }
}

struct IncomingUpload {
    up: Upload,
    _held: HeldBody,
}

impl IncomingUpload {
    fn new(st: &AppState, up: Upload) -> Self {
        let held = HeldBody {
            store: st.store.clone(),
            body: up.body,
        };
        IncomingUpload { up, _held: held }
    }
}

fn declared_within(headers: &HeaderMap, limit: usize) -> Result<(), ApiError> {
    let declared = headers
        .get(CONTENT_LENGTH)
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.trim().parse::<u64>().ok());
    if declared.is_some_and(|n| n > limit as u64) {
        Err(ApiError::too_large())
    } else {
        Ok(())
    }
}

async fn put_chunk(
    st: &AppState,
    mut inc: IncomingUpload,
    chunk: Vec<u8>,
    last: bool,
) -> Result<IncomingUpload, ApiError> {
    let store = st.store.clone();
    blocking(move || {
        store.upload_put(&mut inc.up, &chunk, last)?;
        Ok(inc)
    })
    .await
}

async fn receive_stream(
    st: &AppState,
    mut inc: IncomingUpload,
    mut body: Body,
    limit: usize,
    lease: Option<&UnderLease>,
) -> Result<IncomingUpload, ApiError> {
    if let Some(l) = lease {
        l.renew(st)?;
    }
    let mut renew =
        tokio::time::interval_at(tokio::time::Instant::now() + RENEW_EVERY, RENEW_EVERY);
    let mut idle = tokio::time::Instant::now() + BODY_IDLE;
    let mut buf: Vec<u8> = Vec::new();
    loop {
        let next = std::future::poll_fn(|cx| std::pin::Pin::new(&mut body).poll_frame(cx));
        tokio::select! {
            frame = next => {
                let Some(frame) = frame else { break };
                let frame = frame.map_err(|_| ApiError::bad("upload stream interrupted"))?;
                idle = tokio::time::Instant::now() + BODY_IDLE;
                let Ok(data) = frame.into_data() else { continue };
                if inc.up.size + (buf.len() + data.len()) as u64 > limit as u64 {
                    return Err(ApiError::too_large());
                }
                buf.extend_from_slice(&data);
                while buf.len() > CHUNK {
                    let rest = buf.split_off(CHUNK);
                    inc = put_chunk(st, inc, std::mem::replace(&mut buf, rest), false).await?;
                }
            }
            _ = tokio::time::sleep_until(idle) => {
                return Err(ApiError::new(StatusCode::REQUEST_TIMEOUT, code::BAD_REQUEST, "upload stream stalled"));
            }
            _ = renew.tick(), if lease.is_some() => {
                if let Some(l) = lease {
                    l.renew(st)?;
                }
            }
        }
    }
    put_chunk(st, inc, buf, true).await
}

#[derive(Deserialize, Default)]
struct BlobQuery {
    base_rev: Option<u64>,
    lease_collection: Option<String>,
}

fn effective_lease_collection<'a>(
    namespace: &str,
    kind: &str,
    explicit: Option<&'a str>,
) -> Result<Option<&'a str>, ApiError> {
    if namespace == "core" && kind == "session" {
        return Ok(Some(core_collections::PROFILES));
    }
    match explicit.filter(|s| !s.is_empty()) {
        Some(col) => Ok(Some(col_arg(col)?)),
        None => Ok(None),
    }
}

/// Resolve the RBAC collection governing a streaming blob `(namespace, kind)`:
/// known core attachments map to their owning collection (`session` -> `profiles`,
/// `package` -> `extensions`, `script_pack` -> `script_packs`); other blob kinds
/// fall back to `kind` directly.
fn blob_rbac_collection<'a>(namespace: &str, kind: &'a str) -> &'a str {
    blob_owner_collection(namespace, kind).unwrap_or(kind)
}

fn blob_headers(meta: &BlobMeta) -> [(HeaderName, HeaderValue); 4] {
    [
        (
            CONTENT_TYPE,
            HeaderValue::from_static("application/octet-stream"),
        ),
        (
            HeaderName::from_static(BLOB_REV_HDR),
            HeaderValue::from(meta.rev),
        ),
        (
            HeaderName::from_static(BLOB_SIZE_HDR),
            HeaderValue::from(meta.size),
        ),
        (
            HeaderName::from_static(BLOB_SHA256_HDR),
            HeaderValue::from_str(&meta.sha256).unwrap_or_else(|_| HeaderValue::from_static("")),
        ),
    ]
}

async fn my_blob_head(
    State(st): State<AppState>,
    headers: HeaderMap,
    Path((namespace, kind, id)): Path<(String, String, String)>,
) -> Result<Response, ApiError> {
    let c = require_member(&st, &headers)?;
    ns_arg(&namespace)?;
    col_arg(&kind)?;
    id_arg(&id)?;
    let meta = st
        .store
        .blob_meta(&c.mine(), &namespace, &kind, &id)?
        .ok_or_else(ApiError::missing)?;
    Ok((blob_headers(&meta), Body::empty()).into_response())
}

async fn my_blob_get(
    State(st): State<AppState>,
    headers: HeaderMap,
    Path((namespace, kind, id)): Path<(String, String, String)>,
    Query(q): Query<BlobQuery>,
) -> Result<Response, ApiError> {
    let c = require_member(&st, &headers)?;
    ns_arg(&namespace)?;
    col_arg(&kind)?;
    id_arg(&id)?;
    let lease_col = effective_lease_collection(&namespace, &kind, q.lease_collection.as_deref())?;
    if lease_col.is_some() && c.device.id.is_none() {
        return Err(ApiError::no_device());
    }
    let (meta, body_ref) = st.store.blob_open(
        &c.mine(),
        &namespace,
        &kind,
        &id,
        c.writer(),
        lease_col,
        |s, _| still_active(s),
    )??;
    let held = HeldBody {
        store: st.store.clone(),
        body: body_ref.body,
    };
    let stream = Streamed::new(st.store.clone(), body_ref, held);
    Ok((blob_headers(&meta), Body::new(stream)).into_response())
}

async fn my_blob_put(
    State(st): State<AppState>,
    headers: HeaderMap,
    Path((namespace, kind, id)): Path<(String, String, String)>,
    Query(q): Query<BlobQuery>,
    body: Body,
) -> Result<Json<BlobMeta>, ApiError> {
    let c = require_member(&st, &headers)?;
    ns_arg(&namespace)?;
    col_arg(&kind)?;
    id_arg(&id)?;
    let expected_sha = header_utf8(&headers, EXPECTED_SHA256_HDR)
        .map(sha256_arg)
        .transpose()?
        .map(str::to_owned);
    let lease_col = effective_lease_collection(&namespace, &kind, q.lease_collection.as_deref())?
        .map(str::to_owned);
    let limit = if kind == "session" {
        st.session_max
    } else {
        st.blob_max
    };
    declared_within(&headers, limit)?;

    let space = c.mine();
    let under_lease = if let Some(ref col) = lease_col {
        let dev = c.device.id.clone().ok_or_else(ApiError::no_device)?;
        let ul = UnderLease {
            space: space.clone(),
            namespace: namespace.clone(),
            collection: col.clone(),
            id: id.clone(),
            member_id: c.member.id.clone(),
            device_id: dev,
        };
        ul.renew(&st)?;
        Some(ul)
    } else {
        None
    };

    let inc = IncomingUpload::new(&st, st.store.blob_upload(&space, &namespace, &kind, &id)?);
    let inc = receive_stream(&st, inc, body, limit, under_lease.as_ref()).await?;

    let (store, member_id, device_id, sp, ns, kd, key) = (
        st.store.clone(),
        c.member.id.clone(),
        c.device.id.clone(),
        space,
        namespace.clone(),
        kind.clone(),
        id.clone(),
    );
    let (meta, _) = blocking(move || {
        let writer = Writer {
            member_id: &member_id,
            device_id: device_id.as_deref(),
        };
        store.blob_commit(
            &sp,
            &ns,
            &kd,
            &key,
            writer,
            q.base_rev,
            lease_col.as_deref(),
            expected_sha.as_deref(),
            &inc.up,
            |s, _, _| still_active(s),
        )
    })
    .await??;

    notify_personal(&st, &c.member.id, meta.seq, &namespace, &kind, &id, "blob").await;
    Ok(Json(meta))
}

async fn my_blob_delete(
    State(st): State<AppState>,
    headers: HeaderMap,
    Path((namespace, kind, id)): Path<(String, String, String)>,
    Query(q): Query<BlobQuery>,
) -> Result<StatusCode, ApiError> {
    let c = require_member(&st, &headers)?;
    ns_arg(&namespace)?;
    col_arg(&kind)?;
    id_arg(&id)?;
    let seq = st.store.blob_delete(
        &c.mine(),
        &namespace,
        &kind,
        &id,
        c.writer(),
        q.base_rev,
        still_active,
    )??;
    spawn_gc(&st.store);
    notify_personal(
        &st,
        &c.member.id,
        seq,
        &namespace,
        &kind,
        &id,
        "blob-delete",
    )
    .await;
    Ok(StatusCode::NO_CONTENT)
}

// ---- Team Streaming Blobs ----

async fn team_blob_head(
    State(st): State<AppState>,
    headers: HeaderMap,
    Path((namespace, kind, id)): Path<(String, String, String)>,
) -> Result<Response, ApiError> {
    let c = require_member(&st, &headers)?;
    ns_arg(&namespace)?;
    col_arg(&kind)?;
    id_arg(&id)?;
    let rbac_col = blob_rbac_collection(&namespace, &kind);
    if !c.may(Action::See, &Target::collection(&namespace, rbac_col))
        && !c.may(Action::See, &Target::namespace(&namespace))
    {
        return Err(ApiError::missing());
    }
    let meta = st
        .store
        .blob_meta(TEAM_SPACE, &namespace, &kind, &id)?
        .ok_or_else(ApiError::missing)?;
    Ok((blob_headers(&meta), Body::empty()).into_response())
}

async fn team_blob_get(
    State(st): State<AppState>,
    headers: HeaderMap,
    Path((namespace, kind, id)): Path<(String, String, String)>,
    Query(q): Query<BlobQuery>,
) -> Result<Response, ApiError> {
    let c = require_member(&st, &headers)?;
    ns_arg(&namespace)?;
    col_arg(&kind)?;
    id_arg(&id)?;
    let lease_col = effective_lease_collection(&namespace, &kind, q.lease_collection.as_deref())?;
    if lease_col.is_some() && c.device.id.is_none() {
        return Err(ApiError::no_device());
    }
    let ns_ref = namespace.as_str();
    let kind_ref = kind.as_str();
    let id_ref = id.as_str();
    let (meta, body_ref) = st.store.blob_open(
        TEAM_SPACE,
        ns_ref,
        kind_ref,
        id_ref,
        c.writer(),
        lease_col,
        |s, owner| {
            let g = live_grants(s)?;
            match (lease_col, owner) {
                (Some(col), Some((_, sum))) => {
                    let t = target_for(ns_ref, col, id_ref, sum);
                    if !allows(g, Action::See, &t) {
                        Err(Refusal::Missing)
                    } else if allows(g, Action::Start, &t) || allows(g, Action::Session, &t) {
                        Ok(())
                    } else {
                        Err(Refusal::Forbidden)
                    }
                }
                _ => {
                    let rbac_col = blob_rbac_collection(ns_ref, kind_ref);
                    let t = match owner {
                        Some((_, sum)) => target_for(ns_ref, rbac_col, id_ref, sum),
                        None => Target::record(ns_ref, rbac_col, id_ref, None, None),
                    };
                    if !allows(g, Action::See, &t) {
                        Err(Refusal::Missing)
                    } else if may_read_payload(g, &t, false) {
                        Ok(())
                    } else {
                        Err(Refusal::Forbidden)
                    }
                }
            }
        },
    )??;
    let held = HeldBody {
        store: st.store.clone(),
        body: body_ref.body,
    };
    let stream = Streamed::new(st.store.clone(), body_ref, held);
    Ok((blob_headers(&meta), Body::new(stream)).into_response())
}

async fn team_blob_put(
    State(st): State<AppState>,
    headers: HeaderMap,
    Path((namespace, kind, id)): Path<(String, String, String)>,
    Query(q): Query<BlobQuery>,
    body: Body,
) -> Result<Json<BlobMeta>, ApiError> {
    let c = require_member(&st, &headers)?;
    ns_arg(&namespace)?;
    col_arg(&kind)?;
    id_arg(&id)?;
    let expected_sha = header_utf8(&headers, EXPECTED_SHA256_HDR)
        .map(sha256_arg)
        .transpose()?
        .map(str::to_owned);
    let lease_col = effective_lease_collection(&namespace, &kind, q.lease_collection.as_deref())?
        .map(str::to_owned);
    let limit = if kind == "session" {
        st.session_max
    } else {
        st.blob_max
    };
    declared_within(&headers, limit)?;

    let under_lease = if let Some(ref col) = lease_col {
        let dev = c.device.id.clone().ok_or_else(ApiError::no_device)?;
        let ul = UnderLease {
            space: TEAM_SPACE.into(),
            namespace: namespace.clone(),
            collection: col.clone(),
            id: id.clone(),
            member_id: c.member.id.clone(),
            device_id: dev,
        };
        ul.renew(&st)?;
        Some(ul)
    } else {
        let rbac_col = blob_rbac_collection(&namespace, &kind);
        let t = Target::record(&namespace, rbac_col, &id, None, None);
        if !(c.may(Action::Edit, &t)
            || c.may(Action::Create, &Target::collection(&namespace, rbac_col)))
        {
            return Err(ApiError::forbidden());
        }
        None
    };

    let inc = IncomingUpload::new(
        &st,
        st.store.blob_upload(TEAM_SPACE, &namespace, &kind, &id)?,
    );
    let inc = receive_stream(&st, inc, body, limit, under_lease.as_ref()).await?;

    let (store, member_id, device_id, ns, kd, key, lcol) = (
        st.store.clone(),
        c.member.id.clone(),
        c.device.id.clone(),
        namespace.clone(),
        kind.clone(),
        id.clone(),
        lease_col.clone(),
    );
    let (meta, owner_sum) = blocking(move || {
        let writer = Writer {
            member_id: &member_id,
            device_id: device_id.as_deref(),
        };
        store.blob_commit(
            TEAM_SPACE,
            &ns,
            &kd,
            &key,
            writer,
            q.base_rev,
            lcol.as_deref(),
            expected_sha.as_deref(),
            &inc.up,
            |s, owner, has_existing| {
                let g = live_grants(s)?;
                match (lcol.as_deref(), owner) {
                    (Some(_), Some(_)) => Ok(()),
                    _ => {
                        let rbac_col = blob_rbac_collection(&ns, &kd);
                        let t = match owner {
                            Some((_, sum)) => target_for(&ns, rbac_col, &key, sum),
                            None => Target::record(&ns, rbac_col, &key, None, None),
                        };
                        if has_existing {
                            see_then(g, Action::Edit, &t)
                        } else if allows(g, Action::Create, &Target::collection(&ns, rbac_col))
                            || allows(g, Action::Edit, &t)
                        {
                            Ok(())
                        } else {
                            Err(Refusal::Forbidden)
                        }
                    }
                }
            },
        )
    })
    .await??;

    let notify_col = lease_col
        .as_deref()
        .unwrap_or_else(|| blob_rbac_collection(&namespace, &kind));
    notify_team(&st, meta.seq, &namespace, &kind, &id, "blob", |g| {
        if let Some(sum) = owner_sum.as_ref() {
            allows(
                g,
                Action::See,
                &target_for(&namespace, notify_col, &id, sum),
            )
        } else {
            allows(g, Action::See, &Target::collection(&namespace, notify_col))
        }
    })
    .await;
    Ok(Json(meta))
}

async fn team_blob_delete(
    State(st): State<AppState>,
    headers: HeaderMap,
    Path((namespace, kind, id)): Path<(String, String, String)>,
    Query(q): Query<BlobQuery>,
) -> Result<StatusCode, ApiError> {
    let c = require_member(&st, &headers)?;
    ns_arg(&namespace)?;
    col_arg(&kind)?;
    id_arg(&id)?;
    let ns_ref = namespace.as_str();
    let kind_ref = kind.as_str();
    let id_ref = id.as_str();
    let rbac_col = blob_rbac_collection(ns_ref, kind_ref);
    let seq = st.store.blob_delete(
        TEAM_SPACE,
        ns_ref,
        kind_ref,
        id_ref,
        c.writer(),
        q.base_rev,
        |s| {
            see_then(
                live_grants(s)?,
                Action::Delete,
                &Target::record(ns_ref, rbac_col, id_ref, None, None),
            )
        },
    )??;
    spawn_gc(&st.store);
    notify_team(&st, seq, &namespace, &kind, &id, "blob-delete", |g| {
        allows(g, Action::See, &Target::collection(&namespace, rbac_col))
    })
    .await;
    Ok(StatusCode::NO_CONTENT)
}

// ---- Content-Addressed Attachments (`/me/cas/*` & `/cas/*`) ----

#[derive(Deserialize)]
struct CasMissingReq {
    digests: Vec<String>,
}

#[derive(Serialize)]
struct CasMissingRes {
    missing: Vec<String>,
}

async fn my_cas_missing(
    State(st): State<AppState>,
    headers: HeaderMap,
    Path(namespace): Path<String>,
    Json(body): Json<CasMissingReq>,
) -> Result<Json<CasMissingRes>, ApiError> {
    let c = require_member(&st, &headers)?;
    ns_arg(&namespace)?;
    if body.digests.len() > MAX_CAS_PROBE {
        return Err(ApiError::bad("at most 1000 SHA-256 digests per probe"));
    }
    for d in &body.digests {
        sha256_arg(d)?;
    }
    let missing = st.store.cas_missing(&c.mine(), &namespace, &body.digests)?;
    Ok(Json(CasMissingRes { missing }))
}

async fn my_cas_head(
    State(st): State<AppState>,
    headers: HeaderMap,
    Path((namespace, sha256)): Path<(String, String)>,
) -> Result<Response, ApiError> {
    let c = require_member(&st, &headers)?;
    ns_arg(&namespace)?;
    sha256_arg(&sha256)?;
    let meta = st
        .store
        .blob_meta(&c.mine(), &namespace, "cas", &sha256)?
        .ok_or_else(ApiError::missing)?;
    Ok((blob_headers(&meta), Body::empty()).into_response())
}

async fn my_cas_get(
    State(st): State<AppState>,
    headers: HeaderMap,
    Path((namespace, sha256)): Path<(String, String)>,
) -> Result<Response, ApiError> {
    let c = require_member(&st, &headers)?;
    ns_arg(&namespace)?;
    sha256_arg(&sha256)?;
    let (meta, body_ref) = st.store.blob_open(
        &c.mine(),
        &namespace,
        "cas",
        &sha256,
        c.writer(),
        None,
        |s, _| still_active(s),
    )??;
    let held = HeldBody {
        store: st.store.clone(),
        body: body_ref.body,
    };
    let stream = Streamed::new(st.store.clone(), body_ref, held);
    Ok((blob_headers(&meta), Body::new(stream)).into_response())
}

async fn my_cas_put(
    State(st): State<AppState>,
    headers: HeaderMap,
    Path((namespace, sha256)): Path<(String, String)>,
    body: Body,
) -> Result<(StatusCode, Json<BlobMeta>), ApiError> {
    let c = require_member(&st, &headers)?;
    ns_arg(&namespace)?;
    sha256_arg(&sha256)?;
    declared_within(&headers, st.blob_max)?;

    let space = c.mine();
    let inc = IncomingUpload::new(
        &st,
        st.store.blob_upload(&space, &namespace, "cas", &sha256)?,
    );
    let inc = receive_stream(&st, inc, body, st.blob_max, None).await?;

    let (store, member_id, device_id, sp, ns, digest) = (
        st.store.clone(),
        c.member.id.clone(),
        c.device.id.clone(),
        space,
        namespace.clone(),
        sha256.clone(),
    );
    let (meta, created) = blocking(move || {
        let writer = Writer {
            member_id: &member_id,
            device_id: device_id.as_deref(),
        };
        store.cas_commit(&sp, &ns, &digest, writer, &inc.up, still_active)
    })
    .await??;
    if created {
        notify_personal(
            &st,
            &c.member.id,
            meta.seq,
            &namespace,
            "cas",
            &sha256,
            "blob",
        )
        .await;
    }
    Ok((
        if created {
            StatusCode::CREATED
        } else {
            StatusCode::OK
        },
        Json(meta),
    ))
}

async fn team_cas_missing(
    State(st): State<AppState>,
    headers: HeaderMap,
    Path(namespace): Path<String>,
    Json(body): Json<CasMissingReq>,
) -> Result<Json<CasMissingRes>, ApiError> {
    let c = require_member(&st, &headers)?;
    ns_arg(&namespace)?;
    if !c.may(Action::Create, &Target::namespace(&namespace))
        && !c.may(Action::Edit, &Target::namespace(&namespace))
        && !c.may(Action::See, &Target::namespace(&namespace))
    {
        return Err(ApiError::forbidden());
    }
    if body.digests.len() > MAX_CAS_PROBE {
        return Err(ApiError::bad("at most 1000 SHA-256 digests per probe"));
    }
    for d in &body.digests {
        sha256_arg(d)?;
    }
    let missing = st
        .store
        .cas_missing(TEAM_SPACE, &namespace, &body.digests)?;
    Ok(Json(CasMissingRes { missing }))
}

async fn team_cas_head(
    State(st): State<AppState>,
    headers: HeaderMap,
    Path((namespace, sha256)): Path<(String, String)>,
) -> Result<Response, ApiError> {
    let c = require_member(&st, &headers)?;
    ns_arg(&namespace)?;
    sha256_arg(&sha256)?;
    if !c.may(Action::See, &Target::namespace(&namespace)) {
        return Err(ApiError::missing());
    }
    let meta = st
        .store
        .blob_meta(TEAM_SPACE, &namespace, "cas", &sha256)?
        .ok_or_else(ApiError::missing)?;
    Ok((blob_headers(&meta), Body::empty()).into_response())
}

async fn team_cas_get(
    State(st): State<AppState>,
    headers: HeaderMap,
    Path((namespace, sha256)): Path<(String, String)>,
) -> Result<Response, ApiError> {
    let c = require_member(&st, &headers)?;
    ns_arg(&namespace)?;
    sha256_arg(&sha256)?;
    let ns_ref = namespace.as_str();
    let (meta, body_ref) = st.store.blob_open(
        TEAM_SPACE,
        ns_ref,
        "cas",
        &sha256,
        c.writer(),
        None,
        |s, _| {
            let g = live_grants(s)?;
            let t = Target::namespace(ns_ref);
            if !allows(g, Action::See, &t) {
                Err(Refusal::Missing)
            } else if may_read_payload(g, &t, false) {
                Ok(())
            } else {
                Err(Refusal::Forbidden)
            }
        },
    )??;
    let held = HeldBody {
        store: st.store.clone(),
        body: body_ref.body,
    };
    let stream = Streamed::new(st.store.clone(), body_ref, held);
    Ok((blob_headers(&meta), Body::new(stream)).into_response())
}

async fn team_cas_put(
    State(st): State<AppState>,
    headers: HeaderMap,
    Path((namespace, sha256)): Path<(String, String)>,
    body: Body,
) -> Result<(StatusCode, Json<BlobMeta>), ApiError> {
    let c = require_member(&st, &headers)?;
    ns_arg(&namespace)?;
    sha256_arg(&sha256)?;
    let ns_target = Target::namespace(&namespace);
    if !(c.may(Action::Create, &ns_target) || c.may(Action::Edit, &ns_target)) {
        return Err(ApiError::forbidden());
    }
    declared_within(&headers, st.blob_max)?;

    let inc = IncomingUpload::new(
        &st,
        st.store
            .blob_upload(TEAM_SPACE, &namespace, "cas", &sha256)?,
    );
    let inc = receive_stream(&st, inc, body, st.blob_max, None).await?;

    let (store, member_id, device_id, ns, digest) = (
        st.store.clone(),
        c.member.id.clone(),
        c.device.id.clone(),
        namespace.clone(),
        sha256.clone(),
    );
    let (meta, created) = blocking(move || {
        let writer = Writer {
            member_id: &member_id,
            device_id: device_id.as_deref(),
        };
        store.cas_commit(TEAM_SPACE, &ns, &digest, writer, &inc.up, |s| {
            let g = live_grants(s)?;
            let t = Target::namespace(&ns);
            if allows(g, Action::Create, &t) || allows(g, Action::Edit, &t) {
                Ok(())
            } else {
                Err(Refusal::Forbidden)
            }
        })
    })
    .await??;

    if created {
        notify_team(&st, meta.seq, &namespace, "cas", &sha256, "blob", |g| {
            allows(g, Action::See, &Target::namespace(&namespace))
        })
        .await;
    }
    Ok((
        if created {
            StatusCode::CREATED
        } else {
            StatusCode::OK
        },
        Json(meta),
    ))
}

// ---- Team Trash handlers ----

async fn trash_list(
    State(st): State<AppState>,
    headers: HeaderMap,
) -> Result<Json<Vec<TrashEntry>>, ApiError> {
    let c = require_member(&st, &headers)?;
    let visible = st
        .store
        .list_trash()?
        .into_iter()
        .filter(|e| {
            c.may(
                Action::See,
                &target_for(&e.namespace, &e.collection, &e.id, &e.summary),
            )
        })
        .collect();
    Ok(Json(visible))
}

async fn trash_restore(
    State(st): State<AppState>,
    headers: HeaderMap,
    Path((namespace, collection, id)): Path<(String, String, String)>,
) -> Result<Json<RecordMeta>, ApiError> {
    let c = require_member(&st, &headers)?;
    ns_arg(&namespace)?;
    col_arg(&collection)?;
    id_arg(&id)?;
    let ns_ref = namespace.as_str();
    let col_ref = collection.as_str();
    let id_ref = id.as_str();
    let (meta, summary) =
        st.store
            .restore_trash(ns_ref, col_ref, id_ref, c.writer(), |s, entry| {
                see_then(
                    live_grants(s)?,
                    Action::Delete,
                    &target_for(ns_ref, col_ref, id_ref, &entry.summary),
                )
            })??;
    notify_team(
        &st,
        meta.seq,
        &namespace,
        &collection,
        &id,
        "trash-restored",
        |g| {
            allows(
                g,
                Action::See,
                &target_for(&namespace, &collection, &id, &summary),
            )
        },
    )
    .await;
    Ok(Json(meta))
}

async fn trash_purge(
    State(st): State<AppState>,
    headers: HeaderMap,
    Path((namespace, collection, id)): Path<(String, String, String)>,
) -> Result<StatusCode, ApiError> {
    let c = require_member(&st, &headers)?;
    ns_arg(&namespace)?;
    col_arg(&collection)?;
    id_arg(&id)?;
    let ns_ref = namespace.as_str();
    let col_ref = collection.as_str();
    let id_ref = id.as_str();
    let (seq, summary) =
        st.store
            .purge_trash(ns_ref, col_ref, id_ref, c.writer(), |s, entry| {
                see_then(
                    live_grants(s)?,
                    Action::Delete,
                    &target_for(ns_ref, col_ref, id_ref, &entry.summary),
                )
            })??;
    spawn_gc(&st.store);
    notify_team(
        &st,
        seq,
        &namespace,
        &collection,
        &id,
        "trash-purged",
        |g| {
            allows(
                g,
                Action::See,
                &target_for(&namespace, &collection, &id, &summary),
            )
        },
    )
    .await;
    Ok(StatusCode::NO_CONTENT)
}
